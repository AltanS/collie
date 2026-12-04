import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { clientSnapshotBody } from "./api/pane-reach.ts";
import { wireEvent } from "./api/event-wire.ts";
import type { AuditEntry } from "./audit.ts";
import { maskForwardedAnswer } from "./crew/mask.ts";
import { parsePeerSnapshot } from "./crew/merge.ts";
import { EventBus } from "./events/bus.ts";
import { attachSessionSource } from "./events/sources.ts";
import type { JsonObject } from "./json.ts";
import { localSnapshotView } from "./local-key.ts";
import { clipboardAnswer } from "./pane-clipboard.ts";
import { ProgramNotifier } from "./pane-notify.ts";
import { ALL, pane, rig } from "./pane-signals.rig.ts";
import type { PushMessage } from "./push.ts";
import { StateEngine } from "./state-engine.ts";
import { toPaneWire } from "./types.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

// THE CANARY (ADR 0206, the lead's proof): a marker word planted in a program's notification and in a copy reaches
// the places it is for (the push, and the clipboard route for a device) and NO other: no console line, no bus event,
// no audit line, no snapshot body for a device or for a client token at any level, and no crew answer but the
// masked copy route. Receipts and trouble rows are proven by source: no pane-signal file can reach them.

const NOTE_MARKER = "CANARYNOTE7Q";
const COPY_MARKER = "CANARYCOPY9Z";

let lines: string[] = [];
const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };

beforeEach(() => {
  lines = [];
  const take = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  console.log = take;
  console.info = take;
  console.warn = take;
  console.error = take;
  console.debug = take;
});

afterEach(() => {
  Object.assign(console, saved);
});

async function flow() {
  const pushes: PushMessage[] = [];
  const audits: AuditEntry[] = [];
  const notifier = new ProgramNotifier({
    push: { send: (msg) => void pushes.push(msg) },
    mute: { isMuted: () => false },
    herdTag: "collie:herd",
    enabled: () => true,
    nameOf: () => "build",
    // `p` holds an agent Collie tracks: its own push covers it, so a program push from it is dropped.
    isAgentPane: (paneId) => paneId === "p",
    now: () => 0,
  });
  const r = rig(ALL, { onNotification: (paneId, title, body) => void notifier.notify(paneId, title, body), onBell: () => undefined });
  r.inner.snap = {
    panes: [pane("p", { agent: "claude", status: "working" }), pane("q")],
    spaces: [{ spaceId: "s", number: 1, label: "s", focused: false, activeTabId: "t", tabCount: 1, paneCount: 2 }],
    tabs: [],
  };
  const engine = new StateEngine(r.adapter, 1500);
  const bus = new EventBus({ machine: () => "m_k3x9q2w7ab", bootId: "boot1", now: () => 0 });
  const head = bus.head();
  attachSessionSource({ engine, muxSession: "default", machine: () => "m_k3x9q2w7ab", listed: () => true, instanceOf: () => "ab12", publish: (input) => void bus.publish(input) });
  await engine["poll"]();

  r.send("q", { kind: "notification", title: `Title ${NOTE_MARKER}`, body: `body ${NOTE_MARKER}` });
  r.send("p", { kind: "notification", title: "", body: `only ${NOTE_MARKER}` });
  r.send("q", { kind: "clipboard", text: `copied ${COPY_MARKER}` });
  r.send("q", { kind: "progress", state: "set", value: 30 });
  r.send("q", { kind: "bell" });
  r.inner.snap = { ...r.inner.snap, panes: [pane("p", { agent: "claude", status: "done" }), pane("q")] };
  await engine["poll"]();

  const now = engine.current();
  const device: JsonObject = parseJsonObject(
    JSON.stringify({ agents: now.agents.map((v) => toPaneWire(v, () => false)), shellPanes: now.shellPanes.map((v) => toPaneWire(v, () => false)), workspaces: now.workspaces }),
  )!;
  const events = bus.since(head).events.map((event) => JSON.stringify(wireEvent(event)));
  const mark = now.shellPanes.find((v) => v.paneId === "q")?.clipboard;
  const route = clipboardAnswer({ signals: r.store, audit: { record: (entry) => void audits.push(entry) }, redact: true }, { paneId: "q", session: "default", device: "phone", body: { id: mark?.id ?? "" } });
  return { pushes, audits, device, events, route, mark };
}

describe("the marker reaches only the push and the copy route", () => {
  test("the push carries the notification's words, once each; the copy route carries the copy", async () => {
    const { pushes, route } = await flow();
    expect(pushes.map((m) => m.body)).toEqual([`Title ${NOTE_MARKER}: body ${NOTE_MARKER}`]);
    expect(route).toEqual({ status: 200, body: { text: `copied ${COPY_MARKER}`, lines: 1 } });
  });

  test("no console line holds either marker", async () => {
    await flow();
    expect(lines.join("\n")).not.toContain(NOTE_MARKER);
    expect(lines.join("\n")).not.toContain(COPY_MARKER);
  });

  test("no bus event holds either marker, and the events of the turn were published", async () => {
    const { events } = await flow();
    expect(events.length).toBeGreaterThan(0);
    expect(events.join("\n")).not.toMatch(new RegExp(`${NOTE_MARKER}|${COPY_MARKER}`));
  });

  test("no audit line holds either marker: the copy's line names its id and size", async () => {
    const { audits, mark } = await flow();
    expect(audits).toEqual([{ action: "pane.clipboard", paneId: "q", session: "default", device: "phone", detail: { copyId: mark!.id, bytes: 19 } }]);
    expect(JSON.stringify(audits)).not.toMatch(new RegExp(`${NOTE_MARKER}|${COPY_MARKER}`));
  });

  test("no snapshot body holds either marker: a device, an owner or read token, a see token", async () => {
    const { device, mark } = await flow();
    const bodies = { device, read: clientSnapshotBody(device), see: localSnapshotView(device) };
    for (const [who, body] of Object.entries(bodies)) {
      const text = JSON.stringify(body);
      expect(text, who).not.toContain(NOTE_MARKER);
      expect(text, who).not.toContain(COPY_MARKER);
    }
    // The device sees THAT there is a copy; no client token does.
    expect(JSON.stringify(device)).toContain(mark!.id);
    expect(JSON.stringify(bodies.read)).not.toContain(mark!.id);
    expect(JSON.stringify(bodies.see)).not.toContain(mark!.id);
    // A `see` token still sees progress and the bell; a `read` token the same.
    const seeRows = bodies.see.shellPanes;
    const seeRow = Array.isArray(seeRows) ? seeRows.map((row) => asJsonObject(row)).find((row) => row?.paneId === "q") : undefined;
    expect(seeRow?.paneProgress).toEqual({ state: "set", value: 30 });
  });

  test("a member's body with the markers planted in its signal fields reaches the lead's merge without them", () => {
    const parsed = parsePeerSnapshot({
      sessions: [],
      agents: [],
      shellPanes: [
        {
          paneId: "q",
          workspaceId: "s",
          workspaceLabel: "s",
          workspaceNumber: 1,
          tabId: "t",
          agent: "shell",
          status: "unknown",
          cwd: "/w",
          focused: false,
          paneProgress: { state: "set", value: 1, note: NOTE_MARKER },
          ports: [{ port: 3000, url: `http://${COPY_MARKER.toLowerCase()}.example:3000/x`, name: NOTE_MARKER }],
          clipboard: { id: "abc", bytes: 1, at: 1, text: COPY_MARKER },
        },
      ],
    });
    const text = JSON.stringify(parsed);
    expect(text).not.toContain(NOTE_MARKER);
    expect(text.toLowerCase()).not.toContain(COPY_MARKER.toLowerCase());
  });

  test("the lead's mask on a member's copy answer keeps the copy and nothing else", () => {
    expect(maskForwardedAnswer("clipboard", JSON.stringify({ text: COPY_MARKER, note: NOTE_MARKER }))).toBeNull();
  });
});

describe("receipts, trouble rows and logs are out of reach by source", () => {
  const files = ["pane-signals-store.ts", "pane-signals-mux.ts", "pane-notify.ts", "pane-clipboard.ts", "pane-signals-wire.ts", "link-host.ts"];

  test("no pane-signal file logs, writes a receipt or a trouble row", () => {
    for (const file of files) {
      // The code alone: a comment may name what the file does NOT do.
      const code = readFileSync(join(import.meta.dir, file), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(?:\/\/|\*|\/\*\*)/.test(line))
        .join("\n");
      expect(code, file).not.toMatch(/console\.|telemetry|receipt|trouble|appendFile|writeFile|node:fs/);
    }
  });
});
