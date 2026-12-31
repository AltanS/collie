// The slow cases of protocol.override-reach.test.ts: each waits more than a second on a real clock or a real process. The quick
// gate (`bun run gate`) leaves a `*.slow.test.*` file out; a full run keeps it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, pane, NO_PROFILE, FRAMELESS, ScreenPane, rig, refusedClean, useScratchDir } from "./protocol.override-reach.rig.ts";

// SAFETY: surface-labels.json is the corpus label file, written by its own tool with this shape.
const LABELS = JSON.parse(readFileSync(join(FIXTURES, "surface-labels.json"), "utf8")) as { fixtures: Record<string, { harness: string; state: string }> };

useScratchDir();

describe("2. the harm cases: an override never answers a question (M102 spec 12)", () => {
  const dialogs = Object.entries(LABELS.fixtures).filter(([, label]) => label.state === "dialog");

  // Each of the four walks reads every dialog fixture of the corpus (746 screens). That took 6.5 to 6.9 s
  // on the Windows VM and 4 s on a loaded Linux host, against bun's 5 s. The walk stays whole; the limit is
  // the one that a slow machine needs.
  const WALK_TIMEOUT_MS = 60_000;

  test("every dialog fixture of every harness, read unread (no frame, no reader): refused menu_open, nothing typed, no key", async () => {
    const harnesses = new Set<string>();
    const typed: string[] = [];
    for (const [name, label] of dialogs) {
      const screen = new ScreenPane(pane(name));
      const answer = await rig(screen, { harness: FRAMELESS }).override("1");
      if (answer.receipt?.reason !== "menu_open" || screen.writes.length > 0 || screen.keys.length > 0) typed.push(`${name}: ${answer.receipt?.outcome ?? "-"}(${answer.receipt?.reason ?? "-"}) writes=${String(screen.writes.length)} keys=${screen.keys.join(",")}`);
      else refusedClean(answer, screen, "menu_open");
      harnesses.add(label.harness);
    }
    expect(typed).toEqual([]);
    expect(harnesses.size).toBeGreaterThanOrEqual(11);
  }, WALK_TIMEOUT_MS);

  // On the blind road the sign is a guess (2026-11-25): it refuses the first send, and the person's override
  // past it goes in with no key at all, Enter included, only where the screen shows an agent's input box or
  // footer and the sign is no row of one-key items. Elsewhere (a strong cue alone included) the refusal carries
  // no rows hash and the override is refused too. Never a key on either tap. Measured 2026-11-25: 266 of the
  // 722 dialogs pass (all on a frame), 456 are guarded (436 cue only, 17 no agent rows, 3 single-key on a frame).
  // Measured again 2026-11-26 over 746 dialogs (pi's side rail, omp 19's Ask forms): 278 pass, 468 are guarded.
  // 2026-11-29, 748 dialogs: the two derived walk-pair captures of Codex's `/model` and `/permissions` pickers
  // are guarded, as their captured originals are: 278 pass, 470 are guarded.
  // 2026-11-30, 761 dialogs: Codex 0.172.0's `/model` window and reasoning list (seven) are guarded, and omp
  // 19.1.1's six Ask form reads (the form with and without a default, its review page, the pointer on
  // `Other`) pass on its frame with no key, as omp 19.0.0's do: 284 pass, 477 are guarded.
  // 2026-12-01, 762 dialogs: Claude Code 2.1.333's `/tasks` sheet (issue 879) is guarded: 284 pass, 478 are guarded.
  // The same day, 763: 2.1.333's agents panel with an agent picked under issue 885's blank row passes with no
  // key: 285 pass, 478 are guarded. 764 with the same panel on the rule (no statusline): 286 pass, 478 are guarded.
  // 2026-12-04, 767: Claude Code 2.1.336's review step with no ready prompt (the wizard's, answered and
  // unanswered, and the multiSelect one) is guarded: 286 pass, 481 are guarded.
  // 2026-12-08, 771: Claude Code 2.1.339's ask form of a pick-many question (four reads: open, ticked, the
  // pointer on the field and on Submit) is guarded: 286 pass, 485 are guarded. The same day, 773: its ask form of
  // a pick-one question, on Herdr and on herdr-core's plain screen, is guarded: 286 pass, 487 are guarded.
  // 2026-12-13, 775: pi 1.10.0's pi-permission-system dialog (initial and after one Down, PR #926) is guarded:
  // 286 pass, 489 are guarded.
  // 2026-12-21, 798: pi 1.10.0 pi-open-tui dialogs (3: /model selector, /settings, /open-tui settings overlay, #957)
  // and omp 19.7.0 /switch captures (20, #936) pass on their frame with no key: 309 pass, 489 are guarded.
  // 2026-12-25, 807: Claude Code 2.1.348's select dialog drawn over its live box (the auto mode setup prompt, with
  // and without a statusline under the box) passes with no key: 312 pass, 495 are guarded.
  // The same day, 814: 2.1.351's auto mode setup screens (the form and the checklist, each before and after a
  // toggle, the proposal review whole and cut, and the offer over a box with six rows under it): 1 passes with no
  // key, 6 are guarded: 313 pass, 501 are guarded.
  // 2026-12-27, 824: Claude Code 2.1.358's AskUserQuestion reads (ten: tabs with no chips, pick-one, pick-many
  // and their review steps, #978) are guarded: 313 pass, 511 are guarded.
  // 2026-12-30, 835: omp 19.9.0's `/resume` picker (nine reads: with and without footer rows, narrow, searched,
  // no match, scrolled, moved, all projects) and `/login` list (two) are guarded: 313 pass, 522 are guarded.
  // 2026-12-30, 835: omp 19.9.0's tool approvals (seven) pass on their frame with no key; its plan review (two)
  // and wide `/switch` (two) are guarded: 320 pass, 515 are guarded.
  // 2026-12-30, 848: omp 19.9.0's Ask forms (24: checkbox, several questions, deck, text field, long list, with
  // and without footer rows): 10 pass on their frame with no key, 14 are guarded: 323 pass, 525 are guarded.
  // The walk is split by harness: one test per harness and foreground, each over its own share of the corpus
  // (the biggest, Claude's, is 283 screens). On GitHub's Windows runner the whole walk took 12 s, and once
  // 130 s (2026-11-30, nightly run 46436828006), past bun's limit; a share of a few seconds names the harness
  // that was slow and keeps one stall from costing a whole walk. Every fixture keeps the same checks, and the
  // tally below pins each share: a new capture changes its harness's numbers, and a new harness fails the
  // coverage test until it gets a row. Measured 2026-12-30 with 835 dialogs, the same for every foreground.
  // [passed, guarded] per harness; the sum is 313 and 522.
  // [passed, guarded] per harness; the sum is 320 and 515.
  // coverage test until it gets a row. Measured 2026-12-30 with 848 dialogs, the same for every foreground.
  // [passed, guarded] per harness; the sum is 323 and 525.
  // 2026-12-31, 881: omp 19.9.0's approvals in 60, 64 and 88 columns (three) pass on their frame with no key; its
  // `/goal` editor (two) and `/tree` (two), `/branch`, `/copy`, `/hub` and `/extensions` are guarded: 334 pass, 547 are guarded.
  const TALLY = {
    agy: [1, 13],
    claude: [12, 271],
    codex: [5, 27],
    cursor: [0, 4],
    grok: [7, 21],
    hermes: [14, 2],
    kiro: [64, 10],
    muse: [28, 4],
    opencode: [9, 48],
    omp: [91, 123],
    pi: [103, 24],
  } as const satisfies Record<string, readonly [passed: number, guarded: number]>;

  test("the blind road's shares cover every dialog of the corpus, each harness once", () => {
    const counted = new Map<string, number>();
    for (const [, label] of dialogs) counted.set(label.harness, (counted.get(label.harness) ?? 0) + 1);
    const expected = new Map(Object.entries(TALLY).map(([harness, [passed, guarded]]) => [harness, passed + guarded]));
    expect(counted).toEqual(expected);
    expect(dialogs.length).toBe(881);
    expect(Object.values(TALLY).reduce((sum, [passed]) => sum + passed, 0)).toBe(334);
    expect(Object.values(TALLY).reduce((sum, [, guarded]) => sum + guarded, 0)).toBe(547);
  });

  for (const foreground of [undefined, "unknown", "program"] as const) {
    for (const [harness, tally] of Object.entries(TALLY)) {
      test(`the same dialogs on a pane with no profile (the blind road, foreground ${foreground ?? "not read"}), ${harness}'s share: the first send refused menu_open, the override typed with no key or refused, never a key`, async () => {
        const wrong: string[] = [];
        let passed = 0;
        let guarded = 0;
        for (const [name] of dialogs.filter(([, label]) => label.harness === harness)) {
          const screen = new ScreenPane(pane(name));
          const r = rig(screen, { harness: NO_PROFILE, foreground });
          const first = await r.send("y", { fromPhone: true });
          if (first.receipt?.reason !== "menu_open" || first.receipt.menuSign === undefined || screen.writes.length > 0 || screen.keys.length > 0) {
            wrong.push(`${name}: first ${first.receipt?.outcome ?? "-"}(${first.receipt?.reason ?? "-"})`);
            continue;
          }
          if (first.rowsHash === undefined) {
            guarded++;
            const again = await r.override("y");
            if (again.receipt?.reason !== "menu_open" || screen.writes.length > 0 || screen.keys.length > 0) wrong.push(`${name}: guarded, then ${again.receipt?.outcome ?? "-"}(${again.receipt?.reason ?? "-"})`);
            continue;
          }
          const answer = await r.send("y", { rowsHash: first.rowsHash, override: true, fromPhone: true });
          const typed = answer.receipt?.outcome === "typed_not_submitted" && answer.receipt.reason === "override" && answer.receipt.menuSign !== undefined && answer.receipt.menuSign.kind !== "single-key";
          if (!typed || answer.receipt?.keys.length !== 0 || screen.keys.length > 0 || screen.writes.length !== 1) wrong.push(`${name}: ${answer.receipt?.outcome ?? "-"}(${answer.receipt?.reason ?? "-"}) keys=${screen.keys.join(",")}`);
          else passed++;
        }
        expect(wrong).toEqual([]);
        expect({ passed, guarded }).toEqual({ passed: tally[0], guarded: tally[1] });
      }, WALK_TIMEOUT_MS);
    }
  }
});
