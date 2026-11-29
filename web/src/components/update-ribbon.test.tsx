import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkForUpdate, type UpdateStage } from "@/lib/pwa";
import { ROOT_ROUTE_ID, type HomeData } from "@/lib/loaders";
import { __resetReloadGuard, holdReload } from "@/lib/reload-guard";
import { __resetSelfUpdate, __setReloadImpl, selfUpdateBannerVisible, startSelfUpdate } from "@/lib/self-update";
import { __resetServerBuild, observeServerBuild } from "@/lib/server-build";
import { clearUpdateStarted, noteUpdateStarted } from "@/lib/update-ribbon";
import type { UpdateInfo, UpdatePeerLeg, UpdateRun, UpdateRunState } from "@/lib/types";
import { dismissUpdate } from "@/lib/api";
import { COLLAPSE_MS } from "@/components/ui/collapse";
import { StripHost } from "@/components/ui/strip-host";
import { UpdateRibbon } from "./update-ribbon";

// The ONE update band. The reading behind it is pinned in `lib/update-ribbon.test.ts`; this file is
// about the row that reaches the screen — its words, its tap, its dismiss, and what it does and does
// NOT own now that the band under the header owns the row it appears in.
//
// THE COMPONENT DRAWS NOTHING WHERE IT SITS. It registers a `StripSlot` and `ui/strip-host.tsx`
// paints the winner, so every case here mounts the real host — a ribbon rendered without one is
// silent by design, and asserting against that would be asserting against the wrong thing. What
// used to be pinned as "the band class, byte-identical in every state" is now two facts split
// between two files: the SHAPE is `ui/notice.tsx`'s strip floor (its own tests), and the POSITION is
// the host's (`ui/strip-host.test.tsx`); the safe-area inset is the header's. What is left here is
// that this feature adds none of them.
//
// The bundle states are driven through the REAL self-updater, the way the real poll drives it: a
// build id that is not ours, observed twice (the hysteresis), with or without a reload hold.

// The update STAGE is part of this seam too (2026-09-12): the band reads `lib/pwa.ts`'s own store to
// know a new bundle is downloading, which still outranks everything the band can say even though the
// band posts nothing for it now (the mark carries it, 2026-11-06). A box rather than a constant, so a
// case can set it; `vi.hoisted` because a mock factory may not reach an ordinary module variable.

/**
 * The box the stub reads. Named, so the stage is the module's own type and not a widened string.
 * It carries the real module's SUBSCRIPTION too, so a case can move the stage under a mounted band.
 */
interface StageBox {
  current: UpdateStage;
  listeners: Set<() => void>;
  set: (next: UpdateStage) => void;
}
const pwaStage = vi.hoisted((): StageBox => {
  const listeners = new Set<() => void>();
  const box: StageBox = {
    current: "idle",
    listeners,
    set: (next: UpdateStage) => {
      box.current = next;
      for (const listener of listeners) listener();
    },
  };
  return box;
});
vi.mock("@/lib/pwa", () => ({
  checkForUpdate: vi.fn(),
  getUpdateStage: () => pwaStage.current,
  subscribeUpdateStage: (listener: () => void) => {
    pwaStage.listeners.add(listener);
    return () => pwaStage.listeners.delete(listener);
  },
}));
// The dismiss posts to the bridge (M17/08). What it SENDS is the assertion; the round trip itself is
// the bridge's own test.
vi.mock("@/lib/api", () => ({ dismissUpdate: vi.fn(async () => undefined) }));

// BUILD.id under vitest is "test" (vitest.config `define`). Any other id reads as stale.
const NEWER_BUILD = "1.5.0+new.1";

const run = (state: UpdateRunState, over: Partial<UpdateRun> = {}): UpdateRun => ({
  schema: 1,
  state,
  from: "1.4.1",
  to: "1.5.0",
  startedAt: Date.now() - 40_000,
  updatedAt: Date.now() - 2_000,
  pid: 99,
  attempt: 0,
  ...over,
});

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  current: "1.4.1",
  latest: "1.5.0",
  latestUrl: null,
  releaseAvailable: true,
  majorAvailable: null,
  majorUrl: null,
  bridgeStale: false,
  checkedAt: Date.now() - 60_000,
  ...over,
});

function homeData(update: UpdateInfo | undefined): HomeData {
  return {
    bridge: "connected",
    device: undefined,
    agents: [],
    shellPanes: [],
    workspaces: [],
    tabs: [],
    sessions: [],
    servers: [],
    ts: 0,
    scope: {},
    viewAll: false,
    snoozedUntil: null,
    update,
    error: false,
    authError: false,
  };
}

/** The band under a router, plus a stand-in for `/settings/updates` so a navigation is observable. */
async function renderBand(update: UpdateInfo | undefined) {
  const router = createMemoryRouter(
    [
      {
        id: ROOT_ROUTE_ID,
        path: "/",
        loader: () => homeData(update),
        // The real band, the way `routes/root.tsx` mounts it: the feature registers, the host paints.
        element: (
          <StripHost>
            <UpdateRibbon />
          </StripHost>
        ),
      },
      { path: "/settings/updates", element: <div>the updates page</div> },
    ],
    { initialEntries: ["/"] },
  );
  const result = render(<RouterProvider router={router} />);
  // A data router resolves its loader before the element mounts, so the first synchronous paint is
  // empty. Flush it, the way every other data-router test here reaches the rendered route.
  await act(async () => {});
  return result;
}

/** The band's collapsing row. Absent entirely until something has registered at least once. */
function collapse(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-slot="collapse"]');
}

/**
 * The strip on screen, or null when the band holds nothing.
 *
 * Scoped through the collapse and addressed by `data-slot`, NOT by `role="status"` any more: the
 * host keeps two permanent empty live regions (one polite, one assertive) so that a strip appearing
 * is a change inside a region that already existed, and `role="status"` therefore matches one of
 * those as readily as the notice you meant. DESIGN.md §9 states the trap; two workers lost time to
 * it before it was written down.
 */
function band(container: HTMLElement): HTMLElement | null {
  return collapse(container)?.querySelector<HTMLElement>('[data-slot="notice"]') ?? null;
}

/**
 * Let the band finish closing.
 *
 * "Gone" is a later moment than it used to be, and that is the point of the conversion rather than a
 * concession to it: the row's exit belongs to the band now, which keeps painting the last strip
 * while `ui/collapse.tsx` closes over it, so the words the operator just put down slide away instead
 * of blinking out. What happens ON THE TAP is that the band is told to close — asserted directly,
 * as `data-state`.
 */
async function settleBand(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, COLLAPSE_MS + 32));
  });
}

/** Drive the self-updater to CONFIRMED-stale. With a hold it shows a row; without one it reloads. */
function confirmStaleBundle(): void {
  observeServerBuild(NEWER_BUILD);
  observeServerBuild(NEWER_BUILD);
}

let stop: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  pwaStage.current = "idle";
  pwaStage.listeners.clear();
  sessionStorage.clear();
  __resetServerBuild();
  __resetReloadGuard();
  __resetSelfUpdate();
  __setReloadImpl(() => {}); // jsdom's location.reload throws; the real path is asserted separately
  clearUpdateStarted();
  stop = startSelfUpdate();
});
afterEach(() => {
  stop();
  clearUpdateStarted();
});

describe("update ribbon states — the row on screen", () => {
  it("renders nothing at all when there is nothing to say", async () => {
    const { container } = await renderBand(info({ releaseAvailable: false }));
    expect(band(container)).toBeNull();
  });

  it("(a) offers the release and names the version", async () => {
    await renderBand(info());
    expect(screen.getByText("Collie 1.5.0 available.")).toBeInTheDocument();
  });

  it("(d) names a peer that rolled back, with its reason and a pointer to the page", async () => {
    const peers: UpdatePeerLeg[] = [
      { name: "workshop", state: "rolled-back", reason: "health gate timed out" },
    ];
    await renderBand(info({ run: run("done", { peers }) }));
    expect(
      screen.getByText("Could not update workshop: health gate timed out. See Updates."),
    ).toBeInTheDocument();
    // No retry on the band: the retry is the Updates page's single action.
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });
});

// ── THE RUN IS THE SCREEN'S (M28/01) ────────────────────────────────────────────────────────────
//
// Every state that IS a run moved to `components/update-screen.tsx`. What this band must do about one
// is nothing at all: a forty-character row counting "Restarting" beside a full-screen sheet saying
// the same thing is one fact reconciled on two surfaces, which is the bug M20 spent three specs on.
describe("a run in progress is not this band's row", () => {
  it("draws no row for the tap that started it, nor for any of the four in-flight states", async () => {
    noteUpdateStarted();
    for (const state of ["preflight", "staging", "restarting", "verifying"] as const) {
      const { container, unmount } = await renderBand(info({ releaseAvailable: false, run: run(state) }));
      expect(band(container)).toBeNull();
      unmount();
    }
  });

  it("draws no row for a peer that is still moving", async () => {
    const peers: UpdatePeerLeg[] = [{ name: "workshop", state: "restarting" }];
    const { container } = await renderBand(info({ releaseAvailable: false, run: run("done", { peers }) }));
    expect(band(container)).toBeNull();
  });

  it("draws no row for a peer whose package manager owns it", async () => {
    const peers: UpdatePeerLeg[] = [{ name: "workshop", state: "package-managed" }];
    const { container } = await renderBand(info({ releaseAvailable: false, run: run("done", { peers }) }));
    expect(band(container)).toBeNull();
  });

  it("still shows the OFFER under a run, because a standing fact is not the run", async () => {
    await renderBand(info({ run: run("staging") }));
    expect(screen.getByText("Collie 1.5.0 available.")).toBeInTheDocument();
  });
});

describe("available navigates, never runs", () => {
  // THE WHOLE ROW IS THE TARGET, ✕ INCLUDED (2026-09-23). `ui/notice.tsx` used to forbid a
  // whole-surface tap beside a dismiss ✕ at the type level, because a real <button> may not hold a
  // second one — so the offer gave up the row-wide target for a small "View" button, easy to miss
  // on a phone and dead everywhere else on the row. `Notice` now renders the whole-surface tap as
  // an EMPTY overlay button beside the body (not around it), so the ✕ stays a sibling rather than a
  // nested button, and both are independently tappable — see the dismiss-still-works case below.
  it("tapping anywhere on the row opens the Updates page", async () => {
    const user = userEvent.setup();
    await renderBand(info());
    // Addressed by its accessible name, which `aria-labelledby` takes from the row's own copy —
    // there is no separate "View" label any more, the row IS the control.
    await user.click(screen.getByRole("button", { name: "Collie 1.5.0 available." }));
    expect(await screen.findByText("the updates page")).toBeInTheDocument();
  });

  it("the copy sits beside the row's button, not inside it — and the row still has exactly one activation target", async () => {
    const { container } = await renderBand(info());
    // No ancestor of the visible copy is a button: the overlay is a sibling, not a wrapper, which
    // is what lets the ✕ sit on the same row without nesting one button in another.
    expect(screen.getByText("Collie 1.5.0 available.").closest("button")).toBeNull();
    // Exactly two buttons on the row: the whole-surface overlay and the named ✕.
    expect(band(container)?.querySelectorAll("button")).toHaveLength(2);
  });

  it("tapping the row never reloads the bundle and never posts an update", async () => {
    const user = userEvent.setup();
    const posts = vi.fn();
    globalThis.addEventListener("submit", posts);
    await renderBand(info());
    await user.click(screen.getByRole("button", { name: "Collie 1.5.0 available." }));
    expect(checkForUpdate).not.toHaveBeenCalled();
    expect(posts).not.toHaveBeenCalled();
    globalThis.removeEventListener("submit", posts);
  });

  it("the ✕ dismisses without also navigating", async () => {
    const user = userEvent.setup();
    await renderBand(info());
    await user.click(screen.getByRole("button", { name: "Dismiss this version" }));
    expect(dismissUpdate).toHaveBeenCalledWith("1.5.0", "offer");
    expect(screen.queryByText("the updates page")).not.toBeInTheDocument();
  });

  it("the row is reachable and activatable from the keyboard", async () => {
    const user = userEvent.setup();
    await renderBand(info());
    await user.tab();
    expect(screen.getByRole("button", { name: "Collie 1.5.0 available." })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("the updates page")).toBeInTheDocument();
  });
});

// THE REPORTED BUG: on a phone this row ran off the right edge, cut mid-word ("...See U"), and
// nothing but the tiny "View" button answered a tap. `truncate` (ui/notice.tsx) never clips
// mid-glyph — it is CSS-level and never touches the text node — and the row is now the same kind
// of whole-surface target the offer is above.
describe("a peer failure navigates too, and truncates instead of clipping", () => {
  it("tapping anywhere on the row opens the Updates page, not just a small button", async () => {
    const user = userEvent.setup();
    const peers: UpdatePeerLeg[] = [
      { name: "workshop", state: "unreachable", reason: "no change for 20 minutes" },
    ];
    await renderBand(info({ run: run("done", { peers }) }));
    await user.click(
      screen.getByRole("button", {
        name: "Could not update workshop: no change for 20 minutes. See Updates.",
      }),
    );
    expect(await screen.findByText("the updates page")).toBeInTheDocument();
  });

  it("the accessible name carries the full sentence, never the visually truncated line", async () => {
    // The visible span is `min-w-0 flex-1 truncate` — an ellipsis on overflow, not a cut mid-word —
    // and truncation is paint-only, so the text node (and the name `aria-labelledby` reads off it)
    // is always the whole sentence regardless of how narrow the phone is.
    const peers: UpdatePeerLeg[] = [
      { name: "workshop", state: "unreachable", reason: "no change for 20 minutes" },
    ];
    await renderBand(info({ run: run("done", { peers }) }));
    const full = "Could not update workshop: no change for 20 minutes. See Updates.";
    expect(screen.getByRole("button", { name: full })).toBeInTheDocument();
    expect(screen.getByText(full)).toHaveClass("truncate");
  });

  it("the ✕ still closes it, independently of the row's own tap target", async () => {
    const user = userEvent.setup();
    const peers: UpdatePeerLeg[] = [
      { name: "workshop", state: "unreachable", reason: "no change for 20 minutes" },
    ];
    await renderBand(info({ run: run("done", { peers }) }));
    await user.click(screen.getByRole("button", { name: "Hide this notice" }));
    expect(dismissUpdate).toHaveBeenCalledWith("1.5.0", "crew");
    expect(screen.queryByText("the updates page")).not.toBeInTheDocument();
  });

  // 1.21.1: the case above only proved the POST went out. The row itself never went away, because
  // `ribbonView` never read the crew close. Seen on the release lane on 2026-10-13.
  it("the ✕ puts the row down on the tap, and it stays down on the next read", async () => {
    const user = userEvent.setup();
    const peers: UpdatePeerLeg[] = [{ name: "workshop", state: "unreachable", reason: "workshop was not reached" }];
    const failed = info({ releaseAvailable: false, run: run("done", { peers, settledAt: Date.now() - 60_000 }) });
    const { container } = await renderBand(failed);
    await user.click(screen.getByRole("button", { name: "Hide this notice" }));
    await settleBand();
    expect(band(container)).toBeNull();
  });

  it("another screen reading the recorded close draws no row", async () => {
    const peers: UpdatePeerLeg[] = [{ name: "workshop", state: "unreachable", reason: "workshop was not reached" }];
    const { container } = await renderBand(
      info({ releaseAvailable: false, dismissedCrewVersion: "1.5.0", run: run("done", { peers }) }),
    );
    expect(band(container)).toBeNull();
  });
});

describe("a reload prompt does not look like an offer (M20/05)", () => {
  /** The band's leading icon, by the `data-icon` key `Icon` stamps on every one of its svgs. */
  function icon(container: HTMLElement): string | null {
    const svg = band(container)?.querySelector("svg");
    return svg === null || svg === undefined ? null : svg.getAttribute("data-icon");
  }

  it("an OFFER keeps the up-arrow: there is a new version, and a tap starts something", async () => {
    const { container } = await renderBand(info());
    expect(icon(container)).toBe("update-available");
  });
});

describe("the app bundle is the mark's, not the band's (2026-11-06)", () => {
  // The header mark turns in the update colour for both states, and the dashboard's update line says
  // which one it is (`components/update-banner.test.tsx`). The band posts nothing for either.
  it("a stale bundle with a hold posts no row, and no reload offer anywhere in the band", async () => {
    holdReload("an-open-composer-draft");
    confirmStaleBundle();
    const { container } = await renderBand(info({ releaseAvailable: false }));
    expect(band(container)).toBeNull();
    expect(screen.queryByText("New version, tap to update")).not.toBeInTheDocument();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("a download in progress posts no row either: no 'Downloading', no close", async () => {
    pwaStage.current = "installing";
    holdReload("an-open-composer-draft");
    confirmStaleBundle();
    const { container } = await renderBand(info({ releaseAvailable: false }));
    expect(band(container)).toBeNull();
    expect(screen.queryByText("Downloading the new version…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide this notice" })).toBeNull();
  });

  it("the offer a stale bundle outranks stays down: the band and the mark never talk about two updates", async () => {
    holdReload("an-open-composer-draft");
    confirmStaleBundle();
    const { container } = await renderBand(info());
    expect(band(container)).toBeNull();
    expect(screen.queryByText("Collie 1.5.0 available.")).not.toBeInTheDocument();
  });

  it("the offer comes back the moment the bundle is current again", async () => {
    holdReload("an-open-composer-draft");
    confirmStaleBundle();
    const { container } = await renderBand(info());
    expect(band(container)).toBeNull();
    await act(async () => {
      observeServerBuild("test");
    });
    expect(band(container)).not.toBeNull();
    expect(screen.getByText("Collie 1.5.0 available.")).toBeInTheDocument();
  });
});

describe("while the app is being applied, the band says nothing about updates (2026-11-06)", () => {
  // The automatic lane: a worker controls the page and downloads the new build, and the
  // self-updater's flag stays down. The reading would post the offer or the failed peer; the
  // component posts nothing, because the mark and the dashboard line own the update then.
  beforeEach(() => {
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller: {} } });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("posts no offer while the automatic lane downloads", async () => {
    pwaStage.current = "installing";
    const { container } = await renderBand(info());
    expect(band(container)).toBeNull();
    expect(screen.queryByText("Collie 1.5.0 available.")).not.toBeInTheDocument();
  });

  it("posts no failed peer either", async () => {
    pwaStage.current = "installing";
    const peers: UpdatePeerLeg[] = [
      { name: "workshop", state: "rolled-back", reason: "health gate timed out" },
    ];
    const { container } = await renderBand(info({ run: run("done", { peers }) }));
    expect(band(container)).toBeNull();
    expect(screen.queryByText(/Could not update workshop/)).not.toBeInTheDocument();
  });

  it("still posts the offer with a worker in control and nothing downloading", async () => {
    const { container } = await renderBand(info());
    expect(band(container)).not.toBeNull();
  });

  it("brings the offer back when the download is over", async () => {
    pwaStage.current = "installing";
    const { container } = await renderBand(info());
    expect(band(container)).toBeNull();
    await act(async () => {
      pwaStage.set("idle");
    });
    expect(band(container)).not.toBeNull();
    expect(screen.getByText("Collie 1.5.0 available.")).toBeInTheDocument();
  });
});

describe("auto-reload unless held", () => {
  it("with nothing held a page in the background reloads itself and the band never asks for a tap", async () => {
    // A VISIBLE page waits for the person (2026-11-29, lib/self-update-visible.test.ts); this one is hidden.
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const reload = vi.fn();
    __setReloadImpl(reload);
    confirmStaleBundle();
    const { container } = await renderBand(info({ releaseAvailable: false, run: run("done") }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(band(container)).toBeNull(); // the band did not turn an auto-reload into a tap
    hidden.mockRestore();
  });

  it("a visible page does not reload on its own and keeps the New version line for the tap", async () => {
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const reload = vi.fn();
    __setReloadImpl(reload);
    confirmStaleBundle();
    await renderBand(info({ releaseAvailable: false, run: run("done") }));
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    visible.mockRestore();
  });

  it("with a hold active the self-updater waits, and the band still asks for nothing (the mark does)", async () => {
    const reload = vi.fn();
    __setReloadImpl(reload);
    holdReload("an-open-composer-draft");
    confirmStaleBundle();
    const { container } = await renderBand(info({ releaseAvailable: false, run: run("done") }));
    expect(reload).not.toHaveBeenCalled();
    expect(selfUpdateBannerVisible()).toBe(true);
    expect(band(container)).toBeNull();
  });
});

describe("dismissal is per version, and it belongs to the machine", () => {
  it("dismissing closes the band on the tap and tells the bridge which version", async () => {
    const user = userEvent.setup();
    const { container } = await renderBand(info());
    await user.click(screen.getByRole("button", { name: "Dismiss this version" }));
    // Optimistic: the band is told to close on the tap, not on the next poll. It then spends the
    // one collapse duration sliding the strip away, which is the band's job and not this feature's.
    expect(collapse(container)).toHaveAttribute("data-state", "closed");
    expect(dismissUpdate).toHaveBeenCalledWith("1.5.0", "offer");
    await settleBand();
    expect(band(container)).toBeNull();
  });

  it("stays down on the NEXT SCREEN, because the snapshot carries the dismissal", async () => {
    // The second render is another browser (or this one after a poll): no local state, and the band
    // is still gone. This is the whole of M17/08 — the decision is the machine's, not the browser's.
    const { container } = await renderBand(info({ dismissedVersion: "1.5.0" }));
    expect(band(container)).toBeNull();
  });

  it("a newer release brings it back", async () => {
    const { container } = await renderBand(info({ latest: "1.6.0", dismissedVersion: "1.5.0" }));
    expect(band(container)).not.toBeNull();
    expect(screen.getByText("Collie 1.6.0 available.")).toBeInTheDocument();
  });

  it("a failed dismiss is a courtesy lost, not an error on screen", async () => {
    vi.mocked(dismissUpdate).mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    const { container } = await renderBand(info());
    await user.click(screen.getByRole("button", { name: "Dismiss this version" }));
    await settleBand();
    expect(band(container)).toBeNull();
  });
});

describe("a packaged host on the band", () => {
  const packaged = (over: Partial<UpdateInfo> = {}) =>
    info({ installKind: "packaged", packageCommand: "sudo pacman -Syu", ...over });

  it("names the package manager and never offers a tap-to-update", async () => {
    await renderBand(packaged());
    expect(screen.getByText("Collie 1.5.0 available via pacman.")).toBeInTheDocument();
    expect(screen.queryByText(/Tap to update/)).toBeNull();
  });

  it("still taps through to the updates page, where the command is", async () => {
    const user = userEvent.setup();
    await renderBand(packaged());
    await user.click(screen.getByRole("button", { name: "Collie 1.5.0 available via pacman." }));
    expect(await screen.findByText("the updates page")).toBeInTheDocument();
  });

  it("can be dismissed, like the offer it replaces", async () => {
    const user = userEvent.setup();
    const { container } = await renderBand(packaged());
    await user.click(screen.getByRole("button", { name: "Dismiss this version" }));
    await settleBand();
    expect(band(container)).toBeNull();
    expect(dismissUpdate).toHaveBeenCalledWith("1.5.0", "offer");
  });
});

describe("one height in every state, and the band's own", () => {
  it("wears the shared strip floor and adds no height or padding of its own", async () => {
    const peers: UpdatePeerLeg[] = [{ name: "workshop", state: "restarting" }];
    const cases: (UpdateInfo | undefined)[] = [
      info(), // (a)
      info({ run: run("preflight") }), // (b)
      info({ run: run("staging") }),
      info({ run: run("restarting") }),
      info({ run: run("done", { peers }) }), // (d)
      info({
        run: run("done", {
          peers: [{ name: "workshop", state: "rolled-back", reason: "health gate timed out" }],
        }),
      }),
    ];

    const classes: string[] = [];
    for (const update of cases) {
      const { container, unmount } = await renderBand(update);
      const row = band(container);
      expect(row).not.toBeNull();
      classes.push(row?.className ?? "");
      unmount();
    }

    // (s) too, which needs the store rather than a fixture.
    noteUpdateStarted();
    const started = await renderBand(info());
    classes.push(band(started.container)?.className ?? "");
    started.unmount();
    clearUpdateStarted();

    // A band that grew and shrank as a run progressed would reflow the route under the operator's
    // thumb mid-update. The floor is `ui/notice.tsx`'s now, shared with every other strip, which is
    // also what makes the band's arbitration height-invariant: a swap repaints the row, never
    // resizes it. Only the tone tokens may differ between these strings.
    for (const className of classes) {
      const tokens = className.split(/\s+/);
      expect(tokens).toContain("min-h-[33px]");
      // Nothing may add a second height or a vertical padding on top of the floor and its own py-1.
      const vertical = tokens.filter((token) =>
        /^(?:h-|min-h-|max-h-|py-|pt-|pb-)/.test(token),
      );
      expect(vertical).toEqual(["min-h-[33px]", "py-1"]);
    }
    // And the states really do differ only by tone, not by shape. Only the status tint token is
    // allowed to vary; every case here carries a row-wide tap, so `relative` (which the root wears
    // only to give the whole-surface overlay button something to position itself against) is on
    // all of them alike and never a source of divergence.
    const recipes = new Set(classes.map((c) => c.replaceAll(/\S*status-\S+/g, "").trim()));
    expect(recipes.size).toBe(1);
  });
});

describe("the band owns the row; this feature owns the words", () => {
  it("reserves no safe-area inset — the band sits under the header, which owns it", async () => {
    // THE REPORTED BUG, pinned at its source. This row set `env(safe-area-inset-top)` for itself,
    // as did the connection bar and as did the header, each written when it was the first thing on
    // the screen. Any two of them at once therefore paid for the notch twice, and ribbon + header
    // is the everyday case. The band paints under the header since 2026-10-07, so the header is the
    // one owner (`routes/root.test.tsx` counts it over the whole layout) and the band holds none.
    const { container } = await renderBand(info());
    expect(band(container)).not.toBeNull();
    expect(band(container)?.className).not.toMatch(/safe-area/);
    expect(container.querySelectorAll("[class*='safe-area-inset-top']")).toHaveLength(0);
  });

  it("takes no position out of the layout flow, anywhere in the band", async () => {
    // `absolute` is no longer banned outright: `ui/notice.tsx`'s whole-surface overlay button uses
    // it to become a hit target the size of the row without adding to the row's own box, and it is
    // scoped entirely inside a `relative` ancestor that never leaves this row — see the assertion
    // below. What stays banned is anything that could escape the row: `fixed`/`sticky` position
    // against the viewport or a scrolling ancestor, and any `z-` utility, which would let a piece of
    // this feature climb above or below a neighbouring strip instead of leaving that to the host.
    // The scan covers THIS feature's pixels, the Notice and everything in it. The host's own
    // placement (a `z-30` anchor and an `absolute` band since the band became an overlay on
    // 2026-10-07) is the host's, and `ui/strip-host.test.tsx` pins it.
    const { container } = await renderBand(info());
    const own = [...container.querySelectorAll('[data-slot="notice"], [data-slot="notice"] *')];
    expect(own.length).toBeGreaterThan(0);
    for (const element of own) {
      // `getAttribute`, not `.className`: an SVG's is an SVGAnimatedString and stringifies to
      // "[object SVGAnimatedString]", which passes every assertion below by saying nothing.
      const tokens = (element.getAttribute("class") ?? "").split(/\s+/);
      expect(tokens).not.toContain("fixed");
      expect(tokens).not.toContain("sticky");
      expect(tokens.some((token) => token.startsWith("z-"))).toBe(false);
      if (tokens.includes("absolute")) {
        expect(element.parentElement?.getAttribute("class")).toMatch(/(?:^|\s)relative(?:\s|$)/);
      }
    }
  });

  it("draws nothing where the component itself sits", async () => {
    // `StripSlot` renders null: the feature stays next to the state machine that decides its
    // condition, and the pixels appear in the one band that arbitrates them. Without a host it is
    // silent rather than fatal — a route that forgot the band should be missing a banner, not blank.
    const router = createMemoryRouter(
      [{ id: ROOT_ROUTE_ID, path: "/", loader: () => homeData(info()), element: <UpdateRibbon /> }],
      { initialEntries: ["/"] },
    );
    const { container } = render(<RouterProvider router={router} />);
    await act(async () => {});
    expect(container.textContent).toBe("");
  });
});
