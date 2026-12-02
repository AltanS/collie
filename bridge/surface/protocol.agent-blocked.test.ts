// The multiplexer's `blocked` refuses a send Collie cannot prove on the screen, before any key (ADR 0199
// point 3, PR 760). Herdr reports an agent `blocked` when it waits on the person (a permission, a
// question). On a screen Collie cannot read, the manual Send's Enter, or a Submit's, may answer that
// question. Such a send is refused `agent_blocked` with the key pad as its one offer, on either tap, and
// never held. A screen Collie reads decides by its own reading. Tests by the PR's author, moved here from
// the old protocol.test.ts and changed to the new reason.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { HoldStore } from "./holds.ts";
import { muxSendStatus, type SendDeps } from "./protocol.ts";
import { FakePane, FRAMELESS, HerdrCodexPane, rig, useScratchDir } from "./protocol.rig.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

useScratchDir();

const BLOCKED = "The multiplexer says the agent is waiting on you. Answer it on the screen, then send again.";

describe("the multiplexer's blocked refuses a send Collie cannot prove on the screen, before any key", () => {
  test("the first tap of the manual Send on a blocked pane is refused agent_blocked with the key pad, no rows hash to confirm, nothing held", async () => {
    const held = mkdtempSync(join(tmpdir(), "collie-blocked-"));
    try {
      const holds = new HoldStore(join(held, "held"));
      const pane = new FakePane("generic");
      const { send } = rig({ pane, harness: FRAMELESS, holds, muxStatus: () => "blocked" });
      const answer = await send("rm the build folder");
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "agent_blocked", keys: [] });
      expect(answer.detail).toBe(BLOCKED);
      expect(answer.offers).toEqual(["keys"]);
      expect(answer.rowsHash).toBeUndefined();
      expect(holds.waitingCount()).toBe(0);
      expect(pane.keysSeen).toEqual([]);
    } finally {
      rmSync(held, { recursive: true, force: true });
    }
  });

  test("a confirm on the rows the person saw is refused once the multiplexer says blocked: no probe, no text, no Enter", async () => {
    let status: "idle" | "blocked" = "idle";
    const pane = new FakePane("generic");
    const { send } = rig({ pane, harness: FRAMELESS, muxStatus: () => status });
    const first = await send("rm the build folder");
    expect(first.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed" });
    status = "blocked";
    const answer = await send("rm the build folder", { rowsHash: first.rowsHash! });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "agent_blocked", keys: [] });
    expect(pane.calls.filter((call) => call.startsWith("type:"))).toEqual([]);
    expect(pane.keysSeen).toEqual([]);
  });

  test("a frameless Submit or Discard after typed_not_submitted is refused on a blocked pane: Enter may answer what the agent waits on", async () => {
    let status: "working" | "blocked" = "working";
    const pane = new HerdrCodexPane();
    const render = pane.render.bind(pane);
    pane.render = () => (pane.box.length > 1 ? render().replace("  GPT-6-Luna medium", "  ❯ hello-world.ts") : render());
    const r = rig({ pane, harness: FRAMELESS, muxStatus: () => status });
    const look = await r.send("hello there");
    const typed = await r.send("hello there", { rowsHash: look.rowsHash! });
    expect(typed.receipt).toMatchObject({ outcome: "typed_not_submitted" });
    status = "blocked";
    pane.keysSeen = [];
    for (const mode of ["submit", "discard"] as const) {
      const answer = await r.send("hello there", { mode, rowsHash: typed.rowsHash! });
      expect(answer.receipt, mode).toMatchObject({ outcome: "refused", reason: "agent_blocked", keys: [] });
      expect(answer.detail, mode).toBe(BLOCKED);
    }
    expect(pane.keysSeen).toEqual([]);
  });

  test("a notice's key over an idle box is a screen Collie reads: blocked leaves its confirm as it was", async () => {
    const { pane, send } = rig({ muxStatus: () => "blocked" });
    pane.over = ["✦ Heads up · With GitHub triggers, anyone who files an issue can put text in front of a session", "  1: Learn more   2: Knew this already   0: Dismiss", ""];
    const answer = await send("1");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed", keys: [] });
    expect(answer.cause).toBe("notice_key");
  });

  test("a free box Collie reads goes ahead whatever the multiplexer says: its own reading decides", async () => {
    const { pane, send } = rig({ muxStatus: () => "blocked" });
    const answer = await send("hello");
    expect(answer.receipt).toMatchObject({ outcome: "sent" });
    expect(pane.keysSeen.at(-1)).toBe("Enter");
  });

  test("a question still refuses: muxSendStatus passes a plain blocked through", () => {
    expect(muxSendStatus({ status: "blocked" })).toBe("blocked");
    expect(muxSendStatus({ status: "working" })).toBe("working");
    expect(muxSendStatus(undefined)).toBeUndefined();
  });

  const reports: readonly (readonly [string, NonNullable<SendDeps["muxStatus"]>])[] = [
    ["idle", () => "idle"],
    // herdr-core's error stop waits on nothing: no report, so the Send is not blocked until a new turn.
    ["an error stop", () => muxSendStatus({ status: "blocked", blockedBy: "error" })],
    ["no report", () => undefined],
    [
      "a throw",
      () => {
        throw new Error("engine gone");
      },
    ],
  ];
  test.each(reports)("%s keeps the manual Send as it was: the first tap is refused unconfirmed with the rows hash", async (_name, muxStatus) => {
    const pane = new FakePane("generic");
    const { send } = rig({ pane, harness: FRAMELESS, muxStatus });
    const answer = await send("rm the build folder");
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "unconfirmed", keys: [] });
    expect(answer.offers).toEqual(["commit", "keys"]);
  });
});
