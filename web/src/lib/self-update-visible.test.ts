import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { checkForUpdate } from "@/lib/pwa";
import { __resetServerBuild, observeServerBuild } from "./server-build";
import { __resetReloadGuard, holdReload, releaseReload } from "./reload-guard";
import {
  __resetSelfUpdate,
  __setReloadImpl,
  noteUpdateRun,
  selfUpdateBannerVisible,
  startSelfUpdate,
} from "./self-update";

// 2026-11-29: a VISIBLE page is never reloaded by a newer build on its own. It shows the "New version,
// tap to update" banner, and the update runs when the page is hidden. Holds still block every path.
// A Collie update run this page watched finish is the one exception while visible.

vi.mock("@/lib/pwa", () => ({
  checkForUpdate: vi.fn(),
}));

const STALE = "0.13.0+new.1";

let visibility: "visible" | "hidden";
function setVisibility(next: "visible" | "hidden"): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}
function confirmStale(id = STALE): void {
  observeServerBuild(id);
  observeServerBuild(id);
}

let stop: () => void;
let reload: Mock<() => void>;
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  __resetServerBuild();
  __resetReloadGuard();
  __resetSelfUpdate();
  reload = vi.fn<() => void>();
  __setReloadImpl(reload);
  stop = startSelfUpdate();
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

describe("a visible page waits for the person", () => {
  it("shows the banner and does not reload when a newer build is confirmed", () => {
    confirmStale();
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    expect(sessionStorage.getItem(`collie:auto-reloaded-for=${STALE}`)).toBeNull();
  });

  it("keeps waiting across later polls while the page stays visible", () => {
    confirmStale();
    observeServerBuild(STALE);
    observeServerBuild(STALE);
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
  });

  it("reloads once when the page then becomes hidden", () => {
    confirmStale();
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(selfUpdateBannerVisible()).toBe(false);
    // Back and away again: the once-per-build guard holds, no second reload.
    setVisibility("visible");
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the page becomes hidden and no newer build is confirmed", () => {
    setVisibility("hidden");
    observeServerBuild(STALE); // pending only
    setVisibility("visible");
    setVisibility("hidden");
    expect(reload).not.toHaveBeenCalled();
  });

  it("a build first seen while hidden updates right away, as before", () => {
    visibility = "hidden";
    confirmStale();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("holds still block the hidden reload", () => {
  it("a draft keeps the banner when the page goes hidden, and the reload comes when the hold clears", () => {
    confirmStale();
    holdReload("composer");
    setVisibility("hidden");
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    releaseReload("composer");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a hold that clears on a visible page gives the banner, not a reload", () => {
    holdReload("composer");
    confirmStale();
    releaseReload("composer");
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
  });
});

describe("an update run this page watched stays automatic", () => {
  it("reloads a visible page when the run it held reaches done", () => {
    noteUpdateRun("restarting");
    confirmStale(); // the bridge restarted: new build, held by the run
    expect(reload).not.toHaveBeenCalled();
    noteUpdateRun("done");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a page that never held the run gets the banner when it meets a done run", () => {
    confirmStale();
    noteUpdateRun("done");
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
  });

  it("a run that ends rolled back asks for nothing", () => {
    noteUpdateRun("staging");
    confirmStale();
    noteUpdateRun("rolled-back");
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
  });

  it("the default update path asks checkForUpdate as the automatic caller", () => {
    __resetSelfUpdate(); // restores the default reload implementation
    visibility = "hidden";
    confirmStale();
    expect(checkForUpdate).toHaveBeenCalledWith({ auto: true });
  });
});
