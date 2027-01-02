import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixtureRows, loadLabels, PANES_DIR, readScreen, rowsOf, SURFACE_FIXTURES_DIR } from "../../../test/surface-corpus";
import { lineText, type StyledLine } from "../../blocks";
import { frameAt } from "../../surface/frame";
import { requireProfile } from "../../surface/profile";
import { isFree } from "../../surface/surface";
import { composerPrompt, composerReady, extractInputDraft, extractStatusLines, stripChrome } from "./chrome";

const idle = requireProfile("codex").idle;
const capture = (name = "d") => fixtureRows(`codex--v0-179-0-composer-${name}.txt`, SURFACE_FIXTURES_DIR);
const recorded179 = (name: string, width = 120) => fixtureRows(`codex--v0-179-0-${name}--w${width}.txt`, SURFACE_FIXTURES_DIR);
const recorded = (name: string) => fixtureRows(`codex--v0-174-0-at-${name}.txt`);
const texts = (rows: StyledLine[]) => rows.map((row) => lineText(row).trimEnd());
const read = (rows: StyledLine[]) => readScreen(rows, "codex", idle);
const screenTail = (rows: StyledLine[], count: number) => {
  const end = texts(rows).findLastIndex((row) => row !== "") + 1;
  return rows.slice(Math.max(0, end - count), end);
};

function withDraft(draftRows: string): StyledLine[] {
  const rows = capture();
  const prompt = texts(rows).findIndex((row) => row.startsWith("› "));
  return [...rows.slice(0, prompt), ...rowsOf(draftRows), ...rows.slice(prompt + 1)];
}

function expectComposer(rows: StyledLine[], draft: string | null) {
  const { surface, frame } = read(rows);
  expect(surface.modal).toBe("none");
  expect(surface.composer).toBe(draft === null ? "empty" : "draft");
  expect(isFree(surface)).toBe(draft === null && surface.turn === "idle");
  if (draft !== null) expect(frame?.interior.text).toBe(draft);
  expect(composerReady(rows)).toBe(true);
  expect(extractInputDraft(rows)).toBeNull();
}

function expectListOwnsKeys(rows: StyledLine[]) {
  const { surface, frame } = read(rows);
  expect(frame).not.toBeNull();
  expect(surface.composer).toBe("unknown");
  expect(isFree(surface)).toBe(false);
  expect(composerReady(rows)).toBe(false);
  expect(extractInputDraft(rows)).toBeNull();
  return surface;
}

describe("recorded Codex 0.179.0 composer and lists", () => {
  it("checks ownership and geometry across both directories of recorded Codex screens", () => {
    const hints = new Set(["tab to queue message", "? for shortcuts", "← for agents · ? for shortcuts", "← for agents"]);
    const popup = /^(?: {2}Mentions\s*$|›?\s*\/[a-z][a-z0-9-]*\s{2,}\S|.*\[Skill\]|\s*(?:Keyboard shortcuts|reverse-i-search:|Update Model Permissions))/u;
    const labels = loadLabels().fixtures;
    const seen = new Set<string>();
    for (const dir of [PANES_DIR, SURFACE_FIXTURES_DIR]) {
      for (const file of readdirSync(dir).filter((name) => /^codex--.*\.txt$/u.test(name))) {
        const rows = texts(fixtureRows(file, dir));
        const bottom = rows.findLastIndex((row) => /^─{12,}$/u.test(row));
        const top = rows.lastIndexOf(rows[bottom]!, bottom - 1);
        if (top < 0 || top >= bottom || !/^[›»](?: |$)/u.test(rows[top + 1]!)) continue;
        const tail = rows.slice(bottom + 1, rows.findLastIndex((row) => row !== "") + 1);
        const hint = tail.filter((row) => row.startsWith("  "))
          .map((row) => row.slice(2).split(/ {2,}/u, 1)[0]!)
          .find((left) => hints.has(left));
        const above = rows.slice(0, top);
        const otherScreen = tail.some((row) => row.startsWith("  reverse-i-search:"));
        const occupied = above.at(-1) !== "" && hint === undefined;
        const overlay = above.slice(above.lastIndexOf("") + 1).some((row) => popup.test(row)) || ["popup", "dialog", "screen"].includes(labels[file]?.state ?? "");
        const screen = read(rowsOf(rows.join("\n")));
        expect(screen.frame?.coveredAbove === true, file).toBe(occupied);
        if (overlay || occupied || otherScreen) expect(isFree(screen.surface), file).toBe(false);
        if (hint !== undefined) seen.add(hint);
      }
    }
    expect([...seen]).toEqual(expect.arrayContaining(["tab to queue message", "← for agents · ? for shortcuts", "← for agents"]));
  });

  it.each([48, 54])("keeps the recorded /id list at %i columns out of the ordinary composer", (width) => {
    expect(expectListOwnsKeys(recorded179("slash-id", width)).modal).toBe("unreadable");
  });

  it.each(["url", "multiline", "wrapped"])("holds the recorded %s draft without offering a copy", (name) => {
    const rows = recorded179(name);
    const { surface } = read(rows);
    expect(surface.composer).toBe("draft");
    expect(isFree(surface)).toBe(false);
    expect(composerReady(rows)).toBe(true);
    expect(extractInputDraft(rows)).toBeNull();
  });

  it.each([
    ["empty", null],
    ["plain", "Review the checklist"],
    ["numbered", "1. Review the checklist"],
    ["slash-no-match", "/zzzxq"],
    ["slash-argument", "/goal status"],
  ])("reads %s where there is no list", (name, draft) => {
    const styled = recorded179(name);
    for (const rows of [styled, rowsOf(texts(styled).join("\n"))]) expectComposer(rows, draft);
  });

  it("keeps the explicit line breaks in the recorded prompt", () => {
    expect(composerPrompt(recorded179("multiline"))).toBe("› alpha\n\n      beta");
  });

  it("reads the eight-row draft when only the queue heading fits above the box", () => {
    const rows = recorded179("queued-heading-draft");
    expect(read(rows).surface).toMatchObject({ turn: "running", composer: "draft", modal: "none" });
    expectComposer(rows, "Line zero Line one Line two Line three Line four Line five Line six Line seven");
  });

  it.each(["empty-status-idle", "empty-status-draft"])("keeps the right-hand status in the recorded 48×16 %s screen", (name) => {
    expect(texts(extractStatusLines(recorded179(name, 48)))).toEqual(["100% context left"]);
  });

  it("keeps the styles of a warning beside the queue hint", () => {
    const raw = texts(recorded179("empty-status-draft", 48)).join("\n")
      .replace("  tab to queue message", "\x1b[2m  tab to queue message")
      .replace("100% context left", "⚠\x1b[0;33m 1 warning\x1b[0m");
    expect(extractStatusLines(rowsOf(raw))).toEqual(rowsOf("\x1b[2m⚠\x1b[0;33m 1 warning\x1b[0m"));
  });

  it("drops a left hint with no right-hand status", () => {
    const raw = texts(recorded179("empty-status-draft", 48)).join("\n").replace("100% context left", "");
    const rows = rowsOf(raw);
    expect(composerReady(rows)).toBe(true);
    expect(extractStatusLines(rows)).toEqual([]);
  });

  it.each([
    ["queued-heading-draft", "tab to queue message", "tab to queue message · Esc to cancel"],
    ["queued-heading-draft", "tab to queue message", "alt+v to queue message"],
    ["queued-two", "← for agents · ? for shortcuts", "? for shortcuts · Esc to cancel"],
    ["queued-two", "← for agents · ? for shortcuts", "⚠ 1 warning · f2 to view"],
    ["queued-two", "← for agents · ? for shortcuts", ""],
  ])("keeps %s occupied when the footer is %j replaced by %j", (name, hint, replacement) => {
    const rows = rowsOf(texts(recorded179(name)).join("\n").replace(hint, replacement));
    expect(read(rows).frame?.coveredAbove).toBe(true);
    expectListOwnsKeys(rows);
  });

  it.each(["? for shortcuts", "? for shortcuts  ⚠ 1 warning · f2 to view", "← for agents · ? for shortcuts  ⚠ 2 warnings · f2 to view"])(
    "recognizes the complete shortcuts footer %j", (hint) => {
      const raw = texts(recorded179("queued-two")).join("\n").replace("← for agents · ? for shortcuts", hint);
      expectComposer(rowsOf(raw), null);
    },
  );

  it.each([
    ["queued-two", 48, null],
    ["queued-two", 120, null],
    ["queued-draft", 120, "Third message"],
    ["queued-twice", 120, null],
    ["queued-long-draft", 120, "More context"],
    ["queued-dots-draft", 120, "More context"],
    ["queued-long-draft", 62, "Fifth message"],
    ["queued-clipped-draft", 62, "Third message"],
    ["queued-clipped-draft", 120, "Third message"],
    ["queued-remapped-draft", 120, "Third message"],
    ["queued-clipped-after-tab", 120, null],
    ["queued-wrapped", 120, null],
  ] as const)("reads %s at %i columns", (name, width, draft) => {
    expectComposer(recorded179(name, width), draft);
  });

  it("keeps the recorded list over the queue occupied", () => {
    const rows = recorded179("queued-list");
    expect(read(rows).frame?.coveredAbove).toBe(true);
    expectListOwnsKeys(rows);
  });

  it.each([
    ["slash", 120, "unreadable"],
    ["slash-prefix", 120, "unreadable"],
    ["slash-exact", 120, "unreadable"],
    ["status-command", 120, "unreadable"],
    ["skill", 120, "unreadable"],
    ["skill-clipped", 120, "unreadable"],
    ["mention", 120, "unreadable"],
    ["slash-narrow", 60, "unreadable"],
    ["mention-narrow", 60, "unreadable"],
  ] as const)("keeps %s at width %i out of the ordinary composer", (name, width, modal) => {
    const styled = recorded179(name, width);
    for (const rows of [styled, rowsOf(texts(styled).join("\n"))]) {
      expect(expectListOwnsKeys(rows).modal).toBe(modal);
    }
  });

  it.each(["  /status", "› /status"])("refuses an ambiguous pointer with row %s", (pointer) => {
    const [, , entry, ...frame] = texts(recorded179("status-command"));
    const second = pointer.startsWith("›") ? entry!.replace(/^ {2}/, "› ") : entry;
    const rows = rowsOf(["", pointer, second, ...frame].join("\n"));
    expect(expectListOwnsKeys(rows).modal).toBe("unreadable");
  });

  it("ignores command list text separated from the frame by a transcript row", () => {
    const [, pointer, entry, ...frame] = texts(recorded179("status-command"));
    expectComposer(rowsOf([pointer, entry, "• Example response.", "", ...frame].join("\n")), "/status");
  });

  it("reads the three recorded narrow status rows without a list", () => {
    const frame = screenTail(recorded179("slash-narrow", 60), 6);
    const rows = [...rowsOf("\n"), ...frame.slice(0, 1), ...rowsOf("›"), ...frame.slice(2)];
    expectComposer(rows, null);
    expect(texts(extractStatusLines(rows))).toEqual(texts(frame.slice(-3)));
  });
});

describe("Codex rule-framed composer", () => {
  it.each([["d", 87], ["e", 85]])("reads the empty 0.179.0 capture %s", (name, context) => {
    const rows = capture(name);
    expectComposer(rows, null);
    expect(texts(extractStatusLines(rows))).toEqual([
      `  GPT-6.2-Sol medium · project · Context ${context}% left · Main [default]`,
      "⚠ 5 warnings · f2 to view",
    ]);
    expect(texts(stripChrome(rows))).toEqual(["• Example response."]);
  });

  it.each([
    ["picked--w120", "please read README.md"],
    ["picked-spaced--w120", 'please read "my notes.md"'],
  ])("reads a recorded one-row 0.174.0 draft (%s)", (name, draft) => {
    expectComposer(recorded(name), draft);
  });

  it.each([
    ["› read the\n  project files", "read the project files"],
    [`› keep this rule\n  ${"─".repeat(120)}\n  and keep reading`, `keep this rule ${"─".repeat(120)} and keep reading`],
  ])("keeps all draft rows and excludes both borders from the binding", (body, draft) => {
    const rows = withDraft(body);
    expectComposer(rows, draft);
    expect(composerPrompt(rows)).toBe(body);
    expect(texts(stripChrome(rows))).toEqual(["• Example response."]);
  });

  it.each(["w120", "w60"])("refuses to type with the recorded @ popup open (%s)", (width) => {
    const styled = recorded(`popup--${width}`);
    for (const rows of [styled, rowsOf(texts(styled).join("\n"))]) {
      const { surface } = read(rows);
      expect(isFree(surface)).toBe(false);
      expect(surface.modal).not.toBe("none");
      expect(composerReady(rows)).toBe(false);
    }
  });

  it("reads both rows of the narrow status after the popup closes", () => {
    const rows = [...rowsOf("\n"), ...screenTail(recorded("popup--w60"), 5)];
    expectComposer(rows, "please read @READ");
    expect(texts(extractStatusLines(rows))).toEqual(texts(rows.slice(-2)));
  });

  it("reads an unstyled pane", () => {
    const rows = rowsOf(texts(capture()).join("\n"));
    expectComposer(rows, null);
    expect(texts(extractStatusLines(rows))).toEqual([
      "  GPT-6.2-Sol medium · project · Context 87% left · Main [default]",
      "⚠ 5 warnings · f2 to view",
    ]);
  });

  it.each([[], ["  Local project"], ["  selection", "  done"], ["  Local project", "  87% left", "  ready"]].map((tail) => ({ tail })))("accepts the footer $tail", ({ tail }) => {
    const rule = "─".repeat(48);
    const rows = rowsOf(["", rule, "› draft", rule, ...tail, "", ""].join("\n"));
    expectComposer(rows, "draft");
    expect(texts(extractStatusLines(rows))).toEqual(tail);
  });

  it("refuses a frame missing its lower rule even when the status is visible", () => {
    const rows = capture();
    const lower = texts(rows).findIndex((row) => row.includes("Context 87%")) - 1;
    const torn = rows.filter((_, index) => index !== lower);
    expect(isFree(read(torn).surface)).toBe(false);
    expect(composerReady(torn)).toBe(false);
  });

  const rule = "─".repeat(48);
  it.each([
    ["four footer rows", [rule, "› draft", rule], ["  a", "  b", "  c", "  d"]],
    ["unindented footer", [rule, "› draft", rule], [" a"]],
    ["footer gap", [rule, "› draft", rule], ["  a", "", "  b"]],
    ["different rules", [rule + "─", "› draft", rule], []],
    ["late prompt", [rule, "", "› draft", rule], []],
    ["extra prompt", [rule, "› draft", "› more", rule], []],
  ] as const)("rejects %s even when the lower rule is supplied directly", (_name, box, tail) => {
    const rows = rowsOf(["", ...box, ...tail].join("\n"));
    expect(frameAt(rows, box.length, { ...idle, frame: idle.frameAlternates![0]! })).toBeNull();
    expect(read(rows).frame).toBeNull();
  });

  it("keeps the old layout readable", () => {
    expectComposer(fixtureRows("codex--v0162-idle.txt"), null);
  });

  it.each([
    "codex--v0156-approval-exec-2opt.txt",
    "codex--v0167-trust--w120.txt",
    "codex--v0172-picker-model-top.txt",
    "codex--ask-fruit.txt",
  ])("refuses typing into %s, even after a stale composer", (name) => {
    const dialog = fixtureRows(name);
    const tail = screenTail(dialog, 8);
    for (const rows of [dialog, [...capture(), ...tail]]) {
      expect(isFree(read(rows).surface)).toBe(false);
      expect(composerReady(rows)).toBe(false);
    }
  });
});
