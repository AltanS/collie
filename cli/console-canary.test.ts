import { describe, expect, test } from "bun:test";
import { createElement } from "react";

import type { Census } from "./census.ts";
import type { ConsoleApp } from "./console.ts";
import {
  commandEntries,
  commandsLines,
  commandsModel,
  type CommandRowInput,
  type ConsoleLine,
  doctorLines,
  doctorModel,
  type DoctorInput,
  headerLines,
  overviewLines,
  overviewModel,
  type OverviewInput,
  pickerLines,
  usageLines,
} from "./console-model.ts";
import type { DoctorView, StatusView } from "./render.ts";

// THE CANARY (M116 spec 03). The console must never draw a secret, a token, a pairing code or address, a
// key or a line of an `.env` file. This plants secret-shaped values in every input the console's models
// take: the status facts and banner, the census, the doctor's table, a read's error, the command table and
// the instance names. Then it draws every view, through the models at three widths and through the real
// screen, and reads every frame for any eight characters in a row of any planted value.
//
// The values are made up for this test. None is a real credential.

const SECRETS = {
  clientToken: "ct_abcdefgh_Zq9XwV3mK7pL2nR8tY4uB6cD1eF5gH0jA2sQ9wE3rT7",
  apiKey: "sk-or-v1-Kd93JfLq0PzX7vB2nM5cR8tY1uW4eA6sD9fG3hJ",
  githubToken: "ghp_Rk2Lm9Np4Qs7Tv1Wx5Yz8Ab3Cd6Ef0Gh2Ij4Kl",
  bearer: "Wq3Er5Ty7Ui9Op1As3Df5Gh7Jk9Lz2Xc4Vb6Nm8",
  vapidPrivate: "Pv8Jq2Lk5Mn9Bv3Cx7Zs1Ad4Fg6Hj0Kl2Qw5Er",
  localSecret: "Ls4Kd8Jf2Hg6Ty0Ui3Op7Az1Sx5Dc9Fv2Gb6Hn0Jm4Q",
  pairingCode: "K7QM3WXP",
  password: "hunterTwoSecretPw9",
  pem: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7",
} as const;

const PLANT = [
  `token ${SECRETS.clientToken}`,
  `key ${SECRETS.apiKey}`,
  `gh ${SECRETS.githubToken}`,
  `Authorization: Bearer ${SECRETS.bearer}`,
  `COLLIE_VAPID_PRIVATE=${SECRETS.vapidPrivate}`,
  `secret ${SECRETS.localSecret}`,
  `https://host.example/settings?pair=${SECRETS.pairingCode}`,
  `password=${SECRETS.password}`,
  `-----BEGIN PRIVATE KEY-----\n${SECRETS.pem}\n-----END PRIVATE KEY-----`,
].join(" ");

const STATUS: StatusView = {
  running: true,
  headline: PLANT,
  rows: ["instance", "bridge", "service", "mux", "local", "tailnet", "proxy", "crew", "pairing"].map((label) => ({ label, value: `${label} ${PLANT}` })),
};

const CENSUS: Census = {
  members: [{ name: `m ${PLANT}`, role: "peer", link: "reachable", version: PLANT, mux: PLANT, panes: 1, host: PLANT }],
  devices: { count: 1, names: [PLANT] },
  sessions: { read: "ok", refusedWith: null, total: 1, byState: { working: 1, blocked: 0, idle: 0, done: 0, unknown: 0 }, withSessionId: 1 },
};

const OVERVIEW: OverviewInput = {
  readAt: 0,
  facts: { running: true, version: `1.0.0 ${PLANT}`, instance: `collie ${PLANT}`, port: 8787, crew: "lead", pairedDevices: 1 },
  status: STATUS,
  census: CENSUS,
  error: null,
};

const FAILED_OVERVIEW: OverviewInput = { readAt: 0, facts: null, status: null, census: null, error: PLANT };

const DOCTOR_VIEW: DoctorView = {
  instance: PLANT,
  heading: PLANT,
  local: [
    { check: `c ${PLANT}`, status: "error", detail: PLANT, remedy: `run \`collie ${PLANT}\`` },
    { check: "two", status: "warn", detail: PLANT, remedy: PLANT },
  ],
  crewTitle: PLANT,
  crew: [{ check: "reach", status: "warn", detail: PLANT, remedy: PLANT }],
  crewNote: [PLANT],
};

const SOLO_DOCTOR: DoctorView = { ...DOCTOR_VIEW, crew: [] };

const DOCTORS: readonly DoctorInput[] = [
  { phase: "done", view: DOCTOR_VIEW, error: null },
  { phase: "done", view: SOLO_DOCTOR, error: null },
  { phase: "running", view: DOCTOR_VIEW, error: null },
  { phase: "failed", view: null, error: PLANT },
];

const ROWS: readonly CommandRowInput[] = [
  { name: "alpha", summary: PLANT, usage: () => [PLANT, PLANT] },
  { name: "beta", summary: PLANT, subcommands: [{ name: "gamma", summary: PLANT, usage: () => [PLANT] }] },
];
const usageOf = (spelling: string, summary: string, usage?: () => readonly string[]): readonly string[] => usage?.() ?? [`usage: collie ${spelling}`, summary];

/** Every 8-character window of every planted value. */
const WINDOWS: readonly string[] = Object.values(SECRETS).flatMap((s) => Array.from({ length: s.length - 7 }, (_, i) => s.slice(i, i + 8)));

function leaks(frame: string): string[] {
  return WINDOWS.filter((w) => frame.includes(w));
}

const text = (lines: readonly ConsoleLine[]): string => lines.map((l) => l.text).join("\n");

describe("no secret-shaped value reaches the console's screen", () => {
  test("the planted text holds every value, so a pass is not a pass on an empty input", () => {
    for (const value of Object.values(SECRETS)) expect(PLANT).toContain(value);
  });

  for (const width of [40, 80, 160]) {
    test(`every model's lines at ${String(width)} columns`, () => {
      const groups = commandsModel(ROWS, usageOf);
      const frames = [
        text(headerLines(overviewModel(OVERVIEW).header, "overview", width)),
        text(overviewLines(overviewModel(OVERVIEW), width, false)),
        text(overviewLines(overviewModel(FAILED_OVERVIEW), width, false)),
        ...DOCTORS.map((d) => text(doctorLines(doctorModel(d), width))),
        text(commandsLines(groups, width, 0)),
        ...commandEntries(groups).map((e) => text(usageLines(e, width))),
        text(pickerLines([PLANT, `collie-${SECRETS.clientToken}`], width, 0)),
      ];
      for (const frame of frames) expect(leaks(frame)).toEqual([]);
    });
  }

  test("every frame the real screen draws, through every view and the picker", async () => {
    // The screen is loaded as `loadUi` loads it, by a dynamic import: only `cli/ui/` imports ink.
    const [{ Console }, { render }] = await Promise.all([import("./ui/console.tsx"), import("./ui/ink-test-render.ts")]);
    const app: ConsoleApp = {
      pick: [PLANT, "collie-next"],
      reader: () => ({ overview: () => Promise.resolve(OVERVIEW), doctor: () => Promise.resolve(DOCTORS[0]!) }),
      commands: commandsModel(ROWS, usageOf),
    };
    const r = render(createElement(Console, { app, onLeave: () => {} }));
    const step = async (key: string): Promise<void> => {
      r.stdin.write(key);
      await new Promise((resolve) => setTimeout(resolve, 80));
    };
    await step("");
    for (const key of ["\r", "", "2", "3", "\r", "\u001B", "j", "\r", "\u001B", "1", "r", "\u001B"]) await step(key);
    expect(r.frames.length).toBeGreaterThan(5);
    for (const frame of r.frames) expect(leaks(frame)).toEqual([]);
    r.unmount();
  });
});
