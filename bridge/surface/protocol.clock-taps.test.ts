// A clock between the two taps of the manual Send (ADR 0199, PR 760 part 1). A frameless screen with a
// status row that shows a clock (Hermes's Ink layout: `─ ready │ model │ 20m 42s │ ...`) changed its
// rows hash every second, so the person's confirm was refused `stale_surface` nearly every time. The
// bridge now remembers, for each rows hash it handed out, the same rows with each clock run outside the
// box as one fixed mark, and a confirm whose rows differ only there goes ahead. A bare number, a word
// or a draft that changed still moves the screen, and the token on the wire is unchanged.

import { describe, expect, test } from "bun:test";
import { clockMarked } from "./protocol.ts";
import { FakePane, FRAMELESS, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

/** Hermes's Ink layout as the PR's lab read it: a status row with a clock, then the prompt, no rules. */
function ink(clock: string): string {
  const rows = Array.from({ length: 20 }, (_, i) => (i === 3 ? " Hello, how can I help?" : ""));
  return [...rows, `─ ready │ model-x │ ${clock} │ ✓ 21m 51s │ ctx 12%`, " ❯ "].join("\n");
}

describe("clockMarked", () => {
  test("a clock run reads as one mark, and the blanks around it go with it", () => {
    expect(clockMarked("up 9s  │")).toBe(clockMarked("up 10s │"));
    expect(clockMarked("│ 20m 42s │")).toBe(clockMarked("│ 20m 43s │"));
    expect(clockMarked("at 12:03:04")).toBe(clockMarked("at 12:03:05"));
    expect(clockMarked("took 250ms")).toBe(clockMarked("took 1.5s"));
  });

  test("a bare number, a version and a word stay as they are", () => {
    expect(clockMarked("Delete 3 files?")).not.toBe(clockMarked("Delete 312 files?"));
    expect(clockMarked("ctx 12%")).not.toBe(clockMarked("ctx 13%"));
    expect(clockMarked("v2.1.305")).toBe("v2.1.305");
    expect(clockMarked("gpt5m")).toBe("gpt5m");
    expect(clockMarked("5min")).toBe("5min");
    expect(clockMarked("ready 9s")).not.toBe(clockMarked("busy 9s"));
  });
});

describe("the manual Send's two taps", () => {
  test("a clock under the box that ticked between the taps: the commit goes ahead on the rows the person saw", async () => {
    const { pane, send } = rig({ mode: "generic" });
    pane.footer = "elapsed 9s";
    const first = await send("hello from the phone");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed" });
    expect(first.rowsHash).toMatch(/^[0-9a-f]{14}$/u);
    pane.footer = "elapsed 10s";
    const answer = await send("hello from the phone", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
  });

  test("a clock that ticked between S0's own two reads holds the screen still: no `not_free`", async () => {
    let tick = 9;
    let ticking = true;
    const pane = new FakePane("generic");
    const render = pane.render.bind(pane);
    pane.render = () => {
      if (ticking) pane.footer = `elapsed ${String(tick++)}s`;
      return render();
    };
    const { send } = rig({ pane, harness: FRAMELESS });
    const first = await send("hello from the phone");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed" });
    ticking = false;
    const answer = await send("hello from the phone", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
  });

  test("a frameless bottom window that changed in a word between S0's two reads still moved", async () => {
    let read = 0;
    const pane = new FakePane("generic");
    const render = pane.render.bind(pane);
    pane.render = () => {
      pane.footer = read++ % 2 === 0 ? "ready 9s" : "busy 9s";
      return render();
    };
    const { send } = rig({ pane, harness: FRAMELESS });
    const first = await send("hello from the phone");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "not_free" });
  });

  test("a number that is no clock moved: the commit is refused stale_surface, nothing typed", async () => {
    const { pane, send } = rig({ mode: "generic" });
    pane.footer = "Delete 3 files?";
    const first = await send("yes");
    pane.footer = "Delete 312 files?";
    const answer = await send("yes", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: [] });
    expect(pane.calls).toEqual([]);
  });

  test("a clock and a word moved together: refused stale_surface", async () => {
    const { pane, send } = rig({ mode: "generic" });
    pane.footer = "ready 9s";
    const first = await send("hello");
    pane.footer = "busy 10s";
    const answer = await send("hello", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: [] });
  });

  test("a hash this bridge never handed out (a restart) is checked exactly", async () => {
    const pane = new FakePane("generic");
    pane.footer = "elapsed 9s";
    const before = rig({ pane });
    const first = await before.send("hello");
    pane.footer = "elapsed 10s";
    const after = rig({ pane });
    const answer = await after.send("hello", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: [] });
  });

  test("Hermes's Ink layout with no frame: a clock tick between the taps no longer stales the confirm", async () => {
    let clock = "20m 42s";
    const pane = new FakePane();
    pane.render = () => ink(clock);
    const r = rig({ pane, harness: "hermes", version: null });
    const first = await r.send("hello there");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed" });
    clock = "20m 45s";
    const second = await r.send("hello there", { rowsHash: first.rowsHash! });
    expect(second.receipt?.reason).not.toBe("stale_surface");
  });
});

describe("Submit and Discard with no frame", () => {
  test("the draft stands in the rows a clock mark could hide: the exact hash alone confirms", async () => {
    const { pane, protocol, send } = rig({ mode: "generic" });
    pane.box = "deploy in 10m";
    pane.footer = "elapsed 9s";
    const where = { session: "main", paneId: "%1", harness: FRAMELESS };
    const seen = await protocol.handle({ id: "clock-prepare-1", text: "", mode: "prepare" }, where);
    pane.box = "deploy in 90m";
    const changed = await send("deploy in 10m", { mode: "submit", rowsHash: seen.rowsHash! });
    expect(changed.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: [] });
    pane.box = "deploy in 10m";
    pane.footer = "elapsed 10s";
    const ticked = await send("deploy in 10m", { mode: "submit", rowsHash: seen.rowsHash! });
    expect(ticked.receipt).toMatchObject({ outcome: "refused", reason: "stale_surface", keys: [] });
    expect(pane.keysSeen).toEqual([]);
  });
});
