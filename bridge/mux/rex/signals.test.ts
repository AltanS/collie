import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonObject } from "../../json.ts";
import type { PaneSignal } from "../pane-signals.ts";
import type { MuxWatchOptions } from "../types.ts";
import { RexMux } from "./adapter.ts";
import type { RexExec, RexRunResult, RexStreamClient, RexStreamHandlers } from "./exec.ts";
import { parseClipboardPart, parseEvent, parsePorts, parseSignal, PORT_LIST_MAX } from "./protocol.ts";
import { RexWatch, type WatchClock, type WatchTimer } from "./watch.ts";

// Every line of captures/pane-signals.jsonl is what `rex events --all --json` printed on rex 0.0.1795116584
// (API revision 19), Linux, on 2026-12-04, in a lab session with made-up content. Pids, the user and the
// folders in `processes` are replaced; long texts are cut and say so. The notes of the probe are in ADR 0206.
const CAPTURE = readFileSync(join(import.meta.dir, "captures", "pane-signals.jsonl"), "utf8").trim().split("\n");

const BLOCK = "block:01a23fe8-1111-7090-a984-57cddae4822c";

function blockEvent(name: string, payload: JsonObject, creator = "com.superlogical.terminal"): string {
  return JSON.stringify({
    type: "session_event",
    payload: { session_id: "session:1", event: { type: "block_event", payload: { block_id: BLOCK, creator_name: creator, name, payload } } },
  });
}

function signalsOf(lines: readonly string[]): PaneSignal[] {
  return lines.flatMap((line) => {
    const event = parseEvent(line);
    return event?.kind === "signal" ? [event.signal] : [];
  });
}

describe("the captured stream reads as pane signals", () => {
  const signals = signalsOf(CAPTURE);
  const count = (kind: PaneSignal["kind"]) => signals.filter((s) => s.kind === kind).length;

  test("every kind arrives, and the dropped notifications are the empty one and the stray progress state", () => {
    // 19 notification lines in the capture: one empty (OSC 9 with nothing) and one `4;7;5` are dropped.
    expect(count("notification")).toBe(17);
    expect(count("bell")).toBe(9);
    expect(count("progress")).toBe(16);
    expect(count("ports")).toBe(5);
    expect(count("clipboard")).toBe(23);
  });

  test("a notification keeps the program's two texts raw: cleaning is the bridge's, never the parser's", () => {
    const first = signals.find((s) => s.kind === "notification");
    expect(first).toEqual({ kind: "notification", title: "", body: "lab note one" });
    const bidi = signals.find((s) => s.kind === "notification" && s.title.startsWith("Bidi"));
    expect(bidi?.kind === "notification" && bidi.body.includes("‮")).toBe(true);
  });

  test("progress: each state, a number only where the program gave one, and remove", () => {
    const progress = signals.filter((s): s is Extract<PaneSignal, { kind: "progress" }> => s.kind === "progress");
    expect(progress.slice(0, 6)).toEqual([
      { kind: "progress", state: "set", value: 40 },
      { kind: "progress", state: "indeterminate" },
      { kind: "progress", state: "pause", value: 55 },
      { kind: "progress", state: "error", value: 70 },
      { kind: "progress", state: "error" },
      { kind: "progress", state: "remove" },
    ]);
  });

  test("ports: the port and the address, the pid for the bridge's own filter, and never a process", () => {
    const ports = signals.filter((s): s is Extract<PaneSignal, { kind: "ports" }> => s.kind === "ports");
    expect(ports[0]?.ports.map((p) => [p.port, p.address])).toEqual([
      [20411, "127.0.0.1"],
      [20412, "0.0.0.0"],
      [20413, "::1"],
      [20414, "::"],
    ]);
    expect(ports[0]?.ports.every((p) => p.pid !== undefined && p.pid > 0)).toBe(true);
    expect(JSON.stringify(ports)).not.toContain("python");
    expect(JSON.stringify(ports)).not.toContain("<user>");
    // The last port closed: an empty list. The block's program exited: `unsupported`, empty.
    expect(ports[2]).toEqual({ kind: "ports", status: "ok", ports: [] });
    expect(ports.at(-1)).toEqual({ kind: "ports", status: "unsupported", ports: [] });
  });

  test("a copy: the text and the rex id when it fit, only the id and the size when it did not", () => {
    const copies = signals.filter((s): s is Extract<PaneSignal, { kind: "clipboard" }> => s.kind === "clipboard");
    expect(copies[0]).toEqual({ kind: "clipboard", text: "lab copy", bytes: 8, ref: 1 });
    expect(copies.find((c) => c.ref === 7)).toEqual({ kind: "clipboard", bytes: 65536, ref: 7 });
  });
});

describe("a signal's payload, read defensively", () => {
  test("a notification with an empty title whose body starts `4;` is a stray progress report, dropped", () => {
    expect(parseSignal("desktop_notification", { title: "", body: "4;7;5" })).toBeNull();
    // With a title it is words a program chose, and stays.
    expect(parseSignal("desktop_notification", { title: "T", body: "4;7;5" })).toEqual({ kind: "notification", title: "T", body: "4;7;5" });
  });

  test("an empty or blank notification is dropped, and one past the raw cap is not read at all", () => {
    expect(parseSignal("desktop_notification", { title: "", body: "" })).toBeNull();
    expect(parseSignal("desktop_notification", { title: " ", body: "  " })).toBeNull();
    expect(parseSignal("desktop_notification", { title: "", body: "x".repeat(8193) })).toBeNull();
  });

  test("progress: an unknown state is dropped, a number is clamped to 100, and indeterminate carries none", () => {
    expect(parseSignal("progress_report", { state: "spinning" })).toBeNull();
    expect(parseSignal("progress_report", { state: "set", progress: 255 })).toEqual({ kind: "progress", state: "set", value: 100 });
    expect(parseSignal("progress_report", { state: "set", progress: -1 })).toEqual({ kind: "progress", state: "set" });
    expect(parseSignal("progress_report", { state: "indeterminate", progress: 40 })).toEqual({ kind: "progress", state: "indeterminate" });
    expect(parseSignal("progress_report", { state: "set", progress: null })).toEqual({ kind: "progress", state: "set" });
  });

  test("ports: an unknown status reads as partial, an unknown protocol and a bad port are skipped, the list is capped", () => {
    expect(parseSignal("ports_changed", { status: "maybe", ports: [] })).toEqual({ kind: "ports", status: "partial", ports: [] });
    const mixed = parseSignal("ports_changed", {
      status: "ok",
      ports: [
        { port: 3000, address: "::", protocol: "tcp", first_seen_at: "x", future_field: 1 },
        { port: 53, address: "0.0.0.0", protocol: "udp" },
        { port: 0, address: "0.0.0.0", protocol: "tcp" },
        { port: 70000, address: "0.0.0.0", protocol: "tcp" },
        { port: 8080, address: "", protocol: "tcp" },
      ],
    });
    expect(mixed).toEqual({ kind: "ports", status: "ok", ports: [{ port: 3000, address: "::" }] });
    const many = Array.from({ length: PORT_LIST_MAX + 50 }, (_, i) => ({ port: 1000 + i, address: "127.0.0.1", protocol: "tcp" }));
    const capped = parseSignal("ports_changed", { status: "ok", ports: many });
    expect(capped?.kind === "ports" && capped.ports.length).toBe(PORT_LIST_MAX);
  });

  test("a copy with no id and no size (an older server) still reads, and an empty copy is none", () => {
    expect(parseSignal("clipboard_written", { text: "older" })).toEqual({ kind: "clipboard", text: "older" });
    expect(parseSignal("clipboard_written", { text: "" })).toBeNull();
    expect(parseSignal("clipboard_written", {})).toBeNull();
    expect(parseSignal("clipboard_written", { bytes: 0, id: 3 })).toBeNull();
    expect(parseSignal("clipboard_written", { bytes: 70000 })).toBeNull();
  });

  test("a block event from a block that is not a terminal, or a name rex adds later, is no signal", () => {
    expect(parseEvent(blockEvent("bell", {}, "com.example.other"))).toEqual({ kind: "ignored" });
    expect(parseEvent(blockEvent("future_event", {}))).toEqual({ kind: "ignored" });
    expect(parseEvent(blockEvent("bell", {}))).toEqual({ kind: "signal", blockId: BLOCK, signal: { kind: "bell" } });
  });
});

describe("the two method answers", () => {
  test("`ports` reads like the event, and `processes` is never read", () => {
    const answer = JSON.stringify({
      status: "ok",
      ports: [{ port: 20412, address: "0.0.0.0", protocol: "tcp", first_seen_at: "2026-12-04T07:18:20Z", pid: 4001 }],
      processes: [{ pid: 4001, user_id: 1000, user: "<user>", name: "python3.14", cwd: "/home/<user>/lab" }],
    });
    expect(parsePorts(answer)).toEqual({ status: "ok", ports: [{ port: 20412, address: "0.0.0.0", pid: 4001 }] });
  });

  test("`clipboard_read` needs its data and its total", () => {
    expect(parseClipboardPart(JSON.stringify({ id: 1, data: "lab", total: 3, eof: true }))).toEqual({ data: "lab", total: 3, eof: true });
    expect(() => parseClipboardPart(JSON.stringify({ id: 1, total: 3 }))).toThrow();
    expect(() => parseClipboardPart(JSON.stringify({ id: 1, data: "x" }))).toThrow();
  });
});

/** A rex whose census answers no sessions, and whose `block call` answers what the test set. */
class ScriptedRex implements RexExec {
  readonly streams: RexStreamHandlers[] = [];
  readonly calls: string[][] = [];
  constructor(private readonly answer: (args: readonly string[]) => RexRunResult) {}
  run(args: readonly string[]): Promise<RexRunResult> {
    this.calls.push([...args]);
    if (args[0] === "ls") return Promise.resolve({ code: 0, stdout: JSON.stringify({ sessions: [] }), stderr: "" });
    return Promise.resolve(this.answer(args));
  }
  events(handlers: RexStreamHandlers): RexStreamClient {
    this.streams.push(handlers);
    return { kill: () => undefined };
  }
}

const HELD: WatchClock = {
  setInterval: (): WatchTimer => setTimeout(() => undefined, 0),
  clearInterval: (handle) => clearTimeout(handle),
};

describe("the watch hands a signal on, and only to a caller that asked", () => {
  test("a signal reaches onPaneSignal with the block id; it is no pane change", () => {
    const rex = new ScriptedRex(() => ({ code: 0, stdout: "{}", stderr: "" }));
    const got: [string, PaneSignal][] = [];
    const changed: string[] = [];
    const options: MuxWatchOptions = {
      panes: [],
      onUp: () => undefined,
      onDown: () => undefined,
      onTopologyChange: () => undefined,
      onPaneChange: (id) => void changed.push(id),
      onPaneSignal: (id, signal) => void got.push([id, signal]),
    };
    const watch = new RexWatch(rex, options, HELD);
    for (const line of CAPTURE.slice(0, 3)) rex.streams[0]!.onLine(line);
    watch.close();
    expect(got.map(([, s]) => s.kind)).toEqual(["notification", "notification", "notification"]);
    expect(changed).toEqual([]);
  });

  test("a caller with no onPaneSignal sees nothing new: the signal is dropped", () => {
    const rex = new ScriptedRex(() => ({ code: 0, stdout: "{}", stderr: "" }));
    let topology = 0;
    const watch = new RexWatch(rex, { panes: [], onUp: () => undefined, onDown: () => undefined, onTopologyChange: () => void (topology += 1), onPaneChange: () => undefined }, HELD);
    expect(() => rex.streams[0]!.onLine(blockEvent("bell", {}))).not.toThrow();
    watch.close();
    expect(topology).toBe(0);
  });
});

describe("the adapter's two reads", () => {
  test("it declares every signal kind", () => {
    const adapter = new RexMux(new ScriptedRex(() => ({ code: 0, stdout: "{}", stderr: "" })));
    expect(adapter.capabilities.paneSignals).toEqual(["bell", "notification", "progress", "ports", "clipboard"]);
  });

  test("readPorts calls `block call ports` on the block", async () => {
    const rex = new ScriptedRex(() => ({ code: 0, stdout: JSON.stringify({ status: "ok", ports: [{ port: 3000, address: "::", protocol: "tcp" }], processes: [] }), stderr: "" }));
    const adapter = new RexMux(rex);
    const read = await adapter.readPorts(BLOCK);
    expect(read).toEqual({ ok: true, value: { status: "ok", ports: [{ port: 3000, address: "::" }] } });
    expect(rex.calls.at(-1)).toEqual(["block", "call", "-b", BLOCK, "ports"]);
  });

  test("readClipboard reads part by part until the end, moving the offset by the bytes it got", async () => {
    const text = "ä".repeat(3000);
    const rex = new ScriptedRex((args) => {
      // SAFETY: the adapter writes this argument itself, as `JSON.stringify({ id, offset, max_bytes })`.
      const asked = JSON.parse(args[5] ?? "{}") as { offset: number };
      const bytes = Buffer.from(text, "utf8");
      const part = bytes.subarray(asked.offset, asked.offset + 4000).toString("utf8");
      const eof = asked.offset + Buffer.byteLength(part, "utf8") >= bytes.length;
      return { code: 0, stdout: JSON.stringify({ id: 9, data: part, total: bytes.length, eof }), stderr: "" };
    });
    const adapter = new RexMux(rex);
    const read = await adapter.readClipboard(BLOCK, 9, 256 * 1024);
    expect(read.ok && read.value.text).toBe(text);
    expect(read.ok && read.value.total).toBe(6000);
    expect(rex.calls.filter((c) => c[3] === BLOCK && c[4] === "clipboard_read").length).toBe(2);
  });

  test("a copy rex no longer keeps answers gone", async () => {
    const rex = new ScriptedRex(() => ({ code: 1, stdout: "", stderr: 'Error: stream response "control-4" failed: not found: clipboard write 1 (status=404 code=not_found)' }));
    const adapter = new RexMux(rex);
    const read = await adapter.readClipboard(BLOCK, 1, 1024);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.reason).toBe("gone");
  });
});
