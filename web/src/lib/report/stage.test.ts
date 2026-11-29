import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/setup";

import { SEND_REASONS } from "../surface/send";
import { onceEntry } from "./once";
import { troubleSignal } from "./signal";
import { noteSend, signalTrouble } from "./store";
import { streakStage, troubleStage, troubleStep, TROUBLE_STAGES } from "./trouble";

// Ping v4 on the phone: a send signal's `stage` (one closed reason code) and a dialog signal's `outline`
// (lib/report/outline.ts) ride the signal only on their own kind and only in their own form.

const OUTLINE = "0a4465f5";
const SCREEN = "1c746181";
const DAY1 = Date.parse("2026-11-07T10:00:00Z");
const BASE = { harness: "claude", version: "2.1.316", mux: "herdr" } as const;

function capture(): unknown[] {
  const posted: unknown[] = [];
  server.use(
    http.get("/api/report/context", () => HttpResponse.json({ collie: "1.31.0", line: "stable", os: "linux", arch: "x64", mux: "herdr", harness: "claude", screenable: false })),
    http.post("/api/telemetry/trouble", async ({ request }) => {
      posted.push(await request.json());
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return posted;
}

afterEach(() => vi.useRealTimers());

describe("the stage list", () => {
  it("is exactly the reasons that count toward the card, in the Send Protocol's order", () => {
    const counted = SEND_REASONS.filter((reason) => troubleStep({ outcome: "refused", reason }) === "count");
    expect(TROUBLE_STAGES).toEqual(counted);
    expect(TROUBLE_STAGES).toContain("submit_failed");
    expect(TROUBLE_STAGES).toContain("no_evidence");
    expect(TROUBLE_STAGES).not.toContain("busy");
    expect(TROUBLE_STAGES).not.toContain("draft_present");
  });

  it("reads a word only when it is on the list", () => {
    expect(troubleStage("mismatch")).toBe("mismatch");
    expect(troubleStage("busy")).toBeNull();
    expect(troubleStage("other")).toBeNull();
    expect(troubleStage("Mismatch")).toBeNull();
    expect(troubleStage(null)).toBeNull();
    expect(troubleStage(undefined)).toBeNull();
  });

  it("is the newest send's reason, or none when it named none", () => {
    expect(streakStage([{ reason: "probe_failed" }, { reason: "mismatch" }, { reason: "submit_failed" }])).toBe("submit_failed");
    expect(streakStage([{ reason: "probe_failed" }, { reason: null }])).toBeNull();
    expect(streakStage([])).toBeNull();
  });
});

describe("troubleSignal with outline and stage", () => {
  it("keeps a stage on a send and an outline (with or without a screen) on a dialog", () => {
    expect(troubleSignal({ kind: "send", ...BASE, stage: "submit_failed" })).toEqual({ kind: "send", ...BASE, stage: "submit_failed" });
    expect(troubleSignal({ kind: "dialog", ...BASE, outline: OUTLINE })).toEqual({ kind: "dialog", ...BASE, outline: OUTLINE });
    expect(troubleSignal({ kind: "dialog", ...BASE, screen: SCREEN, outline: OUTLINE })).toEqual({ kind: "dialog", ...BASE, screen: SCREEN, outline: OUTLINE });
  });

  it("drops a field on the wrong kind, out of form or off the list, and keeps the signal", () => {
    expect(troubleSignal({ kind: "dialog", ...BASE, stage: "submit_failed" })).toEqual({ kind: "dialog", ...BASE });
    expect(troubleSignal({ kind: "send", ...BASE, outline: OUTLINE, screen: SCREEN })).toEqual({ kind: "send", ...BASE });
    expect(troubleSignal({ kind: "dialog", ...BASE, outline: "0A4465F5" })).toEqual({ kind: "dialog", ...BASE });
    expect(troubleSignal({ kind: "dialog", ...BASE, outline: "/home/x" })).toEqual({ kind: "dialog", ...BASE });
    expect(troubleSignal({ kind: "send", ...BASE, stage: "the box was full of my text" })).toEqual({ kind: "send", ...BASE });
    expect(troubleSignal({ kind: "send", ...BASE, stage: "busy" })).toEqual({ kind: "send", ...BASE });
  });
});

describe("the once gate and the post carry outline and stage", () => {
  it("puts a dialog's outline in the entry after its screen, and never a send's", () => {
    expect(onceEntry("dialog", "lead|w1:p1", DAY1, null, OUTLINE)).toBe(`dialog|lead|w1:p1|outline:${OUTLINE}|2026-11-07`);
    expect(onceEntry("dialog", "lead|w1:p1", DAY1, SCREEN, OUTLINE)).toBe(`dialog|lead|w1:p1|${SCREEN}|outline:${OUTLINE}|2026-11-07`);
    expect(onceEntry("send", "lead|w1:p1", DAY1, null, OUTLINE)).toBe("send|lead|w1:p1|2026-11-07");
    expect(onceEntry("dialog", "lead|w1:p1", DAY1, null, "nope")).toBe("dialog|lead|w1:p1|2026-11-07");
  });

  it("counts two dialogs with no screen but different outlines apart, and posts the outline", async () => {
    const posted = capture();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(DAY1);
    await signalTrouble({ kind: "dialog", paneId: "w1:p1", agent: "claude", screen: null, outline: OUTLINE });
    await signalTrouble({ kind: "dialog", paneId: "w1:p1", agent: "claude", screen: null, outline: OUTLINE });
    await signalTrouble({ kind: "dialog", paneId: "w1:p1", agent: "claude", screen: null, outline: "eb410cf9" });
    expect(posted).toEqual([
      { kind: "dialog", harness: "claude", version: null, mux: "herdr", outline: OUTLINE, pane: "w1:p1" },
      { kind: "dialog", harness: "claude", version: null, mux: "herdr", outline: "eb410cf9", pane: "w1:p1" },
    ]);
  });

  it("posts the stage of a streak that offers its card", async () => {
    const posted = capture();
    const T0 = Date.parse("2026-11-07T12:00:00Z");
    for (const [n, reason] of [[1, "probe_failed"], [2, "probe_failed"], [3, "submit_failed"]] as const) {
      noteSend("lead|default|w9:p9", "w9:p9", { requestId: `sg-${String(n).padStart(6, "0")}`, outcome: n === 3 ? "typed_not_submitted" : "refused", reason, at: T0 + n * 1000 });
    }
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ kind: "send", stage: "submit_failed", pane: "w9:p9" });
  });
});
