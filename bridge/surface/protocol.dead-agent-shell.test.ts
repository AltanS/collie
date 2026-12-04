// A pane whose agent died is a shell again (2026-12-04). An agent that died hard leaves its input box, the
// box's lower rule and its footer on screen, and the shell's prompt comes back ON the box's prompt row, so
// no prompt stands under the box and the blind road (no profile) reads it as a live agent's (`blindRoadSign`
// frame or footer) and refused the shell line the person sent. Where the send is the person's own from the
// paired device (`fromPhone`) and the multiplexer's LIVE foreground read names the pane's shell itself, the
// send goes on as a shell send: the text, the pause, a second fresh read, Enter. Every other caller, every
// other foreground answer, a read that may trail, a cue or a menu sign on the rows: refused exactly as
// before. A second read that is no shell presses no Enter. The person's override never reads the proof: it
// takes the override road (the text, no key) in every case.

import { describe, expect, test } from "bun:test";
import { parseAnsi } from "../../web/src/lib/ansi.ts";
import { splitLines } from "../../web/src/lib/blocks.ts";
import { surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { findInputFrame } from "../../web/src/lib/surface/frame.ts";
import { loadProfiles } from "../../web/src/lib/surface/profile.ts";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import type { ForegroundProcess } from "../journal/types.ts";
import { createPaneForeground, sharedForegroundRead, type ForegroundOutcome, type PaneForeground } from "../pane-binary.ts";
import { runAsDoor } from "../door/mark.ts";
import { blindRoadSign, BLIND_SETTLE_MS, leftByDeadAgent } from "./protocol.ts";
import { NO_PROFILE, pane, rig, ScreenPane, useScratchDir, type RigOptions } from "./protocol.override-reach.rig.ts";

useScratchDir();

const PROMPT = "user@host:~/project$ ";
const LINE = "echo collie-dead-frame-ok";

const read = (text: string) => {
  const rows = splitLines(parseAnsi(text));
  return { rows, surface: surfaceOfScreen({ seq: 0, source: "screen", at: 0, revision: 1, rows, ask: null }, null).surface };
};

/** An idle Claude Code screen with `row` written over its box's prompt row; the lower rule and the footer stay. */
function deadFrame(row: string): string {
  const text = pane("claude--v2301-idle.txt").replace(/\r/gu, "");
  const frame = findInputFrame(read(text).rows, loadProfiles().get("claude")!.idle);
  if (frame === null) throw new Error("the fixture's box is not found");
  const lines = text.split("\n");
  lines[frame.interior.prompt] = row;
  return lines.join("\n");
}

const DEAD = deadFrame(PROMPT);
/** A footer a profile names as the last rows, the prompt above it: the `footer` sign. */
const DEAD_FOOTER = [PROMPT, "  ● main", "  ◯ general-purpose  Loading"].join("\n");

/** A foreground read over a list of processes, through the bridge's own chain (shared, bounded, classed). */
function processes(list: readonly ForegroundProcess[]): (paneId: string) => Promise<PaneForeground> {
  return createPaneForeground(sharedForegroundRead(() => Promise.resolve({ ok: true, value: list })) ?? (() => Promise.resolve({ ok: false })));
}
const failedRead = createPaneForeground(sharedForegroundRead(() => Promise.resolve<ForegroundOutcome>({ ok: false }))!);
const lateRead = createPaneForeground(sharedForegroundRead(() => new Promise<ForegroundOutcome>(() => undefined), { bound: 20 })!);
const thrownRead = createPaneForeground(sharedForegroundRead(() => Promise.reject(new Error("gone")))!);

/** An answer as the person and a report see it, as JSON: the ids and the salted text hash masked, everything else as it is. */
function seen(answer: SendAnswer, screen: ScreenPane) {
  return { answer: JSON.stringify(answer).replaceAll(/"(id|requestId|textHash)":"[^"]*"/gu, '"$1":"-"'), writes: screen.writes, keys: screen.keys };
}

async function sendOn(screenText: string, options: RigOptions, over: Parameters<ReturnType<typeof rig>["send"]>[1] = {}): Promise<{ answer: SendAnswer; screen: ScreenPane }> {
  const screen = new ScreenPane(screenText);
  const answer = await rig(screen, { harness: NO_PROFILE, ...options }).send(LINE, over);
  return { answer, screen };
}

async function overrideOn(screenText: string, options: RigOptions): Promise<{ answer: SendAnswer; screen: ScreenPane }> {
  const screen = new ScreenPane(screenText);
  const answer = await rig(screen, { harness: NO_PROFILE, ...options }).override(LINE);
  return { answer, screen };
}

describe("the dead frame: the shapes the blind road reads", () => {
  test("Claude Code's idle box with a shell prompt on its prompt row reads `frame`; the footer case `footer`; both may be a dead agent's", () => {
    const dead = read(DEAD);
    expect(blindRoadSign(dead.rows, dead.surface)).toBe("frame");
    expect(leftByDeadAgent("frame", dead.rows, dead.surface)).toBe(true);
    const footer = read(DEAD_FOOTER);
    expect(blindRoadSign(footer.rows, footer.surface)).toBe("footer");
    expect(leftByDeadAgent("footer", footer.rows, footer.surface)).toBe(true);
  });

  test("a cue sign, or a shell asking by itself on the dead box's prompt row, is no dead agent's", () => {
    const asks = read(deadFrame("Continue? [y/N] "));
    expect(leftByDeadAgent("frame", asks.rows, asks.surface)).toBe(false);
    const dead = read(DEAD);
    expect(leftByDeadAgent("cue", dead.rows, dead.surface)).toBe(false);
  });
});

describe("a live foreground read names the shell: the person's line runs on the first send", () => {
  for (const [what, screenText] of [
    ["a dead box", DEAD],
    ["a dead footer", DEAD_FOOTER],
  ] as const) {
    // `POST /api/send` is the one route that marks a send `fromPhone`: a paired device, or the owner's own
    // client (the local door, an owner token). A client token below the owner never reaches that route.
    for (const [who, over] of [["the person's send from the paired device", { fromPhone: true }]] as const) {
      test(`${what}, ${who}: the text, the pause, Enter; the receipt says sent and foreground shell`, async () => {
        const { answer, screen } = await sendOn(screenText, { foregroundRead: processes([{ argv: ["-bash"], pid: 4242 }]), foregroundLive: true }, over);
        expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], foreground: "shell", saw: { reason: "no-profile" } });
        expect(answer.receipt?.detail).toBeUndefined();
        expect(screen.writes.map((w) => w.text)).toEqual([LINE]);
        expect(screen.keys).toEqual(["Enter"]);
        expect(answer.receipt?.gapsMs.commit).toBeGreaterThanOrEqual(0);
        // No argv, no path and no row in the receipt: the class only.
        expect(JSON.stringify(answer.receipt)).not.toContain("bash");
        expect(JSON.stringify(answer.receipt)).not.toContain("project");
        void BLIND_SETTLE_MS;
      });
    }
  }

  test("the person's override on the same screen keeps the override road: the text, no Enter, no foreground field", async () => {
    const options: RigOptions = { foregroundRead: processes([{ argv: ["zsh"] }]), foregroundLive: true };
    const now = await overrideOn(DEAD, options);
    const then = await overrideOn(DEAD, { ...options, foregroundLive: false });
    expect(now.answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "override", keys: [] });
    expect(now.answer.receipt?.foreground).toBeUndefined();
    expect(now.screen.writes.map((w) => w.text)).toEqual([LINE]);
    expect(now.screen.keys).toEqual([]);
    expect(seen(now.answer, now.screen)).toEqual(seen(then.answer, then.screen));
  });

  test("the receipt list keeps `foreground` when the record is read back from disk", async () => {
    const screen = new ScreenPane(DEAD);
    const r = rig(screen, { harness: NO_PROFILE, foregroundRead: processes([{ argv: ["fish"] }]), foregroundLive: true });
    const answer = await r.send(LINE, { fromPhone: true });
    const stored = r.store.list().find((record) => record.id === answer.receipt?.requestId);
    expect(stored?.receipt?.foreground).toBe("shell");
  });
});

// The shell proof is the person's only (counsel, 2026-12-04): a message written as prose for an agent must
// not run as a shell line in the pane of an agent that crashed. Every send with no `fromPhone` gets the
// refusal it got before the proof existed. "Before" is the same send with the read not live, the code
// path that never asked for the proof; the answer, the writes and the keys must be the same, byte for byte.
describe("every caller but the person's send from the paired device: refused exactly as before the proof", () => {
  const shell: RigOptions = { foregroundRead: processes([{ argv: ["bash"] }]), foregroundLive: true };
  const callers: ReadonlyArray<readonly [string, Parameters<ReturnType<typeof rig>["send"]>[1]]> = [
    // bridge/index.ts walkyHost.send: a marked send, held over a draft, no `fromPhone`.
    ["a WalkyTalky message", { draftHolds: true, holdUntil: 1_000_000 + 600_000, walky: "wt_lab" }],
    // A client token's `message.send` goes through WalkyTalky (bridge/walky/client-send.ts): the same request.
    ["a client token's send (message.send, through WalkyTalky)", { draftHolds: true, holdUntil: 1_000_000 + 600_000, walky: "wt_token" }],
    // A hook's reply and the CLI's send: a plain request, no `fromPhone`.
    ["a hook's send", {}],
    ["the CLI's send", { fromPhone: false }],
  ];
  for (const [what, screenText] of [
    ["a dead box", DEAD],
    ["a dead footer", DEAD_FOOTER],
  ] as const) {
    for (const [who, over] of callers) {
      test(`${what}, ${who}: refused not_free, nothing typed, no foreground field, the same answer as before`, async () => {
        const now = await sendOn(screenText, shell, over);
        const then = await sendOn(screenText, { ...shell, foregroundLive: false }, over);
        expect(now.answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free", keys: [] });
        expect(now.answer.receipt?.detail).toMatch(/^Collie cannot tell which agent runs in this pane/u);
        expect(now.answer.receipt?.foreground).toBeUndefined();
        expect(now.screen.writes).toEqual([]);
        expect(now.screen.keys).toEqual([]);
        expect(seen(now.answer, now.screen)).toEqual(seen(then.answer, then.screen));
      });
    }
  }
});

describe("the second read, fresh, right before Enter", () => {
  /** A foreground read that names the shell on every plain read, and `fresh` on the read that asks to be fresh. */
  function scripted(fresh: () => Promise<PaneForeground>) {
    const asks: boolean[] = [];
    const foregroundRead = (_pane: string, ask?: { readonly fresh?: boolean }): Promise<PaneForeground> => {
      asks.push(ask?.fresh === true);
      return ask?.fresh === true ? fresh() : Promise.resolve("shell");
    };
    const options: RigOptions = { foregroundRead, foregroundLive: true };
    return { options, asks };
  }

  for (const [what, fresh] of [
    ["a program took the pane", () => Promise.resolve<PaneForeground>("program")],
    ["the read is unknown", () => Promise.resolve<PaneForeground>("unknown")],
    ["the read throws", () => Promise.reject(new Error("gone"))],
  ] as const) {
    test(`shell, then ${what}: the text is typed, no Enter, typed_not_submitted(changed)`, async () => {
      const { options, asks } = scripted(fresh);
      const { answer, screen } = await sendOn(DEAD, options, { fromPhone: true });
      expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed", keys: [], foreground: "shell", saw: { reason: "no-profile" } });
      expect(answer.receipt?.detail).toBe("The pane changed while Collie typed: its shell no longer shows in front, so Enter was not pressed. The text is in the pane.");
      expect(answer.offers).toEqual(["keys"]);
      expect(screen.writes.map((w) => w.text)).toEqual([LINE]);
      expect(screen.keys).toEqual([]);
      // Exactly one fresh read, and it is the last one: after the text, before any key.
      expect(asks.filter(Boolean)).toHaveLength(1);
      expect(asks.at(-1)).toBe(true);
    });
  }

  test("shell, then shell: Enter, sent", async () => {
    const { options, asks } = scripted(() => Promise.resolve("shell"));
    const { answer, screen } = await sendOn(DEAD, options, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], foreground: "shell" });
    expect(screen.writes.map((w) => w.text)).toEqual([LINE]);
    expect(screen.keys).toEqual(["Enter"]);
    expect(asks.at(-1)).toBe(true);
  });

  test("through the bridge's shared read: the second read is the multiplexer's, not the first read's kept answer", async () => {
    // The shared read keeps an answer for FOREGROUND_REUSE_MS on the wall clock; the rig's pause moves only its own clock.
    let calls = 0;
    const shared = createPaneForeground(
      sharedForegroundRead(() => {
        calls++;
        return Promise.resolve<ForegroundOutcome>({ ok: true, value: calls === 1 ? [{ argv: ["bash"] }] : [{ argv: ["claude"] }] });
      })!,
    );
    const { answer, screen } = await sendOn(DEAD, { foregroundRead: shared, foregroundLive: true }, { fromPhone: true });
    expect(calls).toBe(2);
    expect(answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "changed", keys: [] });
    expect(screen.writes.map((w) => w.text)).toEqual([LINE]);
    expect(screen.keys).toEqual([]);
  });

  test("a plain shell screen (no dead rows) takes no second read: as before", async () => {
    const { options, asks } = scripted(() => Promise.resolve("program"));
    const { answer, screen } = await sendOn(PROMPT, options, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"] });
    expect(answer.receipt?.foreground).toBeUndefined();
    expect(screen.keys).toEqual(["Enter"]);
    expect(asks.filter(Boolean)).toEqual([]);
  });
});

describe("no proof: refused exactly as before, and the override road unchanged", () => {
  const cases: ReadonlyArray<readonly [string, RigOptions]> = [
    ["no foreground read", {}],
    ["a shell, but the read may trail (a snapshot, not live)", { foregroundRead: processes([{ argv: ["bash"] }]), foregroundLive: false }],
    ["unknown", { foreground: "unknown" }],
    ["an empty list", { foregroundRead: processes([]) }],
    ["a failed read", { foregroundRead: failedRead }],
    ["a late read", { foregroundRead: lateRead }],
    ["a read that throws", { foregroundRead: thrownRead }],
    ["a process with no argv", { foregroundRead: processes([{ argv: [] }]) }],
    ["a program", { foregroundRead: processes([{ argv: ["apt", "upgrade"] }]) }],
    ["a shell running a script", { foregroundRead: processes([{ argv: ["bash", "deploy.sh"] }]) }],
    ["a shell and its child", { foregroundRead: processes([{ argv: ["zsh"] }, { argv: ["less", "README.md"] }]) }],
    ["a harness binary", { foregroundRead: processes([{ argv: ["claude"] }]) }],
    ["a harness as an interpreter's script", { foregroundRead: processes([{ argv: ["node", "/opt/agent/cli.js"] }]) }],
  ];
  for (const [what, options] of cases) {
    // The same deps with the read not live take the code path of before: no proof is asked for at all.
    const before: RigOptions = { ...options, foregroundLive: false };
    const live: RigOptions = { foregroundLive: true, ...options };
    test(`${what}: the first send is refused not_free, byte for byte as before`, async () => {
      const now = await sendOn(DEAD, live, { fromPhone: true });
      const then = await sendOn(DEAD, before, { fromPhone: true });
      expect(now.answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free", keys: [] });
      expect(now.answer.receipt?.detail).toMatch(/^Collie cannot tell which agent runs in this pane/u);
      expect(now.answer.receipt?.foreground).toBeUndefined();
      expect(now.screen.writes).toEqual([]);
      expect(seen(now.answer, now.screen)).toEqual(seen(then.answer, then.screen));
    });
    test(`${what}: the override road as before, the text and no key`, async () => {
      const now = await overrideOn(DEAD, live);
      const then = await overrideOn(DEAD, before);
      expect(now.answer.receipt).toMatchObject({ outcome: "typed_not_submitted", reason: "override", keys: [] });
      expect(now.screen.writes.map((w) => w.text)).toEqual([LINE]);
      expect(now.screen.keys).toEqual([]);
      expect(seen(now.answer, now.screen)).toEqual(seen(then.answer, then.screen));
    });
  }

  test("a live shell, but the shell asks on the dead box's prompt row (`[y/N]`): refused as before", async () => {
    const screenText = deadFrame("Continue? [y/N] ");
    const now = await sendOn(screenText, { foregroundRead: processes([{ argv: ["bash"] }]), foregroundLive: true }, { fromPhone: true });
    const then = await sendOn(screenText, { foregroundRead: processes([{ argv: ["bash"] }]) }, { fromPhone: true });
    expect(now.answer.receipt).toMatchObject({ outcome: "refused", keys: [] });
    expect(now.screen.writes).toEqual([]);
    expect(seen(now.answer, now.screen)).toEqual(seen(then.answer, then.screen));
  });
});

describe("the gates before the blind road stay first", () => {
  const shell: RigOptions = { foregroundRead: processes([{ argv: ["bash"] }]), foregroundLive: true };

  test("a password prompt on the last row: refused before any key, a live shell or not", async () => {
    const { answer, screen } = await sendOn(`${DEAD}\n[sudo] password for user: `, shell, { fromPhone: true });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free", keys: [] });
    expect(answer.receipt?.detail).toMatch(/^A password prompt is waiting/u);
    expect(screen.writes).toEqual([]);
  });

  test("a sign-in code: refused no_secret_field, a live shell or not", async () => {
    const { answer, screen } = await sendOn(DEAD, shell, { fromPhone: true, secret: true });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "no_secret_field", keys: [] });
    expect(screen.writes).toEqual([]);
  });
});

// The local door's send and a client token's `POST /api/send` are the route's own request (`fromPhone`), so on a
// dead agent's pane they reach the blind road. There they do exactly what a send does on a plain shell pane, which
// presses Enter with no foreground read at all: the same writes, the same keys, the same outcome. Only the receipt's
// `foreground` says which way it went. (A client token's `message.send` goes through WalkyTalky, which refuses a pane
// with no agent first: bridge/walky/client-send.test.ts.)
describe("the door's send on a dead agent's pane is a plain shell pane's send, no wider (2026-12-04 review)", () => {
  const CALLER = { label: "lab-client", pid: 4242, uid: 1000, startTime: 7, exe: null, argv0: null };
  const live: RigOptions = { foregroundRead: processes([{ argv: ["bash"] }]), foregroundLive: true };

  test("the dead box with a live shell, and a plain shell screen: the same text, the same Enter, the same outcome", async () => {
    const dead = new ScreenPane(DEAD);
    const plain = new ScreenPane(PROMPT);
    const onDead = await runAsDoor(CALLER, () => rig(dead, { harness: NO_PROFILE, ...live }).send(LINE, { fromPhone: true }));
    const onPlain = await runAsDoor(CALLER, () => rig(plain, { harness: NO_PROFILE, ...live }).send(LINE, { fromPhone: true }));
    expect(onDead.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], foreground: "shell" });
    expect(onPlain.receipt?.foreground).toBeUndefined();
    // Everything but the screen's own hash and `foreground`: the two screens differ, the sends do not.
    const sameSend = (answer: SendAnswer, screen: ScreenPane) => {
      const r = answer.receipt!;
      return { outcome: r.outcome, reason: r.reason, keys: r.keys, gapsMs: r.gapsMs, saw: r.saw, detail: r.detail, offers: answer.offers, writes: screen.writes, typed: screen.keys };
    };
    expect(sameSend(onDead, dead)).toEqual(sameSend(onPlain, plain));
    expect(dead.writes.map((w) => w.text)).toEqual([LINE]);
  });

  test("the dead box with no proof: the door's send is refused as the phone's is", async () => {
    const dead = new ScreenPane(DEAD);
    const answer = await runAsDoor(CALLER, () => rig(dead, { harness: NO_PROFILE, foreground: "unknown", foregroundLive: true }).send(LINE, { fromPhone: true }));
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "not_free", keys: [] });
    expect(dead.writes).toEqual([]);
  });
});
