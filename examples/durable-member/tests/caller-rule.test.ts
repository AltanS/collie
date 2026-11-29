// A program's own caller rule (`callerCheck` as a function, SDK 0.3.0): it adds to the descendant check and never
// replaces it. The program, a descendant and a caller the SDK cannot place are refused without asking the rule; only
// an `other` caller of an act asks it, and only `true` within the bound lets the act through. Reads never ask it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { api } from "./client.ts";
import { type CallerInfo, type Collie, openCollie, type PaneHandle, systemdUnitOf } from "../../../packages/durable-sdk/src/index.ts";
import { assertCallerCheck, CALLER_RULE_REFUSED, type CallerRule, refuseCaller } from "../../../packages/durable-sdk/src/caller.ts";
import { HttpError } from "../../../packages/durable-sdk/src/core/receipts.ts";
import { NO_CALLER_RULE, openCollie as openOnNode } from "../../../packages/durable-sdk/src/node/index.ts";
import { cleanup, dialFrom, tmp, waitFor } from "./util.ts";

afterAll(cleanup);

/** What `refuseCaller` did: `ok`, or the status, code and message it threw. */
async function outcome(check: Parameters<typeof refuseCaller>[0], caller: CallerInfo, ms?: number) {
  try {
    await refuseCaller(check, caller, ms);
    return "ok";
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    return { status: e.status, code: e.code, message: e.extra.message };
  }
}

/** A rule that records every caller it is asked about and answers with `answer`. */
function recorder(answer: (c: CallerInfo) => ReturnType<CallerRule>) {
  const asked: CallerInfo[] = [];
  const rule: CallerRule = (c) => (asked.push(c), answer(c));
  return { asked, rule };
}

const refusedByRule = { status: 403, code: "caller-refused", message: CALLER_RULE_REFUSED };
const other: CallerInfo = { pid: 4242, relation: "other" };

describe("refuseCaller: the rule adds to the descendant check", () => {
  test("self, descendant and unknown are refused with today's messages, and the rule is never asked", async () => {
    const { asked, rule } = recorder(() => true);
    expect(await outcome(rule, { pid: 1, relation: "self" })).toEqual({ status: 403, code: "caller-refused", message: "the caller is the program itself or one of its descendants" });
    expect(await outcome(rule, { pid: 2, relation: "descendant" })).toEqual({ status: 403, code: "caller-refused", message: "the caller is the program itself or one of its descendants" });
    expect(await outcome(rule, { pid: undefined, relation: "unknown" })).toEqual({ status: 403, code: "caller-refused", message: "the caller could not be told apart from the program or its tools" });
    expect(asked).toEqual([]);
    // The same three refusals as plain `descendant`.
    expect(await outcome("descendant", { pid: 1, relation: "self" })).toMatchObject({ code: "caller-refused" });
    expect(await outcome("descendant", other)).toBe("ok");
    expect(await outcome("off", { pid: 1, relation: "self" })).toBe("ok");
  });

  test("an other caller asks the rule with its pid and relation, and true lets the act through", async () => {
    const { asked, rule } = recorder(() => true);
    expect(await outcome(rule, other)).toBe("ok");
    expect(asked).toEqual([other]);
    expect(await outcome(async () => true, other)).toBe("ok");
  });

  test("false, a value that is not true, a throw and a rejection are 403 caller-refused", async () => {
    expect(await outcome(() => false, other)).toEqual(refusedByRule);
    expect(await outcome(async () => false, other)).toEqual(refusedByRule);
    // SAFETY: a JavaScript program can return anything; only `true` lets an act through.
    expect(await outcome((() => "yes") as unknown as CallerRule, other)).toEqual(refusedByRule);
    expect(await outcome((() => undefined) as unknown as CallerRule, other)).toEqual(refusedByRule);
    expect(
      await outcome(() => {
        throw new Error("boom");
      }, other),
    ).toEqual(refusedByRule);
    expect(await outcome(() => Promise.reject(new Error("boom")), other)).toEqual(refusedByRule);
    // SAFETY: a JavaScript program can pass a typo; a value that is neither a mode nor a function fails closed.
    expect(await outcome("of" as unknown as CallerRule, other)).toEqual(refusedByRule);
  });

  test("a rule that does not settle within the bound is refused, and one just inside it is not", async () => {
    const never: CallerRule = () => new Promise<boolean>(() => {});
    const started = Date.now();
    expect(await outcome(never, other, 30)).toEqual(refusedByRule);
    expect(Date.now() - started).toBeLessThan(1500);
    const late: CallerRule = () => new Promise<boolean>((r) => setTimeout(() => r(true), 200));
    expect(await outcome(late, other, 30)).toEqual(refusedByRule);
    expect(await outcome(() => new Promise<boolean>((r) => setTimeout(() => r(true), 5)), other, 1000)).toBe("ok");
  });

  test("a rule needs the peer's credentials like descendant: without them the start fails and names callerCheck", () => {
    expect(() => assertCallerCheck(() => true, false)).toThrow("callerCheck");
    expect(() => assertCallerCheck("descendant", false)).toThrow("callerCheck");
    expect(() => assertCallerCheck("off", false)).not.toThrow();
    expect(() => assertCallerCheck(() => true, true)).not.toThrow();
  });

  test("the Node entry refuses to start with a rule, and never ignores it in silence", async () => {
    const socket = join(tmp(), "n.sock");
    await expect(openOnNode({ socket, hostName: "n", callerCheck: () => true, warn: () => {} })).rejects.toThrow(NO_CALLER_RULE);
    expect(NO_CALLER_RULE).toContain("callerCheck");
    expect(existsSync(socket)).toBe(false); // it stopped before it listened
  });
});

describe("systemdUnitOf", () => {
  const reading = (text: string) => (path: string) => {
    expect(path).toBe("/proc/77/cgroup");
    return text;
  };

  test("cgroup v2: the last segment that ends in .service, past the user manager", () => {
    expect(systemdUnitOf(77, reading("0::/user.slice/user-1000.slice/user@1000.service/app.slice/collie.service\n"))).toBe("collie.service");
  });

  test("a scope counts, and on cgroup v1 the systemd line names it", () => {
    expect(systemdUnitOf(77, reading("0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-r1.scope\n"))).toBe("run-r1.scope");
    expect(systemdUnitOf(77, reading("12:pids:/\n1:name=systemd:/system.slice/jobs.service\n"))).toBe("jobs.service");
  });

  test("garbage, no unit, a failed read and a bad pid are undefined, never a throw", () => {
    expect(systemdUnitOf(77, reading("not a cgroup file"))).toBeUndefined();
    expect(systemdUnitOf(77, reading("0::/\n"))).toBeUndefined();
    expect(systemdUnitOf(77, reading(""))).toBeUndefined();
    expect(
      systemdUnitOf(77, () => {
        throw new Error("ENOENT");
      }),
    ).toBeUndefined();
    expect(systemdUnitOf(-1)).toBeUndefined();
    expect(systemdUnitOf(Number.NaN)).toBeUndefined();
  });

  test("this process has a readable answer or undefined, and a gone pid is undefined", () => {
    const own = systemdUnitOf(process.pid);
    expect(own === undefined || /\.(service|scope)$/.test(own)).toBe(true);
    expect(systemdUnitOf(2 ** 30)).toBeUndefined();
  });
});

describe("a rule on the Bun server", () => {
  let collie: Collie;
  let socket: string;
  let pane: PaneHandle;
  const sent: string[] = [];
  let answer = false;
  const { asked, rule } = recorder(() => answer);

  beforeAll(async () => {
    socket = join(tmp(), "r.sock");
    collie = await openCollie({ socket, hostName: "r", callerCheck: rule });
    pane = collie.workspace("w", { title: "W" }).tab("t", { title: "T" }).pane("p", { title: "P", harness: "x" });
    pane.onSend((text) => void sent.push(text));
    collie.ready();
  });
  afterAll(async () => {
    await collie.close();
  });

  const turn = async () => (await api.snapshot({ socket, version: 1 })).body.panes[0]!.turnId;

  /** Send from a process that left the program's tree (reparented to init): an `other` caller. */
  async function sendFromOrphan(text: string) {
    const out = join(tmp(), "orphan.json");
    const child = Bun.spawn(["setsid", "-f", "bun", fileURLToPath(new URL("./dial-child.ts", import.meta.url))], {
      env: { ...process.env, DM_SOCK: socket, DM_METHOD: "POST", DM_PATH: "/pane/p/send", DM_BODY: JSON.stringify({ requestId: crypto.randomUUID(), turnId: await turn(), text }), DM_OUT: out },
    });
    await child.exited;
    await waitFor("orphan reply", () => existsSync(out) && readFileSync(out, "utf8"));
    const reply = JSON.parse(readFileSync(out, "utf8"));
    rmSync(out);
    return reply;
  }

  test("the program and its child are refused and the rule is not asked; reads stay open and never ask it", async () => {
    const d = { socket, version: 1 };
    expect((await api.send(d, "p", "hi")).body.code).toBe("caller-refused");
    expect(await dialFrom(socket, "POST", "/pane/p/send", { requestId: crypto.randomUUID(), turnId: await turn(), text: "hi" })).toEqual({ status: 403, code: "caller-refused" });
    expect((await api.snapshot(d)).status).toBe(200);
    expect(await dialFrom(socket, "GET", "/hello")).toMatchObject({ status: 200 });
    expect(await dialFrom(socket, "GET", "/pane/p/events?after=0&epoch=x")).toMatchObject({ status: 200 });
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("an other caller asks the rule with its pid: false is 403 caller-refused, true lets the send through", async () => {
    answer = false;
    expect(await sendFromOrphan("refused")).toEqual({ status: 403, code: "caller-refused" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.relation).toBe("other");
    expect(asked[0]!.pid).toBeGreaterThan(1);
    expect(asked[0]!.pid).not.toBe(process.pid);
    expect(sent).toEqual([]);

    answer = true;
    expect(await sendFromOrphan("allowed")).toMatchObject({ status: 200 });
    expect(asked).toHaveLength(2);
    expect(sent).toEqual(["allowed"]);
  });
});
