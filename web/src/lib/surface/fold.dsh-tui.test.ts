import { describe, expect, it } from "vitest";

import { dshTuiAdapter } from "../harness/dsh-tui";
import { fixtureRows, readScreen } from "../../test/surface-corpus";
import { profileCases, profileSuite } from "../../test/surface-fold";
import { findInputFrame } from "./frame";
import { parseProfile, ProfileError, requireProfile, versionFromOutput } from "./profile";
import dshProfile from "./profiles/dsh-tui.json";
import { isFree } from "./surface";

describe.each(profileCases("dsh-tui"))("the $id profile over its fixtures", profileSuite);

describe("the dsh-tui profile details", () => {
  const PROFILE = requireProfile("dsh-tui");
  const IDLE = PROFILE.idle;

  it("parses the declared footer patterns and rejects a malformed one", () => {
    expect(requireProfile("codex").idle.frame).not.toHaveProperty("tailRows");
    const raw = structuredClone(dshProfile);
    raw.idle.frame.tailRows = ["^status$"];
    expect(parseProfile(raw).idle.frame.tailRows).toEqual(["^status$"]);
    raw.idle.frame.tailRows = ["["];
    expect(() => parseProfile(raw)).toThrow(ProfileError);
  });

  it.each(["idle--w80", "launchpad--w200"])("a shell prompt below the old %s box refuses a send", (name) => {
    const rows = [...fixtureRows(`dsh--v0202-${name}.txt`), { segments: [{ text: "$ ", style: {}, muted: false }] }];
    expect(findInputFrame(rows, IDLE)).toBeNull();
    expect(isFree(readScreen(rows, "dsh-tui", IDLE).surface)).toBe(false);
  });

  it.each([
    "Space toggle · a all/none · Enter confirm · Esc close",
    "Enter import · d dry-run · Esc back",
    "↑/↓ to navigate · Enter to select · Esc to cancel",
    "↑↓ move · Enter switch/run · Esc close",
    "↑/↓ 选择 · Enter 确认 · Esc 取消",
  ])(
    "holds the composer while the panel displays %s",
    (hint) => {
      const rows = [
        { segments: [{ text: "    " + hint, style: {}, muted: false }] },
        ...fixtureRows("dsh--v0202-idle--w200.txt"),
      ];
      expect(dshTuiAdapter.composerReady!(rows)).toBe(false);
      expect(dshTuiAdapter.modalOnScreen!(rows)).toBe(false);
      expect(isFree(readScreen(rows, "dsh-tui", IDLE).surface)).toBe(false);
    },
  );

  it("extracts version from dsh-tui version output", () => {
    expect(versionFromOutput(PROFILE, "@deepseek-harness-tui/dsh-tui 0.20.2 (launcher)\nprofile: 0.20.2\n")).toBe("0.20.2");
  });

  it("reads the launchpad placeholder as empty and free, and a launchpad draft as draft", () => {
    const idle200 = readScreen(fixtureRows("dsh--v0202-launchpad--w200.txt"), "dsh-tui", IDLE);
    expect(idle200.frame?.placeholder).toBe(true);
    expect(isFree(idle200.surface)).toBe(true);

    const idle80 = readScreen(fixtureRows("dsh--v0202-launchpad--w80.txt"), "dsh-tui", IDLE);
    expect(idle80.frame?.placeholder).toBe(true);
    expect(isFree(idle80.surface)).toBe(true);

    const draft = readScreen(fixtureRows("dsh--v0202-launchpad-draft--w200.txt"), "dsh-tui", IDLE);
    expect(draft.frame?.placeholder).toBe(false);
    expect(draft.frame?.interior.text).toBe("hello collie");
    expect(draft.surface.composer).toBe("draft");
    expect(isFree(draft.surface)).toBe(false);
  });

  it("strips the right-edge expand icon from empty and drafted chat boxes and marks 5-row scrolled pastes", () => {
    const empty = findInputFrame(fixtureRows("dsh--v0202-idle--w200.txt"), IDLE);
    expect(empty?.interior.text).toBe("");
    expect(empty?.scrolled).toBeUndefined();

    const draft = findInputFrame(fixtureRows("dsh--v0202-draft--w200.txt"), IDLE);
    expect(draft?.interior.text).toBe("collie composer draft probe");

    const wrapped = findInputFrame(fixtureRows("dsh--v0202-draft-wrapped--w80.txt"), IDLE);
    expect(wrapped?.interior.text).toBe("this is a wrapped draft across multiple lines at eighty columns width to verify joining");

    const pasted = findInputFrame(fixtureRows("dsh--v0202-draft-pasted--w200.txt"), IDLE);
    expect(pasted?.scrolled).toBe(true);
    expect(pasted?.interior.text).toBe("line 3 line 4 line 5 line 6 line 7");
  });

  it("keeps a full-height paste viewport busy even when its visible draft rows are blank", () => {
    const rows = fixtureRows("dsh--v0202-draft-pasted--w200.txt").map((row) => ({
      segments: row.segments.map((seg) => ({ ...seg, text: seg.text.replace(/line [3-7]/gu, "") })),
    }));
    expect(findInputFrame(rows, IDLE)?.scrolled).toBe(true);
    expect(isFree(readScreen(rows, "dsh-tui", IDLE).surface)).toBe(false);
  });

  it("treats typed slash commands with matching popup as draft and bare / palette as modal", () => {
    for (const [fixture, expected] of [
      ["dsh--v0202-slash-model--w200.txt", "/model"],
      ["dsh--v0202-slash-effort--w80.txt", "/effort"],
      ["dsh--v0202-slash-plan--w80.txt", "/plan"],
    ] as const) {
      const read = readScreen(fixtureRows(fixture), "dsh-tui", IDLE);
      expect(read.frame?.interior.text, fixture).toBe(expected);
      expect(read.surface.modal, fixture).toBe("none");
      expect(read.surface.composer, fixture).toBe("draft");
    }
    const bare = readScreen(fixtureRows("dsh--v0202-slash-palette--w200.txt"), "dsh-tui", IDLE);
    expect(bare.surface.modal).toBe("unreadable");
    expect(isFree(bare.surface)).toBe(false);
  });

  it("marks running turns via esc to interrupt and moon spinner, and recognizes interrupted idle", () => {
    const working = readScreen(fixtureRows("dsh--v0202-working--w200.txt"), "dsh-tui", IDLE);
    expect(working.surface.turn).toBe("running");
    expect(isFree(working.surface)).toBe(false);

    const interrupted = readScreen(fixtureRows("dsh--v0202-interrupted--w200.txt"), "dsh-tui", IDLE);
    expect(interrupted.surface.turn).toBe("idle");
    expect(isFree(interrupted.surface)).toBe(true);
  });

  it("keeps overlays drawn above the chat composer unreadable, never free", () => {
    for (const fixture of [
      "dsh--v0202-model-picker--w200.txt",
      "dsh--v0202-help--w200.txt",
      "dsh--v0202-help-page2--w200.txt",
      "dsh--v0202-rewind-confirm--w80.txt",
    ]) {
      const read = readScreen(fixtureRows(fixture), "dsh-tui", IDLE);
      expect(read.surface.modal, fixture).toBe("unreadable");
      expect(isFree(read.surface), fixture).toBe(false);
    }
  });
});
