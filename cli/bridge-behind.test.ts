import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hostFor } from "../bridge/host.ts";
import { bridgeRunsBehind, installedFilesVersion } from "./bridge-behind.ts";
import { fakeFiles, fakeLinkFs } from "./fakes.ts";

// R3 of the update scope fix's round 6: ONE verdict for "this bridge runs behind the files". The row,
// the sibling lines and the heal ask `bridgeRunsBehind`, and no second rule exists anywhere.

const CLI = import.meta.dir;

/** The body of `name` in `file`: from its declaration to the next top-level closing brace. */
function bodyOf(file: string, name: string): string {
  const text = readFileSync(join(CLI, file), "utf8");
  const start = text.search(new RegExp(`\\n(export )?(async )?function ${name}\\(`));
  if (start < 0) throw new Error(`${name} not found in ${file}`);
  const end = text.indexOf("\n}\n", start);
  return text.slice(start, end);
}

describe("one verdict", () => {
  test("the bridge's own signal, or what it runs against what the files name now", () => {
    expect(bridgeRunsBehind({ running: "1.34.0+aaa", files: "1.35.0+bbb", restartNeeded: false })).toBe(true);
    expect(bridgeRunsBehind({ running: "1.35.0+bbb", files: "1.35.0+bbb", restartNeeded: true })).toBe(true);
    expect(bridgeRunsBehind({ running: "1.35.0+bbb", files: "1.35.0+bbb", restartNeeded: false })).toBe(false);
    expect(bridgeRunsBehind({ running: null, files: "1.35.0", restartNeeded: null })).toBe(false);
    expect(bridgeRunsBehind({ running: "1.34.0", files: null })).toBe(false);
  });

  test("the files are read through `current`, never the version folder a stale bridge runs from", () => {
    const files = fakeFiles({
      "/inst/versions/v1.34.0/herdr-plugin.toml": 'version = "1.34.0"\n',
      "/inst/versions/v1.35.0/herdr-plugin.toml": 'version = "1.35.0"\n',
      "/inst/versions/v1.35.0/web/dist/build-info.json": JSON.stringify({ version: "1.35.0", sha: "bbb" }),
    });
    const link = fakeLinkFs({ "/inst/current": { kind: "symlink", target: "versions/v1.35.0" } });
    expect(installedFilesVersion({ files, link, host: hostFor("linux") }, "/inst")).toBe("1.35.0+bbb");
    expect(installedFilesVersion({ files, link: fakeLinkFs(), host: hostFor("linux") }, "/inst/versions/v1.34.0")).toBe("1.34.0");
  });

  test("the row, the sibling lines and the heal each ask it; nothing else compares versions for it", () => {
    for (const [file, fn] of [
      ["lifecycle.ts", "statusFacts"],
      ["sibling-bridges.ts", "findSiblingBridges"],
      ["update.ts", "settleRunningBridge"],
    ] as const) {
      const body = bodyOf(file, fn);
      expect(`${file} ${fn}: ${String(body.includes("bridgeRunsBehind("))}`).toBe(`${file} ${fn}: true`);
      // No caller decides from the bridge's own signal alone.
      expect(body).not.toMatch(/verdict\??\.restartNeeded === true/);
    }
    // The comparison lives in one module: no other source file calls it.
    const callers = readdirSync(CLI)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "bridge-behind.ts")
      .filter((f) => /\brunsBehind\(/.test(readFileSync(join(CLI, f), "utf8")));
    expect(callers).toEqual([]);
  });
});
