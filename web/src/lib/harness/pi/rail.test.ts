// Gentle Shell's side rail beside pi's dialogs (issues 710, 778, 779; rail.ts). The `gentle-rail-*` and
// `gentle-norail-*` fixtures are derived (fixtures README): neutral text, the band in the structure of
// the 4.6.0 capture `pi--v150-gentle-review-consent-rail-beside--w198.txt`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../../ansi";
import { splitLines, type Block, type StyledLine } from "../../blocks";
import type { PromptModel } from "../prompt-model";
import { stripSgr } from "../../surface/plain";
import { detectPiQuestion } from "./ask";
import { piAdapter } from "./index";
import { piView } from "./panel";
import { piRail } from "./rail";

const PANES = join(import.meta.dirname, "../../../fixtures/panes");
const raw = (name: string) => readFileSync(join(PANES, name), "utf8");
const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const load = (name: string) => linesOf(raw(name));

function card(blocks: Block[]): PromptModel | null {
  const found = blocks.find((b) => b.kind === "prompt-select");
  return found?.kind === "prompt-select" ? found.prompt : null;
}

const PAIRS: [string, string, string[]][] = [
  ["pi--v150-gentle-rail-choice--w198.txt", "pi--v150-gentle-norail-choice--w198.txt", ["Grid", "List", "Stack", "Cancel"]],
  ["pi--v150-gentle-rail-confirm--w198.txt", "pi--v150-gentle-norail-confirm--w198.txt", ["Yes", "No", "Cancel"]],
  [
    "pi--v150-gentle-rail-review-consent--w198.txt",
    "pi--v150-gentle-norail-review-consent--w198.txt",
    ["Look at it now", "Skip this time", "Look and allow for this session", "Cancel"],
  ],
];

describe("a pi dialog beside Gentle Shell's side rail (issues 710, 778)", () => {
  it.each(PAIRS)("%s lifts the card the same dialog with no rail lifts", (railed, bare, labels) => {
    const withRail = load(railed);
    const without = load(bare);
    // Read as it is, the screen beside the rail holds no dialog: the cause of issue 710.
    expect(detectPiQuestion(withRail)).toBeNull();
    expect(piRail(withRail)).toEqual({ column: 136, top: 1, bottom: 24 });
    const model = card(piAdapter.buildBlocks(withRail));
    const plain = card(piAdapter.buildBlocks(without));
    expect(model?.options.map((o) => o.label)).toEqual(labels);
    expect(model?.options.map((o) => o.keys)).toEqual(plain?.options.map((o) => o.keys));
    expect(model?.question).toBe(plain?.question);
    expect(model?.signature).toBe(plain?.signature);
    // Bound to the columns left of the rail, so the rail's clock does not refuse the tap.
    expect(model?.bindColumns).toEqual({ start: 0, end: 136 });
    expect(piAdapter.modalOnScreen?.(withRail)).toBe(true);
    expect(piAdapter.composerReady?.(withRail)).toBe(false);
  });

  it.each(PAIRS)("%s: with no rail (%s) the screen reads as before, whole rows", (_railed, bare) => {
    const lines = load(bare);
    expect(piRail(lines)).toBeNull();
    expect(piView(lines).cropped).toBe(false);
    expect(card(piAdapter.buildBlocks(lines))?.bindColumns).toBeUndefined();
  });

  it("puts a rail row on the frame's top rule, the row issue 710 names", () => {
    const rows = raw("pi--v150-gentle-rail-choice--w198.txt").split("\n");
    const top = rows.findIndex((r) => stripSgr(r).startsWith("─".repeat(136) + "  │"));
    expect(top).toBeGreaterThan(0);
  });

  it("builds no dialog on a screen with the rail and no dialog", () => {
    const lines = load("pi--v150-gentle-rail-no-dialog--w198.txt");
    expect(piRail(lines)).not.toBeNull();
    expect(piAdapter.buildBlocks(lines).every((b) => b.kind === "raw")).toBe(true);
    expect(piAdapter.modalOnScreen?.(lines)).toBe(false);
    for (const detector of piAdapter.dialogDetectors ?? []) expect(detector.detect(lines)).toBeNull();
  });

  it("stays raw when the marked row runs into the rail", () => {
    const lines = load("pi--v150-gentle-rail-choice-cut--w198.txt");
    expect(piRail(lines)).toBeNull();
    expect(piView(lines).cropped).toBe(false);
    expect(piAdapter.buildBlocks(lines).every((b) => b.kind === "raw")).toBe(true);
  });

  it("reads the editor beside the rail as before: whole rows", () => {
    const lines = load("pi--v150-gentle-rail-choice--w198.txt");
    const view = piView(lines);
    expect(view.editor).toBe(lines);
    expect(view.lines).not.toBe(lines);
  });
});

describe("what proves the rail (rail.ts)", () => {
  it("is proven on the rail screens of the corpus and on no other", () => {
    const all = readdirSync(PANES).filter((n) => n.endsWith(".txt")).toSorted();
    expect(all.length).toBeGreaterThan(500);
    // gentle-pi 4.2.0 at 199 columns: a Todos box in columns 139 to 198, W 137, the dialog under it.
    expect(all.filter((name) => piRail(load(name)) !== null)).toEqual([
      "pi--v130-gentle-review-consent-moved.txt",
      "pi--v150-gentle-rail-choice--w198.txt",
      "pi--v150-gentle-rail-choice-moved--w198.txt",
      "pi--v150-gentle-rail-confirm--w198.txt",
      "pi--v150-gentle-rail-confirm-moved--w198.txt",
      "pi--v150-gentle-rail-no-dialog--w198.txt",
      "pi--v150-gentle-rail-review-consent--w198.txt",
      "pi--v150-gentle-rail-review-consent-moved--w198.txt",
      "pi--v150-gentle-review-consent-rail-beside--w198.txt",
      "pi--v150-gentle-review-consent-rail-tall--w198.txt",
    ]);
  }, 60_000);

  const BASE = raw("pi--v150-gentle-rail-review-consent--w198.txt");
  const rows = BASE.split("\n");
  const edge = "\x1b[0m\x1b[38;2;149;149;149m";
  const at = (find: (r: string) => boolean) => rows.findIndex(find);
  const lift = (text: string) => card(piAdapter.buildBlocks(linesOf(text)));

  it("needs the band in the screen as captured", () => {
    expect(piRail(linesOf(BASE))).not.toBeNull();
    expect(lift(BASE)).not.toBeNull();
  });

  it("is never proven on a read with no styling", () => {
    const plain = linesOf(stripSgr(BASE));
    expect(piRail(plain)).toBeNull();
    expect(piAdapter.buildBlocks(plain).every((b) => b.kind === "raw")).toBe(true);
  });

  it("refuses an edge of another colour", () => {
    const r = at((row) => stripSgr(row).includes("│ Usage"));
    expect(r).toBeGreaterThan(0);
    const other = [...rows];
    other[r] = other[r]!.replace(`${edge}│`, "\x1b[0m\x1b[38;2;150;150;150m│");
    expect(piRail(linesOf(other.join("\n")))).toBeNull();
  });

  it("refuses round corners, which no capture shows", () => {
    const round = BASE.replaceAll("┌", "╭").replaceAll("┐", "╮").replaceAll("└", "╰").replaceAll("┘", "╯");
    expect(piRail(linesOf(round))).toBeNull();
  });

  it("refuses a gap cell that holds a glyph", () => {
    const r = at((row) => stripSgr(row).startsWith("  2. Skip this time"));
    const filled = [...rows];
    const plainRow = stripSgr(filled[r]!);
    filled[r] = `${plainRow.slice(0, 137)}x${filled[r]!.slice(filled[r]!.indexOf(edge))}`;
    expect(stripSgr(filled[r]!).slice(136, 139)).toBe(" x│");
    expect(piRail(linesOf(filled.join("\n")))).toBeNull();
  });

  it("refuses a row under the rail that holds text past the content width", () => {
    const r = rows.length - 1;
    const wide = [...rows];
    wide[r] = `${wide[r]!.trimEnd()}${" ".repeat(100)}tail`;
    expect(piRail(linesOf(wide.join("\n")))).toBeNull();
  });

  it("refuses a box left open, or a side row with no box around it", () => {
    const r = at((row) => stripSgr(row).includes("└──") && stripSgr(row).startsWith("A second look"));
    expect(r).toBeGreaterThan(0);
    const open = [...rows];
    open[r] = open[r]!.replace(/└(─+)┘/, (_m, run: string) => `│${" ".repeat(run.length)}│`);
    expect(piRail(linesOf(open.join("\n")))).toBeNull();
  });

  it("refuses a glyph right of the rail", () => {
    const r = at((row) => stripSgr(row).startsWith("  3. Look and allow"));
    const past = [...rows];
    past[r] = `${past[r]!.slice(0, -1)}x`;
    expect(piRail(linesOf(past.join("\n")))).toBeNull();
  });

  it("reads a question that starts above the rail's first row from the screen as it is", () => {
    // The tab row stands above the rail; a dialog read from the cut rows must start inside the run.
    const lines = load("pi--v150-gentle-review-consent-rail-tall--w198.txt");
    expect(piRail(lines)).toEqual({ column: 136, top: 1, bottom: 24 });
    // This dialog stands under the rail: read as before, whole rows, no column range.
    const model = card(piAdapter.buildBlocks(lines));
    expect(model?.options.length).toBe(4);
    expect(model?.bindColumns).toBeUndefined();
  });
});
