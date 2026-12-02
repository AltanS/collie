// `X-Crew-Lead-Reads` (ADR 0204): the lead's own capability numbers, sent on its sweep to each member.
//
// The crew `hello` carries a member's numbers to the lead; nothing carried the lead's numbers to a member.
// A member that must hold a field back from a lead that cannot read it (the raw relation claim, ADR 0204)
// reads them here. The form is small and fixed: `name=number` pairs joined by `, `, a name of 1 to 32
// letters and digits starting with a letter, a number of 1 to 4 digits. The parse is strict: a malformed
// header reads as absent, as a whole, and an unknown name is ignored. Absent means the lead reads none of
// it, the closed reading of §7.1. An older member ignores the header; an older lead sends none.
import { CREW_PANE_RELATION_FIELD, PANE_RELATION_VERSION } from "../pane-relation.ts";

/** The request header the lead's sweep carries. */
export const LEAD_READS_HEADER = "X-Crew-Lead-Reads";

/** The numbers this build's lead states. */
const OWN_READS: readonly (readonly [string, number])[] = [[CREW_PANE_RELATION_FIELD, PANE_RELATION_VERSION]];

/** The most pairs a member reads; a longer header is garbage. */
const MAX_PAIRS = 16;
const PAIR = /^([A-Za-z][A-Za-z0-9]{0,31})=(\d{1,4})$/u;

/** The header's value for this build's lead. */
export function leadReadsHeader(): string {
  return OWN_READS.map(([name, n]) => `${name}=${n}`).join(", ");
}

/** The lead's numbers by name, or null when the header is absent or malformed. */
export function parseLeadReads(value: string | null): ReadonlyMap<string, number> | null {
  if (value === null) return null;
  const parts = value.split(", ");
  if (parts.length === 0 || parts.length > MAX_PAIRS) return null;
  const out = new Map<string, number>();
  for (const part of parts) {
    const m = PAIR.exec(part);
    if (m === null) return null;
    const [, name, n] = m;
    if (name === undefined || n === undefined || out.has(name)) return null;
    out.set(name, Number(n));
  }
  return out;
}
