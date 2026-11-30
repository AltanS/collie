import { describe, expect, it } from "vitest";

import { fixtureRows, readScreen } from "../../test/surface-corpus";
import { readerBlocks, liftDialog } from "./lift";
import { requireProfile } from "./profile";
import { askOf, isFree, modalWord } from "./surface";

// Codex's `/model` and `/permissions` pickers (harness/codex/picker.ts) through the Surface: the fold
// reads an ask the phone can answer, where it used to read the unread-dialog card (screen hash
// 500ed9d6 in the install pings).

describe("the Codex settings pickers lift as an ask (codex/picker.ts)", () => {
  const CODEX = requireProfile("codex").idle;

  it.each([
    ["codex--v0162-picker-model.txt", ["GPT-6.1-Sol", "GPT-6-Astra", "GPT-6-Sol", "GPT-6-Luna (current)", "GPT-5.6-Sol", "GPT-5.6-Terra", "GPT-5.6-Luna", "GPT-5.5", "Back"]],
    ["codex--v0162-picker-model-moved.txt", ["GPT-6.1-Sol", "GPT-6-Astra", "GPT-6-Sol", "GPT-6-Luna (current)", "GPT-5.6-Sol", "GPT-5.6-Terra", "GPT-5.6-Luna", "GPT-5.5", "Back"]],
    ["codex--v0172-picker-effort.txt", ["Low", "Medium (default) (current)", "High", "Extra high", "More reasoning…", "Back"]],
    ["codex--v0172-picker-effort-moved.txt", ["Low", "Medium (default) (current)", "High", "Extra high", "More reasoning…", "Back"]],
    ["codex--v0162-picker-permissions.txt", ["Ask for approval", "Approve for me", "Full Access", "Read Only", "Back"]],
    ["codex--v0162-picker-permissions-moved.txt", ["Ask for approval", "Approve for me", "Full Access", "Read Only", "Back"]],
  ] as const)("%s: one option per row plus Back, with an edge, never free", (name, labels) => {
    const read = readScreen(fixtureRows(name), "codex", CODEX);
    expect(modalWord(read.surface.modal)).toBe("ask");
    const ask = askOf(read.surface.modal)!;
    expect(ask.kind).toBe("question");
    expect(ask.channel).toBe("keys");
    expect(ask.edge).toBeUndefined();
    expect(ask.options.map((o) => o.label)).toEqual(labels);
    expect(isFree(read.surface)).toBe(false);
  });

  it("binds the ask to the picker's own rows, title through footer", () => {
    const dialog = liftDialog(readerBlocks(fixtureRows("codex--v0162-picker-permissions.txt"), "codex"))!;
    expect(dialog.blockKind).toBe("prompt-select");
    const region = dialog.region!.split("\n");
    expect(region[0]!.trim()).toBe("Update Model Permissions");
    expect(region.at(-1)!.trim()).toBe("enter select · esc back");
  });

  it("the same screen hashes the same, and the moved pointer keeps the ask's labels", () => {
    const a = askOf(readScreen(fixtureRows("codex--v0162-picker-model.txt"), "codex", CODEX).surface.modal)!;
    const again = askOf(readScreen(fixtureRows("codex--v0162-picker-model.txt"), "codex", CODEX).surface.modal)!;
    const moved = askOf(readScreen(fixtureRows("codex--v0162-picker-model-moved.txt"), "codex", CODEX).surface.modal)!;
    expect(again.hash).toBe(a.hash);
    expect(moved.options).toEqual(a.options);
    expect(moved.hash).not.toBe(a.hash);
  });

  it("the command center beside them still reads unreadable, not an ask", () => {
    const read = readScreen(fixtureRows("codex--v0167-command-center--w120.txt"), "codex", CODEX);
    expect(askOf(read.surface.modal)).toBeNull();
    expect(isFree(read.surface)).toBe(false);
  });
});
