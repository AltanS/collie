import { describe, expect, test } from "bun:test";

import { LAUNCH_PLACE_VERSION } from "../launch-place.ts";
import { bridgeConfigBody, memberLaunchPlace } from "../server.ts";
import type { MuxConfig } from "../types.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../uploads.ts";
import { member, muxCaps } from "./fixtures.ts";
import type { ForwardTransport } from "./forward.ts";
import { CrewLead } from "./lead.ts";
import type { CrewLink, PeerOutcome } from "./peer-client.ts";
import { CrewRegistry } from "./registry.ts";

// M110 spec 03: the lead keeps the `place` grammar each member announced, hands it and the member's block to
// the forward, and the config body publishes it per machine. The forward's own gate is
// launch-place-forward.test.ts.

const NOW = 1_754_000_000_000;
const SNAPSHOT = { sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 0, working: 0, blocked: 0 }], agents: [], shellPanes: [] };

type Hello = { readonly version: string | null; readonly mux?: MuxConfig | null; readonly launchPlace?: number };

function leadWith(hello: Hello, proxy: ForwardTransport, held?: Promise<void>) {
  const registry = new CrewRegistry({ sessions: { get: () => undefined }, self: "desk", members: () => [member({ memberId: "laptop" })] });
  return new CrewLead({
    log: () => {},
    registry,
    snapshot: () => Promise.resolve({ ok: true, value: SNAPSHOT, status: 200, member: null, receivedAt: NOW, date: null }),
    proxy,
    hello: async (): Promise<PeerOutcome<Hello>> => {
      if (held !== undefined) await held;
      return { ok: true, value: hello, status: 200, member: "laptop", receivedAt: NOW, date: null };
    },
    self: { id: "desk", name: "the herd" },
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    now: () => NOW,
  });
}

const SPLITS: MuxConfig = { name: "tmux", capabilities: muxCaps({ splitPane: true }), unsupportedKeys: [], notes: {} };

function dialer() {
  const dialed: string[] = [];
  const proxy: ForwardTransport = (_link: CrewLink, route) => {
    dialed.push(route);
    return Promise.resolve({ ok: true, value: new Response(`{"ok":true}`, { status: 200 }), status: 200, member: "laptop", receivedAt: NOW, date: null });
  };
  return { dialed, proxy };
}

async function swept(lead: CrewLead): Promise<void> {
  await lead.sweep();
  await Bun.sleep(5);
}

function launchReq(): [Request, URL] {
  const url = new URL("https://lead.example/api/launch?host=laptop");
  return [new Request(url, { method: "POST", body: JSON.stringify({ shell: true, place: { kind: "pane", anchorPaneId: "%1", direction: "right" }, requestId: "0b9e6a1c-3f2d-4c5e-8a7b-0000000000aa" }) }), url];
}

describe("the lead keeps each member's launchPlace", () => {
  test("from its hello, and a member that sends none has none", async () => {
    const named = leadWith({ version: "1.31.0", mux: SPLITS, launchPlace: 1 }, dialer().proxy);
    expect(named.launchPlaceFor("laptop")).toBeNull();
    await swept(named);
    expect(named.launchPlaceFor("laptop")).toBe(1);
    expect(named.launchPlaceFor("nobody")).toBeNull();
    const silent = leadWith({ version: "1.30.0", mux: SPLITS }, dialer().proxy);
    await swept(silent);
    expect(silent.launchPlaceFor("laptop")).toBeNull();
  });

  test("the forward gets it: a member that announced it and can split is dialed, one that did not is not", async () => {
    for (const [hello, dials] of [
      [{ version: "1.31.0", mux: SPLITS, launchPlace: 1 }, 1],
      [{ version: "1.30.0", mux: SPLITS }, 0],
      [{ version: "1.31.0", mux: { ...SPLITS, capabilities: muxCaps({ splitPane: false }) }, launchPlace: 1 }, 0],
    ] as const) {
      const dial = dialer();
      const lead = leadWith(hello, dial.proxy);
      await swept(lead);
      const resolved = lead.resolve({ kind: "member", id: "laptop" });
      if (resolved?.kind !== "peer") throw new Error("laptop resolves to a peer");
      const [req, url] = launchReq();
      await lead.forward(req, url, resolved, { device: "phone" });
      expect({ hello: hello.version, dials: dial.dialed.length }).toEqual({ hello: hello.version, dials });
    }
  });
});

describe("the config body publishes launchPlace", () => {
  test("appended last, omitted when absent", () => {
    const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
    expect("launchPlace" in bridgeConfigBody(base)).toBe(false);
    const body = bridgeConfigBody({ ...base, apiVersion: 3, launchPlace: LAUNCH_PLACE_VERSION });
    expect(body.launchPlace).toBe(1);
    expect(Object.keys(body).at(-1)).toBe("launchPlace");
  });
});

describe("the lead tells a client no more than it can forward", () => {
  test("a member's launchPlace is capped at the lead's own, and none stays none", () => {
    expect(memberLaunchPlace(null)).toBeUndefined();
    expect(memberLaunchPlace(1)).toBe(1);
    expect(memberLaunchPlace(LAUNCH_PLACE_VERSION + 3)).toBe(LAUNCH_PLACE_VERSION);
  });
});

describe("no hello yet is not an old member", () => {
  test("a member that answered the sweep but not yet its hello gets the lead's 503 try again; after the hello, the grammar's verdict", async () => {
    const dial = dialer();
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lead = leadWith({ version: "1.30.0", mux: SPLITS }, dial.proxy, held);
    await swept(lead);
    expect(lead.helloAnswered("laptop")).toBe(false);
    const resolved = lead.resolve({ kind: "member", id: "laptop" });
    if (resolved?.kind !== "peer") throw new Error("laptop resolves to a peer");
    const [req, url] = launchReq();
    const early = await lead.forward(req, url, resolved, { device: "phone" });
    expect(early.status).toBe(503);
    expect(await early.json()).toMatchObject({ code: "host_unreachable", error: "host laptop has not answered the lead yet; try again in a moment" });
    expect(dial.dialed).toEqual([]);
    release();
    await Bun.sleep(5);
    expect(lead.helloAnswered("laptop")).toBe(true);
    const [again, url2] = launchReq();
    const later = await lead.forward(again, url2, resolved, { device: "phone" });
    expect(later.status).toBe(409);
    expect(await later.json()).toMatchObject({ code: "launch.member_too_old" });
    expect(dial.dialed).toEqual([]);
  });
});
