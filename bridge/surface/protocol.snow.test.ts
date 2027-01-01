import { describe, expect, test } from "bun:test";
import type { Profile } from "../../web/src/lib/surface/profile.ts";
import { snowless } from "../../web/src/lib/surface/snow.ts";
import { FakePane, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

/** Still rows between the snow and the box, so the flakes fall above the band that may always change. */
const UNDER = Array.from({ length: 12 }, (_, i) => ` a still row ${"abcdefghijkl"[i]!}`);

/** The version the report names. It is past the rig's verified range, so a command there is probed first, as it was live. */
const VERSION = "2.1.354";

/** The rows a person's sends left in the transcript, in either harness's echo. */
const sentRows = (pane: FakePane): string[] => pane.transcript.filter((row) => /^[>›] \//u.test(row));

/** Redraw the snow on every read. No two reads show the same flakes: a frame that came back would match by luck. */
function snowOver(pane: FakePane, extra: (read: number) => string[] = () => []): FakePane {
  let reads = 0;
  pane.beforeRead = () => {
    const gap = " ".repeat(++reads);
    pane.transcript = [` ▐▛███▛█   Claude Code v2.1.354${gap}⠄ ✻`, `${gap}⠈⢀  *   /snow to turn off`, ...extra(reads), ...UNDER, ...sentRows(pane)];
  };
  return pane;
}

/** The profile with `idle.volatile.above.snow` set, or with it taken off. */
const withSnow = (profile: Profile): Profile => ({ ...profile, idle: { ...profile.idle, volatile: { ...profile.idle.volatile, above: { ...profile.idle.volatile.above, snow: true } } } });
const withoutSnow = (profile: Profile): Profile => {
  const { snow, ...above } = profile.idle.volatile.above;
  void snow;
  return { ...profile, idle: { ...profile.idle, volatile: { ...profile.idle.volatile, above } } };
};

describe("Claude Code's falling snow above the box (2.1.354)", () => {
  test("a command goes on the first tap while the flakes move between reads", async () => {
    const { pane, send } = rig({ version: VERSION, pane: snowOver(new FakePane()) });
    const answer = await send("/model", { mode: "command" });
    expect(answer.receipt?.outcome).toBe("sent");
    expect(pane.transcript.at(-1)).toBe("> /model");
  });

  test("without the profile's word the same snow refuses the command", async () => {
    const { pane, send } = rig({ version: VERSION, pane: snowOver(new FakePane()), edit: withoutSnow });
    const answer = await send("/model", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(sentRows(pane)).toEqual([]);
  });

  test("a row of text that comes with the snow still refuses the command", async () => {
    const { pane, send } = rig({ version: VERSION, pane: snowOver(new FakePane(), (read) => (read > 2 ? [`* Delete ${String(read)} files?`] : [])) });
    const answer = await send("/model", { mode: "command" });
    expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
    expect(sentRows(pane)).toEqual([]);
  });

  test("the rows hash a person checks before a two-tap send holds while the snow falls, and moves without the profile's word", async () => {
    const hashes = async (edit?: (profile: Profile) => Profile): Promise<(string | undefined)[]> => {
      const { send } = rig({ version: VERSION, pane: snowOver(new FakePane()), edit });
      return [(await send("", { mode: "prepare" })).rowsHash, (await send("", { mode: "prepare" })).rowsHash];
    };
    const [first, second] = await hashes();
    expect(first).toBeDefined();
    expect(second).toBe(first);
    const [before, after] = await hashes(withoutSnow);
    expect(after).not.toBe(before);
  });

  test("two frames of the snow read as the same rows", () => {
    expect(snowless(" ▐▛███▛█   Claude Code v2.1.354     ⠄ ⠄   ✻")).toBe(" ▐▛███▛█   Claude Code v2.1.354");
    expect(snowless("   ⠈⢀ ⠠      *            /snow to turn off")).toBe("");
  });

  test("the text of a row stays, and so does a mark that is part of a word", () => {
    expect(snowless("  a*b  glob/*.ts ⠋ Working")).toBe("  a*b  glob/*.ts ⠋ Working");
    expect(snowless("* Delete 3 files?")).toBe("  Delete 3 files?");
  });
});

describe("an answer that draws the snow's marks itself, while the rows above the box still scroll", () => {
  // The scene of protocol.flush-after-menu.test.ts: released messages print above an idle box for some
  // seconds, so a command goes in on the scroll compare. Both sides of that compare must read an answer's
  // own `✻` and `*` the same way: with the snow off one side only, `/login` was typed and never submitted.
  // The marked row is the whole answer, so it always stands in the last two settled rows, the compare's anchor.
  const answers: [string, (n: number) => string[]][] = [
    ["a plain answer", (n) => [`⏺ answer to queued message ${String(n)}`]],
    ["✻ Sautéed for 9s", (n) => [`✻ Sautéed for ${String(n + 8)}s`]],
    ["a * bullet", (n) => [`* bullet ${String(n)}`]],
    ["a * bullet and ✻ Sautéed for 9s", (n) => [`* bullet ${String(n)}`, `✻ Sautéed for ${String(n + 8)}s`]],
  ];

  /** A pane of a fixed height whose transcript gains a message and its answer on every read, for six seconds. */
  function flushing(clock: { now: number }, answer: (n: number) => string[]): FakePane {
    const pane = new FakePane();
    const until = clock.now + 6_000;
    let n = 0;
    pane.height = 22;
    pane.transcript = Array.from({ length: 8 }, (_, i) => ["", ...answer(-i)]).flat();
    pane.beforeRead = () => {
      if (clock.now >= until) return;
      n++;
      pane.transcript.push("", `❯ queued message ${String(n)}`, ...answer(n));
    };
    return pane;
  }

  for (const [name, answer] of answers) {
    for (const command of ["/login", "/compact"]) {
      test(`${command} goes in over ${name}`, async () => {
        const clock = { now: 1_000_000 };
        const { pane, send } = rig({ version: VERSION, clock, pane: flushing(clock, answer) });
        const sent = await send(command, { mode: "command" });
        expect(sent.receipt).toMatchObject({ outcome: "sent", keys: ["probe", "Backspace", "Enter"] });
        expect(sentRows(pane)).toEqual([`> ${command}`]);
      });
    }
  }
});

describe("a harness whose profile names no snow keeps the marks (Codex draws one-dot braille of its own)", () => {
  const marks: [string, (column: number) => string][] = [
    ["one-dot braille", (column) => `${" ".repeat(column)}⠄`],
    ["a lone *", (column) => `${" ".repeat(column)}*`],
  ];

  /**
   * A Codex pane whose first six rows each hold one mark that stands in another place on every read. Six,
   * because Codex may bring back three rows at the very top (`losesText`), and the first rows, because a
   * row that changes under still rows reads as a turn that prints.
   */
  function moving(row: (column: number) => string): FakePane {
    const pane = new FakePane("codex");
    let reads = 0;
    pane.beforeRead = () => {
      reads++;
      pane.transcript = [...Array.from({ length: 6 }, (_, i) => row(reads * 7 + i)), ...UNDER, ...sentRows(pane)];
    };
    return pane;
  }

  for (const [name, row] of marks) {
    test(`${name} that moves above the box is a moved screen: the command is refused`, async () => {
      const { pane, send } = rig({ mode: "codex", harness: "codex", version: "0.163.0", status: "provisional", pane: moving(row) });
      const answer = await send("/model", { mode: "command" });
      expect(answer.receipt).toMatchObject({ outcome: "refused", reason: "probe_failed" });
      expect(sentRows(pane)).toEqual([]);
    });

    test(`control: ${name} is let go only by the profile's word`, async () => {
      const { pane, send } = rig({ mode: "codex", harness: "codex", version: "0.163.0", status: "provisional", pane: moving(row), edit: withSnow });
      const answer = await send("/model", { mode: "command" });
      expect(answer.receipt?.outcome).toBe("sent");
      expect(sentRows(pane)).toEqual(["› /model"]);
    });
  }
});
