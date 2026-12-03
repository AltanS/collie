// When `collie console` opens, and the one sentence it says when it does not (M116 spec 03).
//
// The console is a screen for a person. It opens only when ALL of these hold: stdin, stdout and stderr
// are terminals, the run is not CI, `--plain` was not given, `TERM` is not `dumb`, and the pane is not
// PROVEN to hold an agent. Each refusal is one sentence on stderr and exit 4 (`EXIT.REFUSED`).
//
// THE PANE RULE IS `pair`'s, THE LOOSE ONE (cli/pairing.ts). The console refuses only when the running
// bridge says an agent works in this pane. With no pane markers, with no bridge, or with a bridge that
// cannot tell, it opens. The strict rule (`paneNotProvenShell`, cli/walky.ts) refuses in a multiplexer pane
// while the service is down, and the console must open exactly then, to say STOPPED. It may, because it
// is read only: it changes nothing and shows no secret. A later console that writes puts the strict rule
// on each write.
//
// Pure: the facts come in as values, the decision goes out as a value. `cli/console-gate.test.ts` drives
// every case. Nothing here reads `process`, and nothing here imports a module that does.

import type { PaneKind } from "./walky.ts";

/** What the gate decides from. The caller reads them once, at the edge. */
export interface ConsoleGateFacts {
  readonly stdinIsTty: boolean;
  readonly stdoutIsTty: boolean;
  readonly stderrIsTty: boolean;
  /** A CI runner (`renderInputs`' reading of `CI`). */
  readonly ci: boolean;
  /** `--plain` was given, in any position. */
  readonly plain: boolean;
  /** The value of `TERM`, or undefined when it is not set. */
  readonly term: string | undefined;
  /** What the running bridge says of this pane: `unknown` when it was not asked or could not tell. */
  readonly pane: PaneKind;
}

/** Why the console did not open. */
export type ConsoleRefusal = "no-terminal" | "plain" | "ci" | "dumb-terminal" | "agent-pane";

/** The one sentence per refusal, on stderr. The first one is the one an agent or a script gets. */
export const CONSOLE_REFUSAL = {
  "no-terminal":
    "error: collie console is a screen for a person and needs a terminal; an agent or a script types collie status, collie doctor or collie help instead.",
  plain: "error: collie console has no plain form, so it does not open with --plain; type collie status, collie doctor or collie help for plain lines.",
  ci: "error: collie console does not open in CI; type collie status or collie doctor for lines a log can keep.",
  "dumb-terminal": "error: collie console needs a terminal that can draw, and TERM is dumb; type collie status or collie doctor instead.",
  "agent-pane": "error: collie console is for a person, and this runs in a pane where an agent works; open it in a shell pane or a terminal of your own.",
} as const satisfies Record<ConsoleRefusal, string>;

export type ConsoleGate = { readonly open: true } | { readonly open: false; readonly reason: ConsoleRefusal; readonly sentence: string };

/**
 * The decision. The order is the order the reasons are checked in, and it decides which sentence a run
 * with two reasons gets: a missing terminal first (an agent's usual case, and the one with the most
 * useful sentence), then `--plain`, CI, a dumb terminal, and last the pane, the only fact that costs a
 * question to the bridge.
 */
export function consoleGate(facts: ConsoleGateFacts): ConsoleGate {
  const reason = refusalOf(facts);
  return reason === null ? { open: true } : { open: false, reason, sentence: CONSOLE_REFUSAL[reason] };
}

/**
 * Whether the facts other than the pane already refuse. The caller asks the bridge about the pane only
 * when this is false, so an agent with no terminal gets its sentence without a socket question.
 */
export function refusedBeforePane(facts: Omit<ConsoleGateFacts, "pane">): boolean {
  return refusalOf({ ...facts, pane: "unknown" }) !== null;
}

function refusalOf(facts: ConsoleGateFacts): ConsoleRefusal | null {
  if (!facts.stdinIsTty || !facts.stdoutIsTty || !facts.stderrIsTty) return "no-terminal";
  if (facts.plain) return "plain";
  if (facts.ci) return "ci";
  if ((facts.term ?? "").trim().toLowerCase() === "dumb") return "dumb-terminal";
  if (facts.pane === "agent") return "agent-pane";
  return null;
}
