import { commandsFor, suggestCommands } from "./agent-commands";

describe("commandsFor", () => {
  it("returns the Claude catalog for 'claude'", () => {
    const cmds = commandsFor("claude");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/compact")).toBe(true);
  });

  it("returns the Codex catalog for 'codex'", () => {
    const cmds = commandsFor("codex");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/new")).toBe(true); // Codex-only command
    expect(cmds.some((c) => c.command === "/branch")).toBe(false); // in Claude's and omp's, not here
  });

  it("returns the Pi catalog for 'pi'", () => {
    const cmds = commandsFor("pi");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/tree")).toBe(true); // Pi-specific command
    expect(cmds.some((c) => c.command === "/branch")).toBe(false); // in Claude's and omp's, not here
  });

  it("returns the opencode catalog for 'opencode'", () => {
    const cmds = commandsFor("opencode");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/unshare")).toBe(true); // opencode-specific command
    expect(cmds.some((c) => c.command === "/branch")).toBe(false); // in Claude's and omp's, not here
  });

  it("offers only the verified Kiro V3 built-ins and confirms disruptive commands", () => {
    const commands = commandsFor("kiro");
    expect(commands.map((c) => c.command)).toEqual(["/help", "/model", "/agent", "/compact", "/clear", "/quit"]);
    expect(commands.filter((c) => c.dangerous).map((c) => c.command)).toEqual(["/clear", "/quit"]);
    // The pickers the adapter does not lift are not surfaced first.
    expect(commands.filter((c) => c.common).map((c) => c.command)).toEqual(["/compact"]);
    expect(commandsFor("kiro-cli")).toEqual([]);
  });

  it("returns the Grok catalog for 'grok'", () => {
    const cmds = commandsFor("grok");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/always-approve")).toBe(true);
    expect(cmds.some((c) => c.command === "/tree")).toBe(false);
    // One tap from a phone would skip every tool-permission prompt (xAI: `/always-approve`
    // bypasses those prompts; deny rules and hooks still apply). Two-tap like /quit / /new.
    expect(cmds.find((c) => c.command === "/always-approve")?.dangerous).toBe(true);
  });

  it("asks first on the rows that change a harness configuration, like /logout", () => {
    const dangerous = (agent: string, command: string): boolean | undefined => commandsFor(agent).find((c) => c.command === command)?.dangerous;
    expect(dangerous("agy", "/plugin")).toBe(true);
    expect(dangerous("grok", "/statusline")).toBe(true);
    expect(dangerous("muse", "/manage-settings")).toBe(true);
    expect(dangerous("claude", "/logout")).toBe(true);
  });

  it("returns the Muse catalog for 'muse'", () => {
    const cmds = commandsFor("muse");
    // Muse 1.4.7 completes /mod to /model only; its configuration doc's /models does not exist.
    expect(cmds.some((c) => c.command === "/model")).toBe(true);
    expect(cmds.some((c) => c.command === "/models")).toBe(false);
    // Both start a fresh session; Muse's docs differ only in whether the scrollback is wiped.
    expect(cmds.find((c) => c.command === "/new")?.dangerous).toBe(true);
    expect(cmds.find((c) => c.command === "/clear")?.dangerous).toBe(true);
  });

  it("returns the omp catalog for 'omp'", () => {
    const cmds = commandsFor("omp");
    expect(cmds.length).toBeGreaterThan(0);
    expect(cmds.some((c) => c.command === "/plan-review")).toBe(true); // omp-specific command
    // The corpus vouches for a command in three ways and the catalog reads all three, so a palette
    // row is not the only thing that gets in: /shake and /compact are named by omp's own tip line,
    // /switch appears in omp--v18-6-slash-model-list--w120.txt and opens omp--v18-4-switch.txt,
    // and /model was typed to produce omp--menu-model.txt. What stays out is anything the corpus is
    // silent on — /init is Claude's and appears in no omp capture, so it must not be typed at omp.
    expect(cmds.some((c) => c.command === "/shake")).toBe(true); // omp's tip line names it
    expect(cmds.find((c) => c.command === "/switch")).toMatchObject({ common: true, takesArg: false, dangerous: false });
    expect(cmds.find((c) => c.command === "/model")).toMatchObject({ common: false, takesArg: false, dangerous: false });
    expect(cmds.some((c) => c.command === "/init")).toBe(false); // vouched for by nothing in the corpus
  });

  // omp is NOT pi: the two are different CLIs with different command sets, and `commandsFor`'s prefix
  // tolerance has to keep them apart in both directions or an omp user gets pi's palette.
  it("does not route omp to the Pi catalog, or pi to omp's", () => {
    expect(commandsFor("omp")).not.toBe(commandsFor("pi"));
    // `/tree` is in both now — a capture proved omp has its own — so the discriminator is a command
    // the omp corpus is silent on. `/hotkeys` is in pi's published catalog and in no omp capture.
    expect(commandsFor("omp").some((c) => c.command === "/hotkeys")).toBe(false); // Pi-specific
    expect(commandsFor("pi").some((c) => c.command === "/plan-review")).toBe(false); // omp-specific
  });

  // The palette captures this catalog was sourced from also list rows omp assembled from the
  // capturing user's own machine (`skill:…`). Those are not omp built-ins and must never ship.
  it("carries no entry sourced from the capturing user's machine", () => {
    for (const c of commandsFor("omp")) {
      expect(c.command.includes("skill:"), c.command).toBe(false);
    }
  });

  it("returns the agy catalog for 'agy' and 'antigravity'", () => {
    const agyCmds = commandsFor("agy");
    expect(agyCmds.length).toBeGreaterThan(0);
    expect(agyCmds.some((c) => c.command === "/grill-me")).toBe(true);
    expect(agyCmds.some((c) => c.command === "/learn")).toBe(true);
    expect(commandsFor("antigravity")).toEqual(agyCmds);
    expect(commandsFor("agy-cli")).toEqual(agyCmds);
  });

  it("returns the Muse catalog for 'muse', proven on Muse captures only", () => {
    const cmds = commandsFor("muse");
    expect(cmds.length).toBeGreaterThan(0);
    // Palette rows with Muse's own summaries (muse--slash-palette-1410.txt).
    for (const command of ["/bug", "/clear", "/compact", "/copy", "/deep-research", "/export"]) {
      expect(cmds.some((c) => c.command === command), command).toBe(true);
    }
    // Typed or probed: /usage ran, /model and /resume show arg hints, /effort and /hud opened
    // their pickers live, /loop is the placeholder tip, /permissions the approval hint row.
    expect(cmds.find((c) => c.command === "/model")).toMatchObject({ takesArg: true, argHint: "[<model-id>]" });
    expect(cmds.find((c) => c.command === "/resume")).toMatchObject({ takesArg: true, argHint: "[--last|<id-or-name>]" });
    expect(cmds.find((c) => c.command === "/loop")).toMatchObject({ takesArg: true });
    for (const command of ["/usage", "/effort", "/hud", "/permissions"]) {
      expect(cmds.some((c) => c.command === command), command).toBe(true);
    }
    // Built-in skill rows, shipped with the CLI rather than the capturing machine.
    for (const command of ["/plan", "/resume-claude", "/resume-codex"]) {
      expect(cmds.some((c) => c.command === command), command).toBe(true);
    }
    // Clearing the terminal wipes the session: two-tap like every other catalog's /clear.
    expect(cmds.find((c) => c.command === "/clear")?.dangerous).toBe(true);
    // Rows neither 453's docs/1.4.7 sourcing nor a screen capture vouches for stay out: never
    // invent commands the CLI is not proven to have. (453 documents /new, /fork, /rewind, /tasks
    // and /workflows from docs plus 1.4.7's own completion, so only the truly-unseen stay out.)
    for (const command of ["/init", "/quit", "/exit", "/logout", "/tree", "/skills"]) {
      expect(cmds.some((c) => c.command === command), command).toBe(false);
    }
  });

  it("is case-insensitive", () => {
    expect(commandsFor("CLAUDE")).toBe(commandsFor("claude"));
    expect(commandsFor("Codex")).toBe(commandsFor("codex"));
    expect(commandsFor("PI")).toBe(commandsFor("pi"));
    expect(commandsFor("OpenCode")).toBe(commandsFor("opencode"));
    expect(commandsFor("OMP")).toBe(commandsFor("omp"));
    expect(commandsFor("GROK")).toBe(commandsFor("grok"));
    expect(commandsFor("MUSE")).toBe(commandsFor("muse"));
  });

  it("trims surrounding whitespace", () => {
    expect(commandsFor("  claude  ")).toBe(commandsFor("claude"));
  });

  it("tolerates label variants via prefix (claude-code, codex-cli, opencode-dev)", () => {
    expect(commandsFor("claude-code")).toBe(commandsFor("claude"));
    expect(commandsFor("codex-cli")).toBe(commandsFor("codex"));
    expect(commandsFor("opencode-dev")).toBe(commandsFor("opencode"));
    expect(commandsFor("pi-go")).toBe(commandsFor("pi"));
    expect(commandsFor("omp-dev")).toBe(commandsFor("omp"));
    expect(commandsFor("grok-build")).toBe(commandsFor("grok"));
    expect(commandsFor("muse-code")).toBe(commandsFor("muse"));
  });

  it("returns [] for unknown / absent agents", () => {
    expect(commandsFor("gemini")).toEqual([]);
    expect(commandsFor("")).toEqual([]);
    expect(commandsFor(undefined)).toEqual([]);
    expect(commandsFor(null)).toEqual([]);
  });

  // The catalog is a plain object, so these agent strings index straight into Object.prototype. A
  // truthy lookup handed the inherited FUNCTION back as if it were a command array, and
  // command-palette.tsx calls .filter on what it gets — so a pane whose agent Herdr reported as
  // "constructor" took the whole palette down with a TypeError. Same hardening quick-replies.ts and
  // adapterFor() already carry.
  it("returns [] for an agent that spells an inherited Object.prototype member", () => {
    for (const agent of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
      const cmds = commandsFor(agent);
      expect(Array.isArray(cmds)).toBe(true);
      expect(cmds).toEqual([]);
      expect(() => cmds.filter((c) => c.common)).not.toThrow();
    }
  });

  it.each(["claude", "codex", "pi", "opencode", "omp", "grok", "muse"])(
    "exposes for '%s' a 'common' subset that is a proper, non-empty subset of all commands",
    (agent) => {
      const all = commandsFor(agent);
      const common = all.filter((c) => c.common);
      expect(common.length).toBeGreaterThan(0);
      expect(common.length).toBeLessThan(all.length);
      // Every common command is part of the full catalog.
      expect(common.every((c) => all.includes(c))).toBe(true);
    },
  );

  it.each(["claude", "codex", "pi", "opencode", "omp", "grok", "muse"])(
    "'%s' entries are well-formed (slash-prefixed, unique, arg hints only when takesArg)",
    (agent) => {
      const all = commandsFor(agent);
      const seen = new Set<string>();
      for (const c of all) {
        // Codex names a skill with its `$` mention sigil; every other row is a slash command.
        expect(c.command.startsWith("/") || (agent === "codex" && c.command.startsWith("$"))).toBe(true);
        expect(seen.has(c.command)).toBe(false); // no duplicate commands within a catalog
        seen.add(c.command);
        expect(c.description.length).toBeGreaterThan(0);
        if (c.takesArg) expect(c.argHint.length).toBeGreaterThan(0);
        else expect(c.argHint).toBe("");
      }
    },
  );
});

describe("built-in skills in the shipped catalogs", () => {
  // Each row was seen in the agent's own completion on 2026-10-15; the per-agent picks are pinned so
  // a regeneration that drops one is a red test rather than a quiet gap.
  const names = (agent: string) => commandsFor(agent).map((c) => c.command);

  it("lists Codex's five system skills as `$` mentions", () => {
    expect(names("codex").filter((c) => c.startsWith("$"))).toEqual([
      "$imagegen",
      "$openai-docs",
      "$review-agent",
      "$skill-creator",
      "$skill-installer",
    ]);
  });

  it("lists opencode's one built-in skill, which its `/` menu does not show", () => {
    expect(names("opencode")).toContain("/customize-opencode");
  });

  it("lists Grok's bundled skills a person can invoke, and none it hides", () => {
    const grok = names("grok");
    for (const skill of ["/build-with-ai", "/create-skill", "/pr-babysit", "/resume-claude", "/statusline"]) {
      expect(grok).toContain(skill);
    }
    for (const hidden of ["/docx", "/pdf", "/pptx"]) expect(grok).not.toContain(hidden);
  });

  it("lists only the built-in skills agy's default agent puts in its `/` menu", () => {
    const agy = names("agy");
    for (const skill of ["/agy-customizations", "/antigravity-guide", "/plugin"]) expect(agy).toContain(skill);
    for (const off of ["/automation", "/generative_ui", "/run-workflow"]) expect(agy).not.toContain(off);
  });

  it("lists Muse's ten user-invocable bundled skills, and none it hides", () => {
    const muse = names("muse");
    const ten = [
      "/create-plugin",
      "/create-skill",
      "/doctor",
      "/grill",
      "/import",
      "/manage-settings",
      "/migrate",
      "/plan",
      "/resume-claude",
      "/resume-codex",
    ];
    expect(ten).toHaveLength(10);
    for (const skill of ten) expect(muse).toContain(skill);
    for (const hidden of ["/taste", "/git", "/read-session"]) expect(muse).not.toContain(hidden);
  });
});

// The operator's own rows (commands.toml → /api/config). The shipped catalogs cannot carry a
// plugin- or user-registered command, and a list half-chosen by you and half-guessed for you is
// worse than either — so a pane your rows address shows your rows and nothing else.
describe("commandsFor with the operator's own rows", () => {
  const forkIn = {
    agent: "omp",
    command: "/fork-in-herdr",
    description: "Fork into a new herdr tab",
    takesArg: false,
    argHint: "",
  };

  it("replaces the catalog on the panes it addresses", () => {
    const omp = commandsFor("omp", [forkIn]);
    expect(omp.map((c) => c.command)).toEqual(["/fork-in-herdr"]);
    // The shipped rows are gone, not merged: this surface is the operator's shortcuts now.
    expect(omp.some((c) => c.command === "/compact")).toBe(false);
  });

  it("leaves a pane none of your rows address exactly as shipped", () => {
    // Scoping rows to omp says nothing about your claude panes, so they are not part of the choice.
    expect(commandsFor("claude", [forkIn])).toEqual(commandsFor("claude"));
    expect(commandsFor("claude", [forkIn]).some((c) => c.command === "/fork-in-herdr")).toBe(false);
  });

  it("matches the scope through the same variant tolerance as the catalog lookup", () => {
    expect(commandsFor(" OMP ", [forkIn]).some((c) => c.command === "/fork-in-herdr")).toBe(true);
  });

  it("surfaces extras on the first screen, never as a two-tap confirm", () => {
    const row = commandsFor("omp", [forkIn]).find((c) => c.command === "/fork-in-herdr");
    expect(row?.common).toBe(true);
    expect(row?.dangerous).toBe(false);
    expect(row?.description).toBe("Fork into a new herdr tab");
  });

  it("gives an agent with no catalog a palette when an unscoped extra applies", () => {
    const unscoped = { command: "/deploy", description: "Ship it", takesArg: false, argHint: "" };
    expect(commandsFor("gemini")).toEqual([]);
    expect(commandsFor("gemini", [unscoped]).map((c) => c.command)).toEqual(["/deploy"]);
    // Including a pane with no detected agent at all, where the button would otherwise never show.
    expect(commandsFor(null, [unscoped]).map((c) => c.command)).toEqual(["/deploy"]);
  });

  it("renders one button, not two, when a row names a shipped command", () => {
    const override = {
      agent: "omp",
      command: "/compact",
      description: "My own wording",
      takesArg: false,
      argHint: "",
    };
    const rows = commandsFor("omp", [override]);
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe("My own wording");
  });

  it("carries an arg-taking extra through with its hint", () => {
    const withArg = {
      agent: "omp",
      command: "/label",
      description: "Rename the pane",
      takesArg: true,
      argHint: "<name>",
    };
    const row = commandsFor("omp", [withArg]).find((c) => c.command === "/label");
    expect(row?.takesArg).toBe(true);
    expect(row?.argHint).toBe("<name>");
  });

  it("is unchanged by an empty extras list", () => {
    expect(commandsFor("omp", [])).toEqual(commandsFor("omp"));
  });

  it("keeps a shipped row's confirm when an extra renames it", () => {
    // The two-tap confirm belongs to the command, not to the text describing it. Re-wording a
    // session wipe must not be a way — least of all an unwitting one — to make it one tap.
    const shipped = commandsFor("omp").find((c) => c.command === "/new");
    expect(shipped?.dangerous).toBe(true);
    const override = {
      agent: "omp",
      command: "/new",
      description: "Fresh start",
      takesArg: false,
      argHint: "",
    };
    const row = commandsFor("omp", [override]).find((c) => c.command === "/new");
    expect(row?.description).toBe("Fresh start");
    expect(row?.dangerous).toBe(true);
  });

  it("confirms a row the operator marked, and treats inheriting as a floor", () => {
    // `confirm = true` buys the same two-tap a shipped dangerous command gets, on a command nothing
    // out here knows anything about.
    const mine = {
      agent: "omp",
      command: "/wipe-prod",
      description: "Wipe staging",
      takesArg: false,
      argHint: "",
      confirm: true,
    };
    expect(commandsFor("omp", [mine])[0].dangerous).toBe(true);
    // …and `confirm = false` is not a way OUT of rule 3: the shipped classification is a floor.
    const renamed = { ...mine, command: "/new", description: "Fresh start", confirm: false };
    expect(commandsFor("omp", [renamed])[0].dangerous).toBe(true);
  });

  it("resolves a scoped and an unscoped row for one command to a single scoped button", () => {
    // "everywhere, except here" is the obvious use of a scope. Two rows with one /name would also
    // collide on the palette's React key.
    const extras = [
      { command: "/deploy", description: "Everywhere", takesArg: false, argHint: "" },
      { agent: "omp", command: "/deploy", description: "On omp", takesArg: false, argHint: "" },
    ];
    const omp = commandsFor("omp", extras).filter((c) => c.command === "/deploy");
    expect(omp.map((c) => c.description)).toEqual(["On omp"]);
    // Declaration order must not decide it.
    const flipped = commandsFor("omp", [extras[1], extras[0]]).filter((c) => c.command === "/deploy");
    expect(flipped.map((c) => c.description)).toEqual(["On omp"]);
    // Every other pane still gets the global row.
    expect(
      commandsFor("claude", extras).filter((c) => c.command === "/deploy").map((c) => c.description),
    ).toEqual(["Everywhere"]);
  });

  it("reaches an agent variant the same way its catalog does", () => {
    const mine = { agent: "claude", command: "/mine", description: "Mine", takesArg: false, argHint: "" };
    // The scope resolves the variant, and having done so it owns that pane's palette.
    expect(commandsFor("claude-code", [mine]).map((c) => c.command)).toEqual(["/mine"]);
    // Same for the Muse family: `muse` reaches a `muse-code` pane's palette.
    const museMine = { agent: "muse", command: "/mine", description: "Mine", takesArg: false, argHint: "" };
    expect(commandsFor("muse-code", [museMine]).map((c) => c.command)).toEqual(["/mine"]);
  });

  it("does not let the catalog's prefix tolerance widen a narrow scope", () => {
    // "claude-local:" folds onto CLAUDE for the CATALOG lookup, but the operator typed a name for
    // one pane. Reading it as the whole family is the same failure as treating ":/cmd" as global.
    const local = { agent: "claude-local", command: "/deploy", description: "Local", takesArg: false, argHint: "" };
    expect(commandsFor("claude", [local]).some((c) => c.command === "/deploy")).toBe(false);
    expect(commandsFor("claude-code", [local]).some((c) => c.command === "/deploy")).toBe(false);
    expect(commandsFor("claude-local", [local]).some((c) => c.command === "/deploy")).toBe(true);
    // Same for every other family with a bare-prefix rule.
    const omp = { agent: "omp-experimental", command: "/deploy", description: "X", takesArg: false, argHint: "" };
    expect(commandsFor("omp", [omp]).some((c) => c.command === "/deploy")).toBe(false);
    const muse = { agent: "muse-experimental", command: "/deploy", description: "X", takesArg: false, argHint: "" };
    expect(commandsFor("muse", [muse]).some((c) => c.command === "/deploy")).toBe(false);
    expect(commandsFor("muse-code", [muse]).some((c) => c.command === "/deploy")).toBe(false);
    expect(commandsFor("muse-experimental", [muse]).some((c) => c.command === "/deploy")).toBe(true);
  });

  it("prefers the exact scope over the family one, whichever was declared first", () => {
    const family = { agent: "claude", command: "/deploy", description: "Family", takesArg: false, argHint: "" };
    const exact = { agent: "claude-code", command: "/deploy", description: "Exact", takesArg: false, argHint: "" };
    const pick = (extras: typeof family[]) =>
      commandsFor("claude-code", extras).filter((c) => c.command === "/deploy").map((c) => c.description);
    expect(pick([family, exact])).toEqual(["Exact"]);
    expect(pick([exact, family])).toEqual(["Exact"]);
    // …and the family row still reaches a variant pane when it is the only one aimed there.
    expect(pick([family])).toEqual(["Family"]);
    expect(
      commandsFor("claude", [family, exact]).filter((c) => c.command === "/deploy").map((c) => c.description),
    ).toEqual(["Family"]);
  });

  it("scopes to an agent Collie ships no catalog for", () => {
    const mine = { agent: "aider", command: "/mine", description: "Mine", takesArg: false, argHint: "" };
    expect(commandsFor("aider", [mine]).map((c) => c.command)).toEqual(["/mine"]);
    expect(commandsFor("omp", [mine]).some((c) => c.command === "/mine")).toBe(false);
  });
});

describe("commandsFor with the commands found on the pane's machine", () => {
  const toSpec = { command: "/to-spec", description: "Write the spec", argHint: "" };
  const deploy = { command: "/deploy", description: "Ship it", argHint: "[env]" };

  it("joins Claude's catalog as searchable staged rows, never on the first screen", () => {
    const all = commandsFor("claude", [], [toSpec, deploy]);
    expect(all.find((c) => c.command === "/to-spec")).toEqual({
      command: "/to-spec",
      description: "Write the spec",
      takesArg: true,
      argHint: "",
      common: false,
      dangerous: false,
    });
    expect(all.find((c) => c.command === "/deploy")).toEqual({
      command: "/deploy",
      description: "Ship it",
      takesArg: true,
      argHint: "[env]",
      common: false,
      dangerous: false,
    });
  });

  it("leaves shipped built-in rows untouched when a discovered file shares the name", () => {
    const local = { command: "/clear", description: "My own clear", argHint: "[force]" };
    const rows = commandsFor("claude", [], [local]).filter((c) => c.command === "/clear");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      command: "/clear",
      description: "Start a fresh conversation with empty context",
      takesArg: false,
      argHint: "",
      common: true,
      dangerous: true,
    });
  });

  it("is replaced when the operator's own rows address the pane (ADR 0018)", () => {
    const mine = { agent: "claude", command: "/to-spec", description: "My own to-spec", takesArg: false, argHint: "" };
    const rows = commandsFor("claude", [mine], [toSpec, deploy]);
    expect(rows.map((c) => c.command)).toEqual(["/to-spec"]);
    expect(rows[0]).toMatchObject({ description: "My own to-spec", common: true, takesArg: false });
  });

  it("joins the other agents with a loader too, as searchable staged rows", () => {
    const mention = { command: "$my-skill", description: "Mine", argHint: "" };
    const row = commandsFor("codex", [], [mention]).find((c) => c.command === "$my-skill");
    expect(row).toMatchObject({ description: "Mine", takesArg: true, common: false, dangerous: false });
    expect(commandsFor("antigravity", [], [toSpec]).some((c) => c.command === "/to-spec")).toBe(true);
  });

  it("adds what the bridge answered for any agent, and nothing when it answered an empty list", () => {
    expect(commandsFor("hermes", [], [toSpec]).some((c) => c.command === "/to-spec")).toBe(true);
    expect(commandsFor("hermes", [], [])).toEqual(commandsFor("hermes"));
  });

  it("leaves ADR 0018's replacement rule to the operator's rows on a non-Claude pane", () => {
    const mine = { agent: "codex", command: "/deploy", description: "Mine", takesArg: false, argHint: "" };
    expect(commandsFor("codex", [mine], [toSpec]).map((c) => c.command)).toEqual(["/deploy"]);
  });
});

describe("suggestCommands (#458)", () => {
  it("ranks command prefix matches ahead of command and description substring matches", () => {
    const all = [
      ...commandsFor("claude"),
      {
        command: "/to-compact-note",
        description: "Substring on command",
        takesArg: false,
        argHint: "",
        common: false,
        dangerous: false,
      },
    ];
    const hits = suggestCommands("/co", all).map((c) => c.command);
    expect(hits.slice(0, 6)).toEqual([
      "/compact",
      "/context",
      "/code-review",
      "/config",
      "/copy",
      "/cost",
    ]);
    expect(hits.indexOf("/to-compact-note")).toBeGreaterThan(hits.indexOf("/cost"));
    expect(hits.indexOf("/to-compact-note")).toBeLessThan(hits.indexOf("/export"));
    // `/compact` matches via description ("Summarize the conversation to free up context; optional focus").
    const descOnly = suggestCommands("/summarize", all).map((c) => c.command);
    expect(descOnly).toContain("/compact");
  });

  it("lists common commands first on a bare `/`, and `$` skills on a bare `$`", () => {
    const claude = suggestCommands("/", commandsFor("claude"));
    expect(claude[0]?.common).toBe(true);
    expect(claude.some((c) => !c.common)).toBe(true);

    const codexSkills = suggestCommands("$", commandsFor("codex")).map((c) => c.command);
    expect(codexSkills).toEqual([
      "$imagegen",
      "$openai-docs",
      "$review-agent",
      "$skill-creator",
      "$skill-installer",
    ]);

    // Claude has no `$` commands, so `$` returns nothing there.
    expect(suggestCommands("$100", commandsFor("claude"))).toEqual([]);
  });

  it("closes on empty input, non-sigil start, or any whitespace (including after a tap adds a trailing space)", () => {
    const all = commandsFor("claude");
    expect(suggestCommands("", all)).toEqual([]);
    expect(suggestCommands("hello", all)).toEqual([]);
    expect(suggestCommands(" /compact", all)).toEqual([]);
    expect(suggestCommands("/compact ", all)).toEqual([]);
    expect(suggestCommands("/compact focus", all)).toEqual([]);
  });
});

