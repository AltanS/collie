import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fixtureRows, idleFor, PANES_DIR, readScreen, rowsOf } from "../../test/surface-corpus";
import { labelOf, own } from "../../test/surface-fold";
import { ownCommandList } from "./cues";
import { findInputFrame, rowText } from "./frame";
import { stripSgr } from "./plain";
import { askOf, isFree } from "./surface";

// Issue 957: pi-open-tui 0.4.10 on pi 1.10.0 wraps pi's editor in a full rounded box (`╭─...─╮`,
// `│ <content> │`, `╰─...─╯`). With `inlineFooter: true`, the borders carry the footer segments and
// zero rows (or only extension status lines) sit below `╰...╯`; with `inlineFooter: false`, bare
// rounded borders sit over pi-open-tui's two-row footer. Live captures (fixtures/panes/README.md).
describe("pi-open-tui's framed editor (issue 957)", () => {
  const pi = idleFor("pi")!;
  const plain = (name: string) => readScreen(rowsOf(stripSgr(readFileSync(join(PANES_DIR, name), "utf8"))), "pi", pi);

  const IDLE = [
    "pi--v1100-opentui-inline-idle--w120.txt",
    "pi--v1100-opentui-inline-idle--w80.txt",
    "pi--v1100-opentui-inline-ascii-idle--w120.txt",
    "pi--v1100-opentui-inline-extstatus-idle--w120.txt",
    "pi--v1100-opentui-footer-idle--w120.txt",
    "pi--v1100-opentui-footer-idle--w80.txt",
  ] as const;

  const DRAFTS: readonly [string, string][] = [
    ["pi--v1100-opentui-inline-draft--w120.txt", "hello from the probe"],
    ["pi--v1100-opentui-inline-draft--w80.txt", "hello from the probe"],
    ["pi--v1100-opentui-inline-multiline-draft--w120.txt", "hello from the probe second line of the draft"],
    [
      "pi--v1100-opentui-inline-wrapped-draft--w120.txt",
      "this draft is long enough to wrap inside the framed open-tui editor so the reader has to join two rows of typed text into one line of draft",
    ],
    // A literal `│` in the draft stays; only the box's right rail is stripped.
    ["pi--v1100-opentui-inline-rail-draft--w120.txt", "a │"],
    ["pi--v1100-opentui-footer-draft--w120.txt", "hello from the probe"],
    ["pi--v1100-opentui-footer-copy-draft--w120.txt", "hello from the probe"],
    ["pi--v1100-opentui-footer-multiline-draft--w120.txt", "hello from the probe second line of the draft"],
  ];

  const SLASH = [
    "pi--v1100-opentui-inline-slash-model--w120.txt",
    "pi--v1100-opentui-footer-slash-model--w120.txt",
  ] as const;

  const DIALOGS = [
    "pi--v1100-opentui-inline-model-selector--w120.txt",
    "pi--v1100-opentui-inline-settings--w120.txt",
    "pi--v1100-opentui-settings-overlay--w120.txt",
  ] as const;

  it.each(IDLE)("%s: the empty framed box reads free (styled and plain)", (name) => {
    for (const found of [own(name), plain(name)]) {
      expect(found.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      expect(found.frame?.interior.text).toBe("");
      expect(isFree(found.surface)).toBe(true);
    }
  });

  it.each(DRAFTS)("%s: reads the exact draft without trailing right rail (styled and plain)", (name, text) => {
    for (const found of [own(name), plain(name)]) {
      expect(found.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
      expect(found.frame?.interior.text).toBe(text);
      expect(isFree(found.surface)).toBe(false);
    }
  });

  it.each(SLASH)("%s: /model with its command list below the frame reads as a draft with no modal", (name) => {
    for (const found of [own(name), plain(name)]) {
      expect(found.surface).toMatchObject({ turn: "idle", modal: "none", composer: "draft" });
      expect(found.frame?.interior.text).toBe("/model");
      expect(found.cues?.strength).toBe("none");
      expect(labelOf(name).state).toBe("popup");
    }
    const rows = fixtureRows(name);
    const frame = findInputFrame(rows, pi);
    expect(ownCommandList(rows.map(rowText), frame, pi, rows)).toMatchObject({ pointed: "/model", side: "under" });
  });

  it.each(DIALOGS)("%s: dialogs and overlays stay unreadable modals, never free", (name) => {
    for (const found of [own(name), plain(name)]) {
      expect(found.surface).toMatchObject({ modal: "unreadable", composer: "unknown" });
      expect(isFree(found.surface)).toBe(false);
    }
  });

  it("the /open-tui settings overlay in Chinese also blocks the visible framed editor", () => {
    const raw = stripSgr(readFileSync(join(PANES_DIR, "pi--v1100-opentui-settings-overlay--w120.txt"), "utf8"));
    const zh = raw.replace(
      "Tab/Shift+Tab/←/→: tabs · ↑/↓: move · Enter/Space: change · Esc/q: close",
      "Tab/Shift+Tab/←/→：切页 · ↑/↓：移动 · Enter/Space：更改 · Esc/q：关闭",
    );
    const found = readScreen(rowsOf(zh), "pi", pi);
    expect(found.surface).toMatchObject({ modal: "unreadable", composer: "unknown" });
    expect(isFree(found.surface)).toBe(false);
  });

  it("the /open-tui settings overlay still blocks when background text sits in the left margin", () => {
    const base = stripSgr(readFileSync(join(PANES_DIR, "pi--v1100-opentui-settings-overlay--w120.txt"), "utf8")).split("\n");
    const hintAt = base.findIndex((row) => row.includes("Tab/Shift+Tab/←/→: tabs"));
    expect(hintAt).toBeGreaterThan(0);
    for (const margin of ["│", "╰───────────────────", "[Extensions]", "Finished the build."]) {
      const rows = [...base];
      rows[hintAt] = `${margin}${" ".repeat(22 - margin.length)}${rows[hintAt]!.slice(22)}`;
      const found = readScreen(rowsOf(rows.join("\n")), "pi", pi);
      expect(found.surface, margin).toMatchObject({ modal: "unreadable", composer: "unknown" });
      expect(isFree(found.surface), margin).toBe(false);
    }
    // Ordinary single-space prose in the transcript above the volatile band quoting the hint never trips overlayRows.
    const idleRows = fixtureRows("pi--v1100-opentui-inline-idle--w120.txt").map(rowText);
    idleRows[15] = "See Tab/Shift+Tab/←/→: tabs · ↑/↓: move · Enter/Space: change";
    const idle = readScreen(rowsOf(idleRows.join("\n")), "pi", pi);
    expect(idle.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
    expect(isFree(idle.surface)).toBe(true);
  });

  describe("working status embedded in the top border or footer", () => {
    const replaceTop = (name: string, nextTop: string) => {
      const rows = fixtureRows(name).map(rowText);
      const top = own(name).frame!.top;
      rows[top] = nextTop;
      return readScreen(rowsOf(rows.join("\n")), "pi", pi);
    };

    it.each([
      [
        "inlineFooter: true with spinner and Working label",
        "pi--v1100-opentui-inline-idle--w120.txt",
        "╭── ⠴ Working  \uF418 main ───────────────────────────── \uF07C ~/proj · \uF017 working 9s · \uF0C9 [░░░░░░░░░░░░] 0.0% · 0/262k ─╮",
      ],
      [
        "inlineFooter: true with narrow spinner only",
        "pi--v1100-opentui-inline-idle--w120.txt",
        "╭── ⠴  \uF418 main ────────────────────────────────────── \uF07C ~/proj · \uF017 working 9s · \uF0C9 [░░░░░░░░░░░░] 0.0% · 0/262k ─╮",
      ],
      [
        "inlineFooter: true with Unicode timer segment",
        "pi--v1100-opentui-inline-idle--w120.txt",
        "╭─ 🌿 main ────────────────────────────────────────── 📁 ~/proj · ◷ working 12s · ≡ [░░░░░░░░░░░░] 0.0% · 0/262k ─╮",
      ],
      [
        "inlineFooter: false with spinner and Working label",
        "pi--v1100-opentui-footer-idle--w120.txt",
        "╭── ⠴ Working ─────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
      ],
      [
        "inlineFooter: false with narrow spinner and scroll overflow",
        "pi--v1100-opentui-footer-idle--w120.txt",
        "╭── ⠴ ─────────────────────────────────────────────────── ↑ 2 more ────────────────────────────────────────────────────╮",
      ],
      [
        "inlineFooter: false with tight spinner fallback",
        "pi--v1100-opentui-footer-idle--w120.txt",
        "╭───⠴──────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
      ],
    ])("%s reads turn running, composer empty, never free", (_label, name, top) => {
      const found = replaceTop(name, top);
      expect(found.surface).toMatchObject({ turn: "running", modal: "none", composer: "empty" });
      expect(isFree(found.surface)).toBe(false);
    });

    it("inlineFooter: false with the working timer on the footer row reads turn running", () => {
      const rows = fixtureRows("pi--v1100-opentui-footer-idle--w120.txt").map(rowText);
      const footerRow = own("pi--v1100-opentui-footer-idle--w120.txt").frame!.bottom + 1;
      rows[footerRow] = "\uF07C ~/proj \uF418 main \uF017 working 9s · \u{F04C5} ~335 tok/s                       \uF0C9 [███░░░░░░░░░] 21.8% · 229k/1.0M";
      const found = readScreen(rowsOf(rows.join("\n")), "pi", pi);
      expect(found.surface).toMatchObject({ turn: "running", modal: "none", composer: "empty" });
      expect(isFree(found.surface)).toBe(false);
    });

    it("a finished turn's `done 9s` segment stays idle and free", () => {
      const found = replaceTop(
        "pi--v1100-opentui-inline-idle--w120.txt",
        "╭─ \uF418 main ─────────────────────────────────────── \uF07C ~/proj · \uF00C done 9s · \uF0C9 [░░░░░░░░░░░░] 0.0% · 0/262k ─╮",
      );
      expect(found.surface).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
      expect(isFree(found.surface)).toBe(true);
    });

    it("titled boxes and markdown bullets in the transcript above the frame do not flip idle to running", () => {
      for (const line of ["╭── • Summary ───╮", "╭─── • Note ───╮", "* saw ◷ working 5s", "@note ◷ working 5s"]) {
        const rows = fixtureRows("pi--v1100-opentui-inline-idle--w120.txt").map(rowText);
        const top = own("pi--v1100-opentui-inline-idle--w120.txt").frame!.top;
        rows[top - 2] = line;
        const found = readScreen(rowsOf(rows.join("\n")), "pi", pi);
        expect(found.surface, line).toMatchObject({ turn: "idle", modal: "none", composer: "empty" });
        expect(isFree(found.surface), line).toBe(true);
      }
    });
  });

  describe("false-positive prevention", () => {
    it("pi-open-tui's welcome header cut above the live editor never reads as a box", () => {
      const rows = fixtureRows("pi--v1100-opentui-inline-idle--w120.txt");
      const live = own("pi--v1100-opentui-inline-idle--w120.txt").frame!;
      const cutAbove = readScreen(rows.slice(0, live.top), "pi", pi);
      expect(cutAbove.frame).toBeNull();
      expect(isFree(cutAbove.surface)).toBe(false);

      const headerBottom = rows.findIndex((row, i) => i > 0 && rowText(row).trimEnd().startsWith("╰"));
      expect(headerBottom).toBeGreaterThan(0);
      const headerOnly = readScreen(rows.slice(0, headerBottom + 1), "pi", pi);
      expect(headerOnly.frame).toBeNull();
      expect(isFree(headerOnly.surface)).toBe(false);
    });

    it("framed code blocks in the transcript (with or without [Copy]) never read as an editor", () => {
      for (const top of ["╭─ ts ─────────────────────── [Copy] ╮", "╭─ ts ───────────────────────────────╮"]) {
        const rows = rowsOf([top, "│ const x = 1;                       │", "╰────────────────────────────────────╯"].join("\n"));
        const found = readScreen(rows, "pi", pi);
        expect(found.frame, top).toBeNull();
        expect(isFree(found.surface), top).toBe(false);
      }
    });

    it("a pi-permission-system dialog over pi-open-tui's header and footer stays a lifted permission modal", () => {
      const header = fixtureRows("pi--v1100-opentui-inline-idle--w120.txt").slice(0, 14);
      const perm = fixtureRows("pi--v1100-permission-dialog.txt");
      const openTuiFooter = fixtureRows("pi--v1100-opentui-footer-idle--w120.txt").slice(-2);
      const combined = [...header, ...perm.slice(0, -2), ...openTuiFooter];
      const found = readScreen(combined, "pi", pi);
      expect(found.frame).toBeNull();
      expect(askOf(found.surface.modal)?.kind).toBe("permission");
      expect(isFree(found.surface)).toBe(false);
    });

    it("a dialog drawn inside a rounded frame stays a modal, never free", () => {
      const rows = rowsOf([
        "╭────────────────────────────────────────────────────────╮",
        "│ Allow tool: bash                                       │",
        "│ ❯ 1. Yes                                               │",
        "│   2. No                                                │",
        "│ Enter to select · Esc to cancel                        │",
        "╰────────────────────────────────────────────────────────╯",
      ].join("\n"));
      const found = readScreen(rows, "pi", pi);
      expect(found.surface.modal).toBe("unreadable");
      expect(isFree(found.surface)).toBe(false);
    });
  });
});
