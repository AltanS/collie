import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import { AuditLog, formatAuditLine } from "../audit.ts";
import type { BeaconMatcher } from "../beacon/decorate.ts";
import type { BeaconMarker } from "../beacon/types.ts";
import { loadConfig } from "../config.ts";
import { LOCAL_KEY_ROUTES } from "../local-key.ts";
import { RequestStore } from "../surface/requests.ts";
import { DOOR_DEFAULT } from "./default.ts";
import { DoorKeyReceipts, KEY_RECEIPT_MS } from "./key-receipts.ts";
import { doorCallerNow, doorCallerOf, markDoor, runAsDoor } from "./mark.ts";
import { ptr as ptrOf } from "bun:ffi";
import { loadPeerReader, peerReaderOf } from "./peer.ts";
import { placeDoorCaller, procParentOf, type DoorTarget, type PlaceDeps } from "./place.ts";
import { DOOR_REFUSALS, doorRefusal, type DoorRefusal } from "./refusals.ts";
import { DOOR_ROUTES, doorLabel, isDoorRoute } from "./routes.ts";

// The pure parts of the local door (ADR 0181): the allow-list, the mark, the pane guard, the keys
// receipts, the peer reader's failure paths, the switch and the attribution. The socket is
// listener.test.ts; the door on the real front door is door-server.test.ts.

const CALLER = { label: "lab", pid: 4242, uid: 1000, startTime: 7 };

describe("the door's allow-list", () => {
  test("every row names its operation, so the path can later move behind an operation table (decision 7)", () => {
    for (const row of DOOR_ROUTES) expect({ path: String(row.path), op: row.op.length > 0 }).toEqual({ path: String(row.path), op: true });
  });

  test("a local-key route that is not on the door's list answers 404 there (the null-address trap)", () => {
    const offList = LOCAL_KEY_ROUTES.filter((r) => !isDoorRoute(r.path, r.method));
    // The trap needs at least one such route to mean anything: the tricks list, telemetry, the update check.
    expect(offList.length).toBeGreaterThan(0);
    for (const r of offList) expect(isDoorRoute(r.path, r.method)).toBe(false);
  });

  test("the routes a person's device owns are off the list", () => {
    for (const [method, path] of [
      ["POST", "/api/pair"],
      ["GET", "/api/devices"],
      ["POST", "/api/update"],
      ["POST", "/api/config"],
      ["POST", "/api/tab"],
      ["GET", "/api/pane/w1%3Ap1/files"],
      ["POST", "/api/pane/w1%3Ap1/close"],
      ["POST", "/api/pane/w1%3Ap1/upload"],
      ["GET", "/api/tricks"],
      ["GET", "/api/snapshot/extra"],
    ] as const) {
      expect({ method, path, open: isDoorRoute(path, method) }).toEqual({ method, path, open: false });
    }
  });

  test("the method is part of the row", () => {
    expect(isDoorRoute("/api/send", "POST")).toBe(true);
    expect(isDoorRoute("/api/send", "GET")).toBe(false);
    expect(isDoorRoute("/api/snapshot", "POST")).toBe(false);
  });

  test("the caller's label is kept only in its plain shape", () => {
    expect(doorLabel("my-client/1.0")).toBe("my-client/1.0");
    expect(doorLabel(null)).toBe("unnamed");
    expect(doorLabel("a b")).toBe("unnamed");
    expect(doorLabel("x".repeat(41))).toBe("unnamed");
    expect(doorLabel("evil\n{\"action\":\"x\"}")).toBe("unnamed");
  });

  test("every refusal answers its status and code in the shared shape", async () => {
    const codes = ["door.agent_pane", "door.caller_gone", "door.request_id_required", "door.keys_unbound", "door.bad_request"] as const satisfies readonly DoorRefusal[];
    expect(Object.keys(DOOR_REFUSALS).toSorted()).toEqual([...codes].toSorted());
    for (const code of codes) {
      const res = doorRefusal(code);
      expect(res.status).toBe(DOOR_REFUSALS[code].status);
      expect(await res.json()).toEqual({ ok: false, error: DOOR_REFUSALS[code].error, code });
    }
  });
});

describe("the door's mark", () => {
  test("a request is a door request only when the listener marked it", () => {
    const plain = new Request("http://door/api/snapshot", { headers: { "collie-caller": "lab", host: "door" } });
    expect(doorCallerOf(plain)).toBeNull();
    const marked = new Request("http://door/api/snapshot");
    markDoor(marked, CALLER);
    expect(doorCallerOf(marked)).toEqual(CALLER);
    // A clone is a new request: it carries no mark.
    expect(doorCallerOf(marked.clone())).toBeNull();
  });

  test("only the listener marks a request, by source", () => {
    const root = join(import.meta.dir, "..");
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(path);
          continue;
        }
        if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
        if (/\bmarkDoor\(/u.test(readFileSync(path, "utf8"))) callers.push(path.slice(root.length + 1));
      }
    };
    walk(root);
    expect(callers.toSorted()).toEqual(["door/listener.ts", "door/mark.ts"]);
  });

  test("the async context names the caller inside the door's work only", async () => {
    expect(doorCallerNow()).toBeNull();
    const inside = await runAsDoor(CALLER, async () => {
      await Bun.sleep(1);
      return doorCallerNow();
    });
    expect(inside).toEqual({ label: "lab", pid: 4242, uid: 1000 });
    expect(doorCallerNow()).toBeNull();
  });
});

describe("the audit names a door caller", () => {
  test("a line written inside a door request carries via door and the caller", () => {
    const lines: string[] = [];
    const audit = new AuditLog((line) => void lines.push(line));
    runAsDoor(CALLER, () => audit.record({ action: "keys", paneId: "w1:p1" }));
    audit.record({ action: "keys", paneId: "w1:p1" });
    const [door, phone] = lines.map((line) => parseJsonObject(line) ?? {});
    expect(door!.via).toBe("door");
    expect(asJsonObject(door!.caller)).toEqual({ label: "lab", pid: 4242, uid: 1000 });
    expect(phone!.via).toBeUndefined();
    expect(phone!.caller).toBeUndefined();
  });

  test("the caller sits after via in the line", () => {
    const line = formatAuditLine({ action: "send", via: "door", caller: { label: "lab", pid: 1, uid: 2 } }, 0);
    expect(line.indexOf('"via"')).toBeLessThan(line.indexOf('"caller"'));
  });
});

describe("the pane guard", () => {
  const SCOPE = "/run/tmux/default";
  const matcher: Pick<BeaconMatcher, "namespace" | "scope" | "matches"> = {
    namespace: "tmux",
    scope: () => Promise.resolve(SCOPE),
    matches: (pane, marker: BeaconMarker, scope) => scope === marker.scope && pane.paneId === marker.pane,
  };
  const target: DoorTarget = { session: "default", matcher, paneIds: () => ["%1", "%2"], isAgent: (pane) => pane === "%1" };
  const env = (pane: string) => ({ TMUX: `${SCOPE},1,0`, TMUX_PANE: pane });

  /** A process tree: pid → [parent, environment or null]. */
  function deps(tree: Record<number, [number, Record<string, string> | null]>, start: Record<number, number> = {}): PlaceDeps {
    return {
      environOf: (pid) => tree[pid]?.[1] ?? null,
      parentOf: (pid) => tree[pid]?.[0] ?? null,
      startTimeOf: (pid) => Promise.resolve(tree[pid] === undefined ? null : (start[pid] ?? 7)),
      targets: () => [target],
    };
  }

  test("a caller in an agent's pane is placed there", async () => {
    expect(await placeDoorCaller(10, 7, deps({ 10: [1, env("%1")] }))).toEqual({ kind: "agent", session: "default", paneId: "%1" });
  });

  test("a child with a clean environment is still placed by its parent shell's markers", async () => {
    expect(await placeDoorCaller(11, 7, deps({ 11: [10, {}], 10: [1, env("%1")] }))).toEqual({ kind: "agent", session: "default", paneId: "%1" });
  });

  test("false markers on the child do not hide the agent pane above it", async () => {
    expect(await placeDoorCaller(11, 7, deps({ 11: [10, env("%2")], 10: [1, env("%1")] }))).toEqual({ kind: "agent", session: "default", paneId: "%1" });
  });

  test("a shell pane is allowed and named", async () => {
    expect(await placeDoorCaller(12, 7, deps({ 12: [1, env("%2")] }))).toEqual({ kind: "pane", session: "default", paneId: "%2" });
  });

  test("no markers, or another server's, is outside", async () => {
    expect(await placeDoorCaller(13, 7, deps({ 13: [1, {}] }))).toEqual({ kind: "outside" });
    expect(await placeDoorCaller(14, 7, deps({ 14: [1, { TMUX: "/other,1,0", TMUX_PANE: "%1" }] }))).toEqual({ kind: "outside" });
  });

  test("a gone pid, a reused pid or an unreadable caller is gone", async () => {
    expect(await placeDoorCaller(15, 7, deps({}))).toEqual({ kind: "gone" });
    expect(await placeDoorCaller(16, 7, deps({ 16: [1, env("%2")] }, { 16: 8 }))).toEqual({ kind: "gone" });
    expect(await placeDoorCaller(17, 7, deps({ 17: [1, null] }))).toEqual({ kind: "gone" });
    expect(await placeDoorCaller(0, 7, deps({}))).toEqual({ kind: "gone" });
  });

  test("an unreadable ancestor ends the walk with what was found below", async () => {
    expect(await placeDoorCaller(18, 7, deps({ 18: [19, env("%2")], 19: [1, null] }))).toEqual({ kind: "pane", session: "default", paneId: "%2" });
  });

  test("a loop in the tree ends", async () => {
    expect(await placeDoorCaller(20, 7, deps({ 20: [21, {}], 21: [20, {}] }))).toEqual({ kind: "outside" });
  });

  test("the parent comes from /proc/<pid>/status", () => {
    const parentOf = procParentOf((path) => (path === "/proc/5/status" ? "Name:\tx\nPPid:\t3\n" : null));
    expect(parentOf(5)).toBe(3);
    expect(parentOf(6)).toBeNull();
  });
});

describe("the keys receipts", () => {
  test("a second request with the same id answers the first answer and presses nothing", async () => {
    const receipts = new DoorKeyReceipts();
    let presses = 0;
    const press = (): Promise<Response> => {
      presses++;
      return Promise.resolve(Response.json({ ok: true, n: presses }));
    };
    const first = await receipts.once("a", press);
    const second = await receipts.once("a", press);
    expect(await second.json()).toEqual(await first.json());
    expect(presses).toBe(1);
  });

  test("two requests with the same id at once press once", async () => {
    const receipts = new DoorKeyReceipts();
    let presses = 0;
    const press = async (): Promise<Response> => {
      presses++;
      await Bun.sleep(5);
      return new Response("ok");
    };
    await Promise.all([receipts.once("b", press), receipts.once("b", press)]);
    expect(presses).toBe(1);
  });

  test("after ten minutes the id presses again", async () => {
    let now = 0;
    const receipts = new DoorKeyReceipts(() => now);
    let presses = 0;
    const press = (): Promise<Response> => Promise.resolve(new Response(String(++presses)));
    await receipts.once("c", press);
    now = KEY_RECEIPT_MS;
    expect(await (await receipts.once("c", press)).text()).toBe("2");
  });

  test("a press that throws keeps nothing", async () => {
    const receipts = new DoorKeyReceipts();
    await expect(receipts.once("d", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(receipts.size()).toBe(0);
  });
});

describe("the peer reader fails closed", () => {
  test("no reader off Linux", async () => {
    expect((await loadPeerReader("darwin")).ok).toBe(false);
    expect((await loadPeerReader("win32")).ok).toBe(false);
  });

  test("an FFI that cannot load gives a reason, not a reader", async () => {
    const result = await loadPeerReader("linux", () => Promise.reject(new Error("no libc")));
    expect(result).toEqual({ ok: false, reason: "the peer credentials cannot be read: no libc" });
  });

  test("a failed call or a short answer reads as null", () => {
    const failing = peerReaderOf({ getsockopt: () => -1, ptr: () => ptrOf(new Int32Array(1)) });
    expect(failing.read(3)).toBeNull();
    expect(failing.read(-1)).toBeNull();
  });
});

describe("the switch", () => {
  test("the default is the one constant, for both values", () => {
    expect(loadConfig({ HOME: "/nonexistent" }).door).toBe(DOOR_DEFAULT);
  });

  test("COLLIE_DOOR=off and COLLIE_DOOR=on decide it", () => {
    expect(loadConfig({ HOME: "/nonexistent", COLLIE_DOOR: "off" }).door).toBe(false);
    expect(loadConfig({ HOME: "/nonexistent", COLLIE_DOOR: "on" }).door).toBe(true);
  });
});

describe("an answer to a dialog through the door", () => {
  test("keeps its caller on the ask record, and the phone's answer names none", () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-door-asks-"));
    try {
      const store = new RequestStore(dir, () => 1000);
      const ask = { session: "main", paneId: "%1", paneGeneration: "g1", hash: "0abc12", optionId: "2" };
      runAsDoor(CALLER, () => store.acceptAsk({ ...ask, id: "ask-0123456789dddd" }));
      store.acceptAsk({ ...ask, id: "ask-0123456789abcd" });
      expect(new RequestStore(dir, () => 1000).getAsk("ask-0123456789dddd")?.caller).toEqual({ label: "lab", pid: 4242, uid: 1000 });
      expect(store.getAsk("ask-0123456789abcd")?.caller).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
