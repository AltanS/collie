import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines, type StyledLine } from "../../blocks";
import { detectAutocompleteRegion } from "./autocomplete";
import { extractInputDraft, extractStatusLines, hasInputBox, inputBoxTail, namesAModalKey } from "./chrome";
import { draftCarriesSend } from "../../draft-match";
import { claudeAdapter, claudeBuildBlocks } from "./index";
import { lineText } from "./markers";
import { detectMarketplacesRegion } from "./marketplaces";
import { detectMenuRegion } from "./menu";
import { detectMultiSelectRegion } from "./multi-select";
import { detectPreviewSelectRegion } from "./preview-select";
import { detectPromptSelectRegion } from "./prompt-select";
import { detectWizardRegion } from "./wizard";

// The input box is found by its own frame (ADR 0048): the lowest bare bottom border, a "❯" line and a
// top border above it, then every row below accounted for. These tests pin the safety half of that
// design: a box is never reported while a modal owns the keyboard, however the screen is carved up.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const CLAUDE_FIXTURES = readdirSync(PANES_DIR)
  .filter((f) => f.startsWith("claude--") && f.endsWith(".txt"))
  .toSorted();
const POPUP_FIXTURES = [
  "claude--autocomplete-slash-long.txt",
  "claude--autocomplete-slash-short.txt",
  "claude--autocomplete-slash-clipped.txt",
];

function load(name: string): StyledLine[] {
  return splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
}
function fromTexts(texts: string[]): StyledLine[] {
  return splitLines(parseAnsi(texts.join("\n")));
}
function textRows(lines: StyledLine[]): string[] {
  const out = lines.map(lineText);
  while (out.length > 0 && out.at(-1)!.trim() === "") out.pop();
  return out;
}

const RULE = "─".repeat(40);
const box = (draft: string) => [RULE, `❯ ${draft}`, RULE];

function claimedByADialog(lines: StyledLine[]): boolean {
  return (
    detectPreviewSelectRegion(lines) !== null ||
    detectWizardRegion(lines) !== null ||
    detectMultiSelectRegion(lines) !== null ||
    detectPromptSelectRegion(lines) !== null ||
    detectMarketplacesRegion(lines) !== null ||
    detectMenuRegion(lines) !== null
  );
}

/** Claude Code's sign-in field (2.1.325 and 2.1.357), `/login` and the first run, empty, typed and pasted (fixtures README). */
const SIGN_IN = [
  "claude--v2325-login-console-url--w61.txt",
  "claude--v2325-login-console-url-pasted--w61.txt",
  "claude--v2325-login-url--w61.txt",
  // `/login` opened inside a running conversation, in a wide pane (2026-11-16): transcript rows above the panel.
  "claude--v2325-login-url-in-session--w220.txt",
  "claude--v2325-login-url-typed--w120.txt",
  "claude--v2325-login-url-typed--w61.txt",
  // The first run (an empty config folder): the same field with no rule, no title and no footer,
  // a long text wrapped under its label (profiles/claude.json, `secret.wrap`).
  "claude--v2325-first-run-console-url--w61.txt",
  "claude--v2325-first-run-url--w120.txt",
  "claude--v2325-first-run-url--w40.txt",
  "claude--v2325-first-run-url--w61.txt",
  // A bridge-made account folder in fullscreen mode: a hint row between the address and the field.
  "claude--v2325-first-run-url-fullscreen--w120.txt",
  "claude--v2325-first-run-url-fullscreen--w200.txt",
  "claude--v2325-first-run-url-fullscreen--w219.txt",
  "claude--v2325-first-run-url-fullscreen--w61.txt",
  "claude--v2325-first-run-url-fullscreen--w80.txt",
  "claude--v2325-first-run-url-pasted--w120.txt",
  "claude--v2325-first-run-url-pasted--w61.txt",
  "claude--v2325-first-run-url-typed--w40.txt",
  "claude--v2325-first-run-url-typed--w61.txt",
  // Claude Code 2.1.357 (issue 961): the prompt on a row of its own under the label, a footer on both screens.
  "claude--v2357-first-run-url--w120.txt",
  "claude--v2357-first-run-url--w40.txt",
  "claude--v2357-first-run-url--w61.txt",
  "claude--v2357-first-run-url-pasted--w61.txt",
  "claude--v2357-first-run-url-typed--w61.txt",
  "claude--v2357-login-console-url--w61.txt",
  "claude--v2357-login-url--w120.txt",
  "claude--v2357-login-url--w40.txt",
  "claude--v2357-login-url--w61.txt",
  "claude--v2357-login-url-pasted--w40.txt",
  "claude--v2357-login-url-pasted--w61.txt",
  "claude--v2357-login-url-typed--w61.txt",
];

describe("parity with the old walk on the real corpus", () => {
  // Measured against the walk this replaced, on every Claude capture: the same 17 screens have a box,
  // the rest are refused. The one addition is the hand-built clipped-popup screen, the bug itself.
  const BOXES = new Set([
    // 2.1.336, the file mention proofs (ADR 0208): a live box with text, the @ list under it or gone.
    "claude--v2-1-336-at-ends-on-form--w120.txt",
    "claude--v2-1-336-at-ends-on-form-spaced--w120.txt",
    "claude--v2-1-336-at-ends-on-form-spaced-space--w120.txt",
    "claude--v2-1-336-at-ends-on-form-space--w120.txt",
    "claude--v2-1-336-at-picked--w120.txt",
    "claude--v2-1-336-at-picked-spaced--w120.txt",
    "claude--v2-1-336-at-popup--w120.txt",
    "claude--v2-1-336-at-popup--w60.txt",
    "claude--v2-1-336-at-start--w120.txt",
    "claude--v2-1-336-at-start-space--w120.txt",
    // herdr-core captures (M78 spec 04), plain text: the box is found by its rules alone.
    "claude--v21314-core-draft--w120.txt",
    "claude--v21314-core-draft--w60.txt",
    "claude--v21314-core-draft-two-paragraphs--w120.txt",
    "claude--v21314-core-idle--w120.txt",
    "claude--v21314-core-idle--w60.txt",
    "claude--v21314-core-slash-list--w120.txt",
    "claude--v21314-core-working--w120.txt",
    "claude--autocomplete-slash-clipped.txt",
    "claude--autocomplete-slash-long.txt",
    "claude--autocomplete-slash-short.txt",
    "claude--done.txt",
    "claude--draft-footer-empty.txt",
    "claude--draft-footer-single.txt",
    "claude--draft-footer-wrapped.txt",
    // Claude Code 2.1.293's POINTED agents-footer row (`❯ ◯ …`): step 1 of the walk steps over it,
    // and the box is kept because `steppedMarksAreOwned` now owns a mark the peeled footer run
    // draws. Before that it was the one capture where a live box read as no box at all.
    "claude--footer-pointed-agent.txt",
    "claude--draft-paste-placeholder.txt",
    "claude--draft-paste-split-partial.txt",
    "claude--draft-paste-split-tail.txt",
    "claude--draft-wrapped.txt",
    "claude--fresh-idle.txt",
    "claude--ghost-suggestion.txt",
    "claude--ghost-typed-over.txt",
    // Claude Code 2.1.287 default footer: "esc to interrupt" mid-turn and "↓ to manage" with a
    // background task are the composer's own status hints, not a modal's keys.
    "claude--idle-background-shell.txt",
    "claude--menu-model-picker-dismissed.txt",
    "claude--model-alias.txt",
    "claude--rename-resolved.txt",
    "claude--send-inflight.txt",
    // Claude Code 2.1.283 drafts holding a pasted rule and a pasted shell prompt: an indented row
    // inside the frame is draft text (ADR 0048 addendum 2026-09-26).
    "claude--v2283-draft-prompt.txt",
    "claude--v2283-draft-rule.txt",
    // Claude Code 2.1.312: a two-paragraph draft whose upload path stays text on its own row (lab 2026-10-30).
    "claude--v2312-draft-upload-path--w100.txt",
    // Claude Code 2.1.312: a fresh empty box with the usage row under its footer (live check 2026-10-30).
    "claude--v2312-weekly-limit-row--w120.txt",
    // Claude Code 2.1.317 with verbose on: the token-count row under a Heads up notice, an empty box beneath (PR 668).
    "claude--v2317-verbose-tokens-notice-idle--w154.txt",
    // Claude Code 2.1.317: the rating survey over the right-aligned `N% until auto-compact` row (issue 705), styled and plain.
    "claude--v2317-survey-context-row--w160.txt",
    "claude--v2317-survey-context-row-plain--w160.txt",
    // Claude Code 2.1.317 with the next-steps plugin: a ghost suggestion in the box, the cursor on its first letter (discussion 659).
    "claude--v2317-next-steps-suggestions-empty-box--w100.txt",
    "claude--v2317-next-steps-suggestions-one-line-draft--w100.txt",
    "claude--v2317-next-steps-suggestions-dismissed--w100.txt",
    // Claude Code 2.1.283 after the `/plugin` Marketplaces tab applied an update: the menu closed and
    // the chat holds "✔ Updated 1 marketplace" above an ordinary box, in both renderers.
    "claude--v2283-fullscreen-plugin-marketplaces-updated--w120.txt",
    "claude--v2283-fullscreen-plugin-marketplaces-updated--w40.txt",
    "claude--v2283-fullscreen-plugin-marketplaces-updated--w82.txt",
    "claude--v2283-plugin-marketplaces-updated--w120.txt",
    "claude--v2283-plugin-marketplaces-updated--w40.txt",
    "claude--v2283-plugin-marketplaces-updated--w82.txt",
    "claude--v2301-hold-subagent.txt",
    // The agents panel under the box (incident 2026-10-16): the panel is the footer, and the mode
    // row's "↓ to view" is the composer's own hint.
    "claude--v2301-fork-running-main-idle.txt",
    "claude--v2301-synth-agents-panel.txt",
    "claude--v2301-synth-agents-panel-walk-fails.txt",
    "claude--v2301-lab-agents-panel-empty.txt",
    "claude--v2301-lab-agents-panel-draft.txt",
    "claude--v2301-lab-agents-panel-more.txt",
    "claude--v2301-lab-agents-panel-tasks-pill.txt",
    "claude--v2301-lab-agents-panel-focused.txt",
    "claude--v2322-macos-agents-panel-idle--w80.txt",
    "claude--v2322-macos-agents-panel-focused--w80.txt",
    "claude--v2322-macos-agents-panel-working--w80.txt",
    "claude--v2301-idle.txt",
    "claude--v2301-done-shell-running--w100.txt",
    "claude--v2301-idle-after-turn--w100.txt",
    // Claude Code 2.1.309 after Escape and after a refused permission (live rerun 2026-10-23).
    "claude--v2-1-309-interrupted--w120.txt",
    "claude--v2-1-309-permission-denied--w120.txt",
    // The same in a fresh session under the fullscreen TUI (second live pass).
    "claude--v2-1-309-interrupted-fresh-session--w120.txt",
    "claude--v2-1-309-permission-denied-fresh-session--w120.txt",
    "claude--v2-1-309-stopped-prompt-restored--w120.txt",
    // Claude Code 2.1.310 turns under a wrapped prompt echo (live 2026-10-25): the box stands under it.
    "claude--v2-1-310-working-echo-bullets--w120.txt",
    "claude--v2-1-310-working-echo-numbered--w120.txt",
    "claude--v2-1-310-working-echo-one-line--w120.txt",
    "claude--v2301-queued-taken--w100.txt",
    "claude--v2301-spinner-no-timer--w100.txt",
    "claude--v2301-usage-panel-over-box--w40.txt",
    "claude--v2301-usage-panel-over-box--w82.txt",
    "claude--v2301-working-draft--w100.txt",
    "claude--v2301-working-queued-message--w100.txt",
    "claude--v2301-working-quiet--w100.txt",
    // Claude Code 2.1.302's slash list under a box holding `/model` (reconstructed from a masked field
    // capture): the box stands, as in the older autocomplete captures above.
    "claude--v2302-slash-model-list--w119.txt",
    // The same list drawn over the box on a tall pane (captured, lane 8788): the box and statusline stand.
    "claude--v2302-slash-model-list-above--w119.txt",
    // The list under the box on the harness lab's 120 x 40 tmux pane (captured 2026-10-17): it scrolls
    // the screen up, and the box stands.
    "claude--v2302-slash-effort-list--w120--h40.txt",
    "claude--v2302-slash-model-list--w120--h40.txt",
    "claude--v2302-heads-up-above-box--w142.txt",
    // The Heads up follow-ups, 2.1.304 (derived): the box stands under each.
    "claude--v2304-heads-up-dismissed--w135.txt",
    "claude--v2304-heads-up-dismissed--w65.txt",
    "claude--v2304-heads-up-dismissed-after-explain--w65.txt",
    "claude--v2304-heads-up-explained--w135.txt",
    "claude--v2304-heads-up-explained--w65.txt",
    // The notice over the agents panel at 69 columns (derived from a bridge read): the box stands.
    "claude--v2302-notice-over-agents-panel--w69.txt",
    // The fix rig's Herdr pane, 120 x 36 (captured 2026-10-17): a screen whose rows reach the bottom
    // with an empty box, and the same pane with the list under a box holding `/model`; the box stands.
    "claude--v2302-idle-full-screen--w120--h36.txt",
    "claude--v2302-slash-model-list-padded--w120--h36.txt",
    "claude--v2302-turn-ended-yn--w119.txt",
    "claude--v2302-turn-ending-stop-hooks--w119.txt",
    "claude--v2302-working-agents-panel--w119.txt",
    "claude--v2302-working-list-echo--w119.txt",
    // A session name in the top edge (lane 8788, 2026-10-19): the titled edge is the box's edge.
    "claude--v2303-titled-edge-draft--w160.txt",
    "claude--v2303-titled-edge-idle--w160.txt",
    "claude--v2303-titled-edge-survey--w160.txt",
    "claude--v2303-titled-edge-working--w160.txt",
    // The survey's transcript question, 2.1.306 (captured 2026-10-21): the box stands under it.
    "claude--v2306-transcript-survey--w153.txt",
    // The two survey questions on a narrow pane (2.1.332 at 54 columns, 2.1.353 at 69): the box stands under them.
    "claude--v2332-survey-cut-gap-row--w54.txt",
    "claude--v2353-transcript-survey-wrapped-head--w69.txt",
    "claude--v2307-auth-refresh-before-output--w61.txt",
    "claude--v2307-auth-refresh-output--w61.txt",
    "claude--v2309-auth-refresh-locked--w120.txt",
    "claude--v2309-auth-refresh-locked--w52.txt",
    "claude--v2309-auth-refresh-locked--w80.txt",
    "claude--v2309-auth-refresh-output--w40.txt",
    "claude--v2309-auth-refresh-output--w52.txt",
    "claude--v2309-auth-refresh-output--w64.txt",
    "claude--v2309-auth-refresh-output--w120.txt",
    "claude--v2310-auth-refresh-before-output-spinner--w52.txt",
    "claude--v2310-auth-refresh-output-spinner--w52.txt",
    "claude--v2310-auth-refresh-output-spinner-timer--w52.txt",
    // Remote Control on, 2.1.319: the lone `/rc` row is the last statusline row, and the box stands.
    "claude--v2319-rc-footer-idle--w100.txt",
    // Claude Code 2.1.323 with Remote Control on (lab 2026-11-13): the pill `/rc active` right-aligned on the mode
    // row or on a row of its own, and the box stands. Also the same idle box with Remote Control off, and the
    // whole slash list under the box, as on the herdr-core capture of 2.1.314.
    "claude--v2323-rc-off-idle--w100.txt",
    "claude--v2323-rc-on-draft--w100.txt",
    "claude--v2323-rc-on-idle-joined--w100.txt",
    "claude--v2323-rc-on-idle-notice--w100.txt",
    "claude--v2323-rc-on-idle-usage--w100.txt",
    "claude--v2323-rc-on-running--w100.txt",
    "claude--v2323-rc-on-slash-list--w100.txt",
    // A draft taller than the box (2.1.331): the `↑ 5 more` edge stands where the `❯` row would be.
    "claude--v2331-draft-scrolled-up--w59.txt",
    // A select dialog drawn over the live box (2.1.348's auto mode setup prompt): the box stays on screen under
    // it. The dialog holds the keys, which harness/claude/dialog-over-box.ts reads; the box is still a box.
    "claude--v2348-dialog-over-box--w57.txt",
    "claude--v2348-dialog-over-box-statusline--w119.txt",
    "claude--v2348-dialog-over-box-statusline-moved--w119.txt",
    "claude--v2351-dialog-over-box-six-rows-under--w94.txt",
    // Claude Code 2.1.333's agents panel (lab 2026-12-01, issue 885): under the box with no, an empty or a slow
    // statusline, and a fresh box before a slow statusline prints. An agent's own view opened from the panel has a
    // box of its own (issue 879); with the focus in that box or on the panel's `❯ ◯ main` row this walk finds none.
    "claude--v2-1-333-agents-panel-statusline-gap--w120.txt",
    "claude--v2-1-333-agents-panel-statusline-gap-tick--w120.txt",
    "claude--v2-1-333-agents-panel-statusline-gap--w82.txt",
    "claude--v2-1-333-agents-panel-statusline-gap--w40.txt",
    "claude--v2-1-333-agents-panel-no-statusline--w120.txt",
    "claude--v2-1-333-agents-panel-no-statusline--w82.txt",
    "claude--v2-1-333-agents-panel-slow-statusline--w120.txt",
    "claude--v2-1-333-agents-panel-slow-statusline--w82.txt",
    "claude--v2-1-333-statusline-not-drawn--w120.txt",
    "claude--v2-1-333-agent-view--w120.txt",
    "claude--v2-1-333-agent-view--w82.txt",
    // The panel focused (`❯ ● main`) on the rule, and issue 885's 2.1.325 layout (the report's shape, neutral words).
    "claude--v2-1-333-agents-panel-focused--w120.txt",
    "claude--v2-1-325-agents-panel-statusline-gap--w165.txt",
    "claude--working-esc-to-interrupt.txt",
    "claude--working.txt",
    // Claude Code 2.1.325 `/login` (2026-11-15): the sign-in field is a box of its own layout
    // (profiles/claude.json, `secret`), from the panel's rule to the end of the screen.
    ...SIGN_IN,
  ]);

  it.each(CLAUDE_FIXTURES)("%s", (name) => {
    expect(hasInputBox(load(name))).toBe(BOXES.has(name));
  });
});

describe("canary: Claude replaces the box with a modal", () => {
  it.each(CLAUDE_FIXTURES)("%s: a screen a dialog grammar claims has no box", (name) => {
    const lines = load(name);
    if (claimedByADialog(lines)) expect(hasInputBox(lines)).toBe(false);
  });

  it("the canary is not vacuous", () => {
    expect(CLAUDE_FIXTURES.filter((name) => claimedByADialog(load(name))).length).toBeGreaterThan(20);
  });
});

describe("a stale box above a live dialog is never the composer", () => {
  const DIALOGS = CLAUDE_FIXTURES.filter((name) => claimedByADialog(load(name)));

  it.each(DIALOGS)("%s with an echoed box triple above it", (name) => {
    const original = load(name);
    const kinds = claudeBuildBlocks(original).map((b) => b.kind);
    const lines = fromTexts(["● earlier turn", ...box("please run the migration"), "", ...textRows(original)]);
    expect(hasInputBox(lines)).toBe(false);
    expect(extractInputDraft(lines)).toBeNull();
    // The dialog grammars still read the full screen: the same interactive block comes back.
    expect(claudeBuildBlocks(lines).map((b) => b.kind).at(-1)).toBe(kinds.at(-1));
  });

  // The specific dialog grammars also run over the whole screen before a box is reported. On today's
  // corpus they never decide alone: every dialog is already refused by a frame mark in the tail or by
  // its footer row. They stay as the independent layer, for a dialog whose rows carry neither.
  it("a select dialog directly under a box: its footer row refuses it", () => {
    const lines = fromTexts([...box("old"), "  1. Yes", "  2. No", "Enter to select · ↑/↓ to navigate · Esc to cancel"]);
    expect(hasInputBox(lines)).toBe(false);
  });
});

describe("the box is the lowest frame on screen, and its tail holds no frame mark", () => {
  it("two boxes: the lower one is the composer", () => {
    const lines = fromTexts(["● earlier", ...box("stale echo"), "● later", ...box("live draft"), "[Opus 5] ~/src"]);
    expect(extractInputDraft(lines)).toBe("live draft");
  });

  it.each([
    ["a bare border", [RULE]],
    ["a second box's labelled top border and prompt", [`${"─".repeat(20)} session ${"─".repeat(4)}`, "❯ next"]],
    ["a ❯ prompt line", ["❯ 1. Yes"]],
  ])("a tail holding %s refuses the box", (_label, rows) => {
    expect(hasInputBox(fromTexts([...box("draft"), "status", ...rows, "more"]))).toBe(false);
  });

  it.each([
    ["a pointer glyph mid-row", "  Opus ❯ Sonnet"],
    ["a non-box rule", "╌╌╌╌╌╌╌╌╌╌"],
    ["a stepper header", "←  ☒ Scope  ☐ Workflow  ✔ Submit  →"],
    ["a numbered option", "  2. No, and tell Claude what to do"],
    ["a single key hint", "Esc to cancel"],
    ["a key-hint footer", "Enter to set as default · Esc to cancel"],
  ])("an unknown tail holding %s refuses the box", (_label, row) => {
    const filler = Array.from({ length: 9 }, (_, i) => `row ${i} of something`);
    expect(hasInputBox(fromTexts([...box("draft"), ...filler, row]))).toBe(false);
    // Control: the same tail without that row is an ordinary unknown tail, and the box is found.
    expect(hasInputBox(fromTexts([...box("draft"), ...filler]))).toBe(true);
  });
});

describe("shell mode paints the prompt row with a bang", () => {
  // Claude's shell (`!`) mode puts `!` where `❯` normally stands. Only step 2 of ADR 0048 learned
  // it, so the frame closes on that row and the composer is live again (M34 spec 06).
  it.each(["claude-lab--mode-bash--w40.txt", "claude-lab--mode-bash--w82.txt"])(
    "%s: shell mode reports a live box, the command as the draft and a statusline tail",
    (name) => {
      const lines = load(name);
      expect(hasInputBox(lines)).toBe(true);
      expect(extractInputDraft(lines)).toBe("ls -1 src | head -3");
      expect(inputBoxTail(lines)).toBe("statusline");
      // The mode stays visible: a reply here runs as a shell command, and the screen's own hint row
      // is what says so.
      expect(extractStatusLines(lines).map((r) => lineText(r).trim())).toContain("! for shell mode");
    },
  );

  it("shell mode's bang is chrome, so it never reaches the draft", () => {
    expect(extractInputDraft(fromTexts([RULE, "! ls -1 src", RULE]))).toBe("ls -1 src");
  });

  it("memory mode is untouched: its marker is still the chevron and the hash is typed content", () => {
    const lines = load("claude-lab--mode-memory--w82.txt");
    expect(hasInputBox(lines)).toBe(true);
    expect(extractInputDraft(lines)).toBe("# remember the lab uses fake commands");
  });

  it("a bang-led transcript row below the box is not a frame mark", () => {
    // Step 1 stayed chevron-only on purpose: shell mode's bang only ever appears INSIDE the frame.
    const lines = fromTexts(["● earlier turn", ...box("draft"), "! this is ordinary prose"]);
    expect(hasInputBox(lines)).toBe(true);
    expect(extractInputDraft(lines)).toBe("draft");
  });
});

describe("the completion popup's pointer row does not hide the box (Claude Code 2.1.291)", () => {
  // 2.1.291 paints the selected popup entry as "  ❯ /model …". Step 1 steps over a "❯"-led row and
  // used to keep the box only under a statusline tail, so on these six captures, each taller than
  // MAX_STATUS_LINES, the box was refused and `composerReady` read false while a slash command was
  // typed. The row is now kept as the popup's own pointer, and only that row.
  it.each([
    ["claude-lab--popup-slash-all--w40.txt", "/"],
    ["claude-lab--popup-slash-all--w82.txt", "/"],
    ["claude-lab--popup-slash-all--w82--h30.txt", "/"],
    ["claude-lab--popup-slash-mo--w82.txt", "/mo"],
    ["claude-lab--popup-slash-model-exact--w82.txt", "/model"],
    ["claude-lab--working-popup-open--w82.txt", "/ref"],
  ])("%s: the box stands under the popup", (name, draft) => {
    const lines = load(name);
    expect(claudeAdapter.composerReady?.(lines)).toBe(true);
    expect(inputBoxTail(lines)).toBe("autocomplete");
    expect(extractInputDraft(lines)).toBe(draft);
  });
});

describe("a bang is a prompt row only with a separator", () => {
  it.each([
    ["a bang glued to a word", "!important"],
    ["a bang glued to an operator", "!= null"],
    ["a doubled bang", "!! rerun"],
  ])("%s inside a frame is not a prompt row", (_label, row) => {
    expect(hasInputBox(fromTexts([RULE, row, RULE]))).toBe(false);
    expect(extractInputDraft(fromTexts([RULE, row, RULE]))).toBeNull();
  });

  it("a bang alone on the row is a prompt row: shell mode with nothing typed yet", () => {
    expect(hasInputBox(fromTexts([RULE, "!", RULE]))).toBe(true);
  });
});

describe("a statusline row shaped like a frame mark", () => {
  // A statusline is a user command's output. A starship-style prompt opens with "❯", and a separator
  // can look like a labelled rule. Inside a bounded statusline run under a bare border, neither is a
  // frame mark.
  it.each([
    ["a ❯-led starship row", "❯ ~/src on main [Opus 5] 3%"],
    ["a labelled-rule row", "─ main ─────"],
  ])("%s under the box: the box and its draft are found", (_label, row) => {
    const lines = fromTexts(["● earlier", ...box("draft"), row, "  ← for agents"]);
    expect(hasInputBox(lines)).toBe(true);
    expect(inputBoxTail(lines)).toBe("statusline");
    expect(extractInputDraft(lines)).toBe("draft");
  });

  it("a select dialog's numbered ❯ pointer under an old box refuses", () => {
    expect(hasInputBox(fromTexts([...box("old"), "❯ 1. Yes", "  2. No"]))).toBe(false);
  });

  it("a stale box above a permission dialog refuses", () => {
    const lines = fromTexts([
      ...box("old"),
      "",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. Yes, and don't ask again this session",
      "  3. No, and tell Claude what to do differently (esc)",
      "",
      "Esc to cancel",
    ]);
    expect(hasInputBox(lines)).toBe(false);
  });

  it("a ❯-led row in an unknown tail refuses", () => {
    const filler = Array.from({ length: 9 }, (_, i) => `row ${i} of something`);
    expect(hasInputBox(fromTexts([...box("draft"), "❯ ~/src on main", ...filler]))).toBe(false);
  });

  it("a ❯-led row further than the statusline bound below the border refuses", () => {
    const filler = Array.from({ length: 8 }, (_, i) => `row ${i}`);
    expect(hasInputBox(fromTexts([...box("draft"), ...filler, "❯ ~/src on main"]))).toBe(false);
  });
});

describe("a statusline-shaped tail still carries no menu", () => {
  it("a select dialog under an old box, split by a blank above its footer, refuses", () => {
    const lines = fromTexts([
      ...box("old"),
      "▔".repeat(40),
      " Select model",
      "   1. Opus",
      "   2. Sonnet",
      "",
      " Enter to set as default · Esc to cancel",
    ]);
    expect(hasInputBox(lines)).toBe(false);
    expect(extractInputDraft(lines)).toBeNull();
  });

  it("no statusline row in the Claude corpus names a menu key or a numbered option", () => {
    let rows = 0;
    for (const name of CLAUDE_FIXTURES) {
      const lines = load(name);
      if (inputBoxTail(lines) !== "statusline") continue;
      for (const row of extractStatusLines(lines).map(lineText)) {
        rows++;
        expect(namesAModalKey(row), `${name}: ${row}`).toBe(false);
        expect(/^\s*(?:❯\s*)?\d+\.\s+\S/.test(row), `${name}: ${row}`).toBe(false);
      }
    }
    expect(rows).toBeGreaterThan(10);
  });
});

describe("the search is bounded to the screen's final region", () => {
  // MAX_TAIL_LINES is the popup's own cap (60): every tail the old locator accepted fits inside it.
  const tail = (n: number) => Array.from({ length: n }, (_, i) => `build line ${i}`);

  it("60 rows under the box: found", () => {
    expect(hasInputBox(fromTexts(["● earlier", ...box("draft"), ...tail(60)]))).toBe(true);
  });

  it("61 rows under the box: not the live box", () => {
    expect(hasInputBox(fromTexts(["● earlier", ...box("draft"), ...tail(61)]))).toBe(false);
  });
});

describe("invariant: rows appended below a box never change the box or its draft", () => {
  const BOX_FIXTURES = CLAUDE_FIXTURES.filter((name) => hasInputBox(load(name)));
  const neutral = (n: number) => Array.from({ length: n }, (_, i) => `  compiled module ${i} in ${i * 7}ms`);
  // The one class the invariant does not hold on, by design. A capture whose own tail carries a
  // "❯"-led row keeps its box only while the walk can NAME the run that row belongs to — the
  // statusline, or the background-agents footer it peeled. Rows appended below the footer push its
  // blank separator past MAX_FOOTER_LINES, the tail turns `unknown`, and an unknown tail holding a
  // "❯" mark refuses: the rule pinned by "a ❯-led row in an unknown tail refuses" above. The stall
  // that follows is this module's designed failure mode (a false refusal, never a blind keystroke),
  // and the capture's own test below pins both halves of the bound.
  // The focused agents panel of 2.1.301 ("❯ ● main", lab 2026-10-16) is the same class, and so is
  // 2.1.302's slash list, whose pointer row ("  ❯ /model") stands in the tail under the box (the
  // reconstructed field screen, the two harness lab captures and the fix rig's capture).
  const POINTER_TAILS = {
    "claude--footer-pointed-agent.txt": true,
    "claude--v2301-lab-agents-panel-focused.txt": true,
    "claude--v2322-macos-agents-panel-focused--w80.txt": true,
    "claude--v2302-slash-model-list--w119.txt": true,
    "claude--v2302-slash-effort-list--w120--h40.txt": true,
    "claude--v2302-slash-model-list--w120--h40.txt": true,
    "claude--v2302-slash-model-list-padded--w120--h36.txt": true,
    // 2.1.314's whole slash list on herdr-core (M78 spec 04): `  ❯ /add-dir` stands in the tail.
    "claude--v21314-core-slash-list--w120.txt": true,
    // 2.1.323's whole slash list with Remote Control on, the same shape.
    "claude--v2323-rc-on-slash-list--w100.txt": true,
    // 2.1.333's agent view (issue 879): the panel under the agent's box holds `❯ ● general-purpose`.
    "claude--v2-1-333-agent-view--w120.txt": true,
    "claude--v2-1-333-agent-view--w82.txt": true,
    // 2.1.333's focused panel: `❯ ● main` under the box, the 2.1.301 class.
    "claude--v2-1-333-agents-panel-focused--w120.txt": true,
  } satisfies Record<string, true>;

  it.each(BOX_FIXTURES.filter((name) => !Object.hasOwn(POINTER_TAILS, name) && !SIGN_IN.includes(name)))("%s", (name) => {
    const base = textRows(load(name));
    const draft = extractInputDraft(fromTexts(base));
    for (const n of [1, 3, 8, 9, 20]) {
      const lines = fromTexts([...base, ...neutral(n)]);
      expect(hasInputBox(lines), `${n} rows`).toBe(true);
      expect(extractInputDraft(lines), `${n} rows`).toBe(draft);
    }
  });

  // The other class, also by design: the sign-in field runs to the end of the screen, since Claude draws
  // nothing under its `Esc to cancel` (`/login`) or its field (the first run). A row under it is not that
  // screen, and no box is the safe read.
  it.each(SIGN_IN)("%s: a row under the sign-in field leaves no box", (name) => {
    const base = textRows(load(name));
    expect(hasInputBox(fromTexts(base))).toBe(true);
    for (const n of [1, 3, 8]) expect(hasInputBox(fromTexts([...base, ...neutral(n)])), `${n} rows`).toBe(false);
  });

  it("the pointed-footer tail holds inside the footer bound, and refuses past it", () => {
    const name = "claude--footer-pointed-agent.txt";
    const base = textRows(load(name));
    const draft = extractInputDraft(fromTexts(base));
    expect(draft).toBe("the agents footer hides the input box");
    for (const n of [1, 3]) {
      const lines = fromTexts([...base, ...neutral(n)]);
      expect(hasInputBox(lines), `${n} rows`).toBe(true);
      expect(extractInputDraft(lines), `${n} rows`).toBe(draft);
    }
    // Past the bound the pointer's run can no longer be named, so the walk fails closed.
    for (const n of [8, 9, 20]) {
      expect(hasInputBox(fromTexts([...base, ...neutral(n)])), `${n} rows`).toBe(false);
    }
    // Control: the very same screen without the pointer glyph keeps its box past the bound (it is an
    // ordinary `unknown` tail then, and unknown tails without a frame mark are tolerated).
    const noPointer = base.map((row) => (row.startsWith("❯ ◯") ? `  ${row.slice(2)}` : row));
    expect(hasInputBox(fromTexts([...noPointer, ...neutral(8)]))).toBe(true);
  });
});

describe("property: popup mutations never hide the box", () => {
  // A small seeded generator, so a failure names a reproducible case.
  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }

  const ENTRY = /^ {2}([/…]\S+)( {2,})(\S.*)$/;

  function mutate(rows: string[], column: number, next: () => number): string[] {
    const out: string[] = [];
    for (const row of rows) {
      const entry = ENTRY.exec(row);
      const roll = next();
      if (entry !== null && roll < 0.2) {
        // Clip the name from the left, keeping the column: "/typescript:x" → "…ypescript:x".
        const name = entry[1]!;
        const cut = Math.min(name.length - 2, 1 + Math.floor(next() * 6));
        out.push(`  …${name.slice(cut + 1).padEnd(name.length - 1)}${entry[2]}${entry[3]}`);
      } else if (roll < 0.35 && row.trim().length > 8) {
        // Clip the description with a trailing ellipsis.
        out.push(`${row.slice(0, Math.max(column + 3, row.length - 1 - Math.floor(next() * 12)))}…`);
      } else if (entry !== null && roll < 0.45) {
        // Drop the description: a bare entry.
        out.push(`  ${entry[1]}`);
      } else {
        out.push(row);
      }
      if (entry !== null && next() < 0.2) out.push(`${" ".repeat(column)}and a wrapped continuation row`);
    }
    return out;
  }

  it.each(POPUP_FIXTURES)("%s: 60 seeded mutations keep the box and the draft", (name) => {
    const original = load(name);
    const all = textRows(original);
    const region = detectAutocompleteRegion(original)!;
    const draft = extractInputDraft(original);
    const head = all.slice(0, region.startLine);
    const rows = all.slice(region.startLine);
    const first = ENTRY.exec(rows[0]!)!;
    const column = 2 + first[1]!.length + first[2]!.length;
    const next = rng(name.length * 7919);
    for (let k = 0; k < 60; k++) {
      const mutated = mutate(rows, column, next);
      const lines = fromTexts([...head, ...mutated]);
      expect(hasInputBox(lines), `${name} case ${k}`).toBe(true);
      expect(extractInputDraft(lines), `${name} case ${k}`).toBe(draft);
      expect(inputBoxTail(lines), `${name} case ${k}`).not.toBeNull();
    }
  });
});

describe("an indented row inside the frame is draft text (ADR 0048 addendum 2026-09-26)", () => {
  // Claude paints both borders and the prompt row from column 0 and indents every wrapped-draft
  // continuation row by two spaces. A draft that holds a pasted rule or a pasted shell prompt used
  // to stop the frame walk on that row, so the box vanished and a send from the phone stalled.
  it.each([
    [
      "claude--v2283-draft-rule.txt",
      "see this output: ──────────────────── some text ──────────────────── end",
      "see this output:\n────────────────────\nsome text\n────────────────────\nend",
    ],
    [
      "claude--v2283-draft-prompt.txt",
      "my shell said: ❯ ls -la and then nothing",
      "my shell said:\n❯ ls -la\nand then nothing",
    ],
  ])("%s: the box stands and the whole draft is read", (name, draft, sent) => {
    const lines = load(name);
    expect(hasInputBox(lines)).toBe(true);
    expect(claudeAdapter.composerReady?.(lines)).toBe(true);
    expect(inputBoxTail(lines)).toBe("statusline");
    expect(extractInputDraft(lines)).toBe(draft);
    // The send guard compares the draft with what was typed; the full draft must vouch for it.
    expect(draftCarriesSend(sent, extractInputDraft(lines))).toBe(true);
    expect(claudeBuildBlocks(lines).map((b) => b.kind)).toEqual(["raw"]);
  });

  it.each([
    ["a bare rule", ["  " + "─".repeat(20)]],
    ["a labelled rule", [`  ${"─".repeat(6)} section ${"─".repeat(6)}`]],
    ["a chevron prompt", ["  ❯ ls -la"]],
    ["a bang prompt", ["  ! rm -rf build"]],
    ["a rule as the last draft row", ["  more", "  " + "─".repeat(20)]],
    ["a rule and a chevron together", ["  " + "─".repeat(20), "  ❯ 1. Yes", "  " + "─".repeat(20)]],
  ])("a draft continuation holding %s keeps the box", (_label, continuation) => {
    const lines = fromTexts(["● earlier turn", RULE, "❯ look at this:", ...continuation, RULE, "  [Opus 5] ~/src"]);
    expect(hasInputBox(lines)).toBe(true);
    expect(extractInputDraft(lines)).toBe(["look at this:", ...continuation.map((r) => r.trim())].join(" "));
  });

  it("the prompt row must sit at column 0: an indented one between two borders is no box", () => {
    expect(hasInputBox(fromTexts([RULE, "  ❯ draft", RULE]))).toBe(false);
  });

  it("the top border must sit at column 0: an indented one closes no box", () => {
    expect(hasInputBox(fromTexts([`  ${RULE}`, "❯ draft", RULE]))).toBe(false);
  });

  it("an unindented border inside the draft still ends the walk: a stale box stays refused", () => {
    // The column-0 rule is the frame of an OLDER box; the walk must not reach past it.
    const lines = fromTexts(["❯ old", RULE, "stray row", RULE]);
    expect(hasInputBox(lines)).toBe(false);
  });
});
