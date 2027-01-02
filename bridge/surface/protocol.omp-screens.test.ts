// The Send Protocol on real omp 18.6.1 and 18.12.6 screens (omp gang, tester 5, 2026-10-25): an
// extension's widget under the box, an extension's status row under a slash palette, and a pane that
// is still a shell while the agent starts. The fake pane draws a capture and edits its box row as keys
// and text arrive; everything else on the screen is the capture's own.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { loadProfiles, profileFor, type Profile } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { RequestStore } from "./requests.ts";
import { LaunchWindow, harnessOfProcesses } from "../launch-window.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures");
/** The omp captures of the gang live in `surface/`, outside the phone's omp adapter corpus; the shell one is a pane fixture. */
const fx = (name: string): string => readFileSync(join(FIXTURES, name.startsWith("omp--") ? "surface" : "panes", name), "utf8");

const SGR = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;:]*m`, "gu");
const plain = (row: string): string => row.replace(SGR, "");

/** The capture's own rows: everything above the box row and under the list stays as captured. */
class OmpPane {
  box = "";
  submitted: string[] = [];
  calls: string[] = [];
  keysSeen: string[] = [];
  readsSeen = 0;
  /** The screen shown instead of the capture's own, e.g. a shell before the agent starts. */
  override: string | null = null;
  private head: string[] = [];
  private boxRow = "";
  private tail: string[] = [];

  /** `listRows` show under the box while it holds a text that starts with `/w`, before the tail. */
  constructor(
    capture: string,
    private readonly listRows: readonly string[] = [],
    /** When the list rows show: by default under a text that starts with `/w`. */
    private readonly listsAt: (box: string) => boolean = (box) => box.startsWith("/w"),
  ) {
    this.load(capture);
  }

  /** Swap the capture: the agent's screen appears. */
  load(capture: string): void {
    this.override = null;
    const rows = capture.replace(/\r/gu, "").split("\n");
    while (rows.length > 0 && rows.at(-1)!.trim() === "") rows.pop();
    const at = rows.findLastIndex((row) => plain(row).startsWith("╰─"));
    if (at < 0) throw new Error("the capture has no box row");
    this.head = rows.slice(0, at);
    this.boxRow = rows[at]!;
    this.tail = rows.slice(at + 1);
    this.box = "";
  }

  render(): string {
    if (this.override !== null) return this.override;
    const listed = this.listsAt(this.box) ? this.listRows : [];
    return [...this.head, this.box === "" ? this.boxRow : `╰─ ${this.box}`, ...listed, ...this.tail].join("\n");
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.readsSeen++;
    return Promise.resolve(muxOk({ paneId, text: this.render(), truncated: false, revision: this.readsSeen }));
  };

  private take(text: string): void {
    if (this.override !== null) return;
    this.box += text;
  }

  typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.calls.push(`type:${text}`);
    this.take(text);
    return Promise.resolve(muxAck());
  };

  pasteText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.calls.push(`paste:${text}`);
    this.take(text);
    return Promise.resolve(muxAck());
  };

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    for (const key of keys) {
      this.keysSeen.push(key);
      if (this.override !== null) continue;
      if (key === "Backspace") this.box = [...this.box].slice(0, -1).join("");
      else if ((key === "Enter" || key === "ctrl+q") && this.box.length > 0) {
        this.submitted.push(this.box);
        // The agent echoes what it took in the transcript, over the bar row.
        this.head.splice(this.head.length - 1, 0, ` ${this.box}`);
        this.box = "";
      }
    }
    return Promise.resolve(muxAck());
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-omp-screens-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

/** A protocol on `pane`, for omp 18.12.6 (provisional: every send takes the probed path). */
function rig(
  pane: OmpPane,
  extra: {
    starting?: (paneId: string, named: string | null) => Promise<string | null> | string | null;
    framed?: (paneId: string, harness: string) => void;
    harness?: string;
    /** The profile as edited for this test, matched as the bridge would match it. */
    edit?: (profile: Profile) => Profile;
  } = {},
) {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const deps = {
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: (harness: string) => {
      const base = loadProfiles().get(harness);
      const profiles = extra.edit === undefined || base === undefined ? undefined : new Map([[harness, extra.edit(base)]]);
      return Promise.resolve(profileFor(harness, "18.12.6", profiles === undefined ? { log: () => undefined } : { log: () => undefined, profiles }));
    },
    generation: () => "gen-1",
    starting: extra.starting,
    framed: extra.framed,
    now,
    sleep: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
  };
  const protocol = new SendProtocol(deps);
  const harness = extra.harness ?? "omp";
  const send = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    protocol.handle({ id: `req-omp-${String(++ids).padStart(6, "0")}`, text, mode: "send", ...over }, { session: "main", paneId: "%1", harness });
  return { send, clock };
}

describe("a widget of four rows or more under the box (belowEditor, omp gang 2026-10-25)", () => {
  test.each([
    ["omp--v18-12-6-widget-below-4.txt", 4],
    ["omp--v18-6-1-widget-below-6.txt", 6],
  ])("%s: the pane view reads an empty composer, not torn, and a send lands", async (name) => {
    const pane = new OmpPane(fx(name));
    const { send } = rig(pane);
    const view = await send("", { mode: "prepare" });
    expect(view.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(view.surface?.reason).toBeUndefined();
    const answer = await send("hello there");
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(pane.submitted).toEqual(["hello there"]);
  });
});

/** The list rows a capture shows under its box row, the status row left out. */
function listRowsOf(name: string): string[] {
  const rows = fx(name).replace(/\r/gu, "").split("\n");
  const at = rows.findLastIndex((row) => plain(row).startsWith("╰─"));
  return rows.slice(at + 1).filter((row) => row.trim() !== "" && !row.startsWith("PLAN"));
}

describe("a slash command with an extension's status row under the list (omp gang 2026-10-25)", () => {
  test.each([
    ["omp--v18-12-6-status-row-palette-4.txt"],
    ["omp--v18-6-1-status-row-palette-4.txt"],
  ])("%s: /wx goes in with the command keys and runs, where the list had four rows and the status row sat under it", async (name) => {
    const pane = new OmpPane(fx("omp--v18-12-6-status-row-idle.txt"), listRowsOf(name));
    const { send } = rig(pane);
    const answer = await send("/wx", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual(["/wx"]);
  });

  // omp-gang three S2 (2026-10-26): the same palette over an extension's widget under the box (`/wb 6`, six rows
  // drawn with a leading space) or its ticking row (`/tfb`). The four-row list read as a dialog, `/wx` stayed in
  // the box, and later sends were held or refused.
  test.each([
    ["omp--v18-6-1-palette-widget-below-6.txt"],
    ["omp--v18-12-6-palette-widget-below-6.txt"],
    ["omp--v18-6-1-palette-widget-and-status.txt"],
    ["omp--v18-12-6-palette-widget-and-status.txt"],
    ["omp--v18-6-1-palette-tick-below.txt"],
    ["omp--v18-12-6-palette-tick-below.txt"],
  ])("%s: /wx goes in with the command keys and runs, and the next plain send is not held", async (name) => {
    const rows = fx(name).replace(/\r/gu, "").split("\n");
    const at = rows.findLastIndex((row) => row.startsWith("╰─"));
    // The palette is the four rows after the box; the rest is what the extension keeps under the box all the time.
    const idle = [...rows.slice(0, at), "╰─ ", ...rows.slice(at + 5)].join("\n");
    const pane = new OmpPane(idle, rows.slice(at + 1, at + 5));
    const { send } = rig(pane);
    const answer = await send("/wx", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual(["/wx"]);
    const next = await send("hello there");
    expect(next.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(pane.submitted).toEqual(["/wx", "hello there"]);
  });

  test("a half-typed command whose ten-row list points at another one is still not entered: the text stays for the person", async () => {
    const pane = new OmpPane(fx("omp--v18-12-6-status-row-idle.txt"), listRowsOf("omp--v18-12-6-status-row-palette-10.txt"));
    const { send } = rig(pane);
    const answer = await send("/w", { mode: "command" });
    expect(answer.receipt?.outcome).not.toBe("sent");
    expect(pane.submitted).toEqual([]);
    expect(pane.keysSeen).not.toContain("Enter");
    expect(pane.box).toBe("/w");
  });
});

describe("a send in the launch window: the bridge started omp in this pane and the shell is all there is yet (omp gang 2026-10-25)", () => {
  const SHELL = fx("shell--omp-launch-window.txt");
  const OMP_UP = fx("omp--v18-12-6-status-row-idle.txt");

  /** A pane that shows a shell until `load` brings the agent's screen up. */
  const startingPane = (): OmpPane => {
    const pane = new OmpPane(OMP_UP);
    pane.override = SHELL;
    return pane;
  };

  test("a shell screen is refused before any key: no text, no probe, no Enter", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { starting: () => "omp", harness: "shell" });
    const answer = await send("hello");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: [], profileId: "omp" });
    expect(answer.receipt?.detail).toBe("The pane shows no omp input box yet; it may still be starting. Nothing was typed.");
    expect(pane.calls).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
    expect(answer.offers).not.toContain("commit");
  });

  test("a command is refused the same way", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { starting: () => "omp", harness: "shell" });
    const answer = await send("/wx", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: [] });
    expect(pane.calls).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
  });

  test("the same pane once omp's input box is on screen takes the send", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { starting: () => "omp", harness: "shell" });
    expect((await send("hello")).receipt?.outcome).toBe("refused");
    pane.load(OMP_UP);
    const answer = await send("hello");
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(pane.submitted).toEqual(["hello"]);
  });

  test("a pane the bridge did not start anything in is still a shell that takes a blind send", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { harness: "shell" });
    const answer = await send("ls -la");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], profileId: null });
    expect(pane.calls).toEqual(["type:ls -la"]);
  });

  test("a started harness with no profile of its own leaves the pane a blind shell", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { starting: () => "nothing-known", harness: "shell" });
    expect((await send("ls -la")).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], profileId: null });
  });
});

describe("a pane where omp is starting that the bridge did not launch (gang three S3, 2026-10-26)", () => {
  // The rig typed `sh …/start-nokey.sh` into a shell (it execs `bun …/node_modules/.bin/omp`), and a
  // send at +1 s went in blind: `sent`, Enter into the shell, and 20 s later the text sat in omp's box as
  // an unsent draft that refused the next sends `draft_present`. The pane showed the shell banner, as the
  // launch window's capture does.
  const SHELL = fx("shell--omp-launch-window.txt");
  const OMP_UP = fx("omp--v18-12-6-status-row-idle.txt");
  const OMP_ARGV = ["bun", "/lab/omp-18.12.6/node_modules/.bin/omp", "--approval-mode", "write"];
  const BINARIES: ReadonlyMap<string, string> = new Map([["omp", "omp"]]);

  /** A pane that shows a shell until `load` brings the agent's screen up. */
  const startingPane = (): OmpPane => {
    const pane = new OmpPane(OMP_UP);
    pane.override = SHELL;
    return pane;
  };

  /** The bridge's wiring of the launch window for one session, over a foreground that runs `argv`. */
  function windowed(pane: OmpPane, foreground: { argv: string[] | null }, harness = "shell") {
    const window = new LaunchWindow();
    const framed: string[] = [];
    const { send } = rig(pane, {
      harness,
      starting: (paneId, named) =>
        window.starting("main", paneId, named, () => Promise.resolve(foreground.argv === null ? undefined : harnessOfProcesses([{ argv: foreground.argv }], BINARIES))),
      framed: (paneId, name) => {
        framed.push(`${paneId}:${name}`);
        window.framed("main", paneId, name);
      },
    });
    return { send, window, framed };
  }

  test("omp in the pane's foreground, no box yet: refused before any key, the launch window's wording", async () => {
    const pane = startingPane();
    const { send } = windowed(pane, { argv: OMP_ARGV });
    const answer = await send("hello plus1s");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: [], profileId: "omp" });
    expect(answer.receipt?.detail).toBe("The pane shows no omp input box yet; it may still be starting. Nothing was typed.");
    expect(pane.calls).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
  });

  test("once omp's box is on screen the send goes in with omp's profile, and the window ends", async () => {
    const pane = startingPane();
    const { send, window, framed } = windowed(pane, { argv: OMP_ARGV });
    expect((await send("hello")).receipt?.outcome).toBe("refused");
    pane.load(OMP_UP);
    const answer = await send("hello");
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(pane.submitted).toEqual(["hello"]);
    expect(framed).toEqual(["%1:omp"]);
    expect(window.expecting("main", "%1")).toBeNull();
  });

  test("a plain shell in the foreground keeps the blind send (ADR 0107)", async () => {
    const pane = startingPane();
    const { send } = windowed(pane, { argv: ["zsh"] });
    const answer = await send("ls -la");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], profileId: null });
    expect(pane.calls).toEqual(["type:ls -la"]);
  });

  test("a multiplexer that cannot read the foreground keeps the blind send, as before", async () => {
    const pane = startingPane();
    const { send } = windowed(pane, { argv: null });
    expect((await send("ls -la")).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], profileId: null });
  });

  test("a starting read that throws is no evidence: the shell takes the blind send", async () => {
    const pane = startingPane();
    const { send } = rig(pane, { harness: "shell", starting: () => Promise.reject(new Error("socket gone")) });
    expect((await send("ls -la")).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], profileId: null });
  });

  test("the multiplexer names omp a moment after the shell, and omp has drawn nothing: refused, not the two-tap Send", async () => {
    const pane = startingPane();
    const { send, window } = windowed(pane, { argv: OMP_ARGV }, "omp");
    window.observe("main", [{ paneId: "%1", agent: null }]);
    window.observe("main", [{ paneId: "%1", agent: "omp" }]);
    const answer = await send("hello");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: [], profileId: "omp" });
    expect(answer.receipt?.detail).toBe("The pane shows no omp input box yet; it may still be starting. Nothing was typed.");
    expect(answer.offers).not.toContain("commit");
    expect(pane.keysSeen).toEqual([]);
    pane.load(OMP_UP);
    expect((await send("hello")).receipt).toMatchObject({ outcome: "sent", profileId: "omp" });
    expect(window.expecting("main", "%1")).toBeNull();
  });

  test("an omp pane the multiplexer named on the bridge's first poll is not starting: its frameless screen keeps today's path", async () => {
    const pane = startingPane();
    const { send, window } = windowed(pane, { argv: OMP_ARGV }, "omp");
    window.observe("main", [{ paneId: "%1", agent: "omp" }]);
    const answer = await send("hello");
    expect(answer.receipt?.detail).not.toBe("The pane shows no omp input box yet; it may still be starting. Nothing was typed.");
    expect(pane.submitted).toEqual([]);
  });

  test("a dialog omp's own profile lifts in the window keeps its own path, and types nothing", async () => {
    const pane = startingPane();
    pane.override = readFileSync(join(FIXTURES, "panes", "omp--approval-bash.txt"), "utf8");
    const { send, window } = windowed(pane, { argv: OMP_ARGV }, "omp");
    window.observe("main", [{ paneId: "%1", agent: null }]);
    window.observe("main", [{ paneId: "%1", agent: "omp" }]);
    const answer = await send("hello");
    expect(answer.receipt?.outcome).toBe("refused");
    expect(answer.receipt?.detail).not.toBe("The pane shows no omp input box yet; it may still be starting. Nothing was typed.");
    expect(pane.calls).toEqual([]);
  });
});

describe("a live band taller than the volatile band over the box (omp 18.13.1, rig 2026-10-28)", () => {
  // An extension's widget of eight rows over the editor whose top row ticks (a spinner, seconds and
  // token counters), as omp draws a job's telemetry. That row stands seven rows over the status row,
  // outside `idle.volatile.above.maxRows`. Live, every command refused `probe_failed` there and a
  // message went in; `idle.volatile.above.ticks` reads its digits and its braille glyph as fixed marks.
  const BAND = "omp--v18-13-1-live-band-8.txt";
  const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

  /** The capture with its ticker row redrawn on every read, then `change` applied to the rows from the third read on. */
  function ticking(change: (rows: string[]) => string[] = (rows) => rows): OmpPane {
    const pane = new OmpPane(fx(BAND));
    const inner = pane.readGrid;
    let reads = 0;
    pane.readGrid = async (paneId, request) => {
      const read = await inner(paneId, request);
      if (!read.ok) return read;
      reads++;
      const n = reads;
      const rows = read.value.text.split("\n").map((row) => (row.includes("waiting on 1 job") ? ` ${SPIN[n % SPIN.length]!} waiting on 1 job · ${String(n * 7)}.${String(n % 10)}s · ${String((n * 37) % 997)} tok/s · ${String(n * 113)} tok` : row));
      return muxOk({ ...read.value, text: (n > 2 ? change(rows) : rows).join("\n") });
    };
    return pane;
  }

  /** omp's profile without `ticks`: what every profile reads today. */
  const noTicks = (profile: Profile): Profile => ({ ...profile, idle: { ...profile.idle, volatile: { ...profile.idle.volatile, above: { maxRows: profile.idle.volatile.above.maxRows } } } });

  test("a command goes in while the row ticks, and so does a message", async () => {
    const pane = ticking();
    const { send } = rig(pane);
    expect((await send("/noop", { mode: "command" })).receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect((await send("hello there")).receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted).toEqual(["/noop", "hello there"]);
  });

  test("without the profile's word the same tick refuses the command, as it did live", async () => {
    const pane = ticking();
    const answer = await rig(pane, { edit: noTicks }).send("/noop", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", keys: ["probe", "Backspace"] });
    expect(pane.submitted).toEqual([]);
  });

  test("a row over the box that gains a word still refuses the command", async () => {
    const pane = ticking((rows) => rows.map((row) => (row.includes("waiting on 1 job") ? `${row} · job bg_1 failed` : row)));
    const answer = await rig(pane).send("/noop", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(pane.submitted).toEqual([]);
  });

  test("a new row over the box still refuses the command, even one of digits only", async () => {
    for (const added of [" Steering: what about the tests?", " 42"]) {
      const pane = ticking((rows) => {
        const at = rows.findIndex((row) => row.includes("waiting on 1 job"));
        return [...rows.slice(1, at), added, ...rows.slice(at)];
      });
      const answer = await rig(pane).send("/noop", { mode: "command" });
      expect(answer.receipt, added).toMatchObject({ outcome: "refused", reason: "probe_failed" });
      expect(pane.submitted, added).toEqual([]);
    }
  });

  test("the rows hash a person checks before a two-tap send holds across a tick, and moves without the profile's word", async () => {
    const hashes = async (edit?: (profile: Profile) => Profile): Promise<(string | undefined)[]> => {
      const { send } = rig(ticking(), edit === undefined ? {} : { edit });
      return [(await send("", { mode: "prepare" })).rowsHash, (await send("", { mode: "prepare" })).rowsHash];
    };
    const [first, second] = await hashes();
    expect(first).toBeDefined();
    expect(second).toBe(first);
    const [before, after] = await hashes(noTicks);
    expect(after).not.toBe(before);
  });
});

describe("omp 19.9: what stopped a phone send", () => {
  test.each([
    ["omp--v19-9-0-at-popup--w114.txt", "lab:say please read @notes.txt"],
    ["omp--v19-9-0-slash-midtext-popup--w114.txt", "lab:say run this then /usage"],
    ["omp--v19-9-0-hash-popup--w114.txt", "see #1"],
  ])("%s: the popup opens under the typed text, and the text is submitted as typed", async (name, text) => {
    const capture = fx(name);
    const pane = new OmpPane(capture, listRowsOf(name), (box) => box === text);
    // The capture's popup is drawn by the pane only once the text stands in the box.
    const rows = capture.split("\n");
    pane.load(rows.slice(0, rows.findLastIndex((row) => row.includes("╰─")) + 1).join("\n").replace(/(╰─ )[^\n]*$/u, "$1"));
    const { send } = rig(pane);
    const answer = await send(text);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.submitted).toEqual([text]);
  });

  // omp 19.9 keeps a popup open under a path that ends the text; the box row is emptied until the text is typed.
  const pathPopup = (name: string, text: string): OmpPane => {
    const capture = fx(name);
    const pane = new OmpPane(capture, listRowsOf(name), (box) => box === text);
    const rows = capture.replace(/\r/gu, "").split("\n");
    const at = rows.findLastIndex((row) => plain(row).startsWith("╰─"));
    pane.load([...rows.slice(0, at), "╰─ "].join("\n"));
    return pane;
  };
  const UPLOAD = "/tmp/garden/uploads/w2_p1-mvo44h6i-fd050f5a.png";

  test.each([
    ["a photo with no text", "omp--v19-9-0-popup-path-upload--w114.txt", UPLOAD],
    ["a photo after text", "omp--v19-9-0-popup-path-upload--w114.txt", `what is wrong with this leaf ${UPLOAD}`],
    ["a typed path after text", "omp--v19-9-0-popup-path-after-text--w114.txt", "show me /etc/hosts"],
    ["a folder after text", "omp--v19-9-0-popup-path-folder--w114.txt", "see /etc"],
  ])("%s: the path popup opens, and the text is submitted as typed", async (_case, name, text) => {
    const pane = pathPopup(name, text);
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.submitted).toEqual([text]);
  });

  test("a path sent as a command, the pointed entry already typed: Enter submits it as typed", async () => {
    const pane = pathPopup("omp--v19-9-0-popup-path-upload--w114.txt", UPLOAD);
    const answer = await rig(pane).send(UPLOAD, { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual([UPLOAD]);
  });

  test("a lone path over a command list gets no Enter: omp 18.6.1 draws the same rows and runs the command", async () => {
    const pane = pathPopup("omp--v19-9-0-popup-path-lone--w114.txt", "/etc/hosts");
    const answer = await rig(pane).send("/etc/hosts", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe("/etc/hosts");
    expect(pane.submitted).toEqual([]);
  });

  test("a partial path sent as a command gets no Enter: it would complete the path", async () => {
    const text = UPLOAD.slice(0, -10);
    const pane = pathPopup("omp--v19-9-0-popup-path-upload--w114.txt", text);
    const answer = await rig(pane).send(text, { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe(text);
    expect(pane.submitted).toEqual([]);
  });

  // An extension that adds footer rows keeps two of them under the box; the popup opens between the two.
  const popupOverFooter = (name: string, text: string): OmpPane => {
    const rows = fx(name).replace(/\r/gu, "").trimEnd().split("\n");
    const at = rows.findLastIndex((row) => plain(row).startsWith("╰─"));
    const idle = [...rows.slice(0, at), "╰─ ", ...rows.slice(-2)].join("\n");
    return new OmpPane(idle, rows.slice(at + 1, -2), (box) => box === text);
  };

  test.each([
    ["omp--v19-9-0-at-popup-footer-rows--w114.txt", "say please read @notes.t"],
    ["omp--v19-9-0-at-popup-files-footer-rows--w114.txt", "please read @"],
    ["omp--v19-9-0-slash-midtext-popup-footer-rows--w114.txt", "run this then /usage"],
    ["omp--v19-9-0-hash-popup-footer-rows--w114.txt", "see #1"],
  ])("%s: the popup opens over an extension's footer rows, and the text is submitted as typed", async (name, text) => {
    const pane = popupOverFooter(name, text);
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.submitted).toEqual([text]);
  });

  test("a bare command's list over an extension's footer rows is submitted with Enter", async () => {
    const pane = popupOverFooter("omp--v19-9-0-slash-list-footer-rows--w114.txt", "/usage");
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual(["/usage"]);
  });

  test.each([
    ["two more choices in the footer's place", ["  Deny", "  Always allow"]],
    ["a dialog's key row in the footer's place", ["  Deny", "  Enter to confirm · Esc to cancel"]],
    ["painted rows the footer marks do not name", [" Allow this tool?", "  Deny"]],
  ])("a command list under the typed command with %s gets no submit key", async (_name, under) => {
    const pane = popupOverFooter("omp--v19-9-0-slash-list-footer-rows--w114.txt", "/usage");
    const render = pane.render.bind(pane);
    pane.render = () => (pane.box === "/usage" ? [...render().split("\n").slice(0, -2), ...under].join("\n") : render());
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe("/usage");
    expect(pane.submitted).toEqual([]);
  });

  test.each([
    ["the footer rows gone", (tail: string[]) => tail.slice(0, -2)],
    ["the footer rows replaced by two more choices", (tail: string[]) => [...tail.slice(0, -2), "  Deny", "  Always allow"]],
    ["a dialog's key row in the footer's place", (tail: string[]) => [...tail.slice(0, -2), "  Deny", "  Enter to confirm · Esc to cancel"]],
    ["a third footer row", (tail: string[]) => [...tail, "  Enter to confirm · Esc to cancel"]],
  ])("a pointer list under the typed text with %s gets no submit key", async (_name, change) => {
    const text = "run this then /usage";
    const pane = popupOverFooter("omp--v19-9-0-slash-midtext-popup-footer-rows--w114.txt", text);
    const footer = pane.render().split("\n").slice(-2);
    const render = pane.render.bind(pane);
    pane.render = () => (pane.box === text ? [...render().split("\n").slice(0, -3), ...change(["❯ Allow", ...footer])].join("\n") : render());
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe(text);
    expect(pane.submitted).toEqual([]);
  });

  test("the ask skip hint is no draft: a send goes into the box", async () => {
    const pane = new OmpPane(fx("omp--v19-9-0-ask-skip-hint--w114.txt"));
    const { send } = rig(pane);
    const answer = await send("skip it, use the drip line");
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted).toEqual(["skip it, use the drip line"]);
  });

  /** An Ask put aside by Escape: its last row reads `Submit` over an empty box, `notice` over a text. */
  const askAside = (notice: string): OmpPane => {
    const name = "omp--v19-9-0-ask-skip-notice--w114.txt";
    const rows = fx(name).replace(/\r/gu, "").trimEnd().split("\n");
    const box = rows.length - 1;
    const title = rows.findLastIndex((row) => plain(row).startsWith("╭─ Ask"));
    const last = rows.findLastIndex((row) => plain(row).includes("Sending your message skips"));
    const hint = `╰─${" ".repeat(56)}↑ answer the questions above, or type here to skip them`;
    const pane = new OmpPane([...rows.slice(0, box), "╰─"].join("\n"));
    const render = pane.render.bind(pane);
    pane.render = () => {
      const shown = render().split("\n");
      // The submitted message closes the form.
      if (pane.submitted.length > 0) return [...shown.slice(0, title), ...shown.slice(last + 2)].join("\n");
      shown[last] = pane.box === "" ? `│   ${"Submit".padEnd(108)}│` : notice;
      if (pane.box === "") shown[box] = hint;
      return shown.join("\n");
    };
    return pane;
  };

  test("an Ask put aside turns its Submit row into the skip notice under the first typed character, and the send goes in", async () => {
    const pane = askAside("│ ▲ Sending your message skips these questions · ⇧⇥ answers them                                                │");
    const { send } = rig(pane);
    const answer = await send("skip it, use the drip line");
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted).toEqual(["skip it, use the drip line"]);
  });

  test("a notice that names no key to answer them means the Ask may have the keys: no text and no submit key", async () => {
    const pane = askAside("│ ▲ Sending your message skips these questions                                                                  │");
    const answer = await rig(pane).send("skip it, use the drip line");
    expect(answer.receipt?.outcome).not.toBe("sent");
    expect(pane.calls).toEqual(["type:⌁"]);
    expect(pane.keysSeen).toEqual(["Backspace"]);
    expect(pane.box).toBe("");
  });

  test.each(["omp--v19-9-0-focused-band--w114.txt", "omp--v19-9-0-focused-deck--w114.txt"])("%s: an Ask has the keys, and a send is refused before any key", async (name) => {
    // As captured, and in a pane 100 cells wide that wrapped every longer row, the form's title among them.
    const narrow = fx(name).split("\n").flatMap((row) => plain(row).match(/.{1,100}/gu) ?? [""]).join("\n");
    for (const screen of [fx(name), narrow]) {
      const pane = new OmpPane(screen);
      const answer = await rig(pane).send("water the beds");
      expect(answer.receipt).toMatchObject({ outcome: "refused", keys: [] });
      expect(pane.readsSeen).toBeGreaterThan(0);
      expect(pane.calls).toEqual([]);
      expect(pane.keysSeen).toEqual([]);
    }
  });
});

// omp's other `composer.shape` values, and an extension's shape (`footer-rule`): a full rule, the `❯` row, a
// full rule and the extension's two footer rows. omp drops its own status row while a popup is open.
describe("omp 19.9: a phone send in every composer shape", () => {
  const LOOKS = ["box", "claude", "pi", "borderless", "rule", "field", "rail", "footer-rule"];
  const TWO = "first the mint\nthen the basil";
  const rowsOf = (look: string, state: string): string[] => fx(`omp--v19-9-0-shape-${look}-${state}--w114.txt`).replace(/\r/gu, "").trimEnd().split("\n");

  /** `row` with `line` in place of `old`, its closing cap (`box`, `field`) kept on the capture's last column. */
  const redrawn = (row: string, old: string, line: string): string => {
    const at = row.indexOf(old);
    const [before, after] = [row.slice(0, at), row.slice(at + old.length)];
    const grown = line.length - old.length;
    return before + line + after.replace(/ {2,}/u, (pad) => " ".repeat(Math.max(0, pad.length - grown)));
  };

  /** The rows omp shows of `text`: broken at words, a word wider than a row broken where the row ends, the last 16 rows in view. */
  const ROW_CELLS = 108;
  const inView = (text: string): string[] =>
    text
      .split("\n")
      .flatMap((line) => {
        const rows = [""];
        for (const word of line.split(" ")) {
          const joined = rows.at(-1) === "" ? word : `${rows.at(-1)!} ${word}`;
          if (joined.length <= ROW_CELLS) rows[rows.length - 1] = joined;
          else if (word.length <= ROW_CELLS) rows.push(word);
          else rows.splice(-1, 1, ...joined.match(new RegExp(`.{1,${String(ROW_CELLS)}}`, "gu"))!);
        }
        return rows;
      })
      .slice(-16);

  /** A pane in `look`: its two-line capture with the box's own text drawn in, and `under(box)` in place of everything below the draft. */
  const lookPane = (look: string, under: (box: string) => readonly string[] | null = () => null): OmpPane => {
    const rows = rowsOf(look, "draft-multiline");
    const at = rows.findLastIndex((row) => plain(row).includes("first the mint"));
    const [first, second] = [rows[at]!, rows[at + 1]!];
    // The message sent stands over the composer's own first row, where it has one over the draft.
    const top = at - (["borderless", "field", "rail"].includes(look) ? 0 : 1);
    const drawn = (line: string, i: number, all: readonly string[]): string =>
      (look === "box" ? i < all.length - 1 : i === 0) ? redrawn(first, "first the mint", line) : redrawn(second, "then the basil", line);
    const pane = new OmpPane("\n╰─ ");
    pane.render = () => [...rows.slice(0, top), ...pane.submitted.flatMap((text) => [...text.split("\n").map((row) => ` ${row}`), ""]), ...rows.slice(top, at), ...inView(pane.box).map(drawn), ...(under(pane.box) ?? rows.slice(at + 2))].join("\n");
    const writeKeys = pane.writeKeys;
    pane.writeKeys = (paneId, keys) => {
      if (keys.includes("ctrl+j")) pane.box += "\n";
      return writeKeys(paneId, keys);
    };
    return pane;
  };
  const popupOf = (look: string, state: string, text: string): string[] => {
    const rows = rowsOf(look, state);
    return rows.slice(rows.findLastIndex((row) => plain(row).includes(text)) + 1);
  };

  test.each(LOOKS)("%s: two lines go in as typed", async (look) => {
    const pane = lookPane(look);
    const answer = await rig(pane).send(TWO);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys).toContain("ctrl+j");
    expect(pane.submitted).toEqual([TWO]);
  });

  // omp's box grows to 16 rows and then shows the end of the text only (`idle.frame.scroll`).
  const LONG = Array.from({ length: 80 }, (_, i) => `Row ${String(i + 1)}: water the basil and mulch the mint before noon.`).join(" ").slice(0, 4200);

  test.each(LOOKS)("%s: 4,200 characters go in once, unchanged", async (look) => {
    const pane = lookPane(look);
    const answer = await rig(pane).send(LONG);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted.length).toBe(1);
    expect(pane.submitted[0] === LONG).toBe(true);
  });

  test.each(LOOKS)("%s: a row of the long text that is not as typed gets no submit key", async (look) => {
    const pane = lookPane(look);
    const render = pane.render;
    pane.render = () => render().replace("Row 70:", "Row 07:");
    const answer = await rig(pane).send(LONG);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
    expect(pane.box === LONG).toBe(true);
    expect(pane.submitted.length).toBe(0);
  });

  /** `look`'s pane under load: its first `slow` reads of the long text show only the part drawn so far. */
  const slowPane = (look: string, slow: number): OmpPane => {
    const pane = lookPane(look);
    const render = pane.render;
    let reads = 0;
    pane.render = () => {
      const whole = pane.box;
      if (whole !== LONG || ++reads > slow) return render();
      pane.box = whole.slice(0, Math.min(reads * 400, 4000));
      const part = render();
      pane.box = whole;
      return part;
    };
    return pane;
  };

  // S1 has at most six reads: the seventh is one the send makes only because the box still holds a part.
  test.each(LOOKS)("%s: 4,200 characters still being drawn when S1's reads end go in once", async (look) => {
    const pane = slowPane(look, 6);
    const answer = await rig(pane).send(LONG);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted.length).toBe(1);
    expect(pane.submitted[0] === LONG).toBe(true);
  });

  test("a long text none of S1's reads came back for goes in once", async () => {
    const pane = lookPane("claude");
    let missed = 0;
    const readGrid = pane.readGrid;
    pane.readGrid = async (paneId, request) => {
      const grid = await readGrid(paneId, request);
      return pane.box === LONG && ++missed <= 6 && grid.ok ? muxOk({ ...grid.value, partial: true }) : grid;
    };
    const answer = await rig(pane).send(LONG);
    expect(missed).toBeGreaterThan(6);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted.length).toBe(1);
    expect(pane.submitted[0] === LONG).toBe(true);
  });

  test.each([
    ["never shows the end of the text", Number.POSITIVE_INFINITY, "Row 70:"],
    ["ends with a row that is not as typed", 6, "Row 07:"],
  ])("a box that %s gets no submit key", async (_name, slow, row70) => {
    const pane = slowPane("claude", slow);
    const render = pane.render;
    pane.render = () => render().replace("Row 70:", row70);
    const answer = await rig(pane).send(LONG);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
    expect(answer.receipt?.keys).toEqual(["probe", "Backspace"]);
    expect(pane.box === LONG).toBe(true);
    expect(pane.submitted.length).toBe(0);
  });

  // The path a sent photo is typed as: wider than a row, so it wraps mid-name, with its own popup under it.
  const LEAF = `/home/ada/${"garden/".repeat(13)}state/uploads/w6-leaf-0d78fed8.png`;
  const filePopup = (look: string): string[] =>
    popupOf(look, "path-popup", "/etc/hosts").flatMap((row) => (plain(row).trim() === "hosts.equiv" ? [] : [row.replace("hosts", "w6-leaf-0d78fed8.png")]));

  test.each(
    LOOKS.flatMap((look) => [
      [look, "a photo alone", LEAF],
      [look, "a text and a photo", `what is on this leaf ${LEAF}`],
      [look, "a long text and a photo", `${LONG} ${LEAF}`],
    ]),
  )("%s: %s goes in once over its path popup", async (look, _, text) => {
    const pane = lookPane(look, (box) => (box.endsWith(LEAF) ? filePopup(look) : null));
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted.length).toBe(1);
    expect(pane.submitted[0] === text).toBe(true);
  });

  test.each([["an extension's footer rows", "footer-rule", 2], ["omp's status row", "claude", 1], ["a blank and omp's status row", "rail", 2]] as const)("the `/goal` editor over %s takes no text and no key", async (_name, look, under) => {
    const editor = readFileSync(join(FIXTURES, "panes", "omp--v19-9-0-goal-editor--w114.txt"), "utf8").trimEnd();
    const pane = new OmpPane([editor, ...rowsOf(look, "draft-multiline").slice(-under)].join("\n"));
    const answer = await rig(pane).send("water the beds");
    expect(answer.receipt).toMatchObject({ outcome: "refused", keys: [] });
    expect(pane.readsSeen).toBeGreaterThan(0);
    expect(pane.calls).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
  });

  test.each(LOOKS)("%s: a text that opens the @ popup goes in as typed", async (look) => {
    const text = "please read @";
    const pane = lookPane(look, (box) => (box === text ? popupOf(look, "at-popup", text) : null));
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("ctrl+q");
    expect(pane.submitted).toEqual([text]);
  });

  test("claude: a second row under the box does not go with the popup", async () => {
    const text = "please read @";
    const pane = lookPane("claude", (box) => (box === text ? popupOf("claude", "at-popup", text) : [...rowsOf("claude", "draft-multiline").slice(-2), "  3 agents │ working"]));
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed" });
    expect(pane.submitted).toEqual([]);
  });

  test.each(LOOKS)("%s: a choice under the typed text gets no submit key", async (look) => {
    const text = "please read @";
    const pane = lookPane(look, (box) => (box === text ? ["Allow this tool?", "❯ Allow", "  Deny"] : null));
    const answer = await rig(pane).send(text);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pane.box).toBe(text);
    expect(pane.submitted).toEqual([]);
  });

  // `tui.screen` full screen: a scrollbar stands in the transcript's last column once the transcript fills the
  // view, and its thumb moves when the list takes rows. The capture's list is what fills the view; `moved`
  // starts from the filled view instead, with the thumb's first five cells still track.
  const fullScreen = (from: "filled by the list" | "moved", change: (listed: string) => string = (listed) => listed): OmpPane => {
    const listed = rowsOf("fullscreen-band", "slash-list");
    const box = listed.findLastIndex((row) => plain(row).startsWith("╰─"));
    const moved = [...listed.slice(0, 5).map((row) => row.replace("┃", "│")), ...listed.slice(5, box), "╰─ "];
    const pane = new OmpPane((from === "moved" ? moved : rowsOf("fullscreen-band", "idle")).join("\n"));
    const render = pane.render.bind(pane);
    pane.render = () => (pane.box === "/usage" ? change(listed.join("\n")) : render());
    return pane;
  };

  test.each(["filled by the list", "moved"] as const)("full screen, scrollbar %s: a bare /usage is submitted with Enter", async (from) => {
    const pane = fullScreen(from);
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual(["/usage"]);
  });

  test.each(["filled by the list", "moved"] as const)("full screen, scrollbar %s: a transcript row that changed stops the Enter", async (from) => {
    const pane = fullScreen(from, (listed) => listed.replace("garden plan is unchanged", "garden plan is replaced!"));
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed" });
    expect(pane.submitted).toEqual([]);
  });

  // The blank rows the band took are no lost rows only where a scrollbar is found: an ordinary box that moved
  // up by more transcript rows than its band holds is a changed screen.
  test("an ordinary box that moved up past its band stops the Enter", async () => {
    const idle = rowsOf("fullscreen-band", "idle");
    const box = idle.findLastIndex((row) => plain(row).startsWith("╰─"));
    const list = rowsOf("fullscreen-band", "slash-list")
      .filter((row) => plain(row).endsWith("█") || plain(row).endsWith("│"))
      .slice(-10, -2)
      .map((row) => row.replace(/[█│](?=[^█│]*$)/u, " "));
    const after = [...idle.slice(0, box - 1 - list.length), idle[box - 1]!, "╰─ /usage", ...list];
    const pane = new OmpPane(idle.join("\n"));
    const render = pane.render.bind(pane);
    pane.render = () => (pane.box === "/usage" ? after.join("\n") : render());
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed" });
    expect(pane.submitted).toEqual([]);
  });

  test("footer-rule: a bare command's list over the footer rows is submitted with Enter", async () => {
    const pane = lookPane("footer-rule", (box) => (box === "/usage" ? popupOf("footer-rule", "slash-list", "/usage") : null));
    const answer = await rig(pane).send("/usage", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(pane.submitted).toEqual(["/usage"]);
  });
});
