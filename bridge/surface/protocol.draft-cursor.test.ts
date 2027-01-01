// Add to it and Replace over a draft whose cursor does not stand at its end (issue 985): the probe lands
// inside the draft, so the profile's `keys.draftEnd` brings the cursor to the end, and a second probe
// must land after the draft before anything is typed or cleared. The rig is `protocol.rig.ts`.

import { describe, expect, test } from "bun:test";
import { muxAck, type MuxAck } from "../mux/types.ts";
import type { Profile } from "../../web/src/lib/surface/profile.ts";
import { DIALOG, FakePane, LIVE_ROW, OFFERED, PROBE, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const DRAFT = "one two three four";

/** A Claude box with a cursor: text and Backspace act where it stands, Ctrl+E and Right move it. */
class CursorPane extends FakePane {
  at: number;
  /** The cursor keys do nothing. */
  deafCursor = false;

  constructor(draft: string, at: number) {
    super("claude");
    this.box = draft;
    this.at = at;
    const enter = this.writeKeys;
    const put = (what: string, text: string): Promise<MuxAck> => {
      this.calls.push(`${what}:${text}`);
      if (this.dialog === null) {
        this.box = this.box.slice(0, this.at) + text + this.box.slice(this.at);
        this.at += text.length;
      }
      this.revision++;
      this.afterInput?.(this, `${what}:${text}`);
      return Promise.resolve(muxAck());
    };
    this.typeText = (_pane, text) => put("type", text);
    this.pasteText = (_pane, text) => put("paste", text);
    this.writeKeys = async (pane, keys) => {
      for (const key of keys) {
        if (key !== "Backspace" && key !== "Right" && key !== "ctrl+e") {
          await enter(pane, [key]);
          this.at = this.box.length;
          continue;
        }
        this.keysSeen.push(key);
        this.revision++;
        if (this.dialog !== null) continue;
        if (key === "Right" || key === "ctrl+e") {
          const lineEnd = this.box.indexOf("\n", this.at);
          const to = key === "Right" ? Math.min(this.box.length, this.at + 1) : lineEnd === -1 ? this.box.length : lineEnd;
          if (!this.deafCursor) this.at = to;
        } else if (this.at > 0) {
          this.box = this.box.slice(0, this.at - 1) + this.box.slice(this.at);
          this.at--;
        }
      }
      return muxAck();
    };
  }
}

const POSITIONS = [["start", 0], ["middle", 7], ["last character", DRAFT.length - 1]] as const;

const noDraftEnd = (profile: Profile): Profile => {
  const { draftEnd, ...keys } = profile.keys;
  void draftEnd;
  return { ...profile, keys };
};

describe("Add to it and Replace over a draft whose cursor is not at its end (issue 985)", () => {
  test("idle: Replace sends the text alone, Add to it sends it after the draft", async () => {
    for (const [where, at] of POSITIONS) {
      for (const mode of ["replace", "append"] as const) {
        const pane = new CursorPane(DRAFT, at);
        const { send } = rig({ pane });
        const offer = await send("hello there");
        expect(offer.receipt, `${mode} ${where}`).toMatchObject({ outcome: "refused", reason: "draft_present", keys: ["probe", "Backspace"] });
        const answer = await send(mode === "append" ? " and more" : "hello there", { mode, rowsHash: offer.rowsHash });
        expect(answer.receipt, `${mode} ${where}`).toMatchObject({ outcome: "sent" });
        expect(pane.transcript.at(-1), `${mode} ${where}`).toBe(mode === "append" ? `> ${DRAFT} and more` : "> hello there");
      }
    }
  });

  test("in a running turn: the same, queued", async () => {
    for (const mode of ["replace", "append"] as const) {
      const pane = new CursorPane(DRAFT, 7);
      pane.over = [LIVE_ROW];
      const answer = await rig({ pane }).send(mode === "append" ? " and more" : "hello there", { mode, rowsHash: OFFERED });
      expect(answer.receipt, mode).toMatchObject({ outcome: "sent", queued: true });
      expect(pane.calls.at(-1), mode).toBe(mode === "append" ? "paste: and more" : "paste:hello there");
      expect(pane.box, mode).toBe("");
    }
  });

  test("a draft of several lines, and one that wraps over many rows", async () => {
    for (const draft of ["first line\nsecond line\n\nlast line", "word ".repeat(120).trim()]) {
      for (const at of [0, 3]) {
        const pane = new CursorPane(draft, at);
        const answer = await rig({ pane }).send("hello there", { mode: "replace", rowsHash: OFFERED });
        expect(answer.receipt).toMatchObject({ outcome: "sent" });
        expect(pane.transcript.at(-1)).toBe("> hello there");
      }
    }
  });

  test("a cursor at the end presses no cursor key", async () => {
    const pane = new CursorPane(DRAFT, DRAFT.length);
    expect((await rig({ pane }).send("hello there", { mode: "replace", rowsHash: OFFERED })).receipt).toMatchObject({ outcome: "sent" });
    expect(pane.keysSeen).not.toContain("ctrl+e");
  });

  test("a plain send never moves the cursor: it makes the offer", async () => {
    const pane = new CursorPane(DRAFT, 7);
    expect((await rig({ pane }).send("hello there")).offers).toEqual(["append", "replace", "cancel"]);
    expect(pane.keysSeen).toEqual(["Backspace"]);
    expect(pane.at).toBe(7);
  });

  test("a harness that does not move its cursor: refused after the second probe, the draft kept, nothing typed", async () => {
    for (const mode of ["replace", "append"] as const) {
      const pane = new CursorPane(DRAFT, 7);
      pane.deafCursor = true;
      const answer = await rig({ pane }).send("hello there", { mode, rowsHash: OFFERED });
      expect(answer.receipt, mode).toMatchObject({ outcome: "refused" });
      expect(pane.calls, mode).toEqual([`type:${PROBE}`, `type:${PROBE}`]);
      expect(pane.keysSeen, mode).not.toContain("Enter");
      expect(pane.box, mode).toBe(DRAFT);
    }
  });

  test("a profile with no cursor key: refused as before, no key but the probe's Backspace", async () => {
    const pane = new CursorPane(DRAFT, 7);
    const answer = await rig({ pane, edit: noDraftEnd }).send("hello there", { mode: "replace", rowsHash: OFFERED });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present", keys: ["probe", "Backspace"] });
    expect(pane.box).toBe(DRAFT);
  });

  test("a dialog that opens with the first or the second probe: refused, nothing typed or cleared, no Enter", async () => {
    for (const probeNo of [1, 2]) {
      for (const over of [[], [LIVE_ROW]]) {
        const pane = new CursorPane(DRAFT, 7);
        pane.over = over;
        let probes = 0;
        pane.afterInput = (p, what) => {
          if (what === `type:${PROBE}` && ++probes === probeNo) p.dialog = DIALOG;
        };
        const answer = await rig({ pane }).send("hello there", { mode: "replace", rowsHash: OFFERED });
        expect(answer.receipt).toMatchObject({ outcome: "refused" });
        expect(pane.keysSeen).not.toContain("Enter");
        expect(pane.calls.every((call) => call === `type:${PROBE}`)).toBe(true);
        expect(pane.box.replace(PROBE, "")).toBe(DRAFT);
      }
    }
  });
});
