import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 2026-11-29: the service worker's `controllerchange` (a worker found by the 60 s check takes control
// with nobody asking) must not reload a VISIBLE page. The reload waits for the page to be hidden, for
// the person's tap, or for an update run they watched finish. Holds still wait as before, and the lazy
// chunk reload stays forced. Same harness idea as pwa.test.ts: a fresh module per case.

type Handlers = Record<string, () => void>;

let visibility: "visible" | "hidden";
function setVisibility(next: "visible" | "hidden"): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

async function load() {
  vi.resetModules();
  const reload = vi.fn();
  const swEvents: Handlers = {};
  const registration = {
    installing: null,
    waiting: null,
    update: vi.fn(async () => {}),
    unregister: vi.fn(async () => true),
    addEventListener: () => {},
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      controller: {}, // a return visit: every controllerchange is a real swap
      addEventListener: (type: string, fn: () => void) => {
        swEvents[type] = fn;
      },
      register: async () => registration,
      getRegistrations: async () => [registration],
    },
  });
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("window", globalThis.window ?? {});
  Object.defineProperty(globalThis.window, "location", { value: { reload }, configurable: true });
  const mod = await import("./pwa");
  const guard = await import("./reload-guard");
  const chunk = await import("./chunk-reload");
  const build = await import("./server-build");
  const newer = await import("./newer-build");
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  return { mod, guard, chunk, build, newer, reload, registration, swEvents };
}

// Every fresh copy of pwa.ts leaves a listener on the shared document; drop them between cases.
const documentListeners: EventListenerOrEventListenerObject[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(
    (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type === "visibilitychange") documentListeners.push(fn);
      add(type, fn, opts);
    },
  );
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  for (const fn of documentListeners.splice(0)) document.removeEventListener("visibilitychange", fn);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("controllerchange on a visible page", () => {
  it("does not reload", async () => {
    const h = await load();
    h.swEvents.controllerchange?.();
    expect(h.reload).not.toHaveBeenCalled();
  });

  it("still stamps the swap, so the update screen knows this device's download is over", async () => {
    const h = await load();
    h.swEvents.controllerchange?.();
    expect(h.mod.getControllerChangedAt()).not.toBeNull();
  });

  it("reloads once when the page then becomes hidden", async () => {
    const h = await load();
    h.swEvents.controllerchange?.();
    setVisibility("hidden");
    expect(h.reload).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    setVisibility("hidden");
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("on a hidden page reloads at once, as before", async () => {
    visibility = "hidden";
    const h = await load();
    h.swEvents.controllerchange?.();
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("a hold still blocks the hidden reload until it clears", async () => {
    const h = await load();
    h.swEvents.controllerchange?.();
    h.guard.holdReload("composer");
    setVisibility("hidden");
    expect(h.reload).not.toHaveBeenCalled();
    h.guard.releaseReload("composer");
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("a hold that clears on a visible page does not reload it", async () => {
    const h = await load();
    h.guard.holdReload("composer");
    h.swEvents.controllerchange?.();
    h.guard.releaseReload("composer");
    expect(h.reload).not.toHaveBeenCalled();
  });

  it("a watched update run that asked for the update reloads the visible page when the hold clears", async () => {
    const h = await load();
    h.guard.holdReload("collie-update-run");
    h.swEvents.controllerchange?.();
    h.guard.requestVisibleReload();
    h.guard.releaseReload("collie-update-run");
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("the request expires, so an old run does not license a later swap", async () => {
    const h = await load();
    h.guard.requestVisibleReload();
    vi.advanceTimersByTime(h.guard.VISIBLE_RELOAD_REQUEST_MS + 1);
    h.swEvents.controllerchange?.();
    expect(h.reload).not.toHaveBeenCalled();
  });
});

describe("the person's tap", () => {
  it("after a deferred swap, a tap reloads the visible page at once", async () => {
    const h = await load();
    h.swEvents.controllerchange?.();
    await h.mod.checkForUpdate();
    expect(h.reload).toHaveBeenCalledTimes(1);
    expect(h.registration.update).not.toHaveBeenCalled();
  });

  it("a tap with no worker on its way in force-reloads the visible page", async () => {
    const h = await load();
    await h.mod.checkForUpdate(); // nothing installing: update() finds nothing, so the tap force-reloads
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("an automatic check does not reload a page that came back to the screen meanwhile", async () => {
    visibility = "hidden";
    const h = await load();
    const check = h.mod.checkForUpdate({ auto: true });
    visibility = "visible";
    await check;
    vi.advanceTimersByTime(20_000);
    expect(h.reload).not.toHaveBeenCalled();
  });

  it("an automatic check on a hidden page reloads as before", async () => {
    visibility = "hidden";
    const h = await load();
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).toHaveBeenCalledTimes(1);
  });
});

describe("the lazy chunk reload stays forced", () => {
  it("reloads a visible page for a chunk the new build no longer has", async () => {
    const h = await load();
    expect(h.chunk.reloadForMissingChunk()).toBe(true);
    expect(h.reload).toHaveBeenCalledTimes(1);
  });
});

// The consent is for one build, and the ceiling ends the wait of a page left visible for a day.
describe("the swap's consent is for the build it was asked for", () => {
  it("a tap for one build does not license the swap of a build that lands later", async () => {
    const h = await load();
    h.build.observeServerBuild("0.13.0+first.1");
    h.guard.requestVisibleReload(h.newer.getNewerBuild());
    vi.advanceTimersByTime(5 * 60_000);
    h.build.observeServerBuild("0.13.0+second.2");
    h.swEvents.controllerchange?.();
    expect(h.reload).not.toHaveBeenCalled();
    setVisibility("hidden");
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("the build the tap was made for swaps at once", async () => {
    const h = await load();
    h.build.observeServerBuild("0.13.0+first.1");
    h.guard.requestVisibleReload(h.newer.getNewerBuild());
    h.swEvents.controllerchange?.();
    expect(h.reload).toHaveBeenCalledTimes(1);
  });
});

describe("the swap that waited a day on a visible page", () => {
  const BUILD_ID = "0.13.0+first.1";

  async function waiting() {
    const h = await load();
    h.build.observeServerBuild(BUILD_ID);
    h.swEvents.controllerchange?.();
    expect(h.reload).not.toHaveBeenCalled();
    return h;
  }

  it("reloads on an automatic check at a quiet moment", async () => {
    const h = await waiting();
    vi.advanceTimersByTime(h.guard.VISIBLE_STALE_CEILING_MS + 1);
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("waits while there was input in the last minute", async () => {
    const h = await waiting();
    vi.advanceTimersByTime(h.guard.VISIBLE_STALE_CEILING_MS + 1);
    document.dispatchEvent(new Event("pointerdown"));
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(h.guard.VISIBLE_IDLE_MS);
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("waits while a hold is active", async () => {
    const h = await waiting();
    h.guard.holdReload("composer");
    vi.advanceTimersByTime(h.guard.VISIBLE_STALE_CEILING_MS + 1);
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).not.toHaveBeenCalled();
  });

  it("waits before the ceiling", async () => {
    const h = await waiting();
    vi.advanceTimersByTime(h.guard.VISIBLE_STALE_CEILING_MS - 60_000);
    await h.mod.checkForUpdate({ auto: true });
    expect(h.reload).not.toHaveBeenCalled();
  });
});
