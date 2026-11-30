import { describe, expect, it } from "vitest";

import {
  commitKeysFor,
  echoNames,
  identityDiff,
  promptsEqual,
  promptsSameIdentity,
  sameKeys,
  sameKeysModuloWalk,
  splitWalk,
  type PromptModel,
} from "./prompt-model";

describe("splitWalk", () => {
  it("splits (Up|Down|Left|Right)* Enter into the walk and the commit", () => {
    expect(splitWalk(["Enter"])).toEqual({ walk: [], commit: ["Enter"] });
    expect(splitWalk(["Down", "Enter"])).toEqual({ walk: ["Down"], commit: ["Enter"] });
    expect(splitWalk(["Up", "Up", "Up", "Enter"])).toEqual({
      walk: ["Up", "Up", "Up"],
      commit: ["Enter"],
    });
  });

  it("accepts horizontal walks: a chip row walks Right, then Enter", () => {
    expect(splitWalk(["Right", "Enter"])).toEqual({ walk: ["Right"], commit: ["Enter"] });
    expect(splitWalk(["Right", "Right", "Enter"])).toEqual({
      walk: ["Right", "Right"],
      commit: ["Enter"],
    });
    expect(splitWalk(["Left", "Enter"])).toEqual({ walk: ["Left"], commit: ["Enter"] });
  });

  it("a back key or a stray key is not a walk, horizontal or not", () => {
    expect(splitWalk(["Left"])).toBeNull(); // opencode's tab back key: no Enter to commit
    expect(splitWalk(["Right"])).toBeNull();
    expect(splitWalk(["Right", "Tab", "Enter"])).toBeNull();
    expect(splitWalk(["Enter", "Right", "Enter"])).toBeNull();
  });

  it("is null for everything that is not a pointer walk", () => {
    expect(splitWalk([])).toBeNull();
    expect(splitWalk(["1"])).toBeNull();
    expect(splitWalk(["y"])).toBeNull();
    expect(splitWalk(["Escape"])).toBeNull();
    expect(splitWalk(["1", "Enter"])).toBeNull();
    expect(splitWalk(["Down"])).toBeNull(); // arrows with nothing to commit
    expect(splitWalk(["Down", "Enter", "Enter"])).toBeNull();
    expect(splitWalk(["Tab", "Down", "Enter"])).toBeNull();
  });
});

describe("sameKeysModuloWalk", () => {
  it("treats horizontal walk plans as walk-class too", () => {
    expect(sameKeysModuloWalk(["Enter"], ["Right", "Right", "Enter"])).toBe(true);
    expect(sameKeysModuloWalk(["Right", "Enter"], ["Left", "Enter"])).toBe(true);
    expect(sameKeysModuloWalk(["Left"], ["Right"])).toBe(false);
  });

  it("treats any two walk-class plans as equal, whatever the count or direction", () => {
    expect(sameKeysModuloWalk(["Enter"], ["Down", "Down", "Enter"])).toBe(true);
    expect(sameKeysModuloWalk(["Up", "Enter"], ["Down", "Enter"])).toBe(true);
  });

  it("falls back to exact equality when either side is not a walk", () => {
    expect(sameKeysModuloWalk(["1"], ["1"])).toBe(true);
    expect(sameKeysModuloWalk(["1"], ["2"])).toBe(false);
    expect(sameKeysModuloWalk(["1"], ["Enter"])).toBe(false);
    expect(sameKeysModuloWalk(["1", "Enter"], ["Enter"])).toBe(false);
    expect(sameKeysModuloWalk(["1", "Enter"], ["1", "Enter"])).toBe(true);
  });
});

describe("a pointer walk in identity and equality", () => {
  const model = (keys: string[][], signature: string): PromptModel => ({
    question: "Which row?",
    family: "trust",
    options: [
      { label: "First", keys: keys[0]! },
      { label: "Second", keys: keys[1]! },
    ],
    coreSignature: "core",
    signature,
  });
  const here = model([["Enter"], ["Down", "Enter"]], "pointer on first");
  const moved = model([["Up", "Enter"], ["Enter"]], "pointer on second");

  it("models that differ only in the walk counts are the same identity", () => {
    expect(promptsSameIdentity(here, moved)).toBe(true);
  });

  it("promptsEqual still refuses them: the byte-faithful signature carries the pointer", () => {
    expect(promptsEqual(here, moved)).toBe(false);
    expect(promptsEqual(here, here)).toBe(true);
  });

  it("a changed label or a non-walk plan is still a different identity", () => {
    expect(promptsSameIdentity(here, { ...moved, options: [{ ...moved.options[0]!, label: "Other" }, moved.options[1]!] })).toBe(false);
    const digits = model([["1"], ["2"]], "x");
    expect(promptsSameIdentity(here, digits)).toBe(false);
    expect(sameKeys(digits.options[0]!.keys, ["1"])).toBe(true);
  });
});

describe("promptsEqual compares the exact plans (a pointer drawn as a style)", () => {
  const chips = (keys: string[][]): PromptModel => ({
    question: "$ echo hi",
    family: "permission",
    options: ["Allow once", "Allow always", "Reject"].map((label, i) => ({ label, keys: keys[i]! })),
    coreSignature: "same text",
    signature: "same text",
  });
  const first = chips([["Enter"], ["Right", "Enter"], ["Right", "Right", "Enter"]]);
  const second = chips([["Right", "Right", "Enter"], ["Enter"], ["Right", "Enter"]]);

  it("two captures with the same text and the pointer on different chips are not equal", () => {
    expect(promptsSameIdentity(first, second)).toBe(true);
    expect(promptsEqual(first, second)).toBe(false);
    expect(promptsEqual(first, chips(first.options.map((o) => o.keys)))).toBe(true);
  });
});

describe("commitKeysFor", () => {
  it("is a bare Enter on horizontal walked plans, even if clampedEnds were set", () => {
    const chips: PromptModel = {
      question: "$ echo hi",
      family: "permission",
      options: [
        { label: "Allow once", keys: ["Enter"] },
        { label: "Allow always", keys: ["Right", "Enter"] },
        { label: "Reject", keys: ["Right", "Right", "Enter"] },
      ],
      coreSignature: "core",
      signature: "sig",
      clampedEnds: true,
    };
    for (let i = 0; i < 3; i++) expect(commitKeysFor(chips, i)).toEqual(["Enter"]);
  });

  const rows = (...plans: string[][]): PromptModel => ({
    question: "Which row?",
    family: "permission",
    options: plans.map((keys, i) => ({ label: `Row ${i}`, keys })),
    coreSignature: "core",
    signature: "sig",
  });
  const clamped = (m: PromptModel): PromptModel => ({ ...m, clampedEnds: true });
  const three = rows(["Enter"], ["Down", "Enter"], ["Down", "Down", "Enter"]);

  it("is a bare Enter when the list does not declare clampedEnds", () => {
    for (let i = 0; i < 3; i++) expect(commitKeysFor(three, i)).toEqual(["Enter"]);
  });

  it("commits the first row with Up and the last with Down on a clamped list", () => {
    expect(commitKeysFor(clamped(three), 0)).toEqual(["Up", "Enter"]);
    expect(commitKeysFor(clamped(three), 2)).toEqual(["Down", "Enter"]);
  });

  it("commits a middle row with a bare Enter", () => {
    expect(commitKeysFor(clamped(three), 1)).toEqual(["Enter"]);
  });

  it("lets the first row win on a one-row list", () => {
    expect(commitKeysFor(clamped(rows(["Enter"])), 0)).toEqual(["Up", "Enter"]);
  });

  it("counts only walk-class options as rows: a trailing Cancel is not the last row", () => {
    const m = clamped(rows(["Enter"], ["Down", "Enter"], ["Escape"]));
    expect(commitKeysFor(m, 0)).toEqual(["Up", "Enter"]);
    expect(commitKeysFor(m, 1)).toEqual(["Down", "Enter"]);
    expect(commitKeysFor(m, 2)).toEqual(["Enter"]); // not a row of the list
  });
});

describe("clampedEnds in identity", () => {
  const model = (clampedEnds?: true): PromptModel => {
    const m: PromptModel = {
      question: "Which row?",
      family: "permission",
      options: [{ label: "First", keys: ["Enter"] }, { label: "Second", keys: ["Down", "Enter"] }],
      coreSignature: "core",
      signature: "sig",
    };
    if (clampedEnds) m.clampedEnds = true;
    return m;
  };

  it("requires equal clampedEnds", () => {
    expect(promptsSameIdentity(model(true), model(true))).toBe(true);
    expect(promptsSameIdentity(model(), model())).toBe(true);
    expect(promptsSameIdentity(model(true), model())).toBe(false);
    expect(promptsSameIdentity(model(), model(true))).toBe(false);
    expect(promptsEqual(model(true), model())).toBe(false);
  });
});

describe("styledSignature in equality", () => {
  const model = (styledSignature?: string): PromptModel => {
    const m: PromptModel = {
      question: "$ echo hi",
      family: "permission",
      options: [{ label: "Allow once", keys: ["Enter"] }, { label: "Reject", keys: ["Right", "Enter"] }],
      coreSignature: "text",
      signature: "text",
    };
    if (styledSignature !== undefined) m.styledSignature = styledSignature;
    return m;
  };

  it("promptsEqual compares it, so a stale tap on a moved style is refused", () => {
    expect(promptsEqual(model("a"), model("a"))).toBe(true);
    expect(promptsEqual(model("a"), model("b"))).toBe(false);
    expect(promptsEqual(model("a"), model())).toBe(false);
  });

  it("promptsSameIdentity ignores it: the pointer is the one thing a walk moves", () => {
    expect(promptsSameIdentity(model("a"), model("b"))).toBe(true);
    expect(identityDiff(model("a"), model("b"))).toBeNull();
  });
});

// `identityDiff` names the first field in which two derivations are not one dialog, and
// `promptsSameIdentity` is defined through it, so the verdict and its explanation cannot disagree.
describe("identityDiff", () => {
  const base = (): PromptModel => ({
    question: "Which row?",
    family: "permission",
    options: [
      { label: "First", keys: ["Enter"] },
      { label: "Second", keys: ["Down", "Enter"] },
    ],
    coreSignature: "line one\nline two\nline three",
    signature: "sig",
    feedback: { key: "3", focused: false, text: "" },
    clampedEnds: true,
  });

  it("is null for the same dialog, including a moved walk pointer", () => {
    expect(identityDiff(base(), base())).toBeNull();
    const moved = base();
    moved.options = [
      { label: "First", keys: ["Up", "Enter"] },
      { label: "Second", keys: ["Enter"] },
    ];
    expect(identityDiff(base(), moved)).toBeNull();
  });

  // One mutation per field, in the order the function checks them. Each names its own field.
  const mutations: [string, (m: PromptModel) => void, RegExp][] = [
    ["family", (m) => void (m.family = "select"), /^family: permission vs select$/],
    ["question", (m) => void (m.question = "Another?"), /^question$/],
    [
      "coreSignature",
      (m) => void (m.coreSignature = "line one\nline 2\nline three"),
      /^coreSignature line 2: "line two" vs "line 2"$/,
    ],
    ["feedback key", (m) => void (m.feedback = { key: "4", focused: false, text: "" }), /^feedback$/],
    ["feedback purpose", (m) => void (m.feedback = { key: "3", focused: false, text: "", purpose: "free-text" }), /^feedback$/],
    ["feedback gone", (m) => void (m.feedback = undefined), /^feedback$/],
    ["options.length", (m) => void m.options.pop(), /^options\.length: 2 vs 1$/],
    ["clampedEnds", (m) => void (m.clampedEnds = undefined), /^clampedEnds$/],
    ["option label", (m) => void (m.options[1] = { label: "Other", keys: ["Down", "Enter"] }), /^option\[1\]\.label: "Second" vs "Other"$/],
    ["option keys", (m) => void (m.options[1] = { label: "Second", keys: ["2"] }), /^option\[1\]\.keys: Down,Enter vs 2$/],
  ];
  for (const [name, mutate, expected] of mutations) {
    it(`names ${name}`, () => {
      const changed = base();
      mutate(changed);
      expect(identityDiff(base(), changed)).toMatch(expected);
      // The boolean is the diff, not a second opinion.
      expect(promptsSameIdentity(base(), changed)).toBe(false);
    });
  }

  it("reports the FIRST differing field when several differ", () => {
    const changed = base();
    changed.family = "select";
    changed.question = "Another?";
    changed.options.pop();
    expect(identityDiff(base(), changed)).toMatch(/^family/);
  });

  it("cuts both lines of a coreSignature difference to 120 characters", () => {
    const a = base();
    const b = base();
    a.coreSignature = "x".repeat(300);
    b.coreSignature = "y".repeat(300);
    const diff = identityDiff(a, b)!;
    expect(diff.startsWith("coreSignature line 1: ")).toBe(true);
    expect(diff).toContain(`"${"x".repeat(120)}..."`);
    expect(diff).toContain(`"${"y".repeat(120)}..."`);
    expect(diff).not.toContain("x".repeat(121));
  });

  it("names a line that exists on one side only", () => {
    const a = base();
    const b = base();
    b.coreSignature = `${a.coreSignature}\nline four`;
    expect(identityDiff(a, b)).toBe('coreSignature line 4: "(none)" vs "line four"');
  });
});

describe("a ticking row above an unframed dialog", () => {
  const QUESTION = ["Which colour?", "❯ 1. Red", "  2. Blue", "Enter to select"];
  // An unframed dialog: no `bindRegion`, so the lookback `signature` above the question is compared.
  const unframed = (above: string[], dialog: string[] = QUESTION): PromptModel => ({
    question: "Which colour?",
    family: "select",
    options: [
      { label: "Red", keys: ["1", "Enter"] },
      { label: "Blue", keys: ["2", "Enter"] },
    ],
    coreSignature: dialog.join("\n"),
    signature: [...above, ...dialog].join("\n"),
    askRegion: null,
  });
  const command = (word: string) => [`  ⎿  Running… (4m 12s · timeout 10m)`, `  $ ${word} 1234`, ""];

  it("compares equal when a timer, a spinner glyph or a clock above it ticks", () => {
    const ticks: (readonly [string, string])[] = [
      ["  ⎿  Running… (4m 12s · timeout 10m)", "  ⎿  Running… (4m 13s · timeout 10m)"],
      ["✻ Waiting for 1 background agent to finish", "✶ Waiting for 1 background agent to finish"],
      ["✻ Churned for 4s · done 12:15 AM", "✻ Churned for 4s · done 12:16 AM"],
      ["⠋ working 3s", "⠙ working 4s"],
      ["✶ Wibbling… (4s · ↓ 304 tokens)", "* Wibbling… (5s · ↓ 1312 tokens)"],
    ];
    for (const [seen, now] of ticks) {
      expect(promptsEqual(unframed(["$ make build", seen]), unframed(["$ make build", now])), seen).toBe(true);
    }
  });

  it("does not compare equal when the subject above it names another command", () => {
    expect(promptsEqual(unframed(command("kill")), unframed(command("pkill")))).toBe(false);
  });

  it("does not compare equal when only a number in the subject changed", () => {
    expect(promptsEqual(unframed(["  $ kill 1234"]), unframed(["  $ kill 5678"]))).toBe(false);
    expect(promptsEqual(unframed(["  $ rm part1.txt"]), unframed(["  $ rm part2.txt"]))).toBe(false);
  });

  it("does not compare equal when a running row changes its words", () => {
    expect(promptsEqual(unframed(["✻ Running tests…"]), unframed(["✻ Deleting files…"]))).toBe(false);
    expect(promptsEqual(unframed(["  ⎿  Running… (4m 12s)"]), unframed(["  ⎿  Removing… (4m 12s)"]))).toBe(false);
  });

  it("does not compare equal when a row inside the dialog changed, a digit included", () => {
    const moved = ["Which colour?", "  1. Red", "❯ 2. Blue", "Enter to select"];
    expect(promptsEqual(unframed(["⠋ working 3s"]), unframed(["⠙ working 4s"], moved))).toBe(false);
    const renumbered = ["Which colour?", "❯ 1. Red", "  3. Blue", "Enter to select"];
    expect(promptsEqual(unframed(["⠋ working 3s"]), unframed(["⠋ working 3s"], renumbered))).toBe(false);
  });

  it("holds the same ticks still in the dialog's askRegion when it has one, and nothing else there", () => {
    const withAsk = (row: string, subject: string): PromptModel => ({ ...unframed([row]), askRegion: [row, subject, ...QUESTION].join("\n") });
    expect(promptsEqual(withAsk("⠋ working 3s", "Pick one"), withAsk("⠙ working 4s", "Pick one"))).toBe(true);
    expect(promptsEqual(withAsk("⠋ working 3s", "Pick one"), withAsk("⠋ working 3s", "Pick two"))).toBe(false);
    // `null` (no edge) and a string are two readings, never one dialog.
    expect(promptsEqual(unframed(["⠋ working 3s"]), withAsk("⠋ working 3s", "Pick one"))).toBe(false);
  });

  it("leaves a framed dialog (bindRegion on both) on its exact askRegion", () => {
    const framed = (row: string): PromptModel => {
      const ask = [row, "Bash command", ...QUESTION].join("\n");
      return { ...unframed([row]), askRegion: ask, bindRegion: ask };
    };
    expect(promptsEqual(framed("⠋ working 3s"), framed("⠋ working 3s"))).toBe(true);
    expect(promptsEqual(framed("⠋ working 3s"), framed("⠙ working 4s"))).toBe(false);
    // The lookback above a framed dialog's edge is not compared at all.
    const a = framed("─".repeat(10));
    expect(promptsEqual(a, { ...a, signature: `  $ other\n${a.signature}` })).toBe(true);
  });
});

describe("echoNames", () => {
  it("matches the same label, trimmed", () => {
    expect(echoNames("Green", "Green")).toBe(true);
    expect(echoNames(" Green ", "Green")).toBe(true);
    expect(echoNames("Blue", "Green")).toBe(false);
    expect(echoNames("Gree", "Green")).toBe(false);
  });

  it("`(no answer)` names only no answer", () => {
    expect(echoNames("", "")).toBe(true);
    expect(echoNames("", "Green")).toBe(false);
    expect(echoNames("Green", "")).toBe(false);
    expect(echoNames("Gree…", "")).toBe(false);
  });

  it("a shown label cut with `…` names a tapped label it starts, from four characters", () => {
    expect(echoNames("Use the staging server and r…", "Use the staging server and roll back")).toBe(true);
    expect(echoNames("Gree…", "Green")).toBe(true);
    expect(echoNames("Blue…", "Green")).toBe(false);
    expect(echoNames("Gre…", "Green")).toBe(false);
    expect(echoNames("…", "Green")).toBe(false);
    // `…` only marks a cut at the end.
    expect(echoNames("G…reen", "Green")).toBe(false);
  });

  it("a tapped label cut with `…` is named by a shown label it starts, and two cuts by the shorter", () => {
    expect(echoNames("Use the staging server", "Use the stag…")).toBe(true);
    expect(echoNames("Use the prod server", "Use the stag…")).toBe(false);
    expect(echoNames("Use the stag…", "Use the staging s…")).toBe(true);
    expect(echoNames("Use the staging s…", "Use the stag…")).toBe(true);
    expect(echoNames("Use the prod…", "Use the stag…")).toBe(false);
  });

  it("a label that ends in `…` of its own matches itself", () => {
    expect(echoNames("Wait…", "Wait…")).toBe(true);
  });
});
