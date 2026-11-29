import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type PromptModel } from "../../blocks";
import { buildBlocks } from "../index";
import { commitKeysFor, promptsEqual, promptsSameIdentity, splitWalk } from "../prompt-model";
import { codexAdapter } from "./index";
import { detectPickerRegion } from "./picker";

const PANES_DIR = join(import.meta.dirname, "../../../fixtures/panes");
const fixtureLines = (name: string) => splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
const rowsLines = (rows: readonly string[]) => splitLines(parseAnsi(rows.join("\n")));

function promptOf(name: string): PromptModel {
  const blocks = codexAdapter.buildBlocks(fixtureLines(name));
  const block = blocks.find((b) => b.kind === "prompt-select");
  if (block?.kind !== "prompt-select") throw new Error(`${name}: no prompt-select`);
  return block.prompt;
}

const MODEL_LABELS = [
  "GPT-6.1-Sol",
  "GPT-6-Astra",
  "GPT-6-Sol",
  "GPT-6-Luna (current)",
  "GPT-5.6-Sol",
  "GPT-5.6-Terra",
  "GPT-5.6-Luna",
  "GPT-5.5",
];

describe("Codex /model picker (codex/picker.ts)", () => {
  it("lifts one option per numbered row, the pointer on the current row, and Back as the way out", () => {
    const prompt = promptOf("codex--v0162-picker-model.txt");
    expect(prompt.family).toBe("select");
    expect(prompt.caption).toBe("Select Model and Effort");
    expect(prompt.question).toBe("Select Model and Effort");
    expect(prompt.options.map((o) => o.label)).toEqual([...MODEL_LABELS, "Back"]);
    // The pointer stands on row 4: the rows above walk Up, the rows below walk Down, every walk ends in
    // the Enter the footer names. No digit anywhere.
    expect(prompt.options.map((o) => o.keys)).toEqual([
      ["Up", "Up", "Up", "Enter"],
      ["Up", "Up", "Enter"],
      ["Up", "Enter"],
      ["Enter"],
      ["Down", "Enter"],
      ["Down", "Down", "Enter"],
      ["Down", "Down", "Down", "Enter"],
      ["Down", "Down", "Down", "Down", "Enter"],
      ["Escape"],
    ]);
    expect(prompt.options.flatMap((o) => o.keys).some((k) => /^\d$/.test(k))).toBe(false);
    expect(prompt.options.map((o) => o.keyLabel)).toEqual(["", "", "", "›", "", "", "", "", "Esc"]);
    expect(prompt.options[0]!.description).toBe("Latest workhorse model for coding and everyday work.");
    expect(prompt.options[3]!.description).toBe("Fast and affordable model for easier tasks.");
    expect(prompt.options[8]!.description).toBeUndefined();
    // Nothing declares the list's ends clamped, so no edge commit gains a sticky arrow.
    expect(prompt.clampedEnds).toBeUndefined();
  });

  it("starts the card at the title, leaves the transcript above it raw, and shows no unread card", () => {
    const lines = fixtureLines("codex--v0162-picker-model.txt");
    const blocks = codexAdapter.buildBlocks(lines);
    expect(blocks.map((b) => b.kind)).toEqual(["raw", "prompt-select"]);
    expect(lineText(blocks[1]!.lines[0]!).trim()).toBe("Select Model and Effort");
    expect(buildBlocks(lines, { agent: "codex" }).some((b) => b.kind === "unread-dialog")).toBe(false);
    expect(codexAdapter.composerReady!(lines)).toBe(false);
  });
});

describe("Codex /permissions picker (codex/picker.ts)", () => {
  it("keeps each wrapped description row with its option, never as an option of its own", () => {
    const prompt = promptOf("codex--v0162-picker-permissions.txt");
    expect(prompt.caption).toBe("Update Model Permissions");
    expect(prompt.options.map((o) => o.label)).toEqual(["Ask for approval", "Approve for me", "Full Access", "Read Only", "Back"]);
    expect(prompt.options.map((o) => o.description)).toEqual([
      "Read and edit workspace files and run commands, with approval required for internet access or edits outside the workspace",
      "Only ask for actions detected as potentially unsafe",
      "Use with caution: Codex can edit files outside this workspace and access the internet without approval",
      "Read workspace files, with approval required for edits or internet access",
      undefined,
    ]);
    expect(prompt.options.map((o) => o.keys)).toEqual([["Enter"], ["Down", "Enter"], ["Down", "Down", "Enter"], ["Down", "Down", "Down", "Enter"], ["Escape"]]);
    expect(prompt.options.map((o) => o.keyLabel)).toEqual(["›", "", "", "", "Esc"]);
    expect(buildBlocks(fixtureLines("codex--v0162-picker-permissions.txt"), { agent: "codex" }).some((b) => b.kind === "unread-dialog")).toBe(false);
  });
});

describe("the key path: walk, verify, commit (ADR 0080)", () => {
  it.each(["codex--v0162-picker-model.txt", "codex--v0162-picker-permissions.txt"])(
    "%s: every row splits into arrows then Enter, and the way out is a bare Escape",
    (name) => {
      const prompt = promptOf(name);
      const rows = prompt.options.slice(0, -1);
      for (const [i, option] of rows.entries()) {
        const split = splitWalk(option.keys);
        expect(split, option.label).not.toBeNull();
        expect(new Set(split!.walk).size, option.label).toBeLessThanOrEqual(1);
        expect(commitKeysFor(prompt, i), option.label).toEqual(["Enter"]);
      }
      expect(splitWalk(prompt.options.at(-1)!.keys)).toBeNull();
    },
  );

  it.each([
    ["codex--v0162-picker-model.txt", "codex--v0162-picker-model-moved.txt", 4],
    ["codex--v0162-picker-permissions.txt", "codex--v0162-picker-permissions-moved.txt", 1],
  ] as const)("%s: after one Down the dialog is the same, the tapped row now commits on Enter alone", (before, after, tapped) => {
    const a = promptOf(before);
    const b = promptOf(after);
    // The verify read: the same dialog by identity, the pointer now on the tapped row.
    expect(promptsSameIdentity(a, b)).toBe(true);
    expect(b.options[tapped]!.keys).toEqual(["Enter"]);
    expect(b.options[tapped]!.keyLabel).toBe("›");
    // A stale tap on the old screen is refused at entry: the pointer is in the signature.
    expect(promptsEqual(a, b)).toBe(false);
    expect(a.coreSignature).toBe(b.coreSignature);
    expect(a.signature).not.toBe(b.signature);
  });
});

describe("the picker grammar fails closed", () => {
  const PICKER = [
    "  Update Model Permissions",
    "",
    "",
    "› 1. Ask for approval  Read and edit workspace files and run commands, with",
    "                       approval required for internet access",
    "  2. Approve for me    Only ask for actions detected as potentially unsafe",
    "  3. Read Only         Read workspace files",
    "",
    "  enter select · esc back",
  ];
  const read = (rows: readonly string[]) => detectPickerRegion(rowsLines(rows));

  it("reads the plain rows", () => {
    expect(read(PICKER)?.model.options.map((o) => o.label)).toEqual(["Ask for approval", "Approve for me", "Read Only", "Back"]);
  });

  it("walks from wherever the desk left the pointer", () => {
    const moved = PICKER.with(3, "  1. Ask for approval  Read and edit workspace files and run commands, with").with(
      5,
      "› 2. Approve for me    Only ask for actions detected as potentially unsafe",
    );
    expect(read(moved)?.model.options.map((o) => o.keys)).toEqual([["Up", "Enter"], ["Enter"], ["Down", "Enter"], ["Escape"]]);
  });

  it.each([
    ["another footer", PICKER.with(8, "  enter confirm · esc back")],
    ["a footer with more keys", PICKER.with(8, "  enter select · esc back · 1-3 jump")],
    ["another title, such as the uncaptured effort list", PICKER.with(0, "  Select Reasoning Level for GPT-6-Luna")],
    ["no title", PICKER.with(0, "")],
    ["no pointer", PICKER.with(3, "  1. Ask for approval  Read and edit workspace files and run commands, with")],
    ["two pointers", PICKER.with(6, "› 3. Read Only         Read workspace files")],
    ["numbers that do not start at 1 (a scrolled list)", PICKER.with(3, "› 2. Ask for approval  x").with(4, "  3. a  b").with(5, "  4. c  d").with(6, "  5. e  f")],
    ["a skipped number", PICKER.with(6, "  4. Read Only         Read workspace files")],
    ["a wrapped row at another column", PICKER.with(4, "                    approval required for internet access")],
    ["a wrapped row under a row with no description", PICKER.with(3, "› 1. Ask for approval").with(4, "  more text")],
    ["a block that starts with a wrapped row", PICKER.with(2, "                       stray")],
    ["no gap above the footer", PICKER.toSpliced(7, 1)],
    ["a gap of three rows above the footer", PICKER.toSpliced(7, 0, "", "")],
    ["ordinary output under the footer", [...PICKER, "", "• Ran ls"]],
    ["a hidden character in a label", PICKER.with(5, "  2. Approve​ for me    Only ask for actions detected as potentially unsafe")],
  ])("refuses %s", (_why, rows) => {
    expect(read(rows)).toBeNull();
  });

  it("a title too far above the list declines", () => {
    expect(read(PICKER.toSpliced(1, 0, "", "", "", "", ""))).toBeNull();
  });
});

describe("the neighbours keep their behaviour", () => {
  it.each(["codex--resume-picker.txt", "codex--v0162-resume-search.txt", "codex--v0167-resume-tall--w120.txt"])(
    "/resume still lifts as a menu with Resume and Exit (%s)",
    (name) => {
      const blocks = codexAdapter.buildBlocks(fixtureLines(name));
      const menu = blocks.find((b) => b.kind === "menu");
      if (menu?.kind !== "menu") throw new Error("no menu");
      expect(menu.menu.title).toBe("Resume a previous session");
      expect(menu.menu.actions.map((a) => a.keys)).toEqual([["Enter"], ["Escape"]]);
      expect(blocks.some((b) => b.kind === "prompt-select")).toBe(false);
    },
  );

  it("the agent command center still draws the unread card, its way out being Escape", () => {
    const lines = fixtureLines("codex--v0167-command-center--w120.txt");
    expect(detectPickerRegion(lines)).toBeNull();
    expect(buildBlocks(lines, { agent: "codex" }).map((b) => b.kind)).toEqual(["unread-dialog"]);
  });
});
