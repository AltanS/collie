import { expect, test, type Page } from "@playwright/test";

import type { PaneChatResponse, SnapshotResponse } from "@/lib/types";
import { FIXTURE_CHAT_GEN, FIXTURE_SEQ_BASE, fixtureAgents, fixtureSnapshot } from "@/test/handlers";

import { installApiStub, installPaneWorld } from "./fixtures/api";

// DESKTOP WIDE LAYOUT HORIZONTAL CONTENT SCROLLBARS (#935).
// `wide-layout` hides scrollbars on layout chrome (the strip, sidebar list, belt, vertical message
// list), while horizontally scrolling content inside a session — Markdown tables, fenced code
// blocks, mirror table runs, non-wrapped terminal mirrors — keeps a thin visible horizontal
// scrollbar. Launches with `--hide-scrollbars` removed and touch emulation off so Chromium lays
// out real desktop classic scrollbars and we can measure scrollbar height and last-row clearance.

test.use({
  serviceWorkers: "block",
  hasTouch: false,
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
});

const PANE_ID = fixtureAgents[0]!.paneId;
const PANE_URL = `/pane/${encodeURIComponent(PANE_ID)}`;

const WIDE_MD_TABLE = [
  "| Service | Environment | Primary Region | Failover Region | Current Version | Target Version | Owner Team | Verification Status |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  "| api-gateway | production | us-east-1 | us-west-2 | v1.32.4 | v1.33.0 | platform-edge | waiting-approval |",
  "| LAST_MD_ROW_gypjq | production | eu-central-1 | eu-west-1 | v1.32.4 | v1.33.0 | platform-core | ready-to-deploy |",
].join("\n");

const WIDE_CODE_LINE = `const veryLongConfigurationLine = ${Array.from({ length: 18 }, (_, i) => `segment_${i}`).join(" + ")};`;

const WIDE_MIRROR_TABLE = [
  "Summary before the table:",
  "",
  "| Column One Wide Header | Column Two Wide Header | Column Three Wide Header | Column Four Wide Header | Column Five Wide Header | Column Six Wide Header |",
  "| ---------------------- | ---------------------- | ------------------------ | ----------------------- | ----------------------- | ---------------------- |",
  "| alpha-service          | us-east-1              | healthy                  | 12ms                    | 99.98%                  | https://herdr.dev/a    |",
  "| LAST_MIRROR_ROW_gypjq  | eu-central-1           | healthy                  | 14ms                    | 99.99%                  | https://herdr.dev/last |",
  "",
  "Summary after the table.",
  "",
].join("\n");

const WIDE_SNAPSHOT: SnapshotResponse = {
  ...fixtureSnapshot,
  agents: fixtureSnapshot.agents.map((a) => (a.paneId === PANE_ID ? Object.assign({}, a, { hasSession: true }) : a)),
};

const WIDE_CHAT: PaneChatResponse = {
  paneId: PANE_ID,
  available: true,
  page: "live",
  gen: FIXTURE_CHAT_GEN,
  rev: 1,
  head: FIXTURE_SEQ_BASE,
  oldest: FIXTURE_SEQ_BASE,
  hasOlder: false,
  upserts: [
    {
      uuid: "wide-table-turn",
      ts: "2026-12-15T10:00:00.000Z",
      role: "assistant",
      seq: FIXTURE_SEQ_BASE,
      parts: [
        {
          kind: "text",
          text: `Here is the rollout matrix:\n\n${WIDE_MD_TABLE}\n\n\`\`\`ts\n${WIDE_CODE_LINE}\n\`\`\``,
        },
      ],
    },
  ],
};

async function mountWorld(page: Page, view: "chat" | "terminal", options?: { wrap?: boolean; theme?: "light" | "dark" }) {
  await page.addInitScript(
    ([paneView, wrap, theme]) => {
      window.localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView }));
      if (wrap !== null) window.localStorage.setItem("collie:display-prefs:v4", JSON.stringify({ wrap }));
      if (theme !== null) window.localStorage.setItem("collie:theme:v1", theme);
    },
    [view, options?.wrap ?? null, options?.theme ?? null] as const,
  );
  await installPaneWorld(page, {
    paneId: PANE_ID,
    snapshot: WIDE_SNAPSHOT,
    chat: WIDE_CHAT,
    screens: { wide: WIDE_MIRROR_TABLE },
    start: "wide",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(PANE_URL);
  await expect(page.locator('[data-slot="wide-layout"]')).toBeVisible();
}

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "app-tablet", "wide-layout desktop case runs once on the wide project");
  await installApiStub(page);
});

test("Chat wide Markdown table and code block keep thin horizontal scrollbars while layout chrome stays hidden", async ({ page }) => {
  await mountWorld(page, "chat", { theme: "dark" });
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(page.getByText("LAST_MD_ROW_gypjq")).toBeVisible();

  const tableMetrics = await table.evaluate((tbl) => {
    const scroller = tbl.parentElement!;
    const cs = getComputedStyle(scroller);
    const scrollerRect = scroller.getBoundingClientRect();
    const lastRow = tbl.querySelector("tbody tr:last-child")!.getBoundingClientRect();
    const before = scroller.scrollLeft;
    scroller.scrollLeft = scroller.scrollWidth;
    const after = scroller.scrollLeft;
    return {
      scrollbarWidth: cs.scrollbarWidth,
      scrollbarColor: cs.scrollbarColor,
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      barHeight: scroller.offsetHeight - scroller.clientHeight,
      before,
      after,
      lastRowClipped: Math.max(0, lastRow.bottom - (scrollerRect.top + scroller.clientHeight)),
    };
  });
  expect(tableMetrics.scrollbarWidth).toBe("thin");
  expect(tableMetrics.scrollbarColor).not.toBe("auto");
  expect(tableMetrics.scrollWidth).toBeGreaterThan(tableMetrics.clientWidth);
  expect(tableMetrics.barHeight).toBeGreaterThan(0);
  expect(tableMetrics.after).toBeGreaterThan(tableMetrics.before);
  expect(tableMetrics.lastRowClipped).toBe(0);

  const codeMetrics = await page.getByText(WIDE_CODE_LINE).evaluate((node) => {
    const pre = node.closest("pre")!;
    const cs = getComputedStyle(pre);
    pre.scrollLeft = pre.scrollWidth;
    return {
      scrollbarWidth: cs.scrollbarWidth,
      scrollWidth: pre.scrollWidth,
      clientWidth: pre.clientWidth,
      barHeight: pre.offsetHeight - pre.clientHeight,
      scrollLeft: pre.scrollLeft,
    };
  });
  expect(codeMetrics.scrollbarWidth).toBe("thin");
  expect(codeMetrics.scrollWidth).toBeGreaterThan(codeMetrics.clientWidth);
  expect(codeMetrics.barHeight).toBeGreaterThan(0);
  expect(codeMetrics.scrollLeft).toBeGreaterThan(0);

  // Layout chrome inside wide-layout keeps its scrollbars hidden.
  const chrome = await page.evaluate(() => {
    const layout = document.querySelector('[data-slot="wide-layout"]')!;
    const strip = layout.querySelector('[data-slot="strip"]')!;
    const sidebar = layout.querySelector('[data-slot="sidebar-list"]')!;
    const beltTrack = layout.querySelector('[data-slot="composer-actions"] [data-slot="belt-track"]')?.firstElementChild;
    const messageList = [...layout.querySelectorAll("section[data-col-key] *")].find((el) => {
      const style = getComputedStyle(el);
      return style.overflowY === "auto" && el.contains(document.querySelector("table"));
    })!;
    return {
      strip: getComputedStyle(strip).scrollbarWidth,
      sidebar: getComputedStyle(sidebar).scrollbarWidth,
      belt: beltTrack ? getComputedStyle(beltTrack).scrollbarWidth : null,
      messageList: getComputedStyle(messageList).scrollbarWidth,
    };
  });
  expect(chrome.strip).toBe("none");
  expect(chrome.sidebar).toBe("none");
  expect(chrome.belt).toBe("none");
  expect(chrome.messageList).toBe("none");
});

for (const theme of ["light", "dark"] as const) {
  test(`Terminal mirror table run shows a thin horizontal scrollbar without clipping the last row in ${theme} mode`, async ({ page }) => {
    await mountWorld(page, "terminal", { wrap: true, theme });
    const lastText = page.getByText("LAST_MIRROR_ROW_gypjq");
    await expect(lastText).toBeVisible();

    const runMetrics = await lastText.evaluate((el) => {
      let run: HTMLElement | null = el.parentElement;
      while (run !== null && getComputedStyle(run).overflowX !== "auto") run = run.parentElement;
      if (run === null) throw new Error("mirror table run scroller not found");
      const cs = getComputedStyle(run);
      const runRect = run.getBoundingClientRect();
      const lastRect = el.getBoundingClientRect();
      const before = run.scrollLeft;
      run.scrollLeft = run.scrollWidth;
      const after = run.scrollLeft;
      return {
        scrollbarWidth: cs.scrollbarWidth,
        scrollbarColor: cs.scrollbarColor,
        overflowY: cs.overflowY,
        scrollWidth: run.scrollWidth,
        clientWidth: run.clientWidth,
        barHeight: run.offsetHeight - run.clientHeight,
        before,
        after,
        // Positive clearance means the last row finishes strictly above the bottom of clientHeight
        // (and therefore completely above the horizontal scrollbar).
        clearanceBelowLastRow: runRect.top + run.clientHeight - lastRect.bottom,
        verticalOverflow: run.scrollHeight - run.clientHeight,
      };
    });

    expect(runMetrics.scrollbarWidth).toBe("thin");
    expect(runMetrics.scrollbarColor).not.toBe("auto");
    expect(runMetrics.overflowY).toBe("hidden");
    expect(runMetrics.scrollWidth).toBeGreaterThan(runMetrics.clientWidth);
    expect(runMetrics.barHeight).toBeGreaterThan(0);
    expect(runMetrics.after).toBeGreaterThan(runMetrics.before);
    expect(runMetrics.clearanceBelowLastRow).toBeGreaterThanOrEqual(4);
    expect(runMetrics.verticalOverflow).toBeLessThanOrEqual(0);
  });
}

test("Terminal mirror with wrap off shows a thin horizontal scrollbar on the <pre>", async ({ page }) => {
  await mountWorld(page, "terminal", { wrap: false, theme: "dark" });
  const lastText = page.getByText("LAST_MIRROR_ROW_gypjq");
  await expect(lastText).toBeVisible();

  const preMetrics = await lastText.evaluate((el) => {
    const pre = el.closest("pre")!;
    const cs = getComputedStyle(pre);
    pre.scrollLeft = pre.scrollWidth;
    return {
      scrollbarWidth: cs.scrollbarWidth,
      scrollWidth: pre.scrollWidth,
      clientWidth: pre.clientWidth,
      barHeight: pre.offsetHeight - pre.clientHeight,
      scrollLeft: pre.scrollLeft,
    };
  });

  expect(preMetrics.scrollbarWidth).toBe("thin");
  expect(preMetrics.scrollWidth).toBeGreaterThan(preMetrics.clientWidth);
  expect(preMetrics.barHeight).toBeGreaterThan(0);
  expect(preMetrics.scrollLeft).toBeGreaterThan(0);
});

test("dragging or clicking a wide Markdown table scrollbar never opens the pin menu or steals composer focus", async ({ page }) => {
  await mountWorld(page, "chat", { theme: "dark" });
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  // Ensure the composer starts unfocused so we can detect any focus theft.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  const bar = await table.evaluate((tbl) => {
    const scroller = tbl.parentElement!;
    const rect = scroller.getBoundingClientRect();
    const barHeight = scroller.offsetHeight - scroller.clientHeight;
    return {
      left: rect.left,
      right: rect.right,
      width: scroller.clientWidth,
      barY: rect.top + scroller.clientTop + scroller.clientHeight + barHeight / 2,
      barHeight,
    };
  });
  expect(bar.barHeight).toBeGreaterThan(0);

  // Hold the mouse down on the horizontal scrollbar thumb and drag slowly past BLOCK_HOLD_MS (650ms).
  const startX = bar.left + 32;
  const endX = Math.min(bar.right - 32, startX + 180);
  await page.mouse.move(startX, bar.barY);
  await page.mouse.down();
  for (let step = 1; step <= 8; step += 1) {
    await page.waitForTimeout(100);
    await page.mouse.move(startX + ((endX - startX) * step) / 8, bar.barY);
  }
  await page.mouse.up();

  const afterDrag = await table.evaluate((tbl) => {
    const scroller = tbl.parentElement!;
    const block = tbl.closest<HTMLElement>("[data-block]");
    return {
      scrollLeft: scroller.scrollLeft,
      revealed: block?.hasAttribute("data-revealed") ?? false,
      holding: block?.hasAttribute("data-holding") ?? false,
      activeTag: document.activeElement?.tagName ?? null,
    };
  });
  expect(afterDrag.scrollLeft).toBeGreaterThan(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(afterDrag.revealed).toBe(false);
  expect(afterDrag.holding).toBe(false);
  expect(afterDrag.activeTag).not.toBe("TEXTAREA");

  // Clicking the scrollbar track to page further right also never reveals ⋯, opens the sheet, or focuses the composer.
  const trackX = bar.right - 24;
  await page.mouse.click(trackX, bar.barY);
  const afterTrackClick = await table.evaluate((tbl) => {
    const scroller = tbl.parentElement!;
    const block = tbl.closest<HTMLElement>("[data-block]");
    return {
      scrollLeft: scroller.scrollLeft,
      revealed: block?.hasAttribute("data-revealed") ?? false,
      activeTag: document.activeElement?.tagName ?? null,
    };
  });
  expect(afterTrackClick.scrollLeft).toBeGreaterThan(afterDrag.scrollLeft);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(afterTrackClick.revealed).toBe(false);
  expect(afterTrackClick.activeTag).not.toBe("TEXTAREA");
});

test("clicking or dragging a Terminal mirror table run scrollbar does not steal focus to the composer", async ({ page }) => {
  await mountWorld(page, "terminal", { wrap: true, theme: "dark" });
  const lastText = page.getByText("LAST_MIRROR_ROW_gypjq");
  await expect(lastText).toBeVisible();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  const bar = await lastText.evaluate((el) => {
    let run: HTMLElement | null = el.parentElement;
    while (run !== null && getComputedStyle(run).overflowX !== "auto") run = run.parentElement;
    if (run === null) throw new Error("mirror table run scroller not found");
    const rect = run.getBoundingClientRect();
    const barHeight = run.offsetHeight - run.clientHeight;
    return {
      left: rect.left,
      right: rect.right,
      barY: rect.top + run.clientTop + run.clientHeight + barHeight / 2,
      barHeight,
    };
  });
  expect(bar.barHeight).toBeGreaterThan(0);

  await page.mouse.click(bar.right - 24, bar.barY);
  const after = await lastText.evaluate((el) => {
    let run: HTMLElement | null = el.parentElement;
    while (run !== null && getComputedStyle(run).overflowX !== "auto") run = run.parentElement;
    return {
      scrollLeft: run?.scrollLeft ?? 0,
      activeTag: document.activeElement?.tagName ?? null,
    };
  });
  expect(after.scrollLeft).toBeGreaterThan(0);
  expect(after.activeTag).not.toBe("TEXTAREA");
});
