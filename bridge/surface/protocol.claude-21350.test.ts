// The Send Protocol on Claude Code 2.1.350 with CLAUDE_CONFIG_DIR set: Claude draws a wrapped
// yellow `⚠ ~/.claude/CLAUDE.md … CLAUDE_CONFIG_DIR is set …` warning straight under the box's
// bottom rule, above both the idle mode row and the slash-command completion list. Before
// `commandList.header`, typing `/model` from the phone failed at S1 with `typed_not_submitted
// (modal_cue)` because `ownCommandList` returned null and the eight-row slash list read as an
// unreadable modal. With `commandList.header`, `/model` commits with Enter, `/mod` pointing at
// `/model` is still refused (`LIST_ELSEWHERE`), and a dialog cue inside a `⚠` row still stops Enter.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { muxAck, muxOk, type MuxAck, type MuxGrid, type MuxGridRequest, type MuxOutcome } from "../mux/types.ts";
import { loadProfiles, profileFor, type Profile, type VersionRange } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { KeyGate } from "./key-gate.ts";
import { RowRing, SendProtocol, SessionLocks, type SendRequest } from "./protocol.ts";
import { RequestStore } from "./requests.ts";

const CAPTURES = join(import.meta.dir, "..", "..", "web", "src", "fixtures", "surface");
const CLAUDE = loadProfiles().get("claude")!;
const RANGE: readonly [VersionRange] = [
  { range: "2.1.0 - 2.1.999", low: "2.1.0", high: "2.1.999", status: "verified", verifiedThrough: "2.1.350", verifiedOn: "2026-12-16" },
];

/** Claude Code 2.1.350 pane over the live CLAUDE_CONFIG_DIR captures: swaps mode row for the slash list when box starts with `/`. */
class ClaudeConfigDirPane {
  box = "";
  /** Optional replacement warning lines to prove modal cues inside the warning band still refuse Enter. */
  warningOverride: readonly string[] | null = null;
  submitted: string[] = [];
  keysSeen: string[] = [];
  private readonly idleHead: readonly string[];
  private readonly rule: string;
  private readonly warning: readonly string[];
  private readonly modeRow: string;
  private readonly slashRows: readonly string[];
  private revision = 1;

  constructor() {
    const idleLines = readFileSync(join(CAPTURES, "claude--v2-1-350-config-dir-idle--w120.txt"), "utf8").trimEnd().split("\n");
    const slashLines = readFileSync(join(CAPTURES, "claude--v2-1-350-config-dir-slash-model--w120.txt"), "utf8").trimEnd().split("\n");
    const idlePrompt = idleLines.findLastIndex((line) => line.includes("❯"));
    const slashPrompt = slashLines.findLastIndex((line) => line.includes("❯") && line.includes("/model"));
    this.idleHead = idleLines.slice(0, idlePrompt - 1);
    this.rule = idleLines[idlePrompt - 1]!;
    this.warning = idleLines.slice(idlePrompt + 2, idlePrompt + 4);
    this.modeRow = idleLines[idlePrompt + 4]!;
    this.slashRows = slashLines.slice(slashPrompt + 4);
  }

  private render(): string {
    const warning = this.warningOverride ?? this.warning;
    const below = this.box.startsWith("/") ? [...warning, ...this.slashRows] : [...warning, this.modeRow];
    return [...this.idleHead, this.rule, `❯\u00a0${this.box}`, this.rule, ...below].join("\n");
  }

  readGrid = (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => {
    void request;
    return Promise.resolve(muxOk({ paneId, text: this.render(), truncated: false, revision: this.revision }));
  };

  typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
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
      else if (key === "Enter" && this.box.trim().length > 0) {
        this.submitted.push(this.box);
        this.box = "";
      }
    }
    this.revision++;
    return Promise.resolve(muxAck());
  };
}

let ids = 0;

function makeRig(pane: ClaudeConfigDirPane, dir: string, profile: Profile = CLAUDE) {
  const clock = { now: 1_000_000 };
  const now = (): number => clock.now;
  const resolveProfile = (harness: string) =>
    Promise.resolve(profileFor(harness, "2.1.350", { log: () => undefined, profiles: new Map([["claude", { ...profile, versions: RANGE }]]) }));
  const sleep = (ms: number) => {
    clock.now += ms;
    return Promise.resolve();
  };
  const gate = new KeyGate(pane, now);
  const protocol = new SendProtocol({
    mux: { readGrid: pane.readGrid, typeText: pane.typeText, pasteText: pane.pasteText },
    gate,
    store: new RequestStore(join(dir, "sends"), now),
    locks: new SessionLocks(),
    ring: new RowRing(),
    profile: resolveProfile,
    generation: () => "gen-1",
    now,
    sleep,
  });
  const sendCommand = (text: string, over: Partial<SendRequest> = {}): Promise<SendAnswer> =>
    protocol.handle(
      { id: `claude-21350-${String(++ids).padStart(6, "0")}`, text, mode: "command", fromPhone: true, ...over },
      { session: "collie-rig", paneId: "w1:p1", harness: "claude" },
    );
  return { sendCommand };
}

describe("SendProtocol on Claude Code 2.1.350 with CLAUDE_CONFIG_DIR warning", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "collie-claude-21350-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("submits /model cleanly when the CLAUDE_CONFIG_DIR warning stands above the slash list", async () => {
    const pane = new ClaudeConfigDirPane();
    const { sendCommand } = makeRig(pane, dir);
    const answer = await sendCommand("/model");
    expect(answer.receipt?.outcome).toBe("sent");
    expect(pane.submitted).toEqual(["/model"]);
    expect(pane.keysSeen).toContain("Enter");
  });

  test("reproduces the pre-fix typed_not_submitted (modal_cue) refusal when commandList.header is removed", async () => {
    const pane = new ClaudeConfigDirPane();
    const { header, ...listWithoutHeader } = CLAUDE.idle.volatile.below.commandList!;
    void header;
    const preFixProfile: Profile = {
      ...CLAUDE,
      idle: {
        ...CLAUDE.idle,
        volatile: {
          ...CLAUDE.idle.volatile,
          below: { ...CLAUDE.idle.volatile.below, commandList: listWithoutHeader },
        },
      },
    };
    const { sendCommand } = makeRig(pane, dir, preFixProfile);
    const answer = await sendCommand("/model");
    expect(answer.receipt?.outcome).toBe("typed_not_submitted");
    expect(answer.receipt?.reason).toBe("modal_cue");
    expect(pane.submitted).toEqual([]);
  });

  test("refuses /mod when the slash list under the warning points at /model (listPointsElsewhere)", async () => {
    const pane = new ClaudeConfigDirPane();
    const { sendCommand } = makeRig(pane, dir);
    const answer = await sendCommand("/mod");
    expect(answer.receipt?.outcome).toBe("typed_not_submitted");
    expect(answer.receipt?.reason).toBe("modal_cue");
    expect(answer.receipt?.detail).toContain("pointed at another command");
    expect(pane.submitted).toEqual([]);
  });

  test("refuses /model when the warning header itself carries a modal key-hint cue", async () => {
    const pane = new ClaudeConfigDirPane();
    pane.warningOverride = ["  ⚠ Confirm action · Enter to confirm · Esc to cancel"];
    const { sendCommand } = makeRig(pane, dir);
    const answer = await sendCommand("/model");
    expect(answer.receipt?.outcome).toBe("typed_not_submitted");
    expect(answer.receipt?.reason).toBe("modal_cue");
    expect(pane.submitted).toEqual([]);
  });
});
