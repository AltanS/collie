import { expect, test, type Locator, type Page } from "@playwright/test";

import { installApiStub } from "./fixtures/api";
import { wideSnapshot } from "./fixtures/wide-herd";

// ONE GRID FOR THE WHOLE PAGE (ADR 0158, addendum 2026-12-01). On the large screen's Dashboard everything under
// the command row stands on the grid's own column lines, from the grid's left edge: the band, each machine's
// Spaces, and the dock, the parts under the grid (Launch, the Spaces navigator, Programs, the Tricks Space) side
// by side, one column each, under one rule. A machine takes one column a Space, so two machines that fit share a
// row. Only the foot lines (the crew line, the update line, the build stamp) are centred in the window. The grid
// keeps its place: its boxes are the numbers the build before the dock measured, same herd, same windows.

test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith("states"), "the playground has no dashboard route");
  test.skip(testInfo.project.name !== "app-phone", "sets its own viewports; one project is enough");
  await installApiStub(page);
});

/** Five Spaces on two machines: three on the lead, two on the member. Launch rows and one durable agent, so the dock holds three parts. */
async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  const snapshot = wideSnapshot({ spaces: 5, crew: true, blocked: ["w2:p1"], unseen: ["w4:p2"] });
  snapshot.sessions = [
    ...(snapshot.sessions ?? []),
    { name: "desk", isPrimary: false, reachable: true, agents: 0, working: 0, blocked: 0, kind: "program", mux: "pi-durable", caps: { paneGrid: false }, where: "local", state: "ready", host: "lodge" },
  ];
  await page.route((url) => url.pathname === "/api/launchers", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(LAUNCHERS) }));
  await page.route(
    (url) => url.pathname === "/api/snapshot",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(snapshot) }),
  );
  await page.goto("/");
  await expect(page.locator("[data-space]")).toHaveCount(5);
}

async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b).not.toBeNull();
  return b!;
}

/** Two rows of the operator's own, so the Launch part draws. */
const LAUNCHERS = { launchers: [{ label: "Top", command: "htop" }, { label: "Logs", command: "journalctl -f" }], home: "/home/you" };

/** One Space column and the gap after it, in CSS px. */
const PITCH = 384 + 24;

/** The grid's boxes as the build before the dock drew them: x and width, in CSS px. */
const GRID_BEFORE = {
  1440: { rows: { x: 120, width: 1200 }, firstSpace: { x: 120, width: 384 }, band: { x: 120, width: 1200 }, command: { x: 96, width: 1248 } },
  2560: { rows: { x: 68, width: 2424 }, firstSpace: { x: 68, width: 384 }, band: { x: 68, width: 2424 }, command: { x: 44, width: 2472 } },
} as const;

for (const [width, height] of [
  [1440, 858],
  [2560, 1300],
] as const) {
  test(`at ${width} x ${height} the parts under the grid stand side by side on the grid's columns and the grid has not moved`, async ({ page }) => {
    await open(page, width, height);
    const want = GRID_BEFORE[width];

    const dock = page.locator('[data-slot="wide-under-grid"]');
    await expect(dock).toHaveCount(1);
    await page.locator('[data-slot="build-stamp"]').scrollIntoViewIfNeeded();
    // The dock is the grid's own box: the same left edge, the same width.
    const d = await box(dock);
    expect({ x: d.x, width: d.width }).toEqual(want.rows);

    // Launch, Spaces and the durable agents are there, each one Space wide, each on a column line, in one row.
    const cells = dock.locator('[data-dock-cell]:visible');
    await expect(cells).toHaveCount(3);
    const cellBoxes = await Promise.all((await cells.all()).map(box));
    cellBoxes.forEach((b, i) => {
      expect(b.width).toBe(384);
      expect(b.x).toBe(want.rows.x + i * PITCH);
      expect(b.y).toBe(cellBoxes[0]!.y);
    });
    // A part's own content starts on its column's edge (the phone's gutter is taken back), and every heading is
    // one height, so the bodies of one row start on one line.
    const sections = await Promise.all((await cells.locator("> section").all()).map(box));
    sections.forEach((b, i) => expect(b.x).toBe(cellBoxes[i]!.x));
    const heads = await Promise.all((await cells.locator("> section > div:first-child").all()).map(box));
    for (const h of heads) {
      expect(h.height).toBe(36);
      expect(h.y).toBe(heads[0]!.y);
    }

    // The foot lines stay centred in the window: equal gaps to its two edges, within 1px.
    for (const l of [page.locator('[data-slot="wide-foot"]'), page.locator('[data-slot="build-stamp"]')]) {
      const b = await box(l);
      expect(Math.abs(b.x - (width - (b.x + b.width)))).toBeLessThanOrEqual(1);
    }

    const rows = await box(page.locator('[data-slot="wide-rows"]'));
    const first = await box(page.locator("[data-space]").first());
    const band = await box(page.locator('[data-slot="wide-waiting"]'));
    const command = await box(page.locator('[data-slot="wide-command-row"]'));
    expect({ x: rows.x, width: rows.width }).toEqual(want.rows);
    expect({ x: first.x, width: first.width }).toEqual(want.firstSpace);
    expect({ x: band.x, width: band.width }).toEqual(want.band);
    expect({ x: command.x, width: command.width }).toEqual(want.command);
    // A review shot of the page, only when a folder is named: `SHOTS_DIR=<folder>`.
    if (process.env.SHOTS_DIR) {
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/dock-${width}.png` });
      await page.locator('[data-slot="home-scroller"]').evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/top-${width}.png` });
    }
  });
}

test("at 2560 two machines that fit share a row, each under its name and a rule as wide as its Spaces", async ({ page }) => {
  await open(page, 2560, 1300);
  const runs = page.locator('[data-wide-run]');
  await expect(runs).toHaveCount(2);
  const [lead, member] = await Promise.all([box(runs.nth(0)), box(runs.nth(1))]);
  // Three Spaces, then two: the member starts on the fourth column line, on the lead's top edge.
  expect({ x: lead.x, width: lead.width }).toEqual({ x: 68, width: 3 * PITCH - 24 });
  expect({ x: member.x, width: member.width }).toEqual({ x: 68 + 3 * PITCH, width: 2 * PITCH - 24 });
  expect(member.y).toBe(lead.y);
  // Every Space is on a column line of the one grid.
  const spaces = await Promise.all((await page.locator("[data-space]").all()).map(box));
  expect(spaces.map((b) => b.x)).toEqual([0, 1, 2, 3, 4].map((i) => 68 + i * PITCH));
  expect(new Set(spaces.map((b) => b.y)).size).toBe(1);
  // The rule after a machine's name ends at that machine's last column.
  const rules = page.locator('[data-slot="wide-machine-rule"]');
  await expect(rules).toHaveCount(2);
  const [leadRule, memberRule] = await Promise.all([box(rules.nth(0)), box(rules.nth(1))]);
  expect(Math.round(leadRule.x + leadRule.width)).toBe(lead.x + lead.width);
  expect(Math.round(memberRule.x + memberRule.width)).toBe(member.x + member.width);
});

test("at 1440 a machine that does not fit beside the first starts the next row, on the grid's left edge", async ({ page }) => {
  await open(page, 1440, 858);
  const runs = page.locator('[data-wide-run]');
  await expect(runs).toHaveCount(2);
  const [lead, member] = await Promise.all([box(runs.nth(0)), box(runs.nth(1))]);
  expect({ x: lead.x, width: lead.width }).toEqual({ x: 120, width: 1200 });
  expect({ x: member.x, width: member.width }).toEqual({ x: 120, width: 2 * PITCH - 24 });
  expect(member.y).toBeGreaterThan(lead.y + lead.height);
});

test("at 390 x 844 the dashboard is the phone's column, as before", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    (url) => url.pathname === "/api/snapshot",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(wideSnapshot({ spaces: 5, crew: true })) }),
  );
  await page.goto("/");
  await expect(page.locator("[data-space]")).toHaveCount(0);
  await expect(page.locator('[data-slot="wide-under-grid"]')).toHaveCount(0);
  await expect(page.locator('[data-dock-cell]')).toHaveCount(0);
  await expect(page.locator('[data-slot="wide-foot"]')).toHaveCount(0);
  const filter = await box(page.getByPlaceholder("Filter spaces…"));
  // The numbers the build before this change drew at 390px.
  expect(filter.x).toBe(55);
  expect(filter.width).toBe(304);
});
