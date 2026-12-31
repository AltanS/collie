import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type StyledLine } from "../blocks";
import { liftDialog } from "../surface/lift";
import { describeAdapterConformance, emittableKeys } from "./conformance";
import { blockOwnsKeyboard, dialogNounOf } from "./dialog-contract";
import { devinAdapter } from "./devin";
import { buildBlocks } from "./index";
import { adapterFor } from "./registry";

const PANES = join(import.meta.dirname, "../../fixtures/panes");
const fixtures = readdirSync(PANES).filter((name) => name.endsWith(".txt")).toSorted();
const load = (name: string) => splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")));
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const devin = fixtures.filter((name) => name.startsWith("devin--"));

const COMPOSER_FIXTURES = [
  "devin--v30001813-idle--w120.txt",
  "devin--v30001813-core-idle--w120.txt",
  "devin--v30001813-draft--w120.txt",
  "devin--v30001813-core-draft--w120.txt",
  "devin--v30001813-working--w120.txt",
  "devin--v30001813-core-working--w120.txt",
] as const;

const COMPOSER_SET: ReadonlySet<string> = new Set(COMPOSER_FIXTURES);
const DIALOG_FIXTURES = devin.filter((name) => !COMPOSER_SET.has(name));

describeAdapterConformance(devinAdapter, {
  ownFixtures: DIALOG_FIXTURES,
  neutralFixtures: [...COMPOSER_FIXTURES],
  foreignFixtures: fixtures.filter((name) => !name.startsWith("devin--")),
});

function readOnlyBlock(lines: StyledLine[]) {
  const block = devinAdapter.buildBlocks(lines).find((b) => b.kind === "read-only-dialog");
  if (block?.kind !== "read-only-dialog") throw new Error("the screen lifts no read-only dialog");
  return block;
}

describe("the devin adapter registration", () => {
  it("is exact, never a prefix or a case fold", () => {
    expect(adapterFor("devin")).toBe(devinAdapter);
    expect(adapterFor("Devin")).toBeUndefined();
    expect(adapterFor("devin-cli")).toBeUndefined();
  });

  it("reads every dialog fixture and no composer fixture as a dialog", () => {
    expect(DIALOG_FIXTURES).toHaveLength(8);
    for (const name of DIALOG_FIXTURES) {
      expect(devinAdapter.buildBlocks(load(name)).some((block) => block.kind === "read-only-dialog"), name).toBe(true);
    }
    for (const name of COMPOSER_FIXTURES) {
      expect(devinAdapter.buildBlocks(load(name)).every((block) => block.kind === "raw"), name).toBe(true);
    }
  });
});

describe("the devin composer", () => {
  it.each([
    ["devin--v30001813-idle--w120.txt", null],
    ["devin--v30001813-core-idle--w120.txt", null],
    ["devin--v30001813-draft--w120.txt", "collie devin draft probe"],
    ["devin--v30001813-core-draft--w120.txt", "collie devin draft probe"],
    ["devin--v30001813-working--w120.txt", null],
    ["devin--v30001813-core-working--w120.txt", null],
  ])("reads %s as ready, with draft %s", (name, draft) => {
    const lines = load(name);
    expect(devinAdapter.composerReady?.(lines)).toBe(true);
    expect(devinAdapter.modalOnScreen?.(lines)).toBe(false);
    expect(devinAdapter.extractInputDraft(lines)).toBe(draft);
    const status = devinAdapter.extractStatusLines(lines);
    expect(status).toHaveLength(1);
    expect(lineText(status[0]!)).toMatch(/^SWE-/);
  });

  it("treats the exact placeholder text as a draft when it is not painted as the placeholder", () => {
    // Plain herdr-core rows cannot tell typed placeholder text from the ghost. ANSI rows can: the
    // ghost is rgb(128,128,128), while typed text is default ink.
    const placeholder = "Ask Devin to build features, fix bugs, or work on your code";
    const rule = { segments: [{ text: "─".repeat(120), fg: "rgb(72,72,72)", style: { color: "rgb(72,72,72)" }, muted: true }] };
    const lines: StyledLine[] = [
      rule,
      {
        segments: [
          { text: "❭ ", style: {}, muted: false },
          { text: placeholder, style: {}, muted: false },
        ],
      },
      rule,
      { segments: [{ text: "SWE-2.1 Max", style: {}, muted: false }] },
    ];
    expect(devinAdapter.composerReady?.(lines)).toBe(true);
    expect(devinAdapter.extractInputDraft(lines)).toBe(placeholder);
  });

  it("does not mistake a split or merged grey placeholder for a draft", () => {
    const placeholder = "Ask Devin to build features, fix bugs, or work on your code";
    const rule = { segments: [{ text: "─".repeat(120), fg: "rgb(72,72,72)", style: { color: "rgb(72,72,72)" }, muted: true }] };
    const status = { segments: [{ text: "SWE-2.1 Max", style: {}, muted: false }] };
    const grey = { fg: "rgb(128,128,128)", style: { color: "rgb(128,128,128)" }, muted: false };
    const split: StyledLine[] = [
      rule,
      {
        segments: [
          { text: "❭ ", style: {}, muted: false },
          { ...grey, text: placeholder.slice(0, 20) },
          { ...grey, text: placeholder.slice(20) },
        ],
      },
      rule,
      status,
    ];
    const merged: StyledLine[] = [rule, { segments: [{ ...grey, text: `❭ ${placeholder}` }] }, rule, status];
    for (const lines of [split, merged]) expect(devinAdapter.extractInputDraft(lines)).toBeNull();
  });

  it("strips the composer chrome but leaves the rows above it, including the working spinner", () => {
    const idle = devinAdapter.buildBlocks(load("devin--v30001813-idle--w120.txt"));
    expect(idle).toHaveLength(1);
    expect(idle[0]?.kind).toBe("raw");
    const idleRows = idle[0]!.lines.map(lineText);
    expect(idleRows.at(-1)).toBe(" ● /tmp/devin-tier1-capture-work");
    expect(idleRows.some((row) => row.includes("❭") || row.startsWith("SWE-") || /^─{8,}$/.test(row))).toBe(false);

    const working = devinAdapter.buildBlocks(load("devin--v30001813-working--w120.txt"));
    expect(working).toHaveLength(1);
    expect(working[0]?.kind).toBe("raw");
    const workingRows = working[0]!.lines.map(lineText);
    expect(workingRows.at(-1)).toContain("Running tools");
    expect(workingRows.some((row) => row.includes("❭") || row.startsWith("SWE-"))).toBe(false);
  });

  it("refuses ordinary shell output and a composer frame with output below it", () => {
    const shell = linesOf("host:~ user$ ");
    expect(devinAdapter.composerReady?.(shell)).toBe(false);
    expect(devinAdapter.extractInputDraft(shell)).toBeNull();

    const scrolled = [...load("devin--v30001813-idle--w120.txt"), ...linesOf("ordinary output below")];
    expect(devinAdapter.composerReady?.(scrolled)).toBe(false);
    expect(devinAdapter.extractInputDraft(scrolled)).toBeNull();
  });
});

describe("the named devin dialogs", () => {
  it.each([
    ["devin--v30001813-permission-row1--w120.txt", "permission", "Exec(sleep)", "Exec(sleep)", "┃ Allow        ← ◼◼◼◼ → Once     Exec(sleep)"],
    ["devin--v30001813-core-permission-row1--w120.txt", "permission", "Exec(sleep)", "Exec(sleep)", "┃ Allow        ← ◼◼◼◼ → Once     Exec(sleep)"],
    ["devin--v30001813-permission-row2--w120.txt", "permission", "Exec(sleep)", "Exec(sleep)", "  Allow          ◼◼◼◼   Once     Exec(sleep)"],
    ["devin--v30001813-core-permission-row2--w120.txt", "permission", "Exec(sleep)", "Exec(sleep)", "  Allow          ◼◼◼◼   Once     Exec(sleep)"],
    ["devin--v30001813-session-lock--w120.txt", "session-lock", "scratch-session is already in use", "PID 123456", " ▲ scratch-session is already in use"],
    ["devin--v30001813-core-session-lock--w120.txt", "session-lock", "scratch-session is already in use", "PID 123456", " ▲ scratch-session is already in use"],
    ["devin--v30001813-workspace-trust--w120.txt", "trust", "Do you trust the authors of this directory?", "/tmp/devin-tier1-capture-work", " ✱ Do you trust the authors of this directory?"],
    ["devin--v30001813-core-workspace-trust--w200.txt", "trust", "Do you trust the authors of this directory?", "/tmp/devin-tier1-live-work", " ✱ Do you trust the authors of this directory?"],
  ])("lifts %s as a read-only %s dialog", (name, family, title, evidence, firstRow) => {
    const lines = load(name);
    const blocks = devinAdapter.buildBlocks(lines);
    const expectedKinds =
      name === "devin--v30001813-core-session-lock--w120.txt" || name === "devin--v30001813-core-workspace-trust--w200.txt"
        ? ["read-only-dialog"]
        : ["raw", "read-only-dialog"];
    expect(blocks.map((block) => block.kind)).toEqual(expectedKinds);
    const block = readOnlyBlock(lines);
    expect(block.readOnly).toMatchObject({ family, title });
    expect(block.readOnly.signature).toContain(evidence);
    expect(block.readOnly.signature).toContain("esc cancel");
    expect(lineText(block.lines[0]!)).toBe(firstRow);
    expect(devinAdapter.composerReady?.(lines)).toBe(false);
    expect(devinAdapter.modalOnScreen?.(lines)).toBe(true);
    expect(devinAdapter.extractInputDraft(lines)).toBeNull();
    expect(devinAdapter.extractStatusLines(lines)).toEqual([]);
  });

  it("moves the permission signature when the pointer moves, and keeps the subject in it", () => {
    const row1 = readOnlyBlock(load("devin--v30001813-permission-row1--w120.txt")).readOnly;
    const row2 = readOnlyBlock(load("devin--v30001813-permission-row2--w120.txt")).readOnly;
    expect(row1.signature).not.toBe(row2.signature);
    for (const model of [row1, row2]) {
      expect(model.signature).not.toContain("● Running command");
      expect(model.signature).not.toContain("└ $ sleep 20");
      expect(model.signature).toContain("Exec(sleep)");
    }
  });

  it("owns the keyboard but lifts no ask and emits no keys", () => {
    const lines = load("devin--v30001813-permission-row1--w120.txt");
    const blocks = devinAdapter.buildBlocks(lines);
    const block = readOnlyBlock(lines);
    expect(blockOwnsKeyboard(block)).toBe(true);
    expect(dialogNounOf(blocks)).toBe("permission");
    expect(liftDialog(blocks)).toBeNull();
    expect(emittableKeys(block)).toEqual([]);
  });

  it("uses the permission noun for trust, as the lifted trust prompts do, and dialog for a lock", () => {
    expect(dialogNounOf(devinAdapter.buildBlocks(load("devin--v30001813-workspace-trust--w120.txt")))).toBe("permission");
    expect(dialogNounOf(devinAdapter.buildBlocks(load("devin--v30001813-session-lock--w120.txt")))).toBe("dialog");
  });

  it("never overlays the unread card on a dialog it read", () => {
    for (const name of DIALOG_FIXTURES) {
      expect(buildBlocks(load(name), { agent: "devin" }).some((block) => block.kind === "unread-dialog"), name).toBe(false);
    }
  });

  it("leaves an unknown select-shaped Devin modal raw and offers only the declared Escape", () => {
    const lines = linesOf([
      " A Devin choice Collie has not captured",
      "",
      " ┃ 1 First",
      "   2 Second",
      "",
      " ↑↓ select · ↵ confirm · esc cancel",
    ].join("\n"));
    expect(devinAdapter.buildBlocks(lines).every((block) => block.kind === "raw")).toBe(true);
    expect(devinAdapter.composerReady?.(lines)).toBe(false);
    expect(devinAdapter.modalOnScreen?.(lines)).toBe(true);
    const shown = buildBlocks(lines, { agent: "devin" });
    expect(shown.map((block) => block.kind)).toEqual(["unread-dialog"]);
    const card = shown[0];
    expect(card?.kind === "unread-dialog" && card.cancel).toMatchObject({ key: "Escape", agent: "devin" });
    expect(card?.kind === "unread-dialog" && card.cancel.verdicts?.map((v) => [v.name, v.result])).toEqual([
      ["permission", "null"],
      ["session-lock", "null"],
      ["workspace-trust", "null"],
    ]);
  });

  it("does not name a lock or trust dialog from a mention in the middle of a transcript row", () => {
    const lock = linesOf([
      " note: ▲ a mention already in use",
      "",
      " ┃ 1 Cancel",
      "   2 Force open",
      "",
      " ↑↓ select · ↵ confirm · esc cancel",
    ].join("\n"));
    const trust = linesOf([
      " note: ✱ a mention trust the authors",
      "",
      " ┃ 1 Yes, trust",
      "   2 No",
      "",
      " ↑↓ select · ↵ confirm · esc cancel",
    ].join("\n"));
    const indented = (lines: StyledLine[], glyph: string) => [
      ...linesOf(`      ${glyph} an indented mention ${glyph === "▲" ? "already in use" : "trust the authors"}`),
      ...lines.slice(1),
    ];
    for (const lines of [lock, trust, indented(lock, "▲"), indented(trust, "✱")]) {
      expect(devinAdapter.buildBlocks(lines).every((block) => block.kind === "raw")).toBe(true);
      expect(devinAdapter.modalOnScreen?.(lines)).toBe(true);
    }
  });

  it("does not name a numbered dialog from a bare head row or one split by a transcript row", () => {
    const tail = [
      "",
      " ┃ 1 Cancel",
      "   2 Force open",
      "",
      " ↑↓ select · ↵ confirm · esc cancel",
    ];
    const bare = linesOf([" ▲ scratch-session is already in use", ...tail].join("\n"));
    const split = linesOf([
      " ▲ scratch-session is already in use",
      "transcript output at column zero",
      " devin (PID 123456) has this session open.",
      ...tail,
    ].join("\n"));
    for (const lines of [bare, split]) {
      expect(devinAdapter.buildBlocks(lines).every((block) => block.kind === "raw")).toBe(true);
      expect(devinAdapter.modalOnScreen?.(lines)).toBe(true);
    }
  });

  it("does not treat a transcript row beginning with the pointer glyph as a dialog", () => {
    const lines = linesOf([
      "┃ collie devin draft probe^C",
      "",
      "┃ Run exactly this shell command and nothing else: sleep 20",
      "",
      "host:~ user$ ",
    ].join("\n"));
    expect(devinAdapter.modalOnScreen?.(lines)).toBe(false);
    expect(devinAdapter.buildBlocks(lines).every((block) => block.kind === "raw")).toBe(true);
  });
});
