// A FILE MENTION ON THE PANE ROW (ADR 0203).
//
// A harness reads a reference to a file in its folder in its own form: omp, Claude Code and agy take
// `@path`, Codex a plain path (an empty lead, ADR 0208), hermes `@file:path`. The wire carries only that
// form (`lead`, `quote`); the sign that opens the harness's own list (`opens`) and the end rule stay in the
// bridge, where the Send Protocol reads them. That form is profile data
// (web/src/lib/surface/profile.ts `mention`), and this module is the one place it becomes the pane's
// `mention` field: on this bridge's own panes from the matched profile, and on a crew member's panes
// read again by the lead, because those bytes came from another machine and land in a person's draft.
//
// The field is harness metadata, never a file name, so it is not masked. It is also not in the `see`
// view (bridge/local-key.ts lists the fields that are).

import { asJsonObject, asJsonString, type JsonValue } from "../web/src/lib/json.ts";
import type { MentionProfile } from "../web/src/lib/surface/profile.ts";
import type { PaneMention } from "./types.ts";

/**
 * The contract number of the file mention, published as `mention` in `/api/config` with the per-host rule of
 * `launchPlace`. `1`: a pane may carry `mention`, and the pane Files listing carries `cwdDir`. Raise it when
 * either shape changes in a way an older client would misread. The empty lead of ADR 0208 did not raise it: an
 * older web app writes the lead and the path as before, which for `""` is the plain path, and an older lead
 * drops a member's empty lead (its lead shape took 1 to 8 characters), so that pane offers no files.
 */
export const MENTION_VERSION = 1;

/**
 * The shape a lead accepts from a member: one short sign or none (a plain path), the same rule the profile
 * parser holds. The `u` flag makes the count one of code points, not UTF-16 units.
 */
const LEAD = /^[^\s\p{Cc}"\u2028\u2029]{0,8}$/u;

/** A profile's block as the pane row carries it: the form only, never the proof note or the end rule. */
export function mentionWire(block: MentionProfile): PaneMention {
  return { lead: block.lead, quote: block.quote };
}

/**
 * A member's `mention` read again by the lead: kept only as a lead of the profile's own shape and a quote
 * of `"double"` or `null`; anything else is dropped, which is what an older member sends. The type is only
 * the wire's claim, so the lead reads it as JSON.
 */
export function memberMention(claim: PaneMention | undefined): PaneMention | undefined {
  // SAFETY: a pane field off the crew wire is plain JSON (parsed by `parsePeerSnapshot`), whatever its type claims.
  const node = asJsonObject(claim as JsonValue | undefined);
  const lead = asJsonString(node?.lead);
  if (node === undefined || lead === undefined || !LEAD.test(lead)) return undefined;
  if (node.quote === null) return { lead, quote: null };
  return node.quote === "double" ? { lead, quote: "double" } : undefined;
}
