// The Send Protocol on agy 1.5.26's own screens (captured 2026-12-08, web/src/lib/harness/agy/fixtures): a
// command typed from the phone with agy's slash list open under the box, and the person's override over a
// turn that runs while subagents work. The rig is `protocol.rig.ts`.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { FakePane, OFFERED, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const screen = (name: string): string => readFileSync(join(import.meta.dir, "..", "..", "web", "src", "lib", "harness", "agy", "fixtures", name), "utf8");

/**
 * An agy 1.5.26 pane that answers each read with the screen the lab saw for the box's text: the idle box
 * after two turns, the box with a typed command and its list open, and the compaction once Enter ran
 * `/compact`. A text with no capture of its own is drawn on the empty box's screen, on its prompt row
 * (`> text`), as agy draws a typed message.
 */
class AgyPane extends FakePane {
  readonly screens: Record<string, string>;
  ran: string[] = [];

  constructor(screens: Record<string, string>) {
    super("generic");
    this.screens = screens;
    this.afterInput = (pane, what) => {
      if (what === "keys:Enter" && pane.transcript.length > 3) this.ran.push(pane.transcript.at(-1)!);
    };
  }

  override render(): string {
    if (this.ran.includes("> /compact")) return screen("agy--v1526-compacting--w120.txt");
    const shown = this.screens[this.box];
    if (shown !== undefined) return shown;
    const rows = this.screens[""]!.split("\n");
    const plain = rows.map((row) => stripVTControlCharacters(row).trimEnd());
    const prompt = plain.findLastIndex((row, i) => /^>(?: |$)/u.test(row) && /^─{8,}$/u.test(plain[i + 1] ?? ""));
    // Keep agy's own prompt reset so the preceding rule's `\x1b[90m` does not bleed onto the typed text.
    rows[prompt] = `\x1b[94m>\x1b[39m ${this.box}`;
    return rows.join("\n");
  }
}

const IDLE = screen("agy--v1526-convo-idle--w120.txt");
const COMPACT = screen("agy--v1526-slash-compact--w120.txt");
// The screen full to its last rows: the list under the box scrolls the transcript up two rows.
const FULL_IDLE = screen("agy--v1526-full-idle--w120.txt");
const FULL_COMPACT = screen("agy--v1526-full-slash-compact--w120.txt");
// The same idle screen as a Herdr pane of 120 x 40 showed it on the scratch rig (2026-12-08): agy's status
// row on the last row, one transcript row more at the top. Derived from the tmux capture, the top row as
// the rig's screen read showed it. Typing `/compact` there gives FULL_COMPACT, the same rows the rig read.
const HERDR_IDLE = ["● Explored 2 files (README.md, add.ts) (ctrl+o to expand)", ...FULL_IDLE.split("\n").slice(0, 39)].join("\n");

function agy(screens: Record<string, string>) {
  const pane = new AgyPane(screens);
  return { ...rig({ pane, harness: "agy", version: "1.5.26" }), pane };
}

describe("agy 1.5.26: /compact from the phone with agy's command list open", () => {
  test("the command goes in and Enter runs it: the list's `esc to cancel` row is no turn", async () => {
    const { pane, send } = agy({ "": IDLE, "/compact": COMPACT });
    const answer = await send("/compact", { mode: "command" });
    expect({ outcome: answer.receipt?.outcome, key: answer.receipt?.keys.at(-1), ran: pane.ran }).toEqual({ outcome: "sent", key: "Enter", ran: ["> /compact"] });
  });

  test("on a full screen too, where the list scrolls the transcript up two rows", async () => {
    const { pane, send } = agy({ "": FULL_IDLE, "/compact": FULL_COMPACT });
    const answer = await send("/compact", { mode: "command" });
    expect({ outcome: answer.receipt?.outcome, key: answer.receipt?.keys.at(-1), ran: pane.ran }).toEqual({ outcome: "sent", key: "Enter", ran: ["> /compact"] });
  });

  test("on a screen whose status row stands on the last row: the list's footer scrolls the transcript up three rows", async () => {
    const { pane, send } = agy({ "": HERDR_IDLE, "/compact": FULL_COMPACT });
    const answer = await send("/compact", { mode: "command" });
    expect({ outcome: answer.receipt?.outcome, key: answer.receipt?.keys.at(-1), ran: pane.ran }).toEqual({ outcome: "sent", key: "Enter", ran: ["> /compact"] });
  });

  test("Submit of /compact left typed in the box presses Enter, not refused as a running turn", async () => {
    const { pane, send } = agy({ "": IDLE, "/compact": COMPACT });
    pane.box = "/compact";
    const answer = await send("", { mode: "submit", rowsHash: OFFERED });
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason, ran: pane.ran }).toEqual({ outcome: "sent", reason: undefined, ran: ["> /compact"] });
  });

  test("/new goes in and Enter runs it: the list points at /clear, which agy lists with the alias (new)", async () => {
    const { pane, send } = agy({ "": FULL_IDLE, "/new": screen("agy--v1526-slash-new--w120.txt") });
    const answer = await send("/new", { mode: "command" });
    expect({ outcome: answer.receipt?.outcome, key: answer.receipt?.keys.at(-1), ran: pane.ran }).toEqual({ outcome: "sent", key: "Enter", ran: ["> /new"] });
  });

  test("/c: the list points at /changelog, another command, so Enter never goes out", async () => {
    const { pane, send } = agy({ "": screen("agy--v1526-idle--w120.txt"), "/c": screen("agy--v1526-slash-c--w120.txt") });
    const answer = await send("/c", { mode: "command" });
    expect(pane.keysSeen.includes("Enter")).toBe(false);
    expect(answer.receipt?.outcome).toBe("typed_not_submitted");
  });

  test("a real turn still refuses a send: agy takes no message while it answers", async () => {
    const { pane, send } = agy({ "": screen("agy--v1526-working--w120.txt") });
    const answer = await send("one more question");
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason }).toEqual({ outcome: "refused", reason: "turn_running" });
    expect(pane.calls).toEqual([]);
  });

  test("a command during the compaction is refused too", async () => {
    const { pane, send } = agy({ "": screen("agy--v1526-compacting--w120.txt") });
    const answer = await send("/compact", { mode: "command" });
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason }).toEqual({ outcome: "refused", reason: "turn_running" });
    expect(pane.calls).toEqual([]);
  });
});

describe("agy 1.5.26 with subagents: the turn's status row is no menu sign", () => {
  const WORKING = screen("agy--v1526-subagents-working--w120.txt");

  test("a send while the turn runs over the subagent rows is refused as the running turn it is", async () => {
    const { pane, send } = agy({ "": WORKING });
    const answer = await send("check the results");
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason }).toEqual({ outcome: "refused", reason: "turn_running" });
    expect(pane.calls).toEqual([]);
  });

  test("the person's override there is typed with no key, not refused `menu_open` on `esc to cancel`", async () => {
    const { pane, send } = agy({ "": WORKING });
    const answer = await send("check the results", { override: true, fromPhone: true, rowsHash: OFFERED });
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason, menuSign: answer.receipt?.menuSign }).toEqual({ outcome: "typed_not_submitted", reason: "override", menuSign: undefined });
    expect(pane.keysSeen).toEqual([]);
  });

  test("a real menu under the same box still refuses the override (`menu_open`)", async () => {
    const menu = WORKING.split("\n");
    // Derived, not captured: a numbered choice drawn where the subagent rows stand.
    const at = menu.findIndex((row) => row.includes("Agent(research: Folder File Lister)"));
    menu.splice(at, 2, "  1. Yes, run it", "  2. No, cancel");
    const shown = menu.join("\n");
    const { pane, send } = agy({ "": shown });
    const answer = await send("check the results", { override: true, fromPhone: true, rowsHash: OFFERED });
    expect({ outcome: answer.receipt?.outcome, reason: answer.receipt?.reason }).toEqual({ outcome: "refused", reason: "menu_open" });
    expect(pane.calls).toEqual([]);
  });

  test("with the main turn idle and the subagents still at work, the box is free and a message goes in", async () => {
    const { pane, send } = agy({ "": screen("agy--v1526-subagents-idle--w120.txt") });
    const answer = await send("check the results");
    expect({ outcome: answer.receipt?.outcome, key: answer.receipt?.keys.at(-1), ran: pane.ran }).toEqual({ outcome: "sent", key: "Enter", ran: ["> check the results"] });
  });
});
