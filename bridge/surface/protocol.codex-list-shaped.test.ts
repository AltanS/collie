// A message to Codex whose own rows look like something else. Codex draws no edge glyphs, so its box is read by
// shapes: a `› 1. ` row is a dialog's pointed option, two blank rows end the box, a row with ` · ` is the status
// row. A message can hold any of the three, and then Collie lost the box it had just typed into and never pressed
// the key (live, codex-cli 0.179.0 over Herdr, 2026-12-29). The box model is the real capture's, row by row; the
// dialogs are real captures.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FakePane, OFFERED, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

// eslint-disable-next-line no-control-regex
const plain = (row: string): string => row.replace(/\u001b\[[0-9;:?]*[ -/]*[@-~]/gu, "").trimEnd();
const capture = (name: string): string[] =>
  readFileSync(join(import.meta.dirname, "..", "..", "web", "src", "fixtures", "panes", name), "utf8").replaceAll("\r", "").replace(/\n+$/u, "").split("\n");

const DRAFT = capture("codex--v0156-draft-blank-line.txt");
const PROMPT = DRAFT.findLastIndex((row) => plain(row).startsWith("›"));
const TOP = DRAFT.slice(0, PROMPT);
const FOOT = DRAFT.slice(-2);
const boxRows = (box: string): string[] =>
  box === "" ? ["\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m"] : box.split("\n").map((line, i) => (i === 0 ? `\u001b[1m›\u001b[0m ${line}` : line === "" ? "" : `  ${line}`));

/** A Codex pane whose box holds one screen row per line; `dialog` takes the whole screen once text is written. */
function codexPane(dialog: readonly string[] | null = null): FakePane {
  const pane = new FakePane("codex");
  pane.transcript = [];
  pane.render = () => (dialog !== null && pane.box.length > 1 ? dialog : [...TOP, ...pane.transcript.flatMap((row) => [row, ""]), ...boxRows(pane.box), ...FOOT]).join("\n");
  return pane;
}

const send = async (text: string, pane = codexPane()) => ({ receipt: (await rig({ pane, harness: "codex", version: "0.156.0" }).send(text)).receipt, pane });
const pressed = (pane: FakePane): string[] => pane.keysSeen.filter((key) => key === "Tab" || key === "Enter");

test("the model draws the real capture", () => {
  expect([...TOP, ...boxRows("first paragraph\n\nsecond paragraph after a blank line"), ...FOOT].map(plain)).toEqual(DRAFT.map(plain));
});

describe("a message that starts with a number", () => {
  test.each(["Go ahead with your plan", "1. Go ahead with your plan", "1. Fix the title\n2. Add a test", "12. Yes", "1. Fix the tab focus bug, then press enter to confirm"])("%j: the submit key goes, once", async (text) => {
    const { receipt, pane } = await send(text);
    expect(receipt).toMatchObject({ outcome: "sent" });
    expect(pressed(pane)).toEqual(["Tab"]);
  });

  // The pattern that refuses the row stands for these: Enter on them trusts a folder or picks a permission.
  test.each(["codex--v0156-trust.txt", "codex--v0166-trust--w120.txt", "codex--v0172-picker-permissions.txt", "codex--v0167-hooks-review--w80.txt"])(
    "a dialog that opens in its place gets no key: %s",
    async (name) => {
      const { receipt, pane } = await send("1. Go ahead with your plan", codexPane(capture(name)));
      expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
      expect(pressed(pane)).toEqual([]);
    },
  );
});

describe("a dialog whose option has the message's own words gets no key", () => {
  const OPTIONS = ["", "\u203a 1. Trust and continue", "  2. Quit", ""];
  // The top of the dialog is out of view, so only its options and the row under them say what it is.
  test.each([
    ["a real one, cut at its top", capture("codex--v0156-trust.txt").slice(-7)],
    ["one whose key row is not the usual one", [...OPTIONS, "  enter default \u00b7 s session"]],
    ["one over a status row that is not the box's", [...OPTIONS, "  model low \u00b7 /tmp/project"]],
  ])("%s", async (_name, dialog) => {
    const { receipt, pane } = await send("1. Trust and continue 2. Quit", codexPane(dialog));
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pressed(pane)).toEqual([]);
  });
});

describe("a message with rows that end a Codex box or draw its status row", () => {
  test.each([
    ["two blank lines", "First change the title.\n\n\nThen add a test."],
    ["three blank lines", "First change the title.\n\n\n\nThen add a test."],
    ["a middle dot, as the status row has", "Name it so:\nCollie \u00b7 version 1.34\nand nothing else."],
    ["a number, blank lines and a dot at once", "1. Title: Collie \u00b7 1.34\n\n\n2. Collie \u00b7 next"],
  ])("%s: the submit key goes, once", async (_name, text) => {
    const { receipt, pane } = await send(text);
    expect(receipt).toMatchObject({ outcome: "sent" });
    expect(pressed(pane)).toEqual(["Tab"]);
  });

  test("a box that holds anything but the typed text gets no key", async () => {
    const pane = codexPane();
    const draw = pane.render;
    // The harness lost one word of what was written.
    pane.render = () => draw().replace("change", "chang");
    const { receipt } = await send("First change the title.\n\n\nThen add a test.", pane);
    expect(receipt).toMatchObject({ outcome: "typed_not_submitted" });
    expect(pressed(pane)).toEqual([]);
  });
});

test("text added to a draft in the box is known with the draft in front of it", async () => {
  const pane = codexPane();
  pane.box = "Notes: ";
  const { receipt } = await rig({ pane, harness: "codex", version: "0.156.0" }).send("first change the title.\n\n\nThen add a test.", { mode: "append", rowsHash: OFFERED });
  expect(receipt).toMatchObject({ outcome: "sent" });
  expect(pressed(pane)).toEqual(["Tab"]);
});
