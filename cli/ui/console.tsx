import { Box, render, Text, useInput, useWindowSize, type Instance } from "ink";
import React, { useEffect, useRef, useState } from "react";

import type { ConsoleApp, ConsoleReader } from "../console.ts";
import {
  commandEntries,
  commandsLines,
  doctorLines,
  doctorModel,
  footerText,
  headerLines,
  overviewLines,
  overviewModel,
  pickerLines,
  scrollTo,
  usageLines,
  VIEWS,
  type ConsoleHeader,
  type ConsoleLine,
  type ConsoleTone,
  type ConsoleViewId,
  type DoctorInput,
  type OverviewInput,
} from "../console-model.ts";

// `collie console`: the screen (M116 spec 03). Read only: it shows the service, the doctor's findings and
// the verbs, and the exact command a person types. No key here runs a command.
//
// Everything this file draws is a list of lines `cli/console-model.ts` built, at the terminal's width. So
// the layout is decided, and tested, outside ink; this file holds the keys, the reads and the terminal.
//
// ── THE TERMINAL ─────────────────────────────────────────────────────────────
// The screen is ink's alternate screen (`alternateScreen: true`, ink 7): the shell's own screen comes back
// as it was on the way out, and nothing the console drew stays in the scrollback. Ink leaves it, shows the
// cursor and gives up raw mode when it unmounts, and it unmounts on `q`, on Ctrl-C (a key here, not a
// signal, because raw mode turns it into one), on SIGTERM, SIGHUP and SIGINT (ink's own `signal-exit`
// hook), on a closed input, and on a thrown error. {@link runConsole} adds a second, idempotent restore on
// every one of those ways out: raw mode off and the cursor shown, then for a signal the exit code a shell
// expects (128 and the signal number).
//
// While the screen is up NOTHING else writes to the terminal (`cli/render.ts`, "one writer"): the reads
// get an `Io` that drops every line, a child process is run with its output captured (`Exec.capture`), and
// the `console` methods are swapped for no-ops until the screen is gone.

/** How one tone is drawn. */
interface ToneStyle {
  readonly color?: string;
  readonly dim?: boolean;
  readonly bold?: boolean;
}

const TONE = {
  plain: {},
  dim: { dim: true },
  good: { color: "green" },
  warn: { color: "yellow" },
  bad: { color: "red" },
  accent: { color: "cyan" },
  title: { bold: true },
} satisfies Record<ConsoleTone, ToneStyle>;

function Line({ line }: { line: ConsoleLine }): React.ReactElement {
  const tone: ToneStyle = TONE[line.tone];
  return (
    <Text wrap="truncate-end" color={tone.color} dimColor={tone.dim === true} bold={tone.bold === true}>
      {line.text === "" ? " " : line.text}
    </Text>
  );
}

const NOT_RUN: DoctorInput = { phase: "not-run", view: null, error: null };

/** A read that throws becomes a read that failed, with its reason: the screen stays up. */
async function settleOverview(r: ConsoleReader): Promise<OverviewInput> {
  try {
    return await r.overview();
  } catch (error) {
    return { readAt: Date.now(), facts: null, status: null, census: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function settleDoctor(r: ConsoleReader): Promise<DoctorInput> {
  try {
    return await r.doctor();
  } catch (error) {
    return { phase: "failed", view: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The three views and the picker, with the keys. `onLeave` ends the run. */
export function Console({ app, onLeave }: { app: ConsoleApp; onLeave: () => void }): React.ReactElement {
  const { columns, rows } = useWindowSize();
  const width = Math.max(1, columns);
  const [picking, setPicking] = useState(app.pick !== null);
  const [pickAt, setPickAt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<ConsoleViewId>("overview");
  const [overview, setOverview] = useState<OverviewInput | null>(null);
  const [reading, setReading] = useState(false);
  const [doctor, setDoctor] = useState<DoctorInput>(NOT_RUN);
  const [selected, setSelected] = useState(0);
  const [usageOpen, setUsageOpen] = useState<number | null>(null);
  const [offsets, setOffsets] = useState<Readonly<Record<string, number>>>({});
  // A switch of instance makes every read still in flight stale: its answer is for the other one.
  const generation = useRef(0);
  const doctorBusy = useRef(false);
  const reader = useRef<ConsoleReader | null>(null);

  const runDoctor = (r: ConsoleReader, gen: number): void => {
    if (doctorBusy.current) return;
    doctorBusy.current = true;
    setDoctor((d) => ({ ...d, phase: "running" }));
    // A beat first, so the "runs" line is on screen before the doctor's first probe of a program.
    setTimeout(() => {
      void (async () => {
        const result = await settleDoctor(r);
        doctorBusy.current = false;
        if (gen === generation.current) setDoctor(result);
      })();
    }, 30);
  };

  const readAll = (r: ConsoleReader): void => {
    const gen = generation.current;
    setReading(true);
    void (async () => {
      const result = await settleOverview(r);
      if (gen !== generation.current) return;
      setOverview(result);
      setReading(false);
      runDoctor(r, gen);
    })();
  };

  const open = (instance: string | undefined): void => {
    generation.current += 1;
    reader.current = app.reader(instance);
    setOverview(null);
    setDoctor(NOT_RUN);
    readAll(reader.current);
  };

  useEffect(() => {
    if (app.pick === null) open(undefined);
    // Mount only: a pick opens the instance from the key handler.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const entries = commandEntries(app.commands);
  const oModel = overviewModel(overview);
  const header: ConsoleHeader = picking
    ? { instance: null, state: null, version: null, readAt: null }
    : { ...oModel.header, instance: oModel.header.instance ?? picked, state: reading && overview === null ? "READING" : oModel.header.state };
  const top = headerLines(header, picking ? null : view, width);
  const bodyHeight = Math.max(1, rows - top.length - 1);

  const body: ConsoleLine[] = picking
    ? pickerLines(app.pick ?? [], width, pickAt)
    : view === "overview"
      ? overviewLines(oModel, width, reading)
      : view === "doctor"
        ? doctorLines(doctorModel(doctor), width)
        : usageOpen !== null && entries[usageOpen] !== undefined
          ? usageLines(entries[usageOpen], width)
          : commandsLines(app.commands, width, selected);
  const key = picking ? "pick" : view === "commands" && usageOpen !== null ? "usage" : view;
  const selection = picking ? pickAt : key === "commands" ? selected : null;
  const offset = scrollTo(body, bodyHeight, offsets[key] ?? 0, selection);
  const scroll = (by: number): void => setOffsets((o) => ({ ...o, [key]: scrollTo(body, bodyHeight, (o[key] ?? 0) + by, null) }));

  useInput((input, k) => {
    if (input === "q" || (k.ctrl && input === "c")) {
      onLeave();
      return;
    }
    const up = k.upArrow || input === "k";
    const down = k.downArrow || input === "j";
    if (picking) {
      const names = app.pick ?? [];
      if (up) setPickAt((i) => Math.max(0, i - 1));
      if (down) setPickAt((i) => Math.min(names.length - 1, i + 1));
      if (k.return && names[pickAt] !== undefined) {
        setPicked(names[pickAt]);
        setPicking(false);
        setView("overview");
        open(names[pickAt]);
      }
      return;
    }
    const at = ["1", "2", "3"].indexOf(input);
    const next = at >= 0 ? VIEWS[at] : k.tab ? VIEWS[(VIEWS.indexOf(view) + (k.shift ? VIEWS.length - 1 : 1)) % VIEWS.length] : undefined;
    if (next !== undefined) {
      setView(next);
      setUsageOpen(null);
      return;
    }
    if (input === "r" && reader.current !== null) {
      readAll(reader.current);
      return;
    }
    if (k.escape) {
      if (usageOpen !== null) {
        setUsageOpen(null);
        return;
      }
      if (app.pick !== null) {
        generation.current += 1;
        reader.current = null;
        setPicking(true);
        setOverview(null);
        setDoctor(NOT_RUN);
      }
      return;
    }
    if (view === "commands" && usageOpen === null) {
      if (up) setSelected((i) => Math.max(0, i - 1));
      if (down) setSelected((i) => Math.min(entries.length - 1, i + 1));
      if (k.return) setUsageOpen(selected);
      return;
    }
    if (up) scroll(-1);
    if (down) scroll(1);
    if (k.pageUp) scroll(-bodyHeight);
    if (k.pageDown) scroll(bodyHeight);
  });

  const shown = body.slice(offset, offset + bodyHeight);
  const filler = Array.from({ length: Math.max(0, bodyHeight - shown.length) }, (): ConsoleLine => ({ text: "", tone: "plain" }));
  return (
    <Box flexDirection="column" width={width} height={top.length + bodyHeight + 1}>
      {top.map((l, i) => (
        <Line key={`h${String(i)}`} line={l} />
      ))}
      {[...shown, ...filler].map((l, i) => (
        <Line key={`b${String(i)}`} line={l} />
      ))}
      <Line line={{ text: footerText(width, picking), tone: "dim" }} />
    </Box>
  );
}

// ── The run ──────────────────────────────────────────────────────────────────

const SIGNALS: readonly { readonly name: NodeJS.Signals; readonly code: number }[] = [
  { name: "SIGTERM", code: 15 },
  { name: "SIGHUP", code: 1 },
  { name: "SIGINT", code: 2 },
];

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

/** Swap the `console` methods for no-ops while the screen is up; the returned function puts them back. */
function silenceConsole(): () => void {
  const saved = CONSOLE_METHODS.map((name) => [name, console[name]] as const);
  for (const name of CONSOLE_METHODS) console[name] = () => {};
  return () => {
    for (const [name, fn] of saved) console[name] = fn;
  };
}

/** The two things the run uses of an ink instance. */
export type DrawnScreen = Pick<Instance, "unmount" | "waitUntilExit">;

/**
 * What the run needs from the terminal, behind a seam so a test can fake it: the input stream's end, the
 * drawing on the alternate screen, and the two pieces of state a crash would leave behind.
 */
export interface ConsoleTerminal {
  readonly stdin: Pick<NodeJS.ReadStream, "once" | "off" | "pause">;
  readonly draw: (node: React.ReactElement) => DrawnScreen;
  /** Raw mode off. */
  readonly rawOff: () => void;
  /** The cursor shown. */
  readonly showCursor: () => void;
}

const REAL_TERMINAL: ConsoleTerminal = {
  get stdin() {
    return process.stdin;
  },
  draw: (node) => render(node, { alternateScreen: true, exitOnCtrlC: false, patchConsole: false }),
  rawOff() {
    try {
      if (process.stdin.isTTY === true) process.stdin.setRawMode(false);
    } catch {
      /* a closed terminal has no mode left to restore */
    }
  },
  showCursor() {
    try {
      if (process.stdout.writable) process.stdout.write("\u001B[?25h");
    } catch {
      /* the same */
    }
  },
};

/**
 * Draw the console until the person leaves. Resolves on `q`, Ctrl-C or a closed input; a signal exits the
 * process with 128 and its number after the restore; a thrown error restores and is thrown on to the
 * table, which prints it as one `error:` line on the shell's own screen.
 *
 * ONE restore ({@link restore} below) serves every way out: the `finally` and the signal handlers. It
 * unmounts ink (which leaves the alternate screen; a second unmount does nothing), turns raw mode off and
 * shows the cursor, and each step may run twice without harm.
 */
export async function runConsole(app: ConsoleApp, terminal: ConsoleTerminal = REAL_TERMINAL): Promise<void> {
  const unsilence = silenceConsole();
  let instance: DrawnScreen | null = null;
  const leave = (): void => instance?.unmount();
  const onEnd = (): void => leave();
  const restore = (): void => {
    try {
      leave();
    } catch {
      /* ink gone already: the two steps below still run */
    }
    terminal.rawOff();
    terminal.showCursor();
  };
  const handlers = SIGNALS.map(({ name, code }) => {
    const handler = (): void => {
      restore();
      unsilence();
      process.exit(128 + code);
    };
    return { name, handler };
  });
  try {
    instance = terminal.draw(<Console app={app} onLeave={leave} />);
    // After ink's own `signal-exit` hook, so ink has left the screen when these run.
    for (const { name, handler } of handlers) process.on(name, handler);
    terminal.stdin.once("end", onEnd);
    await instance.waitUntilExit();
  } finally {
    for (const { name, handler } of handlers) process.off(name, handler);
    terminal.stdin.off("end", onEnd);
    try {
      restore();
      terminal.stdin.pause();
    } finally {
      unsilence();
    }
  }
}
