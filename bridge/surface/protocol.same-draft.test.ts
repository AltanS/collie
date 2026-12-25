// covers: bridge/surface/protocol.ts
// The phone submits a draft it took over from the box (2026-12-23). Take over copies the box's text as one line,
// so the text of the submit is not the box's own, row by row: the rows hash of the refusal stands for it. The
// bridge presses the submit key on those rows and types nothing, so the words go out once, as the box holds them.

import { expect, test } from "bun:test";
import { muxAck, type MuxAck } from "../mux/types.ts";
import { PROBE_MARKER } from "./probe-marker.ts";
import { pane, rig, ScreenPane, useScratchDir } from "./protocol.override-reach.rig.ts";

useScratchDir();

/** A box that holds a draft and draws Collie's probe character at the draft's end, as Claude Code does. */
class DraftPane extends ScreenPane {
  constructor(
    private readonly before: string,
    private readonly end: string,
  ) {
    super(before);
    if (before.split(end).length !== 2) throw new Error("the draft's end is not on the screen once");
  }
  override typeText = (paneId: string, text: string): Promise<MuxAck> => {
    void paneId;
    if (text !== PROBE_MARKER) this.writes.push({ how: "type", text });
    this.screen = this.before.replace(this.end, this.end + text);
    this.revision++;
    return Promise.resolve(muxAck());
  };
  override writeKeys = (paneId: string, keys: readonly string[]): Promise<MuxAck> => {
    void paneId;
    this.keys.push(...keys.filter((key) => key !== "Backspace"));
    if (keys.includes("Backspace")) this.screen = this.before;
    this.revision++;
    return Promise.resolve(muxAck());
  };
}

const WRAPPED = ["claude--draft-wrapped.txt", "visible"] as const;
const PARAGRAPHS = ["claude--v21314-core-draft-two-paragraphs--w120.txt", "after an empty line."] as const;

for (const [name, end] of [WRAPPED, PARAGRAPHS]) {
  test(`${name}: the refusal carries the draft, and its submit types nothing and presses Enter`, async () => {
    const screen = new DraftPane(pane(name), end);
    const r = rig(screen);
    const refused = await r.send("other words", { fromPhone: true });
    expect(refused.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
    expect(refused.draftText?.endsWith(end)).toBe(true);
    await r.send(refused.draftText!, { fromPhone: true, mode: "submit", rowsHash: refused.rowsHash! });
    expect(screen.writes).toEqual([]);
    expect(screen.keys).toEqual(["Enter"]);
  });
}

test("a submit on a box that changed since the refusal presses nothing", async () => {
  const [name, end] = WRAPPED;
  const r = rig(new DraftPane(pane(name), end));
  const refused = await r.send("other words", { fromPhone: true });
  const moved = new DraftPane(pane(name).replace("stranded", "changed"), end);
  const answer = await rig(moved).send(refused.draftText!, { fromPhone: true, mode: "submit", rowsHash: refused.rowsHash! });
  expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface" });
  expect(moved.keys).toEqual([]);
});

// Shell mode paints the prompt mark as `!`, and the frame's draft is the command alone. The phone submits a box
// that holds the very text of a send, so the refusal quotes the `!`: a message never matches a shell command.
for (const [name, harness, version, end] of [
  ["claude-lab--mode-bash-v2291--w82.txt", "claude", "2.1.325", "| head -3"],
  ["cursor--shell-mode-draft.txt", "cursor", "2026.10.16", "echo hi"],
] as const) {
  test(`${name}: a draft in shell mode is quoted with its mark, so it is no message's own text`, async () => {
    const refused = await rig(new DraftPane(pane(name), end), { harness, version }).send("other words", { fromPhone: true });
    expect(refused.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
    expect(refused.draftText).toMatch(/^! \S/u);
  });
}
