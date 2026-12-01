import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { instanceAmbient, listInstances, loadContext } from "./context.ts";
import { chooseDoctorInstance } from "./doctor-instance.ts";
import { capture, posixKey } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { COMMANDS, run } from "./program.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// A scratch HOME and no Herdr for every test here (round 9 point 2, cli/test-isolation.ts).
isolateTestProcess();

// This machine has no plain folder: a lookup of another name says the first instance was not looked up.
const NOT_LOOKED_UP = "The first instance, collie, is not in this list: no folder at a fixed place holds its .env, and only --instance collie asks Herdr for its folder.";

// M71 spec 04: `collie doctor --instance <name>`. The lane comes from the flag, wins over a
// different COLLIE_INSTANCE, and nothing exported for another lane leaks in. Doctor alone takes it.

const HOME = "/home/pat";
const ROOT = `${HOME}/.config/herdr/plugins/config`;

/** A fake config root: the dirs `readdir` lists, and the `.env` files that exist (with their text). */
function fakeFs(dirs: readonly string[], envs: readonly string[], texts: Readonly<Record<string, string>> = {}) {
  const files = new Set(envs);
  // `listInstances` joins with the machine's separator, so a lookup folds to the POSIX spelling first.
  return {
    fileExists: (p: string) => files.has(posixKey(p)),
    listDir: (p: string): string[] => (posixKey(p) === ROOT ? [...dirs] : []),
    readFile: (p: string): string | null => (files.has(posixKey(p)) ? (texts[posixKey(p)] ?? "") : null),
  };
}

describe("listInstances", () => {
  test("lists each herdr.collie-<name> with a .env, and `collie` first", () => {
    const fs = fakeFs(
      ["herdr.collie", "herdr.collie-zellij", "herdr.collie-next", "herdr.collie-tmux", "herdr.pouch"],
      [
        `${ROOT}/herdr.collie/.env`,
        `${ROOT}/herdr.collie-next/.env`,
        `${ROOT}/herdr.collie-tmux/.env`,
        `${ROOT}/herdr.collie-zellij/.env`,
      ],
    );
    expect(listInstances(HOME, fs)).toEqual(["collie", "collie-next", "collie-tmux", "collie-zellij"]);
  });

  test("skips a dir with no .env and a name that is not an instance shape", () => {
    const fs = fakeFs(
      ["herdr.collie-empty", "herdr.collie-Bad", "herdr.collie-next"],
      [`${ROOT}/herdr.collie-Bad/.env`, `${ROOT}/herdr.collie-next/.env`],
    );
    expect(listInstances(HOME, fs)).toEqual(["collie-next"]);
  });

  test("the order is a plain comparison of the folder names, the same in every locale", () => {
    const dirs = ["herdr.collie-a1", "herdr.collie-a-b", "herdr.collie-ab", "herdr.collie-a"];
    const fs = fakeFs(dirs, dirs.map((dir) => `${ROOT}/${dir}/.env`));
    expect(listInstances(HOME, fs)).toEqual(["collie-a", "collie-a-b", "collie-a1", "collie-ab"]);
  });

  test("the legacy ~/.config/collie/.env counts as `collie`", () => {
    const fs = fakeFs([], [`${HOME}/.config/collie/.env`]);
    expect(listInstances(HOME, fs)).toEqual(["collie"]);
  });

  test("a folder is named by the instance its .env makes it, by the 1.31.0 rule (ADR 0194)", () => {
    // A member made by `crew add --instance collie-hc`: the plain folder with COLLIE_INSTANCE=hc.
    const member = fakeFs(["herdr.collie"], [`${ROOT}/herdr.collie/.env`], { [`${ROOT}/herdr.collie/.env`]: "COLLIE_PORT=9000\nCOLLIE_INSTANCE=hc\n" });
    expect(listInstances(HOME, member)).toEqual(["collie-hc"]);
    // A named folder whose line 1.31.0 read under a doubled name, and ran (its unit exists).
    const env = `${ROOT}/herdr.collie-x/.env`;
    const ran = fakeFs(["herdr.collie-x"], [env, `${HOME}/.config/systemd/user/collie-collie-x.service`], { [env]: "COLLIE_INSTANCE=collie-x\n" });
    expect(listInstances(HOME, ran)).toEqual(["collie-collie-x"]);
    // The same, never run: the guard's case, listed by the name the person meant.
    const fresh = fakeFs(["herdr.collie-x"], [env], { [env]: "COLLIE_INSTANCE=collie-x\n" });
    expect(listInstances(HOME, fresh)).toEqual(["collie-x"]);
  });

  test("no config at all is no instances", () => {
    const fs = fakeFs([], []);
    expect(listInstances(HOME, fs)).toEqual([]);
  });
});

describe("instanceAmbient", () => {
  const leaky = {
    COLLIE_INSTANCE: "other",
    HERDR_PLUGIN_CONFIG_DIR: "/elsewhere",
    COLLIE_STATE_DIR: "/elsewhere/state",
    COLLIE_PORT: "9999",
    HOME,
  };

  test("a lane replaces COLLIE_INSTANCE and drops the three values that would leak", () => {
    expect(instanceAmbient(leaky, "next")).toEqual({ COLLIE_INSTANCE: "next", HOME });
  });

  test("the plain lane removes COLLIE_INSTANCE instead of setting it", () => {
    expect(instanceAmbient(leaky, null)).toEqual({ HOME });
  });

  test("the input env is left alone", () => {
    instanceAmbient(leaky, "next");
    expect(leaky.COLLIE_INSTANCE).toBe("other");
  });
});

const L = "collie, collie-next, collie-tmux, collie-zellij";

describe("chooseDoctorInstance", () => {
  const known = () => ["collie", "collie-next", "collie-tmux", "collie-zellij"];

  test("reads --instance <name> and --instance=<name>, and passes the other args through", () => {
    expect(chooseDoctorInstance(["--json", "--instance", "collie-next"], known)).toEqual({
      ok: true,
      instance: "collie-next",
      rest: ["--json"],
    });
    expect(chooseDoctorInstance(["--instance=collie-tmux", "--json"], known)).toEqual({
      ok: true,
      instance: "collie-tmux",
      rest: ["--json"],
    });
  });

  test("no flag leaves the lane to the environment", () => {
    expect(chooseDoctorInstance(["--json"], known)).toEqual({ ok: true, instance: undefined, rest: ["--json"] });
  });

  test("`collie` where no first instance exists is refused with the list, like any unknown name", () => {
    expect(chooseDoctorInstance(["--instance", "collie"], () => ["collie-hc"])).toEqual({
      ok: false,
      message: 'error: no instance "collie" here. Instances here: collie-hc.',
    });
    expect(chooseDoctorInstance(["--instance", "collie"], () => ["collie", "collie-hc"])).toEqual({ ok: true, instance: "collie", rest: [] });
  });

  test("`default` names collie-default too, when that instance is here", () => {
    expect(chooseDoctorInstance(["--instance", "default"], () => ["collie", "collie-default"])).toEqual({
      ok: false,
      message:
        'error: no instance "default" here. The first instance is named collie: use --instance collie. An instance named collie-default is here too: use --instance collie-default for it. Instances here: collie, collie-default.',
      fullName: "collie-default",
    });
  });

  test("an unknown name is refused with the list", () => {
    expect(chooseDoctorInstance(["--instance", "collie-nxt"], known)).toEqual({
      ok: false,
      message: 'error: no instance "collie-nxt" here. Instances here: collie, collie-next, collie-tmux, collie-zellij.',
    });
    expect(chooseDoctorInstance(["--instance", "nxt"], known)).toEqual({
      ok: false,
      message: 'error: no instance "nxt" here. An instance is named collie, or collie- and a word, for example collie-nxt. Instances here: collie, collie-next, collie-tmux, collie-zellij.',
    });
  });

  test("a short word is refused, and the refusal names the full name when that instance is here", () => {
    expect(chooseDoctorInstance(["--instance", "next"], known)).toEqual({
      ok: false,
      message: 'error: no instance "next" here. Its name is collie-next: use --instance collie-next. Instances here: collie, collie-next, collie-tmux, collie-zellij.',
      fullName: "collie-next",
    });
    // A short word with no such instance here names no full name, and shows the rule with an example.
    expect(chooseDoctorInstance(["--instance", "work"], known)).toEqual({
      ok: false,
      message: 'error: no instance "work" here. An instance is named collie, or collie- and a word, for example collie-work. Instances here: collie, collie-next, collie-tmux, collie-zellij.',
    });
  });

  test("`default` is no instance name any more", () => {
    expect(chooseDoctorInstance(["--instance", "default"], known)).toEqual({
      ok: false,
      message: 'error: no instance "default" here. The first instance is named collie: use --instance collie. Instances here: collie, collie-next, collie-tmux, collie-zellij.',
    });
  });

  test("a bad shape is refused with the list", () => {
    const r = chooseDoctorInstance(["--instance", "Next"], known);
    expect(r).toEqual({ ok: false, message: 'error: no instance "Next" here. An instance is named collie, or collie- and a word, for example collie-work. Instances here: collie, collie-next, collie-tmux, collie-zellij.' });
  });

  test("a missing value is refused, not read as the next flag", () => {
    for (const args of [["--instance"], ["--instance", "--json"]]) {
      const r = chooseDoctorInstance(args, known);
      expect(r).toEqual({ ok: false, message: `error: --instance needs a name. An instance is named collie, or collie- and a word, for example collie-work. Instances here: ${L}.` });
    }
    // An empty value is refused, with the naming rule.
    const empty = chooseDoctorInstance(["--instance="], known);
    expect(empty.ok).toBe(false);
    expect(empty.ok ? "" : empty.message).toContain("--instance needs a name. An instance is named collie, or collie- and a word");
  });

  test("no instances on the machine says none", () => {
    const r = chooseDoctorInstance(["--instance=collie-next"], () => []);
    expect(r).toEqual({ ok: false, message: 'error: no instance "collie-next" here. Instances here: none.' });
  });
});

describe("loadContext with an instance", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A real temp HOME with a default lane (no state or port set) and two named lanes. */
  function machine(): string {
    const home = mkdtempSync(join(tmpdir(), "collie-doctor-instance-"));
    dirs.push(home);
    const lane = (suffix: string, env: string) => {
      const dir = join(home, ".config", "herdr", "plugins", "config", `herdr.collie${suffix}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".env"), env, { mode: 0o600 });
    };
    lane("", "COLLIE_MUX=herdr\n");
    lane("-next", `COLLIE_PORT=8788\nCOLLIE_STATE_DIR=${home}/state-next\n`);
    lane("-tmux", `COLLIE_PORT=8789\nCOLLIE_STATE_DIR=${home}/state-tmux\n`);
    return home;
  }

  const quiet = () => {};

  test("the flag beats a different COLLIE_INSTANCE, and nothing exported for it leaks", () => {
    const home = machine();
    const ctx = loadContext(quiet, {
      instance: "collie-next",
      ambient: {
        HOME: home,
        PATH: "",
        COLLIE_INSTANCE: "tmux",
        HERDR_PLUGIN_CONFIG_DIR: join(home, ".config", "herdr", "plugins", "config", "herdr.collie-tmux"),
        COLLIE_STATE_DIR: `${home}/state-leaked`,
        COLLIE_PORT: "9999",
      },
    });
    expect(ctx.instance).toBe("collie-next");
    expect(ctx.configDir).toBe(join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next"));
    expect(ctx.stateDir).toBe(`${home}/state-next`);
    expect(ctx.env.COLLIE_PORT).toBe("8788");
  });

  test("`collie` clears the instance the environment named", () => {
    const home = machine();
    const ctx = loadContext(quiet, {
      instance: "collie",
      ambient: {
        HOME: home,
        PATH: "",
        COLLIE_INSTANCE: "tmux",
        COLLIE_PORT: "9999",
        COLLIE_STATE_DIR: `${home}/state-leaked`,
      },
    });
    expect(ctx.instance).toBe("collie");
    expect(ctx.configDir).toBe(join(home, ".config", "herdr", "plugins", "config", "herdr.collie"));
    expect(ctx.stateDir).not.toContain("state-leaked");
  });

  test("without the option the ambient environment still decides", () => {
    const home = machine();
    const ctx = loadContext(quiet, { ambient: { HOME: home, PATH: "", COLLIE_INSTANCE: "tmux", COLLIE_PORT: "8789" } });
    expect(ctx.instance).toBe("collie-tmux");
  });
});

describe("the doctor verb", () => {
  const dirs: string[] = [];
  const saved = { HOME: process.env.HOME, COLLIE_INSTANCE: process.env.COLLIE_INSTANCE };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function machineWithNext(): void {
    const home = mkdtempSync(join(tmpdir(), "collie-doctor-instance-"));
    dirs.push(home);
    const dir = join(home, ".config", "herdr", "plugins", "config", "herdr.collie-next");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".env"), "COLLIE_PORT=8788\n", { mode: 0o600 });
    process.env.HOME = home;
    delete process.env.COLLIE_INSTANCE;
  }

  test("an unknown name exits 2 before any check and lists the instances", async () => {
    machineWithNext();
    const io = capture();
    expect(await run(["doctor", "--instance", "nxt"], io, COMMANDS)).toBe(EXIT.USAGE);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual(['error: no instance "nxt" here. An instance is named collie, or collie- and a word, for example collie-nxt. Instances here: collie-next. ' + NOT_LOOKED_UP]);
  });

  test("a short word exits 2 and names the full name", async () => {
    machineWithNext();
    const io = capture();
    expect(await run(["doctor", "--instance", "next"], io, COMMANDS)).toBe(EXIT.USAGE);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toEqual(['error: no instance "next" here. Its name is collie-next: use --instance collie-next. Instances here: collie-next. ' + NOT_LOOKED_UP]);
  });

  test("a bad shape exits 2", async () => {
    machineWithNext();
    const io = capture();
    expect(await run(["doctor", "--instance=Next"], io, COMMANDS)).toBe(EXIT.USAGE);
    expect(io.stderr.join("\n")).toContain('no instance "Next" here');
  });

  test("the help summary names the flag", () => {
    expect(COMMANDS.find((c) => c.name === "doctor")?.summary).toBe(
      "check this install for the traps that fail silently (--json, --instance <name>)",
    );
  });
});
