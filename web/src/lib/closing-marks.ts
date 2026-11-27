// CLOSING MARKS (experiments/closing-marks/DESIGN.md): one grammar for every message Collie puts into an agent's
// input with words inline. The message ends with its own closer, `[/walky-talky <id>]` on its own line for a
// WalkyTalky message, ` [/view:<trick>]` at the line's end for a send from an agent view, so the agent can tell
// where the sender's words end and Collie's start again.
//
// THE GUARD IS THE CLEANING, NOT THE ID. A WalkyTalky id is minted by the sender, so an id in the closer proves
// nothing by itself. What holds is that no text inside a message can hold a closer's start: every place that
// writes a closer runs {@link neutraliseClosers} over the inner text first, and the readers on the phone cut
// only the exact closer Collie writes at the very end.
//
// Relative imports only and no layout code: the bridge imports this module (bridge/walky/types.ts,
// bridge/agent-view/service.ts) as the phone does.

/** How a WalkyTalky message's closing line starts. */
export const WALKY_CLOSER_PREFIX = "[/walky-talky";

/** How a view message's closing mark starts. */
export const VIEW_CLOSER_PREFIX = "[/view:";

/** Every closer's start, anywhere in a text, in any case. Matches never overlap: each mark holds one `[`. */
const CLOSER_START = /\[\/(?:walky-talky|view:)/giu;

/**
 * The text with every closer start, of either kind, anywhere and in any case, neutralised: one space goes
 * after its `[` (`[ /walky-talky`, `[ /view:`). The text stays readable, and the guard cannot be undone by the
 * text itself: it only inserts, a space is no part of a mark, and the inserted space sits between the only
 * `[` and the `/` of each match, so no closer start is left and none is made. Idempotent.
 */
export function neutraliseClosers(text: string): string {
  return text.replace(CLOSER_START, (mark) => `[ ${mark.slice(1)}`);
}

/** The mark that ends a send from an agent view, on the same line: `[/view:<trick>]`. */
export function viewCloser(trick: string): string {
  return `${VIEW_CLOSER_PREFIX}${trick}]`;
}

/**
 * A typed WalkyTalky message as the phone shows it: without its closing line when its last line is exactly
 * `[/walky-talky <id>]` for the header's own id (trailing blanks and line ends allowed). A message from a
 * build before the closing line has none, and stays as it is.
 */
export function withoutWalkyCloser(text: string, id: string): string {
  const trimmed = text.replace(/[ \t\r\n]+$/u, "");
  const closer = `${WALKY_CLOSER_PREFIX} ${id}]`;
  if (!trimmed.endsWith(closer)) return text;
  const before = trimmed.slice(0, -closer.length);
  if (before !== "" && !before.endsWith("\n")) return text;
  return before.replace(/\r?\n$/u, "");
}

/**
 * A line sent from an agent view without its closing mark: the line when it ends with ` [/view:<trick>]` for
 * the head's own trick (trailing blanks allowed), cut before it. A line from a build before the mark has none,
 * and stays as it is.
 */
export function withoutViewCloser(line: string, trick: string): string {
  const trimmed = line.replace(/[ \t]+$/u, "");
  const mark = ` ${viewCloser(trick)}`;
  return trimmed.endsWith(mark) ? trimmed.slice(0, -mark.length) : line;
}
