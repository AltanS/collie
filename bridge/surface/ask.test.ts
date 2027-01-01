// Ask v1 against scripted screens (M56 spec 08). The screens are real captures from the fixture
// corpus; a scripted multiplexer swaps them as keys arrive, and answers every read at revision 0, as
// Herdr does. Covered: the dialog changes between the lift and the answer; two permissions in a row;
// the /model picker followed by "Switch model?"; a menu whose highlighted row does not move; the same
// id twice; the unread card; the read back before Enter; the ask lifetime; the pane generation.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, muxUnconfirmed, muxUnreachable, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { cropRawColumns } from "../../web/src/lib/column-range.ts";
import type { Answer, AskReply } from "../../web/src/lib/surface/ask.ts";
import { surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { liftDialog, readerBlocks } from "../../web/src/lib/surface/lift.ts";
import { loadProfiles, profileFor, resetProfileLog } from "../../web/src/lib/surface/profile.ts";
import { askOf, type Ask } from "../../web/src/lib/surface/surface.ts";
import type { AgentView } from "../types.ts";
import { ASK_LIFETIME_MS, AskAnswerer, AskBook, askBinding, NO_EDGE_DETAIL, planFor, planKeysFor, sameDialog, UNCONFIRMED_COMMIT_DETAIL, UNCONFIRMED_WALK_DETAIL } from "./ask.ts";
import { KeyGate, type TokenOrigin, type KeyToken } from "./key-gate.ts";
import { RowRing, SessionLocks } from "./protocol.ts";
import { RequestStore } from "./requests.ts";
import { SurfaceShadow } from "./shadow.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
const fx = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

const PICKER = fx("claude--menu-model-picker.txt");
const SWITCH_YES = fx("claude--v2289-switch-model-yes.txt");
const SWITCH_NO = fx("claude--v2289-switch-model-no.txt");
const BASH = fx("claude--permission-bash.txt");
const EDIT = fx("claude--permission-edit.txt");
const IDLE = fx("claude--v2301-idle.txt");
const UNREAD = fx("claude-lab--tasks-panel--w40.txt");
const W82 = fx("claude-lab--permission-bash-v2291--w82.txt");
const BG_RM = fx("claude--v2303-permission-bash-bg-agent-rm--w160.txt");
const BG_RM_W80 = fx("claude--v2303-permission-bash-bg-agent-rm--w80.txt");
const RESUME_FIRST = fx("claude--v2303-menu-resume-picker--w160-first.txt");
const RESUME_SECOND = fx("claude--v2303-menu-resume-picker--w160-second.txt");
const CORE_PERMISSION = fx("claude--v21314-core-permission--w120.txt");

const HARNESS = "claude";
const PANE = "%1";
const GEN = "claude:session-1";

/** A pane that shows one capture at a time and swaps it as keys arrive. Every read is revision 0. */
class ScriptPane {
  screen: string;
  keysSeen: string[] = [];
  reads = 0;
  /** What a key does to the screen. The default does nothing: a dialog that ignores the key. */
  onKeys: (keys: readonly string[], pane: ScriptPane) => void = () => undefined;
  /** Runs before every read; may change the screen. */
  beforeRead: ((pane: ScriptPane, n: number) => void) | null = null;
  /** What the multiplexer answers to a key batch. The default confirms it. */
  keysAnswer: (keys: readonly string[]) => MuxAck = () => muxAck();
  /**
   * How read `n` comes back: whole (the default), `partial` (the multiplexer marks it so, and its rows
   * are `partialScreen`, the dialog missing), or `failed` (the multiplexer did not answer).
   */
  readAnswer: (n: number) => "whole" | "partial" | "failed" = () => "whole";
  partialScreen = "";

  constructor(screen: string) {
    this.screen = screen;
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.reads++;
    this.beforeRead?.(this, this.reads);
    const how = this.readAnswer(this.reads);
    if (how === "failed") return Promise.resolve(muxUnreachable("the multiplexer did not answer"));
    if (how === "partial") return Promise.resolve(muxOk({ paneId, text: this.partialScreen, truncated: false, revision: 0, partial: true }));
    return Promise.resolve(muxOk({ paneId, text: this.screen, truncated: false, revision: 0 }));
  };

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    this.keysSeen.push(...keys);
    this.onKeys(keys, this);
    return Promise.resolve(this.keysAnswer(keys));
  };
}

/** A gate where a person presses a key at the desk right before the next commit token is minted. */
class DeskGate extends KeyGate {
  deskBefore: string | null = null;
  override mint(paneId: string, keys: readonly string[], revision: number, origin?: TokenOrigin): KeyToken {
    if (this.deskBefore !== null && keys.includes(this.deskBefore)) {
      this.deskBefore = null;
      void this.press(paneId, ["Up"], "person_tap");
    }
    return super.mint(paneId, keys, revision, origin);
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-ask-"));
  resetProfileLog();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The pane generation the rig answers; a test sets it to null or another value. */
interface Generation {
  value: string | null;
}

interface Rig {
  pane: ScriptPane;
  gate: DeskGate;
  store: RequestStore;
  book: AskBook;
  answerer: AskAnswerer;
  clock: { now: number };
  generation: Generation;
  /** One poll: lift the screen as the shadow does and publish it, the ask the phone would see. */
  poll: () => Ask | null;
  answer: (ask: Ask, optionId: string, over?: Partial<Answer>) => Promise<AskReply>;
  /** The answerer's log lines. */
  logs: string[];
}

function rig(screen: string, harness: string = HARNESS, version = "2.1.200"): Rig {
  const pane = new ScriptPane(screen);
  const clock = { now: 2_000_000 };
  const now = (): number => clock.now;
  const gate = new DeskGate(pane, now);
  const store = new RequestStore(join(dir, "sends"), now);
  const book = new AskBook(now, "test-salt");
  const generation: Generation = { value: GEN };
  const logs: string[] = [];
  const answerer = new AskAnswerer({
    log: (line) => logs.push(line),
    mux: pane,
    gate,
    store,
    locks: new SessionLocks(),
    book,
    ring: new RowRing(),
    profile: (name) => Promise.resolve(profileFor(name, version, { log: () => undefined })),
    generation: () => generation.value,
    now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const poll = (): Ask | null => {
    const rows = splitLines(parseAnsi(pane.screen));
    return book.publish(PANE, generation.value ?? "gone", liftDialog(readerBlocks(rows, harness)));
  };
  const answer = (ask: Ask, optionId: string, over: Partial<Answer> = {}): Promise<AskReply> =>
    answerer.handle({ askId: ask.id, hash: ask.hash, optionId, origin: "person_tap", ...over }, { session: "main", paneId: PANE, harness });
  return { pane, gate, store, book, answerer, clock, generation, poll, answer, logs };
}

function idOf(ask: Ask, label: string): string {
  const option = ask.options.find((o) => o.label === label);
  if (option === undefined) throw new Error(`no option ${label} in ${ask.options.map((o) => o.label).join(", ")}`);
  return option.id;
}

function neverEnter(pane: ScriptPane): void {
  expect(pane.keysSeen.filter((key) => key === "Enter")).toEqual([]);
}

describe("the ask book", () => {
  test("the same dialog keeps its id across polls; the id is bound to the generation, the hash and the block text, never the revision", () => {
    const { poll, book, generation } = rig(BASH);
    const a = poll()!;
    const b = poll()!;
    expect(a.id).toMatch(/^ask-[0-9a-f]{14}$/u);
    expect(b.id).toBe(a.id);
    const entry = book.entry(a.id)!;
    const rows = splitLines(parseAnsi(BASH));
    const dialog = liftDialog(readerBlocks(rows, HARNESS))!;
    expect(entry.binding).toBe(askBinding(GEN, dialog));
    expect(askBinding("claude:session-2", dialog)).not.toBe(entry.binding);
    // Another generation on the same pane is another ask, even with the same screen.
    generation.value = "claude:session-2";
    expect(poll()!.id).not.toBe(a.id);
  });

  test("a spent id never comes back: the same screen after an answer gets a new id", () => {
    const { poll, book } = rig(BASH);
    const a = poll()!;
    book.spend(a.id);
    const b = poll()!;
    expect(b.id).not.toBe(a.id);
    expect(b.hash).toBe(a.hash);
  });

  test("ids from two books (a restart) never repeat for the same screen", () => {
    const a = new AskBook(() => 0, "boot-1");
    const b = new AskBook(() => 0, "boot-2");
    const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(BASH)), HARNESS))!;
    expect(a.publish(PANE, GEN, dialog)!.id).not.toBe(b.publish(PANE, GEN, dialog)!.id);
  });

  test("the poll's Surface carries the book's id, so the phone's id is the one the route knows", async () => {
    const { pane, book, answerer } = rig(BASH);
    const shadow = new SurfaceShadow({ mux: pane, pollMs: 1000, version: () => Promise.resolve("2.1.200"), compare: false, asks: { book, generation: () => GEN } });
    // SAFETY: the shadow reads only `paneId` and `agent` of an AgentView (shadow.ts `observePane`).
    await shadow.observe([{ paneId: PANE, agent: HARNESS } as AgentView]);
    const surface = shadow.surfaceOf(PANE)!;
    expect(askOf(surface.modal)?.id).toBe(book.currentAsk(PANE)!.id);
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const ask = book.currentAsk(PANE)!;
    const reply = await answerer.handle({ askId: ask.id, hash: ask.hash, optionId: idOf(ask, "Yes"), origin: "person_tap" }, { session: "main", paneId: PANE, harness: HARNESS });
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });
});

// The bullet of the tool row above the dialog blinks on a live Claude: "●" and " " take turns about
// once a second. It sits outside the dialog block, so it must never change the ask.
function blink(screen: string): string {
  const rows = screen.split("\n");
  const at = rows.findIndex((row) => row.includes("●") && row.includes("Bash"));
  if (at < 0) throw new Error("no tool row with a bullet");
  rows[at] = rows[at]!.replace("●", " ");
  return rows.join("\n");
}

function liftOf(screen: string) {
  return liftDialog(readerBlocks(splitLines(parseAnsi(screen)), HARNESS))!;
}

// A permission that answers itself on a timer (Claude Code 2.1.306, a built-in safety check on an
// unattended session) prints the time left inside the dialog and redraws it every second: "1:20"
// (minutes:seconds), or "about 2 minutes" / "about 45 seconds" in its other rendering (both read from
// the 2.1.306 binary). Written into the real rm capture under its explanation row, as the owner's
// phone showed it on 2026-10-29. `breakAfter` wraps the sentence after that many words, as a narrow
// box does; `sentence` replaces the harness wording.
const DENY_SENTENCE = (clock: string) => `⚠ Claude Code will automatically deny this request in ${clock}, to avoid blocking progress on an unattended session`;
const BLOCK_SENTENCE = (clock: string) => `⚠ Claude Code will automatically block this request in ${clock}, to avoid holding up an unattended session`;
function countdown(screen: string, clock: string, breakAfter?: number, sentence = DENY_SENTENCE): string {
  const rows = screen.split("\n");
  const at = rows.findIndex((row) => row.includes("Dangerous rm operation"));
  if (at < 0) throw new Error("no explanation row");
  const lead = " \u001b[0m\u001b[2m│\u001b[0m \u001b[38;2;255;193;7m";
  const words = sentence(clock).split(" ");
  const lines = breakAfter === undefined ? [words.join(" ")] : [words.slice(0, breakAfter).join(" "), words.slice(breakAfter).join(" ")];
  rows.splice(at + 1, 0, ...lines.map((line) => `${lead}${line}\u001b[0m\r`));
  return rows.join("\n");
}

describe("a dialog's self-answer countdown is not part of the ask", () => {
  test("the clock ticking leaves the binding and the hash unchanged, in both renderings, however the sentence wraps", () => {
    // Words of the sentence: "⚠ Claude Code will automatically deny this request in" is 9, so 9 breaks
    // before the clock, 10 inside "about 45 seconds" or after "1:20,", 3 inside the harness words,
    // 14 in the tail. A clock of another width rewraps the sentence, so every break meets every clock.
    const reference = liftOf(countdown(BG_RM, "1:20"));
    // The grammar read the clock (the race guard's signature is literal); the binding reads it still.
    expect(reference.signature).toContain("automatically deny this request in 1:20");
    expect(reference.region).toContain("automatically deny this request in 0:00, to avoid blocking progress");
    for (const breakAfter of [undefined, 3, 9, 10, 14]) {
      for (const clock of ["1:20", "1:19", "0:59", "0:05", "about 2 minutes", "about 1 minute", "about 45 seconds", "about 1 second"]) {
        const after = liftOf(countdown(BG_RM, clock, breakAfter));
        expect(after.signature).toContain(clock.split(" ").at(-1)!);
        expect(after.hash).toBe(reference.hash);
        expect(askBinding(GEN, after)).toBe(askBinding(GEN, reference));
      }
    }
  });

  // The identity those reads compare is the question and the options (the command is the binding's
  // job, at the tap's entry); this pins that the clock row never enters it.
  test("the clock ticking is the same dialog to the check and read-back reads", () => {
    const reference = liftOf(countdown(BG_RM, "1:20"));
    for (const [clock, breakAfter] of [["1:19", undefined], ["0:05", 9], ["about 45 seconds", 10]] as const) {
      expect(sameDialog(reference, liftOf(countdown(BG_RM, clock, breakAfter)))).toBe(true);
    }
  });

  test("the Claude Code 2.1.330 block/holding-up countdown wording keeps the same binding, hash and ask id", async () => {
    const reference = liftOf(countdown(BG_RM, "1:20", undefined, BLOCK_SENTENCE));
    expect(reference.signature).toContain("automatically block this request in 1:20");
    for (const breakAfter of [undefined, 3, 9, 10, 14]) {
      for (const clock of ["1:20", "1:19", "0:59", "0:05", "about 2 minutes", "about 1 minute", "about 45 seconds", "about 1 second"]) {
        const after = liftOf(countdown(BG_RM, clock, breakAfter, BLOCK_SENTENCE));
        expect(after.hash).toBe(reference.hash);
        expect(askBinding(GEN, after)).toBe(askBinding(GEN, reference));
        expect(sameDialog(reference, after)).toBe(true);
      }
    }
    const { pane, poll, answer } = rig(countdown(BG_RM, "1:20", undefined, BLOCK_SENTENCE));
    const ask = poll()!;
    pane.screen = countdown(BG_RM, "1:19", undefined, BLOCK_SENTENCE);
    expect(poll()!.id).toBe(ask.id);
    let second = 18;
    pane.beforeRead = (p) => {
      p.screen = countdown(BG_RM, `1:${second--}`, undefined, BLOCK_SENTENCE);
    };
    pane.onKeys = (_keys, p) => {
      p.beforeRead = null;
      p.screen = IDLE;
    };
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });

  test("a clock in a sentence that is not the harness countdown still changes the ask", () => {
    const sentences = [
      (clock: string) => `⚠ Claude Code will automatically allow this request in ${clock}, to avoid blocking progress on an unattended session`,
      (clock: string) => `⚠ Claude Code will automatically allow this request in ${clock}, to avoid holding up an unattended session`,
      (clock: string) => `⚠ Claude Code will automatically deny this request in ${clock}, to avoid holding up an unattended session`,
      (clock: string) => `⚠ Claude Code will automatically block this request in ${clock}, to avoid blocking progress on an unattended session`,
      (clock: string) => `Agent will automatically deny this request in ${clock}, to avoid blocking progress on an unattended session`,
      (clock: string) => `⚠ Claude Code will automatically deny this request in ${clock} unless you stop it`,
    ];
    for (const sentence of sentences) {
      const at = (clock: string) => liftOf(countdown(BG_RM, clock, undefined, sentence));
      expect(at("1:19").hash).not.toBe(at("1:20").hash);
      expect(askBinding(GEN, at("1:19"))).not.toBe(askBinding(GEN, at("1:20")));
    }
  });

  test("another command under the same countdown is another ask", () => {
    const before = liftOf(countdown(BG_RM, "1:20"));
    const other = liftOf(countdown(BG_RM.replace("rm -f $D/*.wav", "rm -f $X/*.wav"), "1:20"));
    expect(askBinding(GEN, other)).not.toBe(askBinding(GEN, before));
  });

  test("a time elsewhere in the dialog still changes the ask", () => {
    const at = (time: string) => liftOf(countdown(BG_RM.replace("rm -f $D/*.wav", `rm -f $D/${time}/*.wav`), "1:20"));
    expect(askBinding(GEN, at("12:31"))).not.toBe(askBinding(GEN, at("12:30")));
    expect(at("12:31").hash).not.toBe(at("12:30").hash);
  });

  test("the ask keeps its id while the clock runs, and a tap read on a later second is sent", async () => {
    const { pane, poll, answer } = rig(countdown(BG_RM, "1:20"));
    const ask = poll()!;
    pane.screen = countdown(BG_RM, "1:19");
    expect(poll()!.id).toBe(ask.id);
    let second = 18;
    pane.beforeRead = (p) => {
      p.screen = countdown(BG_RM, `1:${second--}`);
    };
    pane.onKeys = (_keys, p) => {
      p.beforeRead = null;
      p.screen = IDLE;
    };
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });
});

describe("the ask binding covers the dialog block only", () => {
  test("a blink of the tool row's bullet above the dialog leaves the binding and the hash unchanged", () => {
    const before = liftOf(W82);
    const after = liftOf(blink(W82));
    expect(blink(W82)).not.toBe(W82);
    expect(after.region).not.toBeNull();
    expect(after.hash).toBe(before.hash);
    expect(askBinding(GEN, after)).toBe(askBinding(GEN, before));
    // The block runs from the dialog's top edge to the footer: the header, the subject, the question, the labels, the hints.
    expect(before.region!.split("\n")[0]).toMatch(/^─+$/u);
    expect(before.region).toContain("Bash command");
    expect(before.region).toContain("touch /tmp/claude-lab/project/scratch-one.txt");
    expect(before.region).toContain("Do you want to proceed?");
    expect(before.region!.trimEnd().split("\n").at(-1)).toContain("Esc to cancel");
    expect(before.region).not.toContain("Waiting");
  });

  test("a screen with no side panel is hashed and bound as before panels were read", () => {
    // Taken on the commit before this rule, one capture a kind.
    const table = [
      ["claude--permission-bash.txt", "08d3c5b2190578", "1ea540b1c70bab"],
      ["claude--menu-model-picker.txt", "0b6c111b809338", "01a6d2531927db"],
      ["claude--select-preview.txt", "19a5c8c110d866", "1dc61646254c7e"],
      ["claude--v2358-ask-tabs-multi-field--w56.txt", "0afec8ee235fdd", "02912527f5bd9d"],
      ["claude--v2358-ask-tabs-open--w56.txt", "105d6b177f0342", "1c72d0ed67652e"],
    ] satisfies [string, string, string][];
    expect(table.map(([name]) => [name, liftOf(fx(name)).hash, askBinding("gen", liftOf(fx(name)))])).toEqual(table);
  });

  test("a changed option label changes the binding", () => {
    const before = liftOf(W82);
    const after = liftOf(W82.replace("Yes, and switch to auto mode", "Yes, and switch to plan mode"));
    expect(askBinding(GEN, after)).not.toBe(askBinding(GEN, before));
    expect(after.hash).not.toBe(before.hash);
  });

  test("the ask keeps its id across blinks, and a tap after a blink is sent", async () => {
    const { pane, poll, answer } = rig(W82);
    const ask = poll()!;
    pane.screen = blink(W82);
    expect(poll()!.id).toBe(ask.id);
    pane.screen = W82;
    expect(poll()!.id).toBe(ask.id);
    // The check read sees the other phase of the blink.
    pane.beforeRead = (p) => {
      p.screen = blink(W82);
    };
    pane.onKeys = (_keys, p) => {
      p.beforeRead = null;
      p.screen = IDLE;
    };
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });

  test("a dialog with no top edge is served with its mark", () => {
    const rows = W82.split("\n");
    const edge = rows.findIndex((row) => row.includes("─".repeat(20)));
    const edgeless = [...rows.slice(0, edge), ...rows.slice(edge + 1)].join("\n");
    // The ask the bridge serves says so before any tap; a dialog with its edge carries no mark.
    expect(rig(edgeless).poll()!.edge).toBe("missing");
    expect(rig(W82).poll()!.edge).toBeUndefined();
    expect("edge" in rig(W82).poll()!).toBe(false);
  });

  test("an answer to it is refused with NO_EDGE_DETAIL and no key is sent: never a bind to the rows above", async () => {
    const rows = W82.split("\n");
    const edge = rows.findIndex((row) => row.includes("─".repeat(20)));
    expect(edge).toBeGreaterThan(0);
    const edgeless = [...rows.slice(0, edge), ...rows.slice(edge + 1)].join("\n");
    const dialog = liftOf(edgeless);
    expect(dialog.region).toBeNull();
    const { pane, poll, answer } = rig(edgeless);
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "no_plan", keys: [] });
    expect(reply.detail).toBe(NO_EDGE_DETAIL);
    expect(pane.keysSeen).toEqual([]);
  });

  test("a refused tap leaves one log line with the ask id, the pane and the reason; a sent one leaves none", async () => {
    const rows = W82.split("\n");
    const edge = rows.findIndex((row) => row.includes("─".repeat(20)));
    const edgeless = [...rows.slice(0, edge), ...rows.slice(edge + 1)].join("\n");
    const refused = rig(edgeless);
    const ask = refused.poll()!;
    await refused.answer(ask, idOf(ask, "Yes"));
    expect(refused.logs).toEqual([`[ask] ${ask.id} on pane ${PANE} refused (no_plan): ${NO_EDGE_DETAIL}`]);
    expect(refused.logs[0]).not.toMatch(/claude/iu);

    const sent = rig(W82);
    sent.pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const live = sent.poll()!;
    expect((await sent.answer(live, idOf(live, "Yes"))).receipt?.outcome).toBe("sent");
    expect(sent.logs).toEqual([]);
  });

  test("an unknown id is refused with a log line too", async () => {
    const { poll, answer, logs } = rig(BASH);
    const ask = poll()!;
    await answer({ ...ask, id: "ask-00000000000000" }, idOf(ask, "Yes"));
    expect(logs).toEqual([`[ask] ask-00000000000000 on pane ${PANE} refused (ask_unknown): Collie does not know this dialog any more. Check the screen and tap again.`]);
  });
});

// M78 spec 09: herdr-core hands out the screen with no styling. The captured card had options and
// every tap on it was refused no_plan, because its edge was found by a bold title.
// A plugin's side panel covers every row beside a dialog. Claude draws the dialog's rule shorter beside
// it, and the terminal keeps blanks at the rows' ends where a closed panel stood.
describe("a side panel that opens or closes beside the dialog", () => {
  const review = (name: string) => readFileSync(join(FIXTURES, "..", "split", `claude--v2358-ask-tabs-review-${name}--w286.txt`), "utf8");
  const panelAt = (screen: string, column: number) =>
    screen
      .split(/\r?\n/)
      .map((row) => row.replace(/─{100,}/gu, "─".repeat(column)))
      // A terminal shows nothing past the panel: each row ends where it starts.
      .map((row) => cropRawColumns(row, { start: 0, end: column }))
      .map((row) => `${row}\u001b[0m${" ".repeat(Math.max(0, column - Bun.stringWidth(row)))}\u001b[48;2;63;5;53m│ panel   \u001b[0m`)
      .join("\n");
  const blanksLeft = (screen: string) => screen.split(/\r?\n/).map((row) => `${row}   `).join("\n");
  const OTHER = BASH.replaceAll("Yes", "Yep");

  test.each([
    ["opens", BASH, panelAt(BASH, 130), true],
    ["changes width", panelAt(BASH, 130), panelAt(BASH, 170), true],
    ["closes", panelAt(BASH, 130), blanksLeft(BASH), true],
    ["opens beside another dialog", BASH, panelAt(OTHER, 130), false],
    ["closes on another dialog", panelAt(BASH, 130), OTHER, false],
    ["was never there, and blanks appear", BASH, blanksLeft(BASH), false],
  ] as const)("the panel %s: the tap on the ask before it", async (_, before, after, passes) => {
    const { pane, poll, answer } = rig(before);
    const ask = poll()!;
    expect(ask.edge).toBeUndefined();
    pane.screen = after;
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const reply = await answer(ask, "1");
    if (passes) {
      expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    } else {
      expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
      expect(pane.keysSeen).toEqual([]);
    }
  });

  // The review step has no tap here (`no_plan`, a panel or not), which is said
  // after the binding held: its captures show the binding alone.
  test.each([
    ["beside-panel", "panel-closed", "no_plan"],
    ["panel-closed", "beside-panel", "no_plan"],
    ["panel-closed", "other", "ask_changed"],
  ] as const)("captured %s, then %s: the tap gets %s", async (before, after, reason) => {
    const { pane, poll, answer } = rig(review(before));
    const ask = poll()!;
    pane.screen = after === "other" ? review("panel-closed").replace("Pear  ", "Plum  ") : review(after);
    expect((await answer(ask, "1")).receipt).toMatchObject({ outcome: "refused", reason });
    const watched = rig(review(before));
    const first = watched.poll()!;
    watched.pane.screen = pane.screen;
    expect(watched.poll()!.id === first.id).toBe(reason === "no_plan");
  });

  test.each(["first", "last"] as const)("polls while it opens, closes and opens again keep the id, and a tap under the %s hash goes out", async (held) => {
    const { pane, poll, answer } = rig(BASH);
    const first = poll()!;
    const ids = [panelAt(BASH, 130), blanksLeft(BASH), BASH, panelAt(BASH, 170)].map((screen) => {
      pane.screen = screen;
      return poll()!.id;
    });
    expect(ids).toEqual([first.id, first.id, first.id, first.id]);
    const last = poll()!;
    expect(last.hash).not.toBe(first.hash);
    expect(last.hash).toBe(liftOf(panelAt(BASH, 130)).hash);
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    expect((await answer(held === "first" ? first : last, "1")).receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });

  test("the panel opening after the commit is no sign that the dialog took the answer", async () => {
    const { pane, poll, answer } = rig(BASH);
    const ask = poll()!;
    pane.onKeys = (_keys, p) => {
      p.screen = panelAt(BASH, 130);
    };
    expect((await answer(ask, "1")).receipt).toMatchObject({ outcome: "unknown", reason: "no_evidence", keys: ["1"] });
  });
});

describe("a permission card read through herdr-core, with no styling", () => {
  test("the lift has a region, and a tap on Yes sends its digit", async () => {
    const dialog = liftOf(CORE_PERMISSION);
    expect(dialog.kind).toBe("permission");
    expect(dialog.region).not.toBeNull();
    expect(dialog.region!.split("\n")[1]).toBe(" Bash command");
    const { pane, poll, answer, logs } = rig(CORE_PERMISSION, HARNESS, "2.1.314");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "1") p.screen = IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    expect(pane.keysSeen).toEqual(["1"]);
    expect(logs).toEqual([]);
  });
});

// The 2026-10-19 incident (2.1.303): a background agent's Bash permission with the dangerous-rm
// warning and a tall command. The dialog's edge sat past the old scan window, the lift had no region,
// and both taps were refused `no_plan` with no key sent.
describe("a background agent's Bash permission with a tall command", () => {
  test.each([
    ["w160", BG_RM],
    ["w80", BG_RM_W80],
  ])("%s: the lift has a region from the edge, and each option has a digit plan", (_width, screen) => {
    const dialog = liftOf(screen);
    expect(dialog.kind).toBe("permission");
    expect(dialog.labels).toEqual(["Yes", "No"]);
    expect(dialog.region).not.toBeNull();
    expect(dialog.region!.split("\n")[0]).toMatch(/^─+$/u);
    expect(dialog.region).toContain("Dangerous rm operation on possibly-empty variable path");
    expect(planFor(dialog, 0)).toEqual({ walk: [], commit: ["1"], label: "Yes" });
    expect(planFor(dialog, 1)).toEqual({ walk: [], commit: ["2"], label: "No" });
  });

  test.each([
    ["Yes", "1"],
    ["No", "2"],
  ])("a tap on %s sends its digit through the gate", async (label, key) => {
    const { pane, poll, answer } = rig(BG_RM, HARNESS, "2.1.303");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === key) p.screen = IDLE;
    };
    const ask = poll()!;
    expect(ask.kind).toBe("permission");
    const reply = await answer(ask, idOf(ask, label));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: [key] });
    expect(pane.keysSeen).toEqual([key]);
  });
});

// The 2026-10-19 incident (2.1.303, 160 columns): the /resume picker's title counts the pointer,
// `(1 of 50)` then `(2 of 50)` after one Down, and the verify read refused the walked tap
// `ask_mismatch` with no Enter.
describe("the /resume picker with a counted title", () => {
  test("a tap on the second session walks Down, reads the pointer back on it, and sends Enter", async () => {
    const { pane, poll, answer } = rig(RESUME_FIRST, HARNESS, "2.1.303");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down") p.screen = RESUME_SECOND;
      if (keys.join(",") === "Enter") p.screen = IDLE;
    };
    const ask = poll()!;
    expect(ask.kind).toBe("question");
    const reply = await answer(ask, idOf(ask, "website refactoring"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
  });
});

describe("answers that go through", () => {
  test("a permission: the hash check, one key through the gate, sent, with the receipt on disk", async () => {
    const { pane, poll, answer, store, gate } = rig(BASH);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "1") p.screen = IDLE;
    };
    const ask = poll()!;
    expect(ask.kind).toBe("permission");
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({
      askId: ask.id,
      session: "main",
      paneId: PANE,
      paneGeneration: GEN,
      harness: HARNESS,
      kind: "permission",
      hash: ask.hash,
      optionId: "1",
      origin: "person_tap",
      keys: ["1"],
      outcome: "sent",
    });
    expect(reply.receipt!.check).toMatchObject({ revision: 0, hash: expect.any(String) });
    expect(reply.receipt!.readBack).toEqual(reply.receipt!.check);
    expect(reply.receipt!.after).not.toBeNull();
    expect(pane.keysSeen).toEqual(["1"]);
    // The receipt is stored beside the sends, with the option by id and never a label.
    const stored = store.getAsk(ask.id)!;
    expect(stored.receipt).toEqual(reply.receipt!);
    const onDisk = readdirSync(join(dir, "sends")).filter((name) => name.startsWith("ask."));
    expect(onDisk).toEqual([`ask.${ask.id}.json`]);
    expect(readFileSync(join(dir, "sends", onDisk[0]!), "utf8")).not.toContain("mkfifo");
    // The key left through the gate on a person's token.
    expect(gate.sentBy()).toEqual({ person_tap: 1, legacy_reply: 0, protocol: 0 });
  });

  test("two permissions in a row: each gets its own id, each answer sends its own key once", async () => {
    const { pane, poll, answer } = rig(BASH);
    pane.onKeys = (keys, p) => {
      if (p.screen === BASH && keys.join(",") === "1") p.screen = EDIT;
      else if (p.screen === EDIT && keys.join(",") === "3") p.screen = IDLE;
    };
    const first = poll()!;
    const one = await answer(first, idOf(first, "Yes"));
    expect(one.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    const second = poll()!;
    expect(second.id).not.toBe(first.id);
    expect(second.hash).not.toBe(first.hash);
    const two = await answer(second, idOf(second, "No"));
    expect(two.receipt).toMatchObject({ outcome: "sent", keys: ["3"] });
    // A late repeat of the first tap is its first receipt again, and sends nothing.
    const late = await answer(first, idOf(first, "Yes"));
    expect(late.replayed).toBe(true);
    expect(late.receipt).toEqual(one.receipt!);
    expect(pane.keysSeen).toEqual(["1", "3"]);
  });

  test("read back: the walk goes first, a read shows the pointer on the chosen row, then Enter on that read", async () => {
    const { pane, poll, answer } = rig(SWITCH_YES);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === SWITCH_YES) p.screen = SWITCH_NO;
      else if (keys.join(",") === "Enter") p.screen = PICKER;
    };
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toEqual(["Yes, switch to Fable 5.1", "No, go back"]);
    const reply = await answer(ask, idOf(ask, "No, go back"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
    // The commit was bound to the read back, not to the check: the screen moved between the two.
    expect(reply.receipt!.readBack).not.toBeNull();
    expect(reply.receipt!.readBack!.hash).not.toBe(reply.receipt!.check!.hash);
  });

  test("read back: a pointed row with no walk is committed on the check read, which already shows the pointer on it", async () => {
    const { pane, poll, answer } = rig(SWITCH_YES);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Enter") p.screen = IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Yes, switch to Fable 5.1"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(reply.receipt!.readBack).toEqual(reply.receipt!.check);
  });

  test("a menu footer key is sent as the footer named it", async () => {
    const { pane, poll, answer } = rig(PICKER);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Escape") p.screen = IDLE;
    };
    const ask = poll()!;
    expect(ask.kind).toBe("menu");
    const reply = await answer(ask, idOf(ask, "Cancel"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Escape"] });
  });
});

describe("keys the multiplexer did not confirm in time (herdr-core, M78 report 10 case 2)", () => {
  // The core held a terminal's keys behind its slow history reads and delivered them later, after the
  // client had timed out. Such keys may still land: the answer never sends them again, and the next
  // read decides. Fixed: before the change the receipt said refused(write_failed) for a key that landed.
  const unconfirmed = (key: string) => (keys: readonly string[]) => (keys.includes(key) ? muxUnconfirmed("herdr-core did not confirm the keys in time") : muxAck());

  test("an unconfirmed commit that lands is sent: the dialog closed after it, and the key went once", async () => {
    const { pane, poll, answer, gate } = rig(BASH);
    pane.keysAnswer = unconfirmed("1");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "1") p.screen = IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    expect(pane.keysSeen).toEqual(["1"]);
    expect(gate.sentBy().person_tap).toBe(1);
  });

  test("an unconfirmed commit whose dialog still shows is unknown, not refused, and the key is not sent twice", async () => {
    const { pane, poll, answer, gate } = rig(BASH);
    pane.keysAnswer = unconfirmed("1");
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "unknown", reason: "no_evidence", keys: ["1"] });
    expect(reply.detail).toBe(UNCONFIRMED_COMMIT_DETAIL);
    expect(pane.keysSeen).toEqual(["1"]);
    expect(gate.sentBy().person_tap).toBe(1);
  });

  test("an unconfirmed walk still reads back: the pointer on the choice lets Enter go, once each", async () => {
    const { pane, poll, answer } = rig(SWITCH_YES);
    pane.keysAnswer = unconfirmed("Down");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === SWITCH_YES) p.screen = SWITCH_NO;
      else if (keys.join(",") === "Enter") p.screen = PICKER;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "No, go back"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
  });

  test("an unconfirmed walk whose pointer did not move is refused ask_mismatch with no Enter, and says the arrows may still arrive", async () => {
    const { pane, poll, answer } = rig(SWITCH_YES);
    pane.keysAnswer = unconfirmed("Down");
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "No, go back"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_mismatch", keys: ["Down"] });
    expect(reply.detail).toBe(UNCONFIRMED_WALK_DETAIL);
    expect(pane.keysSeen).toEqual(["Down"]);
    neverEnter(pane);
  });
});

describe("codex asks (M56 spec 13)", () => {
  const CODEX_APPROVAL = fx("codex--v0156-approval-exec-2opt.txt");
  const CODEX_PATCH = fx("codex--v0156-approval-patch.txt");
  const CODEX_TRUST = fx("codex--v0156-trust.txt");
  // The same trust prompt with the pointer moved to its second row, as Down draws it.
  const CODEX_TRUST_QUIT = CODEX_TRUST.replace("\u203a 1. Trust and continue", "  1. Trust and continue").replace("  2. Quit", "\u203a 2. Quit");
  const CODEX_IDLE = fx("codex--v0162-idle.txt");
  const codex = (screen: string): Rig => rig(screen, "codex", "0.159.2");

  test("codex: an exec approval lifts as a permission, and Yes sends its digit through the gate, with the hash check and the read back in the receipt", async () => {
    const { pane, poll, answer } = codex(CODEX_APPROVAL);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "1") p.screen = CODEX_IDLE;
    };
    const ask = poll()!;
    expect(ask.kind).toBe("permission");
    expect(ask.options.map((o) => o.label)).toEqual(["Yes, proceed", "No, and tell Codex what to do differently"]);
    const reply = await answer(ask, idOf(ask, "Yes, proceed"));
    expect(reply.receipt).toMatchObject({ harness: "codex", hash: ask.hash, outcome: "sent", keys: ["1"] });
    expect(reply.receipt!.check).toMatchObject({ revision: 0, hash: expect.any(String) });
    expect(reply.receipt!.readBack).toEqual(reply.receipt!.check);
    expect(reply.receipt!.after).not.toBeNull();
    expect(pane.keysSeen).toEqual(["1"]);
  });

  test("codex: a question dialog answers with the bare digit, one question or each step of two (lab, 0.163.0, K12)", async () => {
    // Lab, Codex 0.163.0, 2026-10-16: a bare digit commits the option at once. On a one-question
    // dialog it answers it; on a two-question dialog it answers the first and opens the second, and
    // on the last it submits all. It never only moves the highlight, so no Enter follows.
    const fruit = fx("codex--ask-fruit.txt");
    const q1 = fx("codex--ask-wizard-q1.txt");
    const q2 = fx("codex--ask-wizard-q2.txt");
    const one = codex(fruit);
    one.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "2") p.screen = CODEX_IDLE;
    };
    const fruitAsk = one.poll()!;
    expect(fruitAsk.kind).toBe("question");
    expect((await one.answer(fruitAsk, idOf(fruitAsk, "Pear"))).receipt).toMatchObject({ outcome: "sent", keys: ["2"] });
    neverEnter(one.pane);
    const two = codex(q1);
    two.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "2") p.screen = q2;
      else if (keys.join(",") === "1") p.screen = CODEX_IDLE;
    };
    const first = two.poll()!;
    expect((await two.answer(first, idOf(first, "Spaces"))).receipt).toMatchObject({ outcome: "sent", keys: ["2"] });
    const second = two.poll()!;
    expect(second.options.map((o) => o.label)).toContain("No");
    expect((await two.answer(second, idOf(second, "Yes (Recommended)"))).receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    neverEnter(two.pane);
  });

  test("codex: a patch approval's No sends the profile's cancel key", async () => {
    const { pane, poll, answer } = codex(CODEX_PATCH);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Escape") p.screen = CODEX_IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "No, and tell Codex what to do differently"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Escape"] });
    neverEnter(pane);
  });

  test("codex: the trust prompt's second row walks Down, reads the pointer back on Quit, then commits", async () => {
    const { pane, poll, answer } = codex(CODEX_TRUST);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === CODEX_TRUST) p.screen = CODEX_TRUST_QUIT;
      else if (keys.join(",") === "Enter") p.screen = CODEX_IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Quit"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(reply.receipt!.readBack!.hash).not.toBe(reply.receipt!.check!.hash);
  });

  test("codex: a walk whose pointer never moves is refused ask_mismatch, with no Enter", async () => {
    const { pane, poll, answer } = codex(CODEX_TRUST);
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Quit"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_mismatch" });
    expect(pane.keysSeen).toEqual(["Down"]);
    neverEnter(pane);
  });

  test("codex: the plan's generic keys become the profile's navigation keys, and other keys stay", () => {
    const navigation = { up: "k", down: "j", confirm: "Return", cancel: "q" };
    expect(planKeysFor({ walk: ["Down", "Down"], commit: ["Enter"], label: "Quit" }, navigation)).toEqual({ walk: ["j", "j"], commit: ["Return"], label: "Quit" });
    expect(planKeysFor({ walk: [], commit: ["Escape"], label: "No" }, navigation).commit).toEqual(["q"]);
    expect(planKeysFor({ walk: [], commit: ["1"], label: "Yes" }, navigation).commit).toEqual(["1"]);
    expect(planKeysFor({ walk: ["Up"], commit: ["Enter"], label: "x" }, null)).toEqual({ walk: ["Up"], commit: ["Enter"], label: "x" });
    expect(loadProfiles().get("codex")!.keys.navigation).toEqual({ up: "Up", down: "Down", confirm: "Enter", cancel: "Escape" });
  });
});

describe("omp 18.12.6 permission dialog (2026-10-25 lab, the third option and the new footer)", () => {
  const OMP_APPROVE = fx("omp--v18-12-6-approval-bash--w120.txt");
  // The band composer that stays under the dialog, with no dialog above it: what the pane shows once a key answered.
  const OMP_IDLE = fx("omp--v18-12-band-idle--w130.txt");
  const omp = (screen: string): Rig => rig(screen, "omp", "18.12.6");
  // The same dialog with the pointer moved, as Down draws it: derived from the capture, row for row. The
  // pointer sits in the same columns, so no other byte moves.
  const POINT_APPROVE = "\u2502 \u276f Approve";
  const POINT_SESSION = "\u2502   Approve bash for this session";
  const OMP_ON_SESSION = OMP_APPROVE.replace(POINT_APPROVE, "\u2502   Approve").replace(POINT_SESSION, "\u2502 \u276f Approve bash for this session");
  const OMP_ON_DENY = OMP_APPROVE.replace(POINT_APPROVE, "\u2502   Approve").replace("\u2502   Deny", "\u2502 \u276f Deny");

  test("the derived screens differ from the capture only in the pointer", () => {
    expect(OMP_ON_SESSION).not.toBe(OMP_APPROVE);
    expect(OMP_ON_DENY).not.toBe(OMP_APPROVE);
    expect(OMP_ON_SESSION.length).toBe(OMP_APPROVE.length);
    expect(OMP_ON_DENY.length).toBe(OMP_APPROVE.length);
  });

  test("the dialog lifts as a permission with all three rows, and the Surface reads an ask where it read unreadable", () => {
    const { poll } = omp(OMP_APPROVE);
    const ask = poll()!;
    expect(ask.kind).toBe("permission");
    expect(ask.options.map((o) => o.label)).toEqual(["Approve", "Approve bash for this session", "Deny"]);
    const rows = splitLines(parseAnsi(OMP_APPROVE));
    const { surface } = surfaceOfScreen(
      { seq: 0, source: "screen", at: 0, revision: 0, rows, ask },
      loadProfiles().get("omp")!.idle,
    );
    expect(surface.modal).toEqual({ ask });
    const unlifted = surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask: null }, loadProfiles().get("omp")!.idle);
    expect(unlifted.surface.modal).toBe("unreadable");
  });

  test("Approve with the pointer on it is a bare Enter, with the read back and nothing else", async () => {
    const { pane, poll, answer } = omp(OMP_APPROVE);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Enter") p.screen = OMP_IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Approve"));
    expect(reply.receipt).toMatchObject({ harness: "omp", outcome: "sent", keys: ["Enter"] });
    expect(pane.keysSeen).toEqual(["Enter"]);
  });

  test("the session row walks one Down, reads the pointer back on it, then commits with a bare Enter", async () => {
    const { pane, poll, answer } = omp(OMP_APPROVE);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === OMP_APPROVE) p.screen = OMP_ON_SESSION;
      else if (keys.join(",") === "Enter") p.screen = OMP_IDLE;
    };
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Approve bash for this session"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(reply.receipt!.readBack!.hash).not.toBe(reply.receipt!.check!.hash);
    expect(pane.keysSeen).toEqual(["Down", "Enter"]);
  });

  test("the session row with a pointer that never moves is refused ask_mismatch, with no Enter", async () => {
    const { pane, poll, answer } = omp(OMP_APPROVE);
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "Approve bash for this session"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_mismatch" });
    expect(pane.keysSeen).toEqual(["Down"]);
    neverEnter(pane);
  });

  test("Deny is Escape from every pointer position: the list wraps, so no walk and Enter can be a Deny", async () => {
    for (const screen of [OMP_APPROVE, OMP_ON_SESSION, OMP_ON_DENY]) {
      const { pane, poll, answer } = omp(screen);
      pane.onKeys = (keys, p) => {
        if (keys.join(",") === "Escape") p.screen = OMP_IDLE;
      };
      const ask = poll()!;
      expect(ask.options.map((o) => o.label)).toEqual(["Approve", "Approve bash for this session", "Deny"]);
      const reply = await answer(ask, idOf(ask, "Deny"));
      expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["Escape"] });
      expect(pane.keysSeen).toEqual(["Escape"]);
      neverEnter(pane);
    }
  });

  test("a desk arrow after the lift refuses the Approve tap on a moved pointer: the binding changed, no key goes out", async () => {
    const { pane, poll, answer } = omp(OMP_APPROVE);
    const ask = poll()!;
    pane.screen = OMP_ON_DENY; // the person pressed Up at the desk: the pointer wrapped to Deny
    const reply = await answer(ask, idOf(ask, "Approve"));
    expect(reply.receipt).toMatchObject({ outcome: "refused" });
    expect(pane.keysSeen).toEqual([]);
  });
});

describe("omp 18.6.1 `Allow tool: goal` (no body, 2026-10-25 omp-gang tester 02)", () => {
  const GOAL = fx("omp--v18-6-1-approval-goal--w120.txt");
  const OMP_IDLE = fx("omp--v18-12-band-idle--w130.txt");
  const omp = (screen: string): Rig => rig(screen, "omp", "18.6.1");
  const ON_DENY = GOAL.replace("\u2502  \u276f Approve", "\u2502    Approve").replace("\u2502    Deny", "\u2502  \u276f Deny");

  test("the dialog lifts as a permission, and the Surface reads an ask where it read unreadable", () => {
    expect(ON_DENY).not.toBe(GOAL);
    const ask = omp(GOAL).poll()!;
    expect(ask.kind).toBe("permission");
    expect(ask.options.map((o) => o.label)).toEqual(["Approve", "Deny", "Cancel"]);
    const rows = splitLines(parseAnsi(GOAL));
    const idle = loadProfiles().get("omp")!.idle;
    expect(surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask }, idle).surface.modal).toEqual({ ask });
    expect(surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask: null }, idle).surface.modal).toBe("unreadable");
  });

  test("this omp clamps at both ends: Approve commits as Up, Enter, so Enter is never bare on an edge", async () => {
    const approve = omp(GOAL);
    approve.pane.onKeys = (keys, p) => {
      if (keys.includes("Enter")) p.screen = OMP_IDLE;
    };
    const ask = approve.poll()!;
    expect((await approve.answer(ask, idOf(ask, "Approve"))).receipt).toMatchObject({ outcome: "sent", keys: ["Up", "Enter"] });
  });

  test("Deny walks one Down, reads the pointer back on it, then commits as Down, Enter (clamped, never a bare Enter)", async () => {
    const deny = omp(GOAL);
    deny.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === GOAL) p.screen = ON_DENY;
      else if (keys.includes("Enter")) p.screen = OMP_IDLE;
    };
    const denyAsk = deny.poll()!;
    expect((await deny.answer(denyAsk, idOf(denyAsk, "Deny"))).receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Down", "Enter"] });
  });

  test("a desk arrow after the lift refuses the Approve tap: no key goes out", async () => {
    const { pane, poll, answer } = omp(GOAL);
    const ask = poll()!;
    pane.screen = ON_DENY;
    expect((await answer(ask, idOf(ask, "Approve"))).receipt).toMatchObject({ outcome: "refused" });
    expect(pane.keysSeen).toEqual([]);
  });
});

describe("omp 18.12.6 plan-mode Ask with option previews (2026-10-25 omp-gang tester 4, 14)", () => {
  const PLAN = fx("omp--v18-12-6-ask-plan-mode--w120.txt");
  const OMP_IDLE = fx("omp--v18-12-band-idle--w130.txt");
  const omp = (screen: string): Rig => rig(screen, "omp", "18.12.6");
  const ON_BUG = PLAN.replace("\u2502 \u276f \u25cb Feature or enhancement", "\u2502   \u25cb Feature or enhancement").replace("\u2502   \u25cb Bug fix or repair", "\u2502 \u276f \u25cb Bug fix or repair");

  test("the dialog lifts as a question with the options it shows, and the Surface reads an ask where it read unreadable", () => {
    expect(ON_BUG).not.toBe(PLAN);
    const ask = omp(PLAN).poll()!;
    expect(ask.kind).toBe("question");
    expect(ask.options.map((o) => o.label)).toEqual(["Feature or enhancement", "Bug fix or repair", "Refactor or cleanup", "Integration or migration", "Other (type your own)", "Cancel"]);
    const rows = splitLines(parseAnsi(PLAN));
    const idle = loadProfiles().get("omp")!.idle;
    expect(surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask }, idle).surface.modal).toEqual({ ask });
    expect(surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask: null }, idle).surface.modal).toBe("unreadable");
  });

  test("a tap walks one Down, reads the pointer back on the tapped row, then commits with Enter", async () => {
    const tap = omp(PLAN);
    tap.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down" && p.screen === PLAN) p.screen = ON_BUG;
      else if (keys.includes("Enter")) p.screen = OMP_IDLE;
    };
    const ask = tap.poll()!;
    expect((await tap.answer(ask, idOf(ask, "Bug fix or repair"))).receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
  });

  test("Cancel is Escape alone", async () => {
    const cancel = omp(PLAN);
    cancel.pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Escape") p.screen = OMP_IDLE;
    };
    const ask = cancel.poll()!;
    expect((await cancel.answer(ask, idOf(ask, "Cancel"))).receipt).toMatchObject({ outcome: "sent", keys: ["Escape"] });
  });
});

describe("changed, replaced and repeated asks are refused with no key", () => {
  test("the dialog changes between the lift and the answer: refused ask_changed, the new ask has a new id, nothing sent", async () => {
    const { pane, poll, answer, book } = rig(BASH);
    const ask = poll()!;
    pane.screen = EDIT;
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
    expect(reply.ask).toBeDefined();
    expect(reply.ask!.id).not.toBe(ask.id);
    expect(reply.ask!.options.map((o) => o.label)).toContain("Yes, allow all edits during this session (shift+tab)");
    expect(book.currentAsk(PANE)!.id).toBe(reply.ask!.id);
    expect(pane.keysSeen).toEqual([]);
    // The old tap, sent again, is the same refusal and still no key.
    const again = await answer(ask, idOf(ask, "Yes"));
    expect(again.replayed).toBe(true);
    expect(again.receipt).toEqual(reply.receipt!);
    expect(pane.keysSeen).toEqual([]);
  });

  test("the /model picker followed by Switch model?: the picker's old tap never answers the confirmation", async () => {
    const { pane, poll, answer } = rig(PICKER);
    pane.onKeys = (keys, p) => {
      if (p.screen === PICKER && keys.join(",") === "s") p.screen = SWITCH_YES;
      else if (p.screen === SWITCH_YES && keys.join(",") === "Down") p.screen = SWITCH_NO;
      else if (p.screen === SWITCH_NO && keys.join(",") === "Enter") p.screen = PICKER;
    };
    const picker = poll()!;
    // Two taps on the picker card: the first goes, the second is a different option on the same id.
    const first = await answer(picker, idOf(picker, "Use this session only"));
    expect(first.receipt).toMatchObject({ outcome: "sent", keys: ["s"] });
    const second = await answer(picker, idOf(picker, "Set as default"));
    expect(second.receipt).toMatchObject({ outcome: "refused", reason: "ask_answered", keys: [] });
    expect(pane.keysSeen).toEqual(["s"]);
    // The next poll lifts Switch model? under its own new id; the picker's id answers nothing more.
    const confirm = poll()!;
    expect(confirm.id).not.toBe(picker.id);
    expect(confirm.options.map((o) => o.label)).toEqual(["Yes, switch to Fable 5.1", "No, go back"]);
    // The confirmation answered on its own id: No, go back walks, reads back and commits.
    const back = await answer(confirm, idOf(confirm, "No, go back"));
    expect(back.receipt).toMatchObject({ outcome: "sent", keys: ["Down", "Enter"] });
    expect(pane.keysSeen).toEqual(["s", "Down", "Enter"]);
  });

  // A plan approval paints its plan ABOVE the rule that tops the question, so the rows under that rule
  // (the question, the options, the plan file's path) are the same for a revised plan in the same
  // file. The ask then binds the lookback that holds the plan, and the old tap answers nothing.
  test("a revised plan under the same question and options is refused ask_changed, nothing sent", async () => {
    const before = fx("claude-lab--plan-approval--w82.txt");
    const revised = before.replace("the heading and prior three lines untouched.", "the heading and prior three lines rewritten.");
    expect(revised).not.toBe(before);
    const { pane, poll, answer } = rig(before);
    const ask = poll()!;
    expect(ask.options.map((o) => o.label)).toContain("Yes, manually approve edits");
    pane.screen = revised;
    const reply = await answer(ask, idOf(ask, "Yes, manually approve edits"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
    expect(reply.ask!.id).not.toBe(ask.id);
    expect(pane.keysSeen).toEqual([]);
  });

  test("a picker id minted before the confirmation came up is refused ask_changed on the confirmation screen", async () => {
    const { pane, poll, answer } = rig(PICKER);
    const picker = poll()!;
    // The desk pressed `s`: the confirmation is up before the phone's tap on Set as default lands.
    pane.screen = SWITCH_YES;
    const reply = await answer(picker, idOf(picker, "Set as default"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
    expect(reply.ask!.options.map((o) => o.label)).toEqual(["Yes, switch to Fable 5.1", "No, go back"]);
    neverEnter(pane);
    expect(pane.keysSeen).toEqual([]);
  });

  test("read back: a menu whose highlighted row does not move is refused ask_mismatch, the arrows went and Enter did not", async () => {
    const { pane, poll, answer } = rig(SWITCH_YES);
    // The dialog ignores Down: the pointer stays on Yes.
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "No, go back"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_mismatch", keys: ["Down"] });
    expect(pane.keysSeen).toEqual(["Down"]);
    neverEnter(pane);
  });

  test("read back: a desk key between the read back and Enter makes the token stale, and Enter is not sent", async () => {
    const { pane, poll, answer, gate } = rig(SWITCH_YES);
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "Down") p.screen = SWITCH_NO;
    };
    gate.deskBefore = "Enter";
    const ask = poll()!;
    const reply = await answer(ask, idOf(ask, "No, go back"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: ["Down"] });
    expect(pane.keysSeen).toEqual(["Down", "Up"]);
    neverEnter(pane);
  });

  test("the same id twice: the same answer returns the first receipt, another answer is refused ask_answered", async () => {
    const { pane, poll, answer } = rig(BASH);
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const ask = poll()!;
    const first = await answer(ask, idOf(ask, "Yes"));
    const same = await answer(ask, idOf(ask, "Yes"));
    expect(same.replayed).toBe(true);
    expect(same.receipt).toEqual(first.receipt!);
    const other = await answer(ask, idOf(ask, "No"));
    expect(other.receipt).toMatchObject({ outcome: "refused", reason: "ask_answered", keys: [] });
    const otherHash = await answer(ask, idOf(ask, "Yes"), { hash: "0123456789abcd" });
    expect(otherHash.receipt).toMatchObject({ outcome: "refused", reason: "ask_answered", keys: [] });
    expect(pane.keysSeen).toEqual(["1"]);
  });

  test("two taps at once on one id: one answer runs, the other waits for it and gets its receipt", async () => {
    const { pane, poll, answer } = rig(BASH);
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const ask = poll()!;
    const [a, b] = await Promise.all([answer(ask, "1"), answer(ask, "1")]);
    expect(a.receipt).toEqual(b.receipt!);
    expect(pane.keysSeen).toEqual(["1"]);
  });

  test("an id the bridge never minted is refused ask_unknown, nothing is stored and nothing sent; the live ask rides along", async () => {
    const { pane, poll, answer, store } = rig(BASH);
    const live = poll()!;
    const made = { ...live, id: "ask-00000000000000" };
    const reply = await answer(made, "1");
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_unknown", keys: [] });
    expect(reply.ask?.id).toBe(live.id);
    expect(store.getAsk(made.id)).toBeNull();
    expect(pane.keysSeen).toEqual([]);
  });

  test("a hash that is not the ask's is refused ask_changed with no key; the screen's ask rides along under a new id", async () => {
    const { pane, poll, answer } = rig(BASH);
    const ask = poll()!;
    const reply = await answer(ask, "1", { hash: "00000000000000" });
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_changed", keys: [] });
    expect(pane.keysSeen).toEqual([]);
    // The id is spent: the reply names the same dialog under a new id, and that id answers it.
    expect(reply.ask?.hash).toBe(ask.hash);
    expect(reply.ask?.id).not.toBe(ask.id);
    pane.onKeys = (_keys, p) => {
      p.screen = IDLE;
    };
    const next = await answer(reply.ask!, "1");
    expect(next.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
  });

  test("an id answered before hands back the dialog still on the screen under a new id, no key", async () => {
    const { pane, poll, answer } = rig(BASH);
    const ask = poll()!;
    await answer(ask, "1", { hash: "00000000000000" });
    const again = await answer(ask, "1");
    expect(again.receipt).toMatchObject({ outcome: "refused", reason: "ask_answered", keys: [] });
    expect(again.ask?.hash).toBe(ask.hash);
    expect(again.ask?.id).not.toBe(ask.id);
    expect(pane.keysSeen).toEqual([]);
  });

  test("a pane that holds another program now is refused pane_gone with no key", async () => {
    const { pane, poll, answer, generation } = rig(BASH);
    const ask = poll()!;
    generation.value = "claude:session-2";
    const reply = await answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "pane_gone", keys: [] });
    expect(pane.keysSeen).toEqual([]);
  });

  test("a focused text field in the dialog has no plan: refused no_plan with no key", () => {
    const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(fx("claude--v2283-permission-amend-focused.txt"))), HARNESS));
    expect(dialog).not.toBeNull();
    expect(planFor(dialog!, 0)).toBeNull();
  });

  test("a wizard step whose answer field has focus has no plan for any option: a digit would be typed into the field", () => {
    for (const name of ["claude--v2299-ask-field-wizard-focused-empty.txt", "claude--v2299-ask-field-wizard-focused-typed.txt"]) {
      const dialog = liftDialog(readerBlocks(splitLines(parseAnsi(fx(name))), HARNESS));
      expect(dialog?.blockKind).toBe("wizard");
      const plans = [0, 1, 2, 3, 4, 5].map((i) => planFor(dialog!, i));
      expect(plans).toEqual([null, null, null, null, null, null]);
    }
  });
});

// M100 spec 03, item 6: herdr-core marks a read `partial` while a full-screen app works, and such a read
// may miss the dialog. Before, the check read it as the dialog gone (`ask_gone`, the ask voided), and a
// read that failed as `pane_gone`. A partial read is no read: one more is taken, and the answer goes on
// a whole one or is refused `unreadable`, with no key and the ask kept.
describe("a partial or failed read before the first key (M100 spec 03)", () => {
  test("one partial check read, then a whole one: the answer goes, one key", async () => {
    const { pane, poll, answer } = rig(BASH);
    pane.partialScreen = IDLE;
    const ask = poll()!;
    pane.readAnswer = (n) => (n === 1 ? "partial" : "whole");
    pane.onKeys = (keys, p) => {
      if (keys.join(",") === "1") p.screen = IDLE;
    };
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "sent", keys: ["1"] });
    expect(pane.keysSeen).toEqual(["1"]);
  });

  test("two partial check reads: refused unreadable, no key, the ask not voided", async () => {
    const { pane, poll, answer, book } = rig(BASH);
    pane.partialScreen = IDLE;
    const ask = poll()!;
    pane.readAnswer = (n) => (n <= 2 ? "partial" : "whole");
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "unreadable", keys: [] });
    expect(reply.detail).toContain("rows may be missing");
    expect(pane.keysSeen).toEqual([]);
    // The partial reads published nothing, so nothing voided the ask as gone.
    expect(book.entry(ask.id)?.state).not.toBe("voided");
  });

  test("two failed check reads: refused unreadable, never pane_gone, no key", async () => {
    const { pane, poll, answer } = rig(BASH);
    const ask = poll()!;
    pane.readAnswer = (n) => (n <= 2 ? "failed" : "whole");
    const reply = await answer(ask, idOf(ask, "Yes"));
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "unreadable", keys: [] });
    expect(reply.detail).toBe("The screen could not be read, so Collie cannot see the dialog. Nothing was sent. Tap again.");
    expect(pane.keysSeen).toEqual([]);
  });
});

describe("timeouts: an ask that left the screen", () => {
  test("older than the profile's ask lifetime and off the screen: voided, the answer is refused ask_gone with no key", async () => {
    const { pane, poll, answer, clock } = rig(BASH);
    const ask = poll()!;
    expect(loadProfiles().get(HARNESS)!.ask?.lifetimeMs).toBe(ASK_LIFETIME_MS);
    pane.screen = IDLE;
    clock.now += ASK_LIFETIME_MS + 1;
    expect(poll()).toBeNull();
    const reply = await answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_gone", keys: [] });
    expect(reply.detail).toContain("gone");
    expect(pane.keysSeen).toEqual([]);
  });

  test("younger than its lifetime, one poll that misses it keeps the id; the answer reads the screen and finds it gone", async () => {
    const { pane, poll, answer } = rig(BASH);
    const ask = poll()!;
    pane.screen = IDLE;
    expect(poll()).toBeNull();
    pane.screen = BASH;
    expect(poll()!.id).toBe(ask.id);
    pane.screen = IDLE;
    const reply = await answer(ask, "1");
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_gone", keys: [] });
    expect(pane.keysSeen).toEqual([]);
  });
});

describe("the unread card is modal unreadable", () => {
  test("no ask is minted, the Surface is unreadable, an answer sends nothing, and Esc is a person's key through the gate", async () => {
    const { pane, poll, answer, gate } = rig(UNREAD);
    expect(poll()).toBeNull();
    const rows = splitLines(parseAnsi(UNREAD));
    const { surface } = surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 0, rows, ask: null }, loadProfiles().get(HARNESS)!.idle);
    expect(surface.modal).toBe("unreadable");
    const reply = await answer({ id: "ask-0123456789abcd", kind: "menu", options: [{ id: "1", label: "Esc" }], channel: "keys", hash: "00" }, "1");
    expect(reply.receipt).toMatchObject({ outcome: "refused", reason: "ask_unknown", keys: [] });
    expect(pane.keysSeen).toEqual([]);
    // The card's Esc is the keys route's `press`: a person's key, no revision check, counted as such.
    await gate.press(PANE, ["Escape"], "person_tap");
    expect(pane.keysSeen).toEqual(["Escape"]);
    expect(gate.sentBy()).toEqual({ person_tap: 1, legacy_reply: 0, protocol: 0 });
  });
});

describe("crash recovery", () => {
  test("an answer accepted and never settled reads as unknown after a restart, and a repeat returns that receipt", async () => {
    const { poll, store, answerer, pane } = rig(BASH);
    const ask = poll()!;
    store.acceptAsk({ id: ask.id, session: "main", paneId: PANE, paneGeneration: GEN, hash: ask.hash, optionId: "1" });
    const recovered = store.recoverAsks(AskAnswerer.crashReceipt);
    expect(recovered.map((r) => r.receipt?.reason)).toEqual(["crash"]);
    const reply = await answerer.handle({ askId: ask.id, hash: ask.hash, optionId: "1", origin: "person_tap" }, { session: "main", paneId: PANE, harness: HARNESS });
    expect(reply.replayed).toBe(true);
    expect(reply.receipt).toMatchObject({ outcome: "unknown", reason: "crash", keys: [] });
    expect(pane.keysSeen).toEqual([]);
  });
});
