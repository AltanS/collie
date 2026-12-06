// scripts/mention-proof.ts plans its steps as data and runs them through a pane it is handed. These tests run the
// plan on a fake pane: the order of the writes and the screens, and the keys a run must never press.

import { describe, expect, test } from "bun:test";
import { checkSocket, isEnterKey, planProof, ProofRefused, runProof, wholeArg, type ProofInput, type ProofPane, type ProofStep } from "./mention-proof";

const INPUT: ProofInput = { trigger: "@", partial: "READ", sentence: "please read ", pick: "Tab", form: "@README.md", clear: ["Backspace", "Backspace"], never: ["ctrl+q"] };

/** A pane that records what it was given and answers each read with the box as typed so far. */
class FakePane implements ProofPane {
  readonly calls: string[] = [];
  private box = "";

  async type(text: string): Promise<void> {
    this.calls.push(`type:${text}`);
    this.box += text;
  }

  async paste(text: string): Promise<void> {
    this.calls.push(`paste:${text}`);
    this.box += text;
  }

  async keys(keys: readonly string[]): Promise<void> {
    this.calls.push(`keys:${keys.join(",")}`);
    for (const key of keys) if (key === "Backspace") this.box = this.box.slice(0, -1);
    if (keys.includes("Tab")) this.box = this.box.replace(/@\S*$/u, "@README.md");
  }

  async read(): Promise<string> {
    return `> ${this.box}`;
  }

  async cursor(): Promise<string> {
    return `${String(2 + this.box.length)},0`;
  }

  async sleep(): Promise<void> {}
}

const writes = (steps: readonly ProofStep[]): string[] => steps.filter((step) => step.kind !== "capture").map((step) => (step.kind === "keys" ? `keys:${step.keys.join(",")}` : `${step.kind}:${step.text}`));

describe("planProof", () => {
  test("the whole list: the partial name typed, the pick, the form pasted, one space, the form and a space in one paste", () => {
    const steps = planProof(INPUT);
    expect(steps.filter((step) => step.kind === "capture").map((step) => step.name)).toEqual(["list-open", "picked", "ends-on-form", "after-space", "one-paste-with-space"]);
    expect(writes(steps)).toEqual([
      "keys:Backspace,Backspace",
      "type:please read @READ",
      "keys:Tab",
      "keys:Backspace,Backspace",
      "paste:please read @README.md",
      "type: ",
      "keys:Backspace,Backspace",
      "paste:please read @README.md ",
      "keys:Backspace,Backspace",
    ]);
  });

  test("without a form the run stops after the pick, and --until stops at a screen; the box is cleared at the end", () => {
    expect(writes(planProof({ ...INPUT, form: null }))).toEqual(["keys:Backspace,Backspace", "type:please read @READ", "keys:Tab", "keys:Backspace,Backspace"]);
    const listOnly = planProof({ ...INPUT, until: "list-open" });
    expect(listOnly.filter((step) => step.kind === "capture")).toHaveLength(1);
    expect(listOnly.at(-1)).toEqual({ kind: "keys", keys: ["Backspace", "Backspace"] });
    expect(() => planProof({ ...INPUT, form: null, until: "after-space" })).toThrow(ProofRefused);
  });

  test("no step presses Enter in any spelling, or a key the caller names as the harness's submit key", () => {
    for (const pick of ["Enter", "enter", "shift+Enter", "alt+Enter", "ctrl+m", "ctrl+j", "ctrl+q", "Ctrl+Q"]) {
      expect(() => planProof({ ...INPUT, pick }), pick).toThrow(ProofRefused);
      expect(() => planProof({ ...INPUT, clear: [pick] }), pick).toThrow(ProofRefused);
    }
    expect(() => planProof({ ...INPUT, pick: "Return" })).toThrow("is not a key");
    for (const steps of [planProof(INPUT), planProof({ ...INPUT, never: [] })]) {
      for (const step of steps) if (step.kind === "keys") for (const key of step.keys) expect(isEnterKey(key), key).toBe(false);
    }
  });

  test("a text with a line break or another control character is refused, and so is a form with a space after it", () => {
    expect(() => planProof({ ...INPUT, sentence: "please\nread " })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, partial: "READ\r" })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, form: "@README.md\u001b" })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, form: "@README.md " })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, trigger: "" })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, sentence: "please\u2028read " })).toThrow(ProofRefused);
    expect(() => planProof({ ...INPUT, form: "@README.md\u2029" })).toThrow(ProofRefused);
  });
});

describe("runProof", () => {
  test("each write settles, each screen is saved with its cursor, in the plan's order", async () => {
    const pane = new FakePane();
    const saved: [string, string, string][] = [];
    const sweep: string[] = Array.from({ length: 40 }, () => "Backspace");
    await runProof(planProof({ ...INPUT, clear: sweep }), pane, 0, (name, screen, cursor) => saved.push([name, screen, cursor]));
    expect(saved).toEqual([
      ["list-open", "> please read @READ", "19,0"],
      ["picked", "> please read @README.md", "24,0"],
      ["ends-on-form", "> please read @README.md", "24,0"],
      ["after-space", "> please read @README.md ", "25,0"],
      ["one-paste-with-space", "> please read @README.md ", "25,0"],
    ]);
    expect(pane.calls.some((call) => /Enter/u.test(call))).toBe(false);
  });
});

describe("checkSocket", () => {
  test("a scratch socket name passes", () => {
    expect(checkSocket("mention-lab-example", undefined)).toBe("mention-lab-example");
    expect(checkSocket("mention-lab-example", "/tmp/tmux-1000/other,4242,0")).toBe("mention-lab-example");
  });

  test("no name, a name without the mention-lab- prefix, a path, and the server the shell runs inside are refused", () => {
    expect(() => checkSocket(undefined, undefined)).toThrow(ProofRefused);
    expect(() => checkSocket(" ", undefined)).toThrow(ProofRefused);
    expect(() => checkSocket("default", undefined)).toThrow(ProofRefused);
    expect(() => checkSocket("work", undefined)).toThrow("must start with mention-lab-");
    expect(() => checkSocket("mention-lab-", undefined)).toThrow(ProofRefused);
    expect(() => checkSocket("/tmp/tmux-1000/mention-lab-example", undefined)).toThrow(ProofRefused);
    expect(() => checkSocket("mention-lab-work", "/tmp/tmux-1000/mention-lab-work,4242,0")).toThrow(ProofRefused);
  });
});

describe("wholeArg", () => {
  test("digits from the minimum pass; a fraction, a sign, a word, an empty value or one below the minimum is refused", () => {
    expect(wholeArg("80", "clear-count", 1)).toBe(80);
    expect(wholeArg("0", "settle", 0)).toBe(0);
    for (const raw of ["1.5", "-1", "1e3", "abc", "", " 80", "0x10", "9999999"]) expect(() => wholeArg(raw, "settle", 0), raw).toThrow(ProofRefused);
    expect(() => wholeArg("0", "clear-count", 1)).toThrow(ProofRefused);
  });
});
