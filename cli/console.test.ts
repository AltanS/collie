import { describe, expect, jest, test } from "bun:test";

import { type Census, gatherCensus } from "./census.ts";
import { CONSOLE_REFUSAL } from "./console-gate.ts";
import { CENSUS_REQUEST_MS, type ConsoleApp, type ConsoleDeps, cmdConsole, CONSOLE_USAGE, limitedFetch } from "./console.ts";
import {
  commandEntries,
  commandsLines,
  commandsModel,
  type ConsoleLine,
  doctorLines,
  doctorModel,
  fit,
  footerText,
  headerLines,
  overviewLines,
  overviewModel,
  type OverviewInput,
  pickList,
  pickerLines,
  remedyCommand,
  screenText,
  scrollTo,
  usageLines,
  wrap,
} from "./console-model.ts";
import { capture, context, fakeFiles } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { harness } from "./lifecycle.rig.ts";
import { statusFacts, statusView } from "./lifecycle.ts";
import { COMMANDS, run, verbUsage } from "./program.ts";
import type { DoctorView, Ui } from "./render.ts";
import { isolateTestProcess } from "./test-isolation.ts";
import { leadStore, member } from "../bridge/crew/fixtures.ts";
import { serializeTrustStore } from "../bridge/crew/trust-store.ts";
import { STATE } from "./fakes.ts";

// `collie console` (M116 spec 03): the verb's words and its refusals, and the three views built from the
// models `collie status` and `collie doctor` already build, with fake deps, service up and service down.
// The screen itself is drawn in `cli/ui/console.test.tsx`; the canary is `cli/console-canary.test.ts`.

isolateTestProcess();

const text = (lines: readonly ConsoleLine[]): string => lines.map((l) => l.text).join("\n");
const NOW = new Date(2026, 11, 3, 21, 40, 3).getTime();

// ── The verb ─────────────────────────────────────────────────────────────────

const TERMINAL: ConsoleDeps["facts"] = { stdinIsTty: true, stdoutIsTty: true, stderrIsTty: true, ci: false, plain: false, term: "xterm-256color" };
const APP: ConsoleApp = { pick: null, reader: () => ({ overview: () => Promise.reject(new Error("unused")), doctor: () => Promise.reject(new Error("unused")) }), commands: [] };

function verb(over: Partial<ConsoleDeps> & { pane?: ConsoleDeps["pane"] } = {}) {
  const io = capture();
  const shown: ConsoleApp[] = [];
  const asked: string[] = [];
  const ui: Ui = { doctor: () => Promise.resolve(), status: () => Promise.resolve(), crewMembers: () => Promise.resolve(), console: (app) => Promise.resolve(void shown.push(app)) };
  const deps: ConsoleDeps = {
    io,
    facts: TERMINAL,
    pane: () => {
      asked.push("pane");
      return Promise.resolve("unknown");
    },
    app: () => APP,
    ui: () => Promise.resolve(ui),
    ...over,
  };
  return { io, deps, shown, asked };
}

describe("the verb", () => {
  test("on a terminal, outside CI and an agent's pane, it draws the console and exits 0", async () => {
    const v = verb();
    expect(await cmdConsole(v.deps, [])).toBe(EXIT.OK);
    expect(v.shown).toEqual([APP]);
    expect(v.io.stdout).toEqual([]);
    expect(v.io.stderr).toEqual([]);
  });

  test("with no terminal it prints the one sentence and exits 4, without asking about the pane or loading the screen", async () => {
    const v = verb({ facts: { ...TERMINAL, stdoutIsTty: false }, ui: () => Promise.reject(new Error("the screen must not load")) });
    expect(await cmdConsole(v.deps, [])).toBe(EXIT.REFUSED);
    expect(v.io.stderr).toEqual([CONSOLE_REFUSAL["no-terminal"]]);
    expect(v.io.stdout).toEqual([]);
    expect(v.asked).toEqual([]);
  });

  test("in a pane an agent works in it refuses with exit 4", async () => {
    const v = verb({ pane: () => Promise.resolve("agent") });
    expect(await cmdConsole(v.deps, [])).toBe(EXIT.REFUSED);
    expect(v.io.stderr).toEqual([CONSOLE_REFUSAL["agent-pane"]]);
    expect(v.shown).toEqual([]);
  });

  test("a pane question that fails is not a proof of an agent: it opens (the loose rule)", async () => {
    const v = verb({ pane: () => Promise.reject(new Error("no bridge")) });
    expect(await cmdConsole(v.deps, [])).toBe(EXIT.OK);
    expect(v.shown).toHaveLength(1);
  });

  test("CI, --plain and TERM=dumb each refuse with their own sentence", async () => {
    for (const [facts, reason] of [
      [{ ...TERMINAL, ci: true }, "ci"],
      [{ ...TERMINAL, plain: true }, "plain"],
      [{ ...TERMINAL, term: "dumb" }, "dumb-terminal"],
    ] as const) {
      const v = verb({ facts });
      expect(await cmdConsole(v.deps, [])).toBe(EXIT.REFUSED);
      expect(v.io.stderr).toEqual([CONSOLE_REFUSAL[reason]]);
    }
  });

  test("a word after the verb is a usage error, exit 2, before any gate", async () => {
    const v = verb({ facts: { ...TERMINAL, stdoutIsTty: false } });
    expect(await cmdConsole(v.deps, ["status"])).toBe(EXIT.USAGE);
    expect(v.io.stderr[1]).toBe(CONSOLE_USAGE[0]);
  });

  test("through the table: no terminal is the refusal, and --help prints the usage", async () => {
    const refused = capture();
    expect(await run(["console"], refused)).toBe(EXIT.REFUSED);
    expect(refused.stderr).toEqual([CONSOLE_REFUSAL["no-terminal"]]);
    const help = capture();
    expect(await run(["console", "--help"], help)).toBe(EXIT.OK);
    expect(help.stdout).toEqual([...CONSOLE_USAGE]);
  });

  test("the usage and the help of a bare collie name the verb", async () => {
    const io = capture();
    await run([], io);
    expect(io.stderr.join("\n")).toContain("|console|");
    const help = capture();
    await run(["help"], help);
    expect(help.stdout.some((l) => l.startsWith("  console "))).toBe(true);
  });
});

// ── The instance picker ──────────────────────────────────────────────────────

describe("which instance it opens", () => {
  test("a list to pick from only with no name given and more than one instance here", () => {
    expect(pickList({ named: false, onDisk: ["collie", "collie-next"] })).toEqual(["collie", "collie-next"]);
    expect(pickList({ named: true, onDisk: ["collie", "collie-next"] })).toBeNull();
    expect(pickList({ named: false, onDisk: ["collie"] })).toBeNull();
    expect(pickList({ named: false, onDisk: [] })).toBeNull();
  });

  test("the picker marks the selected instance", () => {
    const lines = pickerLines(["collie", "collie-next"], 60, 1);
    expect(text(lines)).toContain("> collie-next");
    expect(text(lines)).toContain("  collie\n");
  });
});

// ── Overview ─────────────────────────────────────────────────────────────────

const UP_CENSUS: Census = {
  members: [
    { name: "workshop", role: "peer", link: "reachable", version: "1.25.0", mux: null, panes: null, host: null },
    { name: "nas", role: "peer", link: "unreachable", version: null, mux: null, panes: null, host: null },
  ],
  devices: { count: 2, names: ["Pixel", "iPad"] },
  sessions: { read: "ok", refusedWith: null, total: 5, byState: { working: 2, blocked: 1, idle: 1, done: 1, unknown: 0 }, withSessionId: 3 },
};

const DOWN_CENSUS: Census = {
  members: [],
  devices: { count: 0, names: [] },
  sessions: { read: "bridge-not-running", refusedWith: null, total: null, byState: null, withSessionId: null },
};

async function overviewOf(ready: boolean, census: Census, files: Record<string, string> = {}): Promise<OverviewInput> {
  const h = harness({ ready, answers: [["tailscale status --json", { stdout: '{"Self":{"DNSName":"host.example."},"CertDomains":["host.example"]}' }]], files });
  const facts = await statusFacts(h.deps);
  return { readAt: NOW, facts, status: await statusView(h.deps, {}, facts), census, error: null };
}

describe("the overview, from the models `collie status` builds", () => {
  test("service up: RUNNING, the version, the port, the addresses and the counts", async () => {
    const input = await overviewOf(true, UP_CENSUS, { [`${STATE}/crew-trust.json`]: serializeTrustStore(leadStore({ peers: [member({ memberId: "nas" })] })) });
    const model = overviewModel(input);
    expect(model.header).toMatchObject({ instance: "collie", state: "RUNNING", readAt: "21:40:03" });
    const out = text(overviewLines(model, 100, false));
    expect(out).toContain("state     running");
    expect(out).toContain("port      8787");
    expect(out).toContain("local     http://127.0.0.1:8787");
    expect(out).toContain("phone     https://host.example");
    expect(out).toContain("sessions  5 agent sessions: 2 working, 1 blocked, 1 idle, 1 done");
    expect(out).toContain("devices   2 paired");
    expect(out).toContain("crew      lead, 2 members, 1 reachable");
    // Counts only: no device label and no member name.
    for (const name of ["Pixel", "iPad", "workshop", "nas"]) expect(out).not.toContain(name);
    expect(out).not.toContain("collie start");
  });

  test("a census request that never answers ends within the limit, and the sessions row says the service gave no readable answer", async () => {
    // The fetch behind it never settles and ignores the abort: the limit alone has to end the wait.
    const never = () => new Promise<Response>(() => {});
    const deps = { ctx: context({}, { stateDir: STATE, port: 8788 }), files: fakeFiles({}), fetch: limitedFetch(never), now: () => NOW };
    jest.useFakeTimers();
    let census: Census;
    try {
      const pending = gatherCensus(deps, { running: true, crew: "solo" });
      let settled = false;
      void pending.then(() => (settled = true));
      jest.advanceTimersByTime(CENSUS_REQUEST_MS - 1);
      await Promise.resolve();
      expect(settled).toBe(false);
      jest.advanceTimersByTime(1);
      census = await pending;
    } finally {
      jest.useRealTimers();
    }
    expect(census.sessions.read).toBe("unreadable");
    const out = text(overviewLines(overviewModel(await overviewOf(true, census)), 100, false));
    expect(out).toContain("sessions  the service gave no readable answer");
  });

  test("service down: STOPPED, what the disk says, and `collie start` named, not run", async () => {
    const model = overviewModel(await overviewOf(false, DOWN_CENSUS));
    expect(model.header.state).toBe("STOPPED");
    expect(model.next).toContain("collie start");
    const out = text(overviewLines(model, 100, false));
    expect(out).toContain("stopped, start it with: collie start");
    expect(out).toContain("sessions  not read, the service is stopped");
    expect(out).toContain("devices   0 paired");
    expect(out).toContain("crew      none, this install is solo");
    expect(out).toContain("    collie start");
  });

  test("a bridge that runs behind the files is the update that waits, with the restart command", () => {
    const status = { running: true, headline: "", rows: [{ label: "bridge", value: "runs v1.31.0, the files are v1.32.0. Restart it: collie restart" }] };
    const facts = { running: true, version: "1.32.0", instance: "collie-next", port: 8788, crew: "solo" as const, pairedDevices: 1 };
    const out = text(overviewLines(overviewModel({ readAt: NOW, facts, status, census: null, error: null }), 100, false));
    expect(out).toMatch(/ waiting +runs v1\.31\.0, the files are v1\.32\.0\. Restart it: collie restart/u);
  });

  test("a read that failed says why and names collie doctor", () => {
    const model = overviewModel({ readAt: NOW, facts: null, status: null, census: null, error: "no instance \"collie-x\" here" });
    expect(model.header.state).toBeNull();
    expect(text(overviewLines(model, 80, false))).toContain('The read failed: no instance "collie-x" here');
    expect(model.next).toEqual(["collie doctor"]);
  });

  test("before the first read the header says READING and names no instance", () => {
    expect(overviewModel(null).header).toEqual({ instance: null, state: "READING", version: null, readAt: null });
  });

  test("a path under the home folder reads ~", () => {
    const facts = { running: false, version: "1.32.0", instance: "collie", port: 8787, crew: "solo" as const, pairedDevices: 0 };
    const status = { running: false, headline: "", rows: [{ label: "service", value: "unsupervised (/home/pat/.config/herdr/x.pid)" }] };
    const out = text(overviewLines(overviewModel({ readAt: NOW, facts, status, census: null, error: null, home: "/home/pat" }), 100, false));
    expect(out).toMatch(/ service +unsupervised \(~\/\.config\/herdr\/x\.pid\)/u);
  });
});

// ── Doctor ───────────────────────────────────────────────────────────────────

const DOCTOR: DoctorView = {
  heading: "collie doctor — 9.9.9 · mode solo",
  local: [
    { check: "web-dist", status: "ok", detail: "14 entries", remedy: null },
    { check: "front-door", status: "warn", detail: "nothing published", remedy: "Publish it: run `collie serve`." },
    { check: "service", status: "error", detail: "not running", remedy: "Start it with `collie start`, then check `collie logs`." },
    { check: "restart-pending", status: "skipped", detail: "no version recorded", remedy: "Nothing to do until the next update." },
  ],
  crewTitle: "crew:",
  crew: [],
  crewNote: ["crew: none — this collie is not in a crew."],
};

describe("the doctor view, from the table `collie doctor` hands its terminal view", () => {
  test("problems first, each with its remedy sentence and the exact command", () => {
    const model = doctorModel({ phase: "done", view: DOCTOR, error: null });
    expect(model.items.map((i) => i.check)).toEqual(["service", "front-door", "restart-pending", "web-dist"]);
    expect(model.summary).toBe("1 errors, 1 warnings, 1 skipped, 1 ok");
    const out = text(doctorLines(model, 100));
    expect(out).toContain("error service");
    expect(out).toContain("> Start it with `collie start`, then check `collie logs`.");
    expect(out).toContain("type: collie start");
    expect(out).toContain("type: collie serve");
    expect(out).toContain("crew: none — this collie is not in a crew.");
    expect(out).toContain("Nothing here runs a fix.");
  });

  test("while it runs the view says so, and keeps the last findings", () => {
    const model = doctorModel({ phase: "running", view: DOCTOR, error: null });
    expect(model.summary).toBe("The doctor runs. It reads only; the keys keep working.");
    expect(model.items).toHaveLength(4);
  });

  test("a doctor that failed says why", () => {
    expect(text(doctorLines(doctorModel({ phase: "failed", view: null, error: "config.toml: bad line 3" }), 80))).toContain("config.toml: bad line 3");
  });

  test("the command a remedy names", () => {
    expect(remedyCommand("Run `collie restart`.")).toBe("collie restart");
    expect(remedyCommand("Use `herdr` or `collie start`")).toBe("collie start");
    expect(remedyCommand("Install `python3`.")).toBe("python3");
    expect(remedyCommand('Fix: run: icacls "C:\\x" /reset')).toBe('icacls "C:\\x" /reset');
    expect(remedyCommand("Nothing to do.")).toBeNull();
    expect(remedyCommand(null)).toBeNull();
  });
});

// ── Commands ─────────────────────────────────────────────────────────────────

describe("the commands view, from the command table", () => {
  const groups = commandsModel(COMMANDS, verbUsage);
  const entries = commandEntries(groups);

  test("every public verb and sub-verb is there with its exact spelling and summary; internal ones are not", () => {
    for (const c of COMMANDS) {
      const found = entries.find((e) => e.spelling === `collie ${c.name}`);
      if (c.internal === true) {
        expect(found).toBeUndefined();
        continue;
      }
      expect(found?.summary).toBe(c.summary);
      for (const s of c.subcommands ?? []) expect(entries.some((e) => e.spelling === `collie ${c.name} ${s.name}`)).toBe(true);
    }
    expect(entries.some((e) => e.spelling === "collie console")).toBe(true);
    expect(entries.some((e) => e.spelling.startsWith("collie pack"))).toBe(false);
  });

  test("the verbs with no sub-verb come first, then one group per verb with sub-verbs", () => {
    expect(groups[0]?.title).toBe("Verbs");
    expect(groups.map((g) => g.title)).toContain("collie crew");
    expect(groups.find((g) => g.title === "collie crew")?.entries[0]?.spelling).toBe("collie crew");
  });

  test("a verb's usage is what `collie <verb> --help` prints", async () => {
    for (const words of [["console"], ["status"], ["api"], ["crew", "invite"], ["door"]]) {
      const io = capture();
      await run([...words, "--help"], io);
      expect(entries.find((e) => e.spelling === `collie ${words.join(" ")}`)?.usage).toEqual(io.stdout);
    }
  });

  test("the selected row is marked, and Enter's usage view names Esc", () => {
    const lines = commandsLines(groups, 100, 2);
    const marked = lines.filter((l) => l.text.startsWith("> "));
    expect(marked).toHaveLength(1);
    expect(marked[0]?.item).toBe(2);
    const usage = text(usageLines(entries[0]!, 80));
    expect(usage).toContain("Esc goes back");
  });
});

// ── Layout ───────────────────────────────────────────────────────────────────

describe("the layout at any width", () => {
  test("wrap never makes a line wider than asked, and keeps every word", () => {
    const sentence = "a findings detail with averyveryveryverylongwordthatdoesnotfit and more words after it";
    for (const width of [10, 20, 40]) {
      const lines = wrap(sentence, width, 2);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(width);
      expect(lines.join(" ").replaceAll(/\s+/gu, "")).toBe(sentence.replaceAll(/\s+/gu, ""));
    }
  });

  test("fit cuts with a mark", () => {
    expect(fit("abcdef", 4)).toBe("abc…");
    expect(fit("abc", 4)).toBe("abc");
  });

  test("the header and the footer fit 40 columns, and every view's lines fit 40 and 60", async () => {
    const header = headerLines({ instance: "collie-workstation-long-name", state: "STOPPED", version: "1.32.0", readAt: "21:40:03" }, "doctor", 40);
    for (const l of header) expect(l.text.length).toBeLessThanOrEqual(40);
    for (const width of [40, 60]) {
      expect(footerText(width, false).length).toBeLessThanOrEqual(width);
      expect(footerText(width, true).length).toBeLessThanOrEqual(width);
      const all = [
        ...overviewLines(overviewModel(await overviewOf(false, DOWN_CENSUS)), width, true),
        ...doctorLines(doctorModel({ phase: "done", view: DOCTOR, error: null }), width),
        ...commandsLines(commandsModel(COMMANDS, verbUsage), width, 0),
        ...usageLines(commandEntries(commandsModel(COMMANDS, verbUsage))[0]!, width),
      ];
      for (const l of all) expect(l.text.length).toBeLessThanOrEqual(width);
    }
  });

  test("the viewport follows the selection and stays in range", () => {
    const lines: ConsoleLine[] = Array.from({ length: 30 }, (_, i) => ({ text: String(i), tone: "plain", item: i }));
    expect(scrollTo(lines, 10, 0, 15)).toBe(6);
    expect(scrollTo(lines, 10, 20, 2)).toBe(1);
    expect(scrollTo(lines, 10, 99, null)).toBe(20);
    expect(scrollTo(lines, 10, -5, null)).toBe(0);
  });
});

describe("the doctor's own fixes stay readable", () => {
  test("a mode and a PATH line are not masked; a long value after an upper-case name is", () => {
    expect(screenText("set COLLIE_SERVE_MODE=http")).toBe("set COLLIE_SERVE_MODE=http");
    expect(screenText('export PATH="$HOME/.local/bin:$PATH"')).toBe('export PATH="$HOME/.local/bin:$PATH"');
    expect(screenText("COLLIE_VAPID_PRIVATE=abcdefghijklmnopqrstuvwxyz")).not.toContain("abcdefghijkl");
  });
});
