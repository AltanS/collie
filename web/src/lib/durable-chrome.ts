// WHETHER A PROGRAM'S PANE HAS ANY BOTTOM CHROME TO DRAW.
//
// A durable program declares what it takes (`caps`, docs/durable-sdk.md "Caps"), and the phone draws a
// control only for a cap it declared. Text from the phone is the `send` cap (`sendTurn` on /api/config).
// A program with no `send` has no text box. A read-only program, one that declares `history` alone, then
// has nothing left in the block under the conversation, so the block is not drawn and the conversation
// fills the screen.
//
// Each field is a control this pane would draw. A control that is declared but has nothing to show now
// (no action listed, no question open) does not count.

export interface DurableChromeOffer {
  /** The program takes text from the phone (`sendTurn`): the text box and its send button. */
  send: boolean;
  /** A question of the program is open on the pane. */
  asks: boolean;
  /** The program declares `programActions` and lists at least one button for this pane. */
  actions: boolean;
  /** The program can stop a turn (`abortTurn`). */
  stop: boolean;
  /** The program lists starters (`starters`). */
  starters: boolean;
}

/** Whether the pane's bottom block is drawn: at least one of its controls is on offer. Pure. */
export function durableChromeDrawn(offer: DurableChromeOffer): boolean {
  return offer.send || offer.asks || offer.actions || offer.stop || offer.starters;
}
