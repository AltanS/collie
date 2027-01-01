import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type Block, type StyledLine } from "../blocks";
import { uncutRows } from "../side-panel";
import { displayWidth } from "../text-width";
import { dialogModelOf, DIALOG_CONTRACT, type DialogKind } from "./dialog-contract";
import { buildBlocks } from "./index";

const ESC = String.fromCharCode(27);
const BRIGHT = `${ESC}[38;2;250;250;249mbright${ESC}[0m`;
const DARK_BODY = `${ESC}[38;2;111;114;122mbody${ESC}[0m`;

function linesOf(ansi: string): StyledLine[] {
  return splitLines(parseAnsi(ansi));
}

// Since M34 a pane whose adapter cannot find its composer is the unread-dialog card's screen
// (.adr/0053) rather than a raw block. These cases are about the native DISPLAY pass, so the muse
// ones run on a plausible pane — a rule, the `❯` row, a rule, a status row — instead of a bare
// two-word fragment. The rows below the body are chrome the pass never touches.
const RULE = "─".repeat(40);
const MUSE_TAIL = `\n${RULE}\n❯ \n${RULE}\n  muse-spark · max · /tmp`;

/** The mirrored lines, off whichever block carries them. The card hands its region through by
 *  reference, so identity assertions below mean the same thing for either kind. */
function mirrorLines(block: Block): StyledLine[] {
  return block.lines;
}

describe("buildBlocks native display pass", () => {
  it("marks bright foregrounds on muse panes", () => {
    const [block] = buildBlocks(linesOf(`${DARK_BODY}\n${BRIGHT}${MUSE_TAIL}`), { agent: "muse" });
    expect(block!.kind).toBe("raw");
    const segments = mirrorLines(block!)
      .slice(0, 2)
      .flatMap((line) => line.segments);
    expect(segments.map((s) => s.lightDarkFg ?? false)).toEqual([false, true]);
  });

  it("leaves muse panes without a bright foreground identical", () => {
    const lines = linesOf(`${DARK_BODY}${MUSE_TAIL}`);
    const [block] = buildBlocks(lines, { agent: "muse" });
    expect(block!.kind).toBe("raw");
    // The BODY row, by reference: the display pass allocates nothing when it marks nothing. The
    // composer rows below it are the pane's own chrome, and the row-chrome trim does rewrite those.
    expect(mirrorLines(block!)[0]).toBe(lines[0]);
  });

  it.each([["shell"], ["Muse"], ["muse-code"], [undefined]])("leaves %s panes identical", (agent) => {
    const lines = linesOf(BRIGHT);
    const [block] = buildBlocks(lines, agent === undefined ? undefined : { agent });
    expect(block!.kind).toBe("raw");
    if (block!.kind === "raw") {
      expect(block.lines).toBe(lines);
      expect(block.lines[0]!.segments[0]).not.toHaveProperty("lightDarkFg");
    }
  });

  it("marks nothing on adapter panes: adapters keep the inverted mirror", () => {
    // A bare fragment with no composer on it: codex declares a cancel key, so the post-pass answers
    // with the card and the raw block is gone. The CLAIM here is about the lines, and the card
    // carries the same ones — so read them off whichever block came back.
    const lines = linesOf(BRIGHT);
    const [block] = buildBlocks(lines, { agent: "codex" });
    expect(mirrorLines(block!).flatMap((line) => line.segments).some((s) => s.lightDarkFg)).toBe(
      false,
    );
  });

  it("trims Muse row chrome on muse panes", () => {
    const gutter = `${ESC}[38;2;170;171;175m  ${ESC}[0m`;
    const [block] = buildBlocks(linesOf(`${gutter}${DARK_BODY}   ${MUSE_TAIL}`), { agent: "muse" });
    expect(block!.kind).toBe("raw");
    expect(mirrorLines(block!)[0]!.segments.map((s) => s.text)).toEqual(["body"]);
  });

  it.each([["codex"], ["opencode"]])(
    "trims nothing on %s panes: row text stays byte-faithful",
    (agent) => {
      const gutter = `${ESC}[38;2;170;171;175m  ${ESC}[0m`;
      // Same as above: on codex the composer-less fragment comes back as the card, which hands its
      // region through by reference — so the byte-faithfulness claim is asserted on that reference.
      const lines = linesOf(`${gutter}${DARK_BODY}   `);
      const [block] = buildBlocks(lines, { agent });
      expect(mirrorLines(block!)).toEqual(lines);
    },
  );

  // The card renders its region ITSELF, so the display passes have to have run before the pass that
  // builds it (harness/index.ts). Otherwise a Muse pane with no composer on it shows an un-trimmed,
  // un-marked mirror inside the card while the same pane's raw mirror is trimmed and marked.
  it("hands a muse card the decorated, trimmed lines", () => {
    const gutter = `${ESC}[38;2;170;171;175m  ${ESC}[0m`;
    // Muse's frame with no box in it (the approval geometry): no composer, and Muse's own rule and
    // statusline as the evidence its modal is up, so the M34 post-pass answers with the card
    // (.adr/0053).
    const lines = linesOf(`${gutter}${DARK_BODY}   \n${gutter}${BRIGHT}   \n${RULE}\n  muse-spark · max · /tmp`);
    expect(lines.slice(0, 2).map(lineText)).toEqual(["  body   ", "  bright   "]);

    const [block] = buildBlocks(lines, { agent: "muse" });
    expect(block!.kind).toBe("unread-dialog");
    // Trimmed: the grey gutter and the trailing pad are gone from the card's own region.
    const region = mirrorLines(block!).slice(0, 2);
    expect(region.map(lineText)).toEqual(["body", "bright"]);
    // Decorated: the bright foreground is marked for the light-gated property, the body is not.
    expect(region.flatMap((line) => line.segments).map((s) => s.lightDarkFg ?? false)).toEqual([false, true]);
  });

  it("leaves an opencode pane to the inverting mirror: no trim, no marks", () => {
    // opencode is not a native mirror (see display.ts): on its dark background answer the
    // body is rgb(238,238,238), 1.13:1 raw on the native ground against 17.32:1 inverted.
    // So its lines come back untouched and the inversion filter does the work.
    const gutter = `${ESC}[38;2;170;171;175m  ${ESC}[0m`;
    const lines = linesOf(`${gutter}${BRIGHT}`);
    const [block] = buildBlocks(lines, { agent: "opencode" });
    expect(block!.kind).toBe("raw");
    if (block!.kind === "raw") {
      expect(block.lines).toBe(lines);
      expect(block.lines[0]!.segments[1]).not.toHaveProperty("lightDarkFg", true);
    }
  });
});

// A Claude Code plugin's side panel beside an open dialog covers every row of the screen, the dialog's
// too. The captures in fixtures/split are such screens (Claude Code 2.1.358, 286 columns, the panel's
// `│` at column 219, a throwaway session, 2026-12-26).
describe("a dialog beside a side panel", () => {
  const FIXTURES = join(import.meta.dirname, "..", "..", "fixtures");
  const beside = (name: string) => readFileSync(join(FIXTURES, "split", `claude--v2358-ask-tabs-${name}--w286.txt`), "utf8");
  const claude = (raw: string) => buildBlocks(linesOf(raw), { agent: "claude" });
  const PAINT = `${ESC}[48;2;63;5;53m`;
  const OFF = `${ESC}[0m`;

  /** The capture with the panel painted from `column` on, on every row, rules cut short as Claude draws them. */
  function framed(raw: string, column: number): string {
    return raw
      .split(/\r?\n/)
      .map((row, i) => {
        const over = displayWidth(lineText(linesOf(row)[0]!)) - column;
        const kept = over > 0 ? row.replace(/─{30,}/u, (rule) => "─".repeat(rule.length - over)) : row;
        const width = displayWidth(lineText(linesOf(kept)[0]!));
        return `${kept}${OFF}${" ".repeat(Math.max(0, column - width))}${ESC}[2m${PAINT}│${OFF}${PAINT} changed line ${i}${" ".repeat(12)}${OFF}`;
      })
      .join("\n");
  }

  it("lifts four questions in one call as the stepped card, with no cell of the panel", () => {
    const [above, card, ...rest] = claude(beside("beside-panel"));
    expect(rest).toEqual([]);
    expect(card!.kind).toBe("wizard");
    if (card!.kind !== "wizard" || card!.wizard.phase !== "question") throw new Error("no question step");
    const { steps, question, options, field } = card!.wizard;
    expect(steps.map((s) => s.label)).toEqual(["Screen", "Version bar", "Push", "Close chat"]);
    expect(question).toBe("How does the screen look?  This is a display test, so pick whatever matches what you see on your side.");
    expect(options.map((o) => [o.label, o.description])).toEqual([
      ["Looks good", "The layout and text render as expected on this screen."],
      ["Not tried yet", "The screen has not been opened on your side yet."],
      ["Still bad", "Something on the screen still renders wrong or unreadable."],
    ]);
    expect(field?.key).toBe("4");
    // The card's own rows hold the question's left bar and no other; the rows above it hold none.
    expect(card!.lines.map(lineText).filter((row) => row.lastIndexOf("│") > 2)).toEqual([]);
    expect(above!.lines.filter((row) => lineText(row).includes("│"))).toHaveLength(0);
    expect(uncutRows(above!.lines).every((row) => lineText(row).includes("│"))).toBe(true);
  });

  it("lifts a pick-many step and the review", () => {
    const multi = claude(beside("multi-beside-panel")).at(-1)!;
    expect(multi.kind === "multi-select" && multi.multi.phase === "checkbox" && multi.multi.options.map((o) => [o.label, o.checked])).toEqual([
      ["Red", false],
      ["Green", true],
      ["Blue", true],
    ]);
    const review = claude(beside("review-beside-panel")).at(-1)!;
    expect(review.kind === "wizard" && review.wizard.phase === "review" && review.wizard.answers).toEqual([
      { question: "Fruit", answer: "Pear" },
      { question: "Colours", answer: "Green, Blue, Teal" },
      { question: "Size", answer: "Large" },
    ]);
  });

  it.each<[string, DialogKind]>([
    ["claude--permission-bash", "prompt-select"],
    ["claude--permission-edit", "prompt-select"],
    ["claude--plan-approval", "prompt-select"],
    ["claude--plan-approval--three-row", "prompt-select"],
    ["claude--v2358-ask-single-field--w428", "prompt-select"],
    ["claude--v2358-ask-tabs-open--w56", "wizard"],
    ["claude--v2358-ask-tabs-field-typed--w56", "wizard"],
    ["claude--v2358-ask-tabs-review--w56", "wizard"],
    ["claude--v2358-ask-tabs-multi-field--w56", "multi-select"],
  ])("%s is the same dialog with the panel open, closed and at another width", (name, kind) => {
    const alone = readFileSync(join(FIXTURES, "panes", `${name}.txt`), "utf8");
    // As wide as the words need: past that only a rule is cut shorter.
    const words = Math.max(48, ...alone.split(/\r?\n/).map((row) => displayWidth(lineText(linesOf(row)[0]!).replace(/─{30,}/gu, "").trimEnd())));
    const screens = [alone, framed(alone, words + 2), framed(alone, words + 30)];
    expectOneDialog(kind, screens);
  });

  /** Every screen lifts a dialog of `kind`, and a tap on any of them passes on any other. */
  function expectOneDialog<K extends DialogKind>(kind: K, screens: string[]): void {
    const contract = DIALOG_CONTRACT[kind];
    const models = screens.flatMap((raw) => dialogModelOf(claude(raw).at(-1)!, kind) ?? []);
    expect(models).toHaveLength(screens.length);
    for (const model of models) {
      expect(JSON.stringify(model)).not.toContain("changed line");
      expect(contract.commits(models[0]!, model)).toBe(true);
      expect(contract.identity(model, models[0]!)).toBe(true);
    }
  }

  it.each<[string, (raw: string) => string]>([
    ["a shorter rule", (raw) => raw.replace(/─{30,}/gu, (rule) => rule.slice(1))],
    ["blanks at the rows' ends", (raw) => raw.split(/\r?\n/).map((row) => `${row}   `).join("\n")],
  ])("%s is the same dialog only where a panel stood beside one of the two", (_, change) => {
    const { commits } = DIALOG_CONTRACT["prompt-select"];
    const alone = readFileSync(join(FIXTURES, "panes", "claude--permission-bash.txt"), "utf8");
    const model = (raw: string) => dialogModelOf(claude(raw).at(-1)!, "prompt-select")!;
    expect(model(change(alone)).signature).not.toBe(model(alone).signature);
    expect(commits(model(alone), model(change(alone)))).toBe(false);
    expect(commits(model(framed(alone, 230)), model(change(alone)))).toBe(true);
    expect(commits(model(change(alone)), model(framed(alone, 230)))).toBe(true);
  });

  it("another command beside the panel is another dialog", () => {
    const { commits, identity } = DIALOG_CONTRACT["prompt-select"];
    const alone = readFileSync(join(FIXTURES, "panes", "claude--permission-bash.txt"), "utf8");
    const model = (raw: string) => dialogModelOf(claude(raw).at(-1)!, "prompt-select")!;
    const other = alone.replaceAll("Yes", "Yep");
    expect(commits(model(framed(alone, 230)), model(framed(other, 230)))).toBe(false);
    expect(identity(model(framed(alone, 230)), model(other))).toBe(false);
  });
});
