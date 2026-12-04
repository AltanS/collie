import { describe, expect, test } from "bun:test";

import { BRIDGE_PUSH_BURST, PROGRAM_PUSH_BURST, PROGRAM_PUSH_REFILL_MS, PROGRAM_TITLE_MARK, ProgramNotifier, programBody, programTag, programTitle } from "./pane-notify.ts";
import { PUSH_TITLE_MAX } from "./mux/durable/clean.ts";
import type { PushMessage } from "./push.ts";

// A program's notification as a push (ADR 0206): the switch, the words, the slot, the rate cap and the mute.

function rig(over: { enabled?: boolean; muted?: boolean; names?: Record<string, string>; agents?: readonly string[] } = {}) {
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
    isAgentPane: (paneId) => (over.agents ?? []).includes(paneId),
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
      { title: "Program in build", body: "Build: finished in 3 s", tag: "collie:herd:p:program", topic: expect.any(String), paneId: "p", renotify: true, badge: 0 },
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
    expect(sent[0]!.title).toBe("Program in build");
    expect(sent[0]!.title).not.toContain("Permission");
    expect(sent[0]!.body).toContain("Permission needed in build");
  });

  test("the mark comes first and a long name is cut to fit, so a phone that cuts the title's end keeps the mark", () => {
    const title = programTitle("n".repeat(500));
    expect(title.startsWith(PROGRAM_TITLE_MARK)).toBe(true);
    expect(PROGRAM_TITLE_MARK).toBe("Program in ");
    expect([...title].length).toBeLessThanOrEqual(PUSH_TITLE_MAX);
    expect(programTitle("")).toBe(`${PROGRAM_TITLE_MARK}shell`);
  });
});

describe("after the counsel round", () => {
  /** Every push time, and the most of them any window of one refill period holds. */
  const busiestWindow = (times: readonly number[]): number =>
    Math.max(0, ...times.map((start) => times.filter((t) => t >= start && t < start + PROGRAM_PUSH_REFILL_MS).length));

  test("a full bucket spent late in its minute does not refill at once: no 6th push 61 s after the start", () => {
    const names = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`p${String(i)}`, `pane ${String(i)}`]));
    const { notifier, sent, clock } = rig({ names });
    clock.t += 59_000;
    for (let i = 0; i < 5; i += 1) notifier.notify(`p${String(i)}`, "", "x");
    expect(sent).toHaveLength(BRIDGE_PUSH_BURST);
    clock.t += 2_000;
    expect(notifier.notify("p5", "", "sixth")).toBe(false);
    clock.t += PROGRAM_PUSH_REFILL_MS - 2_000;
    expect(notifier.notify("p5", "", "a minute after the burst")).toBe(true);
  });

  test("never more than the burst and one in any window (in fact never more than the burst): per pane, and for the whole bridge", () => {
    const names = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${String(i)}`, `pane ${String(i)}`]));
    const { notifier, clock } = rig({ names });
    const perPane = new Map<string, number[]>();
    const all: number[] = [];
    // Bursts of 1 to 8 notifications after gaps of 1, 2, 58, 59 or 61 seconds, the gaps around a refill period
    // where a stale bucket time would show, from a fixed pseudo-random sequence.
    let seed = 7;
    const nextInt = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    for (let round = 0; round < 600; round += 1) {
      clock.t += 1000 * [1, 2, 58, 59, 61][nextInt(5)]!;
      const burst = 1 + nextInt(8);
      for (let i = 0; i < burst; i += 1) {
        const paneId = `p${String(nextInt(12))}`;
        if (!notifier.notify(paneId, "", "x")) continue;
        all.push(clock.t);
        perPane.set(paneId, [...(perPane.get(paneId) ?? []), clock.t]);
      }
    }
    // The brief's bound is the burst and one; a half-open window of one refill period holds at most the burst
    // itself, the stricter claim, and the one a stale bucket time breaks (it lets one more through).
    expect(busiestWindow(all)).toBeLessThanOrEqual(BRIDGE_PUSH_BURST);
    for (const times of perPane.values()) expect(busiestWindow(times)).toBeLessThanOrEqual(PROGRAM_PUSH_BURST);
  });

  test("the title and the body lose every direction control and zero-width character", () => {
    const hidden = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x061c].map((cp) => String.fromCodePoint(cp));
    const { notifier, sent } = rig({ names: { p: `bu${hidden.join("")}ild` } });
    notifier.notify("p", `Ti${hidden.join("")}tle`, `bo${hidden.join("")}dy`);
    expect(sent).toHaveLength(1);
    for (const char of hidden) {
      expect(sent[0]!.title).not.toContain(char);
      expect(sent[0]!.body).not.toContain(char);
    }
    expect(sent[0]!.title).toBe("Program in build");
    expect(sent[0]!.body).toBe("Title: body");
  });

  test("no program push from a pane that holds an agent Collie tracks; a shell pane still pushes", () => {
    const { notifier, sent } = rig({ agents: ["p"] });
    expect(notifier.notify("p", "", "the agent asks the terminal too")).toBe(false);
    expect(notifier.notify("q", "", "a shell")).toBe(true);
    expect(sent.map((m) => m.body)).toEqual(["a shell"]);
  });

  test("a send that rejects or throws is swallowed: no throw, no unhandled rejection", async () => {
    const base = { mute: { isMuted: () => false }, herdTag: "collie:herd", enabled: () => true, nameOf: () => "build", isAgentPane: () => false, now: () => 0 };
    const rejecting = new ProgramNotifier({ ...base, push: { send: () => Promise.reject(new Error("transport")) } });
    const throwing = new ProgramNotifier({
      ...base,
      push: {
        send: () => {
          throw new Error("transport");
        },
      },
    });
    expect(rejecting.notify("p", "", "x")).toBe(true);
    expect(() => throwing.notify("p", "", "x")).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });
});
