// pi and omp in the browser leg. Scenario 1 needs no model turn and always runs. Scenarios 2 to 5
// spend turns, so they run only when harnesses.ts says the harness has a working provider (a key file
// in COLLIE_RIG_KEY_FILE); otherwise they report "not reached" with the reason.
//
// What Collie lifts for these two (web/src/lib/harness/pi/ASK_NOTES.md, omp/ASK_NOTES.md,
// omp/SWITCH_NOTES.md, ADR 0077, ADR 0079): a pick-one question and a permission select are cards on
// both, and omp's Model shortcut opens `/switch`, which lifts as the `Switch Model` card. pi's
// `/model` selector stays raw, with the "Collie cannot read this dialog" card and the Keys board.
// So scenario 1 drives pi's selector through the Keys board and omp's through its lifted card, and
// scenario 3 asks a pick-one question.
//
// History for scenario 5 costs seven model turns: since 1.23.0 a page is the last six prompts with all
// that follows each (at least 40 rows), so the cold page starts at the second prompt and the first
// is the older page. After the first prompt come 45 shell lines (`!echo`) sent through the bridge's
// send API; pi and omp record each as a note of its own and run it without the model, and they pad
// the rows past the 40-row floor.
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { devices, type Locator, type Page } from "@playwright/test";

import { ARM_DWELL_MS } from "../../src/lib/arm";
import { asJsonObject, asJsonString } from "../../src/lib/json";
import { SETUPS, harnessDirs, type HarnessId } from "./harnesses";
import {
  NotReached,
  askOn,
  coldPageHasOlder,
  PHONE_DEVICE,
  capture,
  captureScreen,
  expect,
  freeSurface,
  message,
  openSession,
  phoneContext,
  phoneOn,
  runScenario,
  sendFromComposer,
  settledReceipt,
  spendTurn,
  tap,
  tapWords,
  test,
  waitIdle,
  type Rig,
  type ScenarioResult,
  type Session,
  type TapLog,
  type TapRecorder,
  type Trail,
} from "./leg";
import { probeRefused, sendRefusal } from "./picker-open";
import { muxOf, sleep } from "./rig-lib";

const PHONE = devices[PHONE_DEVICE];
const REPLY_MS = 120_000;

/** Prompts the Load older case seeds: the live page holds the last six, so the seventh is the older page. */
const HISTORY_PROMPTS = 7;

/**
 * Lines for a check that looks for a reply anywhere on the screen. On the Herdr core a read without
 * `purpose=older` is the screen alone, cut to its last `lines` rows, and the rig's core terminal is
 * 120 rows tall (hc's size when no viewer is attached). pi keeps its editor at the foot of that screen
 * and draws the conversation from the top, so the last 60 rows held only blank rows and the editor
 * (M79 report 06). More lines than the screen has reads all of it on the core; on Herdr it reads more
 * history, which a check split at the last prompt does not mind.
 */
const WHOLE_SCREEN = 200;

/**
 * The Load older case's budget on the Herdr core. It seeds 52 sends (7 prompts and 45 shell lines), and
 * a Collie send costs about 6.4 s on the core against well under a second on Herdr: the core answers a
 * key about 3 s after a raw write (hc 0.1.14), and the Send Protocol's box probe and its submit are a
 * write and a key each. The 52 sends alone are over 5.5 minutes, past the leg's 6 (M79 report 06).
 */
const CORE_LOAD_OLDER_MS = 12 * 60_000;

type RawPickerPlan = {
  readonly kind: "keys";
  /** A row the selector prints only while it is open, at any of its levels. */
  readonly selectorOpen: RegExp;
  /** The Keys board keys that commit the pointed model, in order, from the selector's first level. */
  readonly commitKeys: readonly string[];
};

type PickerPlan = RawPickerPlan | { readonly kind: "switch" };

interface Plan {
  /** How scenario 1 drives the Model shortcut's picker: raw Keys board (pi) or lifted `/switch` card (omp). */
  readonly picker: PickerPlan;
  /** The footer once the session runs on the committed model. */
  readonly footer: RegExp;
  /** The permission request, the folder or file it touches, and how the screen shows the answer. */
  readonly permission: {
    readonly prompt: string;
    readonly option: RegExp;
    /** The Keys board keys that give the same answer when the phone shows the dialog raw. */
    readonly rawKeys: readonly string[];
    readonly prepare: (project: string) => void;
    readonly took: (project: string, screen: string) => boolean;
  };
  /** The pick-one question and the option the phone taps. */
  readonly question: { readonly prompt: string; readonly option: string };
}

const PLANS = {
  pi: {
    picker: {
      kind: "keys",
      selectorOpen: /Enter to select · Ctrl\+S to set as default/,
      commitKeys: ["Enter"],
    },
    footer: /anthropic\/claude-haiku-4\.5/,
    // permission-gate.ts asks before `chmod … 777` (and `rm -rf`, which the phone's own destructive
    // guard would hold for a second tap). The phone answers No, so the mode stays 644.
    permission: {
      prompt: "Run this exact bash command and nothing else: chmod 777 gate-probe.txt",
      option: /^No$/,
      // The pointer starts on Yes.
      rawKeys: ["Down", "Enter"],
      prepare: (project) => {
        writeFileSync(join(project, "gate-probe.txt"), "gate probe\n");
        chmodSync(join(project, "gate-probe.txt"), 0o644);
      },
      took: (project, screen) => (statSync(join(project, "gate-probe.txt")).mode & 0o777) === 0o644 && /Blocked by user/.test(screen),
    },
    question: { prompt: 'Use the question tool exactly once: ask "Which fruit do you like?" with the options Apple, Banana, Cherry. Do nothing else.', option: "Cherry" },
  },
  omp: {
    // Model on omp's harness bar sends `/switch`, which Collie lifts as the `Switch Model` card
    // (`harness/omp/switch.ts`). Scenario 1 switches to another model from the card and switches
    // back to Haiku 4.5 so later scenarios keep replaying on Haiku 4.5.
    picker: { kind: "switch" },
    footer: /Haiku 4\.5/,
    // omp's tool approval (approval.ts): the rig's config sets `tools.approvalMode: write`, so a bash
    // call asks. The phone approves a harmless touch.
    permission: {
      prompt: "Run this exact bash command and nothing else: touch phone-said-yes.txt",
      option: /^Approve\b/,
      // The pointer starts on Approve.
      rawKeys: ["Enter"],
      prepare: () => undefined,
      took: (project) => existsSync(join(project, "phone-said-yes.txt")),
    },
    // omp draws an option's `preview` behind a rail the Ask reader declines (omp/ASK_NOTES.md), so the
    // phone shows the unread-dialog card. The field is optional, yet Haiku filled it on 2026-10-18:
    // the prompt rules it out, so the case tests the card and not the model's mood.
    question: { prompt: 'Use the ask tool exactly once: ask "Which fruit do you like?" with the options Apple, Banana, Cherry. Give no option a preview. Do nothing else.', option: "Cherry" },
  },
} satisfies Record<"pi" | "omp", Plan>;

for (const harness of ["pi", "omp"] as const) {
  const plan = PLANS[harness];
  const session: Session = { paneId: null, startNote: "not started" };

  test.describe(harness, () => {
    test.describe.configure({ mode: "default" });

    test.beforeAll(async () => {
      Object.assign(session, await openSession(harness));
    });

    test(`1 model picker (${harness}): ${plan.picker.kind === "switch" ? "open /switch card, switch and restore from the phone" : "open it, move, commit from the phone"}`, async ({ browser, rig }) => {
      await runScenario(harness, "picker", session, async (pane, trail) => {
        const { context, page, recorder } = await phoneOn(browser, rig, pane, PHONE);
        try {
          if (plan.picker.kind === "switch") return await pickerBySwitchCard(plan.footer, rig, page, recorder, pane, trail);
          return await pickerByKeys(harness, plan.picker, plan.footer, rig, page, recorder, pane, trail);
        } finally {
          await context.close();
        }
      });
    });

    test(`2 permission card (${harness})`, async ({ browser, rig }) => {
      await runScenario(harness, "permission", session, async (pane, trail) => {
        const project = harnessDirs(harness).project;
        spendTurn(harness, "permission request");
        plan.permission.prepare(project);
        const { context, page, recorder } = await phoneOn(browser, rig, pane, PHONE);
        try {
          trail.log.push(await sendFromComposer(page, recorder, plan.permission.prompt, "send the request"));
          const option = page.getByRole("button", { name: plan.permission.option });
          const unread = page.getByRole("group", { name: message("unreadDialog.caption") });
          await option
            .first()
            .or(unread)
            .first()
            .waitFor({ state: "visible", timeout: 60_000 })
            .catch(() => undefined);
          const shown = await option.first().isVisible().catch(() => false);
          if (!shown && (await unread.isVisible().catch(() => false))) {
            // The dialog is up and the phone cannot read it. A person answers it on the Keys board.
            trail.notes.push("no card: the phone shows the unread-dialog card for the permission dialog");
            await tap(recorder, page.getByRole("group", { name: "Controls" }).getByRole("button", { name: message("composer.controls.keys"), exact: true }), "Keys", { expectAnswer: false });
            for (const key of plan.permission.rawKeys) trail.log.push(await tap(recorder, page.getByRole("button", { name: key, exact: true }).last(), `Keys: ${key}`));
            await waitIdle(rig, pane, REPLY_MS);
            const took = plan.permission.took(project, await rig.screen(pane, 120));
            trail.captures.push(await capture(page, `${harness}-2-permission`), await captureScreen(rig, pane, `${harness}-2-permission`));
            trail.notes.push(took ? "the Keys answer took effect" : "the Keys answer did not show on screen or disk", ...trail.log.map(tapWords));
            return { verdict: "fail", taps: trail.log.length, minTaps: 2, note: trail.notes.join("; "), taps_log: trail.log, captures: trail.captures };
          }
          if (!shown) {
            await waitIdle(rig, pane, REPLY_MS);
            return { verdict: "n/a", taps: null, note: `${harness} ran it without a card to answer (no permission prompt in this config); ${trail.log.map(tapWords).join("; ")}` };
          }
          const t = await tap(recorder, option.first(), "permission answer");
          trail.log.push(t);
          await waitIdle(rig, pane, REPLY_MS);
          const took = plan.permission.took(project, await rig.screen(pane, 120));
          trail.captures.push(await capture(page, `${harness}-2-permission`));
          trail.notes.push(took ? "the answer took effect" : "the answer did not show on screen or disk", ...trail.log.map(tapWords));
          return { verdict: took && trail.log.every((l) => l.worked) ? "pass" : "fail", taps: trail.log.length, minTaps: 2, note: trail.notes.join("; "), taps_log: trail.log, captures: trail.captures };
        } finally {
          await context.close();
        }
      });
    });

    test(`3 question (${harness}): a pick-one card; pick-many is raw by design`, async ({ browser, rig }) => {
      await runScenario(harness, "pick-many", session, async (pane, trail) => {
        spendTurn(harness, "question request");
        const { context, page, recorder } = await phoneOn(browser, rig, pane, PHONE);
        try {
          trail.log.push(await sendFromComposer(page, recorder, plan.question.prompt, "send the request"));
          // The card's button reads the label, then the option's description when the tool gave one.
          const option = page.getByRole("button", { name: new RegExp(`^${plan.question.option}\\b`) });
          await expect(option, "no question card on the phone").toBeVisible({ timeout: 60_000 });
          const t = await tap(recorder, option, plan.question.option);
          trail.log.push(t);
          await waitIdle(rig, pane, REPLY_MS);
          const answered = new RegExp(plan.question.option).test((await rig.screen(pane, WHOLE_SCREEN)).split("Which fruit do you like?").at(-1) ?? "");
          trail.captures.push(await capture(page, `${harness}-3-question`), await captureScreen(rig, pane, `${harness}-3-question`));
          trail.notes.push("pick-one (pick-many is not lifted for this harness)", answered ? `${harness} got ${plan.question.option}` : "the answer did not show", ...trail.log.map(tapWords));
          return { verdict: answered && trail.log.every((l) => l.worked) ? "pass" : "fail", taps: trail.log.length, minTaps: 2, note: trail.notes.join("; "), taps_log: trail.log, captures: trail.captures };
        } finally {
          await context.close();
        }
      });
    });

    test(`4 send while streaming (${harness})`, async ({ browser, rig }) => {
      await runScenario(harness, "stream-send", session, async (pane, trail) => {
        spendTurn(harness, "stream: 150 fruits");
        const { context, page, recorder } = await phoneOn(browser, rig, pane, PHONE);
        try {
          trail.log.push(await sendFromComposer(page, recorder, "List 150 different fruits, one per line, numbered 1 to 150, each with one short sentence about its taste. No other text.", "send the long prompt"));
          if ((await rig.screenUntil(pane, /^\s*1[0-9]\.\s+\S/m, 60_000, 120)) === null) throw new NotReached("the long reply never started streaming");
          spendTurn(harness, "stream: the note sent mid-stream");
          const t = await sendFromComposer(page, recorder, "Stream note: reply with only the word PINEAPPLE-OK.", "send while streaming");
          trail.log.push(t);
          const sent = t.answers.find((answer) => answer.path === "/api/send");
          const settled = sent?.requestId === null || sent?.requestId === undefined ? null : await settledReceipt(rig, pane, sent.requestId, 180_000);
          const reply = (await rig.screenUntil(pane, /^\s*PINEAPPLE-OK\s*$/m, REPLY_MS, 200)) !== null;
          await waitIdle(rig, pane, REPLY_MS);
          trail.captures.push(await capture(page, `${harness}-4-stream-send`));
          const wentIn = settled !== null && (settled.outcome === "sent" || settled.outcome === "effective");
          trail.notes.push(tapWords(t), `receipt settled: ${settled?.outcome ?? "no"}`, reply ? "the note was answered" : "no answer to the note on screen");
          return { verdict: t.worked && wentIn && reply ? "pass" : "fail", taps: trail.log.length, minTaps: 2, note: trail.notes.join("; "), taps_log: trail.log, captures: trail.captures };
        } finally {
          await context.close();
        }
      });
    });

    test(`5 Load older with an empty phone cache (${harness})`, async ({ browser, rig }) => {
      if (muxOf("lead") === "herdr-core") test.setTimeout(CORE_LOAD_OLDER_MS);
      await runScenario(harness, "load-older", session, async (pane, trail) => {
        if (!SETUPS[harness].turns) throw new NotReached(SETUPS[harness].noTurnsReason);
        // Since 1.23.0 a page is the last six prompts with all that follows each (at least 40 rows), so
        // the history is seven prompts: the first, 45 shell lines (no model turn, they pad the rows past
        // the 40-row floor) and six more. The cold page then starts inside the shell lines and the
        // first prompt sits on the older page.
        const deep = asJsonObject(await rig.get(`/api/pane/${encodeURIComponent(pane)}/chat`).catch(() => null));
        if (!coldPageHasOlder(deep)) {
          const seed = await phoneOn(browser, rig, pane, PHONE);
          try {
            for (let n = 1; n <= HISTORY_PROMPTS; n++) {
              spendTurn(harness, `load-older: history prompt ${String(n)} of ${String(HISTORY_PROMPTS)}`);
              trail.log.push(await sendFromComposer(seed.page, seed.recorder, `Reply with exactly DONE-${String(n)} and nothing else.`, `send history prompt ${String(n)}`));
              await rig.screenUntil(pane, new RegExp(`^\\s*DONE-${String(n)}\\s*$`, "m"), REPLY_MS, WHOLE_SCREEN);
              await waitIdle(rig, pane, REPLY_MS);
              if (n === 1) {
                const lines = await seedShellLines(rig, pane, 45);
                trail.notes.push(`history: ${String(HISTORY_PROMPTS)} prompts and ${String(lines)} of 45 shell lines sent through the API (no model turn)`);
              }
            }
          } finally {
            await seed.context.close();
          }
        }
        const cold = asJsonObject(await rig.get(`/api/pane/${encodeURIComponent(pane)}/chat`));
        if (!coldPageHasOlder(cold)) throw new NotReached(`the session holds no more than one page; ${trail.notes.join("; ")}`);
        const coldRows = Array.isArray(cold?.upserts) ? cold.upserts.length : 0;
        trail.notes.push(`cold page: ${String(coldRows)} turns`);
        const context = await phoneContext(browser, rig, PHONE);
        const page = await context.newPage();
        try {
          await page.goto(`/pane/${encodeURIComponent(pane)}`);
          const loadOlder = page.getByRole("button", { name: message("chat.scrollback.loadOlder"), exact: true });
          await expect(loadOlder).toBeAttached({ timeout: 20_000 });
          await loadOlder.scrollIntoViewIfNeeded({ timeout: 10_000 });
          // The pin by its slot, not by its "Your prompt:" name: while the reader moves it is a held or a
          // reported prompt, or "Asked further back" (no such name), and it changes between two calls.
          // Each box is read once and never waited for: a pin that unmounts between a visibility check
          // and a box read made `boundingBox` wait for the whole test timeout (6 and 12 min, 2026-11-18).
          const pin = page.locator('[data-slot="prompt-pin"]');
          const row = await boxOf(loadOlder);
          const pinBox = await boxOf(pin);
          const covered = row !== null && pinBox !== null && pinBox.y < row.y + row.height && row.y < pinBox.y + pinBox.height;
          // Nothing covers the row's centre: the tap lands on the Load older button itself.
          const hit =
            row === null
              ? "no box"
              : await page.evaluate(([x, y]) => {
                  const el = document.elementFromPoint(x!, y!);
                  const button = el?.closest("button");
                  return button === null || button === undefined ? (el?.tagName ?? "nothing") : (button.textContent ?? "").trim().slice(0, 40);
                }, [row.x + row.width / 2, row.y + row.height / 2]);
          trail.notes.push(`pin ${pinBox === null ? "not shown" : "shown"}${covered ? ", OVER the Load older row" : ""}; a tap at the row's centre lands on "${hit}"`);
          const before = await page.locator("[data-block]").count();
          await loadOlder.tap({ timeout: 5000 });
          const grew = await expect
            .poll(async () => page.locator("[data-block]").count(), { timeout: 15_000 })
            .toBeGreaterThan(before)
            .then(() => true)
            .catch(() => false);
          trail.captures.push(await capture(page, `${harness}-5-load-older`));
          trail.notes.push(grew ? "an older page loaded" : "no older page loaded");
          // The row stays free afterwards: when more older turns remain the Load older row is still there,
          // and the pin, shown now that the reader is below the first prompt, must not sit over it.
          await page.waitForTimeout(500);
          const rowAgain = (await loadOlder.count()) > 0;
          if (rowAgain) await loadOlder.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => undefined);
          const rowBox = rowAgain ? await boxOf(loadOlder) : null;
          const pinNow = await boxOf(pin);
          const coveredAfter = rowBox !== null && pinNow !== null && pinNow.y < rowBox.y + rowBox.height && rowBox.y < pinNow.y + pinNow.height;
          trail.notes.push(`after the tap: pin ${pinNow === null ? "not shown" : "shown"}, Load older row ${rowAgain ? (coveredAfter ? "covered by the pin" : "clear of the pin") : "gone (no older turns left)"}`);
          return { verdict: !covered && !coveredAfter && hit.includes(message("chat.scrollback.loadOlder")) && grew ? "pass" : "fail", taps: 1, minTaps: 1, note: trail.notes.join("; "), captures: trail.captures };
        } finally {
          await context.close();
        }
      });
    });
  });
}

/** One read of an element's box, never a wait: an element that is gone reads `null` after a second. */
function boxOf(locator: Locator) {
  return locator.boundingBox({ timeout: 1000 }).catch(() => null);
}

/**
 * A row omp's `/switch` picker prints only while open (`omp/switch.ts`). Checked over 60 rows
 * because on a 120-row herdr-core terminal the box holds 39 window rows plus 10 chrome rows (49).
 */
const SWITCH_OPEN = /╭─ Switch Model ─+╮|use for this session · type to search/;
const SWITCH_TAIL_ROWS = 60;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

interface OpenShortcutResult {
  readonly opened: boolean;
  readonly openTaps: number;
  readonly refusal: string | null;
}

/**
 * Tap the harness bar's Model shortcut and wait for the picker (`selectorOpen`) to appear on screen.
 * Shared by pi (`/model`) and omp (`/switch`). A shortcut the bridge refused typed nothing, so the
 * case never presses Enter after it (M80 spec 08): on 2026-10-31 omp drew a refused probe late,
 * Enter submitted it, and the row read as a cassette mismatch. After `probe_failed` the case waits
 * for the box to read free and taps once more; a second `probe_failed` is its own red, named so.
 */
async function openModelShortcut(
  selectorOpen: RegExp,
  tailRows: number,
  rig: Rig,
  page: Page,
  recorder: TapRecorder,
  pane: string,
  trail: Trail,
): Promise<OpenShortcutResult> {
  const log = trail.log;
  const notes = trail.notes;
  const before = log.length;
  const shortcut = page.getByRole("group", { name: "Harness shortcuts" }).getByRole("button", { name: "Model", exact: true });
  let open = await tap(recorder, shortcut, "Model shortcut");
  log.push(open);
  let opened = (await rig.until(() => rig.tail(pane, tailRows), (text) => selectorOpen.test(text), 4000)) !== null;
  if (!opened && probeRefused(open)) {
    const free = await waitIdle(rig, pane, 10_000);
    notes.push(`the Model shortcut was refused probe_failed, nothing was typed and Enter was not pressed; the box ${free ? "read free" : "did not read free in 10 s"}, the shortcut went again`);
    open = await tap(recorder, shortcut, "Model shortcut (again)");
    log.push(open);
    opened = (await rig.until(() => rig.tail(pane, tailRows), (text) => selectorOpen.test(text), 4000)) !== null;
  }
  const refusal = opened ? null : sendRefusal(open);
  if (refusal !== null) return { opened: false, openTaps: log.length - before, refusal };
  if (!opened) {
    // The phone offers Submit after "typed, not submitted"; a person taps it.
    const submit = page.getByRole("button", { name: message("composer.protocol.submit"), exact: true });
    if (await submit.isVisible().catch(() => false)) {
      log.push(await tap(recorder, submit, "Submit (typed, not sent)"));
      opened = (await rig.until(() => rig.tail(pane, tailRows), (text) => selectorOpen.test(text), 5000)) !== null;
    }
  }
  const keysButton = page.getByRole("group", { name: "Controls" }).getByRole("button", { name: message("composer.controls.keys"), exact: true });
  if (!opened) {
    // Still the slash list over the box: the Keys board's Enter picks its pointed row.
    await tap(recorder, keysButton, "Keys", { expectAnswer: false });
    log.push(await tap(recorder, page.getByRole("button", { name: "Enter", exact: true }), "Keys: Enter"));
    opened = (await rig.until(() => rig.tail(pane, tailRows), (text) => selectorOpen.test(text), 5000)) !== null;
  }
  const openTaps = log.length - before;
  notes.push(`opening took ${String(openTaps)} tap(s): ${log.slice(before).map(tapWords).join(", ")}`);
  return { opened, openTaps, refusal: null };
}

async function failRefusedOpen(harness: HarnessId, refusal: string, rig: Rig, page: Page, pane: string, trail: Trail): Promise<ScenarioResult> {
  const log = trail.log;
  const notes = trail.notes;
  trail.captures.push(await capture(page, `${harness}-1-picker`), await captureScreen(rig, pane, `${harness}-1-picker`));
  const what = refusal === "probe_failed" ? "probe_failed: the probe character did not show in the box" : `refused (${refusal})`;
  notes.push(`opening took ${String(log.length)} tap(s): ${log.map(tapWords).join(", ")}`);
  return { verdict: "fail", taps: log.length, minTaps: 1, note: `${harness}: the Model shortcut ${what}, so nothing was typed and Enter was not pressed; ${notes.join("; ")}`, taps_log: log, captures: trail.captures };
}

/**
 * Scenario 1 for pi: open /model with the Model shortcut (and the phone's own Submit when the
 * shortcut's text was typed but not submitted), then move and commit through the Keys board, the
 * phone's way into a selector Collie shows raw.
 */
async function pickerByKeys(
  harness: HarnessId,
  plan: RawPickerPlan,
  footerPattern: RegExp,
  rig: Rig,
  page: Page,
  recorder: TapRecorder,
  pane: string,
  trail: Trail,
): Promise<ScenarioResult> {
  const log = trail.log;
  const notes = trail.notes;
  const open = await openModelShortcut(plan.selectorOpen, 40, rig, page, recorder, pane, trail);
  if (open.refusal !== null) return failRefusedOpen(harness, open.refusal, rig, page, pane, trail);
  if (!open.opened) {
    trail.captures.push(await capture(page, `${harness}-1-picker`), await captureScreen(rig, pane, `${harness}-1-picker`));
    return { verdict: "fail", taps: log.length, minTaps: 1, note: `${notes.join("; ")}; the selector did not open`, taps_log: log, captures: trail.captures };
  }
  const keysButton = page.getByRole("group", { name: "Controls" }).getByRole("button", { name: message("composer.controls.keys"), exact: true });
  const unread = await page
    .getByRole("group", { name: message("unreadDialog.caption") })
    .isVisible()
    .catch(() => false);
  notes.push(unread ? "the phone shows the unread-dialog card (the selector is raw by design)" : "no unread-dialog card");
  // The choice: one row down and back up, each seen on the screen before the next key.
  if (!(await page.getByRole("button", { name: "Down", exact: true }).isVisible().catch(() => false))) await tap(recorder, keysButton, "Keys", { expectAnswer: false });
  for (const key of ["Down", "Up"]) {
    const was = await rig.tail(pane, 40);
    const t = await tap(recorder, page.getByRole("button", { name: key, exact: true }), `Keys: ${key}`);
    log.push(t);
    const moved = (await rig.until(() => rig.tail(pane, 40), (text) => text !== was, 4000)) !== null;
    if (!t.worked || !moved) notes.push(`${key}: ${t.worked ? "accepted" : "refused"}, screen ${moved ? "moved" : "did not move"}`);
  }
  const commits: TapLog[] = [];
  for (const key of plan.commitKeys) {
    const was = await rig.tail(pane, 40);
    // While the unread-dialog card shows, the pad's Enter asks a second tap (0821f50be), and a second tap inside
    // ARM_DWELL_MS keeps the arm and sends nothing: tap, wait past the dwell, tap the armed key. With no card (pi on
    // herdr-core reads its screen), Enter is one tap.
    const cardShows =
      key === "Enter" &&
      (await page
        .getByRole("group", { name: message("unreadDialog.caption") })
        .isVisible()
        .catch(() => false));
    if (cardShows) {
      log.push(await tap(recorder, page.getByRole("button", { name: key, exact: true }).last(), `Keys: ${key} (arm)`, { expectAnswer: false }));
      await page.waitForTimeout(ARM_DWELL_MS + 100);
    }
    const target = cardShows ? page.getByRole("button", { name: message("keys.pad.tapAgain", { key }), exact: true }).last() : page.getByRole("button", { name: key, exact: true }).last();
    // `.last()`: the unread-dialog card carries an Esc of its own above the Keys board.
    const t = await tap(recorder, target, `Keys: ${key} (commit)`);
    log.push(t);
    commits.push(t);
    const moved = (await rig.until(() => rig.tail(pane, 40), (text) => text !== was, 4000)) !== null;
    if (!t.worked || !moved) notes.push(`${key}: ${t.worked ? "accepted" : "refused"}, screen ${moved ? "moved" : "did not move"}`);
  }
  const closed = (await rig.until(() => rig.tail(pane, 40), (text) => !plan.selectorOpen.test(text), 5000)) !== null;
  const footer = footerPattern.test(await rig.tail(pane, 6));
  trail.captures.push(await capture(page, `${harness}-1-picker`), await captureScreen(rig, pane, `${harness}-1-picker`));
  notes.push(closed ? "the selector closed on the commit" : "the selector stayed open", footer ? "the footer names the model" : "the footer does not name the model");
  const verdict = open.openTaps === 1 && closed && footer && commits.every((t) => t.worked) && log.every((l) => l.worked) ? "pass" : "fail";
  return { verdict, taps: log.length, minTaps: 3 + plan.commitKeys.length, note: notes.join("; "), taps_log: log, captures: trail.captures };
}

/**
 * Wait until the bridge's snapshot carries a live question ask matching `ok`, the phone's own
 * snapshot poll has received that exact ask id, and `card` is visible on screen.
 */
async function waitSwitchCardReady(
  rig: Rig,
  recorder: TapRecorder,
  pane: string,
  card: Locator,
  ok: (labels: readonly string[]) => boolean,
): Promise<boolean> {
  const matched = await rig.until(
    () => rig.pane(pane),
    (p) => {
      const ask = askOn(p);
      return ask !== null && ask.kind === "question" && ok(ask.options.map((o) => o.label));
    },
    10_000,
  );
  const askId = askOn(matched)?.id ?? null;
  if (askId === null) return false;
  const phoneSynced = (await rig.until(async () => recorder.askSeen.at(-1)?.askId ?? null, (id) => id === askId, 10_000)) !== null;
  const visible = await card
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  return phoneSynced && visible;
}

/** omp 18.x labels rows as `provider/id`; omp 19.x labels rows as `<name> · <provider>`. */
function isSwitchModelLabel(label: string): boolean {
  return /^\S+\/\S+$/.test(label) || / · \S/.test(label);
}

/**
 * Scenario 1 for omp: tap the harness bar's Model shortcut (which sends `/switch`), verify the
 * lifted `Switch Model` card (`omp/switch.ts`), tap another model to prove the walk-verify-commit
 * path end-to-end, then reopen `/switch` and switch back to `SETUPS.omp.model` (Haiku 4.5) so later
 * scenarios keep replaying on Haiku 4.5.
 */
async function pickerBySwitchCard(
  footerPattern: RegExp,
  rig: Rig,
  page: Page,
  recorder: TapRecorder,
  pane: string,
  trail: Trail,
): Promise<ScenarioResult> {
  const log = trail.log;
  const notes = trail.notes;
  const startModel = SETUPS.omp.model;
  recorder.watchAsks(pane);
  try {
    const open1 = await openModelShortcut(SWITCH_OPEN, SWITCH_TAIL_ROWS, rig, page, recorder, pane, trail);
    if (open1.refusal !== null) return await failRefusedOpen("omp", open1.refusal, rig, page, pane, trail);
    if (!open1.opened) {
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      return { verdict: "fail", taps: log.length, minTaps: 1, note: `${notes.join("; ")}; the Switch Model picker did not open`, taps_log: log, captures: trail.captures };
    }
    const card = page.getByRole("group", { name: /^Switch Model\b/ });
    if (!SETUPS.omp.turns) {
      // Without credentials or recordings omp may show no usable model; close cleanly and report not reached.
      const closeBtn = card.getByRole("button", { name: /^Close\b/ });
      const unread = page.getByRole("group", { name: message("unreadDialog.caption") });
      await closeBtn
        .or(unread)
        .first()
        .waitFor({ state: "visible", timeout: 8000 })
        .catch(() => undefined);
      if (await closeBtn.isVisible().catch(() => false)) {
        log.push(await tap(recorder, closeBtn, "Switch Model: Close"));
      } else {
        await tap(recorder, page.getByRole("group", { name: "Controls" }).getByRole("button", { name: message("composer.controls.keys"), exact: true }), "Keys", { expectAnswer: false });
        // `.last()`: the unread-dialog card carries an Esc of its own above the Keys board.
        log.push(await tap(recorder, page.getByRole("button", { name: "Esc", exact: true }).last(), "Keys: Esc"));
      }
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      notes.push(`commit not reached: ${SETUPS.omp.noTurnsReason}, the picker offers no usable model`);
      return { verdict: open1.openTaps === 1 && log.every((l) => l.worked) ? "not reached" : "fail", taps: log.length, minTaps: 2, note: notes.join("; "), taps_log: log, captures: trail.captures };
    }

    const isStartLabel = (label: string): boolean =>
      label === startModel || label.startsWith(`${startModel}:`) || (label.includes(" · ") && footerPattern.test(label));
    const startPattern = new RegExp(`^(?:${escapeRegExp(startModel)}(?:\\s|$)|.*${footerPattern.source}.* · )`);

    const ready1 = await waitSwitchCardReady(rig, recorder, pane, card, (labels) => labels.some(isSwitchModelLabel));
    if (!ready1) {
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      return { verdict: "fail", taps: log.length, minTaps: 4, note: `${notes.join("; ")}; Switch Model card did not lift on the phone`, taps_log: log, captures: trail.captures };
    }
    const currentHidden = (await card.getByRole("button", { name: startPattern }).count()) === 0;
    notes.push(currentHidden ? `current model (${startModel}) hidden from card as designed` : `current model (${startModel}) was unexpectedly offered on card`);

    const modelButtons = card.getByRole("button");
    const count = await modelButtons.count();
    let other: Locator | null = null;
    let otherId = "";
    for (let i = 0; i < count; i++) {
      const candidate = modelButtons.nth(i);
      const id =
        (await candidate.innerText().catch(() => ""))
          .split("\n")
          .map((line) => line.trim())
          .find(isSwitchModelLabel) ?? "";
      if (id !== "" && !isStartLabel(id)) {
        other = candidate;
        otherId = id;
        break;
      }
    }
    if (other === null) {
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      return { verdict: "fail", taps: log.length, minTaps: 4, note: `${notes.join("; ")}; no other model offered on Switch Model card`, taps_log: log, captures: trail.captures };
    }

    const pick = await tap(recorder, other, `Switch to ${otherId}`);
    log.push(pick);
    const closed1 = (await rig.until(() => rig.tail(pane, SWITCH_TAIL_ROWS), (text) => !SWITCH_OPEN.test(text), 8000)) !== null;
    await rig.until(() => rig.pane(pane), freeSurface, 8000);
    notes.push(tapWords(pick), closed1 ? `switched to ${otherId} and closed` : `picker stayed open after tapping ${otherId}`);

    // Reopen `/switch` and switch back to Haiku 4.5 so scenarios 2–5 stay on the recorded model.
    const open2 = await openModelShortcut(SWITCH_OPEN, SWITCH_TAIL_ROWS, rig, page, recorder, pane, trail);
    if (open2.refusal !== null) return await failRefusedOpen("omp", open2.refusal, rig, page, pane, trail);
    if (!open2.opened) {
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      return { verdict: "fail", taps: log.length, minTaps: 4, note: `${notes.join("; ")}; Switch Model picker did not reopen`, taps_log: log, captures: trail.captures };
    }
    const ready2 = await waitSwitchCardReady(rig, recorder, pane, card, (labels) => labels.some(isSwitchModelLabel));
    if (!ready2) {
      trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
      return { verdict: "fail", taps: log.length, minTaps: 4, note: `${notes.join("; ")}; Switch Model card did not lift on reopen`, taps_log: log, captures: trail.captures };
    }

    let backButton = card.getByRole("button", { name: startPattern });
    if (!(await backButton.isVisible().catch(() => false))) {
      // On a 40-row Herdr pane (7-row window), the newly picked model enters recents and can push
      // Haiku 4.5 below the visible window. Type the model tail to filter, then tap from the card.
      const query = startModel.split("/").at(-1) ?? startModel;
      await rig.keys(pane, [...query]);
      await rig.until(() => rig.tail(pane, SWITCH_TAIL_ROWS), (text) => text.includes(`> ${query}`), 8000);
      const searchedCard = page.getByRole("group", { name: new RegExp(`^Switch Model[\\s\\S]*> ${escapeRegExp(query)}`) });
      const searchedReady = await waitSwitchCardReady(rig, recorder, pane, searchedCard, (labels) => labels.some(isStartLabel));
      if (!searchedReady) {
        trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
        return { verdict: "fail", taps: log.length, minTaps: 4, note: `${notes.join("; ")}; ${startModel} did not appear in Switch Model card after filtering "${query}"`, taps_log: log, captures: trail.captures };
      }
      backButton = searchedCard.getByRole("button", { name: startPattern });
    }

    const back = await tap(recorder, backButton, `Switch back to ${startModel}`);
    log.push(back);
    const closed2 = (await rig.until(() => rig.tail(pane, SWITCH_TAIL_ROWS), (text) => !SWITCH_OPEN.test(text), 8000)) !== null;
    const footer = (await rig.until(() => rig.tail(pane, 6), (text) => footerPattern.test(text), 5000)) !== null;
    trail.captures.push(await capture(page, "omp-1-picker"), await captureScreen(rig, pane, "omp-1-picker"));
    notes.push(tapWords(back), closed2 ? "picker closed on switch back" : "picker stayed open on switch back", footer ? "the footer names the model" : "the footer does not name the model");
    const verdict = open1.openTaps === 1 && open2.openTaps === 1 && currentHidden && pick.worked && closed1 && back.worked && closed2 && footer && log.every((l) => l.worked) ? "pass" : "fail";
    return { verdict, taps: log.length, minTaps: 4, note: notes.join("; "), taps_log: log, captures: trail.captures };
  } finally {
    // Leave no open `/switch` modal behind if an early failure returned (two Escapes in case a search was typed).
    for (let i = 0; i < 2; i++) {
      if (!SWITCH_OPEN.test(await rig.tail(pane, SWITCH_TAIL_ROWS).catch(() => ""))) break;
      await rig.keys(pane, ["Escape"]).catch(() => undefined);
      await sleep(400);
    }
  }
}

/**
 * Seed history without the model: shell lines (`!echo history-NN`) through the bridge's send API. pi
 * and omp run each one themselves and record it as a note of its own. Returns how many went in.
 */
async function seedShellLines(rig: Rig, pane: string, count: number): Promise<number> {
  let sent = 0;
  for (let i = 1; i <= count; i++) {
    const { json } = await rig.post("/api/send", { id: randomUUID(), pane, text: `!echo history-${String(i).padStart(2, "0")}`, mode: "command" });
    const outcome = asJsonString(asJsonObject(asJsonObject(json)?.receipt)?.outcome);
    if (outcome === "sent" || outcome === "effective") sent++;
    await waitIdle(rig, pane, 10_000);
    await sleep(250);
  }
  return sent;
}
