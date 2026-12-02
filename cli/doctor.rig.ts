// The fakes and the harness of `collie doctor`'s tests: every seam doctor reads, faked, and the run that
// reads its JSON. Moved out of cli/doctor.test.ts so a second test file can drive the same harness, because
// that file sits at its size ceiling (scripts/test-file-size.test.ts). Nothing here is a test.
import { join } from "node:path";
import { CREW_PROTOCOL_VERSION } from "../bridge/crew/enrollment.ts";
import { leadStore, member, T0 } from "../bridge/crew/fixtures.ts";
import { binaryName, HOST, hostFor } from "../bridge/host.ts";
import { markerFor } from "../bridge/crew/staleness.ts";
import { serializeTrustStore, TrustStore, type TrustStoreData, type TrustStoreIo } from "../bridge/crew/trust-store.ts";
import { fakeBeaconReader, FAKE_BEACON_NOW, type FakeBeacon } from "../bridge/beacon/fake.ts";
import { BEACON_SCHEMA_VERSION } from "../bridge/beacon/types.ts";
import type { JsonObject } from "../bridge/json.ts";
import { BEACON_HOOKS } from "./beacon.ts";
import type { CliContext } from "./context.ts";
import { cmdDoctor, type DoctorDeps, type Finding } from "./doctor.ts";
import type { AclTool, SaveResult } from "../bridge/icacls.ts";
import type { OwnerOnlyDeps } from "../bridge/owner-only.ts";
import { HOOK_MARKER } from "./hooks.ts";
import type { LinkProbe } from "./link.ts";
import type { DoctorView, Ui } from "./render.ts";
import { capture, context, CONFIG, fakeExec, fakeFiles, fakeLinkFs, fakeOps, HOME, ROOT, type Scripted, type SeededFiles, type SeededOps, STATE } from "./fakes.ts";
import { loadProfiles } from "../web/src/lib/surface/profile.ts";
import type { PairedDevice } from "../bridge/pairing.ts";
import { collieBinary } from "./unit.ts";
import { type ConfigFileLayer } from "../bridge/config-source.ts";

export const HANDLER = `${CONFIG}/tailscale-managed-handler`;
/** The name `collie link` publishes, and the directory it lives in (ADR 0021). Built with `join`, as the code builds it. */
export const LINK_DIR = join(HOME, ".local", "bin");
export const LINK_AT = join(LINK_DIR, "collie");
/** This checkout's compiled binary: `bin/collie` on POSIX, `bin/collie.exe` on Windows. */
export const OWN_BINARY = collieBinary(ROOT);
/**
 * A PATH entry that holds a `collie`, as a package or the Windows installer leaves one. Both names,
 * so a test that pins another host than the machine's still finds its own.
 */
export const PATH_DIR = "/usr/local/bin";
export const PATH_COLLIE = join(PATH_DIR, binaryName(HOST));
export const PATH_COLLIE_OTHER = join(PATH_DIR, binaryName(hostFor(HOST.platform === "win32" ? "linux" : "win32")));
export const SOCKET = "/home/pat/.config/herdr/herdr.sock";
export const HOSTPORT = "laptop.tail.ts.net:443";
export const PROXY = "http://127.0.0.1:8787";

/** A `tailscale serve status --json` in which Collie's own root mount is live. */
export const SERVE_OK = JSON.stringify({
  TCP: { "443": { HTTPS: true } },
  Web: { [HOSTPORT]: { Handlers: { "/": { Proxy: PROXY } } } },
});
/** A netmap whose inbound packet filter admits somebody — the "can't disprove" case. */
export const NETMAP_OPEN = JSON.stringify({ PacketFilter: [{ IPProto: ["tcp"] }] });
/** A netmap whose inbound packet filter is EMPTY — deny-all, the only thing this probe can prove. */
export const NETMAP_DENY = JSON.stringify({ PacketFilter: [] });

/** The netmap probe is bounded by the `Exec` seam itself, so the call is plain `tailscale debug netmap`. */
export const netmapAnswers = (json: string): NonNullable<Scripted["answers"]> => [["tailscale debug netmap", { stdout: json }]];

/** `herdr integration status` on a host where every journalled agent's hook is current (issue #137). */
export const INTEGRATION_OK = [
  "claude: installed (/home/pat/.claude/hooks/herdr-agent-state.sh)",
  "codex: installed (/home/pat/.codex/herdr-agent-state.sh)",
  "pi: installed (/home/pat/.pi/agent/extensions/herdr-agent-state.ts)",
  "opencode: installed (/home/pat/.config/opencode/plugins/herdr-agent-state.js)",
  "grok: installed (/home/pat/.grok/hooks/herdr-agent-state.sh)",
].join("\n");

export const HEALTHY_ANSWERS: NonNullable<Scripted["answers"]> = [
  // At or above the Windows minimum (`HERDR_MIN_WINDOWS`), because this suite runs on the real host
  // and a Windows run would otherwise warn on a healthy fixture.
  ["herdr --version", { stdout: "herdr 0.9.3\n" }],
  // A healthy checkout can say where it came from: `update` asserts `origin` against the configured
  // update source before it fetches, so an origin-less checkout is a real (reported) problem.
  [`git -C ${ROOT} remote get-url origin`, { stdout: "https://github.com/AltanS/collie.git\n" }],
  [`git -C ${ROOT} symbolic-ref --short HEAD`, { stdout: "main\n" }],
  ["herdr integration status", { stdout: INTEGRATION_OK }],
  [
    "tailscale status --json",
    // `CertDomains` is what says this tailnet HAS https at all — without it the front-door check
    // reports a tailnet that can carry no door (#172), which is not what these fixtures describe.
    { stdout: JSON.stringify({ Self: { DNSName: "laptop.tail.ts.net." }, CertDomains: ["laptop.tail.ts.net"] }) },
  ],
  ["tailscale serve status --json", { stdout: SERVE_OK }],
  ...netmapAnswers(NETMAP_OPEN),
];

/** A status that names no node but DOES name a certificate domain: no hostname, https available. */
export const CERTS_ONLY = JSON.stringify({ CertDomains: ["laptop.tail.ts.net"] });

/**
 * The files a healthy install has: a built bundle, a Herdr socket, an ownership record — and the
 * agent's own settings carrying a current emitter entry pinned to a binary that exists.
 *
 * The emitter is in the BASELINE so the contract test above it can go on asserting that a healthy
 * install warns about nothing. Its absence is a warn rather than an error (a Herdr operator never
 * installs one), and that case is seeded explicitly by the tests that are about it.
 */
export function healthyFiles(): SeededFiles {
  return {
    [SETTINGS]: settingsWith(hookCommand(OWN_BINARY)),
    [OWN_BINARY]: "#!/bin/sh",
    [`${ROOT}/web/dist/index.html`]: "<!doctype html>",
    [`${ROOT}/web/dist/assets/app.js`]: "//",
    [`${ROOT}/web/dist/build-info.json`]: JSON.stringify({ version: "1.0.0-alpha.12" }),
    [SOCKET]: "",
    [HANDLER]: `https:443|${HOSTPORT}|${PROXY}\n`,
    // One journal root with something in it. In the BASELINE for the same reason the emitter is:
    // `journal-roots` warns when no root is there at all, and the contract test above asserts a
    // healthy install warns about nothing (issue #137).
    [`${HOME}/.claude/projects/-home-pat-repo/9f3c.jsonl`]: "{}",
    // One paired device. Pairing is always on (ADR 0086), so a healthy install has one: with none,
    // `pairing` warns that every route but health and pair answers `device not paired`.
    [PAIRED_DEVICES]: pairedRegistry([{ label: "phone" }]),
    // A `collie` on PATH: a fresh install with none warns on `path-link` (the setup check).
    [PATH_COLLIE]: "",
    [PATH_COLLIE_OTHER]: "",
  };
}

/** One `sends-<harness>` row per harness with a profile (M71 spec 01), there whether or not a send ran. */
/** The link rows (M99 spec 09), one per harness, in the order `collie harness status` lists them. */
export const LINK_CHECKS = ["link-claude", "link-pi", "link-omp", "link-opencode"];
export const SENDS_CHECKS = [...loadProfiles().keys()].map((id) => `sends-${id}`);

/** Where the bridge keeps its paired devices, under the fake state dir. */
export const PAIRED_DEVICES = `${STATE}/paired-devices.json`;

/** A `paired-devices.json` body: hash-shaped entries only, never a real token. */
export function pairedRegistry(devices: { label: string; expiresAt?: number }[]): string {
  return JSON.stringify({
    devices: devices.map((d, i): PairedDevice => {
      const row: PairedDevice = { label: d.label, tokenHash: String(i).repeat(64), createdAt: 1, lastSeenAt: 1 };
      if (d.expiresAt !== undefined) row.expiresAt = d.expiresAt;
      return row;
    }),
  });
}

/**
 * The owner-only seams with no disk and no `icacls`. `trees[path]` is what `icacls /save /T` wrote
 * for that folder (lines captured on the VM); a folder not named reads as a private profile folder.
 * `absent` paths do not exist; a name ending in `.env`, `.json` or `.toml` is a file. `owners` is
 * what one `Get-Acl` would answer. The repair and mkdir seams throw: doctor changes nothing.
 */
/** A `/save` that ran out of time, as the fake's answer for a folder. */
export const ACL_TIMED_OUT = "\u0000timed-out";
/** A `/save` that wrote no list (FAT, exFAT, a share: simulated). */
export const ACL_NO_LIST = "\u0000no-list";

/** The repair and mkdir seams of {@link fakeOwnerOnly}: doctor changes no access list. */
const fail = (): never => {
  throw new Error("doctor must never change an access list");
};

export function fakeOwnerOnly(
  trees: Record<string, string>,
  over: { absent?: readonly string[]; owners?: Record<string, string>; lists?: Record<string, string[]> } = {},
): OwnerOnlyDeps {
  const acl: AclTool = {
    save: (path) => {
      const answer = trees[path] ?? `x\r\nD:(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${WIN_SID})\r\n`;
      if (answer === ACL_TIMED_OUT) return { kind: "timed-out" } satisfies SaveResult;
      return { kind: "ok", code: answer === ACL_NO_LIST ? 1 : 0, text: answer === ACL_NO_LIST ? "" : answer } satisfies SaveResult;
    },
    icacls: fail,
    reset: fail,
    whoami: () => ({ code: 0, stdout: `"pc\\pat","${WIN_SID}"\r\n`, timedOut: false }),
    descriptors: (paths) => new Map(paths.flatMap((p) => (over.owners?.[p] === undefined ? [] : [[p, over.owners[p]!] as const]))),
  };
  return {
    acl,
    stat: (path) => ((over.absent ?? []).includes(path) ? null : { dir: !/(\.env|\.json|\.toml)$/.test(path), mode: 0o600, nlink: 1 }),
    isLink: () => false,
    realpath: (path) => path,
    list: (path) => over.lists?.[path] ?? [],
    mkdir: fail,
    writeBackup: fail,
    removeFile: fail,
    env: { USERPROFILE: WIN_HOME, APPDATA: `${WIN_HOME}\\AppData\\Roaming`, LOCALAPPDATA: `${WIN_HOME}\\AppData\\Local`, SystemRoot: "C:\\Windows" },
    home: WIN_HOME,
    now: () => T0,
  };
}

/** A width no row reaches, so a plain row stays one line. */
export const WIDE = 10_000;

export const WIN_HOME = "C:\\Users\\Rehearse Ünal";
export const WIN_SID = "S-1-5-21-1678274354-1849132225-3673151578-1000";

export interface Harness {
  deps: DoctorDeps;
  io: ReturnType<typeof capture>;
  files: ReturnType<typeof fakeFiles>;
  requests: string[];
  /** Every request with the headers it carried — the identity `doctor` shows its own bridge (#238). */
  sent: { url: string; headers: Record<string, string> }[];
  /** Every `<tool> <args…>` this run spawned — how the mux probe's ONE invocation is pinned. */
  calls: string[];
}

/**
 * Build a harness. `initial` is the trust store on disk (`null` = never enrolled), `replies` answers
 * each `hello` in order, and `over` replaces any seam or the seeded filesystem.
 */
/** What {@link fakeUi} hands back: the renderer seam, and the views it was handed. */
export interface FakeUi {
  ui: Ui;
  views: DoctorView[];
}

/**
 * A recording stand-in for the terminal renderer. Its presence is the whole of the seam: `doctor`
 * hands it the findings it would otherwise have formatted, and prints nothing itself.
 */
export function fakeUi(): FakeUi {
  const views: DoctorView[] = [];
  return {
    views,
    ui: {
      doctor: async (view) => void views.push(view),
      status: async () => {},
      crewMembers: async () => {},
    },
  };
}

/** The context overrides this harness passes through, built one property at a time. */
export function contextOver(over: {
  root?: string;
  configLayer?: ConfigFileLayer;
}): Partial<CliContext> {
  const out: Partial<CliContext> = { socket: SOCKET };
  if (over.root !== undefined) out.root = over.root;
  if (over.configLayer !== undefined) out.configLayer = over.configLayer;
  return out;
}

export function harness(
  initial: TrustStoreData | null,
  replies: (Response | Error)[] = [],
  over: {
    env?: Record<string, string | undefined>;
    files?: Record<string, string>;
    answers?: Scripted["answers"];
    absent?: string[];
    /** What is at `~/.local/bin/collie`; absent — nothing linked — is the default. */
    link?: Record<string, LinkProbe>;
    /** The beacon directory this host has right now; empty is the default. */
    beacons?: FakeBeacon[];
    /** The plugin root this Collie resolved — a staged checkout's is a worktree under `versions/`. */
    root?: string;
    /** The two `config.toml` files this run read. No file at all is the default. */
    configLayer?: ConfigFileLayer;
    /** Wires the ops store, seeded with these records — which is what turns `crew-candidates` on. */
    ops?: SeededOps;
  } = {},
): Harness {
  const contents = initial === null ? null : serializeTrustStore(initial);
  const io: TrustStoreIo = {
    read: async () => contents,
    write: async () => {
      throw new Error("doctor must never write the trust store");
    },
  };
  const out = capture();
  const files = fakeFiles(over.files ?? healthyFiles());
  const exec = fakeExec({ answers: over.answers ?? HEALTHY_ANSWERS, absent: over.absent });
  const requests: string[] = [];
  const sent: { url: string; headers: Record<string, string> }[] = [];
  let n = 0;
  return {
    deps: {
      // As in cli/crew.test.ts: the peer client races the fake fetch against a REAL timer, so the
      // budget is set far above anything this process could stall for.
      ctx: context({ COLLIE_CREW_TIMEOUT_MS: "60000", PATH: PATH_DIR, ...over.env }, contextOver(over)),
      host: HOST,
      io: out,
      exec,
      files,
      link: fakeLinkFs(over.link),
      store: new TrustStore(STATE, io),
      ops: over.ops === undefined ? undefined : fakeOps(over.ops),
      fetch: async (url, init) => {
        requests.push(url);
        sent.push({ url, headers: Object.fromEntries(new Headers(init?.headers)) });
        // The telemetry row asks the bridge on its own route. A case that is not about it scripts no
        // answer, and the row must not take a reply meant for a later read: the bridge is silent.
        if (url.endsWith("/api/telemetry")) throw new Error("no bridge answered /api/telemetry");
        const reply = replies[n++];
        if (reply === undefined) return hello();
        if (reply instanceof Error) throw reply;
        return reply;
      },
      // An in-memory beacon directory (bridge/beacon/fake.ts): no state directory, no live process,
      // and — the point of the seam — nothing `doctor` could write even if it tried.
      beacons: fakeBeaconReader(over.beacons ?? []),
      now: () => T0,
      // Every secret path present and owner-only. The `secrets-private` cases build their own.
      ownerOnly: fakeOwnerOnly({}),
      // Wide enough that no row wraps: the cases below read one row as one line. The layout has its
      // own suite (doctor-layout.test.ts), and the golden below runs at 80.
      columns: WIDE,
    },
    io: out,
    files,
    requests,
    sent,
    calls: exec.calls,
  };
}

/** §5's body: the two required fields, and the version a member may or may not name. */
export interface HelloBody {
  protocol: number;
  member: string;
  version?: string;
  surfaceVersion?: number;
}

/** A `hello` answer: §6's two headers, the optional §5 `version`, and an HTTP `Date` the clock reads. */
export function hello(
  over: { version?: string | null; date?: number | null; memberId?: string; surfaceVersion?: number } = {},
): Response {
  const headers = new Headers({
    "content-type": "application/json",
    "x-crew-protocol": String(CREW_PROTOCOL_VERSION),
    "x-crew-member": over.memberId ?? "laptop",
  });
  if (over.date !== null) headers.set("date", new Date(over.date ?? T0).toUTCString());
  const version = over.version === undefined ? "1.0.0-alpha.12" : over.version;
  const body: HelloBody = { protocol: CREW_PROTOCOL_VERSION, member: over.memberId ?? "laptop" };
  if (version !== null) body.version = version;
  if (over.surfaceVersion !== undefined) body.surfaceVersion = over.surfaceVersion;
  return new Response(JSON.stringify(body), { status: 200, headers });
}

/** A `--json` run read back: its exit code, its findings in order, and the same keyed by check. */
export interface JsonRun {
  code: number;
  byCheck: Map<string, Finding>;
  raw: Finding[];
}

/** The `--json` findings, keyed by check. Every assertion below reads the contract, not the prose. */
export async function findings(h: Harness): Promise<JsonRun> {
  const code = await cmdDoctor(h.deps, ["--json"]);
  // SAFETY: `--json` prints exactly the `Finding[]` `cmdDoctor` serialised, on stdout, and nothing
  // else — which is what the "prints an array on stdout and nothing else" test below pins. A run
  // that printed anything else fails to parse here, which is the failure this suite wants.
  const raw = JSON.parse(h.io.stdout.join("\n")) as Finding[];
  return { code, byCheck: new Map(raw.map((f) => [f.check, f])), raw };
}

export const LEAD = leadStore({ peers: [member({ memberId: "laptop" })] });

/** A boot marker that matches a store exactly — the "the running bridge holds this roster" case. */
export const markerFile = (data: TrustStoreData): SeededFiles => ({
  [`${STATE}/crew-runtime.json`]: JSON.stringify(markerFor(data, T0, 42)),
});

/** A seed with one path taken out of it — the "that file is simply not there" cases. */
export function without(files: SeededFiles, path: string): SeededFiles {
  const rest = { ...files };
  delete rest[path];
  return rest;
}

/** The Claude settings file `hooks install claude` writes on a default host. */
export const SETTINGS = `${HOME}/.claude/settings.json`;

/** A settings document carrying our entry on every registered event, at `version`. */
export function settingsWith(command: string, check = true): string {
  const hooks: JsonObject = {};
  for (const registration of BEACON_HOOKS) {
    // The UserPromptSubmit and SessionStart groups carry the reminder of open asks beside the emitter, as an install writes it (.adr/0178).
    const extra = check && (registration.event === "UserPromptSubmit" || registration.event === "SessionStart") ? [{ type: "command", command: command.replace(" beacon emit ", " beacon asks ") }] : [];
    hooks[registration.event] = [{ matcher: registration.matcher, hooks: [{ type: "command", command }, ...extra] }];
  }
  return JSON.stringify({ hooks }, null, 2);
}

/** The command an install at `version` would have written, pinned to `binary`. */
export const hookCommand = (binary: string, version = HOOK_MARKER): string => `${binary} beacon emit ${version}`;

/** One beacon on disk, alive or not. Markers are opaque here — this suite only counts. */
export function beacon(pid: number, alive: boolean): FakeBeacon {
  return {
    alive,
    record: {
      schemaVersion: BEACON_SCHEMA_VERSION,
      harness: "claude",
      session: { kind: "id", value: `session-${String(pid)}` },
      status: "idle",
      pid,
      pidStartTime: pid * 10,
      markers: [{ namespace: "fixture", scope: "/socket", pane: `%${String(pid)}` }],
      heartbeatMs: FAKE_BEACON_NOW - 1000,
    },
  };
}
