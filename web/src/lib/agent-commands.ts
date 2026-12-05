// Pre-generated slash-command catalogs, keyed by Herdr's detected agent type (`pane.agent`).
// Sourced from each agent's official docs (Claude Code: code.claude.com/docs; Codex:
// developers.openai.com/codex + openai/codex; pi: pi.dev/docs; opencode: opencode.ai/docs) and
// curated for one-tap use from a phone. A slash command is just text:
// the UI sends `/command` (+ submit key) for no-arg commands, or inserts `/command ` into the
// composer for the user to complete when the command takes an argument.
//
// `omp` and `kiro` are the catalogs sourced from CAPTURES rather than docs — see omp's section for
// the two rules that follow from that, both of which apply to any palette-sourced agent: only what a
// capture actually shows, and nothing the capturing user's own machine contributed.
//
// A row marked `// harness-bar` has a BUTTON on the harness bar above the key rail
// (`web/src/lib/harness-bar.ts`). Renaming or removing one of those commands changes a surface the
// operator drives with their thumb, so the dependency is marked in the file being edited rather
// than left to a test run later. `harness-bar.test.ts` fails if the bar names a command this file
// does not have.
//
// To regenerate: re-run the per-agent doc-fetch agents (see CHANGELOG) and replace the arrays.

import type { ClaudeCommand } from "@/lib/api";
import { canonicalAgent, rowsFor } from "@/lib/operator-scope";
import type { OperatorCommand } from "@/lib/types";

export interface AgentCommand {
  /** Includes the leading slash, e.g. "/compact". */
  command: string;
  /** One-line, action-oriented description. */
  description: string;
  /** True if the command commonly takes an argument — tap inserts it into the composer to edit. */
  takesArg: boolean;
  /** Placeholder shown after insert, e.g. "[instructions]" / "<model>". Empty if no arg. */
  argHint: string;
  /** True for the handful surfaced first on a phone. The rest are reachable via search. */
  common: boolean;
  /** Destructive/disruptive enough to warrant a two-tap confirm (e.g. /clear wipes context). */
  dangerous: boolean;
}

// ── Claude Code ──────────────────────────────────────────────────────────────
const CLAUDE: readonly AgentCommand[] = [
  { command: "/compact", description: "Summarize the conversation to free up context; optional focus", takesArg: true, argHint: "[instructions]", common: true, dangerous: false }, // harness-bar
  { command: "/clear", description: "Start a fresh conversation with empty context", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/model", description: "Switch the model; opens a picker if no name given", takesArg: true, argHint: "[model]", common: true, dangerous: false }, // harness-bar
  { command: "/resume", description: "Resume a previous conversation by id, name, or picker", takesArg: true, argHint: "[session]", common: true, dangerous: false }, // harness-bar
  { command: "/init", description: "Generate a starter CLAUDE.md for this project", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/review", description: "Review a GitHub pull request by number (lists open PRs if none)", takesArg: true, argHint: "[PR]", common: true, dangerous: false },
  { command: "/status", description: "Show version, model, account, and connectivity info", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/usage", description: "Show session cost, plan limits, and activity stats", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/context", description: "Visualize context-window usage with optimization hints", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/memory", description: "Edit CLAUDE.md memory files and auto-memory entries", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/help", description: "Show help and list available commands", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/add-dir", description: "Add an extra working directory for file access", takesArg: true, argHint: "<path>", common: false, dangerous: false },
  { command: "/agents", description: "Manage subagent configurations and view running agents", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/branch", description: "Fork the conversation here to explore a different direction", takesArg: true, argHint: "[name]", common: false, dangerous: false },
  { command: "/btw", description: "Ask a quick side question without adding it to history", takesArg: true, argHint: "<question>", common: false, dangerous: false },
  { command: "/cd", description: "Move the session to a new working directory", takesArg: true, argHint: "<path>", common: false, dangerous: false },
  { command: "/code-review", description: "Review the current diff for bugs and cleanups", takesArg: true, argHint: "[level]", common: false, dangerous: false },
  { command: "/config", description: "Open settings, or set a value with key=value", takesArg: true, argHint: "[key=value]", common: false, dangerous: false },
  { command: "/copy", description: "Copy the last assistant response to the clipboard", takesArg: true, argHint: "[N]", common: false, dangerous: false },
  { command: "/cost", description: "Show token cost and usage for the current session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/deep-research", description: "Fan out web searches and synthesize a cited report", takesArg: true, argHint: "<question>", common: false, dangerous: false },
  { command: "/diff", description: "Open an interactive viewer of uncommitted changes", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/doctor", description: "Diagnose and verify your Claude Code installation", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/effort", description: "Set the model reasoning effort level", takesArg: true, argHint: "[low|medium|high|max]", common: false, dangerous: false }, // harness-bar
  { command: "/export", description: "Export the conversation as plain text", takesArg: true, argHint: "[filename]", common: false, dangerous: false },
  { command: "/fast", description: "Toggle fast mode on or off", takesArg: true, argHint: "[on|off]", common: false, dangerous: false },
  { command: "/feedback", description: "Submit feedback or report a bug to Anthropic", takesArg: true, argHint: "[report]", common: false, dangerous: false },
  { command: "/fork", description: "Spawn a background subagent that inherits this conversation", takesArg: true, argHint: "<directive>", common: false, dangerous: false },
  { command: "/goal", description: "Set a completion condition; keep working until it is met", takesArg: true, argHint: "[condition|clear]", common: false, dangerous: false },
  { command: "/hooks", description: "View hook configurations for tool events", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/ide", description: "Manage IDE integrations and show connection status", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/login", description: "Sign in to your Anthropic account", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/logout", description: "Sign out from your Anthropic account", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/loop", description: "Run a prompt repeatedly on an interval (self-paced if none)", takesArg: true, argHint: "[interval] [prompt]", common: false, dangerous: false },
  { command: "/mcp", description: "Manage MCP server connections and auth", takesArg: true, argHint: "[subcommand]", common: false, dangerous: false },
  { command: "/permissions", description: "Manage allow, ask, and deny rules for tools", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/plan", description: "Switch into plan mode; optionally seed a description", takesArg: true, argHint: "[description]", common: false, dangerous: false },
  { command: "/plugin", description: "Manage plugins — list, install, enable, or disable", takesArg: true, argHint: "[subcommand]", common: false, dangerous: false },
  { command: "/recap", description: "Generate a one-line summary of the current session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/release-notes", description: "View the changelog in a version picker", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/rename", description: "Rename the current session", takesArg: true, argHint: "[name]", common: false, dangerous: false },
  { command: "/rewind", description: "Roll back code and conversation to a checkpoint", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/security-review", description: "Analyze pending changes for security vulnerabilities", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/simplify", description: "Review changed code for cleanups and apply fixes", takesArg: true, argHint: "[target]", common: false, dangerous: false },
  { command: "/skills", description: "List available skills and toggle their visibility", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/statusline", description: "Configure the shell status line display", takesArg: true, argHint: "[description]", common: false, dangerous: false },
  { command: "/tasks", description: "View and manage background tasks for this session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/terminal-setup", description: "Configure terminal keybindings (e.g. Shift+Enter)", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/theme", description: "Change the color theme", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/vim", description: "Toggle Vim editing mode for the prompt", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/exit", description: "Exit the CLI (detaches if attached to a background session)", takesArg: false, argHint: "", common: false, dangerous: true },
];

// ── Codex ────────────────────────────────────────────────────────────────────
const CODEX: readonly AgentCommand[] = [
  { command: "/compact", description: "Summarize history to free up context-window tokens", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/clear", description: "Reset output and start a new chat in this session", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/diff", description: "Show the git diff of the working tree (incl. untracked)", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/model", description: "Switch the active model and reasoning effort", takesArg: true, argHint: "<model>", common: true, dangerous: false }, // harness-bar
  { command: "/new", description: "Start a fresh conversation without leaving the CLI", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/status", description: "Show model, approval policy, writable roots, token usage", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/review", description: "Request a code review of the current working tree", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/mention", description: "Attach specific files or folders to the context", takesArg: true, argHint: "<file>", common: true, dangerous: false },
  { command: "/permissions", description: "Adjust which actions Codex can take without asking", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/resume", description: "Reload a previously saved conversation", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/init", description: "Generate an AGENTS.md scaffold in this project", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/plan", description: "Enter plan mode to propose a strategy before running", takesArg: true, argHint: "[prompt]", common: false, dangerous: false },
  { command: "/goal", description: "Set, pause, resume, or clear a long-running objective", takesArg: true, argHint: "[objective]", common: false, dangerous: false },
  { command: "/approve", description: "Retry an action denied by the approval reviewer", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/fork", description: "Clone the conversation into a new independent thread", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/side", description: "Open an ephemeral side conversation (alias: /btw)", takesArg: true, argHint: "[question]", common: false, dangerous: false },
  { command: "/agent", description: "Switch between active subagent threads", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/copy", description: "Copy the latest completed response to the clipboard", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/mcp", description: "List configured MCP tools (verbose for diagnostics)", takesArg: true, argHint: "[verbose]", common: false, dangerous: false },
  { command: "/ide", description: "Include currently open editor files in the context", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/skills", description: "Browse and apply task-specific skills", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/personality", description: "Choose Codex communication style", takesArg: true, argHint: "<style>", common: false, dangerous: false },
  { command: "/fast", description: "Toggle the fast service tier for the model", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/vim", description: "Toggle Vim keybindings for the composer", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/theme", description: "Preview and save a syntax-highlighting theme", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/usage", description: "View account token activity and usage stats", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/ps", description: "Show running background terminals and their output", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/stop", description: "Cancel all running background terminals", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/logout", description: "Sign out and clear stored credentials", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/archive", description: "Archive the current session and exit Codex", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/delete", description: "Permanently delete the current session", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/quit", description: "Exit the Codex CLI immediately (alias: /exit)", takesArg: false, argHint: "", common: false, dangerous: true },
  // Built-in skills: the five Codex writes to $CODEX_HOME/skills/.system (0.159.3), named with the `$`
  // mention sigil Codex uses for a skill; each was in Codex's own `$` popup on 2026-10-15. The request
  // follows the mention in the same message.
  { command: "$imagegen", description: "Generate or edit images for websites, games, and more", takesArg: true, argHint: "[request]", common: false, dangerous: false },
  { command: "$openai-docs", description: "OpenAI and Codex docs for models, skills, tasks, and setup", takesArg: true, argHint: "[question]", common: false, dangerous: false },
  { command: "$review-agent", description: "Find actionable bugs in code changes", takesArg: true, argHint: "[change]", common: false, dangerous: false },
  { command: "$skill-creator", description: "Create or update a Codex skill", takesArg: true, argHint: "[request]", common: false, dangerous: false },
  { command: "$skill-installer", description: "Install curated skills from openai/skills or other repos", takesArg: true, argHint: "[skill or repo]", common: false, dangerous: false },
];

// ── Pi (pi.dev) ──────────────────────────────────────────────────────────────
const PI: readonly AgentCommand[] = [
  { command: "/compact", description: "Manually compact context, optionally with instructions", takesArg: true, argHint: "[instructions]", common: true, dangerous: false }, // harness-bar
  { command: "/new", description: "Start a new session, clearing the current context", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/model", description: "Switch the active model", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/resume", description: "Pick a previous session to resume", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/session", description: "Show session file, id, messages, tokens, and cost", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/tree", description: "Jump to any earlier point in the session and continue", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/fork", description: "Start a new session from an earlier user message", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/share", description: "Upload as a private gist with a shareable HTML link", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/copy", description: "Copy the last assistant message to the clipboard", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/reload", description: "Reload keybindings, extensions, skills, prompts, and context", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/hotkeys", description: "Show all keyboard shortcuts", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/login", description: "Sign in — manage OAuth or API-key credentials", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/logout", description: "Sign out and clear stored credentials", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/scoped-models", description: "Enable or disable models for Ctrl+P cycling", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/settings", description: "Thinking level, theme, message delivery, transport", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/name", description: "Set the session's display name", takesArg: true, argHint: "<name>", common: false, dangerous: false },
  { command: "/trust", description: "Save a project trust decision for future sessions", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/clone", description: "Duplicate the current active branch into a new session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/export", description: "Export the session to HTML or JSONL", takesArg: true, argHint: "[format]", common: false, dangerous: false },
  { command: "/import", description: "Import and resume a session from a JSONL file", takesArg: true, argHint: "<file>", common: false, dangerous: false },
  { command: "/changelog", description: "Display version history", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/quit", description: "Quit pi", takesArg: false, argHint: "", common: false, dangerous: true },
];

// ── opencode (opencode.ai) ───────────────────────────────────────────────────
const OPENCODE: readonly AgentCommand[] = [
  { command: "/compact", description: "Compact (summarize) the current session", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/new", description: "Start a new session (alias /clear)", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/models", description: "List and switch between available models", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/sessions", description: "List and switch sessions (alias /resume)", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/init", description: "Guided setup to create or update AGENTS.md", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/share", description: "Share the current session via a link", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/undo", description: "Undo the last turn and revert file changes (Git-backed)", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/redo", description: "Redo a previously undone turn", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/help", description: "Show the help dialog", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/export", description: "Export the conversation to Markdown", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/unshare", description: "Stop sharing the current session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/editor", description: "Open $EDITOR to compose a message", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/details", description: "Toggle visibility of tool-execution details", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/thinking", description: "Toggle visibility of model reasoning blocks", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/themes", description: "Browse and switch the UI theme", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/connect", description: "Add a provider and configure its API key", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/exit", description: "Quit opencode (alias /quit, /q)", takesArg: false, argHint: "", common: false, dangerous: true },
  // Built-in skill, in opencode's own `/skills` picker on 2026-10-15 (1.18.34). Its `/` menu hides
  // skills, so the palette is the only list a phone has.
  { command: "/customize-opencode", description: "Help edit or create opencode's own configuration", takesArg: true, argHint: "[request]", common: false, dangerous: false },
];

// ── omp (oh-my-pi) ───────────────────────────────────────────────────────────
// The corpus-sourced catalog. omp publishes no command reference we can read, so every row here is
// vouched for by web/src/fixtures/panes/omp--*.txt rather than by a doc page.
//
// Two rules come with sourcing a public catalog from somebody's terminal:
//
//   1. ONLY WHAT THE CORPUS VOUCHES FOR — and the corpus speaks in exactly three ways, each marked
//      per row below. A command supported by none of them is a guess that would type itself into a
//      live shell on the strength of nothing, so it does not ship.
//        (a) A PALETTE ROW: omp's own `/` autocomplete, with omp's own one-line summary, rewritten
//            only where that summary reports LIVE STATE rather than what the command does.
//        (b) omp's OWN TIP LINE, which names commands outright in prose ("without a full /compact")
//            and is present in 8 of the 20 captures.
//        (c) THE CAPTURE LOG: a command the corpus README records as having been TYPED to produce a
//            fixture, whose screen is therefore in the corpus. Stronger evidence that the command
//            exists than a palette row, since it was run; weaker on what it does, so those rows are
//            described by the screen the capture shows and nothing more.
//      What this list is NOT is a mirror of one palette screen. The five palette rows are simply
//      everything omp fuzzy-matched for the string "new" before the unfiltered capture ran off the
//      bottom of the pane — an accident of one search, not a curated set — which is why (b) and (c)
//      are read too rather than left on the floor.
//   2. NOTHING FROM THE CAPTURING MACHINE. omp's palette mixes in rows assembled from the user's own
//      install — its `skill:…` entries are the ones in this corpus — and those are neither omp
//      built-ins nor anything another user would have. They must never reach a shipped catalog.
//
// This catalog is also what keeps the omp harness adapter's chrome strip honest: it peels omp's own
// palette off the mirror (harness/omp/chrome.ts), and `commandsFor` returning [] is what would leave
// an omp user with no palette at all, since composer.tsx renders the button only when it is non-empty.
const OMP: readonly AgentCommand[] = [
  // (a) Palette rows — omp--slash-palette--filtered.txt, verbatim names and summaries.
  { command: "/new", description: "Start a new session", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/branch", description: "Create a new branch from a previous message", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/fork", description: "Create a new fork from a previous message", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/drop", description: "Delete the current session and start a new one", takesArg: false, argHint: "", common: false, dangerous: true },
  // The capture's own summary for this one reads "Plan review: plan mode inactive" — omp prints the
  // command's LIVE availability there, not what it does. Described by what the row says it needs.
  { command: "/plan-review", description: "Review the current plan; needs plan mode active", takesArg: false, argHint: "", common: false, dangerous: false },

  // (b) omp's own tip line, printed above the composer in 8 of the 20 captures: "`/shake` rips heavy
  //     tool results out of context to reclaim tokens without a full /compact — `/shake images` drops
  //     just images". That one sentence names both commands and gives /shake its description and its
  //     optional argument; /compact it names only as the fuller operation /shake avoids.
  { command: "/compact", description: "Compact the whole conversation to reclaim context", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/shake", description: "Drop heavy tool results from context without a full compact", takesArg: true, argHint: "[images]", common: true, dangerous: false },

  // (c) The capture log — each of these was typed to produce a fixture, so its screen is in the
  //     corpus and the command demonstrably exists. All four open a MODAL, and this adapter
  //     up-levels none of omp's modals: from a phone they land the user on the raw mirror, to be
  //     driven with the special-keys pad and dismissed with Escape, and `composerReady` refuses
  //     free-text sends until it is. Useful, but not what to surface first — hence `common: false`.
  { command: "/model", description: "Open the provider/model picker", takesArg: false, argHint: "", common: false, dangerous: false }, // harness-bar
  { command: "/settings", description: "Open the settings panel", takesArg: false, argHint: "", common: false, dangerous: false },
  // Described by the screen `omp--tree.txt` shows, not by pi's own /tree: omp paints a `Session Tree`
  // picker whose first hint is `Enter: switch`, over the session's turns.
  { command: "/tree", description: "Open the session tree picker to switch turns", takesArg: false, argHint: "", common: false, dangerous: false }, // harness-bar
  { command: "/resume", description: "Open the session picker", takesArg: false, argHint: "", common: false, dangerous: false }, // harness-bar
];

// ── Antigravity (agy) ────────────────────────────────────────────────────────
const AGY: readonly AgentCommand[] = [
  { command: "/plan", description: "Switch into plan mode to outline steps before execution", takesArg: true, argHint: "[goal]", common: true, dangerous: false },
  { command: "/grill-me", description: "Interactive interview to resolve ambiguity and align on design", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/learn", description: "Persist lessons, corrections, and project workflows", takesArg: true, argHint: "[lesson]", common: true, dangerous: false },
  { command: "/compact", description: "Summarize conversation history to free up context", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  // From agy 1.3.5's own `/` completion (2026-10-15), which opened its conversation picker on Enter.
  { command: "/resume", description: "Browse and resume past conversations", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/clear", description: "Clear conversation history and start fresh", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/model", description: "Switch active model or reasoning effort", takesArg: true, argHint: "[model]", common: true, dangerous: false }, // harness-bar
  { command: "/status", description: "Show session stats, model, and connectivity status", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/subagents", description: "View and manage active background subagents", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/skills", description: "List and manage available skills", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/rules", description: "View loaded project rules and instructions", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/mcp", description: "List and manage Model Context Protocol servers", takesArg: true, argHint: "[server]", common: false, dangerous: false },
  { command: "/hooks", description: "View configured event hooks and triggers", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/review", description: "Review uncommitted changes in current workspace", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/diff", description: "Show git diff of modified files", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/doctor", description: "Diagnose installation, tools, and system health", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/theme", description: "Change syntax and terminal theme", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/help", description: "Show help and list available commands", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/exit", description: "Exit the AGY CLI (alias: /quit)", takesArg: false, argHint: "", common: false, dangerous: true },
  // Built-in skills: the three in agy 1.3.5's own `/` completion on 2026-10-15. agy mounts more
  // (automation, generative_ui, run-workflow, …), but its default agent does not offer them there.
  { command: "/agy-customizations", description: "Guide to Antigravity's customization system", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/antigravity-guide", description: "Guide, quick reference and sitemap for Antigravity", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/plugin", description: "Manage, discover, install, enable and disable plugins", takesArg: false, argHint: "", common: false, dangerous: true },
];

// ── Grok ─────────────────────────────────────────────────────────────────────
// Sourced from Grok's published slash-command reference, not from pane captures.
const GROK: readonly AgentCommand[] = [
  { command: "/new", description: "Start a fresh session and clear the conversation", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/compact", description: "Compress history to reclaim context; optional focus note", takesArg: true, argHint: "[context]", common: true, dangerous: false }, // harness-bar
  { command: "/resume", description: "Open the session picker to reload a previous session", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/model", description: "Switch model; optional effort as a second argument", takesArg: true, argHint: "[name] [effort]", common: true, dangerous: false }, // harness-bar
  { command: "/copy", description: "Copy the most recent response, or the Nth, or write a file", takesArg: true, argHint: "[N|file]", common: true, dangerous: false },
  { command: "/context", description: "Show how the context window is being used", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/rewind", description: "Roll the conversation back to an earlier turn", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/help", description: "Show help and list available commands", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/effort", description: "Set reasoning effort on the current model", takesArg: true, argHint: "[low|medium|high|xhigh]", common: false, dangerous: false },
  { command: "/plan", description: "Enter plan mode; optionally seed a description", takesArg: true, argHint: "[description]", common: false, dangerous: false },
  { command: "/always-approve", description: "Skip permission prompts, or turn that mode back off", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/auto", description: "Classifier-approve safe tools, or turn that mode back off", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/rename", description: "Rename the current session", takesArg: true, argHint: "[title]", common: false, dangerous: false },
  { command: "/doctor", description: "Diagnose the terminal session and list available fixes", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/export", description: "Export the conversation to a file or the clipboard", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/delete", description: "Delete this session's history after confirm", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/quit", description: "Quit the application", takesArg: false, argHint: "", common: false, dangerous: true },
  // Bundled skills (~/.grok/bundled/skills, bundle public-2026-10-09-r1), each in Grok Build 1.0.52's
  // own `/` completion on 2026-10-15. Left out: docx, pdf and pptx, which their files mark not
  // user-invocable; imagine, which the built-in /imagine command shadows; and review, which that
  // completion showed only as `/bundled:review`.
  { command: "/build-with-ai", description: "Build AI apps on SpaceXAI", takesArg: true, argHint: "<what you're building>", common: false, dangerous: false },
  { command: "/code-review", description: "Run an extremely strict maintainability review", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/create-skill", description: "Create a new Grok skill", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/create-workflow", description: "Author a new multi-agent workflow", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/design", description: "Write and review a design doc until both agree", takesArg: true, argHint: "<what to design>", common: false, dangerous: false },
  { command: "/execute-plan", description: "Execute the PR plan of a design document", takesArg: true, argHint: "<design-doc-path>", common: false, dangerous: false },
  { command: "/game-assets", description: "Engine-ready game art, 2D sprites to 3D models", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/implement", description: "Run the implement, review and fix loop", takesArg: true, argHint: "<what to implement>", common: false, dangerous: false },
  { command: "/learn", description: "Learn from your own sessions and tune your setup", takesArg: true, argHint: "[--mode step|auto|report]", common: false, dangerous: false },
  { command: "/long-running-background-tasks", description: "Start, watch or wait on work that keeps running", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/pr-babysit", description: "Monitor PRs: fix CI, answer reviews, resolve conflicts", takesArg: true, argHint: "<add|remove|list|check> [number]", common: false, dangerous: false },
  { command: "/resume-claude", description: "Continue from a recent Claude Code session", takesArg: true, argHint: "[words or session id]", common: false, dangerous: false },
  { command: "/resume-codex", description: "Continue from a recent Codex session", takesArg: true, argHint: "[words or session id]", common: false, dangerous: false },
  { command: "/resume-cursor", description: "Continue from a recent Cursor session", takesArg: true, argHint: "[words or session id]", common: false, dangerous: false },
  { command: "/skill-design-principles", description: "Principles for writing and editing skills", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/statusline", description: "Configure the Grok Build status line", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/threejs-frame-conventions", description: "One frame for Three.js controls, camera and movement", takesArg: false, argHint: "", common: false, dangerous: false },
];

// ── Kiro ─────────────────────────────────────────────────────────────────────
// Sourced from CAPTURES of kiro-cli 2.32.0's own `/` menu (V3), under omp's two rules above: only
// what a capture shows, and nothing the capturing machine added. The menu ran with an empty
// KIRO_HOME, so it lists built-in commands only. Each description is the menu's own, without its
// "(tab for sub-commands)" note. `/model` and `/agent` open pickers the Kiro adapter does not lift:
// the phone shows them on the raw mirror, to be driven with the keys pad and closed with Escape. So,
// as for omp, `common: false`.
const KIRO: readonly AgentCommand[] = [
  // kiro--v3-slash-help-w120.txt
  { command: "/help", description: "Show available commands", takesArg: false, argHint: "", common: false, dangerous: false },
  // kiro--v3-slash-model-w120.txt
  { command: "/model", description: "List or switch models", takesArg: false, argHint: "", common: false, dangerous: false },
  // kiro--v3-slash-menu-w120.txt, the unfiltered menu's first rows.
  { command: "/agent", description: "List or switch agents", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/compact", description: "Compact conversation history to reduce context usage", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/clear", description: "Clear the conversation and start a fresh session", takesArg: false, argHint: "", common: false, dangerous: true },
  // kiro--v3-slash-quit-w120.txt
  { command: "/quit", description: "Quit the application", takesArg: false, argHint: "", common: false, dangerous: true },
];

// ── Muse Code ────────────────────────────────────────────────────────────────
// Sourced from Muse Code's own docs (dev.meta.ai/docs/muse-code/interactive) and checked against
// Muse 1.4.7's own /help and slash completion, which win where they disagree: the docs' /models is
// /model there. Where a 1.4.10 screen capture disagrees with docs/1.4.7 (takesArg on /model and
// /effort, /resume's hint), the capture wins; each such row says so. Muse has more commands than
// these; the rest are reachable by typing, as on every catalog.
const MUSE: readonly AgentCommand[] = [
  { command: "/compact", description: "Summarize prior context to reclaim room", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/new", description: "Start a fresh session, keeping the terminal scrollback", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/clear", description: "Start a fresh session and wipe the scrollback", takesArg: false, argHint: "", common: true, dangerous: true },
  // Capture-sourced (muse--palette-hint.txt shows `/model [<model-id>]`; muse--palette-typed-arg.txt
  // proves `/model x` takes it).
  { command: "/model", description: "Choose the model mid-session", takesArg: true, argHint: "[<model-id>]", common: true, dangerous: false }, // harness-bar
  // Capture-sourced (muse--palette-hint-skills.txt shows `/resume [--last|<id-or-name>]`;
  // muse--resume-picker.txt is the picker it opens).
  { command: "/resume", description: "Pick a retained session in this workspace to resume", takesArg: true, argHint: "[--last|<id-or-name>]", common: true, dangerous: false }, // harness-bar
  { command: "/help", description: "Show the full set of commands in this workspace", takesArg: false, argHint: "", common: true, dangerous: false },
  // Capture-sourced (muse--filter-effort.txt is the `/effort` picker itself; the harness prints its
  // levels, so bare `/effort` takes no argument).
  { command: "/effort", description: "Change the reasoning effort mid-session", takesArg: false, argHint: "", common: false, dangerous: false }, // harness-bar
  { command: "/name", description: "Show or rename this session", takesArg: true, argHint: "[name]", common: false, dangerous: false },
  { command: "/fork", description: "Branch a new session from the latest message; optional first prompt", takesArg: true, argHint: "[prompt]", common: false, dangerous: false },
  { command: "/rewind", description: "Branch from an earlier user message into a new session", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/side", description: "Open a side conversation; optional first message", takesArg: true, argHint: "[prompt]", common: false, dangerous: false },
  { command: "/btw", description: "Open a side conversation with this message (alias /side)", takesArg: true, argHint: "<prompt>", common: false, dangerous: false },
  { command: "/recap", description: "Show a summary of recent activity", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/export", description: "Export the transcript (.txt) or the full trajectory (JSON)", takesArg: true, argHint: "[transcript|trajectory]", common: false, dangerous: false },
  { command: "/copy", description: "Copy a response, code block or ran command to the clipboard", takesArg: true, argHint: "[N]", common: false, dangerous: false },
  { command: "/goal", description: "Set, show, edit, pause, resume, or clear the session goal", takesArg: true, argHint: "[objective|edit|pause|resume|clear]", common: false, dangerous: false },
  { command: "/loop", description: "Schedule a recurring prompt (interval or 5-field cron)", takesArg: true, argHint: "[interval] <prompt>", common: false, dangerous: false },
  { command: "/tasks", description: "Open the Tasks drawer for background work and subagents", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/subagents", description: "View running and past subagents", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/stop", description: "Stop background tasks and terminals (not the turn)", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/workflows", description: "Browse active and completed multi-agent workflow runs", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/keymap", description: "Show keyboard shortcuts", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/theme", description: "Set the terminal theme", takesArg: false, argHint: "", common: false, dangerous: false },
  // Capture-proven rows below: each vouched for by a muse--*.txt fixture (see MUSE-40). The bare-`/`
  // palette holds ~79 rows; only captured rows ship.
  // muse--palette-exact.txt + muse--palette-partial.txt (`/usage` typed, partial `/us` ran it).
  { command: "/usage", description: "Show session usage", takesArg: false, argHint: "", common: true, dangerous: false },
  // muse--filter-hud.txt is the `/hud` picker open (toggles, not a command with arguments).
  { command: "/hud", description: "Toggle statusline widgets on or off", takesArg: false, argHint: "", common: true, dangerous: false },
  // muse--approval-ls-147.txt hint row: "Change approval defaults in /permissions".
  { command: "/permissions", description: "Change approval defaults", takesArg: false, argHint: "", common: false, dangerous: false },
  // muse--slash-palette-1410.txt palette rows, verbatim summaries.
  { command: "/deep-research", description: "Research a question across sources with cross-checking and citations", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/bug", description: "Report a bug to the team", takesArg: false, argHint: "", common: false, dangerous: false },
  // Bundled skills (muse-core), the ten a person can invoke, each in Muse Code 1.4.8's own `/`
  // completion on 2026-10-15 tagged `built-in`. The other ten are marked not user-invocable there.
  { command: "/create-plugin", description: "Create and validate a new native Muse plugin", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/create-skill", description: "Create and validate a new Muse skill", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/doctor", description: "Diagnose Muse Code product and runtime issues", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/grill", description: "Decision interview, each decision recorded in project docs", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/import", description: "Import a Claude Code, Codex, or Grok session", takesArg: true, argHint: "<session-id-or-path>", common: false, dangerous: false },
  { command: "/manage-settings", description: "Read or change a Muse Code setting", takesArg: false, argHint: "", common: false, dangerous: true },
  { command: "/migrate", description: "Bring Claude Code or Codex memory and MCP servers into Muse", takesArg: true, argHint: "[memory|mcp] [claude|codex]", common: false, dangerous: false },
  { command: "/plan", description: "Research first, then write a plan", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/resume-claude", description: "Continue a Claude Code session here", takesArg: true, argHint: "[session-id-or-log-path]", common: false, dangerous: false },
  { command: "/resume-codex", description: "Continue a Codex session here", takesArg: true, argHint: "[session-id-or-log-path]", common: false, dangerous: false },
];

// A Map, not an object literal: the keys tested against it come from Herdr's agent string and from
// what the operator typed in `commands.toml`, so an object lookup would answer for inherited names
// ("constructor", "toString") that ship no catalog at all.
// ── mcode (MiniMax Code) ─────────────────────────────────────────────────────
const MCODE: readonly AgentCommand[] = [
  { command: "/plan", description: "Switch Plan Mode or view the latest Plan", takesArg: true, argHint: "[on|off|status|view]", common: true, dangerous: false }, // harness-bar
  { command: "/compact", description: "Compact session context to free up tokens", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/history", description: "Review and branch from earlier prompts", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar
  { command: "/sessions", description: "Search, resume, and manage sessions", takesArg: true, argHint: "[query]", common: true, dangerous: false }, // harness-bar
  { command: "/init", description: "Teach MCode this repository and initialize instructions", takesArg: false, argHint: "", common: true, dangerous: false },
  { command: "/new", description: "Start a fresh conversation with empty context", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/clear", description: "Clear current conversation context", takesArg: false, argHint: "", common: true, dangerous: true },
  { command: "/goal", description: "Start or manage the current Session Goal", takesArg: true, argHint: "<objective|action>", common: false, dangerous: false },
  { command: "/review", description: "Review staged, unstaged, and untracked local changes", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/fork", description: "Fork a new session from current state", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/rewind", description: "Rewind session to an earlier turn", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/retry", description: "Resend the last message after a failed response", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/context", description: "Show context window utilization and breakdown", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/status", description: "Show version, model, account, and connectivity info", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/usage", description: "Show token usage and cost metrics", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/doctor", description: "Run diagnostics on MCode configuration and environment", takesArg: false, argHint: "", common: false, dangerous: false },
  { command: "/help", description: "Show available commands and usage guide", takesArg: false, argHint: "", common: false, dangerous: false },
];

// ── dsh-tui (DeepSeek Harness TUI) ───────────────────────────────────────────
// Capture-sourced from dsh-tui 0.20.2 (2026-12-05): slash-palette--w200, slash-model--w200,
// slash-effort--w80, slash-plan--w80, model-picker--w200, permission-picker--w200, plan-picker--w200,
// effort-slider--w200, help--w200, help-page2--w200.
const DSH_TUI: readonly AgentCommand[] = [
  { command: "/model", description: "Show or switch the active model", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar (dsh--v0202-model-picker--w200.txt)
  { command: "/effort", description: "Adjust the reasoning effort (slider)", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar (dsh--v0202-effort-slider--w200.txt)
  { command: "/plan", description: "Enter or leave plan mode", takesArg: true, argHint: "[off|message]", common: true, dangerous: false }, // harness-bar (dsh--v0202-plan-picker--w200.txt)
  { command: "/permission", description: "Choose the sandbox permission preset", takesArg: true, argHint: "[preset]", common: true, dangerous: false }, // dsh--v0202-permission-picker--w200.txt
  { command: "/compact", description: "Summarize earlier turns to free context space", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar (dsh--v0202-slash-palette--w200.txt)
  { command: "/resume", description: "Continue a saved session", takesArg: false, argHint: "", common: true, dangerous: false }, // harness-bar (dsh--v0202-slash-palette--w200.txt)
  { command: "/new", description: "Start a new conversation", takesArg: false, argHint: "", common: true, dangerous: true }, // dsh--v0202-slash-palette--w200.txt
  { command: "/clear", description: "Clear the conversation", takesArg: false, argHint: "", common: true, dangerous: true }, // dsh--v0202-slash-palette--w200.txt
  { command: "/status", description: "Show session status", takesArg: false, argHint: "", common: true, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/context", description: "Show loaded context details", takesArg: false, argHint: "", common: true, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/cost", description: "Show session token usage", takesArg: false, argHint: "", common: true, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/tree", description: "Browse the session family tree (rewind / fork / adopt)", takesArg: false, argHint: "", common: true, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/rename", description: "Rename the current session", takesArg: true, argHint: "<name>", common: false, dangerous: false }, // dsh--v0202-slash-palette--w200.txt
  { command: "/recap", description: "Generate a recap of recent session activity", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/rewind", description: "Return the session to an earlier message", takesArg: false, argHint: "", common: false, dangerous: true }, // dsh--v0202-help--w200.txt
  { command: "/fork", description: "Fork the current session into a resumable copy", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/export", description: "Save the session as a Markdown file", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/btw", description: "Ask a quick side question without interrupting the conversation", takesArg: true, argHint: "<question>", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/trace", description: "Show the session event trace timeline", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/agentview", description: "Open the agent view (all sessions)", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help--w200.txt
  { command: "/bg", description: "Open the session manager (DSH backgrounds this session first)", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/background", description: "Open the session manager (DSH backgrounds this session first)", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/config", description: "Show the dsh-tui configuration source", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/reload", description: "Reload preference files from disk and apply live", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/settings", description: "View and edit plugin settings", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/setup", description: "Re-run the first-run guide", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/doctor", description: "Run environment checks", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/migrate", description: "Import conversations from other coding agents", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
  { command: "/init", description: "Create AGENTS.md in the working directory", takesArg: false, argHint: "", common: false, dangerous: false }, // dsh--v0202-help-page2--w200.txt
];

const CATALOG = new Map<string, readonly AgentCommand[]>([
  ["claude", CLAUDE],
  ["codex", CODEX],
  ["pi", PI],
  ["opencode", OPENCODE],
  ["omp", OMP],
  ["grok", GROK],
  ["kiro", KIRO],
  ["muse", MUSE],
  // Herdr reports this agent under both names, and canonicalAgent() folds neither onto the other,
  // so both keys are filed — one catalog, two spellings.
  ["agy", AGY],
  ["antigravity", AGY],
  ["mcode", MCODE],
  ["dsh-tui", DSH_TUI],
]);

/**
 * Commands for a Herdr-detected agent (`pane.agent`, e.g. "claude" / "codex") — the operator's own
 * `commands.toml` rows if any of them address this pane, otherwise the shipped catalog. Returns
 * [] when neither has anything, and the UI hides the command button.
 *
 * `Object.hasOwn`, not a truthy index: `CATALOG` is a plain object, so an agent string that spells
 * an inherited `Object.prototype` member ("constructor", "toString", "valueOf", …) indexes to that
 * member — a FUNCTION — which is truthy and would be handed back as if it were a command array.
 * command-palette.tsx then calls `.filter` on it and throws, taking the palette down. Same hardening
 * quick-replies.ts applies to its twin lookup, and adapterFor() to the registry.
 *
 * Which of your rows address a pane is decided in lib/operator-scope.ts (`keys.toml` resolves the
 * same way, ADR 0018). What that leaves to this function is the CATALOG half:
 *
 * 1. YOUR LIST IS THE PALETTE. A pane addressed by even one of your rows shows your rows for that
 *    pane and nothing else. This surface is a handful of one-thumb shortcuts, and the value of the
 *    shipped catalog is that someone chose those ten; a list half-chosen by you and half-guessed
 *    for you is worse than either. Discovery is not lost by this — the agent's own `/` completion
 *    renders in the mirrored pane, complete and live, which no copy here could stay.
 * 2. DANGER IS INHERITED, NOT RESET. A row naming a shipped command keeps that row's `dangerous`
 *    classification, so re-describing a session wipe cannot turn a two-tap command into a one-tap
 *    one. A row that names nothing shipped is not dangerous — nothing out here knows otherwise.
 */
export function commandsFor(
  agent: string | undefined | null,
  mine: readonly OperatorCommand[] = [],
  found: readonly ClaudeCommand[] = [],
): readonly AgentCommand[] {
  const shipped = withFound(catalogFor(agent), found);
  const aimed = rowsFor(mine, agent, (row) => row.command);
  // Rule 2: nothing of yours points here, so this pane was never part of what you were choosing.
  if (aimed.length === 0) return shipped;
  const byName = new Map(shipped.map((c) => [c.command, c] as const));
  return aimed.map((row) => ({
    command: row.command,
    description: row.description,
    takesArg: row.takesArg,
    argHint: row.argHint,
    // A row you typed into your own config is by definition one you want on the first screen.
    common: true,
    // Inheriting is a FLOOR, never a default: `confirm = false` on a row that names a shipped
    // dangerous command still confirms, so the only direction this field moves is up.
    dangerous: (byName.get(row.command)?.dangerous ?? false) || row.confirm === true,
  }));
}

/**
 * The reference catalog with the on-disk skill and command candidates folded in.
 * Shipped built-in rows stay untouched (`common`, `dangerous`, `takesArg`, `description`); discovered
 * candidates join as searchable rows (`common: false`) with `takesArg: true` so tapping one stages
 * `/cmd ` (or `$skill `) into the composer for review rather than submitting immediately. No agent
 * name is checked here: the bridge answers an empty list for an agent it has no loader for.
 */
function withFound(
  shipped: readonly AgentCommand[],
  found: readonly ClaudeCommand[],
): readonly AgentCommand[] {
  if (found.length === 0) return shipped;
  const seen = new Set(shipped.map((row) => row.command));
  const merged = [...shipped];
  for (const row of found) {
    if (seen.has(row.command)) continue;
    seen.add(row.command);
    merged.push({
      command: row.command,
      description: row.description,
      takesArg: true,
      argHint: row.argHint,
      common: false,
      dangerous: false,
    });
  }
  return merged;
}

/** The agent names the shipped catalog is filed under — pinned against AGENT_FAMILIES in the tests. */
export const CATALOG_AGENTS: readonly string[] = [...CATALOG.keys()];

/**
 * Commands matching a single-token `/` or `$` draft in the composer (`^([/$])\S*$`).
 *
 * Prefix matches on the command name come first, then substring matches on the command name, then
 * substring matches on the description. A bare sigil (`/` or `$`) lists common commands first and
 * the rest after, so Codex's `$` skills (which are `common: false`) still show on `$`. Returns `[]`
 * when the draft is empty, has whitespace, starts with neither sigil, or no command in `commands`
 * uses that sigil.
 */
export function suggestCommands(
  draft: string,
  commands: readonly AgentCommand[],
): readonly AgentCommand[] {
  if (!/^([/$])\S*$/u.test(draft) || commands.length === 0) return [];
  const sigil = draft[0]!;
  const pool = commands.filter((c) => c.command.startsWith(sigil));
  if (pool.length === 0) return [];
  if (draft.length === 1) {
    return [...pool.filter((c) => c.common), ...pool.filter((c) => !c.common)];
  }
  const q = draft.toLowerCase();
  const bare = q.slice(1);
  const prefix: AgentCommand[] = [];
  const nameHit: AgentCommand[] = [];
  const descHit: AgentCommand[] = [];
  for (const c of pool) {
    const cmd = c.command.toLowerCase();
    if (cmd.startsWith(q)) {
      prefix.push(c);
    } else if (cmd.includes(bare)) {
      nameHit.push(c);
    } else if (c.description.toLowerCase().includes(bare)) {
      descHit.push(c);
    }
  }
  return [...prefix, ...nameHit, ...descHit];
}

function catalogFor(agent: string | undefined | null): readonly AgentCommand[] {
  if (!agent) return [];
  const key = canonicalAgent(agent.toLowerCase().trim());
  return CATALOG.get(key) ?? [];
}
