import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type Block, type StyledLine } from "../blocks";
import { buildBlocks, withUnreadDialog } from "./index";
import { museAdapter } from "./muse";
import { detectNoEchoPrompt } from "../no-echo";
import { adapterFor } from "./registry";
import type { HarnessAdapter } from "./types";

// The unread-dialog card (.adr/0053): the ONE control offered over a screen every grammar declined,
// carrying the adapter's DECLARED cancel key. Everything here is about the post-pass — what makes a
// card, what must never make one, and the invariant that no adapter can produce the kind itself.

const PANES_DIR = join(import.meta.dirname, "..", "..", "fixtures", "panes");
const FIXTURES = readdirSync(PANES_DIR).filter((f) => f.endsWith(".txt"));

const linesOf = (text: string): StyledLine[] => splitLines(parseAnsi(text));
const fixtureLines = (name: string): StyledLine[] =>
  linesOf(readFileSync(join(PANES_DIR, name), "utf8"));

/** Every registered agent string. agy and antigravity are two registrations of one adapter. */
const AGENTS = ["claude", "codex", "grok", "omp", "agy", "antigravity", "muse", "opencode", "hermes", "kiro"] as const;

/** What the post-pass answers for `agent` on `lines` — the exact composition the three call sites
 *  use (harness/index.ts buildBlocks, agent-chat's dialogPresent, dialog-guard's dialogDetector). */
function pass(agent: string, lines: StyledLine[]): Block[] {
  const adapter = adapterFor(agent)!;
  return withUnreadDialog(adapter, lines, adapter.buildBlocks(lines));
}

const cardOf = (blocks: Block[]) => blocks.find((b) => b.kind === "unread-dialog") ?? null;

describe("the cancel key each adapter declares", () => {
  // The table from .adr/0053, read back off the registry. grok is the divergence the whole
  // declaration exists for: on grok, Escape opens the scrollback view and ctrl+c is the cancel.
  it.each([
    ["claude", "Escape"],
    ["codex", "Escape"],
    ["muse", "Escape"],
    ["agy", "Escape"],
    ["antigravity", "Escape"],
    ["opencode", "Escape"],
    ["omp", "Escape"],
    ["grok", "ctrl+c"],
    // Hermes's classic CLI binds no Escape on its panels; Ctrl+C was probed as the way out of each
    // (hermes/CLARIFY_NOTES.md, hermes/APPROVAL_NOTES.md).
    ["hermes", "ctrl+c"],
    ["kiro", "Escape"],
  ])("%s declares %s", (agent, key) => {
    expect(adapterFor(agent)!.cancelKey).toBe(key);
  });

  it("omp declares its key only together with positive modal evidence (.adr/0076)", () => {
    // omp declined a cancelKey in ADR 0053: its composer scanner has a total, permanent false-negative
    // mode (omp/chrome.ts), so `composerReady` is false forever on a pane with one ZWJ emoji in its
    // statusline template, and a card gated on that alone would paint itself over a live composer.
    // The declaration is therefore only safe with `modalOnScreen`, and the two travel together.
    expect(adapterFor("omp")!.modalOnScreen).toBeTypeOf("function");
  });
});

describe("a real unread modal gets the card", () => {
  // One capture per DECLARING adapter whose own grammars all decline it while `composerReady`
  // answers a definite false. agy/antigravity are covered by a hand-built screen here; their one real
  // capture of that kind is in CARD_FIXTURES below.
  it.each([
    ["claude", "claude-lab--menu-status-screen--w82.txt", "Escape"],
    ["codex", "codex--ask-notes-focused.txt", "Escape"],
    ["kiro", "kiro--v3-approval-edit-w120.txt", "Escape"],
    ["grok", "grok--ask-multi.txt", "ctrl+c"],
    ["muse", "muse--ask-color-notes-open.txt", "Escape"],
    ["opencode", "oc--agents-picker.txt", "Escape"],
    // The Ask tool's multi-select, which no grammar lifts (.adr/0077); its single-select twin is a card
    // of its own now.
    ["omp", "omp--select-multi.txt", "Escape"],
    ["omp", "omp--v18-4-ask-multi.txt", "Escape"],
    ["omp", "omp--v18-4-menu-model.txt", "Escape"],
    // The compact model picker in a state its grammar declines (.adr/0079): task mode, whose footer
    // ends one segment past the way out.
    ["omp", "omp--v18-4-switch-task.txt", "Escape"],
    // The two pickers. Under a clarify or approval panel the card's own rows tick every second, so
    // Hermes claims no modal there (hermes/index.ts `hermesModalOnScreen`).
    ["hermes", "hermes--model-picker.txt", "ctrl+c"],
    ["hermes", "hermes--palette.txt", "ctrl+c"],
  ])("%s gets the card on %s", (agent, fixture, key) => {
    const lines = fixtureLines(fixture);
    const blocks = pass(agent, lines);
    expect(blocks.map((b) => b.kind)).toEqual(["unread-dialog"]);
    const card = cardOf(blocks)!;
    expect(card.kind === "unread-dialog" && card.cancel).toMatchObject({ key, agent });
    expect(card.kind === "unread-dialog" && card.cancel.signature).not.toBe("");
    // The region is the WHOLE mirror: the card understands nothing, so nothing may be hidden. It is
    // the blocks' OWN lines rather than the input array, because those are what the mirror would
    // have drawn — the adapter's chrome strip has run, and on a native-mirror agent so have the
    // display passes (see `decorateNativeMirror`).
    expect(card.lines).toEqual(adapterFor(agent)!.buildBlocks(lines).flatMap((b) => b.lines));
    expect(card.lines.length).toBeGreaterThan(0);
  });

  it.each([["agy"], ["antigravity"]])(
    "%s gets the card on a hand-built modal (no corpus capture lands raw-only)",
    (agent) => {
      // AGY's composer is ALWAYS boxed (agy/chrome.ts), so a screen with no box is one it cannot
      // type into; no numbered options, so its prompt-select grammar declines.
      const lines = linesOf(
        ["Update available", "", "  A newer version is ready to install.", "", "  esc to cancel"].join(
          "\n",
        ),
      );
      const blocks = pass(agent, lines);
      expect(blocks.map((b) => b.kind)).toEqual(["unread-dialog"]);
      expect(cardOf(blocks)).toMatchObject({ cancel: { key: "Escape", agent } });
    },
  );
});

describe("a screen that does not get the card", () => {
  it("does not get the card when the screen is blank", () => {
    const lines = linesOf("\n   \n\n");
    expect(adapterFor("claude")!.composerReady!(lines)).toBe(false);
    expect(pass("claude", lines).every((b) => b.kind === "raw")).toBe(true);
  });

  it("does not get the card on a first-run trust screen, which a grammar reads", () => {
    // A splash the adapter UNDERSTANDS is not an unread dialog: its blocks are not raw-only, so the
    // first condition already fails.
    const blocks = pass("claude", fixtureLines("claude--trust-prompt.txt"));
    expect(blocks.some((b) => b.kind !== "raw" && b.kind !== "unread-dialog")).toBe(true);
    expect(cardOf(blocks)).toBeNull();
  });

  it("does not get the card while composerReady is true", () => {
    const lines = fixtureLines("claude--fresh-idle.txt");
    expect(adapterFor("claude")!.composerReady!(lines)).toBe(true);
    expect(cardOf(pass("claude", lines))).toBeNull();
  });

  it("does not get the card on omp's `/tree` or a clipped model picker, which print no way out", () => {
    // Both of the other conditions hold: the screen is raw and `composerReady` says false. What is
    // missing is omp's positive modal evidence, because neither tree capture names a key that closes
    // it (omp/modal.ts), and on a 74-column pane omp clips the model picker's footer before its `⎋
    // close`. No evidence, no card, and the raw mirror is what the operator already had.
    for (const name of ["omp--tree.txt", "omp--v18-4-tree.txt", "omp--v18-4-switch-clipped.txt"]) {
      const lines = fixtureLines(name);
      const omp = adapterFor("omp")!;
      expect(omp.buildBlocks(lines).every((b) => b.kind === "raw"), name).toBe(true);
      expect(omp.composerReady!(lines), name).toBe(false);
      expect(cardOf(pass("omp", lines)), name).toBeNull();
    }
  });

  it("does not get the card on a live omp composer even when composerReady cannot find it", () => {
    // The failure ADR 0053 declined omp for: a scanner that answers a definite false on a healthy
    // pane. Forced here with an adapter whose `composerReady` is always false. The composer screens
    // print no footer naming a way out, so `modalOnScreen` is what keeps the card off every one.
    const blind = { ...adapterFor("omp")!, composerReady: () => false };
    for (const name of FIXTURES.filter(
      (f) => f.startsWith("omp--") && adapterFor("omp")!.composerReady!(fixtureLines(f)),
    )) {
      const lines = fixtureLines(name);
      expect(cardOf(withUnreadDialog(blind, lines, blind.buildBlocks(lines))), name).toBeNull();
    }
  });

  it("does not get the card when the block list already holds a non-raw block", () => {
    const lines = fixtureLines("claude-lab--menu-status-screen--w82.txt");
    const claude = adapterFor("claude")!;
    const withPopup: Block[] = [
      { kind: "raw", lines },
      { kind: "autocomplete", autocomplete: { entries: [] }, lines },
    ];
    const out = withUnreadDialog(claude, lines, withPopup);
    expect(out).toBe(withPopup); // identity: the pass returns what it was handed
  });

  it("does not get the card when composerReady throws", () => {
    const throwing: HarnessAdapter = {
      ...adapterFor("claude")!,
      composerReady: () => {
        throw new Error("scanner blew up");
      },
    };
    const lines = fixtureLines("claude-lab--menu-status-screen--w82.txt");
    const blocks: Block[] = [{ kind: "raw", lines }];
    expect(withUnreadDialog(throwing, lines, blocks)).toBe(blocks);
  });
});

describe("the card never coexists with a live composer", () => {
  // The property, over every fixture of every DECLARING adapter: no card may stand on a screen the
  // adapter itself says is typeable.
  const declaring = AGENTS.filter((a) => adapterFor(a)!.cancelKey !== undefined);
  it.each(declaring.map((a) => [a]))("%s never coexists with composerReady === true", (agent) => {
    const own = ownFixtures(agent);
    expect(own.length).toBeGreaterThan(0);
    for (const name of own) {
      const lines = fixtureLines(name);
      if (cardOf(pass(agent, lines)) === null) continue;
      expect(adapterFor(agent)!.composerReady!(lines), `${agent} / ${name}`).toBe(false);
    }
  });
});

// ── THE ALLOW-LIST ──────────────────────────────────────────────────────────────────────────────
// Exactly which captures light the card up, pinned per adapter. Its job is DRIFT: widen any of the
// four conditions, or lose an input-box probe, and a screen joins this set silently. Two lists, and
// the split is the point.
//
//   MODALS      — the card is right here. Each is `dialogLive: true` in the capture-lab corpus or a
//                 dialog row in fixtures/panes/README.md.
//   NOT_MODALS  — the card is WRONG here, and it is wrong for a reason that predates it: the
//                 harness's own input-box probe answers `hasInputBox: false` on a screen whose box is
//                 LIVE. Every claude entry is a `knownStall` the corpus already records. The card
//                 inherits those gaps exactly; it does not create them, and the deliberate
//                 second-tap override (.adr/0053) is what keeps each one costing a tap rather than a
//                 locked composer. Shrink this list by fixing the probe, never by loosening the test.
// agy 1.5.24's own @ list under a live box (ADR 0208). 1.5.24 is above the profile's range, and the reader takes the
// list as unreadable. The Send Protocol's end space closes the list before the pane is read again (the
// `-space` recordings read as a free box), so this screen stays only while a person types @ in the terminal.
const AGY_AT_LIST = [
  "agy--v1-5-24-at-ends-on-form--w120.txt",
  "agy--v1-5-24-at-popup--w120.txt",
  "agy--v1-5-24-at-popup--w60.txt",
  "agy--v1-5-24-at-start--w120.txt",
];

const CARD_FIXTURES = {
  kiro: {
    // Captured edit fields and MCP approvals remain raw; the 40-column footer wraps by column.
    modals: [
      "kiro--v3-approval-edit-w120.txt", "kiro--v3-approval-clipped-w40.txt",
      "kiro--v3-replace-edit-w120.txt",
      "kiro--v3-mcp-allow-w120.txt", "kiro--v3-mcp-allow-w60.txt",
      "kiro--v3-mcp-deny-w120.txt", "kiro--v3-mcp-deny-w60.txt",
      "kiro--v3-mcp-denied-request-allow-w120.txt", "kiro--v3-mcp-denied-request-deny-w120.txt",
      "kiro--v3-mcp-wrapped-allow-w120.txt", "kiro--v3-mcp-wrapped-allow-w60.txt",
      "kiro--v3-mcp-wrapped-deny-w120.txt", "kiro--v3-mcp-wrapped-deny-w60.txt",
      "kiro--v3-mcp-wrapped-clipped-w40.txt",
      "kiro--v3-write-viewport-allow-w120.txt", "kiro--v3-write-viewport-deny-w120.txt",
      "kiro--v3-write-viewport-allow-w60.txt", "kiro--v3-write-viewport-deny-w60.txt",
    ],
    notModals: [],
  },
  claude: {
    modals: [
      // README: Claude Code 2.1.351's auto mode setup offer over a box with six rows under it, where no card can
      // bind, and its proposal review with the top cut off a short pane, where the generic menu finds no top and a
      // Confirm would save rules out of sight (ADR 0151 rule 7). The dialog holds the keys; the card's Escape is the
      // way out.
      "claude--v2351-dialog-over-box-six-rows-under--w94.txt",
      "claude--v2351-auto-mode-setup-review-cut--w54.txt",
      // corpus: a modal carrying its own typeable box; the locator's refusal is the safe read
      "claude-lab--agents-screen--w40.txt",
      "claude-lab--agents-screen--w82.txt",
      // corpus: `/status` screen, `Esc to cancel` footer — the M34 reference capture
      "claude-lab--menu-status-screen--w82.txt",
      // corpus: `/tasks` panel, `Esc to close` footer; raw only at 40 columns, where its
      // footer wraps and the menu grammar declines. The w82 capture lifts `menu`, so no card.
      "claude-lab--tasks-panel--w40.txt",
      // README: the `/effort` slider at 40 columns with `low` selected — no `▲` is drawn at all when
      // the marker would sit leftmost (Claude marks `low` by colour only), so the Effort grammar and
      // the generic menu both decline and the card is the honest answer.
      "claude--menu-effort-slider--w40-low.txt",
      // README: the `/plugin` "Add Marketplace" source field, opened from the Marketplaces tab. A text
      // field no grammar reads; the Marketplaces grammar does not claim it (no `Manage marketplaces`
      // title), so the card and its Escape are the way back to the tab.
      "claude--v2283-plugin-marketplaces-add-form--w82.txt",
      // README: `/login` after a refused code (2.1.325), `OAuth error: … Press Enter to retry. Esc to
      // cancel`. No input box and no grammar; the card's Escape is the way back.
      "claude--v2325-login-bad-code--w61.txt",
      // README: the same after a refused code on 2.1.357 (issue 961), `Press Enter to retry` over `esc to cancel`,
      // and the spinner row over that footer while it checks the code. On the first run Escape goes on
      // without a login, as its own row says.
      "claude--v2357-login-bad-code--w40.txt",
      "claude--v2357-login-bad-code--w61.txt",
      "claude--v2357-login-finishing--w61.txt",
      "claude--v2357-first-run-bad-code--w61.txt",
      // README: the first run's third-party list (2.1.325), `Using 3rd-party platforms`, no question and
      // a `Foundry:` row under its options, so the method card declines. The card shows the screen;
      // Esc does nothing on the first run, so its way out is the digit on the Keys tray.
      "claude--v2325-first-run-thirdparty-methods--w61.txt",
      // The first run's theme step (2.1.325) is not on this list: it lifts as a pointed list
      // (first-run-theme.ts), so the card does not show on it.
      // README: `/theme` in an onboarded session (2.1.325). The same list under a `Theme` title with
      // `Enter to select · Esc to cancel`; it showed the card before `idle.dialogRows` and still does.
      "claude--v2325-theme-command--w40.txt",
      "claude--v2325-theme-command--w61.txt",
      // README: 2.1.333's `/tasks` sheet at 82 columns (issue 879). Its key row now wraps onto a second row
      // ending `Esc to close`, so the menu grammar declines; the card and its Escape close the sheet.
      "claude--v2-1-333-tasks-sheet--w82.txt",
      // README: 2.1.333's agent view opened from the agents panel (issue 879), with the focus in the agent's box
      // and with the panel's pointer on `◯ main`. Escape is no way back here: in the agent's box it stops the
      // agent (`esc to stop`). Down, then Enter on `◯ main`, returns to the main session.
      "claude--v2-1-333-agent-view-escape--w82.txt",
      "claude--v2-1-333-agent-view-main-focused--w82.txt",
      // README: 2.1.333's agents panel with an agent picked (`enter to view · x to stop · …`), on the rule and under
      // the blank row of issue 885. The profile names that key row in `otherScreens`, so the screen reads as a modal
      // with no grammar.
      "claude--v2-1-333-agents-panel-agent-picked--w120.txt",
      "claude--v2-1-333-agents-panel-statusline-gap-agent-picked--w120.txt",
    ],
    notModals: [
      // corpus, DELIBERATE: a statusline printing numbered rows is refused by ADR 0048 step 4
      // because it cannot be told from a live menu. Box live.
      "claude-lab--statusline-numbered-rows--w82.txt",
    ],
  },
  codex: {
    // README: notes composer focused inside the ask card — a real dialog
    modals: [
      "codex--ask-notes-focused.txt",
      // The Codex 0.162.1 `/model` and `/permissions` pickers are not here: they lift as a pointed list
      // (codex/picker.ts), as the /resume list lifts as a menu (session-picker.ts).
      // Codex 0.167.0's agent command center (`codex agents`, `/agents`, `←` on an empty box, and the
      // trust prompt's `esc back`): a full-screen task list nothing lifts, `esc back` its way out.
      "codex--v0167-command-center--w120.txt",
    ],
    notModals: [
      // Codex 0.174.0's own @ list over a live box (ADR 0208), typed or pasted. 0.174.0 is above the profile's range
      // and its frame does not read this box, so the screen reads unreadable. The Send Protocol's end space closes
      // the list before the submit key (the `-space` recordings show no list); this screen stays only while a
      // person types or pastes an @word in the terminal.
      "codex--v0-174-0-at-paste-file--w120.txt",
      "codex--v0-174-0-at-paste-folder--w120.txt",
      "codex--v0-174-0-at-paste-partial--w120.txt",
      "codex--v0-174-0-at-popup--w120.txt",
      "codex--v0-174-0-at-popup--w60.txt",
      "codex--v0-174-0-at-start--w120.txt",
    ],
  },
  grok: {
    // README: checkbox ask (`[ ]`), digit submits — a real dialog, and `blocked` on the reply path
    modals: ["grok--ask-multi.txt", "grok--ask-multi-checked.txt"],
    // grok--user-bubble.txt, the README's torn-frame STRUCTURE fixture, sat here until grok declared
    // `modalOnScreen` (2026-10-12): a torn frame prints no key-hint footer, so it no longer gets the
    // card, which would have offered ctrl+c over it.
    notModals: [],
  },
  muse: {
    // README: the per-question note input, open and typed — real dialogs. The filter pickers
    // (/effort, /hud) joined them with MUSE-16: their field swallows every typed character
    // as filter text, so no grammar lifts them and Escape (probed to exit without
    // committing) is the way out.
    modals: [
      "muse--ask-color-notes-open.txt",
      "muse--ask-color-notes-typed.txt",
      "muse--ask-toppings-notes-open.txt",
      "muse--filter-effort-nomatch.txt",
      "muse--filter-effort-typed.txt",
      "muse--filter-effort.txt",
      "muse--filter-hud.txt",
    ],
    notModals: [],
  },
  // README: the `/resume` Conversations picker after a search that matched nothing, a real dialog
  // with no row to select, so the menu grammar declines it and Escape is the way out, and a checkbox
  // question, which no recipe here ticks. Every other AGY dialog fixture is one its grammars read.
  // `agy--working.txt` keeps its composer live (`OWN_ESC_STATUS` in `agy/chrome.ts`), so no card shows
  // on a busy pane.
  agy: { modals: ["agy--ask-multi.txt", "agy--resume-picker-nomatch.txt", "agy--v1412-subagent-band-permission.txt"], notModals: AGY_AT_LIST },
  antigravity: { modals: ["agy--ask-multi.txt", "agy--resume-picker-nomatch.txt", "agy--v1412-subagent-band-permission.txt"], notModals: AGY_AT_LIST },
  // Every opencode picker: composerReady refuses it (the picker shape) and no grammar reads it, so
  // Escape, which closes a picker (probed on 1.18.32), is its way out. The permission steps and every
  // question dialog the grammars lift (single select, multi select, a many-question call, the Confirm
  // tab: question.ts and question-tabs.ts, issue 329) lift their buttons and get no card. What stays
  // raw is a real modal with `esc dismiss` in its footer, so it gets the card (ADR 0053): a
  // multi-select whose free-text input is open (a digit would be typed as text) and a list too long
  // for a digit (fourteen options). The Update Available confirm dialog is a modal too: Confirm is the
  // highlighted button, so the composer is refused, and Escape dismisses it.
  opencode: {
    modals: [
      "oc--agents-picker.txt",
      "oc--command-palette.txt",
      "oc--question--multi--free-text.txt",
      "oc--question--tall14.txt",
      "oc--update-available.txt",
      // opencode 2.1.1's open free-text input: the list's footer becomes `enter done  esc close`, so
      // no grammar lifts it and the card still has to stand over it (2026-10-27).
      "oc--v211-question--multi--free-text.txt",
      // opencode 2.2.6's ctrl+p palette and `/models` picker: still pickers with `esc` on the title
      // row, so the card stands over them as over 1.18's (#749, 2026-11-09).
      "oc--v226-command-palette.txt",
      "oc--v226-models-picker.txt",
    ],
    notModals: [],
  },
  // Every omp modal that prints its own way out (omp/modal.ts) and that no grammar lifts: the Ask
  // tool's multi-select screens in both versions and its review screen, the `/model` and `/settings`
  // pickers in both versions, the `/resume` picker with no session to list, and the compact model
  // picker in every state its grammar declines: task mode, the `@` quick roles, a search with no match
  // and the Nerd Font preset (.adr/0079). The `/resume` pickers that DO list a session, the Ask tool's
  // one-question single-select dialogs, every captured tool-approval dialog (.adr/0078) and the model
  // picker's session state lift as a prompt-select and get no card, `/tree` and the 74-column model
  // picker print no way out, and the note editor is an input, so none of those is here.
  omp: {
    modals: [
      "omp--menu-model-moved.txt",
      "omp--menu-model.txt",
      "omp--menu-settings-moved.txt",
      "omp--menu-settings.txt",
      "omp--select-multi-checked.txt",
      "omp--select-multi-review.txt",
      "omp--select-multi.txt",
      "omp--v18-4-ask-multi-checked.txt",
      "omp--v18-4-ask-multi.txt",
      "omp--v18-4-menu-model.txt",
      "omp--v18-4-menu-settings.txt",
      // omp 18.6.1's Models picker and settings screen (lab, 2026-10-17).
      "omp--v18-6-model-selector-empty--w120.txt",
      "omp--v18-6-settings-screen--w120.txt",
      // omp 18.12.2's goal menu, which a bare `/goal` opens in a goal turn (lab, 2026-10-22).
      "omp--v18-12-2-goal-bare-menu--w119.txt",
      "omp--v18-4-resume-nomatch.txt",
      // omp 19.9.0: the `/login` provider list prints no hints, a 60-column `/resume` clips them.
      "omp--v18-6-1-login-providers--w61.txt",
      "omp--v19-9-0-menu-login--w114.txt",
      "omp--v19-9-0-menu-login-footer-rows--w114.txt",
      "omp--v19-9-0-resume-nomatch--w114.txt",
      "omp--v19-9-0-w-resume--w60.txt",
      // omp 18.17.0's `/usage` dashboard, a full-screen modal nothing lifts (lab, 2026-11-06).
      "omp--v18-17-0-usage-dashboard--w120.txt",
      // omp 19's Ask form with the keys (omp/ask-form.ts) where no card answers it: the review page with no
      // answer (Enter there sends none), the pointer on `Other`, a text question and a deck of cards.
      "omp--v19-0-0-ask-review-empty--w120.txt",
      "omp--v19-1-1-ask-review-up--w120.txt",
      "omp--v19-9-0-ask-check-review-empty--w88.txt",
      "omp--v19-9-0-ask-deck--w114.txt",
      "omp--v19-9-0-ask-deck-footer--w114.txt",
      "omp--v19-9-0-ask-check-other--w88.txt",
      "omp--v19-9-0-ask-text--w114.txt",
      "omp--v19-9-0-ask-text-footer--w114.txt",
      // omp 19.9.0's full-screen pickers, and the editor `/goal` opens: Escape is the way out of each.
      "omp--v19-9-0-agent-hub--w114.txt",
      "omp--v19-9-0-branch--w114.txt",
      "omp--v19-9-0-copy--w114.txt",
      "omp--v19-9-0-extensions--w114.txt",
      "omp--v19-9-0-goal-editor--w114.txt",
      "omp--v19-9-0-goal-editor--w60.txt",
      "omp--v19-9-0-tree--w114.txt",
      "omp--v19-9-0-tree--w60.txt",
      // omp 18.18.0's `nerd` review with every question unanswered: ask.ts reads only a complete review.
      "omp--v18-18-0-nerd-ask-review-unanswered--w250.txt",
      // omp 18.18.2's batch review with questions still unanswered: never lifted (lab, 2026-11-09).
      "omp--v18-18-2-ask-batch-review-unanswered--w120.txt",
      "omp--v18-4-switch-nomatch.txt",
      "omp--v18-4-switch-quick-roles.txt",
      "omp--v18-4-switch-task.txt",
      // omp 19.7.0's declined `/switch` states keep the Escape card (the 80-col clipped picker has no `⎋ close`).
      "omp--v19-7-0-switch-nomatch--w160.txt",
      "omp--v19-7-0-switch-quick-roles--w160.txt",
      "omp--v19-7-0-switch-task--w160.txt",
    ],
    notModals: [],
  },
  // The model picker and the command palette, which keep the input looking idle while they hold the
  // keyboard. A multi-select clarify stays raw with NO card: under any Hermes panel the rows the card
  // signs tick every second, so a tap could never land (hermes/index.ts `hermesModalOnScreen`). The
  // typed-answer screens are an input, not a modal, so none of those is here.
  hermes: {
    modals: ["hermes--model-picker.txt", "hermes--palette.txt"],
    notModals: [],
  },
} satisfies Record<string, { modals: string[]; notModals: string[] }>;

/** This adapter's own captures, by file prefix. `claude-lab--` is Claude's capture lab, and
 *  opencode's corpus is filed as `oc--`. */
function ownFixtures(agent: string): string[] {
  const prefix = agent === "antigravity" ? "agy" : agent === "opencode" ? "oc" : agent;
  return FIXTURES.filter(
    (f) => f.split("--")[0] === prefix || (prefix === "claude" && f.startsWith("claude-lab--")),
  );
}

describe("the card appears on only these screens", () => {
  it.each(Object.keys(CARD_FIXTURES).map((a) => [a]))(
    "%s shows the card on only these screens",
    (agent) => {
      // SAFETY: `agent` comes from `Object.keys(CARD_FIXTURES)` in the `it.each` above, so it is a
      // key of that object by construction; the cast only restores what `Object.keys` erased.
      const { modals, notModals } = CARD_FIXTURES[agent as keyof typeof CARD_FIXTURES];
      const own = ownFixtures(agent);
      expect(own.length).toBeGreaterThan(0);
      const seen = own.filter((name) => cardOf(pass(agent, fixtureLines(name))) !== null);
      expect(seen.toSorted()).toEqual([...modals, ...notModals].toSorted());
    },
  );

  it("no grok screen showing the agent generating gets the card", () => {
    // ctrl+c is grok's declared key, so a card on a busy pane would offer to INTERRUPT the run.
    for (const name of ["grok--working.txt", "grok--done.txt", "grok--startup.txt"]) {
      expect(cardOf(pass("grok", fixtureLines(name))), name).toBeNull();
    }
  });
});

describe("the declaration tracks the harness", () => {
  // A drift tripwire, not a parse: the card reads NO footer, but the key it declares was read off
  // one. If a harness changes its cancel binding, the string below stops appearing on that dialog
  // and the declaration is re-examined rather than quietly going wrong.
  it.each([
    ["claude", "claude-lab--menu-status-screen--w82.txt", "Esc to cancel"],
    ["codex", "codex--ask-notes-focused.txt", "esc to"],
    ["kiro", "kiro--v3-approval-edit-w120.txt", "esc to close"],
    ["muse", "muse--ask-color-notes-open.txt", "Esc to"],
    ["agy", "agy--permission-bash.txt", "esc to cancel"],
    ["antigravity", "agy--permission-bash.txt", "esc to cancel"],
    ["grok", "grok--permission-rm.txt", "Ctrl+c:cancel"],
    // omp prints the key in text keycaps up to 18.1 and in glyph keycaps from 18.4.
    ["omp", "omp--select-menu.txt", "Esc cancel"],
    ["omp", "omp--v18-4-menu-model.txt", "⎋ close"],
    ["omp", "omp--v18-4-switch-task.txt", "⎋ close · Alt+P session model"],
    // opencode's pickers print the key as a bare `esc` at the end of the title row.
    ["opencode", "oc--agents-picker.txt", "Select agent                                     esc"],
    // ...and its question dialog prints it as `esc dismiss` at the end of the footer.
    ["opencode", "oc--question--tall14.txt", "esc dismiss"],
  ])("%s: a real dialog's footer names the declared key", (agent, fixture, spelling) => {
    const screen = fixtureLines(fixture).map(lineText).join("\n");
    expect(screen).toContain(spelling);
    // …and the declaration is the key that spelling stands for.
    expect(adapterFor(agent)!.cancelKey).toBe(agent === "grok" ? "ctrl+c" : "Escape");
  });
});

describe("the card is built outside the adapter", () => {
  // Nine adapters over the whole corpus: the slowest assertion in the file, and the one that has to
  // stay exhaustive, so it gets its own budget rather than a sample. About 11 s on a dev box and about
  // three times that on the CI runner: 30 s ran out there on 2026-12-09 when agy gained its alert reader.
  it("no adapter's own buildBlocks emits the kind, on any fixture", { timeout: 90_000 }, () => {
    for (const agent of AGENTS) {
      const adapter = adapterFor(agent)!;
      for (const name of FIXTURES) {
        const kinds = adapter.buildBlocks(fixtureLines(name)).map((b) => b.kind);
        expect(kinds, `${agent} / ${name}`).not.toContain("unread-dialog");
      }
    }
  });
});

describe("raw terminal mode", () => {
  it("shows no card: raw terminal means no adapter, so the pass cannot run", () => {
    const lines = fixtureLines("claude-lab--menu-status-screen--w82.txt");
    expect(buildBlocks(lines, { agent: "claude" }).map((b) => b.kind)).toEqual(["unread-dialog"]);
    expect(buildBlocks(lines, { agent: "claude", grammars: false }).map((b) => b.kind)).toEqual([
      "raw",
    ]);
  });
});

describe("the signature", () => {
  it("changes when the screen's tail changes, and survives blank padding", () => {
    const base = fixtureLines("claude-lab--menu-status-screen--w82.txt");
    const first = cardOf(pass("claude", base))!;
    const padded = [...base, ...linesOf("\n\n\n")];
    const second = cardOf(pass("claude", padded))!;
    expect(first.kind === "unread-dialog" && second.kind === "unread-dialog").toBe(true);
    if (first.kind !== "unread-dialog" || second.kind !== "unread-dialog") return;
    expect(second.cancel.signature).toBe(first.cancel.signature);

    // A row added under the footer, which stays within the last rows: Claude's `modalOnScreen`
    // needs a key hint there (ADR 0053 addendum 2026-09-26), so replacing the footer would drop the card.
    const moved = [...base, ...linesOf("something else entirely")];
    const third = cardOf(pass("claude", moved))!;
    if (third.kind !== "unread-dialog") return;
    expect(third.cancel.signature).not.toBe(first.cancel.signature);
    // The bridge's expected_prompt must be LITERAL on-screen text.
    const nonBlank = moved.map(lineText).filter((t) => t.trim() !== "");
    expect(nonBlank.at(-1)).toBe(third.cancel.signature.split("\n").at(-1));
  });
});

describe("known live-box gaps the card inherits", () => {
  // INVERTED per the note this replaces (#274 supersedes the #261 bargain): locateTail now steps
  // over the blank rows a paragraph break leaves inside the draft, so a two-paragraph message
  // binds its prompt, composerReady answers true, and no card draws over the live box. The old
  // bargain (card + two-tap escape hatch) proved actively harmful live: the hatch types without
  // the pre-clear sweep, so each tap appended a full duplicate and verify — reading null forever
  // — withheld every submit.
  it("muse: a draft with a blank row inside it no longer gets the card (#274)", () => {
    const base = fixtureLines("muse--draft-single.txt");
    const texts = base.map(lineText);
    let boxRow = -1;
    for (let i = texts.length - 1; i >= 0; i--) {
      if (texts[i]!.trimStart().startsWith("❯")) {
        boxRow = i;
        break;
      }
    }
    expect(boxRow).toBeGreaterThanOrEqual(0);

    const lines = [
      ...base.slice(0, boxRow + 1),
      ...linesOf("\n  second paragraph"),
      ...base.slice(boxRow + 1),
    ];

    expect(museAdapter.composerReady!(lines)).toBe(true);
    expect(cardOf(pass("muse", lines))).toBeNull();
  });
});

// Harness canary 2026-10-12 (Codex 0.159.3, Grok Build 1.0.50, Muse 1.4.6): with no positive gate,
// the card flashed over the shell each agent leaves behind on exit and over the frames it paints
// before its composer, and on grok it offered ctrl+c to that shell. The text below is what those
// captures show, with the session ids and the shell prompt replaced.
describe("the card stays off the shell an agent exits to, and off its first frames", () => {
  const screen = (...rows: string[]) => splitLines(parseAnsi(rows.join("\n")));
  const SHELL = "host:project user$ ";

  it.each([
    ["codex", screen("Token usage: total=245,954 input=245,944 output=10", "To continue this session, run:", "  codex resume 0000-session", SHELL)],
    ["codex", screen("  >_ OpenAI Codex (v0.159.3)", "", "› Ask Codex to do anything", "", "  ? for shortcuts")],
    ["grok", screen("Finishing session…", "Resume this session with:", "  grok --resume 0000-session", SHELL)],
    ["muse", screen("  Muse Code 1.4.6", "❯ Reply with only OK.", "◆ OK", "To continue this session, run muse resume 0000-session", SHELL)],
    ["muse", screen("  Muse Code 1.4.6")],
    // hermes--exited, with the session id and the shell prompt replaced.
    ["hermes", screen("Resume this session with:", "  hermes --resume 0000-session", "", "Session:        0000-session", SHELL)],
  ])("%s: no card on %#", (agent, lines) => {
    expect(adapterFor(agent)!.composerReady!(lines)).toBe(false);
    expect(adapterFor(agent)!.modalOnScreen!(lines)).toBe(false);
    expect(cardOf(pass(agent, lines))).toBeNull();
  });
});

describe("unread card: where it never shows (M102 spec 03, hard stops 6a and 6b)", () => {
  // 6a: a permission prompt Collie has read keeps its own card. The unread card is only for a screen
  // with no reading, so no captured permission prompt may also produce one.
  // A capture's file name starts with its agent; two lab prefixes name a registered agent another way.
  const PREFIX = new Map([
    ["claude-lab", "claude"],
    ["oc", "opencode"],
  ]);
  const agentOf = (name: string): string | undefined => {
    const head = name.split("--")[0]!;
    const agent = PREFIX.get(head) ?? head;
    return AGENTS.find((known) => known === agent);
  };
  const PERMISSION = FIXTURES.filter((f) => f.includes("--permission-") && agentOf(f) !== undefined);
  it("unread card: the captures hold permission prompts to check", () => {
    expect(PERMISSION.length).toBeGreaterThan(3);
  });
  it.each(PERMISSION)("unread card: never over the read permission prompt in %s", (name) => {
    const blocks = pass(agentOf(name)!, fixtureLines(name));
    expect(cardOf(blocks)).toBeNull();
  });

  // 6b: a screen that asks for a secret drops "Send past this screen". The pane view decides it with the
  // no-echo reader over the same rows the card shows (agent-chat's `unreadSecret`).
  it("unread card: a password prompt the card shows is read as a secret prompt", () => {
    const lines = linesOf("$ sudo systemctl restart demo\n[sudo] password for demo-user: ");
    expect(detectNoEchoPrompt(lines)).not.toBeNull();
    expect(detectNoEchoPrompt(linesOf("$ ls\nREADME.md\n$ "))).toBeNull();
  });
});
