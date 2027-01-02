import { expect, it } from "vitest";
import { fixtureRows, idleFor, readScreen, rowsOf } from "../../../test/surface-corpus";
import { lineText, type StyledLine } from "../../blocks";
import { isFree } from "../../surface/surface";
import { composerReady, extractInputDraft } from "./chrome";

const idle = idleFor("codex");
const rule = "─".repeat(60);
const placeholder = "› Ask Codex to do anything";
const status = "  GPT-6.2-Sol medium · project · Context 87% left · Main [default]";
const framed = (prompt: string, tail = status) => [rule, prompt, rule, tail].join("\n");
const popup = () => fixtureRows("codex--v0-174-0-at-popup--w60.txt").map((row) => lineText(row).trimEnd());

function expectBlocked(rows: StyledLine[]) {
  const { surface } = readScreen(rows, "codex", idle);
  expect.soft(surface.modal).not.toBe("none");
  expect.soft(isFree(surface)).toBe(false);
  expect.soft(composerReady(rows)).toBe(false);
  expect.soft(extractInputDraft(rows)).toBeNull();
}

it("refuses the recorded narrow mention list with its footer cut short", () => {
  const rows = rowsOf(popup().join("\n").replace("enter/tab insert · esc close · ↑/↓ select · ←/→ filter", "enter/tab insert · esc clo"));
  expectBlocked(rows);
});

it("ignores a popup footer quoted in the legacy transcript", () => {
  const example = rowsOf("• Example popup footer:\n  enter/tab insert · esc close\n\n• That was the example.\n\n");
  const rows = [...example, ...fixtureRows("codex--v0162-idle.txt")];
  const { surface } = readScreen(rows, "codex", idle);
  expect.soft(surface.modal).toBe("none");
  expect.soft(isFree(surface)).toBe(true);
  expect.soft(composerReady(rows)).toBe(true);
});

it("preserves the legacy adapter when a transcript rule touches the prompt", () => {
  const rows = [...fixtureRows("codex--v0162-idle.txt")];
  const prompt = rows.findIndex((row) => lineText(row) === placeholder);
  rows.splice(prompt - 1, 1, ...rowsOf(rule));
  expect.soft(isFree(readScreen(rows, "codex", idle).surface)).toBe(false);
  expect.soft(composerReady(rows)).toBe(true);
});

it("recognises attached mention results even when the footer is missing", () => {
  const rows = rowsOf(["› README.md  ./  File", "  src        ./  Dir", framed(placeholder)].join("\n"));
  expectBlocked(rows);
});

it("leaves the ruled composer free when transcript separates it from a quoted footer", () => {
  const rows = rowsOf(["  enter/tab insert · esc close", "", "• End of example.", "", framed(placeholder)].join("\n"));
  const { surface } = readScreen(rows, "codex", idle);
  expect.soft(surface.modal).toBe("none");
  expect.soft(isFree(surface)).toBe(true);
  expect.soft(composerReady(rows)).toBe(true);
});
