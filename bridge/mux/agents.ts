// THE AGENT NAMES THE CONTRACT ACCEPTS — a contract rule, like the key spelling in keys.ts.
//
// `MuxPane.agent` is the exact lookup key for the three things above the seam that may answer it:
// the phone's screen reader for the pane (web/src/lib/harness/registry.ts), the bridge's journal
// reader for its history (bridge/journal/registry.ts), and the Send Protocol's input profile
// (web/src/lib/surface/profiles). So a multiplexer's own id for a harness (tuios says `claude-code`,
// where Collie says `claude`) reaches none of them, and the pane is rendered raw with its prompts
// unread. Nothing used to say so: the conformance suite only asked for a lower-cased, non-empty
// name.
//
// The rule: an agent name is `shell` or one of the names below. An adapter translates its own ids
// into these, and an agent Collie does not know reads as a shell. MUX_AGENT_NAMES is the union of
// the two registries plus the journal's aliases, plus the names in MUX_PROFILE_ONLY_AGENT_NAMES,
// and `agents.test.ts` fails when it drifts from them. MUX_NAME_ONLY_AGENT_NAMES is the deliberate
// exception: a program Collie recognizes before it has any reader, so the pane may carry its name
// and its own reported status while the screen, history and input behavior stay uninterpreted.

/**
 * Agent names that have an input profile (web/src/lib/surface/profiles) and no screen or journal
 * reader. The Send Protocol looks the profile up by the pane's agent name, so the name must pass the
 * rule, but nothing renders or reads history for the pane. `agents.test.ts` checks both halves.
 * `cursor` is the Cursor CLI (binary `cursor-agent`), under the name Herdr gives its integration.
 */
export const MUX_PROFILE_ONLY_AGENT_NAMES: readonly string[] = ["cursor"];

/** Every agent name a harness reader or an input profile of Collie's answers to, sorted. */
export const MUX_AGENT_NAMES: readonly string[] = [
  "agy",
  "antigravity",
  "claude",
  "codex",
  "cursor",
  "dsh-tui",
  "grok",
  "hermes",
  "kiro",
  "mcode",
  "muse",
  "omp",
  "openclaw",
  "opencode",
  "pi",
];

/**
 * Agent names the contract accepts before anything answers to them: no screen reader, no journal
 * reader, no input profile and no launch entry. The pane keeps the universal raw mirror, history
 * stays absent and sends stay blind; recognition only lets a multiplexer tell the operator which
 * program this is and carry the status that program reported. `devin` is the Devin CLI, which
 * herdr-core reports as `status.app: "devin"` (probed on herdr-core 0.1.23 with Devin
 * 3000.18.13, 2026-12-27). A name leaves this list when any reader or profile lands for it;
 * `agents.test.ts` holds that boundary.
 */
export const MUX_NAME_ONLY_AGENT_NAMES: readonly string[] = ["devin"];

/** The agent name of a pane with no agent. */
export const MUX_SHELL_AGENT = "shell";

/**
 * Names a multiplexer may report that NO harness reader answers to, on purpose.
 *
 * A durable program has no screen to read and no journal of an agent in a pane, so its panes
 * report `durable` and reach neither reader: the screen reader falls back to raw and the journal
 * finds nothing. They are kept out of {@link MUX_AGENT_NAMES} because that list is reserved for
 * names with a reader or an input profile, and `harness-launch.ts` starts one harness per entry of it.
 */
export const MUX_SCREENLESS_AGENT_NAMES: readonly string[] = ["durable"];

/**
 * Whether `agent` is a name a program in a terminal may carry: backed or name-only, never `shell`
 * or a screenless name such as `durable`.
 */
export function isMuxTerminalAgentName(agent: string): boolean {
  return MUX_AGENT_NAMES.includes(agent) || MUX_NAME_ONLY_AGENT_NAMES.includes(agent);
}

/** Whether `agent` is a name the contract accepts on a pane. */
export function isMuxAgentName(agent: string): boolean {
  return agent === MUX_SHELL_AGENT || isMuxTerminalAgentName(agent) || MUX_SCREENLESS_AGENT_NAMES.includes(agent);
}
