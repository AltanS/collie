// Who may act through the socket: the descendant check, and a program's own rule on top of it. The Bun server
// (server.ts) reads the peer of each connection (peer.ts) and calls `refuseCaller` before every act. No runtime
// import but node:fs, and nothing of Bun: the Node entry loads this file to refuse a rule it cannot run.

import { readFileSync } from "node:fs";
import { HttpError } from "./core/receipts.ts";

/** `self`: the program's own pid. `descendant`: a child, grandchild and so on. `other`: neither. `unknown`: the walk broke. */
export type Relation = "self" | "descendant" | "other" | "unknown";

/** The caller of one act, as the program's own rule sees it. */
export interface CallerInfo {
  /** The peer's process id, as the kernel recorded it at connect time. Undefined when it could not be read. */
  readonly pid: number | undefined;
  /** The peer against the program's own pid. The rule only ever sees `other`. */
  readonly relation: Relation;
}

/** A program's own rule: `true` lets the act through, anything else refuses it. */
export type CallerRule = (caller: CallerInfo) => boolean | Promise<boolean>;

/** `descendant` (the default), `off`, or a rule that runs after the descendant check, for a caller that passed it. */
export type CallerCheck = "descendant" | "off" | CallerRule;

/** How long a program's rule may take before the act is refused. */
export const CALLER_RULE_MS = 2000;

/** The message of a refusal by the program's own rule. */
export const CALLER_RULE_REFUSED = "the program's own caller rule refused this caller";

/**
 * The program's own rule in a check, or undefined for `descendant` and `off`. Any other value counts as a rule, so a
 * value that is not a function fails closed: calling it throws, and every act from an `other` caller is refused.
 */
export function ruleOf(check: CallerCheck): CallerRule | undefined {
  return check === "descendant" || check === "off" ? undefined : check;
}

/**
 * Stop the start when `check` needs the peer's credentials and this runtime cannot read them. `descendant` and a rule
 * both need them; `off` does not. The message names `callerCheck`.
 */
export function assertCallerCheck(check: CallerCheck, peerCreds: boolean): void {
  if (check === "off" || peerCreds) return;
  if (ruleOf(check) !== undefined) {
    throw new Error('callerCheck as a function needs Bun on Linux to read the peer of a socket, and runs after the descendant check; this runtime cannot read it, so the start stops. Pass callerCheck: "off" to run without any check');
  }
  throw new Error('the descendant check needs Bun on Linux to read the peer of a socket; pass callerCheck: "off" to run without it');
}

/**
 * Throw 403 `caller-refused` when this caller may read but not act. The descendant check runs first and refuses
 * `self`, `descendant` and `unknown` without asking the rule. Only an `other` reaches a rule, and only `true` within
 * `ruleMs` lets it through: `false`, any other value, a throw, a rejection or a rule that takes longer is a refusal.
 */
export async function refuseCaller(check: CallerCheck, caller: CallerInfo, ruleMs: number = CALLER_RULE_MS): Promise<void> {
  if (check === "off") return;
  if (caller.relation === "unknown") throw new HttpError(403, "caller-refused", { message: "the caller could not be told apart from the program or its tools" });
  if (caller.relation !== "other") throw new HttpError(403, "caller-refused", { message: "the caller is the program itself or one of its descendants" });
  const rule = ruleOf(check);
  if (rule === undefined) return;
  if (!(await allows(rule, caller, ruleMs))) throw new HttpError(403, "caller-refused", { message: CALLER_RULE_REFUSED });
}

/** True only when the rule answers exactly `true` within `ms`. A throw, a rejection or a later answer is false. */
async function allows(rule: CallerRule, caller: CallerInfo, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    // A JavaScript program can return anything; only `true` counts.
    return (await Promise.race([Promise.resolve().then(() => rule(caller)), late])) === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// One unit or slice name: the characters systemd allows in a unit name, at least one before the suffix.
const UNIT_NAME = String.raw`[A-Za-z0-9:_.@\\-]+`;

/**
 * The systemd user unit a process runs in, from the cgroup v2 line (`0::<path>`) of `/proc/<pid>/cgroup`, for example
 * `collie.service`. The path must be exactly `/user.slice/user-<uid>.slice/user@<uid>.service/`, then zero or more
 * `<name>.slice` segments, then one last `<name>.service` or `<name>.scope` segment with nothing after it. `<uid>` is
 * the uid that runs the SDK. Anything else is undefined: a unit nested under another unit, a path under another uid's
 * manager, a system unit, a trailing segment, a file with only cgroup v1 lines, a gone process or a failed read. It
 * never throws. `read` and `uid` are for tests; a program passes only the pid.
 *
 * This checks where systemd placed the process. It is a convenience, not a wall: a process of the same user can move
 * itself into a unit's cgroup (it writes its pid to that cgroup's `cgroup.procs`), or start itself in a unit of that
 * name (`systemd-run --user --unit=<name>`). The box (a sandbox that keeps the agent's tools away from the socket)
 * stays the real gate.
 */
export function systemdUnitOf(
  pid: number,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
  uid: number | undefined = process.getuid?.(),
): string | undefined {
  try {
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
    if (uid === undefined || !Number.isSafeInteger(uid) || uid < 0) return undefined;
    // One line per hierarchy, `<id>:<controllers>:<path>`. Only the cgroup v2 line `0::<path>` counts, and only one.
    const unified = read(`/proc/${pid}/cgroup`)
      .split("\n")
      .filter((line) => line.startsWith("0::"));
    const [line] = unified;
    if (unified.length !== 1 || line === undefined) return undefined;
    const manager = `/user\\.slice/user-${uid}\\.slice/user@${uid}\\.service`;
    const userUnitPath = new RegExp(`^${manager}(?:/${UNIT_NAME}\\.slice)*/(${UNIT_NAME}\\.(?:service|scope))$`);
    return userUnitPath.exec(line.slice("0::".length))?.[1];
  } catch {
    return undefined;
  }
}
