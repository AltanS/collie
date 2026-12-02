// The Send Protocol against the scripted fake multiplexer: part image paths (#694, ADR 0010's
// 2026-12-02 addendum). The rig is `protocol.rig.ts`.
//
// Claude Code cuts a whole-text paste at each newline and at each space before an absolute path, and
// the shapes differ by version, as the lab notes in `claude.json` (`paste.imageNote`) and the field
// measure of #694 record them:
//   2.1.305  any existing image file at an absolute path becomes `[Image #N]`, every other piece stays
//            (a missing file stays text), and the kept pieces join by newlines (lab 2026-10-21; the
//            blank pieces are not measured, the rig keeps them as the form before #694 did);
//   2.1.306  the same, and once one is taken the blank pieces and the image paths that are no file leave
//            the kept text (live 2026-11-05, #694);
//   2.1.312  only a lone path is attached; a path among other text stays text (lab 2026-10-30, the
//            fixture `claude--v2312-draft-upload-path--w100.txt`).
// The bridge asks the disk about no path a person typed. A send is proven when the box holds the text
// with Collie's own uploads taken (the rest kept as 2.1.306 or as 2.1.305 keeps it), with every image
// path taken, or with none taken; any other box gets no Enter.

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liftForms, liftedPaste } from "../../web/src/lib/harness/claude/paste.ts";
import { isUploadImagePath } from "../../web/src/lib/upload-path.ts";
import { profileFor } from "../../web/src/lib/surface/profile.ts";
import { SendProtocol, wholePaste, type SendRequest } from "./protocol.ts";
import { FakePane, dir, nextId, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const MEASURED = profileFor("claude", "2.1.304", { log: () => undefined });
const UPLOAD = "/home/me/.local/state/collie/uploads/w1_p1-mf3x9q-0a1b2c3d.png";
const GONE_UPLOAD = "/home/me/.local/state/collie/uploads/w1_p1-mf3x9q-ffffffff.png";
const P = "/home/me/shots/p.png";
const N = "/home/me/shots/gone.png";
const FIVE = ["line one", "line two", "line three", "line four", "line five"];
const BODY = (count: number, from = 1): string[] => Array.from({ length: count }, (_, i) => `line ${String(from + i)} ${"word ".repeat(20).trim()}`);
const TWO = BODY(2).join("\n");
const NEXT_TWO = BODY(2, 3).join("\n");
const FOUR = BODY(4).join("\n");

/** The three measured shapes, by the version the rig matches. */
type Release = "2.1.305" | "2.1.306" | "2.1.312";
const CLAUDE_RELEASES: readonly Release[] = ["2.1.305", "2.1.306", "2.1.312"];

function enters(pane: FakePane): number {
  return pane.keysSeen.filter((key) => key === "Enter").length;
}

/** A fake Claude pane of one release's shape that attaches `files`. */
function claudePane(release: Release, files: readonly string[]): FakePane {
  const pane = new FakePane("claude");
  pane.imageFiles = files;
  // 2.1.312 attaches a path only when it is the whole paste; 2.1.305 keeps every piece it did not attach.
  pane.imagesOnlyAlone = release === "2.1.312";
  pane.keepsUnattached = release === "2.1.305";
  return pane;
}

/** A pane that draws `box` after the paste, whatever the paste held. */
function drawing(box: string): FakePane {
  const pane = new FakePane("claude");
  pane.afterInput = (p, what) => {
    if (what.startsWith("block:")) p.box = box;
  };
  return pane;
}

/** A rig whose disk check answers for `uploads` only and records every path it was asked about. */
function rigAsking(pane: FakePane, uploads: readonly string[], version = "2.1.200") {
  const asked: string[] = [];
  const built = rig({ block: true, pane, version });
  const protocol = new SendProtocol({ ...built.deps, imageFile: (path) => (asked.push(path), uploads.includes(path)) });
  const where = { session: "main", paneId: "%1", harness: "claude" };
  const send = async (text: string, mode: "send" | "replace" | "append" = "send") => {
    // Replace and Add answer an offer: the person's tap carries the rows hash of the screen they saw (ADR 0166).
    if (mode === "send") return protocol.handle({ id: nextId(), text, mode }, where);
    const offered = await protocol.handle({ id: nextId(), text: "", mode: "prepare" }, where);
    const request: SendRequest = { id: nextId(), text, mode, rowsHash: offered.rowsHash };
    return protocol.handle(request, where);
  };
  return { asked, send };
}

describe("an image path a person typed, on each measured shape", () => {
  // Twelve typed line breaks; with the two image paths taken and the cut before the document, +14.
  const SEVEN = (name: string): string => Array.from({ length: 7 }, (_, i) => `${name} ${String(i + 1)}`).join("\n");
  const A = "/home/me/shots/2026-11-05-a.png";
  const B = "/home/me/shots/2026-11-05-b.png";
  const C = "/home/me/shots/2026-11-05-c.png";
  const DOC = "/home/me/files/spec.docx";
  const REAL = `${SEVEN("task one")} ${A} and task 2 - ${SEVEN("task two")} ${DOC} ${B} ${C}`;

  for (const version of CLAUDE_RELEASES) {
    const alone = version === "2.1.312";
    test(`the field message of #694 is sent once, and no typed path is looked up (${version})`, async () => {
      const pane = claudePane(version, [A, B, C]);
      const { asked, send } = rigAsking(pane, [], version);
      expect((await send(REAL)).receipt).toMatchObject({ outcome: "sent" });
      expect(enters(pane)).toBe(1);
      expect(pane.calls.filter((call) => call.startsWith("block:"))).toEqual([`block:${REAL}`]);
      expect(pane.transcript.at(-1)).toBe(alone ? "> [Pasted text #1 +12 lines]" : "> [Image #1][Image #2][Pasted text #3 +14 lines]");
      expect(asked).toEqual([]);
    });

    for (const path of ["/home/me/shots/x.png", "/home/me/shots/X.PNG", "/home/me/shots/x.jpg", "/home/me/shots/x.jpeg", "/home/me/shots/x.gif", "/home/me/shots/x.webp", "/home/me/my shots/with space.png"]) {
      for (const [where, gap] of [["after a space", " "], ["on a line of its own", "\n"]] as const) {
        test(`${path} ${where}, ending a long message, is sent (${version})`, async () => {
          const pane = claudePane(version, [path]);
          const { send } = rigAsking(pane, [], version);
          expect((await send(`${FIVE.join("\n")}${gap}${path}`)).receipt).toMatchObject({ outcome: "sent" });
          expect(enters(pane)).toBe(1);
          const literal = gap === "\n" ? "> [Pasted text #1 +5 lines]" : "> [Pasted text #1 +4 lines]";
          expect(pane.transcript.at(-1)).toBe(alone ? literal : "> [Image #1][Pasted text #2 +4 lines]");
        });
      }
    }

    test(`an image path that is no file stays text, and the send goes (${version})`, async () => {
      const pane = claudePane(version, []);
      const { send } = rigAsking(pane, [], version);
      expect((await send(`${FIVE.join("\n")} ${N}`)).receipt).toMatchObject({ outcome: "sent" });
      expect(pane.transcript.at(-1)).toBe("> [Pasted text #1 +4 lines]");
    });
  }

  test("the two image tokens may stand apart in the box, as Claude Code draws them", async () => {
    const pane = claudePane("2.1.306", [B, C]);
    pane.afterInput = (p, what) => {
      if (what.startsWith("block:")) p.box = p.box.replace(/(\[Image #\d+\])(?=\[Image)/gu, "$1 ");
    };
    const { send } = rigAsking(pane, []);
    expect((await send(REAL)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1] [Image #2][Pasted text #3 +14 lines]");
  });

  for (const [name, ending] of [
    ["an existing .bmp", "/home/me/shots/x.bmp"],
    ["an existing .svg", "/home/me/shots/x.svg"],
    ["a relative path", "shots/a.png"],
    ["a home path", "~/x.png"],
    ["an image path with words after it", "/home/me/shots/a.png words"],
  ] as const) {
    test(`${name} is text: no image form at all, and the send goes`, async () => {
      const whole = wholePaste(MEASURED, [...FIVE.slice(0, 4), `${FIVE[4]} ${ending}`], () => true);
      expect(whole?.images).toBe(0);
      expect(whole?.everyImage).toBeUndefined();
      // Claude Code takes none of these (lab, 2.1.305), so the pane attaches nothing.
      const pane = claudePane("2.1.306", []);
      const { send } = rigAsking(pane, []);
      expect((await send(`${FIVE.join("\n")} ${ending}`)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
      expect(pane.transcript.at(-1)).toBe("> [Pasted text #1 +4 lines]");
    });
  }

  test("one typed image that exists and one that does not match no form: the send stalls, no Enter (the stated limit)", async () => {
    const pane = claudePane("2.1.306", [P]);
    const { send } = rigAsking(pane, []);
    expect((await send(`${FOUR} ${N} ${P}`)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
    expect(pane.box).toBe("[Image #1][Pasted text #2 +3 lines]");
    expect(pane.keysSeen).not.toContain("Enter");
  });

  for (const box of ["[Image #1][Pasted text #2 +3 lines]", "[Image #1][Pasted text #2 +5 lines]", "[Pasted text #1 +4 lines]", "[Image #1][Image #2][Pasted text #3 +4 lines]", "[Image #1]"]) {
    test(`one typed image path: the box ${box} gets no Enter`, async () => {
      const pane = drawing(box);
      const { send } = rigAsking(pane, []);
      expect((await send(`${FIVE.join("\n")}\n${P}`)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
      expect(pane.keysSeen).not.toContain("Enter");
    });
  }

  for (const box of [
    "[Image #1][Image #2][Pasted text #3 +13 lines]",
    "[Image #1][Image #2][Pasted text #3 +15 lines]",
    "[Image #1][Image #2][Pasted text #3 +12 lines]",
    "[Image #1][Pasted text #2 +14 lines]",
    "[Pasted text #1 +14 lines]",
    "[Image #1][Image #2][Image #3][Pasted text #4 +14 lines]",
  ]) {
    test(`the field message: the box ${box} gets no Enter`, async () => {
      const pane = drawing(box);
      const { send } = rigAsking(pane, []);
      expect((await send(REAL)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
      expect(pane.keysSeen).not.toContain("Enter");
    });
  }

  test("Replace over a stranded box empties it and sends the same message", async () => {
    const pane = claudePane("2.1.306", [B, C]);
    pane.box = "[Image #1][Image #2][Pasted text #3 +14 lines]";
    pane.pastes = 3;
    const { send } = rigAsking(pane, []);
    expect((await send(REAL, "replace")).receipt).toMatchObject({ outcome: "sent" });
    expect(pane.keysSeen).toContain("Backspace");
    expect(enters(pane)).toBe(1);
    expect(pane.transcript.at(-1)).toBe("> [Image #4][Image #5][Pasted text #6 +14 lines]");
  });
});

describe("blank pieces beside Collie's own upload (2.1.306)", () => {
  for (const [name, text] of [
    ["two blank lines around a body", `${TWO}\n\n${NEXT_TWO}\n\n${UPLOAD}`],
    ["the path between blank lines", `${TWO}\n\n${UPLOAD}\n\n${NEXT_TWO}`],
    ["four line feeds in a row", `${TWO}\n\n\n\n${NEXT_TWO} ${UPLOAD}`],
    ["a line of spaces", `${TWO}\n   \n${NEXT_TWO} ${UPLOAD}`],
    ["a line with one tab", `${TWO}\n\t\n${NEXT_TWO} ${UPLOAD}`],
    ["a path indented by two spaces", `${FOUR}\n  ${UPLOAD}`],
    ["two spaces before the path", `${FOUR}  ${UPLOAD}`],
    ["a newline after the path", `${FOUR} ${UPLOAD}\n`],
    ["an upload that is gone beside it", `${FOUR} ${GONE_UPLOAD} ${UPLOAD}`],
    ["a typed image path that is no file beside it", `${FOUR} ${N} ${UPLOAD}`],
  ] as const) {
    test(`${name}: the blanks and the other image paths leave the kept text, and the box with +3 is sent`, async () => {
      const whole = wholePaste(MEASURED, text.split("\n"), (path) => path === UPLOAD);
      expect(whole?.images).toBe(1);
      expect(whole?.lines.map((line) => line.trim())).toEqual(BODY(4));
      const pane = claudePane("2.1.306", [UPLOAD]);
      const { send } = rigAsking(pane, [UPLOAD]);
      expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
      expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +3 lines]");
    });
  }

  test("a count that neither 2.1.306 (+3) nor 2.1.305 (+5, blank pieces kept) makes gets no Enter", async () => {
    const text = `${TWO}\n\n${NEXT_TWO}\n\n${UPLOAD}`;
    for (const box of ["[Image #1][Pasted text #2 +2 lines]", "[Image #1][Pasted text #2 +4 lines]", "[Image #1][Pasted text #2 +6 lines]", "[Pasted text #1 +3 lines]", "[Image #1][Image #2][Pasted text #3 +3 lines]"]) {
      const pane = drawing(box);
      const { send } = rigAsking(pane, [UPLOAD]);
      expect((await send(text)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
      expect(pane.keysSeen).not.toContain("Enter");
    }
  });

  test("words on a blank-looking line keep their line: +4", async () => {
    const text = `${TWO}\n   word\n${NEXT_TWO} ${UPLOAD}`;
    const pane = claudePane("2.1.306", [UPLOAD]);
    const { send } = rigAsking(pane, [UPLOAD]);
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +4 lines]");
  });

  test("a path of no image shape beside the upload stays in the kept text: +4", async () => {
    const text = `${TWO}\n\n${NEXT_TWO} /etc/hosts ${UPLOAD}`;
    expect(wholePaste(MEASURED, text.split("\n"), (path) => path === UPLOAD)).toMatchObject({ images: 1, lines: [...BODY(4), "/etc/hosts"] });
    const pane = claudePane("2.1.306", [UPLOAD]);
    const { send } = rigAsking(pane, [UPLOAD]);
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +4 lines]");
  });

  test("a typed image that exists beside the upload: both taken, the form with every image proves it", async () => {
    const pane = claudePane("2.1.306", [UPLOAD, P]);
    const { asked, send } = rigAsking(pane, [UPLOAD]);
    expect((await send(`${FOUR} ${P} ${UPLOAD}`)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Image #2][Pasted text #3 +3 lines]");
    expect(asked).toEqual([UPLOAD]);
  });

  test("with no image taken the paste stays as sent, blank lines and all", async () => {
    const text = `${TWO}\n\n${NEXT_TWO}`;
    expect(wholePaste(MEASURED, text.split("\n"), () => false)).toMatchObject({ images: 0, lines: text.split("\n") });
    const pane = claudePane("2.1.306", []);
    const { send } = rigAsking(pane, []);
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Pasted text #1 +4 lines]");
  });

  test("on 2.1.312 the upload among text stays text, and every typed line break folds", async () => {
    const text = `${TWO}\n\n${NEXT_TWO}\n\n${UPLOAD}`;
    const pane = claudePane("2.1.312", [UPLOAD]);
    const { send } = rigAsking(pane, [UPLOAD], "2.1.312");
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent" });
    expect(enters(pane)).toBe(1);
    expect(pane.transcript.at(-1)).toBe("> [Pasted text #1 +6 lines]");
  });

  test("a short kept text lands literally after the token", async () => {
    const pane = claudePane("2.1.306", [UPLOAD]);
    pane.collapseOver = 1000;
    const { send } = rigAsking(pane, [UPLOAD]);
    expect((await send(`one\n\ntwo\nthree ${UPLOAD}`)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1]one two three");
  });
});

describe("Collie's own upload on 2.1.305: every piece it did not take stays", () => {
  // Lab 2026-10-21 (`paste.imageNote`): a missing file stays text. The blank pieces are not measured; the
  // rig keeps them, as the form the protocol accepted before #694 did. That form rides as `keptAll`.
  test("a missing typed image path beside the upload stays text: the box with +4 is sent once", async () => {
    const text = `${FOUR} ${N} ${UPLOAD}`;
    expect(wholePaste(MEASURED, text.split("\n"), (path) => path === UPLOAD)).toMatchObject({ images: 1, lines: BODY(4), keptAll: [...BODY(4), N] });
    const pane = claudePane("2.1.305", [UPLOAD]);
    const { asked, send } = rigAsking(pane, [UPLOAD], "2.1.305");
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent" });
    expect(enters(pane)).toBe(1);
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +4 lines]");
    expect(asked).toEqual([UPLOAD]);
  });

  test("Replace over that stranded box sends the same message", async () => {
    const pane = claudePane("2.1.305", [UPLOAD]);
    pane.box = "[Image #1][Pasted text #2 +4 lines]";
    pane.pastes = 2;
    const { send } = rigAsking(pane, [UPLOAD], "2.1.305");
    expect((await send(`${FOUR} ${N} ${UPLOAD}`, "replace")).receipt).toMatchObject({ outcome: "sent" });
    expect(enters(pane)).toBe(1);
    expect(pane.transcript.at(-1)).toBe("> [Image #3][Pasted text #4 +4 lines]");
  });

  test("paragraphs and the upload: the blank pieces stay, the box with +5 is sent", async () => {
    const pane = claudePane("2.1.305", [UPLOAD]);
    const { send } = rigAsking(pane, [UPLOAD], "2.1.305");
    expect((await send(`${TWO}\n\n${NEXT_TWO}\n\n${UPLOAD}`)).receipt).toMatchObject({ outcome: "sent" });
    expect(enters(pane)).toBe(1);
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +5 lines]");
  });

  for (const [name, text] of [
    ["the path between blank lines", `${TWO}\n\n${UPLOAD}\n\n${NEXT_TWO}`],
    ["four line feeds in a row", `${TWO}\n\n\n\n${NEXT_TWO} ${UPLOAD}`],
    ["a line of spaces", `${TWO}\n   \n${NEXT_TWO} ${UPLOAD}`],
    ["a newline after the path", `${FOUR} ${UPLOAD}\n`],
    ["an upload that is gone beside it", `${FOUR} ${GONE_UPLOAD} ${UPLOAD}`],
    ["a path of no image shape beside it", `${TWO}\n\n${NEXT_TWO} /etc/hosts ${UPLOAD}`],
  ] as const) {
    test(`${name}: sent once`, async () => {
      const pane = claudePane("2.1.305", [UPLOAD]);
      const { send } = rigAsking(pane, [UPLOAD], "2.1.305");
      expect((await send(text)).receipt).toMatchObject({ outcome: "sent" });
      expect(enters(pane)).toBe(1);
      expect(pane.transcript.at(-1)).toMatch(/^> \[Image #1\]\[Pasted text #2 \+\d+ lines\]$/u);
    });
  }

  test("no keptAll form where nothing else stays, nor where no upload is taken", () => {
    expect(wholePaste(MEASURED, [...BODY(3), `${BODY(1, 4)[0]} ${UPLOAD}`], (path) => path === UPLOAD)?.keptAll).toBeUndefined();
    expect(wholePaste(MEASURED, [...BODY(3), `${BODY(1, 4)[0]} ${N} ${UPLOAD}`], () => false)?.keptAll).toBeUndefined();
  });
});

describe("Windows paths and the default disk check", () => {
  // A first line that starts with a POSIX slash is a reserved lead, so an opening path goes through Windows paths.
  test("one Windows image path opening the message is taken, and the rest folds: +4", async () => {
    const path = String.raw`C:\shots\a.png`;
    const text = `${path}\n${BODY(5).join("\n")}`;
    expect(wholePaste(MEASURED, text.split("\n"), () => true)).toMatchObject({ images: 0, everyImage: { images: 1, lines: BODY(5) } });
    const pane = claudePane("2.1.306", [path]);
    const { send } = rigAsking(pane, []);
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Pasted text #2 +4 lines]");
  });

  test("two Windows image paths opening the message are taken, and the rest folds: +4", async () => {
    const first = String.raw`C:\shots\a.png`;
    const second = String.raw`C:\shots\b.png`;
    const text = `${first} ${second}\n${BODY(5).join("\n")}`;
    const pane = claudePane("2.1.306", [first, second]);
    const { send } = rigAsking(pane, []);
    expect((await send(text)).receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(pane.transcript.at(-1)).toBe("> [Image #1][Image #2][Pasted text #3 +4 lines]");
  });

  test("the default disk check reads only an upload path: a real upload counts, a real directory in its shape does not, a real typed image is not asked", () => {
    mkdirSync(join(dir, "uploads"));
    const upload = join(dir, "uploads", "w1_p1-mf3x9q-0a1b2c3d.png");
    const directory = join(dir, "uploads", "w1_p1-mf3x9q-0a1b2c3e.png");
    const typed = join(dir, "shot.png");
    writeFileSync(upload, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(typed, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    mkdirSync(directory);
    expect(wholePaste(MEASURED, ["see", upload])).toMatchObject({ images: 1, lines: ["see"] });
    expect(wholePaste(MEASURED, ["see", directory])).toMatchObject({ images: 0, lines: ["see", directory], everyImage: { images: 1, lines: ["see"] } });
    expect(wholePaste(MEASURED, ["see", typed])).toMatchObject({ images: 0, lines: ["see", typed], everyImage: { images: 1, lines: ["see"] } });
  });
});

describe("one rule in three places", () => {
  // The bridge's forms, the web's `draftCarriesSend` forms and the journal's `liftedSpelling` forms
  // come from `liftPieces` and `liftTakenOnly`; for an upload the web cannot ask the disk about, both assume it is there.
  const TEXTS = [
    `${TWO}\n\n${NEXT_TWO}\n\n${UPLOAD}`,
    `${FOUR} ${N} ${UPLOAD}`,
    `${FOUR} ${P} ${UPLOAD}`,
    `${FOUR}\n${P}`,
    `${FOUR} ${N} ${P}`,
    `${TWO}\n\n${NEXT_TWO} /etc/hosts ${UPLOAD}`,
    `${FOUR} /home/me/shots/x.bmp`,
    `${TWO}\n\n${NEXT_TWO}`,
  ];

  for (const text of TEXTS) {
    test(`the bridge and the web keep the same forms of ${JSON.stringify(text.slice(-40))}`, () => {
      const whole = wholePaste(MEASURED, text.split("\n"), isUploadImagePath);
      const own = { images: whole?.images ?? 0, text: whole?.images === 0 ? text : (whole?.lines ?? []).join("\n") };
      const bridge = [own];
      if (whole?.keptAll !== undefined) bridge.push({ images: own.images, text: whole.keptAll.join("\n") });
      if (whole?.everyImage !== undefined) bridge.push({ images: whole.everyImage.images, text: whole.everyImage.lines.join("\n") });
      expect(liftForms(text)).toEqual(bridge);
      expect(liftedPaste(text)).toEqual(own);
    });
  }
});
