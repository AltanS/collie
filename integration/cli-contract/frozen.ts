// The frozen list: every verb of the `collie` command line that an agent, a script or the Herdr plugin
// calls, with the argv form it calls and one sentence on who calls it. M116 spec 01.
//
// A row is a PROMISE. `bytes`, the stdout, the stderr and the exit code of each pinned case, are held by
// `cli/contract-frozen.test.ts` against the golden files in `integration/cli-contract/golden/`, recorded
// from the code as it was on 2026-12-03. A change to a frozen verb that moves one byte fails that test.
// If the change is wanted, say so in the milestone, then record the new golden on purpose
// (`CONTRACT_GOLDEN_RECORD=1 bun test cli/contract-frozen.test.ts`) and name the row in the changelog.
//
// WHY THIS FILE IS NOT UNDER `cli/`. The pre-commit guard counts every staged non-test file under `cli/` as
// functional code and asks for a changelog bullet. A list of promises and its golden files ship nothing, so
// both live here, beside the other tests that are not unit tests (`integration/`).
//
// Data only. No import, so a later step (the console, a docs check) can read it without loading a verb.

/** The three things a row can pin. `usage` is the usage error, or the refusal where a verb has no usage error. */
export type FrozenKind = "usage" | "help" | "success";

export interface FrozenRow {
  /** The golden file prefix: `golden/<id>.<kind>.txt`. Lower case, hyphens. */
  readonly id: string;
  /** The argv as the caller spells it, after `collie`. `<placeholder>` stands for a value the caller fills in. */
  readonly argv: readonly string[];
  /** Who calls it, in one sentence. */
  readonly caller: string;
  /**
   * True when the row is held by byte tests. False: no golden exists for it, and `reason` says why. The
   * row stays in the list so the promise is still written down.
   */
  readonly pinned: boolean;
  /** The kinds a pinned row holds goldens for. Empty for a row that is not pinned. */
  readonly kinds: readonly FrozenKind[];
  /** Why a row is not pinned, or why one of its kinds is missing. */
  readonly reason?: string;
}

const ALL: readonly FrozenKind[] = ["usage", "help", "success"];

export const FROZEN: readonly FrozenRow[] = [
  // ── The hook verbs: Claude Code, Codex and the statusLine run them, never a person ──────────────────
  { id: "beacon-emit", argv: ["beacon", "emit"], caller: "Claude Code runs it on SessionStart, UserPromptSubmit, Stop, Notification and SessionEnd after `hooks install claude`, with the event on stdin.", pinned: true, kinds: ALL },
  { id: "beacon-emit-codex", argv: ["beacon", "emit", "codex", "<payload>"], caller: "Codex runs it as its `notify` command after `hooks install codex`, with the event JSON as the last argument.", pinned: true, kinds: ALL },
  { id: "beacon-hold", argv: ["beacon", "hold", "<marker>"], caller: "Claude Code runs it on PermissionRequest after `hooks install claude --hold-permissions`; its stdout is the decision.", pinned: true, kinds: ALL },
  { id: "beacon-asks", argv: ["beacon", "asks"], caller: "Claude Code runs it on a prompt and on a session start to put the open asks next to the prompt; its stdout is injected as context.", pinned: true, kinds: ALL },
  { id: "beacon-statusline", argv: ["beacon", "statusline", "<encoded>"], caller: "Claude Code runs it as the wrapped statusLine command; it passes the numbers to Collie and runs the person's own command.", pinned: true, kinds: ALL },
  { id: "beacon-codex-hook", argv: ["beacon", "codex-hook"], caller: "Codex runs it from its native hooks after `hooks install codex --native`, with the event on stdin.", pinned: true, kinds: ALL },
  { id: "beacon", argv: ["beacon"], caller: "A hook that names no sub-verb or a misspelt one: it must stay silent and exit 0.", pinned: true, kinds: ["usage", "help"], reason: "no success path: a bare `beacon` does nothing by design." },

  // ── WalkyTalky: agents message each other and their operator ───────────────────────────────────────
  { id: "walky", argv: ["walky"], caller: "An agent or a script that types `collie walky` with no sub-verb or a misspelt one.", pinned: true, kinds: ["usage", "help"], reason: "no success path: the bare verb only prints its usage." },
  { id: "walky-who", argv: ["walky", "who"], caller: "An agent lists the agent panes it can message; the WalkyTalky skill names it.", pinned: true, kinds: ALL },
  { id: "walky-send", argv: ["walky", "send", "<address>", "<text>"], caller: "An agent (or an operator's script) messages one pane, a machine or everyone; the WalkyTalky skill names it.", pinned: true, kinds: ALL },
  // M116 spec 02: where `--plain` is the output switch in a verb that carries a message (cli/plain-words.ts).
  { id: "walky-send-plain-before", argv: ["--plain", "walky", "send", "<address>", "<text>"], caller: "An agent or a script that asks for plain output with the switch before the words of its message.", pinned: true, kinds: ["success"], reason: "only the success path: the usage error and the help are `walky-send`'s." },
  { id: "walky-send-plain-among", argv: ["walky", "send", "<address>", "<text>", "--plain", "<text>"], caller: "An agent whose message holds the word `--plain`: it is sent as typed, and the output is not switched.", pinned: true, kinds: ["success"], reason: "only the success path: the usage error and the help are `walky-send`'s." },
  { id: "walky-send-plain-last", argv: ["walky", "send", "<address>", "<text>", "--plain"], caller: "An agent whose message ends with the word `--plain`: it is sent as typed, and the output is not switched.", pinned: true, kinds: ["success"], reason: "only the success path: the usage error and the help are `walky-send`'s." },
  { id: "walky-reply", argv: ["walky", "reply", "<id>", "<text>"], caller: "An agent answers a message by its id; the WalkyTalky skill names it.", pinned: true, kinds: ALL },
  { id: "walky-inbox", argv: ["walky", "inbox"], caller: "An agent reads its unread messages, which a hook may also point it to.", pinned: true, kinds: ALL },
  { id: "walky-status", argv: ["walky", "status", "<id>"], caller: "An agent reads a message's receipt or an ask's state; the WalkyTalky skill names it.", pinned: true, kinds: ALL },
  { id: "walky-cancel", argv: ["walky", "cancel", "<id>"], caller: "An agent takes back a held message or an ask.", pinned: true, kinds: ALL },
  { id: "walky-off", argv: ["walky", "off"], caller: "An agent or its operator turns this session's WalkyTalky off.", pinned: true, kinds: ALL },
  { id: "walky-on", argv: ["walky", "on"], caller: "An agent or its operator turns this session's WalkyTalky on again.", pinned: true, kinds: ALL },
  { id: "walky-ask", argv: ["walky", "ask", "<question>"], caller: "An agent sends one open question with options to its operator's Asks; the WalkyTalky skill names it.", pinned: true, kinds: ALL },
  { id: "walky-asks", argv: ["walky", "asks"], caller: "An agent lists the open asks its session sent.", pinned: true, kinds: ALL },

  // ── Tricks: an agent writes one and hands it to its person ────────────────────────────────────────
  { id: "trick-guide", argv: ["trick", "guide"], caller: "An agent that is asked for a trick reads how to write one (the skill and the `trick skill` brief name it).", pinned: true, kinds: ALL },
  { id: "trick-propose", argv: ["trick", "propose", "<folder>"], caller: "An agent hands a trick folder to its person as a card in Asks.", pinned: true, kinds: ALL },
  { id: "trick-view", argv: ["trick", "view", "<trick>", "<verb>"], caller: "An agent draws one screen in an agent view of a trick, from its own pane.", pinned: true, kinds: ALL },
  { id: "trick-skill", argv: ["trick", "skill", "[<id>]"], caller: "An agent reads how to write a trick, or what a trick that is on asks of it.", pinned: true, kinds: ALL },
  { id: "trick-init", argv: ["trick", "init", "<id>"], caller: "An agent (or a trick author) makes a new trick folder; in an agent's pane it is a draft.", pinned: true, kinds: ALL },
  { id: "trick-check", argv: ["trick", "check", "<folder>"], caller: "An agent or a trick author checks a trick folder before proposing it.", pinned: true, kinds: ALL },
  { id: "trick-dev", argv: ["trick", "dev", "<folder>"], caller: "An agent or a trick author runs a trick once with fixture facts.", pinned: true, kinds: ALL },

  // ── Asks, read side ───────────────────────────────────────────────────────────────────────────────
  { id: "asks-state", argv: ["asks", "state"], caller: "An agent reads the crew state (here, quiet or away) to decide whether to ask; the setting form is the person's.", pinned: true, kinds: ALL },

  // ── The API and MCP: programs and MCP clients ─────────────────────────────────────────────────────
  { id: "api", argv: ["api", "<operation>"], caller: "A program or an agent reads sessions, screens, chat and events over HTTP with a client token.", pinned: true, kinds: ALL },
  { id: "mcp", argv: ["mcp"], caller: "An MCP client (Claude Code, Codex, opencode, Gemini CLI) starts it as a stdio server; `--print-config` prints the client's block.", pinned: true, kinds: ALL },

  // ── Briefs and checks an agent reads ──────────────────────────────────────────────────────────────
  { id: "skill", argv: ["skill"], caller: "An agent reads the brief on Collie, printed out of the binary.", pinned: true, kinds: ALL },
  { id: "skill-flag", argv: ["--skill"], caller: "An agent that types the flag spelling of `skill`; it rewrites to `skill`.", pinned: true, kinds: ["success"] },
  { id: "theme-check", argv: ["theme", "check", "<file>"], caller: "A theme author, or an agent that writes a theme, proves the file with the app's parser (theme repositories run it in CI).", pinned: true, kinds: ALL },
  { id: "theme-skill", argv: ["theme", "skill"], caller: "An agent that is asked for a theme reads the brief first; `cli/skill.md` names it.", pinned: true, kinds: ALL },
  { id: "sessions", argv: ["sessions"], caller: "An agent or a script lists the agent sessions of the whole crew.", pinned: true, kinds: ALL },
  { id: "version", argv: ["version"], caller: "The Herdr plugin action `version`, install scripts and agents print the running version.", pinned: true, kinds: ["success"], reason: "no usage error: the verb takes no argument, and a help request is the table's generic usage." },
  { id: "version-flag", argv: ["--version"], caller: "A script that types the flag spelling of `version`; it rewrites to `version`.", pinned: true, kinds: ["success"] },
  { id: "url", argv: ["url"], caller: "The Herdr plugin action `url`, the install guides and scripts print the bridge URL.", pinned: true, kinds: ["usage", "help", "success"] },

  // ── The verbs the Herdr plugin calls (herdr-plugin.toml, through scripts/collie-ctl.sh) ───────────
  { id: "build", argv: ["build"], caller: "The Herdr plugin build hook (`bash scripts/collie-ctl.sh build`, line 32 of herdr-plugin.toml) on install and update; not in the spec's list, found in the plugin file.", pinned: false, kinds: [], reason: "it typechecks both sides, compiles the binary and builds the PWA: no fake seam, and a run replaces `bin/collie` and `web/dist`." },
  { id: "start", argv: ["start"], caller: "The Herdr plugin action `start` (`bash scripts/collie-ctl.sh start`).", pinned: true, kinds: ALL },
  { id: "stop", argv: ["stop"], caller: "The Herdr plugin action `stop`.", pinned: true, kinds: ["help", "success"], reason: "no usage error and no refusal: a stop that finds nothing running still says it stopped." },
  { id: "restart", argv: ["restart"], caller: "The Herdr plugin action `restart`.", pinned: true, kinds: ALL },
  { id: "status", argv: ["status"], caller: "The Herdr plugin action `status`; agents and scripts read `status --json`.", pinned: true, kinds: ["help", "success"], reason: "no usage error and no refusal: status reports a stopped bridge as a banner, exit 0." },
  { id: "update", argv: ["update"], caller: "The Herdr plugin action `update`.", pinned: true, kinds: ALL },
  { id: "update-major", argv: ["update", "--major"], caller: "The Herdr plugin action `update-major`, the consent to cross one major version.", pinned: true, kinds: ALL },
  { id: "uninstall", argv: ["uninstall"], caller: "The Herdr plugin action `uninstall`.", pinned: true, kinds: ["help", "success"], reason: "no usage error and no refusal on systemd: an uninstall of what is not there still succeeds." },
  { id: "push-keys", argv: ["push-keys"], caller: "The Herdr plugin action `push-keys`.", pinned: true, kinds: ALL },
  { id: "push-test", argv: ["push-test"], caller: "The Herdr plugin action `push-test`.", pinned: true, kinds: ["usage", "help"], reason: "success sends a real Web Push to every subscribed device; no seam exists without changing product code. The refusal (push not set up) is pinned." },

  // ── The console: a person's screen, and what an agent gets instead (M116 spec 03) ────────────────────
  { id: "console", argv: ["console"], caller: "An agent or a script that types `collie console` gets one sentence that names what to type instead, and exit 4; only a person on a terminal gets the screen.", pinned: true, kinds: ["usage", "help"], reason: "no success path without a terminal: the screen is a person's, drawn in cli/ui/console.test.tsx. The usage golden holds the refusal with no terminal (also with --plain) and the usage error of a stray word." },
];
