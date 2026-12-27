// The Send Protocol and Clear over agy's empty-box mode hint (issue 950). agy paints the hint in
// indexed ANSI colour 8 with no faint attribute: `ESC[90m` as agy 1.6.4 writes it, `ESC[38;5;8m` as
// `herdr pane read --format ansi` prints it. A hint the profile does not know reads as a typed draft,
// and a send into an idle box fails with `draft_present`. The whole hints are known by their text; a
// narrow pane cuts the hint short of any listed prefix, and then only the colour in
// `idle.placeholders.fg` marks it.
//
// A folded paste is the other side of the same rule. agy 1.6.4 writes `[Pasted text #1 +60 lines]` and
// `[Pasted text #1 3000 chars]` in the default foreground, so a box holding one is a draft, never empty.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { muxAck, type MuxAck } from "../mux/types.ts";
import { ClearService } from "./clear.ts";
import { FakePane, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const FIXTURE = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface", "agy--v1-6-1-accept-edits-idle--w120.txt");
const ESC = String.fromCodePoint(0x1b);

const HINTS = {
  auto: "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
  acceptEdits: "Accept-edits mode: file edits auto-approved (shift+tab to cycle)",
  plan: "Plan mode: research & plan only (shift+tab to cycle)",
  bestOfN: "Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)",
  // agy 1.6.4 on a 40-column pane.
  cutShort: "Accept-edits mode: file edits auto...",
} as const;

/**
 * An agy pane over the accept-edits fixture: the mode hint whenever the box is empty, typed text and a
 * folded paste in the default foreground on the `>` row. A block paste folds as agy 1.6.4 did over a
 * PTY: from 16 lines, `+N lines` with N the line count.
 */
class AgyHintPane extends FakePane {
  hint: string = HINTS.acceptEdits;
  hintSgr = "38;5;8";
  private readonly rows = readFileSync(FIXTURE, "utf8").split("\n");

  constructor() {
    super("generic");
  }

  override render(): string {
    const prompt = this.rows.findLastIndex((row) => row.includes("Accept-edits mode:"));
    const marker = `${ESC}[0m${ESC}[38;5;12m>${ESC}[0m `;
    const box =
      this.box === ""
        ? [`${marker}${ESC}[0m${ESC}[${this.hintSgr}m${this.hint}${ESC}[0m`]
        : this.box.split("\n").map((line, i) => (i === 0 ? `${marker}${line}` : `  ${line}`));
    return [...this.rows.slice(0, prompt), ...box, ...this.rows.slice(prompt + 1)].join("\n");
  }

  override pasteBlock = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.calls.push(`block:${text}`);
    const lines = text.split("\n").length;
    this.box += lines >= 16 ? `[Pasted text #${String(++this.pastes)} +${String(lines)} lines]` : text;
    this.revision++;
    return Promise.resolve(muxAck());
  };

  /** What Enter has submitted, one row each. */
  submitted(): string[] {
    return this.transcript.slice(3);
  }
}

function agy() {
  const pane = new AgyHintPane();
  const built = rig({ pane, harness: "agy", version: "1.6.4", block: true });
  const clear = new ClearService({ mux: pane, gate: built.deps.gate, profile: built.deps.profile, sleep: built.deps.sleep });
  return { ...built, pane, clearBox: () => clear.handle("agy-hint-clear-000001", "%1", "agy") };
}

describe("agy's mode hint in ANSI colour 8 is an empty box (issue 950)", () => {
  for (const [mode, hint] of Object.entries(HINTS)) {
    for (const sgr of ["38;5;8", "90"]) {
      test(`${mode} hint as ESC[${sgr}m: a pure read is empty and Send submits`, async () => {
        const { pane, send } = agy();
        pane.hint = hint;
        pane.hintSgr = sgr;
        const view = await send("", { mode: "prepare" });
        expect(view.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });

        const answer = await send("please run the tests");
        expect(answer.receipt).toMatchObject({ outcome: "sent" });
        expect(answer.receipt?.reason).toBeUndefined();
        expect(pane.submitted()).toEqual(["> please run the tests"]);
      });
    }
  }

  test("Clear on the hint refuses no_draft and presses no key", async () => {
    const { pane, clearBox } = agy();
    const answer = await clearBox();
    expect(answer).toMatchObject({ kind: "receipt", receipt: { outcome: "refused", reason: "no_draft" }, pressed: false });
    expect(pane.keysSeen).toEqual([]);
  });

  test("a long message that agy folds into its paste token is verified and sent", async () => {
    const { pane, send } = agy();
    const message = Array.from({ length: 60 }, (_, i) => `row ${String(i + 1)}`).join("\n");
    const answer = await send(message);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.calls).toContain(`block:${message}`);
    expect(pane.submitted()).toEqual(["> [Pasted text #1 +60 lines]"]);
  });
});

describe("agy: text in the default foreground is a draft, a paste token too (issue 950)", () => {
  for (const draft of ["my unsent thought", "[Pasted text #1 +5 lines]", "[Pasted text #1 +60 lines]", "[Pasted text #1 3000 chars]"]) {
    test(`Send over "${draft}" refuses draft_present and leaves it`, async () => {
      const { pane, send } = agy();
      pane.box = draft;
      const view = await send("", { mode: "prepare" });
      expect(view.surface).toMatchObject({ composer: "draft" });

      const answer = await send("please run the tests");
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
      expect(pane.box).toBe(draft);
      expect(pane.submitted()).toEqual([]);
    });
  }
});
