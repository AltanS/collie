// THE SEEN MARK'S CONTRACT NUMBER (ADR 0201).
//
// `paneSeen` is one top-level number in `/api/config`, as `launchPlace` is: `1` means this host takes
// `POST /api/pane/:id/seen`. No number means an
// older build, and a client hides the "Mark seen" row from it rather than from a failed tap. On a crew the
// number is per host: a member announces its own in `hello`, and the lead publishes the lower of its own and
// the member's (`memberPaneSeen`). One integer, no secret.

/** The version of the seen route this build serves. */
export const PANE_SEEN_VERSION = 1;

/** The `hello` field that carries it (bridge/crew/router.ts, bridge/crew/peer-client.ts). */
export const CREW_PANE_SEEN_FIELD = "paneSeen";

/** A member's `paneSeen` as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberPaneSeen(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, PANE_SEEN_VERSION);
}
