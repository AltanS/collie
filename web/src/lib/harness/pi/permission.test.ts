import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../../ansi";
import { lineText, splitLines, type StyledLine } from "../../blocks";
import { piAdapter, piBuildBlocks } from "./index";
import { detectPiPermission } from "./permission";

const PANES = join(import.meta.dirname, "../../../fixtures/panes");
const load = (name: string) => splitLines(parseAnsi(readFileSync(join(PANES, name), "utf8")));
const rows = (texts: string[]): StyledLine[] => texts.map((t) => ({ segments: parseAnsi(t) }));

const DIALOG = [
  "",
  "Permission Required",
  "tool    : bash",
  "command : rm -rf build",
  "",
  "▶ (y) Yes",
  '  (s) Yes, allow bash "rm *" for this session',
  "  (n) No",
  "  (r) No, provide reason",
  "",
  "↑/↓ move · enter confirm · esc deny · press a letter, then again to confirm",
  "\x1b[2m~/project (main)\x1b[0m",
];

describe("pi-permission-system's dialog", () => {
  it("reads the live capture as a permission card that walks the pointer and confirms with Enter", () => {
    const region = detectPiPermission(load("pi--v1100-permission-dialog.txt"));
    expect(region).not.toBeNull();
    const { model } = region!;
    expect(model.question).toBe("Permission Required");
    expect(model.family).toBe("permission");
    expect(model.options.map((o) => [o.keyLabel, o.label, o.keys])).toEqual([
      ["y", "Yes", ["Enter"]],
      ["s", 'Yes, allow bash "ssh *" for this session', ["Down", "Enter"]],
      ["n", "No", ["Down", "Down", "Enter"]],
      ["r", "No, provide reason", ["Down", "Down", "Down", "Enter"]],
    ]);
    expect(model.subject!.map((l) => lineText(l).trimEnd())).toEqual([
      "tool    : bash",
      "rule    : ssh *",
      "command : ssh -o BatchMode=yes -o ConnectTimeout=3 127.0.0.1 true",
    ]);
  });

  it("puts the card in the blocks and calls the screen a modal", () => {
    const lines = load("pi--v1100-permission-dialog.txt");
    expect(piBuildBlocks(lines).at(-1)?.kind).toBe("prompt-select");
    expect(piAdapter.modalOnScreen?.(lines)).toBe(true);
    expect(piAdapter.composerReady?.(lines)).toBe(false);
  });

  it("walks from wherever the pointer stands and keeps the core signature", () => {
    const moved = DIALOG.map((t) => (t === "▶ (y) Yes" ? "  (y) Yes" : t === "  (n) No" ? "▶ (n) No" : t));
    const a = detectPiPermission(rows(DIALOG))!.model;
    const b = detectPiPermission(rows(moved))!.model;
    expect(b.options.map((o) => o.keys)).toEqual([["Up", "Up", "Enter"], ["Up", "Enter"], ["Enter"], ["Down", "Enter"]]);
    expect(b.coreSignature).toBe(a.coreSignature);
    expect(b.signature).not.toBe(a.signature);
  });

  it("stays raw for an armed letter, a quoted dialog above an editor, and unknown labels", () => {
    const armed = DIALOG.map((t) => (t.startsWith("↑/↓") ? "Press y again to approve." : t));
    const quoted = [...DIALOG.slice(0, -1), "─".repeat(40), "> ", "─".repeat(40), DIALOG.at(-1)!];
    const scrolled = [...DIALOG, "● Wrote the file", "  ⎿  done"];
    const unknown = DIALOG.map((t) => (t === "  (n) No" ? "  (n) Never" : t));
    const untitled = DIALOG.map((t) => (t === "Permission Required" ? "Something else" : t));
    for (const screen of [armed, quoted, scrolled, unknown, untitled]) expect(detectPiPermission(rows(screen))).toBeNull();
  });

  it("reads pi-permission-system 53's six options over a painted footer and Fabric's panel", () => {
    // Field case 2026-12-18: Edit pattern and Save as a rule… under the four answers, the pointer
    // moved to (s), a two-row painted footer, then a blank row and Fabric's activity panel.
    const paint = (text: string) => `\x1b[38;2;244;244;245m${text}\x1b[0m`;
    const screen = [
      ...DIALOG.slice(0, 5),
      "  (y) Yes",
      '▶ (s) Yes, allow bash "rm *" for this session',
      "  (n) No",
      "  (r) No, provide reason",
      "  (e) Edit pattern",
      "  (p) Save as a rule…",
      "",
      DIALOG.at(-2)!,
      paint("🤖 claude-bridge/opus-5-5 • 🧠 medium • 📁 demo-app • 🌿 main"),
      paint("● 🐴 ponytail: ⚡ FULL • trusted | ▸Claude 5h 2% · staging: 1"),
      "",
      paint("● TASK-1 Run nightly check (a) · 1m57s"),
      ...[1, 2, 3, 4, 5].map((n) => paint(`○ shell-${n} spilled · 9h22m · sleep 60`)),
      paint("↓ 2 more"),
    ];
    const model = detectPiPermission(rows(screen))!.model;
    expect(model.options.map((o) => [o.keyLabel, o.keys])).toEqual([
      ["y", ["Up", "Enter"]],
      ["s", ["Enter"]],
      ["n", ["Down", "Enter"]],
      ["r", ["Down", "Down", "Enter"]],
    ]);
    const other = screen.map((t) => (t === "  (p) Save as a rule…" ? "  (p) Something new" : t));
    expect(detectPiPermission(rows(other))).toBeNull();
  });

  it("declares a tail window for a tall footer, and draws no card past the bridge's widest one", () => {
    const paint = (i: number) => `\x1b[38;2;244;244;245mstatus ${i}\x1b[0m`;
    const under = (count: number) =>
      detectPiPermission(rows([...DIALOG.slice(0, -1), ...Array.from({ length: count }, (_, i) => paint(i))]));
    expect(under(5)!.model.bindTail).toBeUndefined();
    expect(under(6)!.model.bindTail).toBe(8);
    expect(under(10)!.model.bindTail).toBe(12);
    expect(under(11)).toBeNull();
  });

  it("reads the subagent title", () => {
    const sub = DIALOG.map((t) => (t === "Permission Required" ? "Permission Required (Subagent)" : t));
    expect(detectPiPermission(rows(sub))!.model.question).toBe("Permission Required (Subagent)");
  });
});
