// The fake transport and the harness of `collie crew add` (moved out of `cli/remote.test.ts`, which
// imports it, so a second test file can drive the same fakes). Nothing here spawns `ssh`.
import { AuditLog, type AuditEntry } from "../bridge/audit.ts";
import { CREW_PROTOCOL_VERSION } from "../bridge/crew/enrollment.ts";
import {
  leadStore,
  material,
  member,
  T0,
} from "../bridge/crew/fixtures.ts";
import {
  serializeTrustStore,
  TrustStore,
  type TrustStoreData,
  type TrustStoreIo,
} from "../bridge/crew/trust-store.ts";
import {
  capture,
  context,
  fakeExec,
  fakeFiles,
  fakeOps,
  HOME,
  ROOT,
  type SeededFiles,
  type SeededOps,
  probeDefaults,
  probeOutput,
  type ProbeField,
} from "./fakes.ts";
import { sshResolveArgs } from "./candidates.ts";
import type { InstallKind } from "./install-kind.ts";
import { EXIT } from "./io.ts";
import { cmdCrewAdd, type CrewAddDeps, type RemoteResult } from "./remote.ts";
import { realExec } from "./sys.ts";
import { hostFor } from "../bridge/host.ts";

// ── The fake transport ───────────────────────────────────────────────────────

export type Leg = "probe" | "instance-line" | "install" | "configure" | "membership" | "enroll" | "restart" | "mux-probe";

/** Which leg a script is, read off the script itself — so a test never depends on call ordering. */
export function legOf(script: string): Leg {
  if (script.includes("collie-probe:")) return "probe";
  if (script.includes("collie-instance-line=")) return "instance-line";
  if (script.includes("collie-install:")) return "install";
  if (script.includes("collie-configure:")) return "configure";
  if (script.includes("crew status --no-probe")) return "membership";
  if (script.includes("_mux-probe")) return "mux-probe";
  if (script.includes('"$ROOT/bin/collie" restart')) return "restart";
  if (script.includes("'join'")) return "enroll";
  throw new Error(`unrecognised leg script:\n${script}`);
}

export interface Recorded {
  /** The ssh target this run's runner was made for. */
  host: string;
  leg: Leg;
  script: string;
  stdin: string | undefined;
}

export const COMMIT = "abc123def4567890abc123def4567890abc123de";
export const VERSION = "1.2.3";
export const REMOTE_HOME = "/home/pat";
export const REMOTE_CHECKOUT = `${REMOTE_HOME}/.collie`;
export const TAILSCALE_JSON = JSON.stringify({ Self: { DNSName: "desk.tail.ts.net." } });

// `probeDefaults()` FIRST, then this suite's own values. The shared table is the one place the
// field list lives (`cli/fakes.ts`, held against the golden script by `cli/probe-contract.test.ts`),
// so this cannot be short a field the way it was until 2026-10-01. What stays here is the VALUES,
// which are this suite's subject: a fresh member, nothing installed yet.
export const PROBE_DEFAULTS = {
  ...probeDefaults(),
  home: REMOTE_HOME,
  git: "/usr/bin/git",
  bun: "/home/pat/.bun/bin/bun",
  herdr: "/usr/local/bin/herdr",
  configdir: "/home/pat/.config/herdr/plugins/config/herdr.collie",
  envhost: "",
  envport: "",
  // A machine whose Collie has been started once: `collie start` writes `COLLIE_MUX` into the
  // config-dir `.env` and a solo collie leaves `COLLIE_HOST` unset (`cli/mux.ts`, F23). So the
  // default member has already chosen, and leg 3 asks its machine nothing — the cases that DO ask
  // seed `envmux: ""` themselves.
  envmux: "herdr",
  checkout: "",
  checkoutgit: "",
  installroot: "",
  commit: "",
  branch: "",
  dirty: "",
  dirtyfiles: "",
  version: "",
  address: "100.64.10.9",
  port: "free",
  curl: "/usr/bin/curl",
  tar: "/usr/bin/tar",
  sha256: "/usr/bin/sha256sum",
} satisfies Record<string, string>;

/** Leg 1's stdout, as the remote would print it. */
export function probeOut(over: Partial<Record<ProbeField, string>> = {}): string {
  return probeOutput({ ...PROBE_DEFAULTS, ...over });
}

/**
 * What the member's own `collie _mux-probe` prints — the same JSON `cli/mux-probe.ts` writes.
 *
 * Built from the names rather than hand-typed, so a case says "two multiplexers run there" and
 * nothing else about the format.
 */
export function muxProbeOut(names: readonly string[], explicit: string | null = null): string {
  const found = names.map((mux) => ({ mux, evidence: `a ${mux} thing` }));
  return `${JSON.stringify({ explicit, found })}\n`;
}

export const SOLO_STATUS = [
  "mode: solo — this collie is not in a crew (no trust store, or an empty one).",
  "  `collie crew invite` here makes it a lead; `collie join …` makes it a peer.",
].join("\n");

export type LegAnswers = Partial<Record<Leg, Partial<RemoteResult>>>;

export interface Harness {
  deps: CrewAddDeps;
  io: ReturnType<typeof capture>;
  calls: Recorded[];
  closed: number;
  data(): TrustStoreData | null;
  restarts: number;
  /** How many times the lead was asked for a `git bundle` — zero on the release route. */
  bundles: number;
  /** Every LOCAL spawn, in order — what the candidate picker asked this machine. */
  exec: { calls: string[] };
  /** The ops store the run wrote to, for the record it left. */
  ops: ReturnType<typeof fakeOps>;
}

export interface HarnessOptions {
  store?: TrustStoreData | null;
  answers?: LegAnswers;
  /** The whole result for a leg, bypassing the defaults — for `spawned:false` and ssh's own 255. */
  confirm?: boolean | null;
  prompt?: string | null;
  /** What the lead's store looks like when it is re-read after the join. */
  after?: TrustStoreData | null;
  /** The same, per join in order: the first re-read gets the first, and the last one repeats. */
  afterEach?: TrustStoreData[];
  /** The lead's checkout has uncommitted changes, which the bundle leg warns about. */
  dirty?: true;
  /** Probe fields per host: a host that already runs a Collie to replace, say. */
  probes?: Readonly<Record<string, Partial<Record<ProbeField, string>>>>;
  /** A result for EVERY leg of one host, bypassing the defaults — a host that cannot be reached. */
  broken?: Readonly<Record<string, Partial<RemoteResult>>>;
  /** Answers `hello` in the final verdict. `false` = the member does not answer. */
  reachable?: boolean;
  flags?: string[];
  /** Extra resolved env — `COLLIE_PUBLIC_URL` is the one that steers the lead's own address. */
  env?: Record<string, string>;
  /** Seed for the ops store — how `crew add` remembers a host it already reached. */
  ops?: SeededOps;
  /** `~/.ssh/config`'s contents, for the candidate picker. Absent ⇒ there is no such file. */
  sshConfig?: string;
  /** Any other file the picker may read — an ssh `Include` target, say. */
  extraFiles?: Readonly<Record<string, string>>;
  /** `herdr machine list --json`'s stdout. Absent ⇒ there is no `herdr` binary to ask. */
  machines?: string;
  /** `hc machine ls --json`'s stdout. Absent ⇒ there is no `hc` binary to ask. */
  coreMachines?: string;
  /** A core that is not running: `hc` answers `unavailable` as JSON on stdout and exits 5. */
  coreStopped?: true;
  /** `ssh -G <target>` output per target. Absent ⇒ there is no `ssh` to resolve with. */
  resolve?: Readonly<Record<string, string>>;
  /** This lead's install kind. Absent ⇒ a linked clone, the kind every earlier test assumed. */
  installKind?: InstallKind;
  /** `COLLIE_SERVE_PORT`'s resolved value — the front door's port, when it is not 443. */
  servePort?: number;
}

export function harness(opts: HarnessOptions = {}): Harness {
  const initial = opts.store === undefined ? leadStore() : opts.store;
  let contents = initial === null ? null : serializeTrustStore(initial);
  const storeIo: TrustStoreIo = {
    read: async () => contents,
    write: async (_p, d) => {
      contents = d;
    },
  };
  const store = new TrustStore("/state", storeIo);
  const ops = fakeOps(opts.ops);
  const out = capture();
  const calls: Recorded[] = [];
  const audit: AuditEntry[] = [];
  let restarts = 0;
  let closed = 0;
  let bundles = 0;
  let reloads = 0;

  // The candidate picker's two sources, and the resolver. All three are ABSENT by default, so every
  // test written before the picker existed sees the machine it always saw: no ssh config, no `herdr`
  // to ask for a machine list, and no `ssh` to resolve an alias with.
  const seeded: SeededFiles = { ...opts.extraFiles };
  if (opts.sshConfig !== undefined) seeded[`${HOME}/.ssh/config`] = opts.sshConfig;
  const answers: [string, Partial<ReturnType<typeof realExec>["capture"]> | { stdout: string }][] = [
    [`git -C ${ROOT} rev-parse HEAD`, { stdout: `${COMMIT}\n` }],
    [`git -C ${ROOT} status --porcelain`, { stdout: opts.dirty === true ? " M cli/remote.ts\n" : "" }],
    [`git -C ${ROOT} show ${COMMIT}:herdr-plugin.toml`, { stdout: `version = "${VERSION}"\n` }],
    ["tailscale status --json", { stdout: TAILSCALE_JSON }],
  ];
  if (opts.machines !== undefined) answers.push(["herdr machine list --json", { stdout: opts.machines }]);
  if (opts.coreMachines !== undefined) answers.push(["hc machine ls --json", { stdout: opts.coreMachines }]);
  if (opts.coreStopped === true) {
    const stopped = { error: { kind: "unavailable", message: "the core listens at /run/user/1000/herdr-core/default.sock" } };
    answers.push(["hc machine ls --json", { code: 5, stdout: JSON.stringify(stopped) }]);
  }
  for (const [target, stdout] of Object.entries(opts.resolve ?? {})) {
    answers.push([`ssh ${sshResolveArgs(target).join(" ")}`, { stdout }]);
  }
  const exec = fakeExec({
    absent: [
      ...(opts.machines === undefined ? ["herdr"] : []),
      ...(opts.coreMachines === undefined && opts.coreStopped !== true ? ["hc"] : []),
      ...(opts.resolve === undefined ? ["ssh"] : []),
    ],
    answers,
  });

  const deps: CrewAddDeps = {
    host: hostFor("linux"),
    // The same reason `cli/crew.test.ts` sets this: the real `setTimeout` in `PeerClient` must never
    // fire and report a fake peer as unreachable.
    ctx: context(
      { COLLIE_CREW_TIMEOUT_MS: "60000", ...opts.env },
      opts.servePort === undefined ? {} : { servePort: opts.servePort },
    ),
    io: out,
    exec,
    files: fakeFiles(seeded),
    store,
    ops,
    // SAFETY: `AuditLog` hands its sink the line it just serialised from an `AuditEntry` — the
    // log's own round trip, not foreign input.
    audit: new AuditLog((l: string) => void audit.push(JSON.parse(l) as AuditEntry), { now: () => T0 }),
    fetch: async () =>
      opts.reachable === false
        ? Promise.reject(new Error("connection refused"))
        : new Response(JSON.stringify({ protocol: CREW_PROTOCOL_VERSION, member: "nas", version: VERSION }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-crew-protocol": String(CREW_PROTOCOL_VERSION),
              "x-crew-member": "nas",
            },
          }),
    now: () => T0,
    random: (() => {
      let i = 0;
      return () => `r${++i}`;
    })(),
    mintIdentity: () => Promise.resolve(material("fresh")),
    readStdin: () => Promise.resolve(""),
    restart: () => {
      restarts += 1;
      return Promise.resolve(EXIT.OK);
    },
    serve: () => Promise.resolve(EXIT.OK),
    unserve: () => EXIT.OK,
    clearNotifications: () => Promise.resolve(),
    remote: (host) => ({
      run: async (script, stdin) => {
        const leg = legOf(script);
        calls.push({ host, leg, script, stdin });
        const canned = opts.broken?.[host] ?? opts.answers?.[leg] ?? {};
        const stdout =
          leg === "probe"
            ? probeOut(opts.probes?.[host])
            : leg === "mux-probe"
              ? muxProbeOut(["herdr"])
              : leg === "membership"
                ? SOLO_STATUS
                : leg === "install"
                  ? `collie-install:root=${REMOTE_CHECKOUT}\ncollie-install:version=${VERSION}`
                  : "";
        const fallback: RemoteResult = { code: 0, stdout, stderr: "", spawned: true };
        return { ...fallback, ...canned };
      },
      close: () => {
        closed += 1;
      },
    }),
    confirm: () => (opts.confirm === undefined ? true : opts.confirm),
    prompt: () => opts.prompt ?? null,
    gitBundle: () => {
      bundles += 1;
      return Promise.resolve("QkFTRTY0LWJ1bmRsZQ==");
    },
    installKind: () => opts.installKind ?? { kind: "linked-clone", alsoLayout: false },
    reload: () => {
      const each = opts.afterEach;
      if (each !== undefined) return Promise.resolve(each[Math.min(reloads++, each.length - 1)] ?? null);
      return Promise.resolve(
        opts.after === undefined
          ? leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] })
          : opts.after,
      );
    },
  };

  return {
    deps,
    io: out,
    calls,
    get closed() {
      return closed;
    },
    data: () => store.current(),
    ops,
    get restarts() {
      return restarts;
    },
    get bundles() {
      return bundles;
    },
    exec,
  };
}

export const text = (io: ReturnType<typeof capture>): string => [...io.stdout, ...io.stderr].join("\n");
export const run = (h: Harness, args: string[] = ["nas.example"]): Promise<number> => cmdCrewAdd(h.deps, args);
