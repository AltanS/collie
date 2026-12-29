// agy 1.5.26's subagent alert answered from the phone (web/src/lib/harness/agy/alert.ts), against the
// lab captures of 2026-12-09 in web/src/lib/harness/agy/fixtures. The card's one tap sends the one key
// the lab proved on that screen, ctrl+k, through the key gate, bound to the alert the person saw: the
// tool call in it is part of the binding, so a tap on one call never approves another.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { lineText, splitLines } from "../../web/src/lib/blocks.ts";
import type { AskReply } from "../../web/src/lib/surface/ask.ts";
import { liftDialog, readerBlocks } from "../../web/src/lib/surface/lift.ts";
import { profileFor, resetProfileLog } from "../../web/src/lib/surface/profile.ts";
import { askOf, type Ask } from "../../web/src/lib/surface/surface.ts";
import type { AgentView } from "../types.ts";
import { AskAnswerer, AskBook, hashAsksAsThePhoneReads } from "./ask.ts";
import { maskPaneRead } from "../answer-mask.ts";
import { buildBlocks } from "../../web/src/lib/harness/index.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";
import { SurfaceShadow } from "./shadow.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "lib", "harness", "agy", "fixtures");
const fx = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

/** `┃ self needs approval for Bash`, `● Bash(ls /tmp)`, over an empty box. */
const APPROVAL = fx("agy--v1526-subagent-approval--w120.txt");
/** ctrl+k pressed there: the alert gone, the subagent runs on. */
const APPROVED = fx("agy--v1526-subagent-approved--w120.txt");
/** Two subagents wait; the alert shows `● Bash(ls /usr)`. */
const TWO = fx("agy--v1526-subagents-approval-two--w120.txt");
/** `┃ self has a question` over an empty box. */
const QUESTION = fx("agy--v1526-subagent-question--w120.txt");
/** ctrl+k pressed there: the subagent's view with agy's own question dialog. */
const PICKER = fx("agy--v1526-subagent-question-picker--w120.txt");
/** Live 2026-12-09, cut and scrubbed: three subagents wait, `↓ 1 more` under them. */
const RAIL = fx("agy--v1526-subagents-approval-rail--w131.txt");

const HARNESS = "agy";
const PANE = "%9";
const GEN = "agy:session-1";

class ScriptPane {
  keysSeen: string[] = [];
  onKeys: (keys: readonly string[], pane: ScriptPane) => void = () => undefined;
  /** Runs before every read; may change the screen. */
  beforeRead: ((pane: ScriptPane) => void) | null = null;
  constructor(public screen: string) {}

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.beforeRead?.(this);
    return Promise.resolve(muxOk({ paneId, text: this.screen, truncated: false, revision: 0 }));
  };

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    this.keysSeen.push(...keys);
    this.onKeys(keys, this);
    return Promise.resolve(muxAck());
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-ask-agy-alert-"));
  resetProfileLog();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function rig(screen: string) {
  const pane = new ScriptPane(screen);
  const clock = { now: 4_000_000 };
  const now = (): number => clock.now;
  const book = new AskBook(now, "test-salt");
  const answerer = new AskAnswerer({
    log: () => undefined,
    mux: pane,
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    book,
    ring: new RowRing(),
    profile: (name) => Promise.resolve(profileFor(name, "1.5.26", { log: () => undefined })),
    generation: () => GEN,
    now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const poll = (): Ask | null => book.publish(PANE, GEN, liftDialog(readerBlocks(splitLines(parseAnsi(pane.screen)), HARNESS)));
  const answer = (ask: Ask, optionId = "1"): Promise<AskReply> =>
    answerer.handle({ askId: ask.id, hash: ask.hash, optionId, origin: "person_tap" }, { session: "main", paneId: PANE, harness: HARNESS });
  return { pane, book, poll, answer };
}

describe("agy 1.5.26: the subagent alert's card", () => {
  test("the poll lifts the alert as an ask: the shadow says the pane shows one, so the state engine reads it blocked", async () => {
    for (const screen of [APPROVAL, QUESTION, RAIL]) {
      const { pane, book } = rig(screen);
      const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("1.5.26"), compare: false, log: () => undefined, asks: { book, generation: () => GEN } });
      // SAFETY: the shadow reads only `paneId` and `agent` of an AgentView (shadow.ts `observePane`).
      await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
      expect(shadow.askOnScreen(PANE)).toBe(true);
      expect(askOf(shadow.surfaceOf(PANE)!.modal)).toMatchObject({ kind: "menu", options: [{ id: "1" }] });
    }
  });

  test("the idle box after the approval shows no ask", async () => {
    const { pane, book } = rig(APPROVED);
    const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("1.5.26"), compare: false, log: () => undefined, asks: { book, generation: () => GEN } });
    // SAFETY: as above.
    await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
    expect(shadow.askOnScreen(PANE)).toBe(false);
  });

  test("Approve sends ctrl+k and nothing else, and the alert going is the evidence", async () => {
    const { pane, poll, answer } = rig(APPROVAL);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "ctrl+k") p.screen = APPROVED;
    };
    const ask = poll()!;
    expect(ask.options).toEqual([{ id: "1", label: "Approve" }]);
    const reply = await answer(ask);
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["ctrl+k"] });
    expect(pane.keysSeen).toEqual(["ctrl+k"]);
  });

  test("the same on the live rail with `↓ 1 more` under three waiting subagents", async () => {
    const { pane, poll, answer } = rig(RAIL);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "ctrl+k") p.screen = APPROVED;
    };
    const reply = await answer(poll()!);
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["ctrl+k"] });
    expect(pane.keysSeen).toEqual(["ctrl+k"]);
  });

  test("a tap on one call while another call's alert stands is refused, and no key goes", async () => {
    const { pane, poll, answer } = rig(TWO);
    const seen = poll()!;
    // The alert of `ls /usr` was answered at the desk; the next subagent's alert stands in its place.
    pane.screen = APPROVAL;
    const reply = await answer(seen);
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed" });
    expect(pane.keysSeen).toEqual([]);
  });

  test("a tap after the alert went is refused ask_gone, and no key goes", async () => {
    const { pane, poll, answer } = rig(APPROVAL);
    const ask = poll()!;
    pane.screen = APPROVED;
    const reply = await answer(ask);
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_gone" });
    expect(pane.keysSeen).toEqual([]);
  });

  test("Answer sends ctrl+k; agy's own question dialog replacing the alert is the evidence, and a question card of its own", async () => {
    const { pane, poll, answer } = rig(QUESTION);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "ctrl+k") p.screen = PICKER;
    };
    const ask = poll()!;
    expect(ask.options).toEqual([{ id: "1", label: "Answer" }]);
    const reply = await answer(ask);
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["ctrl+k"] });
    expect(pane.keysSeen).toEqual(["ctrl+k"]);
    expect(poll()).toMatchObject({ kind: "question", options: [{ label: "Red" }, { label: "Blue" }] });
  });
});

// Live 2026-12-09: Approve did nothing on an alert whose tool call held `PGPASSWORD=…`. The phone reads the
// pane masked (bridge/redact.ts) and its menu tap goes out only under the hash of the dialog it lifted from
// those rows (lib/dialog-ask.ts `cardHashesOf`); the bridge hashed the unmasked rows, so the two never met
// and every tap ended "the dialog changed" with nothing sent.
describe("agy 1.5.26: an alert whose call shows a secret", () => {
  const SECRET = APPROVAL.replace(/ls \/tmp\)/u, 'PGPASSWORD=password psql -h 127.0.0.1 -c "select 1")');
  /** The rows a phone reads: the mirror as the bridge answers it with the mask on. */
  const phoneRows = (screen: string) => splitLines(parseAnsi(maskPaneRead({ paneId: PANE, text: screen, truncated: false, revision: 0 }).text));
  afterEach(() => hashAsksAsThePhoneReads(false));

  test("the ask's hash is the hash of the card the phone draws from the masked rows", async () => {
    hashAsksAsThePhoneReads(true);
    const { pane, book } = rig(SECRET);
    const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("1.5.26"), compare: false, log: () => undefined, asks: { book, generation: () => GEN } });
    // SAFETY: the shadow reads only `paneId` and `agent` of an AgentView (shadow.ts `observePane`).
    await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
    const ask = askOf(shadow.surfaceOf(PANE)!.modal)!;
    const rows = phoneRows(SECRET);
    expect(rows.map(lineText).join("\n")).toContain("PGPASSWORD=••••••••");
    const blocks = buildBlocks(rows, { agent: HARNESS });
    const card = blocks.find((block) => block.kind === "menu");
    if (card === undefined || card.kind !== "menu") throw new Error("the masked rows lifted no menu card");
    // The phone's card hash (lib/dialog-ask.ts `cardHashesOf`): the dialog lifted from the same blocks, when it is the card's.
    const lifted = liftDialog(blocks)!;
    expect(lifted.block).toBe(card);
    expect(lifted.hash).toBe(ask.hash);
  });

  test("a tap under that hash approves the call with ctrl+k", async () => {
    hashAsksAsThePhoneReads(true);
    const { pane, poll, answer } = rig(SECRET);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "ctrl+k") p.screen = APPROVED;
    };
    const reply = await answer(poll()!);
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["ctrl+k"] });
    expect(pane.keysSeen).toEqual(["ctrl+k"]);
  });

  test("with the mask off the phone reads the rows as they are, and the hashes still meet", async () => {
    const { pane, book } = rig(SECRET);
    const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("1.5.26"), compare: false, log: () => undefined, asks: { book, generation: () => GEN } });
    // SAFETY: as above.
    await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
    const blocks = buildBlocks(splitLines(parseAnsi(SECRET)), { agent: HARNESS });
    const card = blocks.find((block) => block.kind === "menu");
    if (card === undefined || card.kind !== "menu") throw new Error("the rows lifted no menu card");
    expect(liftDialog(blocks)!.hash).toBe(askOf(shadow.surfaceOf(PANE)!.modal)!.hash);
  });
});

// Live 2026-12-09: a call taller than the screen, its head and rule off the top (agy/alert.ts). The pane reads
// blocked, and Approve sends ctrl+k bound to the rows on screen, as the terminal offers it.
describe("agy 1.5.26: an alert taller than the screen", () => {
  const TALL = fx("agy--v1526-subagent-approval-tall--w120.txt");

  test("the shadow reads it as an ask, so the state engine marks the pane blocked", async () => {
    const { pane, book } = rig(TALL);
    const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("1.5.26"), compare: false, log: () => undefined, asks: { book, generation: () => GEN } });
    // SAFETY: the shadow reads only `paneId` and `agent` of an AgentView (shadow.ts `observePane`).
    await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
    expect(shadow.askOnScreen(PANE)).toBe(true);
    expect(askOf(shadow.surfaceOf(PANE)!.modal)).toMatchObject({ kind: "menu", options: [{ id: "1", label: "Approve" }] });
  });

  test("Approve sends ctrl+k and nothing else", async () => {
    const { pane, poll, answer } = rig(TALL);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "ctrl+k") p.screen = APPROVED;
    };
    const reply = await answer(poll()!);
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["ctrl+k"] });
    expect(pane.keysSeen).toEqual(["ctrl+k"]);
  });

  test("a tap on the tall call while a normal alert stands in its place is refused, and no key goes", async () => {
    const { pane, poll, answer } = rig(TALL);
    const seen = poll()!;
    pane.screen = APPROVAL;
    const reply = await answer(seen);
    expect(reply.receipt?.outcome).toBe("refused");
    expect(pane.keysSeen).toEqual([]);
  });
});
