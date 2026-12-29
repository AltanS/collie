import { describe, expect, test } from "bun:test";

import { TmuxMux } from "./adapter.ts";
import type { TmuxControlClient, TmuxExec, TmuxRunResult } from "./exec.ts";
import { FakeTmux } from "./fixture.ts";

// THE THINGS CONFORMANCE CANNOT ASK FOR, pinned here on the real adapter over the real fake.
//
// Conformance (../conformance.test.ts) drives every capability of this adapter already — including
// the contract's *Pane naming* rule, which the world contract CAN express (a program printing a
// title is a perturbation). What it has no vocabulary for is what that rule costs on tmux
// specifically — a title outliving its program, and a label outliving the process that remembers it
// — plus a hazard that belongs to ONE multiplexer's binary and a transport that dies mid-call:
//
//  • **The #4849 spawn guard.** tmux ≤ 3.6b segfaults its whole SERVER when it spawns a window while
//    the global `window-size` is `manual` — so the interesting assertion is that the argv was never
//    issued, which is a question about tmux's own option and no other adapter's.
//  • **Transport death.** The contract owns the rule (`unreachable`, never `refused` —
//    MUX_CONTRACT.md § Contract-owned rules), but the WORLD contract has no perturbation for it:
//    `reconnect()` models a socket that was already gone, and teaching every fixture in the registry
//    to kill a live transport mid-call would push a tmux-shaped fault onto Herdr and zellij, whose
//    transports fail in their own words. So it is pinned here, per-adapter, and the rule lives in the
//    contract for the next adapter to meet the same way.

/** The one sentence the operator sees, and it ends in the command that clears it. */
const REFUSAL =
  "tmux 3.6b crashes when it spawns a window while window-size is manual (tmux #4849, fixed in 3.7) — run: tmux set -g window-size latest";

/** Whether the fake was ever asked to spawn anything. The assertion the whole guard exists for. */
function spawned(fake: FakeTmux): boolean {
  return fake.invocations().some((group) => group.at(0) === "new-window" || group.at(0) === "new-session");
}

/** The pane the seeded world gives a title to, and the title it carries. */
const TITLED_PANE = "%3";

/** One pane out of a fresh snapshot. */
async function paneOf(adapter: TmuxMux, paneId: string) {
  const pane = (await adapter.snapshot()).panes.find((candidate) => candidate.paneId === paneId);
  if (pane === undefined) throw new Error(`the fake lost pane ${paneId}`);
  return pane;
}

describe("tmux's one title slot", () => {
  test("a title the pane printed is a terminalTitle — never the operator's label", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    await fake.setProgramTitle(TITLED_PANE, "✳ waiting for soak time - server performance");

    const pane = await paneOf(adapter, TITLED_PANE);
    expect(pane.paneLabel).toBeUndefined();
    // Verbatim, glyph included: it is the program's own text, and Collie does not edit it.
    expect(pane.terminalTitle).toBe("✳ waiting for soak time - server performance");
  });

  test("a label set THROUGH Collie is the operator's, and clearing it hands the slot back", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);

    await adapter.renamePane(TITLED_PANE, "deploy");
    const labelled = await paneOf(adapter, TITLED_PANE);
    expect(labelled.paneLabel).toBe("deploy");
    // One slot, one string: the label is not ALSO reported as something the program said.
    expect(labelled.terminalTitle).toBeUndefined();

    await adapter.renamePane(TITLED_PANE, null);
    await fake.setProgramTitle(TITLED_PANE, "✳ back to being the program's");
    const cleared = await paneOf(adapter, TITLED_PANE);
    expect(cleared.paneLabel).toBeUndefined();
    expect(cleared.terminalTitle).toBe("✳ back to being the program's");
  });

  test("a program that overwrites the operator's label takes the slot back with it", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    await adapter.renamePane(TITLED_PANE, "deploy");
    await fake.setProgramTitle(TITLED_PANE, "✳ Reticulating splines");

    const pane = await paneOf(adapter, TITLED_PANE);
    expect(pane.paneLabel).toBeUndefined();
    expect(pane.terminalTitle).toBe("✳ Reticulating splines");
  });

  test("the memory is this process's: a fresh adapter reads its own earlier label as a title", async () => {
    const fake = new FakeTmux();
    await new TmuxMux(fake).renamePane(TITLED_PANE, "deploy");

    // What a `systemctl restart collie` looks like from tmux's side: the slot still holds the label,
    // and nothing alive remembers setting it. It degrades to a title — visible, never a false claim.
    const pane = await paneOf(new TmuxMux(fake), TITLED_PANE);
    expect(pane.paneLabel).toBeUndefined();
    expect(pane.terminalTitle).toBe("deploy");
  });

  // A pane that goes away drops its remembered label (`forgetGonePanes`), and that is memory hygiene
  // rather than behaviour: tmux never recycles a pane id (identity rule 4, pinned by conformance), so
  // no snapshot can ever be made to show the difference. There is nothing here to assert without
  // reaching into the adapter's private map, which would pin the mechanism instead of the rule.

  test("an exited program leaves `bash` in the foreground and its title behind", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    await fake.setProgramTitle(TITLED_PANE, "✳ waiting for soak time - server performance");
    await fake.exitProgram(TITLED_PANE);

    const pane = await paneOf(adapter, TITLED_PANE);
    // Both raw facts, reported as raw facts. Reading them TOGETHER as a stale title is the bridge's
    // job (state-engine.ts) — the adapter neither drops the title nor explains it.
    expect(pane.foregroundCommand).toBe("bash");
    expect(pane.terminalTitle).toBe("✳ waiting for soak time - server performance");
    expect(pane.paneLabel).toBeUndefined();
    expect(pane.agent).toBe("shell");
  });
});

describe("an auto-named window shows its folder, not its program", () => {
  /** The window and pane of a freshly created tab, plus a re-read of both after the fixture moves. */
  async function tabAndPane(adapter: TmuxMux, tabId: string, paneId: string) {
    const snapshot = await adapter.snapshot();
    const tab = snapshot.tabs.find((candidate) => candidate.tabId === tabId);
    const pane = snapshot.panes.find((candidate) => candidate.paneId === paneId);
    if (tab === undefined || pane === undefined) throw new Error(`the fake lost ${tabId} or ${paneId}`);
    return { tab, pane };
  }

  test("a window the operator named keeps that name", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const created = await adapter.createTab({ spaceId: "$1", cwd: "/home/dev/playground/herdr-pouch" });
    if (!created.ok) throw new Error("unreachable");
    const renamed = await adapter.renameTab(created.value.tabId, "notes");
    expect(renamed.ok).toBe(true);

    const { tab, pane } = await tabAndPane(adapter, created.value.tabId, created.value.paneId);
    // A deliberate choice, so the folder rule never runs — even though the cwd would say otherwise.
    expect(tab.label).toBe("notes");
    expect(pane.tabLabel).toBe("notes");
    // A window the operator named is a name, so it may name a pane that is alone in it.
    expect(pane.tabNamed).toBe(true);
  });

  test("an auto-named window with a known path shows its active pane's last folder", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    // No `-n`, so tmux keeps `automatic-rename` on and names the window after the shell it opened.
    const created = await adapter.createTab({ spaceId: "$1", cwd: "/home/dev/playground/herdr-pouch" });
    if (!created.ok) throw new Error("unreachable");

    const { tab, pane } = await tabAndPane(adapter, created.value.tabId, created.value.paneId);
    expect(tab.label).toBe("herdr-pouch");
    expect(pane.tabLabel).toBe("herdr-pouch");
    // The folder stands in for tmux's automatic name; nobody chose it, so it never names the pane.
    expect(pane.tabNamed).toBeUndefined();
  });

  test("root is its own last folder", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const created = await adapter.createTab({ spaceId: "$1", cwd: "/" });
    if (!created.ok) throw new Error("unreachable");

    const { tab } = await tabAndPane(adapter, created.value.tabId, created.value.paneId);
    expect(tab.label).toBe("/");
  });

  test("an auto-named window with no known path falls back to its bare index", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const created = await adapter.createTab({ spaceId: "$1", cwd: "/home/dev/playground/herdr-pouch" });
    if (!created.ok) throw new Error("unreachable");
    await fake.blankPaneCwd(created.value.paneId);

    const { tab, pane } = await tabAndPane(adapter, created.value.tabId, created.value.paneId);
    // A bare number, positional — the tab strip's own read of `isUnnamedTab` renders it `tab N`.
    // The seeded session already has window index 0 ("agents"), so this one is index 1.
    expect(tab.number).toBe(1);
    expect(tab.label).toBe("1");
    // The pane's own `tabLabel` stays ABSENT for a positional default (`MuxPane.tabLabel`'s contract)
    // — the bare number is the raw slot's business, not a name this pane carries.
    expect(pane.tabLabel).toBeUndefined();
  });

  test("a purely numeric name — the operator's own, or tmux's — passes through as the number", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    // `-n 42` turns `automatic-rename` off (tmux's own behaviour), so this is the operator's choice —
    // and the rule still reads a bare digit string as positional, never as a name to keep verbatim.
    const created = await adapter.createTab({ spaceId: "$1", label: "42", cwd: "/home/dev/playground/herdr-pouch" });
    if (!created.ok) throw new Error("unreachable");

    const { tab, pane } = await tabAndPane(adapter, created.value.tabId, created.value.paneId);
    expect(tab.label).toBe("42");
    expect(pane.tabLabel).toBeUndefined();
  });
});

describe("the #4849 spawn guard", () => {
  test("a create on tmux 3.6b under `window-size manual` is refused, and NOTHING is spawned", async () => {
    const fake = new FakeTmux();
    fake.setWindowSize("manual");
    fake.setVersion("3.6b");
    const adapter = new TmuxMux(fake);

    const tab = await adapter.createTab({ spaceId: "$1" });
    expect(tab.ok).toBe(false);
    if (tab.ok) throw new Error("unreachable");
    expect(tab.reason).toBe("refused");
    expect(tab.detail).toBe(REFUSAL);

    const space = await adapter.createSpace({ cwd: "/tmp" });
    expect(space.ok).toBe(false);
    if (space.ok) throw new Error("unreachable");
    expect(space.reason).toBe("refused");
    expect(space.detail).toBe(REFUSAL);

    // The point of the whole change: the argv that kills the operator's server never reached tmux.
    expect(spawned(fake)).toBe(false);
  });

  test("the version is read once and then cached — a running server cannot change its binary", async () => {
    const fake = new FakeTmux();
    fake.setWindowSize("manual");
    const adapter = new TmuxMux(fake);
    await adapter.createTab({ spaceId: "$1" });
    await adapter.createTab({ spaceId: "$1" });
    const versionProbes = fake.invocations().filter((group) => group.at(0) === "display-message");
    expect(versionProbes.length).toBe(1);
    // The option itself is asked EVERY time: the operator can change it between two taps.
    expect(fake.invocations().filter((group) => group.at(0) === "show-options").length).toBe(2);
  });

  test("`manual` on tmux 3.7 spawns — the fix is in, so there is nothing to guard", async () => {
    const fake = new FakeTmux();
    fake.setWindowSize("manual");
    fake.setVersion("3.7");
    const created = await new TmuxMux(fake).createTab({ spaceId: "$1" });
    expect(created.ok).toBe(true);
    expect(spawned(fake)).toBe(true);
  });

  test("`window-size latest` on tmux 3.6b spawns — the hazard is the option, not the version", async () => {
    const fake = new FakeTmux();
    fake.setVersion("3.6b");
    const created = await new TmuxMux(fake).createTab({ spaceId: "$1" });
    expect(created.ok).toBe(true);
    expect(spawned(fake)).toBe(true);
  });

  test("a version tmux does not report reads as unsafe, and the sentence still says what to run", async () => {
    const fake = new FakeTmux();
    fake.setWindowSize("manual");
    fake.setVersion("");
    const created = await new TmuxMux(fake).createTab({ spaceId: "$1" });
    expect(created.ok).toBe(false);
    if (created.ok) throw new Error("unreachable");
    expect(created.detail).toContain("this tmux crashes when it spawns a window");
    expect(created.detail).toContain("tmux set -g window-size latest");
    expect(spawned(fake)).toBe(false);
  });
});

describe("a transport that dies during the call", () => {
  test("`server exited unexpectedly` is `unreachable`, never `refused`", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.killServerMidCall();

    const created = await adapter.createTab({ spaceId: "$1" });
    expect(created.ok).toBe(false);
    if (created.ok) throw new Error("unreachable");
    expect(created.reason).toBe("unreachable");

    // Not a create-only rule: every write answers the same way, which is what raises one banner
    // instead of a red refusal per tap.
    const typed = await adapter.typeText("%3", "hello");
    expect(typed.ok).toBe(false);
    if (typed.ok) throw new Error("unreachable");
    expect(typed.reason).toBe("unreachable");
  });
});

// WHICH SESSION THE OPERATOR IS LOOKING AT — a question only tmux poses this way, because only tmux
// lets this adapter attach clients of its own. Conformance asks whether focus is reported and whether
// `setFocus` moves it; it has no vocabulary for "and Collie's own control client is not a person",
// which is the mistake the old activity-only heuristic was written around rather than fixed.
describe("focus follows a real terminal, not this adapter's own watch", () => {
  test("a session with a non-control client attached is the focused space", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    // The seeded world's SECOND session is the last-active one, so the activity fallback would pick
    // it — which is what makes attaching a terminal to the first one a real assertion.
    fake.attachClient("collie", { activity: 10 });

    const spaces = (await adapter.snapshot()).spaces;
    expect(spaces.find((space) => space.focused)?.label).toBe("collie");
  });

  test("a control client is nobody's screen — the fallback answers instead", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.attachClient("collie", { control: true, activity: 99 });

    const spaces = (await adapter.snapshot()).spaces;
    expect(spaces.find((space) => space.focused)?.label).toBe("scratch");
  });

  test("`setFocus` moves the window and the pane in ONE invocation", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);

    const moved = await adapter.setFocus("%4");
    expect(moved.ok).toBe(true);
    // `;`-joined, so the fake splits it into two commands and BOTH ran — a screen left half-moved,
    // showing the right window and the wrong pane, is what the single invocation avoids.
    expect(fake.invocations().some((invocation) => invocation.at(0) === "select-window")).toBe(true);
    expect(fake.invocations().some((invocation) => invocation.at(0) === "select-pane")).toBe(true);
    expect((await paneOf(adapter, "%4")).focused).toBe(true);
  });

  test("`setFocus` carries an attached terminal that is sitting on another session", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    // The operator's terminal is on `scratch`; the pane they tapped lives in `collie`. Selecting the
    // window alone moves `collie`'s own current window and NOTHING on their screen.
    fake.attachClient("scratch", { tty: "/dev/pts/7" });

    const moved = await adapter.setFocus("%3");
    expect(moved.ok).toBe(true);
    const switched = fake.invocations().filter((invocation) => invocation.at(0) === "switch-client");
    expect(switched).toEqual([["switch-client", "-c", "/dev/pts/7", "-t", "$1"]]);
    expect(fake.clientSessions().get("/dev/pts/7")).toBe("collie");
  });

  test("`setFocus` switches nothing when the terminal is already on the pane's session", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.attachClient("collie", { tty: "/dev/pts/7" });

    const moved = await adapter.setFocus("%3");
    expect(moved.ok).toBe(true);
    expect(fake.invocations().some((invocation) => invocation.at(0) === "switch-client")).toBe(false);
  });

  test("`setFocus` never switches this adapter's own control client", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.attachClient("scratch", { control: true, tty: "/dev/pts/9" });

    const moved = await adapter.setFocus("%3");
    expect(moved.ok).toBe(true);
    expect(fake.invocations().some((invocation) => invocation.at(0) === "switch-client")).toBe(false);
  });

  test("`setFocus` at a pane that has gone answers `gone` and spawns nothing", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    await fake.endPane("%3");

    const moved = await adapter.setFocus("%3");
    expect(moved.ok).toBe(false);
    if (moved.ok) throw new Error("unreachable");
    expect(moved.reason).toBe("gone");
    expect(fake.invocations().some((invocation) => invocation.at(0) === "select-window")).toBe(false);
  });
});

/**
 * A tmux that answers every command with one fixed page of text, at exit code 0.
 *
 * The one thing FakeTmux cannot be: a tmux whose OUTPUT SHAPE this adapter does not understand.
 * The fake speaks the adapter's own dialect by construction, so the fault below — a real herd, a
 * clean exit, and not one parsable row — has to be staged with a transport this thin.
 */
class TalkativeTmux implements TmuxExec {
  constructor(private readonly stdout: string) {}

  run(): Promise<TmuxRunResult> {
    return Promise.resolve({ code: 0, stdout: this.stdout, stderr: "" });
  }

  control(): TmuxControlClient {
    return { kill: () => undefined };
  }
}

describe("a tmux whose output does not parse", () => {
  test("a listing that yields no rows is an error, never an empty herd", async () => {
    // The tmux 3.4 fault in one assertion. tmux answered, exit code 0, three sessions' worth of
    // text — and the separator arrived vis-escaped, so every line failed the split. Returned as an
    // empty herd it is invisible: no log line, `bridge: connected`, doctor green, the app blind.
    const garbage = ["not a record at all", "nor this one", "or this"].join("\n");
    await expect(new TmuxMux(new TalkativeTmux(garbage)).snapshot()).rejects.toThrow(/did not parse/u);
  });

  test("a listing whose separator was sanitized to `_` still trips the guard", async () => {
    // The no-locale fault in one assertion (issue 358). A tmux client with no UTF-8 locale prints `_`
    // where the U+001F separator belongs, so there is nothing to un-escape and every line fails the
    // split. `-u` (exec.ts) keeps it from happening; this keeps it from ever being silent if it does.
    const sanitized = ["S_$0_1_1791236795_/_x_repro", "W_$0_@0_0_1_x_1_0"].join("\n");
    await expect(new TmuxMux(new TalkativeTmux(sanitized)).snapshot()).rejects.toThrow(/did not parse/u);
  });

  test("the error names the likely cause and the version it happened on", async () => {
    // The version IS the diagnosis: the escaping is tmux's, not this herd's. `#{version}` is the
    // only field this stub answers, so the sentence carries it.
    await expect(new TmuxMux(new TalkativeTmux("3.4")).snapshot()).rejects.toThrow(
      /unexpected separator escaping\? tmux 3\.4/u,
    );
  });

  test("a server with no sessions at all stays an ordinary empty herd", async () => {
    // The other half of the guard, and the reason it is not "zero rows is always a fault": tmux
    // prints NOTHING for a server with no sessions, and that is a true answer.
    const snapshot = await new TmuxMux(new TalkativeTmux("")).snapshot();
    expect(snapshot.panes).toEqual([]);
    expect(snapshot.spaces).toEqual([]);
  });
});

// A BLANK cwd IS NOT A DIRECTORY — MUX_CONTRACT.md § Contract-owned rules, *A blank cwd*. Pinned
// here on the argv because that is where the rule is either kept or lost: tmux takes `-c` with a
// value, so `-c ""` is a chdir to nothing rather than "no directory asked for".
describe("a blank cwd never becomes a `-c` flag", () => {
  /** The argv tmux was actually handed for the one spawn in the test. */
  function spawnArgs(fake: FakeTmux): readonly string[] {
    const group = fake.invocations().find((g) => g.at(0) === "new-window" || g.at(0) === "new-session");
    if (group === undefined) throw new Error("nothing was spawned");
    return group;
  }

  test.each([
    ["empty", ""],
    ["blank", "   "],
  ] as const)("createTab with a %s cwd", async (_name, cwd: string) => {
    const fake = new FakeTmux();
    await new TmuxMux(fake).createTab({ spaceId: "$1", cwd });
    expect(spawnArgs(fake)).not.toContain("-c");
  });

  test("createSpace with an empty cwd", async () => {
    const fake = new FakeTmux();
    await new TmuxMux(fake).createSpace({ cwd: "" });
    expect(spawnArgs(fake)).not.toContain("-c");
  });

  test("a real cwd still reaches tmux", async () => {
    const fake = new FakeTmux();
    await new TmuxMux(fake).createTab({ spaceId: "$1", cwd: "/home/op/repo" });
    expect(spawnArgs(fake)).toEqual(expect.arrayContaining(["-c", "/home/op/repo"]));
  });
});


// tmux 3.7 REFUSES `send-keys` THAT LANDS ON A READ-ONLY CLIENT, and the client it picks is the most
// recently active one of the pane's session, which is Collie's own watcher (always `read-only`).
// Lab, tmux 3.7c: `send-keys -t %0 -- a` with the watcher attached exits 1 with "client is
// read-only" and sends nothing, while paste-buffer still works. Conformance cannot express it: the
// world contract has no read-only client, and no other multiplexer has this rule.
describe("send-keys with this adapter's own read-only watcher attached", () => {
  const sendKeys = (fake: FakeTmux) => fake.invocations().filter((group) => group.at(0) === "send-keys");

  test("a refusal naming a read-only client is retried once with no client named, and the keys land", async () => {
    const fake = new FakeTmux();
    fake.attachClient("collie", { control: true, readOnly: true, activity: 99 });

    const ack = await new TmuxMux(fake).writeKeys("%3", ["a", "Enter"]);

    expect(ack.ok).toBe(true);
    expect(sendKeys(fake)).toEqual([
      ["send-keys", "-t", "%3", "--", "a", "Enter"],
      ["send-keys", "-c", "collie-no-client", "-t", "%3", "--", "a", "Enter"],
    ]);
    expect(fake.writes().filter((write) => write.kind === "keys")).toEqual([
      { paneId: "%3", kind: "keys", payload: ["a", "Enter"] },
    ]);
  });

  test("with no read-only client picked the first attempt stands, and no second call is made", async () => {
    const fake = new FakeTmux();
    fake.attachClient("collie", { control: true, readOnly: true, activity: 1 });
    fake.attachClient("collie", { activity: 50 });

    const ack = await new TmuxMux(fake).writeKeys("%3", ["a"]);

    expect(ack.ok).toBe(true);
    expect(sendKeys(fake)).toEqual([["send-keys", "-t", "%3", "--", "a"]]);
  });

  test("any other refusal is returned as it is, with no retry", async () => {
    const fake = new FakeTmux();

    const ack = await new TmuxMux(fake).writeKeys("%999", ["a"]);

    expect(ack.ok).toBe(false);
    expect(sendKeys(fake)).toHaveLength(1);
  });
});

describe("whether a space has a name of its own (M98)", () => {
  test("a session the operator named is named", async () => {
    const pane = await paneOf(new TmuxMux(new FakeTmux()), TITLED_PANE);
    expect(pane.spaceLabel).toBe("collie");
    expect(pane.spaceNamed).toBe(true);
  });

  test("a session tmux numbered itself is not named: every machine has a `0`", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const created = await adapter.createSpace({ cwd: "/tmp" });
    if (!created.ok) throw new Error("unreachable");
    const pane = await paneOf(adapter, created.value.paneId);
    expect(pane.spaceLabel).toMatch(/^\d+$/u);
    expect(pane.spaceNamed).toBe(false);
  });

  test("a session named with letters next to digits is named", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const created = await adapter.createSpace({ cwd: "/tmp", label: "api2" });
    if (!created.ok) throw new Error("unreachable");
    expect((await paneOf(adapter, created.value.paneId)).spaceNamed).toBe(true);
  });
});

// M100 spec 03: a tmux killed on its time budget (SpawnTmuxExec names the kill with TIMED_OUT_CODE) may have taken
// the text or the keys before it hung, so a write answers `unconfirmed` and is never asked again; a read
// answers unreachable. A read-only-client refusal is still asked once more, a time-out never.
describe("TmuxMux when a run is killed on its budget", () => {
  const hung = (calls: string[][]): TmuxExec => ({
    run: (args) => {
      calls.push([...args]);
      return Promise.resolve({ code: 143, stdout: "", stderr: "timed out after 5000ms" });
    },
    control: () => ({ kill: () => undefined }),
  });

  test("text, a paste and keys answer unconfirmed, and the keys are sent once", async () => {
    const calls: string[][] = [];
    const adapter = new TmuxMux(hung(calls));
    const typed = await adapter.typeText("%3", "hello");
    expect(typed).toMatchObject({ ok: false, reason: "unconfirmed" });
    if (!typed.ok) expect(typed.detail).toContain("It may still arrive, so it was not written again.");
    expect(await adapter.pasteText("%3", "hello")).toMatchObject({ ok: false, reason: "unconfirmed" });
    const before = calls.length;
    const keyed = await adapter.writeKeys("%3", ["Enter"]);
    expect(keyed).toMatchObject({ ok: false, reason: "unconfirmed" });
    if (!keyed.ok) expect(keyed.detail).toContain("They may still arrive, so they were not sent again.");
    expect(calls.length - before).toBe(1);
  });

  test("a read answers unreachable", async () => {
    expect(await new TmuxMux(hung([])).readGrid("%3", { scope: "viewport", lines: 10, styling: "strip" })).toMatchObject({ ok: false, reason: "unreachable" });
  });
});

describe("a tab moved in tmux itself (ADR 0202)", () => {
  /** The seeded first session with three windows, and the ids of its windows in tmux's order. */
  async function threeTabs(): Promise<{ fake: FakeTmux; adapter: TmuxMux; spaceId: string }> {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const spaceId = (await adapter.snapshot()).spaces[0]?.spaceId ?? "";
    for (const _ of [1, 2]) expect((await adapter.createTab({ spaceId })).ok).toBe(true);
    return { fake, adapter, spaceId };
  }
  async function tabsOf(adapter: TmuxMux, spaceId: string): Promise<string[]> {
    return (await adapter.snapshot()).tabs.filter((tab) => tab.spaceId === spaceId).map((tab) => tab.tabId);
  }
  async function threeIds(adapter: TmuxMux, spaceId: string): Promise<[string, string, string]> {
    const [a, b, c] = await tabsOf(adapter, spaceId);
    if (a === undefined || b === undefined || c === undefined) throw new Error("the fake lost a window");
    return [a, b, c];
  }

  test("before another window: move-window -d -b, and the snapshot shows the new order", async () => {
    const { fake, adapter, spaceId } = await threeTabs();
    const [a, b, c] = await threeIds(adapter, spaceId);
    expect(await adapter.moveTab(c, a)).toEqual({ ok: true, value: "moved" });
    expect(fake.invocations().at(-1)).toEqual(["move-window", "-d", "-b", "-s", c, "-t", a]);
    expect(await tabsOf(adapter, spaceId)).toEqual([c, a, b]);
  });

  test("to the end: move-window -d -a after the session's last window; the last one already there runs nothing", async () => {
    const { fake, adapter, spaceId } = await threeTabs();
    const [a, b, c] = await threeIds(adapter, spaceId);
    expect(await adapter.moveTab(a, null)).toEqual({ ok: true, value: "moved" });
    expect(fake.invocations().at(-1)).toEqual(["move-window", "-d", "-a", "-s", a, "-t", c]);
    expect(await tabsOf(adapter, spaceId)).toEqual([b, c, a]);
    const ran = fake.invocations().length;
    expect(await adapter.moveTab(a, null)).toEqual({ ok: true, value: "moved" });
    expect(fake.invocations().slice(ran).some((group) => group.at(0) === "move-window")).toBe(false);
  });

  test("a window that is gone, or a before in another session, is gone; nothing moves", async () => {
    const { fake, adapter, spaceId } = await threeTabs();
    const [a] = await threeIds(adapter, spaceId);
    const other = (await adapter.snapshot()).tabs.find((tab) => tab.spaceId !== spaceId)?.tabId ?? "";
    expect(await adapter.moveTab("@999", a)).toMatchObject({ ok: false, reason: "gone" });
    expect(await adapter.moveTab(a, other)).toMatchObject({ ok: false, reason: "gone" });
    expect(fake.invocations().some((group) => group.at(0) === "move-window")).toBe(false);
  });

  test("a tmux that does not know the flags answers keep, so the bridge keeps its own list", async () => {
    const { fake, adapter, spaceId } = await threeTabs();
    const [a, b, c] = await threeIds(adapter, spaceId);
    fake.moveWindowFlags = false;
    expect(await adapter.moveTab(c, a)).toEqual({ ok: true, value: "keep" });
    expect(await tabsOf(adapter, spaceId)).toEqual([a, b, c]);
  });
});

// A FULL-SCREEN PROGRAM (#977). tmux says so itself: `alternate_on`. Zero history does not, because
// `less` over a used shell keeps that shell's history behind the alternate screen (probed on 3.8).
describe("a pane on the alternate screen", () => {
  async function first(): Promise<{ fake: FakeTmux; mux: TmuxMux; paneId: string }> {
    const fake = new FakeTmux();
    const mux = new TmuxMux(fake);
    return { fake, mux, paneId: (await mux.snapshot()).panes[0]!.paneId };
  }

  const LESS = Array.from({ length: 24 }, (_, i) => `less row ${String(i)}`);

  test("is fullScreen while the program runs, and carries no fact before or after it", async () => {
    const { fake, mux, paneId } = await first();
    const read = async () => {
      const pane = (await mux.snapshot()).panes.find((candidate) => candidate.paneId === paneId)!;
      return [Object.hasOwn(pane, "fullScreen"), pane.fullScreen, pane.readableLines];
    };
    // A used shell: 30 rows of history behind a 24-row viewport.
    expect(await read()).toEqual([false, undefined, 54]);
    fake.enterAlternateScreen(paneId, LESS);
    // The shell's history is still counted by tmux, and none of it belongs to the program's screen.
    expect(await read()).toEqual([true, true, 24]);
    fake.leaveAlternateScreen(paneId);
    expect(await read()).toEqual([false, undefined, 54]);
  });

  test("the other panes of the server say nothing", async () => {
    const { fake, mux, paneId } = await first();
    fake.enterAlternateScreen(paneId, LESS);
    expect((await mux.snapshot()).panes.filter((pane) => pane.fullScreen === true).map((pane) => pane.paneId)).toEqual([paneId]);
  });

  test.each([
    ["recent", 400, 24, "less row 0", false],
    ["viewport", 400, 24, "less row 0", false],
    ["recent", 10, 10, "less row 14", true],
  ] as const)("a %s read of %d lines is the program's screen alone", async (scope, lines, rows, top, truncated) => {
    const { fake, mux, paneId } = await first();
    fake.enterAlternateScreen(paneId, LESS);
    const read = await mux.readGrid(paneId, { scope, lines, styling: "strip" });
    if (!read.ok) throw new Error(read.reason);
    const text = read.value.text.split("\n");
    expect([text.length, text[0], text.at(-1), read.value.truncated]).toEqual([rows, top, "less row 23", truncated]);
  });

  test("a recent read of a shell still reaches its history", async () => {
    const { mux, paneId } = await first();
    const read = await mux.readGrid(paneId, { scope: "recent", lines: 400, styling: "strip" });
    if (!read.ok) throw new Error(read.reason);
    expect(read.value.text.split("\n")[0]).toBe(`scrollback line 0 of ${paneId}`);
  });
});
