// Ask v1 for the owner's own client (M109 spec 04a): an answer through a client token of kind `owner` is a
// person's answer through their own client. The route's checks stay (the id, the hash, the option), and the
// record says `via: "token"` with the client. A trimmed copy of ask.test.ts's rig: one real capture.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { liftDialog, readerBlocks } from "../../web/src/lib/surface/lift.ts";
import { profileFor, resetProfileLog } from "../../web/src/lib/surface/profile.ts";
import type { Ask } from "../../web/src/lib/surface/surface.ts";
import { runAsClient } from "../client-mark.ts";
import { AskAnswerer, AskBook } from "./ask.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
const BASH = readFileSync(join(FIXTURES, "claude--permission-bash.txt"), "utf8");
const IDLE = readFileSync(join(FIXTURES, "claude--v2301-idle.txt"), "utf8");
const PANE = "%1";
const GEN = "claude:session-1";
const OWNER = { kind: "owner", name: "desk-tui", id: "abcdefgh" } as const;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-ask-owner-"));
  resetProfileLog();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function rig() {
  const keysSeen: string[] = [];
  const pane = {
    screen: BASH,
    keysSeen,
    readGrid: (paneId: string): Promise<MuxOutcome<MuxGrid>> => Promise.resolve(muxOk({ paneId, text: pane.screen, truncated: false, revision: 0 })),
    writeKeys: (_paneId: string, keys: readonly string[]): Promise<MuxAck> => {
      pane.keysSeen.push(...keys);
      if (keys.join(",") === "1") pane.screen = IDLE;
      return Promise.resolve(muxAck());
    },
  };
  const clock = { now: 2_000_000 };
  const now = (): number => clock.now;
  const store = new RequestStore(join(dir, "sends"), now);
  const book = new AskBook(now, "test-salt");
  const answerer = new AskAnswerer({
    log: () => undefined,
    mux: pane,
    gate: new KeyGate(pane, now),
    store,
    locks: new SessionLocks(),
    book,
    ring: new RowRing(),
    profile: (name) => Promise.resolve(profileFor(name, "2.1.200", { log: () => undefined })),
    generation: () => GEN,
    now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const ask = (): Ask => book.publish(PANE, GEN, liftDialog(readerBlocks(splitLines(parseAnsi(pane.screen)), "claude")))!;
  const answer = (a: Ask, hash: string) =>
    runAsClient(OWNER, () => answerer.handle({ askId: a.id, hash, optionId: "1", origin: "person_tap" }, { session: "main", paneId: PANE, harness: "claude" }));
  return { pane, store, ask, answer };
}

describe("an answer of the owner's client", () => {
  test("an owner answer keeps the route's hash check", async () => {
    const { pane, store, ask, answer } = rig();
    const first = ask();
    // A hash that is not the ask's: refused, no key, as from the phone.
    const wrong = await answer(first, "00000000000000");
    expect(wrong.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
    expect(pane.keysSeen).toEqual([]);
    // The record of the refused answer names the owner's client.
    expect(store.getAsk(first.id)).toMatchObject({ via: "token", client: OWNER });
    // The new id with the right hash answers it: one key, and the record says who.
    const next = wrong.ask!;
    const right = await answer(next, next.hash);
    expect(right.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    expect(pane.keysSeen).toEqual(["1"]);
    expect(store.getAsk(next.id)).toMatchObject({ via: "token", client: OWNER });
    expect(new RequestStore(join(dir, "sends"), () => 0).getAsk(next.id)).toMatchObject({ via: "token", client: OWNER });
    // The same id again is the stored answer, no second key.
    await answer(next, next.hash);
    expect(pane.keysSeen).toEqual(["1"]);
  });
});
