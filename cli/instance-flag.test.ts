import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostFor } from "../bridge/host.ts";
import { capture, context } from "./fakes.ts";
import { parsePreflightReport } from "../bridge/update-action.ts";
import { loadContext, markFlagLane } from "./context.ts";
import { EXIT } from "./io.ts";
import { COMMANDS, run, scanInstanceFlag, type Command, type Subcommand } from "./program.ts";
import { bridgeCommand, serviceSpec, superviseArgs } from "./unit.ts";
import { applyArgv } from "./update.ts";
import { launchPlan } from "./update-run.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// ADR 0194: the early `--instance <full name>`, read by the real command table before any verb runs.

const scan = (argv: string[]) => scanInstanceFlag(argv, COMMANDS);
const untouched = (argv: string[]) => expect(scan(argv)).toEqual({ ok: true, rest: argv, value: undefined, passOn: false });
const NEEDS = "error: --instance needs a name. An instance is named collie, or collie- and a word, for example collie-work.";

/** The row an alias row stands for (`AliasRow.aliasOf`), or undefined for a row of its own. */
function aliasTarget(sub: Subcommand): Subcommand | undefined {
  if (!("aliasOf" in sub)) return undefined;
  const target = sub.aliasOf;
  return COMMANDS.flatMap((c) => c.subcommands ?? []).find((row) => row === target);
}

/** Every `<verb> <sub>` row of the table, with its own row behind an alias. */
const rows = (): { verb: string; sub: Subcommand; own: Subcommand }[] =>
  COMMANDS.flatMap((command: Command) =>
    (command.subcommands ?? []).map((sub) => ({ verb: command.name, sub, own: aliasTarget(sub) ?? sub })),
  );

describe("the early flag reads only its own words", () => {
  test("before the verb and after it; the rest stays in order", () => {
    expect(scan(["--instance", "collie-a", "status", "--json"])).toEqual({ ok: true, rest: ["status", "--json"], value: "collie-a", passOn: false });
    expect(scan(["status", "--instance", "collie-a", "--json"])).toEqual({ ok: true, rest: ["status", "--json"], value: "collie-a", passOn: false });
  });

  test("nothing after the first -- is read or removed", () => {
    untouched(["config", "show", "--", "--instance", "collie-a"]);
    expect(scan(["status", "--instance", "collie-a", "--", "--instance", "collie-b"])).toEqual({
      ok: true,
      rest: ["status", "--", "--instance", "collie-b"],
      value: "collie-a",
      passOn: false,
    });
  });

  test("the crew add row is exempt under every spelling the table gives it (crew add, pack add)", () => {
    const crewAdd = COMMANDS.find((c) => c.name === "crew")?.subcommands?.find((s) => s.name === "add");
    const spellings = rows().filter((row) => row.own === crewAdd).map((row) => `${row.verb} ${row.sub.name}`);
    expect(spellings).toEqual(["crew add", "pack add"]);
    for (const spelling of spellings) {
      const [verb = "", sub = ""] = spelling.split(" ");
      untouched([verb, sub, "nas", "--instance", "collie-hc"]);
      // Before the verb word the flag names THIS machine's instance, and the member's flag stays.
      expect(scan(["--instance", "collie-a", verb, sub, "nas", "--instance", "collie-hc"])).toEqual({
        ok: true,
        rest: [verb, sub, "nas", "--instance", "collie-hc"],
        value: "collie-a",
        passOn: false,
      });
    }
  });

  test("every row of the table carries one of the three marks, and the own and words rows are these", () => {
    const marks = new Set(["lane", "own", "words"]);
    const all = COMMANDS.flatMap((command: Command) =>
      [{ spelling: command.name, mark: String(command.instanceFlag) }].concat(
        (command.subcommands ?? []).map((sub) => ({ spelling: `${command.name} ${sub.name}`, mark: String(sub.instanceFlag) })),
      ),
    );
    expect(all.filter((row) => !marks.has(row.mark)).map((row) => row.spelling)).toEqual([]);
    expect(all.filter((row) => row.mark === "own").map((row) => row.spelling)).toEqual([
      "_exec-bridge",
      "_supervise",
      "doctor",
      "config init",
      "door",
      "api",
      "mcp",
      "crew add",
      "pack add",
    ]);
    expect(all.filter((row) => row.mark === "words").map((row) => row.spelling)).toEqual([
      "_apply-update",
      "_mux-probe",
      "_whistle-transcribe",
      "beacon",
      "beacon emit",
      "beacon hold",
      "beacon asks",
      "beacon statusline",
      "beacon codex-hook",
      "trick view",
      "walky send",
      "walky reply",
      "walky cancel",
      "walky ask",
      "hill",
      "_door-probe",
      // A crew push's lock verb: its instance is a stored word in its own arguments (round 6).
      "_install-lock",
    ]);
  });

  test("the row is found past the flags in front of its words", () => {
    // The flag between the verb and the sub-verb is the lane flag; the message keeps its words.
    expect(scan(["walky", "--instance", "collie-x", "send", "pane", "use --instance collie-y"])).toEqual({
      ok: true,
      rest: ["walky", "send", "pane", "use --instance collie-y"],
      value: "collie-x",
      passOn: false,
    });
    untouched(["walky", "send", "pane", "--instance", "collie-y"]);
    // The member's flag after `add` stays the member's, also with a lane flag in the gap.
    expect(scan(["crew", "--instance", "collie-a", "add", "host", "--instance", "collie-b"])).toEqual({
      ok: true,
      rest: ["crew", "add", "host", "--instance", "collie-b"],
      value: "collie-a",
      passOn: false,
    });
  });

  // Audit 9 of round 8: every command line 1.31.0 persisted, in its literal form, and what this build does.
  test("the command lines 1.31.0 wrote into harness settings and configs still read as they did", () => {
    // Hook commands (`hooks install`, every harness), the statusline and Codex's notify line: no instance in them.
    for (const argv of [["beacon", "emit"], ["beacon", "hold"], ["beacon", "asks"], ["beacon", "statusline"], ["beacon", "emit", "codex", '{"type":"agent-turn-complete"}']]) {
      untouched(argv);
    }
    // The unit's and the Windows task's short marker (cli/unit.ts, cli/task-scheduler.ts): the verbs' own words.
    untouched(["_exec-bridge", "--instance", "next"]);
    untouched(["_supervise", "--instance", "next", "COLLIE_PORT=8788"]);
    // The MCP config 1.31.0 printed (`collie mcp --print-config`): mcp reads it itself, and the short word is
    // refused with the full name (the one accepted break; the config is printed again with --instance collie-next).
    expect(scan(["mcp", "--instance", "next"])).toEqual({ ok: true, rest: ["mcp", "--instance", "next"], value: "next", passOn: true });
  });

  test("a words row is read only before the verb word", () => {
    const free = rows().filter((row) => row.sub.instanceFlag === "words" && row.verb !== "beacon").map((row) => `${row.verb} ${row.sub.name}`);
    expect(free).toEqual(["trick view", "walky send", "walky reply", "walky cancel", "walky ask"]);
    for (const spelling of free) {
      const [verb = "", sub = ""] = spelling.split(" ");
      untouched([verb, sub, "to", "use", "--instance", "collie-x", "here"]);
      expect(scan(["--instance", "collie-a", verb, sub, "--instance", "collie-x"])).toEqual({
        ok: true,
        rest: [verb, sub, "--instance", "collie-x"],
        value: "collie-a",
        passOn: false,
      });
    }
  });

  test("the flag twice is refused with both values, also against a verb that reads its own", () => {
    const twice = { ok: false as const, message: "error: --instance is given twice, collie-a and collie-b: give it once." };
    expect(scan(["--instance", "collie-a", "status", "--instance", "collie-b"])).toEqual(twice);
    expect(scan(["status", "--instance", "collie-a", "--instance=collie-b"])).toEqual(twice);
    expect(scan(["--instance", "collie-a", "--instance", "collie-b", "status"])).toEqual(twice);
    expect(scan(["--instance", "collie-a", "doctor", "--instance", "collie-b"])).toEqual(twice);
  });

  test("--instance=<value> is taken, as doctor, door, api and mcp take it", () => {
    expect(scan(["status", "--instance=collie-a"])).toEqual({ ok: true, rest: ["status"], value: "collie-a", passOn: false });
  });

  test("a missing value, an empty one and one that starts with - are refused as the empty one", () => {
    for (const argv of [["status", "--instance"], ["status", "--instance", "--json"], ["status", "--instance="], ["--instance", "-x", "status"], ["status", "--instance", ""]]) {
      expect(scan(argv)).toEqual({ ok: false, message: NEEDS });
    }
  });

  test("a verb that reads its own flag gets a leading one back after its words", () => {
    expect(scan(["--instance", "collie-a", "doctor", "--json"])).toEqual({ ok: true, rest: ["doctor", "--json"], value: "collie-a", passOn: true });
    expect(scan(["door", "status", "--instance", "collie-a"])).toEqual({ ok: true, rest: ["door", "status", "--instance", "collie-a"], value: "collie-a", passOn: true });
  });

  test("the internal verbs keep their short marker untouched: _exec-bridge, _supervise, _apply-update, the runner's re-exec", () => {
    const ctx = context({ COLLIE_PORT: "8788" }, { instance: "collie-v1" });
    const spec = serviceSpec(ctx);
    const bridge = bridgeCommand(spec).slice(1);
    expect(bridge).toEqual(["_exec-bridge", "--instance", "v1"]);
    const supervise = superviseArgs(spec);
    expect(supervise.slice(0, 3)).toEqual(["_supervise", "--instance", "v1"]);
    const apply = applyArgv({ to: "abc", from: null, version: "1.32.0", commit: "abc", kind: "checkout", handoff: 1 });
    const plan = launchPlan({ host: hostFor("linux"), binary: "/c/bin/collie", args: apply, unit: "collie-v1", stamp: "s", hasSystemdRun: true, hasSetsid: true, env: { COLLIE_INSTANCE: "v1" }, configDir: null });
    const reexec = plan.command.slice(plan.command.indexOf("/c/bin/collie") + 1);
    expect(reexec[0]).toBe("_apply-update");
    for (const argv of [bridge, supervise, apply, reexec]) untouched(argv);
    // The runner carries the instance in its environment, the short word.
    expect(plan.command).toContain("--setenv=COLLIE_INSTANCE=v1");
  });
});

describe("the early flag through run(): it selects THE FOLDER of the name every output shows", () => {
  const KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "COLLIE_INSTANCE", "HERDR_PLUGIN_CONFIG_DIR", "COLLIE_PORT", "COLLIE_STATE_DIR", "PATH"] as const;
  let saved: Record<string, string | undefined> = {};
  let home = "";
  const folder = (name: string, dotenv: string) => {
    const dir = join(home, ".config", "herdr", "plugins", "config", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), dotenv, { mode: 0o600 });
  };
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    home = mkdtempSync(join(tmpdir(), "collie-instance-flag-"));
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"), PATH: "" });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test("the flag's lane ends with its run: a second run in the same process, with no flag, is the plain run", async () => {
    folder("herdr.collie", "COLLIE_PORT=18970\n");
    folder("herdr.collie-next", "COLLIE_PORT=18971\nCOLLIE_INSTANCE=next\n");
    process.env.COLLIE_STATE_DIR = join(home, "scratch-state");
    process.env.COLLIE_PORT = "18979";
    const flagged = capture();
    expect(await run(["config", "show", "--instance", "collie-next"], flagged)).toBe(EXIT.OK);
    expect(flagged.stdout.join("\n")).toContain("18971");
    // The flag changed nothing but the lane, and put the lane back: the exported values stay.
    expect(process.env.COLLIE_INSTANCE).toBeUndefined();
    expect(process.env.COLLIE_STATE_DIR).toBe(join(home, "scratch-state"));
    expect(process.env.COLLIE_PORT).toBe("18979");
    delete process.env.COLLIE_PORT;
    const plain = capture();
    expect(await run(["config", "show"], plain)).toBe(EXIT.OK);
    expect(plain.stdout.join("\n")).toContain("18970");
    expect(plain.stdout.join("\n")).not.toContain("18971");
  });

  test("a phone update whose runner stops on the guard writes the fix sentence into the run's record", async () => {
    folder("herdr.collie-lab", "COLLIE_PORT=18977\nCOLLIE_INSTANCE=collie-lab\n");
    const envPath = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-lab", ".env");
    const stateDir = join(home, "lab-state");
    // The bridge hands the runner the corrected short word and its state folder (RUNNER_ENV_KEYS).
    process.env.COLLIE_INSTANCE = "lab";
    process.env.COLLIE_STATE_DIR = stateDir;
    // The precondition, so the update below can never run: the context does not load.
    expect(() => loadContext(() => {})).toThrow("COLLIE_INSTANCE takes the short word");
    const io = capture();
    expect(await run(["update", "--run-id", "run-7"], io)).toBe(EXIT.FAIL);
    const sentence = `COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${envPath}, write \`COLLIE_INSTANCE=lab\`, not \`collie-lab\`.`;
    expect(io.stderr.join("\n")).toContain(sentence);
    const record: unknown = JSON.parse(readFileSync(join(stateDir, "update.json"), "utf8"));
    expect(record).toMatchObject({ state: "idle", runId: "run-7", reason: sentence });
  });

  test("lab findings 8 and 9: with the slip in the file, the preflight is one red check with the sentence, and no verb moves anything", async () => {
    folder("herdr.collie-next", "COLLIE_PORT=18980\nCOLLIE_INSTANCE=collie-next\n");
    const envPath = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next", ".env");
    const sentence = `COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${envPath}, write \`COLLIE_INSTANCE=next\`, not \`collie-next\`.`;
    process.env.COLLIE_INSTANCE = "next";
    // The precondition, so none of the verbs below can run: the context does not load.
    expect(() => loadContext(() => {})).toThrow(sentence);
    const check = capture();
    expect(await run(["update", "--check", "--local", "--json"], check)).toBe(EXIT.FAIL);
    expect(parsePreflightReport(check.stdout.join("\n"))).toEqual({ schema: 1, verdict: "red", checks: [{ id: "config", verdict: "red", reason: sentence }] });
    const before = tree(home);
    for (const argv of [
      ["update", "--rollback"],
      ["update", "--to-tag", "v1.31.0"],
      ["restart"],
      ["update", "--rollback", "--instance", "collie-next"],
      ["update", "--to-tag", "v1.31.0", "--instance", "collie-next"],
      ["restart", "--instance", "collie-next"],
    ]) {
      const io = capture();
      expect([argv.join(" "), await run(argv, io)]).toEqual([argv.join(" "), EXIT.FAIL]);
      expect(io.stderr.join("\n")).toContain(`error: ${sentence}`);
    }
    expect(tree(home)).toEqual(before);
  });

  test("the post-condition: a context that resolves to another name than the flag asked for is refused, with both", () => {
    folder("herdr.collie-next", "COLLIE_PORT=18976\nCOLLIE_INSTANCE=next\n");
    process.env.COLLIE_INSTANCE = "next";
    markFlagLane("collie-other");
    try {
      expect(() => loadContext(() => {})).toThrow(
        `--instance collie-other reached the instance collie-next (config ${join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next")}). Nothing was run.`,
      );
      markFlagLane("collie-next");
      expect(loadContext(() => {}).instance).toBe("collie-next");
    } finally {
      markFlagLane(null);
    }
  });

  test("an exported COLLIE_STATE_DIR stays with the flag, and the folder's .env still wins where it sets it", async () => {
    folder("herdr.collie-next", "COLLIE_PORT=18972\nCOLLIE_INSTANCE=next\n");
    folder("herdr.collie-own", `COLLIE_PORT=18973\nCOLLIE_INSTANCE=own\nCOLLIE_STATE_DIR=${join(home, "own-state")}\n`);
    process.env.COLLIE_STATE_DIR = join(home, "scratch-state");
    const kept = capture();
    expect(await run(["config", "show", "--instance", "collie-next"], kept)).toBe(EXIT.OK);
    expect(kept.stdout.join("\n")).toContain(join(home, "scratch-state"));
    const file = capture();
    expect(await run(["config", "show", "--instance", "collie-own"], file)).toBe(EXIT.OK);
    expect(file.stdout.join("\n")).toContain(join(home, "own-state"));
  });

  test("an exported HERDR_PLUGIN_CONFIG_DIR for another folder is refused with both; the same folder is fine", async () => {
    folder("herdr.collie-next", "COLLIE_PORT=18974\nCOLLIE_INSTANCE=next\n");
    folder("herdr.collie-other", "COLLIE_PORT=18975\nCOLLIE_INSTANCE=other\n");
    const nextDir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next");
    const otherDir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-other");
    process.env.HERDR_PLUGIN_CONFIG_DIR = otherDir;
    const refused = capture();
    expect(await run(["config", "show", "--instance", "collie-next"], refused)).toBe(EXIT.USAGE);
    expect(refused.stderr).toEqual([
      `error: HERDR_PLUGIN_CONFIG_DIR=${otherDir} names another config folder than --instance collie-next (${nextDir}). Unset one of them.`,
    ]);
    process.env.HERDR_PLUGIN_CONFIG_DIR = `${nextDir}/`;
    const same = capture();
    expect(await run(["config", "show", "--instance", "collie-next"], same)).toBe(EXIT.OK);
    expect(same.stdout.join("\n")).toContain("18974");
  });

  test("a crew member made by `crew add --instance collie-hc` is reached by collie-hc, and collie is not here", async () => {
    folder("herdr.collie", "COLLIE_PORT=18963\nCOLLIE_INSTANCE=hc\n");
    const ok = capture();
    expect(await run(["config", "show", "--instance", "collie-hc"], ok)).toBe(EXIT.OK);
    expect(ok.stdout.join("\n")).toContain("18963");
    expect(process.env.COLLIE_INSTANCE).toBeUndefined();
    const first = capture();
    expect(await run(["--instance", "collie", "config", "show"], first)).toBe(EXIT.USAGE);
    expect(first.stderr).toEqual(['error: no instance "collie" here. Instances here: collie-hc.']);
  });

  test("two folders that are one instance are refused, naming both", async () => {
    folder("herdr.collie", "COLLIE_PORT=18964\nCOLLIE_INSTANCE=hc\n");
    folder("herdr.collie-hc", "COLLIE_PORT=18965\n");
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie-hc"], io)).toBe(EXIT.USAGE);
    expect(io.stderr.join("\n")).toContain("two config folders here are the instance collie-hc: ");
    expect(io.stderr.join("\n")).toContain("herdr.collie and ");
  });

  test("a doubled-name install 1.31.0 ran is reached by its doubled name", async () => {
    folder("herdr.collie-x", "COLLIE_PORT=18966\nCOLLIE_INSTANCE=collie-x\n");
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(home, ".config", "systemd", "user", "collie-collie-x.service"), "[Unit]\n");
    const io = capture();
    expect(await run(["config", "show", "--instance", "collie-collie-x"], io)).toBe(EXIT.OK);
    expect(io.stdout.join("\n")).toContain("18966");
    expect(process.env.COLLIE_INSTANCE).toBeUndefined();
  });

  const tree = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).toSorted();

  test("the value the flag set is never reported as the person's environment; an exported one still is", async () => {
    folder("herdr.collie-lab2", "COLLIE_PORT=18967\nCOLLIE_INSTANCE=collie-lab2\n");
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(home, ".config", "systemd", "user", "collie-collie-lab2.service"), "[Unit]\n");
    const flagged = capture();
    expect(await run(["config", "show", "--instance", "collie-collie-lab2"], flagged)).toBe(EXIT.OK);
    expect(flagged.stderr.filter((line) => line.includes("shadowed"))).toEqual([]);
    process.env.COLLIE_INSTANCE = "lab2";
    const exported = capture();
    expect(await run(["config", "show"], exported)).toBe(EXIT.OK);
    expect(exported.stderr).toContain("note: COLLIE_INSTANCE=lab2 from your environment is shadowed by .env (collie-lab2).");
  });

  test("a value in the .env file: with the flag or without, the stop names only the line to write, and leaves nothing behind", async () => {
    folder("herdr.collie-lab", "COLLIE_PORT=18968\nCOLLIE_INSTANCE=collie-lab\n");
    const envPath = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-lab", ".env");
    const before = tree(home);
    const flagged = capture();
    expect(await run(["config", "show", "--instance", "collie-lab"], flagged)).not.toBe(EXIT.OK);
    expect(flagged.stderr.join("\n")).toContain(
      `COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${envPath}, write \`COLLIE_INSTANCE=lab\`, not \`collie-lab\`.`,
    );
    expect(flagged.stderr.join("\n")).not.toContain("--instance collie-lab");
    expect(tree(home)).toEqual(before);
    // Without the flag the line is still the cause, so the sentence is the same.
    process.env.COLLIE_INSTANCE = "lab";
    const exported = capture();
    expect(await run(["config", "show"], exported)).not.toBe(EXIT.OK);
    expect(exported.stderr.join("\n")).toContain(
      `COLLIE_INSTANCE takes the short word, the part after \`collie-\`. In ${envPath}, write \`COLLIE_INSTANCE=lab\`, not \`collie-lab\`.`,
    );
    expect(exported.stderr.join("\n")).not.toContain("--instance collie-lab");
  });

  test("every stop of this change starts with error:, and the plain no-config stop hints at the short word", async () => {
    folder("herdr.collie-lab", "COLLIE_PORT=18978\nCOLLIE_INSTANCE=collie-lab\n");
    process.env.COLLIE_INSTANCE = "lab";
    const slip = capture();
    expect(await run(["config", "show"], slip)).toBe(EXIT.FAIL);
    expect(slip.stderr.at(-1)?.startsWith("error: COLLIE_INSTANCE takes the short word, the part after `collie-`.")).toBe(true);
    process.env.COLLIE_INSTANCE = "collie-zzz";
    const none = capture();
    expect(await run(["config", "show"], none)).toBe(EXIT.FAIL);
    const last = none.stderr.at(-1) ?? "";
    expect(last.startsWith('error: COLLIE_INSTANCE="collie-zzz" but no config at ')).toBe(true);
    expect(last.endsWith("Did you mean `COLLIE_INSTANCE=zzz`? The variable takes the part after `collie-`.")).toBe(true);
    process.env.COLLIE_INSTANCE = "zzz";
    const plain = capture();
    expect(await run(["config", "show"], plain)).toBe(EXIT.FAIL);
    expect(plain.stderr.join("\n")).not.toContain("Did you mean");
    delete process.env.COLLIE_INSTANCE;
    const flagged = capture();
    expect(await run(["config", "show", "--instance", "collie-nope"], flagged)).toBe(EXIT.USAGE);
    expect(flagged.stderr.every((line) => line.startsWith("error: "))).toBe(true);
  });

  test("a value in the environment only: both ways the stop offers really resolve", async () => {
    for (const dotenv of ["COLLIE_PORT=18969\nCOLLIE_INSTANCE=lab\n", "COLLIE_PORT=18969\n"]) {
      rmSync(join(home, ".config", "herdr", "plugins", "config", "herdr.collie-lab"), { recursive: true, force: true });
      folder("herdr.collie-lab", dotenv);
      process.env.COLLIE_INSTANCE = "collie-lab";
      const stopped = capture();
      expect(await run(["config", "show"], stopped)).not.toBe(EXIT.OK);
      expect(stopped.stderr.join("\n")).toContain(
        "COLLIE_INSTANCE takes the short word, the part after `collie-`. Set `COLLIE_INSTANCE=lab`, not `collie-lab`, or use `--instance collie-lab`.",
      );
      const flagged = capture();
      expect(await run(["config", "show", "--instance", "collie-lab"], flagged)).toBe(EXIT.OK);
      expect(flagged.stdout.join("\n")).toContain("18969");
      process.env.COLLIE_INSTANCE = "lab";
      const set = capture();
      expect(await run(["config", "show"], set)).toBe(EXIT.OK);
      expect(set.stdout.join("\n")).toContain("18969");
    }
  });
});
