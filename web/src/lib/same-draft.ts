// Whether the text a send carries is the draft the agent's box already holds (2026-12-23). Take over copies the
// terminal's draft to the phone and leaves the box as it is, so the send that follows meets its own words there.
// Only the bridge's own read of the box decides: it is the read the refusal's rows hash covers. That read joins
// the box's rows with a space, also inside a word that wrapped, so white space counts, unless the text is the one
// Take over copied from those same rows.

import type { SendReply } from "@/lib/send-protocol";

type DraftRead = Pick<SendReply, "draftText" | "draftCut">;

const words = (text: string): string => text.trim().replace(/\s+/gu, " ");
const bare = (text: string): string => text.replace(/\s+/gu, "");

/** The whole draft of the box as the bridge read it, or null: a cut or missing read proves nothing. */
function wholeDraft(reply: DraftRead): string | null {
  return reply.draftCut === true || reply.draftText === undefined || bare(reply.draftText) === "" ? null : reply.draftText;
}

/** Whether `text` is the whole draft in the box. `takenOver`: what Take over last copied, or null. */
export function isSameDraft(text: string, reply: DraftRead, takenOver: string | null): boolean {
  const draft = wholeDraft(reply);
  if (draft === null) return false;
  if (words(text) === words(draft)) return true;
  return takenOver !== null && words(text) === words(takenOver) && bare(text) === bare(draft);
}

/** Whether `text` is what Take over copied with more after it, while the box still holds the original. */
export function continuesTakenOver(text: string, reply: DraftRead, takenOver: string | null): boolean {
  const draft = wholeDraft(reply);
  if (draft === null || takenOver === null || bare(draft) !== bare(takenOver)) return false;
  return words(text).startsWith(words(takenOver));
}
