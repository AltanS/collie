// A viewer in front on the real process table (Linux): a small tree of this test's own `sleep` processes,
// named with `exec -a`, read through the real `procProcessTable()` and the real pid probe, and walked by
// `relayedBy`. Placed with a session host that names the viewer, dropped with a shell in between, dropped
// when the host names another pid. Every process is killed in `finally`. No other platform reads `/proc`.

import { describe, expect, test } from "bun:test";

import { procBeaconLiveness, procProcessTable } from "../beacon-io.ts";
import { EDGE_SCHEMA_VERSION, type EdgeRecord } from "../beacon/types.ts";
import { relayedBy, type ProcessTable, type ViewerHosting } from "./relay.ts";

/** A made-up binary name and flag: the walk takes both from the shape, as it takes them from a profile. */
const NAME = "relaywalkagent";
const HOSTING: ViewerHosting = { binary: NAME, hostFlag: "--host-for" };
const ON_LINUX = process.platform === "linux";

/** Wait until the process's argv[0] reads `name` (an `exec -a` has happened), or fail after two seconds. */
async function settled(table: ProcessTable, pid: number, name: string): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if ((await table.row(pid))?.argv0 === name) return;
    await Bun.sleep(20);
  }
  throw new Error(`pid ${String(pid)} never read as ${name}`);
}

/** A viewer: `sleep` whose argv[0] is the binary's name. */
function viewer(): Bun.Subprocess {
  return Bun.spawn(["bash", "-c", `exec -a ${NAME} sleep 30`], { stdout: "ignore", stderr: "ignore" });
}

/**
 * A session host (the binary's name, naming `named` after the flag) whose child, `middle`, starts the writer
 * (`sleep`) and prints its pid. `middle` is either the binary again or a plain shell.
 */
function host(named: number, middle: "binary" | "shell"): Bun.Subprocess<"ignore", "pipe", "ignore"> {
  const child = middle === "binary" ? `(exec -a ${NAME} bash -c 'sleep 30 & echo $!; wait') & wait` : `bash -c 'sleep 30 & echo $!; wait' & wait`;
  return Bun.spawn(["bash", "-c", `exec -a ${NAME} bash -c "$0" ${NAME} ${HOSTING.hostFlag} ${String(named)}`, child], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
}

/** The writer's pid, the first line the host's tree prints. */
async function writerOf(tree: Bun.Subprocess<"ignore", "pipe", "ignore">): Promise<number> {
  const reader = tree.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const pid = Number(text.trim());
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error(`no writer pid in ${JSON.stringify(text)}`);
  return pid;
}

async function edgeOf(pid: number): Promise<EdgeRecord> {
  const start = await procBeaconLiveness().startTimeOf(pid);
  if (start === null) throw new Error(`no start time for ${String(pid)}`);
  return { schemaVersion: EDGE_SCHEMA_VERSION, harness: "-", event: "Stop", detail: null, pid, pidStartTime: start, markers: [], at: Date.now(), promptHash: null };
}

function killAll(pids: readonly (number | null | undefined)[]): void {
  for (const pid of pids) {
    if (pid === null || pid === undefined) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

describe("a viewer in front on the real process table", () => {
  test.skipIf(!ON_LINUX)("placed under a host that names the viewer; dropped with a shell between; dropped when the host names another pid", async () => {
    const table = procProcessTable();
    const started: (number | null | undefined)[] = [];
    try {
      const first = viewer();
      started.push(first.pid);
      const second = viewer();
      started.push(second.pid);
      await settled(table, first.pid, NAME);
      await settled(table, second.pid, NAME);

      const hosted = host(first.pid, "binary");
      started.push(hosted.pid);
      const writer = await writerOf(hosted);
      started.push(writer);
      // The writer's pid is printed before its exec may be done; mid-exec its command line reads empty.
      await settled(table, writer, "sleep");
      started.push((await table.row(writer))?.ppid);
      await settled(table, hosted.pid, NAME);
      const edge = await edgeOf(writer);
      expect(await relayedBy(edge, [first.pid], table, HOSTING)).toBe(first.pid);
      // The host names the first viewer; the second one in front is another pane's.
      expect(await relayedBy(edge, [second.pid], table, HOSTING)).toBeNull();

      const nested = host(first.pid, "shell");
      started.push(nested.pid);
      const nestedWriter = await writerOf(nested);
      started.push(nestedWriter);
      await settled(table, nestedWriter, "sleep");
      started.push((await table.row(nestedWriter))?.ppid);
      await settled(table, nested.pid, NAME);
      expect(await relayedBy(await edgeOf(nestedWriter), [first.pid], table, HOSTING)).toBeNull();
    } finally {
      killAll(started);
    }
  });
});
