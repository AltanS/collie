// THE LOCAL DOOR'S SELF-CHECK CHILD (ADR 0181, round 2 of the review, 2026-11-24).
//
// The door stands on one reading: the peer the kernel recorded for an accepted socket's fd. A check that
// connects from the bridge itself cannot fail on a wrong fd (the listener's own, a dup), because every
// socket of the bridge names the bridge. So the check runs in ANOTHER process: the bridge spawns this
// build's own CLI in a hidden mode, `collie _door-probe <socket>` (the running binary when compiled, Bun
// and `cli/main.ts` from source: bridge/root.ts `collieSelfCommand`), which connects and sends one real
// `GET /api/health` through the whole path (`Bun.listen`, the Duplex, `node:http`, `doorFetch`). The
// door opens only when the reading named the CHILD's pid and this uid (listener.ts), the answer was 200,
// and the health body's `caller.pid` is the child's own pid, which the child checks and reports.

import { asJsonNumber, asJsonObject, asJsonString, parseJson } from "../../web/src/lib/json.ts";
import { collieSelfCommand } from "../root.ts";

/** The hidden verb. */
export const DOOR_PROBE_VERB = "_door-probe";
/** The label the probe sends, so the log names it. */
export const DOOR_PROBE_LABEL = "door-self-check";
/** How long the child may take, start included. */
export const DOOR_PROBE_TIMEOUT_MS = 10_000;

/** What the child reports on its one stdout line. */
export interface DoorProbeReport {
  readonly status: number | null;
  /** The pid the door's health body named as its caller. */
  readonly callerPid: number | null;
  /** The child's own pid. */
  readonly pid: number;
  readonly error: string | null;
}

/** A spawned probe: its pid (known before it can connect) and its report. */
export interface DoorProbeChild {
  readonly pid: number;
  readonly report: Promise<DoorProbeReport>;
  kill(): void;
}

/** The child side: one health request on `socketPath`, one JSON line out; exit 0 only on a clean pass. */
export async function runDoorProbe(socketPath: string | undefined, out: (line: string) => void): Promise<number> {
  const report: DoorProbeReport = await (async () => {
    if (socketPath === undefined || socketPath === "") return { status: null, callerPid: null, pid: process.pid, error: "no socket path" };
    try {
      // SAFETY: `unix` is Bun's own fetch option, missing from the DOM type of RequestInit; Bun reads it.
      const init = { unix: socketPath, headers: { "collie-caller": DOOR_PROBE_LABEL }, signal: AbortSignal.timeout(DOOR_PROBE_TIMEOUT_MS) } as RequestInit;
      const res = await fetch("http://door/api/health", init);
      const body = asJsonObject(parseJson(await res.text()));
      const callerPid = asJsonNumber(asJsonObject(body?.caller)?.pid) ?? null;
      return { status: res.status, callerPid, pid: process.pid, error: null };
    } catch (err) {
      return { status: null, callerPid: null, pid: process.pid, error: err instanceof Error ? err.message : String(err) };
    }
  })();
  out(JSON.stringify(report));
  return report.status === 200 && report.callerPid === report.pid ? 0 : 1;
}

/** Read the child's report line. */
export function parseDoorProbeReport(text: string): DoorProbeReport | null {
  const line = text.trim().split("\n").pop() ?? "";
  const doc = asJsonObject(parseJson(line));
  const pid = asJsonNumber(doc?.pid);
  if (doc === undefined || pid === undefined) return null;
  const status = asJsonNumber(doc.status) ?? null;
  const callerPid = asJsonNumber(doc.callerPid) ?? null;
  const error = asJsonString(doc.error) ?? null;
  return { status, callerPid, pid, error };
}

/** The parent side: spawn this build's CLI in probe mode against `socketPath`. */
export function spawnDoorProbe(socketPath: string, self: readonly string[] = collieSelfCommand()): DoorProbeChild {
  const child = Bun.spawn([...self, DOOR_PROBE_VERB, socketPath], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), DOOR_PROBE_TIMEOUT_MS + 2000);
  const report = (async (): Promise<DoorProbeReport> => {
    const text = await new Response(child.stdout).text();
    await child.exited;
    clearTimeout(timer);
    return parseDoorProbeReport(text) ?? { status: null, callerPid: null, pid: child.pid, error: `the probe printed no report (exit ${String(child.exitCode)})` };
  })();
  return { pid: child.pid, report, kill: () => child.kill() };
}
