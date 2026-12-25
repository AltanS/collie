import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, test } from "bun:test";

import { hostFor } from "../bridge/host.ts";
import {
  type BuildDeps,
  bunCompileSandboxPrefix,
  cmdBuild,
  compileCli,
  collieBinaryStaging,
  compiledPath,
  swapBinary,
  sweepAsides,
  ensureBuild,
  webDist,
  webStaging,
} from "./build.ts";
import {
  BINARY,
  capture,
  context,
  type FakeExec,
  fakeExec,
  type FakeFiles,
  fakeFiles,
  ROOT,
  type Scripted,
  type SeededFiles,
} from "./fakes.ts";
import type { Environment } from "./context.ts";
import { EXIT } from "./io.ts";
import type { ExecResult } from "./sys.ts";
import { realFiles } from "./sys.ts";
import { collieBinary } from "./unit.ts";

// `build` against the two seams. What is asserted here is ORDER and the swap invariant: the shell
// got both right by accident of `set -e` plus a trailing `mv`, and a port that merely produced the
// same artifacts on the happy path would silently lose the property that matters — a build that
// fails leaves the previously served `web/dist` byte-identical.

// The fakes key every path POSIX (`posixKey`), but what the code under test builds with `join` and
// `resolve` is spelled with the host's separator, and `resolve` adds a drive on Windows: the recorded
// command `C:\opt\collie\bin\.bun-compile-1$ bun build … --outfile C:\opt\collie\bin\collie.new` is
// one line with several such paths. So a recorded line, and the line a test expects, are both folded
// to the POSIX spelling before they are compared. Off Windows this changes nothing.
const posix = (text: string): string =>
  process.platform === "win32" ? text.replace(/\b[A-Za-z]:(?=[\\/])/g, "").replaceAll("\\", "/") : text;

// WEB and GATE are spelled the way the code spells them (`join`): an `answers` prefix is matched
// against the raw call line, which carries that spelling.
const WEB = join(ROOT, "web");
const DIST = webDist(ROOT);
const STAGING = webStaging(ROOT);
const BINARY_NEW = collieBinaryStaging(ROOT);
const SANDBOX_PREFIX = bunCompileSandboxPrefix(ROOT);
const SIDECAR = ".dfca361f92216413-00000000.bun-build";
const compilerCall = (call: string): boolean => call.includes(" build --compile ");
const compilerCwd = (call: string): string => call.slice(0, call.indexOf("$"));
const hasCompilerSandbox = (root: string): boolean => {
  const bin = join(root, "bin");
  return existsSync(bin) && readdirSync(bin).some((name) => name.startsWith(".bun-compile-"));
};
const GATE = join(ROOT, "scripts", "check-version.sh");

interface Harness {
  deps: BuildDeps;
  io: ReturnType<typeof capture>;
  exec: FakeExec;
  files: FakeFiles;
}

function harness(
  over: Partial<Scripted & { env: Environment; files: SeededFiles }> = {},
): Harness {
  const io = capture();
  const exec = fakeExec(over);
  // A previously built, live bundle — the thing every failure path must leave untouched.
  const files = fakeFiles({
    [`${DIST}/index.html`]: "<!doctype html>OLD",
    [`${DIST}/assets/app.js`]: "OLD BUNDLE",
    [BINARY]: "OLD BINARY",
    ...over.files,
  });
  // The platform is pinned, not read from the host: these cases are about a Linux box (`bin/collie`,
  // one rename); the Windows swap has its own cases that pass "win32" and pass on every host.
  return { deps: { ctx: context(over.env ?? {}), io, exec, files, host: hostFor("linux") }, io, exec, files };
}

/** Every command the fake exec recorded, folded to the POSIX spelling (see {@link posix}). */
const calls = (h: Harness): string[] => h.exec.calls.map(posix);

/** The live bundle, as a comparable snapshot. */
const servedBundle = (files: FakeFiles): SeededFiles =>
  Object.fromEntries(
    [...files.entries].filter(([p]) => p.startsWith(`${posix(DIST)}/`)).map(([p, v]) => [p, v.text]),
  );

// This fixture is a real Git checkout. The minimal Vite module shims only host vite.config.ts's
// build-info plugin; the config and its `git status --porcelain` call remain the production source.
const sourceRoot = join(import.meta.dir, "..");

interface GitFixture {
  readonly root: string;
  readonly home: string;
  readonly env: Record<string, string>;
}

/** The copied Vite configuration's authoritative package version. */
function vitePackageVersion(root: string): string {
  // SAFETY: this is the checked-in manifest copied into the fixture; Vite reads its `version` as a
  // string, and scripts/check-version.sh requires it to agree with the other release manifests.
  return (JSON.parse(readFileSync(join(root, "web", "package.json"), "utf8")) as { version: string }).version;
}

/** A private Git environment: no inherited Git variables, system config, or global config. */
function gitFixtureEnv(root: string): GitFixture {
  const home = join(root, ".git-home");
  mkdirSync(home, { recursive: true });
  const global = join(home, "empty.gitconfig");
  writeFileSync(global, "");
  // This is the reviewer's hostile configuration. `GIT_CONFIG_GLOBAL` below deliberately ignores
  // it, while the successful fixture commit proves signing is not inherited from a developer's HOME.
  writeFileSync(join(home, ".gitconfig"), "[commit]\n\tgpgSign = true\n");
  return {
    root,
    home,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name, value]) => !name.startsWith("GIT_") && value !== undefined),
      ),
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: global,
    },
  };
}

function git(fixture: GitFixture, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "tag.gpgSign=false",
      "-C",
      fixture.root,
      ...args,
    ],
    { encoding: "utf8", env: fixture.env, stdio: "pipe" },
  ).trim();
}

function writeViteStub(web: string, name: string, source: string): void {
  const dir = join(web, "node_modules", ...name.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module","exports":"./index.js"}\n');
  writeFileSync(join(dir, "index.js"), source);
}

function buildInfoHost(root: string): void {
  writeFileSync(
    join(root, "identity-host.ts"),
    `import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import config from "./web/vite.config.ts";

const plugin = config.plugins.find((candidate) => candidate?.name === "collie-build-info");
if (plugin === undefined || typeof plugin.generateBundle !== "function") {
  throw new Error("vite.config.ts did not expose the build-info plugin");
}
let source: unknown;
plugin.generateBundle.call({
  emitFile(asset: { fileName?: unknown; source?: unknown }) {
    if (asset.fileName === "build-info.json") source = asset.source;
  },
});
if (typeof source !== "string") throw new Error("build-info plugin did not emit JSON");
const output = join(import.meta.dir, "web", "dist-staging", "build-info.json");
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, source);
`,
  );
}

interface GitFixtureOptions {
  readonly commitArgs?: readonly string[];
  readonly observeRoot?: (root: string) => void;
}

/**
 * Create, use, and remove a real tagged Git checkout. The `try` starts immediately after mkdtemp,
 * before any setup or commit can fail, so even a broken Git installation cannot leak its root.
 */
function withGitBuildFixture<T>(
  run: (fixture: GitFixture) => T,
  options: GitFixtureOptions = {},
): T {
  const root = mkdtempSync(join(tmpdir(), "collie-build-"));
  try {
    options.observeRoot?.(root);
    const fixture = gitFixtureEnv(root);
    const web = join(root, "web");
    mkdirSync(join(root, "cli"), { recursive: true });
    mkdirSync(web, { recursive: true });
    writeFileSync(
      join(root, ".gitignore"),
      `${readFileSync(join(sourceRoot, ".gitignore"), "utf8")}\n/.git-home/\n`,
    );
    writeFileSync(join(root, "cli", "main.ts"), "export {};\n");
    copyFileSync(join(sourceRoot, "web", "vite.config.ts"), join(web, "vite.config.ts"));
    copyFileSync(join(sourceRoot, "web", "vite-icons.ts"), join(web, "vite-icons.ts"));
    // The config imports the bundle guard (ineffective imports, the main chunk's budget).
    copyFileSync(join(sourceRoot, "web", "vite-bundle-guard.ts"), join(web, "vite-bundle-guard.ts"));
    // The config imports the glyph sets' build plugin, which imports the two family maps (their
    // only import, the key type, is erased).
    copyFileSync(join(sourceRoot, "web", "vite-glyphs.ts"), join(web, "vite-glyphs.ts"));
    mkdirSync(join(web, "src", "components", "icons", "sets"), { recursive: true });
    for (const family of ["phosphor", "iconoir"]) {
      const set = join("src", "components", "icons", "sets", `${family}.ts`);
      copyFileSync(join(sourceRoot, "web", set), join(web, set));
    }
    // The config imports the math engines' build plugin, which imports the engines' file list.
    copyFileSync(join(sourceRoot, "web", "vite.math.ts"), join(web, "vite.math.ts"));
    mkdirSync(join(web, "src", "lib", "math"), { recursive: true });
    copyFileSync(join(sourceRoot, "web", "src", "lib", "math", "engine-files.ts"), join(web, "src", "lib", "math", "engine-files.ts"));
    copyFileSync(join(sourceRoot, "web", "package.json"), join(web, "package.json"));
    const version = vitePackageVersion(root);
    writeFileSync(join(root, "herdr-plugin.toml"), `version = "${version}"\n`);
    buildInfoHost(root);

    // vite.config.ts only needs these factories to construct its plugin list. Its build-info plugin,
    // and the Git calls it makes at module evaluation, are the actual checkout sources above.
    writeViteStub(web, "vite", "export const defineConfig = (config) => config;\nexport const build = async () => {};\n");
    writeViteStub(web, "@vitejs/plugin-react", "export default () => ({ name: 'react' });\n");
    writeViteStub(web, "@tailwindcss/vite", "export default () => ({ name: 'tailwind' });\n");
    writeViteStub(web, "vite-plugin-pwa", "export const VitePWA = () => ({ name: 'pwa' });\n");

    git(fixture, ["init", "-q"]);
    git(fixture, ["config", "user.email", "test@example.com"]);
    git(fixture, ["config", "user.name", "Test"]);
    git(fixture, ["add", "."]);
    git(fixture, options.commitArgs ?? ["commit", "-qm", "fixture"]);
    git(fixture, ["tag", "-a", `v${version}`, "-m", "fixture release"]);
    return run(fixture);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

interface HermeticBuild {
  readonly deps: BuildDeps;
  readonly compilerCwds: string[];
  readonly webBuilds: () => number;
  readonly identitySawCleanSandbox: () => boolean;
}

function hermeticBuild(fixture: GitFixture, compilerCode: number): HermeticBuild {
  const { root, env } = fixture;
  const compilerCwds: string[] = [];
  let webBuilds = 0;
  let identitySawCleanSandbox = false;
  const exec = fakeExec();
  const result = (code: number, stdout = "", stderr = ""): ExecResult => ({
    code,
    stdout,
    stderr,
    found: true,
  });
  exec.which = (tool) => (tool === "bun" ? process.execPath : null);
  exec.capture = (tool, args) => {
    if (tool !== "git") return { code: 127, stdout: "", stderr: "", found: false };
    const run = Bun.spawnSync(["git", ...args], { env });
    return result(run.exitCode ?? 127, run.stdout.toString(), run.stderr.toString());
  };
  exec.runIn = (tool, args, cwd) => {
    if (tool !== "bun") return { code: 127, stdout: "", stderr: "", found: false };
    if (args[0] === "install") return result(EXIT.OK);
    if (args[0] === "build" && args[1] === "--compile") {
      const outputAt = args.indexOf("--outfile");
      const output = outputAt < 0 ? undefined : args[outputAt + 1];
      if (output === undefined) throw new Error("compiler invocation lacks --outfile");
      compilerCwds.push(cwd);
      writeFileSync(join(cwd, SIDECAR), "Bun compiler scratch\n");
      // Bun appends `.exe` on Windows (see `compiledPath`), so that is the file this stand-in writes.
      const written = compiledPath(output);
      mkdirSync(dirname(written), { recursive: true });
      writeFileSync(written, "NEW BINARY\n");
      return result(compilerCode);
    }
    if (args[0] === "run" && args[1] === "build") {
      identitySawCleanSandbox = !hasCompilerSandbox(root);
      const run = Bun.spawnSync([process.execPath, join(root, "identity-host.ts")], {
        cwd,
        env,
      });
      if (run.exitCode !== 0) {
        throw new Error(`vite identity host failed: ${run.stderr.toString()}`);
      }
      webBuilds += 1;
      return result(EXIT.OK);
    }
    throw new Error(`unexpected build command: ${[tool, ...args].join(" ")}`);
  };

  return {
    deps: {
      ctx: context({ SKIP_VERSION_CHECK: "1", SKIP_TYPECHECK: "1" }, { root }),
      io: capture(),
      exec,
      files: realFiles,
    },
    compilerCwds,
    webBuilds: () => webBuilds,
    identitySawCleanSandbox: () => identitySawCleanSandbox,
  };
}

describe("build: the ordered steps", () => {
  test("gate → install both trees → typecheck both sides → compile the CLI → build the web UI", () => {
    const h = harness();
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    const compile = calls(h).find(compilerCall);
    expect(compile).toBeDefined();
    expect(compilerCwd(compile!)).toStartWith(posix(SANDBOX_PREFIX));
    expect(compile).toEndWith(
      `bun build --compile --target=bun ${ROOT}/cli/main.ts --outfile ${posix(BINARY_NEW)}`,
    );
    expect(calls(h).filter((call) => !compilerCall(call))).toEqual(
      [
        `${ROOT}$ bash ${GATE}`,
        `${ROOT}$ bun install`,
        `${WEB}$ bun install`,
        `${ROOT}$ bun run typecheck`,
        `${WEB}$ bun run typecheck`,
        `${WEB}$ bun run build -- --outDir dist-staging --emptyOutDir`,
      ].map(posix),
    );
  });

  test("the web UI builds for production whatever NODE_ENV the operator's shell exports", () => {
    const h = harness({ env: { NODE_ENV: "development" } });
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    const webBuild = h.exec.overrides.find(
      (o) => posix(o.call) === posix(`${WEB}$ bun run build -- --outDir dist-staging --emptyOutDir`),
    );
    expect(webBuild?.env).toEqual({ NODE_ENV: "production" });
  });

  test("the swaps are LAST, and both are renames", () => {
    const h = harness({ files: { [`${STAGING}/index.html`]: "<!doctype html>NEW" } });
    // The staging dir is cleared before the build writes it, and the two swaps come after every
    // step that can fail.
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    const sandboxCleanup = h.files.ops.find((op) => op.startsWith(posix(`rm -rf ${SANDBOX_PREFIX}`)));
    expect(sandboxCleanup).toBeDefined();
    expect(h.files.ops.filter((op) => op.startsWith(posix(`rm -rf ${SANDBOX_PREFIX}`)))).toHaveLength(1);
    expect(h.files.ops.slice(-4)).toEqual(
      [`rm -rf ${STAGING}`, `mv ${BINARY_NEW} ${BINARY}`, `rm -rf ${DIST}`, `mv ${STAGING} ${DIST}`].map(posix),
    );
  });

  test("the compiled binary is renamed into place, never written there", () => {
    // A Bun single-file executable carries its payload inside the file, and the supervised daemon
    // may be executing it: the compile MUST target another path.
    const h = harness();
    cmdBuild(h.deps);
    const compile = calls(h).find(compilerCall)!;
    expect(compile).toContain(`${ROOT}/cli/main.ts`);
    expect(compile).toContain(`--outfile ${posix(BINARY_NEW)}`);
    expect(compilerCwd(compile)).toStartWith(posix(SANDBOX_PREFIX));
    expect(compile.endsWith(`--outfile ${BINARY}`)).toBe(false);
    expect(h.files.ops).toContain(posix(`mv ${BINARY_NEW} ${BINARY}`));
  });

  test("Windows: the swap renames the `.exe` Bun wrote onto the live `.exe`", () => {
    // `bun build --compile --outfile bin/collie.new` writes `bin/collie.new.exe` on Windows. Renaming
    // the bare name died with ENOENT after the web bundle had already built, so neither swap landed.
    const h = harness({ files: { [`${STAGING}/index.html`]: "<!doctype html>NEW" } });
    h.deps.host = hostFor("win32");
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    expect(calls(h).find(compilerCall)).toEndWith(`--outfile ${posix(BINARY_NEW)}`);
    expect(h.files.ops.slice(-4)).toEqual(
      [
        `rm -rf ${STAGING}`,
        `mv ${BINARY_NEW}.exe ${BINARY}.exe`,
        `rm -rf ${DIST}`,
        `mv ${STAGING} ${DIST}`,
      ].map(posix),
    );
  });

  test("off Windows the swap stays one rename over the live binary", () => {
    const h = harness();
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    expect(h.files.ops.filter((op) => op.startsWith("mv ") && op.includes("/bin/"))).toEqual([
      posix(`mv ${BINARY_NEW} ${BINARY}`),
    ]);
  });

  test("SKIP_VERSION_CHECK=1 and SKIP_TYPECHECK=1 drop exactly their own step", () => {
    const h = harness({ env: { SKIP_VERSION_CHECK: "1", SKIP_TYPECHECK: "1" } });
    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    expect(calls(h).some((c) => c.includes("check-version.sh"))).toBe(false);
    expect(calls(h).some((c) => c.includes("typecheck"))).toBe(false);
    expect(calls(h)).toContain(`${ROOT}$ bun install`);
    expect(calls(h)).toContain(posix(`${WEB}$ bun run build -- --outDir dist-staging --emptyOutDir`));
  });

  test("the operator build issues NO lint invocation at all — a lint gate here aborted installs on hosts under ~7 GB of RAM", () => {
    // The regression this fix exists to prevent. `build` is what a clean install (Herdr's
    // `[[build]]`) and `update` run on the OPERATOR'S machine; oxlint's allocator SIGABRTs below
    // roughly 7 GB, so a lint step here ended installs with `Plugin was not installed.` and left
    // upgrades with no `bin/collie`. No env var may re-arm it, so the empty environment is the
    // case that matters — and nothing named SKIP_LINT exists to turn it back off.
    for (const env of [{}, { SKIP_LINT: "1" }, { SKIP_LINT: "0" }]) {
      const h = harness({ env });
      expect(cmdBuild(h.deps)).toBe(EXIT.OK);
      expect(h.exec.calls.some((c) => c.includes("lint"))).toBe(false);
      expect(h.exec.calls.some((c) => c.includes("oxlint"))).toBe(false);
      expect(h.exec.calls.some((c) => c.includes("check-mux-names.sh"))).toBe(false);
    }
  });

  test("bun missing is a legible hard failure, not an ENOENT", () => {
    const h = harness({ absent: ["bun"] });
    expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("bun not found");
    expect(h.exec.calls).toEqual([]);
    expect(h.files.ops).toEqual([]);
  });
});

// During `collie update` the running executable IS bin/collie.exe, the updater, and Windows refuses a
// rename onto a running exe (EPERM). Renaming it AWAY is allowed, so the live binary steps aside.
describe("swapBinary on Windows", () => {
  const LIVE = `${BINARY}.exe`;
  const STAGED = `${BINARY_NEW}.exe`;
  // `files.ops` is POSIX (the fake folds what it records); `STAGED` is spelled with `join`.
  const moves = (files: FakeFiles): string[] => files.ops.filter((op) => op.startsWith("mv "));

  test("the live collie.exe steps aside, the new one lands, and the old one is cleared", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    swapBinary(files, STAGED, LIVE, hostFor("win32"), "41-a");
    expect(moves(files)).toEqual([posix(`mv ${LIVE} ${LIVE}.old-41-a`), posix(`mv ${STAGED} ${LIVE}`)]);
    expect(files.read(LIVE)).toBe("NEW");
    // Nothing runs the old file in this fake, so it is cleared at once.
    expect(files.exists(`${LIVE}.old-41-a`)).toBe(false);
  });

  test("a second swap while the first old process still runs takes a new aside name", () => {
    // The first swap's old file is still executed by a process, so Windows refuses to remove it.
    // With one fixed `.old` name the next step aside was a rename onto that file: EPERM.
    const held = `${LIVE}.old-41-a`;
    const files = fakeFiles({ [LIVE]: "MIDDLE", [STAGED]: "NEW", [held]: "OLD" });
    files.undeletable.add(held);
    swapBinary(files, STAGED, LIVE, hostFor("win32"), "42-b");
    expect(moves(files)).toEqual([posix(`mv ${LIVE} ${LIVE}.old-42-b`), posix(`mv ${STAGED} ${LIVE}`)]);
    expect(files.read(LIVE)).toBe("NEW");
    expect(files.read(held)).toBe("OLD");
    expect(files.exists(`${LIVE}.old-42-b`)).toBe(false);
  });

  /** `files.rename` that answers `code` for the first `times` calls matching `from -> to`. */
  const busyOnce = (files: FakeFiles, from: string, to: string, code: string, times: number) => {
    const rename = files.rename;
    let left = times;
    files.rename = (a, b) => {
      if (posix(a).endsWith(posix(from)) && posix(b).endsWith(posix(to)) && left-- > 0) {
        throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
      }
      rename(a, b);
    };
  };

  test("the order is: step aside, take the place; a busy rename is tried again with a pause", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    busyOnce(files, STAGED, LIVE, "EBUSY", 2);
    const paused: number[] = [];
    swapBinary(files, STAGED, LIVE, hostFor("win32"), "41-a", (ms) => paused.push(ms));
    expect(moves(files)).toEqual([posix(`mv ${LIVE} ${LIVE}.old-41-a`), posix(`mv ${STAGED} ${LIVE}`)]);
    expect(paused).toEqual([250, 500]);
    expect(files.read(LIVE)).toBe("NEW");
  });

  test("a place step that stays busy puts the old collie.exe back: the install always has one", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    busyOnce(files, STAGED, LIVE, "EPERM", 99);
    const paused: number[] = [];
    expect(() => swapBinary(files, STAGED, LIVE, hostFor("win32"), "41-a", (ms) => paused.push(ms))).toThrow("EPERM");
    // Five tries of the place step, then the aside goes back.
    expect(paused).toEqual([250, 500, 1_000, 2_000]);
    expect(moves(files).at(-1)).toBe(posix(`mv ${LIVE}.old-41-a ${LIVE}`));
    expect(files.read(LIVE)).toBe("OLD");
    expect(files.read(STAGED)).toBe("NEW");
    expect(files.exists(`${LIVE}.old-41-a`)).toBe(false);
  });

  test("a busy restore is tried again too", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    files.unrenamable.add(STAGED);
    busyOnce(files, `${LIVE}.old-41-a`, LIVE, "EBUSY", 1);
    const paused: number[] = [];
    expect(() => swapBinary(files, STAGED, LIVE, hostFor("win32"), "41-a", (ms) => paused.push(ms))).toThrow();
    expect(paused).toEqual([250]);
    expect(files.read(LIVE)).toBe("OLD");
  });

  test("off Windows a busy rename is not tried again: one rename, as before", () => {
    const files = fakeFiles({ [BINARY]: "OLD", [BINARY_NEW]: "NEW" });
    busyOnce(files, BINARY_NEW, BINARY, "EBUSY", 1);
    const paused: number[] = [];
    expect(() => swapBinary(files, BINARY_NEW, BINARY, hostFor("linux"), "41-a", (ms) => paused.push(ms))).toThrow("EBUSY");
    expect(paused).toEqual([]);
  });

  test("the default aside name is unique to this process and this moment", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    files.undeletable.add(`${LIVE}.old`);
    swapBinary(files, STAGED, LIVE, hostFor("win32"));
    const aside = moves(files)[0] ?? "";
    expect(aside).toMatch(new RegExp(`\\.old-${process.pid}-[0-9a-z]+$`));
  });

  test("the sweep clears every aside nothing runs, the legacy `.old` too, and leaves the rest", () => {
    const dir = `${ROOT}/bin`;
    const files = fakeFiles({
      [LIVE]: "LIVE",
      [`${LIVE}.old`]: "legacy",
      [`${LIVE}.old-1-a`]: "free",
      [`${LIVE}.old-2-b`]: "held",
      [`${dir}/collie.exe.older`]: "not an aside",
      [`${dir}/other.exe.old-3-c`]: "not ours",
    });
    files.undeletable.add(`${LIVE}.old-2-b`);
    sweepAsides(files, LIVE, hostFor("win32"));
    expect(files.exists(`${LIVE}.old`)).toBe(false);
    expect(files.exists(`${LIVE}.old-1-a`)).toBe(false);
    expect(files.exists(`${LIVE}.old-2-b`)).toBe(true);
    expect(files.exists(`${dir}/collie.exe.older`)).toBe(true);
    expect(files.exists(`${dir}/other.exe.old-3-c`)).toBe(true);
    expect(files.exists(LIVE)).toBe(true);
  });

  test("off Windows the sweep touches nothing", () => {
    const files = fakeFiles({ [`${BINARY}.old-1-a`]: "x" });
    sweepAsides(files, BINARY, hostFor("linux"));
    expect(files.exists(`${BINARY}.old-1-a`)).toBe(true);
  });

  test("a staged file that is not there never moves the one working binary", () => {
    const files = fakeFiles({ [LIVE]: "OLD" });
    swapBinary(files, STAGED, LIVE, hostFor("win32"));
    expect(moves(files)).toEqual([posix(`mv ${STAGED} ${LIVE}`)]);
    expect(files.read(LIVE)).toBe("OLD");
  });

  test("a staged file that cannot take its place puts the old binary back, and the failure rises", () => {
    const files = fakeFiles({ [LIVE]: "OLD", [STAGED]: "NEW" });
    files.unrenamable.add(STAGED);
    expect(() => swapBinary(files, STAGED, LIVE, hostFor("win32"), "41-a")).toThrow();
    expect(moves(files).at(-1)).toBe(posix(`mv ${LIVE}.old-41-a ${LIVE}`));
    expect(files.read(LIVE)).toBe("OLD");
  });
});

describe("compiledPath: the file Bun's compiler actually writes", () => {
  test("Windows gains `.exe`; an outfile that already has one is left alone", () => {
    expect(compiledPath("C:\\c\\bin\\collie.new", hostFor("win32"))).toBe("C:\\c\\bin\\collie.new.exe");
    expect(compiledPath("C:\\c\\bin\\collie.EXE", hostFor("win32"))).toBe("C:\\c\\bin\\collie.EXE");
  });

  test("everywhere else the outfile is the file", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(compiledPath("/c/bin/collie.new", hostFor(platform))).toBe("/c/bin/collie.new");
    }
  });
});

describe("build: CLI-only compiler", () => {
  test("creates a missing bin directory before validating its canonical path", () => {
    const io = capture();
    const files = fakeFiles({ [`${ROOT}/cli/main.ts`]: "export {};" });

    expect(compileCli({ root: ROOT, io, exec: fakeExec(), files, host: hostFor("linux") })).toBe(true);
    expect(files.entryType(`${ROOT}/bin`)).toBe("directory");
  });

  test("uses an invocation-owned sandbox without building the web UI", () => {
    const h = harness();
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      if (args.includes("--compile")) h.files.write(join(cwd, SIDECAR), "Bun compiler scratch");
      return result;
    };

    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(true);
    const compile = calls(h).find(compilerCall)!;
    const sandbox = compilerCwd(compile);
    expect(sandbox).toStartWith(posix(SANDBOX_PREFIX));
    expect(compile).toEndWith(`bun build --compile --target=bun ${ROOT}/cli/main.ts --outfile ${BINARY}`);
    expect(h.files.exists(sandbox)).toBe(false);
    expect(h.files.entries.has(`${ROOT}/${SIDECAR}`)).toBe(false);
  });

  test("uses a release-selected Bun, target and artifact path from that sandbox", () => {
    const h = harness();

    expect(
      compileCli(
        { root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") },
        {
          bun: "/tool/upstream-bun",
          target: "bun-linux-x64-baseline",
          outfile: "/artifacts/collie",
        },
      ),
    ).toBe(true);
    const compile = calls(h).find(compilerCall)!;
    expect(compilerCwd(compile)).toStartWith(posix(SANDBOX_PREFIX));
    expect(compile).toEndWith(
      "/tool/upstream-bun build --compile --target=bun-linux-x64-baseline /opt/collie/cli/main.ts --outfile /artifacts/collie",
    );
  });

  test("cleans compiler scratch after a failed CLI-only compile", () => {
    const h = harness();
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      if (!args.includes("--compile")) return result;
      h.files.write(join(cwd, SIDECAR), "Bun compiler scratch");
      return { ...result, code: 1 };
    };

    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(false);
    const sandbox = compilerCwd(calls(h).find(compilerCall)!);
    expect(h.files.exists(sandbox)).toBe(false);
    expect(h.files.entries.has(`${ROOT}/${SIDECAR}`)).toBe(false);
  });

  test("does not touch a pre-existing fixed sandbox", () => {
    const fixed = join(ROOT, "bin", ".bun-compile");
    const sentinel = join(fixed, "sentinel");
    const h = harness({ files: { [sentinel]: "UNOWNED" } });

    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(true);
    expect(h.files.entries.get(sentinel)?.text).toBe("UNOWNED");
    expect(h.files.ops).not.toContain(posix(`rm -rf ${fixed}`));
  });

  test("gives overlapping compiler calls separate sandboxes", () => {
    const h = harness();
    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(true);
    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(true);

    const sandboxes = calls(h).filter(compilerCall).map(compilerCwd);
    expect(sandboxes).toHaveLength(2);
    expect(new Set(sandboxes).size).toBe(2);
    expect(sandboxes.every((sandbox) => sandbox.startsWith(posix(SANDBOX_PREFIX)))).toBe(true);
  });

  test("fails closed when the checkout root cannot be listed", () => {
    const h = harness();
    h.files.unlistable.add(ROOT);

    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(false);
    expect(h.exec.calls).toEqual([]);
    expect(h.io.stderr.join("\n")).toContain("could not list the checkout root");
  });

  test("refuses a bin whose canonical path is outside the checkout", () => {
    const h = harness({ files: { ["/external/bin/.bun-compile/sentinel"]: "EXTERNAL" } });
    h.files.realPaths.set(`${ROOT}/bin`, "/external/bin");

    expect(compileCli({ root: ROOT, io: h.io, exec: h.exec, files: h.files, host: hostFor("linux") })).toBe(false);
    expect(h.files.entries.get("/external/bin/.bun-compile/sentinel")?.text).toBe("EXTERNAL");
    expect(h.exec.calls).toEqual([]);
    expect(h.io.stderr.join("\n")).toContain("resolves outside its canonical path");
  });

  test("refuses an external bin symlink without touching its contents", () => {
    const root = mkdtempSync(join(tmpdir(), "collie-sandbox-root-"));
    const external = mkdtempSync(join(tmpdir(), "collie-sandbox-external-"));
    try {
      mkdirSync(join(external, ".bun-compile"), { recursive: true });
      const sentinel = join(external, ".bun-compile", "sentinel");
      writeFileSync(sentinel, "EXTERNAL");
      symlinkSync(external, join(root, "bin"), process.platform === "win32" ? "junction" : "dir");
      const io = capture();

      expect(compileCli({ root, io, exec: fakeExec(), files: realFiles })).toBe(false);
      expect(readFileSync(sentinel, "utf8")).toBe("EXTERNAL");
      expect(io.stderr.join("\n")).toContain("not a real directory");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(external, { recursive: true, force: true });
    }
  });
});

describe("build: a failure never empties the live web/dist", () => {
  const cases: [name: string, prefix: string][] = [
    ["the version gate", `${ROOT}$ bash ${GATE}`],
    ["the root install", `${ROOT}$ bun install`],
    ["the web typecheck", `${WEB}$ bun run typecheck`],
    ["the web build", `${WEB}$ bun run build --`],
  ];

  for (const [name, prefix] of cases) {
    test(`${name} failing aborts before both swaps`, () => {
      const h = harness({ answers: [[prefix, { code: 1 }]] });
      const before = servedBundle(h.files);
      expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
      // The served bundle is byte-identical and the running binary is the one that started.
      expect(servedBundle(h.files)).toEqual(before);
      expect(h.files.entries.get(BINARY)?.text).toBe("OLD BINARY");
      expect(h.files.ops).not.toContain(posix(`rm -rf ${DIST}`));
      expect(h.files.ops).not.toContain(posix(`mv ${BINARY_NEW} ${BINARY}`));
      expect(h.io.stderr.join("\n")).toContain("failed");
    });
  }

  test("a failed CLI compile aborts before both swaps", () => {
    const h = harness();
    const before = servedBundle(h.files);
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      return args.includes("--compile") ? { ...result, code: 1 } : result;
    };

    expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
    expect(servedBundle(h.files)).toEqual(before);
    expect(h.files.entries.get(BINARY)?.text).toBe("OLD BINARY");
    expect(h.files.ops).not.toContain(posix(`rm -rf ${DIST}`));
  });

  test("a failed web build leaves no half-compiled binary lying around", () => {
    const h = harness({
      answers: [[`${WEB}$ bun run build --`, { code: 1 }]],
      files: { [BINARY_NEW]: "HALF" },
    });
    expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
    expect(h.files.entries.has(BINARY_NEW)).toBe(false);
  });
});

describe("build: Bun compiler sidecars", () => {
  test("snapshots legacy sidecars, leaves them untouched, and lets Vite see the same root", () => {
    const stale = `${ROOT}/${SIDECAR}`;
    const h = harness({ files: { [stale]: "OLD BUN SCRATCH" } });
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      if (args.includes("--compile")) h.files.write(join(cwd, SIDECAR), "NEW BUN SCRATCH");
      if (cwd === WEB && args.includes("--outDir")) expect(h.files.entries.get(stale)?.text).toBe("OLD BUN SCRATCH");
      return result;
    };

    expect(cmdBuild(h.deps)).toBe(EXIT.OK);
    expect(h.files.entries.get(stale)?.text).toBe("OLD BUN SCRATCH");
    expect(h.files.ops.some((op) => op.startsWith(`mv ${stale}`))).toBe(false);
    expect(h.exec.calls.some((call) => call.startsWith("git -C"))).toBe(false);
  });

  test("a new root sidecar emitted despite the sandbox aborts before Vite and preserves live artifacts", () => {
    const h = harness();
    const before = servedBundle(h.files);
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      if (args.includes("--compile")) h.files.write(`${ROOT}/${SIDECAR}`, "ESCAPED");
      return result;
    };

    expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
    expect(h.exec.calls.some((call) => call.startsWith(`${WEB}$ bun run build`))).toBe(false);
    expect(servedBundle(h.files)).toEqual(before);
    expect(h.files.entries.get(BINARY)?.text).toBe("OLD BINARY");
    expect(h.io.stderr.join("\n")).toContain("new root-level Bun sidecar escaped");
  });

  test("a sandbox cleanup failure aborts before Vite and preserves live artifacts", () => {
    const h = harness();
    const before = servedBundle(h.files);
    const runIn = h.exec.runIn.bind(h.exec);
    h.exec.runIn = (tool, args, cwd, pathPrefix) => {
      const result = runIn(tool, args, cwd, pathPrefix);
      if (args.includes("--compile")) {
        const stuck = join(cwd, "stuck");
        h.files.write(stuck, "STUCK");
        h.files.undeletable.add(stuck);
      }
      return result;
    };

    expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);
    expect(h.exec.calls.some((call) => call.startsWith(`${WEB}$ bun run build`))).toBe(false);
    expect(servedBundle(h.files)).toEqual(before);
    expect(h.files.entries.get(BINARY)?.text).toBe("OLD BINARY");
    expect(h.io.stderr.join("\n")).toContain("could not clean Bun's compile sandbox");
  });
});

// Each real-git fixture spawns several git and bun subprocesses, which can exceed Bun's 5s default on Windows runners.
const GIT_FIXTURE_TIMEOUT_MS = 30_000;

describe("build: real Git identity", () => {
  test("removes its fixture when setup's commit fails", () => {
    let root = "";
    expect(() =>
      withGitBuildFixture(
        () => {
          throw new Error("the failed commit must not invoke the fixture");
        },
        {
          commitArgs: ["commit", "--this-option-must-fail"],
          observeRoot: (created) => {
            root = created;
          },
        },
      ),
    ).toThrow();
    expect(root).not.toBe("");
    expect(existsSync(root)).toBe(false);
  }, GIT_FIXTURE_TIMEOUT_MS);

  test("loads web/vite.config.ts with no react-router installed, and only a real build asks for it", () => {
    withGitBuildFixture(({ root, env }) => {
      // The scratch checkout holds the stub packages the config's plugin list needs and nothing else:
      // no react-router. Loading the config must not throw; the build's own start names what is missing.
      expect(existsSync(join(root, "web", "node_modules", "react-router"))).toBe(false);
      writeFileSync(
        join(root, "load-host.ts"),
        `import config from "./web/vite.config.ts";
const plugin = config.plugins.find((candidate) => candidate?.name === "collie-react-router-production");
if (plugin === undefined || typeof plugin.buildStart !== "function") throw new Error("no react-router plugin");
try {
  plugin.buildStart.call({});
  console.log("buildStart passed");
} catch (error) {
  console.log(String(error instanceof Error ? error.message : error));
}
`,
      );
      const run = Bun.spawnSync([process.execPath, join(root, "load-host.ts")], { cwd: join(root, "web"), env });
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toContain("needs react-router installed: run `bun install` in web/ first");
    });
  }, GIT_FIXTURE_TIMEOUT_MS);

  test("contains compiler cwd scratch before release build-info samples a clean checkout", () => {
    let fixtureRoot = "";
    withGitBuildFixture(
      (fixture) => {
        const { root } = fixture;
        const binary = collieBinary(root);
        mkdirSync(dirname(binary), { recursive: true });
        writeFileSync(binary, "OLD BINARY\n");
        mkdirSync(join(root, "web", "dist"), { recursive: true });
        writeFileSync(join(root, "web", "dist", "index.html"), "OLD BUNDLE\n");
        // The fixture HOME deliberately asks Git to sign commits. Its isolated Git environment
        // ignores that global config, and the tag is the exact release evidence Vite consumes.
        expect(readFileSync(join(fixture.home, ".gitconfig"), "utf8")).toContain("gpgSign = true");
        expect(git(fixture, ["tag", "--points-at", "HEAD"])).toBe(`v${vitePackageVersion(root)}`);
        expect(git(fixture, ["status", "--porcelain"])).toBe("");

        const h = hermeticBuild(fixture, EXIT.OK);
        expect(cmdBuild(h.deps)).toBe(EXIT.OK);

        expect(h.compilerCwds).toHaveLength(1);
        expect(h.compilerCwds[0]).toStartWith(bunCompileSandboxPrefix(realFiles.realpath(root)!));
        expect(h.identitySawCleanSandbox()).toBe(true);
        expect(h.webBuilds()).toBe(1);
        expect(hasCompilerSandbox(root)).toBe(false);
        expect(existsSync(join(root, SIDECAR))).toBe(false);
        expect(readdirSync(root).filter((name) => name.endsWith(".bun-build"))).toEqual([]);
        const info = JSON.parse(readFileSync(join(root, "web", "dist", "build-info.json"), "utf8"));
        expect(info).toMatchObject({ channel: "release", version: vitePackageVersion(root) });
        expect(info.sha).toBe(git(fixture, ["rev-parse", "--short=10", "HEAD"]));
        expect(info.id).toStartWith(`${info.version}+${info.sha}.`);
        expect(info.sha).not.toContain("-dirty");
        expect(info.id).not.toContain("-dirty");
        expect(git(fixture, ["status", "--porcelain"])).toBe("");
      },
      {
        observeRoot: (created) => {
          fixtureRoot = created;
        },
      },
    );
    expect(existsSync(fixtureRoot)).toBe(false);
  }, GIT_FIXTURE_TIMEOUT_MS);

  test("keeps an ignored legacy Bun sidecar through the first fixed build", () => {
    withGitBuildFixture((fixture) => {
      const { root } = fixture;
      const binary = collieBinary(root);
      const legacy = join(root, SIDECAR);
      mkdirSync(dirname(binary), { recursive: true });
      writeFileSync(binary, "OLD BINARY\n");
      mkdirSync(join(root, "web", "dist"), { recursive: true });
      writeFileSync(join(root, "web", "dist", "index.html"), "OLD BUNDLE\n");
      writeFileSync(legacy, "LEGACY BUN SCRATCH\n");

      expect(git(fixture, ["check-ignore", "-q", "--", SIDECAR])).toBe("");
      expect(git(fixture, ["status", "--porcelain"])).toBe("");
      const h = hermeticBuild(fixture, EXIT.OK);
      expect(cmdBuild(h.deps)).toBe(EXIT.OK);

      expect(readFileSync(legacy, "utf8")).toBe("LEGACY BUN SCRATCH\n");
      expect(h.identitySawCleanSandbox()).toBe(true);
      expect(git(fixture, ["status", "--porcelain"])).toBe("");
    });
  }, GIT_FIXTURE_TIMEOUT_MS);

  test("cleans a compiler scratch on failure and leaves the real source root and live artifacts alone", () => {
    let fixtureRoot = "";
    withGitBuildFixture(
      (fixture) => {
        const { root } = fixture;
        const binary = collieBinary(root);
        const liveBundle = join(root, "web", "dist", "index.html");
        mkdirSync(dirname(binary), { recursive: true });
        mkdirSync(dirname(liveBundle), { recursive: true });
        writeFileSync(binary, "OLD BINARY\n");
        writeFileSync(liveBundle, "OLD BUNDLE\n");

        const h = hermeticBuild(fixture, EXIT.FAIL);
        expect(cmdBuild(h.deps)).toBe(EXIT.FAIL);

        expect(h.compilerCwds).toHaveLength(1);
        expect(h.compilerCwds[0]).toStartWith(bunCompileSandboxPrefix(realFiles.realpath(root)!));
        expect(h.webBuilds()).toBe(0);
        expect(hasCompilerSandbox(root)).toBe(false);
        expect(existsSync(join(root, SIDECAR))).toBe(false);
        expect(readdirSync(root).filter((name) => name.endsWith(".bun-build"))).toEqual([]);
        expect(readFileSync(binary, "utf8")).toBe("OLD BINARY\n");
        expect(readFileSync(liveBundle, "utf8")).toBe("OLD BUNDLE\n");
        expect(git(fixture, ["status", "--porcelain"])).toBe("");
      },
      {
        observeRoot: (created) => {
          fixtureRoot = created;
        },
      },
    );
    expect(existsSync(fixtureRoot)).toBe(false);
  }, GIT_FIXTURE_TIMEOUT_MS);
});

describe("ensureBuild", () => {
  test("a built UI is left alone", () => {
    const h = harness();
    expect(ensureBuild(h.deps)).toBe(true);
    expect(h.exec.calls).toEqual([]);
  });

  test("builds on first run when web/dist is missing", () => {
    const h = harness();
    h.files.entries.delete(`${DIST}/index.html`);
    h.files.entries.delete(`${DIST}/assets/app.js`);
    expect(ensureBuild(h.deps)).toBe(true);
    expect(h.io.stdout.join("\n")).toContain("building web UI (first run)");
    expect(h.exec.calls).toContain(`${WEB}$ bun run build -- --outDir dist-staging --emptyOutDir`);
  });

  test("warns rather than fails when the build cannot run or does not work", () => {
    // The API runs and the UI 503s — a 503 is legible where a refused `start` is not.
    const noBun = harness({ absent: ["bun"], files: {} });
    noBun.files.entries.delete(`${DIST}/index.html`);
    expect(ensureBuild(noBun.deps)).toBe(false);
    expect(noBun.io.stderr.join("\n")).toContain("bun not found");

    const broken = harness({ answers: [[`${WEB}$ bun run build --`, { code: 1 }]] });
    broken.files.entries.delete(`${DIST}/index.html`);
    expect(ensureBuild(broken.deps)).toBe(false);
    expect(broken.io.stderr.join("\n")).toContain("the UI will 503");
  });
});
