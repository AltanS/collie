// `X-Crew-Lead-Reads` (ADR 0204): the lead's own capability numbers, sent on its sweep to each member.
//
// The crew `hello` carries a member's numbers to the lead; nothing carried the lead's numbers to a member.
// A member that must hold a field back from a lead that cannot read it (the raw relation claim, ADR 0204)
// reads them here. The form is small and fixed: `name=number` pairs joined by `, `, a name of 1 to 32
// letters and digits starting with a letter, a number of 1 to 4 digits. The parse reads pair by pair: a
// malformed pair (a name or a number over its cap, no `=`) is skipped alone and the other pairs count, so a later
// lead that adds a name this parser dislikes cannot turn off what a member already sends. A name that appears
// twice is absent (both dropped). Pairs beyond the 64th are ignored. It still fails closed per name: a name not
// read is a feature not sent. A header with no readable pair is absent, and absent means the lead reads none of
// it, the closed reading of §7.1. An older member ignores the header; an older lead sends none.
import { CREW_PANE_RELATION_FIELD, PANE_RELATION_VERSION } from "../pane-relation.ts";
import { CREW_PANE_SIGNALS_FIELD, PANE_SIGNALS_READ_VERSION } from "../pane-signals-wire.ts";

/** The request header the lead's sweep carries. */
export const LEAD_READS_HEADER = "X-Crew-Lead-Reads";

/** The numbers this build's lead states. */
const OWN_READS: readonly (readonly [string, number])[] = [
  [CREW_PANE_RELATION_FIELD, PANE_RELATION_VERSION],
  // ADR 0206: this lead reads a member's pane signals again, so the member may send its copy marks and port links.
  [CREW_PANE_SIGNALS_FIELD, PANE_SIGNALS_READ_VERSION],
];

/** The most pairs a member reads; the pairs beyond it are ignored. */
const MAX_PAIRS = 64;
const PAIR = /^([A-Za-z][A-Za-z0-9]{0,31})=(\d{1,4})$/u;

/** The header's value for this build's lead. */
export function leadReadsHeader(): string {
  return OWN_READS.map(([name, n]) => `${name}=${n}`).join(", ");
}

/** The lead's numbers by name, or null when the header is absent or holds no readable pair. */
export function parseLeadReads(value: string | null): ReadonlyMap<string, number> | null {
  if (value === null) return null;
  const out = new Map<string, number>();
  const twice = new Set<string>();
  for (const part of value.split(", ").slice(0, MAX_PAIRS)) {
    const m = PAIR.exec(part);
    if (m === null) continue;
    const [, name, n] = m;
    if (name === undefined || n === undefined) continue;
    if (out.has(name)) twice.add(name);
    out.set(name, Number(n));
  }
  for (const name of twice) out.delete(name);
  return out.size === 0 ? null : out;
}
