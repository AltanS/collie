import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { verifyPromptBinding } from "../../../../../bridge/prompt-binding.ts";
import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type Block, type StyledLine } from "../../blocks";
import { agentOf, idleFor, readScreen } from "../../../test/surface-corpus";
import { isFree } from "../../surface/surface";
import { withUnreadDialog } from "../index";
import { ompAdapter, stripChrome } from "./index";

// omp 19.9.0 in every `composer.shape` but its default, and in an extension's shape: a full rule, the `❯`
// row, a full rule and the extension's own footer rows, their parts split by ` │ ` (`footer-rule`). Each
// capture is one shape in one state (web/src/fixtures/surface/). The default shape's cards and drafts are
// pinned in ask-form-1990.test.ts, approval.test.ts and chrome.test.ts.

const LOOKS = ["box", "claude", "pi", "borderless", "rule", "field", "rail", "footer-rule"] as const;
const DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "surface");
const raw = (look: string, state: string): string => readFileSync(join(DIR, `omp--v19-9-0-shape-${look}-${state}--w114.txt`), "utf8");
const linesOf = (screen: string): StyledLine[] => splitLines(parseAnsi(screen));
const cardOf = (lines: StyledLine[]): Block => withUnreadDialog(ompAdapter, lines, ompAdapter.buildBlocks(lines)).at(-1)!;
const surfaceOf = (lines: StyledLine[]) => readScreen(lines, agentOf("omp"), idleFor("omp")!);
/** The capture's rows, styling kept, the blank ones under the last row cut. */
const rowsOf = (screen: string): string[] => {
  const rows = screen.replace(/\r/gu, "").split("\n");
  while (lineText(linesOf(rows.at(-1)!)[0]!).trim() === "") rows.pop();
  return rows;
};

/** A dialog on screen: its card, and nothing that would let a phone type into it. */
function promptOf(screen: string) {
  const lines = linesOf(screen);
  const card = cardOf(lines);
  if (card.kind !== "prompt-select") throw new Error(`no card: ${card.kind}`);
  expect(ompAdapter.composerReady!(lines)).toBe(false);
  expect(ompAdapter.extractInputDraft(lines)).toBeNull();
  expect(isFree(surfaceOf(lines).surface)).toBe(false);
  // The bridge takes a tap on it: the card's rows end inside the tail window the card names.
  expect(verifyPromptBinding(screen, card.prompt.bindRegion ?? card.prompt.signature, undefined, undefined, card.prompt.bindTail)).toMatchObject({ ok: true });
  return card.prompt;
}

describe("omp 19.9.0: a dialog over the composer in every shape", () => {
  it.each(LOOKS)("%s: the Ask form's card", (look) => {
    const prompt = promptOf(raw(look, "ask-single"));
    expect(prompt.caption).toBe("Ask");
    expect(prompt.question).toBe("Which bed first?");
    expect(prompt.options.map((o) => [o.label, o.keys])).toEqual([
      ["Tomatoes", ["Enter"]],
      ["Basil", ["Down", "Enter"]],
      ["Peppers", ["Down", "Down", "Enter"]],
    ]);
  });

  it.each(LOOKS)("%s: the bash approval's card", (look) => {
    const prompt = promptOf(raw(look, "approval-bash"));
    expect(prompt.question).toContain("Allow tool: bash");
    expect(prompt.options.map((o) => [o.label, o.keys])).toEqual([
      ["Approve", ["Enter"]],
      ["Approve bash for this session", ["Down", "Enter"]],
      ["Deny", ["Escape"]],
    ]);
  });

  // A draft typed before the dialog came stays in the composer under it: a phone's text would join it.
  it.each([
    ["box", /^╰─ /u, `╰─ half a thought${" ".repeat(94)}─╯`],
    ["claude", /^❯/u, "❯ half a thought"],
    ["borderless", /^❯/u, "❯ half a thought"],
    ["rule", /^❯/u, "❯ half a thought"],
    ["field", /^▐/u, `▐ half a thought${" ".repeat(97)}▌`],
    ["rail", /^▎/u, "▎ half a thought"],
    ["footer-rule", /^❯/u, "❯ half a thought"],
  ])("%s: a draft standing under a dialog leaves the card up and the composer shut", (look, prompt, drafted) => {
    for (const state of ["ask-single", "approval-bash"]) {
      const rows = rowsOf(raw(look, state));
      const at = rows.findLastIndex((row) => prompt.test(lineText(linesOf(row)[0]!)));
      expect(at).toBeGreaterThan(rows.length - 8);
      const lines = linesOf(rows.with(at, drafted).join("\n"));
      expect(cardOf(lines).kind).toBe("prompt-select");
      expect(ompAdapter.composerReady!(lines)).toBe(false);
      expect(isFree(surfaceOf(lines).surface)).toBe(false);
    }
  });

  it.each([
    ["write", "Allow tool: write"],
    ["edit", "Allow tool: edit"],
  ])("footer-rule: the %s approval's card", (tool, title) => {
    const prompt = promptOf(raw("footer-rule", `approval-${tool}`));
    expect(prompt.question).toContain(title);
    expect(prompt.options.map((o) => o.label)).toEqual(["Approve", `Approve ${tool} for this session`, "Deny"]);
  });

  it.each([
    ["ask-several", "Which bed first?", ["Tomatoes", "Basil", "Peppers"]],
    ["ask-four", "Which bed first?", ["Tomatoes", "Basil", "Peppers"]],
  ])("footer-rule: %s, one of several questions", (state, question, labels) => {
    const prompt = promptOf(raw("footer-rule", state));
    expect(prompt.question).toBe(question);
    expect(prompt.options.map((o) => o.label)).toEqual(labels);
  });

  it("footer-rule: the checkbox question's card, bound through the taller tail it names", () => {
    const screen = raw("footer-rule", "ask-checkbox");
    const card = cardOf(linesOf(screen));
    if (card.kind !== "multi-select" || card.multi.phase !== "checkbox") throw new Error(`no checkbox card: ${card.kind}`);
    const { regionSignature, bindTail } = card.multi;
    // Six rows stand under the form: the working row, rule, prompt, rule and two footer rows.
    expect(verifyPromptBinding(screen, regionSignature)).toEqual({ ok: false, reason: "not_in_tail" });
    expect(verifyPromptBinding(screen, regionSignature, undefined, undefined, bindTail)).toMatchObject({ ok: true });
  });

  /** The Ask form over the extension's rule shape, its footer rows replaced. */
  const footed = (state: string, footer: readonly string[]): StyledLine[] => linesOf([...rowsOf(raw("footer-rule", state)).slice(0, -2), ...footer].join("\n"));
  const FOOTER = ["  ⬢ stub │ garden", "  5% │ 0 in", "  mint │ basil", "  rain │ none"];

  it.each(["ask-single", "approval-bash"])("%s: one to four footer rows, each a status row, and no other", (state) => {
    for (const count of [1, 2, 3, 4]) expect(cardOf(footed(state, FOOTER.slice(0, count))).kind, String(count)).toBe("prompt-select");
    for (const [why, footer] of [
      ["none", []],
      ["five", [...FOOTER, "  one │ more"]],
      ["a row that is no status row", [FOOTER[0]!, "  done"]],
      ["a blank between", [FOOTER[0]!, "", FOOTER[1]!]],
      ["a shell prompt", [FOOTER[0]!, "  me │ garden $"]],
    ] as const) {
      expect(cardOf(footed(state, footer)).kind, why).not.toBe("prompt-select");
    }
  });

  // `/goal` with no text: its editor stands in the composer's place, an extension's rows still under it.
  it("the goal editor over one to four footer rows has the Escape card, and over no other rows", () => {
    const editor = rowsOf(readFileSync(join(DIR, "..", "panes", "omp--v19-9-0-goal-editor--w114.txt"), "utf8"));
    const over = (footer: readonly string[]) => linesOf([...editor, ...footer].join("\n"));
    for (const count of [0, 1, 2, 3, 4]) {
      const lines = over(FOOTER.slice(0, count));
      const card = cardOf(lines);
      if (card.kind !== "unread-dialog") throw new Error(`no Escape card over ${String(count)} rows: ${card.kind}`);
      expect(ompAdapter.composerReady!(lines)).toBe(false);
      expect(isFree(surfaceOf(lines).surface)).toBe(false);
    }
    for (const [why, footer] of [
      ["five", [...FOOTER, "  one │ more"]],
      ["a row that is no status row", [FOOTER[0]!, "  done"]],
      ["a shell prompt", [FOOTER[0]!, "  me │ garden $"]],
    ] as const) {
      expect(cardOf(over(footer)).kind, why).not.toBe("unread-dialog");
      expect(isFree(surfaceOf(over(footer)).surface), why).toBe(false);
    }
  });

  // Every shape but `band` keeps omp's status row under that editor; `rail`, `field` and `rule` a blank row over it.
  it.each(["claude", "pi", "borderless", "rule", "field", "rail"])("%s: the goal editor over omp's status row has the Escape card", (look) => {
    const editor = rowsOf(readFileSync(join(DIR, "..", "panes", "omp--v19-9-0-goal-editor--w114.txt"), "utf8"));
    const status = rowsOf(raw(look, "draft-multiline")).at(-1)!;
    for (const under of [[status], ["", status]]) {
      const lines = linesOf([...editor, ...under].join("\n"));
      expect(cardOf(lines).kind, `${String(under.length)} rows under it`).toBe("unread-dialog");
      expect(ompAdapter.composerReady!(lines)).toBe(false);
      expect(isFree(surfaceOf(lines).surface)).toBe(false);
    }
    for (const under of [["", "", status], ["done", status], [status, "me garden $ "]]) {
      const lines = linesOf([...editor, ...under].join("\n"));
      expect(cardOf(lines).kind).not.toBe("unread-dialog");
      expect(isFree(surfaceOf(lines).surface)).toBe(false);
    }
  });

  it.each(LOOKS)("%s: a form left behind with a shell's rows under it is no card", (look) => {
    for (const state of ["ask-single", "approval-bash"]) {
      const rows = rowsOf(raw(look, state));
      expect(cardOf(linesOf([...rows, "~/garden ❯ ls", "beds.md  plan.md"].join("\n"))).kind, state).not.toBe("prompt-select");
    }
  });

  it.each(LOOKS)("%s: a form with a row of its composer missing is no card", (look) => {
    const rows = rowsOf(raw(look, "ask-single"));
    // The last row, or both of the extension's: with one of its two it is a composer with one footer row.
    expect(cardOf(linesOf(rows.slice(0, look === "footer-rule" ? -2 : -1).join("\n"))).kind).not.toBe("prompt-select");
  });
});

describe("omp 19.9.0: a draft typed at the desk in every shape", () => {
  it.each(LOOKS)("%s: two rows of draft are the box's text, not a list", (look) => {
    const lines = linesOf(raw(look, "draft-multiline"));
    expect(ompAdapter.composerReady!(lines)).toBe(true);
    expect(ompAdapter.extractInputDraft(lines)?.replace(/\s+/gu, " ")).toBe("first the mint then the basil");
    expect(surfaceOf(lines).surface).toMatchObject({ modal: "none", composer: "draft" });
  });

  /** The two-row draft with its last row twice. */
  const threeRows = (look: string): string[] => {
    const rows = rowsOf(raw(look, "draft-multiline"));
    const second = rows.findLastIndex((row) => lineText(linesOf(row)[0]!).includes("then the basil"));
    // `box` draws its last row as `╰─ … ─╯` and the one above as `│  … │`: the row above is repeated.
    const again = look === "box" ? second - 1 : second;
    return [...rows.slice(0, again + 1), rows[again]!, ...rows.slice(again + 1)];
  };

  it.each(LOOKS)("%s: three rows of draft", (look) => {
    const lines = linesOf(threeRows(look).join("\n"));
    expect(surfaceOf(lines).surface).toMatchObject({ modal: "none", composer: "draft" });
  });

  // Full screen, omp's `※ recap:` line can stand straight over the box, with no blank row between them.
  it.each<[string, (row: string) => string]>([
    ["rail", (row) => row],
    ["field", (row) => row.replace("▎", "▐")],
    ["borderless", (row) => row.replace("▎ first", "❯ first").replace("▎ then", "  then")],
  ])("%s: a draft straight under the transcript's last line", (look, redraw) => {
    const rows = rowsOf(raw("fullscreen-rail", "recap")).map(redraw);
    const box = rows.findIndex((row) => lineText(linesOf(row)[0]!).includes("first the mint"));
    const drawn = look === "borderless" ? rows.filter((_, i) => i !== box + 2) : rows;
    const lines = linesOf(drawn.join("\n"));
    expect(surfaceOf(lines).surface).toMatchObject({ modal: "none", composer: "draft" });
    expect(surfaceOf(lines).frame?.interior.text).toBe("first the mint then the basil");
    if (look !== "borderless") {
      expect(ompAdapter.extractInputDraft(lines)?.replace(/\s+/gu, " ")).toBe("first the mint then the basil");
      expect(stripChrome(lines).map(lineText).at(-1)).toContain("※ recap: Noted.");
    }
    // The end of an open card is no such line: a box straight under it stays unread.
    for (const end of [`╰${"─".repeat(112)}╯`, `│ Deny${" ".repeat(106)}│`, "  ⎋ Ask about the garden"]) {
      expect(isFree(surfaceOf(linesOf([...drawn.slice(0, box - 1), end, ...drawn.slice(box)].join("\n"))).surface), end).toBe(false);
    }
  });

  // Full screen, a transcript row the scrollbar ends stands over the box as a blank row does, itself blank or not.
  it.each(["rail", "field", "rule", "borderless"] as const)("%s: a popup's box straight under a row with the scrollbar", (look) => {
    const rows = rowsOf(raw(look, "at-popup"));
    const box = rows.findIndex((row) => lineText(linesOf(row)[0]!).includes("please read @"));
    // `rule` draws its line over the text; the row over that line is the transcript's.
    const top = look === "rule" ? box - 1 : box;
    for (const over of [" ".repeat(113), "   - the kale bed".padEnd(113)].flatMap((row) => [`${row}┃`, `${row}│`])) {
      const { frame, surface } = surfaceOf(linesOf([" Noted.".padEnd(113) + "┃", over, ...rows.slice(top)].join("\n")));
      expect(frame?.interior.text, over).toBe("please read @");
      expect(surface, over).toMatchObject({ modal: "none", composer: "draft" });
    }
  });

  // omp paints the rest of a word it knows after the cursor (`idle.inlineHint`), in its theme's dim colour.
  it.each(LOOKS)("%s: the word completion after the cursor is not typed text", (look) => {
    const completed = (rows: string[]) => {
      const at = rows.findLastIndex((row) => row.includes("then the basil"));
      return surfaceOf(linesOf(rows.map((row, i) => (i === at ? row.replace("then the basil", "then the basil\u001B[38;2;141;148;163misk\u001B[0m") : row)).join("\n")));
    };
    const { surface, frame } = completed(rowsOf(raw(look, "draft-multiline")));
    expect(surface).toMatchObject({ modal: "none", composer: "draft" });
    expect(frame?.interior.text).toBe("first the mint then the basil");
    expect(completed(threeRows(look)).surface).toMatchObject({ modal: "none", composer: "draft" });
  });

  it.each(LOOKS)("%s: the @ popup under the box leaves the typed text a draft", (look) => {
    const lines = linesOf(raw(look, "at-popup"));
    expect(surfaceOf(lines).frame?.interior.text).toBe("please read @");
    expect(surfaceOf(lines).surface).toMatchObject({ modal: "none", composer: "draft" });
    expect(ompAdapter.extractInputDraft(lines)).toBe("please read @");
  });

  // The frame's own reading of a path popup under a text that ends in a path: which texts open one is the popup
  // rule's say (`idle.volatile.below.popups`), so the rule here opens after any word.
  const pathIdle = structuredClone(idleFor("omp")!);
  Object.assign(pathIdle.volatile.below!.popups!.rules.find((rule) => rule.name === "path")!, {
    text: String.raw`(?:^|\s)/[^\s/]+/\S*$`,
    closedWhenTyped: undefined,
  });

  it.each(LOOKS)("%s: the path popup under the box is the popup, its box is read whole", (look) => {
    const screen = raw(look, "path-popup");
    // The text alone, then after words: its rows stand the same.
    for (const [text, shown] of [["show me /etc/hosts", screen], ["/etc/hosts", screen.replace("show me /etc/hosts", "/etc/hosts        ")]] as const) {
      const { frame, surface } = readScreen(linesOf(shown), agentOf("omp"), pathIdle);
      expect(frame?.interior.text).toBe(text);
      // `box` is read as the default shape is: its popup is the cue reader's, not named on the frame.
      if (look !== "box") expect(frame?.popup).toMatchObject({ name: "path", stale: false, pointed: frame!.bottom + 1 });
      expect(surface).toMatchObject({ modal: "none", composer: "draft" });
    }
  });

  it("footer-rule: a draft, an empty box and a bare command under its list", () => {
    const read = (state: string) => {
      const lines = linesOf(raw("footer-rule", state));
      return [ompAdapter.composerReady!(lines), ompAdapter.extractInputDraft(lines), surfaceOf(lines).surface.composer];
    };
    expect(read("draft")).toEqual([true, "water the mint tomorrow", "draft"]);
    expect(read("idle")).toEqual([true, null, "empty"]);
    expect(read("slash-list")).toEqual([true, "/usage", "draft"]);
    // Full screen, the answered form's card stands close over the composer: its box is transcript, never a draft.
    expect(read("after-ask")).toEqual([true, null, "empty"]);
  });

  // `idle.frame.draftInk`: omp paints a menu's pointed entry in another colour than the ones under it.
  it.each(["claude", "rule", "borderless", "footer-rule"])("%s: rows under `❯` in a second colour, or in none, stay a list", (look) => {
    const drafted = threeRows(look);
    const repainted = drafted.map((row) => (row.includes("then the basil") ? "\u001B[38;2;1;2;3m  then the basil\u001B[0m" : row));
    for (const rows of [repainted, drafted.map((row) => lineText(linesOf(row)[0]!))]) {
      const { surface } = surfaceOf(linesOf(rows.join("\n")));
      expect(isFree(surface)).toBe(false);
      expect(surface.modal).not.toBe("none");
    }
  });

  // No row ends these two boxes while a popup is open: a second draft row that ends in `@` as the first does may
  // be the popup's own first row, so two boxes read, and neither is taken.
  it.each(["rule", "borderless"] as const)("%s: a draft that can end on either of two rows over a popup is not read", (look) => {
    const rows = rowsOf(raw(look, "at-popup"));
    const prompt = rows.findIndex((row) => lineText(linesOf(row)[0]!).startsWith("❯ please read @"));
    expect(prompt).toBeGreaterThan(0);
    expect(surfaceOf(linesOf(rows.join("\n"))).surface.composer).toBe("draft");
    const { surface } = surfaceOf(linesOf([...rows.slice(0, prompt + 1), "  and @", ...rows.slice(prompt + 1)].join("\n")));
    expect(surface.composer).toBe("unknown");
  });

  // The same two readings of a path that wrapped mid-name: its popup points at the file the text names, which
  // tells the text's last row from the popup's first.
  it.each(["rule", "borderless"] as const)("%s: a wrapped path over its own popup is read whole", (look) => {
    const rows = rowsOf(raw(look, "path-popup"));
    const prompt = rows.findIndex((row) => lineText(linesOf(row)[0]!).startsWith("❯ show me"));
    const { surface, frame } = surfaceOf(linesOf([...rows.slice(0, prompt), "❯ /home/ada/garden/sta", "  te/uploads/leaf.png", "❯ leaf.png"].join("\n")));
    expect(surface).toMatchObject({ modal: "none", composer: "draft" });
    expect(frame?.interior.text.replace(/\s/gu, "")).toBe("/home/ada/garden/state/uploads/leaf.png");
  });

  // `idle.frame.popupFooter`: only a popup the text opened, and an extension's own rows under it.
  it.each<[string, (rows: string[], popup: number) => string[]]>([
    ["a second pointer", (rows, at) => [...rows.slice(0, at + 1), rows[at]!, ...rows.slice(at + 1)]],
    ["a flush-left question under it", (rows) => [...rows, "Allow this command? (y/n)"]],
  ])("a popup with %s is no popup in any shape: nothing is typed over it", (_, change) => {
    for (const look of LOOKS) {
      const rows = rowsOf(raw(look, "at-popup"));
      const pointer = rows.findLastIndex((row) => lineText(linesOf(row)[0]!).startsWith("❯ "));
      const { surface } = surfaceOf(linesOf(change(rows, pointer).join("\n")));
      expect(isFree(surface), look).toBe(false);
    }
  });
});
