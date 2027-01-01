// The MENU MODEL — the harness-NEUTRAL payload of a `menu` Block.
//
// A "menu" is the generic modal contract: a full-screen picker no specific dialog grammar owns
// (Claude's `/model` picker and its kin), driven ENTIRELY by the keys the screen printed in its own
// footer. Any adapter can produce one; the renderer (components/menu-block.tsx) and the race guard
// (lib/menu-action.ts) are written against these types alone, never against a harness's internals.
//
// Types + the pure identity comparators — no detection, no keys, no harness conventions. The shared
// derivation helpers live in menu-hints.ts; Claude's reference detector is harness/claude/menu.ts;
// the ban on synthesised digits is .adr/0009. This module imports only the row comparator of its sibling
// prompt model, so `lib/blocks.ts` can re-export it without a cycle.

import { sameRows, type BesidePanel } from "./prompt-model";

/** One footer-named action, up-levelled into a tappable button. */
export interface MenuAction {
  /** The footer's own verb phrase, sentence-capitalised ("set as default" → "Set as default"), or the
   *  words of a row inside the region that says what the key does now (Claude's "Esc will approve …"). */
  label: string;
  /** The keys to send — always exactly the key the footer named, never a digit an adapter inferred. */
  keys: string[];
  /** The Esc segment: renders as the de-emphasised/ghost control rather than a peer action. Dropped
   *  when a row inside the region says Esc commits something. */
  cancel?: boolean;
}

/** What an `←/→ to <verb>` row advertises: the verb, and the value the arrows act on. */
export interface MenuLeftRight {
  /** The verb the row named — "adjust" in "◐ Medium effort ←/→ to adjust". */
  verb: string;
  /**
   * The row's leading text, trimmed — "◐ Medium effort". This is the CURRENT VALUE of whatever the
   * arrows adjust, so it changes every time one is pressed; detection re-runs each poll, so the UI
   * label tracks it. Never compare it for menu identity (lib/menu-action.ts).
   */
  label: string;
  /**
   * The ordered scale the arrows move along, left to right, exactly as the screen printed it on one
   * row. Present ONLY when the screen printed the whole scale (Claude's `/effort` slider prints its
   * six levels under the marker); absent when the screen printed the current value alone (the
   * `/model` picker's `◐ Medium effort ←/→ to adjust` row). When it is present, `label` is always one
   * of `values`.
   *
   * What it buys the card: a tap on any value is the DELTA in arrow presses between the current
   * index and that one, so the operator reaches a level the screen never named a key for without
   * Collie inventing one (.adr/0054).
   */
  values?: string[];
}

/** The arrow affordances the screen advertises (absent = it showed no sign of them). Never assumed:
 *  an adapter sets these only where the screen itself said the arrows do something. */
export interface MenuNav {
  /** A highlighted row exists, so Up/Down move the selection. */
  upDown: boolean;
  /** The `←/→ to <verb>` row's verb + current value, when the screen carries one. */
  leftRight?: MenuLeftRight;
}

/** A recognised generic menu: its title, the keys it named, and its freshness signature. */
export interface MenuModel extends BesidePanel {
  /** The screen's own heading — e.g. "Select model". */
  title: string;
  actions: MenuAction[];
  nav: MenuNav;
  /**
   * A byte-signature of the region the menu was derived from. The race guard compares it so a tap on
   * a stale render (the highlight has since moved, or a different picker is up) can't fire its key at
   * the screen that replaced it. Herdr's `revision` is a stub, so this is the load-bearing check —
   * it MUST be non-empty and MUST change when the region's text changes.
   */
  signature: string;
  /**
   * Present on a card lifted off a notice drawn ABOVE the agent's live input box (Claude Code's
   * "Heads up" notice, surface/notice.ts): the box keeps the keyboard, so the card owns none of it
   * (dialog-contract.ts `blockOwnsKeyboard`) and the composer stays free. `draft` says the box holds
   * text: a digit typed then would join the draft instead of answering, so the card's keys are off.
   * `body`, when the notice printed one (the explanation after Learn more), is the inclusive range of
   * the card's own `lines` that holds it, counted from the notice's head row.
   */
  liveBox?: { draft: boolean; body?: { start: number; end: number } };
  /**
   * A select dialog drawn over the harness's live input box, the box still on screen under it (Claude
   * Code 2.1.348's auto mode setup prompt, harness/claude/dialog-over-box.ts). Unlike `liveBox`, the
   * dialog holds the keys, so the card is an ordinary menu of the keys its footer printed. Its
   * `signature` runs from the dialog's top edge through the box's bottom edge: the bridge binds a tap
   * only while that box still stands inside its tail window.
   */
  overBox?: true;
  /**
   * The tail window the region may end in (`expected_tail_lines`, lib/tail-lines.ts), for a menu drawn
   * above its harness's live chrome: the rows under it are the box and the rows under the box, not
   * the menu. Absent: the bridge's default window.
   */
  bindTail?: number;
  /**
   * The region's rows are what the card's one action commits to (a tool call a tap approves): the card
   * wraps them, as the prompt card wraps its subject, so a person reads every row whole before the tap and
   * no part of the call hides past the card's right edge. Absent: the rows pan sideways, as before.
   */
  wrapRows?: true;
}

/** Whether two derivations are the SAME on-screen menu — the decisive check for a COMMITTING key.
 *  `signature` (the region's text, highlight included) is what makes it decisive; the title/action
 *  comparison stays as a cheap fast-path and to keep the intent explicit.
 *
 *  Part of the CONTRACT, not of any harness: the race guard (lib/dialog-guard.ts) compares whatever
 *  adapter produced the block through exactly these two functions. */
export function menusEqual(a: MenuModel, b: MenuModel): boolean {
  // A notice card over a box that now holds a draft (`liveBox.draft`): a digit would join the draft.
  if (a.liveBox?.draft === true || b.liveBox?.draft === true) return false;
  return sameRows(a, b, (m) => m.signature) && menusSameIdentity(a, b);
}

/** Whether two derivations are the same menu SCREEN, ignoring which row is highlighted. The weaker
 *  comparison the non-committal arrow keys use — a moved highlight is the expected outcome of the
 *  previous arrow tap, not evidence the screen changed underneath us. */
export function menusSameIdentity(a: MenuModel, b: MenuModel): boolean {
  return (
    a.title === b.title &&
    a.nav.upDown === b.nav.upDown &&
    // Only the VERB: `leftRight.label` is the live value the arrows adjust ("◐ Medium effort"), so a
    // Left/Right tap changes it by design — comparing it would make every second arrow tap fail.
    a.nav.leftRight?.verb === b.nav.leftRight?.verb &&
    // …and the SCALE, when the screen printed one. The scale is the set of values the arrows move
    // along, which an arrow tap never changes — so comparing it strengthens identity rather than
    // breaking the second arrow tap the way comparing `label` would.
    sameScale(a.nav.leftRight?.values, b.nav.leftRight?.values) &&
    a.actions.length === b.actions.length &&
    a.actions.every(
      (x, i) =>
        x.label === b.actions[i]!.label &&
        x.keys.length === b.actions[i]!.keys.length &&
        x.keys.every((k, j) => k === b.actions[i]!.keys[j]),
    )
  );
}

/** Two scales are the same when both are absent, or both list the same strings in the same order.
 *  One present and one absent is a different screen, not a moved marker. */
function sameScale(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
