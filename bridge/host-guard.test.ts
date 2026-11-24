import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// THE HOST GUARD (M43 spec 11). Source that runs on Windows reads its path flavour and its binary
// name from the `Host` object in `bridge/host.ts`. These four spellings are how that rule gets
// broken without anyone noticing, because each one is right on Linux and silently wrong on Windows:
//
//   startsWith("/")        a Windows folder starts with `C:\`, never with a slash
//   new URL(...).pathname  a file URL's pathname is `/C:/x` on Windows; `fileURLToPath` is the answer
//   .split("/")            a Windows path splits at backslashes too
//   "bin", "collie"        the binary is `collie.exe` there; `collieBinary(root, host)` names it
//
// A new hit fails the test. The fix is one of two things: read the host (`host.path`, `isInside`,
// `collieBinary`), or, when Windows never reaches the line, add it to NOT_REACHED_BY_WINDOWS with the
// reason in one line. The two lists carry a count per file, so a site that is removed also fails
// the test until its entry goes: the lists cannot rot into a blanket permission.

const ROOT = join(import.meta.dir, "..");
/** Native path calls left in `cli/update.ts` on 2026-10-02. Only ever lowered. */
const NATIVE_PATH_CALLS_IN_UPDATE = 24;
/**
 * Lines that read `process.platform` outside `bridge/host.ts`, per file, on 2026-10-03: 11 in all.
 * Only ever lowered; a file not listed here may have none.
 */
const RAW_PLATFORM_READS: ReadonlyMap<string, number> = new Map([
  ["bridge/dial.ts", 2],
  ["bridge/index.ts", 2],
  ["cli/doctor.ts", 2],
  ["cli/sys.ts", 5],
]);
const SCANNED = ["bridge", "cli", "scripts"];
/**
 * Files in the scanned folders that are not Collie code. `cli/trick-kit/trick.ts` is the trick helper
 * (M94): `collie trick init` copies it as text into a trick folder, where it runs under plain bun, outside
 * this repo and without `bridge/host.ts`. It is user-side code shipped as a file, so the host rule for
 * Collie's own source does not reach it.
 */
const SHIPPED_AS_TEXT: ReadonlySet<string> = new Set(["cli/trick-kit/trick.ts"]);

const PATTERNS = {
  startsWithSlash: /\.startsWith\(\s*"\/"\s*\)/,
  urlPathname: /new URL\([^\n]*\)\.pathname/,
  splitOnSlash: /\.split\(\s*"\/"\s*\)/,
  binaryNameJoin: /"bin",\s*"collie"/,
} as const;
type PatternId = keyof typeof PATTERNS;

interface Allowed {
  readonly file: string;
  readonly pattern: PatternId;
  /** How many lines of the file match. Any other number fails, up or down. */
  readonly count: number;
  readonly why: string;
}

/** Sites Windows never reaches: URLs and routes, tmux and zellij, systemd, test-only helpers. */
const NOT_REACHED_BY_WINDOWS: readonly Allowed[] = [
  { file: "bridge/mux/tmux/exec.ts", pattern: "startsWithSlash", count: 1, why: "tmux has no Windows build" },
  { file: "bridge/mux/zellij/exec.ts", pattern: "startsWithSlash", count: 1, why: "zellij has no Windows build" },
  { file: "bridge/mux/tmux/adapter.ts", pattern: "splitOnSlash", count: 1, why: "tmux session path, tmux has no Windows build" },
  { file: "bridge/operator-commands.ts", pattern: "startsWithSlash", count: 1, why: "a slash command such as /model, not a path" },
  { file: "bridge/journal/muse.ts", pattern: "startsWithSlash", count: 1, why: "a recorded slash command such as /model, not a path" },
  { file: "bridge/journal/proc-locks.ts", pattern: "startsWithSlash", count: 1, why: "a mount point from Linux's /proc/self/mountinfo; the lock lookup is not reached on Windows (LINUX_PROC answers null off Linux)" },
  { file: "bridge/worktree-base.ts", pattern: "startsWithSlash", count: 1, why: "a git ref name, `/`-separated on every host, never a path" },
  { file: "bridge/worktree-base.ts", pattern: "splitOnSlash", count: 1, why: "the same git ref name, cut into its components" },
  { file: "bridge/worktree-branch.ts", pattern: "startsWithSlash", count: 1, why: "a new branch name, `/`-separated on every host, never a path" },
  { file: "bridge/worktree-branch.ts", pattern: "splitOnSlash", count: 1, why: "the same branch name, cut into its components" },
  { file: "bridge/config.ts", pattern: "splitOnSlash", count: 1, why: "COLLIE_BASE_PATH is a URL mount, always slashes" },
  { file: "bridge/crew/forward.ts", pattern: "splitOnSlash", count: 3, why: "crew route names, URL paths" },
  { file: "bridge/door/listener.ts", pattern: "startsWithSlash", count: 1, why: "an HTTP request target on the local door, never a path; the door runs on Linux only" },
  { file: "bridge/door/listener.ts", pattern: "urlPathname", count: 1, why: "the path of an HTTP request target on the local door, as the routes read it; never a file" },
  { file: "bridge/inside/wire.ts", pattern: "startsWithSlash", count: 1, why: "a hello's cwd: an absolute POSIX path or a drive path, both forms checked on every host" },
  { file: "bridge/files-view.ts", pattern: "startsWithSlash", count: 1, why: "the wire's relative path, `/`-separated on every host; joined with host.path" },
  { file: "bridge/math/tar.ts", pattern: "splitOnSlash", count: 2, why: "tar entry names, `/`-separated in every archive; written through path.join" },
  { file: "scripts/math-pack.ts", pattern: "splitOnSlash", count: 1, why: "pack paths: tar entry names and the pack's relative imports, `/`-separated on every host" },
  { file: "bridge/files-view.ts", pattern: "splitOnSlash", count: 1, why: "the same wire path, cut into names before host.path.join" },
  { file: "bridge/crew/peer-client.ts", pattern: "urlPathname", count: 1, why: "an HTTP route, never a file" },
  { file: "cli/install-kind.ts", pattern: "splitOnSlash", count: 2, why: "git remote URLs, always slashes" },
  { file: "cli/update.ts", pattern: "splitOnSlash", count: 2, why: "a literal list of payload names, joined by path.join; and a systemd unit path" },
  { file: "cli/fakes.ts", pattern: "splitOnSlash", count: 2, why: "test-only fake filesystem, keys are POSIX by design" },
  { file: "bridge/tricks/scan.ts", pattern: "startsWithSlash", count: 1, why: "`isBareImport` reads an import specifier, a module path written with `/` on every host, never a file path" },
  { file: "bridge/tricks/inputs.ts", pattern: "splitOnSlash", count: 1, why: "`walkGlobs` counts the steps of an `inputs` glob, a manifest pattern written with `/` on every host (M99), never a file path" },
  { file: "bridge/tricks/propose-wire.ts", pattern: "startsWithSlash", count: 1, why: "`proposedPathProblem` reads a proposal's wire path, written with `/` on every host (crew slice 8), and refuses one that opens with it" },
  { file: "bridge/tricks/propose-wire.ts", pattern: "splitOnSlash", count: 4, why: "a proposal's wire path, written with `/` on every host (crew slice 8), cut into its steps to check each one and its folders, and whether it is a picture of `media/` or `captures/`" },
  { file: "bridge/tricks/proposal-install.ts", pattern: "splitOnSlash", count: 2, why: "the folders above a wire path or a code walk path, both written with `/` on every host (crew slice 8; `makeFoldersUnder`, ADR 0168)" },
  { file: "cli/trick-folder.ts", pattern: "splitOnSlash", count: 3, why: "`leftBehind` and `readFolderPicture` read the wire path the walk built by joining names with `/` on every host (crew slice 8), and `namedPictures` a part's picture `src`, which the schema writes with `/`" },
  { file: "bridge/tricks/scan.ts", pattern: "splitOnSlash", count: 1, why: "`isScannedFile` reads a path `walkTrickCode` built by joining names with `/` on every host (M94)" },
  { file: "bridge/tricks/code-hash.ts", pattern: "splitOnSlash", count: 1, why: "`isCodePath` reads a git tree path or a `walkTrickCode` path, both written with `/` on every host (official update)" },
  { file: "cli/trick-add.ts", pattern: "splitOnSlash", count: 2, why: "a folder inside a git repository and the paths of a git tree, which git writes with `/` on every host (M94 review 15)" },
  { file: "bridge/crew/standby-tricks.ts", pattern: "splitOnSlash", count: 3, why: "a carried trick's wire path, written with `/` on every host (crew slice 10, CREW_PROTOCOL §25), cut into its steps and folders to check them, and its top folder read" },
  { file: "bridge/changes.ts", pattern: "splitOnSlash", count: 2, why: "a path git listed in a repo, which git writes with `/` on every host, cut into names before host.path.join (M103)" },
  { file: "bridge/tricks/fetch.ts", pattern: "splitOnSlash", count: 2, why: "the paths of a fetched git tree, which git writes with `/` on every host (M94 review 15, moved from cli/trick-add.ts)" },
];

/**
 * Sites Windows DOES reach and that spec 11 left alone. They stay listed so they stay visible: each
 * one is a line to fix when a Windows spec reaches its module. Do not add to this list to get a
 * build green; read the host instead.
 */
const KNOWN_WINDOWS_GAPS: readonly Allowed[] = [
  { file: "bridge/beacon/hint.ts", pattern: "splitOnSlash", count: 1, why: "base name of a pane command, a `C:\\x\\claude.exe` keeps its folders" },
  { file: "bridge/state-engine.ts", pattern: "splitOnSlash", count: 1, why: "base name of the foreground command, same Windows gap as beacon/hint.ts" },
  { file: "cli/ssh-config.ts", pattern: "startsWithSlash", count: 1, why: "ssh Include paths are read as POSIX; crew add from a Windows lead" },
  { file: "cli/ssh-config.ts", pattern: "splitOnSlash", count: 1, why: "the same ssh Include handling" },
];

const ALLOWED: readonly Allowed[] = [...NOT_REACHED_BY_WINDOWS, ...KNOWN_WINDOWS_GAPS];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "fixtures" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    const isSource = entry.name.endsWith(".ts") || entry.name.endsWith(".tsx");
    const isTest = /\.test\.tsx?$/.test(entry.name);
    if (isSource && !isTest && entry.name !== "fixtures.ts") out.push(full);
  }
  return out;
}

/** A line that is only a comment is prose about the pattern, not a use of it. */
const isCommentLine = (line: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(line);

function hitsByFile(): Map<string, number> {
  const hits = new Map<string, number>();
  for (const top of SCANNED) {
    for (const file of sourceFiles(join(ROOT, top))) {
      const name = relative(ROOT, file).split(sep).join("/");
      if (SHIPPED_AS_TEXT.has(name)) continue;
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (isCommentLine(line)) continue;
        for (const [id, re] of Object.entries(PATTERNS)) {
          if (re.test(line)) hits.set(`${name}\t${id}`, (hits.get(`${name}\t${id}`) ?? 0) + 1);
        }
      }
    }
  }
  return hits;
}

describe("the host guard: platform-blind spellings in source Windows runs", () => {
  const hits = hitsByFile();
  const allowed = new Map(ALLOWED.map((a) => [`${a.file}\t${a.pattern}`, a.count]));

  test("no site uses one of the four spellings outside the two lists", () => {
    const unlisted = [...hits]
      .filter(([key, n]) => (allowed.get(key) ?? 0) < n)
      .map(([key, n]) => `${key.replace("\t", "  ")} x${n} (listed: ${allowed.get(key) ?? 0})`);
    expect(unlisted).toEqual([]);
  });

  test("every listed site still exists, so a fixed one leaves the list", () => {
    const stale = ALLOWED.filter((a) => (hits.get(`${a.file}\t${a.pattern}`) ?? 0) < a.count).map(
      (a) => `${a.file}  ${a.pattern} x${a.count} (found: ${hits.get(`${a.file}\t${a.pattern}`) ?? 0})`,
    );
    expect(stale).toEqual([]);
  });

  test("a list entry names a real pattern, a reason and no duplicate", () => {
    const seen = new Set<string>();
    for (const a of ALLOWED) {
      expect(Object.keys(PATTERNS)).toContain(a.pattern);
      expect(a.why.length).toBeGreaterThan(10);
      const key = `${a.file}\t${a.pattern}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  test("the binary name is written in one place, bridge/host.ts", () => {
    expect([...hits.keys()].filter((k) => k.endsWith("\tbinaryNameJoin"))).toEqual([]);
    expect(readFileSync(join(ROOT, "bridge", "host.ts"), "utf8")).toContain("collie${host.exeSuffix}");
  });

  test("the patterns catch what they name", () => {
    expect(PATTERNS.startsWithSlash.test('if (p.startsWith("/")) return;')).toBe(true);
    expect(PATTERNS.splitOnSlash.test('const base = p.split("/").pop();')).toBe(true);
    expect(PATTERNS.urlPathname.test("const f = new URL(\"./x\", import.meta.url).pathname;")).toBe(true);
    expect(PATTERNS.binaryNameJoin.test('join(root, "bin", "collie")')).toBe(true);
    expect(PATTERNS.binaryNameJoin.test('join(root, "bin", "collie.new")')).toBe(false);
    expect(PATTERNS.startsWithSlash.test('p.startsWith("//")')).toBe(false);
  });

  // A ratchet: `cli/update.ts` still builds many paths with the machine's own `join`, `dirname` and
  // `basename`. On a pinned host those mix separators with `host.path`. The count may only go down;
  // lower it here in the commit that converts a site. The target is 0 (M43 spec 05 and spec 08).
  test("cli/update.ts uses no more native path calls than it did", () => {
    const text = readFileSync(join(ROOT, "cli", "update.ts"), "utf8");
    const native = [...text.matchAll(/(?<![.\w])(?:join|dirname|basename)\(/g)].length;
    expect(native).toBeLessThanOrEqual(NATIVE_PATH_CALLS_IN_UPDATE);
  });

  // A second ratchet: a raw `process.platform` read decides for the machine it runs on, so a test
  // cannot pin `hostFor("win32")` and reach the Windows branch on Linux. `bridge/host.ts` is the one
  // place that reads it (`HOST`). Each file's count must EQUAL its allowance: a new read fails, and so
  // does a removed one until its allowance is lowered in the same commit (a file at 0 leaves the
  // list). So the allowance can only go down. The target is 0.
  test("every file reads process.platform exactly as often as its allowance says", () => {
    const reads = new Map<string, number>();
    for (const top of SCANNED) {
      for (const file of sourceFiles(join(ROOT, top))) {
        const name = relative(ROOT, file).split(sep).join("/");
        if (name === "bridge/host.ts") continue;
        const lines = readFileSync(file, "utf8").split("\n");
        const n = lines.filter((line) => !isCommentLine(line) && /\bprocess\.platform\b/.test(line)).length;
        if (n > 0) reads.set(name, n);
      }
    }
    const files = new Set([...reads.keys(), ...RAW_PLATFORM_READS.keys()]);
    const off = [...files]
      .toSorted()
      .map((name) => [name, reads.get(name) ?? 0, RAW_PLATFORM_READS.get(name) ?? 0] as const)
      .filter(([, n, allowance]) => n !== allowance)
      .map(([name, n, allowance]) =>
        n > allowance
          ? `${name}: ${n} lines read process.platform (allowed: ${allowance}). ` +
            "Read the host instead: `host.platform` from bridge/host.ts, `HOST` at the edge and a `host` parameter below it."
          : `${name}: ${n} lines read process.platform now (allowed: ${allowance}). ` +
            `Lower its entry in RAW_PLATFORM_READS in bridge/host-guard.test.ts to ${n}${n === 0 ? " (remove the entry)" : ""}.`,
      );
    expect(off).toEqual([]);
  });
});
