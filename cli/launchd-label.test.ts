// The macOS agent's two labels, step 1 of ADR 0196: this build reads an agent under `herdr.collie` and
// under `dev.colliepwa.collie`, retires the one under the label it does not write before it loads its
// own, and still WRITES `herdr.collie`. The walk of the ADR, (a) to (d), runs here against a fake
// launchctl: every call the lifecycle makes is replayed through a small model of launchd that keeps
// the loaded set and the disabled records, and "the next login" loads every plist on disk that is not
// disabled. No real launchd answers here; ADR 0196 lists the checks that need a Mac.

import { describe, expect, test } from "bun:test";
import { basename, join } from "node:path";

import { CONFIG, HOME, posixKey, ROOT, STATE, type Scripted } from "./fakes.ts";
import { hostFor } from "../bridge/host.ts";
import { EXIT } from "./io.ts";
import {
  cmdRestart,
  cmdStart,
  cmdStatus,
  cmdStop,
  cmdUninstall,
  otherInstalledInstances,
  resolveTailscaleHosts,
  serviceDescription,
} from "./lifecycle.ts";
import { harness, type Harness, type HarnessOptions } from "./lifecycle.rig.ts";
import { agentFileInUse, agentFilePaths, instanceTraces, OTHER_AGENT_LABEL } from "../bridge/instance-files.ts";
import { parseUpdateRun } from "../bridge/update-run.ts";
import { cmdApplyUpdate, cmdUpdate } from "./update.ts";
import { GIT, harness as updateHarness, LS_REMOTE, MANAGED, SHALLOW, STAGED_TARGET, TAG_REMOTE } from "./update.rig.ts";

const AGENTS = join(HOME, "Library", "LaunchAgents");
/** The label every Collie up to this build writes, and the one a later build writes. */
const OLD = "herdr.collie";
const NEW = "dev.colliepwa.collie";
const plistOf = (label: string): string => join(AGENTS, `${label}.plist`);

/** A plist as Collie writes one, spelled out by hand so the test does not lean on the writer it checks. */
const literalPlist = (label: string, binary: string, hosts = ""): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${label}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    <string>${binary}</string>`,
    "    <string>_exec-bridge</string>",
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...(hosts === "" ? [] : ["    <key>COLLIE_TAILSCALE_HOSTS</key>", `    <string>${hosts}</string>`]),
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict><key>SuccessfulExit</key><false/></dict>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");

interface Launchd {
  loaded: Set<string>;
  disabled: Set<string>;
}

/**
 * launchd after the calls: `bootout` unloads a label, `bootstrap` loads the plist's label (a label
 * that is loaded already makes the real one fail; the model counts it as a second agent instead, so
 * a test sees it), `disable` and `enable` write and clear the per-user record.
 */
function replay(calls: readonly string[], before: Launchd): Launchd & { doubled: string[] } {
  const loaded = new Set(before.loaded);
  const disabled = new Set(before.disabled);
  const doubled: string[] = [];
  for (const call of calls) {
    const [tool, verb, target, plist] = call.split(" ");
    if (tool !== "launchctl" || target === undefined) continue;
    const label = target.split("/")[2] ?? "";
    if (verb === "bootout") loaded.delete(label);
    if (verb === "disable") disabled.add(label);
    if (verb === "enable") disabled.delete(label);
    if (verb === "bootstrap" && plist !== undefined) {
      const name = basename(plist, ".plist");
      if (loaded.has(name)) doubled.push(name);
      loaded.add(name);
    }
  }
  return { loaded, disabled, doubled };
}

/** What the next login loads: every plist under LaunchAgents whose label carries no disable record. */
const atLogin = (h: Harness, launchd: Launchd): string[] =>
  plists(h)
    .map((path) => basename(path, ".plist"))
    .filter((label) => !launchd.disabled.has(label))
    .toSorted();

// The fake keeps its keys in the POSIX spelling (`posixKey`), also on Windows.
const plists = (h: Harness): string[] => [...h.files.entries.keys()].filter((path) => path.startsWith(`${posixKey(AGENTS)}/`)).toSorted();

/** The labels that serve the instance with this suffix: never more than one may run, now or after a login. */
const agentsFor = (labels: Iterable<string>, suffix: string): string[] =>
  [...labels].filter((label) => label === `${OLD}${suffix}` || label === `${NEW}${suffix}`).toSorted();

const NO_SYSTEMD: Scripted["answers"] = [["systemctl --user show-environment", { code: 1 }]];
const running = (label: string): NonNullable<Scripted["answers"]>[number] => [
  `launchctl print gui/501/${label}`,
  { stdout: `gui/501/${label} = {\n\tstate = running\n\tpid = 4242\n}\n` },
];

/** A Mac whose `launchctl print` shows a process for the labels in `up` (the old label of both instances unless a test names others). */
const mac = (over: HarnessOptions = {}, up: readonly string[] = [OLD, `${OLD}-next`]): Harness =>
  harness({
    ...over,
    host: hostFor("darwin"),
    env: { COLLIE_SKIP_SERVE: "1", ...over.env },
    answers: [...NO_SYSTEMD, ...(over.answers ?? []), ...up.map(running)],
  });

const BIN = `${ROOT}/bin/collie`;

describe("the names (ADR 0196, step 1)", () => {
  test("both plists of an instance, the written label's first, with the instance suffix of every other name", () => {
    expect(OTHER_AGENT_LABEL).toBe(NEW);
    expect(agentFilePaths(HOME, "collie")).toEqual([plistOf(OLD), plistOf(NEW)]);
    expect(agentFilePaths(HOME, "collie-next")).toEqual([plistOf(`${OLD}-next`), plistOf(`${NEW}-next`)]);
  });

  test("the plist in use: the written label's, else the other label's, else none", () => {
    const on = (...paths: string[]) => (path: string) => paths.includes(path);
    expect(agentFileInUse(HOME, "collie", on(plistOf(OLD), plistOf(NEW)))).toBe(plistOf(OLD));
    expect(agentFileInUse(HOME, "collie", on(plistOf(NEW)))).toBe(plistOf(NEW));
    expect(agentFileInUse(HOME, "collie", on(plistOf(`${NEW}-next`)))).toBeNull();
  });

  test("the ADR 0194 guard sees an agent under either label", () => {
    const traces = instanceTraces(HOME, CONFIG, "collie-collie-x");
    expect(traces).toContain(plistOf(`${OLD}-collie-x`));
    expect(traces).toContain(plistOf(`${NEW}-collie-x`));
  });
});

describe("the walk of ADR 0196 with a fake launchctl", () => {
  test("(a) an install on the old label updates to this build: one agent, the old label, nothing a 1.31 roll back cannot read", async () => {
    const h = mac({ files: { [plistOf(OLD)]: literalPlist(OLD, BIN) } });
    const before: Launchd = { loaded: new Set([OLD]), disabled: new Set() };
    // The update's restart runs this build's `collie restart` (cli/update.ts restartThroughCurrent).
    expect(await cmdRestart(h.deps)).toBe(EXIT.OK);
    const after = replay(h.exec.calls, before);
    expect([...after.loaded]).toEqual([OLD]);
    expect(after.doubled).toEqual([]);
    expect(atLogin(h, after)).toEqual([OLD]);
    // The other label is named once, by the probe for a loaded agent whose file is gone; it shows
    // nothing here, so nothing is booted out, removed or enabled under it.
    expect(h.exec.calls.filter((call) => call.includes(NEW))).toEqual([`launchctl print gui/501/${NEW}`]);
    // What a roll back to 1.31 finds on disk is what 1.31 wrote: one plist, its own label. Its start
    // boots out and bootstraps that label only, so it still runs one agent.
    expect(plists(h)).toEqual([posixKey(plistOf(OLD))]);
    const rolledBack = replay([`launchctl bootout gui/501/${OLD}`, `launchctl enable gui/501/${OLD}`, `launchctl bootstrap gui/501 ${plistOf(OLD)}`], after);
    expect([...rolledBack.loaded]).toEqual([OLD]);
  });

  test("(b) a roll back from a build that writes the new label: this build retires it before it loads its own", async () => {
    const h = mac({ files: { [plistOf(NEW)]: literalPlist(NEW, `${ROOT}/current/bin/collie`) } });
    const before: Launchd = { loaded: new Set([NEW]), disabled: new Set() };
    expect(await cmdRestart(h.deps)).toBe(EXIT.OK);
    const launchctl = h.exec.calls.filter((call) => call.startsWith("launchctl "));
    const retired = launchctl.indexOf(`launchctl bootout gui/501/${NEW}`);
    const loaded = launchctl.indexOf(`launchctl bootstrap gui/501 ${plistOf(OLD)}`);
    expect(retired).toBeGreaterThanOrEqual(0);
    expect(loaded).toBeGreaterThan(retired);
    const after = replay(h.exec.calls, before);
    expect(agentsFor(after.loaded, "")).toEqual([OLD]);
    expect(after.doubled).toEqual([]);
    // The new label's plist is gone and its record is clear, so no login loads it again.
    expect(plists(h)).toEqual([posixKey(plistOf(OLD))]);
    expect(atLogin(h, after)).toEqual([OLD]);
    expect(after.disabled.has(NEW)).toBe(false);
    expect(h.io.stdout).toContain(`retired the launchd agent ${NEW}; Collie now runs as ${OLD}`);
    // A further roll back to 1.31 from here is walk (a)'s disk: one plist, the old label.
  });

  test("(b) both plists on disk and both loaded: one agent remains, the old label", async () => {
    const h = mac({ files: { [plistOf(OLD)]: literalPlist(OLD, BIN), [plistOf(NEW)]: literalPlist(NEW, BIN) } });
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    const after = replay(h.exec.calls, { loaded: new Set([OLD, NEW]), disabled: new Set() });
    expect(agentsFor(after.loaded, "")).toEqual([OLD]);
    expect(agentsFor(atLogin(h, after), "")).toEqual([OLD]);
  });

  test("(c) two instances on one Mac: each start retires only its own instance's other agent", async () => {
    const files = {
      [plistOf(NEW)]: literalPlist(NEW, BIN),
      [plistOf(`${NEW}-next`)]: literalPlist(`${NEW}-next`, BIN),
    };
    const before: Launchd = { loaded: new Set([NEW, `${NEW}-next`]), disabled: new Set() };
    const first = mac({ files });
    expect(await cmdRestart(first.deps)).toBe(EXIT.OK);
    const afterFirst = replay(first.exec.calls, before);
    expect(first.exec.calls.filter((call) => call.includes(`${NEW}-next`))).toEqual([]);
    expect(first.files.exists(plistOf(`${NEW}-next`))).toBe(true);
    expect(agentsFor(afterFirst.loaded, "")).toEqual([OLD]);
    expect(agentsFor(afterFirst.loaded, "-next")).toEqual([`${NEW}-next`]);

    // Then the second instance, on the disk the first left.
    const second = mac({ instance: "collie-next", files: Object.fromEntries([...first.files.entries].map(([path, entry]) => [path, entry.text])) });
    expect(await cmdRestart(second.deps)).toBe(EXIT.OK);
    const afterSecond = replay(second.exec.calls, afterFirst);
    expect(second.exec.calls.some((call) => call.endsWith(`/${NEW}`) || call.endsWith(`/${OLD}`))).toBe(false);
    expect(agentsFor(afterSecond.loaded, "")).toEqual([OLD]);
    expect(agentsFor(afterSecond.loaded, "-next")).toEqual([`${OLD}-next`]);
    expect(agentsFor(atLogin(second, afterSecond), "-next")).toEqual([`${OLD}-next`]);
    expect(agentsFor(atLogin(second, afterSecond), "")).toEqual([OLD]);
  });

  test("(d) the binary is new and the agent file is old: status, stop and the kept allowlist read it", async () => {
    // A person updated the binary and never ran start: the agent is the old label's, as 1.31 wrote it.
    const files = { [plistOf(OLD)]: literalPlist(OLD, BIN, "desk.tail1234.ts.net") };
    const h = mac({ files, env: { COLLIE_SKIP_SERVE: "" }, answers: [["tailscale status --json", { code: 1 }]] });
    expect(serviceDescription(h.deps)).toBe(`launchd (gui/501/${OLD}) · active (pid 4242)`);
    expect(resolveTailscaleHosts(h.deps)).toBe("desk.tail1234.ts.net");
    expect(h.exec.calls.filter((call) => call.includes(NEW))).toEqual([]);
  });

  test("(d) the binary rolled back to this build while the new label's agent runs: status, stop and the kept allowlist read it", async () => {
    const files = { [plistOf(NEW)]: literalPlist(NEW, BIN, "desk.tail1234.ts.net") };
    const status = mac({ files }, [NEW]);
    expect(await cmdStatus(status.deps)).toBe(EXIT.OK);
    expect(status.io.stdout.join("\n")).toContain(`launchd (gui/501/${NEW}) · active (pid 4242)`);
    // A read: status retires nothing and writes nothing.
    expect(status.exec.calls.filter((call) => call.startsWith("launchctl ") && !call.startsWith("launchctl print"))).toEqual([]);
    expect(status.files.ops).toEqual([]);

    const hosts = mac({ files, env: { COLLIE_SKIP_SERVE: "" }, answers: [["tailscale status --json", { code: 1 }]] });
    expect(resolveTailscaleHosts(hosts.deps)).toBe("desk.tail1234.ts.net");

    const stop = mac({ files });
    expect(await cmdStop(stop.deps)).toBe(EXIT.OK);
    const after = replay(stop.exec.calls, { loaded: new Set([NEW]), disabled: new Set() });
    expect(agentsFor(after.loaded, "")).toEqual([]);
    // Stopped stays stopped across a login, as for the old label.
    expect(atLogin(stop, after)).toEqual([]);
  });

  test("death between the retire and this build's bootstrap: no agent, and the next start loads one", async () => {
    const files = { [plistOf(NEW)]: literalPlist(NEW, BIN) };
    // The process dies on its own label's bootout, right after it retired the other one.
    const dying = mac({
      files,
      answers: [[`launchctl bootout gui/501/${OLD}`, { perCall: () => { throw new Error("killed"); } }]],
    });
    await expect(cmdStart(dying.deps)).rejects.toThrow("killed");
    const between = replay(dying.exec.calls.slice(0, -1), { loaded: new Set([NEW]), disabled: new Set() });
    expect(agentsFor(between.loaded, "")).toEqual([]);
    // The plist this build writes went down before the retire, so a login loads this build's agent.
    expect(atLogin(dying, between)).toEqual([OLD]);

    const next = mac({ files: Object.fromEntries([...dying.files.entries].map(([path, entry]) => [path, entry.text])) });
    expect(await cmdStart(next.deps)).toBe(EXIT.OK);
    const after = replay(next.exec.calls, between);
    expect(agentsFor(after.loaded, "")).toEqual([OLD]);
  });

  test("a bootstrap that fails three times after the retire runs the unsupervised bridge, never none and never two", async () => {
    const h = mac({
      files: { [plistOf(NEW)]: literalPlist(NEW, BIN) },
      answers: [["launchctl bootstrap", { code: 5, stderr: "Bootstrap failed: 5" }]],
    });
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    const launchctl = h.exec.calls.filter((call) => call.startsWith("launchctl bootstrap"));
    expect(launchctl.length).toBe(3);
    // The model counts a failed bootstrap as loaded; read the real answer: none loaded, one bridge.
    const after = replay(h.exec.calls.filter((call) => !call.startsWith("launchctl bootstrap")), { loaded: new Set([NEW]), disabled: new Set() });
    expect(agentsFor(after.loaded, "")).toEqual([]);
    expect(h.exec.spawned.length).toBe(1);
  });

  test("an agent under the other label that is a symlink is another manager's: start loads no agent beside it", async () => {
    const h = mac({ files: { [plistOf(NEW)]: "Home Manager owns this agent" } }, [NEW]);
    h.files.entryTypes.set(plistOf(NEW), "symlink");
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    // One line, and nothing to do: no launchctl call at all, no plist written, no front door.
    expect(h.io.stdout).toEqual([`this instance runs under the launchd agent ${NEW}, which Collie does not manage; nothing to do`]);
    expect(h.exec.calls.filter((call) => call.startsWith("launchctl "))).toEqual([]);
    expect(plists(h)).toEqual([posixKey(plistOf(NEW))]);
    expect(h.files.exists(plistOf(OLD))).toBe(false);
    const after = replay(h.exec.calls, { loaded: new Set([NEW]), disabled: new Set() });
    expect(agentsFor(after.loaded, "")).toEqual([NEW]);
    expect(after.doubled).toEqual([]);
  });

  test("restart, and so the update's restart, leaves another manager's agent running and loads none of Collie's", async () => {
    const h = mac({ files: { [plistOf(NEW)]: "Home Manager owns this agent" } }, [NEW]);
    h.files.entryTypes.set(plistOf(NEW), "symlink");
    expect(await cmdRestart(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout).toEqual([`this instance runs under the launchd agent ${NEW}, which Collie does not manage; nothing to do`]);
    // Nothing is stopped either: no bootout, no disable, no kill of a pidfile bridge.
    expect(h.exec.calls.filter((call) => call.startsWith("launchctl "))).toEqual([]);
    expect(h.exec.killed).toEqual([]);
    expect(plists(h)).toEqual([posixKey(plistOf(NEW))]);
  });

  test("a loaded agent under the other label whose plist is gone: start asks launchctl once and boots it out", async () => {
    // A later Collie loaded dev.colliepwa.collie, then someone deleted its plist by hand: launchd still runs it.
    const h = mac({ files: { [plistOf(OLD)]: literalPlist(OLD, BIN) } }, [OLD, NEW]);
    const before: Launchd = { loaded: new Set([OLD, NEW]), disabled: new Set() };
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    const launchctl = h.exec.calls.filter((call) => call.startsWith("launchctl "));
    expect(launchctl.filter((call) => call === `launchctl print gui/501/${NEW}`)).toHaveLength(1);
    const probed = launchctl.indexOf(`launchctl print gui/501/${NEW}`);
    const retired = launchctl.indexOf(`launchctl bootout gui/501/${NEW}`);
    const loaded = launchctl.indexOf(`launchctl bootstrap gui/501 ${plistOf(OLD)}`);
    expect(retired).toBeGreaterThan(probed);
    expect(loaded).toBeGreaterThan(retired);
    expect(launchctl).toContain(`launchctl enable gui/501/${NEW}`);
    const after = replay(h.exec.calls, before);
    expect(agentsFor(after.loaded, "")).toEqual([OLD]);
    expect(after.doubled).toEqual([]);
    expect(atLogin(h, after)).toEqual([OLD]);
    expect(h.io.stdout).toContain(`retired the launchd agent ${NEW}; Collie now runs as ${OLD}`);
  });

  test("no agent under the other label: the one probe shows nothing, and nothing else names that label", async () => {
    const h = mac({ files: { [plistOf(OLD)]: literalPlist(OLD, BIN) } }, [OLD]);
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls.filter((call) => call.includes(NEW))).toEqual([`launchctl print gui/501/${NEW}`]);
    expect(h.io.stdout.join("\n")).not.toContain("retired the launchd agent");
  });

  test("the other label's plist on disk: the file retire runs and the probe for a gone file does not", async () => {
    const h = mac({ files: { [plistOf(NEW)]: literalPlist(NEW, BIN) } }, [NEW]);
    expect(await cmdStart(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).not.toContain(`launchctl print gui/501/${NEW}`);
    expect(h.exec.calls).toContain(`launchctl bootout gui/501/${NEW}`);
  });

  test("uninstall removes the agent under either label and clears both records", async () => {
    const h = mac({
      files: { [plistOf(OLD)]: literalPlist(OLD, BIN), [plistOf(NEW)]: literalPlist(NEW, BIN) },
      answers: [["tailscale serve status --json", { stdout: "{}" }]],
    });
    expect(await cmdUninstall(h.deps)).toBe(EXIT.OK);
    const after = replay(h.exec.calls, { loaded: new Set([OLD, NEW]), disabled: new Set() });
    expect(agentsFor(after.loaded, "")).toEqual([]);
    expect(plists(h)).toEqual([]);
    expect([...after.disabled]).toEqual([]);
  });

  test("another instance whose only agent is under the new label still counts as installed", () => {
    const h = mac({
      files: {
        [join(HOME, ".config", "herdr", "plugins", "config", "herdr.collie-next", ".env")]: "COLLIE_PORT=8788\n",
        [plistOf(`${NEW}-next`)]: literalPlist(`${NEW}-next`, BIN),
      },
    });
    expect(otherInstalledInstances(h.deps)).toEqual(["collie-next"]);
  });
});

// AN UPDATE UNDER ANOTHER MANAGER'S AGENT IS NOT A FAILED ONE (ADR 0196). The agent under the other label
// is a symlink (Home Manager links its agents in from the store), so Collie restarts nothing: the update
// does its file work and ends as the heal ends when nothing may be restarted, with no wait for a bridge
// nothing restarted, the `idle` record the phone and a crew leg read, and one line for the person.
describe("an update while another manager's agent runs this instance", () => {
  const FOREIGN = plistOf(NEW);
  const MOVES: NonNullable<Scripted["answers"]> = [
    ...MANAGED,
    [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
    [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
    ...SHALLOW,
  ];
  /** An update harness on a Mac under launchd, the other label's agent a symlink; health never answers. */
  const foreignMac = () => {
    const h = updateHarness({
      installed: "0.31.1",
      answers: MOVES,
      health: [{ down: true }],
      env: { COLLIE_SUPERVISOR: "launchd", COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" },
    });
    h.files.entryTypes.set(FOREIGN, "symlink");
    return { ...h, deps: { ...h.deps, host: hostFor("darwin") } };
  };
  const launchctl = (calls: readonly string[]): string[] => calls.filter((c) => c.startsWith("launchctl"));

  test("the shell update does its file work, restarts nothing, waits for nothing and ends with the hand-off line", async () => {
    const h = foreignMac();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const out = h.io.stdout.join("\n");
    expect(out).toContain(`this instance's bridge still runs 0.31.1, and its service is the launchd agent ${NEW}, which Collie does not manage, so nothing was restarted.`);
    expect(out).toContain(`Restart the instance through your own manager (Home Manager, nix-darwin or launchctl) to run ${STAGED_TARGET}.`);
    expect(h.io.stderr.join("\n")).not.toContain("did not come up");
    expect(h.restarts).toBe(0);
    expect(launchctl(h.exec.calls)).toEqual([]);
  });

  test("the `--run-id` record ends idle with the reason, under its run id, never stuck", async () => {
    const h = foreignMac();
    expect(await cmdUpdate(h.deps, ["--run-id", "r-hm"])).toBe(EXIT.OK);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    expect(run).toMatchObject({ state: "idle", runId: "r-hm", from: "0.31.1", to: STAGED_TARGET });
    expect(run?.reason).toContain(`the launchd agent ${NEW}, which Collie does not manage, so nothing was restarted.`);
    expect(run?.reason).toContain("Restart the instance through your own manager");
  });

  test("the in-place child under such an agent restarts nothing and still runs the three file steps", async () => {
    const h = foreignMac();
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.restarts).toBe(0);
    const calls = h.exec.calls.join("\n");
    expect(calls).toContain("hooks status --check");
    expect(calls).toContain("skill sync --json");
    expect(h.io.stdout.join("\n")).not.toContain("update complete");
  });

  test("the other label's agent as Collie's own regular file: the update restarts and waits as before", async () => {
    const h = foreignMac();
    h.files.entryTypes.delete(FOREIGN);
    expect(await cmdUpdate(h.deps, ["--run-id", "r-own"])).toBe(EXIT.BRIDGE_DOWN);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.state).toBe("stuck");
  });
});
