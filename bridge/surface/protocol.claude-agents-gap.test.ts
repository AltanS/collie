// The Send Protocol on a Claude Code 2.1.333 pane whose statusLine prints an empty line (issue 885, lab
// capture 2026-12-01, tmux, 120 columns, two background agents). Claude keeps one blank row under the
// box's bottom rule for that statusline, draws its mode row under it, and the agents panel under a
// second blank row; the panel's timers and token counts tick about once a second, and its task words
// change as an agent moves on. Before the profile's `idle.volatile.below.edgeGap` the frame walk failed
// on the blank row: the panel rows read as a checkbox list (idle/unknown/empty, the send refused
// `unconfirmed`), and the panel stayed in the rows hash, so the confirm tap was refused `stale_surface`.
// The version is above the profile's range, so every send and every command is probed (issue 875).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { lineText, splitLines } from "../../web/src/lib/blocks.ts";
import { loadProfiles, profileFor, type Profile } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const PANES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "panes");
/** Idle, an empty box, one blank row under it, the mode row, a blank row and the agents panel with two agents. */
const GAP = readFileSync(join(PANES, "claude--v2-1-333-agents-panel-statusline-gap--w120.txt"), "utf8");
/** A row's text with its SGR styling taken out. */
const plainOf = (row: string): string => lineText(splitLines(parseAnsi(row))[0] ?? { segments: [] });
const DIALOG = ["  Do you want to proceed?", " ❯ 1. Yes", "   2. No", "  Esc to cancel · Enter to select"];

/** The capture's screen: its box drawn from what was typed, its agents panel ticking on every read. */
class AgentsGapPane {
  box = "";
  submitted: string[] = [];
  keysSeen: string[] = [];
  /** Rows drawn between the transcript and the box's top rule for the box as it stands (a dialog that opens). */
  overFor: (box: string) => string[] = () => [];
  /** The rows under the box for the box as it stands; when set it replaces the capture's footer. */
  footerFor: ((box: string, tick: number) => string[]) | null = null;
  /** Whether the panel ticks on each read. */
  ticking = true;
  private readonly head: string[];
  private readonly rule: string;
  private readonly footer: string[];
  private reads = 0;
  private ticks = 0;

  constructor(capture: string) {
    const rows = capture.replace(/\r/gu, "").split("\n");
    while (rows.length > 0 && rows.at(-1)!.trim() === "") rows.pop();
    const plain = rows.map(plainOf);
    const bottom = plain.findLastIndex((row) => /^─{8,}$/u.test(row));
    const top = plain.slice(0, bottom).findLastIndex((row) => /^─{8,}$/u.test(row));
    if (top < 0 || bottom < 0) throw new Error("the capture has no box");
    this.head = rows.slice(0, top);
    this.rule = rows[top]!;
    this.footer = rows.slice(bottom + 1);
  }

  /** The capture's footer as Claude draws it after `tick` seconds: each agent's timer and token count moved on, and the mode row without `↓ to manage` once the box holds text. */
  tickedFooter(box: string, tick: number): string[] {
    return this.footer.map((row) => {
      const moved = row
        .replace(/(\d+)s · ↓ ([\d.]+)k tokens/u, (_all, s: string, k: string) => `${String(Number(s) + tick)}s · ↓ ${(Number(k) + tick / 10).toFixed(1)}k tokens`)
        .replace(/Running slow-count on math(\d)\.ts/u, (_all, n: string) => `Running slow-count on math${String(((Number(n) + tick) % 5) + 1)}.ts`);
      return box.length > 0 ? moved.replace(" · ↓ to manage", "") : moved;
    });
  }

  private render(): string {
    if (this.ticking) this.ticks++;
    const lines = this.box.split("\n");
    const box = lines.map((line, i) => (i === 0 ? `❯ ${line}` : `  ${line}`));
    const footer = this.footerFor === null ? this.tickedFooter(this.box, this.ticks) : this.footerFor(this.box, this.ticks);
    return [...this.head, ...this.overFor(this.box), this.rule, ...box, this.rule, ...footer].join("\n");
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    this.reads++;
    return Promise.resolve(muxOk({ paneId, text: this.render(), truncated: false, revision: this.reads }));
  };

  typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.box += text;
    return Promise.resolve(muxAck());
  };

  pasteText = (paneId: string, text: string): Promise<MuxAck> => this.typeText(paneId, text);

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    for (const key of keys) {
      this.keysSeen.push(key);
      if (key === "Backspace") this.box = [...this.box].slice(0, -1).join("");
      else if (key === "ctrl+j") this.box += "\n";
      else if (key === "Enter" && this.box.length > 0) {
        this.submitted.push(this.box);
        this.box = "";
      }
    }
    return Promise.resolve(muxAck());
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-claude-agents-gap-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

/** A protocol on `pane`, for Claude Code 2.1.333 (provisional: above the profile's range, so every request is probed). */
function rig(pane: AgentsGapPane, edit?: (profile: Profile) => Profile) {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const profiles = edit === undefined ? undefined : new Map([["claude", edit(loadProfiles().get("claude")!)]]);
  const protocol = new SendProtocol({
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
    gate: new KeyGate(pane, now),
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: (harness: string) => Promise.resolve(profileFor(harness, "2.1.333", profiles === undefined ? { log: () => undefined } : { log: () => undefined, profiles })),
    generation: () => "gen-1",
    now,
    sleep: (ms: number) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  const send = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    protocol.handle({ id: `agents-gap-${String(++ids).padStart(4, "0")}`, text, mode: "send", ...over }, { session: "main", paneId: "%1", harness: "claude" });
  return { send };
}

/** The Claude profile without its edge gap: the walk as it was before issue 885. */
const withoutGap = (profile: Profile): Profile => {
  const { edgeGap, ...below } = profile.idle.volatile.below;
  void edgeGap;
  return { ...profile, idle: { ...profile.idle, volatile: { ...profile.idle.volatile, below } } };
};

const TEXT = "check the second agent when it ends";

describe("issue 885: one blank row under the box over the agents panel", () => {
  test("the screen reads free and a send goes in while the panel ticks under it", async () => {
    const pane = new AgentsGapPane(GAP);
    const { send } = rig(pane);
    const view = await send("", { mode: "prepare" });
    expect(view.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const answer = await send(TEXT, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileStatus: "provisional", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual([TEXT]);
  });

  test("the panel ticks between the look and the tap: the rows hash stays the same, and the tap's send goes in", async () => {
    const pane = new AgentsGapPane(GAP);
    const { send } = rig(pane);
    const look = await send("", { mode: "prepare" });
    // Seconds pass on the phone: the timers, the token counts and an agent's task words all move.
    for (let i = 0; i < 5; i++) await send("", { mode: "prepare" });
    const later = await send("", { mode: "prepare" });
    expect(later.rowsHash).toBe(look.rowsHash);
    const answer = await send(TEXT, { fromPhone: true, rowsHash: look.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual([TEXT]);
  });

  test("without the profile's edge gap the same screen is refused unconfirmed, as the report showed", async () => {
    const pane = new AgentsGapPane(GAP);
    const { send } = rig(pane, withoutGap);
    const answer = await send(TEXT, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed" });
    expect(pane.keysSeen).toEqual([]);
    expect(pane.submitted).toEqual([]);
  });

  test("a blank row under the box, then a dialog over the panel: never sent, no Enter", async () => {
    const pane = new AgentsGapPane(GAP);
    pane.footerFor = (box, tick) => {
      const ticked = pane.tickedFooter(box, tick);
      const panelAt = ticked.findIndex((row) => /●\s+main/u.test(plainOf(row)));
      return ["", ...DIALOG, "", ...ticked.slice(panelAt)];
    };
    const { send } = rig(pane);
    const view = await send("", { mode: "prepare" });
    expect(view.surface?.modal).not.toBe("none");
    const answer = await send(TEXT, { fromPhone: true });
    expect(answer.receipt?.outcome).toBe("refused");
    expect(pane.keysSeen).not.toContain("Enter");
    expect(pane.submitted).toEqual([]);
  });
});

describe("issue 875: a command into the same screen is probed with the whole screen compared", () => {
  test("/help goes in while the agents panel ticks under the box", async () => {
    const pane = new AgentsGapPane(GAP);
    const { send } = rig(pane);
    const answer = await send("/help", { mode: "command", fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "sent", profileStatus: "provisional" });
    expect(pane.submitted).toEqual(["/help"]);
  });

  test("a dialog that opens over the box while the probe stands in it fails the probe: nothing submitted", async () => {
    const pane = new AgentsGapPane(GAP);
    pane.overFor = (box) => (box.length > 0 ? DIALOG : []);
    const { send } = rig(pane);
    const answer = await send("/help", { mode: "command", fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(pane.keysSeen).not.toContain("Enter");
    expect(pane.submitted).toEqual([]);
  });
});

describe("the gap path on a version above the profile's range still probes", () => {
  test("the probe runs on every send, and a dialog row that comes under the box with it refuses the send: nothing submitted, the box emptied", async () => {
    const pane = new AgentsGapPane(GAP);
    pane.footerFor = (box, tick) => {
      const ticked = pane.tickedFooter(box, tick);
      return box.includes("⌁") ? ["  Enter to confirm · Esc to cancel", ...ticked.slice(1)] : ticked;
    };
    const { send } = rig(pane);
    const answer = await send(TEXT, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed", profileStatus: "provisional" });
    expect(answer.receipt?.keys[0]).toBe("probe");
    expect(pane.keysSeen).not.toContain("Enter");
    expect(pane.submitted).toEqual([]);
    expect(pane.box).toBe("");
  });
});

describe("issue 885: the last rows of real Claude dialogs after the blank row are never typed into", () => {
  const DIALOGS = [
    "claude-lab--permission-bash--w82.txt",
    "claude-lab--trust-prompt--w82.txt",
    "claude-lab--ask-single-v2296--w82.txt",
    "claude-lab--menu-resume-picker-v2296--w82.txt",
    "claude-lab--menu-rewind--w82.txt",
    "claude-lab--popup-slash-all--w82.txt",
  ];
  const tailOf = (name: string, rows: number): string[] => {
    const lines = readFileSync(join(PANES, name), "utf8").replace(/\r/gu, "").split("\n");
    while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
    return lines.slice(-rows);
  };
  const KEY_ROWS = [["  Enter to confirm · Esc to cancel"], ["  Esc to cancel · Enter to select"]];
  const cases: [string, string[]][] = [
    ...DIALOGS.flatMap((name) => [1, 2, 4, 8].map((rows): [string, string[]] => [`${name} (${String(rows)} rows)`, tailOf(name, rows)])),
    ...KEY_ROWS.map((rows): [string, string[]] => [rows[0]!.trim(), rows]),
  ];
  test.each(cases)("%s: refused, nothing typed, no key", async (_what, under) => {
    const pane = new AgentsGapPane(GAP);
    pane.footerFor = (box, tick) => {
      const ticked = pane.tickedFooter(box, tick);
      const panelAt = ticked.findIndex((row) => /●\s+main/u.test(plainOf(row)));
      return ["", ...under, "", ...ticked.slice(panelAt)];
    };
    const { send } = rig(pane);
    const answer = await send(TEXT, { fromPhone: true });
    expect(answer.receipt?.outcome).toBe("refused");
    expect(pane.keysSeen).toEqual([]);
    expect(pane.box).toBe("");
    expect(pane.submitted).toEqual([]);
  });
});

describe("issue 885: an agent ends or starts between the look and the tap", () => {
  /** The footer with the last agent row gone (an agent ended) or a third one added (an agent started). */
  const panelAfterAgentChange = (pane: AgentsGapPane, change: "ends" | "starts") => (box: string, tick: number): string[] => {
    const ticked = pane.tickedFooter(box, tick);
    return change === "ends" ? ticked.slice(0, -1) : [...ticked, ticked.at(-1)!.replace("general-purpose", "Explore        ")];
  };

  test.each(["ends", "starts"] as const)("an agent %s: the rows hash moves with the screen's shape, the screen still reads free, and the send goes in after its probe", async (change) => {
    const pane = new AgentsGapPane(GAP);
    const { send } = rig(pane);
    const look = await send("", { mode: "prepare" });
    pane.footerFor = panelAfterAgentChange(pane, change);
    const later = await send("", { mode: "prepare" });
    expect(later.rowsHash).not.toBe(look.rowsHash);
    expect(later.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    const answer = await send(TEXT, { fromPhone: true, rowsHash: look.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
    expect(pane.submitted).toEqual([TEXT]);
  });

  test("the person's override, tapped on a look whose panel then changed shape, is refused as a moved screen", async () => {
    // The override road answers a screen that is not free; under the blank row the focused panel is one.
    const FOCUSED = readFileSync(join(PANES, "claude--v2-1-333-agents-panel-statusline-gap-focused--w120.txt"), "utf8");
    const pane = new AgentsGapPane(FOCUSED);
    pane.ticking = false;
    const { send } = rig(pane);
    const look = await send("", { mode: "prepare" });
    expect(look.surface?.modal).not.toBe("none");
    pane.footerFor = panelAfterAgentChange(pane, "ends");
    const answer = await send(TEXT, { fromPhone: true, override: true, rowsHash: look.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface" });
    expect(pane.keysSeen).toEqual([]);
    expect(pane.box).toBe("");
  });
});

describe("issue 879: an agent's own view, and the agents panel with an agent picked, are never typed into", () => {
  /** A pane that shows one capture as it is and keeps what reaches it. */
  class StaticPane {
    writes: string[] = [];
    keysSeen: string[] = [];
    private reads = 0;
    constructor(private readonly text: string) {}
    readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
      void request;
      this.reads++;
      return Promise.resolve(muxOk({ paneId, text: this.text, truncated: false, revision: this.reads }));
    };
    typeText = (paneId: string, text: string): Promise<MuxAck> => {
      void paneId;
      this.writes.push(text);
      return Promise.resolve(muxAck());
    };
    pasteText = (paneId: string, text: string): Promise<MuxAck> => this.typeText(paneId, text);
    writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
      void paneId;
      this.keysSeen.push(...keys);
      return Promise.resolve(muxAck());
    };
  }

  const VIEWS = ["claude--v2-1-333-agent-view--w120.txt", "claude--v2-1-333-agent-view--w82.txt", "claude--v2-1-333-agent-view-escape--w82.txt", "claude--v2-1-333-agent-view-main-focused--w82.txt"];
  // The conversation's own panel with an agent picked (`enter to view · x to stop · …` on the mode row): Enter
  // would open that agent's view and `x` would stop it. On the rule (no statusline) and under issue 885's blank row.
  const PICKED = ["claude--v2-1-333-agents-panel-agent-picked--w120.txt", "claude--v2-1-333-agents-panel-statusline-gap-agent-picked--w120.txt"];
  test.each([...VIEWS, ...PICKED])("%s: a send and a command are refused, nothing typed, no key", async (name) => {
    for (const mode of ["send", "command"] as const) {
      const pane = new StaticPane(readFileSync(join(PANES, name), "utf8"));
      const clock = { now: 1_000_000 };
      const now = (): number => clock.now;
      const protocol = new SendProtocol({
        mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
        gate: new KeyGate(pane, now),
        store: new RequestStore(join(dir, "sends"), now),
        locks: new SessionLocks(),
        ring: new RowRing(),
        profile: (harness: string) => Promise.resolve(profileFor(harness, "2.1.333", { log: () => undefined })),
        generation: () => "gen-1",
        now,
        sleep: (ms: number) => {
          clock.now += ms;
          return Promise.resolve();
        },
      });
      const text = mode === "command" ? "/help" : TEXT;
      const answer = await protocol.handle({ id: `agent-view-${String(++ids).padStart(4, "0")}`, text, mode, fromPhone: true }, { session: "main", paneId: "%1", harness: "claude" });
      expect(answer.receipt, mode).toMatchObject({ outcome: "refused", reason: "not_free", detail: "The input box is not free." });
      expect(pane.writes, mode).toEqual([]);
      expect(pane.keysSeen, mode).toEqual([]);
    }
  });
});
