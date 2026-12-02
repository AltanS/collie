import { mkdtempSync, rmSync } from "node:fs";
import { INSTALL_LOCK_HELD_EXIT } from "./install-lock.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PORT } from "../bridge/config.ts";
import type { HostProbe } from "../bridge/mux/host-candidates.ts";
import { HOST, type Host } from "../bridge/host.ts";
import { buildMuxRegistry, muxNames } from "../bridge/mux/registry.ts";
import { commitCrewChange, mintInvite } from "../bridge/crew/enrollment.ts";
import { slugifyMemberId } from "../bridge/crew/identity.ts";
import type { OpsRecord } from "../bridge/crew/ops-store.ts";
import { TrustStore, type TrustedMember, type TrustStoreData } from "../bridge/crew/trust-store.ts";
import { parseUpdateRun, type UpdateRun } from "../bridge/update-run.ts";
import { parsePrereleaseTag } from "../bridge/update.ts";
import {
  CANDIDATE_QUESTION,
  dialedTarget,
  markCandidates,
  mergeCandidates,
  offeredCandidates,
  pickCandidates,
  refusedToken,
  renderCandidateList,
  resolvedSshTarget,
  screenCandidates,
  SSH_CONFIG_SOURCE,
  type SourcedCandidates,
} from "./candidates.ts";
import { DEFAULT_INSTANCE, fullNameOf, storedInstanceValue } from "../bridge/instance-name.ts";
import { collieVersion, collieVersionBare, isInstanceName, PLUGIN_ID } from "./context.ts";
import { DEFAULT_UPDATE_REPO, detectInstall, updateRepoOf, type InstallKind } from "./install-kind.ts";
import { INSTALLER_SH } from "./installer-embed.ts";
import { EXIT, type Io } from "./io.ts";
import { realLinkFs } from "./link.ts";
import { ensureStore, parseCrewArgs, probeMembers, refuseCrewOnWindows, resolveSelfAddress, type CrewDeps } from "./crew.ts";
import { candidateProbe, leadRoster, muxCandidateSources } from "./crew-delta.ts";
import { explicitMux } from "./mux.ts";
import { parseMuxProbe, type MuxProbeReport, type MuxProbeSighting } from "./mux-probe.ts";
import { plainAdd, type AddEvent } from "./render.ts";
import { sshConfigCandidates } from "./ssh-config.ts";
import { withoutGitRelocators } from "./sys.ts";
import { findTool } from "./tools.ts";
import { unitName } from "./unit.ts";

// `collie crew add <ssh-host>` — probe, install, configure, enroll a peer over ONE multiplexed SSH
// connection (M7/01, ADR 0015).
//
// ── COURIER AND INSTALLER, NOTHING ELSE ──────────────────────────────────────
// Every step here is a step the operator could have typed, in the same order, with the same verbs:
// the invite comes from the same `mintInvite` path `crew invite` uses, and the far machine runs the
// same `collie join <lead-address> -`. `crew add` adds NO route, no header and no protocol
// vocabulary (ADR 0015 (d)) — an installer that needed the protocol's help would be a second
// admission path into the crew, and the crew has exactly one (CREW_PROTOCOL.md §8.2).
//
// ── THIS IS THE ONLY MODULE THAT SPAWNS `ssh` ────────────────────────────────
// {@link RemoteRunner} is the seam, injected exactly as `CrewDeps` injects `fetch`, `exec` and
// `files`, so no test in this suite ever reaches a real host. The ssh options are **add-only**: the
// operator's `~/.ssh/config` and `known_hosts` are ridden rather than reimplemented, and no
// host-key-checking option is ever set, in either direction (ADR 0015's consequences).
//
// ── EVERYTHING GOES OVER STDIN ───────────────────────────────────────────────
// Each leg is a `/bin/sh -s` script written to ssh's stdin — no `curl | sh`, no login shell, no
// assumption that anything is on `PATH` (tools are resolved the way `scripts/collie-ctl.sh` resolves
// Bun, and each script reports rather than fixes). The bundle and the enrollment token ride the SAME
// stream, spliced into a quoted heredoc at {@link STDIN_MARKER}, which is what keeps the token out
// of argv, out of the environment and out of every golden file (§8.3).
//
// ── WHY THE ROADS THAT LOOK CHEAPER ARE REFUSED (ADR 0015) ────────────────────
// Not `herdr --remote`: delegating would make `crew add` work only where Herdr is on the lead, in a
// version whose flags have not moved, behind a surface Collie cannot test or pin. `ssh` is stable and
// testable. Herdr is still required on the member, where the dependency is real, not on the transport.
// A PUSH of the lead's own commit (a `git bundle` on stdin), not a pull: a pull needs remote egress,
// which an overlay-only machine often lacks, and a ref to resolve and check against the lead. The
// bundle IS the lead's commit, so exact-version pinning is structural. SOURCE, not a prebuilt binary:
// a binary needs architecture and libc to match across machines, and the shim already builds from a
// checkout in the bare environment `ssh host '/bin/sh -s'` gives. The release route below is the
// later second road for a lead with no commit.
// Joining collapses to one machine and promoting never does: the invite token stands in for a channel
// the operator did not have, and SSH is a stronger one, so a courier weakens nothing. A promotion
// needs consent from the machine being taken from, and holding SSH to a member proves nothing about
// that, so `crew add` never wraps `approve-promote` or `promote` (ADR 0014).

// ── The transport ────────────────────────────────────────────────────────────

export interface RemoteResult {
  /** The remote command's exit status, or ssh's own (255) when the connection failed. */
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /**
   * False when **ssh never started** — no binary, or it could not be spawned. That is a different
   * failure family from "the remote exited nonzero" and gets a different message (ADR 0015).
   */
  readonly spawned: boolean;
}

export interface RemoteRunner {
  /** Run `script` under `/bin/sh -s`, splicing `stdin` in at {@link STDIN_MARKER}. */
  run(script: string, stdin?: string): Promise<RemoteResult>;
  /** Tear down the multiplexed control socket and its private directory. Idempotent. */
  close(): void;
}

/**
 * The line a leg script carries where its payload goes.
 *
 * `run` replaces this **one line** with the caller's `stdin`, which every script consumes through a
 * quoted heredoc. The shell's own lexer reads the body, so nothing depends on how much a child
 * process reads ahead from a pipe — the failure mode that makes "script and payload on one stdin"
 * unreliable when a command is left to read the remainder itself.
 */
export const STDIN_MARKER = "#__COLLIE_STDIN__";

/** The heredoc delimiter every leg closes its payload with. Never valid inside base64 or a token. */
const PAYLOAD_EOF = "__COLLIE_PAYLOAD__";

/**
 * The ssh options `crew add` adds, and the complete list of them.
 *
 * One control socket for the whole run, so the operator authenticates once; `BatchMode=yes` so a
 * host that would prompt fails legibly instead of hanging behind a captured stdin; `ServerAlive*` so
 * a build that outlives a NAT idle timer is not silently truncated. Nothing here overrides a
 * host-key policy — that decision stays entirely the operator's `~/.ssh` (ADR 0015).
 *
 * `multiplex` drops the three `Control*` options: Windows OpenSSH cannot multiplex (its control
 * socket is AF_UNIX, and `ControlMaster` there fails the whole connection with "getsockname failed:
 * Not a socket"), so on Windows every leg opens its own connection and authenticates again. The
 * operator's key auth carries that; the legs are what matter, not the reuse.
 */
export function sshOptions(controlPath: string, multiplex = true): readonly string[] {
  const base = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=4",
  ];
  return multiplex
    ? ["-o", "ControlMaster=auto", "-o", `ControlPath=${controlPath}`, "-o", "ControlPersist=60", ...base]
    : base;
}

/** Splice a payload into a leg script. Exported for the golden tests; used by every runner. */
export function composeStdin(script: string, stdin: string | undefined): string {
  const occurrences = script.split(STDIN_MARKER).length - 1;
  if (stdin === undefined) {
    if (occurrences !== 0) throw new Error("a leg script with a payload marker was run without a payload");
    return script;
  }
  if (occurrences !== 1) {
    throw new Error(`a payload needs exactly one ${STDIN_MARKER} line; this script has ${occurrences}`);
  }
  // A payload that could close the heredoc early would let its own bytes be executed as shell.
  // Base64 and an enrollment token cannot contain this line; refuse rather than trust that.
  if (stdin.split("\n").some((l) => l.trim() === PAYLOAD_EOF)) {
    throw new Error("the payload contains the heredoc delimiter");
  }
  // A string replacement reads `$'` in the payload as "the text after the match", and the
  // installer's own regex ends in `$'`; a function replacement inserts the payload byte for byte.
  return script.replace(STDIN_MARKER, () => stdin);
}

/** The real transport: one `ssh` per leg, all sharing one control socket under a 0700 directory. */
export function sshRunner(
  target: string,
  env: Record<string, string | undefined>,
  home: string,
  host: Host = HOST,
): RemoteRunner {
  const dir = mkdtempSync(join(tmpdir(), "collie-add-"), { encoding: "utf8" });
  // 0700 from creation (`mkdtemp` is 0700) — the control socket is a live authenticated channel to
  // another machine, so anything that can open it can run commands there as the operator.
  const controlPath = join(dir, "s");
  // Windows OpenSSH cannot multiplex; see `sshOptions`. There the legs share nothing but the host.
  // The platform is read from the `Host` seam (bridge/host.ts), never `process.platform`, so a test
  // can pin win32 on any machine.
  const multiplex = host.platform !== "win32";
  const bin = findTool("ssh", env, home);
  let closed = false;
  return {
    async run(script, stdin) {
      if (bin === null) {
        return { code: 127, stdout: "", stderr: "no `ssh` on this machine", spawned: false };
      }
      // `--` ends ssh's options: a destination that begins with `-` is a host name to ssh, never a flag.
      const proc = Bun.spawn([bin, ...sshOptions(controlPath, multiplex), "--", target, "/bin/sh", "-s"], {
        stdin: new TextEncoder().encode(composeStdin(script, stdin)),
        stdout: "pipe",
        stderr: "pipe",
        env,
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, stdout, stderr, spawned: true };
    },
    close() {
      if (closed) return;
      closed = true;
      if (bin !== null && multiplex) {
        try {
          Bun.spawnSync([bin, "-o", `ControlPath=${controlPath}`, "-O", "exit", "--", target], {
            stdout: "ignore",
            stderr: "ignore",
            env,
          });
        } catch {
          // The master may already be gone; the directory removal below is what actually matters.
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ── Shell quoting ────────────────────────────────────────────────────────────

/**
 * Single-quote a value for `/bin/sh`. **The only way a local value enters a generated script** — a
 * leg script is a program that runs on someone else's machine, so nothing is ever interpolated raw.
 */
export function shq(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * A remote PATH expression for `/bin/sh` — {@link shq}, except a leading `~` is expanded against the
 * REMOTE `$HOME`, never against this machine's. `shq` alone defeats tilde expansion (single quotes
 * turn off every shell substitution), so an operator's `--path '~/apps/collie-stable'` would reach
 * the far shell as the seven-byte literal `~/apps/collie-stable` — a directory named `~` that does
 * not exist — rather than the path they meant. And the two accounts are not guaranteed to share a
 * `$HOME`, so this side must never resolve the tilde itself and ship the resolved string instead.
 */
export function shqPath(path: string): string {
  if (path === "~") return '"$HOME"';
  if (path.startsWith("~/")) return `"$HOME"/${shq(path.slice(2))}`;
  return shq(path);
}

/**
 * Resolve a tool the way `scripts/collie-ctl.sh` resolves Bun: `PATH` first, then the fixed install
 * locations — because `ssh host '/bin/sh -s'` is byte-for-byte the no-login-shell, no-`PATH`
 * environment that shim was written for. `command -v` reports a shell function as a bare word, so
 * only an absolute answer is taken (the same guard, for the same reason).
 *
 * The candidate list is the canonical one `cli/sys.ts` defines (`toolCandidates`), spelled in shell
 * because it runs on the far machine. `cli/sys.test.ts` parses this constant and the shim and fails
 * when any of the three disagree — add a candidate in all three or in none.
 */
const TOOL_LOOKUP = [
  "collie_tool() {",
  "  _n=$1",
  '  if _p=$(command -v "$_n" 2>/dev/null); then',
  "    case $_p in",
  `      /*) printf '%s' "$_p"; return 0 ;;`,
  "    esac",
  "  fi",
  '  for _c in "${BUN_INSTALL:-$HOME/.bun}/bin/$_n" "$HOME/.bun/bin/$_n" "$HOME/.local/bin/$_n" \\',
  '    "/usr/local/bin/$_n" "/opt/homebrew/bin/$_n" "/usr/bin/$_n" "/bin/$_n" "/usr/sbin/$_n" "/sbin/$_n"; do',
  '    if [ -x "$_c" ]; then printf \'%s\' "$_c"; return 0; fi',
  "  done",
  "  return 1",
  "}",
].join("\n");

// ── Leg 1 — probe ────────────────────────────────────────────────────────────

/**
 * Everything leg 1 reads off the remote. Every field is a **fact observed there**, and an absent one
 * is `""` — never a value this side computed. The whole verb's idempotency is decided from these.
 */
export interface Probe {
  readonly home: string;
  readonly git: string;
  readonly bun: string;
  readonly herdr: string;
  /** The Herdr core's CLI, `hc`. `""` when the member does not have one. */
  readonly hc: string;
  /** `hc --version`'s first line, as the member printed it. `""` when there is no `hc`. */
  readonly hcversion: string;
  /**
   * `live` when the core's socket file is where `hc` would dial, `down` when it is not, `""` when
   * there is no `hc`. Read from the file, never from `hc server status`, which starts a stopped core
   * on Linux. A stopped core is a fact to print, never a reason to stop: the member's own
   * `_mux-probe` in leg 3 is what decides which multiplexer it runs.
   */
  readonly hccore: string;
  /**
   * `herdr plugin config-dir herdr.collie`, asked on the remote, or — on a host with no `herdr` and
   * an `hc` — the binary install's own rule (`resolveConfigDir` in `cli/context.ts`). `""` when it
   * did not answer.
   */
  readonly configdir: string;
  /** Which rule answered {@link configdir}: `herdr`, `default` (no `herdr` there), or `""`. */
  readonly configsource: string;
  readonly envhost: string;
  readonly envport: string;
  /**
   * `COLLIE_MUX` as the member's own `$CFG/.env` carries it. `""` when nobody has chosen there.
   *
   * Read for one reason: a member that has ALREADY named a multiplexer is left alone — no probe of
   * its machine, no question, nothing written. Everything else about the mux decision hangs off
   * this field being empty (leg 3, {@link muxChoice}).
   */
  readonly envmux: string;
  /**
   * `COLLIE_INSTANCE` as the member's own `$CFG/.env` carries it, `""` when it names none. The member
   * `crew add --instance hc` made lives in the plain folder with `COLLIE_INSTANCE=hc` there, so the
   * folder's name alone would call it `default` (round 7, point 8).
   */
  readonly envinstance: string;
  readonly checkout: string;
  /**
   * `yes` when the checkout carries a `.git`, `no` when it does not, `""` when there is no checkout.
   *
   * WHAT THE MEMBER TAKES, asked of the member. A `crew add` from a checkout lead pushes a commit and
   * a `crew add` from a binary lead pushes a release tag, and only one of those two lands on a given
   * member (#248). Before this the probe could not tell the two apart, so a bundle push against an
   * install.sh member cloned a SECOND Collie into `~/.collie` and left the first one running.
   */
  readonly checkoutgit: string;
  /** The `<dir>` of a `<dir>/current` + `<dir>/versions` install.sh layout. `""` when it is not one. */
  readonly installroot: string;
  readonly commit: string;
  readonly branch: string;
  readonly dirty: string;
  readonly dirtyfiles: string;
  readonly version: string;
  readonly address: string;
  /** `free` · `busy` · `unknown` (no `ss`/`netstat` there). */
  readonly port: string;
  /** The three tools `scripts/install.sh` needs. `""` for one the member does not have. */
  readonly curl: string;
  readonly tar: string;
  /** `sha256sum`, else `shasum`, else `""` — the installer takes either. */
  readonly sha256: string;
}

const PROBE_PREFIX = "collie-probe:";

/**
 * Parse leg 1's output. `null` is the third error family — "the remote answered something this
 * build cannot read" — and is deliberately distinguished from a probe that ran and said no.
 */
export function parseProbe(stdout: string): Probe | null {
  const raw = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    if (!line.startsWith(PROBE_PREFIX)) continue;
    const rest = line.slice(PROBE_PREFIX.length);
    const eq = rest.indexOf("=");
    if (eq <= 0) continue;
    raw.set(rest.slice(0, eq), rest.slice(eq + 1).trim());
  }
  // The sentinel is written last, so its presence proves the script ran to the end rather than
  // dying halfway with a plausible-looking half-answer.
  if (raw.get("probe") !== "ok") return null;
  // Field by field rather than a loop-and-assert: a field the remote did not print reads as "",
  // exactly as before, and the compiler — not a cast — is what says the result is a whole Probe.
  const said = (field: string): string => raw.get(field) ?? "";
  return {
    home: said("home"),
    git: said("git"),
    bun: said("bun"),
    herdr: said("herdr"),
    hc: said("hc"),
    hcversion: said("hcversion"),
    hccore: said("hccore"),
    configdir: said("configdir"),
    configsource: said("configsource"),
    envhost: said("envhost"),
    envport: said("envport"),
    envmux: said("envmux"),
    envinstance: said("envinstance"),
    checkout: said("checkout"),
    checkoutgit: said("checkoutgit"),
    installroot: said("installroot"),
    commit: said("commit"),
    branch: said("branch"),
    dirty: said("dirty"),
    dirtyfiles: said("dirtyfiles"),
    version: said("version"),
    address: said("address"),
    port: said("port"),
    curl: said("curl"),
    tar: said("tar"),
    sha256: said("sha256"),
  };
}

/**
 * Leg 1 as a **step**: run the probe and parse it, wording nothing.
 *
 * The step functions in this module (this, {@link runInstall}, {@link restartScript}) are the seam
 * `collie crew update` reuses — it drives the same scripts against the same transport, but it is a
 * different verb with a different voice, so every sentence stays with its caller. What is shared is
 * what runs on the far machine; what is not shared is what an operator reads.
 */
export async function runProbe(
  runner: RemoteRunner,
  opts: { readonly path: string | null; readonly port: number },
): Promise<{ readonly result: RemoteResult; readonly probe: Probe | null }> {
  const result = await runner.run(probeScript(opts));
  return { result, probe: parseProbe(result.stdout) };
}

/**
 * The read-only leg. It **writes nothing on either machine** and never prompts: every later leg's
 * decision — skip, prompt, refuse — is made from what this one reports.
 *
 * The remote's config root is READ here (`herdr plugin config-dir`, the same question
 * `cli/context.ts` asks locally) rather than computed from a path we guessed: `crew add` must not
 * assume a path it did not observe.
 */
export function probeScript(opts: { readonly path: string | null; readonly port: number }): string {
  // `<dir>/current` is in BOTH lists because an install.sh member keeps its Collie behind that
  // symlink, never at the directory the operator names — so a probe that looked only at `<path>`
  // reported "no Collie here" about a machine that has one (#248).
  const named = opts.path === null ? null : opts.path.replace(/\/+$/, "");
  const candidates =
    named === null
      ? `"$HOME/.collie" "$HOME/collie" "$HOME/.local/share/collie/current" "$HOME"/.config/herdr/plugins/github/*/ "$HOME"/.config/herdr/plugins/local/*/`
      : `${shqPath(named)} ${shqPath(`${named}/current`)}`;
  return [
    "set -u",
    "umask 077",
    TOOL_LOOKUP,
    `say() { printf '${PROBE_PREFIX}%s=%s\\n' "$1" "$2"; }`,
    'GIT=$(collie_tool git) || GIT=""',
    'BUN=$(collie_tool bun) || BUN=""',
    'HERDR=$(collie_tool herdr) || HERDR=""',
    'HC=$(collie_tool hc) || HC=""',
    'TS=$(collie_tool tailscale) || TS=""',
    // The release route's three tools, resolved the same way. A member installed from a release
    // needs `curl`, `tar` and a sha256 tool and needs neither `git` nor `bun` — so both sets are
    // read here and the route decides which of them is a prerequisite (#248).
    'CURL=$(collie_tool curl) || CURL=""',
    'TAR=$(collie_tool tar) || TAR=""',
    'SHA=$(collie_tool sha256sum) || SHA=$(collie_tool shasum) || SHA=""',
    'say home "$HOME"',
    'say git "$GIT"',
    'say bun "$BUN"',
    'say herdr "$HERDR"',
    'say curl "$CURL"',
    'say tar "$TAR"',
    'say sha256 "$SHA"',
    // The Herdr core, read as three facts. Whether a core runs is read from its SOCKET FILE, where
    // `hc` would dial (`defaultHcSocket`, `bridge/mux/herdr-core/client.ts`), and never asked of
    // `hc server status`: on Linux that verb STARTS a stopped core (hc 0.1.17, seen 2026-11-03 in the
    // VM lab, a stale socket included), and leg 1 starts nothing. The socket file is also the
    // evidence the member's own `_mux-probe` reads in leg 3, so the two cannot disagree.
    'HCVERSION=""; HCCORE=""',
    'if [ -n "$HC" ]; then',
    `  HCVERSION=$("$HC" --version 2>/dev/null | head -n 1 | tr -d '\\r') || HCVERSION=""`,
    '  _hs=${HC_SESSION:-default}',
    '  if [ -n "${HC_SOCKET:-}" ]; then HCSOCK=$HC_SOCKET',
    '  elif [ -n "${XDG_RUNTIME_DIR:-}" ]; then HCSOCK="$XDG_RUNTIME_DIR/herdr-core/$_hs.sock"',
    '  elif [ -d "/run/user/$(id -u 2>/dev/null)" ]; then HCSOCK="/run/user/$(id -u)/herdr-core/$_hs.sock"',
    '  else HCSOCK="${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/$_hs/$_hs.sock"; fi',
    '  if [ -e "$HCSOCK" ]; then HCCORE=live; else HCCORE=down; fi',
    "fi",
    'say hc "$HC"',
    'say hcversion "$HCVERSION"',
    'say hccore "$HCCORE"',
    // The config root, asked for rather than assumed. An empty answer from Herdr is reported as
    // empty and the verb stops legibly. A host with no `herdr` and an `hc` has no Herdr to ask, so
    // it takes the rule a binary install takes there (`resolveConfigDir`, `cli/context.ts`, with no
    // Herdr answer): the injected dir, else Herdr's conventional dir when it holds a `.env`, else
    // Collie's own `~/.config/collie` — the dir the bridge on that machine will read.
    'CFG=""; CFGSOURCE=""',
    'if [ -n "$HERDR" ]; then',
    `  CFG=$("$HERDR" plugin config-dir ${shq(PLUGIN_ID)} 2>/dev/null | head -n 1 | tr -d '\\r') || CFG=""`,
    "  CFGSOURCE=herdr",
    'elif [ -n "$HC" ]; then',
    "  CFGSOURCE=default",
    '  if [ -n "${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then CFG=$HERDR_PLUGIN_CONFIG_DIR',
    `  elif [ -f "$HOME/.config/herdr/plugins/config/${PLUGIN_ID}/.env" ]; then CFG="$HOME/.config/herdr/plugins/config/${PLUGIN_ID}"`,
    '  else CFG="$HOME/.config/collie"; fi',
    "fi",
    'say configdir "$CFG"',
    'say configsource "$CFGSOURCE"',
    // `COLLIE_MUX` is read exactly as the bind is, and from the same file: it is the value a
    // SUPERVISED bridge there reads (`EnvironmentFile=`), so a member that already names one is one
    // this verb has nothing to decide about.
    'ENVHOST=""; ENVPORT=""; ENVMUX=""; ENVINSTANCE=""',
    'if [ -n "$CFG" ] && [ -f "$CFG/.env" ]; then',
    '  ENVHOST=$(sed -n "s/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}COLLIE_HOST=//p" "$CFG/.env" | tail -n 1 | tr -d "\\"\'\\r")',
    '  ENVPORT=$(sed -n "s/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}COLLIE_PORT=//p" "$CFG/.env" | tail -n 1 | tr -d "\\"\'\\r")',
    '  ENVMUX=$(sed -n "s/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}COLLIE_MUX=//p" "$CFG/.env" | tail -n 1 | tr -d "\\"\'\\r")',
    '  ENVINSTANCE=$(sed -n "s/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}COLLIE_INSTANCE=//p" "$CFG/.env" | tail -n 1 | tr -d "\\"\'\\r")',
    "fi",
    'say envhost "$ENVHOST"',
    'say envport "$ENVPORT"',
    'say envmux "$ENVMUX"',
    'say envinstance "$ENVINSTANCE"',
    // An existing checkout, by the only marker that proves it is one of ours.
    'CHECKOUT=""',
    `for _d in ${candidates}; do`,
    '  _d=${_d%/}',
    '  [ -f "$_d/herdr-plugin.toml" ] || continue',
    '  grep -q "herdr\\.collie" "$_d/herdr-plugin.toml" 2>/dev/null || continue',
    '  CHECKOUT="$_d"',
    "  break",
    "done",
    'say checkout "$CHECKOUT"',
    // WHICH KIND of Collie that is, as two shapes on disk rather than one opinion: a `.git` beside
    // it, and the `<dir>/current` + `<dir>/versions` layout `scripts/install.sh` lays down. The two
    // take different code — a commit and a release tag — and a member that takes neither is told so
    // rather than written over.
    'CHECKOUTGIT=""; INSTALLROOT=""',
    'if [ -n "$CHECKOUT" ]; then',
    '  if [ -e "$CHECKOUT/.git" ]; then CHECKOUTGIT=yes; else CHECKOUTGIT=no; fi',
    '  case "$CHECKOUT" in',
    '    */current)',
    '      _r=${CHECKOUT%/current}',
    '      if [ -d "$_r/versions" ]; then INSTALLROOT="$_r"; fi',
    "      ;;",
    "  esac",
    "fi",
    'say checkoutgit "$CHECKOUTGIT"',
    'say installroot "$INSTALLROOT"',
    'COMMIT=""; DIRTY=""; DIRTYFILES=""; BRANCH=""; VERSION=""',
    'if [ -n "$CHECKOUT" ] && [ -n "$GIT" ]; then',
    '  COMMIT=$("$GIT" -C "$CHECKOUT" rev-parse HEAD 2>/dev/null) || COMMIT=""',
    '  BRANCH=$("$GIT" -C "$CHECKOUT" symbolic-ref -q --short HEAD 2>/dev/null) || BRANCH=""',
    '  if [ -n "$COMMIT" ]; then',
    // Untracked files are not work a checkout would discard: `checkout --detach` keeps them, and the
    // machine config `~/.collie/config.toml` sits in this very folder when the checkout is `~/.collie`.
    // The same rule as `treeCheck` in update-check.ts.
    '    DIRTYFILES=$("$GIT" -C "$CHECKOUT" status --porcelain --untracked-files=no 2>/dev/null | head -n 5 | tr "\\n" " ")',
    '    if [ -n "$DIRTYFILES" ]; then DIRTY=yes; else DIRTY=no; fi',
    "  fi",
    "fi",
    'if [ -n "$CHECKOUT" ] && [ -x "$CHECKOUT/bin/collie" ]; then',
    '  VERSION=$("$CHECKOUT/bin/collie" version 2>/dev/null | head -n 1) || VERSION=""',
    "fi",
    'say commit "$COMMIT"',
    'say branch "$BRANCH"',
    'say dirty "$DIRTY"',
    'say dirtyfiles "$DIRTYFILES"',
    'say version "$VERSION"',
    // The address the LEAD will dial. Read off the remote; asked of the operator only when the
    // remote cannot answer. This is the single value that closes the provisional-member trap.
    'ADDR=""',
    'if [ -n "$TS" ]; then ADDR=$("$TS" ip -4 2>/dev/null | head -n 1) || ADDR=""; fi',
    'say address "$ADDR"',
    // The port, probed BEFORE anything is installed rather than discovered at first start.
    //
    // ── WHAT THIS ANSWER IS, AND WHAT IT IS NOT (Q2) ─────────────────────────
    // One `ss -ltn` at one instant. `busy` is therefore a fact — something WAS listening — and the
    // negative is only "nothing was listening just now", which is why the operator is told it in
    // those words rather than as `free`.
    //
    // The case that exposed the gap: a Collie whose unit crash-loops on a five-second timer is
    // absent from `ss` for most of every cycle, so the honest instantaneous answer is "nothing
    // listening" and the durable answer is "occupied by a service that keeps coming back".
    //
    // **Collie cannot close that gap from here, and does not pretend to.** "Refused now but a unit
    // is active" is not a remote observation: it needs the far machine's supervisor, and which
    // supervisor that is (systemd user, launchd, unsupervised) is exactly what `crew add` has not
    // yet decided at probe time — it is decided by the install leg, after this. Sampling the port
    // repeatedly would only lengthen the coin flip. So the limitation is stated, not papered over;
    // a genuine collision still surfaces at first start, which is where the supervisor is known.
    "PORTSTATE=unknown",
    'SS=$(collie_tool ss) || SS=""',
    'NETSTAT=$(collie_tool netstat) || NETSTAT=""',
    'LISTEN=""',
    'if [ -n "$SS" ]; then LISTEN=$("$SS" -ltn 2>/dev/null) || LISTEN=""',
    'elif [ -n "$NETSTAT" ]; then LISTEN=$("$NETSTAT" -ltn 2>/dev/null) || LISTEN=""; fi',
    'if [ -n "$LISTEN" ]; then',
    `  if printf '%s\\n' "$LISTEN" | grep -q "[:.]${opts.port}[[:space:]]"; then PORTSTATE=busy; else PORTSTATE=free; fi`,
    "fi",
    'say port "$PORTSTATE"',
    "say probe ok",
    "",
  ].join("\n");
}

// ── Leg 2 — install ──────────────────────────────────────────────────────────

const INSTALL_PREFIX = "collie-install:";

/** The exit code of a leg the member's install lock refused; its stderr names the holder. */
export const LOCK_HELD_EXIT = 29;

/**
 * THE MEMBER'S INSTALL LOCK, taken by a leg that changes its files or restarts onto them (round 6 of
 * the update scope fix, R1): the member's own binary under `base` takes it with this shell's pid as
 * the holder (`collie _install-lock`, `cli/install-lock.ts`), and the `collie_unlock` the leg's EXIT
 * trap runs drops it. Refused: the holder's sentence on stderr, exit {@link LOCK_HELD_EXIT}, nothing
 * changed.
 *
 * THE ANSWERS OF `take` (round 7, point 6): 0 holds it; 75 is the holder's refusal; 2 is a binary older
 * than the verb (it knows no lock, and no instance of its install writes one), so the leg goes on with
 * none, as no binary at all (a first clone) does. Any other code is a lock that could not be made or
 * written, and the leg refuses with the same exit, nothing changed: what `collie update` does when
 * `takeInstallLock` throws (its `run` in `cli/program.ts` prints the error, exit 1, before any write).
 *
 * THE HEARTBEAT (round 7, point 3): `collie_beat` before each step rewrites the entry's `at`
 * (`_install-lock beat`), so the two limits count from the last step, not the take; `collie_beat <pid>`
 * also records the build's own process as `child`, so the lock holds while a build lives that
 * outlived its ssh. A failed beat is ignored. `collie_unlock` leaves the lock to that child while it
 * still runs. Plain POSIX `sh`: functions, `"$@"`, `$!`, `wait` and `kill -0`, the same in `dash` and
 * `bash`.
 */
function installLockLines(base: string, instance: string): string[] {
  return [
    `LOCKED=""`,
    `BUILD=""`,
    `for _c in "${base}/current/bin/collie" "${base}/bin/collie"; do`,
    '  if [ -x "$_c" ]; then',
    "    set +e",
    `    HELD=$("$_c" _install-lock take "$$" ${shq(instance)} 2>/dev/null)`,
    "    RC=$?",
    "    set -e",
    `    if [ "$RC" -eq ${INSTALL_LOCK_HELD_EXIT} ]; then echo "error: $HELD; nothing was changed" >&2; exit ${LOCK_HELD_EXIT}; fi`,
    '    if [ "$RC" -eq 0 ]; then LOCKED=yes',
    `    elif [ "$RC" -ne 2 ]; then echo "error: \${HELD:-could not take the install lock (exit $RC)}; nothing was changed" >&2; exit ${LOCK_HELD_EXIT}; fi`,
    "    break",
    "  fi",
    "done",
    "collie_lockverb() {",
    `  for _c in "${base}/current/bin/collie" "${base}/bin/collie"; do`,
    '    if [ -x "$_c" ]; then "$_c" _install-lock "$@" >/dev/null 2>&1 || true; return 0; fi',
    "  done",
    "}",
    "collie_beat() {",
    '  [ -n "$LOCKED" ] || return 0',
    '  collie_lockverb beat "$$" "$@"',
    "}",
    "collie_unlock() {",
    '  [ -n "$LOCKED" ] || return 0',
    '  if [ -n "$BUILD" ] && kill -0 "$BUILD" 2>/dev/null; then return 0; fi',
    '  collie_lockverb release "$$"',
    "}",
  ];
}

/**
 * The holder's sentence a leg the lock refused printed ({@link LOCK_HELD_EXIT}): "the instance collie-next of
 * this install is updating", or the reason the lock could not be written there.
 */
export function heldSentenceOf(stderr: string): string {
  const said = errorLine(stderr).replace(/^error:\s*/, "").replace(/; nothing was changed$/, "");
  return said === "" ? "another instance of its install is updating" : said;
}

/** The two traps of a leg that holds the lock: cleanup on EXIT only, and a signal that ends the leg. */
function lockTraps(cleanup: string): string[] {
  return [`trap '${cleanup}' EXIT`, "trap 'exit 143' INT TERM"];
}

/**
 * Unbundle the lead's own commit and build it with the shim's own bootstrap.
 *
 * The bundle **is** the commit (ADR 0015 (b)), so version pinning is structural: there is no ref to
 * resolve and no window in which a branch moved. The build is `bun run cli/main.ts build` — the same
 * mechanism `scripts/collie-ctl.sh` runs on a checkout with no binary, never a second build path —
 * and the post-install version is re-read and required to match, or this leg fails hard and leaves
 * the checkout exactly where it is.
 */
export function installScript(opts: {
  readonly root: string;
  readonly commit: string;
  readonly version: string;
  /** The `owner/repo` updates come from — the member's `origin` is set to it. */
  readonly repo?: string;
  /** The member's instance this leg updates, as its install lock names it. */
  readonly instance?: string;
}): string {
  const repo = opts.repo ?? DEFAULT_UPDATE_REPO;
  return [
    "set -eu",
    "umask 077",
    TOOL_LOOKUP,
    'GIT=$(collie_tool git) || { echo "error: no git on this machine" >&2; exit 20; }',
    'BUN=$(collie_tool bun) || { echo "error: no bun on this machine" >&2; exit 21; }',
    `ROOT=${shqPath(opts.root)}`,
    `COMMIT=${shq(opts.commit)}`,
    `EXPECT=${shq(opts.version)}`,
    // `originMatches` also accepts a COLLIE_UPDATE_REPO spelled as a URL or path; that goes verbatim.
    `ORIGIN=${shq(/^[^/:\s]+\/[^/:\s]+$/.test(repo) ? `https://github.com/${repo}.git` : repo)}`,
    ...installLockLines("$ROOT", opts.instance ?? "default"),
    'WORK=$(mktemp -d "${TMPDIR:-/tmp}/collie-add.XXXXXX")',
    ...lockTraps('collie_unlock; rm -rf "$WORK"'),
    // BSD and GNU `base64` disagree on the decode flag; ask rather than guess.
    `if printf '' | base64 -d >/dev/null 2>&1; then B64D="base64 -d"; else B64D="base64 -D"; fi`,
    // tmp → verify → rename, for every file this leg lands.
    `$B64D > "$WORK/bundle.part" <<'${PAYLOAD_EOF}'`,
    STDIN_MARKER,
    PAYLOAD_EOF,
    // `git bundle verify` refuses to run outside a repository, and cwd here is the remote user's
    // $HOME over `ssh host /bin/sh -s` — generally not one. A scratch repo gives it *a* repository;
    // an empty one suffices only because the pushed bundle is complete (a bundle of HEAD, no prereqs).
    '"$GIT" init -q "$WORK/verify"',
    'VMSG=$("$GIT" -C "$WORK/verify" bundle verify "$WORK/bundle.part" 2>&1 >/dev/null) || { echo "error: the pushed bundle did not verify: $VMSG" >&2; exit 22; }',
    'mv "$WORK/bundle.part" "$WORK/bundle"',
    "collie_beat",
    'if [ -d "$ROOT/.git" ]; then',
    // A lead on a shallow checkout (every Herdr-managed install, ADR 0006) bundles its commit
    // without the parent, and a bundle carries no shallow marker, so this fetch refuses whenever
    // the member lacks that parent. Unbundling stores the same objects without the connectivity
    // check; the pin is unchanged, because the checkout below still names the lead's commit.
    '  if ! "$GIT" -C "$ROOT" fetch --no-tags --update-shallow "$WORK/bundle" HEAD 2>"$WORK/fetch.err"; then',
    '    "$GIT" -C "$ROOT" bundle unbundle "$WORK/bundle" >/dev/null 2>>"$WORK/fetch.err" || { cat "$WORK/fetch.err" >&2; echo "error: the pushed bundle could not be applied to $ROOT" >&2; exit 28; }',
    "  fi",
    '  "$GIT" -C "$ROOT" checkout --detach "$COMMIT"',
    // A checkout an earlier push cloned still names that push's deleted bundle as `origin`, which
    // `collie update` and `doctor` refuse. Any other origin is the operator's and is left alone.
    '  case "$("$GIT" -C "$ROOT" remote get-url origin 2>/dev/null || true)" in',
    '    */collie-add.*/bundle) "$GIT" -C "$ROOT" remote set-url origin "$ORIGIN" ;;',
    "  esac",
    // Never `mv` a fresh clone onto an existing non-checkout: `mv a b` when `b` is a directory puts
    // `a` INSIDE it, which would leave a working Collie at a path nothing else knows about.
    'elif [ -e "$ROOT" ]; then',
    '  echo "error: $ROOT exists and is not a git checkout — move it aside or pass --path" >&2',
    "  exit 27",
    "else",
    '  mkdir -p "$(dirname "$ROOT")"',
    '  rm -rf "$ROOT.part"',
    '  "$GIT" clone -q "$WORK/bundle" "$ROOT.part"',
    '  "$GIT" -C "$ROOT.part" checkout --detach "$COMMIT"',
    // The clone's `origin` is `$WORK/bundle`, gone when this leg exits.
    '  "$GIT" -C "$ROOT.part" remote set-url origin "$ORIGIN"',
    '  mv "$ROOT.part" "$ROOT"',
    "fi",
    // Either way the commit may now name a parent this checkout does not have. Record the commit as
    // a shallow boundary, as `git fetch --depth` would have, or git reads the history as broken
    // (`rev-list` and `fsck` fail). A checkout that has the parent is left alone, so a full clone
    // keeps its history (ADR 0006). Two costs come with the boundary. A merge that arrives with one
    // parent missing is cut as a whole, so the parent the member does hold drops out of view, though
    // not off disk. And the checkout now reads as shallow, so `collie update` there fetches with
    // `--depth 1` from then on, as it already does on a Herdr-managed checkout. The parents come off
    // the commit's own header: `git log` would try to read the very parent that is missing, fail,
    // and leave the loop with nothing to check.
    `for PARENT in $("$GIT" -C "$ROOT" cat-file commit "$COMMIT" | sed -n '/^$/q; s/^parent //p'); do`,
    '  if ! "$GIT" -C "$ROOT" cat-file -e "$PARENT^{commit}" 2>/dev/null; then',
    '    grep -qx "$COMMIT" "$ROOT/.git/shallow" 2>/dev/null || printf \'%s\\n\' "$COMMIT" >> "$ROOT/.git/shallow"',
    "    break",
    "  fi",
    "done",
    'GOT=$("$GIT" -C "$ROOT" rev-parse HEAD)',
    '[ "$GOT" = "$COMMIT" ] || { echo "error: checkout is at $GOT, expected $COMMIT" >&2; exit 23; }',
    // The shim's bootstrap, verbatim in mechanism: prepend Bun's own directory and build from source.
    'BUNDIR=$(dirname "$BUN")',
    // In the background, so its own pid is known and goes into the lock as `child`: the lock then holds
    // while the build runs, also after the ssh that started it died (round 7, point 3).
    '( cd "$ROOT" && PATH="$BUNDIR:$PATH" exec "$BUN" run cli/main.ts build ) &',
    "BUILD=$!",
    'collie_beat "$BUILD"',
    'wait "$BUILD" || { echo "error: the build failed on this machine" >&2; exit 24; }',
    "collie_beat",
    '[ -x "$ROOT/bin/collie" ] || { echo "error: the build left no binary at $ROOT/bin/collie" >&2; exit 25; }',
    'VERSION=$("$ROOT/bin/collie" version | head -n 1)',
    // Prefix rather than equality: `collie version` appends the build stamp's sha, which the lead's
    // own string carries too only when the lead is built from the very commit it is pushing.
    'case "$VERSION" in',
    '  "$EXPECT"*) ;;',
    '  *) echo "error: installed $VERSION, expected $EXPECT" >&2; exit 26 ;;',
    "esac",
    `printf '${INSTALL_PREFIX}root=%s\\n${INSTALL_PREFIX}version=%s\\n' "$ROOT" "$VERSION"`,
    "",
  ].join("\n");
}

/**
 * Leg 2 as a **step**: push the bundle and build it, wording nothing.
 *
 * `version` is what the far machine reported after building — `null` when it answered something this
 * build cannot read, which is a different failure from a build that exited nonzero and is left for
 * the caller to say so in its own words.
 */
export async function runInstall(
  runner: RemoteRunner,
  opts: { readonly root: string; readonly commit: string; readonly version: string; readonly repo?: string; readonly instance?: string },
  bundle: string,
): Promise<{ readonly result: RemoteResult; readonly version: string | null }> {
  const result = await runner.run(installScript(opts), bundle);
  const built = /^collie-install:version=(.+)$/m.exec(result.stdout);
  return { result, version: built === null ? null : built[1]!.trim() };
}

/**
 * Lay the release the LEAD runs down on the member, with Collie's own installer.
 *
 * THE SECOND ROUTE INTO A MEMBER, and the one a lead with no commit takes (#248). ADR 0015 (b)
 * refused a release fetch for the bundle route on two counts, and both are answered here rather than
 * argued away: a binary lead's members already fetch GitHub to level themselves (ADR 0016 addendum),
 * and a release TAG pins exactly — the installer verifies the payload's sha256 against the release's
 * own manifest, and this leg re-reads `collie version` afterwards and requires it to match.
 *
 * **The installer is a payload, not a fetch.** It rides the same quoted heredoc the bundle and the
 * enrollment token ride, out of the lead's own binary (`cli/installer-embed.ts`), so the far machine
 * runs the script this build shipped and never `curl … | sh`. `COLLIE_TAG` is set, which is the one
 * way past the installer's api.github.com call — so no GitHub token matters here, and no tag is
 * resolved on the far side.
 *
 * Its own output goes to stderr: this leg's stdout carries the two marker lines and nothing else,
 * and the installer's `die` text lands where the caller quotes from.
 */
export function installReleaseScript(opts: {
  readonly installRoot: string;
  readonly tag: string;
  readonly repo: string;
  readonly version: string;
  /** The member's instance this leg updates, as its install lock names it. */
  readonly instance?: string;
}): string {
  return [
    "set -eu",
    "umask 077",
    TOOL_LOOKUP,
    // The installer looks its three tools up on `PATH`, and `ssh host /bin/sh -s` has the bare
    // system one — which is the environment `collie_tool` exists for. Resolve them here, where a
    // missing one is a legible exit code, and put their directories in front of PATH for the child.
    'CURL=$(collie_tool curl) || { echo "error: no curl on this machine" >&2; exit 20; }',
    'TAR=$(collie_tool tar) || { echo "error: no tar on this machine" >&2; exit 21; }',
    'SHA=$(collie_tool sha256sum) || SHA=$(collie_tool shasum) || { echo "error: no sha256 tool on this machine" >&2; exit 22; }',
    'PATH="$(dirname "$CURL"):$(dirname "$TAR"):$(dirname "$SHA"):$PATH"',
    "export PATH",
    `DIR=${shqPath(opts.installRoot)}`,
    `EXPECT=${shq(opts.version)}`,
    ...installLockLines("$DIR", opts.instance ?? "default"),
    'WORK=$(mktemp -d "${TMPDIR:-/tmp}/collie-add.XXXXXX")',
    ...lockTraps('collie_unlock; rm -rf "$WORK"'),
    // Raw text, not base64: `composeStdin` refuses a payload that could close this heredoc, so the
    // bytes below are the script this build embeds and nothing else.
    `cat > "$WORK/install.sh" <<'${PAYLOAD_EOF}'`,
    STDIN_MARKER,
    PAYLOAD_EOF,
    // `/bin/sh` absolute, which is the very shell this leg is already running under.
    // The installer is this route's build: its pid goes into the lock as `child`, as the bundle leg's.
    `COLLIE_DIR="$DIR" COLLIE_UPDATE_REPO=${shq(opts.repo)} COLLIE_TAG=${shq(opts.tag)} /bin/sh "$WORK/install.sh" 1>&2 &`,
    "BUILD=$!",
    'collie_beat "$BUILD"',
    // Its own exit code, as `set -e` gave it when it ran in front.
    'wait "$BUILD" || exit $?',
    "collie_beat",
    'ROOT="$DIR/current"',
    '[ -x "$ROOT/bin/collie" ] || { echo "error: the install left no binary at $ROOT/bin/collie" >&2; exit 25; }',
    'VERSION=$("$ROOT/bin/collie" version | head -n 1)',
    // Prefix rather than equality, for the same reason the bundle leg uses one: `collie version`
    // appends the build stamp's sha.
    'case "$VERSION" in',
    '  "$EXPECT"*) ;;',
    '  *) echo "error: installed $VERSION, expected $EXPECT" >&2; exit 26 ;;',
    "esac",
    `printf '${INSTALL_PREFIX}root=%s\\n${INSTALL_PREFIX}version=%s\\n' "$ROOT" "$VERSION"`,
    "",
  ].join("\n");
}

/**
 * Leg 2 on the release route as a **step**: send the installer, run it pinned to the tag, wording
 * nothing. The same `{ result, version }` shape {@link runInstall} returns, so the caller's success
 * and failure handling is one piece of code for both routes.
 */
export async function runInstallRelease(
  runner: RemoteRunner,
  opts: {
    readonly installRoot: string;
    readonly tag: string;
    readonly repo: string;
    readonly version: string;
    readonly instance?: string;
  },
  installer: string,
): Promise<{ readonly result: RemoteResult; readonly version: string | null }> {
  const result = await runner.run(installReleaseScript(opts), installer);
  const built = /^collie-install:version=(.+)$/m.exec(result.stdout);
  return { result, version: built === null ? null : built[1]!.trim() };
}

/**
 * `collie restart` on the far machine — the step `crew update` needs and `crew add` does not.
 *
 * A fresh peer is restarted by its own `collie join` (every membership verb restarts on the machine
 * it ran on); an ALREADY-enrolled peer that was just rebuilt has a running bridge holding the old
 * code, and only its own service manager can move it. So this is the far side's own verb, run there,
 * exactly as an operator sitting at that machine would run it — never `systemctl` spelled out here,
 * which would guess a unit name this side has no business knowing (CLAUDE.md).
 */
export function restartScript(root: string, instance = "default"): string {
  return [
    "set -eu",
    `ROOT=${shqPath(root)}`,
    // A restart onto new files is a write to the install as much as the build is (R1): under the lock.
    ...installLockLines("$ROOT", instance),
    ...lockTraps("collie_unlock"),
    "collie_beat",
    '"$ROOT/bin/collie" restart',
    "",
  ].join("\n");
}

// ── The far side's own update record ─────────────────────────────────────────

/**
 * `collie update --status --json` on the far machine — how the health gate of a crew update finds
 * out WHY a member did not come back (M15/06).
 *
 * **No `curl`, and no port dialled from here.** The member's `/api/health` is answered by the member
 * itself, so the honest way to ask across a machine boundary is the member's own binary, run over
 * the ssh the operator already authenticated (ADR 0016). A staged install keeps the live binary
 * under `current/`; a Herdr-managed checkout advances in place and has only `bin/collie`. Both are
 * tried, in that order, because the first one that exists is the one that is running.
 *
 * Exit 66 = no Collie binary at that path, which is the same code {@link remoteCheckScript} uses for
 * the same fact.
 */
export function updateStatusScript(root: string): string {
  return [
    "set -u",
    `ROOT=${shqPath(root)}`,
    'for _c in "$ROOT/current/bin/collie" "$ROOT/bin/collie"; do',
    '  if [ -x "$_c" ]; then exec "$_c" update --status --json; fi',
    "done",
    "exit 66",
    "",
  ].join("\n");
}

/**
 * The run record inside whatever the far side printed, or null.
 *
 * Null covers three cases that are one answer to the caller: no binary there, a Collie old enough
 * not to know `--status`, and a machine that has never run an update (`--status --json` prints
 * `null`). None of them is evidence about the update that just ran, so none of them may be read as
 * a diagnosis.
 */
export function parseRemoteRun(stdout: string): UpdateRun | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return parseUpdateRun(stdout.slice(start, end + 1));
}

/** {@link updateStatusScript} as a step: run it, and read what came back. */
export async function runUpdateStatus(
  runner: RemoteRunner,
  root: string,
): Promise<{ readonly result: RemoteResult; readonly run: UpdateRun | null }> {
  const result = await runner.run(updateStatusScript(root));
  return { result, run: parseRemoteRun(result.stdout) };
}

// ── Leg 3 — configure ────────────────────────────────────────────────────────

/**
 * Write the peer's `.env` atomically, preserving every value Collie did not set.
 *
 * **No front door is created here, ever** (ADR 0013, §3): no `tailscale serve` mapping and no
 * ownership record. A peer publishes nothing, and `join` on the far side tears down any mapping it
 * can prove is its own.
 */
export function configureScript(opts: {
  readonly configDir: string;
  readonly host: string;
  readonly port: number;
  /**
   * The multiplexer the LEAD decided this member should drive, or null to write none.
   *
   * Null is the ordinary case and the script is then byte-identical to the one before this option
   * existed: a member that already names one, or that runs exactly one and will pick it itself at
   * first start, has nothing to be written here (leg 3, {@link muxChoice}).
   */
  readonly mux: string | null;
  readonly instance: string | null;
}): string {
  const keys = [
    "COLLIE_HOST",
    "COLLIE_PORT",
    ...(opts.mux === null ? [] : ["COLLIE_MUX"]),
    ...(opts.instance === null ? [] : ["COLLIE_INSTANCE"]),
  ];
  return [
    "set -eu",
    "umask 077",
    `CFG=${shq(opts.configDir)}`,
    'mkdir -p "$CFG"',
    'ENVFILE="$CFG/.env"',
    'TMP="$ENVFILE.collie-add.$$"',
    `trap 'rm -f "$TMP"' EXIT INT TERM`,
    ': > "$TMP"',
    'chmod 600 "$TMP"',
    `KEYS='${keys.join("|")}'`,
    'if [ -f "$ENVFILE" ]; then',
    '  grep -v -E "^[[:space:]]*(export[[:space:]]+)?($KEYS)=" "$ENVFILE" >> "$TMP" || true',
    "fi",
    `printf 'COLLIE_HOST=%s\\n' ${shq(opts.host)} >> "$TMP"`,
    `printf 'COLLIE_PORT=%s\\n' ${shq(String(opts.port))} >> "$TMP"`,
    ...(opts.mux === null ? [] : [`printf 'COLLIE_MUX=%s\\n' ${shq(opts.mux)} >> "$TMP"`]),
    ...(opts.instance === null
      ? []
      : [`printf 'COLLIE_INSTANCE=%s\\n' ${shq(opts.instance)} >> "$TMP"`]),
    // Verify before the rename: an empty file here would be a peer with no bind at all.
    '[ -s "$TMP" ] || { echo "error: refusing to write an empty .env" >&2; exit 30; }',
    'mv "$TMP" "$ENVFILE"',
    `printf 'collie-configure:env=%s\\n' "$ENVFILE"`,
    "",
  ].join("\n");
}

/**
 * The member's own `COLLIE_INSTANCE` line in `<configDir>/.env`, read the way leg 1 reads its other
 * values, or `""`. A separate read, asked only for `crew add --instance collie`, so leg 1's script stays
 * byte for byte what it was.
 */
export function instanceLineScript(configDir: string): string {
  return [
    `CFG=${shq(configDir)}`,
    'V=""',
    'if [ -f "$CFG/.env" ]; then',
    '  V=$(sed -n "s/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}COLLIE_INSTANCE=//p" "$CFG/.env" | tail -n 1 | tr -d "\\"\'\\r")',
    "fi",
    'printf \'collie-instance-line=%s\\n\' "$V"',
    "",
  ].join("\n");
}

/** The line's value, `""` for none, or null when the member did not answer the read. */
async function memberInstanceLine(runner: RemoteRunner, configDir: string): Promise<string | null> {
  const answer = await runner.run(instanceLineScript(configDir));
  const line = answer.stdout.split("\n").find((one) => one.startsWith("collie-instance-line="));
  return answer.code !== 0 || line === undefined ? null : line.slice("collie-instance-line=".length).trim();
}

/**
 * Ask the member which multiplexers are running on it — with the member's OWN binary.
 *
 * The same shape {@link membershipScript} has, and for the same reason: leg 2 has just installed
 * this very build there, so the far side knows the verb and answers in a format this build wrote.
 * A POSIX copy of the probe would be a second answer to the question `cli/mux.ts` already owns, and
 * it would go stale the first time a fourth multiplexer is registered (`cli/mux-probe.ts`).
 *
 * Read-only on the far machine: `_mux-probe` starts nothing and writes nothing.
 */
export function muxProbeScript(root: string): string {
  return [
    "set -eu",
    `ROOT=${shqPath(root)}`,
    '"$ROOT/bin/collie" _mux-probe',
    "",
  ].join("\n");
}

// ── Leg 4 — enroll ───────────────────────────────────────────────────────────

/** Read the remote's own crew view, so an already-enrolled machine is never re-enrolled. */
export function membershipScript(root: string): string {
  return [
    "set -eu",
    `ROOT=${shqPath(root)}`,
    '"$ROOT/bin/collie" crew status --no-probe',
    "",
  ].join("\n");
}

/** What `crew status --no-probe` says about the far machine, as this build reads it. */
export interface RemoteMembership {
  /** The crew id it belongs to, or null when it is solo. */
  readonly packId: string | null;
  readonly crewName: string | null;
  readonly memberId: string | null;
}

/**
 * Parse the far side's `crew status`. It is the SAME build — leg 2 just installed this very commit
 * there — so the format is known rather than guessed; a shape this build cannot read is still the
 * third error family and fails rather than assuming solo.
 */
export function parseMembership(stdout: string): RemoteMembership | null {
  if (/^mode: solo\b/m.test(stdout)) return { packId: null, crewName: null, memberId: null };
  // BOTH labels. This build prints `crew   <name>  (<id>)`; a 1.6.0 machine prints `crew   …` and is
  // exactly the machine this verb meets during a staged rollout (M24). One regex reads either.
  const crew = /^(?:crew|crew) {3}(.+?) {2}\((.+?)\)\s*$/m.exec(stdout);
  const self = /^self {3}(\S+)/m.exec(stdout);
  if (crew === null) return null;
  return { packId: crew[2]!.trim(), crewName: crew[1]!.trim(), memberId: self?.[1] ?? null };
}

/**
 * `collie join <lead-address> -` on the far machine, with the token on stdin.
 *
 * The token never reaches argv, an environment variable or a file this verb writes (§8.3) — it is
 * spliced into a quoted heredoc, so it exists only in the ssh stream and in the shell's heredoc
 * buffer. `--insecure` is never passed on the operator's behalf: the far side refuses `http://`
 * exactly as it would for a hand-typed join — and since F9 this verb no longer LETS that refusal be
 * the one the operator meets, because it arrived after the far machine had already been rebuilt.
 * {@link leadAddressRefusal} takes the same decision from the lead's own argv, before leg 1.
 */
export function enrollScript(opts: {
  readonly root: string;
  readonly leadAddress: string;
  readonly peerAddress: string;
  readonly label: string | null;
}): string {
  const args = [
    "join",
    opts.leadAddress,
    "-",
    "--address",
    opts.peerAddress,
    ...(opts.label === null ? [] : ["--label", opts.label]),
  ];
  return [
    "set -eu",
    `ROOT=${shqPath(opts.root)}`,
    `exec "$ROOT/bin/collie" ${args.map(shq).join(" ")} <<'${PAYLOAD_EOF}'`,
    STDIN_MARKER,
    PAYLOAD_EOF,
    "",
  ].join("\n");
}

// ── The verb ─────────────────────────────────────────────────────────────────

/** `crew add`'s seams: the crew verbs' set, plus a transport, two prompts and the bundle. */
export interface CrewAddDeps extends CrewDeps {
  /** The ONE thing in `cli/` that spawns ssh, injected so no test ever does. */
  remote(host: string): RemoteRunner;
  /**
   * The `[y/N]`, behind a seam. `null` means "nobody is there to ask".
   *
   * A promise is allowed because the rich path answers it INSIDE the ink app — a keypress, not a
   * blocking read — while the plain path is still Bun's synchronous `confirm()`. Both spellings are
   * assignable, so a test can keep handing over a plain boolean.
   */
  confirm(question: string): boolean | null | Promise<boolean | null>;
  /** The free-text ask, behind the same seam and for the same reason. */
  prompt(question: string): string | null | Promise<string | null>;
  /**
   * Is stdin a terminal someone can answer on? Absent reads as yes, which is every test's world.
   * Read for one purpose: a host PICKED from the list is never added on a confirm nobody can see,
   * so with no terminal every such confirm reads as No before a byte goes over ssh.
   */
  terminal?(): boolean;
  /**
   * `git bundle create - <commit>`, base64-encoded. `null` when git refused.
   *
   * It is handed the `Io` to complain through rather than closing over one: on the rich path the
   * verb's writer is the surface, and a seam that had captured the process's own `Io` would print
   * git's stderr straight through the middle of a frame.
   */
  gitBundle(commit: string, io: Io): Promise<string | null>;
  /**
   * Re-read the trust store from disk. The lead's enrollment is written by its RUNNING BRIDGE, in
   * another process, so this process's cached copy cannot see it (`TrustStore.load` reads once).
   */
  reload(): Promise<TrustStoreData | null>;
  /**
   * Where every line this verb says goes as STRUCTURE (`cli/render.ts`). Absent ⇒ the plain replay,
   * which is what every existing caller and every golden gets.
   */
  emit?(event: AddEvent): void;
  /**
   * THIS lead's own install kind, the same `classifyInstall` answer `crew update` reads. Absent ⇒
   * detected from the filesystem. Read for one question: does this lead have a commit to push.
   */
  installKind?(): InstallKind;
}

/** `CrewAddDeps` after {@link cmdCrewAdd} has resolved the sink — the shape every step below takes. */
type Wired = CrewAddDeps & { emit(event: AddEvent): void };

const USAGE = [
  "usage: collie crew add <ssh-host> [--path <remote-checkout-or-install-root>] [--port <n>]",
  // `<bare-host>`, not `<addr>`: the value becomes the member's COLLIE_HOST, and the usage line was
  // the first of the five places that said "address" while meaning "host" (F8).
  "                      [--peer-address <bare-host>] [--address <lead-address>]",
  "                      [--label <name>] [--name <crew>] [--instance <name>]",
  "                      [--mux <name>]",
];

/** Prompt copy shared by the abort path, so the non-interactive message names the real question. */
async function ask(deps: Wired, question: string): Promise<boolean | "aborted"> {
  const answer = await deps.confirm(question);
  if (answer === null) {
    deps.io.err(`error: this run is not interactive, and it would have asked: ${question}`);
    deps.io.err("       Nothing was changed. Re-run from a terminal, or resolve it on that machine first.");
    return "aborted";
  }
  return answer;
}

/**
 * `collie crew add <ssh-host>` — four legs over one connection (M7/01).
 *
 * Exit codes reuse `EXIT`'s existing meanings rather than adding a seventh: `UNREACHABLE` when ssh
 * never started or could not authenticate, `STATE` when the operator said no or remote state blocks,
 * `REFUSED` when the lead refused the token, `FAIL` for a missing prerequisite, a failed build, an
 * unreadable answer, or a member that is still provisional at the final check.
 */
export async function cmdCrewAdd(deps: CrewAddDeps, args: readonly string[]): Promise<number> {
  // Before the rich surface mounts, so the refusal is one plain line on the run's own stderr.
  if (refuseCrewOnWindows(deps)) return EXIT.FAIL;
  const surface = deps.ui?.crewAdd?.() ?? null;
  if (surface === null) {
    // The plain path is unchanged in every byte: the events are replayed as the lines they always
    // were, in the order they were emitted, through the same `Io`.
    return await crewAddRun({ ...deps, emit: deps.emit ?? ((event) => plainAdd(deps.io, event)) }, args);
  }
  // The rich path. `io`, `confirm` and `prompt` are ALL replaced for the length of the run — that is
  // the whole of the "one writer" rule (`cli/render.ts`), and it is why nothing below needs to know
  // which renderer it is talking to.
  const wired: Wired = {
    ...deps,
    io: surface.io,
    emit: surface.emit,
    confirm: surface.confirm,
    prompt: surface.prompt,
  };
  let code: number = EXIT.FAIL;
  try {
    code = await crewAddRun(wired, args);
    return code;
  } finally {
    // The last frame, always: a red verdict is the failure's headline, and the `error:` lines that
    // explain it are already on screen under the leg that failed.
    if (code !== EXIT.OK) {
      wired.emit({ kind: "verdict", ok: false, text: `crew add did not finish (exit ${code})` });
    }
    await surface.close();
  }
}

// ── The candidate picker ─────────────────────────────────────────────────────
// `collie crew add` with no target used to be a usage error. It now offers the machines this box
// already knows about and lets the operator pick one (M22/07). With a target NOTHING below runs, and
// the verb takes the same path it always did, byte for byte.
//
// NOTHING IS EVER ADDED WITHOUT THE OPERATOR PICKING IT. A candidate is a suggestion; the pick
// chooses a host, and the four-leg run — including its confirm — is unchanged from that point on.
// The merge, the mark and the rendering live in `./candidates.ts`; the two sources in
// `./ssh-config.ts` and behind `MuxAdapterFactory.hostCandidates` (ADR 0036 (c)).

/**
 * One host the operator picked, and what its row knew about it.
 *
 * `label` is the human name the row's source gave the machine (the core's `name`), which becomes the
 * member's name unless `--label` says otherwise. `source` is the first multiplexer that listed it,
 * `null` when only the ssh config did or when the host was typed. Both are `null` for a typed host.
 */
interface HostPick {
  readonly host: string;
  readonly label: string | null;
  readonly source: string | null;
  /**
   * Chosen from the candidate list. A listed host gets one confirm after its probe; a typed one does
   * not, because the name typed on the command line is the consent.
   */
  readonly listed: boolean;
  /** What ssh will dial for a listed host (`user@address`), shown at the confirm; `null` for a typed one. */
  readonly dial: string | null;
}

/** The picker's answer: the hosts to add, in the order they were named, or the exit code this run ends with. */
type Chosen = { readonly picks: readonly HostPick[] } | { readonly code: number };

/** Every provider's candidates, `ssh config` first and the multiplexers after it, in registry order. */
function candidateSources(deps: Wired, probe: HostProbe): readonly SourcedCandidates[] {
  const sources: SourcedCandidates[] = [
    {
      source: SSH_CONFIG_SOURCE,
      candidates: screenCandidates("ssh config host", sshConfigCandidates(deps.files, deps.ctx.home), probe.warn),
    },
    ...muxCandidateSources(probe),
  ];
  return sources.filter((source) => source.candidates.length > 0);
}

/** List the candidates and take the operator's pick. */
async function chooseCandidateHost(deps: Wired): Promise<Chosen> {
  const probe = candidateProbe(deps, (line) => deps.io.err(line));
  const rows = markCandidates(
    mergeCandidates(candidateSources(deps, probe), (target) => resolvedSshTarget(target, probe)),
    await leadRoster(deps, probe),
  );
  // No candidates at all is TODAY'S ANSWER, unchanged: there is nothing to offer and the operator
  // has to name a host, which is what the usage line says.
  if (rows.length === 0) {
    for (const line of USAGE) deps.io.err(line);
    return { code: EXIT.USAGE };
  }
  for (const line of renderCandidateList(rows)) deps.io.out(line);
  if (offeredCandidates(rows).length === 0) {
    deps.io.err(
      rows.some((row) => row.blocked !== null)
        ? "error: no candidate above can be added: each is already a member of this crew or cannot be added."
        : "error: every candidate above is already a member of this crew.",
    );
    for (const line of USAGE) deps.io.err(line);
    return { code: EXIT.USAGE };
  }
  const answer = deps.terminal?.() === false ? null : await deps.prompt(CANDIDATE_QUESTION);
  if (answer === null) {
    deps.io.err("error: this run is not interactive, and it would have asked which host to add.");
    deps.io.err("       Name one instead: `collie crew add <ssh-host>`.");
    return { code: EXIT.USAGE };
  }
  if (answer.trim() === "") {
    deps.io.out("Nothing was added.");
    return { code: EXIT.STATE };
  }
  const picked = pickCandidates(rows, answer);
  if (picked === null) {
    if (answer.trim() === "all") {
      deps.io.err("error: `all` has nothing to take: every candidate above may already be a member of this crew.");
      deps.io.err("       Pick a number or a name to add one anyway.");
      return { code: EXIT.USAGE };
    }
    // One refused token refuses the whole answer, and the line names that token. `refusedToken` is
    // null only for a blank answer, which was handled above, so the fallback is a guard.
    const refused = refusedToken(rows, answer) ?? { token: answer.trim(), blocked: null };
    if (refused.blocked !== null) {
      deps.io.err(`error: "${refused.token}" cannot be added: ${refused.blocked}.`);
      deps.io.err("       Pick another number, or run `collie crew add <ssh-host>` with a name ssh can reach.");
      return { code: EXIT.USAGE };
    }
    deps.io.err(`error: "${refused.token}" is not one of the candidates above.`);
    deps.io.err("       Pick a number, or run `collie crew add <ssh-host>` with the name.");
    return { code: EXIT.USAGE };
  }
  return {
    picks: picked.map((row) => ({
      host: row.target,
      label: row.label,
      // The first MULTIPLEXER that listed it: the ssh config is a file, not a source of names.
      source: row.sources.find((source) => source !== SSH_CONFIG_SOURCE) ?? null,
      listed: true,
      dial: dialedTarget(row),
    })),
  };
}

/** The refusal of one `--peer-address` for several picks. */
export const PEER_ADDRESS_SEVERAL_PICKS =
  "error: --peer-address names one machine; drop the flag, and each picked host is asked for its own address.";

/**
 * A summary line's reason: the `error:` line's text before its first ` — `, or the whole line when
 * it has none. The long reasons are wrapped over several lines, so their first line ends mid-sentence;
 * the clause before the dash is the one that names what went wrong.
 */
export function summaryReason(line: string): string {
  const dash = line.indexOf(" — ");
  return dash === -1 ? line : line.slice(0, dash);
}

/** Lines a pick's run said, kept for the summary a multi-host run ends with. */
interface RunWatch {
  readonly deps: Wired;
  /** The first `error:` line the run wrote to stderr, without its prefix; `null` when it wrote none. */
  firstError(): string | null;
  /** The member id the run's verdict named; `null` when it reached none. */
  joinedAs(): string | null;
  /** The multiplexer leg 3 decided, as the verdict carried it; `null` when none was named. */
  runsOn(): string | null;
  /** A confirm that nobody was there to answer: the run cannot continue and neither can the loop. */
  aborted(): boolean;
  /** The operator said no to the pick's own confirm: nothing was written on that host. */
  declined(): boolean;
  /** Handed to the run, which calls it when the pick's own confirm is answered no. */
  readonly onDeclined: () => void;
}

/** Watch one pick's run without changing a byte of what it prints or asks. */
function watchRun(deps: Wired): RunWatch {
  let first: string | null = null;
  let joined: string | null = null;
  let runsOn: string | null = null;
  let aborted = false;
  let declined = false;
  return {
    deps: {
      ...deps,
      io: {
        ...deps.io,
        err: (line) => {
          // Only an `error:` line is a reason. A `warn:` before it is a caveat on a run that went on.
          if (first === null && line.startsWith("error:")) first = line.replace(/^error:\s*/u, "");
          deps.io.err(line);
        },
      },
      emit: (event) => {
        if (event.kind === "verdict" && event.ok) {
          joined = /^"([^"]+)"/u.exec(event.text)?.[1] ?? joined;
          runsOn = event.runsOn ?? runsOn;
        }
        // A red line that carries its own `✗` (the stale-peer refusal) is the run's reason too.
        if (first === null && event.kind === "line" && event.stream === "err" && event.text.startsWith("✗ ")) {
          first = event.text.replace(/^✗\s*/u, "");
        }
        deps.emit(event);
      },
      confirm: async (question) => {
        const answer = await deps.confirm(question);
        if (answer === null) aborted = true;
        return answer;
      },
    },
    firstError: () => (first === null ? null : summaryReason(first)),
    joinedAs: () => joined,
    runsOn: () => runsOn,
    aborted: () => aborted,
    declined: () => declined,
    onDeclined: () => {
      declined = true;
    },
  };
}

async function crewAddRun(deps: Wired, args: readonly string[]): Promise<number> {
  const { positional, flags } = parseCrewArgs(args);
  const named = positional[0];
  // No target is no longer a refusal — it is the candidate list ({@link chooseCandidateHost}).
  const chosen: Chosen =
    named === undefined || named === ""
      ? await chooseCandidateHost(deps)
      : { picks: [{ host: named, label: null, source: null, listed: false, dial: null }] };
  if ("code" in chosen) return chosen.code;
  const { picks } = chosen;
  // A cheap refusal, so it sits above the first ssh byte with the others: one name cannot name two
  // machines, and the lead refuses a taken name besides.
  if (picks.length > 1 && flags.label !== undefined) {
    deps.io.err("error: --label names one machine; pick one host or drop the flag.");
    return EXIT.USAGE;
  }
  // The same for the address the lead dials: handed to every pick, it would enroll each host at the
  // FIRST one's address, and a fresh host with no bind of its own would not even ask (VM lab, BUG 2).
  // `--path` and `--instance` may well be the same on every host, so they stand.
  if (picks.length > 1 && flags["peer-address"] !== undefined) {
    deps.io.err(PEER_ADDRESS_SEVERAL_PICKS);
    return EXIT.USAGE;
  }
  // A host picked from the list is never added on a confirm nobody can answer. Before the first ssh
  // byte, every such confirm reads as No.
  if (deps.terminal?.() === false && picks.some((pick) => pick.listed)) return declineWithoutTerminal(deps, picks);
  const [only] = picks;
  // One host reads exactly as it always did: no wrapper, no summary.
  if (picks.length === 1 && only !== undefined) return await crewAddHost(deps, flags, only);

  // ── SEVERAL HOSTS: THE FULL RUN FOR EACH, ONE AFTER THE OTHER ──────────────
  // Nothing is shared between picks but the flags. Each one probes, confirms, installs, joins and
  // checks on its own ssh connection, and a pick that fails or is declined does not stop the next.
  // Only a confirm nobody could answer stops the loop: it would be asked again for every host.
  const results: { readonly host: string; readonly line: string; readonly outcome: PickOutcome }[] = [];
  let worst: number = EXIT.OK;
  for (const [index, pick] of picks.entries()) {
    // The previous join was written by the running bridge, not by this process, so the cached trust
    // store is stale and an invite minted over it would write the roster back without that member.
    if (index > 0) await deps.store.refresh();
    const watch = watchRun(deps);
    const code = await crewAddHost(watch.deps, flags, pick, watch.onDeclined);
    // An operator's own No is not a failure: it leaves the exit code alone. Anything else counts.
    if (!watch.declined()) worst = Math.max(worst, code);
    const joined = watch.joinedAs();
    const runsOn = watch.runsOn();
    const ok = code === EXIT.OK && joined !== null;
    results.push({
      host: pick.host,
      outcome: watch.declined() ? "declined" : ok ? "joined" : "failed",
      line:
        watch.declined()
          ? "✗ declined"
          : ok
          ? // The rich view keeps only the last host's verdict, so each line carries its own mux.
            `✓ joined as "${joined}"${runsOn === null ? "" : `, runs on ${runsOn}`}`
          : `✗ ${watch.firstError() ?? `crew add did not finish (exit ${code})`}`,
    });
    if (watch.aborted()) {
      // Nobody can answer, so the picks that were never asked are no more answerable. They are listed
      // as the same refusal rather than dropped from the summary.
      for (const rest of picks.slice(index + 1)) {
        results.push({ host: rest.host, outcome: "failed", line: NO_TERMINAL_LINE });
      }
      worst = Math.max(worst, EXIT.FAIL);
      break;
    }
  }
  summarise(deps, results);
  // One rule for one pick and for many: any failure keeps its own code; no failure and something
  // joined is OK even with declines; no failure and nothing joined is STATE, "Nothing was added".
  const joinedAny = results.some((result) => result.outcome === "joined");
  return worst === EXIT.OK && !joinedAny ? EXIT.STATE : worst;
}

/** What became of one pick in a multi-host run. */
type PickOutcome = "joined" | "declined" | "failed";

/** The per-host lines, then the count: `joined 2, declined 1, failed 0`. */
function summarise(
  deps: Wired,
  results: readonly { readonly host: string; readonly line: string; readonly outcome: PickOutcome }[],
): void {
  deps.emit({ kind: "line", stream: "out", tone: "info", text: "" });
  const width = Math.max(...results.map((result) => result.host.length));
  for (const result of results) {
    deps.emit({
      kind: "line",
      stream: "out",
      tone: result.line.startsWith("✓") ? "info" : "error",
      text: `${result.host.padEnd(width)}  ${result.line}`,
    });
  }
  const count = (outcome: PickOutcome): number => results.filter((result) => result.outcome === outcome).length;
  deps.emit({
    kind: "line",
    stream: "out",
    tone: count("failed") > 0 ? "error" : "info",
    text: `joined ${count("joined")}, declined ${count("declined")}, failed ${count("failed")}`,
  });
}

/** Every listed pick reads as No when there is no terminal: one line, or one per host with the count. */
function declineWithoutTerminal(deps: Wired, picks: readonly HostPick[]): number {
  if (picks.length === 1) {
    deps.emit({ kind: "line", stream: "err", tone: "error", text: NO_TERMINAL_LINE });
    return EXIT.FAIL;
  }
  summarise(
    deps,
    picks.map((pick) => ({ host: pick.host, outcome: "failed", line: NO_TERMINAL_LINE })),
  );
  return EXIT.FAIL;
}

/** One host's whole run: the cheap refusals, then the four legs. Everything `crew add <host>` has always done. */
async function crewAddHost(
  deps: Wired,
  flags: Readonly<Record<string, string>>,
  pick: HostPick,
  onDeclined: () => void = () => undefined,
): Promise<number> {
  const host = pick.host;
  deps.emit({ kind: "title", host });
  const port = parsePort(flags.port);
  if (port === null) {
    deps.io.err(`error: --port ${flags.port} is not a port number.`);
    return EXIT.USAGE;
  }
  // A person types the member's full instance name (ADR 0194). What travels on is the form 1.31.0
  // passed, because the member may run an older build: the short word for its `.env` line and its
  // config folder, and no line at all for `collie`, the member's first instance.
  const typed = flags.instance ?? null;
  if (typed !== null && !isInstanceName(typed)) {
    const example = /^[a-z0-9-]{1,16}$/.test(typed) && typed !== "default" ? `collie-${typed}` : "collie-work";
    const first = typed === "default" ? " The first instance is named collie." : "";
    deps.io.err(`error: --instance ${typed === "" ? '""' : typed} is not an instance name.${first} An instance is named collie, or collie- and a word, for example ${example}.`);
    return EXIT.USAGE;
  }
  const instance = typed === null ? null : storedInstanceValue(typed);
  // ── EVERY CHEAP REFUSAL SITS ABOVE THE FIRST SSH BYTE ───────────────────────
  // The flags below are refused HERE, beside `--port` and `--instance`, and not where they are first
  // used. Both were found the same way (F8, F9): a value this build can prove wrong on its own was
  // checked after an 8 MB bundle push, a remote build, an `.env` write and two lead restarts, so a
  // typo cost a rebuilt member and left it half-configured. Nothing below this block is cheap; a
  // check that CAN be made from the lead's own argv belongs above it.
  // A multiplexer name this build cannot drive is refused from the lead's own argv: the member
  // would take it, write it, and then refuse to start with "unknown multiplexer" — after the
  // install, the `.env` write and the join.
  const mux = flags.mux ?? null;
  const known = muxNames(buildMuxRegistry());
  if (mux !== null && !known.includes(mux)) {
    deps.io.err(`error: --mux ${mux === "" ? "(empty)" : mux} is not a multiplexer this build drives.`);
    deps.io.err(`       Name one of: ${known.join(", ")}.`);
    return EXIT.USAGE;
  }
  const peerAddress = flags["peer-address"];
  if (peerAddress !== undefined) {
    const refusal = peerHostRefusal(peerAddress);
    if (refusal !== null) {
      for (const line of peerHostRefusalLines(peerAddress, refusal)) deps.io.err(line);
      return EXIT.USAGE;
    }
  }
  const leadAddress = leadAddressRefusal(flags.address, deps.ctx.env.COLLIE_PUBLIC_URL);
  if (leadAddress !== null) {
    for (const line of leadAddress) deps.io.err(line);
    return EXIT.USAGE;
  }

  const existing = await deps.store.load();
  if (existing !== null && existing.lead !== null) {
    deps.io.err(`error: this collie is a peer of "${existing.lead.memberId}" — peers are added from the lead.`);
    return EXIT.STATE;
  }

  // ── WHICH ROUTE THIS LEAD INSTALLS A MEMBER BY ─────────────────────────────
  // Decided ONCE, here, from this lead's own install kind, and carried down: a checkout lead pushes
  // its commit as a `git bundle` (ADR 0015), and a lead with no commit — install.sh or a package —
  // installs the member from the release it runs itself (#248). Every later difference between the
  // two, the prerequisites and the refusals included, reads this one value.
  const kind = deps.installKind?.() ?? detectInstall({ ...deps, link: realLinkFs });
  const route = routeOf(kind);
  const leadVersion = releaseOf(collieVersionBare(deps.ctx.root, (p) => deps.files.read(p)));
  // A version this build cannot read leaves no tag to pin the member to, and that is refused before
  // the first ssh byte rather than discovered after the probe — the same rule every cheap refusal
  // above follows.
  if (route === "release" && parsePrereleaseTag(`v${leadVersion}`) === null) {
    deps.io.err(`error: cannot read this lead's version, so there is no release to pin ${host} to.`);
    deps.io.err(`       ${deps.ctx.root} is a ${kind.kind} install, so \`crew add\` installs the member from`);
    deps.io.err("       the release this lead runs. `collie version` here is the value it needs.");
    return EXIT.FAIL;
  }

  // ── THE NAME THE MEMBER JOINS UNDER ─────────────────────────────────────────
  // `--label` wins. Without it, the name the row's source gave the machine is passed to the join, so
  // the phone shows the names `hc machine ls` shows. A source name the join could not turn into a
  // member id at all (nothing of it survives `slugifyMemberId`) is dropped, and the hostname default
  // applies, as it does for a typed host. Decided here, from the row alone, and never from the far
  // machine: it costs nothing and is told to the operator in the probe leg.
  const fromRow = flags.label === undefined ? pick.label : null;
  const usable = fromRow !== null && slugifyMemberId(fromRow) !== null;
  const memberFlags = usable ? { ...flags, label: fromRow } : flags;
  // The id this run will ask for: the row's name or `--label`, as the join slugs it, else the host.
  const asLabel = memberFlags.label;
  const memberId = asLabel === undefined ? host : (slugifyMemberId(asLabel) ?? asLabel);

  const runner = deps.remote(host);
  // `crew add` prints its progress as plain lines and nothing else — it streams for the length of a
  // four-leg SSH pipeline and asks two questions on stdin in the middle of it, which is the shape
  // ink cannot share a terminal with (`cli/render.ts`).
  try {
    return await addOverSsh(deps, runner, {
      host,
      port,
      instance,
      mux,
      flags: memberFlags,
      source: pick.source,
      labelNote:
        fromRow === null
          ? null
          : { label: fromRow, source: pick.source ?? "its host list", dropped: !usable },
      route,
      leadVersion,
      repo: updateRepoOf(deps.ctx.env),
      pickConfirm: pick.listed
        ? { memberId, name: pick.label ?? host, dial: pick.dial ?? host, onDeclined }
        : null,
    });
  } finally {
    // Every exit path, including a throw: the control socket is a live authenticated channel.
    runner.close();
  }
}

/** Which of the two ways a member gets its code — the lead's own install kind decides it. */
export type Route = "bundle" | "release";

/**
 * The route a lead of this kind installs and levels a member by.
 *
 * ONE FUNCTION FOR TWO VERBS. `crew add` and the terminal `crew update` put code on a member the
 * same way, so they must never disagree about which way that is: a lead that added a member by
 * release and then tried to level it by bundle would push a commit into a layout that has no git
 * checkout at all. A `binary` install (install.sh) and a `packaged` one (ADR 0035) have no commit,
 * and every other kind — both checkout shapes and `unknown` — has or should have one (#248).
 *
 * The release route needs the MEMBER to reach github.com (the installer fetches the tag and checks its
 * sha256 against the release manifest: a consistency check, not a signature, and the trust `install.sh`
 * already spends). A member with no route there stays a bundle member and needs a checkout lead. The
 * member's own kind, read by leg 1 (`checkoutgit`, `installroot`), picks the row:
 *
 *   member    checkout lead: bundle                  binary or packaged lead: release
 *   none      add: clone and build the commit        add: install.sh lays the tag down
 *             update: "no Collie there"              update: "no Collie there"
 *   git       add: prompt, push the commit, dirty    add: enrolled when already at this release, else
 *             refused. update: the same              refused, naming `collie update --to-tag` there
 *                                                    update: skipped, same remedy on the row
 *   binary    add: refused, move it aside or add     add: prompt, then replace at the same root
 *             from a release lead                    update: levelled to the lead's tag
 *             update: skipped, the phone levels it
 *   other     add: the push fails, left as found     add: refused, add it by hand
 *             update: the same                       update: blocked, `collie update` there
 *   packaged  add: not reached (the probe reads $HOME), update: skipped as `packaged`; the same on both
 *
 * A skipped member does not stop the run, and a blocked one stops it before anything is sent. A release
 * mismatch after the install exits 26: the installer already laid the version down, nothing is rolled
 * back, and the operator is told the version the member now answers with.
 */
export function routeOf(kind: InstallKind): Route {
  return kind.kind === "binary" || kind.kind === "packaged" ? "release" : "bundle";
}

interface AddOptions {
  readonly host: string;
  readonly port: number;
  readonly instance: string | null;
  /** `--mux <name>`, already checked against this build's registry. Null when it was not given. */
  readonly mux: string | null;
  readonly flags: Readonly<Record<string, string>>;
  /** The first multiplexer that listed this host, kept on its ops record. `null` for a typed host. */
  readonly source: string | null;
  /** A name the row's source gave the machine, for the probe leg to say. `null` when it gave none. */
  readonly labelNote: { readonly label: string; readonly source: string; readonly dropped: boolean } | null;
  readonly route: Route;
  /** The release this lead runs, bare (`1.11.1`). Read by the release route; `v`-prefixed it is the tag. */
  readonly leadVersion: string;
  /** The `owner/repo` the member is told to install from — this lead's own (`updateRepoOf`). */
  readonly repo: string;
  /** Set for a host chosen from the list: the id it will join as, and what to call when the pick is declined. */
  readonly pickConfirm: {
    readonly memberId: string;
    /** The machine's name in the list it came from (or the host when the list gave none). */
    readonly name: string;
    /** The `user@address` ssh dials, so a name that maps to another address is visible. */
    readonly dial: string;
    readonly onDeclined: () => void;
  } | null;
}

/**
 * What Collie the MEMBER already has, from the two shapes leg 1 reports.
 *
 * `other` is a real answer and not a fallback: a directory that carries Collie's Herdr manifest but
 * is neither a git checkout nor an install.sh layout is one this verb has no safe way to advance,
 * and it is told so rather than written over.
 */
export type MemberKind = "none" | "git" | "binary" | "other";

export function memberInstallKind(probe: Probe): MemberKind {
  if (probe.checkout === "") return "none";
  if (probe.checkoutgit === "yes") return "git";
  if (probe.installroot !== "") return "binary";
  return "other";
}

/**
 * A version string reduced to the RELEASE it names — no `+build` metadata, no parenthetical.
 *
 * Both sides need it and they are spelled differently: this lead reads `collieVersionBare`, which
 * carries `+<sha>` on a built tree, and a member answers `collie version`, which may add
 * "(manifest; web not built)". The tag is neither of those, so both are cut back to it.
 */
export function releaseOf(version: string): string {
  return version.trim().split(/\s+/)[0]?.split("+")[0] ?? "";
}

/**
 * The `hc` fact: where the core's CLI is, which version it said, and whether a core answered.
 *
 * A stopped core is printed, not refused. Leg 3 asks the member which multiplexer runs there, and
 * its "none is running" caveat is the one that tells the operator what to start.
 */
export function hcFact(probe: Pick<Probe, "hc" | "hcversion" | "hccore">): string {
  const version = probe.hcversion.replace(/^hc\s+/, "") || "version not reported";
  const core = probe.hccore === "live" ? "core running" : "core not running";
  return `${probe.hc} (${version}, ${core})`;
}

async function addOverSsh(deps: Wired, runner: RemoteRunner, opts: AddOptions): Promise<number> {
  const { host, port, flags } = opts;

  // ── Leg 1 — probe ──────────────────────────────────────────────────────────
  deps.emit({ kind: "leg-start", leg: "probe", text: `probing ${host}…` });
  const probed = await runner.run(probeScript({ path: flags.path ?? null, port }));
  const transport = transportFailure(deps.io, host, probed);
  if (transport !== null) return transport;
  const probe = parseProbe(probed.stdout);
  if (probe === null) {
    deps.io.err(`error: ${host} answered the probe with something this build cannot read.`);
    deps.io.err(probed.stderr.trim() === "" ? "       (it printed nothing on stderr)" : `       ${firstLine(probed.stderr)}`);
    return EXIT.FAIL;
  }
  if (probed.code !== 0) {
    deps.io.err(`error: the probe exited ${probed.code} on ${host} — ${firstLine(probed.stderr)}`);
    return EXIT.FAIL;
  }

  // WHAT THE MEMBER NEEDS DEPENDS ON THE ROUTE, and on nothing else. A bundle member builds from
  // source, so it needs git and Bun; a release member downloads a payload and verifies it, so it
  // needs curl, tar and a sha256 tool and needs neither of the other two. Herdr, the TUI or its core,
  // is required on both.
  const required =
    opts.route === "bundle"
      ? ([
          ["git", probe.git, "install git there (the lead pushes its own commit as a `git bundle`)"],
          ["bun", probe.bun, "install Bun there: https://bun.sh (Collie is source-distributed and builds natively)"],
        ] as const)
      : ([
          ["curl", probe.curl, "install curl there (the member downloads the release itself)"],
          ["tar", probe.tar, "install tar there (the release ships as a tarball)"],
          ["sha256", probe.sha256, "install sha256sum or shasum there (the download is verified before it is unpacked)"],
        ] as const);
  for (const [tool, path, hint] of required) {
    if (path === "") {
      deps.io.err(`error: no \`${tool}\` on ${host} — ${hint}`);
      return EXIT.FAIL;
    }
    deps.emit({ kind: "fact", name: tool, value: path });
  }
  if (probe.herdr === "" && probe.hc === "") {
    // Not a bug and not an unimplemented feature: Collie reads a Herdr, the TUI or its core, and a
    // Collie with neither has nothing to show. The standalone future is discussion #67 — `not yet`.
    deps.io.err(`error: no herdr and no hc on ${host} — Collie reads a Herdr. Install Herdr or the Herdr core there first.`);
    deps.io.err("       (A standalone Collie is discussion #67 — not yet, and not a bug.)");
    return EXIT.FAIL;
  }
  if (probe.herdr !== "") deps.emit({ kind: "fact", name: "herdr", value: probe.herdr });
  if (probe.hc !== "") deps.emit({ kind: "fact", name: "hc", value: hcFact(probe) });

  const configDir = probe.configdir;
  if (configDir === "") {
    deps.io.err(`error: Herdr is installed on ${host}, but it did not answer with a config directory.`);
    deps.io.err(`       asked:  ${probe.herdr} plugin config-dir ${PLUGIN_ID}`);
    deps.io.err("       got:    (nothing)");
    deps.io.err("       Run that by hand there. `crew add` never invents a path it did not observe.");
    return EXIT.FAIL;
  }
  // `--instance collie` writes no line, so a line already there would keep the member another instance
  // (ADR 0194). Refused here, before the first write.
  const present = flags.instance === DEFAULT_INSTANCE ? await memberInstanceLine(runner, configDir) : "";
  if (present === null) {
    deps.io.err(`error: ${host} did not say whether its ${configDir}/.env names an instance; nothing was written.`);
    return EXIT.FAIL;
  }
  if (present !== "") {
    const other = fullNameOf(present);
    deps.io.err(
      `error: ${host} is the instance ${other}: its ${configDir}/.env says COLLIE_INSTANCE=${present}. Use --instance ${other}, or remove that line there.`,
    );
    return EXIT.USAGE;
  }
  deps.emit({
    kind: "fact",
    name: "config",
    // Said when the dir came from the binary install's rule rather than from Herdr, because on that
    // host nothing answered the question and the operator should see which rule did.
    value: probe.configsource === "default" ? `${configDir} (Collie's own, no herdr there)` : configDir,
  });

  // The address the lead will dial. Read off the remote; asked only when it cannot answer.
  const peerHost = await resolvePeerHost(deps, probe, flags["peer-address"]);
  if (peerHost === null) return EXIT.FAIL;
  const peerAddress = `${peerHost}:${port}`;
  deps.emit({ kind: "fact", name: "address", value: `${peerAddress} (what this lead will dial)` });
  if (opts.labelNote !== null) {
    const { label, source, dropped } = opts.labelNote;
    if (dropped) {
      deps.emit({
        kind: "line",
        stream: "out",
        tone: "warn",
        text: `warn: ${source} names this machine "${label}", which cannot be a member name — it joins under its hostname.`,
      });
    } else {
      deps.emit({ kind: "fact", name: "label", value: `${label} (from ${source})` });
    }
  }

  // The install target: the Collie leg 1 FOUND, else the path this route would create one at — the
  // bundle route clones into `.collie`, and the release route lets install.sh use its own default.
  // Even the green-field path is anchored to the `$HOME` the remote reported rather than a guess.
  const memberKind = memberInstallKind(probe);
  const collieDir =
    probe.installroot !== "" ? probe.installroot : (flags.path ?? `${probe.home}/.local/share/collie`);
  const fresh = opts.route === "release" ? `${collieDir}/current` : `${probe.home}/.collie`;
  const root = probe.checkout === "" ? fresh : probe.checkout;
  // A busy port is a collision ONLY when it is not this collie's own listener. Re-running `crew add`
  // against a host it already installed must find that port taken and say so as a `✓`.
  const alreadyOnPort = probe.checkout !== "" && configuredPort(probe) === port;
  if (probe.port === "busy" && !alreadyOnPort) {
    deps.io.err(`error: something is already listening on port ${port} at ${host}, and it is not a Collie`);
    deps.io.err("       this host has configured. Choose another with `--port <n>`.");
    return EXIT.FAIL;
  }
  if (probe.port === "unknown") {
    deps.emit({
      kind: "line",
      // On stdout, not stderr, and it always has been: it is a caveat on a step that SUCCEEDED.
      stream: "out",
      tone: "warn",
      text: `warn: could not probe port ${port} on ${host} (no \`ss\`/\`netstat\` there) — a collision would surface at first start`,
    });
  } else {
    deps.emit({
      kind: "fact",
      name: "port",
      // "nothing was listening just now", not "free" (Q2). See {@link probeScript}: this is one
      // `ss -ltn` at one instant, and `free` claims a durable property the probe cannot observe.
      value: `${port} ${probe.port === "busy" ? "already carries this collie" : "nothing was listening just now"}`,
    });
  }
  deps.emit({ kind: "leg-done", leg: "probe", ok: true, detail: `${host} is ready` });

  // ── The pick's own confirm ─────────────────────────────────────────────────
  // A host chosen from the list has not been named by the operator, only picked. The probe has now
  // printed what is there (the address this lead will dial, the label, the multiplexer), and nothing
  // has been written on the host yet: this is the one place both are true. A typed host skips it.
  if (opts.pickConfirm !== null) {
    const { memberId, name, dial, onDeclined } = opts.pickConfirm;
    // The name Herdr gave it, and the address ssh really dials: a name that maps to a different
    // address than the operator expects is visible here, before anything is written.
    const who = name === dial ? name : `${name} (${dial})`;
    const answer = await deps.confirm(
      `Add ${who} to this crew as "${memberId}"? It installs Collie on ${host} over ssh and joins it.`,
    );
    // Nobody to ask reads as No, and as a failure: nothing was installed, and the exit says so.
    if (answer === null) {
      deps.emit({ kind: "line", stream: "err", tone: "error", text: NO_TERMINAL_LINE });
      return EXIT.FAIL;
    }
    if (!answer) {
      onDeclined();
      deps.emit({
        kind: "line",
        stream: "out",
        tone: "info",
        text: `left alone — nothing was installed or enrolled on ${host}.`,
      });
      return EXIT.STATE;
    }
  }

  // ── Leg 2 — install ────────────────────────────────────────────────────────
  // `replaced` is what leg 4 reads: an already-enrolled peer is restarted only when there is
  // something new for it to run. Both routes answer it, in their own terms.
  const rebound = !bindIsCurrent(probe, peerHost, port);
  const installed =
    opts.route === "release"
      ? await releaseLeg(deps, runner, {
          host,
          collieDir,
          version: opts.leadVersion,
          repo: opts.repo,
          probe,
          memberKind,
        })
      : await bundleLeg(deps, runner, { host, root, repo: opts.repo, probe, memberKind });
  if ("code" in installed) return installed.code;
  const replaced = installed.replaced;

  // ── Leg 3 — configure ──────────────────────────────────────────────────────
  deps.emit({ kind: "leg-start", leg: "configure", text: "" });
  const configured = await configureLeg(deps, runner, {
    host,
    root,
    configDir,
    peerHost,
    port,
    instance: opts.instance,
    mux: opts.mux,
    probe,
  });
  if ("code" in configured) return configured.code;

  // ── Leg 4 — enroll ─────────────────────────────────────────────────────────
  deps.emit({ kind: "leg-start", leg: "enroll", text: "" });
  return await enrollLeg(deps, runner, {
    host,
    root,
    port,
    peerAddress,
    flags,
    source: opts.source,
    changed: replaced || rebound,
    runsOn: configured.runsOn,
  });
}

/**
 * What leg 2 tells the rest of the run, whichever route it took: the code this run ends with, or
 * whether it put new code on the far machine (leg 4 restarts an enrolled peer on that).
 *
 * The same shape {@link Chosen} uses, and for the same reason: two outcomes that are not each
 * other's failure, told apart by a field rather than by what a number looks like.
 */
type Installed = { readonly code: number } | { readonly replaced: boolean };

/**
 * Leg 2 on the BUNDLE route — this lead's own commit, pushed as a `git bundle` (ADR 0015).
 *
 * Unchanged in every byte an operator reads, with one refusal added: a member that takes RELEASES
 * is no longer written over. Before this, the probe could not see such a member at all, so a bundle
 * push cloned a second Collie into `~/.collie` and left the install.sh one running beside it.
 */
async function bundleLeg(
  deps: Wired,
  runner: RemoteRunner,
  o: { host: string; root: string; repo: string; probe: Probe; memberKind: MemberKind },
): Promise<Installed> {
  const { probe } = o;
  if (o.memberKind === "binary") {
    deps.io.err(`error: ${o.host} has a binary install at ${probe.installroot}, which takes releases, and this`);
    deps.io.err("       lead pushes its own git commit. Move that install aside there, or add");
    deps.io.err(`       ${o.host} from a lead that runs a release.`);
    return { code: EXIT.STATE };
  }
  const commit = gitOut(deps, ["rev-parse", "HEAD"]);
  if (commit === null) {
    deps.io.err(`error: cannot read this checkout's commit — ${deps.ctx.root} is not a git checkout.`);
    return { code: EXIT.FAIL };
  }
  const version = manifestVersionAt(deps, commit);
  if (version === null) {
    deps.io.err(`error: cannot read herdr-plugin.toml at ${commit.slice(0, 12)} — nothing to pin the install to.`);
    return { code: EXIT.FAIL };
  }
  if (gitOut(deps, ["status", "--porcelain"]) !== "") {
    deps.io.err("warn: this checkout has uncommitted changes — the bundle carries the COMMIT, so they are");
    deps.io.err(`      not shipped. ${o.host} will run ${version} at ${commit.slice(0, 12)}.`);
  }

  deps.emit({ kind: "leg-start", leg: "install", text: "" });
  if (probe.commit === commit) {
    deps.emit({
      kind: "leg-done",
      leg: "install",
      ok: true,
      detail: `already at ${probe.version || version} (${commit.slice(0, 12)}) — nothing sent`,
    });
    return { replaced: false };
  }
  const blocked = await installLeg(deps, runner, { host: o.host, root: o.root, commit, version, repo: o.repo, probe });
  if (blocked !== null) return { code: blocked };
  return { replaced: true };
}

/**
 * Leg 2 on the RELEASE route — the release THIS LEAD RUNS, laid down by Collie's own installer (#248).
 *
 * The member decides what happens, from what leg 1 saw there. A machine with no Collie gets one; a
 * machine with an install.sh layout is asked before it is moved; a machine running a git checkout is
 * REFUSED rather than converted, because a checkout is somebody's working tree and the remedy for it
 * is one command typed there; a Collie that is neither is left alone and added by hand.
 *
 * The version the member reports is cut back to its release before it is compared ({@link releaseOf}):
 * a built Collie answers `1.11.1+ab12cd3`, and the tag is `v1.11.1`.
 */
async function releaseLeg(
  deps: Wired,
  runner: RemoteRunner,
  o: {
    host: string;
    collieDir: string;
    version: string;
    repo: string;
    probe: Probe;
    memberKind: MemberKind;
  },
): Promise<Installed> {
  const { probe } = o;
  const tag = `v${o.version}`;
  const sameRelease = probe.version !== "" && releaseOf(probe.version) === o.version;
  const nothingSent = (): Installed => {
    deps.emit({ kind: "leg-start", leg: "install", text: "" });
    deps.emit({
      kind: "leg-done",
      leg: "install",
      ok: true,
      detail: `already at ${probe.version} — nothing sent`,
    });
    return { replaced: false };
  };
  if (o.memberKind === "git") {
    // Not a refusal about this lead: the member's own `update` takes a tag, and running it there is
    // one command. Converting a checkout into a release layout from here would move a working tree.
    if (sameRelease) return nothingSent();
    deps.io.err(`error: ${o.host} runs Collie from a git checkout at ${probe.checkout}, and this lead has no`);
    deps.io.err(`       commit to push. On ${o.host}, run \`collie update --to-tag ${tag}\` (or check that tag`);
    deps.io.err("       out), then re-run. Nothing was installed, configured or enrolled.");
    return { code: EXIT.STATE };
  }
  if (o.memberKind === "other") {
    deps.io.err(`error: the Collie at ${probe.checkout} on ${o.host} is neither a git checkout nor an`);
    deps.io.err("       install.sh layout, so this lead has no safe way to advance it. Add it by hand:");
    deps.io.err(`       run \`collie crew invite\` here, and the \`collie join\` line it prints on ${o.host}.`);
    return { code: EXIT.STATE };
  }
  if (o.memberKind === "binary") {
    if (sameRelease) return nothingSent();
    const answer = await ask(
      deps,
      `${o.host} has Collie ${probe.version || "(unreadable)"} at ${probe.installroot}; replace it with ${o.version}?`,
    );
    if (answer === "aborted") return { code: EXIT.FAIL };
    if (!answer) {
      deps.io.err("error: left alone — nothing was installed, configured or enrolled.");
      return { code: EXIT.STATE };
    }
  }

  deps.emit({ kind: "leg-start", leg: "install", text: "" });
  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: `  installing ${tag} from ${o.repo} at ${o.collieDir} on ${o.host}…`,
  });
  const { result: laid, version: built } = await runInstallRelease(
    runner,
    { installRoot: o.collieDir, tag, repo: o.repo, version: o.version },
    INSTALLER_SH,
  );
  const transport = transportFailure(deps.io, o.host, laid);
  if (transport !== null) return { code: transport };
  if (laid.code !== 0) {
    deps.io.err(`error: the install failed on ${o.host} — ${installerErrorLine(laid.stderr)}`);
    deps.io.err(`       Nothing was configured or enrolled. ${o.host} runs what it ran before.`);
    return { code: EXIT.FAIL };
  }
  if (built === null) {
    deps.io.err(`error: the install on ${o.host} reported nothing this build can read.`);
    return { code: EXIT.FAIL };
  }
  deps.emit({ kind: "leg-done", leg: "install", ok: true, detail: `${built} at ${o.collieDir}/current` });
  // Only where there IS a Herdr TUI to register with: an hc-only member has no `herdr plugin`.
  if (probe.checkout === "" && probe.herdr !== "") {
    for (const text of [
      `  This checkout is not registered with Herdr there. To get its plugin actions:`,
      `    herdr plugin link "${o.collieDir}/current"   # on ${o.host}`,
    ]) {
      deps.emit({ kind: "line", stream: "out", tone: "info", text });
    }
  }
  return { replaced: true };
}

/**
 * The line to quote from the release leg's stderr.
 *
 * {@link errorLine} reads the `error:` verdict every leg script writes, and this leg has a second
 * voice on that stream: `scripts/install.sh` says `collie install: …` and its ordinary progress
 * lines are there too (leg stdout carries the markers alone). The installer's own diagnosis is the
 * last of the two prefixes, so it is the one the operator is shown.
 *
 * Exported because `crew update` runs the same leg (#248), and two verbs quoting different lines out
 * of one failure is two bug reports about one bug.
 */
export const installerErrorLine = (text: string): string => {
  const own = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("error:") || l.startsWith("collie install:"));
  return own.length === 0 ? errorLine(text) : own[own.length - 1]!;
};

/** Leg 2, as its own step: the prompts, the bundle push and the post-install version check. */
async function installLeg(
  deps: Wired,
  runner: RemoteRunner,
  o: {
    host: string;
    root: string;
    commit: string;
    version: string;
    repo: string;
    probe: Probe;
  },
): Promise<number | null> {
  const { probe } = o;
  if (probe.checkout !== "") {
    // A dirty checkout is REFUSED rather than prompted. A y/N in front of a `git checkout` that
    // would discard someone's work on their own dev machine is consent theatre: the remedy is one
    // command on that machine, and it is theirs to choose.
    if (probe.dirty === "yes") {
      deps.io.err(`error: the Collie checkout at ${probe.checkout} has uncommitted changes:`);
      deps.io.err(`       ${probe.dirtyfiles}`);
      deps.io.err(`       \`git stash\` or commit them on ${o.host}, then re-run. \`crew add\` will not`);
      deps.io.err("       discard work it did not create.");
      return EXIT.STATE;
    }
    const answer = await ask(
      deps,
      `${o.host} has Collie ${probe.version || "(unbuilt)"} at ${probe.commit.slice(0, 12) || "?"}; replace it with ${o.version} (${o.commit.slice(0, 12)})?`,
    );
    if (answer === "aborted") return EXIT.FAIL;
    if (!answer) {
      deps.io.err("error: left alone — nothing was installed, configured or enrolled.");
      return EXIT.STATE;
    }
    if (probe.branch !== "") {
      deps.io.err(`warn: ${probe.checkout} is on branch "${probe.branch}" and will be left DETACHED at the`);
      deps.io.err("      pushed commit — which is the shape `herdr plugin install` leaves, and the shape");
      deps.io.err("      `collie update` there will then advance (ADR 0006).");
    }
  }

  const bundle = await deps.gitBundle(o.commit, deps.io);
  if (bundle === null) {
    deps.io.err(`error: could not bundle ${o.commit.slice(0, 12)} from ${deps.ctx.root}.`);
    return EXIT.FAIL;
  }
  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: `  pushing ${o.commit.slice(0, 12)} (${Math.round(bundle.length / 1024)} KiB base64) to ${o.root}…`,
  });
  const { result: installed, version: built } = await runInstall(
    runner,
    { root: o.root, commit: o.commit, version: o.version, repo: o.repo },
    bundle,
  );
  const transport = transportFailure(deps.io, o.host, installed);
  if (transport !== null) return transport;
  if (installed.code !== 0) {
    deps.io.err(`error: the install failed on ${o.host} — ${errorLine(installed.stderr)}`);
    deps.io.err(`       The checkout at ${o.root} was left in place; nothing was configured or enrolled.`);
    return EXIT.FAIL;
  }
  if (built === null) {
    deps.io.err(`error: the install on ${o.host} reported nothing this build can read.`);
    return EXIT.FAIL;
  }
  deps.emit({ kind: "leg-done", leg: "install", ok: true, detail: `${built} at ${o.root}` });
  // Only where there IS a Herdr TUI to register with: an hc-only member has no `herdr plugin`.
  if (probe.checkout === "" && probe.herdr !== "") {
    for (const text of [
      `  This checkout is not registered with Herdr there. To get its plugin actions:`,
      `    herdr plugin link "${o.root}"   # on ${o.host}`,
    ]) {
      deps.emit({ kind: "line", stream: "out", tone: "info", text });
    }
  }
  return null;
}

/**
 * Is the far machine already bound where this run would bind it? Read by leg 3 (to skip) and by the
 * caller (to know whether this run CHANGED anything there) — one predicate, so the two can never
 * disagree about whether a write happened.
 */
function bindIsCurrent(probe: Probe, peerHost: string, port: number): boolean {
  return probe.envhost === peerHost && configuredPort(probe) === port;
}

/**
 * Which multiplexer the MEMBER should drive, and how that was settled.
 *
 * ── WHY THE LEAD DECIDES THIS AT ALL ────────────────────────────────────────
 * Leg 4 ends in `collie join` on the member, and every membership verb restarts the machine it ran
 * on. That restart runs `chooseMux` (`cli/mux.ts`) with nobody at a terminal, so a member running
 * two multiplexers refused to start: the trust store was updated, the old bridge kept running, and
 * the operator had to set `COLLIE_MUX` there by hand (#248). The operator at a terminal is the
 * LEAD'S operator, so the lead asks the question while they are still standing there.
 *
 * ── THE ORDER, AND WHY EACH STEP IS WHERE IT IS ─────────────────────────────
 *  • `--mux` wins outright. It is the operator's own sentence, typed on this command line, and it
 *    is written even over a name the member already carries — that is the whole point of a flag
 *    that exists to correct one.
 *  • A member that already names one is LEFT ALONE, and its machine is not even read. `.env` is
 *    what a supervised bridge there reads, so a name in it is already the answer.
 *  • Otherwise the member's own binary is asked, and the answer decides: one sighting needs no
 *    write at all (the member's first `start` records it itself), none is a warning and not a stop,
 *    and several is the standoff — which only a person can end.
 *
 * `answer` is null until that question has been asked, which is what `unread` reports: nothing on
 * the lead settles it, so the member has to be read. Pure, and the only decision site — the leg
 * below words it and writes it, and decides nothing.
 */
export type MuxChoice =
  | { readonly kind: "flag"; readonly mux: string }
  | { readonly kind: "kept"; readonly mux: string }
  | { readonly kind: "auto"; readonly mux: string }
  | { readonly kind: "picked"; readonly mux: string }
  | { readonly kind: "none" }
  | {
      readonly kind: "ask";
      readonly found: readonly MuxProbeSighting[];
      /** The lead's own multiplexer, when it is one of `found` — said out loud before the question. */
      readonly leadDrives: string | null;
    }
  | { readonly kind: "unread" };

export function muxChoice(opts: {
  readonly flag: string | null;
  readonly envmux: string;
  readonly answer: MuxProbeReport | null;
  readonly leadMux: string | null;
}): MuxChoice {
  if (opts.flag !== null) return { kind: "flag", mux: opts.flag };
  if (opts.envmux !== "") return { kind: "kept", mux: opts.envmux };
  if (opts.answer === null) return { kind: "unread" };
  const found = opts.answer.found;
  if (found.length === 0) return { kind: "none" };
  const only = found.length === 1 ? found[0] : undefined;
  if (only !== undefined) return { kind: "auto", mux: only.mux };
  const leadDrives = found.some((sighting) => sighting.mux === opts.leadMux) ? opts.leadMux : null;
  return { kind: "ask", found, leadDrives };
}

/**
 * How a `--mux` write reads, given what the member's own `.env` already said.
 *
 * A flag that REPLACES a name somebody put there is the one case an operator has to see, so the
 * row says which name went away. A flag that merely restates the file's own value is not a change
 * and does not pretend to be one.
 */
function flagHow(mux: string, envmux: string): string {
  if (envmux === "") return "named with --mux";
  return envmux === mux
    ? "named with --mux, already set there"
    : `named with --mux, replaces ${envmux} already set there`;
}

/** How many typos the member's picker forgives, matching `cli/mux.ts`'s own bound. */
const MUX_PICKER_ATTEMPTS = 3;

/** A row number, or the multiplexer's own name — both are on the screen, as in `cli/mux.ts`. */
function matchMuxAnswer(
  found: readonly MuxProbeSighting[],
  answer: string,
): MuxProbeSighting | undefined {
  if (/^\d+$/.test(answer)) return found[Number(answer) - 1];
  return found.find((sighting) => sighting.mux === answer.toLowerCase());
}

/**
 * The bind this run would OVERWRITE, when overwriting it is a decision the operator has to take —
 * `null` when it is not, and the write may just happen.
 *
 * The confirmation exists for one case: the far machine already carries a bind somebody chose, and
 * this run is about to replace it with a different one. That case is untouched here, wide binds
 * included — a non-loopback COLLIE_HOST somebody set is exactly the value that must not vanish under
 * a re-run without a yes.
 *
 * **An UNSET COLLIE_HOST is not that case.** It is the state a solo collie is in by default, and the
 * state `collie leave` deliberately restores (F12: the crew's wide bind is admitted by the crew's two
 * factors and lapses with them). There is nothing there to preserve, so there is nothing to confirm —
 * and asking anyway made `crew add` non-idempotent in the one direction that matters: the first add
 * of a fresh machine asked nothing, while the re-add of a machine torn down properly always asked,
 * and hard-stopped every non-interactive run on `configured to bind (unset):8787` (F23). `ssh -tt`
 * did not get past it, because a piped `y` is not a terminal either.
 *
 * The port half keeps its own guard for the same reason the host half does: a COLLIE_PORT the far
 * machine already carries was chosen there, and moving a listener is a decision too.
 */
export function bindOverwriteConfirmation(probe: Probe, peerHost: string, port: number): string | null {
  const hostDisagrees = probe.envhost !== "" && probe.envhost !== peerHost;
  const portDisagrees = probe.envport !== "" && configuredPort(probe) !== port;
  if (!hostDisagrees && !portDisagrees) return null;
  // No `(unset)` placeholder: every value named here is one the far machine really carries. When only
  // the port disagrees the host is the one this run is about to write, and the line reads as such.
  return `${probe.envhost === "" ? peerHost : probe.envhost}:${probe.envport === "" ? port : probe.envport}`;
}

/**
 * What the mux half of leg 3 decided: the name to write into the member's `.env` (null writes none),
 * and the multiplexer the member runs on as far as this run knows (null when none runs there). The
 * two differ on purpose: an `auto` or `kept` member runs on a mux this run does not write.
 */
interface MuxDecided {
  readonly write: string | null;
  readonly runsOn: string | null;
}

/**
 * The mux half of leg 3: decide, say so, and hand back the name to write (null writes none).
 *
 * It runs BEFORE the bind confirmation because it is the half that can stop the run, and a run that
 * is going to stop must not first ask about the bind. `{ code }` is that stop.
 */
async function decideMux(
  deps: Wired,
  runner: RemoteRunner,
  o: { host: string; root: string; mux: string | null; probe: Probe },
): Promise<{ readonly code: number } | MuxDecided> {
  const leadMux = explicitMux(deps.ctx.env);
  const asked = { flag: o.mux, envmux: o.probe.envmux, leadMux };
  const known = muxChoice({ ...asked, answer: null });
  let decision = known;
  if (known.kind === "unread") {
    const answered = await runner.run(muxProbeScript(o.root));
    const transport = transportFailure(deps.io, o.host, answered);
    if (transport !== null) return { code: transport };
    const report = answered.code === 0 ? parseMuxProbe(answered.stdout) : null;
    if (report === null) {
      // The third error family. A member whose multiplexers cannot be read is one nobody may pick
      // for, so this refuses rather than writing a guess into its `.env`.
      deps.io.err(`error: could not read which multiplexers run on ${o.host}.`);
      deps.io.err(`       asked:  ${o.root}/bin/collie _mux-probe`);
      deps.io.err(
        answered.stderr.trim() === "" ? "       got:    (nothing)" : `       got:    ${firstLine(answered.stderr)}`,
      );
      deps.io.err(`       Name it instead: \`collie crew add ${o.host} --mux <name>\`.`);
      return { code: EXIT.FAIL };
    }
    decision = muxChoice({ ...asked, answer: report });
  }
  const say = (mux: string, how: string): void => {
    deps.emit({ kind: "fact", name: "mux", value: `${mux} (${how})` });
  };
  switch (decision.kind) {
    case "flag":
      say(decision.mux, flagHow(decision.mux, o.probe.envmux));
      return { write: decision.mux, runsOn: decision.mux };
    case "kept":
      say(decision.mux, "already set there");
      return { write: null, runsOn: decision.mux };
    case "auto":
      // Nothing is written: `start` on the member records the one it found itself, endpoint and all
      // (`muxVars`), which is a stronger write than a bare name from here.
      say(decision.mux, "the only one running there");
      return { write: null, runsOn: decision.mux };
    case "none":
      deps.emit({
        kind: "line",
        // On stdout and as a caveat, exactly as the unprobeable port above it: the member is
        // installed and will be enrolled, and this is a thing to fix there, not a failure here.
        stream: "out",
        tone: "warn",
        text:
          `warn: no multiplexer is running on ${o.host}. The restart that ends this run will refuse` +
          " there until one runs, or until `--mux <name>` names one; the member is enrolled either way.",
      });
      return { write: null, runsOn: null };
    case "ask":
      return await pickMux(deps, o.host, decision.found, decision.leadDrives, say);
    default:
      // `picked` is this leg's own answer to `ask`, and `unread` was resolved above. Neither is
      // reachable, and neither may quietly become "write nothing".
      throw new Error(`unreachable mux decision: ${decision.kind}`);
  }
}

/** The standoff, ended by the operator at the lead's terminal — or refused when nobody is there. */
async function pickMux(
  deps: Wired,
  host: string,
  found: readonly MuxProbeSighting[],
  leadDrives: string | null,
  say: (mux: string, how: string) => void,
): Promise<{ readonly code: number } | MuxDecided> {
  const names = found.map((sighting) => sighting.mux).join(", ");
  deps.io.out(`${host} runs ${String(found.length)} multiplexers:`);
  deps.io.out("");
  for (const [index, sighting] of found.entries()) {
    deps.io.out(`  ${String(index + 1)}) ${sighting.mux.padEnd(7)} ${sighting.evidence}`);
  }
  deps.io.out("");
  // A fact, not a default: the operator still types. A lead and a member that drive the same
  // multiplexer is the ordinary case, and it is the one thing the lead knows that they may not.
  if (leadDrives !== null) deps.io.out(`This lead drives ${leadDrives}. The member does not have to match.`);
  for (let attempt = 1; attempt <= MUX_PICKER_ATTEMPTS; attempt++) {
    const answer = await deps.prompt(`which one should Collie drive on ${host}? [1-${String(found.length)}] `);
    if (answer === null) {
      deps.io.err(
        `error: ${host} runs ${String(found.length)} multiplexers (${names}), and this run is not` +
          " interactive, so nobody can pick one.",
      );
      deps.io.err(
        `       Re-run from a terminal, or name it: \`collie crew add ${host} --mux <name>\`.` +
          " The member is installed and unchanged otherwise.",
      );
      return { code: EXIT.STATE };
    }
    const chosen = matchMuxAnswer(found, answer.trim());
    if (chosen !== undefined) {
      say(chosen.mux, "you picked it");
      return { write: chosen.mux, runsOn: chosen.mux };
    }
    if (attempt < MUX_PICKER_ATTEMPTS) deps.io.err(`"${answer.trim()}" is not one of them.`);
  }
  deps.io.err(`error: no multiplexer was picked for ${host}, so its .env was not written.`);
  deps.io.err(`       Re-run, or name it: \`collie crew add ${host} --mux <name>\`.`);
  return { code: EXIT.STATE };
}

/** Leg 3, as its own step: decide the multiplexer, then skip, prompt, or write the peer's `.env`. */
async function configureLeg(
  deps: Wired,
  runner: RemoteRunner,
  o: {
    host: string;
    root: string;
    configDir: string;
    peerHost: string;
    port: number;
    instance: string | null;
    mux: string | null;
    probe: Probe;
  },
): Promise<{ readonly code: number } | { readonly runsOn: string | null }> {
  const { probe } = o;
  // The mux decision FIRST: it is the half that can stop the run.
  const decided = await decideMux(deps, runner, { host: o.host, root: o.root, mux: o.mux, probe });
  if ("code" in decided) return decided;
  const writeMux = decided.write;
  const bindCurrent = bindIsCurrent(probe, o.peerHost, o.port);
  // The leg writes when EITHER half has something to write. A bind that is already right used to
  // skip the whole leg, which would now skip a `COLLIE_MUX` the operator has just chosen.
  if (bindCurrent && writeMux === null) {
    deps.emit({ kind: "leg-done", leg: "configure", ok: true, detail: `already ${o.peerHost}:${o.port}` });
    return { runsOn: decided.runsOn };
  }
  const current = bindOverwriteConfirmation(probe, o.peerHost, o.port);
  if (current !== null) {
    const answer = await ask(deps, `${o.host} is configured to bind ${current}; change it to ${o.peerHost}:${o.port}?`);
    if (answer === "aborted") return { code: EXIT.FAIL };
    if (!answer) {
      deps.io.err("error: left alone — the bind was not changed, and nothing was enrolled.");
      deps.io.err("       A peer the lead cannot dial stays provisional forever (`collie doctor` there).");
      return { code: EXIT.STATE };
    }
  } else if (probe.envhost === "") {
    // Said out loud, because a step that stopped asking is otherwise a step that silently changed.
    deps.emit({
      kind: "line",
      stream: "out",
      tone: "info",
      text:
        `  ${o.host} has no COLLIE_HOST — the default state of a solo collie, and the one` +
        " `collie leave` restores. Nothing to preserve there, so nothing to confirm.",
    });
  }
  const written = await runner.run(
    configureScript({
      configDir: o.configDir,
      host: o.peerHost,
      port: o.port,
      mux: writeMux,
      instance: o.instance,
    }),
  );
  const transport = transportFailure(deps.io, o.host, written);
  if (transport !== null) return { code: transport };
  if (written.code !== 0) {
    deps.io.err(`error: could not write the peer's .env — ${firstLine(written.stderr)}`);
    return { code: EXIT.FAIL };
  }
  // What was WRITTEN, named: the leg now has two halves, and a re-run that only moved the
  // multiplexer must not report a bind it left alone.
  const wrote = [
    ...(bindCurrent ? [] : [`${o.peerHost}:${o.port}`]),
    ...(writeMux === null ? [] : [`COLLIE_MUX=${writeMux}`]),
  ];
  deps.emit({
    kind: "leg-done",
    leg: "configure",
    ok: true,
    detail: `${wrote.join(" and ")} written to ${o.configDir}/.env`,
  });
  // ADR 0013: a peer publishes nothing. Said out loud, because the absence of a step is invisible.
  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: "  No front door was published there — a peer publishes none (ADR 0013).",
  });
  return { runsOn: decided.runsOn };
}

/** What a picked host's confirm says when nobody can answer it. */
export const NO_TERMINAL_LINE = "✗ declined (no terminal to confirm)";

/** What a red `crew add` line that has no `error:` prefix starts with. */
export const NOT_JOINED_MARK = "✗ not joined:";

/** Does this lead hold an enrolled pin for the member id the far machine reports? A tombstone is not one. */
function pinnedHere(data: TrustStoreData, memberId: string | null): boolean {
  return memberId !== null && data.peers.some((peer) => peer.memberId === memberId && peer.status === "enrolled");
}

/** Leg 4, as its own step: the membership pre-check, the invite, the join, and the final verdict. */
async function enrollLeg(
  deps: Wired,
  runner: RemoteRunner,
  o: {
    host: string;
    root: string;
    port: number;
    peerAddress: string;
    flags: Readonly<Record<string, string>>;
    /** The multiplexer that listed this host, for the ops record. `null` for a typed host. */
    source: string | null;
    /** Did this run replace the far machine's build or rewrite its bind? */
    changed: boolean;
    /** The multiplexer leg 3 says the member runs on; null when none runs there. */
    runsOn: string | null;
  },
): Promise<number> {
  // How this run reached the far machine, banked for `crew update` the moment the run proves it
  // works. Operator-local convenience, never a wire field (ADR 0016) — and written only on a leg
  // that SUCCEEDED, so a host that never answered is never remembered as one that does.
  const remember = async (memberId: string): Promise<void> => {
    const record: OpsRecord = {
      sshHost: o.host,
      path: o.root,
      port: o.port,
      recordedAt: deps.now(),
      source: o.source,
    };
    if (!(await deps.ops.record(memberId, record))) {
      deps.io.err(`warn: could not record how ${o.host} was reached — the ops file is not one this build`);
      deps.io.err("      can read, and was left untouched. `collie crew update` will ask for --host there.");
    }
  };
  const status = await runner.run(membershipScript(o.root));
  const transport = transportFailure(deps.io, o.host, status);
  if (transport !== null) return transport;
  if (status.code !== 0) {
    deps.io.err(`error: \`collie crew status\` exited ${status.code} on ${o.host} — ${firstLine(status.stderr)}`);
    return EXIT.FAIL;
  }
  const membership = parseMembership(status.stdout);
  if (membership === null) {
    deps.io.err(`error: ${o.host} answered \`crew status\` with something this build cannot read.`);
    return EXIT.FAIL;
  }

  const data = await ensureStore(deps, o.flags.as);
  if (data === null) return EXIT.FAIL;
  if (membership.packId !== null) {
    if (data.crew !== null && membership.packId === data.crew.crewId) {
      // ── A STALE PEER IS NOT A MEMBER ─────────────────────────────────────────
      // `crew remove` is local: it drops this lead's pin and sends nothing, so the far machine keeps
      // answering with this crew's id. Its answer is a claim about the far side only. A member is
      // one THIS lead pins, so the green line waits for the pin; without it the run ends red and
      // says what to do on the far machine. Nothing is remembered, restarted or minted.
      if (!pinnedHere(data, membership.memberId)) {
        deps.emit({
          kind: "line",
          stream: "err",
          tone: "error",
          text:
            `${NOT_JOINED_MARK} ${o.host} still answers as a member of this crew, but this lead holds no record of it. ` +
            `Run \`collie leave\` on ${o.host}, then add it again.`,
        });
        return EXIT.STATE;
      }
      if (membership.memberId !== null) await remember(membership.memberId);
      // ── THE ALREADY-A-MEMBER PATH RESTARTS THE FAR MACHINE ──────────────────
      // No `collie join` runs here, and a join is the ONLY thing that restarts a peer from this verb
      // (every membership verb restarts on the machine it ran on, `cli/crew.ts`). So a re-run against
      // an enrolled peer used to leave the new build on disk with the OLD process still answering —
      // the operator had just consented to "replace it with <version>", and this line then said the
      // replacement had happened while `crew status` kept reporting the old version. Restart only
      // when something actually changed there: an unchanged re-run must stay the no-op it is.
      if (o.changed) {
        const failed = await restartRemote(deps, runner, o.host, o.root);
        if (failed !== null) return failed;
      }
      deps.emit({
        kind: "verdict",
        ok: true,
        text:
          `already a member of "${membership.crewName}" as "${membership.memberId}"` +
          (o.changed ? await reportedNow(deps, data, membership.memberId) : ""),
      });
      return EXIT.OK;
    }
    deps.io.err(`error: ${o.host} is already a member of crew "${membership.crewName}" (${membership.packId}).`);
    deps.io.err(`       Run \`collie leave\` THERE first — never run for you: leaving a crew is a decision`);
    deps.io.err("       taken on the machine that is leaving (§8.4).");
    return EXIT.STATE;
  }

  // What the far side will `collie join` — this lead's front door, the same string `crew invite` prints.
  const lead = resolveSelfAddress(deps, o.flags.address, "front-door");
  if (lead === null) {
    deps.io.err("error: cannot work out an address this lead can be dialled at.");
    deps.io.err("       Pass one: `collie crew add <host> --address <this-lead-address>`.");
    return EXIT.FAIL;
  }
  const leadAddress = lead.address;
  // Named once, because it is the string the peer will dial forever and the operator did not type it
  // on this command line — a config value silently steering an enrollment is exactly what the
  // `--address`-only era made hard to see.
  if (lead.source === "public-url") {
    deps.emit({
      kind: "line",
      stream: "out",
      tone: "info",
      text: `  lead address ${leadAddress} (from COLLIE_PUBLIC_URL)`,
    });
  }

  const before = new Set(data.peers.map((p) => p.memberId));
  const minted = await commitCrewChange(deps.store, deps.audit, (current) =>
    current === null
      ? null
      : mintInvite(current, {
          now: deps.now(),
          label: o.flags.label ?? null,
          crewName: o.flags.name,
          random: deps.random,
        }),
  );
  if (minted === null) return EXIT.FAIL;
  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: "  minted a single-use, ten-minute invite; restarting the bridge so it can answer it…",
  });
  if ((await restartBridge(deps)) !== EXIT.OK) {
    deps.io.err("warn: the restart failed — the invite IS minted, but the running bridge still holds the");
    deps.io.err("      previous store and will refuse it. Run `collie restart` here, then re-run.");
  }

  // `<token>.<lead-fingerprint>` (§8.2), exactly the string `crew invite` prints — and it goes only
  // onto the ssh stream. It is never echoed, never an argument and never in an environment variable.
  const enrolled = await runner.run(
    enrollScript({
      root: o.root,
      leadAddress,
      peerAddress: o.peerAddress,
      label: o.flags.label ?? null,
    }),
    `${minted.token}.${data.self.fingerprint}`,
  );
  const enrollTransport = transportFailure(deps.io, o.host, enrolled);
  if (enrollTransport !== null) return enrollTransport;
  if (enrolled.code !== EXIT.OK) {
    for (const line of enrolled.stderr.split("\n")) if (line.trim() !== "") deps.io.err(line);
    // `collie join`'s own codes, passed through: they already distinguish refused from unreachable
    // from local state, and re-deciding them here would make one verb disagree with the other.
    if (enrolled.code === EXIT.REFUSED) return EXIT.REFUSED;
    if (enrolled.code === EXIT.UNREACHABLE) {
      deps.io.err(`       ${o.host} could not reach ${leadAddress}. That is the lead's ingress, not the peer's.`);
      deps.io.err(
        "       If that address is not dialable from there (reverse proxy, tailnet ACL), re-run with " +
          "--address <an-address-the-peer-CAN-dial>.",
      );
      return EXIT.UNREACHABLE;
    }
    if (enrolled.code === EXIT.STATE) return EXIT.STATE;
    return EXIT.FAIL;
  }
  deps.emit({ kind: "leg-done", leg: "enroll", ok: true, detail: `${o.host} answered the invite` });

  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: "  restarting the bridge so the new member takes effect…",
  });
  await restartBridge(deps);
  return verdict(deps, before, o.host, remember, o.runsOn);
}

/**
 * `collie restart` on the far machine, said out loud. `null` when it came back.
 *
 * The far machine's own verb, run there — never a unit name guessed from here, which this side has no
 * business knowing (CLAUDE.md).
 */
async function restartRemote(
  deps: Wired,
  runner: RemoteRunner,
  host: string,
  root: string,
): Promise<number | null> {
  deps.emit({
    kind: "line",
    stream: "out",
    tone: "info",
    text: `  restarting Collie on ${host} so the build it just took is the one it runs…`,
  });
  const restarted = await runner.run(restartScript(root));
  const transport = transportFailure(deps.io, host, restarted);
  if (transport !== null) return transport;
  // The member's install lock refused it (round 7, point 5): nothing was restarted, and the holder is named.
  if (restarted.code === LOCK_HELD_EXIT) {
    deps.io.err(`error: Collie on ${host} was not restarted — ${heldSentenceOf(restarted.stderr)}.`);
    deps.io.err(`       The new build is on disk there and the old one is still running. Run`);
    deps.io.err(`       \`collie restart\` on ${host} when it is done.`);
    return EXIT.FAIL;
  }
  if (restarted.code !== 0) {
    deps.io.err(`error: \`collie restart\` exited ${restarted.code} on ${host} — ${errorLine(restarted.stderr)}`);
    deps.io.err(`       The new build is on disk there and the old one is still running. Run`);
    deps.io.err(`       \`collie restart\` on ${host}, or its Herdr restart action.`);
    return EXIT.FAIL;
  }
  return null;
}

/**
 * What the member reports over the crew link NOW — the lead's own view, which is the only thing that
 * proves the restart took. Never fails the verb: an already-enrolled member this lead cannot reach is
 * a pre-existing condition `crew status` reports, not something this run broke.
 */
async function reportedNow(deps: Wired, data: TrustStoreData, memberId: string | null): Promise<string> {
  const member = data.peers.find((p) => p.memberId === memberId);
  if (member === undefined) return " — replaced its build and restarted it";
  const outcome = (await probeMembers(deps, data, [member])).get(member.memberId);
  if (outcome?.ok !== true) {
    deps.io.err(`warn: it was restarted, but this lead cannot reach it at ${member.address} to confirm.`);
    deps.io.err(`      Run \`collie doctor\` there; \`collie crew status\` here shows the same.`);
    return " — replaced its build and restarted it";
  }
  return ` — now running ${outcome.value.version ?? "a version it does not report"}`;
}

/**
 * The last line, and the one a script should branch on: **is the member non-provisional after first
 * contact?** — the lead's own `crew status` view, not the join's exit code, decides it.
 *
 * A `hello` that lands is exactly what `crew status` treats as clearing the provisional marker: the
 * member was enrolled AND has been reached at the address it named. A join that returned 0 into a
 * peer the lead cannot dial is the trap this whole verb exists to close, so it fails here.
 */
async function verdict(
  deps: Wired,
  before: ReadonlySet<string>,
  host: string,
  remember: (memberId: string) => Promise<void>,
  runsOn: string | null,
): Promise<number> {
  const fresh = await deps.reload();
  const added: TrustedMember | undefined = fresh?.peers.find((p) => !before.has(p.memberId));
  if (fresh === null || fresh.crew === null || added === undefined) {
    deps.io.err(`error: ${host} reported a successful join, but this lead's roster does not name a new member.`);
    deps.io.err("       Check `collie crew status` here and `collie doctor` there.");
    return EXIT.FAIL;
  }
  const probes = await probeMembers(deps, fresh, [added]);
  const outcome = probes.get(added.memberId);
  if (outcome?.ok === true) {
    await remember(added.memberId);
    deps.emit({
      kind: "verdict",
      ok: true,
      text:
        `"${added.memberId}" is a member of "${fresh.crew.name}" and answered at ${added.address}` +
        // The multiplexer leg 3 decided, so the last line says what the member drives as well as that
        // it joined. None is named when none runs there: that caveat already printed in leg 3.
        (runsOn === null ? "" : `, and runs on ${runsOn}`),
      // The same decision as data, for the summary line a several-host run ends with.
      runsOn,
    });
    return EXIT.OK;
  }
  deps.io.err(`error: "${added.memberId}" enrolled, but this lead cannot reach it at ${added.address} — the`);
  deps.io.err("       member is still PROVISIONAL, which is what a half-finished join looks like (§8.2).");
  deps.io.err(`       Run \`collie doctor\` on ${host}: it names the bind, the ACL and the clock, one per line.`);
  return EXIT.FAIL;
}

// ── Shared helpers ───────────────────────────────────────────────────────────

/**
 * The first of the three error families: **ssh never started, or could not authenticate.** Keyed off
 * `spawned` and ssh's own 255 — and the agent hint comes from ssh's ACTUAL stderr, never guessed
 * from an exit code, because 255 has a dozen causes and only one of them is a key.
 */
export function transportFailure(io: Io, host: string, r: RemoteResult): number | null {
  if (!r.spawned) {
    io.err(`error: could not start ssh — ${r.stderr.trim() || "it did not run"}.`);
    io.err("       `crew add` rides your own ssh: install it, or run the four steps by hand.");
    return EXIT.UNREACHABLE;
  }
  if (r.code !== 255) return null;
  io.err(`error: ssh could not reach ${host} — ${firstLine(r.stderr)}`);
  // BatchMode never prompts, so a host this machine has not met fails here instead of asking.
  if (/Host key verification failed/.test(r.stderr)) {
    io.err(`       connect once by hand (ssh ${host}) to accept its host key, then add it again`);
  }
  if (/Permission denied \(publickey/.test(r.stderr)) {
    io.err("       That is a key problem, not a Collie one: `ssh-add` your key (or name it in");
    io.err(`       ~/.ssh/config for ${host}) and re-run. Collie never touches your ssh configuration.`);
  }
  return EXIT.UNREACHABLE;
}

/**
 * A nested `collie restart`, bracketed.
 *
 * The restart is a whole verb with its own output — two lifecycle lines, the serve config, and the
 * boxed "Collie is running" banner, printed TWICE in one `crew add`. It writes through `deps.io`,
 * which on the rich path is the surface, so the bytes are already contained; the brackets are what
 * let the view collapse the block to one row, and keep it when the restart FAILED.
 */
async function restartBridge(deps: Wired): Promise<number> {
  const unit = unitName(deps.ctx.instance);
  const version = collieVersion(deps.ctx.root, (p) => deps.files.read(p));
  deps.emit({ kind: "restart-begin", label: `bridge restarted (${unit}) · ${version}` });
  const code = await deps.restart(deps.io);
  deps.emit({ kind: "restart-end", ok: code === EXIT.OK });
  return code;
}

export const firstLine = (text: string): string =>
  text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "(it said nothing)";

/**
 * The line to quote from a leg script's stderr: its OWN verdict.
 *
 * Every leg script ends its failing branch with an `error: …` line and a distinct exit code, so that
 * line is the diagnosis — and it is the LAST such line, because a step that fails may print one on
 * the way out of a nested command too. Taking the first non-empty line instead quotes whatever the
 * remote's tools said first, which is not the same thing and in the field was actively misleading:
 * a `crew add` install died with git's harmless `warning: option "updateshallow" is ignored…` in
 * front of it, hiding the build failure the script had already named.
 *
 * Falls back to {@link firstLine} when nothing on stderr is one of ours — a script that died before
 * reaching its own verdict (a shell syntax error, an OOM kill) still gets quoted rather than
 * swallowed.
 */
export const errorLine = (text: string): string => {
  const own = text.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("error:"));
  return own.length === 0 ? firstLine(text) : own[own.length - 1]!;
};

/** The address the lead will dial, read off the remote — or asked for, never guessed. */
async function resolvePeerHost(
  deps: Wired,
  probe: Probe,
  override: string | undefined,
): Promise<string | null> {
  // The flag was already refused at parse time, before any ssh ran (`crewAddRun`). Anything reaching
  // here is either the address the far machine reported for itself or a value typed at the prompt.
  if (override !== undefined && override !== "") return override;
  if (probe.address !== "") return probe.address;
  const answered = await deps.prompt(
    `This host has no tailnet address. What bare host should this lead dial it at (port ${PEER_HOST_PORT_HINT})?`,
  );
  if (answered === null) {
    deps.io.err("error: this host reported no tailnet address, and this run is not interactive.");
    deps.io.err("       Pass it: `collie crew add <host> --peer-address <bare-host-the-lead-can-dial>`.");
    return null;
  }
  const trimmed = answered.trim();
  if (trimmed === "") {
    deps.io.err("error: no address given — a peer the lead cannot dial stays provisional forever.");
    return null;
  }
  const refusal = peerHostRefusal(trimmed);
  if (refusal !== null) {
    for (const line of peerHostRefusalLines(trimmed, refusal)) deps.io.err(line);
    return null;
  }
  return trimmed;
}

/** Named once so the prompt and the flag's refusal cannot describe different things. */
const PEER_HOST_PORT_HINT = "--port";

/**
 * The refusal for a lead address a peer must not be told to enroll over, or `null` when it may stand.
 *
 * **Two things were wrong, and they compounded (F9).** The `http://` refusal is `collie join`'s, on
 * the far machine — so it ran at the END of leg 4, after the bundle push, the remote build, the
 * `.env` write and two full lead restarts, and it ended by naming `--insecure`: a flag `join` has and
 * `crew add` does not. Re-running with it produced the identical refusal. A closed loop with no exit,
 * paid for with a rebuilt member.
 *
 * So the check moves here, to parse time on the lead, and the remedy it names is one that exists.
 * **`crew add` will not grow `--insecure`**: this verb mints the token and pushes it down an ssh pipe
 * on the operator's behalf, and a flag that made it ship that token over plaintext would be Collie
 * accepting the risk for a machine it is not standing at. The consent belongs where the token is
 * spent — `collie join … --insecure`, typed on the peer, which is exactly what `cli/crew.ts` already
 * implements and what `cli/remote.ts`'s enroll leg says it never passes on the operator's behalf.
 *
 * Both sources of the address are checked, and neither costs anything: the flag, and
 * `COLLIE_PUBLIC_URL` (which `resolveSelfAddress` would otherwise pick up silently later). A derived
 * tailnet address carries no scheme and is dialled `https://`, so there is no third plaintext path.
 */
export function leadAddressRefusal(
  flag: string | undefined,
  publicUrl: string | undefined,
): string[] | null {
  const [address, source] =
    flag !== undefined && flag !== ""
      ? ([flag, "--address"] as const)
      : ([publicUrl?.trim() ?? "", "COLLIE_PUBLIC_URL"] as const);
  if (address === "") return null;
  if (!/^http:\/\//i.test(address)) return null;
  return [
    `error: refusing to enroll a peer over ${source}=${address} — the invite token and the crew`,
    "       secret would cross the wire in the clear. An on-path attacker who reads the token can",
    "       enroll THEIR OWN certificate as a member before your peer does (the lead admits on the",
    "       token alone), then holds the crew secret and a pinned link.",
    "       Give an encrypted address: https:// via `tailscale serve`, or your own TLS front door",
    "       (docs/deployment.md Variant C).",
    "       `crew add` has no --insecure and will not get one — it would ship the token over",
    "       plaintext on behalf of a machine you are not standing at. If this hop really is trusted,",
    "       own it where the token is spent: install Collie on that machine, run `collie crew invite`",
    "       here, and run `collie join <lead-address> <token> --insecure` THERE.",
    "       Nothing was pushed, built or restarted.",
  ];
}

/**
 * Why this `--peer-address` cannot be a member's bind, or `null` when it may stand.
 *
 * **The flag says *address*; the value is a bare HOST, and nothing checked which.** Leg 3 writes it
 * verbatim into the member's `COLLIE_HOST`, and this lead dials `` `${peerHost}:${port}` `` — so
 * `--peer-address 192.168.77.2:8787` printed `192.168.77.2:8787:8787` twice and wrote
 * `COLLIE_HOST=192.168.77.2:8787`, which `Bun.serve` can never bind. The member was left
 * half-enrolled with a dead service and nothing on screen naming the cause (F8).
 *
 * **Splitting `host:port` here instead was considered and refused.** `--port` already exists, and it
 * is not only the dial port: leg 1 probes it for a collision, leg 3 writes it as `COLLIE_PORT` and
 * leg 4 banks it in `crew-ops.json`. A second spelling that silently overrode the first is one more
 * way for those to disagree. One value, one flag — and this function is why the refusal can say so.
 *
 * Pure, and the whole check: it runs at parse time on the lead, before a single byte crosses ssh.
 */
export function peerHostRefusal(value: string): string | null {
  if (value.trim() !== value || value === "") return "it is empty or padded with whitespace";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return "it carries a scheme — a bind address is not a URL";
  if (value.includes("/")) return "it carries a path — a bind address is a host and nothing else";
  if (value.includes("@")) return "it carries a user — that is the ssh destination, not the bind";
  // Brackets are URL-authority syntax, and this value is a BIND: `resolveBridgeHost` hands
  // `COLLIE_HOST` to `Bun.serve` verbatim, which wants the literal bare. `[fd7a::1]:8787` is a port
  // and `[fd7a::1]` is a spelling this build will not vouch for — both are refused, by the same rule.
  if (value.includes("[") || value.includes("]")) {
    return "it is bracketed — COLLIE_HOST is a bind address, so write an IPv6 literal bare";
  }
  const colons = value.split(":").length - 1;
  // Exactly one colon is `host:port`. Two or more is a bare IPv6 literal, which cannot carry a port
  // without brackets — so it is a host, and the case above is the only one that can.
  if (colons === 1) return "it carries a port";
  return null;
}

/** The refusal as the operator reads it: what is wrong, then what a value that works looks like. */
export function peerHostRefusalLines(value: string, refusal: string): string[] {
  return [
    `error: --peer-address ${value} is not a bind address — ${refusal}.`,
    "       Give a BARE HOST — a hostname or an IP address and nothing else:",
    "         --peer-address collie-2.tail1234.ts.net    --peer-address 192.168.77.2",
    "       It is written verbatim into that machine's COLLIE_HOST, so it must be an address that",
    `       machine can BIND, and the port it is dialled on comes from \`${PEER_HOST_PORT_HINT}\`.`,
  ];
}

/**
 * The port the remote is ALREADY configured for. An absent `COLLIE_PORT` is the default, resolved
 * the same way `cli/context.ts` resolves it — not "unset", or a re-run would rewrite a `.env` that
 * already says the right thing.
 */
function configuredPort(probe: Probe): number {
  return /^\d+$/.test(probe.envport) ? Number(probe.envport) : DEFAULT_PORT;
}

function parsePort(raw: string | undefined): number | null {
  if (raw === undefined) return DEFAULT_PORT;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 && n < 65536 ? n : null;
}

/**
 * `git -C <root> …`, trimmed. `null` when git is absent or said no.
 *
 * Narrowed to the two seams it uses (rather than the whole `Wired` set) so `crew update` can read
 * this checkout's commit through the very same function — the commit both verbs push is one fact.
 */
export function gitOut(deps: Pick<CrewDeps, "ctx" | "exec">, args: readonly string[]): string | null {
  const r = deps.exec.capture("git", ["-C", deps.ctx.root, ...args]);
  return r.found && r.code === 0 ? r.stdout.trim() : null;
}

/**
 * The version the pushed COMMIT carries, read out of that commit rather than the working tree: the
 * bundle ships the commit, so a dirty manifest would have the install verify against a version the
 * far machine was never given.
 */
export function manifestVersionAt(deps: Pick<CrewDeps, "ctx" | "exec">, commit: string): string | null {
  const manifest = gitOut(deps, ["show", `${commit}:herdr-plugin.toml`]);
  if (manifest === null) return null;
  return /^version[ \t]*=[ \t]*"([^"]*)"/m.exec(manifest)?.[1] ?? null;
}

// ── Production wiring ────────────────────────────────────────────────────────

/** The real seams for `crew add`, layered onto the crew verbs' own set. */
export function crewAddDeps(base: CrewDeps): CrewAddDeps {
  return {
    ...base,
    remote: (target) => sshRunner(target, base.ctx.env, base.ctx.home, base.host),
    // Bun's built-ins, guarded by a tty check: a prompt nobody can answer must abort legibly rather
    // than read EOF as "yes".
    confirm: (question) => (process.stdin.isTTY === true ? confirm(question) : null),
    prompt: (question) => (process.stdin.isTTY === true ? prompt(question) : null),
    terminal: () => process.stdin.isTTY === true,
    gitBundle: async (commit, io) => {
      const git = base.exec.which("git");
      if (git === null) return null;
      const printErr = (stderr: string) => {
        const line = stderr.split("\n").find((l) => l.trim() !== "");
        if (line !== undefined) io.err(`       ${line.trim()}`);
      };
      // A bare commit sha is not a REF, and `git bundle create` refuses ("Refusing to create empty
      // bundle") unless it can record at least one — so bundle HEAD, not the sha. That's only safe
      // pinned to the exact commit if HEAD hasn't moved since the caller read it; the installer
      // (installScript, below) still pins exactly: it checks out `$COMMIT` and re-verifies
      // `rev-parse HEAD === $COMMIT` after the fact.
      const headResult = base.exec.capture("git", ["-C", base.ctx.root, "rev-parse", "HEAD"]);
      if (!headResult.found || headResult.code !== 0) {
        printErr(headResult.stderr);
        return null;
      }
      const head = headResult.stdout.trim();
      if (head !== commit) {
        io.err(`       HEAD moved to ${head.slice(0, 12)} since ${commit.slice(0, 12)} was read.`);
        return null;
      }
      // The ONE git child Collie starts outside `Exec`, so it applies the seam's rule by hand.
      // Without it an exported `GIT_DIR` would bundle a DIFFERENT repository and hand it to a peer,
      // and the `rev-parse HEAD` check above would pass while doing it, because that call reads the
      // same redirected repository. See `withoutGitRelocators` for why the environment can do this.
      const proc = Bun.spawn([git, "-C", base.ctx.root, "bundle", "create", "-", "HEAD"], {
        stdout: "pipe",
        stderr: "pipe",
        env: withoutGitRelocators(base.ctx.env),
      });
      const [bytes, stderr, code] = await Promise.all([
        new Response(proc.stdout).arrayBuffer(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      if (code !== 0 || bytes.byteLength === 0) {
        printErr(stderr);
        return null;
      }
      return Buffer.from(bytes).toString("base64").replace(/(.{76})/g, "$1\n");
    },
    reload: () => new TrustStore(base.ctx.stateDir).load(),
  };
}
