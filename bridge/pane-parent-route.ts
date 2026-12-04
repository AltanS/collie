// `POST /api/pane/<id>/parent`: A PERSON PUTS A SESSION UNDER ANOTHER ONE, OR OUT AGAIN (ADR 0205).
//
// One route for every client (the phone's drag, the desk, collie-tui, an owner token), beside the seen route and
// not a field of `POST /api/order`: a place in a list and a parent are two facts.
//
//   { "requestId": "<8 to 64 of A-Z a-z 0-9 _ ->", "parent": "<pane id>" | null }
//
// `parent` names a pane of the same machine, session and space. `null` makes the pane a root: the bridge stores
// `root` when a program's tag could nest it (the pane claims a tag parent; a lead may find that parent on another
// machine, which this bridge cannot see), and else drops the entry, so the claims decide as before. The receipt's
// `stored` says which: `under`, `root` or `none`.
//
// THE ANSWER is HTTP 200 `{ ok: true, receipt: { requestId, outcome, stored, relation? } }`: `outcome` is `set` (an
// entry was written), `cleared` (an entry was dropped) or `unchanged` (the store already said so); `relation` is the
// row's resolved relation on THIS machine right after the write, absent for a root. A lead may resolve a tag across
// machines and so draw more than this machine does, never less of a person's choice. A refusal is a real status and
// `{ ok: false, code, error }` (bridge/error-codes.ts RELATION_REFUSALS). The request id makes it ONCE PER REQUEST
// ID: server.ts keeps the first 2xx answer for ten minutes; the same id with another body is
// `409 relation.id_reused`. Program text never enters here: ids only, in the receipt and in the audit line.
//
// THE RULES, each a refusal, checked in this order, a fact about the request before a fact about the rows:
//   - the pane must be a row of this session (`relation.unknown_row`), any row a move may name: an agent, a shell,
//     a trick's page;
//   - a pane whose parent the multiplexer recorded, or that it keeps in its parent's tab (`unpaned`), is the
//     multiplexer's: `relation.recorded`, for a parent and for `null` alike;
//   - the parent is not the pane (`relation.self`), is a row of this session (`relation.unknown_parent`, or
//     `relation.other_space` when another session of this machine holds that id), stands in the pane's space
//     (`relation.other_space`), and does not stand under the pane in the resolved tree (`relation.cycle`).
//
// ONE AT A TIME: the writes of a bridge run one after the other, and each reads the rows as the writes before it
// left them (the engine judges the relations again at once, `applyRelationsNow`, before the receipt goes out).

import { RELATION_REFUSALS, type RelationRefusalCode } from "./error-codes.ts";
import type { JsonValue } from "./json.ts";
import { PARENT_KEY_MAX, sameEntry, type PaneParentStore } from "./pane-parent-store.ts";
import type { AgentView, PaneRelation, PersonClaim } from "./types.ts";
import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import { REQUEST_ID } from "../web/src/lib/surface/send.ts";

/** One choice, as the body names it. */
export interface ParentRequest {
  readonly requestId: string;
  readonly parent: string | null;
}

/** What the store holds for the pane after the request. */
export type ParentStored = "under" | "root" | "none";

/** The receipt of a choice. */
export interface ParentReceipt {
  readonly requestId: string;
  readonly outcome: "set" | "cleared" | "unchanged";
  readonly stored: ParentStored;
  /** The parent and the source only: a tag's `role` is a program's free word, masked in answers and never put here. */
  readonly relation?: Pick<PaneRelation, "parent" | "source">;
}

export interface ParentAnswer {
  readonly ok: true;
  readonly receipt: ParentReceipt;
}

export interface ParentRefusal {
  readonly ok: false;
  readonly code: RelationRefusalCode;
  readonly error: string;
}

/** What the route answers: the status and the body. server.ts writes it as JSON. */
export interface ParentResult {
  readonly status: number;
  readonly body: ParentAnswer | ParentRefusal;
}

/** A refusal with its status and sentence from {@link RELATION_REFUSALS}. */
export function parentRefusal(code: RelationRefusalCode): ParentResult {
  const { status, error } = RELATION_REFUSALS[code];
  return { status, body: { ok: false, code, error } };
}

// eslint-disable-next-line no-control-regex -- the rule IS "no control byte"
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** A pane id as the route takes one: a non-empty string the store keeps, with no control byte. */
function paneIdOf(value: JsonValue | undefined): string | undefined {
  const id = asJsonString(value);
  return id !== undefined && id.length > 0 && id.length <= PARENT_KEY_MAX && !CONTROL.test(id) ? id : undefined;
}

/** The body, or `relation.bad_body`. Strict: both fields must be there and of their kind; `parent` may be null. */
export function parseParentBody(value: JsonValue | undefined): ParentRequest | ParentResult {
  const fields = asJsonObject(value);
  if (fields === undefined) return parentRefusal("relation.bad_body");
  const requestId = asJsonString(fields.requestId);
  const parent = fields.parent === null ? null : paneIdOf(fields.parent);
  if (requestId === undefined || !REQUEST_ID.test(requestId) || parent === undefined) return parentRefusal("relation.bad_body");
  return { requestId, parent };
}

/** What the route reads of one session: its rows as the engine last answered them. */
export interface ParentRows {
  readonly agents: readonly AgentView[];
  readonly shellPanes: readonly AgentView[];
}

/** The writes of one bridge, one at a time. */
export class ParentLane {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(write: () => Promise<T>): Promise<T> {
    const next = this.tail.then(write, write);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

/** Everything one choice needs. */
export interface ParentDeps {
  /** The session the pane is in (`?session=`, or the primary). */
  readonly session: string;
  /** The session's rows as the engine last answered them, read when the write's turn comes and again after it. */
  readonly rows: () => ParentRows;
  /** Whether another session of this machine has a row with this pane id (`relation.other_space`). */
  readonly elsewhere: (paneId: string) => boolean;
  readonly store: Pick<PaneParentStore, "get" | "set">;
  /** One per bridge: the writes one at a time. */
  readonly lane: ParentLane;
  /** Called after a change, before the receipt goes out: the engine judges the relations again at once. */
  readonly applyNow: () => void;
  /** Called after a change, so the next poll comes at once. */
  readonly poke: () => void;
  /** The audit line of a change: ids only. */
  readonly audit: (detail: { paneId: string; parent: string | null; outcome: "set" | "cleared"; stored: ParentStored }) => void;
}

/** Whether `start` stands under `child`, or is it, by the resolved relations of this session's rows. */
function standsUnder(rows: readonly AgentView[], start: AgentView, child: string): boolean {
  const byId = new Map(rows.map((row) => [row.paneId, row]));
  const seen = new Set<string>();
  let at: AgentView | undefined = start;
  while (at !== undefined && !seen.has(at.paneId)) {
    if (at.paneId === child) return true;
    seen.add(at.paneId);
    const parent: PaneRelation["parent"] | undefined = at.relation?.parent;
    // A parent on another machine or session is outside this session's tree, and outside the pane's subtree.
    if (parent === undefined || parent.host !== undefined || parent.session !== undefined) return false;
    at = byId.get(parent.paneId);
  }
  return false;
}

/** What the store holds, as the receipt names it. */
function storedOf(entry: PersonClaim | undefined): ParentStored {
  if (entry === undefined) return "none";
  return "root" in entry ? "root" : "under";
}

/**
 * Set or clear one pane's parent, after every write before it. Never throws: every failure is a refusal. A throw
 * from the rows read, the store, the apply or the audit is `relation.unavailable` (the machine could not keep it,
 * no fault of the caller's), never a rejection that leaves the request with no answer.
 */
export function setParent(paneId: string, request: ParentRequest, deps: ParentDeps): Promise<ParentResult> {
  return deps.lane.run(() => setOrUnavailable(paneId, request, deps));
}

/** {@link setNow}, with every throw turned into `relation.unavailable` and a log line. */
async function setOrUnavailable(paneId: string, request: ParentRequest, deps: ParentDeps): Promise<ParentResult> {
  try {
    return await setNow(paneId, request, deps);
  } catch (err) {
    console.warn(`[pane-parents] a choice failed: ${err instanceof Error ? err.message : String(err)}`);
    return parentRefusal("relation.unavailable");
  }
}

/** The entry a request asks for, or the refusal that stops it. */
function wanted(paneId: string, request: ParentRequest, rows: readonly AgentView[], deps: ParentDeps): PersonClaim | null | ParentResult {
  const child = rows.find((row) => row.paneId === paneId);
  if (child === undefined) return parentRefusal("relation.unknown_row");
  if (child.relationClaim?.muxParent !== undefined || child.unpaned === true) return parentRefusal("relation.recorded");
  // A root: `root` where a tag could nest the pane, else no entry at all.
  if (request.parent === null) return child.relationClaim?.tag?.parent === undefined ? null : { root: true };
  if (request.parent === paneId) return parentRefusal("relation.self");
  const parent = rows.find((row) => row.paneId === request.parent);
  if (parent === undefined) return parentRefusal(deps.elsewhere(request.parent) ? "relation.other_space" : "relation.unknown_parent");
  if (parent.workspaceId !== child.workspaceId) return parentRefusal("relation.other_space");
  if (standsUnder(rows, parent, paneId)) return parentRefusal("relation.cycle");
  return { parent: request.parent };
}

/** One choice, its turn come. */
async function setNow(paneId: string, request: ParentRequest, deps: ParentDeps): Promise<ParentResult> {
  const before = deps.rows();
  const entry = wanted(paneId, request, [...before.agents, ...before.shellPanes], deps);
  if (entry !== null && "status" in entry) return entry;
  const answer = (outcome: ParentReceipt["outcome"], held: PersonClaim | undefined): ParentResult => {
    const after = deps.rows();
    const relation = [...after.agents, ...after.shellPanes].find((row) => row.paneId === paneId)?.relation;
    const receipt: ParentReceipt = relation === undefined
      ? { requestId: request.requestId, outcome, stored: storedOf(held) }
      : { requestId: request.requestId, outcome, stored: storedOf(held), relation: { parent: relation.parent, source: relation.source } };
    return { status: 200, body: { ok: true, receipt } };
  };
  const current = deps.store.get(deps.session, paneId);
  const next = entry ?? undefined;
  if (sameEntry(current, next)) return answer("unchanged", current);
  // The store keeps no such key (a session name or pane id past its bound): the machine cannot keep it, and the
  // body was right, so not `relation.bad_body` (counsel, 2026-12-04).
  if (!(await deps.store.set(deps.session, paneId, entry))) return parentRefusal("relation.unavailable");
  const outcome = entry === null ? "cleared" : "set";
  deps.audit({ paneId, parent: request.parent, outcome, stored: storedOf(next) });
  deps.applyNow();
  deps.poke();
  return answer(outcome, next);
}
