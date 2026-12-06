import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../ansi";
import { lineText, splitLines, type StyledLine } from "../blocks";
import { describeAdapterConformance } from "./conformance";
import { dshTuiAdapter } from "./dsh-tui";

const PANES_DIR = join(import.meta.dirname, "..", "..", "fixtures", "panes");

const loadText = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");
const loadLines = (name: string): StyledLine[] => splitLines(parseAnsi(loadText(name)));

const allDshFixtures = readdirSync(PANES_DIR)
  .filter((name) => name.startsWith("dsh--") && name.endsWith(".txt"))
  .toSorted();

const foreignFixtures = readdirSync(PANES_DIR)
  .filter((name) => /^(?:claude--|codex--|grok--|hermes--|kiro--|muse--|oc--|omp--|pi--)/.test(name) && name.endsWith(".txt"))
  .toSorted();

describeAdapterConformance(dshTuiAdapter, {
  ownFixtures: [],
  foreignFixtures,
  neutralFixtures: allDshFixtures,
});

describe("dshTuiAdapter Tier-1 chrome, drafts, status and overlays", () => {
  it("reports composerReady true on idle, working, draft, launchpad and slash-palette panes", () => {
    for (const fixture of [
      "dsh--v0202-launchpad--w200.txt",
      "dsh--v0202-launchpad--w80.txt",
      "dsh--v0202-launchpad-draft--w200.txt",
      "dsh--v0202-idle--w200.txt",
      "dsh--v0202-idle--w80.txt",
      "dsh--v0202-working--w200.txt",
      "dsh--v0202-draft--w200.txt",
      "dsh--v0202-draft--w80.txt",
      "dsh--v0202-draft-multiline--w200.txt",
      "dsh--v0202-draft-wrapped--w200.txt",
      "dsh--v0202-draft-wrapped--w80.txt",
      "dsh--v0202-draft-pasted--w200.txt",
      "dsh--v0202-interrupted--w200.txt",
      "dsh--v0202-rewind-hint--w200.txt",
      "dsh--v0202-slash-palette--w200.txt",
      "dsh--v0202-slash-model--w200.txt",
      "dsh--v0202-slash-effort--w80.txt",
      "dsh--v0202-slash-plan--w80.txt",
    ]) {
      const lines = loadLines(fixture);
      expect(dshTuiAdapter.composerReady!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines), fixture).toBe(false);
      expect(dshTuiAdapter.modalOnScreen!(lines), fixture).toBe(false);
    }
  });

  it("reports overlayHoldsKeyboard true and composerReady false on overlays above the chat box", () => {
    for (const fixture of [
      "dsh--v0202-model-picker--w200.txt",
      "dsh--v0202-help--w200.txt",
      "dsh--v0202-help-page2--w200.txt",
      "dsh--v0202-rewind-confirm--w80.txt",
      "dsh--v0202-permission-picker--w200.txt",
      "dsh--v0202-permission-picker--w80.txt",
      "dsh--v0202-plan-picker--w200.txt",
      "dsh--v0202-plan-picker--w80.txt",
      "dsh--v0202-effort-slider--w200.txt",
      "dsh--v0202-effort-slider--w80.txt",
    ]) {
      const lines = loadLines(fixture);
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.composerReady!(lines), fixture).toBe(false);
      expect(dshTuiAdapter.modalOnScreen!(lines), fixture).toBe(true);
      expect(dshTuiAdapter.extractStatusLines(lines), fixture).toEqual([]);
      expect(dshTuiAdapter.extractInputDraft(lines), fixture).toBeNull();
    }
  });

  it("refuses a model picker over either composer, including a long model list", () => {
    const picker = loadText("dsh--v0202-model-picker--w200.txt");
    const launch = loadText("dsh--v0202-launchpad--w200.txt");
    const hint = picker.split("\n").find((row) => row.includes("Shift+Tab providers"))!;
    const centered = launch.replace(/^( +)╭/mu, (_, pad: string) => pad + hint + "\n" + pad + "╭");
    const tall = picker.replace(hint, [hint, ...Array<string>(28).fill("      Sample model")].join("\n"));
    for (const screen of [centered, tall]) {
      const lines = splitLines(parseAnsi(screen));
      expect(dshTuiAdapter.composerReady!(lines)).toBe(false);
      expect(dshTuiAdapter.composerPrompt!(lines)).toBeNull();
      expect(dshTuiAdapter.overlayHoldsKeyboard!(lines)).toBe(true);
    }
  });

  it("requires a dsh status row below an in-flow dialog before offering keys", () => {
    const capture = loadText("dsh--v0202-approval--w200.txt");
    const truncated = capture.slice(0, capture.indexOf("Esc reject") + "Esc reject".length);
    const lines = splitLines(parseAnsi(truncated));
    expect(dshTuiAdapter.modalOnScreen!(lines)).toBe(false);
  });

  it("removes the Escape card when a shell prompt follows an old dialog", () => {
    const stale = loadText("dsh--v0202-approval--w200.txt").trimEnd() + "\n$ ";
    expect(dshTuiAdapter.modalOnScreen!(splitLines(parseAnsi(stale)))).toBe(false);
  });

  it("a quoted key hint above a draft cannot offer Escape", () => {
    const draft = loadText("dsh--v0202-draft--w80.txt");
    const quoted = draft.replace("  ╭─", "    Enter to confirm · Esc to exit\n  ╭─");
    expect(dshTuiAdapter.modalOnScreen!(splitLines(parseAnsi(quoted)))).toBe(false);
  });

  it("extracts drafts cleanly without the right-edge expand icon and ignores placeholders", () => {
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad--w80.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-launchpad-draft--w200.txt"))).toBe("hello collie");
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-idle--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-idle--w80.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-working--w200.txt"))).toBeNull();
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-draft--w200.txt"))).toBe("collie composer draft probe");
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-draft--w80.txt"))).toBe("collie draft probe");
    for (const name of ["draft-multiline--w200", "draft-wrapped--w80", "draft-pasted--w200"]) {
      const lines = loadLines(`dsh--v0202-${name}.txt`);
      // A pane read cannot distinguish a soft wrap from a newline, or recover the hidden first rows.
      expect(dshTuiAdapter.extractInputDraft(lines), name).toBeNull();
      expect(dshTuiAdapter.buildBlocks(lines)[0]!.lines.map(lineText).join("\n"), name).toContain("⌸ ❯");
    }
    expect(dshTuiAdapter.extractInputDraft(loadLines("dsh--v0202-slash-model--w200.txt"))).toBe("/model");
  });

  it("extracts status lines below the composer and strips the composer chrome from the mirror", () => {
    const idleLines = loadLines("dsh--v0202-idle--w200.txt");
    const status = dshTuiAdapter.extractStatusLines(idleLines).map((l) => lineText(l).trim());
    expect(status).toHaveLength(2);
    expect(status[0]).toMatch(/^10k\/1\.0M 1\.0%$/);
    expect(status[1]).toContain("DeepSeek-V4.1-Flash-1017");

    const blocks = dshTuiAdapter.buildBlocks(idleLines);
    expect(blocks).toHaveLength(1);
    const body = blocks[0]!.lines.map(lineText).join("\n");
    expect(body).toContain("● …");
    expect(body).not.toContain("⌸ ❯");
    expect(body).not.toContain("ctx 1.0%");

    const launchpadStatus = dshTuiAdapter.extractStatusLines(loadLines("dsh--v0202-launchpad--w200.txt")).map((l) => lineText(l).trim());
    expect(launchpadStatus).toHaveLength(1);
    expect(launchpadStatus[0]).toContain("DeepSeek-V4.1-Flash-1017");
  });

  it("provides a literal composerPrompt region when ready and null on overlays or plain shells", () => {
    const prompt = dshTuiAdapter.composerPrompt!(loadLines("dsh--v0202-draft--w80.txt"));
    expect(prompt).not.toBeNull();
    expect(prompt).toContain("⌸ ❯ collie draft probe");
    expect(prompt).toContain("╰──");
    expect(dshTuiAdapter.composerPrompt!(loadLines("dsh--v0202-model-picker--w200.txt"))).toBeNull();

    const shell = splitLines(parseAnsi("user@host:~/proj$ ls\nREADME.md\nuser@host:~/proj$ "));
    expect(dshTuiAdapter.composerReady!(shell)).toBe(false);
    expect(dshTuiAdapter.modalOnScreen!(shell)).toBe(false);
    expect(dshTuiAdapter.composerPrompt!(shell)).toBeNull();
  });
});
