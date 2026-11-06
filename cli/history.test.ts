import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { resolveJournalRoots } from "../bridge/config.ts";
import { hostFor } from "../bridge/host.ts";
import { adapterFor, AGENT_ALIASES, buildJournalRegistry, DISCOVERS_OWN_SESSIONS } from "../bridge/journal/registry.ts";
import { toPaneWire, type AgentView } from "../bridge/types.ts";
import { context, fakeExec, fakeFiles, HOME, type Scripted, type SeededFiles } from "./fakes.ts";
import type { Finding } from "./finding.ts";
import {
  HERDR_MIN_WINDOWS,
  historyFindings,
  JOURNAL_AGENT_NAMES,
  JOURNAL_AGENTS,
  paneVerdicts,
  parseIntegrationStatus,
  parseSnapshotPanes,
  readJournalRoots,
  silentPanes,
  type SnapshotPane,
  type SnapshotRead,
} from "./history.ts";

// `collie doctor`'s history section (issue #137) — the chain that decides whether a pane's
// "Show entire history" link is drawn at all, and which today hides it with no explanation.
//
// Nothing here reaches a Herdr, a bridge or a real home directory: the two system seams are the
// shared fakes (`cli/fakes.ts`), and the snapshot is a string this suite hands over. The parsers are
// pure and are tested as such — they are what a change to Herdr's output would break first.

const CLAUDE_ROOT = `${HOME}/.claude/projects`;

/** A `herdr integration status` carrying one line of each state this build classifies. */
const MIXED_STATUS = [
  "pi: outdated (v6 < v8) (/home/pat/.pi/agent/extensions/herdr-agent-state.ts)",
  "claude: installed (/home/pat/.claude/hooks/herdr-agent-state.sh)",
  "codex: not installed (/home/pat/.codex/herdr-agent-state.sh)",
  "omp: not installed (/home/pat/.omp/agent/extensions/herdr-omp-agent-state.ts)",
  "cursor: not installed (/home/pat/.cursor/herdr-agent-state.sh)",
].join("\n");

describe("parseIntegrationStatus", () => {
  test("classifies the three states Herdr prints, and keeps the rest of the line verbatim", () => {
    const lines = parseIntegrationStatus(MIXED_STATUS);
    expect(lines.map((l) => [l.agent, l.state])).toEqual([
      ["pi", "outdated"],
      ["claude", "installed"],
      ["codex", "missing"],
      ["omp", "missing"],
      ["cursor", "missing"],
    ]);
    expect(lines[0]?.note).toBe("outdated (v6 < v8) (/home/pat/.pi/agent/extensions/herdr-agent-state.ts)");
  });

  test("an agent Collie has no journal for is parsed, not dropped — the caller decides who to report", () => {
    expect(parseIntegrationStatus(MIXED_STATUS).map((l) => l.agent)).toContain("cursor");
    expect(JOURNAL_AGENT_NAMES).not.toContain("cursor");
  });

  test("an alias is reported on although it owns no adapter: omp reads through pi's", () => {
    expect(JOURNAL_AGENTS).not.toContain("omp");
    expect(JOURNAL_AGENT_NAMES).toContain("omp");
  });

  test("a state word this build has never seen reads `unknown` rather than healthy", () => {
    expect(parseIntegrationStatus("claude: reinstalling")).toEqual([
      { agent: "claude", state: "unknown", note: "reinstalling" },
    ]);
  });

  test("empty output, blank lines and anything that is not `<agent>: <state>` yield nothing", () => {
    expect(parseIntegrationStatus("")).toEqual([]);
    expect(parseIntegrationStatus("\n\n   \n")).toEqual([]);
    expect(parseIntegrationStatus("Herdr integration report follows")).toEqual([]);
    expect(parseIntegrationStatus("no agents: none are installed")).toEqual([]);
  });
});

describe("parseSnapshotPanes", () => {
  const body = JSON.stringify({
    bridge: "connected",
    agents: [
      { paneId: "w1:p1", agent: "claude", kind: "agent", hasSession: true },
      { paneId: "w2:p5", agent: "claude", kind: "agent" },
      { paneId: "w2:p6", agent: "bash", kind: "shell" },
      { paneId: "w3:p1", agent: "omp", kind: "agent" },
    ],
  });

  test("keeps agent panes only, and reads an absent `hasSession` as false", () => {
    expect(parseSnapshotPanes(body)).toEqual([
      { paneId: "w1:p1", agent: "claude", hasSession: true },
      { paneId: "w2:p5", agent: "claude", hasSession: false },
      { paneId: "w3:p1", agent: "omp", hasSession: false },
    ]);
  });

  test("a body that is not JSON is `null`; one that is JSON without panes is an empty list", () => {
    expect(parseSnapshotPanes("<html>502</html>")).toBeNull();
    expect(parseSnapshotPanes("")).toEqual([]);
    expect(parseSnapshotPanes(JSON.stringify({ bridge: "disconnected" }))).toEqual([]);
  });

  test("a pane missing its id or its agent is dropped rather than reported under an empty name", () => {
    const partial = JSON.stringify({ agents: [{ kind: "agent", agent: "claude" }, { kind: "agent", paneId: "w1:p1" }] });
    expect(parseSnapshotPanes(partial)).toEqual([]);
  });
});

describe("the per-pane verdict", () => {
  const panes: SnapshotPane[] = [
    { paneId: "w1:p1", agent: "claude", hasSession: true },
    { paneId: "w2:p5", agent: "claude", hasSession: false },
    { paneId: "w3:p1", agent: "omp", hasSession: false },
    { paneId: "w3:p2", agent: "cursor", hasSession: false },
  ];

  test("a pane is journalled when THIS build has an adapter for its agent, never by its name alone", () => {
    expect(paneVerdicts(panes).map((v) => [v.pane.paneId, v.journalled])).toEqual([
      ["w1:p1", true],
      ["w2:p5", true],
      ["w3:p1", true],
      ["w3:p2", false],
    ]);
  });

  test("only a journalled pane with no session hides its link silently — the others are honest", () => {
    expect(silentPanes(paneVerdicts(panes)).map((v) => v.pane.paneId)).toEqual(["w2:p5", "w3:p1"]);
  });
});

describe("readJournalRoots", () => {
  test("resolves every harness's root from the given env and home, exactly as the bridge does", () => {
    const files = fakeFiles({ [`${CLAUDE_ROOT}/-home-pat-repo/9f3c.jsonl`]: "{}" });
    const readings = readJournalRoots({}, HOME, files);
    // One row per ROOT, grouped under the agent that owns it — so an agent with several homes
    // appears once per home and not once in total. pi has three by default (`~/.omp/agent/sessions`
    // is Oh My Pi's, `~/.pi/agent/sessions` is pi's own, `~/.gentle-shell/agent/sessions` is the pi
    // Gentle Shell bundles), and all three are that one agent's.
    expect([...new Set(readings.map((r) => r.agent))].toSorted()).toEqual([...JOURNAL_AGENTS].toSorted());
    const piRoots = readings.filter((r) => r.agent === "pi").map((r) => r.path);
    expect(piRoots).toEqual([
      join(HOME, ".omp", "agent", "sessions"),
      join(HOME, ".pi", "agent", "sessions"),
      join(HOME, ".gentle-shell", "agent", "sessions"),
    ]);
    const claude = readings.find((r) => r.agent === "claude");
    // The reader joins the root with the host separator; the fake fs folds either spelling.
    expect(claude?.path).toBe(join(HOME, ".claude", "projects"));
    expect(claude?.exists).toBe(true);
    expect(claude?.entries).toBe(1);
  });

  test("COLLIE_TRANSCRIPT_ROOT takes several roots, and each is probed on its own", () => {
    const files = fakeFiles({ "/srv/a/x.jsonl": "{}" });
    const readings = readJournalRoots({ COLLIE_TRANSCRIPT_ROOT: "/srv/a, /srv/b" }, HOME, files).filter(
      (r) => r.agent === "claude",
    );
    expect(readings.map((r) => [r.path, r.exists])).toEqual([
      ["/srv/a", true],
      ["/srv/b", false],
    ]);
  });
});

// ── The findings ─────────────────────────────────────────────────────────────

const HEALTHY_STATUS = JOURNAL_AGENTS.map((a) => `${a}: installed (/home/pat/.${a}/hook.sh)`).join("\n");

/** A snapshot body with the given panes, as `/api/snapshot` serialises them. */
const snapshotOf = (agents: { paneId: string; agent: string; hasSession?: boolean }[]): string =>
  JSON.stringify({ bridge: "connected", agents: agents.map((a) => ({ ...a, kind: "agent" })) });

/**
 * A snapshot body whose `hasSession` is decided the way `bridge/server.ts` decides it: through
 * `toPaneWire`, asking the shipped registry both whether the agent has a journal and whether its
 * adapter discovers sessions. Use it for an agent whose flag the bridge sets without a Herdr ref.
 */
function wireSnapshotOf(panes: { paneId: string; agent: string; agentSession?: AgentView["agentSession"] }[]): string {
  const registry = buildJournalRegistry(resolveJournalRoots({}, HOME));
  const hasJournal = (agent: string): boolean => adapterFor(registry, agent) !== undefined;
  const discoversSessions = (agent: string): boolean => adapterFor(registry, agent)?.discover !== undefined;
  const agents = panes.map(({ paneId, agent, agentSession }) => {
    const view: AgentView = {
      paneId, workspaceId: "w1", workspaceLabel: "repo", workspaceNumber: 1, tabId: "w1:t1",
      agent, status: "idle", cwd: "/home/pat/repo", focused: false, kind: "agent",
    };
    if (agentSession !== undefined) view.agentSession = agentSession;
    return toPaneWire(view, hasJournal, discoversSessions);
  });
  return JSON.stringify({ bridge: "connected", agents });
}

async function run(
  over: {
    status?: string;
    files?: SeededFiles;
    env?: Record<string, string | undefined>;
    absent?: string[];
    snapshot?: string | null;
    /** A read that is not a body: the bridge answered, and refused (issue #238). */
    refused?: number;
    member?: boolean;
    /** What `herdr --version` prints. */
    herdr?: string;
    platform?: string;
    noSessionRefs?: string;
    noSessionRefsRemedy?: string;
    sessionsFromHooks?: boolean;
  } = {},
): Promise<Map<string, Finding>> {
  const answers: Scripted["answers"] = [
    ["herdr --version", { stdout: over.herdr ?? "herdr 0.8.2\n" }],
    ["herdr integration status", { stdout: over.status ?? HEALTHY_STATUS }],
  ];
  const findings = await historyFindings({
    ctx: context(over.env ?? {}),
    exec: fakeExec({ answers, absent: over.absent }),
    files: fakeFiles(over.files ?? { [`${CLAUDE_ROOT}/-home-pat-repo/9f3c.jsonl`]: "{}" }),
    snapshot: async (): Promise<SnapshotRead> => {
      if (over.member === true) return { kind: "member" };
      if (over.refused !== undefined) return { kind: "refused", status: over.refused };
      if (over.snapshot === null) return { kind: "silent" };
      return { kind: "body", text: over.snapshot ?? snapshotOf([]) };
    },
    host: hostFor(over.platform ?? "linux"),
    noSessionRefs: over.noSessionRefs,
    noSessionRefsRemedy: over.noSessionRefsRemedy,
    sessionsFromHooks: over.sessionsFromHooks,
  });
  return new Map(findings.map((f) => [f.check, f]));
}

describe("the Herdr version on Windows", () => {
  test(`is checked against ${HERDR_MIN_WINDOWS}, the build verified on the Windows VM`, async () => {
    const old = (await run({ platform: "win32", herdr: "herdr 0.9.2\n" })).get("herdr-version");
    expect(old?.status).toBe("warn");
    expect(old?.detail).toContain(`older than ${HERDR_MIN_WINDOWS}`);
    expect(old?.remedy).toBe(`update Herdr to ${HERDR_MIN_WINDOWS} or newer`);
    for (const current of ["herdr 0.9.3\n", "herdr 0.10.0\n", "herdr 1.0.0\n"]) {
      expect((await run({ platform: "win32", herdr: current })).get("herdr-version")?.status).toBe("ok");
    }
  });

  test("Linux and macOS have no minimum, and a version nobody can read is not judged", async () => {
    for (const platform of ["linux", "darwin"]) {
      expect((await run({ platform, herdr: "herdr 0.5.0\n" })).get("herdr-version")?.status).toBe("ok");
    }
    expect((await run({ platform: "win32", herdr: "herdr dev-build\n" })).get("herdr-version")?.status).toBe("ok");
  });
});

describe("the history section", () => {
  test("a host with current hooks and a readable root passes every line", async () => {
    const byCheck = await run();
    expect(byCheck.get("herdr-version")?.detail).toBe("herdr 0.8.2");
    expect(byCheck.get("integration-claude")?.status).toBe("ok");
    expect(byCheck.get("hook-python3")?.status).toBe("ok");
    expect(byCheck.get("journal-roots")?.status).toBe("ok");
    expect([...byCheck.values()].some((f) => f.status === "error")).toBe(false);
  });

  test("every non-ok line names a remedy, and an ok line names none", async () => {
    for (const finding of (await run({ status: MIXED_STATUS, absent: ["python3", "herdr"] })).values()) {
      expect(finding.remedy === null).toBe(finding.status === "ok");
    }
  });

  test("a missing hook is only an ERROR when a pane of that agent is running without a session", async () => {
    // Nothing of codex's is hidden, so an absent codex hook is not a fault — an operator who learns
    // to ignore one yellow line ignores the next. An OUTDATED one is still ours, so it still warns.
    const quiet = await run({ status: MIXED_STATUS, snapshot: snapshotOf([]) });
    expect(quiet.get("integration-codex")?.status).toBe("ok");
    expect(quiet.get("integration-pi")?.status).toBe("warn");

    const loud = await run({
      status: MIXED_STATUS,
      snapshot: snapshotOf([{ paneId: "w2:p5", agent: "codex" }]),
    });
    expect(loud.get("integration-codex")?.status).toBe("error");
    expect(loud.get("integration-codex")?.remedy).toContain("herdr integration install codex");
    expect(loud.get("integration-codex")?.detail).toContain("w2:p5");
  });

  test("an installed hook with a pane that predates it says so, and asks for a restart — not an install", async () => {
    const byCheck = await run({ snapshot: snapshotOf([{ paneId: "w2:p5", agent: "claude" }]) });
    expect(byCheck.get("integration-claude")?.status).toBe("warn");
    expect(byCheck.get("integration-claude")?.remedy).toContain("restart claude in w2:p5");
  });

  test("agent-sessions names the panes whose History link is hidden, and passes when none is", async () => {
    const bad = await run({
      snapshot: snapshotOf([
        { paneId: "w1:p1", agent: "claude", hasSession: true },
        { paneId: "w2:p5", agent: "claude" },
        { paneId: "w3:p1", agent: "cursor" },
      ]),
    });
    expect(bad.get("agent-sessions")?.status).toBe("error");
    expect(bad.get("agent-sessions")?.detail).toContain("w2:p5 (claude)");
    // A pane whose agent has no journal adapter has no History to hide, so it is never named.
    expect(bad.get("agent-sessions")?.detail).not.toContain("w3:p1");

    const good = await run({ snapshot: snapshotOf([{ paneId: "w1:p1", agent: "claude", hasSession: true }]) });
    expect(good.get("agent-sessions")?.status).toBe("ok");
  });

  test("agent-sessions is skipped, not an error, where the multiplexer can report no session (M74)", async () => {
    const found = await run({ snapshot: snapshotOf([{ paneId: "t1", agent: "claude" }]), noSessionRefs: "herdr-core keeps no conversation id" });
    expect(found.get("agent-sessions")?.status).toBe("skipped");
    expect(found.get("agent-sessions")?.detail).toContain("herdr-core keeps no conversation id");
  });

  test("where a hook adds the session, the skip names the hook and a missing session names it too (M74 spec 04)", async () => {
    const skippedRow = await run({
      snapshot: snapshotOf([{ paneId: "t1", agent: "claude" }]),
      noSessionRefs: "the hooks are not installed",
      noSessionRefsRemedy: "`collie hooks install claude`",
    });
    expect(skippedRow.get("agent-sessions")?.status).toBe("skipped");
    expect(skippedRow.get("agent-sessions")?.remedy).toContain("collie hooks install claude");

    const missing = await run({ snapshot: snapshotOf([{ paneId: "t1", agent: "claude" }]), sessionsFromHooks: true });
    expect(missing.get("agent-sessions")?.status).toBe("error");
    expect(missing.get("agent-sessions")?.remedy).toContain("collie hooks install claude");
    expect(missing.get("agent-sessions")?.remedy).not.toContain("herdr integration install");

    const present = await run({ snapshot: snapshotOf([{ paneId: "t1", agent: "claude", hasSession: true }]), sessionsFromHooks: true });
    expect(present.get("agent-sessions")?.status).toBe("ok");
  });

  test("where a hook adds the session, a Codex pane with none is pointed at the native hooks and --no-daemon, never at Herdr", async () => {
    const found = await run({ snapshot: snapshotOf([{ paneId: "t1kh", agent: "codex" }]), sessionsFromHooks: true });
    const row = found.get("agent-sessions");
    // Still not a fault: Codex names its session only at its first prompt.
    expect(row?.status).toBe("ok");
    expect(row?.detail).toContain("t1kh (codex)");
    expect(row?.detail).toContain("collie hooks install codex --native");
    expect(row?.detail).toContain("codex --no-daemon");
    expect(row?.detail).not.toContain("herdr integration install");
    // Under the Herdr TUI the note still names Herdr's own integration.
    const herdr = await run({ snapshot: snapshotOf([{ paneId: "w2:p5", agent: "codex" }]) });
    expect(herdr.get("agent-sessions")?.detail).toContain("herdr integration install codex");
  });

  // An omp pane reads through pi's adapter, so the bridge hides its History and Chat when it names no
  // session, and `collie doctor` has to say so and name omp's own hook.
  test("an omp pane with no session is named, and its own hook is the remedy", async () => {
    const byCheck = await run({
      status: MIXED_STATUS,
      snapshot: snapshotOf([{ paneId: "w3:p1", agent: "omp" }]),
    });
    expect(byCheck.get("agent-sessions")?.status).toBe("error");
    expect(byCheck.get("agent-sessions")?.detail).toContain("w3:p1 (omp)");
    expect(byCheck.get("integration-omp")?.status).toBe("error");
    expect(byCheck.get("integration-omp")?.remedy).toContain("herdr integration install omp");
    expect(byCheck.get("integration-omp")?.detail).toContain("w3:p1");
  });

  // Issue #294: Codex reports its session only after its first prompt, so a fresh Codex pane under a
  // current hook has none and nothing is broken. Both lines name it and explain, neither blames the hook.
  test("a Codex pane with no session yet is explained, never counted as a fault on its own", async () => {
    const byCheck = await run({ snapshot: snapshotOf([{ paneId: "w4:p2", agent: "codex" }]) });
    const sessions = byCheck.get("agent-sessions");
    expect(sessions?.status).toBe("ok");
    expect(sessions?.detail).toContain("w4:p2 (codex)");
    expect(sessions?.detail).toContain("only after its first prompt");
    expect(sessions?.detail).toContain("`/hooks` in codex");
    const hook = byCheck.get("integration-codex");
    expect(hook?.status).toBe("ok");
    expect(hook?.detail).toContain("w4:p2");
    expect(hook?.detail).toContain("only after its first prompt");
  });

  test("a Codex pane waiting for its first prompt does not hide a real fault beside it", async () => {
    const byCheck = await run({
      snapshot: snapshotOf([
        { paneId: "w2:p5", agent: "claude" },
        { paneId: "w4:p2", agent: "codex" },
      ]),
    });
    const sessions = byCheck.get("agent-sessions");
    expect(sessions?.status).toBe("error");
    expect(sessions?.detail).toContain("1 report NO session: w2:p5 (claude)");
    expect(sessions?.detail).toContain("1 report no session YET: w4:p2 (codex)");
  });

  test("a bridge that does not answer is `skipped`, never a pass — and takes nothing else down", async () => {
    const byCheck = await run({ snapshot: null });
    expect(byCheck.get("agent-sessions")?.status).toBe("skipped");
    expect(byCheck.get("integration-claude")?.status).toBe("ok");
  });

  // Issue #238: `tailscale serve` in front plus COLLIE_TRUSTED_USER, and the bridge fails closed on a
  // read carrying no identity. It is up and serving the PWA, so "then `collie start` if it is down"
  // sent the operator after a machine that was already running.
  test("a bridge that REFUSES the read says so, and does not read as a bridge that is down", async () => {
    const byCheck = await run({ refused: 403 });
    const finding = byCheck.get("agent-sessions");
    expect(finding?.status).toBe("skipped");
    expect(finding?.detail).toContain("refused");
    expect(finding?.detail).toContain("403");
    expect(finding?.detail).toContain("up and serving");
    expect(finding?.remedy).toContain("COLLIE_TRUSTED_USER");
    expect(finding?.remedy).not.toContain("collie start");
  });

  test("a crew member's read is not made, and the line says the lead shows its sessions", async () => {
    const finding = (await run({ member: true })).get("agent-sessions");
    expect(finding?.status).toBe("skipped");
    expect(finding?.detail).toBe("not read here; this machine is a crew member, and its lead shows its sessions, so no pane can be checked here");
    expect(finding?.remedy).not.toContain("collie start");
  });

  test("`herdr integration status` that says nothing leaves every agent skipped, never ok", async () => {
    const byCheck = await run({ status: "" });
    for (const agent of JOURNAL_AGENT_NAMES) {
      // The exception proves the rule: an adapter that discovers its own sessions needs no hook, so
      // its ok does not come from Herdr's answer and Herdr's silence cannot take it away.
      const canonical = Object.entries(AGENT_ALIASES).find(([alias]) => alias === agent)?.[1] ?? agent;
      if (DISCOVERS_OWN_SESSIONS.includes(canonical)) {
        expect(byCheck.get(`integration-${agent}`)?.status).toBe("ok");
      } else {
        expect(byCheck.get(`integration-${agent}`)?.status).toBe("skipped");
      }
    }
  });

  test("a Kiro pane with no Herdr session ref still offers History, so doctor advises no hook", async () => {
    // Given: Herdr lists no Kiro hook and reports no session for the Kiro pane, as the bridge sends it.
    const findings = await run({ status: "", snapshot: wireSnapshotOf([{ paneId: "w1:p1", agent: "kiro" }]) });
    // When: doctor reads the integration and the pane.
    const integration = findings.get("integration-kiro");
    // Then: Kiro gets the discovering adapters' ok line, and nothing asks for a Kiro hook.
    expect(integration?.status).toBe("ok");
    expect(integration?.detail).toBe("no hook — the adapter finds the session log itself");
    expect(findings.get("agent-sessions")?.status).toBe("ok");
    for (const finding of findings.values()) expect(finding.remedy ?? "").not.toContain("install kiro");
  });

  test("a Kiro pane beside a hook-backed pane with no session is not counted as a fault", async () => {
    // Given: a Kiro pane and a Claude pane, neither with a Herdr session ref.
    const snapshot = wireSnapshotOf([{ paneId: "w1:p1", agent: "kiro" }, { paneId: "w2:p1", agent: "claude" }]);
    // When: doctor reads the panes.
    const sessions = (await run({ snapshot })).get("agent-sessions");
    // Then: only the Claude pane is named, because only its History link is hidden.
    expect(sessions?.status).toBe("error");
    expect(sessions?.detail).toContain("1 report NO session: w2:p1");
    expect(sessions?.detail).not.toContain("w1:p1");
  });

  test("no python3 is an error: the hook needs it and exits silently without it", async () => {
    const byCheck = await run({ absent: ["python3"] });
    expect(byCheck.get("hook-python3")?.status).toBe("error");
  });

  test("COLLIE_TRANSCRIPT off is reported for what it is — no journal is read at all", async () => {
    const byCheck = await run({ env: { COLLIE_TRANSCRIPT: "0" } });
    expect(byCheck.get("journal-roots")?.status).toBe("warn");
    expect(byCheck.get("journal-roots")?.detail).toContain("COLLIE_TRANSCRIPT is off");
  });

  test("no journal root on disk warns, and a present-but-unlistable one says which", async () => {
    const none = await run({ files: {} });
    expect(none.get("journal-roots")?.status).toBe("warn");
    // pi has three default roots; every other harness has one.
    expect(none.get("journal-roots")?.detail).toContain("none of the 14 journal roots is there");

    // `list` answers `[]` for a directory this user cannot read AND for an empty one; the finding
    // says both, because the seam cannot tell them apart and a doctor may not guess.
    const blind = await run({ files: { [CLAUDE_ROOT]: "" } });
    expect(blind.get("journal-roots")?.status).toBe("warn");
    expect(blind.get("journal-roots")?.detail).toContain("empty, or not readable by you");
  });

  test("the roots line always says whose home they came from — the bridge resolves its own", async () => {
    expect((await run()).get("journal-roots")?.detail).toContain("the BRIDGE resolves them from ITS OWN user's home");
  });
});
