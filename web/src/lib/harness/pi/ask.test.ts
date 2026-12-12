import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { promptsEqual, promptsSameIdentity, type PromptModel } from "../prompt-model";
import { detectPiQuestion, piModalOnScreen, piQuestionBanner, readPiFrame } from "./ask";
import { ruleAbove, tailRule } from "./composer";
import { keyHintPairs } from "./footer";
import { buildBlocks } from "../index";
import { piAdapter } from "./index";
import { piView } from "./panel";
import { idleFor, readScreen } from "../../../test/surface-corpus";
import { liftDialog } from "../../surface/lift";
import { stripSgr } from "../../surface/plain";
import { askOf, modalWord } from "../../surface/surface";
import { WRAPPED_CHOICES, wrappedChoiceScreen } from "../../../test/pi-wrapped-choice";

const PANES = join(import.meta.dirname, "../../../fixtures/panes");
const raw = (name: string) => readFileSync(join(PANES, name), "utf8");
const linesOf = (text: string) => splitLines(parseAnsi(text));
/** Replace the LAST occurrence: the stock captures echo the question and options in the tool call above
 *  the dialog, and a mutation must land in the dialog. */
function replaceLast(text: string, from: string, to: string): string {
  const at = text.lastIndexOf(from);
  if (at < 0) throw new Error(`no ${JSON.stringify(from)} in the capture`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}
const load = (name: string) => linesOf(raw(name));

function prompt(lines: StyledLine[]): PromptModel {
  const question = detectPiQuestion(lines);
  if (question?.kind !== "prompt-select") throw new Error("no prompt-select lifted");
  return question.model;
}

const PI_FIXTURES = readdirSync(PANES).filter((name) => name.startsWith("pi--") && name.endsWith(".txt")).toSorted();

// What every pi screen in the corpus reads as. `walk` is plan (a), arrows then Enter; `digit` is plan
// (b), the digit OmO's footer names; `review` is a Submit page lifted as a wizard review. Everything
// else is `raw`, and `modal` says whether the unread-dialog card may offer Escape.
type Expect = "walk" | "digit" | "review" | "raw";
const LIFTS = new Map<string, Expect>([
  // pi's stock `question` example, pi 0.87.1 and 1.1.0 (live captures 2026-10-12).
  ["question-single", "walk"],
  ["question-single-moved", "walk"],
  ["question-plain", "walk"],
  ["question-plain-moved", "walk"],
  ["question-narrow", "walk"],
  ["question-narrow-moved", "walk"],
  // pi's stock `questionnaire` example: one question, then the tabbed pages and the Submit page.
  ["questionnaire-single", "walk"],
  ["questionnaire-single-moved", "walk"],
  ["questionnaire-tabs", "walk"],
  ["questionnaire-tabs-moved", "walk"],
  ["questionnaire-tabs-second", "walk"],
  ["questionnaire-tabs-second-moved", "walk"],
  ["questionnaire-tabs-answered", "walk"],
  ["questionnaire-submit-ready", "review"],
]);
const LIFTS_397 = new Map<string, Expect>([
  ["pi--v110-single.txt", "walk"],
  ["pi--v110-single-desc.txt", "walk"],
  ["pi--v110-single-moved.txt", "walk"],
  ["pi--v110-single-narrow.txt", "walk"],
  ["pi--v110-tabs-single.txt", "walk"],
  ["pi--v110-tabs-single-recorded.txt", "walk"],
  ["pi--v110-tabs-compact.txt", "walk"],
  ["pi--v110-review-complete.txt", "review"],
  ["pi--omo-v5130-single-described.txt", "digit"],
  ["pi--omo-v5130-single-described-moved.txt", "digit"],
  // A default OmO install: the status rows end in a plain badge row (fixtures README, issue 416).
  ["pi--omo-v5130-plain-question.txt", "digit"],
  // The same question beside OmO's side panel: read from the rows cut at the panel, and bound to
  // those columns (panel.ts, index.ts).
  ["pi--omo-v5130-panel-question.txt", "digit"],
  // The same capture cut where an 18-row pane cuts it: the bottom rule and the status rows are off
  // the screen, the footer is not (fixtures README, derived).
  ["pi--omo-v5130-panel-question-cut.txt", "digit"],
  // Run with NO_COLOR=1, which neither pi 0.87.1 nor OmO 5.1.30 honours: the same paint, the same read.
  ["pi--v0871-nocolor-question.txt", "walk"],
  ["pi--omo-v5130-nocolor-question.txt", "digit"],
  // pi 1.2.0's folder trust prompt: not a question, read by pi/trust.ts, plan (a) from its footer.
  ["pi--trust-prompt.txt", "walk"],
  ["pi--trust-prompt-moved.txt", "walk"],
  // gentle-pi 4.2.0's ask_user_choice on pi 1.3.0 under Gentle Shell: unnumbered rows, and no status
  // row under the bottom rule (issue 455).
  ["pi--v130-gentle-choice.txt", "walk"],
  ["pi--v130-gentle-choice-moved.txt", "walk"],
  // pi's example permission-gate on pi 0.87.1: pi's own selector with a title of several rows, the
  // command quoted in it two columns in (live captures 2026-10-17).
  ["pi--v0871-permission-gate.txt", "walk"],
  ["pi--v0871-permission-gate-moved.txt", "walk"],
  ["pi--v0871-permission-gate-narrow.txt", "walk"],
  ["pi--v0871-permission-gate-narrow-moved.txt", "walk"],
  // @gotgenes/pi-permission-system 51 on pi 1.10.0: `▶ (y) Yes` rows over its own hint row, read by
  // pi/permission.ts, a walk with Enter (live capture 2026-12-12).
  ["pi--v1100-permission-dialog.txt", "walk"],
  ["pi--v1100-permission-dialog-moved.txt", "walk"],
  // The Gentle AI review-consent screen (gentle-pi 4.2.0, pi 1.3.0): no rule frame, the footer is the
  // screen's last row (L12 of odd/tasks/gentle-pi-chat-cards.md).
  ["pi--v130-gentle-review-consent.txt", "walk"],
  ["pi--v130-gentle-review-consent-moved.txt", "walk"],
  // gentle-pi 4.6.0 on pi 1.5.0 (issue 712): the Effect paragraph hangs eight columns in, and the extension
  // draws one status row under the footer, in the three shapes the fixtures README names.
  ["pi--v150-gentle-review-consent--w119.txt", "walk"],
  ["pi--v150-gentle-review-consent-fullscreen--w129.txt", "walk"],
  ["pi--v150-gentle-review-consent-fullscreen--w198.txt", "walk"],
  ["pi--v150-gentle-review-consent-regular--w69.txt", "walk"],
  // Derived: the first capture with the pointer on option 2 (fixtures README).
  ["pi--v150-gentle-review-consent-moved--w119.txt", "walk"],
  // The Gentle Shell side rail stands over the top rows only, the dialog under it (issue 710): it lifts.
  ["pi--v150-gentle-review-consent-rail-tall--w198.txt", "walk"],
  // The dialog beside the rail's boxes (issues 710, 778): read from the rows cut at the rail (rail.ts).
  ["pi--v150-gentle-review-consent-rail-beside--w198.txt", "walk"],
  // Derived (fixtures README, issue 710): three dialogs beside the rail, and the same three with none.
  ["pi--v150-gentle-rail-choice--w198.txt", "walk"],
  ["pi--v150-gentle-rail-confirm--w198.txt", "walk"],
  ["pi--v150-gentle-rail-review-consent--w198.txt", "walk"],
  ["pi--v150-gentle-rail-choice-moved--w198.txt", "walk"],
  ["pi--v150-gentle-rail-confirm-moved--w198.txt", "walk"],
  ["pi--v150-gentle-rail-review-consent-moved--w198.txt", "walk"],
  ["pi--v150-gentle-norail-choice--w198.txt", "walk"],
  ["pi--v150-gentle-norail-confirm--w198.txt", "walk"],
  ["pi--v150-gentle-norail-review-consent--w198.txt", "walk"],
  // pi 1.3.0's stock question through a herdr-core bridge: a read with no styling at all (M78 spec 07).
  ["pi--v130-core-question--w120.txt", "walk"],
  ["pi--v130-core-question-moved--w120.txt", "walk"],
  // pi 1.5.0's example permission-gate through herdr-core with a model that has no price: the footer prints
  // the context usage and no session cost, and the dialog still lifts.
  ["pi--v150-core-permission-gate-no-cost--w200.txt", "walk"],
  // The same dialog on a real Herdr 0.9.5 with pi's default "system" theme: the dialog is painted, the three
  // footer rows are only faint (SGR 2, no colour).
  ["pi--v150-herdr-system-theme-permission-gate--w119.txt", "walk"],
  // The same question with a quoted ` ▎ ` rail in the transcript above it (derived, issue 660 review).
  ["pi--v130-core-question-quote-rail--w120.txt", "walk"],
  // A test selector under Gentle Shell 4.5.1 (pi 1.4.0) through herdr-core, in place of its float
  // editor, its pointer on each of two choices (issue 660).
  ["pi--v140-gentle-float-dialog--w100.txt", "walk"],
  ["pi--v140-gentle-float-dialog-moved--w100.txt", "walk"],
  // pi 1.3.0 `/login` (2026-11-15): the method list and the Anthropic method list, each with its pointer moved.
  ["pi--v130-login-methods--w61.txt", "walk"],
  ["pi--v130-login-methods-moved--w61.txt", "walk"],
  ["pi--v130-login-anthropic-methods--w61.txt", "walk"],
  ["pi--v130-login-anthropic-methods-moved--w61.txt", "walk"],
]);
/** Screens with a pi modal up that stay raw: the Escape card's evidence. */
const RAW_MODALS = new Set([
  "pi--omo-v5130-answer-editor.txt",
  "pi--omo-v5130-multi.txt",
  "pi--omo-v5130-single-other-focused.txt",
  "pi--v110-core-selector.txt",
  "pi--v110-multi.txt",
  "pi--v110-multi-ticked.txt",
  "pi--v110-multi-moved.txt",
  "pi--v110-multi-pointer-other.txt",
  "pi--v110-multi-editor-open.txt",
  "pi--v110-single-editor-open.txt",
  "pi--v110-tabs-editor-open.txt",
  "pi--v110-tabs-multi.txt",
  "pi--v110-review-incomplete.txt",
  // Pickers, told by their key-hint row (.adr/0098, "Pickers").
  "pi--omo-v5130-picker-model.txt",
  "pi--omo-v5130-picker-tree.txt",
  "pi--omo-v5130-picker-resume.txt",
  "pi--omo-v5130-panel-picker-tree.txt",
  // Dialogs taller than the pane, cut from the captures above (fixtures README, derived).
  "pi--omo-v5130-panel-question-cut-footer.txt",
  "pi--omo-v5130-panel-picker-tree-cut.txt",
  "pi--v110-stock-picker-resume.txt",
  "pi--v110-stock-picker-tree.txt",
  // pi 1.2.0's /settings and /scoped-models, told by their hint rows (listDialogHint, footer.ts).
  "pi--v120-settings-padded2.txt",
  "pi--v120-scoped-models-padded2.txt",
  // The model selector `/model` opens on pi 0.87.1 and 1.3.0, and 1.3.0's settings screen (lab, 2026-10-17).
  "pi--v0871-model-selector-empty--w120.txt",
  "pi--v130-model-selector-empty--w120.txt",
  "pi--v130-settings-screen--w120.txt",
  // The model selector under pi-powerline-footer, which replaces pi's editor with its own (issue 544,
  // live 2026-10-20): pi's selector still takes the editor's place in column zero.
  "pi--v130-powerline-model-selector--w120.txt",
  ...["v0871", "v110"].flatMap((v) => [
    `pi--${v}-question-other-focused.txt`,
    `pi--${v}-question-answer-editor.txt`,
    `pi--${v}-question-answer-editor-typed.txt`,
    `pi--${v}-questionnaire-answer-editor.txt`,
    `pi--${v}-questionnaire-submit-incomplete.txt`,
  ]),
]);

function expected(name: string): Expect {
  const stock = /^pi--v(?:0871|110)-(question.*)\.txt$/.exec(name);
  const state = stock?.[1];
  return (state === undefined ? undefined : LIFTS.get(state)) ?? LIFTS_397.get(name) ?? "raw";
}

/** What the adapter lifts, through the side-panel crop (index.ts), as the phone reads it. */
function actual(lines: StyledLine[]): Expect {
  // The `/login` sign-in card is a `box-text`: it prints no key, so the screen reads as its editor does.
  const block = piAdapter.buildBlocks(lines).find((b) => b.kind !== "raw" && b.kind !== "box-text");
  if (block === undefined) return "raw";
  if (block.kind === "wizard") return "review";
  if (block.kind !== "prompt-select") throw new Error(`unexpected ${block.kind}`);
  return block.prompt.options[0]!.keys.every((k) => /^[1-9]$/.test(k)) ? "digit" : "walk";
}

describe("every pi screen in the corpus", () => {
  it("covers both stock versions and both contributed corpora", () => {
    for (const prefix of ["pi--v0871-question-", "pi--v110-question", "pi--v110-single", "pi--omo-v5130-"]) {
      expect(PI_FIXTURES.some((name) => name.startsWith(prefix)), prefix).toBe(true);
    }
  });

  it.each(PI_FIXTURES)("%s reads as expected", (name) => {
    const lines = load(name);
    expect(actual(lines)).toBe(expected(name));
    const modal = expected(name) !== "raw" || RAW_MODALS.has(name);
    expect(piAdapter.modalOnScreen?.(lines)).toBe(modal);
  });
});

describe("plan (a): arrows move and Enter selects", () => {
  it("walks the stock question with arrows and Enter, offers Esc as Cancel, and keeps the free-text row a field", () => {
    const model = prompt(load("pi--v0871-question-single.txt"));
    expect(model.question).toBe("Pick a color for the Collie probe?");
    expect(model.family).toBe("select");
    expect(model.options).toEqual([
      { label: "Red", description: "Warm and loud.", keys: ["Enter"], keyLabel: ">" },
      { label: "Green", description: "Calm and natural.", keys: ["Down", "Enter"], keyLabel: "" },
      { label: "Blue", description: "Cool and deep.", keys: ["Down", "Down", "Enter"], keyLabel: "" },
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ]);
    expect(model.feedback).toEqual({ key: "", focused: false, text: "", purpose: "free-text" });
    // The free-text row is one more arrow stop below the last option, so the ends are not proven to
    // clamp at the option list (pi's stock question.ts clamps over every row, the free-text one too).
    expect(model.clampedEnds).toBeUndefined();
  });

  it("walks from the moved pointer in both directions", () => {
    expect(prompt(load("pi--v110-question-single-moved.txt")).options.map((o) => o.keys)).toEqual([
      ["Up", "Enter"], ["Enter"], ["Down", "Enter"], ["Escape"],
    ]);
  });

  it("reads the PR 397 extension's footer, where digits are only typed text, as plan (a)", () => {
    const model = prompt(load("pi--v110-single-desc.txt"));
    expect(model.options.at(-1)).toEqual({ label: "Cancel", keys: ["Escape"], keyLabel: "Esc" });
    expect(model.options.every((o) => o.keys.every((k) => !/^[0-9]$/.test(k)))).toBe(true);
  });

  it("reads a footer wrapped over two rows at 50 columns", () => {
    expect(prompt(load("pi--v110-single-narrow.txt")).options).toHaveLength(5);
    expect(prompt(load("pi--v0871-question-narrow.txt")).options).toHaveLength(4);
  });

  it("captions a tabbed page with the chip the background colour marks", () => {
    expect(prompt(load("pi--v0871-questionnaire-tabs.txt")).caption).toBe("Color");
    expect(prompt(load("pi--v110-questionnaire-tabs-second.txt")).caption).toBe("Size");
    expect(prompt(load("pi--v110-tabs-single.txt")).caption).toBe("Auth");
    expect(prompt(load("pi--v0871-questionnaire-single.txt")).caption).toBeUndefined();
  });
});

// Issue 455: gentle-pi's ask_user_choice and pi's own selector (ctx.ui.confirm, ctx.ui.select) print
// unnumbered rows at pointer column 1 (` → Label`, `   Label`), and under Gentle Shell nothing
// stands under the bottom rule.
describe("unnumbered rows, and a frame with no status row (issue 455)", () => {
  const gentle = raw("pi--v130-gentle-choice.txt");
  const pointed = (label: string) => ` \x1b[0m\x1b[38;2;157;157;157m→ ${label}\x1b[0m`;

  it("reads the frame and the Escape card when the bottom rule is the last row", () => {
    const lines = load("pi--v130-gentle-choice.txt");
    expect(lineText(lines.at(-1)!).trimEnd()).toMatch(/^─{200}$/);
    expect(readPiFrame(lines)?.footer.escapeVerb).toBe("cancel");
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
  });

  it("walks gentle-pi's ask_user_choice with arrows and Enter, descriptions kept, no digit", () => {
    const model = prompt(load("pi--v130-gentle-choice.txt"));
    expect(model.question).toBe("Pick a color for the Collie probe");
    expect(model.family).toBe("select");
    expect(model.options).toEqual([
      { label: "Red", description: "Warm and loud", keys: ["Enter"], keyLabel: "→" },
      { label: "Green", description: "Calm and natural", keys: ["Down", "Enter"], keyLabel: "" },
      { label: "Blue", description: "Cool and deep", keys: ["Down", "Down", "Enter"], keyLabel: "" },
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ]);
    expect(model.feedback).toBeUndefined();
  });

  it("walks from the pointer a real Down moved, and the move changes signature but not coreSignature", () => {
    const moved = prompt(load("pi--v130-gentle-choice-moved.txt"));
    expect(moved.options.map((o) => o.keys)).toEqual([["Up", "Enter"], ["Enter"], ["Down", "Enter"], ["Escape"]]);
    const before = prompt(load("pi--v130-gentle-choice.txt"));
    expect(moved.signature).not.toBe(before.signature);
    expect(moved.coreSignature).toBe(before.coreSignature);
  });

  it("keeps gentle-pi's Other… row a free-text field, never a button, and leaves a pointer on it raw", () => {
    const other = replaceLast(replaceLast(gentle, "   Blue", "   Other…"), "Cool and deep", "Provide a custom response");
    const model = prompt(linesOf(other));
    expect(model.options.map((o) => o.label)).toEqual(["Red", "Green", "Cancel"]);
    expect(model.feedback).toEqual({ key: "", focused: false, text: "", purpose: "free-text" });
    const focused = replaceLast(replaceLast(other, pointed("Red"), "   Red"), "   Other…", pointed("Other…"));
    expect(detectPiQuestion(linesOf(focused))).toBeNull();
    expect(piModalOnScreen(linesOf(focused))).toBe(true);
  });

  /** pi 1.3.0's ExtensionSelectorComponent, the selector behind ctx.ui.confirm and ctx.ui.select, as
   *  its source draws it: rule, blank, title, blank, options, blank, footer, blank, rule. Built from the
   *  source, not captured. */
  const selector = (status: string[] = []) => {
    const rule = `\x1b[38;2;95;135;255m${"─".repeat(60)}\x1b[0m`;
    return linesOf([
      rule,
      "",
      " \x1b[1;38;2;138;190;183mAllow guarded git push?\x1b[0m",
      "",
      " \x1b[38;2;138;190;183m→ \x1b[0m\x1b[38;2;138;190;183mYes\x1b[0m",
      "   \x1b[38;2;212;212;212mNo\x1b[0m",
      "",
      " \x1b[38;2;128;128;128m↑↓\x1b[0m\x1b[38;2;102;102;102m navigate\x1b[0m  \x1b[38;2;128;128;128menter\x1b[0m" +
        "\x1b[38;2;102;102;102m select\x1b[0m  \x1b[38;2;128;128;128mescape/ctrl+c\x1b[0m\x1b[38;2;102;102;102m cancel\x1b[0m",
      "",
      rule,
      ...status,
    ].join("\n"));
  };

  it("walks pi's own confirm selector, with a status row under it or none", () => {
    for (const lines of [selector(), selector(["\x1b[38;2;102;102;102m~/project\x1b[0m"])]) {
      const model = prompt(lines);
      expect(model.question).toBe("Allow guarded git push?");
      expect(model.options).toEqual([
        { label: "Yes", keys: ["Enter"], keyLabel: "→" },
        { label: "No", keys: ["Down", "Enter"], keyLabel: "" },
        { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
      ]);
    }
  });

  it.each([
    ["two pointers", replaceLast(gentle, "   Green", pointed("Green"))],
    ["no pointer", replaceLast(gentle, pointed("Red"), "   Red")],
    ["the pointer at column 0, where pi's palette and pickers draw it", replaceLast(replaceLast(replaceLast(gentle,
      pointed("Red"), "\x1b[0m\x1b[38;2;157;157;157m→ Red\x1b[0m "), "   Green", "  Green "), "   Blue", "  Blue ")],
    ["a label wrapped back to column 1", replaceLast(gentle, "    \x1b[0m\x1b[38;2;157;157;157mCalm", " continued\n    \x1b[0m\x1b[38;2;157;157;157mCalm")],
    ["a free-text row before the last option", replaceLast(gentle, "   Green", "   Other…")],
    ["a footer that names digits, not Enter, as select", replaceLast(gentle, "Enter select", "1-9 select")],
  ])("declines %s", (_name, text) => {
    expect(text).not.toBe(gentle);
    expect(detectPiQuestion(linesOf(text))).toBeNull();
  });

  it("still refuses the frame once plain output follows the bottom rule", () => {
    const plain = (text: string): StyledLine => ({ segments: [{ text, style: {}, muted: false }] });
    const lines = load("pi--v130-gentle-choice.txt");
    expect(detectPiQuestion([...lines, plain("$ ")])).toBeNull();
    expect(readPiFrame([...lines, plain("$ ")])).toBeNull();
    // Not asserted: `piModalOnScreen`. Since the open-frame read (00c6f251), a painted key-hint row
    // over a rule with rows under it reads as a picker (`/tree` puts its hints over an inner rule), so
    // the Escape card may stand here. It offers Escape only, never an option, and no composer is ready.
    const blocks = buildBlocks([...lines, plain("$ ")], { agent: "pi" });
    expect(blocks.some((b) => b.kind === "prompt-select")).toBe(false);
    expect(piAdapter.composerReady?.([...lines, plain("$ ")])).toBe(false);
  });

  it("needs a top rule of the same width and colour above a bare bottom rule", () => {
    const lines = load("pi--v130-gentle-choice.txt");
    const recoloured = linesOf(replaceLast(gentle, "\x1b[38;2;157;157;157m─", "\x1b[38;2;1;2;3m─"));
    expect(readPiFrame(recoloured)).toBeNull();
    expect(readPiFrame(lines.slice(1))).toBeNull();
  });
});

// Issue 746: gentle-pi's ask_user_choice with descriptions longer than the pane. pi-tui wraps the
// `   description` line with no indent, so every row after the first stands at column 1. Until this the
// list ended at that row, the dialog read as unreadable, and the dock offered no option. Built from the
// capture as the source draws it (test/pi-wrapped-choice.ts); no capture of the reporter's screen.
describe("an unnumbered option whose description wraps (issue 746)", () => {
  it("lifts every option with its whole description, and walks from the pointer", () => {
    const lines = linesOf(wrappedChoiceScreen(0));
    // The wrap is real: each description takes at least two rows, Green's three, Blue's last row is
    // straight over the footer.
    const texts = lines.map((l) => lineText(l).trimEnd());
    expect(texts.filter((t) => /^ \S/.test(t) && !/^ [→↑]/.test(t)).length).toBeGreaterThanOrEqual(5);
    const model = prompt(lines);
    expect(model.question).toBe("Pick a color for the Collie probe");
    expect(model.options).toEqual([
      ...WRAPPED_CHOICES.map((c, i) => ({ label: c.label, description: c.description, keys: [...Array<string>(i).fill("Down"), "Enter"], keyLabel: i === 0 ? "→" : "" })),
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ]);
    expect(piAdapter.buildBlocks(lines).map((b) => b.kind)).toContain("prompt-select");
  });

  it("lifts again once the pointer walked past a wrapped description, and the walk keeps the core signature", () => {
    const before = prompt(linesOf(wrappedChoiceScreen(0)));
    for (const pointer of [1, 2]) {
      const moved = prompt(linesOf(wrappedChoiceScreen(pointer)));
      expect(moved.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue", "Cancel"]);
      expect(moved.options[pointer]!.keys).toEqual(["Enter"]);
      expect(moved.signature).not.toBe(before.signature);
      expect(moved.coreSignature).toBe(before.coreSignature);
    }
  });

  it("lifts the same on a read with no styling", () => {
    const styled = prompt(linesOf(wrappedChoiceScreen(1)));
    expect(prompt(linesOf(stripSgr(wrappedChoiceScreen(1))))).toEqual(styled);
  });

  it("still declines a row at column 1 straight under a label: a label wrapped back is not a description", () => {
    const screen = wrappedChoiceScreen(0);
    const wrappedLabel = replaceLast(screen, "   Green", "   Green\r\n and the rest of a label too long for the pane");
    expect(detectPiQuestion(linesOf(wrappedLabel))).toBeNull();
    expect(piModalOnScreen(linesOf(wrappedLabel))).toBe(true);
  });

  it("does not take a title row over the first option for a wrapped description", () => {
    // The title is a row at column 1 too; with no description row over it, it stays the question.
    const model = prompt(linesOf(wrappedChoiceScreen(2)));
    expect(model.question).toBe("Pick a color for the Collie probe");
    expect(model.options[0]!.description).toBe(WRAPPED_CHOICES[0].description);
  });
});

// pi's example `permission-gate.ts` asks before a risky bash command with pi's own selector,
// `ctx.ui.select("⚠️ Dangerous command:\n\n  <command>\n\nAllow?", ["Yes", "No"])`. The title is several
// rows, and the command row is three columns in, the shape of an unpointed option row. Collie 1.22.0 to
// 1.22.4 took that row for the first option, found no pointer in it, and showed "Collie cannot read this
// dialog". Live captures, pi 0.87.1, 120 and 80 columns (fixtures README).
describe("pi's permission gate: a selector whose title quotes the command", () => {
  const gate = raw("pi--v0871-permission-gate.txt");
  const strip = (row: string) => lineText(linesOf(row)[0]!).trimEnd();
  /** The capture's raw rows, edited: `edit` gets the rows and the index of the row that reads `text`. */
  const editRows = (text: string, find: string, edit: (rows: string[], at: number) => void) => {
    const rows = text.split("\n");
    const at = rows.findLastIndex((row) => strip(row) === find);
    if (at < 0) throw new Error(`no row ${JSON.stringify(find)} in the capture`);
    edit(rows, at);
    return rows.join("\n");
  };
  const question = "⚠️ Dangerous command: chmod 777 gate-probe.txt Allow?";

  it.each(["pi--v0871-permission-gate.txt", "pi--v0871-permission-gate-narrow.txt"])(
    "walks the gate's Yes and No on %s, with the command in the question and Esc as Cancel",
    (name) => {
      const model = prompt(load(name));
      expect(model.question).toBe(question);
      expect(model.family).toBe("select");
      expect(model.options).toEqual([
        { label: "Yes", keys: ["Enter"], keyLabel: "→" },
        { label: "No", keys: ["Down", "Enter"], keyLabel: "" },
        { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
      ]);
      expect(model.feedback).toBeUndefined();
    },
  );

  it.each([
    ["pi--v0871-permission-gate.txt", "pi--v0871-permission-gate-moved.txt"],
    ["pi--v0871-permission-gate-narrow.txt", "pi--v0871-permission-gate-narrow-moved.txt"],
  ])("walks from the pointer a real key moved: %s and %s are one dialog", (yes, no) => {
    const moved = prompt(load(no));
    expect(moved.question).toBe(question);
    expect(moved.options.map((o) => o.keys)).toEqual([["Up", "Enter"], ["Enter"], ["Escape"]]);
    const before = prompt(load(yes));
    expect(moved.signature).not.toBe(before.signature);
    expect(moved.coreSignature).toBe(before.coreSignature);
  });

  it("binds the card to the selector's own rows, top rule to bottom rule", () => {
    const lines = load("pi--v0871-permission-gate.txt");
    const block = piAdapter.buildBlocks(lines).find((b) => b.kind === "prompt-select");
    expect(block?.kind).toBe("prompt-select");
    if (block?.kind !== "prompt-select") return;
    expect(lineText(block.lines[0]!).trimEnd()).toMatch(/^─{120}$/);
    expect(block.prompt.signature.split("\n").at(-1)).toMatch(/^─{120}$/);
    expect(block.prompt.signature).not.toContain("~/project");
  });

  it("reads as an ask on the Surface, its options in order", () => {
    for (const name of ["pi--v0871-permission-gate.txt", "pi--v0871-permission-gate-narrow-moved.txt"]) {
      const read = readScreen(load(name), "pi", idleFor("pi"));
      expect(modalWord(read.surface.modal), name).toBe("ask");
      const ask = askOf(read.surface.modal)!;
      expect(ask.kind).toBe("question");
      expect(ask.options.map((o) => o.label)).toEqual(["Yes", "No", "Cancel"]);
    }
  });

  it("reads a command of several rows, as pi draws a title with line breaks", () => {
    const twoRows = editRows(gate, "   chmod 777 gate-probe.txt", (rows, at) => {
      rows.splice(at + 1, 0, " \x1b[0m\x1b[1m\x1b[38;2;138;190;183mls -l gate-probe.txt\x1b[0m\r");
    });
    expect(prompt(linesOf(twoRows)).question).toBe("⚠️ Dangerous command: chmod 777 gate-probe.txt ls -l gate-probe.txt Allow?");
  });

  it.each([
    // The quoted row straight over the blank row above the list, no title row between: an unpointed
    // option cut off by a blank row has the same rows, so it declines.
    ["no title row between the quoted row and the list", editRows(gate, " Allow?", (rows, at) => rows.splice(at, 2))],
    ["a blank row inside the list", editRows(raw("pi--v0871-permission-gate-moved.txt"), "   Yes", (rows, at) => rows.splice(at + 1, 0, "\r"))],
    ["no blank row between the quoted row's block and the list", editRows(gate, " → Yes", (rows, at) => rows.splice(at - 1, 1))],
    ["two pointers", editRows(gate, "   No", (rows, at) => (rows[at] = rows[at]!.replace("   ", " → ")))],
  ])("declines %s", (_name, text) => {
    expect(text).not.toBe(gate);
    expect(detectPiQuestion(linesOf(text))).toBeNull();
  });

  it("declines gentle-pi's list when a label wrapped back to column 1 stands right over the pointer", () => {
    // The wrap reads as a title row, and the rows above it are options, not a quoted block: there is no
    // blank row between the header and the list, so nothing indented may stand in the header. Green
    // loses its description here: a row at column 1 under a description row is that description
    // wrapped, and lifts (issue 746, "an unnumbered option whose description wraps").
    const gentle = raw("pi--v130-gentle-choice.txt");
    const pointed = (label: string) => ` \x1b[0m\x1b[38;2;157;157;157m→ ${label}\x1b[0m`;
    const onBlue = replaceLast(replaceLast(gentle, pointed("Red"), "   Red"), "   Blue", `${pointed("Blue")}`);
    const bare = onBlue
      .split("\r\n")
      .filter((row) => !row.includes("Calm and natural"))
      .join("\r\n");
    const wrapped = replaceLast(bare, pointed("Blue"), ` continued\n${pointed("Blue")}`);
    expect(bare).not.toBe(onBlue);
    expect(prompt(linesOf(onBlue)).options.map((o) => o.label)).toEqual(["Red", "Green", "Blue", "Cancel"]);
    expect(detectPiQuestion(linesOf(wrapped))).toBeNull();
  });
});

describe("a frameless dialog read by its footer, the last row of the screen", () => {
  const NAME = "pi--v130-gentle-review-consent.txt";
  const consent = raw(NAME);
  const FOOTER = "↑↓ choose · Enter confirm · Esc cancel · D details";
  /** The pointer moved to option 2: the pointed row is painted, the others are plain. */
  const onSecond = replaceLast(
    replaceLast(consent, "\x1b[0m\x1b[38;2;157;157;157m→ 1. Review this change\x1b[0m", "  1. Review this change"),
    "  2. Skip this time",
    "\x1b[0m\x1b[38;2;157;157;157m→ 2. Skip this time\x1b[0m",
  );

  it("lifts the three options with the pointer, the walk's keys and the Escape row", () => {
    const lines = load(NAME);
    expect(lineText(lines.at(-1)!).trimEnd()).toBe(FOOTER);
    const model = prompt(lines);
    expect(model.family).toBe("select");
    expect(model.question).toBe(
      "Review consent Gentle AI can review this change before you call it done. Review can help detect regressions in these changes.",
    );
    expect(model.options).toEqual([
      { label: "Review this change", keys: ["Enter"], keyLabel: "→" },
      { label: "Skip this time", keys: ["Down", "Enter"], keyLabel: "" },
      { label: "Review and allow this session", keys: ["Down", "Down", "Enter"], keyLabel: "" },
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ]);
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
  });

  it("is a prompt-select card whose region starts at the title, the transcript kept above", () => {
    const blocks = piAdapter.buildBlocks(load(NAME));
    expect(blocks.map((b) => b.kind)).toEqual(["raw", "prompt-select"]);
    const card = blocks[1]!;
    if (card.kind !== "prompt-select") throw new Error("not a prompt-select");
    expect(lineText(card.lines[0]!).trimEnd()).toBe("Review consent");
    expect(lineText(card.lines.at(-1)!).trimEnd()).toBe(FOOTER);
  });

  it("points at option 2 when the pointer is there, and walks from it", () => {
    const model = prompt(linesOf(onSecond));
    expect(model.options.map((o) => [o.label, o.keys, o.keyLabel])).toEqual([
      ["Review this change", ["Up", "Enter"], ""],
      ["Skip this time", ["Enter"], "→"],
      ["Review and allow this session", ["Down", "Enter"], ""],
      ["Cancel", ["Escape"], "Esc"],
    ]);
  });

  it("reads the real capture with the pointer on option 2 as option 2, plans [Up, Enter] [Enter] [Down, Enter]", () => {
    const model = prompt(load("pi--v130-gentle-review-consent-moved.txt"));
    expect(model.options.map((o) => [o.label, o.keys, o.keyLabel])).toEqual([
      ["Review this change", ["Up", "Enter"], ""],
      ["Skip this time", ["Enter"], "→"],
      ["Review and allow this session", ["Down", "Enter"], ""],
      ["Cancel", ["Escape"], "Esc"],
    ]);
  });

  it("changes the core signature only by the pointer", () => {
    const a = prompt(load(NAME));
    const b = prompt(linesOf(onSecond));
    expect(a.signature).not.toBe(b.signature);
    expect(a.coreSignature).toBe(b.coreSignature);
  });

  it("names nothing by title or label: the same shape with other words lifts alike", () => {
    const reworded = replaceLast(
      replaceLast(replaceLast(consent, "Review consent", "Deploy gate"), "Skip this time", "Not now"),
      "Gentle AI can review", "Some tool can review",
    );
    expect(prompt(linesOf(reworded)).options.map((o) => o.label)).toEqual([
      "Review this change", "Not now", "Review and allow this session", "Cancel",
    ]);
  });

  it("lifts without the effect paragraph too", () => {
    const rows = consent.split("\r\n");
    const effect = rows.findIndex((r) => r.includes("Effect:"));
    const bare = [...rows.slice(0, effect - 1), ...rows.slice(effect + 1)].join("\r\n");
    expect(prompt(linesOf(bare)).options).toHaveLength(4);
  });

  it.each([
    ["a footer missing Enter confirm", replaceLast(consent, " · Enter confirm", "")],
    ["Enter named as next", replaceLast(consent, "Enter confirm", "Enter next")],
    ["arrows named as scroll", replaceLast(consent, "choose", "scroll")],
    ["a plain (unpainted) footer", replaceLast(consent, "\x1b[0m\x1b[38;2;127;127;127m↑↓", "↑↓")],
    ["a plain title row", replaceLast(consent, "\x1b[0m\x1b[1m\x1b[38;2;157;157;157mReview consent\x1b[0m", "Review consent")],
    ["a second pointer", replaceLast(consent, "  2. Skip", "→ 2. Skip")],
    ["no pointer", replaceLast(consent, "→ 1. Review", "  1. Review")],
    ["noncontiguous numbers", replaceLast(consent, "  3. Review and", "  5. Review and")],
    ["a row after the footer", `${consent}\r\n$ `],
    ["a row of prose between options and footer", replaceLast(consent, "\r\n\r\n\x1b[0m\x1b[38;2;127;127;127m↑↓", "\r\nmore prose here\r\n\r\n\x1b[0m\x1b[38;2;127;127;127m↑↓")],
  ])("stays raw: %s", (_name, text) => {
    expect(detectPiQuestion(linesOf(text))).toBeNull();
    expect(piAdapter.buildBlocks(linesOf(text)).every((b) => b.kind === "raw")).toBe(true);
  });

  it("keeps the Escape card when only the Enter hint is missing, and never types", () => {
    const lines = linesOf(replaceLast(consent, " · Enter confirm", ""));
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
  });

  it("stays raw when the same rows are quoted in agent prose above pi's real editor", () => {
    const dialog = consent.slice(consent.lastIndexOf("Review consent") - 20);
    const editor = load("pi--v110-idle.txt");
    const quoted = [...linesOf(dialog), ...editor];
    expect(detectPiQuestion(quoted)).toBeNull();
    expect(piAdapter.buildBlocks(quoted).every((b) => b.kind === "raw")).toBe(true);
    expect(piAdapter.composerReady?.(quoted)).toBe(true);
  });

  it("stays raw when the same rows are quoted with a plain footer at the end of the screen", () => {
    const plainFooter = replaceLast(consent, "\x1b[0m\x1b[38;2;127;127;127m↑↓", "↑↓");
    expect(detectPiQuestion(linesOf(plainFooter))).toBeNull();
    expect(piModalOnScreen(linesOf(plainFooter))).toBe(false);
  });
});

describe("plan (b): the digit the footer names", () => {
  const single = raw("pi--omo-v5130-single-described.txt");

  it("offers the printed digit alone on OmO's one-question dialog", () => {
    const model = prompt(linesOf(single));
    expect(model.question).toBe("Pick a color for the Collie sandbox probe?");
    expect(model.options).toEqual([
      { label: "Red (Recommended)", description: "Warm color.", keys: ["1"] },
      { label: "Green", description: "Cool color.", keys: ["2"] },
      { label: "Blue", description: "Deep color.", keys: ["3"] },
      { label: "Cancel", keyLabel: "Esc", keys: ["Escape"] },
    ]);
    expect(model.feedback).toEqual({ key: "", focused: false, text: "", purpose: "free-text" });
  });

  it("keeps the digits when the desk pointer moves, and still tells the two screens apart", () => {
    const first = prompt(linesOf(single));
    const moved = prompt(load("pi--omo-v5130-single-described-moved.txt"));
    expect(moved.options).toEqual(first.options);
    expect(promptsEqual(first, moved)).toBe(false);
    expect(promptsSameIdentity(first, moved)).toBe(true);
  });

  it.each([
    ["several question chips", replaceLast(single, "Submit\x1b", "Size    Submit\x1b")],
    ["a counter of two questions", replaceLast(single, "(0/1 answered)", "(0/2 answered)")],
    ["an answered question", replaceLast(single, "(0/1 answered)", "(1/1 answered)")],
  ])("declines the digit on %s", (_name, text) => {
    expect(detectPiQuestion(linesOf(text))).toBeNull();
  });

  it("walks instead when the same footer names Enter as select: plan (a) wins over the digits", () => {
    const model = prompt(linesOf(replaceLast(single, " next\x1b", " select\x1b")));
    expect(model.options.map((o) => o.keys)).toEqual([["Enter"], ["Down", "Enter"], ["Down", "Down", "Enter"], ["Escape"]]);
  });

  it("does not care what the dialog is called: the reader names no extension", () => {
    for (const text of [replaceLast(single, "Ask user", "Model picker"), replaceLast(single, "Warm color.", "Warm.")]) {
      expect(detectPiQuestion(linesOf(text))?.kind).toBe("prompt-select");
    }
  });
});

describe("the shape declines anything unexpected", () => {
  const omo = raw("pi--omo-v5130-single-described.txt");
  const stock = raw("pi--v0871-question-single.txt");

  it.each([
    ["noncontiguous numbers", replaceLast(omo, "2. \x1b", "4. \x1b")],
    ["a tenth option", replaceLast(omo, "3. \x1b", "10. \x1b")],
    ["a missing free-text row", replaceLast(omo, "Type your own answer...", "Unknown action")],
    ["a missing pointer", replaceLast(omo, "→ \x1b", "  \x1b")],
    ["an unknown footer key", replaceLast(omo, "mspace\x1b", "mf5\x1b")],
    ["a stock gap in the numbers", replaceLast(stock, "3. Blue", "5. Blue")],
    ["a second pointer", replaceLast(stock, "  \x1b[0m\x1b[38;2;212;212;212m2. Green", "\x1b[0m\x1b[38;2;138;190;183m> 2. Green")],
    ["a footer without Esc", replaceLast(stock, " • Esc to cancel", "")],
    ["a footer without Enter", replaceLast(stock, "Enter to select • ", "")],
    ["Enter named as next", replaceLast(stock, "Enter to select", "Enter next")],
    ["Up/Down named as scroll", replaceLast(stock, "navigate", "scroll")],
    ["a free-text row before the last option", replaceLast(replaceLast(stock, "3. Blue", "3. Type something."), "4. Type something.", "4. Blue")],
  ])("declines %s", (_name, text) => {
    expect(detectPiQuestion(linesOf(text))).toBeNull();
  });

  it("does not lift a dialog once plain output follows its status rows", () => {
    // One plain row under the styled ones is pi's extension-status line (composer.ts, paintedStatus),
    // so output is two plain rows, or a plain row straight under the rule.
    const plain = (text: string): StyledLine => ({ segments: [{ text, style: {}, muted: false }] });
    for (const name of ["pi--omo-v5130-single-described.txt", "pi--v0871-question-single.txt"]) {
      expect(detectPiQuestion([...load(name), plain("Agent resumed"), plain("done")])).toBeNull();
    }
  });

  it("declines a multi-select by its checkboxes, or by a footer that toggles with Space", () => {
    expect(detectPiQuestion(load("pi--v110-multi.txt"))).toBeNull();
    expect(detectPiQuestion(load("pi--omo-v5130-multi.txt"))).toBeNull();
    const toggles = replaceLast(omo, "space\x1b[0m\x1b[38;2;157;165;169m select", "space\x1b[0m\x1b[38;2;157;165;169m toggle");
    expect(toggles).not.toBe(omo);
    expect(detectPiQuestion(linesOf(toggles))).toBeNull();
  });

  it("leaves a pointer on the free-text row raw", () => {
    expect(detectPiQuestion(load("pi--v0871-question-other-focused.txt"))).toBeNull();
    expect(detectPiQuestion(load("pi--omo-v5130-single-other-focused.txt"))).toBeNull();
  });
});

describe("the Submit page", () => {
  it("lifts a complete Submit page as a wizard review that sends Enter or Escape", () => {
    const question = detectPiQuestion(load("pi--v0871-questionnaire-submit-ready.txt"));
    expect(question?.kind).toBe("wizard");
    if (question?.kind !== "wizard" || question.model.phase !== "review") throw new Error("no review lifted");
    expect(question.model).toMatchObject({
      phase: "review",
      steps: [{ label: "Color", answered: true }, { label: "Size", answered: true }],
      answers: [{ question: "Color", answer: "Green" }, { question: "Size", answer: "Small" }],
      incomplete: false,
      submitKeys: ["Enter"],
      cancelKeys: ["Escape"],
    });
    expect(question.model.cancelLabel).toBeUndefined();
  });

  it("reads the PR 397 review rows (`1. Auth      OAuth 2.0 / OIDC`)", () => {
    const question = detectPiQuestion(load("pi--v110-review-complete.txt"));
    if (question?.kind !== "wizard" || question.model.phase !== "review") throw new Error("no review lifted");
    expect(question.model.answers.map((a) => a.answer)).toEqual([
      "OAuth 2.0 / OIDC", "Audit logs", "Cloudflare Workers",
    ]);
  });

  it("keeps an incomplete Submit page raw", () => {
    for (const name of ["pi--v0871-questionnaire-submit-incomplete.txt", "pi--v110-review-incomplete.txt"]) {
      expect(detectPiQuestion(load(name))).toBeNull();
    }
  });
});

describe("signatures", () => {
  it("binds the dialog's own rows, rule to rule, and leaves the status rows below it unbound", () => {
    const lines = load("pi--omo-v5130-single-described.txt");
    const question = detectPiQuestion(lines);
    expect(question?.startLine).toBe(0);
    expect(question?.model.signature).toBe(lines.slice(0, 16).map((line) => lineText(line).trimEnd()).join("\n"));
    expect(readPiFrame(lines)).toMatchObject({ top: 0, bottom: 15 });
  });

  it("blanks the pointer in coreSignature and keeps it in signature", () => {
    for (const [a, b] of [
      ["pi--v0871-question-single.txt", "pi--v0871-question-single-moved.txt"],
      ["pi--v110-questionnaire-tabs.txt", "pi--v110-questionnaire-tabs-moved.txt"],
      ["pi--v110-single-desc.txt", "pi--v110-single-moved.txt"],
    ] as const) {
      const first = prompt(load(a));
      const moved = prompt(load(b));
      expect(first.coreSignature, a).toBe(moved.coreSignature);
      expect(first.signature, a).not.toBe(moved.signature);
    }
  });

  it("blanks OmO's countdown in coreSignature only", () => {
    const single = raw("pi--omo-v5130-single-described.txt");
    const model = prompt(linesOf(single));
    const later = prompt(linesOf(replaceLast(single, "30m", "29m")));
    expect(later.coreSignature).toBe(model.coreSignature);
    expect(later.signature).not.toBe(model.signature);
    expect(promptsEqual(model, later)).toBe(false);
  });

  it("moves both signatures when the question or an option changes", () => {
    const stock = raw("pi--v0871-question-single.txt");
    const model = prompt(linesOf(stock));
    for (const changed of [replaceLast(stock, "Pick a color", "Choose a color"), replaceLast(stock, "Calm and natural.", "Calm.")]) {
      const fresh = prompt(linesOf(changed));
      expect(fresh.coreSignature).not.toBe(model.coreSignature);
      expect(promptsSameIdentity(model, fresh)).toBe(false);
    }
  });
});

describe("piModalOnScreen", () => {
  it("is false on every editor, idle, typed into, running or with the palette open", () => {
    for (const name of [
      "pi--v0871-idle.txt", "pi--v0871-draft.txt", "pi--v110-stock-idle.txt", "pi--v110-working.txt",
      "pi--v110-slash-palette.txt", "pi--omo-v5130-idle.txt", "pi--v0871-question-answered.txt",
    ]) {
      expect(piModalOnScreen(load(name)), name).toBe(false);
    }
  });

  it("is true on an inline answer editor, which says Esc goes back", () => {
    const lines = load("pi--v0871-question-answer-editor.txt");
    expect(readPiFrame(lines)?.footer.escapeVerb).toBe("go back");
    expect(piModalOnScreen(lines)).toBe(true);
  });

  it("is true on pi's own /model picker", () => {
    expect(piModalOnScreen(load("pi--v110-core-selector.txt"))).toBe(true);
  });

  // Issue 416: a picker is a dialog by its key-hint row, whatever it is called.
  it.each([
    "pi--omo-v5130-picker-model.txt",
    "pi--omo-v5130-picker-tree.txt",
    "pi--omo-v5130-picker-resume.txt",
    "pi--v110-stock-picker-resume.txt",
    "pi--v110-stock-picker-tree.txt",
  ])("is true on the picker %s, and the editor is not ready under it", (name) => {
    const lines = load(name);
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
    expect(piAdapter.extractInputDraft(lines)).toBeNull();
  });

  it("names no picker: a renamed title, or none, changes nothing", () => {
    const resume = raw("pi--omo-v5130-picker-resume.txt");
    expect(piModalOnScreen(linesOf(replaceLast(resume, "Resume Session", "Choose a thing")))).toBe(true);
    const tree = raw("pi--omo-v5130-picker-tree.txt");
    expect(piModalOnScreen(linesOf(replaceLast(tree, "Session Tree", "            ")))).toBe(true);
  });

  it("reads OmO's single-space hint row with a named key as an action: `ctrl+d delete`", () => {
    const model = raw("pi--omo-v5130-picker-model.txt");
    const deleting = replaceLast(model, "ctrl+f\x1b[0m\x1b[38;2;160;160;160m favorite", "ctrl+d\x1b[0m\x1b[38;2;160;160;160m delete");
    expect(deleting).not.toBe(model);
    expect(keyHintPairs("enter select ctrl+s select as default ctrl+d delete")).toBe(3);
    expect(piModalOnScreen(linesOf(deleting))).toBe(true);
  });

  it("is false once the hint row is gone, or reads as prose", () => {
    const resume = raw("pi--omo-v5130-picker-resume.txt");
    // `with s sort · with n named …`: no key starts a pair, and `tab scope` alone is one pair.
    const noHints = resume.replaceAll("ctrl+", "with ");
    expect(noHints).not.toBe(resume);
    expect(piModalOnScreen(linesOf(noHints))).toBe(false);
  });

  it("is false on OmO's question banner: it waits over a ready editor", () => {
    const lines = load("pi--omo-v5130-question-banner.txt");
    expect(piModalOnScreen(lines)).toBe(false);
    expect(piAdapter.composerReady?.(lines)).toBe(true);
  });
});

// OmO's banner gets one cue in Chat (session-stream.tsx), never a card: a send answers it.
describe("OmO's question banner", () => {
  const banner = raw("pi--omo-v5130-question-banner.txt");

  it("reads as a question pending over a ready editor, and lifts nothing", () => {
    const lines = linesOf(banner);
    expect(piQuestionBanner(lines)).toBe(true);
    expect(piAdapter.questionPending?.(lines)).toBe(true);
    expect(piAdapter.buildBlocks(lines).every((block) => block.kind === "raw")).toBe(true);
    expect(buildBlocks(lines, { agent: "pi" }).map((block) => block.kind)).toEqual(["raw"]);
  });

  it("is the only screen in the corpus that reads so", () => {
    expect(PI_FIXTURES.filter((name) => piAdapter.questionPending?.(load(name)))).toEqual(["pi--omo-v5130-question-banner.txt"]);
  });

  it("needs the painted `?` and the banner standing on the editor", () => {
    // The same words typed as plain text: not OmO's banner.
    const plain = banner.replace("\x1b[1m\x1b[38;2;228;101;225m?\x1b[0m", "?");
    expect(plain).not.toBe(banner);
    expect(piQuestionBanner(linesOf(plain))).toBe(false);
    // A blank row between the banner and the editor: the banner does not stand on it.
    const apart = banner.replace("or just type your reply", "or just type your reply\x1b[0m\n");
    expect(apart).not.toBe(banner);
    expect(piQuestionBanner(linesOf(apart))).toBe(false);
    // An editor with no banner over it.
    expect(piQuestionBanner(load("pi--omo-v5130-plain-idle.txt"))).toBe(false);
  });
});

// OmO's fullscreen mode draws a dialog from the top down, so on a short pane its bottom rule and the
// status rows are off the screen (ASK_NOTES.md, "A dialog taller than the pane"). The
// fixtures are real captures cut where a short pane cuts them (fixtures README, derived).
describe("a dialog taller than the pane", () => {
  const cut = (name: string, rows: number) => load(name).slice(0, rows);
  const kinds = (lines: StyledLine[]) => buildBlocks(lines, { agent: "pi" }).map((block) => block.kind);

  it("lifts a question beside the panel whose footer is still on the screen, bound to the frame's columns", () => {
    const lines = load("pi--omo-v5130-panel-question-cut.txt");
    expect(lines.some((line) => /^─{8,}$/.test(lineText(line).trimEnd()))).toBe(false);
    const card = buildBlocks(lines, { agent: "pi" }).find((block) => block.kind === "prompt-select");
    if (card?.kind !== "prompt-select") throw new Error("no card");
    expect(card.prompt.question).toBe("Pick a color?");
    expect(card.prompt.options.map((o) => [o.label, o.keys])).toEqual([["Red", ["1"]], ["Green", ["2"]], ["Cancel", ["Escape"]]]);
    expect(card.prompt.bindColumns).toEqual({ start: 0, end: 91 });
    // The region runs from the top rule to the footer, the screen's last row, and carries no panel.
    const region = card.prompt.signature.split("\n");
    expect(region[0]).toMatch(/^─{91}$/);
    expect(region.at(-1)).toMatch(/esc cancel$/);
    expect(card.prompt.signature).not.toMatch(/MEMORY|CONTEXT|TOOLS|facts/);
    // The same question cut on the full screen binds the same buttons.
    const whole = buildBlocks(load("pi--omo-v5130-panel-question.txt"), { agent: "pi" }).find((block) => block.kind === "prompt-select");
    expect(whole?.kind === "prompt-select" ? whole.prompt.options : []).toEqual(card.prompt.options);
  });

  it.each(["pi--omo-v5130-panel-question-cut-footer.txt", "pi--omo-v5130-panel-picker-tree-cut.txt"])(
    "%s: with no footer to take keys from, the Escape card",
    (name) => {
      const lines = load(name);
      expect(piModalOnScreen(piView(lines).lines)).toBe(true);
      expect(piAdapter.composerReady?.(lines)).toBe(false);
      expect(kinds(lines)).toEqual(["unread-dialog"]);
    },
  );

  it("reads the same cut without the panel, unbound", () => {
    // pi--omo-v5130-plain-question.txt: rule, blank, title, strip, question, options, trailer, footer
    // (row 9), blank, bottom rule, status rows.
    const lines = cut("pi--omo-v5130-plain-question.txt", 10);
    expect(piView(lines).cropped).toBe(false);
    const question = detectPiQuestion(lines);
    if (question?.kind !== "prompt-select") throw new Error("no card");
    expect(question.model.options.map((o) => o.keys)).toEqual([["1"], ["2"], ["Escape"]]);
    expect(question.model.bindColumns).toBeUndefined();
    // Cut above the options, the title alone proves nothing.
    expect(piModalOnScreen(cut("pi--omo-v5130-plain-question.txt", 5))).toBe(false);
    // Cut just under the first option, it is a modal with no keys.
    const first = cut("pi--omo-v5130-plain-question.txt", 6);
    expect(piModalOnScreen(first)).toBe(true);
    expect(detectPiQuestion(first)).toBeNull();
  });

  it("claims no modal on an editor cut below its top rule, a plain title, a shell prompt or a short rule", () => {
    const idle = load("pi--omo-v5130-plain-idle.txt");
    const promptRow = idle.findIndex((line) => lineText(line).startsWith("❯"));
    expect(promptRow).toBeGreaterThan(0);
    expect(piModalOnScreen(idle.slice(0, promptRow + 1))).toBe(false);
    const question = cut("pi--omo-v5130-plain-question.txt", 10);
    const plainTitle = question.map((line, i) => (i === 2 ? { segments: [{ text: lineText(line), style: {}, muted: false }] } : line));
    expect(piModalOnScreen(plainTitle)).toBe(false);
    expect(piModalOnScreen([...question, { segments: [{ text: "$ ", style: {}, muted: false }] }])).toBe(false);
    const rule = (n: number): StyledLine => ({ segments: [{ text: "─".repeat(n), style: {}, fg: "#888888", muted: false }] });
    const heading: StyledLine = { segments: [{ text: " Notes", style: {}, fg: "#ff00ff", muted: false }] };
    const plain = (text: string): StyledLine => ({ segments: [{ text, style: {}, muted: false }] });
    const body = [plain(""), plain(" > 1. a row of a table that runs wider than the rule above it"), plain("   2. two"), plain("   3. three")];
    expect(piModalOnScreen([rule(20), heading, ...body])).toBe(false);
    expect(piModalOnScreen([rule(80), heading, ...body])).toBe(true);
  });

  // The limit, stated: a dialog quoted in prose and cut at the screen's last row, with no editor and
  // no status rows under it, is pi's own open frame as far as the screen can tell. While pi runs its
  // editor is at the tail; after it exits the shell prompt is (the test above).
  it("states the limit: a quoted dialog cut inside its frame reads as an open frame", () => {
    const quoted = load("pi--prose-quoted-dialog-then-shell.txt");
    const footer = quoted.findLastIndex((line) => lineText(line).includes("Esc to cancel"));
    expect(detectPiQuestion(quoted.slice(0, footer + 1))?.kind).toBe("prompt-select");
  });
});

// pi 1.2.0's /settings and /scoped-models draw a search input row (`> ` and the cursor cell) that read
// as a ready editor. Their hint rows are not all key/action pairs, so listDialogHint names them.
describe("pi 1.2.0 list dialogs (found capturing #442)", () => {
  it.each([
    ["pi--v120-settings-padded2.txt", "Type to search · Enter/Space to change · Esc to cancel"],
    ["pi--v120-scoped-models-padded2.txt", "Enter toggle · Ctrl+A all"],
  ])("%s: a modal is on screen, and its hint row is not a pair row", (name, hint) => {
    const lines = load(name);
    expect(lines.some((l) => lineText(l).includes(hint))).toBe(true);
    expect(keyHintPairs(lineText(lines.find((l) => lineText(l).includes(hint))!).trim())).toBeLessThan(2);
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
    expect(piAdapter.extractInputDraft(lines)).toBeNull();
  });

  it("matches the stable fragment: a longer or shorter row still holds the send", () => {
    const settings = raw("pi--v120-settings-padded2.txt");
    expect(piModalOnScreen(linesOf(replaceLast(settings, " · Esc to cancel", "")))).toBe(true);
    const scoped = raw("pi--v120-scoped-models-padded2.txt");
    expect(piModalOnScreen(linesOf(replaceLast(scoped, " · all enabled", "")))).toBe(true);
    expect(piModalOnScreen(linesOf(replaceLast(scoped, " · Ctrl+X clear", "")))).toBe(true);
  });

  it("is false once the fragment is gone: the search row alone is an editor", () => {
    const settings = raw("pi--v120-settings-padded2.txt");
    expect(piModalOnScreen(linesOf(replaceLast(settings, "Type to search", "Type to look")))).toBe(false);
    const scoped = raw("pi--v120-scoped-models-padded2.txt");
    expect(piModalOnScreen(linesOf(replaceLast(scoped, "Enter toggle", "Enter flip")))).toBe(false);
  });

  it("is false when the hint words are a draft: typed text is never painted", () => {
    const stock = raw("pi--v120-draft-padded.txt");
    for (const text of ["Type to search · Enter/Space to change · Esc to cancel", "Enter toggle · Ctrl+A all · Ctrl+S save"]) {
      const lines = linesOf(replaceLast(stock, "hello from the probe", text));
      expect(piModalOnScreen(lines)).toBe(false);
      expect(piAdapter.composerReady?.(lines)).toBe(true);
    }
  });
});

// The hint words typed into the editor are the operator's draft, not a picker: the shape matches,
// the position does not. An OmO `❯` frame is the editor whatever its rows say, and a stock editor's
// rows are typed text, which pi never paints.
describe("a draft that reads like key hints", () => {
  const hints = "enter select ctrl+s select as default ctrl+f favorite";
  const omo = raw("pi--omo-v5130-plain-draft.txt");
  const stock = raw("pi--v110-stock-draft.txt");

  it.each([
    ["OmO, one row", replaceLast(omo, "hello collie draft", hints)],
    ["OmO, painted", replaceLast(omo, "hello collie draft", `\x1b[38;2;130;130;130m${hints}\x1b[0m`)],
    ["OmO, a second row", replaceLast(omo, "hello collie draft", `see\n  ${hints}`)],
    ["stock, one row", replaceLast(stock, "collie stock pi draft probe", hints)],
    ["stock, the stock footer's words", replaceLast(stock, "collie stock pi draft probe", "Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel")],
    ["stock, under a first row", replaceLast(stock, "collie stock pi draft probe", `see this:\r\n${hints}`)],
  ])("%s: no modal, and the draft reads back", (_name, text) => {
    const lines = linesOf(text);
    expect(keyHintPairs(hints)).toBe(3);
    expect(piModalOnScreen(lines)).toBe(false);
    expect(piAdapter.composerReady?.(lines)).toBe(true);
    expect(piAdapter.extractInputDraft(lines)).toMatch(/ctrl\+s/i);
  });
});

// Agent prose can quote a whole dialog: a real dialog's own rows (pi--prose-*, built from the real
// captures, see the fixtures README) in the reply, in a tool result, or left at the tail after pi exited.
describe("a quoted dialog is not a dialog", () => {
  it.each([
    "pi--prose-quoted-dialog-above-editor.txt",
    "pi--prose-quoted-omo-dialog-above-editor.txt",
    "pi--prose-quoted-dialog-in-tool-result.txt",
  ])("%s: the real editor below wins, nothing lifts and no modal is claimed", (name) => {
    const lines = load(name);
    expect(detectPiQuestion(lines)).toBeNull();
    expect(readPiFrame(lines)).toBeNull();
    expect(piModalOnScreen(lines)).toBe(false);
  });

  /** The quoted block alone at the tail, nothing under its bottom rule: the shell fixture without its
   *  prompt. Not a fixture of its own, because agy's generic menu claims that screen (a foreign claim
   *  the agy suite would fail on); the pi reader is what this file pins. */
  const atTail = () => {
    const lines = load("pi--prose-quoted-dialog-then-shell.txt");
    const bottom = lines.findLastIndex((line) => /^─{8,}$/.test(lineText(line).trimEnd()));
    return lines.slice(0, bottom + 1);
  };

  it("with no editor below, the tail rules refuse the quoted block once a shell prompt follows it", () => {
    const lines = load("pi--prose-quoted-dialog-then-shell.txt");
    expect(detectPiQuestion(lines)).toBeNull();
    expect(piModalOnScreen(lines)).toBe(false);
    expect(lineText(atTail().at(-1)!)).toMatch(/^─{8,}/);
  });

  // Without an editor below, the quoted rows lift only when EVERY tail rule holds: nothing under the
  // bottom rule, or one to four non-rule rows and nothing else, every one styled but the last, which
  // may be plain when a styled row stands above it (pi's extension-status line); two full rules of one
  // length and colour; a styled footer row of known key hints that names Esc, at most one blank row
  // above the bottom rule; and the option shape. That is pi's own screen, so a quoted block at the very
  // tail, or with a styled row under it, is the one case the screen cannot tell apart. A walked tap there still sends no Enter: the pointer
  // never moves, the poll times out (lib/prompt-action.ts).
  it("states the limit: a quoted block at the tail lifts only when every tail rule holds", () => {
    const quoted = atTail();
    const styled = (t: string): StyledLine => ({ segments: [{ text: t, style: {}, muted: true }] });
    const plain: StyledLine = { segments: [{ text: "$ ", style: {}, muted: false }] };
    // Nothing under the bottom rule is pi's own screen too since issue 455: Gentle Shell replaces pi's
    // footer, so a live dialog ends at its bottom rule, byte for byte the quoted block cut here.
    expect(detectPiQuestion(quoted)?.kind).toBe("prompt-select");
    expect(detectPiQuestion([...quoted, plain])).toBeNull();
    expect(detectPiQuestion([...quoted, plain, styled("a")])).toBeNull();
    expect(detectPiQuestion([...quoted, styled("a"), plain, plain])).toBeNull();
    expect(detectPiQuestion([...quoted, ...["a", "b", "c", "d", "e"].map(styled)])).toBeNull();
    expect(detectPiQuestion([...quoted, styled("─".repeat(20))])).toBeNull();
    expect(detectPiQuestion([...quoted, styled("/tmp/project")])?.kind).toBe("prompt-select");
    expect(detectPiQuestion([...quoted, styled("/tmp/project"), plain])?.kind).toBe("prompt-select");
  });

  it("does not take key hints typed into a draft for a footer", () => {
    const draft = raw("pi--v0871-draft.txt");
    const typed = replaceLast(draft, "collie stock pi draft probe", "see this:\r\n ↑↓ navigate • Enter to select • Esc to cancel");
    const lines = linesOf(typed);
    expect(piModalOnScreen(lines)).toBe(false);
    expect(detectPiQuestion(lines)).toBeNull();
  });
});

// Transcript text near the bottom of the pane, above a real frame: agent output can print anything,
// and none of it may change what the frame at the tail is.
describe("transcript text above a real frame", () => {
  const row = (value: string): StyledLine => ({ segments: parseAnsi(value) });
  const text = (line: StyledLine) => lineText(line).trimEnd();
  /** The row index of the frame's top rule. */
  function frameTop(lines: StyledLine[]): number {
    const tail = tailRule(lines);
    if (tail === null) throw new Error("no frame at the tail");
    const texts = lines.map(text);
    const top = ruleAbove(texts, tail.bottom, texts[tail.bottom]!.length, 200);
    if (top < 0) throw new Error("no top rule");
    return top;
  }
  const above = (lines: StyledLine[], rows: StyledLine[]) => {
    const top = frameTop(lines);
    return [...lines.slice(0, top), ...rows, ...lines.slice(top)];
  };
  const inlineCode = row("\x1b[38;2;130;130;130mctrl+c copy · esc close\x1b[0m");

  it.each([
    ["pi--v110-stock-idle.txt", null],
    ["pi--v110-stock-draft.txt", "collie stock pi draft probe"],
    ["pi--omo-v5130-plain-idle.txt", null],
    ["pi--omo-v5130-plain-draft.txt", "hello collie draft"],
  ])("a painted line that reads like hints, straight above the editor of %s, is no dialog", (name, draft) => {
    const plain = load(name);
    expect(keyHintPairs(text(inlineCode))).toBe(2);
    for (const rows of [[inlineCode], [inlineCode, row("")], [row(text(plain[frameTop(plain)]!)), inlineCode]]) {
      const lines = above(plain, rows);
      expect(piModalOnScreen(lines)).toBe(false);
      expect(piAdapter.composerReady?.(lines)).toBe(true);
      expect(piAdapter.extractInputDraft(lines)).toBe(draft);
    }
  });

  // A frame printed by the agent higher up (rule, `❯ text`, rule, a painted row, a plain row) looks
  // like OmO's editor. The frame that counts is the one at the tail: here a real question.
  it.each([
    ["pi--omo-v5130-plain-question.txt", "digit"],
    ["pi--v110-single.txt", "walk"],
  ])("a spoofed editor above the question %s leaves the composer not ready", (name, plan) => {
    const dialog = load(name);
    const width = text(dialog[frameTop(dialog)]!).length;
    const rule = row(`\x1b[38;2;112;112;112m${"─".repeat(width)}\x1b[0m`);
    const spoof = [
      rule,
      row("\x1b[38;2;112;112;112m❯\x1b[0m hello from the transcript"),
      rule,
      row("\x1b[38;2;97;133;204m~/project • main\x1b[0m"),
      row("plain badge row"),
      row(""),
    ];
    const lines = [...spoof, ...dialog];
    expect(piAdapter.composerReady?.(lines)).toBe(false);
    expect(piAdapter.extractInputDraft(lines)).toBeNull();
    expect(piAdapter.modalOnScreen?.(lines)).toBe(true);
    expect(actual(lines)).toBe(plan);
  });
});

describe("a pi question whose key hint a narrow pane wrapped", () => {
  const RAW_NARROW = raw("pi--v0871-question-narrow.txt");
  const HINT_NARROW = " \x1b[0m\x1b[38;2;102;102;102m↑↓ navigate • Enter to select • Esc to cancel\x1b[0m";
  const dim = (text: string) => ` \x1b[0m\x1b[38;2;102;102;102m${text}\x1b[0m`;
  const GATE_NARROW = raw("pi--v0871-permission-gate-narrow.txt");

  function questionModel(text: string): PromptModel | null {
    const found = detectPiQuestion(linesOf(text));
    return found?.kind === "prompt-select" ? found.model : null;
  }

  it("reads a two-space footer wrapped between two hints, Escape included", () => {
    expect(RAW_NARROW).toContain(HINT_NARROW);
    const wrapped = RAW_NARROW.replace(
      HINT_NARROW,
      `${dim("↑↓ navigate  enter select")}\n${dim("escape/ctrl+c cancel")}`,
    );
    const model = questionModel(wrapped);
    expect(model?.options.at(-1)).toMatchObject({ label: "Cancel", keys: ["Escape"] });
    expect(model?.options.map((o) => o.label).slice(0, 3)).toEqual(["Red", "Green", "Blue"]);
  });

  it("still reads a footer wrapped inside one hint, as before", () => {
    const wrapped = RAW_NARROW.replace(
      HINT_NARROW,
      `${dim("↑↓ navigate • Enter to")}\n${dim("select • Esc to cancel")}`,
    );
    expect(questionModel(wrapped)?.options.at(-1)).toMatchObject({ label: "Cancel", keys: ["Escape"] });
  });

  it("reads pi's own selector with its hint wrapped below 47 columns, as the permission gate draws it", () => {
    const rows = GATE_NARROW.split(/\r?\n/);
    const hint = rows.findIndex((r) => r.includes("escape/ctrl+c"));
    const cut = rows[hint]!.indexOf("  \x1b[0m\x1b[38;2;102;102;102mescape");
    expect(cut).toBeGreaterThan(0);
    rows.splice(hint, 1, rows[hint]!.slice(0, cut), ` ${rows[hint]!.slice(cut + 2)}`);
    const model = questionModel(rows.join("\n"));
    expect(model?.options.map((o) => [o.label, o.keys])).toEqual([
      ["Yes", ["Enter"]],
      ["No", ["Down", "Enter"]],
      ["Cancel", ["Escape"]],
    ]);
  });
});

// M78 spec 07: herdr-core's `terminal.read` hands Collie the screen with no styling at all, so every
// paint test stands for a text fact there (ask.ts header, "A READ WITH NO STYLING"). Styled reads keep
// every paint test, which the rest of this file pins.
describe("a read with no styling (herdr-core)", () => {
  const plain = (name: string) => linesOf(stripSgr(raw(name)));
  const CORE = "pi--v130-core-question--w120.txt";
  const text = (row: string): StyledLine => ({ segments: [{ text: row, style: {}, muted: false }] });

  it("lifts pi 1.3.0's question through a core bridge with its options, the pointer's walk and Escape", () => {
    const model = prompt(load(CORE));
    expect(model.question).toBe("Which colour should the lab use?");
    expect(model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Red", ["Enter"]],
      ["Green", ["Down", "Enter"]],
      ["Blue", ["Down", "Down", "Enter"]],
      ["Cancel", ["Escape"]],
    ]);
    expect(model.feedback?.purpose).toBe("free-text");
    expect(piAdapter.modalOnScreen?.(load(CORE))).toBe(true);
    expect(piAdapter.composerReady?.(load(CORE))).toBe(false);
  });

  it("gives the same ask hash on two reads of the same screen, and reads as an ask on the Surface", () => {
    const first = liftDialog(piAdapter.buildBlocks(load(CORE)));
    const second = liftDialog(piAdapter.buildBlocks(load(CORE)));
    expect(first?.hash).toBeDefined();
    expect(second?.hash).toBe(first?.hash);
    const read = readScreen(load(CORE), "pi", idleFor("pi"));
    expect(modalWord(read.surface.modal)).toBe("ask");
    expect(askOf(read.surface.modal)?.options.map((o) => o.label)).toEqual(["Red", "Green", "Blue", "Cancel"]);
  });

  it.each([
    "pi--v0871-question-single.txt",
    "pi--v110-question-single-moved.txt",
    "pi--v0871-permission-gate.txt",
    "pi--omo-v5130-single-described.txt",
    "pi--v110-questionnaire-single.txt",
    "pi--v130-gentle-choice.txt",
  ])("%s stripped lifts the styled read's question, options, keys and signatures", (name) => {
    const styled = prompt(load(name));
    const stripped = prompt(plain(name));
    expect(stripped).toEqual(styled);
  });

  it("lifts a tab page of several questions uncaptioned, the current chip being a colour only", () => {
    for (const name of ["pi--v110-questionnaire-tabs.txt", "pi--v110-questionnaire-tabs-second-moved.txt"]) {
      const styled = prompt(load(name));
      const stripped = prompt(plain(name));
      expect(styled.caption, name).toBeDefined();
      expect(stripped.caption, name).toBeUndefined();
      expect({ ...stripped, caption: styled.caption }, name).toEqual(styled);
    }
  });

  it("lifts the Submit page as the styled read's review: a strip with no option row under it", () => {
    for (const name of ["pi--v0871-questionnaire-submit-ready.txt", "pi--v110-questionnaire-submit-ready.txt"]) {
      expect(detectPiQuestion(plain(name)), name).toEqual(detectPiQuestion(load(name)));
    }
    // An incomplete Submit page stays raw stripped as styled.
    expect(detectPiQuestion(plain("pi--v110-questionnaire-submit-incomplete.txt"))).toBeNull();
  });

  it("keeps a quoted dialog raw: above the editor, and above a shell after pi exited", () => {
    for (const name of ["pi--prose-quoted-dialog-above-editor.txt", "pi--prose-quoted-omo-dialog-above-editor.txt", "pi--prose-quoted-dialog-in-tool-result.txt", "pi--prose-quoted-dialog-then-shell.txt"]) {
      expect(detectPiQuestion(plain(name)), name).toBeNull();
      expect(piAdapter.buildBlocks(plain(name)).every((b) => b.kind === "raw"), name).toBe(true);
    }
  });

  it("refuses pi's status rows once a shell prompt or two output rows stand under them", () => {
    const core = load(CORE);
    expect(detectPiQuestion(core)?.kind).toBe("prompt-select");
    for (const shell of ["$ ", "alice@box:~/project$ ", "# ", "❯ "]) {
      expect(detectPiQuestion([...core, text(shell)]), shell).toBeNull();
    }
    expect(detectPiQuestion([...core, text("● Wrote the file"), text("  ⎿  done")])).toBeNull();
    // The limit, stated: one plain row under stock pi's two is an extension's status row, as on a
    // styled read (paintedStatus lets the last row be plain), so one output row there still lifts.
    expect(detectPiQuestion([...core, text("● Wrote the file")])?.kind).toBe("prompt-select");
  });

  it("refuses status rows that are not pi's own: no working directory first, or neither session cost nor context usage", () => {
    const core = load(CORE);
    const bottom = core.findLastIndex((line) => /^─{8,}$/.test(lineText(line).trimEnd()));
    const frame = core.slice(0, bottom + 1);
    expect(detectPiQuestion([...frame, text("/tmp/project"), text("↑10 ↓20 $0.000 0.0%/200k (auto)")])?.kind).toBe("prompt-select");
    expect(detectPiQuestion([...frame, text("↑10 ↓20 $0.000 0.0%/200k (auto)")])).toBeNull();
    expect(detectPiQuestion([...frame, text("/tmp/project"), text("↑10 ↓20 0.0%/200k (auto)")])?.kind).toBe("prompt-select");
    expect(detectPiQuestion([...frame, text("/tmp/project"), text("↑10 ↓20 some words")])).toBeNull();
    // A percentage is not the context usage: it needs the window after the slash.
    expect(detectPiQuestion([...frame, text("/tmp/project"), text("↑10 ↓20 50% done")])).toBeNull();
    expect(detectPiQuestion([...frame, text("Agent resumed"), text("done")])).toBeNull();
    // Nothing under the bottom rule is a frame on a styled read too (issue 455): the same limit.
    expect(detectPiQuestion(frame)?.kind).toBe("prompt-select");
  });

  // pi's footer prints the session cost only when the model has a price (or runs on a subscription); the
  // context usage is always there. The capture is pi 1.5.0's example permission-gate on a model with no
  // price in models.json, so its stats row is `↑1.0k ↓45 0.4%/272k (auto)` with no `$`.
  describe("a footer that prints no session cost", () => {
    const NO_COST = "pi--v150-core-permission-gate-no-cost--w200.txt";
    const STATS = "↑1.0k ↓45 0.4%/272k (auto)";
    /** The capture with its stats row replaced. */
    const withStats = (stats: string) => linesOf(replaceLast(raw(NO_COST), STATS, stats));

    it("lifts the dialog with its options, the walk and Escape, as it does with a cost", () => {
      const model = prompt(load(NO_COST));
      expect(model.question).toBe("⚠️ Dangerous command: chmod 777 gate-probe.txt Allow?");
      expect(model.options.map((o) => [o.label, o.keys])).toEqual([
        ["Yes", ["Enter"]],
        ["No", ["Down", "Enter"]],
        ["Cancel", ["Escape"]],
      ]);
      const priced = prompt(withStats("↑1.0k ↓45 $0.004 0.4%/272k (auto)"));
      expect(promptsEqual(model, priced)).toBe(true);
      expect(promptsSameIdentity(model, priced)).toBe(true);
    });

    it("reads as an ask on the Surface, so a phone can tap it", () => {
      const read = readScreen(load(NO_COST), "pi", idleFor("pi"));
      expect(modalWord(read.surface.modal)).toBe("ask");
      expect(askOf(read.surface.modal)?.options.map((o) => o.label)).toEqual(["Yes", "No", "Cancel"]);
    });

    it.each(["?/272k (auto)", "12.5%/1.0M", "0.0%/200k", "100.0%/8.2k (auto)"])("takes the context usage %s", (usage) => {
      expect(detectPiQuestion(withStats(`↑1.0k ↓45 ${usage}`))?.kind).toBe("prompt-select");
    });

    it("still refuses what the cost refused: a shell prompt, output, or no pi stats at all", () => {
      const core = load(NO_COST);
      expect(detectPiQuestion(core)?.kind).toBe("prompt-select");
      for (const shell of ["$ ", "alice@box:~/project$ ", "# ", "❯ "]) {
        expect(detectPiQuestion([...core, text(shell)]), shell).toBeNull();
      }
      expect(detectPiQuestion([...core, text("● Wrote the file"), text("  ⎿  done")])).toBeNull();
      expect(detectPiQuestion(withStats("nothing pi would print"))).toBeNull();
      expect(piAdapter.buildBlocks(withStats("nothing pi would print")).every((b) => b.kind === "raw")).toBe(true);
    });

    it("keeps a quoted dialog above a shell raw when pi's footer, without a cost, is quoted with it", () => {
      // The same limit the priced footer has (pi--prose-quoted-dialog-then-shell.txt): rows after the
      // footer that end like a shell prompt are not pi's.
      const quoted = [...load(NO_COST), text("alice@box:~/project$")];
      expect(detectPiQuestion(quoted)).toBeNull();
      expect(piAdapter.buildBlocks(quoted).every((b) => b.kind === "raw")).toBe(true);
    });
  });

  // pi's default "system" theme paints the footer rows (working directory, usage, model) faint, SGR 2, and
  // gives them no colour; the dialog's own rows keep theirs. The capture is pi 1.5.0's example permission-gate
  // in that theme on a real Herdr 0.9.5 pane, read through the bridge with colour.
  describe("a footer painted only faint", () => {
    const FAINT = "pi--v150-herdr-system-theme-permission-gate--w119.txt";
    /** The capture with the codes of its last `count` rows removed. */
    const bare = (count: number) => {
      const rows = raw(FAINT).split("\r\n");
      return linesOf([...rows.slice(0, -count), ...rows.slice(-count).map(stripSgr)].join("\r\n"));
    };

    it("lifts the dialog with its options, the walk and Escape", () => {
      const model = prompt(load(FAINT));
      expect(model.question).toBe("⚠️ Dangerous command: chmod 777 gate-probe.txt Allow?");
      expect(model.options.map((o) => [o.label, o.keys])).toEqual([
        ["Yes", ["Enter"]],
        ["No", ["Down", "Enter"]],
        ["Cancel", ["Escape"]],
      ]);
    });

    it("reads as an ask on the Surface, so a phone can tap it", () => {
      const read = readScreen(load(FAINT), "pi", idleFor("pi"));
      expect(modalWord(read.surface.modal)).toBe("ask");
      expect(askOf(read.surface.modal)?.options.map((o) => o.label)).toEqual(["Yes", "No", "Cancel"]);
    });

    it("reads the same on a read with no styling at all", () => {
      expect(promptsEqual(prompt(load(FAINT)), prompt(linesOf(stripSgr(raw(FAINT)))))).toBe(true);
    });

    it("needs the paint: the same footer with its codes removed is not pi's", () => {
      // Three footer rows, none painted: text that merely looks like pi's footer.
      expect(detectPiQuestion(bare(3))).toBeNull();
      expect(piAdapter.buildBlocks(bare(3)).every((b) => b.kind === "raw")).toBe(true);
    });

    it("still refuses plain output straight under the frame: a shell prompt or text", () => {
      const core = load(FAINT);
      expect(detectPiQuestion(core)?.kind).toBe("prompt-select");
      // Drop the two footer rows (working directory, stats): what stands under the bottom rule is now plain.
      const frame = core.slice(0, -2);
      for (const shell of ["$ ", "alice@box:~/project$ ", "# ", "❯ "]) {
        expect(detectPiQuestion([...frame, text(shell)]), shell).toBeNull();
      }
      expect(detectPiQuestion([...frame, text("● Wrote the file"), text("  ⎿  done")])).toBeNull();
    });
  });

  it("takes no key hints typed into a draft for a dialog", () => {
    const typed = replaceLast(stripSgr(raw("pi--v0871-draft.txt")), "collie stock pi draft probe", "see this:\r\n ↑↓ navigate • Enter to select • Esc to cancel");
    expect(detectPiQuestion(linesOf(typed))).toBeNull();
  });

  it("states what stays paint-only: a frameless dialog, and an extension footer with no session cost", () => {
    expect(detectPiQuestion(load("pi--v130-gentle-review-consent.txt"))?.kind).toBe("prompt-select");
    expect(detectPiQuestion(plain("pi--v130-gentle-review-consent.txt"))).toBeNull();
    expect(detectPiQuestion(load("pi--v110-single.txt"))?.kind).toBe("prompt-select");
    expect(detectPiQuestion(plain("pi--v110-single.txt"))).toBeNull();
  });
});

// Issue 712: gentle-pi 4.6.0 on pi 1.5.0 wraps the Effect paragraph under its label and draws one status row
// under the footer. Five captures lift as they are; the one beside Gentle Shell's side rail lifts from the
// rows cut at the rail (issue 710, rail.ts), so its own test reads it through the adapter.
describe("a frameless dialog with a hanging Effect paragraph and a status row under the footer (issue 712)", () => {
  const CASES: [string, string][] = [
    ["pi--v150-gentle-review-consent--w119.txt", "git and context row straight under the footer"],
    ["pi--v150-gentle-review-consent-fullscreen--w129.txt", "one blank row, then the branch and mode row"],
    ["pi--v150-gentle-review-consent-fullscreen--w198.txt", "one blank row, then the branch and mode row, wide"],
    ["pi--v150-gentle-review-consent-regular--w69.txt", "regular mode, a widget row straight over the title"],
    ["pi--v150-gentle-review-consent-rail-tall--w198.txt", "the side rail above the dialog, not beside it"],
  ];
  const LABELS = ["Run the review now", "Not now, just this once", "Review and allow this session", "Cancel"];
  const FOOTER = "↑↓ choose · Enter confirm · Esc cancel · D details";

  it.each(CASES)("%s lifts the options with the walk to each answer (%s)", (name) => {
    const lines = load(name);
    const model = prompt(lines);
    expect(model.family).toBe("select");
    expect(model.question.startsWith("Review consent Gentle AI can review this change before you call it done. this change gets")).toBe(true);
    expect(model.options).toEqual([
      { label: LABELS[0], keys: ["Enter"], keyLabel: "→" },
      { label: LABELS[1], keys: ["Down", "Enter"], keyLabel: "" },
      { label: LABELS[2], keys: ["Down", "Down", "Enter"], keyLabel: "" },
      { label: "Cancel", keys: ["Escape"], keyLabel: "Esc" },
    ]);
    expect(piModalOnScreen(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
    const blocks = piAdapter.buildBlocks(lines);
    expect(blocks.map((b) => b.kind)).toEqual(["raw", "prompt-select"]);
    const card = blocks[1]!;
    if (card.kind !== "prompt-select") throw new Error("not a prompt-select");
    expect(lineText(card.lines[0]!).trimEnd()).toBe("Review consent");
  });

  it.each(CASES)("%s walks from the pointer on option 2 (%s)", (name) => {
    const pointedRow = raw(name).split("\r\n").find((r) => r.includes("→ 1. Run the review now"))!;
    const moved = raw(name)
      .replace(pointedRow, pointedRow.replace("→ 1.", "  1."))
      .replace("  2. Not now, just this once", "→ 2. Not now, just this once");
    expect(moved).not.toBe(raw(name));
    const model = prompt(linesOf(moved));
    expect(model.options.map((o) => o.keys)).toEqual([["Up", "Enter"], ["Enter"], ["Down", "Enter"], ["Escape"]]);
    const before = prompt(load(name));
    expect(before.signature).not.toBe(model.signature);
    expect(before.coreSignature).toBe(model.coreSignature);
  });

  it.each(CASES.filter(([name]) => !name.includes("rail-tall")))("%s keeps the status row out of the signature (%s)", (name) => {
    const lines = load(name);
    const texts = lines.map((l) => lineText(l).trimEnd());
    const model = prompt(lines);
    expect(model.signature.endsWith(FOOTER)).toBe(true);
    expect(texts.at(-1)).not.toBe(FOOTER);
  });

  it("wraps the Effect paragraph under its label and reads the continuation rows as the note", () => {
    const text = raw("pi--v150-gentle-review-consent--w119.txt");
    expect(text).toContain("        high-risk candidate asks again.");
    // A continuation indented by any other width is not the hanging indent.
    const off = text.replace("        high-risk candidate", "      high-risk candidate");
    expect(off).not.toBe(text);
    expect(detectPiQuestion(linesOf(off))).toBeNull();
    // Nor is an indented row with no label above it.
    const noLabel = text.replace("Effect: Reviews this exact", "Reviews this exact");
    expect(noLabel).not.toBe(text);
    expect(detectPiQuestion(linesOf(noLabel))).toBeNull();
    // Four rows is over the cap.
    const rows = text.split("\r\n");
    const at = rows.findIndex((r) => r.includes("        high-risk"));
    const long = [...rows.slice(0, at + 1), rows[at]!, rows[at]!, ...rows.slice(at + 1)].join("\r\n");
    expect(detectPiQuestion(linesOf(long))).toBeNull();
  });

  const paintedRow = (t: string) => `\x1b[0m\x1b[38;2;157;157;157m${t}\x1b[0m`;
  const base = raw("pi--v150-gentle-review-consent--w119.txt").split("\r\n");
  const statusAt = base.findLastIndex((r) => r.includes("~/proj"));
  const withTail = (tail: string[]) => linesOf([...base.slice(0, statusAt), ...tail].join("\r\n"));

  it.each([
    ["a second status row after one", ["", paintedRow("~/proj  master"), paintedRow("ctx  0%  usage")]],
    ["two blank rows before the status row", ["", "", paintedRow("~/proj  master")]],
    ["a plain row under the footer", ["alice@box:~/project"]],
    ["a painted shell prompt under a blank row", ["", paintedRow("alice  ~/project$")]],
    ["a rule under a blank row", ["", paintedRow("─".repeat(40))]],
  ])("stays raw with %s under the footer", (_name, tail) => {
    expect(detectPiQuestion(withTail(tail))).toBeNull();
    expect(piAdapter.buildBlocks(withTail(tail)).every((b) => b.kind === "raw")).toBe(true);
  });

  it("lifts with the status row, and with one blank row before it", () => {
    expect(detectPiQuestion(withTail([paintedRow("~/proj  master")]))?.kind).toBe("prompt-select");
    expect(detectPiQuestion(withTail(["", paintedRow("~/proj  master")]))?.kind).toBe("prompt-select");
  });

  it("stays paint-only on a read with no styling", () => {
    expect(detectPiQuestion(linesOf(stripSgr(raw("pi--v150-gentle-review-consent--w119.txt"))))).toBeNull();
  });

  // Gentle Shell's side rail (issue 710): the dialog's rows stand beside the rail's boxes. The view cuts
  // them at the rail's column, and the card binds to those columns, so the rail's clock does not refuse
  // the tap (rail.ts, rail.test.ts).
  it("lifts beside the side rail, bound to the columns left of the rail", () => {
    const lines = load("pi--v150-gentle-review-consent-rail-beside--w198.txt");
    const card = piAdapter.buildBlocks(lines).find((b) => b.kind === "prompt-select");
    if (card?.kind !== "prompt-select") throw new Error("no card");
    expect(card.prompt.bindColumns).toEqual({ start: 0, end: 136 });
    expect(detectPiQuestion(lines)).toBeNull();
  });
});
