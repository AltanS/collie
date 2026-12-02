import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";

import { isolateTestProcess, pathWithoutHerdr, scrubbedKey } from "./test-isolation.ts";

const CLI = import.meta.dir;

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(path);
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

/**
 * True when the file imports `run` from the command table or `loadContext` from the context
 * module, by any relative path. A multi-line import counts: the braces are read as one block.
 */
export function makesPlainRuns(source: string): boolean {
  for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]*)"/g)) {
    const names = new Set((m[1] ?? "").split(",").map((part) => part.trim().split(/\s+as\s+/)[0]?.trim()));
    const from = m[2] ?? "";
    if (/(^|\/)program(\.ts)?$/.test(from) && names.has("run")) return true;
    if (/(^|\/)context(\.ts)?$/.test(from) && names.has("loadContext")) return true;
  }
  return false;
}

/** The file's own setup calls {@link isolateTestProcess} at the top level, not inside a test. */
export function isolatesAtTop(source: string): boolean {
  return /^(?:const\s+\w+\s*=\s*)?isolateTestProcess\(/m.test(source);
}

describe("round 9 point 2: no test file under cli/ makes a plain run without a scratch HOME and no Herdr", () => {
  test("every test file that imports run() or loadContext() calls isolateTestProcess at the top", () => {
    const offenders = testFiles(CLI)
      .filter((file) => {
        if (file === import.meta.path) return false; // its own examples are strings, not imports
        const source = readFileSync(file, "utf8");
        return makesPlainRuns(source) && !isolatesAtTop(source);
      })
      .map((file) => relative(CLI, file));
    expect(offenders).toEqual([]);
  });

  test("the text check sees a multi-line import, an alias and a path from a sub-folder", () => {
    expect(makesPlainRuns('import {\n  COMMANDS,\n  run,\n} from "./program.ts";')).toBe(true);
    expect(makesPlainRuns('import { run as go } from "../program";')).toBe(true);
    expect(makesPlainRuns('import { loadContext, type Environment } from "./context.ts";')).toBe(true);
    expect(makesPlainRuns('import { runnerEnv } from "./update.ts";\nimport { COMMANDS } from "./program.ts";')).toBe(false);
    expect(isolatesAtTop("isolateTestProcess();\n")).toBe(true);
    expect(isolatesAtTop("const iso = isolateTestProcess(\"x-\");\n")).toBe(true);
    expect(isolatesAtTop("test('x', () => {\n  isolateTestProcess();\n});\n")).toBe(false);
  });
});

describe("isolateTestProcess", () => {
  const iso = isolateTestProcess("collie-iso-self-");

  test("HOME is a fresh scratch folder and no COLLIE_ or HERDR_ variable is left", () => {
    expect(process.env.HOME).toBe(iso.home());
    expect(iso.home().startsWith(tmpdir())).toBe(true);
    expect(Object.keys(process.env).filter(scrubbedKey)).toEqual([]);
    expect(process.env.XDG_CONFIG_HOME).toBe(join(iso.home(), ".config"));
  });

  test("no folder on PATH holds a herdr", () => {
    for (const dir of (process.env.PATH ?? "").split(delimiter).filter((d) => d.length > 0)) {
      expect([existsSync(join(dir, "herdr")), existsSync(join(dir, "herdr.exe"))]).toEqual([false, false]);
    }
  });
});

describe("pathWithoutHerdr", () => {
  test("drops the folder that holds a herdr and keeps the rest in order", () => {
    const root = mkdtempSync(join(tmpdir(), "collie-iso-path-"));
    try {
      const [a, b, c] = ["a", "b", "c"].map((name) => join(root, name));
      for (const dir of [a, b, c]) mkdirSync(dir ?? root);
      writeFileSync(join(b ?? root, "herdr"), "");
      expect(pathWithoutHerdr([a, b, c].join(delimiter))).toBe([a, c].join(delimiter));
      expect(pathWithoutHerdr(undefined)).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the runner's own variables are not scrubbed", () => {
    expect(scrubbedKey("COLLIE_TEST_KEEP_TMP")).toBe(false);
    expect(scrubbedKey("COLLIE_QUARANTINE")).toBe(false);
    expect(scrubbedKey("COLLIE_INSTANCE")).toBe(true);
    expect(scrubbedKey("HERDR_PLUGIN_CONFIG_DIR")).toBe(true);
    expect(scrubbedKey("PATH")).toBe(false);
  });
});
