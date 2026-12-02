import { expect, test, type CDPSession, type Page } from "@playwright/test";

import type { AgentView, SnapshotResponse, TabView, WorkspaceView } from "@/lib/types";
import { fixtureSnapshot } from "@/test/handlers";

import { installApiStub } from "./fixtures/api";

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
}

/** The world's routes: the snapshot, a config with the order and seen routes, and both writes recorded. */
async function installWorld(page: Page, snapshot: SnapshotResponse): Promise<Posted> {
  const posted: Posted = { order: [], seen: [] };
  await page.route(
    (url) => url.pathname === "/api/snapshot",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(snapshot) }),
  );
  await page.route(
    (url) => url.pathname === "/api/config",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ push: false, vapidPublicKey: "", order: 1, paneSeen: 1 }) }),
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
