// The size budget guard (scripts/check-size-budget.ts). The pure functions run on small made-up metafiles
// and file lists. One real run bundles the CLI and holds it to the budgets in scripts/size-budget.ts, so a
// growth past a budget fails here and in the quick gate, with the ten largest inputs in the message.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import {
  bundleMeasures,
  bundleMetafile,
  failureText,
  firstLoadFiles,
  forbiddenInputs,
  forbiddenText,
  inputBytes,
  measureLine,
  measureOf,
  normalizeMetafile,
  overBudget,
  packageInputs,
  parseArgs,
  precacheUrls,
  reachable,
  runBudget,
  screenInputs,
  webMeasures,
  type Metafile,
} from "./check-size-budget.ts";
import { MUST_NOT_BE_IN_THE_BINARY } from "./size-budget.ts";

const ROOT = join(import.meta.dir, "..");

/** A metafile of `name: [bytes in output, imports]`, with `d:` in front of an import that is dynamic. */
function metafile(modules: Record<string, [number, string[]]>): Metafile {
  const inputs: Metafile["inputs"] = Object.fromEntries(
    Object.entries(modules).map(([name, [bytes, imports]]) => [
      name,
      {
        bytes,
        imports: imports.map((target) =>
          target.startsWith("d:") ? { path: target.slice(2), kind: "dynamic-import" } : { path: target, kind: "import-statement" },
        ),
      },
    ]),
  );
  const sizes = Object.fromEntries(Object.entries(modules).map(([name, [bytes]]) => [name, { bytesInOutput: bytes }]));
  return { inputs, outputs: { "main.js": { bytes: 0, inputs: sizes } } };
}

/** A CLI of a core, a shared helper, a lazy screens root with two screens, and a package under it. */
const SMALL = metafile({
  "cli/main.ts": [100, ["cli/render.ts", "cli/shared.ts"]],
  "cli/render.ts": [50, ["d:cli/ui/index.tsx"]],
  "cli/shared.ts": [30, []],
  "cli/ui/index.tsx": [200, ["cli/ui/home.tsx", "cli/shared.ts", "node_modules/ink/index.js"]],
  "cli/ui/home.tsx": [70, ["node_modules/ink/index.js"]],
  "node_modules/ink/index.js": [400, []],
  "cli/orphan.ts": [9, []],
});

describe("inputBytes", () => {
  test("sums the bytes of every input over every output", () => {
    const meta: Metafile = {
      inputs: {},
      outputs: {
        "a.js": { bytes: 0, inputs: { x: { bytesInOutput: 5 }, y: { bytesInOutput: 7 } } },
        "b.js": { bytes: 0, inputs: { x: { bytesInOutput: 3 } } },
      },
    };
    expect([...inputBytes(meta)]).toEqual([
      ["x", 8],
      ["y", 7],
    ]);
  });
});

describe("normalizeMetafile", () => {
  test("makes paths relative to the repo root, whatever the working directory was", () => {
    const meta: Metafile = {
      inputs: {
        "../repo/cli/main.ts": { bytes: 1, imports: [{ path: "../repo/node_modules/ink/index.js", kind: "import-statement" }, { path: "node:fs", kind: "import-statement" }] },
        "../repo/node_modules/ink/index.js": { bytes: 2, imports: [] },
      },
      outputs: { "main.js": { bytes: 3, inputs: { "../repo/cli/main.ts": { bytesInOutput: 1 } } } },
    };
    const flat = normalizeMetafile(meta, "/work/cwd", "/work/repo");
    expect(Object.keys(flat.inputs)).toEqual(["cli/main.ts", "node_modules/ink/index.js"]);
    expect(flat.inputs["cli/main.ts"]?.imports.map((edge) => edge.path)).toEqual(["node_modules/ink/index.js", "node:fs"]);
    expect(Object.keys(flat.outputs["main.js"]?.inputs ?? {})).toEqual(["cli/main.ts"]);
  });
});

describe("reachable", () => {
  test("follows static and dynamic imports and skips what the entry cannot reach", () => {
    const seen = reachable(SMALL, "cli/main.ts");
    expect(seen.has("cli/ui/home.tsx")).toBe(true);
    expect(seen.has("cli/orphan.ts")).toBe(false);
  });

  test("a cut edge hides what only it reached", () => {
    const seen = reachable(SMALL, "cli/main.ts", { from: "cli/render.ts", to: "cli/ui/index.tsx" });
    expect([...seen].toSorted()).toEqual(["cli/main.ts", "cli/render.ts", "cli/shared.ts"]);
  });

  test("an entry that is not an input is an error", () => {
    expect(() => reachable(SMALL, "cli/none.ts")).toThrow("not an input");
  });
});

describe("screenInputs", () => {
  test("counts the screens and their own packages, and not a module the rest of the CLI shares", () => {
    const screens = screenInputs(SMALL, "cli/main.ts", "cli/render.ts", "cli/ui/index.tsx");
    expect([...screens].toSorted()).toEqual(["cli/ui/home.tsx", "cli/ui/index.tsx", "node_modules/ink/index.js"]);
    expect(screens.has("cli/shared.ts")).toBe(false);
  });

  test("a package that the core imports too is not a screen", () => {
    const meta = metafile({
      "cli/main.ts": [1, ["cli/render.ts", "node_modules/ink/index.js"]],
      "cli/render.ts": [1, ["d:cli/ui/index.tsx"]],
      "cli/ui/index.tsx": [1, ["node_modules/ink/index.js"]],
      "node_modules/ink/index.js": [1, []],
    });
    expect([...screenInputs(meta, "cli/main.ts", "cli/render.ts", "cli/ui/index.tsx")]).toEqual(["cli/ui/index.tsx"]);
  });

  test("refuses a missing edge and a static one", () => {
    expect(() => screenInputs(SMALL, "cli/main.ts", "cli/shared.ts", "cli/ui/index.tsx")).toThrow("no longer imports");
    const eager = metafile({ "cli/main.ts": [1, ["cli/ui/index.tsx"]], "cli/ui/index.tsx": [1, []] });
    expect(() => screenInputs(eager, "cli/main.ts", "cli/main.ts", "cli/ui/index.tsx")).toThrow("statically");
  });
});

describe("the measures of a small bundle", () => {
  test("sum, screens and packages, and the named rule", () => {
    const own = bundleMeasures(SMALL, ["cli/shared.ts", "web/src/gone.ts"]);
    expect(own.measures.map((measure) => [measure.name, measure.bytes])).toEqual([
      ["own-bundle", 859],
      ["terminal-screens", 670],
      ["packages", 400],
    ]);
    expect(own.forbidden).toEqual(["cli/shared.ts"]);
  });

  test("packageInputs and forbiddenInputs", () => {
    expect(packageInputs(["cli/a.ts", "node_modules/x/y.js", "node_modules/@s/p/z.js"])).toEqual(["node_modules/x/y.js", "node_modules/@s/p/z.js"]);
    expect(forbiddenInputs(["a", "b"], [])).toEqual([]);
    expect(forbiddenText(["cli/shared.ts"])).toContain("cli/shared.ts");
  });
});

describe("a measure over its budget", () => {
  const parts = new Map(Array.from({ length: 12 }, (_, index) => [`cli/m${index}.ts`, (index + 1) * 1000] as const));
  const measure = measureOf("own-bundle", 70_000, parts);

  test("is over, with one line that says so", () => {
    expect(measure.bytes).toBe(78_000);
    expect(overBudget(measure)).toBe(true);
    expect(measureLine(measure)).toMatch(/^own-bundle\s+78,000 \/\s+70,000\s+111\.4%\s+OVER$/u);
    expect(overBudget(measureOf("x", 78_000, parts))).toBe(false);
  });

  test("the message names the overshoot and the ten largest parts, largest first", () => {
    const text = failureText(measure);
    expect(text).toContain("own-bundle is 8,000 bytes over its budget of 70,000");
    const listed = text.split("\n").filter((line) => line.includes("cli/m"));
    expect(listed).toHaveLength(10);
    expect(listed[0]).toContain("cli/m11.ts");
    expect(listed[9]).toContain("cli/m2.ts");
    expect(text).not.toContain("cli/m1.ts");
  });
});

describe("parseArgs", () => {
  test("reads the flags and refuses the rest", () => {
    expect(parseArgs([])).toEqual({ bundle: true, webDist: null });
    expect(parseArgs(["--web", "web/dist"])).toEqual({ bundle: true, webDist: "web/dist" });
    expect(parseArgs(["--no-bundle", "--web", "d"])).toEqual({ bundle: false, webDist: "d" });
    expect(() => parseArgs(["--web"])).toThrow("needs the path");
    expect(() => parseArgs(["--no-bundle"])).toThrow("needs --web");
    expect(() => parseArgs(["--bun"])).toThrow("unknown argument");
  });
});

describe("firstLoadFiles", () => {
  const html = `<!doctype html>
<!-- <script src="/in-a-comment.js"></script> -->
<html><head>
  <script src="/theme-init.js"></script>
  <link rel="icon" href="/favicon.svg" />
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="preload" href="/fonts/ui.woff2?v=3" as="font" crossorigin />
  <script type="module" crossorigin src="/assets/index-abc.js"></script>
  <link rel="modulepreload" crossorigin href="/assets/router-def.js">
  <link rel="stylesheet" crossorigin href="/assets/index-ghi.css">
  <link rel="stylesheet" href="https://fonts.example/outside.css">
  <script src="//cdn.example/x.js"></script>
  <script src="/assets/index-abc.js"></script>
</head></html>`;

  test("names the scripts, the stylesheets and the preloads, once each, and nothing else", () => {
    expect(firstLoadFiles(html)).toEqual([
      "theme-init.js",
      "fonts/ui.woff2",
      "assets/index-abc.js",
      "assets/router-def.js",
      "assets/index-ghi.css",
    ]);
  });
});

describe("precacheUrls", () => {
  test("reads the Workbox list in either key order, once per url", () => {
    const sw = `var a=1;precacheAndRoute([{"revision":"r1","url":"index.html"},{"revision":null,"url":"assets/a.js"},{"url":"assets/b.css","revision":null},{"revision":null,"url":"assets/a.js"}]);{cacheKey:t.href,url:t.href}`;
    expect(precacheUrls(sw)).toEqual(["index.html", "assets/a.js", "assets/b.css"]);
  });

  test("a worker with no list is an error, never a zero", () => {
    expect(() => precacheUrls("self.skipWaiting()")).toThrow("no precache entry");
  });
});

describe("webMeasures on a made-up dist", () => {
  let dist = "";
  afterEach(() => rmSync(dist, { recursive: true, force: true }));

  test("gzips what index.html names and sums the raw files of the cache list", () => {
    dist = mkdtempSync(join(tmpdir(), "size-budget-"));
    mkdirSync(join(dist, "assets"));
    const index = `<html><head><script src="/assets/a.js"></script><link rel="stylesheet" href="/assets/b.css"></head></html>`;
    const script = "x".repeat(5000);
    const style = "body{}".repeat(300);
    writeFileSync(join(dist, "index.html"), index);
    writeFileSync(join(dist, "assets", "a.js"), script);
    writeFileSync(join(dist, "assets", "b.css"), style);
    writeFileSync(join(dist, "assets", "lazy.js"), "y".repeat(100));
    writeFileSync(join(dist, "sw.js"), `[{"revision":null,"url":"assets/a.js"},{"revision":null,"url":"assets/lazy.js"}]`);

    const [loaded, cached] = webMeasures(dist);
    const gz = (text: string): number => gzipSync(text, { level: 9 }).length;
    expect(loaded?.name).toBe("web-first-load-gzip");
    expect(loaded?.bytes).toBe(gz(index) + gz(script) + gz(style));
    expect([...(loaded?.parts.keys() ?? [])]).toEqual(["index.html", "assets/a.js", "assets/b.css"]);
    expect(cached?.name).toBe("sw-precache-raw");
    expect(cached?.bytes).toBe(5100);
  });

  test("a file the page names but the dist lacks is an error", () => {
    dist = mkdtempSync(join(tmpdir(), "size-budget-"));
    writeFileSync(join(dist, "index.html"), `<script src="/assets/gone.js"></script>`);
    expect(() => webMeasures(dist)).toThrow();
  });
});

describe("the real bundle against the budgets", () => {
  test("every own-bundle measure is within its budget and no listed input is bundled", async () => {
    const started = performance.now();
    const { lines, failures } = await runBudget(ROOT, { bundle: true, webDist: null });
    // The message of a failure is the report: the overshoot and the ten largest inputs.
    expect(failures.join("\n\n")).toBe("");
    expect(lines).toHaveLength(3);
    expect(performance.now() - started).toBeLessThan(5000);
  }, 30_000);

  test("the walk finds the terminal screens, so a budget on them is not a budget on nothing", async () => {
    const own = bundleMeasures(await bundleMetafile(ROOT), MUST_NOT_BE_IN_THE_BINARY);
    const screens = own.measures.find((measure) => measure.name === "terminal-screens");
    expect(screens?.bytes ?? 0).toBeGreaterThan(100_000);
    expect(screens?.parts.has("cli/ui/index.tsx")).toBe(true);
    expect(screens?.parts.has("cli/render.ts")).toBe(false);
  }, 30_000);
});
