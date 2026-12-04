import { describe, expect, test } from "bun:test";

import { ActivityLedger, coerceActivityFile } from "./activity.ts";
import { withPaneSignals } from "./pane-signals-mux.ts";
import { ALL, pane, rig, SignalAdapter } from "./pane-signals.rig.ts";
import { muxOk } from "./mux/types.ts";
import { NO_TAILNET, PaneSignalStore, panePorts, tailnetOf } from "./pane-signals-store.ts";
import { withPaneActivity } from "./server.ts";
import { StateEngine } from "./state-engine.ts";
import type { AgentView } from "./types.ts";

// The pane signals' store and the wrapper that feeds it (ADR 0206). One fake adapter, one fake clock; each
// rule is driven by signals handed to the watch the wrapper built.

describe("the wrapper", () => {
  test("an adapter that declares no signal is returned as it is", () => {
    const inner = new SignalAdapter([]);
    const store = new PaneSignalStore({ now: () => 0, kinds: [] });
    expect(withPaneSignals(inner, store)).toBe(inner);
  });

  test("the watch it opens has onPaneSignal, and the caller's onDown still runs once", () => {
    const { inner, downs } = rig();
    expect(inner.options?.onPaneSignal).toBeDefined();
    inner.options!.onDown("gone");
    expect(downs).toEqual(["gone"]);
  });

  test("a caller's own onPaneSignal still receives every signal", () => {
    const inner = new SignalAdapter(ALL);
    const store = new PaneSignalStore({ now: () => 0, kinds: ALL });
    const seen: string[] = [];
    withPaneSignals(inner, store).watch({
      panes: [],
      onUp: () => undefined,
      onDown: () => undefined,
      onTopologyChange: () => undefined,
      onPaneChange: () => undefined,
      onPaneSignal: (_id, signal) => void seen.push(signal.kind),
    });
    inner.options!.onPaneSignal!("p", { kind: "bell" });
    expect(seen).toEqual(["bell"]);
  });

  test("a signal of a kind the adapter did not declare is dropped", () => {
    const { send, store } = rig(["bell"]);
    send("p", { kind: "progress", state: "set", value: 10 });
    expect(store.facts("p")).toEqual({});
  });

  test("a pane with no facts is the adapter's own object", async () => {
    const { inner, adapter } = rig();
    const only = pane("p");
    inner.snap = { panes: [only], spaces: [], tabs: [] };
    expect((await adapter.snapshot()).panes[0]).toBe(only);
  });
});

describe("progress", () => {
  test("a report rides on the pane with its state and a whole percent, and a new one replaces it", async () => {
    const { send, paneOf, inner, changed, advance } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "set", value: 40 });
    send("p", { kind: "progress", state: "indeterminate" });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "indeterminate" });
    send("p", { kind: "progress", state: "pause", value: 55 });
    send("p", { kind: "progress", state: "error" });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "error" });
    // The first change poked the pane at once; the three after it in the same window fold into one poke at its end.
    expect(changed).toEqual(["p"]);
    advance(250);
    expect(changed).toEqual(["p", "p"]);
    // A repeat of the same report changes nothing and pokes nothing.
    advance(1000);
    send("p", { kind: "progress", state: "error" });
    expect(changed).toEqual(["p", "p"]);
  });

  test("a value that is no finite number is dropped at the store too; the state stays", () => {
    const { send, store } = rig();
    send("p", { kind: "progress", state: "set", value: Number.NaN });
    expect(store.facts("p").paneProgress).toEqual({ state: "set" });
    send("p", { kind: "progress", state: "pause", value: Number.POSITIVE_INFINITY });
    expect(store.facts("p").paneProgress).toEqual({ state: "pause" });
  });

  test("remove clears it", async () => {
    const { send, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    send("p", { kind: "progress", state: "remove" });
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("15 minutes with no new report clear it; a report just before renews it", async () => {
    const { send, paneOf, inner, advance } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    advance(14 * 60_000);
    send("p", { kind: "progress", state: "set", value: 40 });
    advance(14 * 60_000);
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "set", value: 40 });
    advance(60_001);
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("the watch going down clears it, because a remove may have been missed", async () => {
    const { send, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    inner.options!.onDown("stream ended");
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("a pane that goes takes its report with it, and a new pane of the same id starts with none", async () => {
    const { send, paneOf, inner, adapter } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    inner.snap = { panes: [], spaces: [], tabs: [] };
    await adapter.snapshot();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("the engine carries it onto the pane's row", async () => {
    const { send, inner, adapter } = rig();
    inner.snap = { panes: [pane("p")], spaces: [{ spaceId: "s", number: 1, label: "s", focused: false, activeTabId: "t", tabCount: 1, paneCount: 1 }], tabs: [] };
    send("p", { kind: "progress", state: "pause", value: 55 });
    const engine = new StateEngine(adapter, 1500);
    await engine["poll"]();
    expect(engine.current().shellPanes[0]?.paneProgress).toEqual({ state: "pause", value: 55 });
  });
});

describe("ports", () => {
  const TAILNET = tailnetOf(["machine.example.ts.net", "100.101.2.3", "[fd7a:115c::9]"]);
  const list = (ports: { port: number; address: string; pid?: number }[], status: "ok" | "partial" | "unsupported" = "ok") => ({ kind: "ports" as const, status, ports });

  test("the tailnet facts are read from the hosts list: the dotted name, and the IPs without brackets or ports", () => {
    expect(TAILNET.name).toBe("machine.example.ts.net");
    expect([...TAILNET.addresses].toSorted()).toEqual(["100.101.2.3", "fd7a:115c::9"]);
    expect(tailnetOf(["100.101.2.3:8787", "machine"]).name).toBeUndefined();
    expect(tailnetOf([]).name).toBeUndefined();
  });

  test("a bind on every interface or on a tailnet address gets a link; loopback and a LAN address get none", async () => {
    const { send, paneOf, inner } = rig(ALL, { tailnet: TAILNET });
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", list([
      { port: 8080, address: "127.0.0.1" },
      { port: 3000, address: "0.0.0.0" },
      { port: 5173, address: "::" },
      { port: 9000, address: "100.101.2.3" },
      { port: 9001, address: "fd7a:115c::9" },
      { port: 9002, address: "192.168.1.4" },
    ]));
    expect((await paneOf("p"))?.ports).toEqual([
      { port: 3000, url: "http://machine.example.ts.net:3000" },
      { port: 5173, url: "http://machine.example.ts.net:5173" },
      { port: 8080 },
      { port: 9000, url: "http://machine.example.ts.net:9000" },
      { port: 9001, url: "http://machine.example.ts.net:9001" },
      { port: 9002 },
    ]);
  });

  test("an IPv4 and an IPv6 bind of one port are one row, linked when either is reachable", () => {
    expect(panePorts([{ port: 3000, address: "127.0.0.1" }, { port: 3000, address: "::" }], TAILNET, 1)).toEqual([{ port: 3000, url: "http://machine.example.ts.net:3000" }]);
    expect(panePorts([{ port: 3000, address: "127.0.0.1" }, { port: 3000, address: "::1" }], TAILNET, 1)).toEqual([{ port: 3000 }]);
  });

  test("with no tailnet name, no port gets a link", () => {
    expect(panePorts([{ port: 3000, address: "0.0.0.0" }], NO_TAILNET, 1)).toEqual([{ port: 3000 }]);
  });

  test("a socket of the bridge's own process is never listed", () => {
    expect(panePorts([{ port: 8797, address: "127.0.0.1", pid: 42 }, { port: 3000, address: "127.0.0.1", pid: 7 }], TAILNET, 42)).toEqual([{ port: 3000 }]);
  });

  test("no address, pid or process name reaches the pane", async () => {
    const { send, paneOf, inner } = rig(ALL, { tailnet: TAILNET });
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", list([{ port: 3000, address: "100.101.2.3", pid: 4242 }]));
    const text = JSON.stringify((await paneOf("p"))?.ports);
    expect(text).not.toContain("100.101.2.3");
    expect(text).not.toContain("4242");
  });

  test("a new list replaces the old; an empty list and `unsupported` clear it", async () => {
    const { send, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", list([{ port: 3000, address: "127.0.0.1" }]));
    send("p", list([{ port: 4000, address: "127.0.0.1" }], "partial"));
    expect((await paneOf("p"))?.ports).toEqual([{ port: 4000 }]);
    send("p", list([]));
    expect((await paneOf("p"))?.ports).toBeUndefined();
    send("p", list([{ port: 4000, address: "127.0.0.1" }]));
    send("p", list([{ port: 4000, address: "127.0.0.1" }], "unsupported"));
    expect((await paneOf("p"))?.ports).toBeUndefined();
  });

  test("a pane seen for the first time has its list read once; after the watch goes down, every pane is read again", async () => {
    const { inner, adapter, changed } = rig();
    const asked: string[] = [];
    inner.readPorts = (paneId: string) => {
      asked.push(paneId);
      return Promise.resolve(muxOk({ status: "ok" as const, ports: [{ port: 3000, address: "127.0.0.1" }] }));
    };
    inner.snap = { panes: [pane("p"), pane("q")], spaces: [], tabs: [] };
    await adapter.snapshot();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toEqual(["p", "q"]);
    expect(changed).toEqual(["p", "q"]);
    await adapter.snapshot();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toEqual(["p", "q"]);
    inner.options!.onDown("ended");
    await adapter.snapshot();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toEqual(["p", "q", "p", "q"]);
    expect((await adapter.snapshot()).panes[0]?.ports).toEqual([{ port: 3000 }]);
  });
});

describe("the bell", () => {
  test("a bell from a pane no attached terminal has in front marks it, and pokes it", async () => {
    const rang: string[] = [];
    const { send, inner, adapter, changed } = rig(ALL, { onBell: (id) => void rang.push(id) });
    inner.snap = { panes: [pane("p"), pane("q", { focused: true })], spaces: [], tabs: [] };
    await adapter.snapshot();
    send("p", { kind: "bell" });
    send("q", { kind: "bell" });
    expect(rang).toEqual(["p"]);
    expect(changed.filter((id) => id === "p" || id === "q")).toContain("p");
    expect(changed).not.toContain("q");
  });

  test("focus is read from the newest snapshot: once the terminal moves away, the same pane's bell marks", async () => {
    const rang: string[] = [];
    const { send, inner, adapter } = rig(ALL, { onBell: (id) => void rang.push(id) });
    inner.snap = { panes: [pane("q", { focused: true })], spaces: [], tabs: [] };
    await adapter.snapshot();
    send("q", { kind: "bell" });
    inner.snap = { panes: [pane("q", { focused: false })], spaces: [], tabs: [] };
    await adapter.snapshot();
    send("q", { kind: "bell" });
    expect(rang).toEqual(["q"]);
  });

  test("a quiet pane (quietWhenDone) gets no bell mark and no poke; another pane still does", async () => {
    const rang: string[] = [];
    const quiet = new Set(["p"]);
    const { send, inner, adapter, changed } = rig(ALL, { onBell: (id) => void rang.push(id), quiet: (id) => quiet.has(id) });
    inner.snap = { panes: [pane("p"), pane("q")], spaces: [], tabs: [] };
    await adapter.snapshot();
    changed.length = 0;
    send("p", { kind: "bell" });
    send("q", { kind: "bell" });
    expect(rang).toEqual(["q"]);
    expect(changed).toEqual(["q"]);
    quiet.clear();
    send("p", { kind: "bell" });
    expect(rang).toEqual(["q", "p"]);
  });
});

describe("the ledger's bell stamp", () => {
  const ledger = (clock: { t: number }) => new ActivityLedger({ stateDir: "/nonexistent-collie-lab" }, () => clock.t, 1_000_000);

  test("a bell stamps bellAt past seenAt and leaves activeAt; opening the pane answers it", () => {
    const clock = { t: 1_000 };
    const l = ledger(clock);
    l.ensure("s", "p");
    clock.t = 2_000;
    l.noteBell("s", "p");
    expect(l.get("s", "p")).toEqual({ activeAt: 1_000, seenAt: 1_000, bellAt: 2_000 });
    clock.t = 3_000;
    l.noteSeen("s", "p");
    const after = l.get("s", "p")!;
    expect(after.seenAt).toBeGreaterThanOrEqual(after.bellAt!);
  });

  test("a status change or a hand mark keeps the bell stamp", () => {
    const clock = { t: 1_000 };
    const l = ledger(clock);
    l.ensure("s", "p");
    clock.t = 2_000;
    l.noteBell("s", "p");
    clock.t = 3_000;
    l.noteActive("s", "p");
    expect(l.get("s", "p")?.bellAt).toBe(2_000);
  });

  test("the stamp rides as lastBellAt, and a file with it loads, a bad one is dropped", () => {
    const view: AgentView = { paneId: "p", workspaceId: "s", workspaceLabel: "s", workspaceNumber: 1, tabId: "t", agent: "shell", status: "unknown", cwd: "/w", focused: false };
    expect(withPaneActivity(view, { activeAt: 1, seenAt: 1, bellAt: 5 }).lastBellAt).toBe(5);
    expect(withPaneActivity(view, { activeAt: 1, seenAt: 1 }).lastBellAt).toBeUndefined();
    const now = 10_000;
    expect(coerceActivityFile({ s: { p: { activeAt: 1, seenAt: 1, bellAt: 9_000 }, q: { activeAt: 1, seenAt: 1, bellAt: "x" } } }, now)).toEqual({
      s: { p: { activeAt: 1, seenAt: 1, bellAt: 9_000 }, q: { activeAt: 1, seenAt: 1 } },
    });
  });
});

describe("a notification", () => {
  test("is handed on with its raw text and changes nothing on the row", async () => {
    const heard: string[][] = [];
    const { send, inner, paneOf, changed } = rig(ALL, { onNotification: (id, title, body) => void heard.push([id, title, body]) });
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "notification", title: "T", body: "B" });
    expect(heard).toEqual([["p", "T", "B"]]);
    expect(changed).toEqual([]);
    expect(await paneOf("p")).toEqual(pane("p"));
  });
});
