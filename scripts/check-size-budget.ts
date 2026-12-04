// The size budget guard. It fails when Collie's own weight grows past `scripts/size-budget.ts`.
//
//   bun scripts/check-size-budget.ts                       the own-bundle measures (about 0.1 s)
//   bun scripts/check-size-budget.ts --web web/dist        also the web measures of a built web/dist
//   bun scripts/check-size-budget.ts --no-bundle --web web/dist   only the web measures (the CI web job
//                                                          installs no root packages)
//
// OWN BUNDLE. The CLI entry is bundled the way `collie build` compiles it, minus the compile: minified,
// target bun, with Bun's metafile, in memory. Nothing is written to `bin/`, `web/dist` or any tracked path.
// `process.env.NODE_ENV` is pinned to "production" so the number does not depend on the shell that runs
// it (without the pin Bun bundles the development builds of react, 145 kB more). The binary the release
// ships is the unminified compile with the development builds; this guard measures OUR part, with the
// noise taken out, and a growth in it is a growth in the binary.
//
// WEB. From a built `web/dist`: the first load, gzip (the entry HTML and every script, stylesheet and
// preload it names), and the service worker's up-front cache list, raw. The main chunk keeps its own
// budget in `web/vite-bundle-guard.ts`; it is not repeated here.
//
// Exit code 1 when a measure is over its budget or a file on MUST_NOT_BE_IN_THE_BINARY is bundled.

import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { MUST_NOT_BE_IN_THE_BINARY, SIZE_BUDGET } from "./size-budget.ts";

// ── The metafile, as far as this guard reads it ───────────────────────────────────────────────────

export interface MetaImport {
  readonly path: string;
  readonly kind: string;
}

export interface MetaInput {
  readonly bytes: number;
  readonly imports: readonly MetaImport[];
}

export interface MetaOutput {
  readonly bytes: number;
  readonly inputs: Readonly<Record<string, { readonly bytesInOutput: number }>>;
}

export interface Metafile {
  readonly inputs: Readonly<Record<string, MetaInput>>;
  readonly outputs: Readonly<Record<string, MetaOutput>>;
}

/** The entry of the CLI bundle and the module the lazy import of the terminal screens loads. */
export const BUNDLE_ENTRY = "cli/main.ts";
export const SCREENS_ROOT = "cli/ui/index.tsx";
/** The one file whose `import()` of {@link SCREENS_ROOT} makes the screens lazy. */
export const SCREENS_IMPORTER = "cli/render.ts";

/** A repo-relative path with `/` separators, for a path the metafile wrote relative to `cwd`. */
function repoPath(raw: string, cwd: string, root: string): string {
  return relative(root, resolve(cwd, raw)).split(sep).join("/");
}

/**
 * The metafile with every path made relative to the repo root. Bun writes them relative to the working
 * directory, so a run from another folder would otherwise name `../x/cli/main.ts`.
 */
export function normalizeMetafile(meta: Metafile, cwd: string, root: string): Metafile {
  const known = new Set(Object.keys(meta.inputs));
  const fix = (raw: string): string => (known.has(raw) ? repoPath(raw, cwd, root) : raw);
  const inputs: Record<string, MetaInput> = {};
  for (const [raw, input] of Object.entries(meta.inputs)) {
    inputs[fix(raw)] = { bytes: input.bytes, imports: input.imports.map((edge) => ({ path: fix(edge.path), kind: edge.kind })) };
  }
  const outputs: Record<string, MetaOutput> = {};
  for (const [name, output] of Object.entries(meta.outputs)) {
    const sizes: Record<string, { bytesInOutput: number }> = {};
    for (const [raw, size] of Object.entries(output.inputs)) sizes[fix(raw)] = { bytesInOutput: size.bytesInOutput };
    outputs[name] = { bytes: output.bytes, inputs: sizes };
  }
  return { inputs, outputs };
}

/** Bytes each input contributes to the output, summed over every output file. */
export function inputBytes(meta: Metafile): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const output of Object.values(meta.outputs)) {
    for (const [path, size] of Object.entries(output.inputs)) {
      sizes.set(path, (sizes.get(path) ?? 0) + size.bytesInOutput);
    }
  }
  return sizes;
}

/** An import edge the walk must not follow. */
export interface SkippedEdge {
  readonly from: string;
  readonly to: string;
}

/** Every input reachable from `entry` over the metafile's import edges, static and dynamic alike. */
export function reachable(meta: Metafile, entry: string, skip?: SkippedEdge): Set<string> {
  if (meta.inputs[entry] === undefined) throw new Error(`the entry ${entry} is not an input of the bundle`);
  const seen = new Set<string>([entry]);
  const stack = [entry];
  while (stack.length > 0) {
    const from = stack.pop();
    if (from === undefined) break;
    for (const edge of meta.inputs[from]?.imports ?? []) {
      if (skip !== undefined && from === skip.from && edge.path === skip.to) continue;
      if (seen.has(edge.path) || meta.inputs[edge.path] === undefined) continue;
      seen.add(edge.path);
      stack.push(edge.path);
    }
  }
  return seen;
}

/**
 * The inputs reached ONLY through the lazy import of the screens: those the entry reaches, minus those it
 * still reaches when that one edge is cut. A module the rest of the CLI also imports is not a screen.
 */
export function screenInputs(meta: Metafile, entry: string, importer: string, screensRoot: string): Set<string> {
  const edge = meta.inputs[importer]?.imports.find((candidate) => candidate.path === screensRoot);
  if (edge === undefined) {
    throw new Error(`${importer} no longer imports ${screensRoot}; update SCREENS_IMPORTER and SCREENS_ROOT in scripts/check-size-budget.ts`);
  }
  if (edge.kind !== "dynamic-import") throw new Error(`${importer} imports ${screensRoot} statically; the screens must stay behind \`import()\``);
  const everything = reachable(meta, entry);
  const withoutScreens = reachable(meta, entry, { from: importer, to: screensRoot });
  return new Set([...everything].filter((path) => !withoutScreens.has(path)));
}

/** The inputs that come from a package under `node_modules`. */
export function packageInputs(paths: Iterable<string>): string[] {
  return [...paths].filter((path) => path.includes("node_modules/"));
}

/** The listed inputs that are in the bundle. */
export function forbiddenInputs(paths: Iterable<string>, forbidden: readonly string[]): string[] {
  const bundled = new Set(paths);
  return forbidden.filter((path) => bundled.has(path));
}

// ── One measure ────────────────────────────────────────────────────────────────────────────────────

export interface Measure {
  readonly name: string;
  readonly bytes: number;
  readonly budget: number;
  /** Where the bytes come from, for the ten largest on a failure. */
  readonly parts: ReadonlyMap<string, number>;
}

/** A measure of the parts: the bytes are their sum. */
export function measureOf(name: string, budget: number, parts: ReadonlyMap<string, number>): Measure {
  let bytes = 0;
  for (const size of parts.values()) bytes += size;
  return { name, bytes, budget, parts };
}

export function overBudget(measure: Measure): boolean {
  return measure.bytes > measure.budget;
}

const NUMBER = new Intl.NumberFormat("en-US");

/** `name  bytes / budget  percent  ok|OVER`, one line per measure. */
export function measureLine(measure: Measure): string {
  const percent = ((measure.bytes / measure.budget) * 100).toFixed(1);
  const state = overBudget(measure) ? "OVER" : "ok";
  return `${measure.name.padEnd(24)}${NUMBER.format(measure.bytes).padStart(11)} / ${NUMBER.format(measure.budget).padStart(9)}  ${percent.padStart(5)}%  ${state}`;
}

/** The failure text of a measure over its budget: the overshoot and its ten largest parts. */
export function failureText(measure: Measure): string {
  const over = measure.bytes - measure.budget;
  const largest = [...measure.parts].toSorted((a, b) => b[1] - a[1]).slice(0, 10);
  const rows = largest.map(([path, size]) => `  ${NUMBER.format(size).padStart(10)}  ${path}`);
  return [
    `${measure.name} is ${NUMBER.format(over)} bytes over its budget of ${NUMBER.format(measure.budget)} (scripts/size-budget.ts).`,
    "The ten largest parts:",
    ...rows,
    "Find what grew first. Raise the budget only with the measured reason in the same commit (scripts/size-budget.ts).",
  ].join("\n");
}

/** The failure text for bundled inputs that must not be in the binary. */
export function forbiddenText(found: readonly string[]): string {
  return [
    `${found.length} input${found.length === 1 ? "" : "s"} in the bundle may not be in the binary (MUST_NOT_BE_IN_THE_BINARY in scripts/size-budget.ts):`,
    ...found.map((path) => `  ${path}`),
  ].join("\n");
}

// ── The own bundle ─────────────────────────────────────────────────────────────────────────────────

export interface BundleMeasures {
  readonly measures: readonly Measure[];
  readonly forbidden: readonly string[];
}

/** The own-bundle measures of a metafile with repo-relative paths. */
export function bundleMeasures(meta: Metafile, forbidden: readonly string[]): BundleMeasures {
  const sizes = inputBytes(meta);
  const only = (paths: Iterable<string>): Map<string, number> => new Map([...paths].map((path) => [path, sizes.get(path) ?? 0]));
  const screens = screenInputs(meta, BUNDLE_ENTRY, SCREENS_IMPORTER, SCREENS_ROOT);
  return {
    measures: [
      measureOf("own-bundle", SIZE_BUDGET.ownBundle.budget, sizes),
      measureOf("terminal-screens", SIZE_BUDGET.terminalScreens.budget, only(screens)),
      measureOf("packages", SIZE_BUDGET.packages.budget, only(packageInputs(sizes.keys()))),
    ],
    forbidden: forbiddenInputs(sizes.keys(), forbidden),
  };
}

/** Bundle the CLI entry in memory, minified, and read its metafile. Paths are relative to `root`. */
export async function bundleMetafile(root: string): Promise<Metafile> {
  const result = await Bun.build({
    entrypoints: [join(root, BUNDLE_ENTRY)],
    target: "bun",
    minify: true,
    metafile: true,
    // Without a file output Bun keeps the bundle in memory; nothing reaches the disk.
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!result.success) throw new Error(`the CLI bundle failed:\n${result.logs.map((log) => log.message).join("\n")}`);
  if (result.metafile === undefined) throw new Error("Bun returned no metafile; this guard needs a Bun that writes one");
  return normalizeMetafile(result.metafile, process.cwd(), root);
}

// ── The web app ────────────────────────────────────────────────────────────────────────────────────

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;
const FIRST_LOAD_RELS = new Set(["modulepreload", "stylesheet", "preload"]);

/** The value of an attribute of one tag, or null. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "iu").exec(tag);
  if (match === null) return null;
  return match[1] ?? match[2] ?? null;
}

/**
 * The files an entry HTML names for the first load: `<script src>`, and `<link href>` with a rel of
 * stylesheet, modulepreload or preload. Paths are relative to the dist folder, without query or hash,
 * in the order of the page. The page itself is not in the list. Comments are ignored.
 */
export function firstLoadFiles(html: string): string[] {
  const plain = html.replace(/<!--[\s\S]*?-->/gu, "");
  const files: string[] = [];
  for (const [tag, name] of plain.matchAll(/<(script|link)\b[^>]*>/giu)) {
    const kind = (name ?? "").toLowerCase();
    const raw = kind === "script" ? attribute(tag, "src") : attribute(tag, "href");
    if (raw === null || raw === "" || EXTERNAL.test(raw)) continue;
    const rels = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/u);
    if (kind === "link" && !rels.some((rel) => FIRST_LOAD_RELS.has(rel))) continue;
    const path = (raw.split(/[?#]/u)[0] ?? "").replace(/^\.?\//u, "");
    if (!files.includes(path)) files.push(path);
  }
  return files;
}

/**
 * The URLs of the service worker's up-front cache list, as Workbox writes them into `sw.js`:
 * `{"revision":null,"url":"assets/x.js"}` in either key order. Throws when it finds none, so a change of
 * the format cannot turn this measure into a silent zero.
 */
export function precacheUrls(sw: string): string[] {
  const urls = new Set<string>();
  const entry = /\{\s*"revision"\s*:\s*(?:null|"[^"]*")\s*,\s*"url"\s*:\s*"([^"]+)"\s*\}|\{\s*"url"\s*:\s*"([^"]+)"\s*,\s*"revision"\s*:\s*(?:null|"[^"]*")\s*\}/gu;
  for (const match of sw.matchAll(entry)) urls.add(match[1] ?? match[2] ?? "");
  if (urls.size === 0) throw new Error("no precache entry found in sw.js; the Workbox manifest format changed, update precacheUrls");
  return [...urls];
}

/** The web measures of a built dist folder. */
export function webMeasures(dist: string): Measure[] {
  const read = (file: string): Buffer => readFileSync(join(dist, file));
  const html = read("index.html");
  const loaded = new Map<string, number>();
  for (const file of ["index.html", ...firstLoadFiles(html.toString("utf8"))]) {
    loaded.set(file, gzipSync(read(file), { level: 9 }).length);
  }
  const cached = new Map<string, number>();
  for (const url of precacheUrls(read("sw.js").toString("utf8"))) cached.set(url, read(url).length);
  return [
    measureOf("web-first-load-gzip", SIZE_BUDGET.webFirstLoadGzip.budget, loaded),
    measureOf("sw-precache-raw", SIZE_BUDGET.serviceWorkerPrecache.budget, cached),
  ];
}

// ── The command ────────────────────────────────────────────────────────────────────────────────────

export interface Options {
  readonly bundle: boolean;
  readonly webDist: string | null;
}

export function parseArgs(args: readonly string[]): Options {
  let bundle = true;
  let webDist: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--no-bundle") {
      bundle = false;
      continue;
    }
    if (flag !== "--web") throw new Error(`unknown argument: ${flag ?? ""}`);
    const value = args[index + 1];
    if (value === undefined || value === "" || value.startsWith("--")) throw new Error("--web needs the path of a built web/dist");
    webDist = value;
    index += 1;
  }
  if (!bundle && webDist === null) throw new Error("--no-bundle needs --web: nothing would be measured");
  return { bundle, webDist };
}

/** The report of a run and whether it passed. The only effect is reading the bundle and the dist folder. */
export async function runBudget(root: string, options: Options): Promise<{ lines: string[]; failures: string[] }> {
  const measures: Measure[] = [];
  const failures: string[] = [];
  if (options.bundle) {
    const own = bundleMeasures(await bundleMetafile(root), MUST_NOT_BE_IN_THE_BINARY);
    measures.push(...own.measures);
    if (own.forbidden.length > 0) failures.push(forbiddenText(own.forbidden));
  }
  if (options.webDist !== null) measures.push(...webMeasures(resolve(options.webDist)));
  failures.push(...measures.filter(overBudget).map(failureText));
  return { lines: measures.map(measureLine), failures };
}

async function main(args: readonly string[]): Promise<number> {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const { lines, failures } = await runBudget(root, parseArgs(args));
  for (const line of lines) console.log(line);
  for (const failure of failures) console.error(`\n${failure}`);
  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
