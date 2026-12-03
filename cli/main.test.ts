import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { HOOK_SUBVERBS } from "./hook-verbs.ts";
import { BOOTSTRAP_VERBS, bootstrapVerb, HOOK_SUBVERB_NAMES, hookVerb, loadFailure } from "./main.ts";
import { COMMANDS } from "./program.ts";

// ── THE REGRESSION PIN ───────────────────────────────────────────────────────
// `collie build` is what runs `bun install`, so everything that reaches it has to run with no
// dependencies installed at all: `scripts/collie-ctl.sh` builds the binary from source on a fresh
// `herdr plugin install` checkout, and `crew add`'s install leg runs the same from-source build on a
// checkout `git fetch` has just advanced past its `node_modules`. That invariant was live but
// unpinned, and a top-level `import { Command } from "commander"` in this module's ancestor broke it
// in the field: every such install died with `Cannot find package 'commander'` before a line of
// Collie ran.
//
// So the invariant is asserted structurally rather than by executing a build in a sandbox: walk the
// STATIC import graph from `cli/main.ts` and require every specifier in it to be a builtin or a
// repo-relative file. Dynamic `import()` edges are deliberately not followed — being behind one is
// exactly what makes a package (commander, ink, react, web-push, qrcode-terminal) safe to depend on
// here, because the specifier is only resolved if that branch runs.

const CLI = import.meta.dir;
const REPO = resolve(CLI, "..");

/** A repo file as the closure names it: relative to the repo, always `/`-separated (Windows `relative` uses `\`). */
function repoPath(file: string): string {
  return relative(REPO, file).replaceAll("\\", "/");
}

/** Resolve a relative specifier to a file on disk, tolerating an extensionless one. */
function resolveFile(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(candidate) && !candidate.endsWith("/")) return candidate;
  }
  return null;
}

interface Closure {
  /** Every repo file reachable from the entry point through static imports. */
  readonly files: readonly string[];
  /** `<importer> -> <specifier>` for every static import of something that is not a repo file. */
  readonly packages: readonly string[];
  /** A relative specifier that resolved to nothing on disk — a broken edge, reported as one. */
  readonly unresolved: readonly string[];
}

function staticClosure(entry: string): Closure {
  const transpiler = new Bun.Transpiler({ loader: "tsx" });
  const files = new Set<string>();
  const packages = new Set<string>();
  const unresolved = new Set<string>();
  const walk = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    // A data file (a `.json` profile) is a leaf: it holds no import to scan.
    if (!/\.tsx?$/u.test(file)) return;
    for (const imported of transpiler.scanImports(readFileSync(file, "utf8"))) {
      // `scanImports` reports dynamic imports too; only the static ones cost a resolution at load.
      if (imported.kind !== "import-statement") continue;
      const spec = imported.path;
      if (spec.startsWith("node:") || spec.startsWith("bun:")) continue;
      if (!spec.startsWith(".")) {
        packages.add(`${repoPath(file)} -> ${spec}`);
        continue;
      }
      const target = resolveFile(file, spec);
      if (target === null) unresolved.add(`${repoPath(file)} -> ${spec}`);
      else walk(target);
    }
  };
  walk(entry);
  return {
    files: [...files].map(repoPath),
    packages: [...packages],
    unresolved: [...unresolved],
  };
}

describe("the bare-checkout bootstrap", () => {
  const closure = staticClosure(resolve(CLI, "main.ts"));

  test("nothing on the path to `build` is a package — builtins and repo files only", () => {
    // If this fails, the named import is the one to move behind a dynamic `import()`. Do not
    // "fix" it by installing the dependency: the checkouts this protects have no node_modules.
    expect(closure.packages).toEqual([]);
  });

  test("every relative import in that closure resolves to a file", () => {
    expect(closure.unresolved).toEqual([]);
  });

  test("the closure really does reach the build and update implementations", () => {
    // Without this the assertion above would pass just as happily on an empty entry point.
    expect(closure.files).toContain("cli/build.ts");
    expect(closure.files).toContain("cli/update.ts");
    expect(closure.files).toContain("cli/lifecycle.ts");
  });

  test("the verb table is NOT in it — commander stays behind the dynamic import", () => {
    expect(closure.files).not.toContain("cli/program.ts");
  });

  test("every bootstrap verb is still declared in the table it bypasses", () => {
    const names = COMMANDS.map((c) => c.name);
    for (const verb of BOOTSTRAP_VERBS) expect(names).toContain(verb);
  });
});

describe("the pre-dispatch", () => {
  test("routes the build verb, wherever `--plain` sits", () => {
    expect(bootstrapVerb(["build"])).toBe("build");
    expect(bootstrapVerb(["--plain", "build"])).toBe("build");
    expect(bootstrapVerb(["build", "--plain"])).toBe("build");
    expect(bootstrapVerb(["_apply-update"])).toBe("_apply-update");
    expect(bootstrapVerb(["_whistle-transcribe", "/tmp/x/recording.wav"])).toBe("_whistle-transcribe");
  });

  // #392: a help request is not a build and not an update half, so it goes to the table's guard.
  test("a help request on a bootstrap verb is the table's, not the bootstrap's", () => {
    for (const argv of [["build", "--help"], ["build", "-h"], ["--plain", "_apply-update", "--help"], ["_apply-update", "--to", "v1", "-h"]]) {
      expect(bootstrapVerb(argv)).toBeNull();
    }
    expect(bootstrapVerb(["build", "--", "--help"])).toBe("build");
  });

  test("routes nothing else — every other verb is the table's", () => {
    for (const argv of [[], ["status"], ["--plain"], ["crew", "add", "nas"], ["pack", "add", "nas"], ["buildx"], [""]]) {
      expect(bootstrapVerb(argv)).toBeNull();
    }
  });

  test("a missing dependency tree is one legible line, not a module-resolution stack", () => {
    const err = new Error(`Cannot find package 'commander' from '${REPO}/cli/program.ts'`);
    expect(loadFailure(err)).toBe(
      "error: dependencies are not installed — run `collie build` (or bun install) first",
    );
    // Anything else still says what it was, rather than being mislabelled as a missing install.
    expect(loadFailure(new Error("boom"))).toBe("error: boom");
  });
});

// ── THE HOOK PATH ────────────────────────────────────────────────────────────
// A harness runs `collie beacon emit` on every prompt, tool and turn end and waits for it, so its start-up
// is paid by every session, every time. `cli/main.ts` runs the five hook verbs from `cli/hook-verbs.ts`,
// ahead of the table. The pin is the static import closure of that file, the same mechanism as above:
// no package at all (so no parser library, no `ink`, no `react`), no `.tsx` file, no module of the table,
// nothing under `cli/ui/`, and none of the CLI's update, crew, doctor, trick or docs modules.

describe("the hook path", () => {
  const closure = staticClosure(resolve(CLI, "hook-verbs.ts"));

  test("no package is loaded: no parser library, no ink, no react", () => {
    expect(closure.packages).toEqual([]);
    expect(closure.files.filter((file) => file.endsWith(".tsx"))).toEqual([]);
  });

  test("every relative import in that closure resolves to a file", () => {
    expect(closure.unresolved).toEqual([]);
  });

  test("the closure really does reach the five verbs", () => {
    for (const file of ["cli/beacon.ts", "cli/hold.ts", "cli/statusline.ts", "cli/codex-hook.ts", "cli/codex-notify.ts", "cli/context.ts"]) expect(closure.files).toContain(file);
  });

  test("the command table, the terminal renderer and the other verbs' modules are not in it", () => {
    const banned = closure.files.filter((file) => file === "cli/program.ts" || file.startsWith("cli/ui/") || /^cli\/(update|crew|doctor|trick|docs)/u.test(file) || file === "cli/hooks.ts" || file === "cli/render.ts");
    expect(banned).toEqual([]);
  });

  // One update module is allowed in the closure, by name: `bridge/update-run.ts`. `cli/sys.ts` reaches it
  // through `bridge/install-lock-file.ts`, which reads five lock helpers from it (`STALE_AFTER_MS`,
  // `LOCK_MAX_HOLD_MS`, `lockHolderAlive`, `parseUpdateLock`, `pidIsAlive`). Moving them touches the lock code
  // that the update, the install lock and the lifecycle share, so it is left for a later step. Any other
  // `bridge/update*` file, `bridge/update.ts` first of all (the updater itself, which `cli/sys.ts` used to
  // reach for two small functions that now live in `bridge/outbound-env.ts`), fails this test.
  test("no update module is in the closure but `bridge/update-run.ts`, the lock helpers' home", () => {
    expect(closure.files.filter((file) => /(^|\/)update[^/]*\.ts$/u.test(file)).toSorted()).toEqual(["bridge/update-run.ts"]);
    expect(closure.files).not.toContain("bridge/update.ts");
  });

  test("`beacon asks` is the one hook verb with a file of its own, loaded on use, and it too loads no package or terminal code", () => {
    // Statically absent from the other four verbs' closure, present once it is imported.
    expect(closure.files).not.toContain("cli/hook-asks.ts");
    expect(closure.files).not.toContain("cli/beacon-asks.ts");
    const asks = staticClosure(resolve(CLI, "hook-asks.ts"));
    expect(asks.packages).toEqual([]);
    expect(asks.unresolved).toEqual([]);
    expect(asks.files.filter((file) => file === "cli/program.ts" || file.endsWith(".tsx") || file.startsWith("cli/ui/") || /^cli\/(update|crew|doctor|trick|docs)/u.test(file))).toEqual([]);
  });

  test("the bootstrap closure above is untouched: `main.ts` reaches the hook verbs only through a dynamic import", () => {
    expect(staticClosure(resolve(CLI, "main.ts")).files).not.toContain("cli/hook-verbs.ts");
  });

  test("the names `main.ts` routes are the names the hook module runs", () => {
    expect([...HOOK_SUBVERB_NAMES]).toEqual([...HOOK_SUBVERBS]);
  });
});

describe("the hook pre-dispatch", () => {
  test("routes exactly `beacon <sub-verb> [args]`, wherever `--plain` sits", () => {
    expect(hookVerb(["beacon", "emit"])).toBe("emit");
    expect(hookVerb(["beacon", "emit", "1.31.0"])).toBe("emit");
    expect(hookVerb(["beacon", "emit", "codex", "{}"])).toBe("emit");
    expect(hookVerb(["--plain", "beacon", "hold", "claude:1"])).toBe("hold");
    expect(hookVerb(["beacon", "asks"])).toBe("asks");
    expect(hookVerb(["beacon", "statusline", "ZW5jb2RlZA", "--plain"])).toBe("statusline");
    expect(hookVerb(["beacon", "codex-hook"])).toBe("codex-hook");
  });

  test("a bare `beacon`, a misspelt sub-verb, a help request, a `--` and every other verb are the table's", () => {
    for (const argv of [[], ["beacon"], ["beacon", "emmit"], ["beacon", "emit", "--help"], ["beacon", "hold", "-h"], ["beacon", "--help"], ["beacon", "emit", "--", "x"], ["--instance", "collie-x", "beacon", "emit"], ["Beacon", "emit"], ["status"], ["hooks", "install"], ["emit"]]) {
      expect(hookVerb(argv)).toBeNull();
    }
  });
});
