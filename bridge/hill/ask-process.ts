// Whether the process that last named an ask's conversation still runs (.adr/0180, "Keep, mark ended").
// The decider (ask-ended.ts) needs the answer synchronously, inside the sweep and an answer's claim, but
// the machine's reading (beacon/reader.ts `BeaconLiveness.startTimeOf`) is asynchronous. So this keeps
// the last reading per process and starts a new one when it is old:
//
// - A process seen running (a reading, or a hook edge it just wrote) reads `true` for
//   {@link ASK_PROCESS_FRESH_MS}; after that it reads `null` (unknown) until a new reading lands.
// - A process found gone reads `false` for good: a pid with that start time never runs again.
// - A process never read reads `null`, and its first reading starts.
//
// Unknown is never proof (the decider then keeps an ask muted, never closes it), so a reading that is
// late only delays a restore or a close by one sweep.

import type { BeaconLiveness } from "../beacon/reader.ts";
import type { AskProcess } from "./ask-stamps.ts";

/** How long a reading that saw the process running stands. The sweep asks every 15 s, so a live one stays fresh. */
export const ASK_PROCESS_FRESH_MS = 30_000;
/** A reading older than this starts a new one when asked. */
const ASK_PROCESS_REREAD_MS = 10_000;
/** How many processes it keeps; the oldest goes first. */
const ASK_PROCESS_MAX = 512;

interface Reading {
  readonly alive: boolean;
  readonly at: number;
}

function keyOf(process: AskProcess): string {
  return `${String(process.pid)}:${String(process.startTime)}`;
}

export class AskProcessLiveness {
  private readonly readings = new Map<string, Reading>();
  private readonly reading = new Set<string>();

  constructor(
    private readonly liveness: BeaconLiveness,
    private readonly now: () => number = Date.now,
  ) {}

  /** True, false, or null (unknown). Starts a new reading when the last one is old. Never throws. */
  alive(process: AskProcess): boolean | null {
    const key = keyOf(process);
    const last = this.readings.get(key);
    const now = this.now();
    if (last?.alive === false) return false;
    if (last === undefined || now - last.at >= ASK_PROCESS_REREAD_MS) this.read(process, key);
    if (last === undefined || now - last.at >= ASK_PROCESS_FRESH_MS) return null;
    return true;
  }

  /** The process wrote a hook edge just now: it runs. */
  seen(process: AskProcess): void {
    const key = keyOf(process);
    if (this.readings.get(key)?.alive === false) return;
    this.keep(key, { alive: true, at: this.now() });
  }

  /** Every reading in flight settled, for a test. */
  async settled(): Promise<void> {
    while (this.reading.size > 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }

  private read(process: AskProcess, key: string): void {
    if (this.reading.has(key)) return;
    this.reading.add(key);
    void this.liveness
      .startTimeOf(process.pid)
      .then(
        (start) => {
          if (this.readings.get(key)?.alive !== false) this.keep(key, { alive: start === process.startTime, at: this.now() });
          return undefined;
        },
        () => undefined,
      )
      .finally(() => this.reading.delete(key));
  }

  private keep(key: string, reading: Reading): void {
    this.readings.delete(key);
    this.readings.set(key, reading);
    while (this.readings.size > ASK_PROCESS_MAX) {
      const oldest = this.readings.keys().next();
      if (oldest.done === true) break;
      this.readings.delete(oldest.value);
    }
  }
}
