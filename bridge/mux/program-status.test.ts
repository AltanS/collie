import { describe, expect, test } from "bun:test";

import { cleanProgramStatus, PROGRAM_MSG_MAX, PROGRAM_RAW_TEXT_MAX } from "./program-status.ts";
import { TITLE_MAX } from "../session-title.ts";

// The status record (program-status.ts): one cleaned shape of a program's own OSC 7501 report.

describe("cleanProgramStatus", () => {
  test("a full report is kept", () => {
    expect(
      cleanProgramStatus({ state: "working", app: "claude-code", msg: "reading files", title: "a task", progress: 40 }),
    ).toEqual({ state: "working", app: "claude-code", msg: "reading files", title: "a task", progress: 40 });
    expect(cleanProgramStatus({ state: "error", app: "pi", msg: "API Error: overloaded" })).toEqual({
      state: "error",
      app: "pi",
      msg: "API Error: overloaded",
    });
  });

  test("an unknown state gives no record", () => {
    expect(cleanProgramStatus({ state: "clear", app: "pi" })).toBeUndefined();
    expect(cleanProgramStatus({ state: "Error" })).toBeUndefined();
    expect(cleanProgramStatus({ state: "", app: "pi" })).toBeUndefined();
  });

  test("kind rides only with blocked, and only as one of the three words", () => {
    expect(cleanProgramStatus({ state: "blocked", kind: "question" })).toEqual({ state: "blocked", kind: "question" });
    expect(cleanProgramStatus({ state: "blocked", kind: "auth" })).toEqual({ state: "blocked", kind: "auth" });
    expect(cleanProgramStatus({ state: "blocked", kind: "dialog" })).toEqual({ state: "blocked" });
    expect(cleanProgramStatus({ state: "error", kind: "permission" })).toEqual({ state: "error" });
  });

  test("msg loses control, format and bidi characters and is cut at 200 graphemes", () => {
    expect(cleanProgramStatus({ state: "error", msg: "a\u0007b\nc‮d⁦e​f" })?.msg).toBe("a b cdef");
    const long = cleanProgramStatus({ state: "error", msg: "x".repeat(500) })?.msg;
    expect(long?.length).toBe(PROGRAM_MSG_MAX);
    expect(cleanProgramStatus({ state: "error", msg: " \u0000 " })).toEqual({ state: "error" });
    // A raw text past the bound is not read at all.
    expect(cleanProgramStatus({ state: "error", msg: "y".repeat(PROGRAM_RAW_TEXT_MAX + 1) })).toEqual({ state: "error" });
  });

  test("title is cleaned the same way and cut at 80", () => {
    expect(cleanProgramStatus({ state: "working", title: "  two\tparts  " })?.title).toBe("two parts");
    expect(cleanProgramStatus({ state: "working", title: "t".repeat(300) })?.title?.length).toBe(TITLE_MAX);
  });

  test("progress is a whole number 0 to 100 in steps of 10", () => {
    const of = (progress: number) => cleanProgramStatus({ state: "working", progress })?.progress;
    expect(of(42)).toBe(40);
    expect(of(45)).toBe(50);
    expect(of(3)).toBe(0);
    expect(of(100)).toBe(100);
    expect(of(255)).toBe(100);
    expect(of(-5)).toBe(0);
    expect(of(Number.NaN)).toBeUndefined();
    expect(of(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  test("an app outside printable ASCII, or too long, is dropped", () => {
    expect(cleanProgramStatus({ state: "idle", app: " codex " })?.app).toBe("codex");
    expect(cleanProgramStatus({ state: "idle", app: "cl‮aude" })).toEqual({ state: "idle" });
    expect(cleanProgramStatus({ state: "idle", app: "two words" })).toEqual({ state: "idle" });
    expect(cleanProgramStatus({ state: "idle", app: "a".repeat(65) })).toEqual({ state: "idle" });
  });

  test("an empty field is left out", () => {
    expect(cleanProgramStatus({ state: "done", kind: "", msg: "", app: "", title: "" })).toEqual({ state: "done" });
  });
});
