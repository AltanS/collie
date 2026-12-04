import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LOCAL_PANE_FIELD_NAMES, localSnapshotView } from "../local-key.ts";
import { clientSnapshotBody, DEVICE_ONLY_PANE_FIELDS, PANE_REACH } from "./pane-reach.ts";

// Every pane field has a reach for a client (ADR 0206). The table is total over `PaneWire` by its type; this
// file holds it to the source a second way, so a field added in a hurry fails a test as well as the typecheck.

const TYPES = readFileSync(join(import.meta.dir, "..", "types.ts"), "utf8");

/** The field names of one declaration, up to its close (as local-key.test.ts reads them). */
function fieldsOf(opener: string): string[] {
  const at = TYPES.indexOf(opener);
  if (at < 0) throw new Error(`no declaration ${opener}`);
  const end = TYPES.indexOf("\n}", at);
  return [...TYPES.slice(at + opener.length, end).matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((m) => m[1]!);
}

describe("every pane field is classified for a client", () => {
  test("each field of AgentView and of the wire's extras has a row, and no row names a field that is gone", () => {
    const wire = [...fieldsOf("export interface AgentView {"), ...fieldsOf("export type PaneWire = Omit<AgentView, \"agentSession\" | \"sessionAgent\"> & {")].filter(
      (field) => field !== "agentSession" && field !== "sessionAgent",
    );
    expect(Object.keys(PANE_REACH).toSorted()).toEqual([...new Set(wire)].toSorted());
  });

  test("the `see` rows are exactly the local view's pane fields", () => {
    const see = Object.entries(PANE_REACH).flatMap(([field, reach]) => (reach === "see" ? [field] : []));
    expect(see.toSorted()).toEqual([...LOCAL_PANE_FIELD_NAMES].toSorted());
  });

  test("the pane signals sit where the lead decided: progress and the bell at see, ports at read, the copy at no client", () => {
    expect(PANE_REACH.paneProgress).toBe("see");
    expect(PANE_REACH.lastBellAt).toBe("see");
    expect(PANE_REACH.ports).toBe("read");
    expect(PANE_REACH.clipboard).toBe("device");
    expect(DEVICE_ONLY_PANE_FIELDS).toEqual(["clipboard"]);
  });
});

describe("what a client token gets of a pane row", () => {
  const row = {
    paneId: "p1",
    agent: "shell",
    status: "unknown",
    kind: "shell",
    paneProgress: { state: "set", value: 40 },
    ports: [{ port: 3000, url: "http://machine.example.ts.net:3000" }],
    lastBellAt: 1_000,
    clipboard: { id: "opaque", bytes: 8, at: 1_000 },
  };
  const body = { agents: [], shellPanes: [row], workspaces: [] };

  test("at read: the full row, less the copy", () => {
    const shown = clientSnapshotBody(body);
    expect(shown.shellPanes).toEqual([
      { paneId: "p1", agent: "shell", status: "unknown", kind: "shell", paneProgress: { state: "set", value: 40 }, ports: [{ port: 3000, url: "http://machine.example.ts.net:3000" }], lastBellAt: 1_000 },
    ]);
    expect(shown.workspaces).toEqual([]);
  });

  test("at see: progress and the bell, and neither the ports nor the copy", () => {
    const shown = localSnapshotView(body);
    expect(shown.shellPanes).toEqual([{ paneId: "p1", agent: "shell", status: "unknown", kind: "shell", paneProgress: { state: "set", value: 40 }, lastBellAt: 1_000 }]);
  });

  test("at see, a progress report with no state word, or with a text where a number goes, is cut down to what it may carry", () => {
    const odd = { agents: [{ paneId: "p", paneProgress: { value: 10 } }, { paneId: "q", paneProgress: { state: "set", value: "lots", note: "x" } }] };
    expect(localSnapshotView(odd).agents).toEqual([{ paneId: "p" }, { paneId: "q", paneProgress: { state: "set" } }]);
  });
});
