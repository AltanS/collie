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

/** How long a request to reload the visible page stays valid. */
export const VISIBLE_RELOAD_REQUEST_MS = 10 * 60_000;

let visibleReloadAt: number | null = null;

/** The person asked for the new build (a tap, or an update run they watched): a visible page may reload. */
export function requestVisibleReload(): void {
  visibleReloadAt = Date.now();
}

/** True when a request is still valid. */
export function isVisibleReloadRequested(): boolean {
  return visibleReloadAt !== null && Date.now() - visibleReloadAt < VISIBLE_RELOAD_REQUEST_MS;
}

/** True when an automatic reload must wait: the page is on screen and nobody asked for the new build. */
export function reloadWaitsForHidden(): boolean {
  return document.visibilityState === "visible" && !isVisibleReloadRequested();
}

/** Test helper — clear every hold and the visible-reload request between cases. */
export function __resetReloadGuard(): void {
  holds.clear();
  visibleReloadAt = null;
}
