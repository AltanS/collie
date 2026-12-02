// Every doctor error chooses: it blocks an update, or it does not (ADR 0195).
//
// `collie update --check` turns a local doctor error red only when its finding carries `blocksUpdate`
// (cli/finding.ts). An error nobody stamped is amber, so the Update button stays on. That default is
// right for a health report and wrong for a check whose error stops the new bridge at boot: an
// in-place update does not roll back on its own (ADR 0143 rule 2), so such a slip leaves the service
// down. This test reads the source of every module that builds an error finding. Each `bad(` site is
// either wrapped in `blockingUpdate(` on its own line, or listed below with the reason it does not
// block. A new error branch fails here until its author picks one.
//
// The list is keyed by file and by the check id as the source spells it, with a count, so a moved
// line changes nothing and a new site under an old id still fails.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** Every module that imports `bad` from cli/finding.ts. The last test keeps this list complete. */
const PRODUCERS = [
  "cli/doctor.ts",
  "cli/durable-findings.ts",
  "cli/herdr-core-findings.ts",
  "cli/history.ts",
  "cli/send-findings.ts",
  "cli/setup-findings.ts",
] as const;

interface NotBlocking {
  readonly file: (typeof PRODUCERS)[number];
  /** The first argument of `bad(` as the source spells it. */
  readonly check: string;
  readonly count: number;
  readonly reason: string;
}

const NOT_BLOCKING: readonly NotBlocking[] = [
  { file: "cli/doctor.ts", check: '"config-file"', count: 1, reason: "a mode or owner fault on .env; the bridge still loads it" },
  { file: "cli/doctor.ts", check: '"web-dist"', count: 2, reason: "the update builds web/dist itself" },
  { file: "cli/doctor.ts", check: '"herdr-socket"', count: 1, reason: "the bridge boots without the socket and shows no panes until it is back" },
  { file: "cli/doctor.ts", check: '"bind"', count: 1, reason: "the peer branch: a lead that has not dialled in yet; the solo branch is stamped" },
  { file: "cli/doctor.ts", check: '"acl"', count: 1, reason: "a tailnet rule; the bridge boots and serves loopback" },
  { file: "cli/doctor.ts", check: '"front-door"', count: 3, reason: "the serve mapping listens on another port; boot warns and goes on" },
  { file: "cli/doctor.ts", check: '"clock"', count: 1, reason: "a crew fact, amber even when stamped" },
  {
    file: "cli/doctor.ts",
    check: "check",
    count: 4,
    reason: "the Windows folder access check (boot only warns), beacon-hooks-claude (no History), and the crew's reach (amber)",
  },
  { file: "cli/doctor.ts", check: '"store-drift"', count: 1, reason: "stamped by a ternary on a packaged install only; elsewhere the update's restart cures it" },
  { file: "cli/setup-findings.ts", check: '"mux"', count: 9, reason: "a multiplexer that is chosen but not running; the bridge boots and its snapshot reports the error" },
  { file: "cli/durable-findings.ts", check: "w.rows.env", count: 2, reason: "a durable agent's settings; the bridge boots and the agent's row reports it" },
  { file: "cli/durable-findings.ts", check: "w.rows.url", count: 1, reason: "a durable agent's settings; the bridge boots and the agent's row reports it" },
  { file: "cli/durable-findings.ts", check: "w.rows.token", count: 1, reason: "a durable agent's settings; the bridge boots and the agent's row reports it" },
  { file: "cli/durable-findings.ts", check: "w.rows.hello", count: 2, reason: "a durable agent that does not answer; nothing in the update depends on it" },
  { file: "cli/durable-findings.ts", check: "w.rows.socket", count: 10, reason: "a durable agent's socket; the bridge boots and never dials a socket it distrusts" },
  { file: "cli/durable-findings.ts", check: "SOURCES_ROW", count: 1, reason: "the mode of sources.json; the bridge still reads it (the parse and name errors are stamped)" },
  { file: "cli/herdr-core-findings.ts", check: '"hc-socket"', count: 3, reason: "the bridge boots without the core's socket and shows no panes until it is back" },
  { file: "cli/history.ts", check: "check", count: 4, reason: "herdr-version, integration-<agent>, hook-python3, agent-sessions: History health, not boot" },
  { file: "cli/send-findings.ts", check: "check", count: 1, reason: "a harness Collie cannot send to; a new version is often the fix" },
];

/** Source with its comment lines dropped, so prose that quotes `bad(` is not a site. */
function code(file: string): string {
  return readFileSync(join(ROOT, file), "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

interface Site {
  readonly check: string;
  readonly stamped: boolean;
}

function sites(file: string): Site[] {
  const out: Site[] = [];
  for (const m of code(file).matchAll(/(blockingUpdate\(\s*)?\bbad\(\s*([^,]+),/g)) {
    out.push({ check: m[2]!.trim(), stamped: m[1] !== undefined });
  }
  return out;
}

describe("every doctor error says whether it blocks an update", () => {
  for (const file of PRODUCERS) {
    test(`${file}: each unstamped error site is listed with its reason`, () => {
      const counted = new Map<string, number>();
      for (const site of sites(file).filter((s) => !s.stamped)) {
        counted.set(site.check, (counted.get(site.check) ?? 0) + 1);
      }
      const listed = new Map(NOT_BLOCKING.filter((n) => n.file === file).map((n) => [n.check, n.count]));
      // A mismatch names the check id: stamp the new site with `blockingUpdate(`, or list it here.
      expect(Object.fromEntries(counted)).toEqual(Object.fromEntries(listed));
    });
  }

  test("every listed entry carries a reason", () => {
    for (const n of NOT_BLOCKING) expect(n.reason.length).toBeGreaterThan(10);
  });

  test("the stamped sites are the ones ADR 0195 names", () => {
    const stamped = PRODUCERS.flatMap((file) => sites(file).filter((s) => s.stamped).map((s) => `${file} ${s.check}`));
    expect(stamped.toSorted()).toEqual(
      [
        'cli/doctor.ts "versions"',
        'cli/doctor.ts "versions"',
        'cli/doctor.ts "update-source"',
        'cli/doctor.ts "bind"',
        'cli/setup-findings.ts "mux"',
        'cli/setup-findings.ts "mux"',
        "cli/durable-findings.ts SOURCES_ROW",
        "cli/durable-findings.ts SOURCES_ROW",
      ].toSorted(),
    );
  });

  test("the producer list holds every module that imports `bad` from cli/finding.ts", () => {
    const listed = Bun.spawnSync(["git", "grep", "-l", "-E", "import \\{[^}]*\\bbad\\b[^}]*\\} from \"\\./finding\\.ts\"", "--", "cli/*.ts"], { cwd: ROOT });
    const found = listed.stdout
      .toString()
      .split("\n")
      .filter((f) => f !== "" && !f.endsWith(".test.ts"));
    expect(found.toSorted()).toEqual([...PRODUCERS].toSorted());
  });
});
