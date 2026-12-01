import { delay, http, HttpResponse } from "msw";

import { paneScopeKey, scopeKey } from "@/lib/scope";
import { FakeIDBFactory, uninstallFakeIndexedDB } from "@/test/fake-indexeddb";
import { server } from "@/test/setup";
import { NETWORK_LATCH_MS } from "./connection-health";
import {
  fixtureAgents,
  fixtureCrewSnapshot,
  fixtureCrewStatus,
  fixturePin,
  fixtureSnapshot,
  fixtureWalkyAgent,
  paneTextWithDraft,
  setMessagePins,
  setWalkyRows,
} from "@/test/handlers";

// loaders.ts keeps a module-level "last good" cache, so each test re-imports the module fresh
// (via vi.resetModules) to start from an empty cache and stay independent of run order.
//
// The write-through cache (lib/last-seen.ts over lib/store.ts) outlives a module reset by design — it
// lives in IndexedDB precisely so a killed page can read it back. A fresh fake database per case is
// what makes each case a genuinely cold phone; the cases that WANT a warm one prime it themselves.
let idb: FakeIDBFactory;

beforeEach(() => {
  vi.resetModules();
  idb = new FakeIDBFactory().install();
});

afterEach(() => {
  vi.restoreAllMocks();
  uninstallFakeIndexedDB();
});

const failSnapshot = () =>
  server.use(http.get("/api/snapshot", () => new HttpResponse(null, { status: 500 })));

const rejectSnapshot = (status: 401 | 403) =>
  server.use(http.get("/api/snapshot", () => new HttpResponse(null, { status })));

const failPane = () =>
  server.use(http.get(/\/api\/pane\/[^/]+$/, () => new HttpResponse(null, { status: 500 })));

const rejectPane = (status: 401 | 403) =>
  server.use(http.get(/\/api\/pane\/[^/]+$/, () => new HttpResponse(null, { status })));

describe("rootLoader", () => {
  it("returns the live snapshot on success", async () => {
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.error).toBe(false);
    expect(data.authError).toBe(false);
    expect(data.bridge).toBe("connected");
    expect(data.agents).toHaveLength(2);
  });

  it("says whether the bridge runs tricks, so a page can tell none from not yet", async () => {
    const { rootLoader } = await import("./loaders");
    expect((await rootLoader()).tricks).toBe(false);
    server.use(http.get("/api/snapshot", () => HttpResponse.json({ ...fixtureSnapshot, tricksRev: 4 })));
    vi.resetModules();
    const again = await import("./loaders");
    expect((await again.rootLoader()).tricks).toBe(true);
  });

  it.each([401, 403] as const)("marks a %i response as an auth error", async (status) => {
    rejectSnapshot(status);
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.authError).toBe(true);
  });

  it("keeps the last-good herd (flagged error) when a refresh fails", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader(); // prime the cache with a good snapshot

    failSnapshot();
    const stale = await rootLoader();

    expect(stale.error).toBe(true);
    expect(stale.authError).toBe(false);
    expect(stale.bridge).toBe("connected"); // from the cached snapshot
    expect(stale.agents).toHaveLength(2);
    expect(stale.agents[0]!.paneId).toBe(fixtureAgents[0]!.paneId);
  });

  // ── THE CACHE COUNTDOWN DOES NOT BLINK BETWEEN POLLS ────────────────────────
  // The reading is a MEASUREMENT, not a field of the pane, and the bridge drops one for a poll on
  // several ordinary paths (bridge/cache/tracker.ts: a failed `stat`, a harness session id that has
  // not resolved yet, another Herdr session's poll reaping the entry). Each of those arrived here as
  // `cache` going from defined to undefined and back, and the chip unmounted for a frame: "cache is
  // blinking". The rule is lib/cache-hold.ts; this is the proof that the loader applies it.
  it("holds a pane's cache reading across a poll that arrived without one", async () => {
    const warm = {
      state: "warm",
      expiresAt: Date.now() + 12 * 60_000,
      ttlSeconds: 3600,
      ruleId: "claude.subscription",
      confidence: "documented",
      lastRequestAt: Date.now() - 48 * 60_000,
    } as const;
    const withReading = {
      ...fixtureSnapshot,
      agents: fixtureSnapshot.agents.map((a, i) => (i === 0 ? { ...a, cache: warm } : a)),
    };
    server.use(http.get("/api/snapshot", () => HttpResponse.json(withReading)));
    const { rootLoader } = await import("./loaders");
    expect((await rootLoader()).agents[0]!.cache).toEqual(warm);

    // The very same snapshot, minus the measurement — which is exactly what the bridge sends on the
    // polls named above. Without the hold this pane's chip would render nothing at all.
    server.use(http.get("/api/snapshot", () => HttpResponse.json(fixtureSnapshot)));
    expect(fixtureSnapshot.agents[0]!.cache).toBeUndefined();
    expect((await rootLoader()).agents[0]!.cache).toEqual(warm);
  });

  it("does not mark a network error as an auth error", async () => {
    const { rootLoader } = await import("./loaders");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("network failed"));
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.authError).toBe(false);
  });

  // The poll cadence reads this (hooks/use-polling.ts): only a read that got no answer is retried
  // early, so the loader must say which kind of failure its own read was, and nothing on a live run.
  it("names what its own failed read said: no answer, a 5xx, or a refusal", async () => {
    const { rootLoader } = await import("./loaders");
    expect((await rootLoader()).failure).toBeUndefined();

    server.use(http.get("/api/snapshot", () => HttpResponse.error()));
    expect((await rootLoader()).failure).toBe("network");
    failSnapshot();
    expect((await rootLoader()).failure).toBe("server");
    rejectSnapshot(403);
    expect((await rootLoader()).failure).toBe("other");
  });

  it("returns empty + error when there is no last-good snapshot", async () => {
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.agents).toEqual([]);
    expect(data.bridge).toBeUndefined();
  });

  it("treats a cold-start TimeoutError as an error snapshot, NOT a rethrow to the error boundary", async () => {
    // The cold-start-against-a-dead-host case: the first snapshot fetch aborts at its timeout with a
    // DOMException named "TimeoutError" (distinct from the "AbortError" of a superseded revalidation).
    // The loader must fall into the error-snapshot branch so RootLayout + the escalation prompt handle
    // it uniformly — it must NOT bubble to RootError's generic "Something went wrong" screen.
    const { rootLoader } = await import("./loaders");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.authError).toBe(false);
    expect(data.bridge).toBeUndefined();
    expect(data.agents).toEqual([]);
  });

  it("surfaces the snapshot's optional update field onto the loader data", async () => {
    const update = {
      current: "0.11.0",
      latest: "0.12.0",
      releaseAvailable: true,
      bridgeStale: false,
      checkedAt: 123,
    };
    server.use(
      http.get("/api/snapshot", () => HttpResponse.json({ ...fixtureSnapshot, update })),
    );
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.update).toEqual(update);
  });

  it("leaves update undefined when the snapshot omits it (older bridge)", async () => {
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.update).toBeUndefined();
  });
});

describe("paneLoader and the read a row started (lib/pane-prefetch.ts)", () => {
  /** Every pane read the page makes, with whether it asked to mark the pane seen. */
  function recordPaneReads(): { seen: boolean }[] {
    const reads: { seen: boolean }[] = [];
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, ({ request }) => {
        reads.push({ seen: request.headers.has("x-collie-seen") });
        return HttpResponse.json({ paneId: "w1:p1", text: "from the bridge", truncated: false, revision: 3 });
      }),
    );
    return reads;
  }
  const open = (paneId: string) =>
    new Request(`http://localhost/pane/${encodeURIComponent(paneId)}`);

  it("takes the prefetched read on the navigation, then marks the pane seen after it", async () => {
    const reads = recordPaneReads();
    const { paneLoader, prefetchPaneData } = await import("./loaders");
    await prefetchPaneData("w1:p1", undefined);
    expect(reads).toEqual([{ seen: false }]);

    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(data.text).toBe("from the bridge");
    expect(data.error).toBe(false);
    // The loader waited on no read of its own; the one that follows is the seen mark.
    await vi.waitFor(() => expect(reads).toEqual([{ seen: false }, { seen: true }]));
  });

  it("takes it once: the next poll reads the bridge itself", async () => {
    const reads = recordPaneReads();
    const { paneLoader, prefetchPaneData } = await import("./loaders");
    await prefetchPaneData("w1:p1", undefined);
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(reads).toHaveLength(3);
    expect(reads[2]).toEqual({ seen: true });
  });

  it("does not hand one pane's read to another pane", async () => {
    const reads = recordPaneReads();
    const { paneLoader, prefetchPaneData } = await import("./loaders");
    await prefetchPaneData("w1:p1", undefined);
    await paneLoader({ params: { paneId: "w2:p1" }, request: open("w2:p1") });
    expect(reads).toEqual([{ seen: false }, { seen: true }]);
  });
});

describe("paneLoader reads the first page of Chat while a switch is pending (lib/chat-held.ts)", () => {
  const open = (paneId: string) => new Request(`http://localhost/pane/${encodeURIComponent(paneId)}`);
  const page = {
    paneId: "w1:p1",
    available: true,
    page: "live",
    gen: 1_759_000_000_000,
    rev: 2,
    head: 1,
    oldest: 1,
    hasOlder: false,
    upserts: [{ uuid: "a", seq: 1, ts: "", role: "assistant", parts: [{ kind: "text", text: "hello" }] }],
  };

  /** A snapshot whose first agent holds a session, and the chat reads the page makes. */
  function world(hasSession: boolean) {
    const seen = { chats: 0 };
    server.use(
      http.get("/api/snapshot", () =>
        HttpResponse.json({ ...fixtureSnapshot, agents: fixtureSnapshot.agents.map((a, i) => (i === 0 ? { ...a, hasSession } : a)) }),
      ),
      http.get(/\/api\/pane\/[^/]+\/chat/, () => {
        seen.chats += 1;
        return HttpResponse.json(page);
      }),
    );
    return seen;
  }

  it("holds the page before the navigation lands, once, and not again on a poll", async () => {
    const seen = world(true);
    const { rootLoader, paneLoader } = await import("./loaders");
    const { heldChat } = await import("./chat-held");
    await rootLoader();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(heldChat(paneScopeKey(undefined, "w1:p1"), undefined)?.entries.map((e) => e.uuid)).toEqual(["a"]);
    expect(seen.chats).toBe(1);
    // The same URL again is a poll, which the Chat body's own read covers.
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(seen.chats).toBe(1);
  });

  it("starts the Chat read with the mirror's and waits for it at most 600 ms from the tap, not from the mirror's answer", async () => {
    world(true);
    // The mirror answers in 400 ms and the page in 3 s. The switch costs the slower read up to the cap,
    // counted from the start: 600 ms. A cap counted from the mirror's answer would cost 400 + 600 ms.
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, async () => {
        await delay(400);
        return HttpResponse.json({ text: "$ ", truncated: false, revision: 1 });
      }),
      http.get(/\/api\/pane\/[^/]+\/chat/, async () => {
        await delay(3000);
        return HttpResponse.json(page);
      }),
    );
    const { rootLoader, paneLoader, CHAT_WARM_WAIT_MS } = await import("./loaders");
    await rootLoader();
    const begun = performance.now();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    const took = performance.now() - begun;
    expect(took).toBeGreaterThanOrEqual(CHAT_WARM_WAIT_MS - 20);
    expect(took).toBeLessThan(400 + CHAT_WARM_WAIT_MS - 100);
  });

  it("reads nothing for a pane that holds no session", async () => {
    const seen = world(false);
    const { rootLoader, paneLoader } = await import("./loaders");
    await rootLoader();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(seen.chats).toBe(0);
  });

  it("reads nothing while the device shows the terminal", async () => {
    const seen = world(true);
    localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" }));
    const { rootLoader, paneLoader } = await import("./loaders");
    await rootLoader();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(seen.chats).toBe(0);
    localStorage.removeItem("collie:dash-prefs:v1");
  });
});

describe("paneLoader for a pane with no screen (paneGrid false)", () => {
  async function declare(paneGrid: boolean) {
    server.use(
      http.get("/api/config", () =>
        HttpResponse.json({
          push: false,
          vapidPublicKey: "",
          mux: { name: "reference", capabilities: { paneGrid }, unsupportedKeys: [], notes: {} },
        }),
      ),
    );
    const { loadOperatorCommands } = await import("./operator-config");
    await loadOperatorCommands();
  }

  it("makes no mirror read and answers an empty, healthy pane", async () => {
    let reads = 0;
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, () => {
        reads += 1;
        return new HttpResponse(null, { status: 502 });
      }),
    );
    await declare(false);
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "c1" }, request: new Request("http://localhost/pane/c1") });
    expect(reads).toBe(0);
    expect(data).toMatchObject({ paneId: "c1", text: "", error: false, authError: false, stale: false });
  });

  it("starts no prefetch read on a press, and a pane with a screen still does", async () => {
    let reads = 0;
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, () => {
        reads += 1;
        return HttpResponse.json({ paneId: "w1:p1", text: "screen", truncated: false, revision: 1 });
      }),
    );
    await declare(false);
    const { prefetchPaneData } = await import("./loaders");
    await prefetchPaneData("c1", undefined);
    expect(reads).toBe(0);

    vi.resetModules();
    await declare(true);
    const { prefetchPaneData: prefetchWithScreen } = await import("./loaders");
    await prefetchWithScreen("w1:p1", undefined);
    expect(reads).toBe(1);
  });

  it("still reads the mirror of a pane with a screen", async () => {
    let reads = 0;
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, () => {
        reads += 1;
        return HttpResponse.json({ paneId: "w1:p1", text: "screen", truncated: false, revision: 1 });
      }),
    );
    await declare(true);
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: new Request("http://localhost/pane/w1%3Ap1") });
    expect(reads).toBe(1);
    expect(data.text).toBe("screen");
  });
});

describe("paneLoader", () => {
  it("returns pane text on success", async () => {
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(data.error).toBe(false);
    expect(data.authError).toBe(false);
    expect(data.paneId).toBe("w1:p1");
    expect(data.text).toBe(paneTextWithDraft());
  });

  it.each([401, 403] as const)("marks a %i response as an auth error", async (status) => {
    rejectPane(status);
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(data.error).toBe(true);
    expect(data.authError).toBe(true);
  });

  it("keeps the last-good pane text (flagged error) when a refresh fails", async () => {
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p1" } }); // prime per-pane cache

    failPane();
    const stale = await paneLoader({ params: { paneId: "w1:p1" } });

    expect(stale.error).toBe(true);
    expect(stale.authError).toBe(false);
    expect(stale.text).toBe(paneTextWithDraft());
    expect(stale.paneId).toBe("w1:p1");
  });

  it("returns empty text + error when no last-good exists for that pane", async () => {
    failPane();
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "wX:p9" } });
    expect(data.error).toBe(true);
    expect(data.text).toBe("");
    expect(data.paneId).toBe("wX:p9");
  });

  it("treats a TimeoutError from fetchPane as degraded (stale text + error), NOT a rethrow", async () => {
    // A request that times out aborts with a DOMException named "TimeoutError" — distinct from the
    // "AbortError" of a superseded revalidation. The loader rethrows only AbortError, so a timeout
    // must fall into the stale-data branch (keep the last-good text on screen, flagged) and not
    // bubble up as if the run were superseded.
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p1" } }); // prime the per-pane stale cache (via MSW)

    vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const stale = await paneLoader({ params: { paneId: "w1:p1" } });

    expect(stale.error).toBe(true);
    expect(stale.authError).toBe(false);
    expect(stale.text).toBe(paneTextWithDraft());
    expect(stale.paneId).toBe("w1:p1");
  });

  it("throws on a missing :paneId param (fail-loud to the error boundary)", async () => {
    const { paneLoader } = await import("./loaders");
    await expect(paneLoader({ params: {} })).rejects.toThrow(/paneId/);
  });
});

describe("requested-lines bookkeeping (Load older)", () => {
  // The cap is 1000 because HERDR clamps `pane.read` there (live-probed: 2000 and 6000 both return
  // 1001 lines against a 6895-line buffer). With a 600-line base window that means exactly ONE
  // useful tap — which is the honest ceiling, not a shortfall in the stepping.
  it("defaults to the base window and grows to Herdr's real ceiling in one tap", async () => {
    const { getRequestedLines, growRequestedLines, canGrowRequestedLines, DETAIL_HISTORY_MAX } =
      await import("./loaders");
    expect(DETAIL_HISTORY_MAX).toBe(1000);
    expect(getRequestedLines("w1:p1")).toBe(600);
    expect(canGrowRequestedLines("w1:p1")).toBe(true);

    // A 600 step would overshoot the cap, so the first tap lands exactly on it.
    expect(growRequestedLines("w1:p1")).toBe(DETAIL_HISTORY_MAX);
    expect(getRequestedLines("w1:p1")).toBe(DETAIL_HISTORY_MAX);

    // Further taps clamp rather than climb, and the affordance switches off.
    expect(growRequestedLines("w1:p1")).toBe(DETAIL_HISTORY_MAX);
    expect(canGrowRequestedLines("w1:p1")).toBe(false);
  });

  it("tracks each pane independently", async () => {
    const { getRequestedLines, growRequestedLines } = await import("./loaders");
    growRequestedLines("w1:p1");
    expect(getRequestedLines("w1:p1")).toBe(1000);
    expect(getRequestedLines("w2:p1")).toBe(600); // untouched
  });

  it("the loader fetches with (and reports) the pane's requested window", async () => {
    const { paneLoader, growRequestedLines } = await import("./loaders");
    growRequestedLines("w1:p1"); // 600 → 1000 (the cap)
    const data = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(data.requestedLines).toBe(1000);
  });

  it("resetRequestedLines clears back to the base window", async () => {
    const { getRequestedLines, growRequestedLines, resetRequestedLines } = await import("./loaders");
    growRequestedLines("w1:p1");
    resetRequestedLines("w1:p1");
    expect(getRequestedLines("w1:p1")).toBe(600);
  });
});

// The session in the request URL's `?s=` must reach the API as `session=` and be exposed on the
// loader data so components don't re-derive it — and each session's keep-previous-data cache is
// independent, so a failed refresh in one never surfaces another session's herd/pane.
describe("loaders — session scoping", () => {
  it("rootLoader threads ?s= to the API as session= and surfaces it on the data", async () => {
    let captured: string | null = "MISSING";
    server.use(
      http.get("/api/snapshot", ({ request }) => {
        captured = new URL(request.url).searchParams.get("session");
        return HttpResponse.json(fixtureSnapshot);
      }),
    );
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/?s=collie-demo") });
    expect(captured).toBe("collie-demo");
    expect(data.scope).toEqual({ host: undefined, session: "collie-demo" });
    expect(data.sessions).toHaveLength(2);
  });

  it("rootLoader omits the param on the primary session (no ?s=)", async () => {
    let captured: string | null = "MISSING";
    server.use(
      http.get("/api/snapshot", ({ request }) => {
        captured = new URL(request.url).searchParams.get("session");
        return HttpResponse.json(fixtureSnapshot);
      }),
    );
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/") });
    expect(captured).toBeNull();
    expect(data.scope).toEqual({ host: undefined, session: undefined });
  });

  it("paneLoader threads the session through to the pane read", async () => {
    let captured: string | null = "MISSING";
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, ({ request }) => {
        captured = new URL(request.url).searchParams.get("session");
        return HttpResponse.json({ paneId: "w1:p1", text: "hi", truncated: false, revision: 1 });
      }),
    );
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/?s=collie-demo"),
    });
    expect(captured).toBe("collie-demo");
    expect(data.scope).toEqual({ host: undefined, session: "collie-demo" });
  });

  it("keeps a per-session stale cache — a failed refresh in one session shows no other's herd", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") }); // prime the primary session

    failSnapshot(); // now every snapshot 500s
    const stale = await rootLoader({ request: new Request("http://localhost/?s=collie-demo") });

    expect(stale.error).toBe(true);
    expect(stale.scope).toEqual({ host: undefined, session: "collie-demo" });
    expect(stale.agents).toEqual([]); // NOT the primary session's cached herd
    expect(stale.bridge).toBeUndefined();
  });

  it("tracks requested scrollback per (host, session, pane) so ids can't collide", async () => {
    const { getRequestedLines, growRequestedLines } = await import("./loaders");
    growRequestedLines("w1:p1", { session: "collie-demo" });
    expect(getRequestedLines("w1:p1", { session: "collie-demo" })).toBe(1000);
    expect(getRequestedLines("w1:p1")).toBe(600); // the lead's primary session, same id, untouched
    growRequestedLines("w1:p1", { host: "badger" });
    expect(getRequestedLines("w1:p1", { host: "badger" })).toBe(1000);
    expect(getRequestedLines("w1:p1")).toBe(600); // still untouched — a different machine entirely
    expect(getRequestedLines("w1:p1", { host: "badger", session: "collie-demo" })).toBe(600);
  });

  // The host dimension, end to end through a loader: the wire param, the per-scope stale cache, and
  // the nav-vs-revalidate classification a host switch must get for free (the URL changed).
  it("hands back a referentially STABLE scope across revalidations", async () => {
    const { rootLoader } = await import("./loaders");
    const a = await rootLoader({ request: new Request("http://localhost/?h=badger&s=demo") });
    const b = await rootLoader({ request: new Request("http://localhost/?h=badger&s=demo") });
    // Identity, not just equality: `data.scope` replaces a plain string in React dep arrays.
    expect(a.scope).toBe(b.scope);
    const lead = await rootLoader({ request: new Request("http://localhost/") });
    expect(lead.scope).not.toBe(a.scope);
  });

  it("rootLoader reads ?h= off the URL and sends it as host=", async () => {
    let captured: { host: string | null; session: string | null } | undefined;
    server.use(
      http.get("/api/snapshot", ({ request }) => {
        const q = new URL(request.url).searchParams;
        captured = { host: q.get("host"), session: q.get("session") };
        return HttpResponse.json(fixtureSnapshot);
      }),
    );
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/?h=badger&s=collie-demo") });
    expect(captured).toEqual({ host: "badger", session: "collie-demo" });
    expect(data.scope).toEqual({ host: "badger", session: "collie-demo" });
  });

  it("keeps the stale snapshot cache per HOST — one machine's failure shows no other's herd", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") }); // prime the lead

    failSnapshot();
    const stale = await rootLoader({ request: new Request("http://localhost/?h=badger") });

    expect(stale.error).toBe(true);
    expect(stale.scope).toEqual({ host: "badger", session: undefined });
    expect(stale.agents).toEqual([]); // NOT the lead's cached herd
  });

  it("paneLoader keys its stale text per host — no cross-host mirror bleed", async () => {
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, ({ request }) => {
        const host = new URL(request.url).searchParams.get("host");
        return HttpResponse.json({
          paneId: "w1:p1",
          text: host ? `on ${host}` : "on the lead",
          truncated: false,
          revision: 1,
        });
      }),
    );
    const { paneLoader } = await import("./loaders");
    const lead = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1%3Ap1"),
    });
    const peer = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1%3Ap1?h=badger"),
    });
    expect(lead.text).toBe("on the lead");
    expect(peer.text).toBe("on badger");

    // Now fail every read: each scope must fall back to ITS OWN last-known text, not the other's.
    server.use(http.get(/\/api\/pane\/[^/]+$/, () => new HttpResponse(null, { status: 500 })));
    const leadStale = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1%3Ap1?stale=1"),
    });
    const peerStale = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1%3Ap1?h=badger&stale=1"),
    });
    expect(leadStale.text).toBe("on the lead");
    expect(peerStale.text).toBe("on badger");
  });
});

// A PWA must navigate INSTANTLY to last-known data while offline. During a KNOWN, escalated outage
// (the shared connection-health store has latched "lost"), a NAVIGATION (loader run at a NEW url) skips
// the doomed fetch and returns cache immediately (flagged error); a REVALIDATION (same url — the poll)
// still really fetches, so recovery is discovered and the stale data swapped out. connection-health is
// imported AFTER vi.resetModules() alongside loaders so both share one fresh module instance (the latch
// the test sets is the one the loader reads).
describe("loaders — offline navigation fast path", () => {
  it("a navigation during a known outage returns the cached snapshot INSTANTLY (error, no fetch)", async () => {
    const { rootLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    await rootLoader({ request: new Request("http://localhost/") }); // prime the last-good snapshot
    latchLost(); // escalated outage

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // Different url ⇒ navigation ⇒ fast path: cache returned without touching the network.
    const data = await rootLoader({ request: new Request("http://localhost/space/w1") });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true); // flagged stale
    expect(data.bridge).toBe("connected"); // last-known herd
    expect(data.agents).toHaveLength(2);
  });

  it("keeps the last auth classification on the navigation fast path", async () => {
    rejectSnapshot(401);
    const { rootLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    const rejected = await rootLoader({ request: new Request("http://localhost/") });
    expect(rejected.authError).toBe(true);
    latchLost();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const data = await rootLoader({ request: new Request("http://localhost/space/w1") });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true);
    expect(data.authError).toBe(true);
  });

  // Free consequence of putting the host in the URL: a host switch changes the URL, so the existing
  // full-URL compare already classifies it as a NAVIGATION. No special case, no flag — the offline
  // fast path is correct for it the day the dimension ships.
  it("a HOST switch reads as a navigation, not a revalidation", async () => {
    const { rootLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    await rootLoader({ request: new Request("http://localhost/") }); // prime + set lastRootUrl
    latchLost();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    // Same path, different host ⇒ a different url ⇒ navigation ⇒ fast path, no network.
    const data = await rootLoader({ request: new Request("http://localhost/?h=badger") });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true);
    expect(data.scope).toEqual({ host: "badger", session: undefined });
    // ...and it is that HOST's cache that was consulted, which is empty — never the lead's herd.
    expect(data.agents).toEqual([]);
  });

  it("a revalidation (same url) still really fetches while latched — polls keep probing", async () => {
    const { rootLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    await rootLoader({ request: new Request("http://localhost/") }); // sets lastRootUrl = "/"
    latchLost();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await rootLoader({ request: new Request("http://localhost/") }); // same url ⇒ revalidation
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("recovery: the next successful revalidation clears the latch and returns fresh, live data", async () => {
    const { rootLoader } = await import("./loaders");
    const { latchLost, isLostLatched } = await import("./connection-health");

    await rootLoader({ request: new Request("http://localhost/") });
    latchLost();
    expect(isLostLatched()).toBe(true);

    const data = await rootLoader({ request: new Request("http://localhost/") }); // lands (MSW success)
    expect(data.error).toBe(false);
    expect(isLostLatched()).toBe(false); // markLive cleared the latch
  });

  it("navigating to an UNVISITED pane during an outage returns a degraded pane INSTANTLY (no fetch)", async () => {
    const { paneLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");
    latchLost();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const data = await paneLoader({
      params: { paneId: "wX:p9" },
      request: new Request("http://localhost/pane/wX:p9"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true);
    expect(data.text).toBe(""); // never fetched → empty mirror, but instant (no 10s hang)
    expect(data.revision).toBe(0);
  });

  it("returning to a PREVIOUSLY-VISITED pane during an outage shows its stale mirror INSTANTLY", async () => {
    const { rootLoader, paneLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    // Visit the pane (healthy) so its text is cached, then leave to the dashboard — rootLoader clears
    // the pane discriminator so a RETURN reads as a fresh navigation, not a poll.
    await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1"),
    });
    await rootLoader({ request: new Request("http://localhost/") });

    latchLost();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const data = await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1"),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true);
    expect(data.text).toBe(paneTextWithDraft()); // the stale mirror
  });

  // The notification-tap flow, end to end: the service worker builds the URL from the push payload
  // (lib/push-decision), the router resolves it, and the loader scopes its read — and its offline
  // fallback — to THAT machine. The tap is the one entry point that arrives with no router history
  // behind it, so it is also the one most able to land on the wrong host's pane id.
  it("a peer notification's deep link loads that host's pane, stale-but-present, offline", async () => {
    server.use(
      http.get(/\/api\/pane\/[^/]+$/, ({ request }) => {
        const host = new URL(request.url).searchParams.get("host");
        return HttpResponse.json({
          paneId: "w1:p1",
          text: host ? `on ${host}` : "on the lead",
          truncated: false,
          revision: 3,
        });
      }),
    );
    const { rootLoader, paneLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");
    const { notificationPath } = await import("./push-decision");

    const path = notificationPath({ paneId: "w1:p1", host: "badger" });
    expect(path).toBe("/pane/w1%3Ap1?h=badger");
    const tap = () => new Request(new URL(path, "http://localhost").href);

    await paneLoader({ params: { paneId: "w1:p1" }, request: tap() }); // the tap, online
    await rootLoader({ request: new Request("http://localhost/") }); // leave ⇒ a return is a nav

    latchLost();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: tap() });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(data.error).toBe(true);
    expect(data.scope).toEqual({ host: "badger", session: undefined });
    expect(data.text).toBe("on badger"); // that machine's last-good mirror, never the lead's
  });

  it("polling within a pane during an outage keeps fetching (same url ⇒ revalidation)", async () => {
    const { paneLoader } = await import("./loaders");
    const { latchLost } = await import("./connection-health");

    await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1"),
    });
    latchLost();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1"), // same url ⇒ poll ⇒ must fetch
    });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("does NOT fast-path when the connection is not latched (a brief blip still fetches)", async () => {
    const { rootLoader } = await import("./loaders");
    // No latchLost(): a transient blip must keep really fetching on navigation, not serve stale.
    await rootLoader({ request: new Request("http://localhost/") });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await rootLoader({ request: new Request("http://localhost/space/w1") }); // navigation, but not latched
    expect(fetchSpy).toHaveBeenCalled();
  });
});

// A superseded revalidation aborts the in-flight fetch via request.signal. The loaders must
// RETHROW that AbortError (so React Router discards the stale run) rather than swallow it into the
// stale-data/error-banner branch — otherwise a fast poll would flash a spurious "reconnecting…".
describe("loaders — aborted request", () => {
  function abortedRequest(): Request {
    const controller = new AbortController();
    controller.abort();
    return new Request("http://localhost/", { signal: controller.signal });
  }

  it("rootLoader rethrows the abort instead of returning stale/error data", async () => {
    const { rootLoader } = await import("./loaders");
    await expect(rootLoader({ request: abortedRequest() })).rejects.toThrow();
  });

  it("paneLoader rethrows the abort instead of returning stale/error data", async () => {
    const { paneLoader } = await import("./loaders");
    await expect(
      paneLoader({ params: { paneId: "w1:p1" }, request: abortedRequest() }),
    ).rejects.toThrow();
  });
});

// historyLoader reads the agent's OWN transcript — the only conversation history a Claude pane can
// have, since its terminal runs on the alternate screen and keeps no scrollback ring. Every
// "unavailable" answer is an ordinary state the view explains, never an error banner.
describe("historyLoader", () => {
  const failHistory = (status: number) =>
    server.use(http.get(/\/api\/pane\/[^/]+\/history/, () => new HttpResponse(null, { status })));

  const unavailable = (reason: string) =>
    server.use(
      http.get(/\/api\/pane\/[^/]+\/history/, () =>
        HttpResponse.json({ paneId: "w1:p1", available: false, reason }),
      ),
    );

  it("returns the newest page of turns", async () => {
    const { historyLoader } = await import("./loaders");
    const data = await historyLoader({ params: { paneId: "w1:p1" } });
    expect(data.unavailable).toBeUndefined();
    expect(data.entries.map((e) => e.uuid)).toEqual(["t1", "t2"]);
    expect(data.total).toBe(2);
    expect(data.hasMore).toBe(false);
  });

  it("asks for a bounded first page rather than the whole transcript", async () => {
    let seen = "";
    server.use(
      http.get(/\/api\/pane\/[^/]+\/history/, ({ request }) => {
        seen = new URL(request.url).searchParams.get("limit") ?? "";
        return HttpResponse.json({
          paneId: "w1:p1",
          available: true,
          entries: [],
          hasMore: false,
          total: 0,
          fileTruncated: false,
        });
      }),
    );
    const { historyLoader, HISTORY_PAGE_SIZE } = await import("./loaders");
    await historyLoader({ params: { paneId: "w1:p1" } });
    expect(seen).toBe(String(HISTORY_PAGE_SIZE));
  });

  it.each([["disabled"], ["no-session"], ["no-log"]])(
    "passes through the %s reason so the view can explain it",
    async (reason) => {
      unavailable(reason);
      const { historyLoader } = await import("./loaders");
      const data = await historyLoader({ params: { paneId: "w1:p1" } });
      expect(data.unavailable).toBe(reason);
      expect(data.entries).toEqual([]);
    },
  );

  it("degrades to an error state (not a throw) when the fetch fails", async () => {
    failHistory(500);
    const { historyLoader } = await import("./loaders");
    const data = await historyLoader({ params: { paneId: "w1:p1" } });
    expect(data.unavailable).toBe("error");
    expect(data.entries).toEqual([]);
  });

  it("throws on a missing :paneId route param (a misconfigured route, not a user state)", async () => {
    const { historyLoader } = await import("./loaders");
    await expect(historyLoader({ params: {} })).rejects.toThrow(/paneId/);
  });

  it("scopes the request to the session in the request url", async () => {
    let seen: string | null = "unset";
    server.use(
      http.get(/\/api\/pane\/[^/]+\/history/, ({ request }) => {
        seen = new URL(request.url).searchParams.get("session");
        return HttpResponse.json({
          paneId: "w1:p1",
          available: true,
          entries: [],
          hasMore: false,
          total: 0,
          fileTruncated: false,
        });
      }),
    );
    const { historyLoader } = await import("./loaders");
    await historyLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1/history?s=demo"),
    });
    expect(seen).toBe("demo");
  });

  it("rethrows an abort instead of returning an error state", async () => {
    const controller = new AbortController();
    controller.abort();
    const { historyLoader } = await import("./loaders");
    await expect(
      historyLoader({
        params: { paneId: "w1:p1" },
        request: new Request("http://localhost/", { signal: controller.signal }),
      }),
    ).rejects.toThrow();
  });
});

// The lead's own clock has to reach the components, because it is what per-host staleness is measured
// against (lib/host-health.ts). It rides on HomeData rather than being read from `Date.now()` at the
// point of use — a phone whose clock is minutes off would otherwise report every peer in the crew
// permanently stale, or permanently fresh, depending on which way it is wrong.
describe("rootLoader — the snapshot's own timestamp", () => {
  it("carries `ts` through to the route data", async () => {
    server.use(
      http.get("/api/snapshot", () => HttpResponse.json({ ...fixtureSnapshot, ts: 1_234_567 })),
    );
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://x/") });
    expect(data.ts).toBe(1_234_567);
  });

  it("is 0 on the empty degraded shape, where there are no servers to date anyway", async () => {
    server.use(http.get("/api/snapshot", () => new HttpResponse("boom", { status: 502 })));
    // A scope nothing has ever been cached for, so `staleHome` takes its no-cache branch.
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://x/?h=never-fetched") });
    expect(data.error).toBe(true);
    expect(data.servers).toEqual([]);
    expect(data.ts).toBe(0);
  });
});

// ── Surviving a cold boot with no network (lib/last-seen.ts) ──────────────────
//
// The case: a phone leaves Collie for the Tailscale app, the OS kills the PWA or the browser DISCARDS
// the hidden page, and the operator comes back before the tunnel is up. The module caches above are
// gone with the process, so everything here re-imports the loaders (a fresh page) and asserts against
// what a fresh page can still read: the write-through records in the on-device store.
describe("cold boot with no network", () => {
  const PANE_KEY = paneScopeKey(undefined, "w1:p1");
  const SNAPSHOT_KEY = scopeKey();

  /** What the store holds once every write this page queued has landed. */
  async function stored(kind: "snapshot" | "pane-text", key: string) {
    const store = await import("./store");
    await store.__storeIdle();
    return store.getRecord(kind, key);
  }

  /** Let the warm page's writes land before the page goes away. */
  async function settle(): Promise<void> {
    await (await import("./store")).__storeIdle();
  }

  it("writes the snapshot through on a successful fetch", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader();
    expect(await stored("snapshot", SNAPSHOT_KEY)).not.toBeNull();
  });

  it("writes the pane mirror through on a successful fetch", async () => {
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p1" } });
    expect((await stored("pane-text", PANE_KEY))?.value).toContain("hello from the pane");
  });

  it("renders the cached herd — dated — when a fresh page can't reach the bridge", async () => {
    const warm = await import("./loaders");
    await warm.rootLoader(); // the session before the page was killed
    await settle();

    // A brand-new page: module caches empty, first fetch fails.
    vi.resetModules();
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();

    expect(data.error).toBe(true);
    expect(data.bridge).toBe("connected"); // from the restored snapshot
    expect(data.agents).toHaveLength(2);
    expect(data.lastSeenAt).toBeTypeOf("number");
  });

  it("renders the cached pane mirror — dated — on a fresh page", async () => {
    const warm = await import("./loaders");
    await warm.paneLoader({ params: { paneId: "w1:p1" } });
    await settle();

    vi.resetModules();
    failPane();
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" } });

    expect(data.error).toBe(true);
    expect(data.text).toContain("hello from the pane");
    expect(data.lastSeenAt).toBeTypeOf("number");
  });

  it("says disconnected, not empty, when a fresh page has nothing cached", async () => {
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();

    // `error` is the flag the empty state keys off: an empty herd here means "we don't know", and
    // components/agent-list.tsx must not read it as "nothing is running".
    expect(data.error).toBe(true);
    expect(data.agents).toEqual([]);
    expect(data.lastSeenAt).toBeUndefined();
  });

  it("keeps the cache per scope", async () => {
    const warm = await import("./loaders");
    await warm.rootLoader(); // primary only
    await settle();

    vi.resetModules();
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/?s=collie-demo") });
    expect(data.agents).toEqual([]);
    expect(data.lastSeenAt).toBeUndefined();
  });

  it("survives a store that refuses to open", async () => {
    idb.options.failOpen = true;
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.agents).toEqual([]);
  });

  // ── M46 spec 10: the cold open draws the saved copy, marked stale ───────────
  /** A warm page that saw the herd and one pane, then went away. */
  async function warmThenKill(): Promise<void> {
    const warm = await import("./loaders");
    await warm.rootLoader();
    await warm.paneLoader({ params: { paneId: "w1:p1" } });
    await settle();
    vi.resetModules();
  }

  it("cold: a fresh page that cannot reach the bridge marks the saved herd stale, with its age", async () => {
    await warmThenKill();
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.stale).toBe(true);
    expect(data.lastSeenAt).toBeTypeOf("number");
    expect(data.agents.map((a) => a.status)).toEqual(fixtureAgents.map((a) => a.status));
  });

  it("cold: a fresh page draws the saved herd at once while the bridge hangs", async () => {
    await warmThenKill();
    server.use(http.get("/api/snapshot", async () => {
      await delay(600);
      return HttpResponse.json(fixtureSnapshot);
    }));
    const loaders = await import("./loaders");
    loaders.__setColdOpenWait(20);
    const started = Date.now();
    // A real request: a cold open is a NAVIGATION, which a loader tells by its url.
    const data = await loaders.rootLoader({ request: new Request("http://localhost/") });
    expect(Date.now() - started).toBeLessThan(500);
    expect(data.stale).toBe(true);
    expect(data.error).toBe(true);
    expect(data.agents).toHaveLength(2);
  });

  it("cold: a fresh page with nothing saved waits for the slow bridge instead", async () => {
    server.use(http.get("/api/snapshot", async () => {
      await delay(80);
      return HttpResponse.json(fixtureSnapshot);
    }));
    const loaders = await import("./loaders");
    loaders.__setColdOpenWait(10);
    const data = await loaders.rootLoader({ request: new Request("http://localhost/") });
    expect(data.error).toBe(false);
    expect(data.stale).toBe(false);
  });

  it("cold: a pane opened on a fresh page draws its saved text at once, marked stale", async () => {
    await warmThenKill();
    server.use(http.get(/\/api\/pane\/[^/]+$/, async () => {
      await delay(600);
      return HttpResponse.json({ paneId: "w1:p1", text: "live", truncated: false, revision: 9 });
    }));
    const loaders = await import("./loaders");
    loaders.__setColdOpenWait(20);
    const data = await loaders.paneLoader({
      params: { paneId: "w1:p1" },
      request: new Request("http://localhost/pane/w1:p1"),
    });
    expect(data.stale).toBe(true);
    expect(data.text).toContain("hello from the pane");
    expect(data.lastSeenAt).toBeTypeOf("number");
  });

  it("cold: the stale mark clears with the first live answer, without a reload", async () => {
    await warmThenKill();
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    expect((await rootLoader()).stale).toBe(true);
    server.resetHandlers();
    const live = await rootLoader();
    expect(live.error).toBe(false);
    expect(live.stale).toBe(false);
  });

  it("cold: an in-session blip after a live answer is not the saved copy", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader();
    await settle();
    failSnapshot();
    const blip = await rootLoader();
    expect(blip.error).toBe(true);
    expect(blip.stale).toBe(false);
  });

  it("cold: a device refused for want of pairing draws nothing it kept", async () => {
    await warmThenKill();
    server.use(http.get("/api/snapshot", () => new HttpResponse("device not paired", { status: 403 })));
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.error).toBe(true);
    expect(data.agents).toEqual([]);
    expect(data.stale).toBe(false);
    expect(data.lastSeenAt).toBeUndefined();
  });

  it("past its lifetime, a saved herd is not drawn", async () => {
    await warmThenKill();
    const store = await import("./store");
    store.__resetStore({ now: () => Date.now() + store.DEFAULT_TTL_MS + 60_000 });
    failSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.agents).toEqual([]);
    expect(data.stale).toBe(false);
    expect(data.lastSeenAt).toBeUndefined();
  });

  // ADR 0017: recognising a password prompt changes what Collie says — and this, the one other thing
  // it changes. The pane the operator is answering `sudo` in is not left in the browser's store.
  describe("a pane at a password prompt (ADR 0017)", () => {
    const sudoPane = () =>
      server.use(
        http.get(/\/api\/pane\/[^/]+$/, () =>
          HttpResponse.json({
            paneId: "w1:p1",
            text: "$ sudo -v\n[sudo] password for dev:",
            truncated: false,
            revision: 2,
          }),
        ),
      );

    it("is never written to the cache", async () => {
      sudoPane();
      const { paneLoader } = await import("./loaders");
      await paneLoader({ params: { paneId: "w1:p1" } });
      expect(await stored("pane-text", PANE_KEY)).toBeNull();
    });

    it("drops what an earlier read had already cached", async () => {
      const { paneLoader } = await import("./loaders");
      await paneLoader({ params: { paneId: "w1:p1" } }); // ordinary screen, cached
      expect(await stored("pane-text", PANE_KEY)).not.toBeNull();

      sudoPane();
      await paneLoader({ params: { paneId: "w1:p1" } });
      expect(await stored("pane-text", PANE_KEY)).toBeNull();
    });

    it("still caches the snapshot — the exclusion is the pane's text, not the herd", async () => {
      sudoPane();
      const { paneLoader, rootLoader } = await import("./loaders");
      await paneLoader({ params: { paneId: "w1:p1" } });
      await rootLoader();
      expect(await stored("snapshot", SNAPSHOT_KEY)).not.toBeNull();
    });
  });
});

describe("crewLoader", () => {
  it("returns the census a lead serves", async () => {
    server.use(http.get("/api/crew", () => HttpResponse.json(fixtureCrewStatus)));
    const { crewLoader } = await import("./loaders");
    const data = await crewLoader();
    expect(data.error).toBe(false);
    expect(data.status?.members.map((m) => m.id)).toEqual(["lodge", "workshop", "attic"]);
  });

  // The default handler already refuses with 404, which is what a solo collie and a peer both do.
  it("reads a 404 as 'there is no crew here', not as a failure", async () => {
    const { crewLoader } = await import("./loaders");
    expect(await crewLoader()).toEqual({ status: null, error: false });
  });

  it("keeps a real refusal apart from that answer", async () => {
    server.use(http.get("/api/crew", () => new HttpResponse(null, { status: 500 })));
    const { crewLoader } = await import("./loaders");
    expect(await crewLoader()).toEqual({ status: null, error: true });
  });
});

// ── THE SPACE NAVIGATOR IS ONE MACHINE'S (F14) ───────────────────────────────
//
// The lead's merge host-tags `workspaces` and `tabs` now, so its body carries every machine's
// spaces — before that a peer's `w1` had no row at all and every count on the surviving row was the
// lead's. The loader narrows them back to the address the url is on, exactly as it already narrows
// the panes they are drawn beside.
describe("rootLoader — spaces and tabs follow the host the url names", () => {
  const crewSnapshot = () =>
    server.use(http.get("/api/snapshot", () => HttpResponse.json(fixtureCrewSnapshot)));

  it("gives the lead's spaces when no host is named", async () => {
    crewSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.workspaces.map((w) => w.host)).toEqual(["lodge", "lodge"]);
    expect(data.tabs.every((t) => t.host === "lodge")).toBe(true);
  });

  it("gives the peer's when the url names it — including its own `w1`", async () => {
    crewSnapshot();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/?h=workshop") });
    expect(data.workspaces.map((w) => [w.host, w.workspaceId])).toEqual([["workshop", "w1"]]);
    expect(data.tabs.map((t) => [t.host, t.tabId])).toEqual([["workshop", "w1:t1"]]);
  });

  it("a solo body is untouched — every row passes, and no row carries a host", async () => {
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader();
    expect(data.workspaces).toEqual(fixtureSnapshot.workspaces);
    expect(data.tabs).toEqual(fixtureSnapshot.tabs);
  });
});

// ── THE BREADTH, at the loader ───────────────────────────────────────────────
//
// `?all=1` in the browser becomes `?sessions=all` on the wire. The two spellings differ on purpose:
// the wire word is the one the bridge already uses for the dimension, the url word is the one an
// operator might read. What matters here is that the breadth reaches the fetch, lands on the DATA,
// and does not disturb the address or the caches around it.
describe("loaders — the widened view", () => {
  const captureAll = () => {
    const seen: (string | null)[] = [];
    server.use(
      http.get("/api/snapshot", ({ request }) => {
        seen.push(new URL(request.url).searchParams.get("sessions"));
        return HttpResponse.json(fixtureSnapshot);
      }),
    );
    return seen;
  };

  it("asks for `sessions=all`, and surfaces the breadth on the data", async () => {
    const seen = captureAll();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/?all=1") });
    expect(seen).toEqual(["all"]);
    expect(data.viewAll).toBe(true);
    // The BREADTH is not the address: the scope read back off that url names neither dimension.
    expect(data.scope).toEqual({ host: undefined, session: undefined });
  });

  it("asks for nothing when nobody widened — every request that exists today", async () => {
    const seen = captureAll();
    const { rootLoader } = await import("./loaders");
    const data = await rootLoader({ request: new Request("http://localhost/") });
    expect(seen).toEqual([null]);
    expect(data.viewAll).toBe(false);
  });

  it("carries the address alongside it, both halves", async () => {
    let url = "";
    server.use(
      http.get("/api/snapshot", ({ request }) => {
        url = new URL(request.url).search;
        return HttpResponse.json(fixtureSnapshot);
      }),
    );
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?h=badger&s=demo&all=1") });
    expect(url).toContain("host=badger");
    expect(url).toContain("session=demo");
    expect(url).toContain("sessions=all");
  });

  // The nav-vs-revalidate discriminator is a full-URL string compare, so a third param has to be
  // part of that string on BOTH runs or a poll would read as a navigation — and a navigation during
  // a known outage returns cached data instead of really fetching, which is how recovery is found.
  it("reads a second run at the same widened url as a POLL, not a navigation", async () => {
    const seen = captureAll();
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    // Both really fetched: a navigation is only short-circuited during a latched outage, but the
    // discriminator itself is what this pins — same url twice, so the second is a revalidation.
    expect(seen).toEqual(["all", "all"]);
  });

  // The two breadths are different BODIES for one address. Sharing a cache entry would let an
  // offline fallback answer a narrow view with a widened herd — rows from sessions it does not claim
  // to show, and no fetch on the way to correct them.
  it("does not serve a widened body to a narrow view when the fetch fails", async () => {
    const { rootLoader } = await import("./loaders");
    // Prime ONLY the widened cache with a real herd…
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    // …then fail a narrow read. It must come back empty-and-flagged, not with the widened herd.
    failSnapshot();
    const narrow = await rootLoader({ request: new Request("http://localhost/") });
    expect(narrow.error).toBe(true);
    expect(narrow.agents).toEqual([]);
  });
});

// The snapshot cache key and the per-pane cache key are built by two helpers that both NUL-join a
// scope. They live in disjoint stores today (separate Maps, separate storage prefixes), so a
// collision between them is harmless — but it is harmless by accident, and this pins the accident.
describe("the two cache-key families stay apart", () => {
  it("keeps the widened snapshot key out of the per-pane namespace", async () => {
    const { snapshotKey } = await import("@/lib/scope");
    // Byte-equal by construction: `snapshotKey(scope, true)` is `scopeKey(scope) + "\0all"`, which is
    // also what a pane literally named `all` would key to. Neither store can see the other's keys.
    expect(snapshotKey({}, true)).toBe(paneScopeKey({}, "all"));
    expect(snapshotKey({})).toBe(scopeKey({}));
  });
});

// ── A FAILED POLL KEEPS WHAT IS ON SCREEN (M46 pass 3, 2026-10-07) ──────────────────────────────────
// The herd and the mirror this page already holds stay exactly as they are, and become the dated
// saved copy on the read that proves the outage: the first read that got no answer, or the second 5xx
// in a row. Memory is dated by its own answer; the store is for a page with nothing in memory.
describe("loaders — a failed poll keeps the herd and the mirror", () => {
  // Every live read writes through to the fake store on a zero-delay timer. Let those land before the
  // file-level teardown uninstalls the database, or a write left over from the last case fires into a
  // torn-down jsdom under a loaded run.
  afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
  afterEach(() => vi.useRealTimers());
  // A later read with no answer latches once no live answer has come for NETWORK_LATCH_MS (2026-10-29).
  const pastLatchWindow = () => vi.setSystemTime(Date.now() + NETWORK_LATCH_MS);

  const dropSnapshot = () => server.use(http.get("/api/snapshot", () => HttpResponse.error()));
  const dropPane = () => server.use(http.get(/\/api\/pane\/[^/]+$/, () => HttpResponse.error()));

  it("a herd read that gets no answer is one strike; the second in a row keeps every row and marks the herd as of its last answer", async () => {
    const { rootLoader } = await import("./loaders");
    const before = Date.now();
    await rootLoader({ request: new Request("http://localhost/") });
    const after = Date.now();

    dropSnapshot();
    const strike = await rootLoader({ request: new Request("http://localhost/") });
    expect(strike.error).toBe(true);
    expect(strike.stale).toBe(false);
    expect(strike.agents).toHaveLength(2);
    pastLatchWindow();
    const data = await rootLoader({ request: new Request("http://localhost/") });
    expect(data.error).toBe(true);
    expect(data.stale).toBe(true);
    expect(data.agents).toHaveLength(2);
    // Dated by this page's own answer, not by a store record.
    expect(data.lastSeenAt).toBeGreaterThanOrEqual(before);
    expect(data.lastSeenAt).toBeLessThanOrEqual(after);
  });

  it("the two-failure rule: one 5xx is a blip, the second in a row is the saved copy", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") });

    failSnapshot();
    const blip = await rootLoader({ request: new Request("http://localhost/") });
    expect(blip.error).toBe(true);
    expect(blip.stale).toBe(false);
    expect(blip.agents).toHaveLength(2);

    const outage = await rootLoader({ request: new Request("http://localhost/") });
    expect(outage.stale).toBe(true);
    expect(outage.agents).toHaveLength(2);
  });

  it("the first live answer restores the herd", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") });
    dropSnapshot();
    await rootLoader({ request: new Request("http://localhost/") });
    server.resetHandlers();
    const live = await rootLoader({ request: new Request("http://localhost/") });
    expect(live.error).toBe(false);
    expect(live.stale).toBe(false);
  });

  it("a pane read that gets no answer waits for the herd read, then is the saved copy from memory", async () => {
    const { paneLoader } = await import("./loaders");
    const { isLostLatched, noteNetworkFailure } = await import("./connection-health");
    await paneLoader({ params: { paneId: "w1:p1" } });

    dropPane();
    const early = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(isLostLatched()).toBe(false);
    expect(early.stale).toBe(false);
    noteNetworkFailure();
    pastLatchWindow();
    noteNetworkFailure();
    const data = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(isLostLatched()).toBe(true);
    expect(data.stale).toBe(true);
    expect(data.text).toBe(paneTextWithDraft());
    expect(data.lastSeenAt).toBeTypeOf("number");
  });

  // 2026-10-08: right after a wake the herd read's first failure is one strike, and the pane read of
  // the same poll must not draw the saved copy over it either, in whichever order the two land. Red
  // on the pane screen comes from the pane's own `stale` (routes/root.tsx `shownStale`).
  it("right after a wake, one poll with no answer marks neither herd nor pane; the retry's does", async () => {
    const { paneLoader, rootLoader } = await import("./loaders");
    const { markWake } = await import("./connection-health");
    const home = () => rootLoader({ request: new Request("http://localhost/pane/w1:p1") });
    const pane = () => paneLoader({ params: { paneId: "w1:p1" } });
    await home();
    await pane();

    markWake();
    dropSnapshot();
    dropPane();
    const [herd, mirror] = await Promise.all([home(), pane()]);
    expect(herd.failure).toBe("network");
    expect(herd.stale).toBe(false);
    expect(mirror.stale).toBe(false);
    expect(mirror.text).toBe(paneTextWithDraft());

    // The pane read lands first on the retry too, so it still sees the strike; the herd read latches.
    pastLatchWindow();
    const retryPane = await pane();
    expect(retryPane.stale).toBe(false);
    const retryHerd = await home();
    expect(retryHerd.stale).toBe(true);
    expect((await pane()).stale).toBe(true);
  });

  it("a single 5xx on a pane read is a blip: the text stays, unmarked", async () => {
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p1" } });
    failPane();
    const data = await paneLoader({ params: { paneId: "w1:p1" } });
    expect(data.stale).toBe(false);
    expect(data.text).toBe(paneTextWithDraft());
  });
});

// ── The pane's saved row (M46 spec 10) ────────────────────────────────────────
//
// The pane page names its pane from the herd the root loader hands it. With the bridge away that
// herd is the one kept at the PANE URL's address, and a pane URL never carries the breadth: opened
// from the widened dashboard, the narrow herd may never have been kept, and the page said "(agent
// gone)". A failed pane read now carries the pane's own row from any kept herd that can address it.
describe("paneLoader — the pane's saved row", () => {
  // Every write a case queued lands before the fake database goes away.
  afterEach(async () => {
    await (await import("./store")).__storeIdle();
  });

  const paneAt = (url: string) =>
    import("./loaders").then(({ paneLoader }) =>
      paneLoader({ params: { paneId: "w1:p1" }, request: new Request(`http://localhost${url}`) }),
    );

  it("names the pane from the widened herd when no narrow herd was kept", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    failPane();
    const data = await paneAt("/pane/w1:p1");
    expect(data.error).toBe(true);
    expect(data.savedPane?.workspaceLabel).toBe("webapp");
  });

  it("carries no saved row on a live read", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    const data = await paneAt("/pane/w1:p1");
    expect(data.error).toBe(false);
    expect(data.savedPane).toBeUndefined();
  });

  it("never takes another session's pane of the same id from a narrow herd", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") }); // the primary session, untagged
    failPane();
    const data = await paneAt("/pane/w1:p1?s=collie-demo");
    expect(data.savedPane).toBeUndefined();
  });

  it("tells two sessions' `w1:p1` apart in a widened herd by the session each row names", async () => {
    const primary = { ...fixtureAgents[0]!, session: "default" };
    const demo = { ...fixtureAgents[0]!, workspaceLabel: "demo", session: "collie-demo" };
    server.use(http.get("/api/snapshot", () => HttpResponse.json({ ...fixtureSnapshot, agents: [primary, demo] })));
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    failPane();
    expect((await paneAt("/pane/w1:p1?s=collie-demo")).savedPane?.workspaceLabel).toBe("demo");
    expect((await paneAt("/pane/w1:p1")).savedPane?.workspaceLabel).toBe("webapp");
  });

  it("on a crew, names a member's pane from the lead's merged herd, by the machine its row names", async () => {
    server.use(http.get("/api/snapshot", () => HttpResponse.json(fixtureCrewSnapshot)));
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/") });
    failPane();
    expect((await paneAt("/pane/w1:p1?h=workshop")).savedPane?.workspaceLabel).toBe("moonward");
  });

  it("a cold page reads the row back from the store", async () => {
    const warm = await import("./loaders");
    await warm.rootLoader({ request: new Request("http://localhost/?all=1") });
    await (await import("./store")).__storeIdle();
    vi.resetModules();
    failPane();
    const data = await paneAt("/pane/w1:p1");
    expect(data.savedPane?.workspaceLabel).toBe("webapp");
  });

  it("a device refused for want of pairing names nothing it kept", async () => {
    const { rootLoader } = await import("./loaders");
    await rootLoader({ request: new Request("http://localhost/?all=1") });
    (await import("./pairing")).markNotPaired();
    failPane();
    expect((await paneAt("/pane/w1:p1")).savedPane).toBeUndefined();
  });
});

describe("paneLoader and the walky talky list (M62)", () => {
  const open = (paneId: string) => new Request(`http://localhost/pane/${encodeURIComponent(paneId)}`);
  // The loader writes the mirror through to the on-device store; let that settle before the fake database goes.
  afterEach(async () => (await import("./store")).__storeIdle());
  const failWalky = () => server.use(http.get(/\/api\/pane\/[^/]+\/walky/, () => new HttpResponse(null, { status: 404 })));

  it("carries the rows the bridge keeps for the pane", async () => {
    setWalkyRows([fixtureWalkyAgent]);
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(data.walky).toEqual([fixtureWalkyAgent]);
  });

  it("answers an empty list when the bridge holds none", async () => {
    const { paneLoader } = await import("./loaders");
    expect((await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") })).walky).toEqual([]);
  });

  it("answers null from a bridge that has no such route, and still reads the mirror", async () => {
    failWalky();
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(data.walky).toBeNull();
    expect(data.error).toBe(false);
    expect(data.text).not.toBe("");
  });

  it("keeps the last list through one failed poll, so a card does not turn back into text", async () => {
    setWalkyRows([fixtureWalkyAgent]);
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    failWalky();
    const again = await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    expect(again.walky).toEqual([fixtureWalkyAgent]);
  });

  it("reads a crew member pane's list through the lead, with the member as `host`", async () => {
    // The lead forwards it to the member, whose own log answers (CREW_PROTOCOL.md §21).
    const asked: string[] = [];
    server.use(http.get(/\/api\/pane\/[^/]+\/walky/, ({ request }) => (asked.push(request.url), HttpResponse.json({ messages: [fixtureWalkyAgent] }))));
    const { paneLoader } = await import("./loaders");
    const data = await paneLoader({ params: { paneId: "w1:p1" }, request: new Request("http://localhost/pane/w1%3Ap1?h=badger") });
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).searchParams.get("host")).toBe("badger");
    expect(new URL(asked[0]!).searchParams.get("limit")).toBe("50");
    expect(data.walky).toEqual([fixtureWalkyAgent]);
  });

  it("answers null for a member pane whose list the lead refuses: an older member, or one that is down", async () => {
    // A null list claims nothing: no card, and no "no log record on this machine" mark.
    const { paneLoader } = await import("./loaders");
    for (const [paneId, status, body] of [
      ["w1:p5", 404, "that machine runs a Collie older than walky talky and keeps no messages"],
      ["w1:p6", 503, JSON.stringify({ ok: false, code: "host_unreachable", error: "host otter: connection refused", host: "otter" })],
    ] as const) {
      server.use(http.get(/\/api\/pane\/[^/]+\/walky/, () => new HttpResponse(body, { status })));
      const data = await paneLoader({ params: { paneId }, request: new Request(`http://localhost/pane/${encodeURIComponent(paneId)}?h=otter`) });
      expect(data.walky).toBeNull();
      expect(data.walkyReads).toBe(0);
    }
  });

  it("keeps the last list and its read count when the MIRROR read fails, so a card does not turn back into text", async () => {
    setWalkyRows([fixtureWalkyAgent]);
    const { paneLoader } = await import("./loaders");
    const first = await paneLoader({ params: { paneId: "w1:p8" }, request: open("w1:p8") });
    expect(first.walky).toEqual([fixtureWalkyAgent]);
    failPane();
    const degraded = await paneLoader({ params: { paneId: "w1:p8" }, request: open("w1:p8") });
    expect(degraded.error).toBe(true);
    expect(degraded.walky).toEqual([fixtureWalkyAgent]);
    expect(degraded.walkyReads).toBeGreaterThanOrEqual(first.walkyReads ?? 0);
  });

  it("shows a device refused for want of pairing no kept message when the mirror read fails", async () => {
    setWalkyRows([fixtureWalkyAgent]);
    const { paneLoader } = await import("./loaders");
    await paneLoader({ params: { paneId: "w1:p9" }, request: open("w1:p9") });
    (await import("./pairing")).markNotPaired();
    failPane();
    const refused = await paneLoader({ params: { paneId: "w1:p9" }, request: open("w1:p9") });
    expect(refused.error).toBe(true);
    expect(refused.walky).toBeNull();
  });

  it("counts each answered read, keeps the list's identity across a quiet poll, and does not count a failed one", async () => {
    setWalkyRows([fixtureWalkyAgent]);
    const { paneLoader } = await import("./loaders");
    const first = await paneLoader({ params: { paneId: "w1:p7" }, request: open("w1:p7") });
    const second = await paneLoader({ params: { paneId: "w1:p7" }, request: open("w1:p7") });
    // The same rows object, yet a read in between: the count is what tells the two polls apart.
    expect(second.walky).toBe(first.walky);
    expect(second.walkyReads).toBe((first.walkyReads ?? 0) + 1);
    failWalky();
    const failed = await paneLoader({ params: { paneId: "w1:p7" }, request: open("w1:p7") });
    expect(failed.walkyReads).toBe(second.walkyReads);
  });
});

describe("readPins and the last list of a pane's pinned messages (M90)", () => {
  it("answers the list newest first and keeps it, so the pane opened again starts from it", async () => {
    setMessagePins([fixturePin({ itemId: "u1:0", pinnedAt: 1 }), fixturePin({ itemId: "u2:0", pinnedAt: 2 })]);
    const { heldPins, readPins } = await import("./loaders");
    expect(heldPins("w1:p1", undefined)).toBeNull();
    const rows = await readPins("w1:p1", undefined);
    expect(rows?.map((row) => row.itemId)).toEqual(["u2:0", "u1:0"]);
    expect(heldPins("w1:p1", undefined)).toBe(rows);
  });

  it("keeps each pane's list under the pane's own address, host included", async () => {
    setMessagePins([fixturePin({ itemId: "u1:0" })]);
    const { heldPins, readPins } = await import("./loaders");
    await readPins("w1:p1", { host: "badger" });
    expect(heldPins("w1:p1", { host: "badger" })).toHaveLength(1);
    expect(heldPins("w1:p1", undefined)).toBeNull();
  });

  it("keeps the list's identity across a read that changed nothing", async () => {
    setMessagePins([fixturePin({ itemId: "u1:0" })]);
    const { readPins } = await import("./loaders");
    const first = await readPins("w1:p1", undefined);
    expect(await readPins("w1:p1", undefined)).toBe(first);
  });

  it("answers null and throws nothing when the machine has no route or the pane no session", async () => {
    server.use(http.get(/\/api\/pane\/[^/]+\/pins$/, () => new HttpResponse("not found", { status: 404 })));
    const { heldPins, readPins } = await import("./loaders");
    await expect(readPins("w1:p1", undefined)).resolves.toBeNull();
    expect(heldPins("w1:p1", undefined)).toBeNull();
  });
});
