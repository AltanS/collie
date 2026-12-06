// `collie console` (M116 spec 03): the gate, then the screen. Read only.
//
// The verb checks its words, then the gate (`cli/console-gate.ts`), and only then loads the drawing code,
// through the same lazy door as every other terminal view (`cli/render.ts` `loadUi`). A refusal is one
// sentence on stderr and exit 4, and loads no ink.
//
// The reads behind the three views are the ones `collie status` and `collie doctor` already make, built
// here with an `Io` that drops every line: while the screen is up nothing else may write to the terminal.

import type { DoctorView, Ui } from "./render.ts";
import { DEFAULT_COLUMNS } from "./render.ts";
import { consoleGate, type ConsoleGateFacts, refusedBeforePane } from "./console-gate.ts";
import type { CommandGroup, DoctorInput, OverviewInput } from "./console-model.ts";
import { gatherCensus } from "./census.ts";
import { lifecycleDeps } from "./deps.ts";
import { cmdDoctor, doctorDeps } from "./doctor.ts";
import { EXIT, type Io } from "./io.ts";
import type { CrewFetch } from "../bridge/crew/peer-client.ts";
import { statusFacts, statusView } from "./lifecycle.ts";
import { waitReady } from "./sys.ts";
import type { PaneKind } from "./walky.ts";

/** What `collie console --help` prints. */
export const CONSOLE_USAGE: readonly string[] = [
  "usage: collie console [--instance <name>]",
  "",
  "  A screen in the terminal for a person, read only and experimental: the service of one instance,",
  "  the doctor's findings with the command for each, and every verb with its usage.",
  "  Keys: 1 2 3 or Tab switch views, arrows or j/k move, Enter shows a usage, Esc goes back,",
  "  r reads again, q or Ctrl-C leaves. It runs no command and changes nothing.",
  "  It opens only on a terminal, not in CI, not with --plain, not with TERM set to dumb, and not in a pane",
  "  where an agent works; then it prints one sentence and exits 4.",
];

/** The words the verb takes: none. `--instance` is the table's early flag and never reaches here. */
const NO_WORDS = "error: collie console takes no arguments; give --instance <name> to pick an instance.";

/** The two reads of one instance. Each settles: a failure comes back as a value with its reason. */
export interface ConsoleReader {
  overview(): Promise<OverviewInput>;
  doctor(): Promise<DoctorInput>;
}

/** What the screen is handed once the gate opened. */
export interface ConsoleApp {
  /** The instances to pick from first, or null to open the run's own instance at once. */
  readonly pick: readonly string[] | null;
  /** The reads of one instance; `undefined` is the run's own, as every other verb resolves it. */
  readonly reader: (instance: string | undefined) => ConsoleReader;
  readonly commands: readonly CommandGroup[];
}

export interface ConsoleDeps {
  readonly io: Io;
  /** The gate's facts, read at the edge. The pane is asked separately, and only when the rest pass. */
  readonly facts: Omit<ConsoleGateFacts, "pane">;
  /** What the running bridge says of this pane (`askPanePlace`); a failure reads as `unknown`. */
  readonly pane: () => Promise<PaneKind>;
  /** Built only after the gate opened: the list of instances is a read of the disk. */
  readonly app: () => ConsoleApp;
  /** The drawing code: `loadUi().console`. Null when it cannot draw here. */
  readonly ui: () => Promise<Ui | null>;
}

export async function cmdConsole(deps: ConsoleDeps, args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    deps.io.err(NO_WORDS);
    deps.io.err(CONSOLE_USAGE[0] ?? "");
    return EXIT.USAGE;
  }
  if (refusedBeforePane(deps.facts)) return refuse(deps.io, consoleGate({ ...deps.facts, pane: "unknown" }));
  let pane: PaneKind;
  try {
    pane = await deps.pane();
  } catch {
    // The loose rule: a pane the bridge cannot place is not proven an agent's.
    pane = "unknown";
  }
  const gate = consoleGate({ ...deps.facts, pane });
  if (!gate.open) return refuse(deps.io, gate);
  const ui = await deps.ui();
  if (ui?.console === undefined) return refuse(deps.io, consoleGate({ ...deps.facts, stdoutIsTty: false, pane }));
  await ui.console(deps.app());
  return EXIT.OK;
}

function refuse(io: Io, gate: ReturnType<typeof consoleGate>): number {
  if (gate.open) return EXIT.OK;
  io.err(gate.sentence);
  return EXIT.REFUSED;
}

// ── The real reads ───────────────────────────────────────────────────────────

/** Every line a read would print goes nowhere: the screen is the only writer while it is up. */
const QUIET: Io = { out: () => {}, err: () => {} };

/**
 * How often the overview knocks on the port: three times, 200 ms apart. `collie status` waits up to five
 * seconds for a bridge that is still starting; the console reads again on `r`, so it does not wait.
 */
const READY_ATTEMPTS = 3;

/** The longest one census request may take. A service that does not answer in this time reads as one that gave no answer. */
export const CENSUS_REQUEST_MS = 3000;

/**
 * The census's fetch, with a hard limit: the request is aborted and its promise rejected at `limitMs`, also
 * when the fetch behind it ignores the abort. A rejection is what a silent service already is to the census,
 * so the screen shows its existing "no readable answer" state.
 */
export function limitedFetch(base: CrewFetch = (url, init) => fetch(url, init), limitMs: number = CENSUS_REQUEST_MS): CrewFetch {
  return (url, init) => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ceiling = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stop.abort();
        reject(new Error("the request took too long"));
      }, limitMs);
    });
    const signal = init.signal === undefined || init.signal === null ? stop.signal : AbortSignal.any([init.signal, stop.signal]);
    return Promise.race([base(url, { ...init, signal }), ceiling]).finally(() => clearTimeout(timer));
  };
}

/** Where the keeping `Ui` puts the doctor's table, so the reader can return it. */
interface KeptTable {
  view: DoctorView | null;
}

/**
 * The reads of one instance, as `collie status` and `collie doctor` make them: the same context
 * (`lifecycleDeps`, with the picked instance as `doctor --instance` passes it), the same facts, the same
 * banner, the same census, and the doctor's own function with its own deps. Only the output differs: the
 * banner and the doctor's table come back as values, and every line is dropped.
 */
export function realConsoleReader(instance: string | undefined): ConsoleReader {
  const opts = instance === undefined ? {} : { instance };
  return {
    async overview() {
      const readAt = Date.now();
      try {
        const base = lifecycleDeps(QUIET, null, opts);
        const deps = { ...base, ready: (port: number, host: string) => waitReady(port, host, READY_ATTEMPTS) };
        const facts = await statusFacts(deps);
        const status = await statusView(deps, {}, facts);
        const census = await gatherCensus({ ctx: deps.ctx, files: deps.files, fetch: limitedFetch(), now: () => Date.now() }, { running: facts.running, crew: facts.crew });
        return { readAt, facts, status, census, error: null, home: deps.ctx.home };
      } catch (error) {
        return { readAt, facts: null, status: null, census: null, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async doctor() {
      try {
        const base = lifecycleDeps(QUIET, null, opts);
        const kept: KeptTable = { view: null };
        // The doctor draws through `ui.doctor` when it has one: this one keeps the table instead of drawing it.
        const keep: Ui = {
          doctor: (table) => {
            kept.view = table;
            return Promise.resolve();
          },
          status: () => Promise.resolve(),
          crewMembers: () => Promise.resolve(),
        };
        await cmdDoctor(doctorDeps({ ctx: base.ctx, io: QUIET, exec: base.exec, files: base.files, ui: keep, columns: DEFAULT_COLUMNS }), []);
        const view = kept.view;
        return { phase: view === null ? "failed" : "done", view, error: view === null ? "the doctor gave no findings" : null, home: base.ctx.home };
      } catch (error) {
        return { phase: "failed", view: null, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
