import { expect, test, type Locator } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import type { SnapshotResponse } from "@/lib/types";
import { fixtureShellPanes, fixtureSnapshot } from "@/test/handlers";
import { installApiStub, installPaneWorld, pinLocale } from "./fixtures/api";

// A KEY PRESS UPDATES A MIRROR THE OPERATOR SCROLLED UP IN, AND LEAVES IT WHERE IT IS (issue 977). Which
// screen the mirror takes is the unit layer's (components/agent-chat-freeze-keys.test.tsx); only an engine
// lays the screen out, so only it can say the scroll position stayed.

test.use({ serviceWorkers: "block" });

const PANE_ID = fixtureShellPanes[0]?.paneId ?? "";
const snapshot: SnapshotResponse = { ...fixtureSnapshot, shellPanes: fixtureShellPanes };

/** A full-screen list program: a title, then 80 rows, one of them selected. */
function list(selected: number): string {
  const rows = Array.from({ length: 80 }, (_, i) => {
    const row = `item ${String(i + 1).padStart(2, "0")}`;
    return i + 1 === selected ? `> ${row} (selected)` : `  ${row}`;
  });
  return ["Package list", "", ...rows].join("\n");
}

const scrollTopOf = (scroller: Locator) => scroller.evaluate((el) => el.scrollTop);

test("a key press while scrolled up shows the new screen and keeps the scroll position", async ({ page }) => {
  await pinLocale(page, "en");
  await installApiStub(page);
  const world = await installPaneWorld(page, {
    paneId: PANE_ID,
    snapshot,
    chat: { paneId: PANE_ID, available: false, reason: "no-session" },
    screens: { third: list(3), fourth: list(4) },
    start: "third",
    script: [{ on: "third", keys: ["Down"], to: "fourth" }],
  });
  await page.goto(`/pane/${encodeURIComponent(PANE_ID)}`);
  await expect(page.getByText("item 80")).toBeInViewport();
  await page.getByRole("button", { name: en["composer.controls.keys"], exact: true }).click();

  const scroller = page.getByText("Package list").locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
  await scroller.evaluate((el) => el.scrollTo({ top: 20 }));
  await expect(page.getByText("> item 03 (selected)")).toBeInViewport();
  const before = await scrollTopOf(scroller);

  await page.getByRole("button", { name: "Down", exact: true }).click();

  await expect(page.getByText("> item 04 (selected)")).toBeInViewport();
  await expect(page.getByText("> item 03 (selected)")).toHaveCount(0);
  expect(await scrollTopOf(scroller)).toBe(before);
  expect(world.sent.map((body) => body.keys)).toEqual([["Down"]]);
});
