// Tests for ping v4 (bridge/telemetry.ts): a dialog row's optional `outline` and a send row's optional
// `stage`. Each is read only on its own kind and in its own form; a row without them leaves byte for
// byte as a v3 row, under `v: 4`. Nothing here reaches the network: every send goes through a fake `fetch`.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TROUBLE_STAGES as SHARED_STAGES } from "../web/src/lib/report/trouble.ts";
import { telemetryTroubleRoute } from "./server.ts";
import {
  buildPing,
  createTelemetry,
  EMPTY_TELEMETRY_RECORD,
  FIRST_PING_DELAY_MS,
  noteTrouble,
  parseTelemetryRecord,
  parseTroubleBody,
  parseTroubleSignal,
  PING_SCHEMA,
  readTelemetryRecord,
  TROUBLE_ROWS_MAX,
  TROUBLE_OUTLINE,
  TROUBLE_STAGES,
  type TelemetryRecord,
  type TroubleRow,
  type TroubleSignal,
} from "./telemetry.ts";

const ON = { on: true, decidedBy: "default" } as const;
const WITH_ID: TelemetryRecord = { ...EMPTY_TELEMETRY_RECORD, id: "a".repeat(32), firstSeenAt: 0 };
const BASE = { harness: "claude", version: "2.1.316", mux: "herdr" } as const;
const DIALOG: TroubleSignal = { kind: "dialog", ...BASE };
const SEND: TroubleSignal = { kind: "send", ...BASE };
const OUTLINE = "0a4465f5";
const SCREEN = "1c746181";

const ping = (trouble: readonly TroubleRow[]) =>
  buildPing({ id: "a".repeat(32), day: "2026-11-29", version: "1.31.0", os: "linux", arch: "x64", installKind: "binary", line: "stable", role: "solo", trouble, usage: [] });

describe("the shared lists", () => {
  test("the bridge's stage list is the phone's, and the outline is 8 lower-case hex", () => {
    expect(TROUBLE_STAGES).toBe(SHARED_STAGES);
    expect(TROUBLE_STAGES.length).toBeGreaterThan(5);
    expect(TROUBLE_OUTLINE.test(OUTLINE)).toBe(true);
    expect(TROUBLE_OUTLINE.test("0A4465F5")).toBe(false);
    expect(TROUBLE_OUTLINE.test("0a4465f")).toBe(false);
  });
});

describe("validation: a field rides only its own kind, in its own form", () => {
  test("accepts an outline on a dialog (with or without a screen) and a listed stage on a send", () => {
    expect(parseTroubleSignal({ ...DIALOG, outline: OUTLINE })).toEqual({ ...DIALOG, outline: OUTLINE });
    expect(parseTroubleSignal({ ...DIALOG, outline: OUTLINE, screen: SCREEN })).toEqual({ ...DIALOG, screen: SCREEN, outline: OUTLINE });
    for (const stage of TROUBLE_STAGES) expect(parseTroubleSignal({ ...SEND, stage })).toEqual({ ...SEND, stage });
  });

  test("refuses a bad outline or stage", () => {
    for (const outline of ["0A4465F5", "0a4465f", "0a4465f5a", "", "/home/x/y", 12345678, null, true]) expect(parseTroubleSignal({ ...DIALOG, outline })).toBeNull();
    for (const stage of ["busy", "draft_present", "other", "Submit_failed", "submit_failed ", "", "the text I typed", 3, null]) expect(parseTroubleSignal({ ...SEND, stage })).toBeNull();
  });

  test("refuses a field on the wrong kind", () => {
    expect(parseTroubleSignal({ ...SEND, outline: OUTLINE })).toBeNull();
    expect(parseTroubleSignal({ ...SEND, screen: SCREEN })).toBeNull();
    expect(parseTroubleSignal({ ...DIALOG, stage: "submit_failed" })).toBeNull();
  });

  test("drops a record file row with a bad or misplaced field, and keeps the good ones", () => {
    const record = parseTelemetryRecord(
      JSON.stringify({
        trouble: [
          { ...DIALOG, outline: OUTLINE, linked: false, count: 2 },
          { ...SEND, stage: "mismatch", linked: true, count: 1 },
          { ...DIALOG, outline: "ZZZZZZZZ", count: 1 },
          { ...SEND, outline: OUTLINE, count: 1 },
          { ...DIALOG, stage: "mismatch", count: 1 },
          { ...SEND, stage: "busy", count: 1 },
        ],
      }),
    );
    expect(record.trouble).toEqual([
      { ...DIALOG, outline: OUTLINE, linked: false, count: 2 },
      { ...SEND, stage: "mismatch", linked: true, count: 1 },
    ]);
  });
});

describe("the tally keys rows by outline and stage", () => {
  test("two outlines are two rows, the same outline counts up, and no outline is its own row", () => {
    let record = WITH_ID;
    for (const signal of [{ ...DIALOG, outline: OUTLINE }, { ...DIALOG, outline: "eb410cf9" }, { ...DIALOG, outline: OUTLINE }, DIALOG, { ...DIALOG, screen: SCREEN, outline: OUTLINE }]) {
      record = noteTrouble(record, signal, ON);
    }
    expect(record.trouble).toEqual([
      { ...DIALOG, outline: OUTLINE, linked: false, count: 2 },
      { ...DIALOG, outline: "eb410cf9", linked: false, count: 1 },
      { ...DIALOG, linked: false, count: 1 },
      { ...DIALOG, screen: SCREEN, outline: OUTLINE, linked: false, count: 1 },
    ]);
  });

  test("two stages are two rows, and the cap stays", () => {
    let record = WITH_ID;
    record = noteTrouble(record, { ...SEND, stage: "mismatch" }, ON);
    record = noteTrouble(record, { ...SEND, stage: "no_evidence" }, ON);
    record = noteTrouble(record, { ...SEND, stage: "mismatch" }, ON);
    expect(record.trouble.map((row) => [row.stage, row.count])).toEqual([["mismatch", 2], ["no_evidence", 1]]);
    let full = WITH_ID;
    for (let at = 0; at < TROUBLE_ROWS_MAX + 5; at++) full = noteTrouble(full, { ...DIALOG, outline: at.toString(16).padStart(8, "0") }, ON);
    expect(full.trouble).toHaveLength(TROUBLE_ROWS_MAX);
  });
});

describe("buildPing: v4", () => {
  test("the schema is 4", () => {
    expect(PING_SCHEMA).toBe(4);
    expect(ping([]).v).toBe(4);
  });

  test("a row without the new fields is byte for byte the v3 row", () => {
    const rows: TroubleRow[] = [
      { ...SEND, linked: false, count: 2 },
      { ...DIALOG, screen: SCREEN, linked: true, count: 1 },
    ];
    expect(JSON.stringify(ping(rows).trouble)).toBe(
      '[{"kind":"send","harness":"claude","version":"2.1.316","mux":"herdr","linked":false,"count":2},{"kind":"dialog","harness":"claude","version":"2.1.316","mux":"herdr","screen":"1c746181","linked":true,"count":1}]',
    );
  });

  test("the fields ride only when present, after screen and before linked, and nothing a record grew rides along", () => {
    const grown = { ...DIALOG, screen: SCREEN, outline: OUTLINE, linked: false, count: 3, rows: ["secret"], paneId: "w1:p1" };
    const rows: TroubleRow[] = [grown, { ...DIALOG, outline: OUTLINE, linked: false, count: 1 }, { ...SEND, stage: "submit_failed", linked: true, count: 4 }];
    expect(JSON.stringify(ping(rows).trouble)).toBe(
      "[" +
        '{"kind":"dialog","harness":"claude","version":"2.1.316","mux":"herdr","screen":"1c746181","outline":"0a4465f5","linked":false,"count":3},' +
        '{"kind":"dialog","harness":"claude","version":"2.1.316","mux":"herdr","outline":"0a4465f5","linked":false,"count":1},' +
        '{"kind":"send","harness":"claude","version":"2.1.316","mux":"herdr","stage":"submit_failed","linked":true,"count":4}' +
        "]",
    );
  });

  test("the worst ping the caps allow, every row with a screen and an outline, stays under 8 KB", () => {
    const trouble = Array.from({ length: TROUBLE_ROWS_MAX }, (): TroubleRow => ({
      kind: "dialog",
      harness: "x".repeat(24),
      version: "1.2.3-beta.1234567890abcdef0123456789",
      mux: "y".repeat(24),
      screen: SCREEN,
      outline: OUTLINE,
      linked: true,
      count: 999,
    }));
    const usage = Array.from({ length: 24 }, (_, at) => ({ harness: `claude-${String(at)}`, mux: "herdr-core", linked: true }));
    const built = buildPing({ id: "a".repeat(32), day: "2026-11-29", version: "1.31.0-edge.12", os: "freebsd", arch: "arm64", installKind: "detached-checkout", line: "stable", role: "member", trouble, usage });
    expect(JSON.stringify(built).length).toBeLessThan(8 * 1024);
  });

  test("the shell sends v4 with the fields, through the injected fetch only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-ping-v4-"));
    try {
      const clock = { now: Date.UTC(2026, 10, 3, 12) };
      const sent: string[] = [];
      const telemetry = createTelemetry({
        stateDir: dir,
        env: {},
        origin: "env",
        version: "1.31.0+fd5a796587",
        installKind: "binary",
        line: () => "stable",
        crewMode: () => "solo",
        now: () => clock.now,
        fetch: async (_url, init) => {
          sent.push(String(init.body));
          return new Response(null, { status: 204 });
        },
        os: "linux",
        arch: "x64",
        newId: () => "1".repeat(32),
      });
      telemetry.observe();
      telemetry.trouble({ ...DIALOG, outline: OUTLINE });
      telemetry.trouble({ ...SEND, stage: "mismatch" });
      clock.now += FIRST_PING_DELAY_MS;
      await telemetry.tick();
      expect(sent).toHaveLength(1);
      const body = JSON.parse(sent[0] ?? "{}");
      expect(body.v).toBe(4);
      expect(body.trouble).toEqual([
        { ...DIALOG, outline: OUTLINE, linked: false, count: 1 },
        { ...SEND, stage: "mismatch", linked: false, count: 1 },
      ]);
      expect(readTelemetryRecord(dir).trouble).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the route's body (POST /api/telemetry/trouble)", () => {
  test("accepts the new fields beside pane and session", () => {
    expect(parseTroubleBody({ ...DIALOG, outline: OUTLINE, pane: "w1:p1" })).toEqual({ signal: { ...DIALOG, outline: OUTLINE }, where: { paneId: "w1:p1", session: null } });
    expect(parseTroubleBody({ ...SEND, stage: "crash", pane: "w1:p1", session: "default" })).toEqual({ signal: { ...SEND, stage: "crash" }, where: { paneId: "w1:p1", session: "default" } });
  });

  test("refuses anything else, as before", () => {
    expect(parseTroubleBody({ ...DIALOG, outline: OUTLINE, skeleton: "option yes" })).toBeNull();
    expect(parseTroubleBody({ ...DIALOG, rows: ["x"] })).toBeNull();
    expect(parseTroubleBody({ ...SEND, stage: "mismatch", reason: "mismatch" })).toBeNull();
    expect(parseTroubleBody({ ...SEND, outline: OUTLINE })).toBeNull();
    expect(parseTroubleBody({ kind: "dialog", harness: "claude", mux: "herdr", outline: OUTLINE })).toBeNull();
  });

  test("a good v4 body is a 204 and counts; a bad one is a 400 and counts nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-trouble-v4-"));
    try {
      const telemetry = createTelemetry({
        stateDir: dir,
        env: {},
        origin: "env",
        version: "1.31.0+fd5a796587",
        installKind: "binary",
        line: () => "stable",
        crewMode: () => "solo",
        now: () => Date.UTC(2026, 10, 6, 12),
        fetch: async () => new Response(null, { status: 204 }),
        os: "linux",
        arch: "x64",
        newId: () => "1".repeat(32),
      });
      expect(telemetryTroubleRoute(telemetry, { ...DIALOG, outline: OUTLINE }).status).toBe(204);
      expect(telemetryTroubleRoute(telemetry, { ...SEND, stage: "submit_failed" }).status).toBe(204);
      expect(telemetryTroubleRoute(telemetry, { ...SEND, stage: "busy" }).status).toBe(400);
      expect(telemetryTroubleRoute(telemetry, { ...DIALOG, outline: "nothex!!" }).status).toBe(400);
      expect(readTelemetryRecord(dir).trouble).toEqual([
        { ...DIALOG, outline: OUTLINE, linked: false, count: 1 },
        { ...SEND, stage: "submit_failed", linked: false, count: 1 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
