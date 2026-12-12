import { useSyncExternalStore } from "react";

// Whether this device names a one-pane tab's pane after the tab, ahead of a Collie rename and of a
// name set in the harness (lib/pane-name.ts `givenName`). Per device, localStorage only, never on
// the wire: a push is named by the bridge and keeps the shipped order.
//
// DEFAULT OFF, so a device that never opens the switch keeps the shipped order.

const STORAGE_KEY = "collie:tab-name-first:v1";
const DEFAULT_ENABLED = false;
const STORED_ON = "1";

let enabled = load();
const listeners = new Set<() => void>();

function load(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === STORED_ON;
  } catch {
    return DEFAULT_ENABLED;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function tabNameFirst(): boolean {
  return enabled;
}

export function setTabNameFirst(on: boolean): void {
  enabled = on;
  try {
    if (on) localStorage.setItem(STORAGE_KEY, STORED_ON);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // No storage: the in-memory value still applies for this session.
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTabNameFirst(): boolean {
  return useSyncExternalStore(subscribe, tabNameFirst, () => DEFAULT_ENABLED);
}

/** Another tab of this browser flipped the switch or wiped storage: follow it without a reload. */
function followOtherTabs(event: StorageEvent): void {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  const next = load();
  if (next === enabled) return;
  enabled = next;
  emit();
}

if (globalThis.window !== undefined) {
  globalThis.window.addEventListener("storage", followOtherTabs);
}

/** Test seam: back to a device that never touched the switch. */
export function __resetTabNameFirst(): void {
  setTabNameFirst(DEFAULT_ENABLED);
}

/** Test seam: read storage again, as a reload would. */
export function __reloadTabNameFirst(): void {
  enabled = load();
  emit();
}
