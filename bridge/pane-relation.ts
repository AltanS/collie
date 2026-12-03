// THE ONE RESOLVER OF PARENTS AND CHILDREN (ADR 0204).
//
// Three sources say that pane B sits under pane A, and they are namespaces that never meet:
//   - `mux`: the multiplexer's own record at spawn (herdr-core `terminal.parent`). A pane id of the
//     same machine and session. Strong: the multiplexer wrote it.
//   - `person`: a person put the pane there by hand (ADR 0205, `POST /api/pane/<id>/parent`), kept by
//     the bridge of the machine the pane is on (bridge/pane-parent-store.ts). Under a pane id of the same
//     machine, session and space, or `root`: a root whatever a tag says.
//   - `tag`: a program's claim on its pane (Herdr's `collie_id` and `collie_parent` pane tokens). An
//     opaque id, crew-wide by the producer's promise. Weak: any program of the same user can set one.
//
// The bridge resolves; clients draw. Each bridge sends its raw claims (`RelationClaim`) on the crew
// wire, and the bridge that answers a client (a solo bridge, or the lead over its whole crew) runs THIS
// function once over every row of the answer and puts `relation` on each child: a parent that is a row
// of the same answer, so a token client holding one row can follow it, and no client runs a join.
//
// THE RULES, each deterministic and never by place order (a client may filter or reorder its rows):
//   1. A mux edge joins rows of the same host and session only. A person edge joins rows of the same
//      host, session and space (`workspaceId`) only. A tag edge joins across the answer.
//   2. Precedence per child, most to least: `mux`, then `person`, then `tag`. A row that claims a mux
//      parent ignores the other two: neither a person nor a tag overrides the multiplexer's record. Else a
//      person's word decides alone: `root` is no edge (the tag is ignored), and `under` a parent that is
//      not in the answer, or stands in another space, is no edge either. The tag is NOT a fallback: the
//      person's word stands, and the row is a root until that parent is back. Else the tag.
//      A tag id is never matched against a pane id: the namespaces are apart.
//   3. Two rows that claim one tag id: the older pane owns it (larger `ageMs`), then the smaller row
//      key (host, session, pane id). The other row's id names nothing.
//   4. A parent that is not a row of the answer: no edge. The child is a root; it never vanishes.
//   5. A cycle is cut at the edge that points to the youngest pane of the cycle (smallest `ageMs`, then
//      the larger row key). A parent is older than its child, so that edge is the one that lies. But a
//      `person` or `tag` edge is never the reason a `mux` edge is cut: in a cycle that holds a `mux` edge
//      and any other, only the other edges are candidates, and the same youngest rule picks among them.
//   6. `quietWhenDone` is set only on a child whose edge is `mux`. A tag or a person never silences a
//      push: a child a person placed alerts on its own, always.
//
// The depth a client draws is the client's own rule, not this contract's.
//
// Pure: rows in, rows out. A row that carries no claim and no old resolution comes back as the same
// object, so a herd with no relation keeps its bytes and its ETag.
import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import type { JsonValue } from "./json.ts";
import { memberPaneTree } from "./mux/pane-tree.ts";
import type { PaneRelation, PaneRelationParent, PaneRelationSource, PersonClaim, RelationClaim } from "./types.ts";

type MutableParent = { -readonly [K in keyof PaneRelationParent]: PaneRelationParent[K] };
type MutableRelation = { -readonly [K in keyof PaneRelation]: PaneRelation[K] };
type MutableClaim = { -readonly [K in keyof RelationClaim]: RelationClaim[K] };

/** What the resolver reads of a row, and the three fields it writes. */
export interface RelationRow {
  readonly paneId: string;
  readonly host?: string;
  readonly session?: string;
  /** The space the row stands in: a person edge joins only two rows of the same space (rule 1). */
  readonly workspaceId?: string;
  readonly relationClaim?: RelationClaim;
  readonly relation?: PaneRelation;
  readonly quietWhenDone?: true;
}

interface Edge {
  readonly parent: number;
  readonly source: PaneRelationSource;
}

function rowKey(row: RelationRow): string {
  return `${row.host ?? ""}\u0000${row.session ?? ""}\u0000${row.paneId}`;
}

function ageOf(row: RelationRow): number {
  return row.relationClaim?.ageMs ?? 0;
}

/** Negative when `a` is the OLDER of the two (it wins a duplicate and keeps its edge in a cycle). */
function olderFirst(a: RelationRow, b: RelationRow): number {
  const byAge = ageOf(b) - ageOf(a);
  if (byAge !== 0) return byAge;
  const ka = rowKey(a);
  const kb = rowKey(b);
  if (ka === kb) return 0;
  return ka < kb ? -1 : 1;
}

/**
 * The session a row lives in when the row itself carries no `session` key: an unwidened body names none
 * (types.ts `PaneWire.session`), yet its rows all live in one known session of their host. The crew merge
 * knows it per host; a solo answer needs none.
 */
export type SessionOfRow = (row: RelationRow) => string | undefined;

/** How the resolver addresses a parent. */
export interface ResolveOptions {
  /** The session of a row that carries no `session` key ({@link SessionOfRow}); none by default. */
  readonly sessionOf?: SessionOfRow;
}

/**
 * The parent named by its own address fields (types.ts). On the child's own host, `host` and `session`
 * only when they differ from the child's. On ANOTHER host, `host` and `session` always: the child's
 * session names nothing there, and a scoped answer (`?host=`) widens one host only, so the parent's row
 * may carry no `session` key while the child's does. The session then comes from `sessionOf`.
 */
function parentOf(child: RelationRow, parent: RelationRow, sessionOf: SessionOfRow): PaneRelationParent {
  const out: MutableParent = { paneId: parent.paneId };
  if (parent.host !== undefined && parent.host !== child.host) {
    out.host = parent.host;
    const session = parent.session ?? sessionOf(parent);
    if (session !== undefined) out.session = session;
    return out;
  }
  if (parent.session !== undefined && parent.session !== child.session) out.session = parent.session;
  return out;
}

/** The edges the claims state, before any cycle is cut (rules 1 to 4). */
function claimedEdges(rows: readonly RelationRow[]): Map<number, Edge> {
  const byKey = new Map(rows.map((row, i) => [rowKey(row), i]));
  const owners = new Map<string, number>();
  rows.forEach((row, i) => {
    const id = row.relationClaim?.tag?.id;
    if (id === undefined) return;
    const held = owners.get(id);
    const heldRow = held === undefined ? undefined : rows[held];
    if (heldRow === undefined || olderFirst(row, heldRow) < 0) owners.set(id, i);
  });
  const edges = new Map<number, Edge>();
  rows.forEach((row, i) => {
    const claim = row.relationClaim;
    if (claim === undefined) return;
    if (claim.muxParent !== undefined) {
      const parent = byKey.get(rowKey({ paneId: claim.muxParent, host: row.host, session: row.session }));
      if (parent !== undefined && parent !== i) edges.set(i, { parent, source: "mux" });
      return;
    }
    // A person's word decides alone (rule 2): `root`, or a parent of the same space that is here, or no edge.
    if (claim.person !== undefined) {
      if (!("parent" in claim.person)) return;
      const parent = byKey.get(rowKey({ paneId: claim.person.parent, host: row.host, session: row.session }));
      const parentRow = parent === undefined ? undefined : rows[parent];
      if (parent === undefined || parent === i || parentRow === undefined) return;
      if (row.workspaceId !== undefined && parentRow.workspaceId === row.workspaceId) edges.set(i, { parent, source: "person" });
      return;
    }
    const named = claim.tag?.parent;
    if (named === undefined) return;
    const parent = owners.get(named);
    if (parent !== undefined && parent !== i) edges.set(i, { parent, source: "tag" });
  });
  return edges;
}

/**
 * Cut every cycle (rule 5): at the edge that points to the cycle's youngest pane, among the cycle's `person`
 * and `tag` edges when it holds any, else among all of them. Mutates `edges`.
 */
function cutCycles(rows: readonly RelationRow[], edges: Map<number, Edge>): void {
  // 0 unvisited, 1 on the current walk, 2 done.
  const state = new Uint8Array(rows.length);
  for (let start = 0; start < rows.length; start += 1) {
    if (state[start] !== 0) continue;
    const walk: number[] = [];
    let at: number | undefined = start;
    while (at !== undefined && state[at] === 0) {
      state[at] = 1;
      walk.push(at);
      at = edges.get(at)?.parent;
    }
    if (at !== undefined && state[at] === 1) {
      const cycle = walk.slice(walk.indexOf(at)).flatMap((i) => {
        const member = rows[i];
        return member === undefined ? [] : [{ i, member }];
      });
      // The candidates: each cycle member's own edge, the weaker sources only when the cycle holds one.
      const own = cycle.flatMap((c) => {
        const edge = edges.get(c.i);
        const parent = edge === undefined ? undefined : rows[edge.parent];
        return edge === undefined || parent === undefined ? [] : [{ child: c.i, source: edge.source, parent }];
      });
      const weaker = own.filter((e) => e.source !== "mux");
      const candidates = weaker.length > 0 ? weaker : own;
      // The candidate whose parent is the youngest (largest by olderFirst) is the edge that lies.
      const cut = candidates.reduce<(typeof candidates)[number] | undefined>((y, c) => (y === undefined || olderFirst(c.parent, y.parent) > 0 ? c : y), undefined);
      if (cut !== undefined) edges.delete(cut.child);
    }
    for (const i of walk) state[i] = 2;
  }
}

/** A row without the three resolved fields; the same object when it had none. */
function bare<T extends RelationRow>(row: T): T {
  if (row.relation === undefined && row.quietWhenDone === undefined) return row;
  const { relation: _relation, quietWhenDone: _quiet, ...rest } = row;
  // SAFETY: `rest` is `row` minus two optional fields of T, which is still a T.
  return rest as T;
}

/**
 * Resolve every row's parent over all the lists of one answer (agents and shell panes together: a shell
 * may start an agent). Returns the lists in the same shape and order; each row loses any relation it
 * carried and gains the one this answer supports.
 */
export function resolveRelations<T extends RelationRow>(lists: readonly (readonly T[])[], options: ResolveOptions = {}): T[][] {
  const sessionOf = options.sessionOf ?? (() => undefined);
  const rows: T[] = lists.flat();
  const edges = claimedEdges(rows);
  cutCycles(rows, edges);
  const out = rows.map((row, i) => {
    const edge = edges.get(i);
    const plain = bare(row);
    const parent = edge === undefined ? undefined : rows[edge.parent];
    if (edge === undefined || parent === undefined) return plain;
    const role = row.relationClaim?.tag?.role;
    const relation: MutableRelation = { parent: parentOf(row, parent, sessionOf), source: edge.source };
    if (role !== undefined) relation.role = role;
    // `quietWhenDone` only on a child the multiplexer recorded (rule 6).
    const quiet = edge.source === "mux" ? { quietWhenDone: true as const } : {};
    return Object.assign({}, plain, { relation }, quiet);
  });
  const perList: T[][] = [];
  let at = 0;
  for (const list of lists) {
    perList.push(out.slice(at, at + list.length));
    at += list.length;
  }
  return perList;
}

/** A row without its raw claim: what every client reads (the claim rides the crew wire only). */
export function withoutClaim<T extends { relationClaim?: RelationClaim }>(row: T): T {
  if (row.relationClaim === undefined) return row;
  const { relationClaim: _claim, ...rest } = row;
  // SAFETY: `rest` is `row` minus one optional field of T, which is still a T.
  return rest as T;
}

/** A snapshot body whose pane lists carry no raw claim: the last step before an answer leaves for a client. */
export function withoutRelationClaims<B extends { agents: readonly { relationClaim?: RelationClaim }[]; shellPanes: readonly { relationClaim?: RelationClaim }[] }>(body: B): B {
  if (!anyClaim(body.agents) && !anyClaim(body.shellPanes)) return body;
  return { ...body, agents: body.agents.map(withoutClaim), shellPanes: body.shellPanes.map(withoutClaim) };
}

function anyClaim(list: readonly { relationClaim?: RelationClaim }[]): boolean {
  return list.some((p) => p.relationClaim !== undefined);
}

/** The longest multiplexer pane id a member's claim may name. */
const MUX_PARENT_MAX = 128;

// eslint-disable-next-line no-control-regex -- the rule IS "no control byte"
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** A pane id as a claim may name one: a short plain string with no control byte. */
function paneIdOf(value: JsonValue | undefined): string | undefined {
  const named = asJsonString(value);
  return named !== undefined && named !== "" && named.length <= MUX_PARENT_MAX && !CONTROL.test(named) ? named : undefined;
}

/**
 * A person's word, read again on the lead (ADR 0205): exactly `{ parent: <pane id> }` or `{ root: true }`, the
 * pane id by the same rule as the multiplexer's parent. Any other shape, or a record that holds both or an
 * extra key, reads as absent alone: the other two sources of the claim still count.
 */
export function memberPersonClaim(value: JsonValue | undefined): PersonClaim | undefined {
  const record = asJsonObject(value);
  if (record === undefined) return undefined;
  const keys = Object.keys(record);
  if (keys.length !== 1) return undefined;
  if (keys[0] === "root") return record.root === true ? { root: true } : undefined;
  if (keys[0] !== "parent") return undefined;
  const parent = paneIdOf(record.parent);
  return parent === undefined ? undefined : { parent };
}

/**
 * A crew member's raw claim, read again on the lead: the tag by the same grammar the member's adapter
 * used, the multiplexer's parent as a short plain pane id, a person's word by {@link memberPersonClaim}, the
 * age as a finite duration. Anything else reads as absent (an older member sends none), and a claim with no
 * source is no claim. A lead older than ADR 0205 reads no `person`: a claim that held only it is no claim
 * there, and the lead draws what it drew before.
 */
export function memberRelationClaim(value: JsonValue | undefined): RelationClaim | undefined {
  const record = asJsonObject(value);
  if (record === undefined) return undefined;
  const tag = memberPaneTree(record.tag);
  const muxParent = paneIdOf(record.muxParent);
  const person = memberPersonClaim(record.person);
  if (tag === undefined && muxParent === undefined && person === undefined) return undefined;
  const age = asJsonNumber(record.ageMs);
  const ageMs = age !== undefined && Number.isFinite(age) && age >= 0 ? Math.floor(age) : 0;
  const claim: MutableClaim = { ageMs };
  if (tag !== undefined) claim.tag = tag;
  if (muxParent !== undefined) claim.muxParent = muxParent;
  if (person !== undefined) claim.person = person;
  return claim;
}

// ── The capability (X1 of the 1.32 set) ─────────────────────────────────────
// `paneRelation` is one top-level number in `/api/config`, as `launchPlace` is: `1` means this host's
// answers carry the resolved `relation` and `quietWhenDone` by the rules above. `2` (ADR 0205) means this
// host also serves `POST /api/pane/<id>/parent`, a person's choice, and a relation's `source` may be
// `person`; a bridge with no store for that choice (a test harness) says `1` ({@link paneRelationServed}).
// No number means an older build: a client draws its rows flat. On a crew the number is per host: a member
// announces its own in `hello`, and the lead publishes the lower of its own and the member's
// ({@link memberPaneRelation}).

/** The version of the relation contract this build serves. */
export const PANE_RELATION_VERSION = 2;

/** The first version with the person's route (ADR 0205): a lead forwards it only to a member at this number. */
export const PANE_RELATION_PERSON = 2;

/** The number this host announces: the full version where the person's route is served, else `1`. */
export function paneRelationServed(routeServed: boolean): number {
  return routeServed ? PANE_RELATION_VERSION : 1;
}

/** The `hello` field that carries it (bridge/crew/router.ts, bridge/crew/peer-client.ts). */
export const CREW_PANE_RELATION_FIELD = "paneRelation";

/** A member's `paneRelation` as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberPaneRelation(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, PANE_RELATION_VERSION);
}

// ── What a member sends a lead that does not read the contract (ADR 0204) ────
// A lead older than the contract passes a member's pane fields through untouched: the raw claim (tag ids,
// `ageMs`, a role) and the member's own `relation` and `quietWhenDone` would reach its phone and a read
// token with no mask and no judgement. So the member sends the three only to a lead that reads them, and
// the lead says so on each sweep with its own capability numbers (`X-Crew-Lead-Reads`,
// bridge/crew/lead-reads.ts). An older lead sends no such header and gets rows with no trace of the feature.

/** Whether the lead's `X-Crew-Lead-Reads` numbers include the relation contract. Absent or garbage is no. */
export function leadReadsRelations(reads: ReadonlyMap<string, number> | null): boolean {
  return (reads?.get(CREW_PANE_RELATION_FIELD) ?? 0) >= 1;
}

/** The pane fields of the contract that a member keeps from a lead that does not read them. */
interface RelationFields {
  relationClaim?: RelationClaim;
  relation?: PaneRelation;
  quietWhenDone?: true;
}

/** A row without the three fields, or the same object when it carries none. */
function withoutRelationFieldsOf<T extends RelationFields>(row: T): T {
  if (row.relationClaim === undefined && row.relation === undefined && row.quietWhenDone === undefined) return row;
  const { relationClaim: _claim, relation: _relation, quietWhenDone: _quiet, ...rest } = row;
  // SAFETY: `rest` is `row` minus three optional fields of T, which is still a T.
  return rest as T;
}

/** Whether any row of the list carries one of the three fields. */
function touched(list: readonly RelationFields[]): boolean {
  return list.some((p) => p.relationClaim !== undefined || p.relation !== undefined || p.quietWhenDone !== undefined);
}

/**
 * A member's crew snapshot as it leaves for a lead that does not read the contract: no pane of either
 * list carries `relationClaim`, `relation` or `quietWhenDone`. `unpaned` stays: it is a fact of the
 * member's own layout, which an older lead's phone already reads.
 */
export function withoutRelationFields<B extends { agents: readonly RelationFields[]; shellPanes: readonly RelationFields[] }>(body: B): B {
  if (!touched(body.agents) && !touched(body.shellPanes)) return body;
  return { ...body, agents: body.agents.map(withoutRelationFieldsOf), shellPanes: body.shellPanes.map(withoutRelationFieldsOf) };
}
