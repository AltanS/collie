import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { splitLines } from "../../blocks";
import { anteAdapter } from "./index";
import { detectPromptSelect } from "./prompt-select";
import { detectWizardRegion } from "./wizard";
import { composerBox, extractStatusLines } from "./chrome";
import { describeAdapterConformance } from "../conformance";

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");

const allFixtures = readdirSync(PANES_DIR)
  .filter((f) => f.endsWith(".txt"))
  .toSorted();

const ownFixtures = allFixtures.filter(
  (f) => f.startsWith("ante--") && (f.includes("approval") || f.includes("askuser")),
);

// Captures of Ante with NO dialog: the composer, a draft, a running turn, a finished one. These must
// stay raw (the chrome strip is exercised separately below).
const NEUTRAL = new Set([
  "ante--fresh-idle.txt",
  "ante--draft.txt",
  "ante--draft-wrapped.txt",
  "ante--working.txt",
  "ante--done.txt",
]);
const neutralFixtures = allFixtures.filter((f) => NEUTRAL.has(f));
const foreignFixtures = allFixtures.filter((f) => !f.startsWith("ante--"));

describeAdapterConformance(anteAdapter, {
  ownFixtures,
  foreignFixtures,
  neutralFixtures,
});

function loadLines(name: string) {
  return splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
}

describe("ante: chrome", () => {
  it("reads the empty composer as no draft (the suggestion is not a draft)", () => {
    const box = composerBox(loadLines("ante--fresh-idle.txt"));
    expect(box).not.toBeNull();
    expect(box!.draft).toBeNull();
  });

  it("reads a typed one-line draft", () => {
    const box = composerBox(loadLines("ante--draft.txt"));
    expect(box).not.toBeNull();
    expect(box!.draft).toBe("this is a draft message that I typed but did not send");
  });

  it("joins a wrapped draft onto one line", () => {
    const box = composerBox(loadLines("ante--draft-wrapped.txt"));
    expect(box).not.toBeNull();
    expect(box!.draft).toContain("this is a deliberately very long draft message");
    expect(box!.draft).toContain("at the end of the text");
  });

  it("surfaces both status rows (model, mode)", () => {
    const status = extractStatusLines(loadLines("ante--fresh-idle.txt")).map((l) =>
      l.segments.map((s) => s.text).join("").trim(),
    );
    expect(status.some((t) => t.includes("deepseek-flash(low) · antix"))).toBe(true);
    expect(status.some((t) => t.includes("auto mode on"))).toBe(true);
  });

  it("reports no composer on a dialog screen (the dialog owns the keyboard)", () => {
    expect(composerBox(loadLines("ante--approval-bash.txt"))).toBeNull();
    expect(composerBox(loadLines("ante--askuser-single.txt"))).toBeNull();
  });
});

describe("ante: the approval prompt", () => {
  it("lifts as a prompt-select with digit-alone keys, free-text and escape rows dropped", () => {
    const model = detectPromptSelect(loadLines("ante--approval-bash.txt"));
    expect(model).not.toBeNull();
    expect(model!.question).toBe("Do you want to proceed?");
    expect(model!.family).toBe("permission");
    expect(model!.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, allow this exact command for this session",
      "Yes, always allow this command (save to settings)",
      "No",
    ]);
    // VERIFIED 2026-12-05: a digit alone answers and dismisses; no Enter.
    expect(model!.options.map((o) => o.keys)).toEqual([["1"], ["2"], ["3"], ["4"]]);
  });

  it("keeps the command subject above the card in the raw mirror", () => {
    const [raw, prompt] = anteAdapter.buildBlocks(loadLines("ante--approval-bash.txt"));
    expect(raw?.kind).toBe("raw");
    expect(prompt?.kind).toBe("prompt-select");
    const mirror = raw!.lines.map((l) => l.segments.map((s) => s.text).join("")).join("\n");
    expect(mirror).toContain("rm -rf /tmp/ante-sandbox/z");
    expect(mirror).toContain("Deletes the z directory");
  });
});

describe("ante: the single-question AskUser", () => {
  it("lifts as a prompt-select, dropping the Type-something and Chat-about-this rows", () => {
    const model = detectPromptSelect(loadLines("ante--askuser-single.txt"));
    expect(model).not.toBeNull();
    expect(model!.question).toBe("Which do you prefer: red or blue?");
    expect(model!.options.map((o) => o.label)).toEqual(["Red", "Blue"]);
    expect(model!.options.map((o) => o.keys)).toEqual([["1"], ["2"]]);
  });
});

describe("ante: the multi-question AskUser (wizard)", () => {
  it("lifts as a question-phase wizard with a chip per question", () => {
    const region = detectWizardRegion(loadLines("ante--askuser-multi-q1.txt"));
    expect(region).not.toBeNull();
    const model = region!.model;
    expect(model.phase).toBe("question");
    if (model.phase !== "question") return;
    expect(model.steps.map((s) => s.label)).toEqual(["Color", "Size"]);
    expect(model.steps.map((s) => s.answered)).toEqual([false, false]);
    expect(model.question).toBe("What is your favorite color?");
    expect(model.options.map((o) => o.label)).toEqual(["Red", "Blue"]);
    // ANTE RECIPE: digit alone answers the current question and advances.
    expect(model.options.map((o) => o.keys)).toEqual([["1"], ["2"]]);
  });

  it("the single-question grammar declines the multi-question card (one grammar per screen)", () => {
    expect(detectPromptSelect(loadLines("ante--askuser-multi-q1.txt"))).toBeNull();
  });

  it("builds a wizard block, not a prompt-select", () => {
    const kinds = anteAdapter.buildBlocks(loadLines("ante--askuser-multi-q1.txt")).map((b) => b.kind);
    expect(kinds).toContain("wizard");
    expect(kinds).not.toContain("prompt-select");
  });
});
