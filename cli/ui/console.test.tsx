import { describe, expect, test } from "bun:test";

import type { ConsoleApp, ConsoleReader } from "../console.ts";
import { commandsModel, type DoctorInput, type OverviewInput } from "../console-model.ts";
import { COMMANDS, verbUsage } from "../program.ts";
import type { DoctorView } from "../render.ts";
import { Console, type ConsoleTerminal, runConsole } from "./console.tsx";
import { render } from "./ink-test-render.ts";

// The console's screen, drawn into memory with fake reads: the keys, the three views, the picker. The
// lines themselves are pinned in `cli/console.test.ts`; here it is what a key does to the screen.

const plain = (frame: string | undefined): string => (frame ?? "").replace(/\[[0-9;]*m/gu, "");
const tick = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const DOCTOR: DoctorView = {
  heading: "collie doctor — 9.9.9 · mode solo",
  local: [{ check: "front-door", status: "warn", detail: "nothing published", remedy: "Publish it: run `collie serve`." }],
  crewTitle: "crew:",
  crew: [],
  crewNote: [],
};

function readerFor(running: boolean, name = "collie"): ConsoleReader & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    overview: (): Promise<OverviewInput> => {
      calls.push("overview");
      return Promise.resolve({
        readAt: new Date(2026, 11, 3, 9, 5, 7).getTime(),
        facts: { running, version: "9.9.9", instance: name, port: 8787, crew: "solo", pairedDevices: 0 },
        status: { running, headline: "", rows: [{ label: "local", value: "http://127.0.0.1:8787" }] },
        census: null,
        error: null,
      });
    },
    doctor: (): Promise<DoctorInput> => {
      calls.push("doctor");
      return Promise.resolve({ phase: "done", view: DOCTOR, error: null });
    },
  };
}

/** A fake app, with a record of which instance each reader was made for. */
interface FakeApp {
  readonly app: ConsoleApp;
  readonly opened: (string | undefined)[];
  readonly readers: ReturnType<typeof readerFor>[];
}

function app(over: Partial<ConsoleApp> = {}, running = true): FakeApp {
  const opened: (string | undefined)[] = [];
  const readers: ReturnType<typeof readerFor>[] = [];
  return {
    opened,
    readers,
    app: {
      pick: null,
      reader: (instance) => {
        opened.push(instance);
        const r = readerFor(running, instance ?? "collie");
        readers.push(r);
        return r;
      },
      commands: commandsModel(COMMANDS, verbUsage),
      ...over,
    },
  };
}

describe("the console screen", () => {
  test("it opens on the overview of the run's own instance, reads it once and then runs the doctor", async () => {
    const a = app();
    const r = render(<Console app={a.app} onLeave={() => {}} />);
    await tick(150);
    const frame = plain(r.lastFrame());
    expect(frame).toContain("collie · RUNNING · v9.9.9 · read 09:05:07");
    expect(frame).toContain("[1 Overview]");
    expect(frame).toContain("local");
    expect(frame).toContain("1 2 3 or Tab view");
    expect(a.opened).toEqual([undefined]);
    expect(a.readers[0]?.calls).toEqual(["overview", "doctor"]);
    r.unmount();
  });

  test("service down: the header says STOPPED and the overview names collie start", async () => {
    const a = app({}, false);
    const r = render(<Console app={a.app} onLeave={() => {}} />);
    await tick(150);
    const frame = plain(r.lastFrame());
    expect(frame).toContain("STOPPED");
    expect(frame).toContain("collie start");
    r.unmount();
  });

  test("2 shows the doctor, 3 the commands, Tab the next view, 1 the overview", async () => {
    const r = render(<Console app={app().app} onLeave={() => {}} />);
    await tick(150);
    r.stdin.write("2");
    await tick();
    expect(plain(r.lastFrame())).toContain("[2 Doctor]");
    expect(plain(r.lastFrame())).toContain("type: collie serve");
    r.stdin.write("3");
    await tick();
    expect(plain(r.lastFrame())).toContain("[3 Commands]");
    expect(plain(r.lastFrame())).toContain("collie start");
    r.stdin.write("\t");
    await tick();
    expect(plain(r.lastFrame())).toContain("[1 Overview]");
    r.unmount();
  });

  test("on Commands, j moves, Enter shows the usage and Esc goes back; nothing runs", async () => {
    const r = render(<Console app={app().app} onLeave={() => {}} />);
    await tick(150);
    r.stdin.write("3");
    await tick();
    expect(plain(r.lastFrame())).toContain("> collie start");
    r.stdin.write("j");
    await tick();
    expect(plain(r.lastFrame())).toContain("> collie stop");
    r.stdin.write("\r");
    await tick();
    const usage = plain(r.lastFrame());
    expect(usage).toContain("usage: collie stop [options]");
    expect(usage).toContain("Esc goes back");
    r.stdin.write("\u001B");
    await tick();
    expect(plain(r.lastFrame())).toContain("> collie stop");
    r.unmount();
  });

  test("r reads again", async () => {
    const a = app();
    const r = render(<Console app={a.app} onLeave={() => {}} />);
    await tick(150);
    r.stdin.write("r");
    await tick(150);
    expect(a.readers[0]?.calls.filter((c) => c === "overview")).toHaveLength(2);
    r.unmount();
  });

  test("q and Ctrl-C leave", async () => {
    for (const key of ["q", "\u0003"]) {
      let left = 0;
      const r = render(<Console app={app().app} onLeave={() => (left += 1)} />);
      await tick();
      r.stdin.write(key);
      await tick();
      expect(left).toBe(1);
      r.unmount();
    }
  });

  test("with several instances it opens on the list, Enter opens one and the header names it in full; Esc goes back to the list", async () => {
    const a = app({ pick: ["collie", "collie-next"] });
    const r = render(<Console app={a.app} onLeave={() => {}} />);
    await tick();
    expect(plain(r.lastFrame())).toContain("Pick the one to look at.");
    expect(a.opened).toEqual([]);
    r.stdin.write("j");
    await tick();
    r.stdin.write("\r");
    await tick(150);
    expect(a.opened).toEqual(["collie-next"]);
    expect(plain(r.lastFrame())).toContain("collie-next · RUNNING");
    r.stdin.write("\u001B");
    await tick();
    expect(plain(r.lastFrame())).toContain("Pick the one to look at.");
    r.unmount();
  });

  test("at 40 by 12 every line fits and the footer is still there", async () => {
    const r = render(<Console app={app().app} onLeave={() => {}} />, { columns: 40, rows: 12 });
    await tick(150);
    for (const key of ["1", "2", "3"]) {
      r.stdin.write(key);
      await tick();
      const lines = plain(r.lastFrame()).split("\n");
      expect(lines.length).toBeLessThanOrEqual(12);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(40);
      expect(lines.at(-1)).toContain("q");
    }
    r.unmount();
  });
});

// ── The run, with a faked terminal ───────────────────────────────────────────

/** A terminal that records what the run gave back. `draw` is the part a test replaces. */
function fakeTerminal(draw: ConsoleTerminal["draw"]) {
  const calls: string[] = [];
  const terminal: ConsoleTerminal = {
    stdin: { once: () => process.stdin, off: () => process.stdin, pause: () => process.stdin },
    draw,
    rawOff: () => void calls.push("rawOff"),
    showCursor: () => void calls.push("showCursor"),
  };
  return { terminal, calls };
}

describe("runConsole gives the terminal back", () => {
  test("a throw while drawing restores raw mode and the cursor, and the error goes on", async () => {
    const { terminal, calls } = fakeTerminal(() => {
      throw new Error("draw broke");
    });
    await expect(runConsole(app().app, terminal)).rejects.toThrow("draw broke");
    expect(calls).toEqual(["rawOff", "showCursor"]);
  });

  test("a throw in the draw loop, after the screen is up, unmounts it and restores", async () => {
    let unmounts = 0;
    const { terminal, calls } = fakeTerminal(
      () => ({
        unmount: () => void (unmounts += 1),
        waitUntilExit: () => Promise.reject(new Error("loop broke")),
      }),
    );
    await expect(runConsole(app().app, terminal)).rejects.toThrow("loop broke");
    expect(unmounts).toBeGreaterThan(0);
    expect(calls).toEqual(["rawOff", "showCursor"]);
  });

  test("the restore is safe when ink is gone already: an unmount that throws does not stop it", async () => {
    const { terminal, calls } = fakeTerminal(
      () => ({
        unmount: () => {
          throw new Error("already unmounted");
        },
        waitUntilExit: () => Promise.resolve(),
      }),
    );
    await runConsole(app().app, terminal);
    expect(calls).toEqual(["rawOff", "showCursor"]);
  });
});
