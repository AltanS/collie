import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LAUNCH_STATUS, launchStatus, launchStatusOf } from "./error-codes.ts";
import { LAUNCH_RECEIPTS_FILE, LaunchReceiptStore, coerceLaunchReceipt, isUnsettled, launchReplay } from "./launch-receipts.ts";

// M110 round 2, points 4 to 6: a replay answers the first run's `placed` also after a restart, read off the
// same file `bridge/index.ts` builds its store on (`LaunchReceiptStore`, loaded at start); and the one status
// table of the launch refusals, pinned as a whole so a status cannot move without this test moving with it.

const ID = "0b9e6f1c-4d2a-4c8e-9f3b-2a7d5e1c8b40";
const PANE = { kind: "pane", anchorPaneId: "w1:p1", direction: "down" } as const;

describe("a receipt keeps where the start landed, across a restart", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "collie-placed-receipts-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("a split's receipt is written with placed, and a new store's replay answers it", async () => {
    const store = new LaunchReceiptStore(dir, () => {});
    await store.load();
    await store.record({ requestId: ID, at: 1, workspaceId: "w1", workspaceLabel: "app", paneId: "w1:p2", tabId: "w1:t1", cwd: "/x", placed: PANE });
    const onDisk = JSON.parse(await readFile(join(dir, LAUNCH_RECEIPTS_FILE), "utf8"));
    expect(onDisk.receipts[0].placed).toEqual(PANE);
    const again = new LaunchReceiptStore(dir, () => {});
    await again.load();
    const got = again.get(ID);
    if (got === undefined || isUnsettled(got)) throw new Error("the receipt survives the restart");
    expect(launchReplay(got)).toMatchObject({ ok: true, replayed: true, placed: PANE, pane: { paneId: "w1:p2", tabId: "w1:t1" } });
  });

  test("a receipt with no placed, as 1.31.0 and the tab and space routes write it, replays with none", async () => {
    await writeFile(join(dir, LAUNCH_RECEIPTS_FILE), JSON.stringify({ receipts: [{ requestId: ID, at: 1, workspaceId: "w1", workspaceLabel: "app", paneId: "w1:p2", tabId: "w1:t1", cwd: "/x" }] }));
    const store = new LaunchReceiptStore(dir, () => {});
    await store.load();
    const got = store.get(ID);
    if (got === undefined || isUnsettled(got)) throw new Error("an old receipt reads");
    expect("placed" in launchReplay(got)).toBe(false);
  });

  test("a stored placed this build cannot read is left out, and the receipt itself stays", () => {
    const base = { requestId: ID, at: 1, workspaceId: "w1", workspaceLabel: "app", paneId: "w1:p2", tabId: "w1:t1", cwd: "/x" };
    for (const placed of [{ kind: "pane", anchorPaneId: "w1:p1", direction: "left" }, { kind: "tab", spaceId: "w1" }, "pane", null]) {
      const got = coerceLaunchReceipt({ ...base, placed });
      if (got === null || isUnsettled(got)) throw new Error("the receipt stays");
      expect({ placed, kept: got.placed }).toEqual({ placed, kept: undefined });
      expect(got.paneId).toBe("w1:p2");
    }
  });

  test("an unknown field beside the receipt does not drop it, here as in 1.31.0's reader", () => {
    const got = coerceLaunchReceipt({ requestId: ID, at: 1, workspaceId: "w1", workspaceLabel: "app", paneId: "w1:p2", tabId: "w1:t1", cwd: "/x", later: 1 });
    expect(got).toMatchObject({ requestId: ID, paneId: "w1:p2" });
  });
});

describe("one status per launch refusal", () => {
  test("the table, whole", () => {
    expect(LAUNCH_STATUS).toEqual({
      "launch.bad_place": 400,
      "launch.pane_unknown": 404,
      "launch.place_unsupported": 409,
      "launch.member_too_old": 409,
      "pane.create_failed": 409,
      write_outcome_unknown: 504,
    });
  });

  test("the two siblings keep their 200: the table does not hold them", () => {
    expect(launchStatusOf("tab.create_failed")).toBeUndefined();
    expect(launchStatusOf("workspace.create_failed")).toBeUndefined();
    expect(launchStatusOf(undefined)).toBeUndefined();
    expect(launchStatusOf("toString")).toBeUndefined();
    expect(launchStatus("pane.create_failed")).toBe(409);
  });
});
