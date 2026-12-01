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
