// The Claude Code adapter — the one agent whose TUI shape is VERIFIED (input box, menu footers,
// stepper header) against the fixture corpus in web/src/fixtures/panes/*.txt. Its detectors
// (prompt-select, wizard, preview-select, chrome, markers) live alongside this file; this module
// wires them into the two HarnessAdapter surfaces: the block pipeline (claudeBuildBlocks) and the
// chrome re-surfacing probes (extractStatusLines / extractInputDraft, re-exported from ./chrome).
//
// Every OTHER agent (opencode, pi, a bare shell, or an unknown/absent agent) has an unverified
// TUI shape, so it has no adapter and keeps the plain raw terminal mirror — running Claude's matchers
// on it could mis-lift a menu, strip real output as "chrome", or paint a bogus status strip.

import { lineText, trimTrailingBlank, type Block, type StyledLine } from "../../blocks";
import type { DialogDetector, HarnessAdapter } from "../types";
import { detectPreviewSelectRegion } from "./preview-select";
import { detectWizardRegion } from "./wizard";
import { detectMultiSelectRegion } from "./multi-select";
import { detectPromptSelectRegion } from "./prompt-select";
import { detectEffortRegion } from "./effort";
import { detectResumePickerRegion } from "./resume";
import { detectSwitchModelRegion } from "./switch-model";
import { detectMarketplacesRegion } from "./marketplaces";
import { detectMenuRegion } from "./menu";
import { detectDialogOverBox, dialogOverBoxShown } from "./dialog-over-box";
import { detectAutocompleteRegion } from "./autocomplete";
import { detectAbovePromptNotice } from "./above-prompt-notice";
import { detectAuthBox } from "./auth-box";
import { detectLoginMethodsRegion } from "./login-methods";
import { detectFirstRunThemeRegion } from "./first-run-theme";
import { detectFirstRunContinueRegion } from "./first-run-continue";
import { detectSignInCard } from "../sign-in-card";
import { CLAUDE_IDLE } from "./markers";
import { dialogRowShown } from "../../surface/frame";
import {
  stripChrome,
  extractStatusLines,
  extractAgentsFooter,
  extractInputDraft,
  hasInputBox,
  namesAModalKey,
  inputBoxTail,
} from "./chrome";
import { cutBuddy } from "./buddy";
import { dropClosingRule } from "./closing-rule";
import { dropTaskChecklist } from "./task-checklist";
import { collapsesAsPaste, isPastePlaceholderOnly, pasteCarriesSend } from "./paste";

/**
 * Claude's block pipeline: detect a tail dialog (preview / wizard / prompt-select), replacing it with
 * a typed block and keeping everything above it raw; otherwise strip trailing chrome. Any detection
 * miss falls back to a single raw block — the universal T1 behaviour. The registry only ever hands
 * this function a Claude pane, so there is no per-agent gate here.
 */
export function claudeBuildBlocks(input: StyledLine[]): Block[] {
  // The ONE place the closing rule a named session draws under a dialog (2.1.296, closing-rule.ts)
  // is taken off, so every grammar below, the race guard that re-derives through this function and
  // the unread-dialog probes read the same rows an unnamed session shows. The task checklist 2.1.299
  // draws under the dialog (task-checklist.ts) sits below that rule, so it goes first.
  const lines = dropClosingRule(dropTaskChecklist(input));
  // The preview variant runs FIRST: its footer is the most specific anchor ("n to add notes"),
  // and although the wizard/prompt-select detectors can't match its layout (their footer-gap
  // guards fail on the tall preview pane), ordering by specificity keeps the arbitration obvious.
  const previewRegion = detectPreviewSelectRegion(lines);
  if (previewRegion) {
    const before = trimTrailingBlank(lines.slice(0, previewRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({
      kind: "preview-select",
      preview: previewRegion.model,
      lines: lines.slice(previewRegion.startLine),
    });
    return blocks;
  }

  // The wizard runs before prompt-select: its question phase also carries a select footer, so
  // prompt-select's detector would otherwise have to arbitrate (today it bails on the stepper
  // header — that bail stays as a safety net for a wizard this detector misses).
  const wizardRegion = detectWizardRegion(lines);
  if (wizardRegion) {
    const before = trimTrailingBlank(lines.slice(0, wizardRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "wizard", wizard: wizardRegion.model, lines: lines.slice(wizardRegion.startLine) });
    return blocks;
  }

  // Multi-select runs after the wizard, before prompt-select: its checkbox screen also carries a
  // select footer, but its `[ ]`/`[✔]` rows + single-question stepper are unique to it (prompt-select
  // bails on the multi-step glyph, wizard on the 2-chip stepper), so ordering keeps arbitration clear.
  const multiRegion = detectMultiSelectRegion(lines);
  if (multiRegion) {
    const before = trimTrailingBlank(lines.slice(0, multiRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "multi-select", multi: multiRegion.model, lines: lines.slice(multiRegion.startLine) });
    return blocks;
  }

  const region = detectPromptSelectRegion(lines);
  if (region) {
    const before = trimTrailingBlank(lines.slice(0, region.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: region.model, lines: lines.slice(region.startLine) });
    return blocks;
  }

  // The `/effort` slider (effort.ts) — a specific grammar for a screen the generic one below CAN
  // claim but cannot read: the value lives in the `▲`'s column, and the arrows are advertised by the
  // footer itself, which the generic detector never scans (and must not, since MENU_ARROW_ROW
  // matches that line with an empty value and the rest of the footer as its verb).
  const effortRegion = detectEffortRegion(lines);
  if (effortRegion) {
    const before = trimTrailingBlank(lines.slice(0, effortRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: effortRegion.model, lines: lines.slice(effortRegion.startLine) });
    return blocks;
  }

  // The `/resume` session picker (resume.ts, .adr/0058) — another screen the generic menu CAN claim
  // but cannot drive: its footer never names Enter or the arrows, so the generic card could only
  // cancel. Recognised by its own title, search box and footer, it lifts as a pointed list whose
  // taps walk the `❯` and send Enter, the one unprinted key ADR 0058 allows on this dialog alone.
  const resumeRegion = detectResumePickerRegion(lines);
  if (resumeRegion) {
    const before = trimTrailingBlank(lines.slice(0, resumeRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: resumeRegion.model, lines: lines.slice(resumeRegion.startLine) });
    return blocks;
  }

  // The "Switch model?" confirmation (switch-model.ts) — the footerless screen the `/model` picker
  // opens when the conversation is cached. No footer names a key and no "Do you want to" question
  // makes it a permission dialog, so every grammar above declines it and the generic menu below
  // could not read it either. Recognised by its own title under the `▔` edge and its two numbered
  // rows, it lifts as a pointed list: a tap is the arrow walk from the `❯` plus Enter, never a digit.
  const switchModelRegion = detectSwitchModelRegion(lines);
  if (switchModelRegion) {
    const before = trimTrailingBlank(lines.slice(0, switchModelRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: switchModelRegion.model, lines: lines.slice(switchModelRegion.startLine) });
    return blocks;
  }

  // The `/plugin` Marketplaces tab and a marketplace's detail screen (marketplaces.ts). Their footers
  // say "Enter to select", which files them as a question the question grammars cannot read, so the
  // generic menu below stands aside. Recognised by their own words, they lift as a menu of the keys
  // the footer printed, minus remove, whose confirm the phone cannot read.
  const marketplacesRegion = detectMarketplacesRegion(lines);
  if (marketplacesRegion) {
    const before = trimTrailingBlank(lines.slice(0, marketplacesRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: marketplacesRegion.model, lines: lines.slice(marketplacesRegion.startLine) });
    return blocks;
  }

  // LAST RESORT: a modal screen none of the specific grammars claimed, driven by the keys its own
  // footer names (menu.ts). It runs after all seven deliberately — every grammar above encodes a
  // VERIFIED keystroke recipe for a dialog it recognises, and this one only knows what the screen
  // printed. It must never pre-empt them; it exists to catch what they decline (the `/model` picker),
  // where the alternative is no buttons at all and a composer send typed into the picker.
  // The FIRST RUN's theme step (first-run-theme.ts): no footer names a key and Esc does nothing there,
  // so the generic menu below could not read it. A tap walks the pointer and sends Enter (measured).
  const firstRunTheme = detectFirstRunThemeRegion(lines);
  if (firstRunTheme) {
    const before = trimTrailingBlank(lines.slice(0, firstRunTheme.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: firstRunTheme.model, lines: lines.slice(firstRunTheme.startLine) });
    return blocks;
  }

  // The FIRST RUN's "Press Enter to continue…" steps after a sign-in (first-run-continue.ts): the
  // screen prints one key and no footer, so the generic menu below could not read it. A one-key card.
  const firstRunContinue = detectFirstRunContinueRegion(lines);
  if (firstRunContinue) {
    const before = trimTrailingBlank(lines.slice(0, firstRunContinue.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: firstRunContinue.model, lines: lines.slice(firstRunContinue.startLine) });
    return blocks;
  }

  // The SIGN-IN METHOD PICKER of `/login` (login-methods.ts): its footer names Esc alone, so the menu
  // grammar below would offer no way to choose. A digit alone chooses, so it lifts as a choice card.
  const loginMethods = detectLoginMethodsRegion(lines);
  if (loginMethods) {
    const before = trimTrailingBlank(lines.slice(0, loginMethods.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "prompt-select", prompt: loginMethods.model, lines: lines.slice(loginMethods.startLine) });
    return blocks;
  }

  // The SIGN-IN PANEL of `/login` over its field (sign-in-card.ts): the address as one link, the field
  // left to the composer, which the profile's sign-in layout reads as the input box.
  const signIn = detectSignInCard(lines, CLAUDE_IDLE);
  if (signIn) {
    const before = trimTrailingBlank(lines.slice(0, signIn.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "box-text", boxText: signIn.model, lines: lines.slice(signIn.startLine) });
    return blocks;
  }

  const menuRegion = detectMenuRegion(lines);
  if (menuRegion) {
    const before = trimTrailingBlank(lines.slice(0, menuRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: menuRegion.model, lines: lines.slice(menuRegion.startLine) });
    return blocks;
  }

  // A select DIALOG drawn over the live box (dialog-over-box.ts): the box is still on screen, so the
  // generic menu above declines it, but the dialog holds the keys. The rows under it stay as they are.
  const overBox = detectDialogOverBox(lines);
  if (overBox) {
    const before = trimTrailingBlank(lines.slice(0, overBox.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: overBox.model, lines: lines.slice(overBox.startLine, overBox.endLine + 1) });
    return blocks;
  }

  // A NOTICE above the live box (above-prompt-notice.ts): a card on a screen whose input box keeps the
  // keyboard. Every grammar above needs the box gone or a footer that names keys, so none claims it;
  // the transcript above the notice stays raw, and the box is stripped as on any idle screen.
  const noticeRegion = detectAbovePromptNotice(lines);
  if (noticeRegion) {
    const before = trimTrailingBlank(lines.slice(0, noticeRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({ kind: "menu", menu: noticeRegion.model, lines: lines.slice(noticeRegion.startLine, noticeRegion.endLine + 1) });
    return blocks;
  }

  // The AUTHENTICATION BOX (auth-box.ts) Claude draws over its live input box while `awsAuthRefresh`
  // runs: a card of the box's text and links, lifted out of the mirror. Like the notice above it, it
  // leaves the keyboard to the input box, so it owns none; the transcript above it stays raw and the
  // input box and the status rows under it are stripped as on any idle screen.
  const authBoxRegion = detectAuthBox(lines);
  if (authBoxRegion) {
    const before = trimTrailingBlank(lines.slice(0, authBoxRegion.startLine));
    const blocks: Block[] = [];
    if (before.length > 0) blocks.push({ kind: "raw", lines: before });
    blocks.push({
      kind: "box-text",
      boxText: authBoxRegion.model,
      lines: lines.slice(authBoxRegion.startLine, authBoxRegion.endLine + 1),
    });
    return blocks;
  }

  // The COMPLETION POPUP (autocomplete.ts) — a non-raw block that is not a dialog. It runs last
  // because it is the least specific tail shape, and it is gated on the input box's tail being
  // CLASSIFIED as the popup (chrome.ts), because that is what separates a live composer with a popup
  // under it from a modal, and from popup-shaped rows under a box whose draft is not a slash command.
  // `stripChrome` below has already had to find the same box and the same tail, so the two answers
  // cannot disagree.
  //
  // The transcript above stays raw and the box stays stripped, exactly as on any other idle screen —
  // the popup is simply lifted out of the mirror, where a 220-column list soft-wrapped into an
  // unreadable wall on a phone, and rendered as a list. An `unknown` tail gets no block of its own: it
  // is left on the raw mirror by stripChrome, below the transcript.
  if (inputBoxTail(lines) === "autocomplete") {
    const autoRegion = detectAutocompleteRegion(lines);
    if (autoRegion) {
      const before = trimTrailingBlank(stripChrome(lines));
      const blocks: Block[] = [];
      if (before.length > 0) blocks.push({ kind: "raw", lines: before });
      blocks.push({
        kind: "autocomplete",
        autocomplete: autoRegion.model,
        lines: lines.slice(autoRegion.startLine),
      });
      return blocks;
    }
  }

  return [{ kind: "raw", lines: stripChrome(lines) }];
}

export { extractStatusLines, extractAgentsFooter, extractInputDraft };

/** A detector over the rows `claudeBuildBlocks` reads: the closing rule and task checklist taken off. */
function onPrepared(detect: (lines: StyledLine[]) => object | null): DialogDetector["detect"] {
  return (input) => detect(dropClosingRule(dropTaskChecklist(input)));
}

/**
 * The detectors `claudeBuildBlocks` runs, in its order, for the unread-dialog card's report (ADR 0123,
 * amendment 2026-10-28). The completion popup is gated on the box's tail exactly as it is above.
 */
const CLAUDE_DIALOG_DETECTORS: readonly DialogDetector[] = [
  { name: "preview-select", detect: onPrepared(detectPreviewSelectRegion) },
  { name: "wizard", detect: onPrepared(detectWizardRegion) },
  { name: "multi-select", detect: onPrepared(detectMultiSelectRegion) },
  { name: "prompt-select", detect: onPrepared(detectPromptSelectRegion) },
  { name: "effort", detect: onPrepared(detectEffortRegion) },
  { name: "resume-picker", detect: onPrepared(detectResumePickerRegion) },
  { name: "switch-model", detect: onPrepared(detectSwitchModelRegion) },
  { name: "marketplaces", detect: onPrepared(detectMarketplacesRegion) },
  { name: "first-run-theme", detect: onPrepared(detectFirstRunThemeRegion) },
  { name: "first-run-continue", detect: onPrepared(detectFirstRunContinueRegion) },
  { name: "login-methods", detect: onPrepared(detectLoginMethodsRegion) },
  { name: "sign-in", detect: onPrepared((lines) => detectSignInCard(lines, CLAUDE_IDLE)) },
  { name: "menu", detect: onPrepared(detectMenuRegion) },
  { name: "dialog-over-box", detect: onPrepared(detectDialogOverBox) },
  { name: "above-prompt-notice", detect: onPrepared(detectAbovePromptNotice) },
  { name: "auth-box", detect: onPrepared(detectAuthBox) },
  { name: "autocomplete", detect: onPrepared((lines) => (inputBoxTail(lines) === "autocomplete" ? detectAutocompleteRegion(lines) : null)) },
];

// How many of the screen's last non-blank rows may carry a modal's mark. A footer wraps onto at most
// three rows (menu-hints MAX_FOOTER_ROWS), and a hint can sit a row or two above it.
const MODAL_HINT_ROWS = 6;

// A select's live pointer on a numbered row ("❯ 1. Yes"), and a bare "Press Enter to continue" style
// prompt, whose key token `namesAMenuKey` does not take. Either is a modal a shell prompt never is.
const POINTED_OPTION_ROW = /^\s*❯\s*\d+\.\s+\S/;
const PRESS_KEY_PROMPT = /\bpress\s+(?:enter|esc|escape|any key)\b/i;

/** Whether the screen's last non-blank rows show a Claude modal: a row naming a key the way a modal's
 *  footer does, a pointed numbered option, or a "Press Enter" prompt. */
function tailNamesAKey(input: StyledLine[]): boolean {
  const lines = dropClosingRule(dropTaskChecklist(input));
  const rows: string[] = [];
  for (let i = lines.length - 1; i >= 0 && rows.length < MODAL_HINT_ROWS; i--) {
    const text = lineText(lines[i]!);
    if (text.trim() !== "") rows.push(text);
  }
  const texts = lines.map(lineText);
  return rows.some((t) => namesAModalKey(t, texts) || POINTED_OPTION_ROW.test(t) || PRESS_KEY_PROMPT.test(t));
}

export const claudeAdapter: HarnessAdapter = {
  agent: "claude",
  buildBlocks: claudeBuildBlocks,
  extractStatusLines,
  extractAgentsFooter,
  extractInputDraft,
  cutBesideBox: cutBuddy,
  // The reply path's pre-flight: Claude's input box is exactly what `hasInputBox` finds, and its
  // absence is exactly the condition under which typing lands in a modal instead (#34's shape).
  // A select dialog drawn over the box (dialog-over-box.ts) holds the keys while the box stays on
  // screen, so the box is found and still not what a key reaches.
  composerReady: (lines) => {
    const prepared = dropClosingRule(dropTaskChecklist(lines));
    return hasInputBox(prepared) && !dialogOverBoxShown(prepared);
  },
  // The way OUT of a Claude modal, for the unread-dialog card (.adr/0053). Every Claude footer that
  // names one names `Esc to cancel` — the `/model` picker, the rewind screen, the config screens and
  // the `/effort` slider all print it, and `claude/markers.ts` treats the phrase as background chrome
  // precisely because it is on so many of them.
  cancelKey: "Escape",
  // Every Claude modal the card has ever been right about names a key in its last rows: "Esc to
  // cancel", "Esc to close", "enter to return", "Enter to select" (the allow-list in
  // unread-dialog.test.ts), and a missed select still shows its `❯ N.` pointer. The shell prompt
  // under a starting or exiting Claude shows none of these.
  // The first-run theme step names no key at all; its own words, named in the profile
  // (`idle.dialogRows`), say a dialog holds the keys, so the composer never types into it.
  // A select dialog drawn over the live box names its keys above the box, and the rows under the box may
  // push its footer out of the last rows tailNamesAKey reads: it holds the keys all the same
  // (dialog-over-box.ts), so the card offers its way out where no menu card lifts.
  modalOnScreen: (lines) =>
    tailNamesAKey(lines) || dialogRowShown(lines, CLAUDE_IDLE) || dialogOverBoxShown(dropClosingRule(dropTaskChecklist(lines))),
  dialogDetectors: CLAUDE_DIALOG_DETECTORS,
  // Long sends never appear in the box as themselves — Claude collapses them into `[Pasted text #N
  // +M lines]` — so the reply guard's literal match can't verify them and the send stalls. These two
  // read that token: as send evidence when it's consistent with what we typed (.adr/0010), and as
  // "this isn't the user's text" for the stranded-draft preview's Take over.
  draftCarriesSend: pasteCarriesSend,
  draftIsOpaque: isPastePlaceholderOnly,
  // A send long enough to collapse goes as one bracketed paste; see `collapsesAsPaste`.
  bracketedPaste: collapsesAsPaste,
};
