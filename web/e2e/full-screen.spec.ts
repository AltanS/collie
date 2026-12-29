import { expect, test, type Page } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import type { AgentView } from "@/lib/types";
import { fixtureShellPanes, fixtureSnapshot } from "@/test/handlers";

import { installApiStub, installPaneWorld, pinLocale, type PaneWorld } from "./fixtures/api";

// A PROGRAM THAT DRAWS THE WHOLE SCREEN OPENS AT ITS TOP, UNWRAPPED (#977). vim or a session picker is
// as wide as the desk's terminal, so Wrap folded each of its rows into several and the phone opened at
// the foot of the pile. Which rows are in view, and whether one folds, only a layout engine can say.

const PANE_ID = "w1:p1";
const COLS = 230;
const ROWS = 77;

/** A screen of `ROWS` rows, each `COLS` wide, its first and last row named. */
function screenOf(first: string): string {
  return Array.from({ length: ROWS }, (_, i) => {
    const name = i === 0 ? first : i === ROWS - 1 ? "LASTROW" : `entry ${i}`;
    return `${name} `.padEnd(COLS, "x");
  }).join("\r\n");
}

async function open(page: Page, fact: Pick<AgentView, "fullScreen">): Promise<PaneWorld> {
  await pinLocale(page, "en");
  await installApiStub(page);
  await page.addInitScript(() => window.localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" })));
  const shell: AgentView = { ...fixtureShellPanes[0]!, paneId: PANE_ID, ...fact };
  const world = await installPaneWorld(page, {
    paneId: PANE_ID,
    snapshot: { ...fixtureSnapshot, agents: [], shellPanes: [shell] },
    chat: { paneId: PANE_ID, available: false, reason: "no-session" },
    screens: { first: screenOf("FIRSTROW"), next: screenOf("NEXTROW") },
    start: "first",
  });
  await page.goto(`/pane/${encodeURIComponent(PANE_ID)}`);
  await expect(mirror(page)).toContainText("LASTROW");
  return world;
}

const mirror = (page: Page) => page.locator('[data-slot="pane-reading"] pre').first();

/** How the mirror stands: is it at its top or its tail, does a row fold, does it pan. */
function standing(page: Page): Promise<{ top: boolean; tail: boolean; folds: boolean; pans: boolean }> {
  return mirror(page).evaluate((pre: HTMLElement, rows) => {
    let pans = false;
    let box: HTMLElement = pre;
    for (;;) {
      const style = getComputedStyle(box);
      if (["auto", "scroll"].includes(style.overflowX) && box.scrollWidth > box.clientWidth) {
        box.scrollLeft = 200;
        pans ||= box.scrollLeft === 200;
        box.scrollLeft = 0;
      }
      if (style.overflowY === "auto" && box.scrollHeight > box.clientHeight) break;
      box = box.parentElement!;
    }
    return {
      top: box.scrollTop === 0,
      tail: box.scrollHeight - box.scrollTop - box.clientHeight <= 1,
      folds: pre.getBoundingClientRect().height > Number.parseFloat(getComputedStyle(pre).lineHeight) * (rows + 2),
      pans,
    };
  }, ROWS);
}

test.use({ serviceWorkers: "block" });

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name === "app-tablet", "the fold is the phone's");
});

test("a full-screen program opens at its top with whole rows, and stays live there", async ({ page }) => {
  const world = await open(page, { fullScreen: true });
  await expect.poll(() => standing(page)).toEqual({ top: true, tail: false, folds: false, pans: true });
  await expect(page.getByText(/^FIRSTROW/)).toBeInViewport();

  world.show("next");
  await expect(page.getByText(/^NEXTROW/)).toBeInViewport();
  expect(await standing(page)).toEqual({ top: true, tail: false, folds: false, pans: true });

  await page.getByRole("button", { name: en["composer.controls.displayAria"] }).click();
  await expect(page.getByText(en["settings.display.wrap.fullScreen"])).toBeVisible();
});

test("a shell the bridge says nothing about stays wrapped and at its tail", async ({ page }) => {
  await open(page, {});
  await expect.poll(() => standing(page)).toEqual({ top: false, tail: true, folds: true, pans: false });

  await page.getByRole("button", { name: en["composer.controls.displayAria"] }).click();
  await expect(page.getByText(en["settings.display.wrap.hint"])).toBeVisible();
});
