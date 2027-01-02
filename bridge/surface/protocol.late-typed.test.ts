import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BOUNDS, LATE_TYPED, provenWhole, stillArriving } from "./protocol.ts";
import { FakePane, rig, useScratchDir } from "./protocol.rig.ts";

// Codex 0.179 on Windows draws a long paste late: the first characters, then the rest a second or more later.
useScratchDir();
const empty = readFileSync(join(import.meta.dir, "../../web/src/fixtures/surface/codex--v0-179-0-empty--w120.txt"), "utf8").trimEnd();
const text = "Write the plan for the next week and list every open point with its owner.";

/** A Codex pane whose box shows `partial` for the first `late` reads after the write, then all it holds. */
function latePane(partial: string, late: number, whole = text) {
  const pane = new FakePane("codex");
  const rows = empty.split("\n").slice(1);
  let reads = 0;
  pane.beforeRead = (p) => {
    if (p.box === "") { p.fixed = [...p.transcript, "", empty].join("\n"); return; }
    const shown = p.box === text ? (++reads <= late ? partial : whole) : p.box;
    p.fixed = ["", rows[0], `› ${shown}`, rows[2], rows[3]].join("\n");
  };
  return { ...rig({ pane, harness: "codex", version: "0.179.0" }), reads: () => reads };
}

test("a text drawn after S1's own reads is still sent", async () => {
  const { pane, send } = latePane("Wr", BOUNDS.s1.reads + 2);
  expect((await send(text)).receipt?.outcome).toBe("sent");
  expect(pane.keysSeen).toEqual(["Backspace", "Tab"]);
});

test("a text that is never drawn whole gets no Enter", async () => {
  const { pane, send, reads } = latePane("Wr", Infinity);
  expect((await send(text)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
  expect(pane.keysSeen).toEqual(["Backspace"]);
  expect(reads()).toBeLessThanOrEqual(BOUNDS.s1.reads + LATE_TYPED.reads);
});

test("a box with other words is not waited for", async () => {
  const { pane, send, reads } = latePane("Write something else", Infinity);
  expect((await send(text)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
  expect(pane.keysSeen).toEqual(["Backspace"]);
  expect(reads()).toBeLessThanOrEqual(BOUNDS.s1.reads);
});

for (const start of ["Wr", ""]) {
  for (const [name, other] of [["a typed draft", "Wait for my own words."], ["a folded paste of another length", `[Pasted Content ${text.length + 1} chars]`]] as const) {
    test(`${name} that took the place of "${start}" during the wait is not sent`, async () => {
      const pane = new FakePane("codex");
      const rows = empty.split("\n").slice(1);
      let reads = 0;
      pane.beforeRead = (p) => {
        if (p.box === "") { p.fixed = [...p.transcript, "", empty].join("\n"); return; }
        const shown = p.box !== text ? p.box : ++reads <= BOUNDS.s1.reads + 1 ? start : other;
        p.fixed = ["", rows[0], `› ${shown}`, rows[2], rows[3]].join("\n");
      };
      const { send } = rig({ pane, harness: "codex", version: "0.179.0" });
      expect((await send(text)).receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "mismatch" });
      expect(pane.keysSeen).toEqual(["Backspace"]);
      expect(reads).toBeGreaterThan(BOUNDS.s1.reads);
    });
  }
}

test("a long text that Codex folds late, with its exact count, is sent", async () => {
  const { pane, send } = latePane("Wr", BOUNDS.s1.reads + 2, `[Pasted Content ${text.length} chars]`);
  expect((await send(text)).receipt?.outcome).toBe("sent");
  expect(pane.keysSeen).toEqual(["Backspace", "Tab"]);
});

test("provenWhole: a fold counts only with the exact number of characters", () => {
  const fold = /\[Pasted Content (?<chars>\d+) chars\]/uy;
  expect(provenWhole("[Pasted Content 5 chars]", "", ["abcde"], fold)).toBe(true);
  expect(provenWhole("[Pasted Content 6 chars]", "", ["abcde"], fold)).toBe(false);
  expect(provenWhole("x [Pasted Content 5 chars]", "", ["abcde"], fold)).toBe(false);
  expect(provenWhole("[Pasted text #1]", "", ["abcde"], /\[Pasted text #\d+\]/uy)).toBe(false);
});

test("only Codex, which draws late, is waited for", () => {
  const files = readdirSync(join(import.meta.dir, "../../web/src/lib/surface/profiles")).filter((name) => name.endsWith(".json"));
  const late = files.filter((name) => readFileSync(join(import.meta.dir, "../../web/src/lib/surface/profiles", name), "utf8").includes("\"drawnLate\": true"));
  expect(late).toEqual(["codex.json"]);
});

test("stillArriving: a beginning counts, the whole and other text do not", () => {
  expect(stillArriving("길이", "", ["길이 시험입니다."])).toBe(true);
  expect(stillArriving("길이 시험입니다.", "", ["길이 시험입니다."])).toBe(false);
  expect(stillArriving("길다", "", ["길이 시험입니다."])).toBe(false);
});
