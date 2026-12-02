import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  formatRecord,
  parseRecord,
  herdrActionCommand,
  instanceSuffixOf,
  managedHandlerPath,
  PLUGIN_ID,
  pluginIdFor,
  realFrontDoorExec,
  releaseManagedFrontDoor,
  shouldReleaseFrontDoor,
  type FrontDoorDeps,
  type FrontDoorExec,
  type FrontDoorFiles,
} from "./front-door.ts";

// The bridge half of ADR 0001: a machine that is no longer a lead takes ITS OWN recorded mapping
// down, and nothing else, ever.
//
// SAFETY: every `tailscale` call in this file goes through a fake Exec. Nothing here may reach the
// real tailnet — this code path unpublishes a live front door.

const HANDLER = "/config/tailscale-managed-handler";
const RECORD = formatRecord({
  mode: "http",
  port: 8788,
  hostPort: "box.tail.ts.net:8788",
  proxy: "http://127.0.0.1:8788",
  path: "/",
});

/** The status JSON tailscaled prints for a root mount Collie itself published. */
const OURS = JSON.stringify({
  TCP: { "8788": { HTTP: true } },
  Web: { "box.tail.ts.net:8788": { Handlers: { "/": { Proxy: "http://127.0.0.1:8788" } } } },
});

/** …and the one it prints once somebody else has taken that root over. */
const THEIRS = JSON.stringify({
  TCP: { "8788": { HTTP: true } },
  Web: { "box.tail.ts.net:8788": { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } },
});

interface Harness {
  deps: FrontDoorDeps;
  calls: string[];
  /** The bound each call asked for, keyed like `calls`; absent means unbounded. */
  bounds: Map<string, number | undefined>;
  out: string[];
  err: string[];
  record(): string | null;
}

function harness(over: { record?: string | null; status?: string; missing?: boolean } = {}): Harness {
  let record = over.record === undefined ? RECORD : over.record;
  const calls: string[] = [];
  const bounds = new Map<string, number | undefined>();
  const out: string[] = [];
  const err: string[] = [];
  const exec: FrontDoorExec = {
    which: (tool) => (over.missing === true ? null : `/usr/bin/${tool}`),
    capture(tool, args, timeoutMs) {
      calls.push(`${tool} ${args.join(" ")}`);
      bounds.set(`${tool} ${args.join(" ")}`, timeoutMs);
      const stdout = args[1] === "status" ? (over.status ?? OURS) : "";
      return { code: 0, stdout, stderr: "", found: true };
    },
  };
  const files: FrontDoorFiles = {
    exists: (p) => p === HANDLER && record !== null,
    read: (p) => (p === HANDLER ? record : null),
    remove: (p) => {
      if (p === HANDLER) record = null;
    },
  };
  return {
    deps: { handlerFile: HANDLER, io: { out: (l) => out.push(l), err: (l) => err.push(l) }, exec, files },
    calls,
    bounds,
    out,
    err,
    record: () => record,
  };
}

describe("the record file both processes have to name identically", () => {
  test("the unsuffixed instance keeps today's name, byte for byte", () => {
    expect(managedHandlerPath("/config", instanceSuffixOf("collie"))).toBe(
      join("/config", "tailscale-managed-handler"),
    );
  });

  test("a second instance names its own, so it can never take the first's door down", () => {
    expect(managedHandlerPath("/config", instanceSuffixOf("collie-v1"))).toBe(
      join("/config", "tailscale-managed-handler-v1"),
    );
  });
});

const REPO = join(import.meta.dir, "..");

/** Every non-test `.ts` under one directory, recursively. */
function sources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(path);
  }
  return found;
}

describe("the plugin id every operator-facing command prints", () => {
  test("the unsuffixed instance is the host's first Collie", () => {
    expect(pluginIdFor("collie")).toBe("herdr.collie");
    expect(herdrActionCommand("restart", "collie")).toBe("herdr plugin action invoke restart --plugin herdr.collie");
  });

  test("a named instance is registered under its own id, and prints that one", () => {
    // The same join as the plugin config dir. A command printing the bare id on this machine would
    // be telling the operator to restart the neighbouring Collie, not this one.
    expect(pluginIdFor("collie-next")).toBe("herdr.collie-next");
    expect(herdrActionCommand("update-major", "collie-next")).toBe(
      "herdr plugin action invoke update-major --plugin herdr.collie-next",
    );
  });

  // The invariant the two tests above rest on: `herdrActionCommand` is the ONE place the flag is
  // spelled. Any second copy is a bare `herdr.collie` frozen into the source, and on a host running
  // `COLLIE_INSTANCE=collie-next` that copy prints a command which restarts the neighbouring Collie.
  // `front-door.ts` itself is the one file allowed to contain the string, in the comment that says
  // exactly this.
  test("no other source under bridge/ or cli/ spells the flag itself", () => {
    const needle = `--plugin ${PLUGIN_ID}`;
    const allowed = join(REPO, "bridge", "front-door.ts");
    const offenders = [...sources(join(REPO, "bridge")), ...sources(join(REPO, "cli"))].filter(
      (file) => file !== allowed && readFileSync(file, "utf8").includes(needle),
    );
    expect(offenders).toEqual([]);
  });
});

describe("shouldReleaseFrontDoor — mode + record, and nothing else", () => {
  test("a peer with a record of its own takes it down", () => {
    expect(shouldReleaseFrontDoor({ mode: "peer", deposed: false, hasRecord: true })).toBe(true);
  });

  test("a deposed machine takes it down whatever mode its store still resolves to", () => {
    // The parked ex-lead: it never reaches `peer`, and its live mapping is what black-holes the
    // crew's hostname while its own health check fails behind it.
    expect(shouldReleaseFrontDoor({ mode: "lead", deposed: true, hasRecord: true })).toBe(true);
  });

  test("a healthy lead and a solo instance keep theirs", () => {
    expect(shouldReleaseFrontDoor({ mode: "lead", deposed: false, hasRecord: true })).toBe(false);
    expect(shouldReleaseFrontDoor({ mode: "solo", deposed: false, hasRecord: true })).toBe(false);
  });

  test("no record is KEEP for every mode — an unrecorded mapping is not ours", () => {
    for (const mode of ["solo", "lead", "peer"] as const) {
      expect(shouldReleaseFrontDoor({ mode, deposed: true, hasRecord: false })).toBe(false);
    }
  });
});

describe("releaseManagedFrontDoor — only the recorded mapping", () => {
  test("removes the recorded root, scoped to the listener and `/`, then drops the record", () => {
    const h = harness();
    expect(releaseManagedFrontDoor(h.deps)).toBe(true);
    expect(h.calls).toEqual([
      "tailscale serve status --json",
      "tailscale serve --http=8788 --set-path=/ off",
    ]);
    expect(h.record()).toBeNull();
    expect(h.out.join("\n")).toContain("removed Collie's managed http:8788 mapping");
  });

  test("a root replaced out from under us is REFUSED, and the record is kept", () => {
    const h = harness({ status: THEIRS });
    expect(releaseManagedFrontDoor(h.deps)).toBe(false);
    // Status was read; nothing was turned off.
    expect(h.calls).toEqual(["tailscale serve status --json"]);
    expect(h.record()).toBe(RECORD);
    expect(h.err.join("\n")).toContain("refusing to remove the current handler");
  });

  test("no record at all is success and spawns nothing", () => {
    const h = harness({ record: null });
    expect(releaseManagedFrontDoor(h.deps)).toBe(true);
    expect(h.calls).toEqual([]);
  });

  test("an unreadable record is refused and retained — a mapping we cannot prove we own", () => {
    const h = harness({ record: "garbage\n" });
    expect(releaseManagedFrontDoor(h.deps)).toBe(false);
    expect(h.calls).toEqual([]);
    expect(h.record()).toBe("garbage\n");
  });

  test("no tailscale binary reports and retains, and never throws — the peer still has to come up", () => {
    const h = harness({ missing: true });
    expect(releaseManagedFrontDoor(h.deps)).toBe(false);
    expect(h.record()).toBe(RECORD);
    expect(h.err.join("\n")).toContain("tailscale not found");
  });
});

// ADR 0052: a record may name a mount; the bridge's own teardown then scopes to that mount.
describe("releaseManagedFrontDoor — a mounted door", () => {
  const MOUNTED_RECORD = formatRecord({
    mode: "http",
    port: 8788,
    hostPort: "box.tail.ts.net:8788",
    proxy: "http://127.0.0.1:8788",
    path: "/collie/",
  });
  const MOUNTED_OURS = JSON.stringify({
    TCP: { "8788": { HTTP: true } },
    Web: { "box.tail.ts.net:8788": { Handlers: { "/collie/": { Proxy: "http://127.0.0.1:8788" } } } },
  });

  test("a root record is the three-field line it always was; a mount adds one field", () => {
    expect(RECORD).toBe("http:8788|box.tail.ts.net:8788|http://127.0.0.1:8788\n");
    expect(MOUNTED_RECORD).toBe("http:8788|box.tail.ts.net:8788|http://127.0.0.1:8788|/collie/\n");
    expect(parseRecord(RECORD).path).toBe("/");
  });

  test("removes the handler at the recorded mount, and leaves a root somebody else owns alone", () => {
    const h = harness({ record: MOUNTED_RECORD, status: MOUNTED_OURS });
    expect(releaseManagedFrontDoor(h.deps)).toBe(true);
    expect(h.calls).toEqual(["tailscale serve status --json", "tailscale serve --http=8788 --set-path=/collie/ off"]);
    expect(h.record()).toBeNull();
  });

  test("a mount replaced out from under us is refused like a root", () => {
    const theirs = JSON.stringify({
      TCP: { "8788": { HTTP: true } },
      Web: { "box.tail.ts.net:8788": { Handlers: { "/collie/": { Proxy: "http://127.0.0.1:9999" } } } },
    });
    const h = harness({ record: MOUNTED_RECORD, status: theirs });
    expect(releaseManagedFrontDoor(h.deps)).toBe(false);
    expect(h.record()).toBe(MOUNTED_RECORD);
  });
});

describe("realFrontDoorExec", () => {
  test("a tool that never returns is killed at the bound and reads as a failure, so the bridge is not frozen", () => {
    // A deposition on the wire runs this on the bridge's one thread. With no bound, a `tailscale`
    // that hung froze every route, `/api/health` included. The bun running this test stands in for it.
    const exec = realFrontDoorExec({}, "/nonexistent-home", 500);
    const started = Date.now();
    const r = exec.capture(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(r.found).toBe(true);
    expect(r.code).not.toBe(0);
  });

  test("a tool that answers inside the bound is read as before", () => {
    const r = realFrontDoorExec({}, "/nonexistent-home").capture(process.execPath, ["-e", "console.log('ok')"]);
    expect(r.found).toBe(true);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("ok");
  });
});

describe("teardown bounds its read of the serve status, never its removal", () => {
  test("`serve status --json` carries a three-second bound; the `off` call carries none", () => {
    const h = harness();
    expect(releaseManagedFrontDoor(h.deps)).toBe(true);
    expect(h.bounds.get("tailscale serve status --json")).toBe(3000);
    expect(h.bounds.get("tailscale serve --http=8788 --set-path=/ off")).toBeUndefined();
    expect(h.calls).toContain("tailscale serve --http=8788 --set-path=/ off");
  });
});

describe("a slow serve status", () => {
  test("is named once, and the mapping stays", () => {
    const h = harness();
    const slow: FrontDoorExec = { which: h.deps.exec.which, capture: () => ({ code: 124, stdout: "", stderr: "", found: true }) };
    expect(releaseManagedFrontDoor({ ...h.deps, exec: slow })).toBe(false);
    expect(h.err.filter((l) => l.includes("did not answer within 3 s"))).toHaveLength(1);
    expect(h.record()).toBe(RECORD);
  });
});
