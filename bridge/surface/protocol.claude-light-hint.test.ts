// The Send Protocol and Clear on Claude Code 2.1.348's light theme (issue 937): the empty-box hint is
// painted in `rgb(95,95,95)` with no faint attribute (`ESC[2m`). Before `idle.placeholders.fg` listed
// `rgb(95,95,95)`, every send, Replace and Clear against a light-theme Claude session saw the hint as a
// typed draft and failed with `draft_present`. Now the pure read sees `composer: "empty"`, so Send,
// Replace, Add, Clear and WalkyTalky all behave cleanly with zero extra probes, while real typed drafts
// in default ink or black `rgb(0,0,0)` stay protected.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { loadProfiles, profileFor, type VersionRange } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { ClearService } from "./clear.ts";
import { HoldStore } from "./holds.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const CAPTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface");
const CLAUDE = loadProfiles().get("claude")!;
const ESC = String.fromCodePoint(0x1b);
const LIGHT_HINT_SGR = `${ESC}[38;2;95;95;95m`;
const RANGE: readonly [VersionRange] = [
  { range: "2.1.0 - 2.1.999", low: "2.1.0", high: "2.1.999", status: "verified", verifiedThrough: "2.1.348", verifiedOn: "2026-12-16" },
];

/** Claude Code 2.1.348 light-theme pane over the surface fixture: redraws the rgb(95,95,95) hint whenever the box is empty. */
class ClaudeLightPane {
  box = "";
  hint = 'Try "refactor <filepath>"';
  /** Draw a reverse-video cursor cell on the first letter of the empty-box hint. */
  cursorOnFirst = false;
  /** Foreground style of typed text: terminal default ink or explicit black rgb(0,0,0). */
  typedPaint: "default" | "black" = "default";
  submitted: string[] = [];
  keysSeen: string[] = [];
  writes: string[] = [];
  private readonly rows: string[];
  private readonly prompt: number;
  private revision = 1;

  constructor() {
    this.rows = readFileSync(join(CAPTURES, "claude--v2-1-348-light-idle--w100.txt"), "utf8").split("\n");
    this.prompt = this.rows.findLastIndex((row) => row.startsWith("❯"));
  }

  private renderBoxRows(): string[] {
    if (this.box === "") {
      if (this.cursorOnFirst && this.hint.length > 1) {
        return [`❯\u00a0${ESC}[0m${ESC}[7m${this.hint[0]}${ESC}[0m${LIGHT_HINT_SGR}${this.hint.slice(1)}${ESC}[0m`];
      }
      return [`❯\u00a0${ESC}[0m${LIGHT_HINT_SGR}${this.hint}${ESC}[0m`];
    }
    return this.box.split("\n").map((line, i) => {
      const typed = this.typedPaint === "black" ? `${ESC}[38;2;0;0;0m${line}${ESC}[0m` : line;
      return i === 0 ? `❯\u00a0${ESC}[0m${typed}` : `  ${ESC}[0m${typed}`;
    });
  }

  private render(): string {
    const rows = [...this.rows.slice(0, this.prompt), ...this.renderBoxRows(), ...this.rows.slice(this.prompt + 1)];
    return rows.join("\n");
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    return Promise.resolve(muxOk({ paneId, text: this.render(), truncated: false, revision: this.revision }));
  };

  typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    this.writes.push(text);
    this.box += text;
    this.revision++;
    return Promise.resolve(muxAck());
  };

  pasteText = (paneId: string, text: string): Promise<MuxAck> => this.typeText(paneId, text);

  writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    for (const key of keys) {
      this.keysSeen.push(key);
      if (key === "Backspace") this.box = [...this.box].slice(0, -1).join("");
      else if (key === "ctrl+j") this.box += "\n";
      else if (key === "Enter" && this.box.trim().length > 0) {
        this.submitted.push(this.box);
        this.box = "";
      }
      this.revision++;
    }
    return Promise.resolve(muxAck());
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collie-claude-light-hint-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let ids = 0;

function rig(pane: ClaudeLightPane, options: { holds?: boolean } = {}) {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const profile = (harness: string) =>
    Promise.resolve(profileFor(harness, "2.1.348", { log: () => undefined, profiles: new Map([["claude", { ...CLAUDE, versions: RANGE }]]) }));
  const sleep = (ms: number) => {
    clock.now += ms;
    return Promise.resolve();
  };
  const gate = new KeyGate(pane, now);
  const holds = options.holds ? new HoldStore(join(dir, "held"), now) : undefined;
  const protocol = new SendProtocol({
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
    gate,
    store: new RequestStore(join(dir, "sends"), now),
    holds,
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile,
    generation: () => "gen-1",
    now,
    sleep,
  });
  const send = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    protocol.handle({ id: `claude-light-${String(++ids).padStart(6, "0")}`, text, mode: "send", ...over }, { session: "main", paneId: "%1", harness: "claude" });
  const clear = new ClearService({ mux: pane, gate, profile, sleep });
  const clearBox = () => clear.handle(`claude-light-clear-${String(++ids).padStart(6, "0")}`, "%1", "claude");
  return { send, clearBox };
}

describe("Claude Code 2.1.348 light theme: empty-box hint sends cleanly without draft_present (issue 937)", () => {
  test("a pure read sees composer empty, and Send submits with zero draft probe", async () => {
    const pane = new ClaudeLightPane();
    const { send } = rig(pane);
    const view = await send("", { mode: "prepare" });
    expect(view.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });

    const answer = await send("please run the tests");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(answer.receipt?.reason).toBeUndefined();
    expect(answer.receipt?.gapsMs.proof).toBeUndefined();
    expect(pane.writes).toEqual(["please run the tests"]);
    expect(pane.submitted).toEqual(["please run the tests"]);
  });

  test("Send works when the light-theme hint has a reverse-video cursor cell on its first letter", async () => {
    const pane = new ClaudeLightPane();
    pane.cursorOnFirst = true;
    const { send } = rig(pane);
    const answer = await send("please run the tests");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.submitted).toEqual(["please run the tests"]);
  });

  test("Send works over an arbitrary light-theme ghost suggestion in rgb(95,95,95)", async () => {
    const pane = new ClaudeLightPane();
    pane.hint = "cat hello.txt to verify";
    const { send } = rig(pane);
    const view = await send("", { mode: "prepare" });
    expect(view.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });

    const answer = await send("please run the tests");
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.submitted).toEqual(["please run the tests"]);
  });

  test("Replace on an empty light-theme box showing the hint sends without draft_present or Backspaces", async () => {
    const pane = new ClaudeLightPane();
    const { send } = rig(pane);
    const prep = await send("", { mode: "prepare" });
    const answer = await send("please run the tests", { mode: "replace", rowsHash: prep.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.keysSeen).toEqual(["Enter"]);
    expect(pane.submitted).toEqual(["please run the tests"]);
  });

  test("Clear on an empty light-theme box showing the hint refuses no_draft without pressing any key", async () => {
    const pane = new ClaudeLightPane();
    const { clearBox } = rig(pane);
    const answer = await clearBox();
    expect(answer).toMatchObject({ kind: "receipt", receipt: { outcome: "refused", reason: "no_draft" }, pressed: false });
    expect(pane.writes).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
  });

  test("WalkyTalky delivery (draftHolds) sends straight into an empty light-theme box", async () => {
    const pane = new ClaudeLightPane();
    const { send } = rig(pane, { holds: true });
    const answer = await send("message from another agent", { draftHolds: true, holdUntil: 2_000_000 });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.submitted).toEqual(["message from another agent"]);
  });
});

describe("Claude Code 2.1.348 light theme: real typed drafts stay protected and clearable (issue 937)", () => {
  for (const paint of ["default", "black"] as const) {
    test(`${paint} ink: Send over a real typed draft refuses draft_present and leaves the draft untouched`, async () => {
      const pane = new ClaudeLightPane();
      pane.typedPaint = paint;
      pane.box = "my unsent thought";
      const { send } = rig(pane);
      const answer = await send("please run the tests");
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present", keys: ["probe", "Backspace"] });
      expect(answer.offers).toEqual(["append", "replace", "cancel"]);
      expect(pane.box).toBe("my unsent thought");
      expect(pane.submitted).toEqual([]);
    });

    test(`${paint} ink: Replace clears the typed draft, sees the redrawn rgb(95,95,95) hint as empty, and sends`, async () => {
      const pane = new ClaudeLightPane();
      pane.typedPaint = paint;
      pane.box = "old draft";
      const { send } = rig(pane);
      const prep = await send("", { mode: "prepare" });
      expect(prep.surface).toMatchObject({ composer: "draft" });
      const answer = await send("new message", { mode: "replace", rowsHash: prep.rowsHash });
      expect(answer.receipt).toMatchObject({ outcome: "sent" });
      expect(pane.submitted).toEqual(["new message"]);
    });

    test(`${paint} ink: Clear deletes the typed draft, sees the redrawn rgb(95,95,95) hint as empty, and returns cleared`, async () => {
      const pane = new ClaudeLightPane();
      pane.typedPaint = paint;
      pane.box = "old draft";
      const { clearBox } = rig(pane);
      const answer = await clearBox();
      expect(answer).toMatchObject({ kind: "receipt", receipt: { outcome: "cleared", draft: "old draft" }, pressed: true });
      expect(pane.box).toBe("");
    });
  }

  test("Add appends to a real typed draft in light theme", async () => {
    const pane = new ClaudeLightPane();
    pane.typedPaint = "black";
    pane.box = "first part";
    const { send } = rig(pane);
    const prep = await send("", { mode: "prepare" });
    const answer = await send(" second part", { mode: "append", rowsHash: prep.rowsHash });
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.submitted).toEqual(["first part second part"]);
  });

  test("WalkyTalky delivery (draftHolds) holds over a real typed draft in light theme without probing", async () => {
    const pane = new ClaudeLightPane();
    pane.typedPaint = "black";
    pane.box = "typing at the desk";
    const { send } = rig(pane, { holds: true });
    const answer = await send("message from another agent", { draftHolds: true, holdUntil: 2_000_000 });
    expect(answer.receipt).toMatchObject({ outcome: "held", keys: [] });
    expect(pane.writes).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
    expect(pane.box).toBe("typing at the desk");
  });
});
