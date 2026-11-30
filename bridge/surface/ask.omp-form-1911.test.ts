// omp 19.1.1's one-question Ask form answered from the phone (issue 866, ADR 0151 rule 3h), against the
// captures of a live lab on omp 19.1.1 (`omp--v19-1-1-ask-*--w120.txt`, ASK_NOTES.md "omp 19.1.1"). On a
// form of one field, Enter on an option SUBMITS it: the box collapses to `✔ <label>` and no review page
// follows. So the question card's one tap is the whole answer: the walk, the read back, Enter, and the
// collapsed row must name the tapped option. A collapsed row that names another answer is not answered.
// The 19.0.0 path (Enter opens the review page, its Submit is the second card) is ask.omp-form.test.ts.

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

/** The pointer and `◉` on Red, the model's `checked` default. */
const DEFAULT = fx("omp--v19-1-1-ask-default--w120.txt");
/** One Down later: the pointer on Green, `◉` still on Red. */
const DEFAULT_MOVED = fx("omp--v19-1-1-ask-default-moved--w120.txt");
/** Enter on Green: the box collapsed to `✔ Green`. */
const ANSWERED = fx("omp--v19-1-1-ask-answered--w120.txt");
/** The same question with no default: the pointer on Red, no `◉`; two earlier answers above it. */
const NODEFAULT = fx("omp--v19-1-1-ask-nodefault--w120.txt");
const NODEFAULT_MOVED = fx("omp--v19-1-1-ask-nodefault-moved--w120.txt");
/** Enter on Green: the newest box collapsed to `✔ Green`, under the earlier `✔ Green` and `✔ Red`. */
const NODEFAULT_ANSWERED = fx("omp--v19-1-1-ask-nodefault-answered--w120.txt");
/** Down past `Other`: the review page, `✓ Red` (the default) and `❯ Submit`. */
const REVIEW = fx("omp--v19-1-1-ask-review--w120.txt");
/** Up from the review page: back on the question, the pointer on `Other`. */
const REVIEW_UP = fx("omp--v19-1-1-ask-review-up--w120.txt");

const PANE = "%7";
const GEN = "omp:session-1";

const MARK = "\u001b[38;2;0;255;136m✔\u001b[39m ";
const LABEL = (text: string): string => `\u001b[38;2;156;163;176m${text}\u001b[39m`;

/** The screen with its newest collapsed row `✔ <from>` drawn as `drawn` (`visible` columns wide), the row's width kept. */
function lastRowAs(screen: string, from: string, drawn: string, visible: number): string {
  const all = [...screen.matchAll(new RegExp(`${MARK.replace(/[[\]]/gu, "\\$&")}${LABEL(from).replace(/[[\]]/gu, "\\$&")}( +)`, "gu"))];
  const last = all.at(-1);
  if (last?.index === undefined) throw new Error(`no ✔ ${from} row`);
  const pad = " ".repeat(last[1]!.length + 2 + from.length - visible);
  return `${screen.slice(0, last.index)}${drawn}${pad}${screen.slice(last.index + last[0].length)}`;
}

/** The newest collapsed answer `✔ <from>` drawn as `✔ <to>`. */
const echoAs = (screen: string, from: string, to: string): string => lastRowAs(screen, from, `${MARK}${LABEL(to)}`, 2 + to.length);
/** The newest collapsed answer drawn as omp's `(no answer)`, two columns further in. */
const noAnswer = (screen: string, from: string): string => lastRowAs(screen, from, `  ${LABEL("(no answer)")}`, 2 + "(no answer)".length);

/** The screen with its newest box (the last `╭` row down to its `╰` row) taken out: the frame before omp draws it. */
function withoutNewestBox(screen: string): string {
  const rows = screen.split("\n");
  const top = rows.findLastIndex((row) => row.includes("╭"));
  const bottom = rows.findIndex((row, i) => i > top && row.includes("╰"));
  if (top < 0 || bottom < 0) throw new Error("no box");
  return [...rows.slice(0, top), ...rows.slice(bottom + 1)].join("\n");
}

class ScriptPane {
  keysSeen: string[] = [];
  reads = 0;
  /** Screens the next reads show, one per read; the last one stays. */
  frames: string[] = [];
  onKeys: (keys: readonly string[], pane: ScriptPane) => void = () => undefined;
  constructor(public screen: string) {}

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.reads++;
    const next = this.frames.shift();
    if (next !== undefined) this.screen = next;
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
  dir = mkdtempSync(join(tmpdir(), "collie-ask-omp-1911-"));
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
    profile: (name) => Promise.resolve(profileFor(name, "19.1.1", { log: () => undefined })),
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

/** A pane that moves through the lab's screens as the keys arrive: Down to `moved`, Enter to `after`. */
function scripted(start: string, moved: string, after: string) {
  const r = rig(start);
  r.pane.onKeys = (keys, p) => {
    if (keys.join(",") === "Down") p.screen = moved;
    if (keys.join(",") === "Enter") p.screen = after;
  };
  return r;
}

describe("omp 19.1.1: Enter on an option of a one-field form submits it", () => {
  test("with the model's default: a tap on Green sends Down, Enter and settles as sent on `✔ Green`", async () => {
    const { pane, poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, ANSWERED);
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue"]);
    const reply = await tap(ask, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
    expect(reply.receipt?.reason).toBeUndefined();
    expect(reply.detail).toBeUndefined();
    // No review card waits: the collapsed box is no dialog.
    expect(poll()).toBeNull();
  });

  test("with no default: the newest collapsed row is read, not the earlier answers above it", async () => {
    const { pane, poll, tap } = scripted(NODEFAULT, NODEFAULT_MOVED, NODEFAULT_ANSWERED);
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
    expect(poll()).toBeNull();
  });

  test("the pointed row is Enter alone, and its own collapsed row settles it", async () => {
    const { pane, poll, tap } = rig(DEFAULT);
    pane.onKeys = (_keys, p) => {
      p.screen = echoAs(ANSWERED, "Green", "Red");
    };
    const reply = await tap(poll()!, "Red");
    expect(pane.keysSeen).toEqual(["Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
  });

  test("a collapsed row that names another answer is not reported as answered", async () => {
    const { pane, poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, echoAs(ANSWERED, "Green", "Blue"));
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("unknown");
    expect(reply.receipt?.reason).toBe("no_evidence");
    expect(reply.detail).toBe("The keys went out, but the dialog did not show it was answered.");
    // The person gets the screen with the answer omp took.
    expect(reply.surface).toBeDefined();
  });

  test("a collapsed row with no answer is not reported as answered either", async () => {
    // omp draws `(no answer)` when a review page is submitted empty (lab capture 12).
    const empty = noAnswer(ANSWERED, "Green");
    const texts = splitLines(parseAnsi(empty)).map(lineText);
    expect(texts.some((row) => row.startsWith("│    (no answer)") && row.length === texts.find((r) => r.includes("Which colour?"))!.length)).toBe(true);
    const { pane, poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, empty);
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("unknown");
  });

  test("the pointer on Other after Up from the review page is no card", () => {
    expect(rig(REVIEW_UP).poll()).toBeNull();
  });
});

describe("omp 19.1.1: the review page is still reached past Other, and its Submit is the second card", () => {
  test("the review card's Submit sends one Enter and settles as sent on the marked answer", async () => {
    const { pane, poll, tap } = rig(REVIEW);
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["Submit"]);
    pane.onKeys = (_keys, p) => {
      p.screen = echoAs(ANSWERED, "Green", "Red");
    };
    const reply = await tap(ask, "Submit");
    expect(pane.keysSeen).toEqual(["Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
  });

  test("a collapsed row that names another answer than the marked one is not reported as answered", async () => {
    const { pane, poll, tap } = rig(REVIEW);
    pane.onKeys = (_keys, p) => {
      p.screen = ANSWERED;
    };
    const reply = await tap(poll()!, "Submit");
    expect(pane.keysSeen).toEqual(["Enter"]);
    expect(reply.receipt?.outcome).toBe("unknown");
  });
});

describe("omp 19.1.1: the after read waits for the tap's own collapsed row", () => {
  /** A pane that walks Down to `moved`, and on Enter shows `frames` one read each, the last one staying. */
  function framed(start: string, moved: string, frames: string[]) {
    const r = rig(start);
    r.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down") p.screen = moved;
      if (keys.join(",") === "Enter") p.frames = [...frames];
    };
    return r;
  }

  const NO_BOX = withoutNewestBox(ANSWERED);

  test("the form gone with no row yet, then `✔ Green` two reads later: sent", async () => {
    const { pane, poll, tap } = framed(DEFAULT, DEFAULT_MOVED, [NO_BOX, NO_BOX, ANSWERED]);
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.frames).toEqual([]);
  });

  test("the form gone with no row yet, then `✔ Green` the next read: sent", async () => {
    const { pane, poll, tap } = framed(DEFAULT, DEFAULT_MOVED, [NO_BOX, ANSWERED]);
    const reply = await tap(poll()!, "Green");
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.frames).toEqual([]);
  });

  test("an earlier answer's `✔ Red` at the tail first, then the tap's `✔ Green`: sent", async () => {
    const stale = withoutNewestBox(NODEFAULT_ANSWERED);
    const { pane, poll, tap } = framed(NODEFAULT, NODEFAULT_MOVED, [stale, NODEFAULT_ANSWERED]);
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("sent");
    expect(pane.frames).toEqual([]);
  });

  test("an earlier answer's `✔ Red` through the whole bound: unknown, with no key sent again", async () => {
    const stale = withoutNewestBox(NODEFAULT_ANSWERED);
    const { pane, poll, tap } = framed(NODEFAULT, NODEFAULT_MOVED, [stale]);
    const reply = await tap(poll()!, "Green");
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    expect(reply.receipt?.outcome).toBe("unknown");
    expect(reply.receipt?.reason).toBe("no_evidence");
    expect(reply.detail).toBe("The keys went out, but the dialog did not show it was answered.");
  });

  test("another answer through the whole bound is read to its end before it is unknown", async () => {
    const { pane, poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, echoAs(ANSWERED, "Green", "Blue"));
    const before = pane.reads;
    const reply = await tap(poll()!, "Green");
    expect(reply.receipt?.outcome).toBe("unknown");
    // The check, the read back, then more than one after read: the first differing row did not end it.
    expect(pane.reads - before).toBeGreaterThan(3);
  });

  test("`(no answer)` through the whole bound: unknown", async () => {
    const { poll, tap } = framed(DEFAULT, DEFAULT_MOVED, [NO_BOX, noAnswer(ANSWERED, "Green")]);
    const reply = await tap(poll()!, "Green");
    expect(reply.receipt?.outcome).toBe("unknown");
    expect(reply.receipt?.reason).toBe("no_evidence");
  });

  test("no row the reader can read through the whole bound: the form closed stands, sent", async () => {
    const { pane, poll, tap } = framed(DEFAULT, DEFAULT_MOVED, [NO_BOX]);
    const before = pane.reads;
    const reply = await tap(poll()!, "Green");
    expect(reply.receipt?.outcome).toBe("sent");
    expect(reply.detail).toBeUndefined();
    expect(pane.reads - before).toBeGreaterThan(3);
  });

  test("a row cut with `…` that starts the tapped label: sent", async () => {
    const { poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, echoAs(ANSWERED, "Green", "Gree…"));
    expect((await tap(poll()!, "Green")).receipt?.outcome).toBe("sent");
  });

  test("a row cut with `…` that does not start the tapped label: unknown", async () => {
    const { poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, echoAs(ANSWERED, "Green", "Blue…"));
    const reply = await tap(poll()!, "Green");
    expect(reply.receipt?.outcome).toBe("unknown");
    expect(reply.receipt?.reason).toBe("no_evidence");
  });

  test("a row cut with `…` to fewer than four characters names no answer: unknown", async () => {
    const { poll, tap } = scripted(DEFAULT, DEFAULT_MOVED, echoAs(ANSWERED, "Green", "Gre…"));
    expect((await tap(poll()!, "Green")).receipt?.outcome).toBe("unknown");
  });
});
