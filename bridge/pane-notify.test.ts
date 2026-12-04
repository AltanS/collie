import { describe, expect, test } from "bun:test";

import { BRIDGE_PUSH_BURST, PROGRAM_PUSH_REFILL_MS, PROGRAM_TITLE_MARK, ProgramNotifier, programBody, programTag, programTitle } from "./pane-notify.ts";
import type { PushMessage } from "./push.ts";

// A program's notification as a push (ADR 0206): the switch, the words, the slot, the rate cap and the mute.

function rig(over: { enabled?: boolean; muted?: boolean; names?: Record<string, string> } = {}) {
  const sent: PushMessage[] = [];
  const clock = { t: 1_000_000 };
  const state = { enabled: over.enabled ?? true, muted: over.muted ?? false };
  const names = over.names ?? { p: "build", q: "server" };
  const notifier = new ProgramNotifier({
    push: { send: (msg) => void sent.push(msg) },
    mute: { isMuted: () => state.muted },
    herdTag: "collie:herd",
    enabled: () => state.enabled,
    nameOf: (paneId) => names[paneId],
    now: () => clock.t,
  });
  return { notifier, sent, clock, state };
}

describe("the switch and the gate", () => {
  test("off: nothing is sent", () => {
    const { notifier, sent } = rig({ enabled: false });
    expect(notifier.notify("p", "", "done")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("muted (quiet hours, or peer mode): nothing is sent", () => {
    const { notifier, sent } = rig({ muted: true });
    expect(notifier.notify("p", "", "done")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("a pane that is not in the newest snapshot: nothing is sent", () => {
    const { notifier, sent } = rig();
    expect(notifier.notify("gone", "", "done")).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("the words and the slot", () => {
  test("title is the pane's push name, body the program's title and body; its own slot per pane", () => {
    const { notifier, sent } = rig();
    notifier.notify("p", "Build", "finished in 3 s");
    expect(sent).toEqual([
      { title: "build · program", body: "Build: finished in 3 s", tag: "collie:herd:p:program", topic: expect.any(String), paneId: "p", renotify: true, badge: 0 },
    ]);
    expect(programTag("collie:herd", "p")).not.toBe("collie:herd:p");
  });

  test("escapes and control bytes out, whitespace folded, a secret masked, the line cut", () => {
    expect(programBody("", "a\u001b[31mred\u001b[0m\u0007\nnext\tline")).toBe("ared next line");
    expect(programBody("", "key sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef")).not.toContain("0123456789abcdef0123");
    expect(programBody("", "x".repeat(500)).length).toBeLessThanOrEqual(121);
    expect(programBody("  ", "  ")).toBe("");
  });

  test("a body of only escapes sends nothing", () => {
    const { notifier, sent } = rig();
    expect(notifier.notify("p", "", "\u001b[0m")).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("the rate cap", () => {
  test("three at once per pane, then one per minute; another pane has its own bucket", () => {
    const { notifier, sent, clock } = rig();
    for (let i = 0; i < 10; i += 1) notifier.notify("p", "", `n${String(i)}`);
    expect(sent.map((m) => m.body)).toEqual(["n0", "n1", "n2"]);
    notifier.notify("q", "", "other");
    expect(sent).toHaveLength(4);
    clock.t += PROGRAM_PUSH_REFILL_MS - 1;
    notifier.notify("p", "", "early");
    expect(sent).toHaveLength(4);
    clock.t += 1;
    notifier.notify("p", "", "one more");
    notifier.notify("p", "", "too soon");
    expect(sent.map((m) => m.body).slice(4)).toEqual(["one more"]);
    clock.t += 10 * PROGRAM_PUSH_REFILL_MS;
    for (let i = 0; i < 5; i += 1) notifier.notify("p", "", "again");
    expect(sent).toHaveLength(8);
  });

  test("a pane that goes and comes back under the same id within the window gets no fresh burst", () => {
    const { notifier, sent, clock } = rig();
    for (let i = 0; i < 3; i += 1) notifier.notify("p", "", "x");
    notifier.forget("p");
    notifier.notify("p", "", "fresh");
    expect(sent).toHaveLength(3);
    clock.t += PROGRAM_PUSH_REFILL_MS;
    notifier.notify("p", "", "refilled");
    expect(sent).toHaveLength(4);
  });

  test("the whole bridge: five at once over every pane, then one a minute, however many new panes come", () => {
    const names = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${String(i)}`, `pane ${String(i)}`]));
    const { notifier, sent, clock } = rig({ names });
    for (let i = 0; i < 20; i += 1) notifier.notify(`p${String(i)}`, "", "x");
    expect(sent).toHaveLength(BRIDGE_PUSH_BURST);
    clock.t += PROGRAM_PUSH_REFILL_MS;
    for (let i = 0; i < 20; i += 1) notifier.notify(`p${String(i)}`, "", "y");
    expect(sent).toHaveLength(BRIDGE_PUSH_BURST + 1);
  });
});

describe("the title mark", () => {
  test("a body dressed as a permission request still carries the program mark in the title, and its words stay in the body", () => {
    const { notifier, sent } = rig();
    notifier.notify("p", "Permission needed in build", "Claude needs you to approve: rm -rf ~");
    expect(sent[0]!.title).toBe("build · program");
    expect(sent[0]!.title).not.toContain("Permission");
    expect(sent[0]!.body).toContain("Permission needed in build");
  });

  test("a long name is cut before the mark, so the mark always shows", () => {
    const title = programTitle("n".repeat(500));
    expect(title.endsWith(PROGRAM_TITLE_MARK)).toBe(true);
    expect(programTitle("")).toBe(`shell${PROGRAM_TITLE_MARK}`);
  });
});
