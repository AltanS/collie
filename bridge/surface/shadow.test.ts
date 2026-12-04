// Surface shadow mode (M56 spec 04) against a fake multiplexer: the read, the fold, the comparison
// with the old verdict, the journal line and the counters. No process runs: the version reader is
// injected and the screens are the committed pane fixtures.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadProfiles } from "../../web/src/lib/surface/profile.ts";
import { loadConfig } from "../config.ts";
import type { MuxAdapter, MuxGrid, MuxGridRequest, MuxOutcome, MuxPane } from "../mux/types.ts";
import { StateEngine } from "../state-engine.ts";
import { guard, paneCanSteer, SURFACE_OFF_TEXT, surfaceRoute } from "../server.ts";
import type { AgentView } from "../types.ts";
import { askOf, frameImageKey } from "../../web/src/lib/surface/surface.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { rowText } from "../../web/src/lib/surface/frame.ts";
import { hostFor } from "../host.ts";
import { createPaneVersion } from "../pane-binary.ts";
import { VersionCache } from "./binary-version.ts";
import { SurfaceLedger } from "./counters.ts";
import { DISAGREE_REPEAT_MS, DISAGREE_TAG, SurfaceShadow, freeOnOldAxis, maskSurface, surfaceRouteBody } from "./shadow.ts";

const PANES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
const screen = (name: string): string => readFileSync(join(PANES, name), "utf8");

const IDLE = "claude-lab--idle-after-turn--w82.txt";
const PERMISSION = "claude-lab--permission-bash--w82.txt";
/** The /usage panel over a live box: a strong cue no reader lifts. (The rating survey stood here until
 *  2026-10-19, when it became a notice, ADR 0109.) */
const PANEL = "claude--v2301-usage-panel-over-box--w82.txt";
/** A live box under a statusline that prints numbered rows: the Surface reads it free, the old reader a block
 *  (ADR 0048 step 4). Claude Code's agents screen stood here until 2026-12-01, when the Surface began to read a
 *  box with another screen's row under it (`otherScreens`) as unreadable. */
const DISAGREES = "claude-lab--statusline-numbered-rows--w82.txt";
/** The harness id the fixtures were captured under; the profile is picked by it. Test files are
 *  outside the surface code's name ban (no-harness-names.test.ts). */
const HARNESS = "claude";

class FakeMux {
  screens = new Map<string, { text: string; revision: number }>();
  reads: { paneId: string; request: MuxGridRequest }[] = [];
  failing = new Set<string>();
  set(paneId: string, name: string, revision: number): void {
    this.screens.set(paneId, { text: screen(name), revision });
  }
  readGrid = async (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    this.reads.push({ paneId, request });
    const s = this.screens.get(paneId);
    if (s === undefined || this.failing.has(paneId)) return { ok: false, reason: "gone", detail: "no such pane" };
    return { ok: true, value: { paneId, text: s.text, truncated: false, revision: s.revision } };
  };
}

function agent(paneId: string, harness = HARNESS): AgentView {
  return { paneId, workspaceId: "w1", workspaceLabel: "one", workspaceNumber: 1, tabId: "w1:t1", agent: harness, status: "idle", cwd: "/x", focused: false };
}

function rig(binaryVersion = "2.1.296") {
  const mux = new FakeMux();
  const lines: string[] = [];
  let clock = 1_000_000;
  let versionReads = 0;
  const shadow = new SurfaceShadow({
    mux,
    pollMs: 1000,
    log: (line) => lines.push(line),
    now: () => clock,
    version: async () => {
      versionReads++;
      return binaryVersion;
    },
  });
  return {
    mux,
    lines,
    shadow,
    tick: (ms: number) => (clock += ms),
    versionReads: () => versionReads,
  };
}

describe("surface shadow", () => {
  test("reads the viewport and serves the Surface of an idle box as free, with no journal line", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 7);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.mux.reads[0]!.request).toEqual({ scope: "viewport", lines: 120, styling: "preserve" });
    expect(r.shadow.surfaceOf("w1:p1")).toEqual({ revision: 7, turn: "idle", modal: "none", composer: "empty" });
    expect(r.lines).toEqual([]);
    const counters = r.shadow.report().counters[`${HARNESS}@2.1.296`]!;
    expect(counters).toEqual({ observed: 1, free: 1, unknown: {}, modal: {}, disagreements: 0 });
  });

  test("says a Stop has a key only for a pane read under a profile with an interrupt key (M68)", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 7);
    r.mux.set("w1:p2", IDLE, 7);
    expect(r.shadow.canStopOf("w1:p1")).toBe(false); // not read yet
    await r.shadow.observe([agent("w1:p1"), agent("w1:p2", "no-such-harness")]);
    expect(r.shadow.canStopOf("w1:p1")).toBe(true);
    expect(r.shadow.canStopOf("w1:p2")).toBe(false); // no profile
    expect(r.shadow.canStopOf("w1:p9")).toBe(false); // unknown pane
  });

  test("names a file mention only for a pane read under a profile with a mention block (ADR 0203, 0208)", async () => {
    const r = rig("18.6.1");
    r.mux.set("w1:p1", "omp--v18-6-1-stop-returned--w119.txt", 3);
    r.mux.set("w1:p2", IDLE, 7);
    r.mux.set("w1:p3", IDLE, 7);
    expect(r.shadow.mentionOf("w1:p1")).toBeNull(); // not read yet
    await r.shadow.observe([agent("w1:p1", "omp"), agent("w1:p2"), agent("w1:p3", "no-such-harness")]);
    expect(r.shadow.mentionOf("w1:p1")).toMatchObject({ lead: "@", quote: null, end: "submit" });
    expect(r.shadow.mentionOf("w1:p2")).toMatchObject({ lead: "@", quote: "double", end: "space" }); // Claude Code (ADR 0208)
    expect(r.shadow.mentionOf("w1:p3")).toBeNull(); // no profile
    expect(r.shadow.mentionOf("w1:p9")).toBeNull(); // unknown pane
  });

  test("answers the newest read's input box, when it was read and its turn, for queued sends (ADR 0122)", async () => {
    const r = rig("18.6.1");
    r.mux.set("w1:p1", "omp--v18-6-1-stop-returned--w119.txt", 3);
    r.mux.set("w1:p2", "omp--v18-6-1-queued-before-stop--w119.txt", 3);
    expect(r.shadow.boxOf("w1:p1")).toBeNull(); // not read yet
    await r.shadow.observe([agent("w1:p1", "omp"), agent("w1:p2", "omp")]);
    // These two captures were saved as plain text, so the reads carry no styling.
    expect(r.shadow.boxOf("w1:p1")).toEqual({ box: "second message", at: 1_000_000, turn: "idle", plain: true });
    expect(r.shadow.boxOf("w1:p2")).toEqual({ box: "", at: 1_000_000, turn: "running", plain: true });
    // A read the multiplexer could not take has no box: it says nothing about the text.
    r.mux.failing.add("w1:p1");
    r.tick(1_000);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.boxOf("w1:p1")).toMatchObject({ box: null, at: 1_001_000 });
  });

  test("says no Stop when the range the version borrows is revoked, as StopService would refuse it (M68)", async () => {
    const profile = loadProfiles().get(HARNESS)!;
    const saved = profile.versions;
    try {
      // A version above every range borrows the nearest older one: the status reads provisional, the range revoked.
      Object.assign(profile, { versions: saved.map((range) => ({ ...range, status: "revoked" })) });
      const r = rig("99.0.0");
      r.mux.set("w1:p1", IDLE, 7);
      await r.shadow.observe([agent("w1:p1")]);
      expect(r.shadow.report().panes[0]!.status).toBe("provisional");
      expect(r.shadow.canStopOf("w1:p1")).toBe(false);
    } finally {
      Object.assign(profile, { versions: saved });
    }
  });

  test("lifts a permission dialog as an ask and counts it by kind", async () => {
    const r = rig();
    r.mux.set("w1:p1", PERMISSION, 3);
    await r.shadow.observe([agent("w1:p1")]);
    const surface = r.shadow.surfaceOf("w1:p1")!;
    expect(askOf(surface.modal)?.kind).toBe("permission");
    expect(r.shadow.report().counters[`${HARNESS}@2.1.296`]!.modal).toEqual({ permission: 1 });
    expect(r.lines).toEqual([]);
  });

  // M78 spec 07: herdr-core hands a plain screen and reports pi `working` while its question waits.
  test("pi's question on a plain read is an ask on screen, and the poll lifts the working pane to blocked", async () => {
    const r = rig("1.3.0");
    r.mux.set("t5", "pi--v130-core-question--w120.txt", 0);
    const pi = { ...agent("t5", "pi"), status: "working" as const };
    await r.shadow.observe([pi]);
    const ask = askOf(r.shadow.surfaceOf("t5")!.modal);
    expect(ask?.kind).toBe("question");
    expect(ask?.options.map((option) => option.label)).toEqual(["Red", "Green", "Blue", "Cancel"]);
    expect(r.shadow.askOnScreen("t5")).toBe(true);

    const core: MuxPane = { paneId: "t5", spaceId: "w1", spaceLabel: "one", spaceNumber: 1, tabId: "w1:t1", agent: "pi", status: "working", cwd: "/x", focused: false, alive: true };
    const herd: Pick<MuxAdapter, "snapshot"> = { snapshot: async () => ({ panes: [core], spaces: [], tabs: [] }) };
    // SAFETY: a poll of a pi pane reaches `snapshot` alone (the session-name scrape reads Claude and
    // Muse panes only), so the members this stub leaves out are never called.
    const engine = new StateEngine(herd as MuxAdapter, 1000);
    engine.liftScreenAsks((paneId) => r.shadow.askOnScreen(paneId));
    await engine["poll"]();
    expect(engine.current().agents[0]!.status).toBe("blocked");
  });

  test("no ask on screen: an idle box and a pane never read lift nothing", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 1);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.askOnScreen("w1:p1")).toBe(false);
    expect(r.shadow.askOnScreen("w1:p9")).toBe(false);
  });

  test("a strong cue no reader lifted reads unreadable and is counted", async () => {
    const r = rig();
    r.mux.set("w1:p1", PANEL, 3);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.surfaceOf("w1:p1")!.modal).toBe("unreadable");
    expect(r.shadow.report().counters[`${HARNESS}@2.1.296`]!.modal).toEqual({ unreadable: 1 });
  });

  test("a disagreement writes one journal line with the verdicts and a cluster hash, never the rows", async () => {
    const r = rig();
    r.mux.set("w1:p1", DISAGREES, 11);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.lines).toHaveLength(1);
    const line = r.lines[0]!;
    expect(line).toContain(DISAGREE_TAG);
    expect(line).toContain("pane=w1:p1");
    expect(line).toContain("rev=11");
    expect(line).toContain("new=free");
    expect(line).toContain("old=not-free");
    expect(line).toContain(`harness=${HARNESS} version=2.1.296`);
    expect(line).toMatch(/reason=\S+/);
    expect(line).toMatch(/cluster=[0-9a-f]{14}\b/);
    // No screen text reaches the journal: no word of the fixture's rows is in the line.
    const words = new Set(screen(DISAGREES).split(/[^A-Za-z]+/).filter((w) => w.length >= 5));
    const ours = new Set(["surface", "shadow", "disagree", "draft", "empty", HARNESS]);
    expect([...words].filter((word) => line.includes(word) && !ours.has(word.toLowerCase()))).toEqual([]);
    expect(r.shadow.report().counters[`${HARNESS}@2.1.296`]!.disagreements).toBe(1);
  });

  test("with the comparison off (the Send Protocol on, M56 spec 06) the same screen counts and logs no disagreement", async () => {
    const lines: string[] = [];
    const mux = new FakeMux();
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: (line) => lines.push(line), now: () => 1_000_000, version: async () => "2.1.296", compare: false });
    mux.set("w1:p1", DISAGREES, 11);
    await shadow.observe([agent("w1:p1")]);
    expect(lines).toEqual([]);
    expect(shadow.report().counters[`${HARNESS}@2.1.296`]).toMatchObject({ observed: 1, disagreements: 0 });
    expect(shadow.surfaceOf("w1:p1")).toBeDefined();
  });

  test("cachedVersion answers the version cache and never starts a binary read (1.27.4)", async () => {
    let reads = 0;
    let found: string | null = "2.1.296";
    const mux = new FakeMux();
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => {}, now: () => 1_000_000, compare: false, version: async () => {
      reads++;
      return found;
    } });
    expect(shadow.cachedVersion("w1:p1", HARNESS)).toBeNull();
    expect(reads).toBe(0);
    mux.set("w1:p1", DISAGREES, 11);
    await shadow.observe([agent("w1:p1")]);
    expect(reads).toBe(1);
    expect(shadow.cachedVersion("w1:p1", HARNESS)).toBe("2.1.296");
    expect(reads).toBe(1);
    // An agent with no profile has no version.
    expect(shadow.cachedVersion("w1:p1", "no-such-agent")).toBeNull();
    // A binary read that found no version reads as null, never "unread".
    found = null;
    const unread = new SurfaceShadow({ mux, pollMs: 1000, log: () => {}, now: () => 1_000_000, compare: false, version: async () => found });
    await unread.observe([agent("w1:p1")]);
    expect(unread.cachedVersion("w1:p1", HARNESS)).toBeNull();
  });

  test("the version read is told which pane it is for, so a binary off the login PATH is still found (N9)", async () => {
    // The send path reads the pane's own program (bridge/pane-binary.ts). A binary the login PATH does
    // not hold answers only that read: a reader that is never told the pane finds no version, and every
    // trouble row and report from a pane with no send named the agent `@-`.
    const asked: (string | undefined)[] = [];
    const mux = new FakeMux();
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => {}, now: () => 1_000_000, compare: false, version: async (_profile, paneId) => {
      asked.push(paneId);
      return paneId === "w1:p1" ? "2.1.296" : null;
    } });
    mux.set("w1:p1", DISAGREES, 11);
    await shadow.observe([agent("w1:p1")]);
    expect(asked).toEqual(["w1:p1"]);
    expect(shadow.cachedVersion("w1:p1", HARNESS)).toBe("2.1.296");
    expect(shadow.counterKeyOf("w1:p1")).toMatchObject({ version: "2.1.296" });
  });

  test("two panes of one agent from two installs each keep their own version, one probe per file", async () => {
    // The wiring of index.ts: the pane-aware reader over the send path's cache, which keys a read by the
    // program file, its mtime and its size. The pane's foreground program is the only thing that differs.
    const probes: string[] = [];
    const cache = new VersionCache(
      (_profile, pane) => {
        probes.push(pane?.[0] ?? "PATH");
        return Promise.resolve(pane?.[0] === "/nvm/bin/claude" ? "2.1.300" : pane?.[0] === "/usr/local/bin/claude" ? "2.1.301" : null);
      },
      () => 1_000_000,
      4_000,
      () => ({ mtimeMs: 1, size: 1 }),
    );
    const programOf = (paneId: string): string => (paneId === "w1:p1" ? "/nvm/bin/claude" : "/usr/local/bin/claude");
    const binaries = new Map([...loadProfiles().values()].map((profile) => [profile.identity.binary.toLowerCase(), profile.id]));
    const paneVersion = createPaneVersion({ versions: cache, binaries: () => binaries, host: hostFor("linux") });
    const foreground = (paneId: string) => Promise.resolve({ ok: true as const, value: [{ argv: [programOf(paneId)] }] });
    let clock = 1_000_000;
    const mux = new FakeMux();
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => {}, now: () => clock, compare: false, version: async (profile, paneId) => (await paneVersion(profile, paneId, foreground)).version });
    mux.set("w1:p1", DISAGREES, 11);
    mux.set("w1:p2", DISAGREES, 11);
    for (let round = 0; round < 3; round++) {
      await shadow.observe([agent("w1:p1"), agent("w1:p2")]);
      await shadow.observe([agent("w1:p2"), agent("w1:p1")]);
      clock += 1_000;
    }
    expect(shadow.cachedVersion("w1:p1", HARNESS)).toBe("2.1.300");
    expect(shadow.cachedVersion("w1:p2", HARNESS)).toBe("2.1.301");
    expect(shadow.counterKeyOf("w1:p1")).toMatchObject({ version: "2.1.300" });
    expect(shadow.counterKeyOf("w1:p2")).toMatchObject({ version: "2.1.301" });
    expect(probes.toSorted()).toEqual(["/nvm/bin/claude", "/usr/local/bin/claude"]);
    // A pane that closed takes its version with it.
    await shadow.observe([agent("w1:p2")]);
    expect(shadow.cachedVersion("w1:p1", HARNESS)).toBeNull();
    expect(shadow.cachedVersion("w1:p2", HARNESS)).toBe("2.1.301");
  });

  test("the same revision is counted and logged once, however many polls see it", async () => {
    const r = rig();
    r.mux.set("w1:p1", DISAGREES, 11);
    for (let i = 0; i < 5; i++) {
      await r.shadow.observe([agent("w1:p1")]);
      r.tick(1000);
    }
    expect(r.lines).toHaveLength(1);
    expect(r.shadow.report().counters[`${HARNESS}@2.1.296`]!.observed).toBe(1);
    expect(r.mux.reads).toHaveLength(5);
  });

  test("a multiplexer whose revision is a stub 0 still counts each new screen once", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 0);
    await r.shadow.observe([agent("w1:p1")]);
    await r.shadow.observe([agent("w1:p1")]);
    r.mux.set("w1:p1", PERMISSION, 0);
    await r.shadow.observe([agent("w1:p1")]);
    const counters = r.shadow.report().counters[`${HARNESS}@2.1.296`]!;
    expect(counters.observed).toBe(2);
    expect(counters.modal).toEqual({ permission: 1 });
  });

  test("one class repeats on a pane at most once a minute; the counters count every read", async () => {
    const r = rig();
    for (let rev = 1; rev <= 4; rev++) {
      r.mux.set("w1:p1", DISAGREES, rev);
      await r.shadow.observe([agent("w1:p1")]);
      r.tick(1000);
    }
    expect(r.lines).toHaveLength(1);
    expect(r.shadow.report().counters[`${HARNESS}@2.1.296`]!.disagreements).toBe(4);
    r.tick(DISAGREE_REPEAT_MS);
    r.mux.set("w1:p1", DISAGREES, 5);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.lines).toHaveLength(2);
  });

  test("a pane that cannot be read is unreachable and never free", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 2);
    await r.shadow.observe([agent("w1:p1")]);
    r.mux.failing.add("w1:p1");
    r.tick(1000);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "unreachable", modal: "unknown" });
  });

  test("a poll that lands during a slow read ticks, and a read older than two polls goes stale", async () => {
    const mux = new FakeMux();
    mux.set("w1:p1", IDLE, 2);
    let clock = 0;
    let release: () => void = () => {};
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => {}, now: () => clock, version: async () => "2.1.296" });
    await shadow.observe([agent("w1:p1")]);
    expect(shadow.surfaceOf("w1:p1")!.composer).toBe("empty");
    const slow = mux.readGrid;
    mux.readGrid = (paneId, request) => new Promise((resolve) => (release = () => void slow(paneId, request).then(resolve)));
    clock = 1000;
    const first = shadow.observe([agent("w1:p1")]);
    await Promise.resolve();
    clock = 4000;
    await shadow.observe([agent("w1:p1")]);
    expect(shadow.surfaceOf("w1:p1")).toEqual({ revision: 2, turn: "unknown", modal: "unknown", composer: "unknown", reason: "stale" });
    release();
    await first;
  });

  test("a harness with no profile reads unknown with no version, under its own counter", async () => {
    const r = rig();
    r.mux.set("w1:p2", "codex--fresh-idle.txt", 1);
    // Codex has a profile since M56 spec 13, so its screen stands in here for a harness with none.
    await r.shadow.observe([agent("w1:p2", "nothing-known")]);
    expect(r.shadow.surfaceOf("w1:p2")).toMatchObject({ modal: "unknown", composer: "unknown" });
    expect(Object.keys(r.shadow.report().counters)).toEqual(["nothing-known@-"]);
    expect(r.versionReads()).toBe(0);
  });

  test("asks the version once per pane and forgets panes that are gone", async () => {
    // Once per pane, not per profile: two panes may run two installs. The reader's own cache keys the
    // probe by the program file, so one file is still probed once (the two-installs test above).
    const r = rig();
    r.mux.set("w1:p1", IDLE, 1);
    r.mux.set("w1:p3", IDLE, 1);
    await r.shadow.observe([agent("w1:p1"), agent("w1:p3")]);
    expect(r.versionReads()).toBe(2);
    await r.shadow.observe([agent("w1:p1"), agent("w1:p3")]);
    expect(r.versionReads()).toBe(2);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.surfaceOf("w1:p3")).toBeUndefined();
    expect(r.shadow.report().panes.map((p) => p.pane)).toEqual(["w1:p1"]);
    await r.shadow.observe([agent("w1:p1"), agent("w1:p3")]);
    expect(r.versionReads()).toBe(3);
  });

  test("never throws when a read rejects", async () => {
    const r = rig();
    r.mux.readGrid = async () => {
      throw new Error("socket closed");
    };
    await expect(r.shadow.observe([agent("w1:p1")])).resolves.toBeUndefined();
  });
});

describe("surface shadow: a box proven stale (2026-10-25)", () => {
  const STALE = "omp--v18-6-1-stale-frame-below-live--w120.txt";
  /** The key of the stale capture's bottom frame (rows 38-39), as the Send Protocol names it. */
  const staleKey = (): string => frameImageKey(splitLines(parseAnsi(screen(STALE))).map((row) => rowText(row)), 38, 39);

  test("the Surface carries staleFrame while reads show the same rows, and loses it at the first read that shows others", async () => {
    const r = rig("18.6.1");
    r.mux.set("w1:p1", STALE, 3);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBeUndefined();
    r.shadow.markStale("w1:p1", staleKey());
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBe(true);
    // The same rows on a later read keep the mark.
    r.tick(1000);
    r.mux.set("w1:p1", STALE, 4);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBe(true);
    // The screen is drawn again and shows other rows: the mark goes, and does not come back with the old rows.
    r.tick(1000);
    r.mux.set("w1:p1", "omp--fresh-idle.txt", 5);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBeUndefined();
    r.tick(1000);
    r.mux.set("w1:p1", STALE, 6);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBeUndefined();
  });

  test("a mark for rows the newest read does not show, or for a pane never read, marks nothing", async () => {
    const r = rig("18.6.1");
    r.shadow.markStale("w1:p1", staleKey());
    r.mux.set("w1:p1", STALE, 3);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBeUndefined();
    r.shadow.markStale("w1:p1", "another-image");
    expect(r.shadow.surfaceOf("w1:p1")?.staleFrame).toBeUndefined();
  });
});

describe("the old verdict's axis", () => {
  test("a draft and a running turn agree with the old reader; a modal or a lost box does not", () => {
    expect(freeOnOldAxis({ revision: 1, turn: "running", modal: "none", composer: "empty" })).toBe(true);
    expect(freeOnOldAxis({ revision: 1, turn: "idle", modal: "none", composer: "draft" })).toBe(true);
    expect(freeOnOldAxis({ revision: 1, turn: "idle", modal: "unreadable", composer: "empty" })).toBe(false);
    expect(freeOnOldAxis({ revision: 1, turn: "unknown", modal: "unknown", composer: "unknown", reason: "no-match" })).toBe(false);
  });
});

describe("the debug route body", () => {
  test("one pane with its counters, every pane without a pane, 404 for a pane not read", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 4);
    await r.shadow.observe([agent("w1:p1")]);
    const one = surfaceRouteBody(r.shadow, "w1:p1", false);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ pane: "w1:p1", version: "2.1.296", status: "verified", surface: { revision: 4 }, counters: { observed: 1, free: 1 } });
    const all = surfaceRouteBody(r.shadow, null, false);
    expect(all.status).toBe(200);
    // SAFETY: a 200 with no pane asked is `{ panes, counters }` (surfaceRouteBody); the length check reads it.
    expect((all.body as { panes: unknown[] }).panes).toHaveLength(1);
    expect(surfaceRouteBody(r.shadow, "w9:p9", false).status).toBe(404);
  });

  test("the mask covers an ask's option labels and nothing else", () => {
    const ask = { id: "ask-1", kind: "permission" as const, options: [{ id: "1", label: "Yes, run password=placeholder1" }], channel: "keys" as const, hash: "0" };
    const masked = maskSurface({ revision: 1, turn: "idle", modal: { ask }, composer: "empty" });
    expect(askOf(masked.modal)?.options[0]?.label).not.toContain("placeholder1");
    expect(askOf(masked.modal)?.options[0]?.label).toContain("password=");
    const plain = { revision: 1, turn: "idle", modal: "none", composer: "empty" } as const;
    expect(maskSurface(plain)).toBe(plain);
  });
});

describe("the debug route", () => {
  // The handler in server.ts runs inside Bun.serve: the gate, then the session, then `surfaceRoute`.
  // The gate and `surfaceRoute` are run here for real; the order in the handler is read off the source,
  // as server.test.ts does for the other routes inside Bun.serve.
  const config = loadConfig({ COLLIE_STATE_DIR: "/nonexistent-m56-surface-state" });
  const gate = {
    enforced: () => true,
    resolve: (token: string | null) => (token === "tok-phone" ? { label: "phone" } : null),
  };
  const request = (headers: Record<string, string>): Request =>
    new Request("http://collie.invalid/api/surface?pane=w1:p1", { headers: { host: "127.0.0.1:8787", ...headers } });

  test("is token-gated as a read: no token or a wrong one is a 403, the paired token passes", async () => {
    const none = guard(request({}), config, "read", gate);
    expect(none?.status).toBe(403);
    expect(await none!.text()).toBe("device not paired");
    expect(guard(request({ authorization: "Bearer tok-other" }), config, "read", gate)?.status).toBe(403);
    expect(guard(request({ authorization: "Bearer tok-phone" }), config, "read", gate)).toBeNull();
  });

  test("the handler gates first, then resolves the session, then answers through surfaceRoute", () => {
    const src = readFileSync(join(import.meta.dir, "..", "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/surface" && req.method === "GET") {');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, src.indexOf("\n      }\n", at));
    const gateAt = block.indexOf('const denied = guard(req, cfg, "read", pairingGate);');
    const deniedAt = block.indexOf("if (denied) return denied;");
    const sessionAt = block.indexOf("localRuntime(");
    const answerAt = block.indexOf("return surfaceRoute(rt.surface,");
    expect(gateAt).toBeGreaterThan(0);
    expect(deniedAt).toBeGreaterThan(gateAt);
    expect(sessionAt).toBeGreaterThan(deniedAt);
    expect(answerAt).toBeGreaterThan(sessionAt);
  });

  test("with the mode off the route is a 404 that says why", async () => {
    const off = surfaceRoute(undefined, "w1:p1", false, null);
    expect(off.status).toBe(404);
    expect(await off.text()).toBe(SURFACE_OFF_TEXT);
    expect(SURFACE_OFF_TEXT).toContain("COLLIE_SURFACE_SHADOW=1");
  });

  test("with the mode on it answers the shadow's body as JSON, and a pane not read is a 404", async () => {
    const r = rig();
    r.mux.set("w1:p1", IDLE, 4);
    await r.shadow.observe([agent("w1:p1")]);
    const on = surfaceRoute(r.shadow, "w1:p1", false, null);
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ pane: "w1:p1", surface: { revision: 4, modal: "none" } });
    expect(surfaceRoute(r.shadow, "w9:p9", false, null).status).toBe(404);
  });
});

describe("surface shadow: the persisted counters (M56 spec 09)", () => {
  test("every new read lands in the ledger under harness, version, profile and status; an unknown one files its cluster hash", async () => {
    const state = mkdtempSync(join(tmpdir(), "collie-shadow-ledger-"));
    try {
      const ledger = new SurfaceLedger(state, { now: () => 1_000_000, warn: () => undefined });
      const mux = new FakeMux();
      const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => undefined, now: () => 1_000_000, version: async () => "2.1.296", ledger });
      mux.set("w1:p1", IDLE, 1);
      await shadow.observe([agent("w1:p1")]);
      // The same screen again is not a new read: counted once.
      await shadow.observe([agent("w1:p1")]);
      mux.set("w1:p1", PERMISSION, 2);
      await shadow.observe([agent("w1:p1")]);
      expect(ledger.rows()).toMatchObject([{ harness: HARNESS, version: "2.1.296", profileId: HARNESS, free: 1, modal: { permission: 1 } }]);
      // A pane of a harness with no profile counts under `-` for its profile and status.
      mux.set("w1:p2", IDLE, 3);
      await shadow.observe([agent("w1:p2", "nothing-known")]);
      const unknown = ledger.rows().find((row) => row.harness === "nothing-known");
      expect(unknown).toMatchObject({ version: "-", profileId: "-", status: "-" });
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  });

  test("both names a multiplexer reports for a harness file under its profile id (M56 spec 14 review)", async () => {
    const state = mkdtempSync(join(tmpdir(), "collie-shadow-alias-"));
    try {
      const ledger = new SurfaceLedger(state, { now: () => 1_000_000, warn: () => undefined });
      const mux = new FakeMux();
      const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => undefined, now: () => 1_000_000, version: async () => "1.1.17", ledger });
      mux.set("w1:p1", "agy--fresh-idle.txt", 1);
      mux.set("w1:p2", "agy--fresh-idle.txt", 2);
      await shadow.observe([agent("w1:p1", "agy"), agent("w1:p2", "antigravity")]);
      expect(ledger.rows()).toMatchObject([{ harness: "agy", version: "1.1.17", profileId: "agy", free: 2 }]);
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  });

  test("a ledger that throws leaves the Surface as it was", async () => {
    const mux = new FakeMux();
    const broken = {
      read: () => {
        throw new Error("disk full");
      },
    };
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => undefined, now: () => 1_000_000, version: async () => "2.1.296", ledger: broken });
    mux.set("w1:p1", IDLE, 1);
    await shadow.observe([agent("w1:p1")]);
    expect(shadow.surfaceOf("w1:p1")).toEqual({ revision: 1, turn: "idle", modal: "none", composer: "empty" });
  });
});

// M69: the pane view's `canSteer`, from the shadow's own read of the pane's profile and version.
describe("canSteer (M69)", () => {
  const PI_RUNNING = "pi--v130-steer-typed--w120.txt";
  const steerRig = (versions: Record<string, string | null>) => {
    const mux = new FakeMux();
    const shadow = new SurfaceShadow({ mux, pollMs: 1000, log: () => undefined, now: () => 1_000_000, version: async (profile) => versions[profile.id] ?? null });
    return { mux, shadow };
  };

  test("pi 1.3.0 in a running turn can be steered; Claude cannot; nothing before the first read", async () => {
    const { mux, shadow } = steerRig({ pi: "1.3.0", claude: "2.1.296" });
    expect(shadow.canSteer("w1:p1")).toBe(false);
    mux.set("w1:p1", PI_RUNNING, 1);
    mux.set("w1:p2", IDLE, 1);
    await shadow.observe([agent("w1:p1", "pi"), agent("w1:p2", "claude")]);
    expect(shadow.surfaceOf("w1:p1")?.turn).toBe("running");
    expect(shadow.canSteer("w1:p1")).toBe(true);
    expect(shadow.canSteer("w1:p2")).toBe(false);
  });

  test("a pi binary whose version could not be read is not steered", async () => {
    const { mux, shadow } = steerRig({ pi: null });
    mux.set("w1:p1", PI_RUNNING, 1);
    await shadow.observe([agent("w1:p1", "pi")]);
    expect(shadow.canSteer("w1:p1")).toBe(false);
  });

  test("the serialiser marks a screen pane with a Send Protocol only, never a program's (durable) pane", () => {
    const yes = { canSteer: () => true };
    expect(paneCanSteer({ send: {}, surface: yes }, "w1:p1")).toBe(true);
    expect(paneCanSteer({ send: {}, driver: {}, surface: yes }, "w1:p1")).toBe(false);
    expect(paneCanSteer({ surface: yes }, "w1:p1")).toBe(false);
    expect(paneCanSteer({ send: {}, surface: { canSteer: () => false } }, "w1:p1")).toBe(false);
    expect(paneCanSteer({ send: {} }, "w1:p1")).toBe(false);
  });
});

describe("surface shadow: a suggestion a probe proved (issue 854)", () => {
  const DARK = "omp--v18-22-0-suggestion-dark--w120.txt";
  const LIGHT = "omp--v18-22-0-suggestion-light--w120.txt";
  const UNDER_TYPED = "omp--v18-22-0-suggestion-under-typed-dark--w120.txt";
  const DIM_DARK = "rgb(95,102,115)";
  const SURFACE = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface");
  const capture = (name: string): string => readFileSync(join(SURFACE, name), "utf8");
  const show = (r: ReturnType<typeof rig>, name: string, revision: number): void => void r.mux.screens.set("w1:p1", { text: capture(name), revision });

  test("the box reads empty while it shows the proven words in the proven colour, and the mark goes at the first other box", async () => {
    const r = rig("18.22.0");
    show(r, DARK, 3);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
    expect(r.shadow.boxOf("w1:p1")?.box).toBe("Mountains.");
    r.shadow.markSuggestion("w1:p1", { text: "Mountains.", ink: DIM_DARK });
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "empty" });
    expect(r.shadow.boxOf("w1:p1")?.box).toBe("");
    r.tick(1000);
    show(r, DARK, 4);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "empty" });
    // A typed head before the same words: a real draft, and the mark goes for good.
    r.tick(1000);
    show(r, UNDER_TYPED, 5);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
    r.tick(1000);
    show(r, DARK, 6);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
  });

  test("the same words in another colour are no proven suggestion", async () => {
    const r = rig("18.22.0");
    show(r, LIGHT, 3);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    r.shadow.markSuggestion("w1:p1", { text: "Mountains.", ink: DIM_DARK });
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
    expect(r.shadow.boxOf("w1:p1")?.box).toBe("Mountains.");
  });

  test("the words typed in the typed colour stay a draft", async () => {
    const r = rig("18.22.0");
    const typed = capture(DARK).replace("\u001b[38;2;95;102;115mMountains.", "\u001b[38;2;229;229;231mMountains.");
    expect(typed).not.toBe(capture(DARK));
    r.mux.screens.set("w1:p1", { text: typed, revision: 3 });
    await r.shadow.observe([agent("w1:p1", "omp")]);
    r.shadow.markSuggestion("w1:p1", { text: "Mountains.", ink: DIM_DARK });
    expect(r.shadow.surfaceOf("w1:p1")).toMatchObject({ composer: "draft" });
  });
});

// The harness's own prompt suggestion in an empty box rides on the pane (ADR 0200): the shadow's read of the
// pane finds it, and no read is made for it.
describe("ghostOf: the suggestion in an empty box", () => {
  test("reads the grey suggestion of a real Claude screen, from the poll's own read", async () => {
    const r = rig();
    r.mux.set("w1:p1", "claude--ghost-suggestion.txt", 3);
    r.mux.set("w1:p2", "claude--done.txt", 3);
    r.mux.set("w1:p3", "claude--v2317-next-steps-suggestions-empty-box--w100.txt", 3);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull(); // not read yet
    await r.shadow.observe([agent("w1:p1"), agent("w1:p2"), agent("w1:p3")]);
    expect(r.shadow.ghostOf("w1:p1")).toBe("fix it");
    expect(r.shadow.ghostOf("w1:p2")).toBe("cat hello.txt to verify");
    expect(r.shadow.ghostOf("w1:p3")).toBe("Add unit tests for parse_csv_line covering quoted commas, doubled quotes, and empty fields.");
    // One read per pane per poll, and nothing for the suggestion.
    expect(r.mux.reads).toHaveLength(3);
  });

  test("a draft a person typed, an empty box and a pane that cannot be read give none", async () => {
    const r = rig();
    r.mux.set("w1:p1", "claude--ghost-typed-over.txt", 3);
    r.mux.set("w1:p2", "claude--v2301-idle-after-turn--w100.txt", 3);
    r.mux.set("w1:p3", PERMISSION, 3);
    await r.shadow.observe([agent("w1:p1"), agent("w1:p2"), agent("w1:p3"), agent("w1:p4")]);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull();
    expect(r.shadow.ghostOf("w1:p2")).toBeNull();
    expect(r.shadow.ghostOf("w1:p3")).toBeNull();
    expect(r.shadow.ghostOf("w1:p4")).toBeNull();
  });

  test("a harness whose profile names no free-text suggestion gives none", async () => {
    const r = rig("2.1.296");
    r.mux.set("w1:p1", "claude--ghost-suggestion.txt", 3);
    await r.shadow.observe([agent("w1:p1", "no-such-harness")]);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull();
  });

  test("a suggestion a request proved (markSuggestion) is a ghost for a profile with no free-text rule, while the box shows it", async () => {
    const r = rig("18.22.0");
    const dark = readFileSync(join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface", "omp--v18-22-0-suggestion-dark--w120.txt"), "utf8");
    r.mux.screens.set("w1:p1", { text: dark, revision: 3 });
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull(); // not proven yet: the words are a draft
    r.shadow.markSuggestion("w1:p1", { text: "Mountains.", ink: "rgb(95,102,115)" });
    expect(r.shadow.ghostOf("w1:p1")).toBe("Mountains.");
    // The same words typed in the typed colour are no longer the proven suggestion.
    r.mux.screens.set("w1:p1", { text: dark.replace("\u001b[38;2;95;102;115mMountains.", "\u001b[38;2;229;229;231mMountains."), revision: 4 });
    r.tick(1_000);
    await r.shadow.observe([agent("w1:p1", "omp")]);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull();
  });

  test("a screen that goes away takes the suggestion with it", async () => {
    const r = rig();
    r.mux.set("w1:p1", "claude--ghost-suggestion.txt", 3);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.ghostOf("w1:p1")).toBe("fix it");
    r.mux.set("w1:p1", PERMISSION, 4);
    r.tick(1_000);
    await r.shadow.observe([agent("w1:p1")]);
    expect(r.shadow.ghostOf("w1:p1")).toBeNull();
  });
});
