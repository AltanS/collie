// WHO MAY READ EACH FIELD OF A PANE ROW (ADR 0206). One row per field of the snapshot's pane (`PaneWire`),
// each with the lowest CLIENT level that gets it: `see` (the local key's view, bridge/local-key.ts), `read`
// (the full body a client at `read` or above gets), or `device` (a paired device only: no client token at
// any level, `owner` included).
//
// TOTAL BY CONSTRUCTION. The table `satisfies` a record over every key of `PaneWire`, so a field added to
// the pane later fails the typecheck here until someone decides who reads it, and pane-reach.test.ts holds
// the `see` rows to the local view's own field table, so the two cannot drift.
//
// Every field that existed before this table keeps the reach it had: the `see` ones are the local view's
// fields, and every other is `read`, because a `read` client got the full body. The pane signals add four:
// `paneProgress` and `lastBellAt` at `see` (a state and a time), `ports` at `read` (a port and a link), and
// `clipboard` at `device` (a copy exists, so a client could tell when a person copies something).

import { asJsonObject } from "../../web/src/lib/json.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import type { PaneWire } from "../types.ts";

/** The lowest client level that reads a field, or `device`: none at all. */
export type PaneReach = "see" | "read" | "device";

export const PANE_REACH = {
  paneId: "see",
  workspaceId: "read",
  workspaceLabel: "see",
  workspaceNamed: "read",
  workspaceNumber: "see",
  tabId: "read",
  agent: "see",
  status: "see",
  blockedBy: "read",
  programStatus: "see",
  paneProgress: "see",
  ports: "read",
  lastBellAt: "see",
  clipboard: "device",
  cwd: "read",
  focused: "read",
  kind: "see",
  paneLabel: "read",
  sessionName: "read",
  agentTitle: "read",
  readableLines: "read",
  fullScreen: "read",
  tabLabel: "read",
  soleTabName: "read",
  tabPosition: "read",
  terminalTitle: "read",
  terminalTitleStale: "read",
  subtitle: "read",
  badge: "read",
  progress: "read",
  relationClaim: "read",
  relation: "see",
  quietWhenDone: "see",
  unpaned: "read",
  hint: "read",
  suggestions: "read",
  lastActiveAt: "see",
  lastSeenAt: "read",
  manualUnseen: "read",
  cache: "read",
  todos: "read",
  subagents: "read",
  jobs: "read",
  model: "see",
  effort: "read",
  usage: "read",
  account: "read",
  gitHead: "read",
  picture: "read",
  pins: "read",
  hasSession: "see",
  noPromptYet: "read",
  instance: "read",
  walkyOff: "read",
  linked: "read",
  host: "see",
  session: "see",
  asks: "read",
  turnId: "read",
  actions: "read",
  surface: "read",
  hooks: "read",
  hold: "read",
  sendProtocol: "read",
  askRoute: "read",
  canStop: "read",
  mention: "read",
  canSteer: "read",
  held: "read",
  view: "read",
} as const satisfies Record<keyof PaneWire, PaneReach>;

/** The fields no client token reads at any level. */
export const DEVICE_ONLY_PANE_FIELDS: readonly string[] = Object.entries(PANE_REACH).flatMap(([field, reach]) => (reach === "device" ? [field] : []));

/** One pane row without its device-only fields. A row that is no object is left as it is. */
function withoutDeviceFields(row: JsonValue): JsonValue {
  const object = asJsonObject(row);
  if (object === undefined) return row;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(object)) if (!DEVICE_ONLY_PANE_FIELDS.includes(key)) out[key] = value;
  return out;
}

/**
 * The snapshot body a client at `read` or above gets: the full body, with every device-only pane field
 * gone from `agents` and `shellPanes`. A client at `see` gets the local view, which never lists one.
 */
export function clientSnapshotBody(body: JsonObject): JsonObject {
  const out: JsonObject = { ...body };
  for (const list of ["agents", "shellPanes"] as const) {
    const rows = body[list];
    if (Array.isArray(rows)) out[list] = rows.map(withoutDeviceFields);
  }
  return out;
}
