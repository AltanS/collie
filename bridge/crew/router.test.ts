import { describe, expect, test } from "bun:test";

import { PROPOSE_TOO_MANY_PARTS } from "../tricks/propose-wire.ts";
import { AuditLog, type AuditEntry } from "../audit.ts";
import type { SnapshotView } from "../sessions.ts";
import { MUX_LOGO_PATH, type SessionCard, type SnapshotResponse } from "../types.ts";
import { CREW_PREFLIGHT_MAX_CHECKS, CREW_PREFLIGHT_TRUNCATED_ID, peerPreflightWire } from "../update-action.ts";
import { MEMBER_HEADER } from "./admission.ts";
import { HANDOVER_TTL_MS, mintInvite, type EnrollResponse } from "./enrollment.ts";
import { counterRandom, fp, leadStore, material, member, muxCaps, CREW, peerStore, T0 } from "./fixtures.ts";
import {
  createCrewRouter,
  BODY_TOO_LARGE,
  CREW_ENROLL_PATH,
  CREW_HELLO_PATH,
  CREW_HILL_MEDIA_PATH,
  CREW_HILL_OP_PATH,
  CREW_HILL_POST_PATH,
  SIGNED_READS_BUSY,
  SIGNED_READS_MAX,
  SIGNED_MEDIA_READS_MAX,
  CREW_LAUNCHERS_COPY_PATH,
  CREW_HILL_COPY_MEDIA_PATH,
  CREW_HILL_COPY_PATH,
  CREW_TRICKS_COPY_PATH,
  CREW_TRICKS_COPY_CODE_PATH,
  CREW_TRICKS_COPY_STATE_PATH,
  CARRY_BODY_CAPS,
  type StandbyCarrySurface,
  CREW_LEAD_PATH,
  CREW_LEAVE_PATH,
  CREW_PAIRING_PATH,
  CREW_PREFIX,
  CREW_SECRET_PATH,
  CREW_SNAPSHOT_PATH,
  CREW_TAKEOVER_PATH,
  CREW_WALKY_OUTCOMES_PATH,
  CREW_TRICKS_INPUTS_PATH,
  CREW_TRICKS_PROPOSE_PATH,
  PROPOSE_READ_MS,
  SIGNED_PROPOSE_READS_MAX,
  CREW_WALKY_PATH,
  CREW_WALKY_WHO_PATH,
  CREW_WARRANT_PATH,
  SIGNED_BODY_CAPS,
  type SnapshotSource,
} from "./router.ts";
import type { HillCrewAnswer } from "../hill/crew.ts";
import { WALKY_SPACE_MAX } from "../walky/parse.ts";
import { WALKY_BODY_MAX, WALKY_HARNESS_MAX, WALKY_LABEL_MAX } from "../walky/types.ts";
import type { JsonValue } from "../json.ts";
import type { CrewAnswer } from "../walky/crew.ts";
import type { WalkyReceipt } from "../walky/types.ts";
import { signDial, signRequest, DIAL_HEADER, MAX_SKEW_MS, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "./signing.ts";
import { serializeTrustStore, TrustStore, type TrustStoreData, type TrustStoreIo, type Warrant } from "./trust-store.ts";
import { mintWarrant, WARRANT_TTL_MS } from "./warrant.ts";

// The endpoint. It takes a plain `Request` and needs no `Bun.serve`, so unlike the rest of the HTTP
// layer this IS unit-tested for real rather than pinned at the source.

/** Header names+values as a sorted list — `Headers` is not iterable under this tsconfig's lib. */
function headerList(res: Response): string[] {
  const out: string[] = [];
  res.headers.forEach((value, key) => out.push(`${key}: ${value}`));
  return out.toSorted();
}

function harness(initial: TrustStoreData) {
  const lines: AuditEntry[] = [];
  let contents: string | null = serializeTrustStore(initial);
  // `writes` counts trips to the disk, not changes to the data — the point of counting is that an
  // unauthenticated caller cannot make the store re-serialize at all (F4), even to the same bytes.
  let writes = 0;
  const io: TrustStoreIo = {
    read: async () => contents,
    write: async (_p, d) => {
      writes += 1;
      contents = d;
    },
  };
  const store = new TrustStore("/unused", io);
  // SAFETY: the appender only ever sees formatAuditLine's own output, so the parse round-trips the
  // AuditEntry the router just recorded.
  const audit = new AuditLog((l) => void lines.push(JSON.parse(l) as AuditEntry), { now: () => T0 });
  return {
    store,
    audit,
    lines,
    data: () => store.current()!,
    writes: () => writes,
    contents: () => contents,
  };
}

function call(
  handler: ReturnType<typeof createCrewRouter>,
  path: string,
  init: RequestInit = {},
): Promise<Response | null> {
  const url = new URL(`https://peer.example${path}`);
  return handler(new Request(url, init), url);
}

const authed = { authorization: `Bearer ${CREW.secret}`, "x-crew-protocol": "2" };

/**
 * Sign a §8.6 request as `memberLabel` — whose pinned certificate is `material(memberLabel).certPem`
 * — so a SIGNABLE_PATHS route admits it as that member. Only `leave`, `lead` and `hello` read these.
 */
function signed(memberLabel: string, method: string, path: string, body: string, timestamp: number) {
  return {
    [SIGNATURE_HEADER]: signRequest(material(memberLabel).keyPem, { method, path, body, timestamp }),
    [TIMESTAMP_HEADER]: String(timestamp),
  };
}

/**
 * A signed POST: `Authorization` + protocol + signature headers, and the body they cover. Generic in
 * the body so each call site's own literal type is what gets serialised — several tests post a
 * deliberately partial or wrong one, and that refusal is what they check.
 */
function signedPost<TBody>(memberLabel: string, path: string, body: TBody, timestamp: number): RequestInit {
  const json = JSON.stringify(body);
  return {
    method: "POST",
    headers: { ...authed, "content-type": "application/json", ...signed(memberLabel, "POST", path, json, timestamp) },
    body: json,
  };
}

describe("the prefix", () => {
  test("it is /crew/v1/ and collides with nothing reserved (§5)", () => {
    expect(CREW_PREFIX).toBe("/crew/v1/");
    for (const reserved of ["/auth", "/auth/", "/cdn-cgi/", "/api/"]) {
      expect(CREW_PREFIX.startsWith(reserved)).toBe(false);
      expect(reserved.startsWith(CREW_PREFIX)).toBe(false);
    }
  });

  test("a non-crew path returns null so the ordinary router continues", async () => {
    const h = harness(leadStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    for (const path of ["/", "/api/snapshot", "/auth/", "/packet", "/pack/v2/hello"]) {
      expect(await call(handler, path)).toBeNull();
    }
  });
});

describe("GET /crew/v1/hello — behind both factors", () => {
  const nas = member({ memberId: "nas" });

  test("an admitted lead gets liveness, version and the member id", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    // `hello` travels peer → lead: `nas` signs it, since the lead's front door cannot pin a client cert.
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ protocol: 2, member: "desk" });
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(res.headers.get("x-crew-member")).toBe("desk");
  });

  test("this build reports its own version, threaded in at boot (§5, §7.1)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      // Resolved ONCE by whoever constructs the router (bridge/index.ts) — never read per request.
      version: "1.0.0-alpha.12",
    });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk", version: "1.0.0-alpha.12" });
  });

  test("it carries this machine's own capability block, minus the mark (M22/03)", async () => {
    // The lead needs this to answer `/api/config?host=<member>` without forwarding a config read.
    // `logoUrl` is deliberately dropped: it is a path, and a path only answers on the machine that
    // serves it, so a lead republishing it would put the LEAD's mark beside this member's name.
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      mux: () => ({
        name: "reference",
        capabilities: muxCaps({ createWorktree: true }),
        unsupportedKeys: ["PageUp"],
        notes: {},
        spaces: "many",
        logoUrl: MUX_LOGO_PATH,
        topologyLatency: { kind: "push" },
      }),
    });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({
      protocol: 2,
      member: "desk",
      mux: {
        name: "reference",
        capabilities: { createWorktree: true },
        unsupportedKeys: ["PageUp"],
        notes: {},
        spaces: "many",
        topologyLatency: { kind: "push" },
      },
    });
  });

  test("a machine with no adapter in hand omits the block, which reads as the lead's (M22/03)", async () => {
    // Absent is NOT "every capability present". It means "use the lead's answer", which is exactly
    // the reading the phone gives every pane today.
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, mux: () => null });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(Object.hasOwn(await res.json(), "mux")).toBe(false);
  });

  test("a machine that runs a durable program carries its session cards; one that runs none sends no key (M55)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const cards: SessionCard[] = [
      { name: "default", kind: "terminal", mux: "herdr", caps: { typeText: true }, where: "local", state: "ready", experimental: false },
      { name: "desk", kind: "program", mux: "Support desk", caps: { typeText: false, steerTurn: true }, where: "local", state: "starting", experimental: true },
    ];
    const carded = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, mux: () => null, sessions: () => cards });
    const res = (await call(carded, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk", sessions: cards });
    // A terminal-only machine answers null: its `hello` is the bytes it always was.
    const plain = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, mux: () => null, sessions: () => null });
    const again = (await call(plain, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0 + 1) },
    }))!;
    expect(Object.hasOwn(await again.json(), "sessions")).toBe(false);
  });

  test("a build that computes a Surface sends its reader version; one that does not sends no key (M56 spec 09)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const withReader = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, mux: () => null, surfaceVersion: 1 });
    const res = (await call(withReader, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk", surfaceVersion: 1 });
    const without = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, mux: () => null });
    const again = (await call(without, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0 + 1) },
    }))!;
    expect(Object.hasOwn(await again.json(), "surfaceVersion")).toBe(false);
  });

  test("a router built without a version simply omits the field — absent, never empty (§7.1)", async () => {
    // The optional field's own absent-means-closed rule, applied to the responder: nothing sends
    // `"version": null` or `""`, because a prober reads absence as "older than the amendment" and a
    // present-but-meaningless value would be a claim.
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(Object.hasOwn(await res.json(), "version")).toBe(false);
  });

  test("without a pinned certificate it is 401 — the unwired default admits nobody", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    const res = (await call(handler, CREW_HELLO_PATH, { headers: authed }))!;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  test("every refusal cause produces the identical response (§8.1)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    // A stranger's signature — pinned by nobody in this store — so identity never admits either.
    const strangerSig = signed("stranger", "GET", CREW_HELLO_PATH, "", T0);
    const cases: Array<[string, HeadersInit]> = [
      ["no secret", { "x-crew-protocol": "2", ...strangerSig }],
      ["wrong secret", { authorization: "Bearer nope", "x-crew-protocol": "2", ...strangerSig }],
      ["no version", { authorization: `Bearer ${CREW.secret}`, ...strangerSig }],
      ["wrong version", { ...authed, "x-crew-protocol": "9", ...strangerSig }],
    ];
    const unpinned = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const refusals: string[] = [];
    for (const [, headers] of cases) {
      const res = (await call(unpinned, CREW_HELLO_PATH, { headers }))!;
      refusals.push(JSON.stringify({ status: res.status, body: await res.text(), headers: headerList(res) }));
    }
    expect(new Set(refusals).size).toBe(1);
    expect(JSON.parse(refusals[0]!).body).toBe('{"error":"unauthorized"}');
    // Not even a wrong VERSION leaks a 409 to an unpinned caller.
    expect(refusals[0]).not.toContain("protocol_mismatch");
  });

  test("an admitted caller on the wrong version DOES get the legible 409 (§7)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, "x-crew-protocol": "3", ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "crew protocol mismatch",
      code: "protocol_mismatch",
      expected: 2,
      received: 3,
    });
  });

  test("an unimplemented crew route is a 404 only for an admitted caller, else the same 401", async () => {
    // `/crew/v1/snapshot` is not signable — it travels lead → peer over the pinned handshake — so an
    // admitted caller here is this collie's own PINNED LEAD, not a peer of its own.
    const h = harness(peerStore());
    const admitted = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    expect((await call(admitted, "/crew/v1/snapshot", { headers: authed }))!.status).toBe(404);
    const stranger = createCrewRouter({ store: h.store, audit: h.audit });
    expect((await call(stranger, "/crew/v1/snapshot", { headers: authed }))!.status).toBe(401);
  });

  test("a refusal is audited locally with its real cause", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    await call(handler, CREW_HELLO_PATH, { headers: authed });
    await Bun.sleep(5);
    expect(h.lines.map((l) => [l.action, l.detail?.factor])).toEqual([
      ["crew.refused", "certificate"],
    ]);
  });
});

/** A minimal but shape-correct snapshot body — this peer's own view, never a merged one (§9.2). */
function ownSnapshot(over: Partial<SnapshotResponse> = {}): SnapshotResponse {
  return {
    bridge: "connected",
    agents: [],
    shellPanes: [],
    workspaces: [],
    tabs: [],
    sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }],
    ts: T0,
    ...over,
  };
}

describe("GET /crew/v1/snapshot — the one merged route, §9.2", () => {
  // `snapshot` is not signable — it travels lead → peer over the pinned handshake (the lead dials
  // each peer to merge its view). So the admitted caller here is this collie's own PINNED LEAD.

  test("an admitted caller gets the peer's own snapshot body verbatim, with the crew headers", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const source: SnapshotSource = () => body;
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, snapshot: source });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(body);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(res.headers.get("x-crew-member")).toBe("laptop");
  });

  test("?session= is passed through to the injected source", async () => {
    const h = harness(peerStore());
    const calls: Array<string | undefined> = [];
    const source: SnapshotSource = (view) => {
      calls.push(view.session);
      return ownSnapshot();
    };
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, snapshot: source });
    await call(handler, `${CREW_SNAPSHOT_PATH}?session=collie-demo`, { headers: authed });
    expect(calls).toEqual(["collie-demo"]);
  });

  // M22/06: the peer surface can answer a WIDENED snapshot. It used to hard-code the narrow view, so
  // no lead could ask for a member's second session at all.
  test("?sessions=all reaches the injected source, and absent means today's narrow answer", async () => {
    const h = harness(peerStore());
    const views: SnapshotView[] = [];
    const source: SnapshotSource = (view) => {
      views.push(view);
      return ownSnapshot();
    };
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, snapshot: source });
    await call(handler, `${CREW_SNAPSHOT_PATH}?sessions=all`, { headers: authed });
    await call(handler, `${CREW_SNAPSHOT_PATH}?session=work&sessions=all`, { headers: authed });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: authed });
    // A typo is "no", not some third behaviour.
    await call(handler, `${CREW_SNAPSHOT_PATH}?sessions=ALL`, { headers: authed });
    expect(views).toEqual([
      { session: undefined, widen: true },
      { session: "work", widen: true },
      { session: undefined, widen: false },
      { session: undefined, widen: false },
    ]);
  });

  test("an unknown session (source returns undefined) is the peer's OWN 404, not the lead's", async () => {
    const h = harness(peerStore());
    const source: SnapshotSource = () => undefined;
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, snapshot: source });
    const res = (await call(handler, `${CREW_SNAPSHOT_PATH}?session=nope`, { headers: authed }))!;
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "unknown session" });
  });

  test("a router built WITHOUT a snapshot dep 404s exactly like any unimplemented route", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
  });

  test("an UNADMITTED caller gets the standard 401 and the snapshot source is NEVER invoked", async () => {
    const h = harness(peerStore());
    let calls = 0;
    const source: SnapshotSource = () => {
      calls += 1;
      return ownSnapshot();
    };
    // transportPinned not set => the unwired default admits nobody, same as the hello tests.
    const handler = createCrewRouter({ store: h.store, audit: h.audit, snapshot: source });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.status).toBe(401);
    expect(calls).toBe(0);
  });

  // ── §19 — THE MEMBER'S OWN UPDATE PREFLIGHT ────────────────────────────────
  // A peer answers the update question for ITSELF, over the link its lead already polls. It is a
  // report and never an order: it names no code, no route and no version anybody should install.
  test("updatePreflight rides BESIDE the body, and the protocol stays 2", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      updatePreflight: async () => ({
        verdict: "red",
        asOf: 1_757_000_000_000,
        checks: [{ id: "tree", verdict: "red", reason: "working tree has tracked changes" }],
      }),
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({
      ...body,
      updatePreflight: {
        verdict: "red",
        asOf: 1_757_000_000_000,
        checks: [{ id: "tree", verdict: "red", reason: "working tree has tracked changes" }],
      },
    });
    // The browser's own snapshot is untouched: a crew-only fact never leaks into it.
    expect(body).toEqual(ownSnapshot());
  });

  test("updatePreflight is OMITTED when this collie has none — absent, never a fabricated green", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    // Both shapes of "nothing to say": a build that was wired none, and one whose check has not run.
    for (const updatePreflight of [undefined, async () => null]) {
      const handler = createCrewRouter({
        store: h.store,
        audit: h.audit,
        transportPinned: true,
        snapshot: () => body,
        updatePreflight,
      });
      const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
      expect(await res.json()).toEqual(body);
    }
  });

  test("X-Crew-Preflight: fresh is passed on as a request; anything else is an absent header", async () => {
    const h = harness(peerStore());
    const asked: boolean[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      updatePreflight: async (fresh) => {
        asked.push(fresh);
        return null;
      },
    });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "x-crew-preflight": "fresh" } });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "x-crew-preflight": " FRESH " } });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "x-crew-preflight": "please" } });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: authed });
    expect(asked).toEqual([true, true, false, false]);
  });

  test("a member with more checks than the cap is truncated, and the truncation is stated", async () => {
    const h = harness(peerStore());
    const checks = Array.from({ length: 40 }, (_, i) => ({
      id: `c${i}`,
      verdict: "green" as const,
      reason: `check ${i} passed`,
    }));
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      // The wiring caps what it emits (`peerPreflightWire`); this asserts the router carries that
      // capped list rather than re-expanding it, and that the drop is SAID rather than silent.
      updatePreflight: async () => peerPreflightWire({ schema: 1, verdict: "green", checks }, 1_757_000_000_000),
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    // SAFETY: the handler above serialised `peerPreflightWire`'s own output beside the body, so the
    // response is that object; every field read below is asserted against it in the same breath.
    const carried = ((await res.json()) as { updatePreflight: { checks: { id: string; reason: string }[] } })
      .updatePreflight.checks;
    expect(carried).toHaveLength(CREW_PREFLIGHT_MAX_CHECKS);
    expect(carried.at(-1)!.id).toBe(CREW_PREFLIGHT_TRUNCATED_ID);
    expect(carried.at(-1)!.reason).toContain("not carried over the crew link");
  });

  // ── §20 — THE FOLLOW HEADERS, AND THE MEMBER'S OWN RUN (M16/04) ────────────
  // Two REQUEST headers in, one optional field out. Nothing here is a route, a verb or an order:
  // a build that reads neither header is a correct peer, and the protocol integer does not move.

  test("a peer reads both follow headers and hands them to its own decision, unchanged", async () => {
    const h = harness(peerStore());
    const seen: { leadRelease: string | null; turn: string | null; leadLine?: string | null }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      onFollow: (a) => seen.push(a),
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, {
      headers: { ...authed, "x-crew-lead-release": "1.5.0", "x-crew-update-turn": "laptop;r-7" },
    }))!;
    // The snapshot is answered exactly as before — the follow is a notification, never a branch.
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual(ownSnapshot());
    expect(seen).toEqual([{ leadRelease: "1.5.0", turn: "laptop;r-7", leadLine: null }]);
  });

  test("the lead's release line rides beside the release, verbatim (M60 spec 01)", async () => {
    const h = harness(peerStore());
    const seen: { leadRelease: string | null; turn: string | null; leadLine?: string | null }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      onFollow: (a) => seen.push(a),
    });
    await call(handler, CREW_SNAPSHOT_PATH, {
      headers: {
        ...authed,
        "x-crew-lead-release": "1.23.0-edge.1",
        "x-crew-lead-line": "stable;rollback",
        "x-crew-update-turn": "laptop;r-8",
      },
    });
    expect(seen).toEqual([{ leadRelease: "1.23.0-edge.1", turn: "laptop;r-8", leadLine: "stable;rollback" }]);
  });

  test("a turn for somebody else reaches the peer verbatim, and its own guards refuse it", async () => {
    const h = harness(peerStore());
    const seen: { leadRelease: string | null; turn: string | null; leadLine?: string | null }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      onFollow: (a) => seen.push(a),
    });
    await call(handler, CREW_SNAPSHOT_PATH, {
      headers: { ...authed, "x-crew-lead-release": "1.5.0", "x-crew-update-turn": "basement;r-7" },
    });
    // The ROUTER does not decide whose turn it is — it carries the value, and `follow.ts` refuses a
    // turn that does not name this member. Deciding it here would be a second answer to one question.
    expect(seen).toEqual([{ leadRelease: "1.5.0", turn: "basement;r-7", leadLine: null }]);
  });

  test("an older peer ignores the follow headers: absent, blank and unwired all read the same", async () => {
    const h = harness(peerStore());
    const seen: { leadRelease: string | null; turn: string | null; leadLine?: string | null }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      onFollow: (a) => seen.push(a),
    });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: authed });
    await call(handler, CREW_SNAPSHOT_PATH, {
      headers: { ...authed, "x-crew-lead-release": "  ", "x-crew-update-turn": "" },
    });
    expect(seen).toEqual([
      { leadRelease: null, turn: null, leadLine: null },
      { leadRelease: null, turn: null, leadLine: null },
    ]);

    // And a build wired with no follower at all answers the identical body: it ignores both headers,
    // which is a correct peer.
    const older = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
    });
    const res = (await call(older, CREW_SNAPSHOT_PATH, {
      headers: { ...authed, "x-crew-lead-release": "1.5.0", "x-crew-update-turn": "laptop;r-7" },
    }))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual(ownSnapshot());
  });

  test("updateRun rides beside the body, and is OMITTED when there is nothing to report", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const report = {
      state: "restarting" as const,
      to: "v1.5.0",
      runId: "r-7",
      reason: null,
      updatedAt: 1_757_000_000_000,
    };
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      updateRun: () => report,
    });
    expect(await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json()).toEqual({
      ...body,
      updateRun: report,
    });
    // The browser's own snapshot is untouched: a crew-only fact never leaks into it.
    expect(body).toEqual(ownSnapshot());

    const silent = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      updateRun: () => null,
    });
    expect(await (await call(silent, CREW_SNAPSHOT_PATH, { headers: authed }))!.json()).toEqual(body);
  });

  // ── §5/§19 — THE MEMBER'S OWN RUNNING VERSION, IN THAT SAME SEAT ───────────
  // The lead's poll dials `snapshot` and never `hello`, so this is the only field that keeps the
  // lead's version ledger current on a crew whose members answer every sweep.
  test("version rides beside the body on every snapshot answer, and the protocol stays 2", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      version: "1.4.1",
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ ...body, version: "1.4.1" });
    // The browser's own snapshot is untouched: a crew-only fact never leaks into it.
    expect(body).toEqual(ownSnapshot());
  });

  test("version is OMITTED when the bridge was wired none — absent, never an empty string", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
    });
    const answered: unknown = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
    expect(answered).toEqual(body);
    // SAFETY: `toEqual(body)` above has already established that this is the object body, and
    // `body` is an object literal — so the value is a non-null object by the line before.
    expect(Object.hasOwn(answered as object, "version")).toBe(false);
  });

  // ── ADR 0084 — THE MEMBER'S OWN LOAD, IN THAT SAME SEAT ─────────────────────
  test("machineStats rides beside the body, from the sample already held, and the protocol stays 2", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const sample = { cpu: 0.25, cores: 8, memUsed: 4e9, memTotal: 16e9, load1: 1.5, rxBps: 1200, txBps: 300 };
    let held: typeof sample | null = sample;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      machineStats: () => held,
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ ...body, machineStats: sample });
    // The browser's own snapshot is untouched: a crew-only fact never leaks into it.
    expect(body).toEqual(ownSnapshot());

    // Before the sampler's second reading there is nothing to say, and nothing is said.
    held = null;
    const answered: unknown = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
    expect(answered).toEqual(body);
    // SAFETY: `toEqual(body)` above has already established that this is the object body.
    expect(Object.hasOwn(answered as object, "machineStats")).toBe(false);
  });

  // ── M76 spec 04: THE MEMBER'S MUX NAME AND PANE COUNT, IN THAT SAME SEAT ────
  test("mux and panes ride beside the body, and a member that cannot count sends no panes, never 0", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    let counted: number | null = 3;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      mux: () => ({ name: "herdr", capabilities: muxCaps({}), unsupportedKeys: [], notes: {} }),
      panes: () => counted,
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(await res.json()).toEqual({ ...body, mux: "herdr", panes: 3 });
    // The browser's own snapshot is untouched.
    expect(body).toEqual(ownSnapshot());

    // A bridge still starting has no count: the key is absent, and zero is a different statement.
    counted = null;
    const starting: unknown = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
    expect(starting).toEqual({ ...body, mux: "herdr" });
    // SAFETY: `toEqual` above has already established that this is an object.
    expect(Object.hasOwn(starting as object, "panes")).toBe(false);

    // A real zero is reported as zero.
    counted = 0;
    const idle: unknown = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
    expect(idle).toEqual({ ...body, mux: "herdr", panes: 0 });
  });

  test("host rides beside the body when the machine has a name, and is absent otherwise (M77 spec 01)", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    let named: string | null = " workshop ";
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      host: () => named,
    });
    expect(await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json()).toEqual({ ...body, host: "workshop" });
    for (const unusable of [null, "", "   "]) {
      named = unusable;
      const answer: unknown = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
      expect(answer).toEqual(body);
      // SAFETY: `toEqual` above has already established that this is an object.
      expect(Object.hasOwn(answer as object, "host")).toBe(false);
    }
  });

  test("an UNADMITTED caller never reaches the follow headers either", async () => {
    const h = harness(peerStore());
    let seen = 0;
    // transportPinned not set => the unwired default admits nobody.
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      snapshot: () => ownSnapshot(),
      onFollow: () => {
        seen += 1;
      },
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, {
      headers: { ...authed, "x-crew-lead-release": "1.5.0", "x-crew-update-turn": "laptop;r-7" },
    }))!;
    expect(res.status).toBe(401);
    expect(seen).toBe(0);
  });

  test("an UNADMITTED caller never reaches the preflight, fresh header or not", async () => {
    const h = harness(peerStore());
    let calls = 0;
    // transportPinned not set => the unwired default admits nobody.
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      snapshot: () => ownSnapshot(),
      updatePreflight: async () => {
        calls += 1;
        return null;
      },
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "x-crew-preflight": "fresh" } }))!;
    expect(res.status).toBe(401);
    expect(calls).toBe(0);
  });

  test("a non-GET method on the path falls through to the ordinary 404, not 405", async () => {
    const h = harness(peerStore());
    const source: SnapshotSource = () => ownSnapshot();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, snapshot: source });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { method: "POST", headers: authed }))!;
    expect(res.status).toBe(404);
    expect(res.status).not.toBe(405);
  });
});

describe("POST /crew/v1/enroll — admitted by the TOKEN, not by the two factors", () => {
  function invited() {
    const minted = mintInvite(leadStore({ peers: [] }), { now: T0, label: "laptop", random: counterRandom("r") });
    const h = harness(minted.next);
    return { ...h, token: minted.result.token };
  }

  /** The §8.2 enroll body a joiner posts. Every field optional: several tests below post a wrong or
   *  missing one on purpose, and refusing that is what they check. */
  interface EnrollBody {
    protocol?: number;
    fingerprint?: string;
    certPem?: string;
    address?: string;
    label?: string;
    token?: string;
  }

  const body = (over: EnrollBody = {}): EnrollBody => ({
    protocol: 2,
    fingerprint: fp("laptop"),
    certPem: material("laptop").certPem,
    address: "laptop.ts.net:8787",
    label: "laptop",
    ...over,
  });

  test("a valid token enrolls, pins the peer, and returns §8.2's whole transfer", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token })),
    }))!;
    expect(res.status).toBe(200);
    // SAFETY: a 200 on the enroll route is defined by §8.2 to carry the whole transfer — the router
    // has no other 200 body for this path, and the assertions below check every field of it.
    const payload = (await res.json()) as EnrollResponse;
    expect(payload.memberId).toBe("laptop");
    expect(payload.leadMemberId).toBe("desk");
    expect(payload.leadFingerprint).toBe(fp("desk"));
    expect(payload.crewSecret).toBeString();
    // The peer is now pinned on the lead's roster, and the invite is gone.
    expect(h.data().peers.map((p) => [p.memberId, p.fingerprint])).toEqual([["laptop", fp("laptop")]]);
    expect(h.data().invites).toEqual([]);
  });

  test("a name the lead already uses is refused with 422 and a reason; the invite is spent, nothing is pinned", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1, hostname: () => "lodge.lan" });
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token, label: "Lodge" })),
    }))!;
    expect(res.status).toBe(422);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({
      error: 'the name "Lodge" is already taken by the lead. Pass --label <another name>.',
      code: "label_taken",
      label: "Lodge",
      takenBy: "lead",
    });
    expect(h.data().peers).toEqual([]);
    expect(h.data().invites).toEqual([]);
  });

  test("the token is single-use — the same request twice is refused the second time", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    const send = () =>
      call(handler, CREW_ENROLL_PATH, {
        method: "POST",
        headers: { "x-crew-protocol": "2" },
        body: JSON.stringify(body({ token: h.token })),
      });
    expect((await send())!.status).toBe(200);
    expect((await send())!.status).toBe(401);
  });

  test("THE TOKEN IS SPENT EVEN WHEN THE EXCHANGE FAILS AFTERWARDS", async () => {
    // A stolen token must not be retriable against a second failure mode until one sticks.
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    const bad = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "x-crew-protocol": "77" },
      body: JSON.stringify(body({ token: h.token })),
    }))!;
    expect(bad.status).toBe(409);
    expect(h.data().invites).toEqual([]);
    // …and the good request that follows now has nothing to spend.
    const after = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token })),
    }))!;
    expect(after.status).toBe(401);
    expect(h.data().peers).toEqual([]);
  });

  test("a wrong token, a malformed body and a GET are all the same 401", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    const refusals: string[] = [];
    for (const init of [
      { method: "POST", body: JSON.stringify(body({ token: "wrong" })) },
      { method: "POST", body: "{not json" },
      { method: "POST", body: JSON.stringify({ token: h.token }) },
      { method: "GET" },
    ] satisfies RequestInit[]) {
      const res = (await call(handler, CREW_ENROLL_PATH, { ...init, headers: { "x-crew-protocol": "2" } }))!;
      refusals.push(JSON.stringify({ status: res.status, body: await res.text(), headers: headerList(res) }));
    }
    expect(new Set(refusals).size).toBe(1);
    expect(JSON.parse(refusals[0]!).body).toBe('{"error":"unauthorized"}');
  });

  test("an expired token is refused", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 11 * 60 * 1000 });
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token })),
    }))!;
    expect(res.status).toBe(401);
  });

  // The two "TLS fingerprint (dis)agrees with the payload's claim" cases that used to live here are
  // gone: the production `enroll()` handler never consults `deps.transportPinned` or a signature at
  // all. "THE CERTIFICATE ARRIVES IN THE PAYLOAD, AND THAT IS THE WHOLE TRUST STORY HERE (§8.2)" —
  // `router.ts`'s own comment on `enroll()` — because the lead's front door terminates TLS, so no
  // client certificate can ever reach this process on this route. What the old tests exercised (a
  // transport-level identity check gating enrollment) is not merely unwired now, it is asserted in
  // the shipping code to not exist on this path.

  test("F4: a junk enroll rewrites NOTHING — no store write, no audit line, unbounded and free to us", async () => {
    // The endpoint is unauthenticated by design, so a no-op spend that still persisted turned every
    // garbage POST into a re-serialize of the file holding the private key and the crew secret.
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    // Load the store once up front so the baseline is "loaded, not written".
    await h.store.load();
    const before = h.contents();
    for (const payload of [{}, body({ token: "bogus" }), { token: "bogus" }, "not-a-json-object"]) {
      const res = (await call(handler, CREW_ENROLL_PATH, {
        method: "POST",
        headers: { "x-crew-protocol": "2" },
        body: JSON.stringify(payload),
      }))!;
      expect(res.status).toBe(401);
    }
    await Bun.sleep(5);
    expect(h.writes()).toBe(0);
    expect(h.contents()).toBe(before);
    // No spend was recorded. The `crew.refused` lines `refuse()` writes are a separate, deliberate
    // record of the refusal itself (see "a refusal is audited locally with its real cause") — what
    // F4 was about is the store write and the spend line that used to accompany it.
    expect(h.lines.map((l) => l.action)).not.toContain("crew.invite.spend");
    // The live invite is untouched: refusing junk must not sweep what has not expired.
    expect(h.data().invites).toHaveLength(1);
  });

  test("F4: the refusal is byte-identical whether the no-op wrote or the sweep did", async () => {
    // Case C (nothing matched, nothing expired → no write) and case B (nothing matched, but an
    // expired invite was swept → a write DID happen) must be indistinguishable from outside, or the
    // fix has traded a write-amplification for an oracle on "is there an expired invite in there".
    const refusals: string[] = [];
    let sweepWrites = 0;
    for (const [at, expectWrite] of [
      [T0 + 1, false],
      [T0 + 11 * 60 * 1000, true],
    ] as const) {
      const h = invited();
      const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => at });
      const res = (await call(handler, CREW_ENROLL_PATH, {
        method: "POST",
        headers: { "x-crew-protocol": "2" },
        body: JSON.stringify(body({ token: "bogus" })),
      }))!;
      refusals.push(JSON.stringify({ status: res.status, body: await res.text(), headers: headerList(res) }));
      expect(h.writes() > 0).toBe(expectWrite);
      sweepWrites += h.writes();
    }
    // The two branches really were different underneath…
    expect(sweepWrites).toBe(1);
    // …and identical on the wire.
    expect(new Set(refusals).size).toBe(1);
    expect(JSON.parse(refusals[0]!).body).toBe('{"error":"unauthorized"}');
  });

  test("F4: a REAL invite still enrolls after the no-op path stopped writing", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    for (const junk of [{}, body({ token: "bogus" })]) {
      await call(handler, CREW_ENROLL_PATH, {
        method: "POST",
        headers: { "x-crew-protocol": "2" },
        body: JSON.stringify(junk),
      });
    }
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token })),
    }))!;
    expect(res.status).toBe(200);
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["laptop"]);
    expect(h.data().invites).toEqual([]);
  });

  test("enrollment never leaks the token into the audit log", async () => {
    const h = invited();
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
    await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "x-crew-protocol": "2" },
      body: JSON.stringify(body({ token: h.token })),
    });
    await Bun.sleep(5);
    expect(h.lines.map((l) => l.action)).toEqual(["crew.invite.spend", "crew.enroll"]);
    expect(JSON.stringify(h.lines)).not.toContain(h.token);
  });
});

describe("browser credentials admit nothing here", () => {
  test("a same-origin browser request with a device header is still refused", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: {
        origin: "https://peer.example",
        host: "peer.example",
        "x-tailnet-device": "phone",
        "tailscale-user-login": "operator@example.com",
      },
    }))!;
    expect(res.status).toBe(401);
  });
});

// ── §5: the pane/tab/workspace half of the peer surface ──────────────────────
//
// The rule is 1:1 dispatch INTO THE SAME HANDLERS, so what these tests pin is the wiring, not a
// second implementation: which paths reach the injected dispatch, what URL it is handed, what it is
// told about who asked, and what happens to its answer on the way out. What the handlers then DO is
// bridge/server.ts's business and is asserted there.

describe("dispatched routes — the peer runs its own routes for an admitted lead (§5)", () => {
  const nas = member({ memberId: "nas" });

  /** A dispatch that records what it was handed and answers with whatever the test wants. */
  function dispatcher(answer: () => Response) {
    const seen: { path: string; search: string; from: string; method: string }[] = [];
    return {
      seen,
      dispatch: async (req: Request, url: URL, from: string) => {
        seen.push({ path: url.pathname, search: url.search, from, method: req.method });
        return answer();
      },
    };
  }

  // §5 dispatch is not signable — it travels lead → peer over the pinned handshake — so this
  // router models a PEER ("laptop") answering its own admitted LEAD ("desk"), not a lead answering
  // one of its own peers.
  function peerRouter(d?: ReturnType<typeof dispatcher>) {
    const h = harness(peerStore());
    return {
      h,
      handler: createCrewRouter(
        // A router built with NO `dispatch` is a different thing from one built with `undefined` —
        // the unwired default is what several tests below exercise — so the key is added, not spread.
        d === undefined
          ? { store: h.store, audit: h.audit, transportPinned: true }
          : { store: h.store, audit: h.audit, transportPinned: true, dispatch: d.dispatch },
      ),
    };
  }

  test("every §5 route reaches the dispatch as its own /api path, verbatim", async () => {
    const d = dispatcher(() => new Response(`{"ok":true}`, { status: 200 }));
    const { handler } = peerRouter(d);
    const routes: Array<[string, string]> = [
      ["pane/w1:p1", "GET"],
      ["pane/w1:p1/history", "GET"],
      ["pane/w1:p1/reply", "POST"],
      ["pane/w1:p1/keys", "POST"],
      ["pane/w1:p1/upload", "POST"],
      ["pane/w1:p1/close", "POST"],
      ["pane/w1:p1/rename", "POST"],
      ["tab", "POST"],
      ["tab/w1:t1/rename", "POST"],
      ["tab/w1:t1/close", "POST"],
      ["workspace", "POST"],
      // The new-space folder list (#289): the peer's own `folders.json`, read and starred there.
      ["folders", "GET"],
      ["folders/star", "POST"],
      // A worktree's plan and create (ADR 0126 point 6): git runs on the member, in its own handlers.
      ["worktree/plan", "GET"],
      ["worktree", "POST"],
    ];
    for (const [route, method] of routes) {
      // A GET with a `body` key at all is a TypeError from `new Request`, so the key is added only
      // for the POSTs rather than spread in as an empty object.
      const init: RequestInit = { method, headers: authed };
      if (method === "POST") init.body = "{}";
      const res = (await call(handler, `${CREW_PREFIX}${route}`, init))!;
      expect(res.status).toBe(200);
    }
    expect(d.seen.map((s) => s.path)).toEqual(routes.map(([r]) => `/api/${r}`));
    // Who forwarded it — the member the two factors proved, never a header the caller chose.
    expect(new Set(d.seen.map((s) => s.from))).toEqual(new Set(["desk"]));
  });

  test("`?session=` rides through untouched — the PEER's registry resolves it (§5)", async () => {
    const d = dispatcher(() => new Response("{}"));
    const { handler } = peerRouter(d);
    await call(handler, `${CREW_PREFIX}pane/w1:p1?session=work&lines=80`, { headers: authed });
    expect(d.seen[0]!.search).toBe("?session=work&lines=80");
  });

  test("a crew request may NOT name a host — a peer has no peers (§4)", async () => {
    const d = dispatcher(() => new Response("{}"));
    const { handler } = peerRouter(d);
    const res = (await call(handler, `${CREW_PREFIX}pane/w1:p1?host=desk`, { headers: authed }))!;
    expect(res.status).toBe(400);
    // Refused before dispatch: there is no first hop of a chain this protocol does not have.
    expect(d.seen).toEqual([]);
  });

  test("the routes §5 excludes are not reachable across a link, even though they exist locally", async () => {
    const d = dispatcher(() => new Response("{}"));
    const { handler } = peerRouter(d);
    // The three `cache-watch` paths join the list for the same reason the other two notification
    // routes are on it: the preference lives on the collie holding the push subscription, and a
    // forwarded one would be stored on a peer that can never send (ADR 0042, §5).
    for (const route of [
      "subscribe",
      "notifications/snooze",
      "notifications/prefs",
      "notifications/cache-watch",
      "notifications/cache-watch/list",
      "notifications/cache-watch/forget",
      // Clear all: opening every pane of the collie the phone talks to, never a member's.
      "notifications/clear",
      "update/check",
      "config",
      // The Machines routes (ADR 0084): the lead keeps every machine's history and rules itself, so
      // none of the three is a route a peer serves on a lead's behalf.
      "machines",
      "machines/laptop/history",
      "machines/laptop/alerts",
    ]) {
      expect((await call(handler, `${CREW_PREFIX}${route}`, { method: "POST", headers: authed }))!.status).toBe(404);
    }
    expect(d.seen).toEqual([]);
  });

  test("the accounts list is dispatched for a GET alone; the add, the remove and any other method are not (M101 spec 06)", async () => {
    const d = dispatcher(() => new Response("{}"));
    const { handler } = peerRouter(d);
    const res = (await call(handler, `${CREW_PREFIX}accounts?session=work`, { headers: authed }))!;
    expect(res.status).toBe(200);
    expect(d.seen).toEqual([{ path: "/api/accounts", search: "?session=work", from: "desk", method: "GET" }]);
    for (const [route, method] of [["accounts", "POST"], ["accounts", "DELETE"], ["accounts/remove", "POST"], ["accounts/remove", "GET"], ["accounts/x", "GET"]] as const) {
      const init: RequestInit = { method, headers: authed };
      if (method !== "GET") init.body = "{}";
      expect([route, method, (await call(handler, `${CREW_PREFIX}${route}`, init))!.status]).toEqual([route, method, 404]);
    }
    expect(d.seen).toHaveLength(1);
  });

  test("an unadmitted caller never reaches the dispatch — routing happens after both factors", async () => {
    const d = dispatcher(() => new Response("{}"));
    const h = harness(leadStore({ peers: [nas] }));
    const stranger = createCrewRouter({ store: h.store, audit: h.audit, dispatch: d.dispatch });
    const res = (await call(stranger, `${CREW_PREFIX}pane/w1:p1/reply`, { method: "POST", headers: authed }))!;
    expect(res.status).toBe(401);
    expect(d.seen).toEqual([]);
  });

  test("the answer keeps its own status and body, and gains the crew headers §6 requires", async () => {
    const d = dispatcher(() => new Response(`{"ok":false,"error":"no such pane"}`, { status: 404 }));
    const { handler } = peerRouter(d);
    const res = (await call(handler, `${CREW_PREFIX}pane/nope`, { headers: authed }))!;
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "no such pane" });
    // Not cosmetic: the lead checks the version BEFORE it reads a byte (§7), so an unstamped
    // response from a perfectly healthy peer would read as a version skew.
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(res.headers.get("x-crew-member")).toBe("laptop");
  });

  test("a 304 survives the peer surface with its ETag and no body (§9.1)", async () => {
    const d = dispatcher(() => new Response(null, { status: 304, headers: { etag: '"peer-etag"' } }));
    const { handler } = peerRouter(d);
    const res = (await call(handler, `${CREW_PREFIX}pane/w1:p1`, {
      headers: { ...authed, "if-none-match": '"peer-etag"' },
    }))!;
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"peer-etag"');
    expect(res.body).toBeNull();
  });

  test("a build with no dispatch wired 404s the whole half of the table", async () => {
    const { handler } = peerRouter();
    expect((await call(handler, `${CREW_PREFIX}pane/w1:p1`, { headers: authed }))!.status).toBe(404);
  });
});

// ── The membership routes (M4/07) ────────────────────────────────────────────
// The receiving halves of `collie crew rotate`, `collie promote` and `collie leave`. Each one is
// behind the same two factors as everything else on the prefix, and each has a role check on top —
// because "an admitted member" and "the member allowed to do THIS" are different questions.

/** A plain (unsigned) JSON POST. Generic in the body for the same reason `signedPost` is. */
/** A refusal body on the prefix: §8.x answers every "no" with a machine-readable `code`. */
interface CrewRefusal {
  code: string;
}

const post = <TBody,>(body: TBody): RequestInit => ({
  method: "POST",
  headers: { ...authed, "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("POST /crew/v1/secret — the peer side of rotation (§8.4)", () => {
  // `secret` is not signable — it travels lead → peer over the pinned handshake — so `asLead` admits
  // via `transportPinned`, which resolves to exactly this collie's own pinned lead ("desk").
  const asLead = (h: ReturnType<typeof harness>) =>
    createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });

  test("this collie's own lead hands it the new secret and generation", async () => {
    const h = harness(peerStore());
    const res = (await call(asLead(h), CREW_SECRET_PATH, post({ secret: "new-secret-value-xxxxxxxxxxxx", generation: 2 })))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generation: 2, applied: true });
    expect(h.data().crew!.secret).toBe("new-secret-value-xxxxxxxxxxxx");
    expect(h.data().crew!.secretGeneration).toBe(2);
  });

  test("a redelivery answers 200 and applies nothing — the lead's question is still answered", async () => {
    const h = harness(peerStore());
    const res = (await call(asLead(h), CREW_SECRET_PATH, post({ secret: "whatever-value-yyyyyyyyyyyy", generation: 1 })))!;
    expect(await res.json()).toEqual({ generation: 1, applied: false });
    expect(h.data().crew!.secret).toBe(CREW.secret);
  });

  test("a collie that IS the lead has no lead of its own to admit here — this route is peer-only", async () => {
    // `secret` is not signable, and `transportPinned` only ever resolves to `data.lead` (§8.6's
    // comment: a peer's listener pins exactly one certificate, its lead's). A LEAD's own store has no
    // `lead` of its own, so nobody — not even one of its own peers, "nas" — can be admitted here at
    // all: the role check `secret()` still carries (`data.lead.memberId !== from.memberId`) is
    // unreachable from an admitted caller now that the transport enforces it one layer up. This
    // replaces the old "an admitted-but-wrong-member is refused" case, which the new admission model
    // no longer lets a test construct: nothing can present as an identified caller here except a
    // collie's own pinned lead.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_SECRET_PATH, post({ secret: "hostile-value-zzzzzzzzzzzzz", generation: 99 })))!;
    expect(res.status).toBe(401);
    expect(h.data().crew!.secret).toBe(CREW.secret);
    expect(h.lines.map((l) => l.action)).toContain("crew.refused");
  });

  test("an unadmitted caller cannot reach it at all", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    const res = (await call(handler, CREW_SECRET_PATH, post({ secret: "x".repeat(20), generation: 2 })))!;
    expect(res.status).toBe(401);
    expect(h.data().crew!.secret).toBe(CREW.secret);
  });

  test("a body missing either field is a 400, not a half-applied rotation", async () => {
    const h = harness(peerStore());
    for (const body of [{ generation: 2 }, { secret: "x".repeat(20) }, { secret: "", generation: 2 }]) {
      const res = (await call(asLead(h), CREW_SECRET_PATH, post(body)))!;
      expect(res.status).toBe(400);
    }
    expect(h.data().crew!.secretGeneration).toBe(1);
  });
});

describe("POST /crew/v1/lead — the promotion handover (§14)", () => {
  const claim = { memberId: "nas", fingerprint: fp("nas"), certPem: material("nas").certPem, address: "nas.example:8787" };

  /** A lead's store with the operator's consent for `memberId` armed on it (§14.1). */
  const approving = (memberId: string, over: Partial<TrustStoreData> = {}): TrustStoreData =>
    leadStore({
      peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })],
      pendingHandover: { memberId, createdAt: T0, expiresAt: T0 + HANDOVER_TTL_MS },
      ...over,
    });

  test("the old lead demotes itself and answers with its roster", async () => {
    // A NEW lead ("nas") claiming the crown travels peer → lead — the old lead ("desk") cannot pin a
    // client certificate, so "nas" proves itself with a §8.6 signature instead. And a signature is
    // not consent (§14): the operator armed an approval on this machine first.
    const h = harness(approving("nas"));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_LEAD_PATH, signedPost("nas", CREW_LEAD_PATH, { lead: claim }, T0)))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      demoted: "desk",
      roster: [{ memberId: "laptop", fingerprint: fp("laptop"), certPem: material("laptop").certPem, address: "laptop.example:8787" }],
    });
    expect(h.data().lead).toMatchObject({ memberId: "nas", role: "lead" });
    expect(h.data().peers).toEqual([]);
    // A role change, not a re-enrollment: the crew identity and secret are untouched.
    expect(h.data().crew).toEqual(CREW);
    // The consent was spent in the same write as the role flip — one approval cannot demote twice.
    expect(h.data().pendingHandover).toBeNull();
  });

  test("an UNAPPROVED claim is refused 403, and the store is not written at all", async () => {
    // The F2 case, closed: a §8.6-signed self-claim from an enrolled member, with no operator at the
    // keyboard of the machine being taken from.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    // One write happens before the handler runs, and only one: §8.6's replay floor for this signed
    // membership call. Gate 1 must not compound it — a refusal adds no second write.
    const before = h.writes();
    const res = (await call(handler, CREW_LEAD_PATH, signedPost("nas", CREW_LEAD_PATH, { lead: claim }, T0)))!;
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error:
        'this lead has not approved "nas" to take over — run `collie crew approve-promote nas` here, then ' +
        "re-run `collie promote` on that machine within 10 minutes",
      code: "handover_not_approved",
    });
    expect(h.writes()).toBe(before + 1);
    // Nothing moved: still the lead, still holding its roster.
    expect(h.data().lead).toBeNull();
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas", "laptop"]);
    expect(h.lines.map((l) => l.action)).toContain("crew.lead.refused");
  });

  test("the refusal is BYTE-IDENTICAL whether nobody or somebody else is approved", async () => {
    // The claimant is never told who *is* approved — that is the operator's business on the lead.
    const bodies: string[] = [];
    for (const store of [
      leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }),
      approving("laptop"),
      // …and an approval for the right member that has aged out of its window.
      approving("nas", { pendingHandover: { memberId: "nas", createdAt: T0 - HANDOVER_TTL_MS, expiresAt: T0 } }),
    ]) {
      const h = harness(store);
      const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
      const res = (await call(handler, CREW_LEAD_PATH, signedPost("nas", CREW_LEAD_PATH, { lead: claim }, T0)))!;
      expect(res.status).toBe(403);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
  });

  test("consent names the certificate: an approved member claiming under another key is refused", async () => {
    // "nas" is approved and signs as itself, but claims a fingerprint the lead has not pinned for it.
    // Without this clause the old lead would pin whatever certificate the claim carried.
    const h = harness(approving("nas"));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const impostor = { ...claim, fingerprint: fp("laptop"), certPem: material("laptop").certPem };
    const res = (await call(handler, CREW_LEAD_PATH, signedPost("nas", CREW_LEAD_PATH, { lead: impostor }, T0)))!;
    expect(res.status).toBe(403);
    // SAFETY: every §8.x refusal body carries a `code` (this is the shape asserted verbatim in the
    // "every refusal cause produces the identical response" test above).
    expect(((await res.json()) as CrewRefusal).code).toBe("handover_not_approved");
    expect(h.data().lead).toBeNull();
    // The consent is NOT spent by a refusal — the operator's ten minutes are still theirs.
    expect(h.data().pendingHandover).toMatchObject({ memberId: "nas" });
  });

  test("a peer re-pins the new lead and answers with an empty roster — it has no peers", async () => {
    // Here the direction reverses: the CURRENT lead ("desk") relays a promotion it already accepted
    // to one of its remaining peers — lead → peer, over the pinned handshake, so `transportPinned`.
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });
    const relayed = { memberId: "desk", fingerprint: fp("desk"), certPem: material("desk").certPem, address: "desk.moved:8787" };
    const res = (await call(handler, CREW_LEAD_PATH, post({ lead: relayed })))!;
    expect(await res.json()).toEqual({ lead: "desk", applied: true, roster: [] });
    expect(h.data().lead!.address).toBe("desk.moved:8787");
  });

  test("a member may only claim leadership FOR ITSELF — nobody nominates a third party", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_LEAD_PATH, post({ lead: { ...claim, memberId: "nas" } })))!;
    expect(res.status).toBe(400);
    expect(h.data().lead!.memberId).toBe("desk");
  });

  test("an unadmitted caller cannot move the crown", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    const res = (await call(handler, CREW_LEAD_PATH, post({ lead: claim })))!;
    expect(res.status).toBe(401);
    expect(h.data().lead).toBeNull();
  });

  test("a malformed claim is a 400 on an admitted link — it may say why", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_LEAD_PATH, post({ lead: { memberId: "desk" } })))!;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "a leadership claim needs `lead`" });
  });
});

describe("POST /crew/v1/leave — the caller drops ITSELF (§8.4)", () => {
  // `leave` travels peer → lead — the lead cannot pin a client certificate — so every admitted call
  // here is a §8.6 signature from the leaving member.

  test("an admitted member removes its own roster entry and nothing else", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_LEAVE_PATH, signedPost("nas", CREW_LEAVE_PATH, { member: "laptop" }, T0)))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: "nas" });
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["laptop"]);
  });

  test("leaving twice is 200 both times — the operator's question has the same answer", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    expect((await call(handler, CREW_LEAVE_PATH, signedPost("nas", CREW_LEAVE_PATH, {}, T0)))!.status).toBe(200);
    // "nas" is no longer in the roster at all — its signature can no longer be verified against
    // anything pinned, so the second call is refused rather than re-admitted.
    expect((await call(handler, CREW_LEAVE_PATH, signedPost("nas", CREW_LEAVE_PATH, {}, T0)))!.status).toBe(401);
  });

  test("an unadmitted caller removes nobody", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    expect((await call(handler, CREW_LEAVE_PATH, post({})))!.status).toBe(401);
    expect(h.data().peers).toHaveLength(1);
  });
});

// ── The change this process persisted but did not wire ───────────────────────
// A membership change arriving over the wire lands in the store of a RUNNING bridge that read its
// roster at boot and does not re-read it. Nothing re-wires in place (bridge/crew/staleness.ts says
// why); what the router owes is a notification, so the process can say so in its own journal.

describe("onMembershipChange", () => {
  const claim = { memberId: "nas", fingerprint: fp("nas"), certPem: material("nas").certPem, address: "nas.example:8787" };

  test("the FIRST enrollment fires it — the lead persisted a peer it is not serving", async () => {
    const minted = mintInvite(leadStore({ peers: [] }), { now: T0, label: "laptop", random: counterRandom("r") });
    const h = harness(minted.next);
    let fired = 0;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0 + 1,
      onMembershipChange: () => void fired++,
    });
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-protocol": "2" },
      body: JSON.stringify({
        protocol: 2,
        token: minted.result.token,
        fingerprint: fp("laptop"),
        certPem: material("laptop").certPem,
        address: "laptop.ts.net:8787",
        label: "laptop",
      }),
    }))!;
    expect(res.status).toBe(200);
    expect(fired).toBe(1);
  });

  test("a REFUSED enrollment does not — nothing changed, so nothing is stale", async () => {
    const h = harness(leadStore({ peers: [] }));
    let fired = 0;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      onMembershipChange: () => void fired++,
    });
    const res = (await call(handler, CREW_ENROLL_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-protocol": "2" },
      body: JSON.stringify({ protocol: 2, token: "nope", fingerprint: fp("laptop") }),
    }))!;
    expect(res.status).toBe(401);
    expect(fired).toBe(0);
  });

  test("a demotion fires it — the process is still a lead in every way but the store", async () => {
    const h = harness(
      leadStore({
        peers: [member({ memberId: "nas" })],
        // The operator's consent, armed here first — a demotion has no other way to happen (§14).
        pendingHandover: { memberId: "nas", createdAt: T0, expiresAt: T0 + HANDOVER_TTL_MS },
      }),
    );
    let fired = 0;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      onMembershipChange: () => void fired++,
    });
    const res = (await call(handler, CREW_LEAD_PATH, signedPost("nas", CREW_LEAD_PATH, { lead: claim }, T0)))!;
    expect(res.status).toBe(200);
    expect(fired).toBe(1);
    // …and the router itself did NOT act on it: no restart, no re-wire, no front-door change.
    expect(h.data().lead!.memberId).toBe("nas");
  });
});

// ── Each factor, refused ALONE, on the routes that would otherwise write ─────
//
// `admission.test.ts` pins the DECISION matrix; what these pin is what the HANDLER does with a
// refusal. Every case below satisfies one factor completely and fails the other, so the thing being
// measured is the surviving factor carrying the refusal on its own — never the two of them failing
// together, which is what the older "an unadmitted caller …" tests exercise (they carry the correct
// secret and no certificate at all).
//
// And the assertion is the THREAT PROPERTY, not the status code. Alongside the 401, each test proves
// the store did not move: nothing pinned, nothing rotated, no crown moved, no roster entry dropped,
// no §8.6 replay floor advanced — and, in `h.writes()`, not one trip to the disk. That last one is
// the same shape as F4 and as `audit.test.ts`'s "a flood of refusals stays bounded": a caller who
// cannot pass both factors must not be able to make this process re-serialize the file holding its
// private key and the crew secret, however many times it asks.
//
// All material here is fixture-minted and obviously fake — `wrong-secret`, an all-zero fingerprint,
// a `stranger` label no store in this file pins.

/** A secret no crew could have minted. `CREW.secret` is the only correct value in this file. */
const WRONG_SECRET = "wrong-secret";

/**
 * A §8.6-signed POST whose credential is chosen by the caller: `secret: null` omits `Authorization`
 * entirely. `signedPost` always sends the correct one, which is exactly what these tests must vary.
 */
function signedPostWith<TBody>(
  memberLabel: string,
  path: string,
  body: TBody,
  timestamp: number,
  secret: string | null,
  claimedMember?: string,
): RequestInit {
  const json = JSON.stringify(body);
  const base = {
    "x-crew-protocol": "2",
    "content-type": "application/json",
    ...signed(memberLabel, "POST", path, json, timestamp),
  };
  const claiming = claimedMember === undefined ? base : { ...base, [MEMBER_HEADER]: claimedMember };
  const headers = secret === null ? claiming : { ...claiming, authorization: `Bearer ${secret}` };
  return { method: "POST", headers, body: json };
}

/** The `Authorization`-carrying half of `authed`, replaced with a value of the test's choosing. */
const withSecret = (secret: string) => ({
  "x-crew-protocol": "2",
  "content-type": "application/json",
  authorization: `Bearer ${secret}`,
});

describe("N1 — the crew secret alone: a wrong or missing one refuses, and changes nothing", () => {
  const claim = { memberId: "nas", fingerprint: fp("nas"), certPem: material("nas").certPem, address: "nas.example:8787" };

  test("a correctly-signed `leave` with the WRONG secret removes nobody, and never touches the disk", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    // Load once up front so the baseline is "loaded, not written" — the same framing as F4's.
    await h.store.load();
    const before = h.contents();
    const res = (await call(handler, CREW_LEAVE_PATH, signedPostWith("nas", CREW_LEAVE_PATH, {}, T0, WRONG_SECRET)))!;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    // The roster is exactly as it was, and so are the bytes on disk. This is the strong half: the
    // signature verified, so §8.6's replay floor was one line away from being committed — but the
    // floor advances only AFTER admission, so a caller refused on the secret cannot move it either.
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas", "laptop"]);
    expect(h.writes()).toBe(0);
    expect(h.contents()).toBe(before);
    await Bun.sleep(5);
    // One audit line, and it is the refusal — no membership line claiming a change that did not happen.
    expect(h.lines.map((l) => [l.action, l.detail?.factor])).toEqual([["crew.refused", "secret"]]);
  });

  test("NO secret at all is the same refusal, with the same nothing behind it", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    await h.store.load();
    const res = (await call(handler, CREW_LEAVE_PATH, signedPostWith("nas", CREW_LEAVE_PATH, {}, T0, null)))!;
    expect(res.status).toBe(401);
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas"]);
    expect(h.writes()).toBe(0);
    // …and the honest call that follows still works, so the refusal is the secret and nothing else.
    const ok = (await call(handler, CREW_LEAVE_PATH, signedPost("nas", CREW_LEAVE_PATH, {}, T0)))!;
    expect(ok.status).toBe(200);
    expect(h.data().peers).toEqual([]);
  });

  test("this collie's own lead, on the PINNED transport, cannot rotate the secret without it (§8.4)", async () => {
    // Factor 1 is satisfied the strongest way this surface allows — the request arrived on a listener
    // BoringSSL built pin-enforcing, so the caller can only be this peer's lead — and it is still
    // refused. A rotation is the one route where a single-factor slip would hand the crew away.
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });
    await h.store.load();
    const res = (await call(handler, CREW_SECRET_PATH, {
      method: "POST",
      headers: withSecret(WRONG_SECRET),
      body: JSON.stringify({ secret: "attacker-chosen-value-000000", generation: 99 }),
    }))!;
    expect(res.status).toBe(401);
    expect(h.data().crew!.secret).toBe(CREW.secret);
    expect(h.data().crew!.secretGeneration).toBe(1);
    expect(h.writes()).toBe(0);
  });

  test("an APPROVED handover still needs the secret — the operator's consent is not a factor (§14)", async () => {
    // Everything else about this request is right: the operator armed the approval on this machine,
    // the claimant is pinned, and it signed for itself. The secret is the only thing missing.
    const h = harness(
      leadStore({
        peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })],
        pendingHandover: { memberId: "nas", createdAt: T0, expiresAt: T0 + HANDOVER_TTL_MS },
      }),
    );
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    await h.store.load();
    const res = (await call(
      handler,
      CREW_LEAD_PATH,
      signedPostWith("nas", CREW_LEAD_PATH, { lead: claim }, T0, WRONG_SECRET),
    ))!;
    // Not even §14.3's legible 403 — that one is for a caller who cleared both factors. This is the
    // uniform 401, and the crown did not move.
    expect(res.status).toBe(401);
    expect(h.data().lead).toBeNull();
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas", "laptop"]);
    // The ten minutes are still the operator's: a refused claim does not spend the consent.
    expect(h.data().pendingHandover).toMatchObject({ memberId: "nas" });
    expect(h.writes()).toBe(0);
  });

  test("a wrong secret never reaches the dispatched handlers — nothing types into a terminal", async () => {
    // The §5 half. `reply` and `keys` end at a real PTY, so "refused before dispatch" is the property
    // that keeps a one-factor caller off the pane surface entirely.
    const h = harness(peerStore());
    const seen: string[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      dispatch: (_req, url) => {
        seen.push(url.pathname);
        return Promise.resolve(new Response("{}"));
      },
    });
    for (const route of ["pane/w1:p1", "pane/w1:p1/reply", "pane/w1:p1/keys"]) {
      const init: RequestInit = { method: "POST", headers: withSecret(WRONG_SECRET), body: "{}" };
      expect((await call(handler, `${CREW_PREFIX}${route}`, init))!.status).toBe(401);
    }
    expect(seen).toEqual([]);
    expect(h.writes()).toBe(0);
  });
});

describe("N2 — the pinned certificate alone: an identity this collie does not pin refuses", () => {
  // The TLS handshake itself needs a live `Bun.serve` and cannot run here (bridge/crew/transport.ts
  // records why Bun exposes no way to read a presented certificate at all). So the factor is pinned
  // where it is DECIDED instead, in two places that between them cover both directions:
  //   • peer → lead, the direction that cannot pin at the transport: §8.6's signature, verified
  //     against the pinned member's certificate (`verifyRequestSignature`, signing.test.ts pins that
  //     another member's certificate does not verify one). What is added here is the ROUTER path that
  //     consumes it — a wrong key refuses, and writes nothing.
  //   • lead → peer: the boolean attestation the pin-enforcing listener sets. `transportPinned`
  //     defaults to FALSE and is settable only by the code that built the listener, so a peer whose
  //     pin could not be built is down rather than single-factor (transport.test.ts pins the `null`).

  test("a signature from a certificate this collie does not pin admits nothing, and writes nothing", async () => {
    // `stranger` is real, well-formed, self-consistent material. It is simply not in the roster —
    // which is the whole of what "pinned" means here.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    await h.store.load();
    const before = h.contents();
    const res = (await call(
      handler,
      CREW_LEAVE_PATH,
      signedPostWith("stranger", CREW_LEAVE_PATH, {}, T0, CREW.secret),
    ))!;
    expect(res.status).toBe(401);
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas", "laptop"]);
    expect(h.writes()).toBe(0);
    expect(h.contents()).toBe(before);
    await Bun.sleep(5);
    expect(h.lines.map((l) => [l.action, l.detail?.factor])).toEqual([["crew.refused", "certificate"]]);
  });

  test("`X-Crew-Member` is a hint, never an identity — naming a pinned member does not admit a stranger", async () => {
    // The header narrows which pinned key is TRIED first (§6). A claim that names an enrolled member
    // while the signature was made by a key nobody pins must fall through to the same refusal.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    await h.store.load();
    const res = (await call(
      handler,
      CREW_LEAVE_PATH,
      signedPostWith("stranger", CREW_LEAVE_PATH, {}, T0, CREW.secret, "nas"),
    ))!;
    expect(res.status).toBe(401);
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas"]);
    expect(h.writes()).toBe(0);
  });

  test("the admitted member is the KEY that signed, never the member the header claims", async () => {
    // The positive control for the test above, and a threat property in its own right: "laptop" signs
    // and names "nas", and what leaves the roster is LAPTOP. A member can drop itself and nobody else,
    // so the header cannot be turned into a remote eviction of a third party.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(
      handler,
      CREW_LEAVE_PATH,
      signedPostWith("laptop", CREW_LEAVE_PATH, {}, T0, CREW.secret, "nas"),
    ))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: "laptop" });
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas"]);
  });

  test("an `unenrolled` pin is not an identity — a member dropped by a rotation cannot sign its way back", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas", status: "unenrolled" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    await h.store.load();
    const res = (await call(handler, CREW_LEAVE_PATH, signedPost("nas", CREW_LEAVE_PATH, {}, T0)))!;
    expect(res.status).toBe(401);
    // The tombstone survives — a refusal must not quietly tidy the roster it was refused against.
    expect(h.data().peers.map((p) => [p.memberId, p.status])).toEqual([["nas", "unenrolled"]]);
    expect(h.writes()).toBe(0);
  });

  test("an unpinned transport admits nobody, however correct the secret — and a pinned one admits", async () => {
    // `transportPinned: false` is what `peerListenerTls` returning `null` becomes at the router, i.e.
    // "the pin could not be built". Fail-closed: the correct crew secret buys nothing on its own.
    const h = harness(peerStore());
    await h.store.load();
    const unpinned = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const rotation = {
      method: "POST",
      headers: withSecret(CREW.secret),
      body: JSON.stringify({ secret: "would-be-new-value-0000000", generation: 2 }),
    } satisfies RequestInit;
    expect((await call(unpinned, CREW_SECRET_PATH, rotation))!.status).toBe(401);
    expect(h.data().crew!.secret).toBe(CREW.secret);
    expect(h.writes()).toBe(0);
    // The one difference between refused and admitted is the attestation the listener sets — nothing
    // on the request, and nothing configurable.
    const pinned = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });
    expect((await call(pinned, CREW_SECRET_PATH, rotation))!.status).toBe(200);
    expect(h.data().crew!.secret).toBe("would-be-new-value-0000000");
  });

  test("a valid token cannot pin a certificate that does not hash to the claimed fingerprint (§8.2)", async () => {
    // Enrollment is the one route where the certificate arrives in the PAYLOAD, so the cross-check
    // `fingerprint === sha256(certPem)` is the whole of factor 1 at that instant. A joiner that could
    // have the lead pin fingerprint A while presenting certificate B would be pinned to nothing real.
    for (const wrong of ["0".repeat(64), fp("nas")]) {
      const minted = mintInvite(leadStore({ peers: [] }), { now: T0, label: "laptop", random: counterRandom("r") });
      const h = harness(minted.next);
      const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 });
      await h.store.load();
      const res = (await call(handler, CREW_ENROLL_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", "x-crew-protocol": "2" },
        body: JSON.stringify({
          protocol: 2,
          token: minted.result.token,
          fingerprint: wrong,
          certPem: material("laptop").certPem,
          address: "laptop.ts.net:8787",
          label: "laptop",
        }),
      }))!;
      expect(res.status).toBe(401);
      // Nothing was pinned — not the claimed fingerprint, not the certificate that came with it.
      expect(h.data().peers).toEqual([]);
      // The cross-check lives in `parseEnrollRequest`, which is what "SPEND FIRST" spends AGAINST:
      // a payload that will not parse yields no token to consume, so this lands on F4's no-op path —
      // 401, no store write, and the operator's live invite still there to be used honestly. (The
      // spend-on-failure rule covers failures AFTER the parse, e.g. the version mismatch above.)
      expect(h.writes()).toBe(0);
      expect(h.data().invites).toHaveLength(1);
    }
  });
});

describe("POST /crew/v1/warrant — the receiving half of the deputy designation (§18)", () => {
  // Lead → peer over the pinned handshake, like `secret`: `asLead` admits via `transportPinned`,
  // which resolves to exactly this collie's own pinned lead ("desk").
  const asLead = (h: ReturnType<typeof harness>, now = T0) =>
    createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => now });

  /** A warrant minted on `desk` naming `nas`, plus the body its lead would push. */
  function warrantFor(deputy: string | null, at = T0) {
    const lead = leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] });
    const change = mintWarrant(lead, deputy, at);
    if (change === null) throw new Error("fixture: expected a mint");
    return change.result;
  }

  const pushBody = (w: Warrant, certLabel: string | null = w.deputyMemberId) =>
    certLabel === null ? { warrant: w } : { warrant: w, deputyCertPem: material(certLabel).certPem };

  test("this collie's own lead delivers one, and it lands on disk with the deputy's certificate", async () => {
    const h = harness(peerStore());
    const w = warrantFor("nas");
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(w))))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ generation: 1, applied: true });
    expect(h.data().warrant?.warrant).toEqual(w);
    // The certificate is what phase 2 needs: BoringSSL anchors on certificates, never on hashes.
    expect(h.data().warrant?.deputyCertPem).toBe(material("nas").certPem);
    expect(h.lines.map((l) => l.action)).toContain("crew.warrant.stored");
  });

  test("a redelivery answers 200, applies nothing, and does not touch the disk twice", async () => {
    const h = harness(peerStore());
    const w = warrantFor("nas");
    await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(w)));
    const before = h.writes();
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(w))))!;
    expect(await res.json()).toEqual({ generation: 1, applied: false });
    expect(h.writes()).toBe(before);
  });

  test("a SIGNED push advances this member's replay floor — the same stamp twice is refused", async () => {
    // The mechanism behind the `crew deputy` live-drill failure of 2026-08-20, pinned where it
    // lives. `CREW_WARRANT_PATH` is in `MEMBERSHIP_PATHS`, so an admitted SIGNED push commits
    // `signedAt` for the caller — and §8.6 then refuses any later signature stamped at or before it.
    // Two processes on the lead sign warrant pushes with ONE key (the running bridge's sweep and the
    // `collie crew deputy` verb), so their stamps can collide and the second body to land is refused
    // as a replay. It is a stamp collision, not a permission failure, and the remedy is a retry with
    // a fresh stamp — which is what `cli/crew-deputy.ts` now does.
    const h = harness(peerStore());
    const w = warrantFor("nas");
    const first = (await call(asLead(h), CREW_WARRANT_PATH, signedPost("desk", CREW_WARRANT_PATH, pushBody(w), T0 + 2)))!;
    expect(first.status).toBe(200);
    expect(h.data().lead?.signedAt).toBe(T0 + 2);

    // Equal, and older: both are replays, and both are the uniform 401 with no cause named.
    for (const stamp of [T0 + 2, T0 + 1]) {
      const again = (await call(asLead(h), CREW_WARRANT_PATH, signedPost("desk", CREW_WARRANT_PATH, pushBody(w), stamp)))!;
      expect(again.status).toBe(401);
      expect(await again.json()).toEqual({ error: "unauthorized" });
    }

    // A FRESH stamp from the same key is admitted — which is what makes one retry the whole fix.
    const retry = (await call(asLead(h), CREW_WARRANT_PATH, signedPost("desk", CREW_WARRANT_PATH, pushBody(w), T0 + 3)))!;
    expect(retry.status).toBe(200);
  });

  test("an OLD generation is refused, and the newer one it holds is what it reports", async () => {
    const h = harness(peerStore());
    const first = warrantFor("nas");
    const lead = leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] });
    const second = mintWarrant(mintWarrant(lead, "nas", T0)!.next, "attic", T0 + 5)!.result;
    await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(second)));
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(first))))!;
    expect(await res.json()).toEqual({ generation: 2, applied: false });
    expect(h.data().warrant?.warrant.deputyMemberId).toBe("attic");
  });

  test("a certificate that is not the one the fingerprint names is a 400, and nothing is stored", async () => {
    const h = harness(peerStore());
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(warrantFor("nas"), "attic"))))!;
    expect(res.status).toBe(400);
    expect(h.data().warrant).toBeUndefined();
    expect(h.writes()).toBe(0);
  });

  test("a tampered warrant is the uniform 401 — a bad signature is told nothing more", async () => {
    const h = harness(peerStore());
    const w = warrantFor("nas");
    const forged: Warrant = { ...w, deputyMemberId: "attic", deputyFingerprint: fp("attic") };
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(forged))))!;
    expect(res.status).toBe(401);
    expect(h.data().warrant).toBeUndefined();
    expect(h.writes()).toBe(0);
    expect(h.lines.map((l) => l.action)).toContain("crew.refused");
  });

  test("one past its 30 days is refused on THIS collie's clock, however well it verifies", async () => {
    const h = harness(peerStore());
    const res = (await call(asLead(h, T0 + WARRANT_TTL_MS), CREW_WARRANT_PATH, post(pushBody(warrantFor("nas")))))!;
    expect(res.status).toBe(400);
    expect(h.data().warrant).toBeUndefined();
  });

  test("a revocation names nobody, carries nothing, and still lands", async () => {
    const h = harness(peerStore());
    const lead = leadStore({ peers: [member({ memberId: "nas" })] });
    const revoked = mintWarrant(mintWarrant(lead, "nas", T0)!.next, null, T0 + 5)!.result;
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post({ warrant: revoked })))!;
    expect(await res.json()).toEqual({ generation: 2, applied: true });
    expect(h.data().warrant?.warrant.deputyMemberId).toBeNull();
    expect(h.data().warrant?.deputyCertPem).toBeNull();
    // A peer records the warrant, never the DESIGNATION — that field is the lead's own.
    expect(h.data().deputy).toBeUndefined();
  });

  test("a malformed body is a 400 and writes nothing", async () => {
    const h = harness(peerStore());
    for (const body of [{}, { warrant: "nope" }, { warrant: { generation: 1 } }]) {
      const res = (await call(asLead(h), CREW_WARRANT_PATH, post(body)))!;
      expect(res.status).toBe(400);
    }
    expect(h.writes()).toBe(0);
  });

  test("an admitted member that is NOT this collie's lead cannot push one", async () => {
    // A lead has no lead of its own, so nothing can present as an identified caller here — the same
    // shape `/crew/v1/secret` has, and for the same reason (the transport pins exactly one member).
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const res = (await call(asLead(h), CREW_WARRANT_PATH, post(pushBody(warrantFor("nas")))))!;
    expect(res.status).toBe(401);
    expect(h.data().warrant).toBeUndefined();
  });

  test("an unadmitted caller cannot reach it at all", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit });
    const res = (await call(handler, CREW_WARRANT_PATH, post(pushBody(warrantFor("nas")))))!;
    expect(res.status).toBe(401);
    expect(h.writes()).toBe(0);
  });

  test("a GET on the path falls through to the ordinary 404 — the route is POST-only", async () => {
    const h = harness(peerStore());
    const res = (await call(asLead(h), CREW_WARRANT_PATH, { headers: authed }))!;
    expect(res.status).toBe(404);
  });
});

describe("what a member reports about the warrant it holds (§18, RFC §11.2)", () => {
  const nas = member({ memberId: "nas" });

  /** A store already holding generation 1 of a warrant naming `nas`. */
  function holding(base: TrustStoreData): TrustStoreData {
    const lead = leadStore({ peers: [nas] });
    const w = mintWarrant(lead, "nas", T0)!.result;
    return { ...base, warrant: { warrant: w, deputyCertPem: material("nas").certPem } };
  }

  test("hello carries the generation and the refresh when there is one", async () => {
    const h = harness(holding(leadStore({ peers: [nas] })));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk", warrantGeneration: 1, warrantRefreshedAt: T0 });
  });

  test("hello OMITS both fields when there is no warrant — absent, never zero (§7.1)", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk" });
  });

  test("snapshot carries them BESIDE the body, never inside the browser's own shape", async () => {
    const h = harness(holding(peerStore()));
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(await res.json()).toEqual({ ...body, warrantGeneration: 1, warrantRefreshedAt: T0 });
    // The injected source is the very closure this collie serves its browser from, and it is not
    // mutated by being read for the crew: a crew-only field never leaks into the local snapshot.
    expect(body).toEqual(ownSnapshot());
  });

  test("snapshot omits them when there is no warrant, and the body is byte-identical", async () => {
    const h = harness(peerStore());
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(await res.json()).toEqual(body);
  });

  // ── §18.17 — ACTIVATION, WHICH ONLY THIS MACHINE CAN REPORT ─────────────────
  // Storage is a file, and the pair above already reports it. Activation is what this PROCESS came up
  // holding, and the lead used to infer it from whether its own operator had once restarted this
  // machine — so a restart done any other way rendered an armed peer as `anchor INACTIVE`.
  test("hello carries what the LISTENER activated, beside what the store holds", async () => {
    const h = harness(holding(leadStore({ peers: [nas] })));
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      // The bind-time capture, threaded in once at boot exactly as the bridge does it.
      warrantActiveGeneration: 1,
    });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({
      protocol: 2,
      member: "desk",
      warrantGeneration: 1,
      warrantRefreshedAt: T0,
      warrantActiveGeneration: 1,
    });
  });

  test("hello OMITS the activation when nothing is active — absent, never zero (§7.1)", async () => {
    const h = harness(holding(leadStore({ peers: [nas] })));
    // The store HOLDS generation 1 and the listener activated nothing: the exact state a peer is in
    // between the warrant landing and its restart, and the one the lead must still call INACTIVE.
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, warrantActiveGeneration: null });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(await res.json()).toEqual({ protocol: 2, member: "desk", warrantGeneration: 1, warrantRefreshedAt: T0 });
  });

  test("snapshot carries the activation beside the body too — the lead's poll already dials it", async () => {
    const h = harness(holding(peerStore()));
    const body = ownSnapshot();
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => body,
      warrantActiveGeneration: 1,
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!;
    expect(await res.json()).toEqual({
      ...body,
      warrantGeneration: 1,
      warrantRefreshedAt: T0,
      warrantActiveGeneration: 1,
    });
    // The browser's own snapshot is untouched: a crew-only fact never leaks into it.
    expect(body).toEqual(ownSnapshot());
  });
});

describe("Gap A — a peer knows when its lead last called (§18.9)", () => {
  test("every ADMITTED call from the lead is a receipt: a poll, a proxied read, a forwarded write", async () => {
    const h = harness(peerStore());
    const dialled: number[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0 + 7,
      snapshot: () => ownSnapshot(),
      onLeadDialled: (at) => dialled.push(at),
    });
    await call(handler, CREW_HELLO_PATH, { headers: authed });
    await call(handler, CREW_SNAPSHOT_PATH, { headers: authed });
    // Stamped on THIS collie's clock, never from a header the caller sent (§6, §10.2).
    expect(dialled).toEqual([T0 + 7, T0 + 7]);
  });

  test("a REFUSED call is no receipt — the lead has to be admitted before it has landed", async () => {
    const h = harness(peerStore());
    const dialled: number[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      onLeadDialled: (at) => dialled.push(at),
    });
    // Right identity, wrong secret: §8.1's second factor, and nothing landed.
    await call(handler, CREW_HELLO_PATH, { headers: { authorization: "Bearer nope", "x-crew-protocol": "2" } });
    expect(dialled).toEqual([]);
  });

  test("a refusal on the SECRET is recorded separately — §8.4's rotation, from the dropped side", async () => {
    // The identity was fine (a `secret` factor says so), and on a peer the only identity the
    // transport can attest is its lead's. So this is precisely "my lead is calling me and I no
    // longer hold the crew secret" — the fact that lets RFC §8.3's *stranded by a rotation* be
    // named rather than mistaken for silence. The request is still refused, exactly as before.
    const h = harness(peerStore());
    const refused: number[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0 + 3,
      onLeadRefused: (at) => refused.push(at),
    });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { authorization: "Bearer rotated-away", "x-crew-protocol": "2" },
    }))!;
    expect(res.status).toBe(401);
    expect(refused).toEqual([T0 + 3]);
  });

  test("a solo-shaped wiring records nothing: no lead, no receipts", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const dialled: number[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      onLeadDialled: (at) => dialled.push(at),
    });
    await call(handler, CREW_HELLO_PATH, {
      headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    });
    expect(dialled).toEqual([]);
  });
});

describe("a member that speaks to its lead is due (M20/02)", () => {
  test("every ADMITTED call from a roster member is contact, on every route it lands on", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const contacted: string[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0 + 1,
      onMemberDialled: (id) => contacted.push(id),
    });
    await call(handler, CREW_HELLO_PATH, { headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) } });
    await call(handler, CREW_HELLO_PATH, { headers: { ...authed, ...signed("nas", "GET", CREW_HELLO_PATH, "", T0 + 1) } });
    expect(contacted).toEqual(["nas", "nas"]);
  });

  test("GUARD ONE: a caller refused on either factor is not contact", async () => {
    // The whole safety of the reset rests here. `admitCrewRequest` runs first, so a caller that
    // failed the pin or the secret never reaches the seam, and no browser route is on this side of
    // the check at all.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const contacted: string[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      onMemberDialled: (id) => contacted.push(id),
    });
    // Right member, wrong secret: §8.1's second factor, and nothing landed.
    await call(handler, CREW_HELLO_PATH, {
      headers: { authorization: "Bearer nope", "x-crew-protocol": "2", ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    });
    // Right secret, no identity at all: a browser route's whole posture, and it is refused here.
    await call(handler, CREW_HELLO_PATH, { headers: authed });
    expect(contacted).toEqual([]);
  });
});

describe("Gap B — lead_conflict, the named answer (§18.10)", () => {
  /** A peer that has re-pinned to `nas`, still holding the warrant `desk` signed naming `nas`. */
  function rePinned(): TrustStoreData {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    return {
      ...peerStore({ lead: member({ memberId: "nas", role: "lead" }) }),
      warrant: { warrant: w, deputyCertPem: material("nas").certPem },
    };
  }

  const dialledBy = (who: string) => ({ ...authed, [MEMBER_HEADER]: who });

  test("an old lead dialling a re-pinned peer gets 409 + the warrant that deposed it", async () => {
    const h = harness(rePinned());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_HELLO_PATH, { headers: dialledBy("desk") }))!;
    expect(res.status).toBe(409);
    const held = h.data().warrant!.warrant;
    expect(await res.json()).toEqual({
      error: 'this collie follows lead "nas" since warrant generation 1',
      code: "lead_conflict",
      leadMemberId: "nas",
      warrantGeneration: 1,
      // The proof rides along, and that is what turns a deposition into a self-heal, not a park.
      // It names the new lead's member id and NOTHING else — no address, no certificate: the
      // answering peer is not a directory, and `toEqual` is what pins the absence of both.
      warrant: { ...held },
    });
    expect(held.deputyMemberId).toBe("nas");
    expect(held.leadMemberId).toBe("desk");
  });

  test("it carries the §6 headers, so the dialler reads it as an answer and not as a skew", async () => {
    // The status is shared with §7's protocol mismatch. A 409 with no version banner would be read
    // as "this member speaks a protocol I cannot", which is the one reading it must never get.
    const h = harness(rePinned());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_HELLO_PATH, { headers: dialledBy("desk") }))!;
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(res.headers.get(MEMBER_HEADER)).toBe("laptop");
  });

  test("this collie's own lead is never told it conflicts", async () => {
    const h = harness(rePinned());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_HELLO_PATH, { headers: dialledBy("nas") }))!;
    expect(res.status).toBe(200);
    // …and neither is a caller that named nobody: an absent hint is not a claim to disagree with.
    expect((await call(handler, CREW_HELLO_PATH, { headers: authed }))!.status).toBe(200);
  });

  test("a LEAD never answers it — its members are each a legitimate caller", async () => {
    // The same comparison on a lead would refuse the whole roster, so the answer is a peer's only.
    const h = harness(leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: { ...dialledBy("nas"), ...signed("nas", "GET", CREW_HELLO_PATH, "", T0) },
    }))!;
    expect(res.status).toBe(200);
  });

  test("no warrant, or one naming somebody else, still conflicts — but hands over no proof", async () => {
    const bare: TrustStoreData = peerStore({ lead: member({ memberId: "nas", role: "lead" }) });
    const h = harness(bare);
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    const res = (await call(handler, CREW_HELLO_PATH, { headers: dialledBy("desk") }))!;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'this collie follows lead "nas" since warrant generation 0',
      code: "lead_conflict",
      leadMemberId: "nas",
      warrantGeneration: 0,
    });
  });

  test("it refuses BEFORE dispatch — a member that follows somebody else is answered, not served", async () => {
    const h = harness(rePinned());
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
    });
    const res = (await call(handler, CREW_SNAPSHOT_PATH, { headers: dialledBy("desk") }))!;
    expect(res.status).toBe(409);
    expect(h.writes()).toBe(0);
  });
});

describe("POST /crew/v1/warrant at a collie that still believes it leads — the deposition (§18.12)", () => {
  /** `desk`, leading `nas` and `attic`, holding the warrant it signed naming `nas`. */
  function stale(nas = member({ memberId: "nas" })) {
    const base = leadStore({ peers: [nas, member({ memberId: "attic" })] });
    const change = mintWarrant(base, "nas", T0)!;
    return { data: change.next, warrant: change.result };
  }

  const router = (h: ReturnType<typeof harness>, deposedSeen: unknown[] = []) =>
    createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0 + 100,
      onDeposed: (state) => deposedSeen.push(state),
    });

  test("the new lead hands the warrant back, and the old one self-heals to a peer of it", async () => {
    const { data, warrant } = stale();
    const h = harness(data);
    const seen: unknown[] = [];
    const body = { warrant };
    const res = (await call(h.store && router(h, seen), CREW_WARRANT_PATH, signedPost("nas", CREW_WARRANT_PATH, body, T0 + 100)))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deposed: "desk", lead: "nas", outcome: "healed" });
    expect(h.data().lead?.memberId).toBe("nas");
    expect(h.data().peers).toEqual([]);
    expect(h.lines.map((l) => l.action)).toContain("crew.deposed");
    expect(seen).toHaveLength(1);
  });

  test("a member that is NOT the one the warrant names proves nothing — a warrant is public", async () => {
    // Anyone who ever held one could replay it (RFC §12, F6), so the presenter must be the named
    // deputy. `attic` presents a perfectly valid warrant naming `nas`; nothing happens.
    const { data, warrant } = stale();
    const h = harness(data);
    const res = (await call(router(h), CREW_WARRANT_PATH, signedPost("attic", CREW_WARRANT_PATH, { warrant }, T0 + 100)))!;
    expect(res.status).toBe(401);
    expect(h.data().lead).toBeNull();
  });

  test("a warrant this collie did NOT sign is the uniform 401, and the store is untouched", async () => {
    const { data, warrant } = stale();
    const h = harness(data);
    const forged: Warrant = { ...warrant, generation: warrant.generation + 3 };
    const res = (await call(router(h), CREW_WARRANT_PATH, signedPost("nas", CREW_WARRANT_PATH, { warrant: forged }, T0 + 100)))!;
    expect(res.status).toBe(401);
    // The ONLY write is §8.6's replay floor, which committed before this handler ran. The roster,
    // the role and the warrant are exactly what they were: a refusal costs no membership write.
    expect(h.data().lead).toBeNull();
    expect(h.data().peers.map((p) => p.memberId)).toEqual(["nas", "attic"]);
    expect(h.data().warrant?.warrant).toEqual(warrant);
  });

  test("a deputy the roster cannot resolve PARKS — announced, and nothing is written", async () => {
    // The warrant names a fingerprint this machine's roster cannot produce a certificate for — a
    // hand-edited store or a crew it does not belong to. `nas` is still pinned and still signs
    // perfectly well, so this is the SELF-HEAL failing rather than the admission.
    const { data, warrant } = stale(member({ memberId: "nas", fingerprint: fp("attic") }));
    expect(warrant.deputyFingerprint).toBe(fp("attic"));
    const h = harness(data);
    const seen: unknown[] = [];
    const res = (await call(router(h, seen), CREW_WARRANT_PATH, signedPost("nas", CREW_WARRANT_PATH, { warrant }, T0 + 100)))!;
    expect(await res.json()).toEqual({ deposed: "desk", lead: "nas", outcome: "parked-unverifiable" });
    expect(h.writes()).toBe(1); // the §8.6 replay floor only — the roster itself is untouched
    expect(h.data().lead).toBeNull();
    expect(h.lines.map((l) => l.action)).toContain("crew.deposed");
    expect(seen).toHaveLength(1);
  });

  test("an UNSIGNED push cannot depose: a lead's listener pins nothing inbound (§8.1)", async () => {
    // This is why the route joined SIGNABLE_PATHS. Without a signature the old lead cannot identify
    // the caller at all, so the request is the uniform 401 and no deposition is even considered.
    const { data, warrant } = stale();
    const h = harness(data);
    const res = (await call(router(h), CREW_WARRANT_PATH, post({ warrant })))!;
    expect(res.status).toBe(401);
    expect(h.data().lead).toBeNull();
  });

  test("a PEER is unaffected: the same route still stores rather than deposes", async () => {
    // One object, two kinds of recipient — exactly as `/crew/v1/lead` is (§14). A peer's reading of
    // a warrant push is unchanged by any of this.
    const h = harness(peerStore());
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });
    const res = (await call(handler, CREW_WARRANT_PATH, post({ warrant: w, deputyCertPem: material("nas").certPem })))!;
    expect(await res.json()).toEqual({ generation: 1, applied: true });
  });
});

describe("a two-anchored peer requires an attested dial, and gives the deputy ZERO reach (§8.1)", () => {
  /** A peer of `desk` that has anchored `nas` as its deputy — the store and the listener's anchor. */
  function anchored() {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    return {
      data: peerStore({ warrant: { warrant: w, deputyCertPem: material("nas").certPem } }),
      deputyAnchor: { memberId: "nas", certPem: material("nas").certPem },
    };
  }

  /** The dial-attestation headers a caller with `label`'s key would send for `path`. */
  const attested = (label: string, method: string, path: string, at = T0, to = "laptop") => ({
    [DIAL_HEADER]: signDial(material(label).keyPem, { method, path, timestamp: at, to }),
    [TIMESTAMP_HEADER]: String(at),
  });

  /** Every route this build serves, as (path, init) — the set the deputy must not reach. */
  const EVERY_ROUTE: readonly (readonly [string, string])[] = [
    [CREW_HELLO_PATH, "GET"],
    [CREW_SNAPSHOT_PATH, "GET"],
    [CREW_SECRET_PATH, "POST"],
    [CREW_WARRANT_PATH, "POST"],
    [CREW_LEAD_PATH, "POST"],
    [CREW_LEAVE_PATH, "POST"],
    [`${CREW_PREFIX}pane/w1:p1`, "GET"],
  ];

  const router = (h: ReturnType<typeof harness>, deputyAnchor?: { memberId: string; certPem: string }) =>
    createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0,
      snapshot: () => ownSnapshot(),
      dispatch: () => Promise.resolve(new Response("{}", { status: 200 })),
      deputyAnchor,
    });

  test("a SINGLE-anchor peer still admits an unattested dial — today, byte for byte", async () => {
    const h = harness(peerStore());
    const res = (await call(router(h), CREW_HELLO_PATH, { headers: authed }))!;
    expect(res.status).toBe(200);
  });

  test("a two-anchored peer REFUSES an unattested dial, on every route", async () => {
    const { data, deputyAnchor } = anchored();
    for (const [path, method] of EVERY_ROUTE) {
      const h = harness(data);
      const res = (await call(router(h, deputyAnchor), path, { method, headers: authed }))!;
      expect(res.status).toBe(401);
    }
  });

  test("a LEAD-attested dial is admitted and resolves to the lead", async () => {
    const { data, deputyAnchor } = anchored();
    const h = harness(data);
    const res = (await call(router(h, deputyAnchor), CREW_HELLO_PATH, {
      headers: { ...authed, ...attested("desk", "GET", CREW_HELLO_PATH) },
    }))!;
    expect(res.status).toBe(200);
    // `clientForward`: this harness serves the 1:1 routes, so its hello announces the client path (M109 spec 04b).
    // `paneRelation: 2` (ADR 0205): a harness that does not say otherwise serves the person's parent route.
    expect(await res.json()).toEqual({ protocol: 2, member: "laptop", warrantGeneration: 1, warrantRefreshedAt: T0, clientForward: 2, launchPlace: 1, suggestions: 1, mention: 1, paneSeen: 1, order: 1, paneRelation: 2 });
  });

  test("a machine with no order store announces no `order` in its hello, and one with no parent store `paneRelation: 1`, while it serves the other 1:1 routes (ADR 0202, ADR 0205)", async () => {
    const { data, deputyAnchor } = anchored();
    const res = (await call(
      createCrewRouter({
        store: harness(data).store,
        audit: harness(data).audit,
        transportPinned: true,
        now: () => T0,
        snapshot: () => ownSnapshot(),
        dispatch: () => Promise.resolve(new Response("{}", { status: 200 })),
        deputyAnchor,
        orderServed: false,
        parentsServed: false,
      }),
      CREW_HELLO_PATH,
      { headers: { ...authed, ...attested("desk", "GET", CREW_HELLO_PATH) } },
    ))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ protocol: 2, member: "laptop", warrantGeneration: 1, warrantRefreshedAt: T0, clientForward: 2, launchPlace: 1, suggestions: 1, mention: 1, paneSeen: 1, paneRelation: 1 });
  });

  test("a DEPUTY-attested dial reaches ONLY the two routes DEPUTY_ROUTES names", async () => {
    // The second anchor buys a completed TLS handshake, the takeover exchange and RFC §9's
    // reconciliation — and nothing else. Every other route is the uniform 401, audited as a member
    // exceeding its role rather than as a stranger, and none of them costs a write.
    const { data, deputyAnchor } = anchored();
    const reachable = new Set<string>([CREW_TAKEOVER_PATH, CREW_WARRANT_PATH]);
    for (const [path, method] of EVERY_ROUTE) {
      if (reachable.has(path)) continue;
      const h = harness(data);
      const res = (await call(router(h, deputyAnchor), path, {
        method,
        headers: { ...authed, ...attested("nas", method, path) },
      }))!;
      expect(res.status).toBe(401);
      expect(h.writes()).toBe(0);
      expect(h.lines.map((l) => l.action)).toContain("crew.refused");
    }
    // …and the two it DOES reach are refused on their own terms — an empty body is a 400 on an
    // admitted link, never a silent success, and still not a write.
    for (const path of reachable) {
      const h = harness(data);
      const res = (await call(router(h, deputyAnchor), path, {
        method: "POST",
        headers: { ...authed, ...attested("nas", "POST", path) },
        body: "{}",
      }))!;
      expect(res.status).toBe(400);
      expect(h.writes()).toBe(0);
    }
  });

  test("a DEPUTY-attested dial with the WRONG METHOD is refused, on both of its own routes", async () => {
    const { data, deputyAnchor } = anchored();
    for (const path of [CREW_TAKEOVER_PATH, CREW_WARRANT_PATH]) {
      const h = harness(data);
      const res = (await call(router(h, deputyAnchor), path, {
        headers: { ...authed, ...attested("nas", "GET", path) },
      }))!;
      expect(res.status).toBe(401);
    }
  });

  test("a TAMPERED attestation is refused — the signature is over the method, path and receiver", async () => {
    const { data, deputyAnchor } = anchored();
    for (const bent of [
      // Signed for another route.
      attested("desk", "GET", CREW_SNAPSHOT_PATH),
      // Signed for another method.
      attested("desk", "POST", CREW_HELLO_PATH),
      // Signed for ANOTHER RECEIVER — the field that stops the deputy replaying a dial it legitimately
      // received at a sibling peer. `nas` is dialled by this same lead, with this same key.
      attested("desk", "GET", CREW_HELLO_PATH, T0, "nas"),
      // Signed by a member this peer anchors neither of.
      attested("attic", "GET", CREW_HELLO_PATH),
      // Re-stamped: the timestamp is inside the signature, so it cannot be walked forward.
      { ...attested("desk", "GET", CREW_HELLO_PATH), [TIMESTAMP_HEADER]: String(T0 + 1) },
      // Truncated to nothing.
      { [DIAL_HEADER]: "", [TIMESTAMP_HEADER]: String(T0) },
    ]) {
      const h = harness(data);
      const res = (await call(router(h, deputyAnchor), CREW_HELLO_PATH, { headers: { ...authed, ...bent } }))!;
      expect(res.status).toBe(401);
    }
  });

  test("a STALE attestation is refused — §8.6's skew window, unchanged", async () => {
    const { data, deputyAnchor } = anchored();
    const h = harness(data);
    const old = T0 - MAX_SKEW_MS - 1;
    const res = (await call(router(h, deputyAnchor), CREW_HELLO_PATH, {
      headers: { ...authed, ...attested("desk", "GET", CREW_HELLO_PATH, old) },
    }))!;
    expect(res.status).toBe(401);
    // Inside the window it is fine, so what refused it was the clock and not the shape.
    const fresh = (await call(router(h, deputyAnchor), CREW_HELLO_PATH, {
      headers: { ...authed, ...attested("desk", "GET", CREW_HELLO_PATH, T0 - MAX_SKEW_MS + 1) },
    }))!;
    expect(fresh.status).toBe(200);
  });

  test("CONCURRENT attested dials all land — the replay FLOOR is not applied here", async () => {
    // The lead dials several members within one millisecond, so a monotonic floor on this signature
    // would refuse all but one of every sweep. What bounds a captured dial is the receiver binding.
    const { data, deputyAnchor } = anchored();
    const h = harness(data);
    const handler = router(h, deputyAnchor);
    const headers = { ...authed, ...attested("desk", "GET", CREW_HELLO_PATH) };
    for (let i = 0; i < 3; i++) {
      expect((await call(handler, CREW_HELLO_PATH, { headers }))!.status).toBe(200);
    }
  });

  test("the secret is still required — an attestation is a second factor, never a first", async () => {
    const { data, deputyAnchor } = anchored();
    const h = harness(data);
    const res = (await call(router(h, deputyAnchor), CREW_HELLO_PATH, {
      headers: { "x-crew-protocol": "2", ...attested("desk", "GET", CREW_HELLO_PATH) },
    }))!;
    expect(res.status).toBe(401);
  });
});

// ── The standby half: the pairing sync and the takeover exchange (RFC §6.5, §7) ───────────────────

describe("POST /crew/v1/pairing — the lead syncs its registry to the DEPUTY only (RFC §6.5)", () => {
  const DEVICE = { label: "phone", tokenHash: "b".repeat(64), createdAt: T0 };
  const body = (over: { crewId?: string; leadMemberId?: string } = {}) => ({
    crewId: CREW.crewId,
    leadMemberId: "desk",
    devices: [DEVICE],
    ...over,
  });

  /** A peer of `desk` holding the warrant that names IT — i.e. this crew's deputy. */
  function deputy() {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "laptop" })] }), "laptop", T0)!.result;
    return peerStore({ warrant: { warrant: w, deputyCertPem: material("laptop").certPem } });
  }

  function router(
    h: ReturnType<typeof harness>,
    over: { warrantsSelf?: boolean; own?: string[]; digest?: string; clash?: string[] } = {},
  ) {
    const synced: unknown[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0,
      standby: {
        warrantsSelf: () => over.warrantsSelf ?? true,
        silentForMs: () => 60_000,
        armMs: 30_000,
        collidingLabels: (devices) => devices.filter((d) => (over.own ?? []).includes(d.label)).map((d) => d.label),
        applySync: async (sync) => void synced.push(sync),
        syncedDigest: () => over.digest ?? null,
        syncedCollision: () => over.clash ?? [],
      },
    });
    return { handler, synced };
  }

  test("the deputy's own lead syncs, and only hashes cross", async () => {
    const r = router(harness(deputy()));
    const res = (await call(r.handler, CREW_PAIRING_PATH, post(body())))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ devices: 1, applied: true });
    expect(r.synced).toEqual([{ crewId: CREW.crewId, leadMemberId: "desk", devices: [DEVICE] }]);
  });

  test("a peer that is NOT the deputy refuses the route outright", async () => {
    const h = harness(peerStore());
    const r = router(h, { warrantsSelf: false });
    const res = (await call(r.handler, CREW_PAIRING_PATH, post(body())))!;
    expect(res.status).toBe(401);
    expect(r.synced).toEqual([]);
    expect(h.lines.map((l) => l.action)).toContain("crew.refused");
  });

  test("a build with no standby surface at all refuses it — absent means closed", async () => {
    const h = harness(deputy());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, now: () => T0 });
    expect((await call(handler, CREW_PAIRING_PATH, post(body())))!.status).toBe(401);
  });

  // ── THE LIVE DRILL, THE REVOCATION ─────────────────────────────────────────
  // This route used to `return` a 409 before applying, so the deputy's copy FROZE the moment any
  // label collided — and a device revoked on the lead stayed valid at that machine's standby door for
  // ever. The refusal protected nothing: a sync never touches this collie's own registry.
  test("a LABEL COLLISION still APPLIES the sync — a frozen copy is a revoked credential still live", async () => {
    const r = router(harness(deputy()), { own: ["phone"] });
    const res = (await call(r.handler, CREW_PAIRING_PATH, post(body())))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ devices: 1, applied: true });
    expect(r.synced).toEqual([{ crewId: CREW.crewId, leadMemberId: "desk", devices: [DEVICE] }]);
  });

  test("the collision is REPORTED on the exchange, so the lead sees it while it is true", async () => {
    // Decision 6 intact: refuse and report, never namespace-and-merge — with the refusal at the
    // ADOPTION (the takeover, which `PairingStore.adopt` and the takeover's own pre-flight guard) and
    // the report here, on the answer the lead already reads every sweep.
    const h = harness(deputy());
    const r = router(h, { clash: ["phone"] });
    const hello = (await call(r.handler, CREW_HELLO_PATH, { headers: authed }))!;
    expect(await hello.json()).toMatchObject({ pairingCollision: ["phone"] });
    // …and no finding is an ABSENT field, never an empty one.
    const clean = (await call(router(h).handler, CREW_HELLO_PATH, { headers: authed }))!;
    // An ABSENT key, never an empty list: `hello`'s body is read field-by-field by name, and an empty
    // array would be a finding with nothing in it for `crew status` to name.
    expect(await clean.text()).not.toContain("pairingCollision");
  });

  test("a sync for another crew, or claiming another lead, is a 400 and lands nothing", async () => {
    for (const bent of [body({ crewId: "crew-2" }), body({ leadMemberId: "attic" })]) {
      const r = router(harness(deputy()));
      expect((await call(r.handler, CREW_PAIRING_PATH, post(bent)))!.status).toBe(400);
      expect(r.synced).toEqual([]);
    }
  });

  test("a malformed body is a 400 on an admitted link, and syncs nothing", async () => {
    const r = router(harness(deputy()));
    expect((await call(r.handler, CREW_PAIRING_PATH, post({ devices: [] })))!.status).toBe(400);
    expect(r.synced).toEqual([]);
  });

  test("a LEAD never answers it: it has no lead of its own to have sent it", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "nas" })] }));
    const r = router(h);
    expect((await call(r.handler, CREW_PAIRING_PATH, post(body())))!.status).toBe(401);
  });
});

describe("POST /crew/v1/launchers-copy — the crew's rows reach the DEPUTY only (ADR 0127 point 5)", () => {
  const ROW = { command: "make test", label: "Tests", kind: "command", noPrompts: false, cwd: "~/src/app" };

  /** A peer of `desk` holding the warrant that names IT — i.e. this crew's deputy. */
  function deputy() {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "laptop" })] }), "laptop", T0)!.result;
    return peerStore({ warrant: { warrant: w, deputyCertPem: material("laptop").certPem } });
  }

  function router(h: ReturnType<typeof harness>, over: { warrantsSelf?: boolean; digest?: string | null; keepsNone?: boolean } = {}) {
    const copies: unknown[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0,
      snapshot: () => ownSnapshot(),
      standby: {
        warrantsSelf: () => over.warrantsSelf ?? true,
        silentForMs: () => 60_000,
        armMs: 30_000,
        collidingLabels: () => [],
        applySync: async () => {},
        syncedDigest: () => null,
        syncedCollision: () => [],
        copyDigest: () => over.digest ?? null,
        applyCopy: over.keepsNone === true ? undefined : async (copy) => void copies.push(copy),
      },
    });
    return { handler, copies };
  }

  test("the deputy's own lead sends, and the copy lands with whose rows they are", async () => {
    const r = router(harness(deputy()));
    const res = (await call(r.handler, CREW_LAUNCHERS_COPY_PATH, post({ rows: [ROW] })))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rows: 1, applied: true });
    expect(r.copies).toEqual([{ from: "desk", crewId: CREW.crewId, rows: [ROW] }]);
  });

  test("a peer that is NOT the deputy refuses it, and keeps nothing", async () => {
    const h = harness(peerStore());
    const r = router(h, { warrantsSelf: false });
    expect((await call(r.handler, CREW_LAUNCHERS_COPY_PATH, post({ rows: [ROW] })))!.status).toBe(401);
    expect(r.copies).toEqual([]);
    expect(h.lines.map((l) => l.action)).toContain("crew.refused");
  });

  test("a build that keeps no copy refuses it like any non-deputy", async () => {
    const r = router(harness(deputy()), { keepsNone: true });
    expect((await call(r.handler, CREW_LAUNCHERS_COPY_PATH, post({ rows: [ROW] })))!.status).toBe(401);
  });

  test("a LEAD never answers it: it has no lead of its own to have sent it", async () => {
    const r = router(harness(leadStore({ peers: [member({ memberId: "nas" })] })));
    expect((await call(r.handler, CREW_LAUNCHERS_COPY_PATH, post({ rows: [ROW] })))!.status).toBe(401);
    expect(r.copies).toEqual([]);
  });

  test("a malformed body is a 400 and lands nothing", async () => {
    for (const bent of [{}, { rows: [{ ...ROW, command: "" }] }, { rows: [ROW, ROW] }]) {
      const r = router(harness(deputy()));
      expect((await call(r.handler, CREW_LAUNCHERS_COPY_PATH, post(bent)))!.status).toBe(400);
      expect(r.copies).toEqual([]);
    }
  });

  test("the digest it holds is REPORTED on hello and snapshot, and absent when it holds none", async () => {
    const h = harness(deputy());
    const held = router(h, { digest: "d1" });
    expect(await (await call(held.handler, CREW_HELLO_PATH, { headers: authed }))!.json()).toMatchObject({ launchersDigest: "d1" });
    expect(await (await call(held.handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json()).toMatchObject({ launchersDigest: "d1" });
    const none = router(h);
    expect(await (await call(none.handler, CREW_HELLO_PATH, { headers: authed }))!.text()).not.toContain("launchersDigest");
    expect(await (await call(none.handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.text()).not.toContain("launchersDigest");
  });
});

describe("POST /crew/v1/takeover — the witness question and the re-pin (RFC §7)", () => {
  /** A peer of `desk` that has ANCHORED `nas` as its deputy — the store plus the listener's anchor. */
  function anchoredPeer() {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    return {
      warrant: w,
      data: peerStore({ warrant: { warrant: w, deputyCertPem: material("nas").certPem } }),
      deputyAnchor: { memberId: "nas", certPem: material("nas").certPem },
    };
  }

  const dial = (label: string, path: string, at = T0, to = "laptop") => ({
    [DIAL_HEADER]: signDial(material(label).keyPem, { method: "POST", path, timestamp: at, to }),
    [TIMESTAMP_HEADER]: String(at),
  });

  const asDeputy = <TBody,>(body: TBody, label = "nas", path = CREW_TAKEOVER_PATH): RequestInit => ({
    method: "POST",
    headers: { ...authed, "content-type": "application/json", ...dial(label, path) },
    body: JSON.stringify(body),
  });

  function router(h: ReturnType<typeof harness>, deputyAnchor: { memberId: string; certPem: string }, silent = 60_000) {
    return createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      deputyAnchor,
      now: () => T0,
      standby: {
        warrantsSelf: () => false,
        silentForMs: () => silent,
        armMs: 30_000,
        collidingLabels: () => [],
        applySync: async () => {},
        syncedDigest: () => null,
        syncedCollision: () => [],
      },
    });
  }

  test("PROBE while the lead is quiet: a witness, and NOTHING is written", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const before = h.writes();
    const res = (await call(router(h, deputyAnchor), CREW_TAKEOVER_PATH, asDeputy({ warrant })))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, witness: "silent", lastDialledAgoMs: 60_000 });
    expect(h.writes()).toBe(before);
    expect(h.data().lead!.memberId).toBe("desk");
  });

  test("PROBE while the lead is calling: lead_is_alive — the answer that aborts a takeover", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(router(h, deputyAnchor, 2000), CREW_TAKEOVER_PATH, asDeputy({ warrant })))!;
    expect(await res.json()).toEqual({ ok: false, code: "lead_is_alive", lastDialledAgoMs: 2000 });
    expect(h.data().lead!.memberId).toBe("desk");
  });

  test("an ABSENT phase is a probe: a commit must be asked for explicitly", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(router(h, deputyAnchor), CREW_TAKEOVER_PATH, asDeputy({ warrant, address: "nas:1" })))!;
    expect(await res.json()).toMatchObject({ witness: "silent" });
    expect(h.data().lead!.memberId).toBe("desk");
  });

  test("COMMIT re-pins the lead to the anchored certificate and says a restart is required", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(
      router(h, deputyAnchor),
      CREW_TAKEOVER_PATH,
      asDeputy({ warrant, phase: "commit", address: "nas.example:8787" }),
    ))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, adopted: true, restartRequired: true, generation: 1 });
    const after = h.data();
    expect(after.lead).toMatchObject({ memberId: "nas", certPem: material("nas").certPem, address: "nas.example:8787" });
    expect(after.crew).toEqual(data.crew);
    expect(h.lines.map((l) => l.action)).toContain("crew.takeover.adopted");
  });

  test("a COMMIT with no address is a 400 — a peer must know where to dial its new lead", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const before = h.writes();
    const res = (await call(router(h, deputyAnchor), CREW_TAKEOVER_PATH, asDeputy({ warrant, phase: "commit" })))!;
    expect(res.status).toBe(400);
    expect(h.writes()).toBe(before);
  });

  test("the WRONG DEPUTY presenting a valid warrant is refused, and writes nothing", async () => {
    // `attic` is anchored here (say the operator moved the designation) but the warrant names `nas`.
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    const h = harness(peerStore({ warrant: { warrant: w, deputyCertPem: material("attic").certPem } }));
    const anchor = { memberId: "attic", certPem: material("attic").certPem };
    const res = (await call(
      router(h, anchor),
      CREW_TAKEOVER_PATH,
      asDeputy({ warrant: w, phase: "commit", address: "x:1" }, "attic"),
    ))!;
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("different machine") });
    expect(h.data().lead!.memberId).toBe("desk");
  });

  test("a BAD SIGNATURE is the uniform 401, not a sentence", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const bent = { ...warrant, generation: 7 };
    const res = (await call(router(h, deputyAnchor), CREW_TAKEOVER_PATH, asDeputy({ warrant: bent })))!;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  test("an UNATTESTED dial never reaches the route at all", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(router(h, deputyAnchor), CREW_TAKEOVER_PATH, post({ warrant })))!;
    expect(res.status).toBe(401);
  });

  test("a MEMBER (this peer's own lead) is refused on it — the route is the deputy's", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(
      router(h, deputyAnchor),
      CREW_TAKEOVER_PATH,
      { ...asDeputy({ warrant }, "desk"), headers: { ...authed, "content-type": "application/json", ...dial("desk", CREW_TAKEOVER_PATH) } },
    ))!;
    expect(res.status).toBe(401);
  });

  test("RFC §9's reconciliation: the same decision, on /crew/v1/warrant, from a deputy-admitted caller", async () => {
    const { data, warrant, deputyAnchor } = anchoredPeer();
    const h = harness(data);
    const res = (await call(
      router(h, deputyAnchor),
      CREW_WARRANT_PATH,
      asDeputy({ warrant, address: "nas.example:8787" }, "nas", CREW_WARRANT_PATH),
    ))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, adopted: true });
    expect(h.data().lead!.memberId).toBe("nas");
  });

  test("at a collie that still LEADS, a probe answers lead_is_alive and a commit deposes it (§18.12)", async () => {
    const base = leadStore({ peers: [member({ memberId: "nas" }), member({ memberId: "attic" })] });
    const minted = mintWarrant(base, "nas", T0)!;
    const signedTakeover = <TBody,>(body: TBody) => signedPost("nas", CREW_TAKEOVER_PATH, body, T0 + 1);

    // A probe: the recipient IS the lead and it IS answering, which is exactly the honest answer.
    const probe = harness(minted.next);
    const probed = (await call(
      createCrewRouter({ store: probe.store, audit: probe.audit, now: () => T0 + 1 }),
      CREW_TAKEOVER_PATH,
      signedTakeover({ warrant: minted.result }),
    ))!;
    expect(await probed.json()).toEqual({ ok: false, code: "lead_is_alive", lastDialledAgoMs: 0 });
    expect(probe.data().lead).toBeNull();

    // A commit: the same proof, the same self-heal `/crew/v1/warrant` performs.
    const h = harness(minted.next);
    const res = (await call(
      createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 + 1 }),
      CREW_TAKEOVER_PATH,
      signedTakeover({ warrant: minted.result, phase: "commit" }),
    ))!;
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ deposed: "desk", lead: "nas", outcome: "healed" });
    expect(h.data().lead!.memberId).toBe("nas");
    expect(h.data().peers).toEqual([]);
  });
});

// ── Version negotiation: version 2 must say so, on every request ────────────
describe("version negotiation", () => {
  const nas = member({ memberId: "nas" });

  // The rule `parseProtocolHeader` was written for, asserted at the router: an ABSENT header is a
  // refusal and never a default, so a client that forgets it is told rather than admitted.
  test("a request on /crew/v1 without X-Crew-Protocol is refused, not defaulted", async () => {
    const h = harness(leadStore({ peers: [nas] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const res = (await call(handler, CREW_HELLO_PATH, {
      headers: {
        authorization: `Bearer ${CREW.secret}`,
        ...signed("nas", "GET", CREW_HELLO_PATH, "", T0),
      },
    }))!;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "crew protocol mismatch",
      code: "protocol_mismatch",
      expected: 2,
      received: null,
    });
  });
});

describe("POST /crew/v1/walky — a member hands its lead a message (§21)", () => {
  const receipt: WalkyReceipt = { id: "wt_aaaaaaaaaaa1", target: "desk/w1:p1", state: "accepted", verified: "origin", at: T0, by: "desk" };

  function walkyRig(answer: CrewAnswer = { status: 200, body: { receipts: [receipt] } }) {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: { body: JsonValue | undefined; member: string }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      walky: {
        fromMember: async (body, from) => {
          seen.push({ body, member: from.memberId });
          return answer;
        },
      },
    });
    return { h, handler, seen };
  }

  test("a signed request from a pinned member reaches the walky handler as that member, and its receipts come back", async () => {
    const { h, handler, seen } = walkyRig();
    const res = (await call(handler, CREW_WALKY_PATH, signedPost("laptop", CREW_WALKY_PATH, { v: 1, id: "wt_aaaaaaaaaaa1" }, T0)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ receipts: [receipt] });
    expect(seen).toEqual([{ body: { v: 1, id: "wt_aaaaaaaaaaa1" }, member: "laptop" }]);
    // Not a membership route: the replay floor is not advanced and the store is not written.
    expect(h.data().peers[0]!.signedAt).toBe(0);
    expect(h.writes()).toBe(0);
  });

  test("a replay is admitted again inside the window and answered by the handler: the message id dedupes", async () => {
    const { h, handler, seen } = walkyRig();
    const init = () => signedPost("laptop", CREW_WALKY_PATH, { id: "wt_aaaaaaaaaaa1" }, T0);
    expect((await call(handler, CREW_WALKY_PATH, init()))!.status).toBe(200);
    expect((await call(handler, CREW_WALKY_PATH, init()))!.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(h.data().peers[0]!.signedAt).toBe(0);
  });

  test("a bad signature, an unknown member and an unsigned request are the uniform 401, and reach no handler", async () => {
    const { handler, seen } = walkyRig();
    const forged = signedPost("laptop", CREW_WALKY_PATH, { id: "wt_aaaaaaaaaaa1" }, T0);
    const tampered: RequestInit = { ...forged, body: JSON.stringify({ id: "wt_bbbbbbbbbbb1" }) };
    for (const init of [tampered, signedPost("stranger", CREW_WALKY_PATH, {}, T0), post({})]) {
      const res = (await call(handler, CREW_WALKY_PATH, init))!;
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    expect(seen).toEqual([]);
  });

  test("a message the handler cannot verify is the same uniform 401, audited as a refusal", async () => {
    const { h, handler } = walkyRig({ status: 401, body: { error: "unauthorized" } });
    const res = (await call(handler, CREW_WALKY_PATH, signedPost("laptop", CREW_WALKY_PATH, {}, T0)))!;
    expect(res.status).toBe(401);
    expect(res.headers.get("x-crew-protocol")).toBeNull();
    expect(h.lines.some((line) => line.action === "crew.refused")).toBe(true);
  });

  test("a collie that does not lead answers 404, even to its own lead", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, walky: { fromMember: async () => ({ status: 200, body: { receipts: [] } }) } });
    const res = (await call(handler, CREW_WALKY_PATH, post({})))!;
    expect(res.status).toBe(404);
  });
});

describe("POST /crew/v1/walky/who — a member asks its lead for the crew's panes (§21, M98)", () => {
  const target = { address: "desk/w1:p1#d1d1", memberId: "desk", machine: "desk", harness: "claude", label: "repo#main", state: "idle", space: { key: "api", named: true, label: "api" } };

  function whoRig() {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    let asked = 0;
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      walky: {
        who: () => {
          asked += 1;
          return { status: 200, body: { targets: [target] } };
        },
      },
    });
    return { h, handler, asked: () => asked };
  }

  test("a signed request from a pinned member is answered with the lead's list, and writes nothing", async () => {
    const { h, handler } = whoRig();
    const res = (await call(handler, CREW_WALKY_WHO_PATH, signedPost("laptop", CREW_WALKY_WHO_PATH, {}, T0)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ targets: [target] });
    // A read: the replay floor is not advanced and the store is not written.
    expect(h.data().peers[0]!.signedAt).toBe(0);
    expect(h.writes()).toBe(0);
  });

  test("a bad signature, an unknown member and an unsigned request are the uniform 401, and the handler is not asked", async () => {
    const { handler, asked } = whoRig();
    const forged = signedPost("laptop", CREW_WALKY_WHO_PATH, {}, T0);
    const tampered: RequestInit = { ...forged, body: JSON.stringify({ more: 1 }) };
    for (const init of [tampered, signedPost("stranger", CREW_WALKY_WHO_PATH, {}, T0), post({})]) {
      const res = (await call(handler, CREW_WALKY_WHO_PATH, init))!;
      expect(res.status).toBe(401);
    }
    expect(asked()).toBe(0);
  });

  test("a collie that does not lead answers 404, even to its own lead", async () => {
    const h = harness(peerStore());
    const handler = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true, walky: { who: () => ({ status: 200, body: { targets: [] } }) } });
    expect((await call(handler, CREW_WALKY_WHO_PATH, post({})))!.status).toBe(404);
  });

  test("a build without the handler answers 404 to a signed member, as a lead before 1.29.0 does", async () => {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, walky: { fromMember: async () => ({ status: 200, body: { receipts: [] } }) } });
    expect((await call(handler, CREW_WALKY_WHO_PATH, signedPost("laptop", CREW_WALKY_WHO_PATH, {}, T0)))!.status).toBe(404);
  });
});

describe("the walky report rides the snapshot answer (§21)", () => {
  const receipt: WalkyReceipt = { id: "wt_aaaaaaaaaaa1", target: "laptop/w1:p9", state: "delivered", verified: "lead", at: T0, by: "laptop" };

  test("the report sits beside the body with its cursor, an empty one is omitted, and the lead's ack reaches it first", async () => {
    const h = harness(peerStore());
    const acks: (string | null)[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      snapshot: () => ownSnapshot(),
      walky: {
        report: (ack) => {
          acks.push(ack);
          return ack === "0a1b2c3d.1" ? null : { receipts: [receipt], cursor: "0a1b2c3d.1" };
        },
      },
    });
    const first = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: authed }))!.json();
    expect(first).toMatchObject({ bridge: "connected", walky: { receipts: [receipt], cursor: "0a1b2c3d.1" } });
    // The header's name is matched in any case, as HTTP says.
    const second = await (await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "x-crew-walky-ack": "0a1b2c3d.1" } }))!.json();
    expect(second).not.toHaveProperty("walky");
    await call(handler, CREW_SNAPSHOT_PATH, { headers: { ...authed, "X-Crew-Walky-Ack": "  " } });
    expect(acks).toEqual([null, "0a1b2c3d.1", null]);
  });
});

describe("POST /crew/v1/walky/outcomes — the lead hands a member its outcomes (§21, added 2026-10-18)", () => {
  const receipt: WalkyReceipt = { id: "wt_aaaaaaaaaaa1", target: "other/w1:p9", state: "delivered", verified: "origin", at: T0, by: "other" };

  function outcomesRig(store: TrustStoreData, answer: CrewAnswer = { status: 200, body: { written: 1 } }) {
    const h = harness(store);
    const seen: { body: JsonValue | undefined; from: string }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0,
      walky: {
        outcomes: (body, from) => {
          seen.push({ body, from });
          return answer;
        },
      },
    });
    return { h, handler, seen };
  }

  test("a member takes it from its lead and answers the count", async () => {
    const { handler, seen } = outcomesRig(peerStore());
    const res = (await call(handler, CREW_WALKY_OUTCOMES_PATH, post({ receipts: [receipt] })))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ written: 1 });
    // SAFETY: `JSON.parse` output IS a JsonValue by construction.
    expect(seen).toEqual([{ body: JSON.parse(JSON.stringify({ receipts: [receipt] })) as JsonValue, from: "desk" }]);
  });

  test("a refusal from the handler is the uniform 401, audited; a 400 says why", async () => {
    const refused = outcomesRig(peerStore(), { status: 401, body: { error: "unauthorized" } });
    const res = (await call(refused.handler, CREW_WALKY_OUTCOMES_PATH, post({ receipts: [] })))!;
    expect(res.status).toBe(401);
    expect(res.headers.get("x-crew-protocol")).toBeNull();
    expect(refused.h.lines.some((line) => line.action === "crew.refused")).toBe(true);
    const malformed = outcomesRig(peerStore(), { status: 400, body: { error: "an outcomes push needs a `receipts` list" } });
    const bad = (await call(malformed.handler, CREW_WALKY_OUTCOMES_PATH, post({})))!;
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "an outcomes push needs a `receipts` list" });
  });

  test("a lead never reaches the handler, and a member build that does not wire it answers 404", async () => {
    // A lead never takes it: a lead admits a member only by §8.6's signature, which this lead → peer
    // route does not carry, so even a member's signed request is the uniform 401 and reaches nothing.
    const h0 = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: JsonValue[] = [];
    const lead = createCrewRouter({ store: h0.store, audit: h0.audit, now: () => T0, walky: { outcomes: (body) => (seen.push(body ?? null), { status: 200, body: { written: 0 } }) } });
    expect((await call(lead, CREW_WALKY_OUTCOMES_PATH, signedPost("laptop", CREW_WALKY_OUTCOMES_PATH, { receipts: [] }, T0)))!.status).toBe(401);
    expect(seen).toEqual([]);
    const h = harness(peerStore());
    const unwired = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    expect((await call(unwired, CREW_WALKY_OUTCOMES_PATH, post({ receipts: [] })))!.status).toBe(404);
  });
});

describe("POST /crew/v1/tricks/inputs — the lead reads a trick's inputs on a member (§23, added in 1.29.0)", () => {
  const ask = { trick: "todo", run: "r1", globs: ["TODO.md"], panes: ["%1"] };

  function inputsRig(store: TrustStoreData, answer: { status: number; body: JsonValue } = { status: 200, body: { panes: [] } }, deputyAnchor?: { memberId: string; certPem: string }) {
    const h = harness(store);
    const seen: (JsonValue | undefined)[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      deputyAnchor,
      now: () => T0,
      tricks: {
        inputs: async (body) => {
          seen.push(body);
          return answer;
        },
      },
    });
    return { h, handler, seen };
  }

  test("a member answers its own lead, and passes the handler's status through (403 when its trick reads are off)", async () => {
    const { handler, seen } = inputsRig(peerStore(), { status: 200, body: { panes: [{ pane: "%1", state: "ok", files: [] }] } });
    const res = (await call(handler, CREW_TRICKS_INPUTS_PATH, post(ask)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("x-crew-protocol")).toBe("2");
    expect(await res.json()).toEqual({ panes: [{ pane: "%1", state: "ok", files: [] }] });
    // SAFETY: `JSON.parse` output IS a JsonValue by construction.
    expect(seen).toEqual([JSON.parse(JSON.stringify(ask)) as JsonValue]);
    const off = inputsRig(peerStore(), { status: 403, body: { error: "trick reads are off on this machine", code: "trick_reads_off" } });
    const refused = (await call(off.handler, CREW_TRICKS_INPUTS_PATH, post(ask)))!;
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "trick_reads_off" });
  });

  test("a body over 256 KiB is refused with 413 before the handler sees it", async () => {
    const { handler, seen } = inputsRig(peerStore());
    const big = { ...ask, run: "x".repeat(300 * 1024) };
    const res = (await call(handler, CREW_TRICKS_INPUTS_PATH, post(big)))!;
    expect(res.status).toBe(413);
    expect(seen).toEqual([]);
  });

  test("who may ask: never a lead, never a member's signature, never the deputy this listener anchors; an unwired member answers 404", async () => {
    // A lead has no lead: a member's signed request (the only way a lead admits one) reaches nothing.
    const h0 = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: (JsonValue | undefined)[] = [];
    const lead = createCrewRouter({ store: h0.store, audit: h0.audit, now: () => T0, tricks: { inputs: async (body) => (seen.push(body), { status: 200, body: { panes: [] } }) } });
    expect((await call(lead, CREW_TRICKS_INPUTS_PATH, signedPost("laptop", CREW_TRICKS_INPUTS_PATH, ask, T0)))!.status).toBe(401);
    expect(seen).toEqual([]);
    // A deputy this peer anchored dials it with its own attestation: admitted as "nas", not the lead, so refused.
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "nas" })] }), "nas", T0)!.result;
    const anchored = inputsRig(peerStore({ warrant: { warrant: w, deputyCertPem: material("nas").certPem } }), undefined, { memberId: "nas", certPem: material("nas").certPem });
    const dialled = {
      method: "POST",
      headers: {
        ...authed,
        "content-type": "application/json",
        [DIAL_HEADER]: signDial(material("nas").keyPem, { method: "POST", path: CREW_TRICKS_INPUTS_PATH, timestamp: T0, to: "laptop" }),
        [TIMESTAMP_HEADER]: String(T0),
      },
      body: JSON.stringify(ask),
    };
    expect((await call(anchored.handler, CREW_TRICKS_INPUTS_PATH, dialled))!.status).toBe(401);
    expect(anchored.seen).toEqual([]);
    expect(anchored.h.lines.some((line) => line.action === "crew.refused")).toBe(true);
    // No secret: the uniform 401 before routing.
    const { handler, seen: none } = inputsRig(peerStore());
    expect((await call(handler, CREW_TRICKS_INPUTS_PATH, { method: "POST", headers: { "x-crew-protocol": "2" }, body: JSON.stringify(ask) }))!.status).toBe(401);
    expect(none).toEqual([]);
    // A member build that does not wire it: 404, which the lead reads as an older member.
    const h = harness(peerStore());
    const unwired = createCrewRouter({ store: h.store, audit: h.audit, transportPinned: true });
    expect((await call(unwired, CREW_TRICKS_INPUTS_PATH, post(ask)))!.status).toBe(404);
  });
});

describe("signed body caps — a body over its route's cap is refused before it is read (§8.6, added in 1.29.0)", () => {
  /** A body whose bytes are counted as they are pulled: the proof that a refused one was never read. */
  interface CountedBody {
    readonly stream: ReadableStream<Uint8Array>;
    readonly pulled: () => number;
  }

  function counted(bytes: Uint8Array, chunk = 16 * 1024): CountedBody {
    let offset = 0;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (offset >= bytes.length) {
            controller.close();
            return;
          }
          const next = bytes.subarray(offset, offset + chunk);
          offset += next.length;
          pulled += next.length;
          controller.enqueue(next);
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, pulled: () => pulled };
  }

  function capRig() {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: string[] = [];
    const answer = (route: string) => (body: JsonValue | undefined): HillCrewAnswer => {
      seen.push(`${route}:${JSON.stringify(body).length}`);
      return { status: 200, body: { ok: true } };
    };
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      walky: {
        fromMember: async (body) => {
          seen.push(`walky:${JSON.stringify(body).length}`);
          return { status: 200, body: { receipts: [] } };
        },
      },
      hill: { media: answer("media"), post: answer("post"), op: answer("op") },
    });
    return { h, handler, seen };
  }

  test("every signable route has a cap, and the routes of §22 have theirs", () => {
    for (const path of [CREW_LEAVE_PATH, CREW_HELLO_PATH, CREW_LEAD_PATH, CREW_WARRANT_PATH, CREW_TAKEOVER_PATH, CREW_WALKY_PATH, CREW_WALKY_WHO_PATH]) {
      expect(SIGNED_BODY_CAPS.get(path)).toBeGreaterThanOrEqual(64 * 1024);
    }
    expect(SIGNED_BODY_CAPS.get(CREW_HILL_MEDIA_PATH)).toBe(3 * 1024 * 1024);
    expect(SIGNED_BODY_CAPS.get(CREW_HILL_POST_PATH)).toBe(64 * 1024);
    expect(SIGNED_BODY_CAPS.get(CREW_HILL_OP_PATH)).toBe(4 * 1024);
    expect(SIGNED_BODY_CAPS.get(CREW_TRICKS_PROPOSE_PATH)).toBe(8 * 1024 * 1024);
    expect(SIGNED_BODY_CAPS.size).toBe(11);
  });

  test("a declared Content-Length over the cap is a 413 with its code, and not one byte is pulled", async () => {
    const { h, handler, seen } = capRig();
    const body = counted(new Uint8Array(8 * 1024).fill(0x61));
    const url = new URL(`https://peer.example${CREW_HILL_OP_PATH}`);
    const req = new Request(url, {
      method: "POST",
      headers: { ...authed, "content-type": "application/json", "content-length": String(8 * 1024), ...signed("laptop", "POST", CREW_HILL_OP_PATH, "{}", T0) },
      body: body.stream,
    });
    const res = (await handler(req, url))!;
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: BODY_TOO_LARGE });
    expect(body.pulled()).toBe(0);
    expect(seen).toEqual([]);
    expect(h.lines.some((line) => line.action === "crew.refused" && line.detail?.factor === "body-too-large")).toBe(true);
  });

  test("a body with no declared length is read only to its cap, then refused: the stream is not drained", async () => {
    const { handler, seen } = capRig();
    const body = counted(new Uint8Array(64 * 1024).fill(0x61), 1024);
    const url = new URL(`https://peer.example${CREW_HILL_OP_PATH}`);
    const req = new Request(url, {
      method: "POST",
      headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_HILL_OP_PATH, "{}", T0) },
      body: body.stream,
    });
    req.headers.delete("content-length");
    const res = (await handler(req, url))!;
    expect(res.status).toBe(413);
    expect(body.pulled()).toBeLessThanOrEqual(4 * 1024 + 1024);
    expect(seen).toEqual([]);
  });

  test("an unsigned request is not read for a signature at all, and stays the uniform 401", async () => {
    const { handler, seen } = capRig();
    const res = (await call(handler, CREW_HILL_OP_PATH, post({ pad: "a".repeat(8 * 1024) })))!;
    expect(res.status).toBe(401);
    expect(seen).toEqual([]);
  });

  test("the largest walky talky message, with its space line and every label at its maximum, passes the cap and reaches the handler whole", async () => {
    const { handler, seen } = capRig();
    // The worst case as JSON writes it: every character an escaped control character (six bytes each),
    // which a cleaned message never carries, so a real one is smaller still.
    const worst = (length: number): string => "\u0001".repeat(length);
    const message = {
      v: 1,
      id: "wt_aaaaaaaaaaa1",
      kind: "say",
      from: {
        memberId: "laptop",
        address: "laptop/w1:p1#aaaa",
        harness: worst(WALKY_HARNESS_MAX),
        label: worst(WALKY_LABEL_MAX),
        space: { key: worst(WALKY_SPACE_MAX), named: true, label: worst(WALKY_SPACE_MAX) },
      },
      to: "desk/w1:p1#bbbb",
      replyTo: "laptop/w1:p1#aaaa",
      at: T0,
      body: worst(WALKY_BODY_MAX),
      wake: true,
      outside: true,
      signer: "laptop",
      signature: "A".repeat(200),
    };
    const json = JSON.stringify(message);
    expect(Buffer.byteLength(json)).toBeGreaterThan(6 * WALKY_BODY_MAX);
    const res = (await call(handler, CREW_WALKY_PATH, {
      method: "POST",
      headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_WALKY_PATH, json, T0) },
      body: json,
    }))!;
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(Buffer.byteLength(json)).toBeLessThan(SIGNED_BODY_CAPS.get(CREW_WALKY_PATH)!);
  });

  test("a junk signature without the crew secret is refused before one byte of the body is read", async () => {
    const { h, handler, seen } = capRig();
    const wrongSecret = { "x-crew-protocol": "2", authorization: "Bearer not-the-secret" } satisfies HeadersInit;
    const noSecret = { "x-crew-protocol": "2" } satisfies HeadersInit;
    for (const headers of [wrongSecret, noSecret]) {
      const body = counted(new Uint8Array(2 * 1024 * 1024).fill(0x61));
      const url = new URL(`https://peer.example${CREW_HILL_MEDIA_PATH}`);
      const req = new Request(url, { method: "POST", headers: { ...headers, "content-type": "application/json", [SIGNATURE_HEADER]: "AAAA", [TIMESTAMP_HEADER]: String(T0) }, body: body.stream });
      const res = (await handler(req, url))!;
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
      expect(body.pulled()).toBe(0);
    }
    expect(seen).toEqual([]);
    expect(h.lines.filter((line) => line.action === "crew.refused" && line.detail?.factor === "secret")).toHaveLength(2);
  });

  test("with the secret, a timestamp that is no timestamp is refused before the body is read too", async () => {
    const { handler, seen } = capRig();
    const body = counted(new Uint8Array(1024 * 1024).fill(0x61));
    const url = new URL(`https://peer.example${CREW_HILL_MEDIA_PATH}`);
    const req = new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", [SIGNATURE_HEADER]: "AAAA", [TIMESTAMP_HEADER]: "soon" }, body: body.stream });
    expect((await handler(req, url))!.status).toBe(401);
    expect(body.pulled()).toBe(0);
    expect(seen).toEqual([]);
  });

  test("at most four large signed bodies are read at once: a fifth is 503 unread; a small route still goes; the slot comes back", async () => {
    const { h, handler, seen } = capRig();
    const image = JSON.stringify({ sha256: "a".repeat(64), b64: Buffer.alloc(1024).toString("base64") });
    // A body that sends its first byte, then waits for the gate before the rest.
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = (json: string) => {
      const bytes = new TextEncoder().encode(json);
      let sent = false;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(bytes.subarray(0, 1));
            return;
          }
          await gate;
          controller.enqueue(bytes.subarray(1));
          controller.close();
        },
      });
    };
    const media = (body: BodyInit) => {
      const url = new URL(`https://peer.example${CREW_HILL_MEDIA_PATH}`);
      return handler(new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_HILL_MEDIA_PATH, image, T0) }, body }), url);
    };
    const inFlight = Array.from({ length: SIGNED_READS_MAX }, () => media(held(image)));
    await Bun.sleep(20);
    const fifth = counted(new TextEncoder().encode(image));
    const busy = (await media(fifth.stream))!;
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("1");
    expect(await busy.json()).toMatchObject({ code: SIGNED_READS_BUSY });
    expect(fifth.pulled()).toBe(0);
    expect(h.lines.some((line) => line.action === "crew.refused" && line.detail?.factor === "signed-reads-busy")).toBe(true);
    // A route with a small cap is not counted.
    expect((await call(handler, CREW_HILL_OP_PATH, signedPost("laptop", CREW_HILL_OP_PATH, { op: "list" }, T0)))!.status).toBe(200);
    open();
    for (const res of await Promise.all(inFlight)) expect(res!.status).toBe(200);
    expect((await media(image))!.status).toBe(200);
    expect(seen.filter((entry) => entry.startsWith("media:"))).toHaveLength(SIGNED_READS_MAX + 1);
  });

  test("A5: uploads that fill every media slot never turn away a signed lead, warrant or takeover body", async () => {
    const { handler } = capRig();
    const image = JSON.stringify({ sha256: "a".repeat(64), b64: Buffer.alloc(1024).toString("base64") });
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // A member's uploads that send one byte, then stall: they hold every media slot.
    const stalled = (json: string) => {
      const bytes = new TextEncoder().encode(json);
      let sent = false;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(bytes.subarray(0, 1));
            return;
          }
          await gate;
          controller.enqueue(bytes.subarray(1));
          controller.close();
        },
      });
    };
    const media = (body: BodyInit) => {
      const url = new URL(`https://peer.example${CREW_HILL_MEDIA_PATH}`);
      return handler(new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_HILL_MEDIA_PATH, image, T0) }, body }), url);
    };
    const inFlight = Array.from({ length: SIGNED_MEDIA_READS_MAX }, () => media(stalled(image)));
    await Bun.sleep(20);
    expect((await media(image))!.status).toBe(503);
    // The lead's own crew routes still read their bodies; whatever they answer, it is not "busy".
    for (const path of [CREW_LEAD_PATH, CREW_WARRANT_PATH, CREW_TAKEOVER_PATH]) {
      const res = (await call(handler, path, signedPost("laptop", path, { lead: { memberId: "laptop" } }, T0)))!;
      expect(res.status).not.toBe(503);
      expect(await res.text()).not.toContain(SIGNED_READS_BUSY);
    }
    open();
    for (const res of await Promise.all(inFlight)) expect(res!.status).toBe(200);
  });

  test("A5: an upload that breaks off half way gives its slot back and is answered, not thrown", async () => {
    const { handler, seen } = capRig();
    const image = JSON.stringify({ sha256: "a".repeat(64), b64: Buffer.alloc(1024).toString("base64") });
    const broken = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(image.slice(0, 1)));
          controller.error(new Error("connection reset"));
        },
      });
    const media = (body: BodyInit) => {
      const url = new URL(`https://peer.example${CREW_HILL_MEDIA_PATH}`);
      return handler(new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_HILL_MEDIA_PATH, image, T0) }, body }), url);
    };
    for (let i = 0; i < SIGNED_MEDIA_READS_MAX + 2; i += 1) {
      const res = (await media(broken()))!;
      expect(res.status).toBe(400);
    }
    expect((await media(image))!.status).toBe(200);
    expect(seen.filter((entry) => entry.startsWith("media:"))).toHaveLength(1);
  });

  test("an image at the hill's 2 MB limit, written as base64, passes the media cap", async () => {
    const { handler, seen } = capRig();
    const image = { sha256: "a".repeat(64), b64: Buffer.alloc(2 * 1024 * 1024).toString("base64") };
    const res = (await call(handler, CREW_HILL_MEDIA_PATH, signedPost("laptop", CREW_HILL_MEDIA_PATH, image, T0)))!;
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
  });
});

describe("POST /crew/v1/hill/* — a member's Decision on its lead's Hill (§22, added in 1.29.0)", () => {
  function hillRig(answer: HillCrewAnswer = { status: 200, body: { ok: true } }) {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: { route: string; body: JsonValue | undefined; member: string }[] = [];
    const handle = (route: string) => (body: JsonValue | undefined, from: { memberId: string }): HillCrewAnswer => {
      seen.push({ route, body, member: from.memberId });
      return answer;
    };
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0, hill: { media: handle("media"), post: handle("post"), op: handle("op") } });
    return { h, handler, seen };
  }

  test("a signed member reaches each route as itself, the body as sent; nothing is written and no floor moves", async () => {
    const { h, handler, seen } = hillRig();
    for (const path of [CREW_HILL_MEDIA_PATH, CREW_HILL_POST_PATH, CREW_HILL_OP_PATH]) {
      const res = (await call(handler, path, signedPost("laptop", path, { from: { address: "desk/w1:p1" } }, T0)))!;
      expect(res.status).toBe(200);
      expect(res.headers.get("x-crew-protocol")).toBe("2");
    }
    // The member is the signer's, whatever the body names.
    expect(seen.map((s) => [s.route, s.member])).toEqual([
      ["media", "laptop"],
      ["post", "laptop"],
      ["op", "laptop"],
    ]);
    expect(seen[1]!.body).toEqual({ from: { address: "desk/w1:p1" } });
    expect(h.data().peers[0]!.signedAt).toBe(0);
    expect(h.writes()).toBe(0);
  });

  test("a bad signature, an unknown member and an unsigned request are the uniform 401, and reach no handler", async () => {
    const { handler, seen } = hillRig();
    const forged = signedPost("laptop", CREW_HILL_POST_PATH, { a: 1 }, T0);
    const tampered: RequestInit = { ...forged, body: JSON.stringify({ a: 2 }) };
    for (const init of [tampered, signedPost("stranger", CREW_HILL_POST_PATH, {}, T0), post({})]) {
      const res = (await call(handler, CREW_HILL_POST_PATH, init))!;
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    expect(seen).toEqual([]);
  });

  test("a body that names another machine's session (the handler's 401) is the same uniform 401, audited", async () => {
    const { h, handler } = hillRig({ status: 401, body: { error: "unauthorized" } });
    const res = (await call(handler, CREW_HILL_POST_PATH, signedPost("laptop", CREW_HILL_POST_PATH, {}, T0)))!;
    expect(res.status).toBe(401);
    expect(res.headers.get("x-crew-protocol")).toBeNull();
    expect(h.lines.some((line) => line.action === "crew.refused")).toBe(true);
  });

  test("a collie that does not lead answers 404, and so does a lead of this build given no Hill", async () => {
    const peer = harness(peerStore());
    const answer = (): HillCrewAnswer => ({ status: 200, body: {} });
    const asPeer = createCrewRouter({ store: peer.store, audit: peer.audit, transportPinned: true, hill: { media: answer, post: answer, op: answer } });
    expect((await call(asPeer, CREW_HILL_POST_PATH, post({})))!.status).toBe(404);
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const older = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    for (const path of [CREW_HILL_MEDIA_PATH, CREW_HILL_POST_PATH, CREW_HILL_OP_PATH]) {
      expect((await call(older, path, signedPost("laptop", path, {}, T0)))!.status).toBe(404);
    }
  });

  test("a lead before 1.29.0 answers the uniform 401, not 404: a path it does not sign admits no signed member", async () => {
    // A lead before 1.29.0 has the three paths outside its signable set. Its admission ignores the
    // signature on a path it does not sign, so a member (which rides no pinned handshake into the lead)
    // is unknown there: the uniform 401, before any routing. A path this build does not sign stands in.
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const handler = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    const path = "/crew/v1/hill/next";
    const res = (await call(handler, path, signedPost("laptop", path, {}, T0)))!;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(res.headers.get("x-crew-protocol")).toBeNull();
  });
});

describe("POST /crew/v1/tricks/propose: a member hands its lead a trick (§24, added in 1.29.0)", () => {
  function proposeRig(answer: (body: JsonValue | undefined, member: string) => Promise<HillCrewAnswer> = async () => ({ status: 200, body: { ok: true } })) {
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const seen: { body: JsonValue | undefined; member: string }[] = [];
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      now: () => T0,
      proposals: {
        propose: async (body, from) => {
          seen.push({ body, member: from.memberId });
          return await answer(body, from.memberId);
        },
      },
    });
    return { h, handler, seen };
  }

  test("a signed member reaches the handler as itself; no floor moves", async () => {
    const { h, handler, seen } = proposeRig();
    const res = (await call(handler, CREW_TRICKS_PROPOSE_PATH, signedPost("laptop", CREW_TRICKS_PROPOSE_PATH, { requestId: "x", files: [], from: null }, T0)))!;
    expect(res.status).toBe(200);
    expect(seen.map((s) => s.member)).toEqual(["laptop"]);
    expect(h.data().peers[0]!.signedAt).toBe(0);
  });

  test("S3: a signed body with more parts than any trick needs is a 400 before it is parsed", async () => {
    const { handler, seen } = proposeRig();
    const res = (await call(handler, CREW_TRICKS_PROPOSE_PATH, signedPost("laptop", CREW_TRICKS_PROPOSE_PATH, { requestId: "x", files: Array.from({ length: 5000 }, () => 0), from: null }, T0)))!;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: PROPOSE_TOO_MANY_PARTS });
    expect(seen).toEqual([]);
  });

  test("unsigned, forged and unknown callers are the uniform 401; a handler's 401 is too", async () => {
    const { handler, seen } = proposeRig();
    const forged = signedPost("laptop", CREW_TRICKS_PROPOSE_PATH, { a: 1 }, T0);
    for (const init of [{ ...forged, body: JSON.stringify({ a: 2 }) }, signedPost("stranger", CREW_TRICKS_PROPOSE_PATH, {}, T0), post({})]) {
      expect((await call(handler, CREW_TRICKS_PROPOSE_PATH, init))!.status).toBe(401);
    }
    expect(seen).toEqual([]);
    const refusing = proposeRig(async () => ({ status: 401, body: { error: "unauthorized" } }));
    const res = (await call(refusing.handler, CREW_TRICKS_PROPOSE_PATH, signedPost("laptop", CREW_TRICKS_PROPOSE_PATH, {}, T0)))!;
    expect(res.status).toBe(401);
    expect(res.headers.get("x-crew-protocol")).toBeNull();
  });

  test("a body over 8 MiB is refused before it is read", async () => {
    const { handler, seen } = proposeRig();
    const url = new URL(`https://peer.example${CREW_TRICKS_PROPOSE_PATH}`);
    const req = new Request(url, {
      method: "POST",
      headers: { ...authed, "content-type": "application/json", "content-length": String(8 * 1024 * 1024 + 1), ...signed("laptop", "POST", CREW_TRICKS_PROPOSE_PATH, "{}", T0) },
      body: "{}",
    });
    expect((await handler(req, url))!.status).toBe(413);
    expect(seen).toEqual([]);
  });

  test("proposals have their own read count: a third one waits, the Hill's routes do not", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handler } = proposeRig();
    const body = JSON.stringify({ requestId: "x", files: [], from: null });
    const slow = (): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          await gate;
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      });
    const send = (stream: BodyInit) => {
      const url = new URL(`https://peer.example${CREW_TRICKS_PROPOSE_PATH}`);
      return handler(new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_TRICKS_PROPOSE_PATH, body, T0) }, body: stream }), url);
    };
    const inFlight = Array.from({ length: SIGNED_PROPOSE_READS_MAX }, () => send(slow()));
    await Bun.sleep(20);
    const busy = (await send(body))!;
    expect(busy.status).toBe(503);
    release();
    for (const res of await Promise.all(inFlight)) expect(res!.status).toBe(200);
    expect((await send(body))!.status).toBe(200);
  });

  test("a body that stalls past its time gives its slot back and is a 400, not a hang", async () => {
    expect(PROPOSE_READ_MS).toBe(60_000);
    const { handler, seen } = proposeRig();
    const url = new URL(`https://peer.example${CREW_TRICKS_PROPOSE_PATH}`);
    const realTimeout = globalThis.setTimeout;
    // The read's timer fires at once; every other timer keeps its time.
    // SAFETY: the wrapper takes and passes the same arguments as setTimeout and answers its handle.
    globalThis.setTimeout = ((fn: () => void, ms?: number) => realTimeout(fn, ms === PROPOSE_READ_MS ? 5 : ms)) as typeof setTimeout;
    try {
      const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) });
      const res = (await handler(new Request(url, { method: "POST", headers: { ...authed, "content-type": "application/json", ...signed("laptop", "POST", CREW_TRICKS_PROPOSE_PATH, "{}", T0) }, body: stalled }), url))!;
      expect(res.status).toBe(400);
    } finally {
      globalThis.setTimeout = realTimeout;
    }
    expect(seen).toEqual([]);
  });

  test("a collie that does not lead, and a lead given no proposals, answer 404", async () => {
    const peer = harness(peerStore());
    const asPeer = createCrewRouter({ store: peer.store, audit: peer.audit, transportPinned: true, proposals: { propose: async () => ({ status: 200, body: {} }) } });
    expect((await call(asPeer, CREW_TRICKS_PROPOSE_PATH, post({})))!.status).toBe(404);
    const h = harness(leadStore({ peers: [member({ memberId: "laptop" })] }));
    const older = createCrewRouter({ store: h.store, audit: h.audit, now: () => T0 });
    expect((await call(older, CREW_TRICKS_PROPOSE_PATH, signedPost("laptop", CREW_TRICKS_PROPOSE_PATH, {}, T0)))!.status).toBe(404);
  });
});

describe("POST /crew/v1/tricks-copy — the lead's tricks reach the DEPUTY only, as inert bytes (§25)", () => {
  /** A peer of `desk` holding the warrant that names IT — i.e. this crew's deputy. */
  function deputy() {
    const w = mintWarrant(leadStore({ peers: [member({ memberId: "laptop" })] }), "laptop", T0)!.result;
    return peerStore({ warrant: { warrant: w, deputyCertPem: material("laptop").certPem } });
  }

  function router(h: ReturnType<typeof harness>, over: { warrantsSelf?: boolean; keepsNone?: boolean } = {}) {
    const seen: { path: string; from: string; crewId: string }[] = [];
    const carry: StandbyCarrySurface = {
      report: () => ({ tricksDigest: "d".repeat(64), tricksSeq: 3, tricksNeed: 0 }),
      handle: async (path, ctx) => {
        seen.push({ path, from: ctx.from, crewId: ctx.crewId });
        return { status: 200, body: { applied: true } };
      },
    };
    const handler = createCrewRouter({
      store: h.store,
      audit: h.audit,
      transportPinned: true,
      now: () => T0,
      snapshot: () => ownSnapshot(),
      standby: {
        warrantsSelf: () => over.warrantsSelf ?? true,
        silentForMs: () => 60_000,
        armMs: 30_000,
        collidingLabels: () => [],
        applySync: async () => {},
        syncedDigest: () => null,
        syncedCollision: () => [],
        carry: over.keepsNone === true ? undefined : carry,
      },
    });
    return { handler, seen };
  }

  const PATHS = [CREW_TRICKS_COPY_PATH, CREW_TRICKS_COPY_CODE_PATH, CREW_TRICKS_COPY_STATE_PATH, CREW_HILL_COPY_PATH, CREW_HILL_COPY_MEDIA_PATH];

  test("the deputy's own lead reaches each route, named as the sender with its crew", async () => {
    const r = router(harness(deputy()));
    for (const path of PATHS) expect((await call(r.handler, path, post({ seq: 1 })))!.status).toBe(200);
    expect(r.seen).toEqual(PATHS.map((path) => ({ path, from: "desk", crewId: CREW.crewId })));
  });

  test("a peer that is NOT the deputy, a build that keeps no copy, and a lead all refuse, and nothing is handled", async () => {
    const notDeputy = harness(peerStore());
    const cases = [router(notDeputy, { warrantsSelf: false }), router(harness(deputy()), { keepsNone: true }), router(harness(leadStore({ peers: [member({ memberId: "nas" })] })))];
    for (const r of cases) {
      for (const path of PATHS) expect((await call(r.handler, path, post({ seq: 1 })))!.status).toBe(401);
      expect(r.seen).toEqual([]);
    }
    expect(notDeputy.lines.map((l) => l.action)).toContain("crew.refused");
  });

  test("a caller without the crew secret is refused before anything", async () => {
    const r = router(harness(deputy()));
    const res = (await call(r.handler, CREW_TRICKS_COPY_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))!;
    expect(res.status).toBe(401);
    expect(r.seen).toEqual([]);
  });

  test("a body over its route's cap is a 413, and is not handled", async () => {
    const r = router(harness(deputy()));
    const cap = CARRY_BODY_CAPS.get(CREW_TRICKS_COPY_CODE_PATH) ?? 0;
    expect(cap).toBe(3 * 1024 * 1024);
    const res = (await call(r.handler, CREW_TRICKS_COPY_CODE_PATH, post({ pad: "a".repeat(cap) })))!;
    expect(res.status).toBe(413);
    expect(r.seen).toEqual([]);
  });

  test("the Hill copy's two routes have their own caps: 8 MiB for the list, 3 MiB for one picture", async () => {
    const r = router(harness(deputy()));
    expect(CARRY_BODY_CAPS.get(CREW_HILL_COPY_PATH)).toBe(8 * 1024 * 1024);
    const cap = CARRY_BODY_CAPS.get(CREW_HILL_COPY_MEDIA_PATH) ?? 0;
    expect(cap).toBe(3 * 1024 * 1024);
    const res = (await call(r.handler, CREW_HILL_COPY_MEDIA_PATH, post({ pad: "a".repeat(cap) })))!;
    expect(res.status).toBe(413);
    expect(r.seen).toEqual([]);
  });

  test("a body that is not JSON is a 400", async () => {
    const r = router(harness(deputy()));
    const res = (await call(r.handler, CREW_TRICKS_COPY_PATH, { method: "POST", headers: { ...authed, "content-type": "application/json" }, body: "{ torn" }))!;
    expect(res.status).toBe(400);
    expect(r.seen).toEqual([]);
  });

  test("the deputy's report rides hello and snapshot, and is absent on a build that keeps none", async () => {
    const h = harness(deputy());
    const held = router(h);
    for (const path of [CREW_HELLO_PATH, CREW_SNAPSHOT_PATH]) {
      expect(await (await call(held.handler, path, { headers: authed }))!.json()).toMatchObject({ tricksSeq: 3, tricksNeed: 0 });
    }
    const none = router(h, { keepsNone: true });
    for (const path of [CREW_HELLO_PATH, CREW_SNAPSHOT_PATH]) expect(await (await call(none.handler, path, { headers: authed }))!.text()).not.toContain("tricksDigest");
  });
});
