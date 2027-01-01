// The READ-ONLY-DIALOG MODEL — the harness-neutral payload of a `read-only-dialog` Block.
//
// A read-only dialog is a modal a grammar DID read: it knows the rows, the pointer and the footer,
// and it can say which captured family the screen belongs to. This build deliberately wires no answer
// controls for it. The screen still owns the terminal keyboard, so the kind has a row in
// dialog-contract.ts; what it does not carry is anything a tap could send. `lifted()` returns null,
// `emittableKeySends()` returns an empty list, and the card has no cancel model.
//
// Types + the pure comparators — no detection, no harness conventions. This module imports nothing,
// so `lib/blocks.ts` can re-export it without a cycle.

/** A modal the adapter recognised but does not answer. */
export interface ReadOnlyDialogModel {
  /**
   * Which captured dialog family the named detector matched — for example `permission`,
   * `session-lock` or `trust`. An open string because the kind is harness-neutral: the
   * next adapter names its own families rather than widening a Devin union.
   */
  readonly family: string;
  /** The dialog's own headline, for the card and diagnostics. Display-only: it plays no part in identity. */
  readonly title: string;
  /**
   * The lifted tail region's literal text, from its identifying head or subject rows through the
   * footer. It is non-empty and moves when any visible dialog row moves. One field serves both
   * contract accessors: there is no narrower sub-region a future answer binding would want that the
   * whole dialog is not.
   */
  readonly signature: string;
}

/** Whether two derivations are the SAME dialog in the SAME visible state.
 *
 *  Part of the contract, not of any harness: the race guard compares whatever produced the block
 *  through exactly this function. A keyless card has no tap whose own effect should be ignored, so
 *  the committing comparison and the identity comparison are the same strict one. */
export function readOnlyDialogsEqual(a: ReadOnlyDialogModel, b: ReadOnlyDialogModel): boolean {
  return readOnlyDialogsSameIdentity(a, b);
}

/** Whether two derivations are the same dialog. Strictness is the safe side here: nothing on the
 *  card is expected to move under a Collie tap, because the card sends nothing. */
export function readOnlyDialogsSameIdentity(a: ReadOnlyDialogModel, b: ReadOnlyDialogModel): boolean {
  return a.family === b.family && a.signature === b.signature;
}
