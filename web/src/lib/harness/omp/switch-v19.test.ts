import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { promptsEqual, promptsSameIdentity, sameKeys } from "../prompt-model";
import { ompAdapter, ompBuildBlocks } from "./index";
import { ompModalOnScreen } from "./modal";
import { detectSwitchPicker, detectSwitchPickerRegion } from "./switch";

// omp 19.7.0's compact model picker (`/switch`, Alt+P; issue #936). Compared to omp 18.x, omp 19.7.0
// changed three things on the same box:
//   1. `paintModelPicker` appends ` · thinking <Level>` (`Auto|Off|Min|Low|Med|High|XHigh|Max|Persistent`)
//      or ` · no thinking` to the status row for the currently pointed model;
//   2. `browser.setPickerNames(true)` draws each list row as `<display name>  <provider display name>`
//      instead of `provider/id`, and prints `provider/id` at the start of the first detail row;
//   3. `ModelPicker` adds `⇥ provider · ←/→ thinking` to the footer (125 cells total), so on 111–128
//      column terminals (including standard 120-column panes) `frameRow` clips the trailing
//      ` · Alt+P task model` toggle with `…` while leaving `⎋ close` intact. Narrower panes (≤110
//      columns, e.g. 80 columns) clip `⎋ close` itself and decline, just like 18.x at 74 columns.

const PANES_DIR = join(import.meta.dirname, "..", "..", "..", "fixtures", "panes");

const load = (name: string): StyledLine[] =>
  splitLines(parseAnsi(readFileSync(join(PANES_DIR, name), "utf8")));
const textsOf = (name: string): string[] => load(name).map(lineText);
const fromTexts = (texts: string[]): StyledLine[] => splitLines(parseAnsi(texts.join("\n")));

const LIFTED_V19 = [
  "omp--v19-7-0-nerd-switch--w120.txt",
  "omp--v19-7-0-nerd-switch--w160.txt",
  "omp--v19-7-0-nerd-switch-moved--w120.txt",
  "omp--v19-7-0-nerd-switch-moved--w160.txt",
  "omp--v19-7-0-nerd-switch-overcontext--w160.txt",
  "omp--v19-7-0-nerd-switch-search--w160.txt",
  "omp--v19-7-0-switch--w120.txt",
  "omp--v19-7-0-switch--w160.txt",
  "omp--v19-7-0-switch-moved--w120.txt",
  "omp--v19-7-0-switch-moved--w160.txt",
  "omp--v19-7-0-switch-overcontext--w160.txt",
  "omp--v19-7-0-switch-overcontext-moved--w160.txt",
  "omp--v19-7-0-switch-search-short--w160.txt",
  "omp--v19-7-0-switch-search-short-moved--w160.txt",
  "omp--v19-7-0-switch-thinking-off--w160.txt",
  "omp--v19-7-0-switch-thinking-on--w160.txt",
];

const CLOSE = { label: "Close", description: "type to search", keys: ["Escape"], keyLabel: "Esc" };
const CLEAR_SEARCH = { ...CLOSE, label: "Clear search" };

const searchOnScreen = (texts: string[]): string =>
  texts
    .map((t) => /^│ {2}(?:🔍|\u{F002}) >(?: (.*?))?\s*│$/u.exec(t))
    .find((m) => m !== null && m !== undefined)?.[1]
    ?.trim() ?? "";

const wayOut = (name: string) => (searchOnScreen(textsOf(name)) === "" ? CLOSE : CLEAR_SEARCH);

describe("omp 19.7.0 /switch lifts in unicode and nerd presets at wide and 120-column widths", () => {
  it("unicode w160: full footer, named rows with provider, current model named and excluded, rule skipped", () => {
    const model = detectSwitchPicker(load("omp--v19-7-0-switch--w160.txt"))!;
    expect(model.family).toBe("select");
    expect(model.caption).toBe("Switch Model");
    // The accessible name omits the pointer-dependent ` · thinking High` suffix so identity survives a walk.
    expect(model.question).toBe(
      "Switch Model\nSession-only switch — role models stay unchanged\n🔍 >\n● current: Claude Opus 4.6 · Anthropic",
    );
    expect(model.options).toEqual([
      {
        label: "Claude Haiku 5.5 · Anthropic",
        description: "🧠 37 · ~255t/s · 100k ◫ · $0.1/0.5",
        keys: ["Down", "Enter"],
        keyLabel: "",
      },
      {
        label: "Claude Opus 5.5 · Anthropic",
        description: "🧠 59 · ~112t/s · 1m ◫ · $4/20",
        keys: ["Down", "Down", "Enter"],
        keyLabel: "",
      },
      {
        label: "Claude Sonnet 5.5 · Anthropic",
        description: "🧠 55 · ~149t/s · 1m ◫ · $2/10",
        keys: ["Down", "Down", "Down", "Enter"],
        keyLabel: "",
      },
      {
        label: "Claude Fable 5.2 · Anthropic",
        description: "🧠 65 · ~107t/s · 1m ◫ · $8/40",
        keys: ["Down", "Down", "Down", "Down", "Enter"],
        keyLabel: "",
      },
      {
        label: "Claude Mythos 5.2 · Anthropic",
        description: "1m ◫ · $8/40",
        keys: ["Down", "Down", "Down", "Down", "Down", "Enter"],
        keyLabel: "",
      },
      CLOSE,
    ]);
  });

  it("unicode w160 moved: one Down skips the rule onto Claude Haiku 5.5, which now takes [Enter]", () => {
    const before = detectSwitchPicker(load("omp--v19-7-0-switch--w160.txt"))!;
    const after = detectSwitchPicker(load("omp--v19-7-0-switch-moved--w160.txt"))!;
    expect(after.options[0]).toMatchObject({
      label: "Claude Haiku 5.5 · Anthropic",
      keys: ["Enter"],
      keyLabel: "❯",
    });
    expect(after.options[1]).toMatchObject({
      label: "Claude Opus 5.5 · Anthropic",
      keys: ["Down", "Enter"],
      keyLabel: "",
    });
    expect(promptsSameIdentity(before, after)).toBe(true);
    expect(promptsSameIdentity(after, before)).toBe(true);
    expect(promptsEqual(before, after)).toBe(false);
  });

  it("unicode and nerd at 120 columns: trailing `Alt+P …` clipped while `⎋ close` stays intact", () => {
    for (const [open, moved] of [
      ["omp--v19-7-0-switch--w120.txt", "omp--v19-7-0-switch-moved--w120.txt"],
      ["omp--v19-7-0-nerd-switch--w120.txt", "omp--v19-7-0-nerd-switch-moved--w120.txt"],
    ] as const) {
      const texts = textsOf(open);
      expect(texts.some((t) => t.includes("Alt+P …"))).toBe(true);
      const a = detectSwitchPicker(load(open))!;
      const b = detectSwitchPicker(load(moved))!;
      expect(a.options.map((o) => o.label)).toEqual([
        "Claude Haiku 5.5 · Anthropic",
        "Claude Opus 5.5 · Anthropic",
        "Claude Sonnet 5.5 · Anthropic",
        "Claude Fable 5.2 · Anthropic",
        "Claude Mythos 5.2 · Anthropic",
        "Close",
      ]);
      expect(a.options.map((o) => o.description).join("")).not.toMatch(/[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFF}]/u);
      expect(promptsSameIdentity(a, b)).toBe(true);
      expect(promptsEqual(a, b)).toBe(false);
    }
  });

  it("short un-scrollbarred search: distinguishes same display name under Anthropic (current) vs OpenRouter (offered)", () => {
    const a = detectSwitchPicker(load("omp--v19-7-0-switch-search-short--w160.txt"))!;
    const b = detectSwitchPicker(load("omp--v19-7-0-switch-search-short-moved--w160.txt"))!;
    expect(a.question).toBe(
      "Switch Model\nSession-only switch — role models stay unchanged\n🔍 > opus-4-6\n● current: Claude Opus 4.6 · Anthropic",
    );
    expect(a.options).toEqual([
      {
        label: "Claude Opus 4.6 · OpenRouter",
        description: "~51t/s · 1m ◫ · $5/25",
        keys: ["Down", "Enter"],
        keyLabel: "",
      },
      {
        label: "Claude Opus 4.6 (batch) · OpenRouter",
        description: "1m ◫ · $2.5/12.5",
        keys: ["Down", "Down", "Enter"],
        keyLabel: "",
      },
      CLEAR_SEARCH,
    ]);
    expect(b.options[0]).toMatchObject({ label: "Claude Opus 4.6 · OpenRouter", keys: ["Enter"], keyLabel: "❯" });
    expect(promptsSameIdentity(a, b)).toBe(true);
    expect(promptsEqual(a, b)).toBe(false);
  });

  it("nerd w160 search: lifts duplicate display names and parenthesized names, normalizes icons to unicode", () => {
    const model = detectSwitchPicker(load("omp--v19-7-0-nerd-switch-search--w160.txt"))!;
    expect(model.question).toBe("Switch Model\nSession-only switch — role models stay unchanged\n🔍 > sonnet");
    expect(model.options.map((o) => o.label)).toEqual([
      "Claude Sonnet 5.5 · Anthropic",
      "Claude Sonnet 5 · Anthropic",
      "Claude Sonnet 4.6 · Anthropic",
      "Claude Sonnet 4.5 · Anthropic",
      "Claude Sonnet 4.5 · Anthropic",
      "Claude Sonnet 5.5 · OpenRouter",
      "Claude Sonnet 5.5 (batch) · OpenRouter",
      "Clear search",
    ]);
    expect(model.options[0]).toMatchObject({
      description: "🧠 55 · ~149t/s · 1m ◫ · $2/10",
      keys: ["Enter"],
      keyLabel: "❯",
    });
    expect(model.options[3]!.keys).toEqual(["Down", "Down", "Down", "Enter"]);
    expect(model.options[4]!.keys).toEqual(["Down", "Down", "Down", "Down", "Enter"]);
  });

  it("over-context rows are excluded and still counted, in both unicode (⦸) and nerd (U+F05E)", () => {
    const u0 = detectSwitchPicker(load("omp--v19-7-0-switch-overcontext--w160.txt"))!;
    const u1 = detectSwitchPicker(load("omp--v19-7-0-switch-overcontext-moved--w160.txt"))!;
    expect(u0.options.map((o) => o.label)).not.toContain("GPT-4 · OpenAI");
    expect(u0.options.some((o) => o.keyLabel === "❯")).toBe(false);
    expect(u0.options[0]).toMatchObject({ label: "GPT-4.1 · OpenAI", keys: ["Down", "Enter"] });
    expect(u1.options[0]).toMatchObject({ label: "GPT-4.1 · OpenAI", keys: ["Enter"], keyLabel: "❯" });
    expect(promptsSameIdentity(u0, u1)).toBe(true);
    expect(promptsEqual(u0, u1)).toBe(false);

    const n0 = detectSwitchPicker(load("omp--v19-7-0-nerd-switch-overcontext--w160.txt"))!;
    expect(textsOf("omp--v19-7-0-nerd-switch-overcontext--w160.txt").join("\n")).toContain("\u{F05E} context>8.2k");
    expect(n0.options.map((o) => o.label)).not.toContain("GPT-4 · OpenAI");
    expect(n0.options[0]).toMatchObject({
      label: "GPT-4.1 · OpenAI",
      description: "~136t/s · 1m ◫ · $2/8",
      keys: ["Down", "Enter"],
    });
  });

  it.each(LIFTED_V19)("%s: one prompt-select under raw, modal gate true, composer false, valid way out", (name) => {
    const lines = load(name);
    const blocks = ompBuildBlocks(lines);
    expect(blocks.map((b) => b.kind)).toEqual(["raw", "prompt-select"]);
    expect(ompModalOnScreen(lines)).toBe(true);
    expect(ompAdapter.composerReady!(lines)).toBe(false);
    const region = detectSwitchPickerRegion(lines)!;
    expect(region.model.options.at(-1)).toEqual(wayOut(name));
    expect(lines[region.startLine - 4] ? lineText(lines[region.startLine - 4]!) : "").toMatch(/^╭─ Switch Model ─+╮$/);
  });
});

describe("moving the pointer across reasoning and non-reasoning models preserves identity (ADR 0080)", () => {
  const OFF = "omp--v19-7-0-switch-thinking-off--w160.txt";
  const ON = "omp--v19-7-0-switch-thinking-on--w160.txt";

  it("positive control: the two real captures differ in the status row's thinking suffix (`· no thinking` vs `· thinking High`)", () => {
    expect(textsOf(OFF).some((t) => t.includes("role models stay unchanged · no thinking"))).toBe(true);
    expect(textsOf(ON).some((t) => t.includes("role models stay unchanged · thinking High"))).toBe(true);
  });

  it("the walk pair is promptsSameIdentity both ways, not promptsEqual, and moves [Enter] onto GPT-6.3 Astra", () => {
    const a = detectSwitchPicker(load(OFF))!;
    const b = detectSwitchPicker(load(ON))!;
    expect(a.options.filter((o) => sameKeys(o.keys, ["Enter"])).map((o) => o.label)).toEqual([
      "GPT-4o (2024-08-06) · OpenAI",
    ]);
    expect(b.options.filter((o) => sameKeys(o.keys, ["Enter"])).map((o) => o.label)).toEqual([
      "GPT-6.3 Astra · OpenAI",
    ]);
    expect(promptsSameIdentity(a, b)).toBe(true);
    expect(promptsSameIdentity(b, a)).toBe(true);
    expect(promptsEqual(a, b)).toBe(false);
    // Full signature preserves the thinking suffix verbatim so a desk Left/Right change still refuses entry.
    expect(a.signature).toContain("· no thinking");
    expect(b.signature).toContain("· thinking High");
    expect(a.coreSignature).toBe(b.coreSignature);
  });

  it("changing the thinking level at the desk (High → Low) refuses entry (`promptsEqual` false)", () => {
    const base = textsOf(ON);
    const low = base.map((t) => t.replace("· thinking High ", "· thinking Low  "));
    const mHigh = detectSwitchPicker(fromTexts(base))!;
    const mLow = detectSwitchPicker(fromTexts(low))!;
    expect(mLow).not.toBeNull();
    expect(promptsEqual(mHigh, mLow)).toBe(false);
  });
});

describe("omp 19.7.0 fails closed and refuses mutations", () => {
  const BASE = "omp--v19-7-0-switch-moved--w160.txt";
  const base = textsOf(BASE);

  const swap = (texts: string[], from: string, to: string) => {
    const at = texts.findIndex((t) => t.includes(from));
    expect(at, `no row holds ${from}`).toBeGreaterThanOrEqual(0);
    return detectSwitchPicker(fromTexts(texts.map((t, i) => (i === at ? t.replace(from, to) : t))));
  };

  it("positive control: the base capture lifts unedited", () => {
    expect(detectSwitchPicker(fromTexts(base))).not.toBeNull();
  });

  it.each([
    ["omp--v19-7-0-switch-clipped--w80.txt", "80-column pane clips `⎋ close` off the footer"],
    ["omp--v19-7-0-switch-nomatch--w160.txt", "no matching models"],
    ["omp--v19-7-0-switch-quick-roles--w160.txt", "`@` quick-roles state"],
    ["omp--v19-7-0-switch-task--w160.txt", "Alt+P task-model state"],
  ])("%s declines (%s)", (name) => {
    expect(detectSwitchPickerRegion(load(name))).toBeNull();
  });

  it("declines unknown status suffixes, missing thinking suffix, config errors, and clipped/mutated footers", () => {
    expect(swap(base, "· thinking High", "· thinking Turbo")).toBeNull();
    expect(swap(base, " · thinking High", "                ")).toBeNull();
    expect(swap(base, "Session-only switch", "Config error: bad  ")).toBeNull();
    expect(swap(base, " · Alt+P task model", "                   ")).toBeNull();
    expect(swap(base, "· ⎋ close · Alt+P task model", "…                           ")).toBeNull();
    expect(swap(base, "Alt+P task model", "Alt+P other…    ")).toBeNull();
    // Width 111 (`⎋ close…`) lifts, while width 110 (`⎋ clos…`) declines.
    expect(swap(base, " · Alt+P task model", "…                  ")).not.toBeNull();
    expect(swap(base, "e · Alt+P task model", "…                   ")).toBeNull();
  });

  it("declines unknown badges, wrong column spacing, missing provider suffix, mixed presets, and 18.x rows", () => {
    expect(swap(base, "$4/20", "beta ")).toBeNull();
    expect(swap(base, "🧠 59", "IQ 59")).toBeNull();
    // Single space between adjacent badges is not omp's two-space column layout.
    expect(swap(base, "1m ◫     $4/20", "1m ◫ $4/20    ")).toBeNull();
    // Triple space between name and provider, or no provider suffix (18.x id row on a 19.x screen).
    expect(swap(base, "Claude Opus 5.5  Anthropic ", "Claude Opus 5.5   Anthropic")).toBeNull();
    expect(swap(base, "Claude Opus 5.5  Anthropic", "anthropic/claude-opus-5-5 ")).toBeNull();
    // ASCII `[x]` marker or mixed nerd glyph inside a unicode screen.
    expect(swap(base, "Claude Opus 4.6  Anthropic ●", "Claude Opus 4.6  Anthropic [x]")).toBeNull();
    expect(swap(base, "Claude Opus 4.6  Anthropic ●", "Claude Opus 4.6  Anthropic \u{F111}")).toBeNull();
    expect(swap(base, "🧠 59", "\u{EE9C} 59")).toBeNull();
    // Mixed unicode glyph inside a nerd screen.
    const nerd = textsOf("omp--v19-7-0-nerd-switch-overcontext--w160.txt");
    expect(swap(nerd, "\u{F05E} context>8.2k", "⦸ context>8.2k")).toBeNull();
    expect(swap(nerd, "\u{F0312} provider", "⇥ provider")).toBeNull();
    // Unknown over-context glyphs, double space before ●, badgeless rows, and single-space bare-word cost peel.
    expect(swap(base, "Claude Opus 5.5  Anthropic               ", "Claude Opus 5.5  Anthropic ⚠ context>8.2k")).toBeNull();
    expect(swap(base, "Claude Opus 5.5  Anthropic             ", "Claude Opus 5.5  Anthropic context>8.2k")).toBeNull();
    expect(swap(base, "Claude Opus 4.6  Anthropic ● ", "Claude Opus 4.6  Anthropic  ●")).toBeNull();
    const rowAt = base.findIndex((t) => t.includes("Claude Opus 5.5  Anthropic"));
    expect(
      detectSwitchPicker(
        fromTexts(base.map((t, i) => (i === rowAt ? `│    Error  loading${" ".repeat(138)}│ │` : t))),
      ),
    ).toBeNull();
    expect(
      detectSwitchPicker(
        fromTexts(base.map((t, i) => (i === rowAt ? `│    Llama 3  OpenRouter free${" ".repeat(128)}│ │` : t))),
      ),
    ).toBeNull();
  });

  it("accepts measured speed badges with a service tier suffix (e.g. `0.9s 118t/s priority`) and skips truncated names", () => {
    const tiered = base.map((t) => t.replace("   🧠 59  ~112t/s", "🧠 59  92t/s fast"));
    expect(tiered).not.toEqual(base);
    const mTiered = detectSwitchPicker(fromTexts(tiered))!;
    expect(mTiered).not.toBeNull();
    expect(mTiered.options.find((o) => o.label === "Claude Opus 5.5 · Anthropic")!.description).toContain("92t/s fast");

    // A shortened model row (`…`) stays in the walk count and is never offered.
    const truncated = base.map((t) => t.replace("Claude Opus 5.5  Anthropic", "Claude Opus…  Anthropic   "));
    const mTrunc = detectSwitchPicker(fromTexts(truncated))!;
    expect(mTrunc).not.toBeNull();
    expect(mTrunc.options.map((o) => o.label)).not.toContain("Claude Opus 5.5 · Anthropic");
    expect(mTrunc.options.find((o) => o.label === "Claude Sonnet 5.5 · Anthropic")!.keys).toEqual([
      "Down",
      "Down",
      "Enter",
    ]);
  });

  it("coreSignature mutations: refuses model name, provider, badge, search, current-mark, or row-order changes", () => {
    const model = (texts: string[]) => {
      const m = detectSwitchPicker(fromTexts(texts));
      expect(m).not.toBeNull();
      return m!;
    };
    const edit = (from: string, to: string) => {
      const at = base.findIndex((t) => t.includes(from));
      expect(at, from).toBeGreaterThanOrEqual(0);
      return base.map((t, i) => (i === at ? t.replace(from, to) : t));
    };
    const orig = model(base);
    expect(promptsSameIdentity(orig, model(edit("Claude Opus 5.5", "Claude Opus 5.6")))).toBe(false);
    expect(promptsSameIdentity(orig, model(edit("Claude Opus 5.5  Anthropic", "Claude Opus 5.5  OpenRoute")))).toBe(
      false,
    );
    expect(promptsSameIdentity(orig, model(edit("🧠 59", "🧠 60")))).toBe(false);
    expect(promptsSameIdentity(orig, model(edit("$4/20", "$4/21")))).toBe(false);
    expect(promptsSameIdentity(orig, model(edit("🔍 >  ", "🔍 > c")))).toBe(false);
    expect(
      promptsSameIdentity(
        orig,
        model(base.map((t) => t.replace("Claude Opus 4.6  Anthropic ●", "Claude Opus 4.6  Anthropic  "))),
      ),
    ).toBe(false);
    // Swapping two model rows in the window must fail identity.
    const a = base.findIndex((t) => t.includes("Claude Opus 5.5"));
    const b = base.findIndex((t) => t.includes("Claude Sonnet 5.5"));
    const swapped = [...base];
    [swapped[a], swapped[b]] = [base[b]!, base[a]!];
    expect(promptsSameIdentity(orig, model(swapped))).toBe(false);
  });
});

describe("omp 19.9.0 on macOS prints Alt+P as a keycap, whole at 170 columns", () => {
  it.each([
    ["omp--v19-9-0-switch-wide2--w170.txt", ["Lab Stub · lab", "Close"]],
    ["omp--v19-9-0-w-switch--w170.txt", ["Lab Stub Two · lab", "Close"]],
  ])("%s lifts", (name, labels) => {
    expect(textsOf(name).some((t) => t.includes("⌥P task model"))).toBe(true);
    expect(detectSwitchPicker(load(name))!.options.map((o) => o.label)).toEqual(labels);
  });

  it("reads the keycap clipped too, and no other key in its place", () => {
    const base = textsOf("omp--v19-9-0-w-switch--w170.txt");
    const edit = (from: string, to: string) => detectSwitchPicker(fromTexts(base.map((t) => t.replace(from, to))));
    expect(edit("⌥P task model", "⌥P …")).not.toBeNull();
    expect(edit("⌥P task model", "⌥…")).not.toBeNull();
    expect(edit("⌥P task model", "⌥T task model")).toBeNull();
    expect(edit("· ⎋ close · ⌥P task model", "· ⎋ clo…")).toBeNull();
  });
});
