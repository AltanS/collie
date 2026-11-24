// The Send Protocol against the scripted fake multiplexer: part door. A send through the local door
// (ADR 0181) is the person's own send with its caller on the record and on the receipts route; a retry with
// the same id sends nothing twice. The rig is `protocol.rig.ts`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJsonObject } from "../../web/src/lib/json.ts";
import { runAsDoor } from "../door/mark.ts";
import { sendReceiptsRoute } from "../server.ts";
import { RequestStore } from "./requests.ts";
import { HoldStore } from "./holds.ts";
import { dir, LIVE_ROW, nextId, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const stores: string[] = [];
afterEach(() => {
  for (const made of stores.splice(0)) rmSync(made, { recursive: true, force: true });
});

const CALLER = { label: "lab-client", pid: 4242, uid: 1000, startTime: 7, exe: null, argv0: null };

describe("a send through the door", () => {
  test("keeps its caller on the record, across a restart, and on the receipts route", async () => {
    const storeDir = mkdtempSync(join(tmpdir(), "collie-door-sends-"));
    stores.push(storeDir);
    const { deps, protocol } = rig({ storeDir });
    const id = nextId();
    const answer = await runAsDoor(CALLER, () => protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    expect(answer.receipt?.outcome).toBe("sent");
    expect(deps.store.get(id)?.caller).toEqual({ label: "lab-client", pid: 4242, uid: 1000 });
    // A new store reads the file back: the caller is on disk.
    expect(new RequestStore(storeDir, () => 0).get(id)?.caller).toEqual({ label: "lab-client", pid: 4242, uid: 1000 });
    const wire = parseJsonObject(await sendReceiptsRoute({ send: protocol, driver: undefined }, "%1", null).text());
    const rows = Array.isArray(wire?.receipts) ? wire.receipts : [];
    expect(rows.map((row) => parseJsonObject(JSON.stringify(row))?.caller)).toEqual([{ label: "lab-client", pid: 4242, uid: 1000 }]);
  });

  test("a send from the phone names no caller", async () => {
    const { deps, protocol } = rig();
    const id = nextId();
    await protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(deps.store.get(id)?.caller).toBeUndefined();
    expect(protocol.recent("%1")[0]?.caller).toBeUndefined();
  });

  test("a retry with the same id answers the first receipt and types nothing again", async () => {
    const { pane, protocol } = rig();
    const id = nextId();
    const first = await runAsDoor(CALLER, () => protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    const typed = pane.calls.length;
    expect(typed).toBeGreaterThan(0);
    const second = await runAsDoor(CALLER, () => protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    expect(second.receipt?.requestId).toBe(first.receipt?.requestId);
    expect(second.receipt?.outcome).toBe(first.receipt?.outcome);
    expect(pane.calls.length).toBe(typed);
  });

  test("a held send that flushes later, from a poll outside any request, keeps its caller on the record and the receipt", async () => {
    // Round 2 of the review, item 15: the release runs from the poll's timer, where no door context is.
    const clock = { now: 1_000_000 };
    const r = rig({ version: "no version here", holds: new HoldStore(join(dir, "held"), () => clock.now), clock });
    r.pane.over = [LIVE_ROW];
    const id = nextId();
    const held = await runAsDoor(CALLER, () => r.protocol.handle({ id, text: "then give it a title", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    expect(held.receipt?.outcome).toBe("held");
    r.pane.over = [];
    const FREE = { revision: 1, turn: "idle", modal: "none", composer: "empty" } as const;
    expect(await Promise.all(r.protocol.tickHolds("main", () => FREE))).toEqual([]);
    const [released] = await Promise.all(r.protocol.tickHolds("main", () => FREE));
    expect(released?.receipt).toMatchObject({ requestId: id, outcome: "sent" });
    expect(r.deps.store.get(id)).toMatchObject({ phase: "settled", caller: { label: "lab-client", pid: 4242, uid: 1000 } });
    expect(r.protocol.recent("%1")[0]).toMatchObject({ requestId: id, outcome: "sent", caller: { label: "lab-client", pid: 4242, uid: 1000 } });
  });
});
