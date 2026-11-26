import { describe, expect, test } from "bun:test";

import { mergeSnapshot } from "./crew/merge.ts";
import { PeerNotifier } from "./crew/notify.ts";
import { makeNotifySink, NotificationCoordinator, type NotifyClock } from "./notifications.ts";
import { PUSH_PICTURE_INPUTS, PUSH_WORD_FIELDS } from "./push-parts.ts";
import { pushPayloadData, type PushMessage } from "./push.ts";
import { herdTagFor } from "./sessions.ts";
import type { AgentStatus, AgentView, AskPushText, PaneWire, SnapshotResponse } from "./types.ts";

// THE WORDS OF A PUSH CHANGE ITS WORDS AND NOTHING ELSE (push-parts.ts, ADR 0186).
//
// With push words on, a blocked pane's push says what the agent waits on. Its title and body may change.
// Its route (slot, topic, the pane a tap opens, the machine, the buzz, the icon count) may not, and so the
// pictures the service worker draws from that route (the project picture, the badge glyph, no image) come
// out the same, byte for byte. This file builds every kind of herd push twice, words on and words off, runs
// the lead's real coordinator, sink and payload, then the worker's real decision, options and picture
// lookup over one fake Cache Storage, and compares. It imports across the boundary on purpose, as the other
// `*-web-contract.test.ts` files do.

const ORIGIN = "https://collie.test";

// The page reads the mount off a `<meta>`, its tables out of localStorage, and its origin off `location`.
const local = new Map<string, string>();
Object.defineProperty(globalThis, "document", { value: { querySelector: () => null, addEventListener: () => {}, visibilityState: "visible", documentElement: { lang: "", dataset: {}, classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false }, style: { setProperty: () => {} } } }, configurable: true });
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => void local.set(k, v), removeItem: (k: string) => void local.delete(k) },
  configurable: true,
});
Object.defineProperty(globalThis, "location", { value: { origin: ORIGIN }, configurable: true });
Object.defineProperty(globalThis, "__BUILD_INFO__", { value: { version: "0.0.0", channel: "dev" }, configurable: true });

const stores = new Map<string, Map<string, Response>>();
const storage = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      put: async (key: string, response: Response) => void store.set(key, response),
      match: async (key: string) => store.get(key)?.clone(),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (request: { url: string }) => store.delete(request.url),
    };
  },
  has: async (name: string) => stores.has(name),
  delete: async (name: string) => stores.delete(name),
  keys: async () => [...stores.keys()],
};
Object.defineProperty(globalThis, "caches", { value: storage, configurable: true });

const page = await import("../web/src/lib/project-picture.ts");
const { pushPictureFor } = await import("../web/src/lib/project-picture-push.ts");
const worker = await import("../web/src/lib/push-decision.ts");

const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const chunk = (type: string, data: number[]) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
const png = (side: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [...be32(side), ...be32(side), 8, 6, 0, 0, 0]), ...chunk("IDAT", Array.from({ length: 16 }, () => 0)), ...chunk("IEND", [])]);

const LEAD = "desk";
const MEMBER = "laptop";
const LEAD_V = "aaaaaaaaaaaaaaaaaaaaaaaa";
const MEMBER_V = "bbbbbbbbbbbbbbbbbbbbbbbb";
const ART = { icon: "/notification-icon-192x192.png", badge: "/badge-96x96.png" };

/** What the agent waits on, as the words tracker would hand it over. Neutral text of our own. */
const WORDS: AskPushText = { title: "Run the sample migration", line: "make sample-migrate" };
const ASK: AskPushText = { title: "Allow the sample step?", line: "sample step two" };

function pane(status: AgentStatus, paneId = "w1:p1", picture?: string): PaneWire {
  const out: PaneWire = { paneId, workspaceId: "w1", workspaceLabel: "athena", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status, cwd: "/home/you/athena", focused: false, kind: "agent" };
  if (picture !== undefined) out.picture = picture;
  return out;
}
const peerBody = (status: AgentStatus) => ({ sessions: [], agents: [pane(status, "w1:p1", MEMBER_V)], shellPanes: [], workspaces: [], tabs: [] });

/** A phone that has seen both machines' pictures, as the page writes them. */
async function phoneWithPictures(): Promise<void> {
  page.__resetProjectPictures();
  stores.clear();
  page.__setProjectPictureSeams({
    fetch: async (path) => new Blob([path.includes(`host=${MEMBER}`) ? png(256) : png(128)], { type: "image/png" }),
    canvas: { draw: async (bytes, boxes) => boxes.map(() => bytes), dataUrl: async () => "data:image/png;base64,AAAA" },
  });
  const leadBody: SnapshotResponse = { bridge: "connected", agents: [pane("blocked", "w1:p1", LEAD_V)], shellPanes: [], workspaces: [], tabs: [], sessions: [], notifications: { snoozedUntil: null }, ts: 1 };
  const state = { memberId: MEMBER, health: "reachable", lastSeenAt: 0, reason: null, version: null, conflict: null, preflight: null } as const;
  const snapshot = mergeSnapshot(leadBody, { self: { id: LEAD, name: LEAD }, peers: [{ state, name: MEMBER, body: peerBody("blocked") }], now: 1 });
  const loads = snapshot.agents.map((a) => page.loadPicture(a.picture ?? "", a.host ?? null));
  page.rememberPanePictures(snapshot.agents, snapshot.servers?.find((s) => s.isLead)?.id);
  await Promise.all(loads);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The JSON a phone receives, as `Push.send` builds it: the message less its topic, and its `data`. */
const wire = ({ topic: _topic, ...msg }: PushMessage) => ({ ...msg, data: pushPayloadData(msg) });
type Wire = ReturnType<typeof wire>;

const clock = (): NotifyClock<number> & { fire(): void } => {
  const fns: (() => void)[] = [];
  return { schedule: (fn) => fns.push(fn), cancel: () => {}, fire: () => fns.splice(0).forEach((fn) => fn()) };
};

type Kind = "needs you, summary" | "needs you, per agent" | "done" | "ask" | "digest" | "crew member";

/** Every message the lead sends for one kind of push, with the words source on or off. */
function pushes(kind: Kind, wordsOn: boolean): PushMessage[] {
  const sent: PushMessage[] = [];
  const c = clock();
  const wordsFor = wordsOn ? () => WORDS : undefined;
  if (kind === "crew member") {
    // The member's panes are pushed from the swept snapshot, with no words source at all. The lead's
    // own coordinator holds words for a pane of the SAME id, which must not reach the member's slot.
    const peer = new PeerNotifier<number>({ clock: c, push: { send: (m) => void sent.push(m) }, mute: { isMuted: () => false }, delayMs: 5_000, isNotifiable: (s) => s === "blocked", individual: () => true });
    const lead = new NotificationCoordinator<number>(c, makeNotifySink({ send: () => {} }, { isMuted: () => false }, herdTagFor(true, "")), 5_000, (s) => s === "blocked", () => true, wordsFor);
    lead.onTransition(pane("blocked"), "working", "blocked");
    peer.observe(MEMBER, peerBody("working"));
    peer.observe(MEMBER, peerBody("blocked"));
    c.fire();
    return sent;
  }
  const individual = kind !== "needs you, summary" && kind !== "digest";
  const sink = makeNotifySink({ send: (m) => void sent.push(m) }, { isMuted: () => false }, herdTagFor(true, ""));
  const herd = new NotificationCoordinator<number>(c, sink, 5_000, () => true, () => individual, wordsFor);
  if (kind === "done") herd.onTransition(pane("done"), "working", "done");
  if (kind === "ask") herd.onTransition(pane("blocked"), "working", "blocked", "ask", ASK);
  if (kind === "needs you, summary" || kind === "needs you, per agent") herd.onTransition(pane("blocked"), "working", "blocked");
  if (kind === "digest") {
    herd.onTransition(pane("blocked", "w1:p1"), "working", "blocked");
    herd.onTransition(pane("blocked", "w1:p2"), "working", "blocked");
  }
  c.fire();
  return sent;
}

/** A payload less its words: every field `PUSH_WORD_FIELDS` names. */
function routeOnly({ title: _title, titleCode: _code, titleDetail: _detail, body: _body, ...route }: Wire) {
  return route;
}

/** What the worker shows for a payload: the options of `showNotification`, and the picture it looked up. */
async function shown(payload: Wire) {
  const decision = worker.decidePush(payload, false);
  if (decision.kind !== "show") throw new Error(`the push decided ${decision.kind}`);
  const picture = await pushPictureFor(storage, ORIGIN, "/", worker.pictureKeyOf(decision));
  const options = worker.pushOptions(decision, ART, picture);
  return { decision, options, picture };
}

const KINDS: readonly Kind[] = ["needs you, summary", "needs you, per agent", "done", "ask", "digest", "crew member"];
/** The kinds whose words the agent's words replace. Every other kind must not change at all. */
const WORDED: ReadonlySet<Kind> = new Set(["needs you, summary", "needs you, per agent"]);

describe("push words change the title and the body, and nothing else", () => {
  test("the worker reads the same field lists as the bridge", () => {
    expect([...worker.PUSH_WORD_FIELDS]).toEqual([...PUSH_WORD_FIELDS]);
    expect([...worker.PUSH_PICTURE_INPUTS]).toEqual([...PUSH_PICTURE_INPUTS]);
  });

  for (const kind of KINDS) {
    test(`${kind}: the route and the pictures are the same with words on and off`, async () => {
      await phoneWithPictures();
      const off = pushes(kind, false).map(wire);
      const on = pushes(kind, true).map(wire);
      expect(off.length).toBeGreaterThan(0);
      expect(on.length).toBe(off.length);
      for (let i = 0; i < off.length; i++) {
        expect(routeOnly(on[i]!)).toEqual(routeOnly(off[i]!));
        // No picture ever rides in the payload: the worker draws them from the route.
        for (const p of [on[i]!, off[i]!]) for (const field of ["icon", "image"]) expect(p).not.toHaveProperty(field);
        const a = await shown(on[i]!);
        const b = await shown(off[i]!);
        expect(a.picture).toBe(b.picture);
        // A digest names no pane, so it shows Collie's mark; every other kind found its project picture.
        if (kind !== "digest") expect(a.picture).not.toBeNull();
        for (const field of ["icon", "badge", "tag", "renotify", "data"] as const) expect(a.options[field]).toEqual(b.options[field]);
        expect(a.options).not.toHaveProperty("image");
      }
      const last = (list: Wire[]) => list.at(-1)!;
      if (WORDED.has(kind)) {
        expect(last(on).title).toBe(`claude: ${WORDS.title}`);
        expect(last(on).body).toBe(WORDS.line);
        expect(last(on)).not.toHaveProperty("titleCode");
        expect(last(off).titleCode).toBe("agent.blocked");
        return;
      }
      // The digest's first render is the summary of one, which says the words; the digest itself never does.
      if (kind === "digest") {
        expect(last(on)).toEqual(last(off));
        expect(last(on).titleCode).toBe("herd.blocked");
        return;
      }
      expect(on).toEqual(off);
    });
  }

  test("the status record's text and the agent session id never reach a payload", () => {
    const sent: PushMessage[] = [];
    const c = clock();
    const sink = makeNotifySink({ send: (m) => void sent.push(m) }, { isMuted: () => false }, herdTagFor(true, ""));
    const herd = new NotificationCoordinator<number>(c, sink, 5_000, () => true, () => true, () => WORDS);
    const view: AgentView = {
      ...pane("blocked"),
      programStatus: { state: "blocked", msg: "status-msg-mark", title: "status-title-mark", app: "claude-code" },
      agentSession: { kind: "id", value: "session-id-mark" },
    };
    herd.onTransition(view, "working", "blocked");
    herd.onTransition({ ...view, paneId: "w1:p2", status: "done" }, "working", "done");
    c.fire();
    expect(sent.length).toBe(2);
    const text = JSON.stringify(sent.map(wire));
    for (const mark of ["status-msg-mark", "status-title-mark", "session-id-mark"]) expect(text).not.toContain(mark);
  });
});
