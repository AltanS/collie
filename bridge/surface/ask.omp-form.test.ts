// omp 19's Ask form answered from the phone (issue 866, ADR 0151 rule 3h), against the captures of the
// live lab on omp 19.0.0 (`omp--v19-0-0-ask-*`). Two taps, each one walk, one read back and one commit:
// the question card, then the review card. A scripted pane swaps the captures as the keys arrive and
// answers every read at revision 0, as Herdr does. A state the lab did not save (the pointer on the first
// option of the number form) is the capture with the pointer moved, escapes kept.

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
import type { Ask } from "../../web/src/lib/surface/surface.ts";
import { AskAnswerer, AskBook } from "./ask.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
const fx = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

const THIRD = fx("omp--v19-0-0-ask-single-third--w120.txt");
const REVIEW_THIRD = fx("omp--v19-0-0-ask-review-third--w120.txt");
const REVIEW_EMPTY = fx("omp--v19-0-0-ask-review-empty--w120.txt");
const COLOURS = fx("omp--v19-0-0-ask-single--w120.txt");
const MULTI = fx("omp--v19-0-0-ask-multi--w120.txt");
const ANSWERED = fx("omp--v19-0-0-ask-answered--w80.txt");

const PANE = "%7";
const GEN = "omp:session-1";

// The pointed row and a plain row of the number form, as omp 19.0.0 paints them.
const POINTED = (label: string): string => `│\u001b[39m \u001b[38;2;0;180;255m❯ \u001b[38;2;107;114;128m○\u001b[39m \u001b[38;2;0;180;255m${label}\u001b[39m`;
const PLAIN = (label: string): string => `│\u001b[39m   \u001b[38;2;107;114;128m○\u001b[39m ${label}`;

/** The number form with the pointer moved from `from` to `to`: two columns each way, widths kept. */
function pointerMoved(screen: string, from: string, to: string): string {
  if (!screen.includes(POINTED(from)) || !screen.includes(`${PLAIN(to)} `)) throw new Error(`no ${from} or ${to} row`);
  return screen.replace(POINTED(from), PLAIN(from)).replace(`${PLAIN(to)} `, `${POINTED(to)} `);
}

/** The number form with the pointer on its first option, One. */
const FIRST = pointerMoved(THIRD, "Three", "One");
const SECOND = pointerMoved(THIRD, "Three", "Two");

class ScriptPane {
  keysSeen: string[] = [];
  onKeys: (keys: readonly string[], pane: ScriptPane) => void = () => undefined;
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
  dir = mkdtempSync(join(tmpdir(), "collie-ask-omp-form-"));
  resetProfileLog();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function rig(screen: string) {
  const pane = new ScriptPane(screen);
  const clock = { now: 3_000_000 };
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
    profile: (name) => Promise.resolve(profileFor(name, "19.0.0", { log: () => undefined })),
    generation: () => GEN,
    now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const poll = (): Ask | null => book.publish(PANE, GEN, liftDialog(readerBlocks(splitLines(parseAnsi(pane.screen)), "omp")));
  const tap = (ask: Ask, label: string): Promise<AskReply> => {
    const option = ask.options.find((o) => o.label === label);
    if (option === undefined) throw new Error(`no ${label} in ${ask.options.map((o) => o.label).join(", ")}`);
    return answerer.handle({ askId: ask.id, hash: ask.hash, optionId: option.id, origin: "person_tap" }, { session: "main", paneId: PANE, harness: "omp" });
  };
  return { pane, poll, tap };
}

describe("omp 19's one-question Ask form, two taps", () => {
  test("a tap on option 3 sends Down, Down, Enter", async () => {
    const { pane, poll, tap } = rig(FIRST);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down,Down") p.screen = THIRD;
      if (keys.join(",") === "Enter") p.screen = REVIEW_THIRD;
    };
    const reply = await tap(poll()!, "Three");
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.keysSeen).toEqual(["Down", "Down", "Enter"]);
    // The Enter only filled the radio and opened the review page: the next card is the review's.
    expect(poll()!.options.map((o) => o.label)).toEqual(["Submit"]);
  });

  test("the review card's Submit sends one Enter, and the collapsed row confirms the answer", async () => {
    const { pane, poll, tap } = rig(REVIEW_THIRD);
    // The lab's collapsed box names its own answer (Pear); here it names the marked one, Three, same width.
    const answeredThree = splitLines(parseAnsi(ANSWERED)).map(lineText).join("\n").replace("✔ Pear ", "✔ Three");
    expect(answeredThree).toContain("✔ Three");
    pane.onKeys = (_keys, p) => {
      p.screen = answeredThree;
    };
    const reply = await tap(poll()!, "Submit");
    expect(pane.keysSeen).toEqual(["Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
    expect(poll()).toBeNull();
  });

  test("a pointer that does not move after Down stops the recipe", async () => {
    const { pane, poll, tap } = rig(FIRST);
    const reply = await tap(poll()!, "Three");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(reply.receipt?.reason).toBe("ask_mismatch");
    expect(pane.keysSeen).toEqual(["Down", "Down"]);
  });

  test("a pointer that stops one row short gets no Enter", async () => {
    const { pane, poll, tap } = rig(FIRST);
    pane.onKeys = (_keys, p) => {
      p.screen = SECOND;
    };
    const reply = await tap(poll()!, "Three");
    expect(reply.receipt?.reason).toBe("ask_mismatch");
    expect(pane.keysSeen).not.toContain("Enter");
  });

  test("a review page with another label stops before Submit", async () => {
    // The page as text, escapes off, so one answer can be moved to another of the same width.
    const page = splitLines(parseAnsi(REVIEW_THIRD)).map(lineText).join("\n");
    expect(page).toContain("One   Two   ✓ Three");
    const { pane, poll, tap } = rig(page);
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["Submit"]);
    // Between the card and the tap the desk walked back and chose Two: the page now marks Two.
    pane.screen = page.replace("One   Two   ✓ Three", "One   ✓ Two   Three");
    expect(poll()!.hash).not.toBe(ask.hash);
    const reply = await tap(ask, "Submit");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(pane.keysSeen).toEqual([]);
  });

  test("a review page with the empty mark never gets Enter", async () => {
    expect(rig(REVIEW_EMPTY).poll()).toBeNull();
    // A review card minted on the marked page, and the page lost its answer before the tap.
    const { pane, poll, tap } = rig(REVIEW_THIRD);
    const ask = poll()!;
    pane.screen = REVIEW_EMPTY;
    const reply = await tap(ask, "Submit");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(pane.keysSeen).toEqual([]);
  });

  test("the form changed between the tap and the first key refuses", async () => {
    const { pane, poll, tap } = rig(FIRST);
    const ask = poll()!;
    pane.screen = COLOURS;
    const reply = await tap(ask, "Three");
    expect(reply.receipt?.outcome).toBe("refused");
    expect(reply.receipt?.reason).toBe("ask_changed");
    expect(pane.keysSeen).toEqual([]);
  });

  test("a ticking status line does not refuse", async () => {
    const { pane, poll, tap } = rig(FIRST);
    const ask = poll()!;
    expect(FIRST).toContain("❓ 16s");
    // The turn's seconds under the form tick at every read; the ask binds the box alone.
    let second = 16;
    pane.beforeRead = (p) => {
      second++;
      p.screen = p.screen.replace(/❓ \d+s/u, `❓ ${String(second)}s`);
    };
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down,Down") p.screen = THIRD;
      if (keys.join(",") === "Enter") p.screen = REVIEW_THIRD;
    };
    const reply = await tap(ask, "Three");
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.keysSeen).toEqual(["Down", "Down", "Enter"]);
  });

  test("the Other row is not tappable", () => {
    const ask = rig(FIRST).poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["One", "Two", "Three"]);
  });

  test("a form of several questions: a tap answers the open one", async () => {
    const { pane, poll, tap } = rig(MULTI);
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue"]);
    // The Enter fills the radio and opens the next question: the box is another one.
    pane.onKeys = (_keys, p) => {
      p.screen = REVIEW_THIRD;
    };
    const reply = await tap(ask, "Red");
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.keysSeen).toEqual(["Enter"]);
  });
});
