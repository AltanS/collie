// WHICH ROW A PRESS BELONGS TO, AND WHO OWNS ITS HOLD (hooks/use-row-hold.ts, ADR 0202's addendum of 2026-12-02).
//
// A list whose rows can move puts the row's hold in ONE place: the delegated host around the list. The host carries
// `data-row-hold` while its drag is on, and the attribute's value is the selector of its rows (`[data-order-key]`,
// `[data-pane-key]`). A row's own long press (hooks/use-long-press.ts) asks {@link rowHoldOwns} on every press and
// stands down when the answer is yes, so the hold of a row that can move arms the row and never opens its menu on its
// own. A row that cannot move (no key, or a host whose drag is off) keeps its own long press, exactly as before.
//
// A ROW BOX. A control drawn over a row but outside its element (the unseen mark's tap target, which cannot nest in
// the row's own `<button>`) sits in a wrapper marked `data-row-box`: a press on it belongs to the row in that box, so
// a hold that starts on the mark arms the row as a hold anywhere else does.
//
// PURE DOM. No React, no store.

/** The attribute a host carries while it owns the hold of its rows. Its value is the selector of those rows. */
export const ROW_HOLD_ATTR = "data-row-hold";

const ROW_BOX = "[data-row-box]";

/** The row of `selector` that a press on `target` belongs to, inside `host`; null when it belongs to none. */
export function rowIn(target: EventTarget | null, host: Element, selector: string): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>(selector) ?? target.closest(ROW_BOX)?.querySelector<HTMLElement>(selector) ?? null;
  return row !== null && host.contains(row) ? row : null;
}

/** Whether a host's row hold owns a press on `el`: `el` belongs to a row of the nearest host whose drag is on. */
export function rowHoldOwns(el: Element): boolean {
  const host = el.closest(`[${ROW_HOLD_ATTR}]`);
  const selector = host?.getAttribute(ROW_HOLD_ATTR);
  if (host === null || host === undefined || selector === null || selector === undefined || selector === "") return false;
  return rowIn(el, host, selector) !== null;
}
