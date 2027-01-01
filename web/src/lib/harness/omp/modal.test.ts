import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { ompAdapter } from "./index";
import { ompModalOnScreen, readOmpHintList } from "./modal";

// `ompModalOnScreen` (.adr/0076) is the fifth condition of the unread-dialog card for omp: positive
// evidence that one of omp's modals is up, read off the key-hint footer that names its own way out.
// It is what makes declaring a `cancelKey` safe for an adapter whose composer scanner can answer a
// definite false on a healthy pane, so the two properties pinned here are the whole contract: it is
// true on every modal that prints a way out, and it is false on everything else.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");
const ALL = readdirSync(PANES_DIR).filter((f) => f.endsWith(".txt")).toSorted();

const fixtureLines = (name: string): StyledLine[] =>
  splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
const linesOf = (rows: string[]): StyledLine[] => splitLines(parseAnsi(rows.join("\n")));

// The model picker on narrow panes (74 cols in 18.4, 80 cols in 19.7.0): omp clips the footer before
// `⎋ close`, so the way out is gone from the screen. The gate cannot see it, the same honest gap as `/tree`.
const CLIPPED = ["omp--v18-4-switch-clipped.txt", "omp--v19-7-0-switch-clipped--w80.txt"];
// The rest of the picker's captures, read off the directory (see MODALS_WITH_A_WAY_OUT).
const SWITCH_WITH_A_WAY_OUT = ALL.filter(
  (f) => (f.startsWith("omp--v18-4-switch") || /^omp--v19-7-0-(?:nerd-)?switch/.test(f)) && !CLIPPED.includes(f),
);

// Every omp modal capture whose footer names a way out, in all three footer dialects: the glyph
// keycaps of omp 18.4, the text keycaps of omp 17.x to 18.1, and the approval dialog's lower-case
// `esc cancel`.
const MODALS_WITH_A_WAY_OUT = [
  // omp 18.6.1's Models picker and settings screen, the screens `/model` and `/settings` open (lab, 2026-10-17).
  "omp--v18-6-model-selector-empty--w120.txt",
  "omp--v18-6-settings-screen--w120.txt",
  // omp 18.12.2's goal menu, which a bare `/goal` opens in a goal turn (lab, 2026-10-22): `⎋ cancel`.
  "omp--v18-12-2-goal-bare-menu--w119.txt",
  "omp--approval-bash.txt",
  "omp--approval-write--deny.txt",
  "omp--approval-write.txt",
  "omp--menu-model-moved.txt",
  "omp--menu-model.txt",
  "omp--menu-resume-moved.txt",
  "omp--menu-resume.txt",
  "omp--menu-settings-moved.txt",
  "omp--menu-settings.txt",
  "omp--select-menu-moved.txt",
  "omp--select-menu-noted.txt",
  "omp--select-menu-other.txt",
  "omp--select-menu.txt",
  "omp--select-multi-checked.txt",
  "omp--select-multi-review.txt",
  "omp--select-multi.txt",
  // The Ask tool in omp 18.4.10. The single-select pair is LIFTED (omp/ask.ts) and draws no card, but
  // the gate still sees a modal on it, which is the honest answer; the multi-select pair stays raw and
  // takes the card. The note editor `n` opens ends its hint row on `external editor`, so it is not here.
  // The tool-approval dialog in omp 18.4.10, LIFTED as a card (omp/approval.ts) like the 18.1.17 trio
  // above: the gate still sees a modal on all of them, and the lift is what keeps the card off.
  "omp--v18-4-approval-bash-moved.txt",
  "omp--v18-4-approval-bash.txt",
  "omp--v18-4-approval-write-long.txt",
  "omp--v18-4-approval-write-moved.txt",
  "omp--v18-4-approval-write.txt",
  "omp--v19-9-0-plan-review--w114.txt",
  "omp--v19-9-0-plan-review-footer-rows--w114.txt",
  // omp 18.6.1's `Allow tool: goal`, a dialog with no body, LIFTED (approval.ts, BODYLESS_TOOLS).
  "omp--v18-6-1-approval-goal--w120.txt",
  "omp--v18-4-ask-multi-checked.txt",
  "omp--v18-4-ask-multi.txt",
  "omp--v18-4-ask-single-moved.txt",
  "omp--v18-4-ask-single.txt",
  "omp--v18-4-menu-model.txt",
  "omp--v18-4-menu-settings.txt",
  "omp--v18-4-resume-all-projects.txt",
  "omp--v18-4-resume-moved.txt",
  "omp--v18-4-resume-nomatch.txt",
  "omp--v18-4-resume-search.txt",
  "omp--v18-4-resume-untitled-dated.txt",
  "omp--v18-4-resume.txt",
  // The Ask tool in omp 18.8 with option descriptions (#372), LIFTED like the 18.4.10 single select.
  // The Ask in omp 18.12.6 with option previews, LIFTED (omp/ask.ts).
  "omp--v18-12-6-ask-previews--w120.txt",
  "omp--v18-12-6-ask-plan-mode--w120.txt",
  // The free-text-only Ask of omp 18.12.6 (`Other` alone), LIFTED.
  "omp--v18-12-6-ask-freetext--w120.txt",
  "omp--v18-8-ask-single-described-moved.txt",
  "omp--v18-8-ask-single-described.txt",
  "omp--v18-10-ask-single.txt",
  "omp--v18-16-0-ask-single-glyph-hide--w200.txt",
  "omp--v18-16-0-ask-single-glyph-hide-moved--w200.txt",
  "omp--v18-10-ask-batch.txt",
  "omp--v18-10-ask-batch-moved.txt",
  "omp--v18-10-ask-batch-second.txt",
  "omp--v18-10-ask-batch-third.txt",
  "omp--v18-10-ask-batch-review.txt",
  "omp--v18-10-ask-long.txt",
  "omp--v18-10-ask-long-expanded.txt",
  "omp--v18-10-ask-revisited.txt",
  // omp 18.18.2's batch: the current tab on a background with no bold; the review lifts only once
  // every question has an answer, so the unanswered review is a modal that takes the card.
  "omp--v18-18-2-ask-batch--w120.txt",
  "omp--v18-18-2-ask-batch-moved--w120.txt",
  "omp--v18-18-2-ask-batch-second--w120.txt",
  "omp--v18-18-2-ask-batch-third--w120.txt",
  "omp--v18-18-2-ask-batch-review--w120.txt",
  "omp--v18-18-2-ask-batch-review-unanswered--w120.txt",
  // The compact model picker (`/switch`, Alt+P) in omp 18.4.10. Its footer ends `⎋ close · Alt+P task
  // model`, one segment past the way out (modal.ts header). The session state is LIFTED (omp/switch.ts)
  // and draws no card; the task-model state, the `@` quick-roles state, a search with no match and the
  // Nerd Font preset stay raw and take the card. All of them name the way out, bar the one the 74-column
  // pane clips (CLIPPED below), so the cohort is DERIVED: every `omp--v18-4-switch*` capture but that one.
  // A new capture of the picker joins by its name.
  ...SWITCH_WITH_A_WAY_OUT,
  // omp 18.17.0 (2026-11-06): the picker in the `unicode` and `nerd` presets, and the `/usage` dashboard,
  // a full-screen modal whose footer is `r refresh · ⏎ details · ⎋ close`.
  "omp--v18-17-0-nerd-switch--w120.txt",
  "omp--v18-17-0-nerd-switch-moved--w120.txt",
  "omp--v18-17-0-nerd-switch-search--w120.txt",
  "omp--v18-17-0-switch--w120.txt",
  "omp--v18-17-0-usage-dashboard--w120.txt",
  // omp 18.16.0's plan review, options focused: the footer ends `· ⎋ cancel`. Lifted (omp/plan-review.ts),
  // so these draw no card; the gate still reads the modal. The regions-focused and clipped captures
  // name no way out and stay below.
  "omp--v18-16-0-plan-review--w80.txt",
  "omp--v18-16-0-plan-review-contents--w140.txt",
  "omp--v18-16-0-plan-review-moved--w80.txt",
  "omp--v18-16-0-plan-review-slider--w140.txt",
  "omp--v18-16-0-plan-review-slider-moved--w140.txt",
  // omp 18.18.0 under the `nerd` preset (2026-11-08): the batched Ask, its review (complete and unanswered),
  // the plan review and the picker. Every footer ends in the preset's own escape keycap and its verb. The
  // divided approval is counted by its shape, in every preset (the end of this list).
  "omp--v18-18-0-nerd-ask-batch--w250.txt",
  "omp--v18-18-0-nerd-ask-batch-q2--w250.txt",
  "omp--v18-18-0-nerd-ask-batch-saved--w250.txt",
  "omp--v18-18-0-nerd-ask-review--w250.txt",
  "omp--v18-18-0-nerd-ask-review-unanswered--w250.txt",
  "omp--v18-18-0-nerd-plan-review--w250.txt",
  "omp--v18-18-0-nerd-plan-review-moved--w250.txt",
  "omp--v18-18-0-nerd-switch--w250.txt",
  // omp 19's Ask form with the keys (issue 866): no footer; the whole form over omp's working row and its
  // escape keycap is the evidence (omp/ask-form.ts). After Ctrl+C the composer has the keys, so the two
  // `-composer` captures are not here.
  // omp 19.0.0 (the live lab): the forms, and the review page with its pointer on Submit, answer or none.
  "omp--v19-0-0-ask-multi--w120.txt",
  "omp--v19-0-0-ask-recommended--w120.txt",
  "omp--v19-0-0-ask-review--w120.txt",
  "omp--v19-0-0-ask-review--w80.txt",
  "omp--v19-0-0-ask-review-empty--w120.txt",
  "omp--v19-0-0-ask-review-third--w120.txt",
  "omp--v19-0-0-ask-single--w120.txt",
  "omp--v19-0-0-ask-single--w80.txt",
  "omp--v19-0-0-ask-single-moved--w120.txt",
  "omp--v19-0-0-ask-single-third--w120.txt",
  "omp--v19-1-1-ask-multi--w89.txt",
  "omp--v19-1-1-ask-single--w89.txt",
  // omp 19.1.1 (the live lab of 2026-11-30): the form with and without a default, and its review page.
  "omp--v19-1-1-ask-default--w120.txt",
  "omp--v19-1-1-ask-default-moved--w120.txt",
  "omp--v19-1-1-ask-nodefault--w120.txt",
  "omp--v19-1-1-ask-nodefault-moved--w120.txt",
  "omp--v19-1-1-ask-review--w120.txt",
  "omp--v19-1-1-ask-review-up--w120.txt",
  "omp--v19-2-0-ask-multi--w89.txt",
  "omp--v19-2-0-ask-single--w89.txt",
  // omp 19.9.0 `/resume` and the `/login` provider list (18.6.1 draws the same one). The list prints no
  // hint row and a 60-column `/resume` clips its own, so the box's title is the evidence (modal.ts).
  "omp--v18-6-1-login-providers--w61.txt",
  "omp--v19-9-0-menu-login--w114.txt",
  "omp--v19-9-0-menu-login-footer-rows--w114.txt",
  "omp--v19-9-0-menu-resume--w114.txt",
  "omp--v19-9-0-menu-resume-footer-rows--w114.txt",
  "omp--v19-9-0-resume-all-projects--w114.txt",
  "omp--v19-9-0-resume-moved--w114.txt",
  "omp--v19-9-0-resume-nomatch--w114.txt",
  "omp--v19-9-0-resume-scrolled--w114.txt",
  "omp--v19-9-0-resume-search--w114.txt",
  "omp--v19-9-0-w-resume--w60.txt",
  "omp--v19-9-0-w-resume--w90.txt",
  // omp 19.9.0's `/switch` on macOS, its toggle printed `⌥P task model`.
  "omp--v19-9-0-switch-wide2--w170.txt",
  "omp--v19-9-0-w-switch--w170.txt",
  // omp 19.9.0 screens that name no way out or clip it: the whole titled frame is the evidence. And the editor a
  // bare `/goal` opens, which holds the keys and is no answer to the agent.
  "omp--v19-9-0-agent-hub--w114.txt",
  "omp--v19-9-0-branch--w114.txt",
  "omp--v19-9-0-copy--w114.txt",
  "omp--v19-9-0-extensions--w114.txt",
  "omp--v19-9-0-tree--w114.txt",
  "omp--v19-9-0-tree--w60.txt",
  "omp--v19-9-0-goal-editor--w114.txt",
  "omp--v19-9-0-goal-editor--w60.txt",
  // The divided approval (18.12.6 on): its footer ends on no way out, so it counts by its shape.
  ...ALL.filter((f) => /^omp--v(?:18-12-6|18-18-0(?:-nerd)?|19-9-0)-approval-/.test(f)),
  // omp 19.9.0 (the live lab of 2026-12-30): every form that holds the keys, read or not.
  "omp--v19-9-0-ask-check--w114.txt",
  "omp--v19-9-0-ask-check-footer--w114.txt",
  "omp--v19-9-0-ask-check-review--w88.txt",
  "omp--v19-9-0-ask-check-review-empty--w88.txt",
  "omp--v19-9-0-ask-check-ticked--w88.txt",
  "omp--v19-9-0-ask-deck--w114.txt",
  "omp--v19-9-0-ask-deck-footer--w114.txt",
  "omp--v19-9-0-ask-described--w60.txt",
  "omp--v19-9-0-ask-described-footer--w114.txt",
  "omp--v19-9-0-ask-long-footer--w114.txt",
  "omp--v19-9-0-ask-mix-first--w88.txt",
  "omp--v19-9-0-ask-mix-review--w62.txt",
  "omp--v19-9-0-ask-mix-review-incomplete--w88.txt",
  "omp--v19-9-0-ask-mix-second--w88.txt",
  "omp--v19-9-0-ask-mix-second-moved--w88.txt",
  "omp--v19-9-0-ask-mix-ticked--w88.txt",
  "omp--v19-9-0-ask-several-footer--w114.txt",
  "omp--v19-9-0-ask-several-review--w88.txt",
  "omp--v19-9-0-ask-several-review-empty--w88.txt",
  "omp--v19-9-0-ask-single-band--w114.txt",
  "omp--v19-9-0-ask-single-footer--w114.txt",
  "omp--v19-9-0-ask-check-other--w88.txt",
  "omp--v19-9-0-ask-text--w114.txt",
  "omp--v19-9-0-ask-text-footer--w114.txt",
];

// The `/tree` picker is a modal that prints NO way out: omp 18 clips its hint row and neither
// capture holds an Esc segment. It is the one omp modal this gate does not see, on purpose (modal.ts header).
const TREE = ["omp--tree.txt", "omp--v18-4-tree.txt"];

const NO_WAY_OUT = [...TREE, ...CLIPPED];

const OMP = ALL.filter((f) => f.startsWith("omp--"));
const OMP_WITHOUT_A_MODAL = OMP.filter((f) => !MODALS_WITH_A_WAY_OUT.includes(f));
const FOREIGN = ALL.filter((f) => !f.startsWith("omp--"));

describe("ompModalOnScreen on the omp corpus", () => {
  it.each(MODALS_WITH_A_WAY_OUT)("%s: a modal that names its way out ⇒ true", (name) => {
    expect(ompModalOnScreen(fixtureLines(name))).toBe(true);
  });

  it.each(OMP_WITHOUT_A_MODAL.filter((f) => !NO_WAY_OUT.includes(f)))(
    "%s: a composer, a working pane or an idle pane ⇒ false",
    (name) => {
      expect(ompModalOnScreen(fixtureLines(name))).toBe(false);
    },
  );

  it.each(NO_WAY_OUT)("%s: prints no way out, so the gate cannot see it ⇒ false", (name) => {
    const lines = fixtureLines(name);
    expect(ompModalOnScreen(lines)).toBe(false);
    // The claim in the header, checked rather than recalled: no row of the capture names Esc or `⎋`
    // as a key, so there is nothing for any grammar to read and the card must stay off.
    const screen = lines.map(lineText).join("\n");
    expect(screen).not.toMatch(/\besc\b|⎋/i);
  });

  it("the derived model picker cohort is not empty, so a prefix typo cannot make it vanish", () => {
    expect(SWITCH_WITH_A_WAY_OUT.length).toBeGreaterThan(0);
  });

  it("covers every omp capture exactly once", () => {
    expect(
      [...MODALS_WITH_A_WAY_OUT, ...NO_WAY_OUT, ...OMP_WITHOUT_A_MODAL.filter((f) => !NO_WAY_OUT.includes(f))].toSorted(),
    )
      .toEqual(OMP);
  });

  it("agrees with composerReady: no screen is both a live composer and a modal", () => {
    for (const name of OMP) {
      const lines = fixtureLines(name);
      if (ompAdapter.composerReady!(lines)) expect(ompModalOnScreen(lines), name).toBe(false);
    }
  });
});

describe("omp 19.9.0 screens that count by their whole frame", () => {
  const rowsOf = (name: string): string[] => fixtureLines(name).map(lineText);
  const seen = (rows: string[]): boolean => ompModalOnScreen(linesOf(rows));
  const at = (rows: string[], needle: string): number => {
    const i = rows.findLastIndex((r) => r.includes(needle));
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };

  it.each([
    ["omp--v19-9-0-tree--w60.txt", "╭─ Session Tree "],
    ["omp--v19-9-0-agent-hub--w114.txt", "╭─ Agent Hub "],
    ["omp--v19-9-0-extensions--w114.txt", "╭─ Extension Control Center "],
    ["omp--v19-9-0-branch--w114.txt", " Rewind · "],
    ["omp--v19-9-0-copy--w114.txt", " Copy · "],
  ])("%s: gone with its title row, and with a composer or a shell line under it", (name, title) => {
    const rows = rowsOf(name);
    expect(seen(rows)).toBe(true);
    // A way out that is cut off still leaves the frame.
    expect(seen(rows.map((r) => r.replace(/⎋(?=[: ])/, "x")))).toBe(true);
    const cut = rows.map((r) => r.replace(/⎋(?=[: ])/, "x"));
    expect(seen(cut.with(at(cut, title), "some output"))).toBe(false);
    expect(seen([...rows, "", "$ ls", "", "README.md"])).toBe(false);
    expect(seen([...cut, "╭── π > ⬢ Lab ──╮", "╰─ draft"])).toBe(false);
  });

  it("a tree whose help omp cut off, or with a row out of the frame, is not whole evidence", () => {
    const rows = rowsOf("omp--v19-9-0-tree--w60.txt");
    expect(seen(rows.map((r) => r.replace("search", "sear… ")))).toBe(false);
    expect(seen(rows.with(at(rows, "├─"), "plain text"))).toBe(false);
  });

  it("the filter row of the rewind picker still counts, another row over the last rule does not", () => {
    const rows = rowsOf("omp--v19-9-0-branch--w114.txt");
    const foot = at(rows, "↑/↓ step");
    expect(seen(rows.with(foot, " filter: basil▏  2/11  ↑/↓ step  ←/→ user turns  ⏎ rewind  ⎋ show all"))).toBe(true);
    expect(seen(rows.with(foot, " 11 of 11 beds watered"))).toBe(false);
  });
});

describe("the editors a command opens", () => {
  const editor = (title: string, hint: string): boolean =>
    ompModalOnScreen(linesOf([`╭─ ${title} ─────╮`, "│          │", "│ > water  │", "│          │", `│ ${hint} │`, "│          │", "╰──────────╯"]));
  const PROMPT = "⏎ or ⌃Q submit  ⎋ cancel  ⌃G external editor";
  const HOOK = "⌃Q/⌃⏎ submit  ⎋ cancel  ⌃G external editor";

  it.each([
    ["Goal objective", PROMPT, true],
    ["Goal budget (number, `off`, or empty to cancel)", PROMPT, true],
    ["Enter custom review instructions", PROMPT, true],
    // Hook-style: plain Enter types a newline, so no title makes it an answer box.
    ["Custom summarization instructions", HOOK, true],
    ["Custom answer: Which bed?", HOOK, true],
    // The `ask` tool's own boxes answer the agent: the composer types into them, no card.
    ["Custom answer: Which bed?", PROMPT, false],
    ["Note for Goal objective: Which bed?", PROMPT, false],
    ["Goal objective", "⏎ select", false],
  ])("%s, `%s` ⇒ %s", (title, hint, modal) => {
    expect(editor(title, hint)).toBe(modal);
  });
});

describe("ompModalOnScreen on other harnesses' captures", () => {
  // Every claude, codex, grok, opencode, muse and agy capture: Claude prints `Esc to cancel` on most
  // of its modals and `Esc to close` on some, and neither may read as omp's. The listed spellings are
  // the whole list.
  it("is false on every capture that is not omp's", () => {
    expect(FOREIGN.length).toBeGreaterThan(300);
    const hits = FOREIGN.filter((name) => ompModalOnScreen(fixtureLines(name)));
    expect(hits).toEqual([]);
  });
});

describe("the footer spellings", () => {
  const boxed = (inner: string): StyledLine[] =>
    linesOf(["some output", "╭──────────╮", `│ ${inner} │`, "│          │", "╰──────────╯"]);

  it.each([
    "Enter select · ↑/↓ move · ⎋ cancel",
    "Enter select · ↑/↓ move · ⎋ close",
    "Enter select · ↑/↓ move · ⎋ to close",
    "Enter select · ↑/↓ move · Esc cancel",
    "Enter select · ↑/↓ move · Esc close",
    "Enter select · ↑/↓ move · Esc to close",
    "up/down navigate  enter select  esc cancel",
    // The Nerd Font symbol preset (omp 18.4.4, the `ask` tool): enter, then escape, as private-use glyphs.
    "\u{F0311} select · n note · ↑/↓ move · \u{F12B7} cancel",
    // The model picker: one task-mode toggle may follow the way out, in either of its two modes.
    "↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close · Alt+P task model",
    "↑/↓ models · ⏎ use for Task subagents · type to search · ⎋ close · Alt+P session model",
    // omp 19.7.0's longer session footer (full at 160 cols, trailing task-mode toggle clipped at 111–128 cols).
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick roles · ⎋ close · Alt+P task model",
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick roles · ⎋ close · Alt+P …",
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick roles · ⎋ close · A…",
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick roles · ⎋ close…",
    "↑/↓ models · \u{F0311} use for this session · \u{F0312} provider · ←/→ thinking · type to search · @ quick roles · \u{F12B7} close · Alt+P …",
    // omp 19.9.0 on macOS prints Alt as its keycap, whole or clipped.
    "↑/↓ models · ⏎ use for this session · ⎋ close · ⌥P task model",
    "↑/↓ models · ⏎ use for Task subagents · ⎋ close · ⌥P session model",
    "↑/↓ models · ⏎ use for this session · type to search · ⎋ close · ⌥P …",
  ])("%s ⇒ true", (inner) => {
    expect(ompModalOnScreen(boxed(inner))).toBe(true);
  });

  it.each([
    // Claude's spelling and the near misses: the exact list is the guard.
    "Enter select · ↑/↓ move · Esc to cancel",
    "Enter select · ↑/↓ move · ⎋ to cancel",
    "Enter select · ↑/↓ move · Escape cancel",
    "Enter select · ↑/↓ move · Esc dismiss",
    // Spurious whitespace gaps before an ellipsis are not a clipped ` · Alt+P task model` tail.
    "Enter select · ⎋ close  …",
    "Enter select  Esc close  …",
    "Enter select · ⎋ close  · Alt+P …",
    // The way out is the LAST segment: one mid-list is not a footer's closing hint.
    "Esc cancel · Enter select · ↑/↓ move",
    // A way out with nothing beside it is a sentence, not a hint list.
    "Esc cancel",
    // The toggle is the only segment allowed after the way out, and only one of it.
    "Enter select · ⎋ close · Alt+P task model · Alt+P session model",
    "Enter select · ⎋ close · ↑/↓ move",
    "Enter select · ⎋ close · Alt+P another model",
    "Enter select · ⎋ close · alt+p Task Model",
    // Clipped before `⎋ close`, or with an unknown tail after `⎋ close`, or bare `⎋ close · Alt+P …`.
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to s…",
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick role…",
    "↑/↓ models · ⏎ use for this session · ⇥ provider · ←/→ thinking · type to search · @ quick roles · ⎋ clos…",
    "Enter select · ⎋ close · Alt+P another…",
    "Enter select · ⎋ close · foo…",
    "Enter select · ⎋ cancel · Alt+P …",
    "⎋ close · Alt+P …",
    // A toggle beside a bare way out is still a way out with nothing else beside it.
    "⎋ close · Alt+P task model",
  ])("%s ⇒ false", (inner) => {
    expect(ompModalOnScreen(boxed(inner))).toBe(false);
  });

  it("reads the hint list into its segments and the verb", () => {
    expect(readOmpHintList("⌦/⌫ delete · ⏎ select · ⇥ all projects · ⎋ cancel")).toEqual({
      segments: ["⌦/⌫ delete", "⏎ select", "⇥ all projects", "⎋ cancel"],
      escapeVerb: "cancel",
    });
    expect(readOmpHintList("⏎/␣ to change · ⎋ to close")?.escapeVerb).toBe("close");
    expect(readOmpHintList("↑/↓ models · ⏎ use for this session · ⎋ close · Alt+P task model")).toEqual({
      segments: ["↑/↓ models", "⏎ use for this session", "⎋ close", "Alt+P task model"],
      escapeVerb: "close",
    });
    expect(readOmpHintList("up/down navigate  enter select  esc cancel")?.segments).toEqual([
      "up/down navigate",
      "enter select",
      "esc cancel",
    ]);
  });

  it("refuses a long transcript line that happens to end the same way", () => {
    const prose = `${"the agent said the user may press Enter select and then wait · ".repeat(4)}Esc cancel`;
    expect(readOmpHintList(prose)).toBeNull();
  });

  it("a bare row must be bracketed to be a footer", () => {
    const bare = (row: string): StyledLine[] => linesOf(["output", row, "", "───────────"]);
    expect(ompModalOnScreen(bare("  [Enter select · Esc cancel]"))).toBe(true);
    expect(ompModalOnScreen(bare("  Enter select · Esc cancel"))).toBe(false);
  });
});

describe("tail anchoring", () => {
  it.each(["omp--v18-4-resume.txt", "omp--menu-model.txt", "omp--approval-bash.txt"])(
    "%s: a modal scrolled up with output below it ⇒ false",
    (name) => {
      const scrolled = [...fixtureLines(name), ...linesOf(["● Wrote the file", "  ⎿  done"])];
      expect(ompModalOnScreen(scrolled)).toBe(false);
    },
  );

  it("one trailing row of anything is allowed (the approval box's usage strip), and only one", () => {
    const base = fixtureLines("omp--approval-bash.txt");
    expect(ompModalOnScreen(base)).toBe(true);
    expect(ompModalOnScreen([...base, ...linesOf(["another status row"])])).toBe(false);
  });

  it("trailing blank rows do not move the tail", () => {
    expect(ompModalOnScreen([...fixtureLines("omp--v18-4-resume.txt"), ...linesOf(["", "  ", ""])])).toBe(true);
  });

  it("a footer-shaped line in the transcript, above a live composer ⇒ false", () => {
    const composer = fixtureLines("omp--fresh-idle.txt");
    const quoted = linesOf(["│ Enter select · n note · ↑/↓ move · Esc cancel │", "", ""]);
    expect(ompModalOnScreen([...quoted, ...composer])).toBe(false);
    expect(ompModalOnScreen([...composer.slice(0, -2), ...quoted, ...composer.slice(-2)])).toBe(false);
  });

  it("an empty screen and a screen with no rows ⇒ false", () => {
    expect(ompModalOnScreen([])).toBe(false);
    expect(ompModalOnScreen(linesOf(["", "   ", ""]))).toBe(false);
  });
});

describe("the boxed pickers with no footer to read (omp 19.9.0)", () => {
  const login = fixtureLines("omp--v19-9-0-menu-login--w114.txt");

  it.each(["menu-login--w114", "menu-login-footer-rows--w114", "w-resume--w60"])("%s is a modal", (name) => {
    expect(ompModalOnScreen(fixtureLines(`omp--v19-9-0-${name}.txt`))).toBe(true);
  });

  const title = (text: string) => linesOf([`╭─ ${text} ─────╮`, "│ ❯ Stencil │", "╰───────────╯"]);

  it("reads the logout list by its title, and no other box", () => {
    expect(ompModalOnScreen(title("Select provider to logout"))).toBe(true);
    expect(ompModalOnScreen(title("Select provider to delete"))).toBe(false);
  });

  it("is false once a composer or prose sits under the box, or a row in it is unframed", () => {
    expect(ompModalOnScreen([...login, ...fixtureLines("omp--fresh-idle.txt")])).toBe(false);
    expect(ompModalOnScreen([...login, ...linesOf(["one", "two", "three"])])).toBe(false);
    const box = title("Select provider to login");
    expect(ompModalOnScreen([box[0]!, ...linesOf(["loose prose"]), ...box.slice(1)])).toBe(false);
  });

  it.each([
    ["borderless", ["❯ draft", " π · ⬢ stub-1"]],
    ["boxed", ["╭── π > ⬢ Auto ──╮", "╰─ draft"]],
    ["ruled", ["────────────", "❯ draft"]],
    ["field", ["▐ draft"]],
    ["scrolled output", ["● Wrote the file", "  ⎿  done"]],
    ["shell prompt", ["user@host:~$ "]],
  ])("is false with a %s directly under the box", (_composer, rows) => {
    expect(ompModalOnScreen([...login, ...linesOf(rows)])).toBe(false);
  });

  it("keeps the box over two indented footer rows", () => {
    expect(ompModalOnScreen([...login, ...linesOf(["  ⬢ stub-1 │ garden", "  ▱▱▱ 0% │ 1m"])])).toBe(true);
  });
});

describe("the adapter declares the pair together", () => {
  it("cancelKey is Escape and modalOnScreen is this gate", () => {
    expect(ompAdapter.cancelKey).toBe("Escape");
    expect(ompAdapter.modalOnScreen).toBe(ompModalOnScreen);
  });
});
