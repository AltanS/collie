import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { checkForUpdate } from "@/lib/pwa";
import { __resetServerBuild, observeServerBuild } from "./server-build";
import {
  VISIBLE_IDLE_MS,
  VISIBLE_RELOAD_REQUEST_MS,
  VISIBLE_STALE_CEILING_MS,
  __resetReloadGuard,
  holdReload,
  releaseReload,
  requestVisibleReload,
} from "./reload-guard";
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

// The consent is for ONE build, and a page left visible for a day still updates, at a quiet moment.
describe("the request is for the build it was made for", () => {
  const NEWER = "0.13.0+newer.2";

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a tap for one build does not reload the visible page for a build that lands later", () => {
    confirmStale();
    requestVisibleReload(STALE);
    vi.advanceTimersByTime(5 * 60_000);
    confirmStale(NEWER);
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    // It waits as usual: the page going to the background updates it.
    setVisibility("hidden");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the build the tap was made for still reloads", () => {
    confirmStale();
    requestVisibleReload(STALE);
    confirmStale(); // another poll of the same build
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("the request expires", () => {
    confirmStale();
    requestVisibleReload(STALE);
    vi.advanceTimersByTime(VISIBLE_RELOAD_REQUEST_MS + 1);
    confirmStale();
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
  });

  it("an update run watched to done licenses the build it brought, and no later one", () => {
    noteUpdateRun("restarting");
    confirmStale();
    noteUpdateRun("done");
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    confirmStale(NEWER);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(selfUpdateBannerVisible()).toBe(true);
  });

  it("a run that is done before the page knows the new build licenses the first one it meets", () => {
    noteUpdateRun("restarting");
    noteUpdateRun("done");
    confirmStale();
    expect(reload).toHaveBeenCalledTimes(1);
    confirmStale(NEWER);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a reload asked for by a watched run still waits for unsent text", () => {
    noteUpdateRun("restarting");
    holdReload("composer");
    confirmStale();
    noteUpdateRun("done");
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    releaseReload("composer");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a page left visible for a day updates at a quiet moment", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits until the ceiling, then reloads when nothing was touched for a minute", () => {
    confirmStale();
    vi.advanceTimersByTime(VISIBLE_STALE_CEILING_MS - 1_000);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(selfUpdateBannerVisible()).toBe(false);
  });

  it("waits while there was input in the last minute, and reloads once it has been quiet", () => {
    confirmStale();
    vi.advanceTimersByTime(VISIBLE_STALE_CEILING_MS - 10_000);
    document.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(11_000); // past the ceiling, 11 s after the tap
    expect(reload).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(VISIBLE_IDLE_MS - 1_000);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VISIBLE_IDLE_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a touch counts as input", () => {
    confirmStale();
    vi.advanceTimersByTime(VISIBLE_STALE_CEILING_MS - 1_000);
    document.dispatchEvent(new Event("touchstart"));
    vi.advanceTimersByTime(VISIBLE_IDLE_MS - 1_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("waits while a hold is active, and reloads when the hold clears", () => {
    confirmStale();
    holdReload("composer");
    vi.advanceTimersByTime(VISIBLE_STALE_CEILING_MS + 2 * VISIBLE_IDLE_MS);
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    releaseReload("composer");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a newer build restarts the day: the old build's wait does not carry over", () => {
    confirmStale();
    vi.advanceTimersByTime(VISIBLE_STALE_CEILING_MS - 5 * 60_000);
    confirmStale("0.13.0+newer.3");
    vi.advanceTimersByTime(10 * 60_000);
    expect(reload).not.toHaveBeenCalled();
  });
});
