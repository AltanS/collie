import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnvOf, CONFIG_DIR_ENV } from "../bridge/update.ts";
import { loadContext } from "./context.ts";
import { EXIT } from "./io.ts";
import { isolateTestProcess } from "./test-isolation.ts";
import { cmdUpdate, pinPlan } from "./update.ts";
import { DIST, GIT, harness, type Harness, LS_REMOTE, MANAGED, TAG_REMOTE } from "./update.rig.ts";

// U3 of the VM lab (2026-12-02): a plain `collie update` on the member that `crew add --instance hc`
// made (folder `herdr.collie`, `.env` with `COLLIE_INSTANCE=hc`) moved the checkout, then its
// `_apply-update` child refused `herdr.collie-hc`, which does not exist. One rule now builds every
// CLI child's environment (`childEnvOf`, through `contextExec`), and the half state it left repairs.

// No test here may reach the real Herdr or a real config (staging's rule, `cli/test-isolation.ts`).
isolateTestProcess("collie-child-env-iso-");

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch HOME holding one instance: the unsuffixed folder, with `COLLIE_INSTANCE=hc` in its `.env`. */
function memberHome() {
  const home = mkdtempSync(join(tmpdir(), "collie-child-env-"));
  scratch.push(home);
  const folder = join(home, ".config", "herdr", "plugins", "config", "herdr.collie");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, ".env"), "COLLIE_INSTANCE=hc\nCOLLIE_PORT=18911\n");
  return { home, folder };
}

describe("every child of a CLI run gets the folder it resolved", () => {
  test("the child of a crew member resolves the same folder; without the rule it refused (the 1.31.0 child)", () => {
    const { home, folder } = memberHome();
    // No `herdr` on PATH: the folder is found by convention, as a shell's `collie update` finds it.
    const parent = loadContext(() => undefined, { ambient: { HOME: home, PATH: "" } });
    expect(parent.configDir).toBe(folder);
    expect(parent.env.COLLIE_INSTANCE).toBe("hc");
    // What the child started from that environment resolves, with and without the rule.
    const child = loadContext(() => undefined, { ambient: childEnvOf(parent.env, parent.configDir) });
    expect(child.configDir).toBe(folder);
    expect(child.instance).toBe("collie-hc");
    expect(() => loadContext(() => undefined, { ambient: parent.env })).toThrow(/COLLIE_INSTANCE="hc" but no config at/);
  });

  test("the rule adds the folder only with an instance, and never over a folder the env names", () => {
    const env = (vars: Record<string, string>): Record<string, string | undefined> => vars;
    expect(childEnvOf(env({ COLLIE_INSTANCE: "hc" }), "/cfg/a")).toEqual({ COLLIE_INSTANCE: "hc", [CONFIG_DIR_ENV]: "/cfg/a" });
    expect(childEnvOf(env({ PATH: "/usr/bin" }), "/cfg/a")).toEqual({ PATH: "/usr/bin" });
    expect(childEnvOf(env({ COLLIE_INSTANCE: "hc", [CONFIG_DIR_ENV]: "/cfg/b" }), "/cfg/a")).toEqual({ COLLIE_INSTANCE: "hc", [CONFIG_DIR_ENV]: "/cfg/b" });
  });
});

describe("the half state: the checkout moved, the child refused, the build is another version", () => {
  /** A managed checkout that names 0.32.0 while its build is 1.0.0 (a step down whose child refused). */
  const halfState = (): Harness => {
    const h = harness({
      installed: "0.32.0",
      answers: [...MANAGED, [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }], [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }]],
    });
    h.files.entries.set(`${DIST}/build-info.json`, { text: JSON.stringify({ version: "1.0.0", sha: "cccccccc" }) });
    return h;
  };
  const built = (h: Harness): boolean => h.exec.calls.some((c) => c.includes("_apply-update"));

  test("`--to-tag` of the version the checkout names rebuilds it, where it said \"nothing to take\"", async () => {
    const h = halfState();
    expect(await cmdUpdate(h.deps, ["--to-tag", "v0.32.0"])).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
    expect(h.io.stderr.join("\n")).not.toContain("nothing to take");
  });

  test("the plain `collie update` run again rebuilds it too (the intact check sees the other build)", async () => {
    const h = halfState();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
  });

  test("an intact install keeps the refusal, word for word", () => {
    const tags = [{ tag: "v0.32.0", version: "0.32.0", major: 0, prerelease: null, commit: "b2peeled" }];
    const plan = { kind: "current" as const, at: tags[0]!, higher: null };
    expect(pinPlan(plan, { tags, installed: "0.32.0", wanted: "v0.32.0" })).toEqual({ ok: false, reason: "`v0.32.0` is the installed 0.32.0 — there is nothing to take" });
    expect(pinPlan(plan, { tags, installed: "0.32.0", wanted: "v0.32.0", intact: false })).toEqual({ ok: true, plan });
  });
});
