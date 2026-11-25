import { describe, expect, it } from "vitest";

import type { SendReceiptRow } from "../surface/send";
import { readReportContext } from "./context";
import { asJsonObject, asJsonString, parseJson, type JsonObject } from "../json";
import type { ReportDoctorRow } from "./context";
import { silhouetteRowsOf, silhouetteSteps } from "./body";
import type { ReportSilhouette } from "./context";
import { CLIPBOARD_LINE, doctorLine, rowsCutLine, FIELD_IDS, fitLink, hasTyped, ISSUE_URL_MAX, issueLink, reportFields, reportText, searchLink, sendLine, signature, type ClientFacts, type ReportContext, type ReportInput } from "./body";
import type { DialogTrouble } from "./store";

// The bridge's answer as JSON, for the reader.
const WIRE: JsonObject = { collie: "1.24.1+abc1234", line: "edge", os: "linux", arch: "x64", mux: "herdr", harness: "claude", harnessVersion: null, screenable: true };
const CONTEXT: ReportContext = { collie: "1.24.1+abc1234", line: "edge", os: "linux", arch: "x64", mux: "herdr", harness: "claude", harnessVersion: null, screenable: true };
const AT = Date.parse("2026-10-25T18:00:00Z");

function row(n: number, extra: Partial<SendReceiptRow> = {}): SendReceiptRow {
  return {
    requestId: `rep-${String(n).padStart(6, "0")}`,
    at: AT + n * 1000,
    mode: "send",
    outcome: "refused",
    reason: "probe_failed",
    keys: ["probe", "Backspace"],
    gapsMs: { probe: 120, s0: 18 },
    harness: "claude",
    version: "2.1.291",
    profileId: "claude@2.1",
    profileStatus: "verified",
    detail: "The probe character changed more than the box.",
    saw: { turn: "idle", modal: "none", composer: "empty" },
    line: "deploy it now",
    ...extra,
  };
}

const SENDS = [row(3), row(2), row(1)];
const BASE: ReportInput = { context: CONTEXT, sends: SENDS, note: "", includeTyped: false, screen: null, app: "1.24.1" };

function query(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

describe("reportFields: local paths stay on the machine", () => {
  it("never prints a row's binary, even from a bridge that sent it", () => {
    const withPath = { ...row(1), binary: "/home/op/.local/share/omp/versions/18.12.6/omp" };
    const input: ReportInput = { ...BASE, sends: [withPath], includeTyped: true, note: "x" };
    const fields = reportFields(input);
    const everything = [fields.title, fields.what, fields.sends, fields.setup, fields.screen, reportText(fields), issueLink(fields), searchLink(input)].join("\n");
    expect(everything).not.toContain("/home/op");
    expect(everything).not.toContain("binary");
    expect(decodeURIComponent(everything)).not.toContain("/home/op");
  });
});

describe("reportFields: a refused code", () => {
  it("a code_rejected send's report holds no screen row", () => {
    // The bridge's detail for this reason is the agent's own error row, read off the screen.
    const rejected = row(1, { reason: "code_rejected", detail: "Invalid code for marker-row-qz7", keys: ["text", "Enter"] });
    const input: ReportInput = { ...BASE, sends: [rejected] };
    const fields = reportFields(input);
    const link = fitLink(fields);
    const everything = [fields.title, fields.what, fields.sends, fields.setup, fields.screen, reportText(fields), link.url, decodeURIComponent(link.url)].join("\n");
    expect(everything).not.toContain("marker-row-qz7");
    expect(fields.sends).toContain("detail: The agent did not take the code.");
  });
});

describe("reportFields: what a report holds by default", () => {
  it("names the trouble, the harness and version from the receipt, and the mux, in the title and the signature", () => {
    const fields = reportFields(BASE);
    expect(fields.title).toBe("Send not landing: refused/probe_failed, claude 2.1.291, herdr");
    expect(signature(BASE)).toBe("collie-sig: send/probe_failed/claude@2.1.291/herdr");
    expect(fields.sends.split("\n").at(-1)).toBe("collie-sig: send/probe_failed/claude@2.1.291/herdr");
  });

  it("lists each send oldest first with id, outcome, reason, keys, gaps, words and detail, and never the text", () => {
    const fields = reportFields(BASE);
    expect(fields.sends).toContain("id=rep-000001");
    expect(fields.sends.indexOf("rep-000001")).toBeLessThan(fields.sends.indexOf("rep-000003"));
    expect(sendLine(row(1), false)).toBe(
      "2026-10-25T18:00:01.000Z  refused/probe_failed  id=rep-000001  mode=send  keys=probe,Backspace  gapsMs=s0:18,probe:120  saw=idle/none/empty\n    detail: The probe character changed more than the box.",
    );
    expect(reportText(fields)).not.toContain("deploy it now");
    expect(fields.screen).toBe("");
  });

  it("a send line carries the person's word as a technical token after queued, and none when there is none (M102 spec 01)", () => {
    expect(sendLine(row(1, { queued: true, word: "arrived", outcome: "unknown", reason: "no_evidence" }), false)).toContain("saw=idle/none/empty  queued  word=arrived");
    expect(sendLine(row(1, { word: "override" }), false)).toContain("saw=idle/none/empty  word=override");
    expect(sendLine(row(1), false)).not.toContain("word=");
  });

  it("puts the setup in one JSON block: version, line, OS, mux, harness, version and profile", () => {
    expect(JSON.parse(reportFields(BASE).setup)).toEqual({
      collie: "1.24.1+abc1234",
      line: "edge",
      app: "1.24.1",
      os: "linux/x64",
      mux: "herdr",
      harness: "claude",
      version: "2.1.291",
      profile: "claude@2.1",
      profileStatus: "verified",
    });
  });

  it("keeps the person's own line, and says what happened when they wrote none", () => {
    expect(reportFields(BASE).what).toBe("Sending kept failing on one pane.");
    expect(reportFields({ ...BASE, note: "  sending a reply to claude  " }).what).toBe("sending a reply to claude");
  });

  it("with no failed send and no pane it is a plain problem report", () => {
    const input: ReportInput = { ...BASE, context: { ...CONTEXT, harness: null }, sends: [], episodes: [{ at: AT, paneId: "w1:p2", sends: [{ requestId: "ep-0000001", outcome: "unknown", reason: "no_evidence" }] }] };
    const fields = reportFields(input);
    expect(fields.title).toBe("Problem report: no pane, herdr");
    expect(fields.sends).toContain("Earlier on this device:");
    expect(fields.sends).toContain("pane=w1:p2  unknown/no_evidence id=ep-0000001");
  });
});

describe("the two switches change the body", () => {
  it("Include what I typed adds the line the bridge kept, under its send", () => {
    expect(hasTyped(SENDS)).toBe(true);
    expect(hasTyped([row(1, { line: undefined })])).toBe(false);
    const fields = reportFields({ ...BASE, includeTyped: true });
    expect(fields.sends).toContain("    typed: deploy it now");
  });

  it("Include the screen adds the masked rows as their own field", () => {
    const fields = reportFields({ ...BASE, screen: "❯ hello\n• • •" });
    expect(fields.screen).toBe("❯ hello\n• • •");
    expect(reportText(fields)).toContain("### The screen\n\n❯ hello");
  });
});

describe("the link", () => {
  it("opens the from-app form with the title and every field by its id, and asks for no label", () => {
    const fields = reportFields({ ...BASE, screen: "row" });
    const params = query(issueLink(fields));
    expect(issueLink(fields).startsWith("https://github.com/AltanS/collie/issues/new?")).toBe(true);
    expect(params.get("template")).toBe("from-app.yml");
    expect(params.get("title")).toBe(fields.title);
    expect(params.get(FIELD_IDS.what)).toBe(fields.what);
    expect(params.get(FIELD_IDS.sends)).toBe(fields.sends);
    expect(params.get(FIELD_IDS.setup)).toBe(fields.setup);
    expect(params.get(FIELD_IDS.screen)).toBe("row");
    expect(params.has("labels")).toBe(false);
    expect(query(issueLink(reportFields(BASE))).has(FIELD_IDS.screen)).toBe(false);
  });

  it("a short report fits whole: nothing cut, the preview is the whole text", () => {
    const fields = reportFields(BASE);
    const link = fitLink(fields);
    expect(link.cut).toEqual({ screen: "none", doctor: 0, silhouette: "none", sends: 0, note: false });
    expect(link.fields).toEqual(fields);
    expect(link.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
  });

  it("cuts the screen first, from its top, and keeps the bottom rows", () => {
    const screen = Array.from({ length: 40 }, (_, i) => `row ${String(i).padStart(2, "0")} ${"y".repeat(120)}`).join("\n");
    const link = fitLink(reportFields({ ...BASE, screen }));
    expect(link.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    expect(link.cut.screen).toBe("part");
    expect(link.cut.sends).toBe(0);
    expect(link.fields.screen.split("\n").at(-1)).toContain("row 39");
    expect(link.fields.screen).not.toContain("row 00");
    expect(link.fields.sends).toBe(reportFields(BASE).sends);
  });

  it("then drops the oldest sends, keeping the signature line, and stays under the limit", () => {
    const long = Array.from({ length: 10 }, (_, i) => row(i + 1, { detail: "d".repeat(240) })).toReversed();
    const input: ReportInput = { ...BASE, sends: long, screen: "z".repeat(4000) };
    const link = fitLink(reportFields(input), 3000);
    expect(link.url.length).toBeLessThanOrEqual(3000);
    expect(link.cut.screen).toBe("all");
    expect(link.cut.sends).toBeGreaterThan(0);
    expect(link.fields.sends).not.toContain("id=rep-000001");
    expect(link.fields.sends).toContain("id=rep-000010");
    expect(link.fields.sends.split("\n").at(-1)).toBe(signature(input));
    expect(link.cut.note).toBe(false);
  });

  it("cuts the person's own line last", () => {
    const link = fitLink(reportFields({ ...BASE, note: "w".repeat(3000) }), 1500);
    expect(link.url.length).toBeLessThanOrEqual(1500);
    expect(link.cut.note).toBe(true);
    expect(link.cut.sends).toBe(3);
  });

  it("ends even when nothing can make the link fit: the link falls back to the clipboard line", () => {
    const link = fitLink(reportFields({ ...BASE, note: "w".repeat(50) }), 10);
    expect(link.cut.note).toBe(true);
    expect(link.clipboard).toBe(true);
    expect(link.fields.what).toBe(CLIPBOARD_LINE);
  });

  it("the duplicate search looks for the signature line", () => {
    expect(decodeURIComponent(searchLink(BASE))).toBe('https://github.com/AltanS/collie/issues?q=is:issue "collie-sig: send/probe_failed/claude@2.1.291/herdr"');
  });
});

describe("the menu sign of a refused send (issues 861, 863)", () => {
  const refused = (extra: Partial<SendReceiptRow> = {}): SendReceiptRow => row(1, { outcome: "refused", reason: "menu_open", keys: [], saw: { turn: "idle", modal: "unreadable", composer: "unknown" }, ...extra });

  it("a refused send with a menu sign prints sign=<kind>@<row>", () => {
    const line = sendLine(refused({ menuSign: { kind: "hint", row: 17 } }), false);
    expect(line).toContain("refused/menu_open");
    expect(line).toContain("saw=idle/unreadable/unknown  sign=hint@17");
    expect(sendLine(refused({ menuSign: { kind: "pointed-list", row: 3 }, queued: true, word: "override" }), false)).toContain("sign=pointed-list@3  queued  word=override");
    expect(reportText(reportFields({ ...BASE, sends: [refused({ menuSign: { kind: "numbered", row: 9 } })] }))).toContain("sign=numbered@9");
  });

  it("a send with no menu sign prints no sign", () => {
    expect(sendLine(refused(), false)).not.toContain("sign=");
    expect(sendLine(row(1), false)).not.toContain("sign=");
  });

  it("the sign holds no screen text: kind and row only, and a receipt with rows or a stray kind prints none of it", () => {
    const marker = "MARKER-SCREEN-TEXT-7f3a";
    // A receipt the way a bridge could send it: rows beside the sign, and a kind that is no kind of ours.
    const withRows = { ...refused({ menuSign: { kind: "yes-no", row: 5 } }), rows: [marker, `1. ${marker}`] };
    // SAFETY: the test plays a bridge that sent a kind outside MENU_SIGN_KINDS; sendLine must print none of it.
    const stray = refused({ menuSign: { kind: marker as never, row: 4 } });
    const noIndex = refused({ menuSign: { kind: "hint", row: Number.NaN } });
    const input: ReportInput = { ...BASE, sends: [stray, noIndex, withRows] };
    const fields = reportFields(input);
    const everything = [fields.title, fields.what, fields.sends, fields.setup, reportText(fields), issueLink(fields), decodeURIComponent(issueLink(fields)), searchLink(input)].join("\n");
    expect(everything).not.toContain(marker);
    expect(fields.sends).toContain("sign=yes-no@5");
    expect(fields.sends.match(/sign=/gu)).toHaveLength(1);
  });

  it("the longest report still fits the link, and the cut order is the same with signs", () => {
    const signs = (n: number) => refused({ requestId: `rep-${String(n).padStart(6, "0")}`, at: AT + n * 1000, detail: "d".repeat(240), menuSign: { kind: "pointed-list", row: 23 } });
    const doctor: readonly ReportDoctorRow[] = [
      { check: "sends-claude", status: "warn", detail: "s".repeat(150), harness: "claude" },
      { check: "holds-claude", status: "warn", detail: "h".repeat(150), harness: "claude" },
      { check: "screen-claude", status: "warn", detail: "c".repeat(150), harness: "claude" },
    ];
    const sends = Array.from({ length: 10 }, (_, i) => signs(i + 1)).toReversed();
    const plain = sends.map(({ menuSign: _sign, ...rest }) => rest);
    const input = (list: readonly SendReceiptRow[]): ReportInput => ({ ...BASE, sends: list, context: { ...CONTEXT, doctor }, screen: "z".repeat(5000), note: "n".repeat(600) });
    // The stage a link reached: the screen goes first, then the doctor rows, then the sends, then the note.
    const stage = (link: ReturnType<typeof fitLink>): number => (link.cut.note ? 4 : link.cut.sends > 0 ? 3 : link.cut.doctor > 0 ? 2 : link.cut.screen !== "none" ? 1 : 0);
    for (const list of [sends, plain]) {
      const full = reportFields(input(list));
      const whole = fitLink(full);
      expect(whole.clipboard).toBe(false);
      expect(whole.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
      expect(whole.fields.sends.split("\n").at(-1)).toBe(signature(input(list)));
      let last = 0;
      for (let max = ISSUE_URL_MAX; max > 400; max -= 50) {
        const link = fitLink(full, max);
        if (link.clipboard) break;
        expect(link.url.length).toBeLessThanOrEqual(max);
        expect(stage(link)).toBeGreaterThanOrEqual(last);
        last = stage(link);
      }
      expect(last).toBe(4);
    }
    // A sign costs a few bytes a line: `  sign=pointed-list@23`.
    expect(sendLine(signs(1), false).length - sendLine(plain[0]!, false).length).toBe("  sign=pointed-list@23".length);
  });
});

describe("the link budget (M80 spec 02): a long screen never costs the body", () => {
  // A pi screen: rows padded to 280 columns, the input box and its rules at the bottom.
  const pad = (text: string): string => text.padEnd(280, " ");
  const long = (rows: number): string =>
    [...Array.from({ length: rows }, (_, i) => pad(`transcript ${String(i).padStart(4, "0")} ${"é".repeat(30)}`)), pad("─".repeat(80)), pad("❯ the box that matters"), pad("─".repeat(80))].join("\n");
  const DOCTOR: readonly ReportDoctorRow[] = [{ check: "sends-pi", status: "warn", detail: "3 refused (probe_failed 3)", harness: "pi" }];
  const INPUT: ReportInput = { ...BASE, context: { ...CONTEXT, doctor: DOCTOR } };

  it("a long 20 KB screen gives a URL under the budget whose body keeps the collie-sig line and the setup block", () => {
    const screen = long(60);
    expect(screen.length).toBeGreaterThan(16_000);
    const link = fitLink(reportFields({ ...INPUT, screen }));
    expect(link.clipboard).toBe(false);
    expect(link.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    const params = query(link.url);
    expect(params.get(FIELD_IDS.sends)?.split("\n").at(-1)).toBe("collie-sig: send/probe_failed/claude@2.1.291/herdr");
    expect(params.get(FIELD_IDS.setup)).toBe(reportFields(INPUT).setup);
    expect(params.get(FIELD_IDS.what)).toBe("Sending kept failing on one pane.");
    expect(reportText(link.fields)).toContain("### Setup");
  });

  it("the budget leaves room for GitHub's sign-in redirect, which carries the link encoded again", () => {
    const link = fitLink(reportFields({ ...INPUT, screen: long(60) }));
    expect(encodeURIComponent(link.url).length).toBeLessThan(8192);
  });

  it("cuts the screen from the top, says how many rows with a '... N rows cut' line, and keeps the box at the bottom", () => {
    const link = fitLink(reportFields({ ...INPUT, screen: long(60) }));
    const rows = link.fields.screen.split("\n");
    const cut = Number(/^\.\.\. (\d+) rows cut$/u.exec(rows[0] ?? "")?.[1]);
    expect(cut).toBeGreaterThan(0);
    expect(cut + rows.length - 1).toBe(63);
    expect(rows.at(-2)).toBe("❯ the box that matters");
    expect(rowsCutLine(1)).toBe("... 1 row cut");
  });

  it("trims trailing spaces per row before the budget, so padded rows do not spend it", () => {
    const fields = reportFields({ ...INPUT, screen: `${pad("a")}\n${pad("")}\n${pad("b")}\n${pad("")}\n` });
    expect(fields.screen).toBe("a\n\nb");
    // 30 padded rows are 30 short rows once trimmed: they fit whole.
    const link = fitLink(reportFields({ ...INPUT, screen: Array.from({ length: 30 }, (_, i) => pad(`row ${String(i)}`)).join("\n") }));
    expect(link.cut.screen).toBe("none");
  });

  it("a report that cannot fit even without its screen goes to the clipboard: the link carries one line, no empty body", () => {
    // The setup block is never cut, so a setup that alone passes the budget cannot be sent by link.
    const huge = Array.from({ length: 12 }, (_, i) => row(i + 1, { detail: "d".repeat(900) })).toReversed();
    const input: ReportInput = { ...INPUT, sends: huge, screen: long(20), app: "a".repeat(6000) };
    const link = fitLink(reportFields(input));
    expect(link.clipboard).toBe(true);
    expect(link.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    const params = query(link.url);
    expect(params.get(FIELD_IDS.what)).toBe(CLIPBOARD_LINE);
    expect(params.get("title")).toBe(reportFields(input).title);
    // The whole report, collie-sig line and setup included, is what Copy report holds.
    expect(reportText(reportFields(input))).toContain("collie-sig: send/probe_failed/claude@2.1.291/herdr");
    expect(reportText(reportFields(input))).toContain("### Setup");
  });
});

describe("readReportContext", () => {
  it("reads the bridge's answer field by field and refuses a body that is not one", () => {
    expect(readReportContext({ ...WIRE, screen: "x" })).toEqual({ ...CONTEXT, screen: "x" });
    expect(readReportContext({ ...WIRE, line: "nightly", harness: null })).toEqual({ ...CONTEXT, line: null, harness: null });
    expect(readReportContext({ collie: "1.0.0" })).toBeNull();
    expect(readReportContext("<html>")).toBeNull();
  });
});

describe("reportFields: from the unread-dialog card (amendment 2026-10-28, #554)", () => {
  const DIALOG: DialogTrouble = {
    agent: "claude",
    key: "Escape",
    verdicts: [
      { name: "prompt-select", result: "null" },
      { name: "menu", result: "threw: row 3 out of range" },
      { name: "autocomplete", result: "found" },
    ],
  };
  const CLIENT: ClientFacts = { appBuild: "1.24.2-abc1234", serverBuild: "1.24.2-def5678", userAgent: "Mozilla/5.0 (Linux; Android 16) Test", viewport: "412x915", standalone: true };
  const INPUT: ReportInput = { ...BASE, dialog: DIALOG, client: CLIENT };

  it("titles the report by the dialog, with the harness and version from the receipt and the mux", () => {
    expect(reportFields(INPUT).title).toBe("Cannot read a dialog: claude 2.1.291, herdr");
    expect(reportFields({ ...INPUT, sends: [] }).title).toBe("Cannot read a dialog: claude, herdr");
    // No receipt and no context: the card's own adapter names the harness.
    expect(reportFields({ ...INPUT, sends: [], context: null }).title).toBe("Cannot read a dialog: claude, unknown mux");
  });

  it("holds the card's reason line and every detector's verdict instead of the sends, then the signature", () => {
    const fields = reportFields(INPUT);
    expect(fields.sends).toBe(
      [
        "Collie cannot read this dialog.",
        "    card key: Escape",
        "    detectors of the claude reader on this screen:",
        "    prompt-select: null",
        "    menu: threw: row 3 out of range",
        "    autocomplete: found",
        "collie-sig: dialog/unread/claude@2.1.291/herdr",
      ].join("\n"),
    );
    expect(fields.sends).not.toContain("rep-000003");
    expect(signature(INPUT)).toBe("collie-sig: dialog/unread/claude@2.1.291/herdr");
    expect(fields.what).toBe("The phone showed a dialog it could not read.");
    expect(reportText(fields)).toContain("### What went wrong\n\nCollie cannot read this dialog.");
  });

  it("says so when the adapter names no detectors", () => {
    expect(reportFields({ ...INPUT, dialog: { ...DIALOG, verdicts: [] } }).sends).toContain("    (this adapter names no dialog detectors)");
  });

  it("adds the phone's build, the bridge's build, the browser, the viewport and standalone to the setup", () => {
    const setup: unknown = JSON.parse(reportFields(INPUT).setup);
    expect(setup).toMatchObject({
      collie: "1.24.1+abc1234",
      mux: "herdr",
      appBuild: "1.24.2-abc1234",
      serverBuild: "1.24.2-def5678",
      userAgent: "Mozilla/5.0 (Linux; Android 16) Test",
      viewport: "412x915",
      standalone: "yes",
    });
    expect(JSON.parse(reportFields({ ...INPUT, client: { ...CLIENT, standalone: false, serverBuild: null } }).setup)).toMatchObject({ standalone: "no", serverBuild: null });
    // A report about sends keeps its setup as it was.
    expect(JSON.parse(reportFields(BASE).setup)).not.toHaveProperty("userAgent");
  });

  it("cuts the screen to fit and never the reason line or a verdict", () => {
    const screen = Array.from({ length: 40 }, (_, i) => `row ${String(i)} ${"x".repeat(200)}`).join("\n");
    const link = fitLink(reportFields({ ...INPUT, screen }));
    expect(link.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    expect(link.cut.screen).not.toBe("none");
    expect(link.cut.sends).toBe(0);
    expect(link.fields.sends).toBe(reportFields(INPUT).sends);
  });
});

describe("the doctor rows in the setup block (M71 spec 05)", () => {
  const DOCTOR: readonly ReportDoctorRow[] = [
    { check: "sends-claude", status: "warn", detail: `3 refused (probe_failed 3) · last 7 days ${"s".repeat(200)}`, harness: "claude" },
    { check: "sends-codex", status: "ok", detail: `2 sent · last 7 days ${"t".repeat(200)}`, harness: "codex" },
    { check: "holds-claude", status: "warn", detail: `held 12 min for a running turn (req-h000-abcdef) ${"h".repeat(200)}`, harness: "claude" },
    { check: "screen-claude", status: "warn", detail: `stale screen 0 · probe failed 3 · longest run 3 ${"c".repeat(200)}`, harness: "claude" },
    { check: "screen-codex", status: "ok", detail: `stale screen 1 · probe failed 0 · longest run 1 ${"x".repeat(200)}`, harness: "codex" },
  ];
  const WITH_DOCTOR: ReportInput = { ...BASE, context: { ...CONTEXT, doctor: DOCTOR } };
  const setupOf = (fields: { readonly setup: string }): JsonObject => asJsonObject(parseJson(fields.setup)) ?? {};
  const kept = (fields: { readonly setup: string }): string[] => {
    const doctor = setupOf(fields).doctor;
    return Array.isArray(doctor) ? doctor.flatMap((line) => asJsonString(line) ?? []) : [];
  };

  it("lists one line per row, `<status> <check>: <detail>`, in the bridge's order", () => {
    const setup = setupOf(reportFields(WITH_DOCTOR));
    expect(setup.doctor).toEqual(DOCTOR.map(doctorLine));
    expect(doctorLine(DOCTOR[0]!)).toBe(`warn sends-claude: ${DOCTOR[0]!.detail}`);
    // The rows sit with the rest of the setup, which keeps every key it had.
    expect(setup).toMatchObject({ collie: "1.24.1+abc1234", mux: "herdr", harness: "claude" });
    expect(reportText(reportFields(WITH_DOCTOR))).toContain("warn sends-claude: 3 refused (probe_failed 3)");
  });

  it("has no doctor key when there are no rows, or the bridge sent none", () => {
    expect(setupOf(reportFields(BASE))).not.toHaveProperty("doctor");
    expect(setupOf(reportFields({ ...BASE, context: { ...CONTEXT, doctor: [] } }))).not.toHaveProperty("doctor");
    expect(setupOf(reportFields({ ...BASE, context: null }))).not.toHaveProperty("doctor");
  });

  it("the rows follow the phone's own facts from the unread-dialog card", () => {
    const client: ClientFacts = { appBuild: "a1", serverBuild: "b2", userAgent: "UA", viewport: "390x844", standalone: true };
    const keys = Object.keys(setupOf(reportFields({ ...WITH_DOCTOR, client })));
    expect(keys.at(-1)).toBe("doctor");
    expect(keys).toContain("appBuild");
  });

  it("cuts after the screen: the screen goes whole before one doctor row leaves", () => {
    const full = reportFields({ ...WITH_DOCTOR, screen: "z".repeat(600) });
    const withoutScreen = issueLink({ ...full, screen: "" }).length;
    const link = fitLink(full, withoutScreen - 1);
    expect(link.cut.screen).toBe("all");
    expect(link.cut.doctor).toBe(1);
    expect(link.cut.sends).toBe(0);
    expect(kept(link.fields)).toEqual(DOCTOR.slice(0, 4).map(doctorLine));
  });

  it("cuts screen-* rows first, then holds-*, then sends-*, and every doctor row before any send", () => {
    const full = reportFields(WITH_DOCTOR);
    const order: string[] = [];
    let sawSendCut = false;
    for (let max = issueLink(full).length; max > 400; max -= 40) {
      const link = fitLink(full, max);
      // Below the setup block's own size nothing fits and the clipboard line takes over.
      if (link.clipboard) break;
      expect(link.url.length <= max || link.cut.note).toBe(true);
      const left = kept(link.fields).map((line) => line.split(" ")[1]!.replace(/:$/u, ""));
      expect(link.cut.doctor).toBe(DOCTOR.length - left.length);
      // A send leaves only once no doctor row is left, and then the doctor key is gone from the setup.
      if (link.cut.sends > 0) {
        sawSendCut = true;
        expect(left).toEqual([]);
        expect(setupOf(link.fields)).not.toHaveProperty("doctor");
      }
      // What is left is always a prefix in kind order: a screen row stays only with every holds and sends row.
      const kinds = left.map((check) => check.split("-")[0]!);
      if (kinds.includes("screen")) expect(kinds.filter((kind) => kind !== "screen")).toEqual(["sends", "sends", "holds"]);
      if (kinds.includes("holds")) expect(kinds.filter((kind) => kind === "sends")).toHaveLength(2);
      for (const check of DOCTOR.map((doctorRow) => doctorRow.check)) if (!left.includes(check) && !order.includes(check)) order.push(check);
      // The signature line is never cut.
      expect(link.fields.sends.split("\n").at(-1)).toBe(signature(WITH_DOCTOR));
    }
    expect(sawSendCut).toBe(true);
    expect(order).toEqual(["screen-codex", "screen-claude", "holds-claude", "sends-codex", "sends-claude"]);
  });

  it("the rest of the setup survives the cut byte for byte, and Copy report keeps every row", () => {
    const full = reportFields(WITH_DOCTOR);
    const link = fitLink(full, issueLink(full).length - 1);
    expect(link.cut.doctor).toBe(1);
    const { doctor: _cut, ...rest } = setupOf(link.fields);
    const { doctor: _all, ...whole } = setupOf(full);
    expect(rest).toEqual(whole);
    expect(kept(full)).toHaveLength(DOCTOR.length);
  });
});

// ── The screen's shape (amendment 2026-11-25) ────────────────────────────────

/** A shape as the bridge answers it: four sizes, each packed (a stand-in string here) with its blanked rows. */
function silhouette(packedLength: number): ReportSilhouette {
  const variant = (rows: number) => ({ rows, total: 40, hash: "0123456789abcdef", packed: "Q".repeat(Math.round((packedLength * rows) / 40)), text: Array.from({ length: rows }, () => "│ aaaa 0 │") });
  return {
    at: "refusal",
    cols: 120,
    variants: [variant(40), variant(30), variant(20), variant(10)],
    reader: { src: "styled", profile: "claude", status: "verified", range: "2.1.0 - 2.1.*", version: "2.1.300", frame: { top: 30, prompt: 31, bottom: 33 }, placeholder: false, cues: [{ kind: "pointer-row", row: 35 }], strength: "strong", sign: { kind: "pointer", row: 35 } },
  };
}

describe("reportFields: the screen's shape", () => {
  it("carries the header, the reader line of codes and the packed body in the form field shape", () => {
    const input: ReportInput = { ...BASE, silhouette: silhouette(400) };
    const fields = reportFields(input);
    const [header, reader, packed] = fields.silhouette.split("\n");
    expect(header).toBe("shape1 cols=120 rows=40/40 at=refusal h=0123456789abcdef");
    expect(reader).toBe("reader: src=styled profile=claude status=verified range=2.1.0-2.1.* version=2.1.300 frame=30,31,33 placeholder=no cues=pointer-row@35 strength=strong sign=pointer@35");
    expect(packed).toBe("Q".repeat(400));
    expect(query(issueLink(fields)).get(FIELD_IDS.silhouette)).toBe(fields.silhouette);
    expect(reportText(fields)).toContain(`### The screen's shape\n\n${fields.silhouette}`);
  });

  it("a reader line word that is no code prints a dash, so a bridge cannot put text into it", () => {
    const loud = silhouette(10);
    const input: ReportInput = { ...BASE, silhouette: { ...loud, reader: { ...loud.reader, profile: "a person's words here", version: "x y" } } };
    expect(reportFields(input).silhouette.split("\n")[1]).toContain("profile=- status=verified range=2.1.0-2.1.* version=- ");
  });

  it("is absent when the switch is off", () => {
    expect(reportFields({ ...BASE, silhouette: null }).silhouette).toBe("");
    expect(query(issueLink(reportFields(BASE))).has(FIELD_IDS.silhouette)).toBe(false);
  });

  it("the longest report with a 40-row capture at 184 columns fits the link uncut", () => {
    // 1600 packed characters is above the largest packed capture measured (1564, a 119-column omp screen).
    const doctor: ReportDoctorRow[] = [
      { check: "sends-claude", status: "warn", detail: "3 refused (probe_failed 3)", harness: "claude" },
      { check: "holds-claude", status: "ok", detail: "no hold open", harness: "claude" },
      { check: "screen-claude", status: "ok", detail: "the screen reads", harness: "claude" },
    ];
    const input: ReportInput = { ...BASE, context: { ...CONTEXT, doctor }, silhouette: silhouette(1600) };
    const fields = reportFields(input);
    const link = fitLink(fields, ISSUE_URL_MAX, silhouetteSteps(input));
    expect(link.cut).toEqual({ screen: "none", doctor: 0, silhouette: "none", sends: 0, note: false });
  });

  it("is cut after the screen and the doctor rows and before the sends: smaller sizes first, then its reader line alone", () => {
    const doctor: ReportDoctorRow[] = [{ check: "sends-claude", status: "warn", detail: "s".repeat(150), harness: "claude" }];
    const input: ReportInput = { ...BASE, context: { ...CONTEXT, doctor }, screen: Array.from({ length: 40 }, (_, i) => `row ${String(i)} ${"w".repeat(60)}`).join("\n"), silhouette: silhouette(4000) };
    const fields = reportFields(input);
    const link = fitLink(fields, ISSUE_URL_MAX, silhouetteSteps(input));
    expect(link.cut.screen).toBe("all");
    expect(link.cut.doctor).toBe(1);
    expect(link.cut.silhouette).toBe("part");
    expect(link.cut.sends).toBe(0);
    // The rows near the box stay: a smaller size keeps the bottom rows.
    expect(silhouetteRowsOf(link.fields.silhouette)).toBeLessThan(40);
    expect(silhouetteRowsOf(link.fields.silhouette)).toBeGreaterThan(0);

    const huge: ReportInput = { ...input, silhouette: silhouette(40000) };
    const cut = fitLink(reportFields(huge), ISSUE_URL_MAX, silhouetteSteps(huge));
    expect(cut.cut.silhouette).toBe("all");
    expect(cut.fields.silhouette.startsWith("reader: ")).toBe(true);
    expect(cut.cut.sends).toBe(0);
  });
});

describe("sendLine: the receipt facts that hold no text", () => {
  it("prints cap, draftSeen, textAlreadyTyped and late when the row has them, and never the text length or the rows hash", () => {
    const withFacts = row(1, { cap: { count: 3, limit: 3, harness: "claude", version: "2.1.291" }, draftSeen: true, textAlreadyTyped: true, late: "returned" });
    const line = sendLine(withFacts, false);
    expect(line).toContain("cap=3/3");
    expect(line).toContain("draftSeen");
    expect(line).toContain("textAlreadyTyped");
    expect(line).toContain("late=returned");
    expect(line).not.toContain("textLength");
    expect(line).not.toContain("rowsHash");
  });
});
