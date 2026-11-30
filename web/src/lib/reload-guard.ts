import { useEffect } from "react";

// A registry of reasons the page must NOT be auto-reloaded right now — unsent composer text, an
// in-flight upload, an open action sheet. The no-service-worker self-updater (lib/self-update.ts)
// checks isReloadHeld() before it reloads onto a fresh build and, when the last hold clears, reloads
// then instead (if still stale). Module-scoped like lib/busy so any component participates without
// prop-drilling. A Set of keys (not a counter) so a double-hold / double-release on the same key is
// idempotent, and distinct holders (composer, upload, a sheet) coexist without stepping on each other.

const holds = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

/** Register a reason the page must not auto-reload. Idempotent per key. */
export function holdReload(key: string): void {
  if (holds.has(key)) return;
  holds.add(key);
  emit();
}

/** Clear a previously-registered hold. Idempotent (unknown/duplicate keys are no-ops). */
export function releaseReload(key: string): void {
  if (!holds.delete(key)) return;
  emit();
}

/** True while one named hold is active. The service worker's periodic check asks this of
 *  {@link UPDATE_MODE_HOLD} alone, see `lib/pwa.ts`. */
export function isReloadHeldBy(key: string): boolean {
  return holds.has(key);
}

/**
 * The hold update mode takes while machines still move (`hooks/use-update-screen.ts`, ADR 0064).
 *
 * Named here, beside the registry, because two files read it: the hook that takes it, and `lib/pwa.ts`,
 * which pauses its 60 s worker check while it is held. The phone's own reload is the LAST step of an
 * update, once, and a check that found the new worker early would start it in the middle.
 */
export const UPDATE_MODE_HOLD = "collie-update-mode";

/** True while any hold is active — the self-updater defers its auto-reload. */
export function isReloadHeld(): boolean {
  return holds.size > 0;
}

export function subscribeReloadHeld(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Hold the reload for the lifetime of `active` under `key`. The convenience hook components use: a
 * composer holds while it has unsent text, an upload holds while in flight, an action sheet holds
 * while open. The hold releases on `active` going false OR on unmount, so a hold can never leak.
 */
export function useHoldReload(key: string, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    holdReload(key);
    return () => releaseReload(key);
  }, [key, active]);
}

// THE VISIBLE PAGE IS NEVER RELOADED BY A NEWER BUILD ON ITS OWN (owner's decision, 2026-11-29).
//
// A phone that wakes into a stale bundle used to reload while the person navigated ("at some point
// there's a hard refresh"). While the page is visible, the self-updater and the controller swap now
// wait: the "New version, tap to update" banner shows, and the reload runs when the page becomes
// hidden or when the person asks. A hold is a reason NOT to reload at all; this is a reason not to
// reload NOW, so it is a separate fact and it never blocks a hidden page.
//
// Two things count as the person asking, and both call {@link requestVisibleReload}: a tap on the
// banner or the footer button (`checkForUpdate()`), and a Collie update run that THIS page watched
// reach `done` (`noteUpdateRun`). The request is good for {@link VISIBLE_RELOAD_REQUEST_MS}, long
// enough for a slow precache download behind the tap, short enough that a run which changed nothing
// does not license a reload for the next deploy.
//
// THE REQUEST IS FOR ONE BUILD. A tap for build A must not license the reload of build B that lands
// five minutes later: that is the reload under the person's thumb this rule exists to stop. So the
// request carries the build id it was made for (`getNewerBuild()` at the time of the ask), and only
// that build passes. When the ask came before any newer build was known (an update run that finishes
// before the page's next poll), the request is unpinned and pins to the FIRST newer build the page
// then asks about. A caller that cannot name a build (no `X-Collie-Build` header on this bridge) on
// either side cannot tell builds apart, and is treated as the same build.
//
// The window is measured with `performance.now()`: it lives in memory only (a reload ends it), and the
// monotonic clock is immune to the wall clock moving (a phone that woke on a new time zone, a fixed
// clock in a test) in either direction.

/** How long a request to reload the visible page stays valid. */
export const VISIBLE_RELOAD_REQUEST_MS = 10 * 60_000;

/** A confirmed newer build that has waited on a visible page this long updates at the next safe moment. */
export const VISIBLE_STALE_CEILING_MS = 24 * 60 * 60_000;

/** "Safe" for the ceiling: no pointer, key or touch input in this long. */
export const VISIBLE_IDLE_MS = 60_000;

interface VisibleRequest {
  at: number;
  /** The build the ask was made for; undefined until one is known (see above). */
  build: string | undefined;
}

let visibleRequest: VisibleRequest | null = null;

/** The person asked for `build` (a tap, or an update run they watched): a visible page may reload for it. */
export function requestVisibleReload(build?: string): void {
  visibleRequest = { at: performance.now(), build };
}

/** True when a request is still valid, and was made for `build`. */
export function isVisibleReloadRequested(build?: string): boolean {
  if (visibleRequest === null) return false;
  if (performance.now() - visibleRequest.at >= VISIBLE_RELOAD_REQUEST_MS) return false;
  if (visibleRequest.build === undefined) {
    // The ask came first: it belongs to the first build the page then names, and to no later one.
    visibleRequest.build = build;
    return true;
  }
  return build === undefined || visibleRequest.build === build;
}

// THE CEILING. A page can stay visible for days (a tablet on a dock, a pinned desktop tab), and the rule
// above would keep it on an old bundle for all of them. The clock starts the first time a visible page
// waited for a build, and past 24 hours the wait ends at the next safe moment: no hold, and no input for
// a minute, so it never reloads under a thumb or a keystroke. `performance.now()` may stand still while
// the device sleeps, which only makes the wait longer.

const waitingSince = new Map<string, number>();
let lastInputAt: number | null = null;
const INPUT_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;

function noteInput(): void {
  lastInputAt = performance.now();
}

function watchInput(): void {
  if (lastInputAt !== null) return;
  lastInputAt = performance.now();
  for (const type of INPUT_EVENTS) document.addEventListener(type, noteInput, { capture: true, passive: true });
}

/** True once `build` has waited past the ceiling AND it is a safe moment (no hold, no input for a minute). */
function ceilingReached(build: string | undefined): boolean {
  const since = waitingSince.get(build ?? "");
  if (since === undefined || lastInputAt === null) return false;
  const now = performance.now();
  return now - since > VISIBLE_STALE_CEILING_MS && now - lastInputAt >= VISIBLE_IDLE_MS && !isReloadHeld();
}

/**
 * How long until {@link reloadWaitsForHidden} could say "go" for `build`, for a timer that re-asks:
 * the rest of the ceiling, or of the quiet minute, and never under a second.
 */
export function msUntilVisibleCeiling(build?: string): number {
  const now = performance.now();
  const since = waitingSince.get(build ?? "") ?? now;
  const quiet = lastInputAt === null ? VISIBLE_IDLE_MS : VISIBLE_IDLE_MS - (now - lastInputAt);
  return Math.max(1_000, VISIBLE_STALE_CEILING_MS + 1 - (now - since), quiet);
}

/**
 * True when an automatic reload for `build` must wait: the page is on screen, nobody asked for THIS
 * build, and it has not waited past the ceiling at a safe moment. The first call that says "wait" for
 * a build starts that build's ceiling clock.
 */
export function reloadWaitsForHidden(build?: string): boolean {
  if (document.visibilityState !== "visible") return false;
  if (isVisibleReloadRequested(build)) return false;
  watchInput();
  const key = build ?? "";
  if (!waitingSince.has(key)) waitingSince.set(key, performance.now());
  return !ceilingReached(build);
}

/** Test helper — clear every hold, the visible-reload request and the ceiling clocks between cases. */
export function __resetReloadGuard(): void {
  holds.clear();
  visibleRequest = null;
  waitingSince.clear();
  if (lastInputAt === null) return;
  lastInputAt = null;
  for (const type of INPUT_EVENTS) document.removeEventListener(type, noteInput, { capture: true });
}
