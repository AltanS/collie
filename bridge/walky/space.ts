// The space of a pane, and its key (M98 spec 01). A space is the multiplexer's own grouping of panes
// (a Herdr workspace, a tmux or zellij session, a herdr-core document), the border of a walky talky
// message. The key is the space's RAW name from the multiplexer: never the operator's display override
// (operator-space-labels.ts), which is a phone-side label. A space with no name of its own is unnamed;
// its key carries the machine and the space id, so it is a space on that one machine and never joins one
// elsewhere. Which spaces are named is the adapter's fact (`MuxPane.spaceNamed`); this file only reads it.
//
// THE GROUP (2026-11-24). One Collie instance on Herdr serves several Herdr sessions, and a durable
// agent is a session of its own beside them: each is a group, the level above the space. The same
// workspace name in two groups of one instance is two spaces. So a pane outside the instance's first
// group (the primary session) carries that group in its key, before the name; a pane of the first group
// keys as before. A multiplexer with one group (tmux, zellij, Rex, the herdr core) has only the first,
// so none of its keys changes. Across machines the group is not compared: the same name on two
// machines is one space, as it always was (`sameSpace` with `acrossMachines`).

/** The separator between a group and the rest of a key. A named label never holds it (see {@link spaceOf}). */
export const GROUP_SEPARATOR = "\u0001";

/** A pane's space as walky talky compares it. `label` is for words (the envelope, the `who` column). */
export interface WalkySpace {
  /** The comparison key: the NFC-trimmed name when named, else `<member id>\u0000<space id>`. */
  readonly key: string;
  /** False when the space has no name of its own: it never joins a space on another machine. */
  readonly named: boolean;
  /** The NFC-trimmed raw label, or the space id when the label is empty. */
  readonly label: string;
}

/** What a pane says of its space: `AgentView.workspaceId`, `workspaceLabel` and `workspaceNamed` under the member's id. */
export interface SpaceFacts {
  readonly memberId: string;
  readonly spaceId: string;
  readonly spaceLabel: string;
  /** The adapter's word. Absent (an older member, an adapter that says nothing): `spaceLabel !== spaceId`. */
  readonly spaceNamed?: boolean | undefined;
  /**
   * The pane's group when it is not the instance's first one: the registry name of its Herdr session or
   * durable agent ({@link groupOfSession}). Null, empty or absent: the first group, and the key as before.
   */
  readonly group?: string | null | undefined;
}

/** The separator of an unnamed key. A named label never holds it, so the two kinds of key never meet. */
const UNNAMED_SEPARATOR = "\u0000";

/** Whether a space is named, given the adapter's word or, when it gave none, the default. */
export function spaceNamedOf(pane: { readonly workspaceId: string; readonly workspaceLabel: string; readonly workspaceNamed?: boolean | undefined }): boolean {
  return pane.workspaceNamed ?? pane.workspaceLabel !== pane.workspaceId;
}

/**
 * The group a pane of session `session` keys under: null for the instance's first session (the primary),
 * else the session's registry name. Both sides of the crew read it the same way: a bridge from its own
 * registry, a lead from the session list and the `session` tag of a member's pane (crew.ts `crewTargets`).
 */
export function groupOfSession(session: string | undefined, primary: string | undefined): string | null {
  if (session === undefined || session === "" || session === primary) return null;
  return session;
}

/** A group as a key carries it: NFC, then percent-encoded, so it never holds either separator. */
function groupPart(group: string): string {
  // `String`: a member's body is checked loosely, and a tag of another kind must not throw here.
  return encodeURIComponent(String(group).normalize("NFC"));
}

/** The space of one pane on member `memberId`. */
export function spaceOf(facts: SpaceFacts): WalkySpace {
  const label = facts.spaceLabel.normalize("NFC").trim();
  const claimed = facts.spaceNamed ?? facts.spaceLabel !== facts.spaceId;
  const group = facts.group === undefined || facts.group === null || facts.group === "" ? "" : `${groupPart(facts.group)}${GROUP_SEPARATOR}`;
  // A label that is empty after the trim is no name, and neither is one holding either separator: a
  // name with the group separator could pose as another group's key.
  const named = claimed && label !== "" && !label.includes(UNNAMED_SEPARATOR) && !label.includes(GROUP_SEPARATOR);
  if (named) return { key: `${group}${label}`, named: true, label };
  return { key: `${facts.memberId}${UNNAMED_SEPARATOR}${group}${facts.spaceId}`, named: false, label: label === "" ? facts.spaceId : label };
}

/**
 * The group a key names, decoded, or null for a key of an instance's first group. Display data (the
 * `who` column): a key from the wire that does not decode names no group.
 */
export function groupOfSpace(space: WalkySpace): string | null {
  const rest = space.named ? space.key : space.key.slice(space.key.indexOf(UNNAMED_SEPARATOR) + 1);
  const at = rest.indexOf(GROUP_SEPARATOR);
  if (at <= 0) return null;
  try {
    return decodeURIComponent(rest.slice(0, at));
  } catch {
    return null;
  }
}

/**
 * A key as another machine compares it: a named key without its group. An unnamed key stays whole: it
 * holds its member id, so it never equals a key elsewhere anyway.
 */
function keyAcrossMachines(space: WalkySpace): string {
  if (!space.named) return space.key;
  const at = space.key.indexOf(GROUP_SEPARATOR);
  return at < 0 ? space.key : space.key.slice(at + 1);
}

/**
 * The space of a pane as the wire carries it, under the member that owns it. A body from another
 * machine may lack a field (an older member): `String(x ?? "")` reads it as empty, never throws. The
 * merge keeps `workspaceNamed` only as a boolean (crew/merge.ts `untagPane`).
 */
export function spaceOfPane(
  memberId: string,
  pane: { readonly workspaceId: string; readonly workspaceLabel: string; readonly workspaceNamed?: boolean | undefined },
  group: string | null = null,
): WalkySpace {
  return spaceOf({ memberId, spaceId: String(pane.workspaceId ?? ""), spaceLabel: String(pane.workspaceLabel ?? ""), spaceNamed: pane.workspaceNamed, group });
}

/**
 * Whether two panes are in one space. On one machine (the default) their keys are equal, exactly, the
 * group included. `acrossMachines`: the two panes sit on two members, and a named key is compared
 * without its group, so the same name on two machines stays one space. The safe default is the strict
 * one: a caller that cannot tell gets the exact key.
 */
export function sameSpace(a: WalkySpace, b: WalkySpace, acrossMachines = false): boolean {
  if (!acrossMachines) return a.key === b.key;
  return keyAcrossMachines(a) === keyAcrossMachines(b);
}
