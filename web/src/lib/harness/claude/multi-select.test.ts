import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { detectMultiSelect, detectMultiSelectRegion } from "./multi-select";
import { detectWizard } from "./wizard";
import { detectPromptSelect } from "./prompt-select";
import { detectPreviewSelect } from "./preview-select";
import { lineText } from "./markers";
import { detectCheckbox } from "../muse/checkbox";
import { multiSelectEquals, multiSelectIdentity, type MultiSelectModel } from "../multi-select-model";

// The multi-select detector is developed and gated against byte-faithful sandbox captures of a real
// multiSelect AskUserQuestion (claude--select-multiselect-*.txt; interaction model probed live).
// Each fixture runs through the production parseAnsi → splitLines pipeline. Hard gates: the checkbox
// screen detects its question / options / checked state / escape / pointer; the review screen detects
// its incomplete flag; every OTHER grammar (prompt-select / wizard / preview) yields zero detections.

// Anchored on this file's own directory (NOT `new URL(..., import.meta.url)`, which Vite rewrites).
const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const fixtureText = (name: string) => readFileSync(join(PANES_DIR, name), "utf8");
const fixtureLines = (name: string): StyledLine[] => splitLines(parseAnsi(fixtureText(name)));

describe("detectMultiSelect — checkbox phase", () => {
  it("all unchecked: question, options (labels + n + unchecked), escape, pointer", () => {
    const model = detectMultiSelect(fixtureLines("claude--select-multiselect-single.txt"));
    expect(model).not.toBeNull();
    if (model!.phase !== "checkbox") throw new Error("expected checkbox phase");
    expect(model!.question).toBe("Which pizza toppings do you want?");
    // "5. [ ] Type something" is the answer field → modelled as `field`, dropped from options.
    expect(model!.options.map((o) => o.label)).toEqual(["Cheese", "Mushrooms", "Olives", "Peppers"]);
    // The digit that toggles each row.
    expect(model!.options.map((o) => o.n)).toEqual([1, 2, 3, 4]);
    // Descriptions attach like the sibling grammars.
    expect(model!.options[0]!.description).toBe("Classic melted cheese topping.");
    // Nothing checked yet.
    expect(model!.options.every((o) => !o.checked)).toBe(true);
    // "6. Chat about this" is the escape (aborts the tool), kept out of options.
    expect(model!.escape).toEqual({ n: 6, label: "Chat about this" });
    // The ❯ sits on the first option row.
    expect(model!.pointer).toBe("option");
  });

  it("some checked: the [✔] rows lift into checked=true (byte-faithful fixture)", () => {
    const model = detectMultiSelect(fixtureLines("claude--select-multiselect-checked.txt"));
    expect(model).not.toBeNull();
    if (model!.phase !== "checkbox") throw new Error("expected checkbox phase");
    // Mushrooms + Olives were hand-checked; Cheese + Peppers stay unchecked.
    expect(model!.options.map((o) => [o.label, o.checked])).toEqual([
      ["Cheese", false],
      ["Mushrooms", true],
      ["Olives", true],
      ["Peppers", false],
    ]);
  });

  it("the checked screen's core signature is checkbox-independent (== the all-unchecked screen's)", () => {
    // The pointer + option checkboxes + stepper answered-glyph are normalised out, so the two screens
    // — same dialog, different checked state — share ONE identity signature (the drift key). The
    // per-option `checked` is what still separates them (see multiSelectEquals).
    const a = detectMultiSelect(fixtureLines("claude--select-multiselect-single.txt"))!;
    const b = detectMultiSelect(fixtureLines("claude--select-multiselect-checked.txt"))!;
    expect(a.signature).toBe(b.signature);
  });
});

describe("detectMultiSelect — review phase", () => {
  it("detects the confirm screen and the incomplete (⚠) flag", () => {
    const model = detectMultiSelect(fixtureLines("claude--select-multiselect-review.txt"));
    expect(model).not.toBeNull();
    if (model!.phase !== "review") throw new Error("expected review phase");
    expect(model!.incomplete).toBe(true);
  });

  it("a complete review (no ⚠) is incomplete=false", () => {
    const buf = [
      "←  ☒ Toppings  ✔ Submit  →",
      "",
      "Review your answers",
      "",
      "Ready to submit your answers?",
      "",
      "❯ 1. Submit answers",
      "  2. Cancel",
    ].join("\n");
    const model = detectMultiSelect(splitLines(parseAnsi(buf)));
    expect(model).not.toBeNull();
    if (model!.phase !== "review") throw new Error("expected review phase");
    expect(model!.incomplete).toBe(false);
  });

  it("a Submit / Cancel tail with no stepper above it is not a review", () => {
    const buf = ["Review your answers", "", " ● Which toppings?", "   → Cheese", "", "❯ 1. Submit answers", "  2. Cancel"];
    expect(detectMultiSelect(splitLines(parseAnsi(buf.join("\n"))))).toBeNull();
  });

  // Claude Code 2.1.336 prints no "Ready to submit your answers?" line above the Submit row.
  it("detects a review with no ready prompt (2.1.336)", () => {
    const lines = fixtureLines("claude--v2336-multiselect-review--w139.txt");
    const region = detectMultiSelectRegion(lines);
    expect(region).not.toBeNull();
    if (region!.model.phase !== "review") throw new Error("expected review phase");
    expect(region!.model.incomplete).toBe(false);
    expect(lineText(lines[region!.startLine]!)).toContain("Toppings");
  });
});

describe("detectMultiSelect — the review without its ready prompt (2.1.330 and later)", () => {
  // The edits below run on rows in memory; a fixture file is never rewritten. A row is parsed through
  // the production pipeline, so an inserted row is one the reader sees like any other.
  const rowOf = (text: string): StyledLine => splitLines(parseAnsi(text))[0]!;
  const edit = (lines: StyledLine[], at: number, remove: number, ...insert: string[]): StyledLine[] => [
    ...lines.slice(0, at),
    ...insert.map(rowOf),
    ...lines.slice(at + remove),
  ];
  const READY_ROW = /^ready to submit your answers\?/i;
  const STEPPER_ROW = /✔\s*Submit/;
  const SUBMIT_ROW = /^\s*❯?\s*1\.\s+Submit answers/;
  const WARNING_ROW = /^\s*⚠/;
  const RULE = "─".repeat(40);
  // The stepper a model could print as prose: one question chip and the Submit chip.
  const PROSE_STEPPER = "←  ☒ Fruit  ✔ Submit  →";
  const PAIR = ["❯ 1. Submit answers", "  2. Cancel"];

  /** The last row whose text matches; a fixture that lacks it is a broken test, so it throws. */
  function rowIndex(lines: StyledLine[], test: RegExp): number {
    for (let i = lines.length - 1; i >= 0; i--) if (test.test(lineText(lines[i]!))) return i;
    throw new Error(`no row matches ${test}`);
  }

  function review(lines: StyledLine[]) {
    const region = detectMultiSelectRegion(lines);
    expect(region).not.toBeNull();
    if (region!.model.phase !== "review") throw new Error("expected review phase");
    return { model: region!.model, startLine: region!.startLine };
  }

  // Case 1. The only old multiSelect review fixture holds the ⚠ warning; the second base drops that
  // row first, so both values of the incomplete flag run through the prompt-less path.
  const OLD = "claude--select-multiselect-review.txt";
  const bases = [
    { label: "with its warning row", lines: () => fixtureLines(OLD), incomplete: true },
    {
      label: "without its warning row",
      lines: () => {
        const lines = fixtureLines(OLD);
        return edit(lines, rowIndex(lines, WARNING_ROW), 1);
      },
      incomplete: false,
    },
  ];
  for (const base of bases) {
    it(`${OLD} ${base.label}: deleting only the ready prompt row leaves the read review unchanged`, () => {
      const lines = base.lines();
      const before = review(lines);
      const after = review(edit(lines, rowIndex(lines, READY_ROW), 1));
      // Compared field by field: the phase, the incomplete flag, the pointer (null, digit mode), the
      // submit mode (digit keys 1 and 2 for Submit and Cancel) and the start line.
      expect(before.model.incomplete).toBe(base.incomplete);
      expect(after.model.incomplete).toBe(before.model.incomplete);
      expect(after.model.pointer).toBeNull();
      expect(after.model.submit).toBe("digit");
      expect(after.model.submit).toBe(before.model.submit);
      expect(after.startLine).toBe(before.startLine);
      // The two signatures must differ by exactly the prompt row: each spans the rows from the stepper
      // to Cancel.
      for (const key of ["signature", "regionSignature"] as const) {
        const rows = before.model[key].split("\n");
        rows.splice(rows.findIndex((t) => READY_ROW.test(t.trim())), 1);
        expect(after.model[key].split("\n"), key).toEqual(rows);
      }
      expect(after.model).toEqual({
        ...before.model,
        signature: after.model.signature,
        regionSignature: after.model.regionSignature,
      });
    });
  }

  it("a rule row directly under the stepper makes the Submit / Cancel tail no review", () => {
    const lines = fixtureLines("claude--v2336-multiselect-review--w139.txt");
    expect(detectMultiSelect(edit(lines, rowIndex(lines, STEPPER_ROW) + 1, 0, RULE))).toBeNull();
  });

  it("a rule row just above the Submit row makes the Submit / Cancel tail no review", () => {
    const lines = fixtureLines("claude--v2336-multiselect-review--w139.txt");
    expect(detectMultiSelect(edit(lines, rowIndex(lines, SUBMIT_ROW), 0, RULE))).toBeNull();
  });

  // The stepper walk starts on the row above its anchor (the ready prompt when there is one, the
  // Submit row when there is none) and reaches 48 rows up (`REVIEW_SCAN_WINDOW`). So a stepper 48
  // rows above the anchor is read and one at 49 rows is not.
  for (const { name, anchor, label } of [
    { name: "claude--v2336-multiselect-review--w139.txt", anchor: SUBMIT_ROW, label: "the Submit row" },
    { name: OLD, anchor: READY_ROW, label: "the ready prompt row" },
  ]) {
    const stretched = (distance: number) => {
      const lines = fixtureLines(name);
      const stepperAt = rowIndex(lines, STEPPER_ROW);
      const gap = distance - (rowIndex(lines, anchor) - stepperAt);
      return { lines: edit(lines, stepperAt + 1, 0, ...Array<string>(gap).fill("")), stepperAt };
    };

    it(`${name}: a stepper 48 rows above ${label} is still a review`, () => {
      const { lines, stepperAt } = stretched(48);
      expect(review(lines).startLine).toBe(stepperAt);
    });

    it(`${name}: a stepper 49 rows above ${label} is not a review`, () => {
      expect(detectMultiSelect(stretched(49).lines)).toBeNull();
    });
  }

  // Case 4. A model that prints the three rows in its reply does not make a review, because the
  // composer sits below them and the Submit / Cancel pair is not the tail.
  for (const name of ["claude--working.txt", "claude--idle-background-shell.txt"]) {
    // The composer's top rule sits right above its `❯` row (that rule may carry a label, so it is found
    // through the `❯` row and not by its look).
    const composerTopOf = (lines: StyledLine[]) => rowIndex(lines, /^❯\s*$/) - 1;

    it(`${name}: a stepper line and a Submit / Cancel pair printed in chat are not a review`, () => {
      const lines = fixtureLines(name);
      expect(detectMultiSelect(lines)).toBeNull();
      const composerTop = composerTopOf(lines);
      const printed = edit(lines, composerTop - 1, 0, PROSE_STEPPER, ...PAIR);
      expect(lineText(printed[composerTop - 1]!)).toBe(PROSE_STEPPER);
      expect(detectMultiSelect(printed)).toBeNull();
    });

    // KNOWN LIMIT, pinned as it stands today (not a wanted behaviour): with no rule row between them,
    // a stepper-like prose line and a pair that ends the buffer read as a review. A real screen always
    // has the composer below the chat, which is why this does not show on a live pane.
    it(`${name}: known limit, a prose stepper above a pair that ends the buffer is read as a review`, () => {
      const lines = fixtureLines(name);
      const composerTop = composerTopOf(lines);
      const tail = [...lines.slice(0, composerTop), ...[PROSE_STEPPER, "some prose", ...PAIR].map(rowOf)];
      const { model, startLine } = review(tail);
      expect(model.incomplete).toBe(false);
      expect(startLine).toBe(composerTop);
    });
  }

  // Case 5. Current behaviour, not a promise: a hint row between the last answer and Submit does not
  // stop the review. The reader keeps no answers, so the row only widens the region signature.
  it("current behaviour: a stray row after the last answer still reads as a review and joins the region signature", () => {
    const lines = fixtureLines("claude--v2336-multiselect-review--w139.txt");
    const before = review(lines);
    const lastAnswerAt = rowIndex(lines, /^\s*→/);
    const { model, startLine } = review(edit(lines, lastAnswerAt + 1, 0, "  hint row"));
    expect(startLine).toBe(before.startLine);
    expect(model.incomplete).toBe(false);
    expect(model.regionSignature.split("\n")).toContain("  hint row");
    expect(before.model.regionSignature.split("\n")).not.toContain("  hint row");
  });

  // Case 6. The warning row, not the missing prompt, sets the flag.
  it("the incomplete flag follows the warning row once the ready prompt is gone", () => {
    const old = fixtureLines(OLD);
    const noPrompt = edit(old, rowIndex(old, READY_ROW), 1);
    expect(review(noPrompt).model.incomplete).toBe(true);
    expect(review(edit(noPrompt, rowIndex(noPrompt, WARNING_ROW), 1)).model.incomplete).toBe(false);
  });

  it("a warning row inserted into a complete review sets the flag", () => {
    const lines = fixtureLines("claude--v2336-multiselect-review--w139.txt");
    expect(review(lines).model.incomplete).toBe(false);
    expect(review(edit(lines, rowIndex(lines, SUBMIT_ROW) - 1, 0, "⚠ warning")).model.incomplete).toBe(true);
  });

  // Case 7. Each of the three prompt-less reviews belongs to exactly one of the two readers.
  for (const { name, reader } of [
    { name: "claude--v2336-wizard-review--w139.txt", reader: "wizard" },
    { name: "claude--v2336-wizard-review-unanswered--w139.txt", reader: "wizard" },
    { name: "claude--v2336-multiselect-review--w139.txt", reader: "multi-select" },
  ]) {
    it(`${name} is read by the ${reader} reader and by no other`, () => {
      const lines = fixtureLines(name);
      expect(detectWizard(lines) !== null, "wizard").toBe(reader === "wizard");
      expect(detectMultiSelect(lines) !== null, "multi-select").toBe(reader === "multi-select");
    });
  }
});

describe("detectMultiSelect region signature", () => {
  it("is literal contiguous fixture text in both phases", () => {
    for (const name of [
      "claude--select-multiselect-single.txt",
      "claude--select-multiselect-checked.txt",
      "claude--select-multiselect-review.txt",
    ]) {
      const lines = fixtureLines(name);
      const screenText = lines.map(lineText).join("\n");
      const model = detectMultiSelect(lines);
      expect(model).not.toBeNull();
      expect(screenText.includes(model!.regionSignature)).toBe(true);
    }
  });
});

describe("detectMultiSelectRegion — render boundary", () => {
  it("starts the checkbox region at the single-question stepper (raw scrollback stays above)", () => {
    const lines = fixtureLines("claude--select-multiselect-single.txt");
    const region = detectMultiSelectRegion(lines);
    expect(region).not.toBeNull();
    const first = lineText(lines[region!.startLine]!);
    expect(first).toContain("Toppings");
    expect(first).toContain("Submit");
    expect(region!.model).toEqual(detectMultiSelect(lines));
  });

  it("starts the review region at the stepper too", () => {
    const lines = fixtureLines("claude--select-multiselect-review.txt");
    const region = detectMultiSelectRegion(lines);
    expect(region).not.toBeNull();
    expect(lineText(lines[region!.startLine]!)).toContain("Submit");
  });
});

describe("detectMultiSelect — false-positive gate", () => {
  // The other grammars must never claim a multiSelect fixture (each of the three phases).
  for (const name of [
    "claude--select-multiselect-single.txt",
    "claude--select-multiselect-checked.txt",
    "claude--select-multiselect-review.txt",
    "claude--v2336-multiselect-review--w139.txt",
  ]) {
    it(`${name} is not a prompt-select / wizard / preview dialog`, () => {
      const lines = fixtureLines(name);
      expect(detectPromptSelect(lines), "prompt-select").toBeNull();
      expect(detectWizard(lines), "wizard").toBeNull();
      expect(detectPreviewSelect(lines), "preview").toBeNull();
    });
  }

  // Conversely, multi-select must never claim a NON-multiSelect dialog.
  for (const name of [
    "claude--select-menu.txt",
    "claude--wizard-q1.txt",
    "claude--wizard-submit.txt",
    "claude--v2302-wizard-review-long-q--w140.txt",
    "claude--v2302-wizard-review-barred--w140.txt",
    "claude--v2336-wizard-review--w139.txt",
    "claude--v2336-wizard-review-unanswered--w139.txt",
    "claude--permission-edit.txt",
    "claude--trust-prompt.txt",
    "claude--working.txt",
    "claude--fresh-idle.txt",
  ]) {
    it(`${name} produces zero multi-select detections`, () => {
      expect(detectMultiSelect(fixtureLines(name))).toBeNull();
    });
  }

  it("a checkbox screen scrolled up out of the tail does not match (output appended below)", () => {
    const withTail =
      fixtureText("claude--select-multiselect-single.txt") + "\n● Wrote the file\n  ⎿  done\n";
    expect(detectMultiSelect(splitLines(parseAnsi(withTail)))).toBeNull();
  });

  it("empty and whitespace-only buffers do not match", () => {
    expect(detectMultiSelect(splitLines(parseAnsi("")))).toBeNull();
    expect(detectMultiSelect(splitLines(parseAnsi("\n\n   \n")))).toBeNull();
  });

  it("bails when the checkbox screen has no navigable Submit row (partial render → fail closed)", () => {
    // A well-formed checkbox screen MINUS the standalone "Submit" row: the Submit macro would have no
    // verified target to walk onto, so the detector must not lift it (falls to the raw mirror instead).
    const buf = [
      "←  ☐ Toppings  ✔ Submit  →",
      "",
      "Which pizza toppings do you want?",
      "",
      "❯ 1. [ ] Cheese",
      "  2. [ ] Mushrooms",
      "  3. [ ] Olives",
      "  4. [ ] Peppers",
      "  5. [ ] Type something",
      "─".repeat(80),
      "  6. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
    expect(detectMultiSelect(splitLines(parseAnsi(buf)))).toBeNull();
  });

  it("bails when the checkbox menu exceeds 9 rows (a row ≥10 needs the unsendable digit \"10\")", () => {
    // Ten checkbox options + the "Chat about this" escape = an 11-row menu. Option 10's toggle would
    // need the two-key "10", which pane.send_keys can't express — so the detector fails closed to the
    // raw mirror + keys pad rather than render a control it can't actuate.
    const optRows = Array.from({ length: 10 }, (_, i) => `  ${i + 1}. [ ] Option ${i + 1}`);
    const buf = [
      "←  ☐ Pick  ✔ Submit  →",
      "",
      "Choose as many as you like",
      "",
      ...optRows,
      "     Submit",
      "─".repeat(80),
      "  11. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
    expect(detectMultiSelect(splitLines(parseAnsi(buf)))).toBeNull();
  });
});

describe("wizard bails on a multiSelect step inside a multi-question wizard (v1 unsupported)", () => {
  // A ≥3-chip stepper (2 questions + Submit) whose option rows carry the checkbox prefix: a
  // multiSelect step of a multi-question wizard. The wizard grammar must bail (a digit there TOGGLES,
  // not select-and-advance), and multi-select — which needs EXACTLY a single-question stepper — bails
  // too, so it falls to the raw mirror + keys pad.
  const checkboxWizard = [
    "←  ☐ Focus  ☐ Scope  ✔ Submit  →",
    "",
    "Which options should we use?",
    "",
    "  1. [ ] Alpha",
    "  2. [✔] Beta",
    "Enter to select · Esc to cancel",
  ].join("\n");
  const plainWizard = checkboxWizard.replace("[ ] Alpha", "Alpha").replace("[✔] Beta", "Beta");

  it("the plain (no-checkbox) control DOES detect as a wizard", () => {
    expect(detectWizard(splitLines(parseAnsi(plainWizard)))).not.toBeNull();
  });

  it("the checkbox variant makes the wizard bail — and multi-select doesn't claim it either", () => {
    const lines = splitLines(parseAnsi(checkboxWizard));
    expect(detectWizard(lines)).toBeNull();
    expect(detectMultiSelect(lines)).toBeNull();
  });
});

// A multiSelect question can also be ONE STEP of a multi-question wizard. That shape differs from the
// standalone dialog in two ways the grammar has to know about: the stepper carries N question chips
// instead of one, and the navigable row reads "Next" until the last question, where it reads
// "Submit". Fixtures are sandbox captures of a real two-question dialog driven end to end.
describe("detectMultiSelect — a checkbox question inside a wizard", () => {
  const checkbox = (name: string) => {
    const m = detectMultiSelect(fixtureLines(name));
    expect(m).not.toBeNull();
    if (m!.phase !== "checkbox") throw new Error("expected checkbox phase");
    return m!;
  };

  it("lifts a non-final step, with the wizard's chips and a Next advance row", () => {
    const m = checkbox("claude--wizard-multiselect-q1.txt");
    expect(m.steps).toEqual([
      { label: "Toppings", answered: false, current: true },
      { label: "Crust", answered: false, current: false },
    ]);
    expect(m.advanceLabel).toBe("Next");
    expect(m.question).toBe("Which toppings would you like on your pizza?");
    expect(m.options.map((o) => o.n)).toEqual([1, 2, 3, 4]);
    expect(m.options.map((o) => o.label)).toEqual([
      "Pepperoni",
      "Mushrooms",
      "Bell peppers",
      "Extra cheese",
    ]);
    expect(m.options.every((o) => !o.checked)).toBe(true);
    // The "Type something" row is the answer field, never an option; "Chat about this" is the escape.
    expect(m.escape?.label).toMatch(/chat about this/i);
    expect(m.options[0]!.description).toMatch(/crisp at the edges/);
  });

  it("reads the ticked boxes, and the chip answered once ANY box is ticked", () => {
    const m = checkbox("claude--wizard-multiselect-checked.txt");
    expect(m.options.map((o) => o.checked)).toEqual([true, false, true, false]);
    // "Answered" means touched, not complete — two of four boxes is enough to flip ☐ → ☒.
    expect(m.steps![0]).toEqual({ label: "Toppings", answered: true, current: true });
  });

  it("recognises the pointer sitting on the advance row", () => {
    // This is the state the closed-loop macro walks to and verifies before it ever presses Enter.
    const m = checkbox("claude--wizard-multiselect-pointer-next.txt");
    expect(m.pointer).toBe("advance");
  });

  it("reads Submit on the LAST step, not Next", () => {
    const m = checkbox("claude--wizard-multiselect-final.txt");
    expect(m.advanceLabel).toBe("Submit");
    expect(m.steps).toEqual([
      { label: "Size", answered: true, current: false },
      { label: "Extras", answered: false, current: true },
    ]);
    expect(m.question).toBe("Which extras should we add on the side?");
  });

  it("leaves the standalone single-question dialog with no steps", () => {
    // The generalisation must not turn every multiSelect into a wizard: with one question there is
    // nowhere to navigate, so the block renders no stepper.
    const m = checkbox("claude--select-multiselect-single.txt");
    expect(m.steps).toBeNull();
    expect(m.advanceLabel).toBe("Submit");
  });

  it("does not claim the wizard's own review screen", () => {
    // A multi-question dialog reviews ONCE at the end, and that screen belongs to the wizard grammar.
    // Two grammars claiming one screen is how a tap comes to mean two different things.
    const lines = fixtureLines("claude--wizard-submit.txt");
    expect(detectMultiSelect(lines)).toBeNull();
    expect(detectWizard(lines)).not.toBeNull();
  });
});

// Pane text is model-authored and untrusted, so the advance row is located by POSITION — last
// non-blank line above the rule that separates the menu from the escape row — never by scanning for
// the first line that happens to read "Submit"/"Next". These three cases are what text-matching cost.
describe("detectMultiSelect — the advance row is a place, not a word", () => {
  function pane(rows: string[], advance: string | null): string {
    return [
      "←  ☐ Toppings  ✔ Submit  →",
      "",
      "Which toppings would you like?",
      "",
      ...rows,
      ...(advance === null ? [] : [`     ${advance}`]),
      "─".repeat(60),
      // The escape continues the menu's 1..m numbering — trailingMenuRows requires the run.
      `  ${rows.filter((r) => /^\s*❯?\s*\d+\./.test(r)).length + 1}. Chat about this`,
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
  }
  const model = (s: string) => detectMultiSelect(splitLines(parseAnsi(s)));

  it("a description reading 'Next' does not rename the button", () => {
    // Otherwise the control advertises an action it does not perform: it would say "Next" while the
    // tap walks onto the real Submit and ends the whole dialog.
    const m = model(pane(["❯ 1. [ ] Garlic knots", "  Next", "  2. [ ] Caesar salad"], "Submit"));
    expect(m).not.toBeNull();
    if (m!.phase !== "checkbox") throw new Error("expected checkbox phase");
    expect(m!.advanceLabel).toBe("Submit");
    // …and the decoy stays visible as the description it actually is.
    expect(m!.options[0]!.description).toBe("Next");
  });

  it("bails when there is no advance row, however much the text looks like one", () => {
    // The fail-closed guard exists for the garbled render. A description satisfying it would leave
    // the macro spraying Down keys into a live pane, hunting a row that isn't there.
    expect(model(pane(["❯ 1. [ ] Garlic knots", "  Submit", "  2. [ ] Caesar salad"], null))).toBeNull();
  });

  it("a decoy '❯ Submit' line does not forge the pointer", () => {
    // pointerAt returns on the FIRST ❯ it sees. If a decoy above the real pointer could claim
    // "advance", the macro would press Enter on whatever row the terminal's ❯ is really on — and on
    // "Chat about this" that aborts the entire tool call.
    // The last checkbox row is "Type something", as on every real capture: a pointer ON that field
    // reads `field` and types every digit (see the field tests below), so the decoy test keeps it
    // elsewhere.
    const m = model(
      pane(["  1. [ ] Garlic knots", "  ❯ Submit", "❯ 2. [ ] Caesar salad", "  3. [ ] Type something"], "Submit"),
    );
    expect(m).not.toBeNull();
    if (m!.phase !== "checkbox") throw new Error("expected checkbox phase");
    // A decoy still shadows the real ❯ (pointerAt takes the first one), so this reads "other" rather
    // than "option" — which is fine: every non-"advance" pointer costs the macro a Down, never an
    // Enter. What must never happen is "advance".
    expect(m!.pointer).not.toBe("advance");
  });
});

// Claude Code 2.1.302, a multiSelect step with the pointer on "Type something" (sanitised from a field
// capture on lane 8788, 2026-10-17: same rows, styles and widths, neutral words). Until 1.22.5 the
// grammar declined the screen whenever the pointer stood on the field, so the phone showed the
// unread-dialog card and the Surface read `modal: unreadable`. Now it is claimed, and the pointer
// reads `field`: the macros move it off with an arrow before any digit (lib/multi-select-action.ts).
describe("the pointer on the 'Type something' field (Claude Code 2.1.302)", () => {
  const FIELD = "claude--v2302-multiselect-field-focused--w160.txt";
  const POINTER = "\u001b[0m\u001b[38;2;177;185;249m❯\u001b[0m ";
  const GREY = "\u001b[0m\u001b[38;2;153;153;153m";

  it("is claimed: question, four ticked options with their descriptions, Submit, the escape", () => {
    const region = detectMultiSelectRegion(fixtureLines(FIELD));
    expect(region).not.toBeNull();
    const m = region!.model;
    if (m.phase !== "checkbox") throw new Error("expected checkbox phase");
    expect(m.question).toBe("Which of the larger items should I take on after the changes ship?");
    expect(m.options.map((o) => [o.n, o.label, o.checked])).toEqual([
      [1, "New checks first (Recommended)", true],
      [2, "Quick script fixes", true],
      [3, "No second planning pass", true],
      [4, "Step cap + new commands", true],
    ]);
    expect(m.options[0]!.description).toMatch(/^Add the four checks the review asked for/);
    expect(m.pointer).toBe("field");
    expect(m.advanceLabel).toBe("Submit");
    expect(m.escape).toEqual({ n: 6, label: "Chat about this" });
    // One question chip and the Submit chip: a standalone multiSelect, no Left/Right to a sibling.
    expect(m.steps).toBeNull();
    // The region starts at the stepper, under the dialog's top rule; the transcript above stays raw.
    expect(lineText(fixtureLines(FIELD)[region!.startLine]!)).toContain("☒ Next step");
  });

  it("a typed field reads `field` too, and its row is the field, never an option", () => {
    const typed = fixtureText(FIELD).replace("[ ] \u001b[0m\u001b[2mType something", "[✔] teal");
    expect(typed).not.toBe(fixtureText(FIELD));
    const m = detectMultiSelect(splitLines(parseAnsi(typed)))!;
    if (m.phase !== "checkbox") throw new Error("expected checkbox phase");
    expect(m.pointer).toBe("field");
    expect(m.field).toMatchObject({ n: 5, text: "teal", checked: true, focused: true, pointer: "on" });
    expect(m.options.map((o) => o.n)).toEqual([1, 2, 3, 4]);
  });

  it("with the pointer moved up onto option 4 it reads `option`, the same dialog otherwise", () => {
    const moved = fixtureText(FIELD)
      .replace(`${POINTER}${GREY}5. `, `  ${GREY}5. `)
      .replace(`  ${GREY}4.`, `${POINTER}${GREY}4.`);
    expect(moved).not.toBe(fixtureText(FIELD));
    const on = detectMultiSelect(fixtureLines(FIELD))!;
    const off = detectMultiSelect(splitLines(parseAnsi(moved)))!;
    expect(off.pointer).toBe("option");
    expect(off.signature).toBe(on.signature);
  });
});

// The answer field (ADR 0113, grammar/ASK_FIELD_NOTES.md § Multi-select): the last menu row above the
// advance row, found by POSITION, modelled as `field` and never an option. Its digit toggles its tick;
// while `❯` is on it every digit is typed into it, which `field.focused` carries.
describe("detectMultiSelect — the answer field", () => {
  const capture = (name: string) => {
    const m = detectMultiSelect(fixtureLines(`claude--v2299-ask-field-${name}.txt`));
    if (m?.phase !== "checkbox") throw new Error(`${name} is not claimed as a checkbox question`);
    return m;
  };

  it("ticked and empty, pointer on row 1: the placeholder reads empty, ticked, the pointer above", () => {
    const m = capture("multi-ticked-empty");
    expect(m.field).toEqual({ n: 4, focused: false, text: "", checked: true, pointer: "above", lines: 1 });
    expect(m.pointer).toBe("option");
  });

  it("focused and typed: the text, ticked, and the pointer on the field", () => {
    const m = capture("multi-focused-typed");
    expect(m.field).toEqual({ n: 4, focused: true, text: "Pineapple", checked: true, pointer: "on", lines: 1 });
    expect(m.pointer).toBe("field");
  });

  it("a value wrapped onto twenty-five rows keeps the question and is rejoined exactly", () => {
    // Option 1 then sits more than 24 rows above the footer, past the scan before MAX_ANSWER_WRAP.
    const plain = fixtureLines("claude--v2299-ask-field-multi-focused-typed.txt").map(lineText).join("\n");
    const text = Array(25).fill("x".repeat(140)).join(" ");
    const wrapped = Array(25).fill("x".repeat(140)).map((row, i) => (i === 0 ? `❯ 4. [✔] ${row}` : `         ${row}`));
    expect(plain).toContain("❯ 4. [✔] Pineapple");
    const m = detectMultiSelect(splitLines(parseAnsi(plain.replace("❯ 4. [✔] Pineapple", wrapped.join("\n")))));
    expect(m?.phase).toBe("checkbox");
    if (m?.phase === "checkbox") expect(m.field).toMatchObject({ n: 4, focused: true, text, checked: true, lines: 25 });
  });

  it("Enter on the focused field unticks it and keeps the text", () => {
    expect(capture("multi-focused-unticked").field).toMatchObject({ text: "Pineapple", checked: false, focused: true });
  });

  it("cleared: empty and unticked", () => {
    expect(capture("multi-focused-cleared").field).toMatchObject({ text: "", checked: false, focused: true });
  });

  it("the pointer on Submit: the field below it, the model pointer on the advance row", () => {
    const m = capture("multi-pointer-submit");
    expect(m.field).toMatchObject({ text: "Mushroom", checked: false, focused: false, pointer: "below" });
    expect(m.pointer).toBe("advance");
  });

  it("a wizard's checkbox step carries its steps and its Next row", () => {
    for (const [name, text, checked] of [
      ["wizmulti-focused-empty", "", true],
      ["wizmulti-focused-typed", "Pineapple", true],
      ["wizmulti-focused-unticked", "Pineapple", false],
    ] as const) {
      const m = capture(name);
      expect(m.steps?.map((s) => s.label), name).toEqual(["Toppings", "Size"]);
      expect(m.advanceLabel, name).toBe("Next");
      expect(m.field, name).toMatchObject({ n: 4, text, checked, focused: true, pointer: "on" });
    }
  });

  it("the field is never an option, and the option digits stay as they were", () => {
    for (const name of [
      "multi-ticked-empty",
      "multi-focused-typed",
      "multi-focused-unticked",
      "multi-focused-cleared",
      "multi-pointer-submit",
      "wizmulti-focused-empty",
      "wizmulti-focused-typed",
      "wizmulti-focused-unticked",
    ]) {
      const m = capture(name);
      expect(m.options.map((o) => o.n), name).toEqual([1, 2, 3]);
      expect(m.options.map((o) => o.label), name).not.toContain("Type something");
      expect(m.escape, name).toEqual({ n: 5, label: "Chat about this" });
    }
  });

  it("typing and clearing keep the core signature; the region signature stays literal", () => {
    const typed = capture("multi-focused-typed");
    const cleared = capture("multi-focused-cleared");
    expect(cleared.signature).toBe(typed.signature);
    expect(cleared.regionSignature).not.toBe(typed.regionSignature);
  });
});

describe("the comparators and the answer field", () => {
  const capture = (name: string) => detectMultiSelect(fixtureLines(`claude--v2299-ask-field-${name}.txt`))!;

  it("typed, unticked and cleared are one dialog to identity, three states to the entry guard", () => {
    const states = ["multi-focused-typed", "multi-focused-unticked", "multi-focused-cleared"].map(capture);
    for (const a of states) {
      for (const b of states) {
        expect(multiSelectIdentity(a, b)).toBe(true);
        expect(multiSelectEquals(a, b)).toBe(a === b);
      }
    }
  });

  it("a wizard step's own chip flipping as its field is typed into is still the same dialog", () => {
    const empty = capture("wizmulti-focused-empty");
    const typed = capture("wizmulti-focused-typed");
    expect(empty.phase === "checkbox" && empty.steps?.[0]?.answered).toBe(false);
    expect(typed.phase === "checkbox" && typed.steps?.[0]?.answered).toBe(true);
    expect(multiSelectIdentity(empty, typed)).toBe(true);
    expect(multiSelectEquals(empty, typed)).toBe(false);
  });

  it("a chip that is NOT current changing its mark is still drift", () => {
    const typed = capture("wizmulti-focused-typed");
    if (typed.phase !== "checkbox" || typed.steps === null) throw new Error("expected a wizard step");
    const otherFlipped: MultiSelectModel = {
      ...typed,
      steps: typed.steps.map((s) => (s.current ? s : { ...s, answered: !s.answered })),
    };
    expect(multiSelectIdentity(typed, otherFlipped)).toBe(false);
  });

  it("the field's presence and digit are part of identity", () => {
    const typed = capture("multi-focused-typed");
    if (typed.phase !== "checkbox" || typed.field === undefined) throw new Error("expected a field");
    const { field, ...withoutField } = typed;
    expect(multiSelectIdentity(typed, withoutField)).toBe(false);
    expect(multiSelectIdentity(typed, { ...typed, field: { ...field, n: 3 } })).toBe(false);
  });

  it("a model without a field (Muse's) compares exactly as it did", () => {
    const muse = (name: string) => detectCheckbox(fixtureLines(name))!;
    const plain = muse("muse--ask-toppings.txt");
    const checked = muse("muse--ask-toppings-checked.txt");
    expect(plain.phase === "checkbox" && plain.field).toBe(undefined);
    expect(multiSelectEquals(plain, muse("muse--ask-toppings.txt"))).toBe(true);
    expect(multiSelectIdentity(plain, muse("muse--ask-toppings.txt"))).toBe(true);
    expect(multiSelectEquals(plain, checked)).toBe(false);
    expect(multiSelectIdentity(plain, checked)).toBe(false);
  });
});

// Claude Code 2.1.339's ask form (claude--v2-1-339-select-multi-*--w120.txt, Herdr, 120 columns): an
// `Ask · Fruits` row in place of the stepper, `Submit` as the last row with no rule and no `Chat about
// this` under it, and a footer that names `Space to toggle` (pointer on an option) or `Enter to
// confirm` (pointer on the field or on Submit). Until this reader knew it, the phone drew no card.
describe("detectMultiSelect — the ask form (Claude Code 2.1.339)", () => {
  const ask = (state: string) => `claude--v2-1-339-select-multi-${state}--w120.txt`;
  const checkboxOf = (name: string) => {
    const model = detectMultiSelect(fixtureLines(name));
    if (model?.phase !== "checkbox") throw new Error(`${name}: expected the checkbox phase`);
    return model;
  };

  it("reads the open form as a pick-many question with three options, a field and Submit", () => {
    const model = checkboxOf(ask("open"));
    expect(model.question).toBe("Which fruits do you like?");
    expect(model.options).toEqual([
      { n: 1, label: "Apple", description: "Apple", checked: false },
      { n: 2, label: "Banana", description: "Banana", checked: false },
      { n: 3, label: "Cherry", description: "Cherry", checked: false },
    ]);
    expect(model.field).toMatchObject({ n: 4, text: "", checked: false, focused: false, pointer: "above" });
    expect(model.escape).toBeNull();
    expect(model.steps).toBeNull();
    expect(model.advanceLabel).toBe("Submit");
    expect(model.toggle).toBe("digit");
    expect(model.pointer).toBe("option");
  });

  it("starts the region at the `Ask · Fruits` row, the prompt echo above it stays raw", () => {
    const lines = fixtureLines(ask("open"));
    const region = detectMultiSelectRegion(lines)!;
    expect(lineText(lines[region.startLine]!).trim()).toBe("Ask · Fruits");
  });

  it("a digit's toggle reads as checked: Apple and Cherry ticked, Banana not", () => {
    const model = checkboxOf(ask("toggled"));
    expect(model.options.map((o) => [o.label, o.checked])).toEqual([
      ["Apple", true],
      ["Banana", false],
      ["Cherry", true],
    ]);
    // The ticks are transient state: the core signature is the open form's.
    expect(model.signature).toBe(checkboxOf(ask("open")).signature);
  });

  it("the pointer on the field reads `field` under the `Enter to confirm` footer, the same dialog", () => {
    const model = checkboxOf(ask("pointer-field"));
    expect(model.pointer).toBe("field");
    expect(model.field).toMatchObject({ n: 4, focused: true, pointer: "on", text: "" });
    expect(model.signature).toBe(checkboxOf(ask("toggled")).signature);
  });

  it("the pointer on Submit reads `advance`, the same dialog", () => {
    const model = checkboxOf(ask("pointer-submit"));
    expect(model.pointer).toBe("advance");
    expect(model.field?.pointer).toBe("below");
    expect(model.signature).toBe(checkboxOf(ask("toggled")).signature);
    expect(multiSelectIdentity(model, checkboxOf(ask("toggled")))).toBe(true);
  });

  it("no other grammar claims the form", () => {
    for (const state of ["open", "toggled", "pointer-field", "pointer-submit"]) {
      const lines = fixtureLines(ask(state));
      expect(detectPromptSelect(lines), state).toBeNull();
      expect(detectWizard(lines), state).toBeNull();
      expect(detectPreviewSelect(lines), state).toBeNull();
    }
  });

  // The refusals: the ask form's footer phrases are ordinary words, so each part of the form is needed.
  const edited = (state: string, from: string, to: string): StyledLine[] => {
    const text = fixtureText(ask(state));
    expect(text).toContain(from);
    return splitLines(parseAnsi(text.replace(from, to)));
  };

  it("bails with no `Ask ·` header under the rule", () => {
    expect(detectMultiSelect(edited("open", "\u001b[1mAsk\u001b[0m\u001b[38;2;153;153;153m · \u001b[0mFruits", "Fruits"))).toBeNull();
  });

  it("bails when a row has no checkbox (a single choice in the same form)", () => {
    expect(detectMultiSelect(edited("open", "[ ] Banana", "Banana"))).toBeNull();
  });

  it("bails with no Submit row above the footer", () => {
    expect(detectMultiSelect(edited("open", "\u001b[1mSubmit\u001b[0m", ""))).toBeNull();
  });

  it("bails with a rule between the options and the ask form's footer (a layout not seen)", () => {
    expect(detectMultiSelect(edited("open", "\u001b[1mSubmit\u001b[0m\n", `\u001b[1mSubmit\u001b[0m\n${"─".repeat(120)}`))).toBeNull();
  });

  it("bails under a footer that names neither phrase of the form", () => {
    expect(detectMultiSelect(edited("open", "Space to toggle", "Tab to switch"))).toBeNull();
  });
});

// The same form as one step of several questions (claude--v2358-ask-tabs-multi-*.txt): tabs in the title, `Next`
// as the last row, and a footer that a 56-column pane wraps.
describe("detectMultiSelect — the ask form as a step (Claude Code 2.1.358)", () => {
  it.each([
    ["option", "option", { focused: false, pointer: "above" }],
    ["field", "field", { focused: true, pointer: "on" }],
    ["advance", "advance", { focused: false, pointer: "below" }],
  ])("the pointer on the %s: the tabs, the ticks, the field and Next", (state, pointer, field) => {
    const model = detectMultiSelect(fixtureLines(`claude--v2358-ask-tabs-multi-${state}--w56.txt`));
    if (model?.phase !== "checkbox") throw new Error("expected the checkbox phase");
    expect(model.steps).toEqual([
      { label: "Phone app", answered: true, current: false },
      { label: "Toppings", answered: true, current: true },
      { label: "Notes place", answered: false, current: false },
      { label: "Close chat", answered: false, current: false },
    ]);
    expect(model.question).toBe("Which toppings?");
    expect(model.options).toEqual([
      { n: 1, label: "Ham", description: "Meat", checked: true },
      { n: 2, label: "Corn", description: "Sweet", checked: false },
      { n: 3, label: "Olives", description: "Salty", checked: true },
    ]);
    expect(model.field).toMatchObject({ n: 4, text: "2", checked: true, ...field });
    expect(model.advanceLabel).toBe("Next");
    expect(model.escape).toBeNull();
    expect(model.pointer).toBe(pointer);
  });
});
