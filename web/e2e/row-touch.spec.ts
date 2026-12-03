import { expect, test, type CDPSession, type Page } from "@playwright/test";

import type { AgentView, SnapshotResponse, TabView, WorkspaceView } from "@/lib/types";
import { fixtureSnapshot } from "@/test/handlers";

import { installApiStub } from "./fixtures/api";
import { shippedLook, wear, type ShippedTheme } from "./fixtures/strip-head";

// A FINGER ON A SESSION ROW (hooks/use-row-hold.ts, ADR 0202's addendum). The phone's list takes three gestures on
// one row, and only a real touch pipeline tells them apart: a still hold arms the row, a move after that is a drag,
// and a lift without a move opens the row's menu. A move before the hold is the list's own scroll.
//
// The touches go through Chromium's own input pipeline (CDP `Input.dispatchTouchEvent`), so the browser's scroll,
// its touch slop and its `touch-action` rules decide as they would for a finger. Android Chrome raises `contextmenu`
// at the end of a long press; headless Chromium does not, so the case raises one on the row at the hold's end, as
// Android does. No proof for Android Chrome itself, nor for Safari: those stay to a device.

test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "app-phone", "a Chromium phone case: CDP touch, one viewport");
  await installApiStub(page);
});

/** Twelve spaces of one tab each; the first tab holds three agent sessions, so its rows can move among themselves. */
function world(unseen: readonly string[] = []): SnapshotResponse {
  const base = fixtureSnapshot.agents[0]!;
  const workspaces: WorkspaceView[] = [];
  const tabs: TabView[] = [];
  const agents: AgentView[] = [];
  for (let n = 1; n <= 12; n++) {
    const workspaceId = `w${String(n)}`;
    const tabId = `${workspaceId}:t1`;
    const panes = n === 1 ? 3 : 1;
    workspaces.push({ workspaceId, number: n, label: `space-${String(n)}`, focused: n === 1, activeTabId: tabId, tabCount: 1, paneCount: panes });
    tabs.push({ tabId, workspaceId, number: 1, label: "code", focused: true, paneCount: panes });
    for (let p = 1; p <= panes; p++) {
      agents.push({
        ...base,
        paneId: `${workspaceId}:p${String(p)}`,
        paneLabel: `row-${String(n)}-${String(p)}`,
        workspaceId,
        workspaceLabel: `space-${String(n)}`,
        workspaceNumber: n,
        tabId,
        tabPosition: p - 1,
        agent: p === 2 ? "codex" : "claude",
        status: "idle",
        // Seen, unless the case gives this row the unseen mark.
        lastActiveAt: unseen.includes(`${workspaceId}:p${String(p)}`) ? 2000 : 1000,
        lastSeenAt: unseen.includes(`${workspaceId}:p${String(p)}`) ? 1000 : 2000,
        focused: false,
      });
    }
  }
  return { ...fixtureSnapshot, agents, shellPanes: [], workspaces, tabs };
}

interface Posted {
  readonly order: unknown[];
  readonly seen: { path: string; body: unknown }[];
  /** The parent writes (ADR 0205), which only a machine that says `paneRelation` 2 takes. */
  readonly parent: { path: string; body: unknown }[];
}

/** The world's routes: the snapshot, a config with the order and seen routes, and both writes recorded. */
async function installWorld(page: Page, snapshot: SnapshotResponse, paneRelation?: number): Promise<Posted> {
  const posted: Posted = { order: [], seen: [], parent: [] };
  await page.route(
    (url) => url.pathname === "/api/snapshot",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(snapshot) }),
  );
  await page.route(
    (url) => url.pathname === "/api/config",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ push: false, vapidPublicKey: "", order: 1, paneSeen: 1, paneRelation }) }),
  );
  await page.route(
    (url) => url.pathname === "/api/order",
    (route) => {
      const body: unknown = route.request().postDataJSON();
      posted.order.push(body);
      // SAFETY: the body is the app's own: `lib/api.ts`'s `moveRow` is the only caller and it posts `{ requestId, ... }`.
      const requestId = (body as { requestId?: string }).requestId ?? "x";
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, receipt: { requestId, outcome: "moved", via: "collie", order: [] } }) });
    },
  );
  await page.route(
    (url) => /^\/api\/pane\/[^/]+\/seen$/u.test(url.pathname),
    (route) => {
      posted.seen.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, seen: true, changed: true }) });
    },
  );
  await page.route(
    (url) => /^\/api\/pane\/[^/]+\/parent$/u.test(url.pathname),
    (route) => {
      const body: unknown = route.request().postDataJSON();
      posted.parent.push({ path: new URL(route.request().url()).pathname, body });
      // SAFETY: the body is the app's own: `lib/api.ts`'s `setPaneParent` is the only caller and it posts `{ requestId, parent }`.
      const requestId = (body as { requestId?: string }).requestId ?? "x";
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, receipt: { requestId, outcome: "set", stored: "under" } }) });
    },
  );
  return posted;
}

type Point = { x: number; y: number };

/** One finger through the browser's own touch pipeline. */
function finger(cdp: CDPSession) {
  const send = (type: "touchStart" | "touchMove" | "touchEnd", at: Point | null) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === null ? [] : [{ x: Math.round(at.x), y: Math.round(at.y), id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
  return {
    down: (at: Point) => send("touchStart", at),
    move: (at: Point) => send("touchMove", at),
    up: () => send("touchEnd", null),
  };
}

const ROW = (paneId: string) => `[data-order-key="${paneId}"]`;

async function centreOf(page: Page, paneId: string): Promise<Point> {
  const box = await page.locator(ROW(paneId)).boundingBox();
  if (box === null) throw new Error(`row ${paneId} has no box`);
  return { x: box.x + box.width * 0.35, y: box.y + box.height / 2 };
}

/** Android's `contextmenu` at the end of a long press, raised on the element under the finger. */
async function androidContextMenu(page: Page, at: Point): Promise<void> {
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    el?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  }, at);
}

/** How far the list has scrolled, read off a row that no case moves: its top on screen goes up as the list scrolls. */
const scrollTop = async (page: Page) => -((await page.locator(ROW("w4:p1")).boundingBox())?.y ?? 0);

async function openList(page: Page, unseen: readonly string[] = []): Promise<Posted> {
  const posted = await installWorld(page, world(unseen));
  await page.goto("/");
  await expect(page.locator(ROW("w1:p3"))).toBeVisible();
  return posted;
}

test("hold until the row is armed, then drag: the row moves, the list does not scroll, and no menu opens", async ({ page }) => {
  const posted = await openList(page);
  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const from = await centreOf(page, "w1:p1");
  const to = await centreOf(page, "w1:p3");
  const before = await scrollTop(page);

  await f.down(from);
  await page.waitForTimeout(600);
  await androidContextMenu(page, from);
  await page.waitForTimeout(100);
  // Armed: nothing has opened yet.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Down past the third row, in small steps as a finger moves.
  const end = { x: from.x, y: to.y + 20 };
  for (let i = 1; i <= 12; i++) {
    await f.move({ x: from.x, y: from.y + ((end.y - from.y) * i) / 12 });
    await page.waitForTimeout(16);
  }
  await expect(page.locator(ROW("w1:p1"))).toHaveAttribute("data-reordering", "");
  expect(await scrollTop(page)).toBe(before);
  await f.up();

  await expect.poll(() => posted.order.length).toBe(1);
  expect(posted.order[0]).toMatchObject({ level: "pane", id: "w1:p1", before: null });
  await page.waitForTimeout(300);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await scrollTop(page)).toBe(before);
});

test("hold and lift without a move: the menu opens at the lift, and nothing moves", async ({ page }) => {
  const posted = await openList(page);
  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const at = await centreOf(page, "w1:p2");

  await f.down(at);
  await page.waitForTimeout(600);
  await androidContextMenu(page, at);
  await page.waitForTimeout(150);
  // The finger is still down: the row is armed and shows it, the menu waits for the lift.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(ROW("w1:p2"))).toHaveAttribute("data-holding", "");
  await f.up();

  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(300);
  // The lift opened it; nothing closed it again, and no row moved.
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(posted.order).toHaveLength(0);
  // The row can move, and its menu says so with the answer its drag read (`canReorder`).
  await expect(page.getByRole("dialog").getByRole("button", { name: "Move up" })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Move down" })).toBeVisible();
});

test("a move before the hold is a scroll: the list scrolls, nothing moves and no menu opens", async ({ page }) => {
  const posted = await openList(page);
  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const from = await centreOf(page, "w1:p3");
  const before = await scrollTop(page);

  await f.down(from);
  for (let i = 1; i <= 10; i++) {
    await f.move({ x: from.x, y: from.y - i * 25 });
    await page.waitForTimeout(16);
  }
  await f.up();

  await expect.poll(() => scrollTop(page)).toBeGreaterThan(before + 100);
  await page.waitForTimeout(700);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(posted.order).toHaveLength(0);
});

// THE UNSEEN MARK IS THE CONTROL (components/seen-mark-target.tsx). A tap on the mark marks the session seen and
// opens nothing; its reach is 44 by 44 px, centred on the mark, and moves no text of the row; a hold that starts on
// the mark is a hold on the row.
for (const width of [390, 360]) {
  test(`at ${String(width)} px a tap on the unseen mark marks the session seen; the row does not open and its text does not move`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const posted = await openList(page, ["w1:p2"]);
    const reach = page.getByRole("button", { name: "Mark as seen" });
    await expect(reach).toHaveCount(1);
    const row = page.locator(ROW("w1:p2"));
    const name = row.locator('[data-glide="name"]');
    const nameBefore = await name.boundingBox();
    const m = await row.locator('[data-slot="unseen-mark"]').boundingBox();
    const r = await reach.boundingBox();
    const rowBox = await row.boundingBox();
    if (m === null || r === null || rowBox === null || nameBefore === null) throw new Error("no boxes");
    // The numbers, for the report.
    console.log(`seen-mark@${String(width)}: reach ${JSON.stringify(r)} mark ${JSON.stringify(m)} row ${JSON.stringify(rowBox)} name ${JSON.stringify(nameBefore)}`);
    expect(r.width).toBe(44);
    expect(r.height).toBe(44);
    expect(Math.abs(r.x + r.width / 2 - (m.x + m.width / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(r.y + r.height / 2 - (m.y + m.height / 2))).toBeLessThanOrEqual(1);
    // Inside the row's own box: nothing of another row lies under it.
    expect(r.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
    expect(r.x + r.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    expect(r.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
    expect(r.y + r.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);

    const cdp = await page.context().newCDPSession(page);
    const f = finger(cdp);
    const at = { x: r.x + 6, y: r.y + r.height - 6 };
    await f.down(at);
    await page.waitForTimeout(60);
    await f.up();

    await expect.poll(() => posted.seen.length).toBe(1);
    expect(posted.seen[0]!.path).toBe(`/api/pane/${encodeURIComponent("w1:p2")}/seen`);
    expect(posted.seen[0]!.body).toMatchObject({ seen: true });
    await page.waitForTimeout(300);
    expect(new URL(page.url()).pathname).toBe("/");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await name.boundingBox()).toEqual(nameBefore);
  });
}

test("a hold that starts on the unseen mark arms the row: the lift opens the row's menu, and nothing is marked", async ({ page }) => {
  const posted = await openList(page, ["w1:p2"]);
  const r = await page.getByRole("button", { name: "Mark as seen" }).boundingBox();
  if (r === null) throw new Error("no reach");
  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  await f.down(at);
  await page.waitForTimeout(600);
  await androidContextMenu(page, at);
  await page.waitForTimeout(100);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await f.up();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(300);
  expect(posted.seen).toHaveLength(0);
  expect(posted.order).toHaveLength(0);
});

/** One space with three tabs: t1 holds two sessions (p1, p2), t2 holds one (p3), t3 holds one (p4). */
function multiTabWorld(): SnapshotResponse {
  const base = fixtureSnapshot.agents[0]!;
  const workspaces: WorkspaceView[] = [
    { workspaceId: "w1", number: 1, label: "space-1", focused: true, activeTabId: "w1:t1", tabCount: 3, paneCount: 4 },
  ];
  const tabs: TabView[] = [
    { tabId: "w1:t1", workspaceId: "w1", number: 1, label: "tab-1", focused: true, paneCount: 2 },
    { tabId: "w1:t2", workspaceId: "w1", number: 2, label: "tab-2", focused: false, paneCount: 1 },
    { tabId: "w1:t3", workspaceId: "w1", number: 3, label: "tab-3", focused: false, paneCount: 1 },
  ];
  const make = (paneId: string, tabId: string, tabPosition: number, label: string): AgentView => ({
    ...base,
    paneId,
    paneLabel: label,
    workspaceId: "w1",
    workspaceLabel: "space-1",
    workspaceNumber: 1,
    tabId,
    tabPosition,
    agent: "claude",
    status: "idle",
    lastActiveAt: 1000,
    lastSeenAt: 2000,
    focused: false,
  });
  const agents: AgentView[] = [
    make("w1:p1", "w1:t1", 0, "row-1"),
    make("w1:p2", "w1:t1", 1, "row-2"),
    make("w1:p3", "w1:t2", 0, "row-3"),
    make("w1:p4", "w1:t3", 0, "row-4"),
  ];
  return { ...fixtureSnapshot, agents, shellPanes: [], workspaces, tabs };
}

test("dragged row follows the finger, neighbour shifts, and drop inside the tab sends level pane", async ({ page }) => {
  await page.clock.install();
  const posted = await installWorld(page, multiTabWorld());
  await page.goto("/");
  await expect(page.locator(ROW("w1:p4"))).toBeVisible();

  const p1Before = await page.locator(ROW("w1:p1")).boundingBox();
  const p2Before = await page.locator(ROW("w1:p2")).boundingBox();
  if (p1Before === null || p2Before === null) throw new Error("no boxes");

  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const from = { x: p1Before.x + p1Before.width * 0.35, y: p1Before.y + p1Before.height / 2 };
  const targetY = p2Before.y + p2Before.height / 2 + 12;

  await f.down(from);
  await page.clock.runFor(600);
  await androidContextMenu(page, from);

  for (let i = 1; i <= 8; i++) {
    await f.move({ x: from.x, y: from.y + ((targetY - from.y) * i) / 8 });
    await page.clock.runFor(20);
  }
  await page.clock.runFor(200);

  const p1During = await page.locator(ROW("w1:p1")).boundingBox();
  const p2During = await page.locator(ROW("w1:p2")).boundingBox();
  if (p1During === null || p2During === null) throw new Error("no boxes during drag");
  await expect(page.locator(ROW("w1:p1"))).toHaveAttribute("data-reordering", "");
  expect(p1During.y).toBeGreaterThan(p1Before.y + 30);
  expect(p2During.y).toBeLessThan(p2Before.y - 10);

  await f.up();
  await page.clock.runFor(200);
  await expect.poll(() => posted.order.length).toBe(1);
  expect(posted.order[0]).toMatchObject({ level: "pane", id: "w1:p1", before: null });
});

test("drop past another tab lifts companion rows and sends level tab with the right before", async ({ page }) => {
  await page.clock.install();
  const posted = await installWorld(page, multiTabWorld());
  await page.goto("/");
  await expect(page.locator(ROW("w1:p4"))).toBeVisible();

  const p1Before = await page.locator(ROW("w1:p1")).boundingBox();
  const p3Before = await page.locator(ROW("w1:p3")).boundingBox();
  if (p1Before === null || p3Before === null) throw new Error("no boxes");

  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const from = { x: p1Before.x + p1Before.width * 0.35, y: p1Before.y + p1Before.height / 2 };
  const targetY = p3Before.y + p3Before.height / 2 + 12;

  await f.down(from);
  await page.clock.runFor(600);
  await androidContextMenu(page, from);

  for (let i = 1; i <= 10; i++) {
    await f.move({ x: from.x, y: from.y + ((targetY - from.y) * i) / 10 });
    await page.clock.runFor(20);
  }
  await page.clock.runFor(200);

  // p2 shares t1 with p1, so it lifts as a companion; p3 (t2) shifts up out of the way.
  await expect(page.locator(ROW("w1:p2"))).toHaveAttribute("data-reordering", "companion");
  const p3During = await page.locator(ROW("w1:p3")).boundingBox();
  if (p3During === null) throw new Error("no p3 box during drag");
  expect(p3During.y).toBeLessThan(p3Before.y - 20);

  await f.up();
  await page.clock.runFor(200);
  await expect.poll(() => posted.order.length).toBe(1);
  expect(posted.order[0]).toMatchObject({ level: "tab", id: "w1:t1", before: "w1:t3" });
});

// A LIFTED ROW IS SOLID, AND A ROW'S PARTS TRAVEL WITH IT (hooks/use-reorder-drag.ts, index.css "A LIFTED ROW IS SOLID").
// Only text used to move: the row had no surface of its own. The dragged row and the chip paint the raised surface
// (`--card`) with their own fill on top, in every theme; and a row in a tree moves with the lines and rows under it.

/** The colour of `--card` as this page paints it, read off a probe so the case needs no table of themes. */
async function cardColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--card)";
    document.body.append(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
}

/** Whether a computed colour has full alpha: no slash alpha, no `rgba` with a fraction, not transparent. */
function opaque(colour: string): boolean {
  if (colour === "transparent") return false;
  if (/\/\s*[\d.]+(%?)\s*\)/u.test(colour)) return /\/\s*(1|100%|1\.0+)\s*\)/u.test(colour);
  const rgba = /^rgba\(.*,\s*([\d.]+)\)$/u.exec(colour);
  return rgba === null || Number(rgba[1]) === 1;
}

/** Hold a row until it is armed, then drag it by `dy`, in steps; the finger stays down. */
async function holdAndDrag(page: Page, f: ReturnType<typeof finger>, from: Point, dx: number, dy: number): Promise<Point> {
  await f.down(from);
  await page.clock.runFor(600);
  await androidContextMenu(page, from);
  for (let i = 1; i <= 8; i++) {
    await f.move({ x: from.x + (dx * i) / 8, y: from.y + (dy * i) / 8 });
    await page.clock.runFor(20);
  }
  await page.clock.runFor(200);
  return { x: from.x + dx, y: from.y + dy };
}

const THEMES: readonly (readonly [ShippedTheme, "light" | "dark"])[] = [
  ["collie", "light"],
  ["collie", "dark"],
  ["nightwatch", "dark"],
];

for (const [theme, scheme] of THEMES) {
  test(`while a Dashboard row is dragged it is opaque, on the raised surface (${theme}, ${scheme})`, async ({ page }) => {
    await wear(page, theme, scheme, shippedLook(theme));
    await page.clock.install();
    await openWorld(page, world());
    const card = await cardColour(page);
    const cdp = await page.context().newCDPSession(page);
    const f = finger(cdp);
    const from = await centreOf(page, "w1:p1");
    const rest = await page.locator(ROW("w1:p1")).evaluate((el) => getComputedStyle(el).backgroundColor);

    await holdAndDrag(page, f, from, 0, 30);
    const row = page.locator(ROW("w1:p1"));
    await expect(row).toHaveAttribute("data-reordering", "");
    const during = await row.evaluate((el) => {
      const cs = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width * 0.8, box.y + box.height / 2);
      return { colour: cs.backgroundColor, radius: cs.borderRadius, shadow: cs.boxShadow, covered: top !== null && el.contains(top) };
    });
    expect(opaque(during.colour)).toBe(true);
    expect(during.colour).toBe(card);
    // Nothing of another row is drawn over the lifted one, and none shows through it.
    expect(during.covered).toBe(true);
    await f.up();
    await page.clock.runFor(500);
    // At rest nothing is left of it.
    await expect(row).not.toHaveAttribute("data-reordering-solid", /./u);
    expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rest);
    expect(await row.evaluate((el) => el.style.getPropertyValue("--reorder-own"))).toBe("");
  });
}

/** The same chip row as the world's first tab, read on the pane screen: three pills, the first is the open one. */
for (const [theme, scheme] of THEMES) {
  test(`while a strip chip is dragged it is opaque and keeps its own fill (${theme}, ${scheme})`, async ({ page }) => {
    await wear(page, theme, scheme, shippedLook(theme));
    await page.clock.install();
    await installWorld(page, world());
    await page.goto(`/pane/${encodeURIComponent("w1:p1")}`);
    await expect(page.locator(ROW("w1:p2"))).toBeVisible();
    const card = await cardColour(page);
    const fills = await page.evaluate(() => {
      const [open, other] = ["w1:p1", "w1:p2"].map((id) => getComputedStyle(document.querySelector(`[data-order-key="${id}"]`)!).backgroundColor);
      return { open: open!, other: other! };
    });
    // The open pill and the others are drawn in different fills: the case needs that to prove one is kept.
    expect(fills.open).not.toBe(fills.other);

    const cdp = await page.context().newCDPSession(page);
    const f = finger(cdp);
    for (const [id, own] of [["w1:p1", fills.open], ["w1:p2", fills.other]] as const) {
      const box = await page.locator(ROW(id)).boundingBox();
      if (box === null) throw new Error(`chip ${id} has no box`);
      await holdAndDrag(page, f, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 20, 0);
      const chip = page.locator(ROW(id));
      await expect(chip).toHaveAttribute("data-reordering", "");
      const during = await chip.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { colour: cs.backgroundColor, image: cs.backgroundImage, radius: cs.borderRadius };
      });
      expect(opaque(during.colour)).toBe(true);
      expect(during.colour).toBe(card);
      // Its own fill is drawn over the surface, as it was at rest.
      expect(during.image).toContain(own);
      await f.up();
      await page.clock.runFor(500);
      await expect(chip).not.toHaveAttribute("data-reordering-solid", /./u);
      expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(own);
    }
  });
}

/** Space 1's first tab as a tree: x (a root, first), p (a root) with c under it, and the row that sits last. */
function treeWorld(): SnapshotResponse {
  const snap = world();
  const agents = snap.agents.map((a) => {
    if (a.paneId === "w1:p3") return { ...a, relation: { parent: { paneId: "w1:p2" }, source: "mux" as const } };
    return a;
  });
  return { ...snap, agents };
}

async function openWorld(page: Page, snapshot: SnapshotResponse): Promise<Posted> {
  const posted = await installWorld(page, snapshot);
  await page.goto("/");
  await expect(page.locator(ROW("w1:p2"))).toBeVisible();
  return posted;
}

test("a parent drawn with a child: the child and the wrapper move by the parent's own distance", async ({ page }) => {
  await page.clock.install();
  await openWorld(page, treeWorld());
  // The child draws under its parent, takes no order key of its own, and is attached to the parent's block.
  await expect(page.locator(ROW("w1:p3"))).toHaveCount(0);
  const item = page.locator('[data-order-item]:has([data-order-key="w1:p2"])');
  await expect(item).toHaveCount(1);
  const block = await item.getAttribute("data-order-item");
  const attached = page.locator(`[data-order-with="${block ?? ""}"]`);
  await expect(attached).toHaveCount(1);

  const parentBefore = await page.locator(ROW("w1:p2")).boundingBox();
  const wrapperBefore = await item.boundingBox();
  const childBefore = await attached.boundingBox();
  if (parentBefore === null || wrapperBefore === null || childBefore === null) throw new Error("no boxes");

  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  // 18 px: the block moves, and stays inside its own place, so no neighbour has to shift.
  await holdAndDrag(page, f, { x: parentBefore.x + parentBefore.width * 0.35, y: parentBefore.y + parentBefore.height / 2 }, 0, 18);
  await expect(item).toHaveAttribute("data-reordering", "");
  await expect(attached).toHaveAttribute("data-reordering", "part");
  const parentDuring = await page.locator(ROW("w1:p2")).boundingBox();
  const wrapperDuring = await item.boundingBox();
  const childDuring = await attached.boundingBox();
  if (parentDuring === null || wrapperDuring === null || childDuring === null) throw new Error("no boxes during the drag");
  const moved = parentDuring.y - parentBefore.y;
  expect(moved).toBeGreaterThan(10);
  expect(wrapperDuring.y - wrapperBefore.y).toBeCloseTo(moved, 1);
  expect(childDuring.y - childBefore.y).toBeCloseTo(moved, 1);
  // The block's own box did not change: the move is a transform.
  expect(childDuring.height).toBe(childBefore.height);
  expect(wrapperDuring.height).toBe(wrapperBefore.height);
  await f.up();
  await page.clock.runFor(500);
  await expect(item).not.toHaveAttribute("data-reordering-solid", /./u);
  await expect(attached).not.toHaveAttribute("data-reordering-solid", /./u);
});

test("a row dragged past a parent lands below its child, not on it", async ({ page }) => {
  await page.clock.install();
  const posted = await openWorld(page, treeWorld());
  const x = await centreOf(page, "w1:p1");
  const child = page.locator('[data-slot="tree-row"][data-nested]');
  await expect(child).toHaveCount(1);
  const childBox = await child.boundingBox();
  if (childBox === null) throw new Error("no child box");

  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  // Down past the parent's block: x is first in its tab, then the parent (p2) with its child under it.
  const to = { x: x.x, y: childBox.y + childBox.height + 14 };
  await f.down(x);
  await page.clock.runFor(600);
  await androidContextMenu(page, x);
  for (let i = 1; i <= 12; i++) {
    await f.move({ x: x.x, y: x.y + ((to.y - x.y) * i) / 12 });
    await page.clock.runFor(20);
  }
  await page.clock.runFor(200);
  // The block makes room by its whole size: the parent's wrapper and the child both stand one row (x's) higher.
  const childDuring = await child.boundingBox();
  if (childDuring === null) throw new Error("no child box during the drag");
  expect(childDuring.y).toBeLessThan(childBox.y - 20);
  await f.up();
  await page.clock.runFor(400);
  await expect.poll(() => posted.order.length).toBe(1);
  // After the child and the parent: the end of the tab, never between them.
  expect(posted.order[0]).toMatchObject({ level: "pane", id: "w1:p1", before: null });
  const landed = await page.locator(ROW("w1:p1")).boundingBox();
  const childNow = await child.boundingBox();
  if (landed === null || childNow === null) throw new Error("no boxes after the drop");
  expect(landed.y).toBeGreaterThanOrEqual(childNow.y + childNow.height - 1);
});

test("a row with a wash keeps it while dragged, and a row without one has none", async ({ page }) => {
  await page.clock.install();
  const snap = world();
  const agents = snap.agents.map((a) => (a.paneId === "w1:p1" ? { ...a, status: "blocked" as const } : a));
  await openWorld(page, { ...snap, agents });
  const card = await cardColour(page);
  // The wash is the fill of the row's own face, inside the keyed button; the button itself draws none.
  const face = (id: string) => page.locator(ROW(id)).first().evaluate((el) => getComputedStyle(el.firstElementChild!).backgroundColor);
  const washed = await face("w1:p1");
  const plain = await face("w1:p3");
  expect(washed).not.toBe(plain);
  expect(opaque(washed)).toBe(false);

  const cdp = await page.context().newCDPSession(page);
  const f = finger(cdp);
  const box = await page.locator(ROW("w1:p1")).first().boundingBox();
  if (box === null) throw new Error("no box");
  await holdAndDrag(page, f, { x: box.x + box.width * 0.35, y: box.y + box.height / 2 }, 0, 30);
  const row = page.locator(ROW("w1:p1")).first();
  await expect(row).toHaveAttribute("data-reordering", "");
  // The surface is opaque under it, and the wash is still drawn over it.
  expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(card);
  expect(await face("w1:p1")).toBe(washed);
  await f.up();
  await page.clock.runFor(500);
});

// A DROP ONTO A ROW (ADR 0205, hooks/use-reorder-drag.ts, lib/order-move.ts `dropIntent`). One space of five sessions: p1 is a
// root with two children, p3 (a person put it there) and p4 (the multiplexer recorded it); p2 and p5 are roots. A drop for
// `under` or make root sends the parent write and no move; a root at a root gap sends today's move.

/** One space: p1 root with children p3 (person) and p4 (mux); p2 and p5 roots. */
function relationWorld(): SnapshotResponse {
  const base = fixtureSnapshot.agents[0]!;
  const make = (n: number, over: Partial<AgentView> = {}): AgentView => ({
    ...base,
    paneId: `w1:p${String(n)}`,
    paneLabel: `row-${String(n)}`,
    workspaceId: "w1",
    workspaceLabel: "space-1",
    workspaceNumber: 1,
    tabId: "w1:t1",
    tabPosition: n - 1,
    agent: "claude",
    status: "idle",
    lastActiveAt: 1000,
    lastSeenAt: 2000,
    focused: false,
    ...over,
  });
  const agents: AgentView[] = [
    make(1),
    make(3, { relation: { parent: { paneId: "w1:p1" }, source: "person" } }),
    make(4, { relation: { parent: { paneId: "w1:p1" }, source: "mux" } }),
    make(2),
    make(5),
  ];
  const workspaces: WorkspaceView[] = [{ workspaceId: "w1", number: 1, label: "space-1", focused: true, activeTabId: "w1:t1", tabCount: 1, paneCount: 5 }];
  const tabs: TabView[] = [{ tabId: "w1:t1", workspaceId: "w1", number: 1, label: "code", focused: true, paneCount: 5 }];
  return { ...fixtureSnapshot, agents, shellPanes: [], workspaces, tabs };
}

const ROW_OF = (paneId: string) => `[data-order-row="${paneId}"]`;

async function openTree(page: Page): Promise<Posted> {
  const posted = await installWorld(page, relationWorld(), 2);
  await page.goto("/");
  await expect(page.locator(ROW_OF("w1:p5"))).toBeVisible();
  return posted;
}

/** The row's own box, a fraction `at` of the way down it (0 top, 1 bottom), at the finger's usual column. */
async function pointIn(page: Page, paneId: string, at: number): Promise<Point> {
  const box = await page.locator(ROW_OF(paneId)).boundingBox();
  if (box === null) throw new Error(`row ${paneId} has no box`);
  return { x: box.x + box.width * 0.35, y: box.y + box.height * at };
}

/** Hold a row until it is armed, then move to `to` in small steps; the finger stays down. */
async function dragStart(page: Page, f: ReturnType<typeof finger>, from: Point, to: Point): Promise<void> {
  await f.down(from);
  await page.waitForTimeout(600);
  await androidContextMenu(page, from);
  await page.waitForTimeout(100);
  for (let i = 1; i <= 12; i++) {
    await f.move({ x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(100);
}

test("a drop onto a row sends the parent write with that row and no move", async ({ page }) => {
  const posted = await openTree(page);
  const f = finger(await page.context().newCDPSession(page));
  await dragStart(page, f, await centreOf(page, "w1:p5"), await pointIn(page, "w1:p2", 0.5));
  await f.up();

  await expect.poll(() => posted.parent.length).toBe(1);
  expect(posted.parent[0]!.path).toBe(`/api/pane/${encodeURIComponent("w1:p5")}/parent`);
  expect(posted.parent[0]!.body).toMatchObject({ parent: "w1:p2" });
  await page.waitForTimeout(300);
  expect(posted.order).toHaveLength(0);
});

test("during an under drop the target carries the mark, no other row shifts, and the gap stays shut", async ({ page }) => {
  await openTree(page);
  const ids = ["w1:p1", "w1:p2", "w1:p3", "w1:p4"];
  const before = new Map<string, { x: number; y: number }>();
  for (const id of ids) {
    const box = await page.locator(ROW_OF(id)).boundingBox();
    if (box === null) throw new Error(`no box for ${id}`);
    before.set(id, { x: box.x, y: box.y });
  }
  const f = finger(await page.context().newCDPSession(page));
  await dragStart(page, f, await centreOf(page, "w1:p5"), await pointIn(page, "w1:p2", 0.5));

  await expect(page.locator("[data-order-drop]")).toHaveCount(1);
  // The mark is on the target's own row, and on no other.
  expect(await page.locator("[data-order-drop]").evaluate((el) => el.closest("[data-order-row]")?.getAttribute("data-order-row") ?? el.querySelector("[data-order-row]")?.getAttribute("data-order-row"))).toBe("w1:p2");
  for (const id of ids) {
    const box = await page.locator(ROW_OF(id)).boundingBox();
    expect(box).not.toBeNull();
    expect({ id, y: Math.round(box!.y) }).toEqual({ id, y: Math.round(before.get(id)!.y) });
  }
  await f.up();
  // After the drop, nothing keeps the mark.
  await expect(page.locator("[data-order-drop]")).toHaveCount(0);
});

test("a child dragged to a root gap sends parent null", async ({ page }) => {
  const posted = await openTree(page);
  const f = finger(await page.context().newCDPSession(page));
  // The bottom quarter of p5, the last root: the root gap after it.
  await dragStart(page, f, await centreOf(page, "w1:p3"), await pointIn(page, "w1:p5", 0.9));
  await expect(page.locator("[data-order-drop]")).toHaveCount(0);
  await f.up();

  await expect.poll(() => posted.parent.length).toBe(1);
  expect(posted.parent[0]!.path).toBe(`/api/pane/${encodeURIComponent("w1:p3")}/parent`);
  expect(posted.parent[0]!.body).toMatchObject({ parent: null });
  await page.waitForTimeout(300);
  expect(posted.order).toHaveLength(0);
});

test("a root dragged to a root gap still sends the order write", async ({ page }) => {
  const posted = await openTree(page);
  const f = finger(await page.context().newCDPSession(page));
  // The top quarter of p1, a root: the root gap before its block.
  await dragStart(page, f, await centreOf(page, "w1:p5"), await pointIn(page, "w1:p1", 0.08));
  await expect(page.locator("[data-order-drop]")).toHaveCount(0);
  await f.up();

  await expect.poll(() => posted.order.length).toBe(1);
  expect(posted.order[0]).toMatchObject({ level: "pane", id: "w1:p5", before: "w1:p1" });
  expect(posted.parent).toHaveLength(0);
});

test("a child the multiplexer recorded has no order key, a child a person placed has one", async ({ page }) => {
  await openTree(page);
  await expect(page.locator(ROW_OF("w1:p4"))).toBeVisible();
  await expect(page.locator(ROW_OF("w1:p4"))).not.toHaveAttribute("data-order-key", /.*/u);
  await expect(page.locator(ROW_OF("w1:p3"))).toHaveAttribute("data-order-key", "w1:p3");
});

test("a machine below 2 gives a child no key and no drop mark", async ({ page }) => {
  await installWorld(page, relationWorld(), 1);
  await page.goto("/");
  await expect(page.locator(ROW("w1:p5"))).toBeVisible();
  await expect(page.locator("[data-order-row]")).toHaveCount(0);
  await expect(page.locator(ROW("w1:p3"))).toHaveCount(0);
});
