import { expect, test, type Page, type Route } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import type { FolderCompleteResponse } from "@/lib/types";
import { fixtureLaunchersWithAgents } from "@/test/handlers";

import { installApiStub } from "./fixtures/api";
import { installScreenStubs } from "./screens/setups";

// THE FOLDER FIELD'S COMPLETION ON A PHONE WITH THE KEYBOARD OPEN. A real engine lays the New page out
// at 390 and 360 px with the soft keyboard's space taken from the viewport (the viewport shrinks, as it
// does on a phone), and the person types a folder. What jsdom cannot see: the list sits under the
// field inside the page's scroller, Start stays in the foot above the keyboard, and no row ever lies
// over it, so Start is still the thing a tap on it reaches. Each row keeps the 44px tap floor.

test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith("states"), "the playground has no New route");
  await installApiStub(page);
  await installScreenStubs(page);
});

function json<T extends object>(route: Route, body: T): Promise<void> {
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
}

/** A machine with launcher rows and a home whose `work` folder holds many matches: a full list. */
async function world(page: Page): Promise<void> {
  await page.route((url) => url.pathname === "/api/launchers", (route) => json(route, { ...fixtureLaunchersWithAgents, home: "/home/you" }));
  const names = Array.from({ length: 30 }, (_, i) => `web-${String(i).padStart(2, "0")}`);
  await page.route(
    (url) => url.pathname === "/api/folders/complete",
    (route) => json(route, { folders: names, truncated: true } satisfies FolderCompleteResponse),
  );
}

const startButton = (page: Page) => page.getByRole("button", { name: en["newPage.start"], exact: true });

/** Whether a tap at each of Start's points lands on Start, not on something drawn over it. */
async function startIsOnTop(page: Page): Promise<boolean[]> {
  const handle = await startButton(page).elementHandle();
  return page.evaluate((start) => {
    if (start === null) return [false];
    const r = start.getBoundingClientRect();
    const points: Array<[number, number]> = [
      [r.left + 4, r.top + 4],
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.right - 4, r.bottom - 4],
      [r.left + 4, r.bottom - 4],
      [r.right - 4, r.top + 4],
    ];
    return points.map(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && start.contains(hit);
    });
  }, handle);
}

// The keyboard's space: a 390x844 phone keeps about 460 px with the keyboard up, a 360x740 one about 400.
for (const size of [
  { width: 390, height: 844, keyboard: 460 },
  { width: 360, height: 740, keyboard: 400 },
] as const) {
  test(`the list never covers Start at ${String(size.width)} px with the keyboard open`, async ({ page }) => {
    await world(page);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto("/new");
    const field = page.getByPlaceholder(en["space.new.dir.placeholder"]);
    await expect(field).toBeVisible();
    await expect(startButton(page)).toBeEnabled();
    await field.focus();
    // The keyboard opens: only the viewport's height changes, and the focused field is brought into view.
    await page.setViewportSize({ width: size.width, height: size.keyboard });
    await field.scrollIntoViewIfNeeded();
    await field.pressSequentially("~/work/we");

    const list = page.locator("[data-slot='folder-complete']");
    await expect(list.getByRole("option", { name: "Open web-00" })).toBeVisible();
    await expect(list.getByText(en["newPage.browse.more"])).toBeAttached();
    await page.waitForTimeout(400); // the Collapse has opened
    await expect(field).toBeFocused();

    // The list is attached to the field: its left and right edges are the field's, within 1 px.
    const attached = (await list.boundingBox())!;
    const own = (await field.boundingBox())!;
    expect(Math.abs(attached.x - own.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(attached.x + attached.width - (own.x + own.width))).toBeLessThanOrEqual(1);
    // Directly under it: no gap larger than the field's own inner spacing (12 px).
    expect(attached.y - (own.y + own.height)).toBeGreaterThanOrEqual(0);
    expect(attached.y - (own.y + own.height)).toBeLessThanOrEqual(12);

    // Start stays inside the viewport, above the keyboard, and nothing is drawn over it.
    const start = (await startButton(page).boundingBox())!;
    expect(start.y + start.height).toBeLessThanOrEqual(size.keyboard);
    expect(await startIsOnTop(page)).toEqual([true, true, true, true, true]);

    // The field and the first row are on screen above Start, and a row keeps the tap floor.
    const fieldBox = (await field.boundingBox())!;
    expect(fieldBox.y).toBeGreaterThanOrEqual(0);
    expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(start.y);
    const first = (await list.getByRole("option", { name: "Open web-00" }).boundingBox())!;
    expect(first.height).toBeGreaterThanOrEqual(44);
    expect(first.y + first.height).toBeLessThanOrEqual(start.y);

    // A tap on the first row keeps the keyboard and sets the folder with its trailing slash.
    await list.getByRole("option", { name: "Open web-00" }).tap();
    await expect(field).toHaveValue("~/work/web-00/");
    await expect(field).toBeFocused();
    expect(await startIsOnTop(page)).toEqual([true, true, true, true, true]);
  });
}
