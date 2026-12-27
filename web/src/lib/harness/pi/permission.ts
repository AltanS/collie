// The permission dialog of the pi-permission-system extension (`@gotgenes/pi-permission-system` 51,
// live 2026-12-12, pi--v1100-permission-dialog.txt). It replaces pi's editor at the foot of the screen,
// over the footer rows:
//
//   Permission Required                       or `Permission Required (Subagent)`
//   tool    : bash                            the request's facts, one or more rows
//   rule    : ssh *
//   command : ssh -o BatchMode=yes …
//
//   ▶ (y) Yes                                 the pointer, then the option's own letter
//     (s) Yes, allow bash "ssh *" for this session
//     (n) No
//     (r) No, provide reason
//     (e) Edit pattern                        pi-permission-system 53 adds these two; they open a step
//     (p) Save as a rule…                     of their own, so they walk the pointer but get no button
//
//   ↑/↓ move · enter confirm · esc deny · press a letter, then again to confirm · …
//   <footer rows>
//
// The pointer is a glyph, so the rows read without colour. A letter alone is no safe recipe: a setting
// (`doublePressToConfirm`) decides whether one press or two commit it, and the hint row prints the same
// words either way. Measured: with the setting off, one `n` denied and a second `n` landed in the
// editor. So a tap walks the pointer with Up or Down and confirms with Enter, which commits on the
// first press in both modes. The hint row changes while a letter is armed ("Press y again …"), and the
// reason step has its own; both stay raw. Every label must start as the stock labels do, so a changed
// dialog stays raw. Pure; no pane access.
import { lineText, type StyledLine } from "../../blocks";
import { tailLinesFor } from "../../tail-lines";
import { pointerWalk } from "../menu-hints";
import type { PromptModel, PromptOption } from "../prompt-model";
import { paintedStatus } from "./composer";

export interface PiPermissionRegion {
  model: PromptModel;
  startLine: number;
}

const HINT = /^↑\/↓ move · enter confirm · esc deny · press a letter, then again to confirm(?: · .*)?$/;
const COUNTDOWN = / · unanswered, denies in \d+s$/;
const TITLE = /^(Permission Required(?: \(Subagent\))?)$/;
const OPTION = /^(▶| ) \((\S)\) ((?:Yes|No)\b.*|Edit pattern|Save as a rule…)$/;
const ANSWER = /^(?:Yes|No)\b/;
// The footer under the dialog: pi's own rows and the status rows extensions add, painted as pi paints
// them (`paintedStatus`), or none. Plain output or an editor there means the dialog scrolled away or is
// text quoted above an editor, not the open dialog.
// Fabric's activity panel (a blank row, a head row and one row per shell or agent) can sit under them.
// This counts every row, blank ones too, and only bounds the search for the hint row. The limit that
// holds is `tailLinesFor`'s: at most 10 non-blank footer rows, what the bridge can still bind a tap over.
const MAX_FOOTER_ROWS = 12;
// The facts between the title and the options; a long request is cut by the dialog itself.
const MAX_HEADER_ROWS = 40;

/** The permission dialog at the foot of the screen, or null. */
export function detectPiPermission(lines: StyledLine[]): PiPermissionRegion | null {
  const texts = lines.map((l) => lineText(l).trimEnd());
  let end = texts.length;
  while (end > 0 && texts[end - 1] === "") end--;
  let hint = -1;
  for (let i = end - 1; i >= 0 && end - 1 - i <= MAX_FOOTER_ROWS; i--) {
    if (HINT.test(texts[i]!)) {
      hint = i;
      break;
    }
  }
  if (hint < 1 || texts[hint - 1] !== "") return null;
  const footer = lines.slice(hint + 1, end);
  if (footer.length > 0 && !paintedStatus(footer)) return null;
  // The footer ticks, so it is not bound: the model names how far above the screen's end the dialog
  // ends. Past the widest window no tap could land, so there is no card.
  const tail = tailLinesFor(texts.slice(hint + 1, end).filter((t) => t !== "").length);
  if (tail === null) return null;

  const rows: { label: string; key: string; pointed: boolean }[] = [];
  let first = hint - 2;
  for (; first >= 0; first--) {
    const option = OPTION.exec(texts[first]!);
    if (option === null) break;
    rows.unshift({ pointed: option[1] === "▶", key: option[2]!, label: option[3]! });
  }
  first++;
  if (rows.length < 2 || first < 2 || texts[first - 1] !== "") return null;
  const pointed = rows.findIndex((r) => r.pointed);
  if (pointed < 0 || rows.filter((r) => r.pointed).length !== 1) return null;

  let title = -1;
  for (let i = first - 2; i >= 0 && first - i <= MAX_HEADER_ROWS; i--) {
    if (TITLE.test(texts[i]!)) {
      title = i;
      break;
    }
    if (texts[i] === "") return null;
  }
  if (title < 0) return null;

  const options: PromptOption[] = rows.flatMap((r, i) =>
    ANSWER.test(r.label) ? [{ label: r.label, keys: pointerWalk(pointed, i), keyLabel: r.key }] : [],
  );
  const region = texts.slice(title, hint + 1);
  const model: PromptModel = {
    question: TITLE.exec(texts[title]!)![1]!,
    options,
    family: "permission",
    // The request: what the person allows or denies, so it shows on the card.
    subject: lines.slice(title + 1, first - 1),
    signature: region.join("\n"),
    // A walk moves the pointer, and the first key stops the countdown on the hint row; the rest is
    // the dialog's identity.
    coreSignature: region.map((t) => t.replace(/^▶ \(/, "  (").replace(COUNTDOWN, "")).join("\n"),
  };
  if (tail !== undefined) model.bindTail = tail;
  return { startLine: title, model };
}
