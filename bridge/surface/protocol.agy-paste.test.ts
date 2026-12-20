// Long and multi-line sends on agy 1.5.30 (lab 2026-12-13, zero model turns):
//  - One bracketed paste (`pasteBlock`) folds to `[Pasted text #N +M lines]` past the line threshold
//    (M counts lines, not line breaks) or `[Pasted text #N C chars]` when any line passes 1,000 chars
//    under the line threshold (C counts total characters including newlines).
//  - Unfolded drafts that grow past the box viewport scroll inside the box and draw `> ↑ N more lines`
//    on the prompt row, with the visible tail rows below it (`idle.frame.scroll.promptMarker`).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { wholeDraft } from "../../web/src/lib/surface/frame.ts";
import { loadProfiles, parseProfile, ProfileError, profileFor } from "../../web/src/lib/surface/profile.ts";
import { muxAck, type MuxAck } from "../mux/types.ts";
import { boxMatches, boxMatchesTail, wholePaste } from "./protocol.ts";
import { FakePane, OFFERED, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const RULE = "─".repeat(60);
const STATUS = "? for shortcuts                                  auto · model";

const agyMatch = profileFor("agy", "1.5.30", { log: () => undefined })!;
const agyIdle = loadProfiles().get("agy")!.idle;
const agyCollapse = new RegExp(agyMatch.profile.collapse.pattern, "uy");

const readAgy = (screen: string) =>
  surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 1, rows: splitLines(parseAnsi(screen)), ask: null }, agyIdle);

describe("agy 1.5.30 collapse forms: +M lines (line count) and C chars (total length)", () => {
  test("multi-line whole paste matches exact line count, rejects off-by-one and Claude's break count", () => {
    const lines = Array.from({ length: 28 }, (_, i) => `item ${String(i + 1)}`);
    const whole = wholePaste(agyMatch, lines);
    expect(whole).toMatchObject({ images: 0, foldsLines: true });
    expect(boxMatches("[Pasted text #1 +28 lines]", "", lines, agyCollapse, whole)).toBe(true);
    // Wrapped across a narrow box still proves the paste.
    expect(boxMatches("[Pasted text #1 +28\nlines]", "", lines, agyCollapse, whole)).toBe(true);
    for (const bad of ["[Pasted text #1 +27 lines]", "[Pasted text #1 +29 lines]", "[Pasted text #1 +28 lines] extra", "[Pasted text #1 28 chars]"]) {
      expect(boxMatches(bad, "", lines, agyCollapse, whole)).toBe(false);
    }
  });

  test("char-count fold matches exact character length for 1-line and multi-line whole pastes", () => {
    const one = ["x".repeat(1001)];
    const wholeOne = wholePaste(agyMatch, one);
    expect(boxMatches("[Pasted text #5 1001 chars]", "", one, agyCollapse, wholeOne)).toBe(true);
    expect(boxMatches("[Pasted text #5 1000 chars]", "", one, agyCollapse, wholeOne)).toBe(false);

    // 2 lines (1024 + "\n" + 10 = 1035 chars): agy folds by total character count, not +2 lines.
    const two = ["x".repeat(1024), "y".repeat(10)];
    const wholeTwo = wholePaste(agyMatch, two);
    expect(boxMatches("[Pasted text #6 1035 chars]", "", two, agyCollapse, wholeTwo)).toBe(true);
    expect(boxMatches("[Pasted text #6\n1035 chars]", "", two, agyCollapse, wholeTwo)).toBe(true);
    // Wrapped inside the number itself still proves the paste, while a wrong split with spaces does not.
    expect(boxMatches("[Pasted text #6 10\n35 chars]", "", two, agyCollapse, wholeTwo)).toBe(true);
    expect(boxMatches("[Pasted text #61 035 chars]", "", two, agyCollapse, wholeTwo)).toBe(false);
    expect(boxMatches("[Pasted text #6 1034 chars]", "", two, agyCollapse, wholeTwo)).toBe(false);
  });

  test("single-line paste without pasteBlock (tmux) verifies exact char count", () => {
    const line = "x".repeat(1001);
    expect(boxMatches("[Pasted text #1 1001 chars]", "", [line], agyCollapse, null)).toBe(true);
    expect(boxMatches("[Pasted text #1 1000 chars]", "", [line], agyCollapse, null)).toBe(false);
  });

  test("char-count fold accepts Unicode code-point counts (agy 1.5.30 counts emojis as 1 char)", () => {
    // 10 emojis + 995 ASCII = 1,005 code points (1,015 UTF-16 units); lab 2026-12-13 saw `[Pasted text #1 1005 chars]`.
    const emojiLine = `${"🚀".repeat(10)}${"a".repeat(995)}`;
    const whole = wholePaste(agyMatch, [emojiLine]);
    expect(boxMatches("[Pasted text #1 1005 chars]", "", [emojiLine], agyCollapse, whole)).toBe(true);
    expect(boxMatches("[Pasted text #1 10\n05 chars]", "", [emojiLine], agyCollapse, whole)).toBe(true);
    expect(boxMatches("[Pasted text #1 1005 chars]", "", [emojiLine], agyCollapse, null)).toBe(true);
    expect(boxMatches("[Pasted text #1 1004 chars]", "", [emojiLine], agyCollapse, whole)).toBe(false);
  });
});

describe("agy 1.5.30 scrolled box (`> ↑ N more lines` on prompt row)", () => {
  const mainScrolled = [
    "  Welcome",
    "",
    RULE,
    "> ↑ 9 more lines",
    "  - line ten",
    "  - line eleven",
    RULE,
    STATUS,
  ].join("\n");

  const railScrolled = [
    "  Welcome",
    "",
    RULE,
    "> ↑ 2 more lines",
    "  - tail one",
    "  - tail two",
    RULE,
    "  ● Agent(explore)",
    RULE,
    STATUS,
  ].join("\n");

  test("main frame: reads as scrolled draft and strips the `↑ N more lines` prompt row from interior.text", () => {
    const read = readAgy(mainScrolled);
    expect(read.frame?.scrolled).toBe(true);
    expect(wholeDraft(read.frame!)).toBeNull();
    expect(read.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(read.frame!.interior.text).toBe("- line ten - line eleven");
    expect(boxMatchesTail(read.frame!.interior.text, "", ["head", "- line ten", "- line eleven"])).toBe(true);
    expect(boxMatchesTail(read.frame!.interior.text, "", ["head", "- line ten", "- wrong"])).toBe(false);
  });

  test("rail alternate frame: reads as scrolled draft and strips the prompt marker", () => {
    const read = readAgy(railScrolled);
    expect(read.frame?.scrolled).toBe(true);
    expect(wholeDraft(read.frame!)).toBeNull();
    expect(read.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
    expect(read.frame!.interior.text).toBe("- tail one - tail two");
  });

  test("a 1-row box literally holding `↑ 2 more lines` with no rows below is not scrolled", () => {
    const single = ["  Welcome", "", RULE, "> ↑ 2 more lines", RULE, STATUS].join("\n");
    const read = readAgy(single);
    expect(read.frame?.scrolled).toBeUndefined();
    expect(wholeDraft(read.frame!)).toBe("↑ 2 more lines");
  });

  test("idle.frame.scroll.promptMarker parses on agy and rejects invalid regexes", () => {
    const agy = loadProfiles().get("agy")!;
    expect(agy.idle.frame.scroll).toEqual({ keeps: "tail", rows: 60, promptMarker: "^↑ \\d+ more lines?$" });
    expect(agy.idle.frameAlternates?.[0]?.scroll).toEqual({ keeps: "tail", rows: 60, promptMarker: "^↑ \\d+ more lines?$" });
    const raw = parseJsonObject(readFileSync(join(import.meta.dir, "..", "..", "web", "src", "lib", "surface", "profiles", "agy.json"), "utf8"))!;
    const idle = asJsonObject(raw["idle"])!;
    const frame = asJsonObject(idle["frame"])!;
    const bad = { ...raw, idle: { ...idle, frame: { ...frame, scroll: { keeps: "tail", rows: 60, promptMarker: "[unclosed" } } } };
    let path: string | null = null;
    try {
      parseProfile(bad);
    } catch (caught) {
      if (caught instanceof ProfileError) path = caught.path;
    }
    expect(path).toBe("idle.frame.scroll.promptMarker");
  });
});

/**
 * Fake agy 1.5.30 pane modelling both folding (`pasteBlock`) and box scrolling (`> ↑ N more lines`):
 *  - A whole paste of >= 16 lines folds to `[Pasted text #N +M lines]`.
 *  - A whole paste under 16 lines with any line > 1000 chars folds to `[Pasted text #N C chars]`.
 *  - Any other draft renders wrapped at 56 cols; past `cap` visual rows, row 0 becomes `> ↑ K more lines`
 *    above the last `cap` visual rows.
 */
class Agy1530Pane extends FakePane {
  readonly cap: number;
  private pasteCount = 0;

  constructor(cap = 6) {
    super("generic");
    this.cap = cap;
    this.transcript = ["  Welcome"];
    this.status = [STATUS];
  }

  override pasteBlock = (_paneId: string, text: string): Promise<MuxAck> => {
    const lines = text.split("\n");
    if (lines.length >= 16) {
      this.pasteCount++;
      this.box += `[Pasted text #${String(this.pasteCount)} +${String(lines.length)} lines]`;
      return Promise.resolve(muxAck());
    }
    if (lines.some((line) => line.length > 1000)) {
      this.pasteCount++;
      this.box += `[Pasted text #${String(this.pasteCount)} ${String(text.length)} chars]`;
      return Promise.resolve(muxAck());
    }
    this.box += text;
    return Promise.resolve(muxAck());
  };

  override render(): string {
    const out = [...this.transcript, "", RULE];
    if (this.box === "") {
      out.push("> ");
    } else {
      const visual: string[] = [];
      for (const line of this.box.split("\n")) {
        const chunks = line.length === 0 ? [""] : (line.match(/.{1,56}/gu) ?? [""]);
        visual.push(...chunks);
      }
      if (visual.length <= this.cap) {
        visual.forEach((row, i) => out.push(i === 0 ? `> ${row}` : `  ${row}`));
      } else {
        const hidden = visual.length - this.cap;
        out.push(`> ↑ ${String(hidden)} more lines`);
        for (const row of visual.slice(-this.cap)) out.push(`  ${row}`);
      }
    }
    out.push(RULE, ...this.status);
    return out.join("\n");
  }
}

describe("SendProtocol on agy 1.5.30: folded whole pastes and scrolled literal drafts", () => {
  test("28-line message over Herdr (pasteBlock): folds to +28 lines, submits with Enter", async () => {
    const pane = new Agy1530Pane();
    const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: true });
    const msg = Array.from({ length: 28 }, (_, i) => `- item ${String(i + 1)}`).join("\n");
    const answer = await send(msg);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
    expect(answer.receipt?.keys).not.toContain("ctrl+j");
  });

  test("2-line message with a >1000-char line over Herdr (pasteBlock): folds to C chars, submits with Enter", async () => {
    const pane = new Agy1530Pane();
    const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: true });
    const msg = `${"a".repeat(1024)}\nshort tail`;
    const answer = await send(msg);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
  });

  test("3 paragraphs of 800 chars over Herdr (pasteBlock): stays literal, scrolls to `> ↑ N more lines`, confirms by tail and submits", async () => {
    const pane = new Agy1530Pane(6);
    const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: true });
    const msg = [1, 2, 3].map((n) => `P${String(n)} ${"word ".repeat(155).trim()}`).join("\n");
    const answer = await send(msg);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.detail).toContain("compared those with the end of the text");
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
  });

  test("28-line message without pasteBlock (tmux / herdr-core): scrolls to `> ↑ N more lines`, confirms by tail and submits", async () => {
    const pane = new Agy1530Pane(6);
    const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: false });
    const msg = Array.from({ length: 28 }, (_, i) => `- item ${String(i + 1)}`).join("\n");
    const answer = await send(msg);
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(answer.receipt?.detail).toContain("compared those with the end of the text");
    expect(answer.receipt?.keys.at(-1)).toBe("Enter");
  });

  test("Replace on an unknown pre-existing scrolled draft refuses before pressing Backspace", async () => {
    const pane = new Agy1530Pane(4);
    pane.box = Array.from({ length: 12 }, (_, i) => `preexisting line ${String(i + 1)}`).join("\n");
    const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: true });
    const answer = await send("replacement", { mode: "replace", rowsHash: OFFERED });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "draft_present" });
    expect(answer.receipt?.detail).toContain("taller than the box");
    expect(pane.keysSeen).toEqual([]);
  });

  test("single-line send with curly left quotes uses pasteBlock instead of typeText (#954)", async () => {
    for (const msg of ["她说\u201c你好\u201d", "check \u2018this\u2019 value"]) {
      const pane = new Agy1530Pane();
      const pasted: string[] = [];
      const typed: string[] = [];
      const origPaste = pane.pasteBlock;
      pane.pasteBlock = (paneId, text) => {
        pasted.push(text);
        return origPaste(paneId, text);
      };
      const origType = pane.typeText;
      pane.typeText = (paneId, text) => {
        typed.push(text);
        return origType(paneId, text);
      };
      const { send } = rig({ pane, harness: "agy", version: "1.5.30", block: true });
      const answer = await send(msg);
      expect(answer.receipt).toMatchObject({ outcome: "sent" });
      expect(pasted).toEqual([msg]);
      expect(typed).not.toContain(msg);
    }
  });

  test("single-line send without blockChars or with a reserved lead stays typed", () => {
    expect(wholePaste(agyMatch, ["plain ascii text"])).toBeNull();
    expect(wholePaste(agyMatch, ["closing \u201d and \u2019 only"])).toBeNull();
    expect(wholePaste(agyMatch, ["/cmd \u201carg\u201d"])).toBeNull();
  });

  test("paste.blockChars requires a non-empty string and paste.block", () => {
    const base = asJsonObject(parseJsonObject(readFileSync(join(import.meta.dir, "../../web/src/lib/surface/profiles/agy.json"), "utf8")));
    expect(() => parseProfile({ ...base, paste: { bracketed: true, blockChars: "\u201c" } })).toThrow(ProfileError);
    expect(() => parseProfile({ ...base, paste: { bracketed: true, block: true, blockChars: "" } })).toThrow(ProfileError);
    expect(parseProfile({ ...base, paste: { bracketed: true, block: true, blockChars: "\u201c\u2018" } }).paste?.blockChars).toBe("\u201c\u2018");
  });
});
