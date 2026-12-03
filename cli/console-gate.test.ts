import { describe, expect, test } from "bun:test";

import { CONSOLE_REFUSAL, consoleGate, type ConsoleGateFacts, refusedBeforePane } from "./console-gate.ts";

// The launch gate of `collie console` (M116 spec 03), case by case. It opens only when every condition
// holds; each refusing case has its own sentence, and the run exits 4 with it (cli/console.test.ts holds
// the exit code and the stream).

const OPEN: ConsoleGateFacts = { stdinIsTty: true, stdoutIsTty: true, stderrIsTty: true, ci: false, plain: false, term: "xterm-256color", pane: "unknown" };

describe("the console's gate", () => {
  test("it opens when every condition holds: three terminals, no CI, no --plain, a drawing TERM, no agent pane", () => {
    expect(consoleGate(OPEN)).toEqual({ open: true });
  });

  test("it opens in a pane the bridge proves a shell, and in one it cannot place (the loose rule of pair)", () => {
    expect(consoleGate({ ...OPEN, pane: "shell" })).toEqual({ open: true });
    expect(consoleGate({ ...OPEN, pane: "unknown" })).toEqual({ open: true });
  });

  test("it opens with TERM unset: only `dumb` refuses", () => {
    expect(consoleGate({ ...OPEN, term: undefined })).toEqual({ open: true });
    expect(consoleGate({ ...OPEN, term: "screen" })).toEqual({ open: true });
  });

  for (const stream of ["stdinIsTty", "stdoutIsTty", "stderrIsTty"] as const) {
    test(`it refuses when ${stream.replace("IsTty", "")} is not a terminal`, () => {
      expect(consoleGate({ ...OPEN, [stream]: false })).toEqual({ open: false, reason: "no-terminal", sentence: CONSOLE_REFUSAL["no-terminal"] });
    });
  }

  test("it refuses with --plain", () => {
    expect(consoleGate({ ...OPEN, plain: true })).toEqual({ open: false, reason: "plain", sentence: CONSOLE_REFUSAL.plain });
  });

  test("it refuses in CI", () => {
    expect(consoleGate({ ...OPEN, ci: true })).toEqual({ open: false, reason: "ci", sentence: CONSOLE_REFUSAL.ci });
  });

  test("it refuses on TERM=dumb, however it is spelled", () => {
    for (const term of ["dumb", "DUMB", " dumb "]) {
      expect(consoleGate({ ...OPEN, term })).toEqual({ open: false, reason: "dumb-terminal", sentence: CONSOLE_REFUSAL["dumb-terminal"] });
    }
  });

  test("it refuses in a pane the bridge says an agent works in", () => {
    expect(consoleGate({ ...OPEN, pane: "agent" })).toEqual({ open: false, reason: "agent-pane", sentence: CONSOLE_REFUSAL["agent-pane"] });
  });

  test("with several reasons the missing terminal wins, then --plain, CI, TERM and the pane", () => {
    const all: ConsoleGateFacts = { stdinIsTty: false, stdoutIsTty: false, stderrIsTty: false, ci: true, plain: true, term: "dumb", pane: "agent" };
    expect(consoleGate(all)).toMatchObject({ reason: "no-terminal" });
    expect(consoleGate({ ...all, stdinIsTty: true, stdoutIsTty: true, stderrIsTty: true })).toMatchObject({ reason: "plain" });
    expect(consoleGate({ ...OPEN, ci: true, term: "dumb", pane: "agent" })).toMatchObject({ reason: "ci" });
    expect(consoleGate({ ...OPEN, term: "dumb", pane: "agent" })).toMatchObject({ reason: "dumb-terminal" });
  });

  test("the pane is the last question: the other facts alone already decide a refusal", () => {
    const { pane: _pane, ...rest } = OPEN;
    expect(refusedBeforePane(rest)).toBe(false);
    expect(refusedBeforePane({ ...rest, stdoutIsTty: false })).toBe(true);
    expect(refusedBeforePane({ ...rest, ci: true })).toBe(true);
  });

  test("each sentence is one sentence that names the console, and the no-terminal one names what to type instead", () => {
    for (const sentence of Object.values(CONSOLE_REFUSAL)) {
      expect(sentence.startsWith("error: collie console ")).toBe(true);
      expect(sentence.endsWith(".")).toBe(true);
      expect(sentence.slice(0, -1)).not.toContain(". ");
    }
    for (const verb of ["collie status", "collie doctor", "collie help"]) expect(CONSOLE_REFUSAL["no-terminal"]).toContain(verb);
  });
});
