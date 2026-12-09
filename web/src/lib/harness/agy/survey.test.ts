import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lineText } from "../../blocks";
import { rowsOf, readScreen } from "../../../test/surface-corpus";
import { liftDialog, readerBlocks } from "../../surface/lift";
import { requireProfile } from "../../surface/profile";
import { askOf, isFree } from "../../surface/surface";
import { verifyPromptBinding } from "../../../../../bridge/prompt-binding";
import { DIALOG_CONTRACT } from "../dialog-contract";
import { agyAdapter } from "./index";
import { detectAgySurveyRegion } from "./survey";

// agy 1.5.26 and 1.5.27 draw a feedback survey in place of the input box now and then (a 5 percent
// sample, a 30 day cooldown). A lab could not raise it, so the two fixtures are rebuilt from an operator's
// phone screenshot with neutral transcript text, not captured (fixtures/README.md says so). The
// phone drew the unread-dialog card ("Collie cannot read this screen") over it before survey.ts.

const IDLE = requireProfile("agy").idle;
const SURVEY = "agy--v1527-feedback-survey--w120.txt";
const LONG = "agy--v1527-feedback-survey-long--w120.txt";
const LOCAL = join(import.meta.dirname, "fixtures");
const rawOf = (name: string) => readFileSync(join(LOCAL, name), "utf8");
const rowsOfFixture = (name: string) => rowsOf(rawOf(name));
const HEAD = "How's the CLI experience so far? Help us improve:";
const CHOICES = "[1] Good  [2] Fine  [3] Bad  [0] Skip";
const screen = (...rows: string[]) => rowsOf(rows.join("\n") + "\n");

describe("agy 1.5.26 and 1.5.27: the feedback survey is a menu card with its four answers", () => {
  it.each([SURVEY, LONG])("%s: one card over the transcript, titled by the head, each answer its own printed digit", (name) => {
    const blocks = agyAdapter.buildBlocks(rowsOfFixture(name));
    expect(blocks.map((block) => block.kind)).toEqual(["raw", "menu"]);
    const menu = blocks[1]!;
    if (menu.kind !== "menu") throw new Error("no menu");
    expect(menu.menu.title).toBe(HEAD);
    expect(menu.menu.actions).toEqual([
      { label: "Good", keys: ["1"] },
      { label: "Fine", keys: ["2"] },
      { label: "Bad", keys: ["3"] },
      { label: "Skip", keys: ["0"], cancel: true },
    ]);
    expect(menu.menu.nav).toEqual({ upDown: false });
    expect(menu.menu.liveBox).toBeUndefined();
    expect(menu.lines.map((line) => lineText(line).trimEnd())).toEqual([` ${HEAD}`, ` ${CHOICES}`]);
  });

  it.each([SURVEY, LONG])("%s: the phone builds the card, not the unread-dialog card", (name) => {
    expect(readerBlocks(rowsOfFixture(name), "agy").map((block) => block.kind)).toEqual(["raw", "menu"]);
  });

  it.each([SURVEY, LONG])("%s: the Surface carries the ask (the pane reads blocked) and the composer is not ready", (name) => {
    const rows = rowsOfFixture(name);
    const surface = readScreen(rows, "agy", IDLE).surface;
    expect(askOf(surface.modal)).toMatchObject({
      kind: "menu",
      channel: "keys",
      options: [{ label: "Good" }, { label: "Fine" }, { label: "Bad" }, { label: "Skip" }],
    });
    expect(isFree(surface)).toBe(false);
    expect(agyAdapter.composerReady!(rows)).toBe(false);
  });

  it("the ask binds the survey's two rows, a declared tail the bridge's verifier takes", () => {
    const menu = agyAdapter.buildBlocks(rowsOfFixture(SURVEY)).find((block) => block.kind === "menu");
    if (menu?.kind !== "menu") throw new Error("no menu");
    const ask = liftDialog(readerBlocks(rowsOfFixture(SURVEY), "agy"))!;
    expect(ask.region).toBe(` ${HEAD}\n ${CHOICES}`);
    expect(verifyPromptBinding(rawOf(SURVEY), menu.menu.signature, undefined, undefined, DIALOG_CONTRACT.menu.tail!(menu.menu)).ok).toBe(true);
    // The survey gone (the person answered at the desk): the bound rows are not on screen.
    const gone = rawOf(SURVEY).replace("Fine", "Fire");
    expect(verifyPromptBinding(gone, menu.menu.signature).ok).toBe(false);
  });

  it("agy's own screen holds the digits it prints: the four keys are exactly the choices row's", () => {
    const region = detectAgySurveyRegion(rowsOfFixture(SURVEY))!;
    const printed = [...lineText(rowsOfFixture(SURVEY)[region.endLine]!).matchAll(/\[(\d)\]/gu)].map((match) => match[1]);
    expect(region.model.actions.map((action) => action.keys[0])).toEqual(printed);
  });
});

describe("agy's feedback survey: what the reader tolerates and what it refuses", () => {
  const region = (...rows: string[]) => detectAgySurveyRegion(screen(...rows));

  it("tolerates any leading spaces, wider gaps, blank rows and a status row with a field at its right", () => {
    expect(region(HEAD, CHOICES, "", "? for shortcuts")).not.toBeNull();
    expect(region(`   ${HEAD}`, `    [1] Good     [2] Fine\t[3] Bad   [0] Skip`, "", "", "  ? for shortcuts")).not.toBeNull();
    expect(region(` ${HEAD}`, ` ${CHOICES}`, "", "? for shortcuts" + " ".repeat(60) + "Gemini 4 Neon")).not.toBeNull();
    expect(region(` ${HEAD}`, ` ${CHOICES}`)).not.toBeNull();
    expect(region(` ${HEAD.replace("'", "\u2019")}`, ` ${CHOICES}`, "", "? for shortcuts")).not.toBeNull();
  });

  it("is strict on the words: another head, another word or another digit lifts nothing", () => {
    for (const [head, choices] of [
      [HEAD.replace("CLI", "app"), CHOICES],
      [HEAD.replace("Help us improve:", "Help us improve"), CHOICES],
      [HEAD, CHOICES.replace("Fine", "Okay")],
      [HEAD, CHOICES.replace("[0] Skip", "[9] Skip")],
      [HEAD, CHOICES.replace("[1] Good  [2] Fine", "[2] Fine  [1] Good")],
      [HEAD, CHOICES.replace("  [0] Skip", "")],
      [HEAD, CHOICES + "  [4] More"],
      [HEAD, CHOICES + " later"],
    ] as const) {
      expect(region(` ${head}`, ` ${choices}`, "", "? for shortcuts"), choices).toBeNull();
    }
  });

  it("needs the head right over the choices", () => {
    expect(region(` ${HEAD}`, "", ` ${CHOICES}`, "", "? for shortcuts")).toBeNull();
    expect(region(` ${CHOICES}`, "", "? for shortcuts")).toBeNull();
    expect(region(` ${HEAD}`, "", "? for shortcuts")).toBeNull();
  });

  it("needs the survey at the bottom: another row under it lifts nothing", () => {
    expect(region(` ${HEAD}`, ` ${CHOICES}`, "", "? for shortcuts", "a later row")).toBeNull();
    expect(region(` ${HEAD}`, ` ${CHOICES}`, "a row of the transcript", "? for shortcuts")).toBeNull();
    expect(region(` ${HEAD}`, ` ${CHOICES}`, "? for shortcuts here")).toBeNull();
  });

  it("the same words quoted in the transcript above a live box lift nothing", () => {
    const idle = rowsOfFixture("agy--v1526-idle--w120.txt");
    const quoted = [...screen(`  The survey read:`, ` ${HEAD}`, ` ${CHOICES}`, "", "  and it closed."), ...idle];
    expect(detectAgySurveyRegion(quoted)).toBeNull();
    const blocks = agyAdapter.buildBlocks(quoted);
    expect(blocks.map((block) => block.kind)).not.toContain("menu");
    expect(agyAdapter.composerReady!(quoted)).toBe(true);
    // Quoted right over the box's top rule, nothing between: still not the survey.
    const tight = [...screen(` ${HEAD}`, ` ${CHOICES}`), ...idle.filter((row) => lineText(row).trim() !== "").slice(-5)];
    expect(detectAgySurveyRegion(tight)).toBeNull();
  });

  it("a survey standing over transcript rows quoting an older survey lifts the live one only", () => {
    const rows = screen(` ${HEAD}`, ` ${CHOICES}`, "", "  later rows", ` ${HEAD}`, ` ${CHOICES}`, "", "? for shortcuts");
    const found = detectAgySurveyRegion(rows)!;
    expect(found.startLine).toBe(4);
  });
});
