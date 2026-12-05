import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type StyledLine } from "../blocks";
import { describeAdapterConformance } from "./conformance";
import { dshTuiAdapter } from "./dsh-tui";
import { detectApprovalRegion } from "./dsh-tui/approval";
import { detectPickerRegion } from "./dsh-tui/picker";
import { detectPlanReviewRegion } from "./dsh-tui/plan-review";
import { detectQuestionRegion } from "./dsh-tui/question";
import { menusEqual, menusSameIdentity } from "./menu-model";
import { multiSelectEquals, multiSelectIdentity } from "./multi-select-model";

const PANES_DIR = join(import.meta.dirname, "..", "..", "fixtures", "panes");

const loadText = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const loadLines = (name: string): StyledLine[] => splitLines(parseAnsi(loadText(name)));

const OWN_FIXTURES = [
  "dsh--v0202-approval--w200.txt",
  "dsh--v0202-approval--w80.txt",
  "dsh--v0202-approval-moved--w200.txt",
  "dsh--v0202-approval-moved--w80.txt",
  "dsh--v0202-effort-slider--w200.txt",
  "dsh--v0202-effort-slider--w80.txt",
  "dsh--v0202-effort-slider-moved--w200.txt",
  "dsh--v0202-effort-slider-moved--w80.txt",
  "dsh--v0202-permission-picker--w200.txt",
  "dsh--v0202-permission-picker--w80.txt",
  "dsh--v0202-permission-picker-moved--w200.txt",
  "dsh--v0202-permission-picker-moved--w80.txt",
  "dsh--v0202-plan-picker--w200.txt",
  "dsh--v0202-plan-picker--w80.txt",
  "dsh--v0202-plan-picker-moved--w200.txt",
  "dsh--v0202-plan-picker-moved--w80.txt",
  "dsh--v0202-plan-review--w200.txt",
  "dsh--v0202-plan-review-moved--w200.txt",
  "dsh--v0202-question-batch-1--w200.txt",
  "dsh--v0202-question-batch-1-moved--w200.txt",
  "dsh--v0202-question-batch-2--w200.txt",
  "dsh--v0202-question-multi--w200.txt",
  "dsh--v0202-question-multi-checked--w200.txt",
  "dsh--v0202-question-multi-moved--w200.txt",
  "dsh--v0202-question-single--w200.txt",
  "dsh--v0202-question-single--w80.txt",
  "dsh--v0202-question-single-moved--w200.txt",
  "dsh--v0202-question-single-moved--w80.txt",
] as const;

const ownSet = new Set<string>(OWN_FIXTURES);

const allDshFixtures = readdirSync(PANES_DIR)
  .filter((name) => name.startsWith("dsh--") && name.endsWith(".txt"))
  .toSorted();

const neutralFixtures = allDshFixtures.filter((name) => !ownSet.has(name));

const foreignFixtures = readdirSync(PANES_DIR)
  .filter((name) => /^(?:claude--|codex--|grok--|hermes--|kiro--|muse--|oc--|omp--|pi--)/.test(name) && name.endsWith(".txt"))
  .toSorted();

describeAdapterConformance(dshTuiAdapter, {
  ownFixtures: [...OWN_FIXTURES],
  foreignFixtures,
  neutralFixtures,
});

describe("dshTuiAdapter Tier-1 chrome, drafts, status and overlays", () => {
  it("reports composerReady true on idle, working, draft, launchpad and slash-palette panes", () => {
    for (const fixture of [
      "dsh--v0202-launchpad--w200.txt",
      "dsh--v0202-launchpad--w80.txt",
      "dsh--v0202-launchpad-draft--w200.txt",
      "dsh--v0202-idle--w200.txt",
      "dsh--v0202-idle--w80.txt",
      "dsh--v0202-working--w200.txt",
      "dsh--v0202-draft--w200.txt",
      "dsh--v0202-draft--w80.txt",
      "dsh--v0202-draft-multiline--w200.txt",
      "dsh--v0202-draft-wrapped--w200.txt",
      "dsh--v0202-draft-wrapped--w80.txt",
      "dsh--v0202-draft-pasted--w200.txt",
      "dsh--v0202-interrupted--w200.txt",
      "dsh--v0202-rewind-hint--w200.txt",
      "dsh--v0202-slash-palette--w200.txt",
      "dsh--v0202-slash-model--w200.txt",
      "dsh--v0202-slash-effort--w80.txt",
      "dsh--v0202-slash-plan--w80.txt",
    ]) {
      const lines = loadLines(fixture);
      expect(dshTuiAdapter.composerReady!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines), fixture).toBe(false);
      expect(dshTuiAdapter.modalOnScreen!(lines), fixture).toBe(false);
    }
  });

  it("reports overlayHoldsKeyboard true and composerReady false on overlays above the chat box", () => {
    for (const fixture of [
      "dsh--v0202-model-picker--w200.txt",
      "dsh--v0202-help--w200.txt",
      "dsh--v0202-help-page2--w200.txt",
      "dsh--v0202-rewind-confirm--w80.txt",
      "dsh--v0202-permission-picker--w200.txt",
      "dsh--v0202-plan-picker--w200.txt",
      "dsh--v0202-effort-slider--w200.txt",
    ]) {
      const lines = loadLines(fixture);
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.composerReady!(lines), fixture).toBe(false);
      expect(dshTuiAdapter.modalOnScreen!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.extractStatusLines(lines), fixture).toEqual([]);
      expect(dshTuiAdapter.extractInputDraft(lines), fixture).toBeNull();
    }
  });

  it("refuses a model picker over either composer, including a long model list", () => {
    const picker = loadText("dsh--v0202-model-picker--w200.txt");
    const launch = loadText("dsh--v0202-launchpad--w200.txt");
    const hint = picker.split("\n").find((row) => row.includes("Shift+Tab providers"))!;
    const centered = launch.replace(/^( +)╭/mu, (_, pad: string) => pad + hint + "\n" + pad + "╭");
    const tall = picker.replace(hint, [hint, ...Array<string>(28).fill("      Sample model")].join("\n"));
    for (const screen of [centered, tall]) {
      const lines = splitLines(parseAnsi(screen));
      expect(dshTuiAdapter.composerReady!(lines)).toBe(false);
      expect(dshTuiAdapter.composerPrompt!(lines)).toBeNull();
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines)).toBe(true);
    }
  });

  it("requires a dsh status row below an in-flow dialog before offering keys", () => {
    const capture = loadText("dsh--v0202-approval--w200.txt");
    const truncated = capture.slice(0, capture.indexOf("Esc reject") + "Esc reject".length);
    const lines = splitLines(parseAnsi(truncated));
    expect(detectApprovalRegion(lines)).toBeNull();
    expect(dshTuiAdapter.modalOnScreen!(lines)).toBe(false);
  });

  it("removes the Escape card when a shell prompt follows an old dialog", () => {
    const stale = loadText("dsh--v0202-approval--w200.txt").trimEnd() + "\n$ ";
    expect(dshTuiAdapter.modalOnScreen!(splitLines(parseAnsi(stale)))).toBe(false);
  });

  it("a quoted key hint above a draft cannot offer Escape", () => {
    const draft = loadText("dsh--v0202-draft--w80.txt");
    const quoted = draft.replace("  ╭─", "    Enter to confirm · Esc to exit\n  ╭─");
    expect(dshTuiAdapter.modalOnScreen!(splitLines(parseAnsi(quoted)))).toBe(false);
  });

  it("extracts drafts cleanly without the right-edge expand icon and ignores placeholders", () => {
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad--w80.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad-draft--w200.txt"))).toBe("hello collie");
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-idle--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-idle--w80.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-working--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-draft--w200.txt"))).toBe("collie composer draft probe");
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-draft--w80.txt"))).toBe("collie draft probe");
    for (const name of ["draft-multiline--w200", "draft-wrapped--w80", "draft-pasted--w200"]) {
      const lines = loadLines(`dsh--v0202-${name}.txt`);
      // A pane read cannot distinguish a soft wrap from a newline, or recover the hidden first rows.
      expect(dshTuiAdapter.extractInputDraft(lines), name).toBeNull();
      expect(dshTuiAdapter.buildBlocks(lines)[0]!.lines.map(lineText).join("\n"), name).toContain("⌸ ❯");
    }
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-slash-model--w200.txt"))).toBe("/model");
  });

  it("extracts status lines below the composer and strips the composer chrome from the mirror", () => {
    const idleLines = loadLines("dsh--v0202-idle--w200.txt");
    const status = dshTuiAdapter.extractStatusLines(idleLines).map((l) => lineText(l).trim());
    expect(status).toHaveLength(2);
    expect(status[0]).toMatch(/^10k\/1\.0M 1\.0%$/);
    expect(status[1]).toContain("DeepSeek-V4.1-Flash-1017");

    const blocks = dshTuiAdapter.buildBlocks(idleLines);
    expect(blocks).toHaveLength(1);
    const body = blocks[0]!.lines.map(lineText).join("\n");
    expect(body).toContain("● …");
    expect(body).not.toContain("⌸ ❯");
    expect(body).not.toContain("ctx 1.0%");

    const launchpadStatus = dshTuiAdapter.extractStatusLines(loadLines("dsh--v0202-launchpad--w200.txt")).map((l) => lineText(l).trim());
    expect(launchpadStatus).toHaveLength(1);
    expect(launchpadStatus[0]).toContain("DeepSeek-V4.1-Flash-1017");
  });

  it("provides a literal composerPrompt region when ready and null on overlays or plain shells", () => {
    const prompt = dshTuiAdapter.composerPrompt!(loadLines("dsh--v0202-draft--w80.txt"));
    expect(prompt).not.toBeNull();
    expect(prompt).toContain("⌸ ❯ collie draft probe");
    expect(prompt).toContain("╰──");
    expect(dshTuiAdapter.composerPrompt!(loadLines("dsh--v0202-model-picker--w200.txt"))).toBeNull();

    const shell = splitLines(parseAnsi("user@host:~/proj$ ls\nREADME.md\nuser@host:~/proj$ "));
    expect(dshTuiAdapter.composerReady!(shell)).toBe(false);
    expect(dshTuiAdapter.modalOnScreen!(shell)).toBe(false);
    expect(dshTuiAdapter.composerPrompt!(shell)).toBeNull();
  });
});

describe("dshTuiAdapter Tier-2 dialog detectors", () => {
  it("lifts ApprovalPanel at 200 and 80 cols with walk keys, subject, and mutation-sensitive coreSignature", () => {
    const before = detectApprovalRegion(loadLines("dsh--v0202-approval--w200.txt"));
    const after = detectApprovalRegion(loadLines("dsh--v0202-approval-moved--w200.txt"));
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(before!.model.family).toBe("permission");
    expect(before!.model.caption).toBe("Awaiting approval: bash");
    expect(before!.model.question).toBe("Allow this operation?");
    expect(before!.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Yes, allow once", ["Enter"]],
      ["No", ["Down", "Enter"]],
      ["Reject", ["Escape"]],
    ]);
    expect(after!.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Yes, allow once", ["Up", "Enter"]],
      ["No", ["Enter"]],
      ["Reject", ["Escape"]],
    ]);
    expect(before!.model.coreSignature).toBe(after!.model.coreSignature);
    expect(before!.model.signature).not.toBe(after!.model.signature);

    // Mutating the command text breaks both signature and coreSignature.
    const mutated = detectApprovalRegion(
      splitLines(parseAnsi(loadText("dsh--v0202-approval--w200.txt").replaceAll("printf probe", "rm -rf /tmp/x"))),
    );
    expect(mutated).not.toBeNull();
    expect(mutated!.model.coreSignature).not.toBe(before!.model.coreSignature);
    expect(mutated!.model.signature).not.toBe(before!.model.signature);
  });

  it("withholds approval when the command preview omits rows", () => {
    const capture = loadText("dsh--v0202-approval--w200.txt");
    const clipped = capture.replace("    Allow this operation?", "      … 2 more lines not shown\n    Allow this operation?");
    expect(detectApprovalRegion(splitLines(parseAnsi(clipped)))).toBeNull();
  });

  it("refuses a question without its submit key or with hidden checked answers", () => {
    const capture = loadText("dsh--v0202-question-multi-checked--w200.txt");
    for (const screen of [capture.replace("Enter submit", "Tab for details"), capture.replace("Selected 1", "Selected 2")]) {
      expect(detectQuestionRegion(splitLines(parseAnsi(screen)))).toBeNull();
    }
    const single = loadText("dsh--v0202-question-single--w200.txt");
    const ambiguous = single.replace("     ○ Blue", "     ● Blue");
    expect(detectQuestionRegion(splitLines(parseAnsi(ambiguous)))).toBeNull();
  });

  it("lifts single-select and multi-question AskUserQuestion panels and declines custom-input focus", () => {
    const single = detectQuestionRegion(loadLines("dsh--v0202-question-single--w200.txt"));
    const moved = detectQuestionRegion(loadLines("dsh--v0202-question-single-moved--w200.txt"));
    expect(single?.kind).toBe("prompt-select");
    expect(moved?.kind).toBe("prompt-select");
    if (single?.kind !== "prompt-select" || moved?.kind !== "prompt-select") throw new Error("expected prompt-select");
    expect(single.model.caption).toBe("Question: Color");
    expect(single.model.question).toBe("Pick a probe color");
    expect(single.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Red", ["Enter"]],
      ["Green", ["Down", "Enter"]],
      ["Blue", ["Down", "Down", "Enter"]],
      ["Cancel", ["Escape"]],
    ]);
    expect(single.model.coreSignature).toBe(moved.model.coreSignature);

    // Question 2/2 offers Esc for Previous question and Ctrl+C for Cancel batch.
    const q2 = detectQuestionRegion(loadLines("dsh--v0202-question-batch-2--w200.txt"));
    expect(q2?.kind).toBe("prompt-select");
    if (q2?.kind !== "prompt-select") throw new Error("expected prompt-select");
    expect(q2.model.caption).toBe("Question (2/2 · Step 2)");
    expect(q2.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["One", ["Enter"]],
      ["Two", ["Down", "Enter"]],
      ["Previous question", ["Escape"]],
      ["Cancel batch", ["ctrl+c"]],
    ]);

    // Focusing the inline custom-answer input declines to lift (falls back to Escape card).
    expect(detectQuestionRegion(loadLines("dsh--v0202-question-single-custom--w200.txt"))).toBeNull();
  });

  it("lifts multi-select AskUserQuestion with arrow-space choreography and stable identity across checks and moves", () => {
    const empty = detectQuestionRegion(loadLines("dsh--v0202-question-multi--w200.txt"));
    const checked = detectQuestionRegion(loadLines("dsh--v0202-question-multi-checked--w200.txt"));
    const moved = detectQuestionRegion(loadLines("dsh--v0202-question-multi-moved--w200.txt"));
    expect(empty?.kind).toBe("multi-select");
    expect(checked?.kind).toBe("multi-select");
    expect(moved?.kind).toBe("multi-select");
    if (empty?.kind !== "multi-select" || checked?.kind !== "multi-select" || moved?.kind !== "multi-select") {
      throw new Error("expected multi-select");
    }
    if (empty.model.phase !== "checkbox" || checked.model.phase !== "checkbox" || moved.model.phase !== "checkbox") {
      throw new Error("expected checkbox phase");
    }
    expect(empty.model.toggle).toBe("arrow-space");
    expect(empty.model.advanceKeys).toEqual(["Enter"]);
    expect(empty.model.escape).toEqual({ n: 0, label: "Cancel", keys: ["Escape"] });
    expect(empty.model.pointerRow).toBe(1);
    expect(empty.model.options.map((o) => [o.label, o.checked])).toEqual([
      ["Lint", false],
      ["Tests", false],
      ["Types", false],
    ]);
    expect(checked.model.pointerRow).toBe(1);
    expect(checked.model.options[0]!.checked).toBe(true);
    expect(moved.model.pointerRow).toBe(2);
    expect(moved.model.options[0]!.checked).toBe(true);

    // Same dialog signature across all three; checked flip changes multiSelectEquals/Identity,
    // while pure pointer move (checked -> moved) preserves both!
    expect(empty.model.signature).toBe(checked.model.signature);
    expect(checked.model.signature).toBe(moved.model.signature);
    expect(multiSelectEquals(empty.model, checked.model)).toBe(false);
    expect(multiSelectIdentity(empty.model, checked.model)).toBe(false);
    expect(multiSelectEquals(checked.model, moved.model)).toBe(true);
    expect(multiSelectIdentity(checked.model, moved.model)).toBe(true);
  });

  it("keeps decisions raw when the command or plan body is missing", () => {
    const approval = loadText("dsh--v0202-approval--w200.txt").replace(/    +printf probe[\s\S]*?(?=    Allow this operation\?)/u, "");
    const plan = loadText("dsh--v0202-plan-review--w200.txt").replace(/    Add a greeting line[\s\S]*?(?=    ❯ 1\. Approve)/u, "");
    expect(detectApprovalRegion(splitLines(parseAnsi(approval)))).toBeNull();
    expect(detectPlanReviewRegion(splitLines(parseAnsi(plan)))).toBeNull();
  });

  it.each(["plan-review", "plan-review-moved"])("declines the %s when text reaches the bottom of its scrolling viewport", (name) => {
    const capture = loadText(`dsh--v0202-${name}--w200.txt`);
    const full = capture.replace(/\n{4,}(?=    (?:❯ |  )1\. Approve)/u, name.endsWith("moved") ? "\n    Last visible line\n\n" : "\n    Last visible line\n\n\n");
    expect(detectPlanReviewRegion(splitLines(parseAnsi(full)))).toBeNull();
  });

  it("lifts PlanReviewPanel without mistaking numbered markdown steps for options and declines feedback focus", () => {
    const plan = detectPlanReviewRegion(loadLines("dsh--v0202-plan-review--w200.txt"));
    const moved = detectPlanReviewRegion(loadLines("dsh--v0202-plan-review-moved--w200.txt"));
    expect(plan).not.toBeNull();
    expect(moved).not.toBeNull();
    expect(plan!.model.family).toBe("plan");
    expect(plan!.model.caption).toBe("Plan review");
    expect(plan!.model.question).toBe("Approve this plan and leave plan mode?");
    expect(plan!.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Approve", ["Enter"]],
      ["Keep planning", ["Down", "Enter"]],
      ["Dismiss", ["Escape"]],
    ]);
    expect(plan!.model.subject?.map(lineText).join("\n")).toContain("1. Append a greeting sentence");
    expect(plan!.model.coreSignature).toBe(moved!.model.coreSignature);

    // Feedback focused declines cleanly -> unread-dialog Escape card.
    expect(detectPlanReviewRegion(loadLines("dsh--v0202-plan-review-feedback--w200.txt"))).toBeNull();
  });

  it("lifts /permission, /plan, and /effort overlays with bindTail and declines colour-only /model", () => {
    const perm = detectPickerRegion(loadLines("dsh--v0202-permission-picker--w80.txt"));
    const permMoved = detectPickerRegion(loadLines("dsh--v0202-permission-picker-moved--w80.txt"));
    expect(perm?.kind).toBe("prompt-select");
    expect(permMoved?.kind).toBe("prompt-select");
    if (perm?.kind !== "prompt-select" || permMoved?.kind !== "prompt-select") throw new Error("expected prompt-select");
    expect(perm.model.caption).toBe("Permission preset");
    expect(perm.model.bindTail).toBe(10);
    expect(perm.model.options.map((o) => [o.label, o.keys])).toEqual([
      ["Read-only", ["Up", "Enter"]],
      ["Workspace read/write ✓", ["Enter"]],
      ["Full access", ["Down", "Enter"]],
      ["Cancel", ["Escape"]],
    ]);
    expect(perm.model.coreSignature).toBe(permMoved.model.coreSignature);

    const plan = detectPickerRegion(loadLines("dsh--v0202-plan-picker--w200.txt"));
    const planMoved = detectPickerRegion(loadLines("dsh--v0202-plan-picker-moved--w200.txt"));
    expect(plan?.kind).toBe("prompt-select");
    expect(planMoved?.kind).toBe("prompt-select");
    if (plan?.kind !== "prompt-select" || planMoved?.kind !== "prompt-select") throw new Error("expected prompt-select");
    expect(plan.model.caption).toBe("Plan mode");
    expect(plan.model.bindTail).toBe(8);
    expect(plan.model.coreSignature).toBe(planMoved.model.coreSignature);

    const effort = detectPickerRegion(loadLines("dsh--v0202-effort-slider--w80.txt"));
    const effortMoved = detectPickerRegion(loadLines("dsh--v0202-effort-slider-moved--w80.txt"));
    expect(effort?.kind).toBe("menu");
    expect(effortMoved?.kind).toBe("menu");
    if (effort?.kind !== "menu" || effortMoved?.kind !== "menu") throw new Error("expected menu");
    expect(effort.model.title).toBe("Reasoning effort");
    expect(effort.model.nav.leftRight).toEqual({
      verb: "adjust",
      label: "Max",
    });
    expect(effortMoved.model.nav.leftRight?.label).toBe("Xhigh");
    expect(effortMoved.model.bindTail).toBe(8);
    expect(menusSameIdentity(effort.model, effortMoved.model)).toBe(true);
    expect(menusEqual(effort.model, effortMoved.model)).toBe(false);

    // Colour-only /model picker is never lifted.
    expect(detectPickerRegion(loadLines("dsh--v0202-model-picker--w200.txt"))).toBeNull();
  });
});
