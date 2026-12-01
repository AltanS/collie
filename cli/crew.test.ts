import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { carryAll, machine, putOnTrick, removeCarryDirs } from "../bridge/crew/carry-fixtures.ts";
import { crewRuntimePath, formatMarker, NO_RUNTIME_FACTS } from "../bridge/crew/staleness.ts";
import { StandbyTricksStore } from "../bridge/crew/standby-tricks.ts";
import { parseHillList, StandbyHillStore } from "../bridge/crew/standby-hill.ts";
import { decision } from "../bridge/hill/fixtures.ts";
import { adoptAtBoot, readAdoptMarker } from "../bridge/crew/carry-boot.ts";
import { DECISIONS_FILE, hillDir, HillStore } from "../bridge/hill/store.ts";
import { switchesPath } from "../bridge/tricks/paths.ts";
import { parseSwitches } from "../bridge/tricks/switches.ts";

import { AuditLog, type AuditEntry } from "../bridge/audit.ts";
import {
  createTrustStore,
  HANDOVER_TTL_MS,
  CREW_PROTOCOL_VERSION,
  selfIdentity,
  type EnrollResponse,
} from "../bridge/crew/enrollment.ts";
import { fp, leadStore, material, member, CREW, peerStore, T0 } from "../bridge/crew/fixtures.ts";
import type { CrewTlsOptions } from "../bridge/crew/transport.ts";
import {
  serializeTrustStore,
  TrustStore,
  type TrustStoreData,
  type TrustStoreIo,
} from "../bridge/crew/trust-store.ts";
import { capture, CONFIG, context, fakeExec, fakeFiles, fakeOps, ROOT, STATE } from "./fakes.ts";
import { EXIT, type Io } from "./io.ts";
import {
  cmdJoin,
  cmdLeave,
  cmdCrew,
  cmdCrewApprovePromote,
  cmdCrewInvite,
  cmdCrewRemove,
  cmdCrewRename,
  cmdCrewRotate,
  cmdCrewSetAddress,
  cmdCrewStatus,
  cmdPromote,
  cmdReconnect,
  enrollUrl,
  leadOrigin,
  looksLikePlaintextListener,
  CREW_SUBCOMMANDS,
  parseCrewArgs,
  readToken,
  schemedAddressLines,
  selfAddress,
  WINDOWS_CREW_SENTENCE,
  refuseCrewOnWindows,
} from "./crew.ts";
import {
  type AliasRow,
  type Command,
  findCommand,
  OLD_SPELLING_NOTICE,
  crewAliasRow,
  run,
  type Subcommand,
  usageLine,
  withOldSpellingNotice,
} from "./program.ts";
import type { CrewAddDeps } from "./remote.ts";
import { mintWarrant } from "../bridge/crew/warrant.ts";
import { leadDeputyLines } from "./crew-status-deputy.ts";
import { dialableBridgeHost } from "./tailnet.ts";
import { hostFor } from "../bridge/host.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// The crew verbs, against fakes for every seam. NOTHING here reaches a service manager, a tailnet, a
// real trust store or a network: `restart`/`serve`/`unserve` are counters, the transport is a
// function, and the store is an in-memory `TrustStoreIo`. That is the same safety boundary
// cli/fakes.ts draws for the lifecycle verbs, extended one milestone.

// The primary herdr socket as a real context carries it: `defaultSocketPath` joins it, so on a
// Windows host it has backslashes. The session discovery joins the same way and compares the result
// to this string to tell the primary from a named session, so the fixture must spell it the same way.
const HERDR_SOCKET = join("/home/pat/.config/herdr", "herdr.sock");

const TAILSCALE_JSON = JSON.stringify({ Self: { DNSName: "laptop.tail.ts.net." } });

interface Harness {
  deps: CrewAddDeps;
  io: ReturnType<typeof capture>;
  exec: ReturnType<typeof fakeExec>;
  files: ReturnType<typeof fakeFiles>;
  audit: AuditEntry[];
  /** Every request the verbs made: method, URL, headers, body — and whether it carried a TLS pin. */
  requests: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
    /** `init.tls` as `clientFor` built it. `undefined` is an UNPINNED dial (§8.1's lead exception). */
    tls: CrewTlsOptions | undefined;
  }[];
  data(): TrustStoreData | null;
  restarts: number[];
  serves: number[];
  unserves: number[];
  cleared: string[][];
}

type Reply = Response | Error;

/**
 * Build a harness. `initial` is the store on disk (`null` = never enrolled); `replies` answers each
 * request in order, and an `Error` is a transport throw — the shape a peer that is simply not there
 * produces.
 */
function harness(initial: TrustStoreData | null, replies: Reply[] = [], over: Partial<CrewAddDeps> = {}): Harness {
  let contents = initial === null ? null : serializeTrustStore(initial);
  const io: TrustStoreIo = {
    read: async () => contents,
    write: async (_p, d) => {
      contents = d;
    },
  };
  const store = new TrustStore("/state", io);
  const ops = fakeOps();
  const auditLines: AuditEntry[] = [];
  const out = capture();
  // `hc` and `herdr` are ABSENT by default, so `crew status` finds no machine list to compare with
  // (M84/04) and prints what it always printed; the delta's own cases bring their own `Exec`.
  const exec = fakeExec({ absent: ["hc", "herdr"], answers: [["tailscale status --json", { stdout: TAILSCALE_JSON }]] });
  const files = fakeFiles({ [HERDR_SOCKET]: "" });
  const requests: Harness["requests"] = [];
  const restarts: number[] = [];
  const serves: number[] = [];
  const unserves: number[] = [];
  const cleared: string[][] = [];
  let n = 0;

  const deps: CrewAddDeps = {
    // A Linux host, pinned: on a Windows test run the crew-forming verbs would refuse (M43).
    host: hostFor("linux"),
    // `clientFor` races the fake fetch (which resolves as soon as the event loop turns) against a
    // REAL `setTimeout` sized from this env var (`crewTimeoutBudget`, default ~1200ms here). Nothing
    // in this suite exercises that budget — every "unreachable" case throws synchronously instead —
    // so the only thing the default timeout can do here is misfire under a stalled event loop and
    // report a reachable fake peer as unreachable. Set it far above anything this process could stall
    // for real, so the timer never fires; it does not change what any test observes.
    ctx: context({ COLLIE_CREW_TIMEOUT_MS: "60000" }, { socket: HERDR_SOCKET }),
    io: out,
    exec,
    files,
    store,
    ops,
    // SAFETY: `AuditLog` hands its sink exactly the line it just serialised from an `AuditEntry`,
    // so parsing it back yields that entry — this is the log's own round trip, not foreign input.
    audit: new AuditLog((l) => void auditLines.push(JSON.parse(l) as AuditEntry), { now: () => T0 }),
    fetch: async (url, init) => {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => {
        headers[k] = v;
      });
      requests.push({
        url,
        method: init.method ?? "GET",
        headers,
        // Every crew verb sends a `JSON.stringify` string; anything else is recorded as its text so
        // the assertion that follows fails loudly rather than silently reading "".
        body: init.body === undefined || init.body === null ? "" : String(init.body),
        // The pin itself, not merely its presence: an assertion that a peer dial is still pinned has
        // to see WHOSE certificate is anchored, or it would pass on any non-empty object.
        tls: init.tls,
      });
      const reply = replies[n++];
      if (reply === undefined) return jsonReply({});
      if (reply instanceof Error) throw reply;
      return reply;
    },
    now: () => T0,
    random: (() => {
      let i = 0;
      return () => `r${++i}`;
    })(),
    mintIdentity: () => Promise.resolve(material("fresh")),
    // The operator now pastes `<token>.<lead-fingerprint>` (§8.2). The suffix is the lead's own cert
    // fingerprint — `fp("desk")`, matching the lead in `ENROLLED` — so a `join` split yields the wire
    // token "token-from-stdin" and an invited fingerprint the answer will match.
    readStdin: () => Promise.resolve(`token-from-stdin.${fp("desk")}\n`),
    // No terminal by default — the scripted path, which is what every test below the interactive
    // ones asserts. A test that wants the question overrides both seams through `over`.
    interactive: false,
    hostname: () => "laptop-box",
    restart: () => {
      restarts.push(requests.length);
      return Promise.resolve(EXIT.OK);
    },
    serve: () => {
      serves.push(requests.length);
      return Promise.resolve(EXIT.OK);
    },
    unserve: () => {
      unserves.push(requests.length);
      return EXIT.OK;
    },
    // The bridge answers at once and no real timer runs; `crew invite` tests override both.
    bridgeAnswers: () => Promise.resolve(true),
    sleep: () => Promise.resolve(),
    clearNotifications: (tags) => {
      cleared.push([...tags]);
      return Promise.resolve();
    },
    // `crew add`'s own seams, present so `cmdCrew` can be dispatched here and REFUSING, so nothing
    // in this suite can reach another machine by accident. `cli/remote.test.ts` supplies real fakes.
    remote: () => {
      throw new Error("this suite must never open an ssh connection");
    },
    confirm: () => {
      throw new Error("this suite must never prompt");
    },
    prompt: () => {
      throw new Error("this suite must never prompt");
    },
    gitBundle: () => {
      throw new Error("this suite must never bundle");
    },
    reload: () => store.load(),
    ...over,
  };

  return {
    deps,
    io: out,
    exec,
    files,
    audit: auditLines,
    requests,
    data: () => store.current(),
    restarts,
    serves,
    unserves,
    cleared,
  };
}

/** A crew response: 200, with the two headers §6 requires so `PeerClient` accepts it. */
function jsonReply<TBody>(body: TBody, status = 200, memberId = "peer"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-crew-protocol": String(CREW_PROTOCOL_VERSION),
      "x-crew-member": memberId,
    },
  });
}

/** The lead's enrollment answer — the §8.2 transfer table, as `join` will parse it. */
const ENROLLED: EnrollResponse = {
  protocol: 2,
  crewId: CREW.crewId,
  crewName: CREW.name,
  crewSecret: CREW.secret,
  secretGeneration: 1,
  memberId: "laptop",
  leadMemberId: "desk",
  leadFingerprint: fp("desk"),
  leadCertPem: material("desk").certPem,
};

const text = (io: ReturnType<typeof capture>): string => [...io.stdout, ...io.stderr].join("\n");

// ── Argument handling ────────────────────────────────────────────────────────

describe("parseCrewArgs", () => {
  test("splits positionals, `--flag value`, `--flag=value` and bare flags", () => {
    const parsed = parseCrewArgs(["desk.ts.net", "-", "--label", "laptop", "--address=nas:1", "--force"]);
    expect(parsed.positional).toEqual(["desk.ts.net", "-"]);
    expect(parsed.flags).toEqual({ label: "laptop", address: "nas:1" });
    expect(parsed.bare.has("force")).toBe(true);
  });

  test("a value-taking flag with nothing after it is empty, not the next flag", () => {
    expect(parseCrewArgs(["--label", "--force"]).flags).toEqual({ label: "" });
  });
});

describe("readToken — §8.3, and the warning that makes it real", () => {
  test("`-` reads stdin and says nothing", async () => {
    const h = harness(null);
    // `readToken` is a passthrough: it returns the whole operator string, fingerprint suffix and all —
    // `join` is what splits `<token>.<lead-fingerprint>`, not this.
    expect(await readToken("-", h.deps)).toBe(`token-from-stdin.${fp("desk")}`);
    expect(h.io.stderr).toEqual([]);
  });

  test("`@file` reads a file and says nothing", async () => {
    const h = harness(null);
    h.files.write("/run/token", "  filed-token\n");
    expect(await readToken("@/run/token", h.deps)).toBe("filed-token");
    expect(h.io.stderr).toEqual([]);
  });

  test("a literal token WARNS, naming the exact exposure ADR 0001 records", async () => {
    const h = harness(null);
    expect(await readToken("literal-token", h.deps)).toBe("literal-token");
    expect(text(h.io)).toContain("/proc/<pid>/cmdline");
    expect(text(h.io)).toContain("Prefer `-` (stdin) or `@<file>`");
  });

  test("an unreadable token file is an error, not an empty token", async () => {
    const h = harness(null);
    expect(await readToken("@/nope", h.deps)).toBeNull();
  });
});

describe("selfAddress — the port is explicit exactly where the dial needs it", () => {
  test("a peer's crew listener carries this instance's port; the lead's front door does not", () => {
    const h = harness(null);
    // The trap this closes: a bare host dials :443 (`enrollUrl`/`crewUrl` assume https), and a peer
    // publishes no front door — its listener is COLLIE_HOST:COLLIE_PORT and nothing else (§3).
    expect(selfAddress(h.deps, undefined, "crew-listener")).toBe("laptop.tail.ts.net:8787");
    // The lead's is the published ingress, which really is on :443 — `crew add` hands this string to
    // a joiner, and it must keep dialling the front door. It is spelled as a URL: `join` reads a bare
    // `laptop.tail.ts.net` as the lead's listener, `https://laptop.tail.ts.net:8787` (issue 334).
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("https://laptop.tail.ts.net");
  });

  test("the derived front door dials 443 when `join` reads it — never the listener port", () => {
    const h = harness(null);
    const door = selfAddress(h.deps, undefined, "front-door")!;
    expect(enrollUrl(door)).toBe("https://laptop.tail.ts.net/crew/v1/enroll");
    expect(enrollUrl(door)).not.toContain(":8787");
    // The regression: the bare name it used to be dials the listener, which `tailscale serve` hides.
    expect(enrollUrl("laptop.tail.ts.net")).toBe("https://laptop.tail.ts.net:8787/crew/v1/enroll");
    // And it is the origin a joiner stores after dialling, so the two sides agree on one spelling.
    expect(leadOrigin(door)!.toString()).toBe("https://laptop.tail.ts.net/");
  });

  test("a front door moved off 443 keeps `name:port`, which already dials where it says", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_SERVE_PORT: "8443" }) });
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("laptop.tail.ts.net:8443");
    expect(enrollUrl("laptop.tail.ts.net:8443")).toBe("https://laptop.tail.ts.net:8443/crew/v1/enroll");
  });

  test("the appended port is the instance's own, not the default", () => {
    const h = harness(null, [], { ctx: context({}, { port: 9000 }) });
    expect(selfAddress(h.deps, undefined, "crew-listener")).toBe("laptop.tail.ts.net:9000");
  });

  test("http mode publishes no TLS front door, so both kinds are the bridge port", () => {
    const h = harness(null, [], { ctx: context({}, { serveMode: "http" }) });
    expect(selfAddress(h.deps, undefined, "crew-listener")).toBe("laptop.tail.ts.net:8787");
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("laptop.tail.ts.net:8787");
  });

  test("the derived peer address composes into a dialable URL rather than being mangled", () => {
    const h = harness(null);
    expect(enrollUrl(selfAddress(h.deps, undefined, "crew-listener")!)).toBe(
      "https://laptop.tail.ts.net:8787/crew/v1/enroll",
    );
  });

  test("the operator's --address is taken VERBATIM — reachability is theirs to own (§8.2)", () => {
    const h = harness(null);
    // Nothing is appended, re-scheme'd or re-bracketed: a value that already carries a port, a
    // scheme, an IPv6 literal, or all three comes back exactly as typed, for either kind.
    for (const given of [
      "nas.example:1",
      "nas.example",
      "https://nas.example:8443",
      "http://nas.example:8787",
      "[fd7a:115c::1]:8787",
      "https://[fd7a:115c::1]:8443",
    ]) {
      expect(selfAddress(h.deps, given, "crew-listener")).toBe(given);
      expect(selfAddress(h.deps, given, "front-door")).toBe(given);
    }
  });

  test("an empty --address is no address at all, and falls back to the derived one", () => {
    // `parseCrewArgs` gives a value-taking flag with nothing after it the empty string.
    const h = harness(null);
    expect(selfAddress(h.deps, "", "crew-listener")).toBe("laptop.tail.ts.net:8787");
  });

  test("COLLIE_PUBLIC_URL is the front door's configured truth, in both serve modes", () => {
    // The field failure this closes: behind a reverse proxy the derived tailnet name is correct and
    // undialable from the peer (one-way ACL), and the operator has to remember --address every time.
    const env = { COLLIE_PUBLIC_URL: "https://collie.example.com" };
    const https = harness(null, [], { ctx: context(env) });
    expect(selfAddress(https.deps, undefined, "front-door")).toBe("https://collie.example.com");
    const http = harness(null, [], { ctx: context(env, { serveMode: "http" }) });
    expect(selfAddress(http.deps, undefined, "front-door")).toBe("https://collie.example.com");
    // Its own port survives, because an origin is scheme + host + PORT.
    const ported = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "https://collie.example.com:8443" }) });
    expect(selfAddress(ported.deps, undefined, "front-door")).toBe("https://collie.example.com:8443");
    expect(text(https.io)).toBe("");
  });

  test("--address still beats COLLIE_PUBLIC_URL — the flag is the operator overruling their own config", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "https://collie.example.com" }) });
    expect(selfAddress(h.deps, "nas.example:8443", "front-door")).toBe("nas.example:8443");
  });

  test("a crew listener NEVER takes a public URL — a peer publishes no front door (§3, ADR 0013)", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "https://collie.example.com" }) });
    expect(selfAddress(h.deps, undefined, "crew-listener")).toBe("laptop.tail.ts.net:8787");
    expect(text(h.io)).toBe("");
  });

  test("an unparseable COLLIE_PUBLIC_URL warns and falls through — a banner variable can't break enrollment", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "collie.example.com" }) });
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("https://laptop.tail.ts.net");
    expect(text(h.io)).toContain("is not a URL");
  });

  test("a path on COLLIE_PUBLIC_URL is dropped, loudly — the crew link mounts off the origin", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "https://collie.example.com/collie/" }) });
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("https://collie.example.com");
    expect(text(h.io)).toContain("is dropped");
  });

  test("an http:// public URL passes through — `join`'s plaintext refusal owns that risk downstream", () => {
    const h = harness(null, [], { ctx: context({ COLLIE_PUBLIC_URL: "http://collie.example.com:8787" }) });
    expect(selfAddress(h.deps, undefined, "front-door")).toBe("http://collie.example.com:8787");
  });

  test("no tailnet name is null for both kinds — never a localhost the far side would dial", () => {
    const h = harness(null, [], { exec: fakeExec({ absent: ["tailscale"] }) });
    expect(selfAddress(h.deps, undefined, "crew-listener")).toBeNull();
    expect(selfAddress(h.deps, undefined, "front-door")).toBeNull();
  });
});

describe("enrollUrl", () => {
  test("a bare host becomes an https enrollment URL on the default bridge port", () => {
    expect(enrollUrl("desk.ts.net")).toBe("https://desk.ts.net:8787/crew/v1/enroll");
    expect(enrollUrl("http://desk:8787")).toBe("http://desk:8787/crew/v1/enroll");
  });

  // The port default is what makes `collie crew join lodge` a whole command. It applies ONLY to an
  // address that named neither a scheme nor a port — anything the operator spelled is taken as spelt,
  // so a script written against 1.0.0 keeps dialling exactly where it always did.
  test("a typed port and a typed scheme both win over the defaults", () => {
    expect(enrollUrl("desk.ts.net:9000")).toBe("https://desk.ts.net:9000/crew/v1/enroll");
    expect(enrollUrl("https://desk.ts.net")).toBe("https://desk.ts.net/crew/v1/enroll");
    expect(enrollUrl("https://desk.ts.net:9000")).toBe("https://desk.ts.net:9000/crew/v1/enroll");
    expect(enrollUrl("http://desk.ts.net")).toBe("http://desk.ts.net/crew/v1/enroll");
  });

  // `new URL("https://host:443")` drops the default port, so the old "no port typed" test (`port === ""`)
  // read a typed :443 as absent and sent the dial to :8787, where nothing answers.
  test("a typed :443 is kept — the URL parser drops it, the rule must not read that as 'no port'", () => {
    expect(enrollUrl("desk.ts.net:443")).toBe("https://desk.ts.net/crew/v1/enroll");
    expect(leadOrigin("desk.ts.net:443")!.port).toBe("");
    expect(leadOrigin("desk.ts.net:443")!.host).toBe("desk.ts.net");
    expect(enrollUrl("[fd7a:115c::1]:443")).toBe("https://[fd7a:115c::1]/crew/v1/enroll");
    expect(enrollUrl("desk.ts.net:8788")).toBe("https://desk.ts.net:8788/crew/v1/enroll");
    expect(enrollUrl("desk.ts.net")).toBe("https://desk.ts.net:8787/crew/v1/enroll");
    expect(enrollUrl("[fd7a:115c::1]")).toBe("https://[fd7a:115c::1]:8787/crew/v1/enroll");
    expect(enrollUrl("https://desk.ts.net")).toBe("https://desk.ts.net/crew/v1/enroll");
    expect(enrollUrl("http://127.0.0.1:8788")).toBe("http://127.0.0.1:8788/crew/v1/enroll");
  });

  test("an address carrying a path, a query or credentials is refused", () => {
    for (const bad of ["desk.ts.net/api", "desk.ts.net?x=1", "user:pw@desk.ts.net", "", "::::"]) {
      expect(enrollUrl(bad)).toBeNull();
    }
  });
});

// ── Windows runs alone (M43) ─────────────────────────────────────────────────

describe("on a Windows host, the verbs that form a crew refuse and change nothing", () => {
  const WIN = { host: hostFor("win32") };
  // Each verb with arguments that would otherwise go a long way: a store to mint into, a lead to
  // dial, an ssh host to reach (this harness throws on any ssh, prompt or bundle).
  const forming: [string, (h: Harness) => Promise<number>, TrustStoreData | null][] = [
    ["crew invite", (h) => cmdCrewInvite(h.deps, []), leadStore()],
    ["crew invite, no store yet", (h) => cmdCrewInvite(h.deps, ["--as", "desk"]), null],
    ["crew join", (h) => cmdJoin(h.deps, ["desk.ts.net", "-"]), null],
    ["collie crew join", (h) => cmdCrew(h.deps, ["join", "desk.ts.net", "-"]), null],
    ["collie crew invite", (h) => cmdCrew(h.deps, ["invite"]), leadStore()],
    ["collie crew add", (h) => cmdCrew(h.deps, ["add", "nas.example"]), leadStore()],
    // The verbs that change who leads: name a deputy, consent to a promotion, take the lead.
    ["collie crew deputy", (h) => cmdCrew(h.deps, ["deputy", "peer"]), leadStore()],
    ["collie crew deputy --revoke", (h) => cmdCrew(h.deps, ["deputy", "--revoke"]), leadStore()],
    ["collie crew approve-promote", (h) => cmdCrew(h.deps, ["approve-promote", "peer"]), leadStore()],
    ["collie promote", (h) => cmdPromote(h.deps, ["--force"]), peerStore()],
  ];

  for (const [name, verb, initial] of forming) {
    test(`${name}: one sentence on stderr, exit 1, no store write, no request, no restart`, async () => {
      const h = harness(initial, [], WIN);
      const before = JSON.stringify(h.data());
      expect(await verb(h)).toBe(EXIT.FAIL);
      expect(h.io.stderr).toEqual([`error: ${WINDOWS_CREW_SENTENCE}`]);
      expect(h.io.stdout).toEqual([]);
      expect(JSON.stringify(h.data())).toBe(before);
      expect(h.requests).toEqual([]);
      expect(h.audit).toEqual([]);
      expect(h.restarts).toEqual([]);
      expect(h.serves).toEqual([]);
      expect(h.unserves).toEqual([]);
      expect(h.exec.calls).toEqual([]);
    });
  }

  test("the sentence is the one the operator reads, word for word", () => {
    expect(WINDOWS_CREW_SENTENCE).toBe(
      "On Windows, Collie runs on one machine only: a Windows machine cannot join, lead or change a crew in this release, and nothing was changed. See docs/windows.md.",
    );
  });

  test("COLLIE_CREWS_ON_WINDOWS=1 consents past the refusal; without it the refusal stands", () => {
    const h = harness(null, [], WIN);
    const consented = { ...h.deps, ctx: { ...h.deps.ctx, env: { COLLIE_CREWS_ON_WINDOWS: "1" } } };
    expect(refuseCrewOnWindows(consented)).toBe(false);
    expect(text(h.io)).not.toContain(WINDOWS_CREW_SENTENCE);
    // The flag is the whole consent: no flag, no change, and the sentence is still the one printed.
    expect(refuseCrewOnWindows(h.deps)).toBe(true);
    expect(text(h.io)).toContain(WINDOWS_CREW_SENTENCE);
  });

  test("the verbs that read or leave a crew are not refused", async () => {
    const status = harness(leadStore(), [], WIN);
    expect(await cmdCrewStatus(status.deps, ["--no-probe"])).toBe(EXIT.OK);
    const leave = harness(peerStore(), [], WIN);
    await cmdLeave(leave.deps);
    for (const h of [status, leave]) expect(text(h.io)).not.toContain(WINDOWS_CREW_SENTENCE);
    expect(leave.data()?.crew ?? null).toBeNull();
  });

  test("a solo crew status on Windows names no verb that refuses", async () => {
    const h = harness(null, [], WIN);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout).toEqual([
      "mode: solo — this collie is not in a crew (no trust store, or an empty one).",
      "  A Windows machine cannot join or lead a crew in this release.",
    ]);
    expect(text(h.io)).not.toContain("crew invite");
    expect(text(h.io)).not.toContain("collie join");
  });

  test("a solo crew status off Windows still names both ways in", async () => {
    const h = harness(null, [], { host: hostFor("linux") });
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout[1]).toBe("  `collie crew invite` here makes it a lead; `collie join …` makes it a peer.");
  });

  test("off Windows the same invite is minted as before", async () => {
    const h = harness(leadStore(), [], { host: hostFor("linux") });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout).toContain(`r1.${fp("desk")}`);
    expect(text(h.io)).not.toContain("On Windows");
  });
});

// ── crew invite ──────────────────────────────────────────────────────────────

describe("collie crew invite", () => {
  test("mints a token, prints `<token>.<lead-fingerprint>` once, and stores only the token's hash", async () => {
    const h = harness(leadStore());
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    const printed = h.io.stdout.find((l) => l.startsWith("r1."))!;
    // The operator carries the wire token AND this lead's own certificate fingerprint (§8.2), so `join`
    // can authenticate the lead back. `fp("desk")` is `leadStore`'s `self.fingerprint`.
    expect(printed).toBe(`r1.${fp("desk")}`);
    // The wire token — the part the lead ever hashes — is only "r1", and it is never stored in the
    // clear. Scoped to `invites` (not the whole store): `self` carries a real certificate whose base64
    // can coincidentally contain a short deterministic token like "r1" as a substring.
    expect(JSON.stringify(h.data()!.invites)).not.toContain("r1");
    expect(text(h.io)).toContain("single-use");
    expect(text(h.io)).toContain("expires");
  });

  test("stdout is machine-readable: the token is its first line, and the restart notice is on stderr", async () => {
    const h = harness(leadStore());
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout[0]).toBe(`r1.${fp("desk")}`);
    expect(h.io.stdout).toHaveLength(1);
    expect(h.io.stderr).toContain("  restarting the bridge so the freshly minted invite takes effect…");
  });

  test("stdout is exactly the token line, and every restart line and the banner are on stderr", async () => {
    // The real restart prints through the `Io` it is given; the fake does the same, so a route that
    // forgot to hand it a stderr `Io` would put these two lines on stdout, before the token.
    const h = harness(leadStore(), [], {
      restart: (into) => {
        const io = into ?? h.deps.io;
        io.out("bridge stopped (systemd --user: collie.service)");
        io.out("bridge started (systemd --user: collie.service)");
        return Promise.resolve(EXIT.OK);
      },
    });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout).toEqual([`r1.${fp("desk")}`]);
    expect(h.io.stderr).toContain("bridge stopped (systemd --user: collie.service)");
    expect(h.io.stderr).toContain("bridge started (systemd --user: collie.service)");
    expect(h.io.stderr.join("\n")).toContain("single-use");
    expect(h.io.stderr.join("\n")).toContain("collie crew join");
  });

  test("the restart's serve step writes through a child; its stdout is pointed at stderr, so stdout is the token alone", async () => {
    // The real restart publishes the front door with `tailscale serve`, run with INHERITED stdio:
    // the mapping lines it prints are the child's own, written to file descriptor 1, and no `Io`
    // sees them. The fake restart does what `cmdServe` does: it asks the exec for the child, and
    // names the stream from the `Io` it was given. A restart handed a plain `Io` would leave the
    // child on stdout, ahead of the token.
    const h = harness(leadStore(), [], {
      restart: (into) => {
        const io = into ?? h.deps.io;
        h.exec.inherit("tailscale", ["serve", "--bg", "--set-path=/", "8787"], io.childOutToErr === true ? "stderr" : undefined);
        io.out("tailscale serve (https) → tailnet :443 -> 127.0.0.1:8787");
        return Promise.resolve(EXIT.OK);
      },
    });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout).toEqual([`r1.${fp("desk")}`]);
    expect(h.exec.stdoutToStderr).toEqual(["tailscale serve --bg --set-path=/ 8787"]);
    expect(h.io.stderr).toContain("tailscale serve (https) → tailnet :443 -> 127.0.0.1:8787");
  });

  test("https mode: the banner prints the front door, the full name, and it is a whole command", async () => {
    const h = harness(leadStore());
    await cmdCrewInvite(h.deps, []);
    // A default https lead binds loopback and publishes only :443, so the joiner must dial the door.
    // The full name, because the certificate `tailscale serve` obtains names nothing shorter.
    expect(text(h.io)).toContain("collie crew join https://laptop.tail.ts.net\n");
    expect(text(h.io)).toContain("collie crew join https://laptop.tail.ts.net -   # paste the token on stdin");
    expect(text(h.io)).not.toContain("collie crew join laptop");
    expect(text(h.io)).toContain("leaves it in `ps` output");
    // What `join` does with the printed host: 443, not the listener port (issue 334).
    expect(enrollUrl("https://laptop.tail.ts.net")).toBe("https://laptop.tail.ts.net/crew/v1/enroll");
  });

  test("https mode: the printed host is exactly what `crew add` hands a peer", async () => {
    const h = harness(leadStore());
    await cmdCrewInvite(h.deps, []);
    expect(text(h.io)).toContain(`collie crew join ${selfAddress(h.deps, undefined, "front-door")} -`);
  });

  test("https mode: a front door moved off 443 prints name:port, and the listener port is irrelevant", async () => {
    const h = harness(leadStore(), [], { ctx: context({ COLLIE_SERVE_PORT: "8443" }, { port: 9001 }) });
    await cmdCrewInvite(h.deps, []);
    expect(text(h.io)).toContain("collie crew join laptop.tail.ts.net:8443\n");
    expect(text(h.io)).not.toContain(":9001");
  });

  test("http mode keeps the short bare name, with the port only when this lead moved off 8787", async () => {
    const plain = harness(leadStore(), [], { ctx: context({}, { serveMode: "http" }) });
    await cmdCrewInvite(plain.deps, []);
    // The listener is what answers in http mode, and 8787 is what a bare host means.
    expect(text(plain.io)).toContain("collie crew join laptop\n");
    expect(text(plain.io)).toContain("collie crew join laptop -   # paste the token on stdin");
    const moved = harness(leadStore(), [], { ctx: context({}, { serveMode: "http", port: 9001 }) });
    await cmdCrewInvite(moved.deps, []);
    expect(text(moved.io)).toContain("collie crew join laptop:9001");
  });

  test("COLLIE_PUBLIC_URL wins in either mode, with its port made explicit", async () => {
    // A configured front door is the ingress this machine actually publishes, so it wins — and its
    // port is spelt out, because a bare host would send the joiner to 8787 instead of to that door.
    for (const serveMode of ["https", "http"] as const) {
      const published = harness(leadStore(), [], {
        ctx: context({ COLLIE_PUBLIC_URL: "https://collie.example.com" }, { serveMode }),
      });
      await cmdCrewInvite(published.deps, []);
      // 443 is spelt as the origin: `host:443` once fell back to :8787 in `leadOrigin`.
      expect(text(published.io)).toContain("collie crew join https://collie.example.com\n");
      expect(text(published.io)).not.toContain("collie.example.com:443");
    }
  });

  test("it materialises the store — and identity minting refusing is the whole verb failing", async () => {
    const ok = harness(null);
    expect(await cmdCrewInvite(ok.deps, [])).toBe(EXIT.OK);
    expect(ok.data()!.crew).not.toBeNull();

    const refused = harness(null, [], {
      mintIdentity: () => Promise.reject(new Error("certificate minting is not wired yet")),
    });
    expect(await cmdCrewInvite(refused.deps, [])).toBe(EXIT.FAIL);
    expect(refused.data()).toBeNull();
    expect(text(refused.io)).toContain("certificate minting is not wired");
  });

  test("a peer refuses: invites are minted on the lead", async () => {
    const h = harness(peerStore());
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("invites are minted on the lead");
  });

  test("the bridge is restarted so it can answer the invite it just minted", async () => {
    const h = harness(leadStore());
    await cmdCrewInvite(h.deps, []);
    expect(h.restarts).toHaveLength(1);
  });

  test("it waits for the restarted bridge to answer before it prints the token and the join line", async () => {
    let asked = 0;
    const slept: number[] = [];
    const h = harness(leadStore(), [], {
      // Down for the first four polls, as a bridge still booting is.
      bridgeAnswers: () => Promise.resolve(++asked > 4),
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(asked).toBe(5);
    expect(slept).toEqual([500, 500, 500, 500]);
    // Restarted first, polled after: nothing is printed for a joiner until the poll said yes.
    expect(h.restarts).toHaveLength(1);
    const lines = h.io.stdout;
    expect(lines.findIndex((l) => l.includes("restarting the bridge"))).toBeLessThan(
      lines.findIndex((l) => l.startsWith("r1.")),
    );
    expect(text(h.io)).toContain("collie crew join https://laptop.tail.ts.net");
  });

  test("a bridge that never answers is said so, and no token or join line is printed for it", async () => {
    let asked = 0;
    const h = harness(leadStore(), [], {
      bridgeAnswers: () => {
        asked++;
        return Promise.resolve(false);
      },
    });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.FAIL);
    // 30 s at one poll per 500 ms.
    expect(asked).toBe(60);
    expect(text(h.io)).toContain("did not answer after its restart");
    expect(text(h.io)).not.toContain("collie crew join");
    expect(text(h.io)).not.toContain(`r1.${fp("desk")}`);
  });

  test("a probe that throws counts as no answer, not as a crash", async () => {
    let asked = 0;
    const h = harness(leadStore(), [], {
      bridgeAnswers: () => (++asked < 3 ? Promise.reject(new Error("ECONNREFUSED")) : Promise.resolve(true)),
    });
    expect(await cmdCrewInvite(h.deps, [])).toBe(EXIT.OK);
    expect(asked).toBe(3);
  });
});

// ── join ─────────────────────────────────────────────────────────────────────

describe("collie join", () => {
  const joinArgs = ["desk.ts.net", "-"];

  test("a portless --address is refused with this machine's own port, before anything is read or stored", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, [...joinArgs, "--address", "192.0.2.9"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain('--address "192.0.2.9"');
    expect(text(h.io)).toContain("there is no port");
    expect(text(h.io)).toContain("try --address <host>:8787");
    // Nothing happened: no dial, no store, no token read.
    expect(h.requests).toHaveLength(0);
    expect(h.data()).toBeNull();
  });

  test("the suggested port is this instance's own", async () => {
    const h = harness(null, [], { ctx: context({}, { port: 9000 }) });
    expect(await cmdJoin(h.deps, [...joinArgs, "--address", "nas.example"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("try --address <host>:9000");
  });

  test("`--address https://host:8787` still works, and the lead receives `host:8787`", async () => {
    // It worked in 1.15.2, so a patch must not break it: the prefix (and one trailing slash) is
    // stripped, and the scheme form is never stored or sent.
    for (const given of ["https://192.0.2.9:8787", "https://192.0.2.9:8787/", "HTTPS://192.0.2.9:8787"]) {
      const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
      expect(await cmdJoin(h.deps, [...joinArgs, "--address", given])).toBe(EXIT.OK);
      expect(JSON.parse(h.requests[0]!.body).address).toBe("192.0.2.9:8787");
    }
  });

  test("an https:// address with no port, a path, or an http:// scheme is refused", async () => {
    for (const [given, why] of [
      ["https://192.0.2.9", "there is no port"],
      ["https://192.0.2.9/", "there is no port"],
      ["https://192.0.2.9:8787/x", "never a path"],
      ["http://192.0.2.9:8787", "a scheme"],
      ["http://192.0.2.9", "a scheme"],
    ] as const) {
      const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
      expect(await cmdJoin(h.deps, [...joinArgs, "--address", given])).toBe(EXIT.USAGE);
      expect(text(h.io)).toContain(why);
      expect(text(h.io)).toContain("try --address <host>:8787");
      expect(h.requests).toHaveLength(0);
      expect(h.data()).toBeNull();
    }
  });

  test("a host:port --address is accepted and handed to the lead as typed", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, [...joinArgs, "--address", "192.0.2.9:8787"])).toBe(EXIT.OK);
    expect(JSON.parse(h.requests[0]!.body).address).toBe("192.0.2.9:8787");
  });

  test("no --address at all is the derived host:port, unchecked and unchanged", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, [...joinArgs, "--address", ""])).toBe(EXIT.OK);
    expect(JSON.parse(h.requests[0]!.body).address).toBe("laptop.tail.ts.net:8787");
  });

  test("enrolls, pins the lead, and never puts a credential in argv or a URL", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    const req = h.requests[0]!;
    expect(req.url).toBe("https://desk.ts.net:8787/crew/v1/enroll");
    expect(req.method).toBe("POST");
    expect(req.url).not.toContain("token-from-stdin");
    expect(JSON.parse(req.body)).toEqual({
      protocol: 2,
      token: "token-from-stdin",
      fingerprint: fp("fresh"),
      certPem: material("fresh").certPem,
      // The joiner is becoming a PEER, so what it hands the lead is its own crew listener — host AND
      // port. Portless, the lead would dial it at :443 forever (see the `selfAddress` suite above).
      address: "laptop.tail.ts.net:8787",
      // No `--label`, so the box's own name — a member called `collie-8f3a2b1c` identifies nobody.
      label: "laptop-box",
    });
    // Nothing was handed to a subprocess: the token cannot appear in anyone's `ps`.
    expect(h.exec.calls.join("\n")).not.toContain("token-from-stdin");

    const data = h.data()!;
    expect(data.crew).toMatchObject({ crewId: CREW.crewId, secret: CREW.secret });
    // The ORIGIN that answered, not the string that was typed: every later peer→lead dial reads this
    // field, and a bare `desk.ts.net` would send them all to :443 over TLS this lead never answers.
    expect(data.lead).toMatchObject({
      memberId: "desk",
      fingerprint: fp("desk"),
      address: "https://desk.ts.net:8787",
    });
    expect(data.self.memberId).toBe("laptop");
    expect(h.audit.map((l) => l.action)).toContain("crew.joined");
  });

  test("names the LEAD's restart as the last step — nothing else can tell the operator", async () => {
    // The enrollment landed in the lead's RUNNING process, which read its roster at boot. This side
    // restarts itself; the lead cannot be restarted from here, so it is said out loud.
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    const rendered = text(h.io);
    expect(rendered).toContain("ONE STEP LEFT, on the lead (desk): `collie restart` there.");
    expect(rendered).toContain("read that roster at");
    // This machine still restarts itself — the reminder is in addition, not instead.
    expect(h.restarts).toHaveLength(1);
  });

  test("joining a crew you are already in is its OWN exit code and says what to run", async () => {
    const h = harness(peerStore());
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("already in crew");
    expect(text(h.io)).toContain("collie crew leave");
    expect(h.requests).toEqual([]);
  });

  test("a spent or expired token is REFUSED — a distinct code and the recovery step", async () => {
    const h = harness(null, [new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("spent, expired");
    expect(text(h.io)).toContain("collie crew invite");
    expect(h.data()!.crew).toBeNull();
  });

  test("an address that does not answer is UNREACHABLE, and reachability is named as the operator's", async () => {
    const h = harness(null, [new Error("connect ECONNREFUSED")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("could not reach desk.ts.net");
    expect(h.data()!.crew).toBeNull();
  });

  test("the 401 refusal also names a lead that is still restarting after `crew invite`", async () => {
    const h = harness(null, [new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("still restarting after `crew invite`");
  });

  test("`host:443` dials https://host on 443, not :8787; a bare host still dials :8787", async () => {
    const door = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(door.deps, ["desk.ts.net:443", "-"])).toBe(EXIT.OK);
    expect(door.requests[0]!.url).toBe("https://desk.ts.net/crew/v1/enroll");
    const bare = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(bare.deps, ["desk.ts.net", "-"])).toBe(EXIT.OK);
    expect(bare.requests[0]!.url).toBe("https://desk.ts.net:8787/crew/v1/enroll");
    const moved = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(moved.deps, ["desk.ts.net:8788", "-"])).toBe(EXIT.OK);
    expect(moved.requests[0]!.url).toBe("https://desk.ts.net:8788/crew/v1/enroll");
    const scheme = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(scheme.deps, ["https://desk.ts.net", "-"])).toBe(EXIT.OK);
    expect(scheme.requests[0]!.url).toBe("https://desk.ts.net/crew/v1/enroll");
    const plain = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(plain.deps, ["http://127.0.0.1:8788", "-", "--insecure"])).toBe(EXIT.OK);
    expect(plain.requests[0]!.url).toBe("http://127.0.0.1:8788/crew/v1/enroll");
  });

  test("an unreachable lead does not hang forever — the dial has a bounded budget", async () => {
    // The join dial's own `setTimeout` is stubbed to fire on the next tick rather than after the real
    // 15s budget, so this test proves the abort wiring without actually waiting out the timeout. The
    // fake fetch mimics a socket that never resolves on its own — exactly what an unreachable lead
    // looks like — and only settles (by rejecting) once the passed-in signal aborts.
    // Deferred to the next macrotask (real 0ms), not fired synchronously: firing synchronously would
    // abort before `deps.fetch` below has even registered its `abort` listener, since `cmdJoin` starts
    // the timer BEFORE calling `fetch`.
    const realSetTimeout = globalThis.setTimeout;
    // SAFETY: the stand-in is only ever called by `cmdJoin`'s single `setTimeout(fn, ms)` — one
    // callback, no handle read back — and the real timer it forwards to returns the real handle.
    globalThis.setTimeout = ((fn: () => void) => realSetTimeout(fn, 0)) as typeof setTimeout;
    let sawSignal = false;
    try {
      const h = harness(null, [], {
        fetch: (_url, init) => {
          sawSignal = init.signal instanceof AbortSignal;
          return new Promise((_resolve, reject) => {
            // SAFETY: `sawSignal` two lines up is the `instanceof AbortSignal` check, asserted below.
            const signal = init.signal as AbortSignal;
            signal.addEventListener("abort", () => {
              const err = new Error("The operation was aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      });
      expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.UNREACHABLE);
      expect(sawSignal).toBe(true);
      expect(text(h.io)).toContain("could not reach desk.ts.net");
      expect(text(h.io)).toContain("timed out after 15s");
      // Never the raw, unhelpful AbortError text.
      expect(text(h.io)).not.toContain("The operation was aborted");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("the happy path's dial carries an abort signal too, not only the unreachable one", async () => {
    let sawSignal = false;
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      fetch: (_url, init) => {
        sawSignal = init.signal instanceof AbortSignal;
        return Promise.resolve(jsonReply(ENROLLED, 200, "desk"));
      },
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    expect(sawSignal).toBe(true);
  });

  test("a version-skewed lead is refused, naming the fix", async () => {
    const h = harness(null, [new Response("{}", { status: 409 })]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("protocol mismatch");
  });

  test("the herd notifications are cleared BEFORE the restart that mutes the herd path", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    h.files.write("/home/pat/.config/herdr/sessions/work/herdr.sock", "");
    await cmdJoin(h.deps, joinArgs);
    // Both this machine's slots — the primary's bare tag and the named session's.
    expect(h.cleared).toEqual([["collie:herd", "collie:herd:work"]]);
    expect(h.restarts).toHaveLength(1);
  });

  test("a peer publishes nothing: the front door is torn down AFTER the restart that re-publishes it", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    await cmdJoin(h.deps, joinArgs);
    expect(h.restarts).toHaveLength(1);
    expect(h.unserves).toHaveLength(1);
    expect(text(h.io)).toContain("publishes no front door");
  });

  test("without an address the lead can dial, it refuses rather than inventing localhost", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      exec: fakeExec({ absent: ["tailscale"] }),
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("--address");
    expect(h.requests).toEqual([]);
  });

  test("missing arguments are a usage error, not an attempt", async () => {
    const h = harness(null);
    expect(await cmdJoin(h.deps, [])).toBe(EXIT.USAGE);
    expect(h.requests).toEqual([]);
    expect(text(h.io)).toContain("usage: collie crew join <lead-address> [<token>|-|@file]");
    expect(text(h.io)).not.toContain("needs the invite token as its second argument");
  });

  test("an address with no token explains the token is missing and shows how to pass it", async () => {
    const h = harness(null);
    expect(await cmdJoin(h.deps, ["desk.ts.net"])).toBe(EXIT.USAGE);
    expect(h.requests).toEqual([]);
    expect(text(h.io)).toContain("usage: collie crew join <lead-address> [<token>|-|@file]");
    expect(text(h.io)).toContain("error: join needs the invite token as its second argument.");
    expect(text(h.io)).toContain("collie crew join desk.ts.net -");
    expect(text(h.io)).toContain("collie crew invite");
  });

  // ── The lead's fingerprint on the invite authenticates the lead to the joiner (F1) ──
  // The operator carries `<token>.<lead-fingerprint>`. `join` sends ONLY the token on the wire and
  // requires the lead's answer to present the fingerprinted certificate — closing the MITM/relay a
  // self-consistent enrollment response could not.

  test("the wire EnrollRequest.token is still just T — the fingerprint never leaves this machine", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    // SAFETY: the body is the `EnrollRequest` `cmdJoin` just serialised, whose `token` is the string
    // read from stdin; the three assertions below are what that string is being read for.
    const wireToken = JSON.parse(h.requests[0]!.body).token as string;
    expect(wireToken).toBe("token-from-stdin");
    // The invited fingerprint rode alongside the token in the operator's paste, not on the wire.
    expect(wireToken).not.toContain(".");
    expect(h.requests[0]!.body).not.toContain(fp("desk"));
  });

  test("a lead whose certificate does not match the invite fingerprint is REFUSED, nothing persisted", async () => {
    // A solo store already on disk: `ensureStore` returns it untouched, so an "untouched" assertion is
    // a clean deep-equal rather than a claim about a freshly-materialised identity.
    const solo = createTrustStore(selfIdentity("laptop", material("laptop"), T0));
    // The invite names `fp("nas")`, but the answer (`ENROLLED`) presents `desk`'s certificate — a relay
    // answering with its own identity. The token was well-formed, so the refusal is the pin check.
    const h = harness(solo, [jsonReply(ENROLLED, 200, "desk")], {
      readStdin: () => Promise.resolve(`token-from-stdin.${fp("nas")}`),
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("does not match the invite");
    expect(text(h.io)).toContain("man-in-the-middle");
    // The request WAS made (the answer had to arrive to be judged) — but nothing was pinned.
    expect(h.requests).toHaveLength(1);
    expect(h.data()).toEqual(solo);
    expect(h.audit.map((l) => l.action)).not.toContain("crew.joined");
  });

  test("a matching fingerprint enrolls and pins — the check passes the honest lead through", async () => {
    // `joinArgs` + the default stdin carry `fp("desk")`, which is exactly `ENROLLED`'s lead.
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    expect(h.data()!.lead).toMatchObject({ memberId: "desk", fingerprint: fp("desk") });
    expect(h.audit.map((l) => l.action)).toContain("crew.joined");
  });

  test("an old-format token with no `.` FAILS CLOSED — refused before any dial", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      readStdin: () => Promise.resolve("token-with-no-fingerprint"),
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("no lead fingerprint");
    // Fail-closed happens before the network: nothing was dialled, nothing was persisted.
    expect(h.requests).toEqual([]);
    expect(h.data()).toBeNull();
  });

  test("a malformed (non-64-hex) fingerprint part is refused — a truncated paste does not enroll", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      readStdin: () => Promise.resolve("token-from-stdin.not-a-real-fingerprint"),
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("malformed");
    expect(h.requests).toEqual([]);
    // Refused before `ensureStore`, so no identity was even materialised — the store is still absent.
    expect(h.data()).toBeNull();
  });

  // ── http:// enrollment is refused without --insecure (the token/secret cross the wire clear) ──

  test("an http:// address is REFUSED without --insecure, and never dialled", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, ["http://desk.ts.net", "-"])).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("refusing to enroll over http://");
    expect(text(h.io)).toContain("--insecure");
    // Nothing was dialled and nothing was persisted — the guard runs before the fetch.
    expect(h.requests).toEqual([]);
    expect(h.data()!.crew).toBeNull();
  });

  test("http:// proceeds to the fetch when --insecure is passed", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, ["http://desk.ts.net", "-", "--insecure"])).toBe(EXIT.OK);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.url).toBe("http://desk.ts.net/crew/v1/enroll");
  });

  test("an explicit https:// address is unaffected — it dials without --insecure", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, ["https://desk.ts.net", "-"])).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.ts.net/crew/v1/enroll");
    expect(text(h.io)).not.toContain("refusing to enroll over http://");
  });

  test("a bare host is unaffected — assumed https://, dials without --insecure", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.ts.net:8787/crew/v1/enroll");
    expect(text(h.io)).not.toContain("refusing to enroll over http://");
  });

  test("a scheme-less address that does not answer says https:// was assumed", async () => {
    const h = harness(null, [new Error("connect ECONNREFUSED")]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("https:// was assumed");
    expect(text(h.io)).toContain("--insecure");
  });

  // ── the plain-HTTP lead: one question, asked before anything is sent ────────
  // A default install answers `/crew/v1/*` over plain HTTP on 8787 and publishes TLS on 443 through
  // `tailscale serve`. So the bare host an operator types resolves to https://host:8787, which is a
  // TLS client meeting a plaintext listener — and the refusal that shipped told them to add
  // `--insecure` to a scheme they never typed. The question below replaces that dead end.

  const PROMPTED =
    "desk.ts.net:8787 answers over plain HTTP, not HTTPS. On a tailnet the hop is still encrypted by WireGuard. Send the token over it? [y/N]";

  /** Exactly what Bun 1.4's `fetch` throws when an `https://` request meets a plain-HTTP listener. */
  const plaintextListener = (): Error =>
    Object.assign(new TypeError("unknown certificate verification error"), {
      code: "UNKNOWN_CERTIFICATE_VERIFICATION_ERROR",
    });

  test("`y` retries the same host:port over http:// — and the question comes BEFORE the token", async () => {
    const asked: string[] = [];
    const h = harness(null, [plaintextListener(), jsonReply(ENROLLED, 200, "desk")], {
      interactive: true,
      prompt: (q) => {
        asked.push(q);
        return "y";
      },
    });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.OK);
    expect(asked).toEqual([PROMPTED]);
    // The https attempt carried the token and reached nothing; the http one is the first that any
    // listener could have read. Same host, same port, one scheme apart.
    expect(h.requests.map((r) => r.url)).toEqual([
      "https://desk.ts.net:8787/crew/v1/enroll",
      "http://desk.ts.net:8787/crew/v1/enroll",
    ]);
    // …and what this machine remembers is the origin that answered, not the one that did not.
    expect(h.data()!.lead).toMatchObject({ address: "http://desk.ts.net:8787" });
  });

  test("anything but `y` is the refusal that shipped, with the --insecure hint", async () => {
    for (const answer of ["n", "", "yes please", null]) {
      const h = harness(null, [plaintextListener()], { interactive: true, prompt: () => answer });
      expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
      expect(text(h.io)).toContain("refusing to enroll over http://");
      expect(text(h.io)).toContain("--insecure");
      // One attempt, and it was the https one: nothing crossed a plaintext wire.
      expect(h.requests.map((r) => r.url)).toEqual(["https://desk.ts.net:8787/crew/v1/enroll"]);
      expect(h.data()!.crew).toBeNull();
    }
  });

  test("no terminal, no question — a scripted run keeps exactly the refusal it had", async () => {
    // The harness `prompt` throws, so this also proves the question was never asked.
    const h = harness(null, [plaintextListener()]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("refusing to enroll over http://");
    expect(h.requests).toHaveLength(1);
  });

  test("--insecure given explicitly skips the question and retries straight away", async () => {
    const h = harness(null, [plaintextListener(), jsonReply(ENROLLED, 200, "desk")], { interactive: true });
    expect(await cmdJoin(h.deps, [...joinArgs, "--insecure"])).toBe(EXIT.OK);
    expect(h.requests.map((r) => r.url)).toEqual([
      "https://desk.ts.net:8787/crew/v1/enroll",
      "http://desk.ts.net:8787/crew/v1/enroll",
    ]);
  });

  test("an EXPLICIT http:// address is never asked about — a script that spells it means it", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], { interactive: true });
    expect(await cmdJoin(h.deps, ["http://desk.ts.net:8787", "-"])).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("refusing to enroll over http://");
    expect(h.requests).toEqual([]);
  });

  test("a failure that is not a plaintext listener asks nothing and stays UNREACHABLE", async () => {
    const h = harness(null, [new Error("connect ECONNREFUSED")], { interactive: true });
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).not.toContain("plain HTTP");
  });

  // ── the token, asked for rather than demanded ──────────────────────────────

  test("with a terminal and no token argument, it asks for one and uses the answer", async () => {
    const asked: string[] = [];
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      interactive: true,
      prompt: (q) => {
        asked.push(q);
        return `  token-from-stdin.${fp("desk")}  `;
      },
    });
    expect(await cmdJoin(h.deps, ["desk.ts.net"])).toBe(EXIT.OK);
    expect(asked).toEqual(["Paste the invite token from `collie crew invite` on the lead:"]);
    // SAFETY: the body is the `EnrollRequest` `cmdJoin` just serialised — the answer, trimmed.
    expect(JSON.parse(h.requests[0]!.body).token).toBe("token-from-stdin");
    // A token typed at a prompt was never in argv, so the `ps` warning must not fire for it.
    expect(text(h.io)).not.toContain("`ps -eo args`");
  });

  test("an empty answer is the missing-token error, not an attempt", async () => {
    const h = harness(null, [], { interactive: true, prompt: () => "   " });
    expect(await cmdJoin(h.deps, ["desk.ts.net"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("error: join needs the invite token as its second argument.");
    expect(h.requests).toEqual([]);
  });

  test("`--label` defaults to this machine's hostname, and an explicit one still wins", async () => {
    const h = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(h.deps, [...joinArgs, "--label", "nas"])).toBe(EXIT.OK);
    // SAFETY: the body is the `EnrollRequest` `cmdJoin` just serialised, whose `label` is the flag.
    expect(JSON.parse(h.requests[0]!.body).label).toBe("nas");
  });

  test("with no `--label` the unnamed instance joins as the hostname, a named one as `<hostname>-<instance>`", async () => {
    const plain = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(plain.deps, joinArgs)).toBe(EXIT.OK);
    // SAFETY: the body is the `EnrollRequest` `cmdJoin` just serialised.
    expect(JSON.parse(plain.requests[0]!.body).label).toBe("laptop-box");

    const named = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      ctx: context({ COLLIE_INSTANCE: "collie-hc", COLLIE_PORT: "8794" }, { instance: "collie-hc", port: 8794 }),
    });
    expect(await cmdJoin(named.deps, joinArgs)).toBe(EXIT.OK);
    expect(JSON.parse(named.requests[0]!.body).label).toBe("laptop-box-hc");

    const flagged = harness(null, [jsonReply(ENROLLED, 200, "desk")], {
      ctx: context({}, { instance: "collie-hc", port: 8794 }),
    });
    expect(await cmdJoin(flagged.deps, [...joinArgs, "--label", "nas"])).toBe(EXIT.OK);
    expect(JSON.parse(flagged.requests[0]!.body).label).toBe("nas");
  });

  test("a name the lead refuses is printed as the lead's reason, exits REFUSED and stores no crew", async () => {
    const reason = 'the name "laptop-box" is already taken by the lead. Pass --label <another name>.';
    const h = harness(null, [
      jsonReply({ error: reason, code: "label_taken", label: "laptop-box", takenBy: "lead" }, 422, "desk"),
    ]);
    expect(await cmdJoin(h.deps, joinArgs)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain(`error: the lead refused this machine's name: ${reason}`);
    expect(text(h.io)).toContain("collie crew invite");
    expect(h.data()!.crew).toBeNull();
  });

  test("the `join` usage says what `--label` defaults to", async () => {
    const h = harness(null);
    expect(await cmdJoin(h.deps, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("<hostname>-<instance>");
  });
});

// ── one verb, two spellings ──────────────────────────────────────────────────
// `crew join` and `crew leave` are canonical; `collie join` / `collie leave` are aliases onto the
// same two functions. Nothing may drift between them, so the dispatch is pinned rather than trusted.

describe("`collie crew join|leave` and their top-level aliases", () => {
  test("`crew join` runs `cmdJoin` — same requests, same words", async () => {
    const viaCrew = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdCrew(viaCrew.deps, ["join", "desk.ts.net", "-"])).toBe(EXIT.OK);
    const direct = harness(null, [jsonReply(ENROLLED, 200, "desk")]);
    expect(await cmdJoin(direct.deps, ["desk.ts.net", "-"])).toBe(EXIT.OK);
    expect(viaCrew.requests.map((r) => r.url)).toEqual(direct.requests.map((r) => r.url));
    expect(text(viaCrew.io)).toBe(text(direct.io));
  });

  test("`crew leave` runs `cmdLeave` — same exit code, same words", async () => {
    const viaCrew = harness(null);
    expect(await cmdCrew(viaCrew.deps, ["leave"])).toBe(EXIT.STATE);
    const direct = harness(null);
    expect(await cmdLeave(direct.deps)).toBe(EXIT.STATE);
    expect(text(viaCrew.io)).toBe(text(direct.io));
    expect(text(viaCrew.io)).toContain("not in a crew");
  });

  test("the `crew` usage block names both of them", async () => {
    const h = harness(null);
    expect(await cmdCrew(h.deps, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("  join     join a crew:");
    expect(text(h.io)).toContain("  leave    leave the crew");
  });
});

// ── one tree, two spellings: `collie crew` and `collie pack` ─────────────────
// The verb is `crew`. `pack` is the alias ADR 0038 removes in 2.0.0, declared as a second
// `COMMANDS` entry, and the only thing that stops the two from drifting is that every `pack` row
// wraps the crew row's OWN function, adding the deprecation notice and nothing else. So that is
// what is pinned, by identity through `aliasOf` and per sub-verb over `CREW_SUBCOMMANDS`: a twelfth
// sub-verb cannot reach one spelling and miss the other.

describe("`collie crew` and its `pack` alias", () => {
  const crew = findCommand("crew");
  // `pack`, `viaPack` and the notice name the ALIAS spelling itself, so they keep the old word.
  // stays until 2.0.0 (ADR 0038)
  const pack = findCommand("pack");

  test("both spellings are dispatchable, and only `crew` is named in the usage line", () => {
    expect(crew).toBeDefined();
    expect(pack).toBeDefined();
    expect(crew?.internal).not.toBe(true);
    expect(pack?.internal).toBe(true);
    expect(usageLine()).toContain("|crew|");
    expect(usageLine()).not.toContain("|pack|");
  });

  /** A `pack` row, narrowed to the alias shape by the field only an alias row carries. */
  const aliasRow = (name: string): AliasRow | undefined =>
    (pack?.subcommands ?? []).find((c): c is AliasRow => c.name === name && "aliasOf" in c);

  test("every sub-verb is ONE function under both spellings", () => {
    expect(crew?.subcommands?.map((c) => c.name)).toEqual([...CREW_SUBCOMMANDS]);
    expect(pack?.subcommands?.map((c) => c.name)).toEqual([...CREW_SUBCOMMANDS]);
    for (const name of CREW_SUBCOMMANDS) {
      const viaCrew = crew?.subcommands?.find((c) => c.name === name);
      const viaPack = aliasRow(name);
      expect(viaCrew).toBeDefined();
      expect(viaPack).toBeDefined();
      // Identity, not equality: the alias row holds the crew row itself, and calls its function.
      expect(viaPack?.aliasOf).toBe(viaCrew);
      expect(viaPack?.aliasOf.run).toBe(viaCrew?.run);
      expect(viaPack?.summary).toBe(viaCrew?.summary);
    }
  });

  test("the bare verb answers with the same block, and that block says crew", async () => {
    const h = harness(leadStore());
    expect(await cmdCrew(h.deps, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("usage: collie crew {");
    expect(text(h.io)).not.toContain("collie pack");
  });

  test("no summary under the tree says pack as the group", () => {
    for (const c of crew?.subcommands ?? []) expect(c.summary).not.toMatch(/\bpack\b/i);
    expect(crew?.summary).not.toMatch(/\bpack\b/i);
  });
});

// ── the notice the old spelling prints, and only on a terminal ───────────────
// ADR 0038: `collie pack` tells the PERSON reading a terminal that the word moved, once, on stderr.
// A script, a pipe and a Herdr action must see nothing, so the gate is `Io.errIsTty`, and it is
// driven here through the real dispatcher over a stand-in verb, both ways.

describe("the `collie pack` deprecation notice", () => {
  /** A `crew`-shaped stand-in and its alias, built by the SAME wrapper the real table uses. */
  const table = (): readonly Command[] => {
    const status: Subcommand = {
      name: "status",
      summary: "stand-in",
      instanceFlag: "lane",
      run: (_args, s) => {
        s.io.out("dispatched");
        return EXIT.OK;
      },
    };
    const bare: Command["run"] = (args, s) => {
      s.io.out(`bare:${args.join(",")}`);
      return EXIT.OK;
    };
    return [
      { name: "crew", summary: "stand-in crew", instanceFlag: "lane", subcommands: [status], run: bare },
      {
        name: "pack",
        instanceFlag: "lane",
        summary: "same as `crew`",
        internal: true,
        subcommands: [crewAliasRow(status)],
        // The real table's wrapper, not a copy of it.
        run: withOldSpellingNotice(bare),
      },
    ];
  };

  const io = (errIsTty: boolean) => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), errIsTty } satisfies Io };
  };

  test("a terminal is told exactly once, on stderr, and stdout is untouched", async () => {
    const h = io(true);
    expect(await run(["pack", "status"], h.io, table())).toBe(EXIT.OK);
    expect(h.err.filter((l) => l === OLD_SPELLING_NOTICE)).toHaveLength(1);
    expect(h.out).toEqual(["dispatched"]);
  });

  test("the bare verb tells a terminal once too", async () => {
    const h = io(true);
    expect(await run(["pack"], h.io, table())).toBe(EXIT.OK);
    expect(h.err.filter((l) => l === OLD_SPELLING_NOTICE)).toHaveLength(1);
  });

  test("a pipe is told nothing at all", async () => {
    for (const argv of [["pack", "status"], ["pack"]]) {
      const h = io(false);
      expect(await run(argv, h.io, table())).toBe(EXIT.OK);
      expect(h.err).toEqual([]);
    }
  });

  test("an io that never heard of a terminal is a pipe", async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(await run(["pack", "status"], { out: (l) => out.push(l), err: (l) => err.push(l) }, table())).toBe(EXIT.OK);
    expect(err).toEqual([]);
  });

  test("`crew` never prints it, on a terminal or off one", async () => {
    for (const tty of [true, false]) {
      const h = io(tty);
      expect(await run(["crew", "status"], h.io, table())).toBe(EXIT.OK);
      expect(h.err).toEqual([]);
    }
  });

  test("the line names both spellings and its removal release", () => {
    expect(OLD_SPELLING_NOTICE).toBe(
      "note: `collie pack` is now `collie crew`. The old spelling keeps working until 2.0.0.",
    );
  });
});

// ── how a plaintext listener fails a TLS client ──────────────────────────────

describe("looksLikePlaintextListener", () => {
  test("the shapes Bun and OpenSSL actually produce", () => {
    const thrown = (message: string, code?: string): Error =>
      code === undefined ? new Error(message) : Object.assign(new Error(message), { code });
    // Probed against Bun 1.4: an https:// fetch at a `Bun.serve` listener, and one that resets.
    expect(looksLikePlaintextListener(thrown("unknown certificate verification error", "UNKNOWN_CERTIFICATE_VERIFICATION_ERROR"))).toBe(true);
    expect(looksLikePlaintextListener(thrown("The socket connection was closed unexpectedly", "ECONNRESET"))).toBe(true);
    // The OpenSSL spellings every other runtime and every proxy in front of one produce.
    expect(looksLikePlaintextListener(thrown("write EPROTO", "EPROTO"))).toBe(true);
    expect(looksLikePlaintextListener(thrown("routines:ssl3_get_record:wrong version number"))).toBe(true);
    expect(looksLikePlaintextListener(thrown("packet length too long"))).toBe(true);
  });

  test("a refusal, a timeout and a DNS failure are NOT it", () => {
    for (const [message, code] of [
      ["Unable to connect. Is the computer able to access the url?", "ConnectionRefused"],
      ["The operation timed out", "ETIMEDOUT"],
      ["getaddrinfo ENOTFOUND desk.ts.net", "ENOTFOUND"],
      ["self-signed certificate", "DEPTH_ZERO_SELF_SIGNED_CERT"],
    ] as const) {
      expect(looksLikePlaintextListener(Object.assign(new Error(message), { code }))).toBe(false);
    }
  });
});

// ── the runtime's voice never reaches an operator (F18) ──────────────────────

describe("an unreachable member is described in Collie's words, not Bun's", () => {
  // The exact string Bun throws, which reached `crew status`'s link line, the 503 body a phone
  // reads and `collie leave`'s warning — all three read the same `reason` field.
  const BUN_CONNECT = new Error("Unable to connect. Is the computer able to access the url?");

  test("`crew status` says what the far side did", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [BUN_CONNECT]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("unreachable · hello: nothing accepted a connection at this address");
    expect(text(h.io)).not.toContain("Is the computer able to access the url?");
  });

  test("`collie leave` warns in the same words", async () => {
    const h = harness(peerStore(), [BUN_CONNECT]);
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(text(h.io)).toContain("nothing accepted a connection at this address");
    expect(text(h.io)).not.toContain("the computer");
  });
});

// ── the unreachable-lead remedy (F11) ────────────────────────────────────────

describe("collie crew status — what an unreachable LEAD is told to do", () => {
  const behindAFrontDoor = (): TrustStoreData =>
    peerStore({ lead: member({ memberId: "desk", role: "lead", address: "https://desk.tailnet.ts.net" }) });

  test("a lead's scheme is not a diagnosis — the set-address hint is suppressed for that row", async () => {
    const h = harness(behindAFrontDoor(), [new Error("no route to host")]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    // A lead's address is SUPPOSED to carry a scheme: it is a front door. The old hint told the
    // operator to strip it, and the verb it named refuses on this machine anyway.
    expect(text(h.io)).not.toContain("an address with a scheme is a front door's");
    expect(text(h.io)).not.toContain("crew set-address desk");
  });

  test("the remedy it does offer is the verb that runs HERE", async () => {
    const h = harness(behindAFrontDoor(), [new Error("no route to host")]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("collie reconnect <address>");
    expect(text(h.io)).toContain("check that the door");
  });

  test("a PEER's scheme'd address still gets the lead's own verb, on the lead", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", address: "https://nas.example" })] }), [
      new Error("no route to host"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("collie crew set-address nas <host:port>");
    expect(text(h.io)).not.toContain("collie reconnect <address>");
  });

  test("a PEER row with no port gets the same remedy, in the refusal's own words (issue 334)", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", address: "192.0.2.9" })] }), [
      new Error("no route to host"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("there is no port");
    expect(text(h.io)).toContain("a portless address dials :443");
    // The port is filled in, not left as a placeholder.
    expect(text(h.io)).toContain("collie crew set-address nas 192.0.2.9:8787");
    expect(text(h.io)).toContain("(8787 unless that machine set COLLIE_PORT)");
    expect(text(h.io)).not.toContain("<host:port>");
  });

  test("a scheme'd peer row keeps the placeholder text", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", address: "https://nas.example" })] }), [
      new Error("no route to host"),
    ]);
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).toContain("an address with a scheme is a front door's");
    expect(text(h.io)).toContain("collie crew set-address nas <host:port>");
    expect(text(h.io)).not.toContain("8787 unless");
  });

  test("a peer row that is dialable gets no address hint, and neither does a portless LEAD row", async () => {
    const fine = harness(leadStore({ peers: [member({ memberId: "nas", address: "nas.example:8787" })] }), [
      new Error("no route to host"),
    ]);
    await cmdCrewStatus(fine.deps, []);
    expect(text(fine.io)).not.toContain("collie crew set-address");
    // A lead's address is its front door, and a bare one is a legitimate spelling of it.
    const lead = harness(peerStore({ lead: member({ memberId: "desk", role: "lead", address: "desk.tailnet.ts.net" }) }), [
      new Error("no route to host"),
    ]);
    await cmdCrewStatus(lead.deps, []);
    expect(text(lead.io)).not.toContain("collie crew set-address");
    expect(text(lead.io)).not.toContain("there is no port");
  });
});

describe("schemedAddressLines — every refusal reason, on a peer row only", () => {
  test("each way a crew address is undialable yields a hint naming set-address", () => {
    for (const address of ["https://nas.example", "nas.example", "nas.example/x:8787", "nas.example:0", ":8787", ""]) {
      const lines = schemedAddressLines("nas", address, "peer");
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.map((l) => l.text).join("\n")).toContain("`collie crew set-address nas ");
    }
  });

  test("only the no-port reason fills the port in, and never into an IPv6 literal", () => {
    expect(schemedAddressLines("nas", "nas.example", "peer").map((l) => l.text).join("\n")).toContain(
      "set-address nas nas.example:8787",
    );
    expect(schemedAddressLines("nas", "fd7a::abcd", "peer").map((l) => l.text).join("\n")).toContain("<host:port>");
    expect(schemedAddressLines("nas", "nas.example:0", "peer").map((l) => l.text).join("\n")).toContain("<host:port>");
  });

  test("a dialable address and any LEAD row are silent", () => {
    expect(schemedAddressLines("nas", "nas.example:8787", "peer")).toEqual([]);
    expect(schemedAddressLines("nas", "[fd7a::1]:8787", "peer")).toEqual([]);
    for (const address of ["https://desk", "desk", ""]) expect(schemedAddressLines("desk", address, "lead")).toEqual([]);
  });
});

// ── the peer→lead dial is not pinned (F10) ───────────────────────────────────

describe("clientFor — which dials carry a pin (§8.1) and which cannot", () => {
  // The lab's front door, and every real one: a `tailscale serve` or a conforming reverse proxy
  // (docs/deployment.md Variant C) that terminates TLS with a certificate that is NOT the lead's own.
  const behindAFrontDoor = (): TrustStoreData =>
    peerStore({ lead: member({ memberId: "desk", role: "lead", address: "https://desk.tailnet.ts.net" }) });

  test("a dial to this store's LEAD carries no TLS material at all", async () => {
    const h = harness(behindAFrontDoor(), [jsonReply({ removed: "laptop" }, 200, "desk")]);
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.tailnet.ts.net/crew/v1/leave");
    // Pinning `ca: [desk.certPem]` here is the one thing that can never work: the certificate on the
    // wire belongs to the front door. Unpinned means the platform verifies it the ordinary way.
    expect(h.requests[0]!.tls).toBeUndefined();
    // …and §8.6's second factor is on the request instead, so the link is still two-factor.
    expect(h.requests[0]!.headers.authorization).toBe(`Bearer ${CREW.secret}`);
    expect(h.requests[0]!.headers["x-crew-signature"]).toBeDefined();
  });

  test("…and that is a fact about its ROLE, not about its address carrying a scheme", async () => {
    const bare = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")]);
    expect(await cmdLeave(bare.deps)).toBe(EXIT.OK);
    // `desk.example:8787` has no scheme, and it is still the lead — whose listener pins nothing.
    expect(bare.requests[0]!.url).toBe("https://desk.example:8787/crew/v1/leave");
    expect(bare.requests[0]!.tls).toBeUndefined();
  });

  test("a dial to a PEER still carries that peer's certificate as the anchor", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 1, member: "nas" }, 200, "nas"),
    ]);
    expect(await cmdReconnect(h.deps, ["nas", "nas.other:1"])).toBe(EXIT.OK);
    expect(h.requests[0]!.tls?.ca).toEqual([material("nas").certPem]);
    expect(h.requests[0]!.tls?.cert).toBe(material("desk").certPem);
  });

  test("`crew status` on a peer probes its lead through the front door, unpinned", async () => {
    const h = harness(behindAFrontDoor(), [jsonReply({ protocol: 1, member: "desk" }, 200, "desk")]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.tailnet.ts.net/crew/v1/hello");
    expect(h.requests[0]!.tls).toBeUndefined();
    expect(text(h.io)).toContain("reachable");
  });

  test("`reconnect` re-points a peer at a new front door and reaches it there", async () => {
    const h = harness(behindAFrontDoor(), [
      jsonReply({ protocol: 1, member: "desk" }, 200, "desk"),
      jsonReply({}, 200, "desk"),
    ]);
    expect(await cmdReconnect(h.deps, ["https://desk.other.ts.net"])).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.other.ts.net/crew/v1/hello");
    expect(h.requests.every((r) => r.tls === undefined)).toBe(true);
    expect(text(h.io)).toContain("it answered there.");
  });
});

// ── leave ────────────────────────────────────────────────────────────────────

describe("collie leave", () => {
  test("revokes on both sides when the lead answers", async () => {
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")]);
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.requests[0]!.url).toBe("https://desk.example:8787/crew/v1/leave");
    expect(h.requests[0]!.headers.authorization).toBe(`Bearer ${CREW.secret}`);
    expect(text(h.io)).toContain("The lead removed this machine");
    const data = h.data()!;
    expect(data.crew).toBeNull();
    expect(data.lead).toBeNull();
    expect(serializeTrustStore(data)).not.toContain(CREW.secret);
  });

  test("with the lead down it still stops trusting it here, and SAYS the lead still lists us", async () => {
    const h = harness(peerStore(), [new Error("no route to host")]);
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.data()!.crew).toBeNull();
    expect(text(h.io)).toContain("still lists this machine");
    expect(text(h.io)).toContain("collie crew remove laptop");
  });

  // F12: `crew add` writes COLLIE_HOST=<the address the lead dials> — a wide bind. Peer mode
  // tolerates it; solo does not. So the documented tear-down ended with the service failing every
  // five seconds forever, under a banner that said "activating" and "yet".
  test("the crew's wide bind is retired, so the machine comes back as a plain loopback collie", async () => {
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")], {
      ctx: context({ COLLIE_HOST: "192.168.77.2", COLLIE_CREW_TIMEOUT_MS: "60000" }),
    });
    h.files.write(`${CONFIG}/.env`, "COLLIE_HOST=192.168.77.2\nCOLLIE_PORT=8787\n");
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.files.read(`${CONFIG}/.env`)).toBe("COLLIE_PORT=8787\n");
    expect(text(h.io)).toContain("COLLIE_HOST=192.168.77.2 removed");
    expect(text(h.io)).toContain("ADR 0013");
  });

  test("a bind the operator owns is not second-guessed", async () => {
    const env = { COLLIE_HOST: "192.168.77.2", COLLIE_ALLOW_NON_LOOPBACK_BIND: "1", COLLIE_CREW_TIMEOUT_MS: "60000" };
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")], { ctx: context(env) });
    h.files.write(`${CONFIG}/.env`, "COLLIE_HOST=192.168.77.2\n");
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.files.read(`${CONFIG}/.env`)).toBe("COLLIE_HOST=192.168.77.2\n");
    expect(text(h.io)).not.toContain("removed from");
  });

  test("a loopback bind is left exactly as it was — the common case pays nothing", async () => {
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")]);
    h.files.write(`${CONFIG}/.env`, "COLLIE_PORT=8787\n");
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.files.read(`${CONFIG}/.env`)).toBe("COLLIE_PORT=8787\n");
    expect(text(h.io)).not.toContain("COLLIE_HOST");
  });

  test("a bind Collie cannot reach says what will happen, and names the variable", async () => {
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")], {
      ctx: context({ COLLIE_HOST: "192.168.77.2", COLLIE_CREW_TIMEOUT_MS: "60000" }),
    });
    // The value is real, but it comes from a systemd `Environment=` rather than the .env this owns.
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(text(h.io)).toContain("every five seconds, forever");
    expect(text(h.io)).toContain("COLLIE_ALLOW_NON_LOOPBACK_BIND=1");
  });

  // F22: the restart below prints the health banner, and the banner resolves what it probes from
  // `ctx.env`. Left at the value this run started with, the documented tear-down ended on
  // `⚠ Collie isn't answering on 192.168.77.2:8787 yet` about a machine that was healthy on
  // loopback — the same alarm F12 used to raise, now false, at the end of the same command.
  test("the closing banner probes the bind as REWRITTEN, not the one this run started with", async () => {
    const ctx = context({ COLLIE_HOST: "192.168.77.2", COLLIE_CREW_TIMEOUT_MS: "60000" });
    const probed: (string | undefined)[] = [];
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")], {
      ctx,
      // The banner is built INSIDE this seam (`cmdRestart` → `cmdStart`), so what it would resolve
      // is exactly what `ctx.env` says at the instant the restart runs.
      restart: () => {
        probed.push(dialableBridgeHost(ctx.env));
        return Promise.resolve(EXIT.OK);
      },
    });
    h.files.write(`${CONFIG}/.env`, "COLLIE_HOST=192.168.77.2\nCOLLIE_PORT=8787\n");
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(probed).toEqual(["127.0.0.1"]);
    expect(ctx.env.COLLIE_HOST).toBeUndefined();
  });

  test("a bind Collie could NOT remove is still the bind — the env keeps it", async () => {
    // The other half of the same rule: the machine really does still bind that address, so a banner
    // that probed loopback here would be the mirror-image lie. Nothing was rewritten; nothing moves.
    const ctx = context({ COLLIE_HOST: "192.168.77.2", COLLIE_CREW_TIMEOUT_MS: "60000" });
    const h = harness(peerStore(), [jsonReply({ removed: "laptop" }, 200, "desk")], { ctx });
    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(ctx.env.COLLIE_HOST).toBe("192.168.77.2");
  });

  test("a lead refuses to leave — that would strand its peers", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdLeave(h.deps)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("collie crew remove");
    expect(text(h.io)).toContain("collie promote");
    expect(h.data()!.crew).not.toBeNull();
  });

  test("not being in a crew is a state error, not a no-op success", async () => {
    const h = harness(null);
    expect(await cmdLeave(h.deps)).toBe(EXIT.STATE);
  });

  // ── the incident: `leave` used to keep the deputy state ────────────────────
  // A peer left crew A as its armed deputy at warrant generation 3, kept `deputy`, `warrant` and
  // `standbyRoster`, and joined crew B. Crew B's brand-new lead read generation 3 on `hello`, parked
  // itself over a warrant it had never minted, and its front door went dark.
  test("it clears the deputy state, and the synced device file with it", async () => {
    const stored = mintWarrant(leadStore({ peers: [member({ memberId: "laptop" })] }), "laptop", T0)!.result;
    const armed = peerStore({
      deputy: "laptop",
      warrant: { warrant: stored, deputyCertPem: null },
      standbyRoster: [
        { memberId: "nas", fingerprint: fp("nas"), certPem: material("nas").certPem, address: "nas.example:8787" },
      ],
    });
    const h = harness(armed, [jsonReply({ removed: "laptop" }, 200, "desk")]);
    h.files.write("/state/standby-devices.json", "{}");

    expect(await cmdLeave(h.deps)).toBe(EXIT.OK);
    expect(h.data()!.warrant).toBeNull();
    expect(h.data()!.deputy).toBeNull();
    expect(h.data()!.standbyRoster).toBeNull();
    expect(h.files.read("/state/standby-devices.json")).toBeNull();
    // And the operator is told, because the field they cannot see is the one that did the damage.
    expect(text(h.io)).toContain("warrant generation 1");
  });
});

// ── crew status ──────────────────────────────────────────────────────────────

describe("collie crew status", () => {
  test("a solo instance says so and names both ways into a crew", async () => {
    const h = harness(null);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("mode: solo");
    expect(text(h.io)).toContain("collie join");
  });

  test("renders mode, members, pinning, secret pickup and reachability", async () => {
    const h = harness(
      leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop", secretGeneration: 0 })] }),
      [jsonReply({ protocol: 1, member: "nas" }, 200, "nas"), new Error("timed out")],
    );
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    const rendered = text(h.io);
    expect(rendered).toContain("mode   lead");
    // The effective crew-listener bind (COLLIE_HOST, resolved) is shown so the operator sees it. The
    // harness sets no COLLIE_HOST, so it resolves to loopback and carries no wildcard note.
    expect(rendered).toContain("bind   127.0.0.1");
    expect(rendered).not.toContain("ALL interfaces");
    expect(rendered).toContain("nas");
    expect(rendered).toContain("reachable");
    expect(rendered).toContain("HAS NOT picked up the current secret");
    expect(rendered).toContain("unreachable");
    // The one thing a status render must never do.
    expect(rendered).not.toContain(CREW.secret);
    expect(rendered).not.toContain(leadStore().self.keyPem.trim());
  });

  test("a reachable member is asked BOTH questions — the probe, and one real read", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 1, member: "nas" }, 200, "nas"),
      jsonReply({ servers: [] }, 200, "nas"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.requests.map((r) => r.url)).toEqual([
      "https://nas.example:8787/crew/v1/hello",
      "https://nas.example:8787/crew/v1/snapshot",
    ]);
    expect(text(h.io)).toContain("served a snapshot");
  });

  test("a member that answers `hello` and then starves is never rendered as simply reachable", async () => {
    // The measured DERP shape: the patient probe gets through, every strict-budget read does not.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 1, member: "nas" }, 200, "nas"),
      new Error("timed out after 1200ms"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    const rendered = text(h.io);
    expect(rendered).toContain("data    STARVED");
    expect(rendered).toContain("timed out after 1200ms");
    // The remedy is a budget, not a `reconnect` — the machine just answered.
    expect(rendered).toContain("COLLIE_POLL_MS");
  });

  // F21: on a PEER the roster's one entry is the LEAD, and `/crew/v1/snapshot` is deliberately not on
  // the closed peer → lead route set (`bridge/crew/router.ts`, RFC §8.6). Asking anyway got §8.1's
  // bare 401 back and rendered a healthy crew as `data STARVED`, under a two-budget remedy that
  // cannot move an authorization refusal.
  test("a peer asks its LEAD one question, and rests the row on it", async () => {
    const h = harness(peerStore(), [jsonReply({ protocol: 1, member: "desk" }, 200, "desk")]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.requests.map((r) => r.url)).toEqual(["https://desk.example:8787/crew/v1/hello"]);
    const rendered = text(h.io);
    expect(rendered).toContain("link    reachable");
    expect(rendered).not.toContain("data    ");
    expect(rendered).not.toContain("STARVED");
    expect(rendered).not.toContain("COLLIE_POLL_MS`");
  });

  test("…and the refusal it would have got is never rendered as a starved link", async () => {
    // What the lab saw: `hello` 200, then the 401 the closed route set guarantees. Even handed that
    // reply, the peer must not ASK — so the reply is never read, and the budget remedy never prints.
    const h = harness(peerStore(), [
      jsonReply({ protocol: 1, member: "desk" }, 200, "desk"),
      jsonReply({ error: "unauthorized" }, 401, "desk"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.requests).toHaveLength(1);
    expect(text(h.io)).not.toContain("not arriving inside the per-poll budget");
  });

  test("a LEAD still asks BOTH questions of every peer — the poll really does run that way", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 1, member: "nas" }, 200, "nas"),
      jsonReply({ servers: [] }, 200, "nas"),
    ]);
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.requests).toHaveLength(2);
    expect(text(h.io)).toContain("served a snapshot");
  });

  test("--no-probe asks neither question", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewStatus(h.deps, ["--no-probe"])).toBe(EXIT.OK);
    expect(h.requests).toEqual([]);
    expect(text(h.io)).toContain("not probed");
  });

  test("a clamped COLLIE_CREW_TIMEOUT_MS says so instead of silently doing nothing", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    // The harness asks for 60000ms against the default 1500ms poll, so the clamp bites hard.
    expect(text(h.io)).toContain("COLLIE_CREW_TIMEOUT_MS=60000 has no effect beyond 1200ms");
    expect(text(h.io)).toContain("COLLIE_POLL_MS=75000");
  });

  test("a wildcard COLLIE_HOST is shown as ALL interfaces in the bind line", async () => {
    const h = harness(peerStore(), [], {
      ctx: context(
        { COLLIE_HOST: "0.0.0.0", COLLIE_CREW_TIMEOUT_MS: "60000" },
        { socket: HERDR_SOCKET },
      ),
    });
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    const rendered = text(h.io);
    expect(rendered).toContain("bind   0.0.0.0 — ALL interfaces, gated only by pinned mTLS + the crew secret");
  });

  test("an unenrolled tombstone explains WHY it went quiet and what recovery is", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", status: "unenrolled" })] }));
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).toContain("dropped by a rotation");
    expect(text(h.io)).toContain("collie join");
    // A tombstone is never dialled.
    expect(h.requests).toEqual([]);
  });

  test("the two refusal causes a 401 deliberately conflates are separated for the operator", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    ]);
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).toContain("unpinned");
    expect(text(h.io)).toContain("certificate or a secret this member no longer holds");
  });

  // ── Version skew (§7.1) ───────────────────────────────────────────────────
  // A build version is a fact about a running process, not a contract: a difference refuses nothing,
  // and `crew status` is the one place it is rendered. `incompatible` stays §7's protocol mismatch.

  /** Give this checkout a version to compare against — the same file `collie version` reads. */
  function withVersion(h: Harness, version: string): Harness {
    h.files.write(`${ROOT}/herdr-plugin.toml`, `id = "herdr.collie"\nversion = "${version}"\n`);
    return h;
  }

  test("a member on this build's version renders quietly — no finding, no noise", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.0.0-alpha.12" }, 200, "nas"),
      ]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.0.0-alpha.12");
    expect(rendered).not.toContain("warn:");
    expect(rendered).not.toContain("INCOMPATIBLE");
  });

  test("a skewed member is a `warn:` naming BOTH versions and the remedy — and stays reachable", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.0.0-alpha.11" }, 200, "nas"),
      ]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.0.0-alpha.11 — warn: this machine runs 1.0.0-alpha.12");
    expect(rendered).toContain("`collie crew update nas`");
    // Skew refuses nothing: the link is reachable and the member is NOT the incompatible state,
    // which §7 reserves for a protocol mismatch.
    expect(rendered).toContain("reachable");
    expect(rendered).not.toContain("INCOMPATIBLE");
  });

  test("a lead that is ITSELF the older machine never offers `crew update` (§7.1 skew direction)", async () => {
    // The version-skew leg (CREW_PROTOCOL.md §16, 2026-09-08) ran a real 1.6.0 lead over two members
    // built from main, and this line told the operator to `collie crew update` them — which pushes
    // the LEAD's build outwards and would have taken both members backwards. The remedy has to
    // follow the direction, and the wrong one must not be printed at all.
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.8.3+26909caa" }, 200, "nas"),
      ]),
      "1.6.0+3e8aaf8",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.8.3+26909caa — warn: this machine runs 1.6.0+3e8aaf8");
    expect(rendered).toContain("THIS machine is the older one");
    expect(rendered).toContain("`collie update` here");
    expect(rendered).toContain("BACKWARDS");
    expect(rendered).not.toContain("Level it from here");
    expect(rendered).toContain("reachable");
  });

  test("two strings for one semver name no direction and no command (§7.1)", async () => {
    // A build stamp is not a skew anybody levels, so the warn names both and stops there.
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.8.3+aaaaaaa" }, 200, "nas"),
      ]),
      "1.8.3+bbbbbbb",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("Neither build is the older one.");
    expect(rendered).not.toContain("collie crew update nas");
    expect(rendered).not.toContain("collie update` here");
  });

  test("one commit stamped at two abbreviation lengths is not skew", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.25.0-dev+51c0a488" }, 200, "nas"),
      ]),
      "1.25.0-dev+51c0a4886",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.25.0-dev+51c0a488");
    expect(rendered).not.toContain("warn: this machine runs");
    expect(rendered).not.toContain("Neither build is the older one.");
  });

  test("different commits on one semver keep the skew warning", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 1, member: "nas", version: "1.25.0-dev+51c0a488" }, 200, "nas"),
      ]),
      "1.25.0-dev+7be1c0d92e",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.25.0-dev+51c0a488 — warn: this machine runs 1.25.0-dev+7be1c0d92e");
    expect(rendered).toContain("Neither build is the older one.");
  });

  test("a member answering without the field renders as pre-amendment, never as `unknown`", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 2, member: "nas" }, 200, "nas"),
      ]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version pre-1.0.0-alpha.12 (not reported)");
    expect(rendered).not.toContain("version unknown");
    expect(rendered).toContain("reachable");
  });

  test("a member's Surface reader renders as its version, or as none for an older build (M56)", async () => {
    for (const [body, line] of [
      [{ protocol: 2, member: "nas", surfaceVersion: 2 }, "surface reader 2"],
      [{ protocol: 2, member: "nas" }, "surface none (older build)"],
    ] as const) {
      const h = withVersion(harness(leadStore({ peers: [member({ memberId: "nas" })] }), [jsonReply(body, 200, "nas")]), "1.0.0-alpha.12");
      await cmdCrewStatus(h.deps, []);
      expect(text(h.io)).toContain(line);
    }
  });

  test("the mux line shows the registry name and the pane count from the snapshot answer (M76 spec 04)", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ protocol: 2, member: "nas", version: "1.0.0-alpha.12" }, 200, "nas"),
        jsonReply({ bridge: "connected", agents: [], mux: "herdr", panes: 4 }, 200, "nas"),
      ]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).toContain("    mux     herdr · 4 panes");
  });

  test("an older member prints dashes, and a member still starting prints a name with no count, never 0", async () => {
    const older = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 2, member: "nas" }, 200, "nas"),
      jsonReply({ bridge: "connected", agents: [] }, 200, "nas"),
    ]);
    await cmdCrewStatus(older.deps, []);
    expect(text(older.io)).toContain("    mux     - · -");

    const starting = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 2, member: "nas" }, 200, "nas"),
      jsonReply({ bridge: "disconnected", agents: [], mux: "tmux" }, 200, "nas"),
    ]);
    await cmdCrewStatus(starting.deps, []);
    expect(text(starting.io)).toContain("    mux     tmux · -");
    expect(text(starting.io)).not.toContain("0 panes");
  });

  test("two members on one host print under one host line; a lone host keeps the flat roster (M77)", async () => {
    const shared = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "nas-hc" }), member({ memberId: "attic" })] }), [
      jsonReply({ protocol: 2, member: "nas", version: "1.25.0" }, 200, "nas"),
      jsonReply({ protocol: 2, member: "nas-hc", version: "1.25.0" }, 200, "nas-hc"),
      jsonReply({ protocol: 2, member: "attic", version: "1.25.0" }, 200, "attic"),
      jsonReply({ bridge: "connected", agents: [], mux: "herdr", panes: 1, host: "nas-box" }, 200, "nas"),
      jsonReply({ bridge: "connected", agents: [], mux: "herdr-core", panes: 2, host: "nas-box" }, 200, "nas-hc"),
      jsonReply({ bridge: "connected", agents: [], mux: "tmux", panes: 3, host: "attic-box" }, 200, "attic"),
    ]);
    await cmdCrewStatus(shared.deps, []);
    const lines = text(shared.io).split("\n");
    const hostLine = lines.indexOf("  nas-box");
    expect(hostLine).toBeGreaterThan(-1);
    expect(lines[hostLine + 1]).toMatch(/^ {4}nas {2}\(peer\)/);
    expect(lines).toContain("      mux     herdr · 1 pane");
    expect(lines).toContain("      mux     herdr-core · 2 panes");
    expect(lines.indexOf("  attic-box")).toBeGreaterThan(hostLine);

    const flat = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] }), [
      jsonReply({ protocol: 2, member: "nas", version: "1.25.0" }, 200, "nas"),
      jsonReply({ protocol: 2, member: "attic", version: "1.25.0" }, 200, "attic"),
      jsonReply({ bridge: "connected", agents: [], mux: "herdr", panes: 1, host: "nas-box" }, 200, "nas"),
      jsonReply({ bridge: "connected", agents: [], mux: "tmux", panes: 3, host: "attic-box" }, 200, "attic"),
    ]);
    await cmdCrewStatus(flat.deps, []);
    expect(text(flat.io)).not.toContain("  nas-box");
    expect(text(flat.io)).toContain("    mux     herdr · 1 pane");
  });

  test("--json is one document with mux and panes per member, and it writes nothing", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] }), [
      // The replies are consumed in call order: both hellos go out first, then each member's snapshot.
      jsonReply({ protocol: 2, member: "nas", version: "1.25.0" }, 200, "nas"),
      jsonReply({ protocol: 2, member: "attic", version: "1.24.2" }, 200, "attic"),
      jsonReply({ bridge: "connected", agents: [], mux: "zellij", panes: 2, host: "nas-box" }, 200, "nas"),
      jsonReply({ bridge: "connected", agents: [] }, 200, "attic"),
    ]);
    expect(await cmdCrewStatus(h.deps, ["--json"])).toBe(0);
    expect(h.io.stdout).toHaveLength(1);
    const doc = JSON.parse(h.io.stdout[0]!);
    const byId = Object.fromEntries(doc.members.map((m: { id: string }) => [m.id, m]));
    expect(byId.nas).toMatchObject({ link: "reachable", version: "1.25.0", mux: "zellij", panes: 2, host: "nas-box" });
    // A member that did not say its host is `null`, so a reader never groups it with another.
    expect(byId.attic).toMatchObject({ link: "reachable", mux: null, panes: null, host: null });
    expect(doc.mode).toBe("lead");
  });

  test("a protocol mismatch is still INCOMPATIBLE, and no version line dresses it up (§7)", async () => {
    const h = withVersion(
      harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
        jsonReply({ error: "crew protocol mismatch", code: "protocol_mismatch", expected: 2, received: 3 }, 409, "nas"),
      ]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("INCOMPATIBLE");
    expect(rendered).not.toContain("    version ");
  });

  test("on a PEER, the lead's row carries the same version rendering", async () => {
    const h = withVersion(
      harness(peerStore(), [jsonReply({ protocol: 1, member: "desk", version: "1.0.0-alpha.11" }, 200, "desk")]),
      "1.0.0-alpha.12",
    );
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).toContain("version 1.0.0-alpha.11 — warn: this machine runs 1.0.0-alpha.12");
  });

  test("a checkout with no version of its own names the peer's and warns about nobody", async () => {
    // `ours` is `unknown` — not a version, so there is no older machine to name. Report what the
    // member said and stay quiet rather than warn about a skew we cannot state the other half of.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [
      jsonReply({ protocol: 1, member: "nas", version: "1.0.0-alpha.12" }, 200, "nas"),
    ]);
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("version 1.0.0-alpha.12");
    expect(rendered).not.toContain("warn:");
  });

  test("`--no-probe` dials nobody", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(h.requests).toEqual([]);
    expect(text(h.io)).toContain("not probed");
  });

  // ── The running bridge vs. the store on disk ──────────────────────────────
  // A membership change can arrive over the wire, at a process that read its roster at boot and does
  // not re-read it. `crew status` is where an operator finds out, because nothing else can tell them.

  test("says ENROLLED BUT INACTIVE when the bridge booted before the enrollment landed", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    // The marker the bridge left at boot: this lead came up with an EMPTY roster, then answered a
    // `collie join` in-process — exactly the gap the two-instance harness found.
    h.files.write(
      "/state/crew-runtime.json",
      JSON.stringify({ bootedAt: T0, pid: 999, mode: "solo", roster: [] }),
    );
    expect(await cmdCrewStatus(h.deps, ["--no-probe"])).toBe(EXIT.OK);
    const rendered = text(h.io);
    expect(rendered).toContain("enrolled but INACTIVE");
    expect(rendered).toContain("not yet active:  peer:nas");
    expect(rendered).toContain("collie restart");
    // Still a read: noticing must not restart anything on its own.
    expect(h.restarts).toEqual([]);
  });

  test("names the mode split when a demoted lead is still running as one", async () => {
    const h = harness(peerStore());
    h.files.write(
      "/state/crew-runtime.json",
      JSON.stringify({ bootedAt: T0, pid: 999, mode: "lead", roster: ["peer:nas"] }),
    );
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(text(h.io)).toContain("a peer on disk and a lead in memory");
  });

  test("no marker, no warning — a status run before the first `start` invents nothing", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(text(h.io)).not.toContain("INACTIVE");
  });

  test("a marker that matches the store is silent", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    h.files.write(
      "/state/crew-runtime.json",
      JSON.stringify({ bootedAt: T0, pid: 999, mode: "lead", roster: ["peer:nas"] }),
    );
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(text(h.io)).not.toContain("INACTIVE");
  });

  test("it changes nothing — status is a read", async () => {
    const before = leadStore({ peers: [member({ memberId: "nas" })] });
    const h = harness(before);
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(h.data()).toEqual(before);
    expect(h.restarts).toEqual([]);
  });

  // ── The provisional (never-contacted) marker ──────────────────────────────

  test("a `contactedAt: null` member with a failing probe is flagged provisional, with the remove verb", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", contactedAt: null })] }), [new Error("down")]);
    await cmdCrewStatus(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("provisional — enrolled but never once reachable");
    expect(rendered).toContain("collie crew remove nas");
  });

  test("an ABSENT contactedAt (back-compat) is NEVER provisional", async () => {
    // `member()` omits the field — the shape a member enrolled before it existed has on disk.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [new Error("down")]);
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).not.toContain("provisional");
  });

  test("a numeric contactedAt (already contacted) is not provisional", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", contactedAt: T0 })] }), [new Error("down")]);
    await cmdCrewStatus(h.deps, []);
    expect(text(h.io)).not.toContain("provisional");
  });

  test("a successful probe against a provisional member persists a numeric contactedAt", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", contactedAt: null })] }), [
      jsonReply({ protocol: 1, member: "nas" }, 200, "nas"),
    ]);
    await cmdCrewStatus(h.deps, []);
    const stamped = h.data()!.peers.find((p) => p.memberId === "nas")!;
    expect(stamped.contactedAt).toBeTypeOf("number");
    expect(stamped.contactedAt).toBe(T0);
    // Reachable now, so the provisional line is suppressed this run — it was cleared, not half-finished.
    expect(text(h.io)).not.toContain("provisional");
    expect(h.audit.map((l) => l.action)).toContain("crew.contacted");
  });
});

// ── crew rotate ──────────────────────────────────────────────────────────────

describe("collie crew rotate", () => {
  const roster = [member({ memberId: "nas" }), member({ memberId: "laptop" })];

  test("rotates locally FIRST, then distributes with the SUPERSEDED secret", async () => {
    const h = harness(leadStore({ peers: roster }), [jsonReply({ generation: 2 }, 200, "nas"), jsonReply({ generation: 2 }, 200, "laptop")]);
    expect(await cmdCrewRotate(h.deps)).toBe(EXIT.OK);
    const next = h.data()!.crew!;
    expect(next.secretGeneration).toBe(2);
    expect(next.secret).not.toBe(CREW.secret);
    for (const req of h.requests) {
      // Authenticated by the OLD secret — the peer has not been told the new one yet, and §8.4 keeps
      // no grace window that would accept both.
      expect(req.headers.authorization).toBe(`Bearer ${CREW.secret}`);
      expect(JSON.parse(req.body)).toEqual({ secret: next.secret, generation: 2 });
    }
  });

  test("a peer that took the secret is marked current; one that did not is dropped to unenrolled", async () => {
    const h = harness(leadStore({ peers: roster }), [jsonReply({ generation: 2 }, 200, "nas"), new Error("down")]);
    await cmdCrewRotate(h.deps);
    const peers = h.data()!.peers;
    expect(peers.find((p) => p.memberId === "nas")).toMatchObject({ secretGeneration: 2, status: "enrolled" });
    expect(peers.find((p) => p.memberId === "laptop")).toMatchObject({ status: "unenrolled" });
    expect(text(h.io)).toContain("dropped to unenrolled: laptop");
    expect(text(h.io)).toContain("collie join");
  });

  test("rotation runs on the lead — a peer is told where to run it", async () => {
    const h = harness(peerStore());
    expect(await cmdCrewRotate(h.deps)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("runs on the lead");
    expect(h.data()!.crew!.secretGeneration).toBe(1);
  });

  test("the new secret is never printed", async () => {
    const h = harness(leadStore({ peers: roster }), [jsonReply({}, 200, "nas"), jsonReply({}, 200, "laptop")]);
    await cmdCrewRotate(h.deps);
    expect(text(h.io)).not.toContain(h.data()!.crew!.secret);
    expect(JSON.stringify(h.audit)).not.toContain(h.data()!.crew!.secret);
  });
});

// ── crew rename ──────────────────────────────────────────────────────────────
// The name is display data keyed by the crew id, so the whole verb is one write to this lead's own
// trust store. What is pinned here is that it stays that way: no request leaves the machine, and
// the refusals are the same off-lead shape every other lead-only verb has.

describe("collie crew rename", () => {
  test("rewrites the name in the lead's store, prints it, and dials nobody", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewRename(h.deps, ["the shed"])).toBe(EXIT.OK);
    expect(h.data()!.crew!.name).toBe("the shed");
    const said = text(h.io);
    expect(said).toContain('this crew is now called "the shed"');
    expect(said).toContain(`from  ${CREW.name}`);
    // Nothing crosses the wire: a member's copy of the name is a leaf nobody reads.
    expect(h.requests).toEqual([]);
    expect(h.data()!.peers[0]!.memberId).toBe("nas");
    // The running bridge reads its trust store once per process, so the verb restarts it — the same
    // way `rotate`, `remove` and `set-address` make their write visible on /api/crew.
    expect(h.restarts).toHaveLength(1);
    expect(said).toContain("restarting the bridge so the new name takes effect");
    expect(h.audit.map((a) => a.action)).toContain("crew.rename");
  });

  test("the crew id, the secret and its generation are untouched", async () => {
    const h = harness(leadStore());
    await cmdCrewRename(h.deps, ["the shed"]);
    const crew = h.data()!.crew!;
    expect(crew.crewId).toBe(CREW.crewId);
    expect(crew.secret).toBe(CREW.secret);
    expect(crew.secretGeneration).toBe(CREW.secretGeneration);
    expect(text(h.io)).not.toContain(CREW.secret);
  });

  test("a name is trimmed, and the name it already has is a no-op", async () => {
    const h = harness(leadStore());
    expect(await cmdCrewRename(h.deps, ["  the shed  "])).toBe(EXIT.OK);
    expect(h.data()!.crew!.name).toBe("the shed");
    expect(await cmdCrewRename(h.deps, ["the shed"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain('already called "the shed"');
    // One write, one restart: the second run wrote nothing and restarted nothing.
    expect(h.restarts).toHaveLength(1);
    expect(h.audit.filter((a) => a.action === "crew.rename")).toHaveLength(1);
  });

  test("renaming runs on the lead — a peer is told where to run it", async () => {
    const h = harness(peerStore());
    expect(await cmdCrewRename(h.deps, ["the shed"])).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("a crew is renamed on the lead");
    expect(h.data()!.crew!.name).toBe(CREW.name);
    expect(h.restarts).toEqual([]);
  });

  test("a solo machine has no crew to rename, and no store is materialised", async () => {
    const h = harness(null);
    expect(await cmdCrewRename(h.deps, ["the shed"])).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("not in a crew");
    expect(h.data()).toBeNull();
    expect(h.restarts).toEqual([]);
  });

  test("an empty name, a too-long one and no name at all are usage errors that write nothing", async () => {
    const empty = harness(leadStore());
    expect(await cmdCrewRename(empty.deps, ["   "])).toBe(EXIT.USAGE);
    expect(text(empty.io)).toContain("cannot be empty");

    const long = harness(leadStore());
    expect(await cmdCrewRename(long.deps, ["n".repeat(65)])).toBe(EXIT.USAGE);
    expect(text(long.io)).toContain("at most 64 characters");
    // 64 is accepted, so the boundary is pinned from both sides.
    expect(await cmdCrewRename(long.deps, ["n".repeat(64)])).toBe(EXIT.OK);
    expect(long.data()!.crew!.name).toBe("n".repeat(64));

    const control = harness(leadStore());
    expect(await cmdCrewRename(control.deps, ["the\u0007shed"])).toBe(EXIT.USAGE);
    expect(text(control.io)).toContain("control characters");

    const none = harness(leadStore());
    expect(await cmdCrewRename(none.deps, [])).toBe(EXIT.USAGE);
    expect(text(none.io)).toContain("usage: collie crew rename <name>");
    expect(await cmdCrewRename(none.deps, ["the", "shed"])).toBe(EXIT.USAGE);
    expect(text(none.io)).toContain("needs quotes");

    for (const h of [empty, control]) expect(h.data()!.crew!.name).toBe(CREW.name);
    // No name at all is answered from argv alone: the store was not even read.
    expect(none.data()).toBeNull();
    for (const h of [empty, long, control, none]) expect(h.requests).toEqual([]);
    for (const h of [empty, control, none]) expect(h.restarts).toEqual([]);
  });

  test("the usage block names it, and it is dispatchable under both spellings", async () => {
    const h = harness(leadStore());
    expect(await cmdCrew(h.deps, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("  rename   give the crew a new name");
    expect(CREW_SUBCOMMANDS).toContain("rename");
  });
});

// ── crew remove ──────────────────────────────────────────────────────────────

describe("collie crew remove", () => {
  test("unpins, and says the far side keeps its own copy", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewRemove(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(h.data()!.peers).toEqual([]);
    expect(serializeTrustStore(h.data()!)).not.toContain(fp("nas"));
    expect(text(h.io)).toContain("Nothing was sent to it");
    // Revocation is local by design — it must not be a request that a down peer can refuse.
    expect(h.requests).toEqual([]);
    expect(h.restarts).toHaveLength(1);
  });

  // F16: the row in crew-ops.json is `{sshHost, path, port}` — exactly the connection that finishes
  // the tear-down on the other machine — and it was deleted in the same breath as printing the
  // sentence that needs it. The removed peer is invisible from both ends until `collie leave` runs
  // there, so the verb now prints the line and KEEPS the row.
  test("it prints the ssh line that finishes the job, and keeps the record it is built from", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [], {
      ops: fakeOps({
        nas: { sshHost: "op@192.168.77.2", path: "/home/op/.collie", port: 8787, recordedAt: T0 },
      }),
    });
    expect(await cmdCrewRemove(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("ssh op@192.168.77.2 /home/op/.collie/bin/collie leave");
    expect(text(h.io)).toContain(join("/state", "crew-ops.json"));
    // The row survives — this is the whole finding.
    expect(await h.deps.ops.get("nas")).toMatchObject({ sshHost: "op@192.168.77.2" });
  });

  test("a member this lead never SSH'd to says so instead of inventing a command", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewRemove(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("has no record of how it was reached over ssh");
    expect(text(h.io)).not.toContain("    ssh ");
  });

  test("it ends with one line telling the operator the machine still runs Collie as a member", async () => {
    const hint = (host: string): string =>
      `  ${host} still runs Collie as a member; run \`collie leave\` there before you add it again.`;
    const reached = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [], {
      ops: fakeOps({ nas: { sshHost: "op@192.168.77.2", path: null, port: 8787, recordedAt: T0 } }),
    });
    expect(await cmdCrewRemove(reached.deps, ["nas"])).toBe(EXIT.OK);
    expect(reached.io.stdout).toContain(hint("op@192.168.77.2"));
    // Without an ssh record the member id is the only name this lead has for it.
    const unknown = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewRemove(unknown.deps, ["nas"])).toBe(EXIT.OK);
    expect(unknown.io.stdout).toContain(hint("nas"));
  });

  test("an unknown member is a state error naming the verb that lists them", async () => {
    const h = harness(leadStore());
    expect(await cmdCrewRemove(h.deps, ["ghost"])).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("collie crew status");
  });

  // The two surfaces used to disagree out loud: `crew status` printed `deputy nas — warrant
  // generation 1` on a lead whose `crew deputy --revoke` answered "this crew names no deputy".
  test("removing the DEPUTY drops the designation, and says so", async () => {
    const armed = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.next;
    const h = harness(armed);
    expect(await cmdCrewRemove(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(h.data()!.deputy).toBeNull();
    expect(text(h.io)).toContain("was this crew's DEPUTY");
    // `crew status` reads the designation, so with it gone the two surfaces agree.
    expect(leadDeputyLines(h.data()!, T0)).toEqual([]);
    // The counter stays, so a later mint cannot re-issue a generation this crew has already used.
    expect(h.data()!.warrant?.warrant.generation).toBe(1);
  });

  test("no member id is a usage error", async () => {
    const h = harness(leadStore());
    expect(await cmdCrewRemove(h.deps, [])).toBe(EXIT.USAGE);
  });
});

// ── crew approve-promote ─────────────────────────────────────────────────────

describe("collie crew approve-promote — consent on the lead (§14.1)", () => {
  const leadWithNas = () => leadStore({ peers: [member({ memberId: "nas" })] });

  test("it arms a ten-minute consent, names the next step, and RESTARTS the bridge", async () => {
    const h = harness(leadWithNas());
    expect(await cmdCrewApprovePromote(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(h.data()!.pendingHandover).toEqual({ memberId: "nas", createdAt: T0, expiresAt: T0 + HANDOVER_TTL_MS });
    const rendered = text(h.io);
    expect(rendered).toContain('approved "nas"');
    expect(rendered).toContain("ten minutes");
    expect(rendered).toContain('run `collie promote` on "nas" within 10 minutes');
    // The restart is load-bearing: the bridge reads its trust store once per process, so an approval
    // it never re-read would refuse the promotion forever.
    expect(h.restarts).toHaveLength(1);
    // Consent is local: nothing is sent to the member it names.
    expect(h.requests).toEqual([]);
    expect(h.audit.map((l) => l.action)).toContain("crew.handover.approve");
  });

  test("a peer has nothing to hand over, and a store with no crew has no handover at all", async () => {
    const onPeer = harness(peerStore());
    expect(await cmdCrewApprovePromote(onPeer.deps, ["desk"])).toBe(EXIT.STATE);
    expect(text(onPeer.io)).toContain("approved on the lead");
    const solo = harness(null);
    expect(await cmdCrewApprovePromote(solo.deps, ["nas"])).toBe(EXIT.STATE);
    expect(onPeer.restarts).toEqual([]);
  });

  test("a member id this lead does not pin is a typo, not a consent", async () => {
    const h = harness(leadWithNas());
    expect(await cmdCrewApprovePromote(h.deps, ["ghost"])).toBe(EXIT.STATE);
    expect(text(h.io)).toContain('no enrolled member "ghost"');
    expect(h.data()!.pendingHandover ?? null).toBeNull();
    expect(h.restarts).toEqual([]);
  });

  test("no member id at all is a usage error, not an approval of nobody", async () => {
    const h = harness(leadWithNas());
    expect(await cmdCrewApprovePromote(h.deps, [])).toBe(EXIT.USAGE);
  });

  test("`--cancel` is BARE — it clears the approval and never swallows the next token", async () => {
    const h = harness(leadWithNas());
    await cmdCrewApprovePromote(h.deps, ["nas"]);
    expect(await cmdCrewApprovePromote(h.deps, ["--cancel"])).toBe(EXIT.OK);
    expect(h.data()!.pendingHandover).toBeNull();
    expect(text(h.io)).toContain('cancelled the handover approval for "nas"');
    // The bridge must FORGET it, which is the same mechanism as holding it: a restart.
    expect(h.restarts).toHaveLength(2);
    expect(h.audit.map((l) => l.action)).toContain("crew.handover.cancel");
  });

  test("`--cancel` with nothing armed exits cleanly — the operator asked for this state", async () => {
    const h = harness(leadWithNas());
    expect(await cmdCrewApprovePromote(h.deps, ["--cancel"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("nothing was armed");
    expect(h.restarts).toEqual([]);
  });

  test("`crew status` shows a live approval on the lead, and never on a peer", async () => {
    const armed = harness(
      leadStore({
        peers: [member({ memberId: "nas" })],
        pendingHandover: { memberId: "nas", createdAt: T0, expiresAt: T0 + HANDOVER_TTL_MS },
      }),
    );
    await cmdCrewStatus(armed.deps, ["--no-probe"]);
    expect(text(armed.io)).toContain("handover approved: nas — expires in 10m");

    // Expired reads as absent — the window is a read, not a sweep.
    const stale = harness(
      leadStore({
        peers: [member({ memberId: "nas" })],
        pendingHandover: { memberId: "nas", createdAt: T0 - HANDOVER_TTL_MS, expiresAt: T0 },
      }),
    );
    await cmdCrewStatus(stale.deps, ["--no-probe"]);
    expect(text(stale.io)).not.toContain("handover approved");

    // A peer cannot hold one: an approval is consent to demote THIS machine.
    const onPeer = harness(peerStore({ pendingHandover: { memberId: "x", createdAt: T0, expiresAt: T0 + 1000 } }));
    await cmdCrewStatus(onPeer.deps, ["--no-probe"]);
    expect(text(onPeer.io)).not.toContain("handover approved");
  });
});

// ── promote ──────────────────────────────────────────────────────────────────

describe("collie promote", () => {
  test("refuses when the current lead is unreachable — no --force, no split brain", async () => {
    const h = harness(peerStore(), [new Error("host down")]);
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("two leads, two front doors");
    expect(text(h.io)).toContain("--force");
    expect(h.data()!.lead).not.toBeNull();
    expect(h.serves).toEqual([]);
  });

  test("an UNAPPROVED promotion surfaces the lead's refusal verbatim and never mentions --force", async () => {
    // §14.3: the lead is reachable and said no. Aiming the operator at `--force` here would strand
    // every peer to work around a consent they can mint in one verb on the machine they are at.
    const refusal =
      'this lead has not approved "laptop" to take over — run `collie crew approve-promote laptop` here, ' +
      "then re-run `collie promote` on that machine within 10 minutes";
    const h = harness(peerStore(), [jsonReply({ error: refusal, code: "handover_not_approved" }, 403, "desk")]);
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain(refusal);
    expect(text(h.io)).not.toContain("--force");
    // Nothing moved here either: still a peer, still pinning its lead.
    expect(h.data()!.lead).not.toBeNull();
    expect(h.serves).toEqual([]);
  });

  test("a refusal beats --force — a lead that answers is a lead that is reachable", async () => {
    const h = harness(peerStore(), [
      jsonReply({ error: "this lead has not approved …", code: "handover_not_approved" }, 403, "desk"),
    ]);
    expect(await cmdPromote(h.deps, ["--force"])).toBe(EXIT.REFUSED);
    expect(h.data()!.lead).not.toBeNull();
  });

  test("prints the demoted lead's repair in order: COLLIE_HOST, restart, unserve, then reconnect here", async () => {
    const h = harness(peerStore(), [jsonReply({ demoted: "desk", roster: [] }, 200, "desk")]);
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.OK);
    const rendered = text(h.io);
    // The old lead adopted the demotion on disk when it answered — and kept its lead-mode listener.
    expect(rendered).toContain("`collie restart`, then `collie unserve`");
    expect(rendered).toContain("still the lead it");
    expect(rendered).toContain("COLLIE_HOST");
    // §14.5 (2026-08-12): the roster names the old lead's front door, which step 2 tears down.
    expect(rendered).toContain("collie reconnect desk <host:port>");
    const at = (needle: string) => rendered.indexOf(needle);
    expect(at("COLLIE_HOST")).toBeLessThan(at("collie restart"));
    expect(at("collie restart")).toBeLessThan(at("collie unserve"));
    // `restart` re-publishes on the way up, which is the whole reason `unserve` comes second.
    expect(at("collie unserve")).toBeLessThan(at("collie reconnect desk"));
  });

  test("--force promotes anyway and says the old lead may still believe it leads", async () => {
    const h = harness(peerStore(), [new Error("host down")]);
    expect(await cmdPromote(h.deps, ["--force"])).toBe(EXIT.OK);
    expect(h.data()!.lead).toBeNull();
    expect(h.data()!.peers).toEqual([]);
    expect(text(h.io)).toContain("may still believe it leads");
    expect(text(h.io)).toContain("re-join");
  });

  test("a clean handover demotes the lead, adopts its roster, and dials NOBODY else", async () => {
    const h = harness(peerStore(), [
      jsonReply(
        {
          demoted: "desk",
          roster: [{ memberId: "nas", fingerprint: fp("nas"), certPem: material("nas").certPem, address: "nas.example:1" }],
        },
        200,
        "desk",
      ),
    ]);
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.OK);
    const data = h.data()!;
    expect(data.lead).toBeNull();
    expect(data.peers.map((p) => p.memberId).toSorted()).toEqual(["desk", "nas"]);
    // The role change reuses the crew identity and the crew secret — not a re-enrollment.
    expect(data.crew).toEqual(CREW);
    expect(data.self.memberId).toBe("laptop");
    // §14.4/§14.5 (2026-08-12): the old lead is the ONLY machine this verb talks to. "nas" pins the
    // old lead's certificate at its own handshake, so a dial there is refused at TLS — the sweep that
    // used to run here could never land, and its absence is the contract.
    expect(h.requests.map((r) => r.url)).toEqual(["https://desk.example:8787/crew/v1/lead"]);
    expect(JSON.parse(h.requests[0]!.body)).toEqual({
      lead: { memberId: "laptop", fingerprint: fp("laptop"), certPem: material("laptop").certPem, address: "https://laptop.tail.ts.net" },
    });
  });

  test("it publishes the front door here and prints what does NOT follow the crown", async () => {
    const h = harness(peerStore(), [jsonReply({ demoted: "desk", roster: [] }, 200, "desk")]);
    await cmdPromote(h.deps, []);
    expect(h.serves).toHaveLength(1);
    const rendered = text(h.io);
    expect(rendered).toContain("push subscriptions");
    expect(rendered).toContain("audit log");
    expect(rendered).toContain("Nothing migrates");
    expect(rendered).toContain("Re-point your phone");
    // Only the old lead's own operator can tear its mapping down (ADR 0001's ownership record).
    expect(rendered).toContain("collie unserve");
  });

  test("every member but the old lead is listed for re-join — unconditionally, not on failure", async () => {
    const roster = ["nas", "pi"].map((memberId) => ({
      memberId,
      fingerprint: fp(memberId),
      certPem: material(memberId).certPem,
      address: `${memberId}.example:1`,
    }));
    const h = harness(peerStore(), [jsonReply({ demoted: "desk", roster }, 200, "desk")]);
    await cmdPromote(h.deps, []);
    const rendered = text(h.io);
    expect(rendered).toContain("nas, pi");
    expect(rendered).toContain("`collie join`");
    // Nothing was attempted against them, so nothing may be reported as a per-peer outcome (§14.4).
    expect(rendered).not.toContain("✓ nas");
    expect(rendered).not.toContain("✗ nas");
  });

  test("--force names the same re-join rule with nobody left to sweep", async () => {
    const h = harness(peerStore(), [new Error("host down")]);
    expect(await cmdPromote(h.deps, ["--force"])).toBe(EXIT.OK);
    // The forced path never got a roster, so the rule is stated for "every other member" by name of
    // the rule rather than by list — the sweep is absent on both paths for the same §14.4 reason.
    expect(text(h.io)).toContain("Every other member must re-join this machine with a fresh token");
    expect(h.requests.map((r) => r.url)).toEqual(["https://desk.example:8787/crew/v1/lead"]);
  });

  test("a lead has no crown to take", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.STATE);
    expect(h.requests).toEqual([]);
  });
});

// ── crew set-address ─────────────────────────────────────────────────────────

describe("collie crew set-address", () => {
  test("rewrites the row, prints before → after, and restarts this lead", async () => {
    const h = harness(
      leadStore({ peers: [member({ memberId: "nas", address: "https://collie.example.com" })] }),
    );
    expect(await cmdCrewSetAddress(h.deps, ["nas", "nas.tail.ts.net:8788"])).toBe(EXIT.OK);
    expect(h.data()!.peers[0]!.address).toBe("nas.tail.ts.net:8788");
    // The pin is untouched — an address is a hint, never an identity (§4).
    expect(h.data()!.peers[0]!.fingerprint).toBe(fp("nas"));
    const said = text(h.io);
    expect(said).toContain("from  https://collie.example.com");
    expect(said).toContain("to    nas.tail.ts.net:8788");
    expect(h.restarts).toHaveLength(1);
    // Local by construction: correcting where we dial a member sends that member nothing.
    expect(h.requests).toEqual([]);
    expect(h.audit.map((a) => a.action)).toContain("crew.address");
  });

  test("a scheme is refused with the reason, and nothing is written", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewSetAddress(h.deps, ["nas", "https://collie.example.com"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("an address with a scheme is a front door's");
    expect(h.data()!.peers[0]!.address).toBe("nas.example:8787");
    expect(h.restarts).toEqual([]);
  });

  test("a portless address is refused — it would dial :443, not the peer's listener", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewSetAddress(h.deps, ["nas", "nas.tail.ts.net"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("there is no port");
  });

  test("the four refusals: not the lead, unknown member, this machine, and no arguments", async () => {
    const peer = harness(peerStore());
    expect(await cmdCrewSetAddress(peer.deps, ["desk", "desk.other:8787"])).toBe(EXIT.STATE);
    expect(text(peer.io)).toContain("collie reconnect <address>");

    const lead = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewSetAddress(lead.deps, ["ghost", "ghost.example:1"])).toBe(EXIT.STATE);
    expect(await cmdCrewSetAddress(lead.deps, ["desk", "desk.example:1"])).toBe(EXIT.STATE);
    expect(text(lead.io)).toContain("is this machine");
    expect(await cmdCrewSetAddress(lead.deps, ["nas"])).toBe(EXIT.USAGE);
    expect(lead.restarts).toEqual([]);
  });

  test("the address it already has is a no-op, not a write and not a restart", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrewSetAddress(h.deps, ["nas", "nas.example:8787"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("already at");
    expect(h.restarts).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  test("`crew status` points an unreachable scheme'd member at the verb", async () => {
    const h = harness(
      leadStore({ peers: [member({ memberId: "nas", address: "https://collie.example.com" })] }),
      [new Error("getaddrinfo ENOTFOUND")],
    );
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("collie crew set-address nas <host:port>");
  });

  test("…and says nothing about an address that is answering", async () => {
    const h = harness(
      leadStore({ peers: [member({ memberId: "nas", address: "https://collie.example.com" })] }),
      [jsonReply({ protocol: 1, member: "nas" }, 200, "nas")],
    );
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).not.toContain("set-address");
  });
});

// ── reconnect ────────────────────────────────────────────────────────────────

describe("collie reconnect", () => {
  test("moves the lead's address on a peer and leaves the pin alone", async () => {
    const h = harness(peerStore(), [jsonReply({ protocol: 1, member: "desk" }, 200, "desk")]);
    expect(await cmdReconnect(h.deps, ["desk.other:8787"])).toBe(EXIT.OK);
    expect(h.data()!.lead).toMatchObject({ address: "desk.other:8787", fingerprint: fp("desk") });
    expect(h.requests[0]!.url).toBe("https://desk.other:8787/crew/v1/hello");
    expect(text(h.io)).toContain("pinned certificate is unchanged");
  });

  test("moves a named member on the lead", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }), [jsonReply({ protocol: 1, member: "nas" }, 200, "nas")]);
    expect(await cmdReconnect(h.deps, ["nas", "nas.other:1"])).toBe(EXIT.OK);
    expect(h.data()!.peers[0]!.address).toBe("nas.other:1");
  });

  test("an address that answers but serves no data says so, and the move still stands", async () => {
    const h = harness(peerStore(), [
      jsonReply({ protocol: 1, member: "desk" }, 200, "desk"),
      new Error("timed out after 1200ms"),
    ]);
    // The move succeeded and the machine answered — a budget problem must not tell a script the
    // address is wrong, so the exit code stays the `hello` verdict.
    expect(await cmdReconnect(h.deps, ["desk.other:8787"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("it answered there.");
    expect(text(h.io)).toContain("it served no data");
  });

  test("an address that still does not answer is reported as unreachable, and the move stands", async () => {
    const h = harness(peerStore(), [new Error("still down")]);
    expect(await cmdReconnect(h.deps, ["desk.other:8787"])).toBe(EXIT.UNREACHABLE);
    expect(h.data()!.lead!.address).toBe("desk.other:8787");
  });

  test("an unknown member or an unchanged address writes nothing", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdReconnect(h.deps, ["ghost", "x:1"])).toBe(EXIT.STATE);
    expect(await cmdReconnect(h.deps, ["nas", "nas.example:8787"])).toBe(EXIT.STATE);
  });
});

// ── `collie crew <sub>` ──────────────────────────────────────────────────────

describe("collie crew", () => {
  test("an unknown subcommand exits 2 and lists the real ones", async () => {
    const h = harness(leadStore());
    expect(await cmdCrew(h.deps, ["nonsense"])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("unknown crew subcommand `nonsense`");
    for (const sub of ["invite", "status", "rotate", "remove", "approve-promote"]) expect(text(h.io)).toContain(sub);
  });

  test("no subcommand is usage without accusing anyone of typing something", async () => {
    const h = harness(leadStore());
    expect(await cmdCrew(h.deps, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).not.toContain("unknown crew subcommand");
  });

  // F20: `collie crew --help` answered `error: unknown crew subcommand \`--help\``. It is a spelling
  // of the block `collie crew` already prints, not a typo and not a second surface.
  test("`help`, `--help` and `-h` all print the block, and accuse nobody", async () => {
    const bare = harness(leadStore());
    expect(await cmdCrew(bare.deps, [])).toBe(EXIT.USAGE);
    for (const spelling of ["help", "--help", "-h"]) {
      const h = harness(leadStore());
      expect(await cmdCrew(h.deps, [spelling])).toBe(EXIT.USAGE);
      expect(text(h.io)).not.toContain("unknown crew subcommand");
      expect(text(h.io)).toBe(text(bare.io));
    }
  });

  test("it routes to the verbs", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    expect(await cmdCrew(h.deps, ["status", "--no-probe"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("mode   lead");
    expect(await cmdCrew(h.deps, ["approve-promote", "nas"])).toBe(EXIT.OK);
    expect(h.data()!.pendingHandover).toMatchObject({ memberId: "nas" });
  });
});

// ── where a multiplexer's machine list and the crew differ (M84/04) ──────────

describe("collie crew status — the machine list delta", () => {
  const CORE_LIST = "hc machine ls --json";
  const list = (...targets: readonly string[]) =>
    fakeExec({
      absent: ["herdr", "ssh"],
      answers: [[CORE_LIST, { stdout: JSON.stringify({ machines: targets.map((target) => ({ target })) }) }]],
    });
  const LINE = "herdr-core knows 1 machine that is not in this crew: vps. Add it with `collie crew add`.";
  const FORGOTTEN =
    "nas is in this crew, but herdr-core no longer lists it. Keep it, or drop it with `collie crew remove nas`.";
  const nasFrom = (source: string | null) =>
    fakeOps({ nas: { sshHost: "nas", path: "/opt/collie", port: 8787, recordedAt: T0, source } });
  const lead = () => leadStore({ peers: [member({ memberId: "nas" })] });

  test("prints both lines after the members block", async () => {
    const h = harness(lead(), [], { exec: list("vps"), ops: nasFrom("herdr-core") });
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    const lines = h.io.stdout;
    expect(lines).toContain(LINE);
    expect(lines).toContain(FORGOTTEN);
    expect(lines.indexOf(LINE)).toBeGreaterThan(lines.indexOf("members:"));
  });

  test("prints under --no-probe too, and dials nobody", async () => {
    const h = harness(lead(), [], { exec: list("vps"), ops: nasFrom("herdr-core") });
    expect(await cmdCrewStatus(h.deps, ["--no-probe"])).toBe(EXIT.OK);
    expect(h.io.stdout).toContain(LINE);
    expect(h.requests).toEqual([]);
  });

  test("is dim on a terminal", async () => {
    const banked: { text: string; tone: string }[] = [];
    const h = harness(lead(), [], {
      exec: list("vps"),
      ops: nasFrom(null),
      ui: {
        doctor: async () => {},
        status: async () => {},
        crewMembers: async (lines) => void banked.push(...lines),
      },
    });
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(banked.find((l) => l.text === LINE)?.tone).toBe("dim");
  });

  test("is not in --json", async () => {
    const h = harness(lead(), [], { exec: list("vps"), ops: nasFrom("herdr-core") });
    expect(await cmdCrewStatus(h.deps, ["--json", "--no-probe"])).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).not.toContain("herdr-core");
    expect(h.exec.calls).not.toContain(CORE_LIST);
  });

  test("a lead with no members yet is still told", async () => {
    const h = harness(leadStore(), [], { exec: list("vps") });
    await cmdCrewStatus(h.deps, []);
    expect(h.io.stdout).toContain(LINE);
  });

  test("a machine in no crew prints its block as before: no line, and nothing spawned", async () => {
    const h = harness(null, [], { exec: list("vps") });
    expect(await cmdCrewStatus(h.deps, [])).toBe(EXIT.OK);
    expect(h.io.stdout.some((l) => l.startsWith("mode: solo"))).toBe(true);
    expect(h.io.stdout).not.toContain(LINE);
    expect(h.exec.calls).toEqual([]);
  });

  test("a peer prints no line and asks nothing", async () => {
    const h = harness(peerStore(), [], { exec: list("vps") });
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(h.io.stdout).not.toContain(LINE);
    expect(h.exec.calls).not.toContain(CORE_LIST);
  });

  test("a Windows host prints no line and asks nothing", async () => {
    const h = harness(lead(), [], { exec: list("vps"), host: hostFor("win32") });
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(h.io.stdout).not.toContain(LINE);
    expect(h.exec.calls).not.toContain(CORE_LIST);
  });

  test("no machine list means no extra line", async () => {
    const h = harness(lead(), [], { exec: fakeExec({ absent: ["hc", "herdr", "ssh"] }), ops: nasFrom("herdr-core") });
    await cmdCrewStatus(h.deps, ["--no-probe"]);
    expect(h.io.stdout.some((l) => l.includes("no longer lists") || l.includes("not in this crew:"))).toBe(false);
  });
});

describe("the lead's tricks at a handover (CREW_PROTOCOL §25)", () => {
  afterAll(removeCarryDirs);
  const leadWithTwo = () => leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] });

  function markerFiles(fact: { member: string; state: "current" | "behind" | "older"; tricks: number } | null) {
    const marker = { ...NO_RUNTIME_FACTS, bootedAt: T0, pid: 1, mode: "lead" as const, roster: [], build: null, checkpointedAt: T0 };
    const written = formatMarker(fact === null ? marker : { ...marker, deputyTricks: { ...fact, at: T0 } });
    return fakeFiles({ [HERDR_SOCKET]: "", [crewRuntimePath(STATE)]: written });
  }

  test("approve-promote on the deputy says the tricks come along with its promote", async () => {
    const h = harness(leadWithTwo(), [], { files: markerFiles({ member: "nas", state: "current", tricks: 3 }) });
    expect(await cmdCrewApprovePromote(h.deps, ["nas"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain('"nas" holds a copy of the 3 tricks this lead runs; `collie promote` there starts them again.');
  });

  test("approve-promote on another member warns that the tricks stay behind", async () => {
    const h = harness(leadWithTwo(), [], { files: markerFiles({ member: "nas", state: "current", tricks: 1 }) });
    expect(await cmdCrewApprovePromote(h.deps, ["laptop"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain(`"laptop" is not this crew's deputy, so it holds no copy of the 1 trick this lead runs.`);
  });

  test("approve-promote on an older or a behind deputy says what does not start", async () => {
    const older = harness(leadWithTwo(), [], { files: markerFiles({ member: "nas", state: "older", tricks: 2 }) });
    await cmdCrewApprovePromote(older.deps, ["nas"]);
    expect(text(older.io)).toContain(`"nas" runs an older Collie and keeps no copy of the 2 tricks this lead runs; they do not start there.`);
    const behind = harness(leadWithTwo(), [], { files: markerFiles({ member: "nas", state: "behind", tricks: 2 }) });
    await cmdCrewApprovePromote(behind.deps, ["nas"]);
    expect(text(behind.io)).toContain(`"nas" is still taking its copy of the 2 tricks this lead runs; a trick it lacks does not start there.`);
  });

  test("no fact and no tricks: approve-promote says nothing about tricks", async () => {
    for (const files of [markerFiles(null), markerFiles({ member: "nas", state: "current", tricks: 0 })]) {
      const h = harness(leadWithTwo(), [], { files });
      await cmdCrewApprovePromote(h.deps, ["nas"]);
      expect(text(h.io)).not.toContain("trick");
    }
  });

  test("promote on the deputy writes only the marker: no switch and no Hill file while the old bridge runs", async () => {
    const lead = await machine("lead");
    await putOnTrick(lead, { id: "legs", name: "Leg day", auto: true });
    const deputy = await machine("deputy");
    await carryAll(lead, new StandbyTricksStore(deputy.stateDir));
    const list = parseHillList({ seq: 1, on: true, decisions: [JSON.parse(JSON.stringify(decision("ak_carried00001")))], closed: [], tricks: {} });
    if (list === null) throw new Error("bad list");
    await new StandbyHillStore(deputy.stateDir).applyList({ from: "desk", crewId: CREW.crewId, list });
    const h = harness(peerStore(), [jsonReply({ demoted: "desk", roster: [] }, 200, "desk")], {
      ctx: context({ COLLIE_CREW_TIMEOUT_MS: "60000" }, { socket: HERDR_SOCKET, stateDir: deputy.stateDir, configDir: deputy.configDir }),
    });
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain(`✓ "desk"'s 1 trick and 1 open question come along: this machine takes them up when it restarts as the lead`);
    // The bridge that runs now holds its own Hill in memory: this command writes neither file.
    expect(existsSync(switchesPath(deputy.stateDir))).toBe(false);
    expect(existsSync(join(hillDir(deputy.stateDir), DECISIONS_FILE))).toBe(false);
    expect(await readAdoptMarker(deputy.stateDir)).toMatchObject({ lead: "desk", by: "handover" });
    // The restart is that boot: it adopts both, by handover.
    const lines: AuditEntry[] = [];
    const tricks = new StandbyTricksStore(deputy.stateDir);
    const hill = new StandbyHillStore(deputy.stateDir);
    await adoptAtBoot({ stateDir: deputy.stateDir, configDir: deputy.configDir, tricks, hill, leads: true, self: "laptop", machine: "laptop", now: () => T0, audit: (e) => void lines.push(e), log: () => {}, followSkill: null });
    const switches = parseSwitches(await readFile(switchesPath(deputy.stateDir), "utf8")).switches;
    expect(switches.on.get("legs")).toMatchObject({ by: "handover", from: "desk", auto: true });
    expect(new HillStore(hillDir(deputy.stateDir)).get("ak_carried00001")?.state).toBe("open");
    // What the promote brought is audited on this machine, by handover, as the tap's is by takeover.
    expect(lines.map((l) => [l.action, l.detail?.from, l.detail?.by])).toEqual([
      ["tricks.carried", "desk", "handover"],
      ["hill.carried", "desk", "handover"],
    ]);
    expect(lines[0]?.detail).toMatchObject({ started: ["legs"], failed: [] });
    expect(lines[1]?.detail).toMatchObject({ open: 1, closed: 0, dropped: 0 });
    expect(await new StandbyTricksStore(deputy.stateDir).load()).toBeNull();
    expect(await new StandbyHillStore(deputy.stateDir).load()).toBeNull();
    expect(await readAdoptMarker(deputy.stateDir)).toBeNull();
  });

  test("promote on a machine with no copy says nothing about tricks", async () => {
    const h = harness(peerStore(), [jsonReply({ demoted: "desk", roster: [] }, 200, "desk")]);
    expect(await cmdPromote(h.deps, [])).toBe(EXIT.OK);
    expect(text(h.io)).not.toContain("tricks here");
  });
});

describe("collie join never follows a redirect", () => {
  // Through the real `fetch`: following is the runtime's act, so only a second listener that counts
  // what reaches it can prove the token did not travel on.
  test("a 308 from the lead's address: the token stays there, nothing is stored, and the target is named", async () => {
    const seen: string[] = [];
    const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (req) => (seen.push(await req.text()), jsonReply(ENROLLED, 200, "desk")) });
    const front = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 308, headers: { location: `http://u:p@127.0.0.1:${String(target.port)}/crew/v1/enroll?x=1` } }),
    });
    try {
      const h = harness(null, [], { fetch: (url, init) => fetch(url, init) });
      const lead = `http://127.0.0.1:${String(front.port)}`;
      expect(await cmdJoin(h.deps, [lead, "-", "--insecure", "--address", "192.0.2.9:8787"])).toBe(EXIT.FAIL);
      expect(seen).toHaveLength(0);
      expect(h.data()?.lead ?? null).toBeNull();
      const said = text(h.io);
      expect(said).toContain(`error: ${lead} answered a redirect (308) to http://127.0.0.1:${String(target.port)}.`);
      expect(said).not.toContain("u:p@");
      expect(said).not.toContain("x=1");
      expect(h.restarts).toHaveLength(0);
    } finally {
      await front.stop(true);
      await target.stop(true);
    }
  });
});
