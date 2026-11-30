import { basePath, mounted } from "./base-path";
import { BUILD, isStaleBuild } from "./build";
import { setChunkReloader } from "./chunk-reload";
import {
  UPDATE_MODE_HOLD,
  isReloadHeld,
  isReloadHeldBy,
  reloadWaitsForHidden,
  requestVisibleReload,
  subscribeReloadHeld,
} from "./reload-guard";
import { getNewerBuild } from "./newer-build";
import { getServerBuild, subscribeServerBuild } from "./server-build";
import { isSttCacheName } from "./stt-cache";

// Service-worker registration + update wiring, in one place. The worker is registered by hand
// rather than through `virtual:pwa-register`: that module registers `${import.meta.env.BASE_URL}sw.js`,
// and the base is a build-time constant while the mount is not (ADR 0052, one build serves any
// mount): under `/collie/` it would register the root's worker. The mount is known only at runtime,
// from the document the bridge served (lib/base-path.ts), and the worker is registered at
// `<mount>sw.js` with the mount as its scope.
//
// The bridge serves a freshly-rebuilt bundle the instant it's built, but a browser only adopts it
// when the service worker runs an update check. We don't trust vite-plugin-pwa's own auto-reload
// (its `activated` handler wasn't firing — the manual button hung on "updating…"); instead we watch
// the worker lifecycle ourselves and reload the page the moment a new worker activates. Two entry
// points share that watcher:
//   1. a periodic update check, so a tab left open discovers and auto-applies a new build on its own;
//   2. checkForUpdate(), so the footer's "tap to update" can force the check on demand.

// How often an open tab re-checks for a newer service worker. Frequent enough to feel automatic,
// cheap enough to ignore (a conditional GET of sw.js that 304s when nothing changed).
const UPDATE_CHECK_MS = 60_000;

// Hard cap so the manual button can never get stuck on "updating…": if no worker has activated by
// now, reload anyway (served by whatever SW is active). The activated-watcher below almost always
// fires first (install+activate is usually 1–2s); this is pure insurance.
//
// IT IS GATED ON "NOTHING IS INSTALLING" (2026-09-12, see {@link workerOnItsWayIn}). A download is
// not a wedge, and eight seconds is not a download's budget.
const STUCK_GUARD_MS = 8_000;

let registration: ServiceWorkerRegistration | undefined;

/**
 * THE RULE, AFTER 2026-09-12: THIS PAGE RELOADS ONLY ON `controllerchange`.
 *
 * The incident, release lane, 1.8.0 to 1.8.1, on a real phone. The band said "updated, tap to
 * reload". The tap reloaded the page while the new worker was still INSTALLING — an 869 kB chunk
 * down a slow link with the tab backgrounded, 125 seconds of it — so the navigation was answered by
 * the worker still in control, which is the OLD one, out of the OLD precache. The page that came
 * back was build 1.8.0's `index.html`, and it asked for 1.8.0's entry chunk. That chunk was gone
 * from disk (the deploy had swapped `web/dist`) and, moments later, gone from the cache as well (the
 * new worker activated and workbox swept the superseded precache). Nothing answered, React never
 * booted, and the pre-React splash in `web/index.html` galloped forever. A second manual reload
 * fixed it, which is the operator having to repair the app by hand.
 *
 * Every one of those pieces is normal. The one thing that was not is the reload's TIMING: a reload
 * issued while a new worker is on its way in lands on a shell that is about to be deleted. So the
 * page now waits for the controller swap, and the three exits that used to race it are each gated:
 *
 *   1. a tap that finds a worker installing or waiting FOLLOWS it and reloads on nothing;
 *   2. the stuck guard below fires only while no worker is on its way in — a download is not a
 *      wedge, and {@link forceReload} would delete the cache that download is filling;
 *   3. a worker reaching `activated` no longer reloads either. `activated` is BEFORE the swap, and
 *      the sweep of the old precache runs in that very handler.
 *
 * What survives untouched is the whole 2026-09-09 apparatus below — the two lanes, the guard's note,
 * the unregister path. Those answer "nothing is coming"; this answers "something is coming, wait".
 */

/** The worker on its way in, or null. Installing and waiting are one fact to every caller here. */
function workerOnItsWayIn(reg: ServiceWorkerRegistration | undefined): ServiceWorker | null {
  return reg?.installing ?? reg?.waiting ?? null;
}

/**
 * Which of the two reload lanes a caller is in (M20/05).
 *
 * `auto` is every trigger this module arms for itself: the periodic check, a worker that activates on
 * its own, a controller swap. `manual` is one thing only, {@link checkForUpdate} — the band's tap and
 * the footer's, which are the operator asking.
 */
type ReloadLane = "auto" | "manual";

/**
 * ONE LATCH PER LANE, never one shared.
 *
 * A lane is in this set once it has fired. A single latch is right for the automatic lane, where
 * several triggers race to say the same thing
 * and only one reload should follow. It is wrong across the lanes. On 2026-09-07 the stuck guard had
 * already spent the one latch, and every tap the operator then made was swallowed in silence — the
 * band was not dead, it was latched. A tap must never inherit an automatic attempt's spent latch.
 */
const spent = new Set<ReloadLane>();

/**
 * A reload has been asked for and this page is on its way out.
 *
 * The guard over both lanes, and the reason the split is a split rather than a bypass: forcing a tap
 * through while an automatic reload is already navigating is a double navigation. `location.reload()`
 * does not return, so anything after this flag is set is running in a page that is already leaving.
 */
let navigating = false;

/**
 * Whether this page has asked for its reload and is on its way out. A notification's in-app open
 * reads it (`lib/nav-entry.ts`): a move now would be lost with the page, so the target waits for the
 * fresh one.
 */
export function isReloadInFlight(): boolean {
  return navigating;
}

/**
 * How long a page waits for its own reload before it decides the reload is not coming.
 *
 * `location.reload()` normally does not return, and this timer never fires. When it does — a
 * standalone iOS window that refused the navigation, a cancelled unload — the page is still here
 * with its latch spent, which is 2026-09-07's swallowed tap wearing new clothes.
 */
const RELOAD_GAVE_UP_MS = 3_000;

/**
 * Say the page is leaving, and take it back if it turns out not to have left.
 *
 * Only the MANUAL lane is given back. An automatic lane that re-arms itself is a reload loop, and a
 * loop is worse than a stale bundle; the operator's tap is the way out of both.
 */
function leaving(): void {
  navigating = true;
  setTimeout(() => {
    navigating = false;
    spent.delete("manual");
  }, RELOAD_GAVE_UP_MS);
}

/**
 * THE STUCK GUARD'S RELOAD, REMEMBERED ACROSS IT.
 *
 * 2026-09-09, release lane, 1.6.0 → 1.7.0, iPhone PWA: the operator tapped "new build — tap to
 * update" over and over. Each tap showed "updating…", the page reloaded, and the same stale chip
 * came back. It took about three minutes to land on the new bundle. The bridge was consistent the
 * whole time — `X-Collie-Build` equalled the id baked into the bundle it was serving.
 *
 * What the tap did was the stuck guard's reload (below, {@link STUCK_GUARD_MS}): nothing had
 * activated in time, so the page reloaded from the ACTIVE worker, which re-served the same old
 * precache. That reload is right as insurance and wrong as an answer — it lands on the very bundle
 * the operator is trying to leave, and the next tap starts the identical cycle. Only
 * {@link forceReload}, which drops the precache before it reloads, gets out of it.
 *
 * So the guard leaves a note, and the note survives the reload it is about to cause
 * (`sessionStorage`, this tab only — a note in `localStorage` would follow the operator into a
 * second tab that never had the problem). {@link checkForUpdate} reads it once, and if the page
 * is STILL provably stale on the way in, the operator's next tap takes the unregister path instead
 * of the same cycle. Provably: the id the bridge is serving, observed off the response header
 * (`server-build.ts`), differs from the id baked into this bundle (`build.ts`) — the same fact the
 * chip itself is drawn from, so the branch cannot fire on a page that has nothing to update to. That
 * header is also how the page knows the bridge is still there ({@link bridgeAnswering}).
 */
const GUARD_RELOAD_KEY = "collie:pwa:guardReload:v1";

function rememberGuardReload(): void {
  try {
    sessionStorage.setItem(GUARD_RELOAD_KEY, "1");
  } catch {
    // No storage (private mode, a locked-down embed) just means the branch never arms. It is an
    // improvement on the guard, not a dependency of it.
  }
}

/** Read the note and spend it. Spent either way, so a page that healed is not left holding one. */
function takeGuardReload(): boolean {
  try {
    const noted = sessionStorage.getItem(GUARD_RELOAD_KEY) !== null;
    sessionStorage.removeItem(GUARD_RELOAD_KEY);
    return noted;
  } catch {
    return false;
  }
}

/**
 * Is the bridge answering right now?
 *
 * The one question that has to be asked before dropping a precache: unregistering while offline
 * strands the PWA on an error page with nothing cached. The ordinary paths get that answer from
 * `reg.update()` — it resolving means the network is up — but the path this serves cannot wait for
 * it: a wedged update job is what it is escaping, and a second `update()` queued behind a stuck one
 * does not settle until that one does.
 *
 * So the answer comes from the poll that is already running. `server-build.ts` notifies on EVERY
 * observation of the `X-Collie-Build` header, repeats included, and that header only exists on a
 * response the bridge actually sent — so a recent one is proof of a working network, on the app's own
 * mechanism, with no extra request. A fetch was tried first and thrown away: a page in this state is
 * one whose service worker is holding connections open on a stalled precache download, and the
 * browser's six-per-host limit starved the probe until it timed out. Measured on 2026-09-09.
 */
const BRIDGE_FRESH_MS = 20_000;
let lastServerBuildAt = 0;
subscribeServerBuild(() => {
  lastServerBuildAt = Date.now();
});

function bridgeAnswering(): boolean {
  return lastServerBuildAt > 0 && Date.now() - lastServerBuildAt < BRIDGE_FRESH_MS;
}

// Was a service worker already controlling this page when we loaded? On a first-ever visit it
// isn't: `immediate` registration + the SW's clientsClaim then fire ONE `controllerchange` that is
// *initial* control, not an update — reloading on it is the spurious first-load flash. We ignore
// that first event (and mark ourselves controlled from then on), so only a *subsequent*
// controllerchange — a new SW replacing the old one — reloads. On a return visit a controller
// already exists, so every change reloads.
let hadController = "serviceWorker" in navigator && Boolean(navigator.serviceWorker.controller);

function reloadOnce(lane: ReloadLane) {
  if (lane === "manual" && navigating) return;
  if (spent.has(lane)) return;
  spent.add(lane);
  leaving();
  window.location.reload();
}

// A lazy chunk the new build no longer has reloads the page through the automatic lane, so it shares
// that lane's latch and the `navigating` flag (lib/chunk-reload.ts holds the held-draft and loop checks).
setChunkReloader(() => reloadOnce("auto"));

// Last-resort reload that BYPASSES a wedged service worker: unregister every registration first, so
// the ensuing navigation fetches straight from the bridge instead of being answered from the stale
// precache (a plain reload stays controlled by the active worker and would re-serve the SAME old
// bundle — the "keeps saying new build, won't update" trap). The SW re-registers clean on the fresh
// load. Used ONLY when the normal worker-swap didn't confirm a newly-activated worker — never on the
// happy path, where the new precache is already in place and reloadOnce() is correct and lighter.
async function forceReload(lane: ReloadLane): Promise<void> {
  if (lane === "manual" && navigating) return;
  if (spent.has(lane)) return;
  spent.add(lane); // set before awaiting so a racing reloadOnce() can't double-fire
  // THE CACHES GO FIRST, AND NOTHING HERE WAITS ON THE WORKER (2026-09-09).
  //
  // `unregister()` is a job on the same per-scope queue as an update, so awaiting it hangs whenever
  // that queue is stuck — which is precisely the state this function exists for. Measured that day:
  // the tap reached here, the unregister never settled, and the stuck guard reloaded the page onto
  // the stale precache a second time.
  //
  // Deleting the caches needs no job and cannot be queued behind one. With its precache gone,
  // workbox's precache handler falls through to the network (`fallbackToNetwork`), so the navigation
  // below reaches the bridge whether the unregister ever lands or not. Every cache, not the precache
  // by name: the name is workbox's to change, and the others are the font cache
  // (`src/sw.ts` FONT_CACHE), which re-fills on first use, and the speech cache.
  //
  // THE SPEECH CACHE IS SPARED (ADR 0096 Decision 10). It holds a 17 MB model the person chose to copy
  // to the phone, and a stale model cannot cause a stale app: it is not part of the shell, and the
  // service worker's own sweep drops it when a build stops accepting its hash. Deleting it here would
  // make a stuck update cost a second 17 MB download. (A pairing wipe still takes it: lib/wipe.ts.)
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => !isSttCacheName(key)).map((key) => caches.delete(key)));
  } catch {
    /* no CacheStorage, or it refused — the unregister below and the reload still stand */
  }
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    // Started, deliberately not awaited: see above. It is the tidy-up, not the escape.
    void Promise.all(regs.map((r) => r.unregister()));
  } catch {
    /* ignore — reload regardless */
  }
  // Armed HERE and not beside the latch, because this lane has a real gap between the two: the
  // unregister above takes as long as it takes. `navigating` means the page is leaving, and it is
  // not leaving while an unregister is still in flight.
  leaving();
  window.location.reload();
}

function onControllerChange() {
  // A REAL SWAP ONLY, never the first-visit initial claim. Stamped BEFORE the reload, which does not
  // return. The update screen reads it as "this device's own leg is done": the page is now running
  // the bundle the worker installed. Stamping the initial claim as well would tell the screen a
  // download had finished on a device that has not started one.
  if (!hadController) {
    hadController = true;
    return;
  }
  controllerChangedAt = Date.now();
  for (const listener of controllerListeners) listener();
  reloadWhenReleased();
}

/**
 * THE SWAP'S RELOAD WAITS FOR THE RELOAD HOLD (ADR 0064).
 *
 * The swap used to reload at once, whatever the page was holding. Two holders cannot afford that:
 * update mode, which saves the phone's own reload for the LAST step of an update and must not lose
 * its screen while other machines still move, and a composer with unsent text, which the reload
 * would eat. The page keeps running the bundle it booted; the new worker is already in control, and
 * the reload fires the moment the last hold clears. The swap is stamped above either way, so the
 * update screen still knows this device's download is over.
 *
 * `sw.ts` keeps `skipWaiting()` on install, so a worker another tab found can still take control of
 * this one mid-hold. That is the case this deferral is for; this page itself stops LOOKING for a new
 * worker while update mode holds (the periodic check below).
 */
let swapWaiting = false;

/**
 * THE SWAP'S RELOAD ALSO WAITS FOR THE PAGE TO BE HIDDEN (2026-11-29).
 *
 * A worker found by the 60 s check installs, skips waiting and takes control with nobody asking, and
 * on a dev lane that is most wakes. Reloading on that `controllerchange` while the person is looking
 * at the page was the "hard refresh" in the report. So a swap on a VISIBLE page waits, exactly as it
 * waits for a hold: the page keeps running the bundle it booted under the new worker, the self-updater
 * shows the "New version" banner, and the reload fires when the page becomes hidden, or on the
 * person's tap ({@link checkForUpdate}), or after an update run they watched finish
 * (`requestVisibleReload`).
 *
 * The risk of a page on an old bundle under a new worker is the one a hold already accepted, and it is
 * narrow: the old bundle is in memory, its entry chunk is not fetched again, and a lazy chunk the new
 * build no longer has is answered by the chunk reload (`lib/chunk-reload.ts`), which stays a forced
 * reload on purpose. Without that, navigation would break.
 */
function swapMayReload(): boolean {
  return !isReloadHeld() && !reloadWaitsForHidden(getNewerBuild());
}

function reloadWhenReleased(): void {
  if (swapMayReload()) {
    reloadOnce("auto");
    return;
  }
  if (swapWaiting) return;
  swapWaiting = true;
  const recheck = () => {
    if (!swapMayReload()) return;
    stop();
    document.removeEventListener("visibilitychange", recheck);
    swapWaiting = false;
    reloadOnce("auto");
  };
  const stop = subscribeReloadHeld(recheck);
  document.addEventListener("visibilitychange", recheck);
}

/**
 * WHAT THE BAND SAYS WHILE A WORKER IS ON ITS WAY IN.
 *
 * `installing` means a new bundle is downloading into the precache right now. It is the state the
 * 2026-09-12 incident had no word for: the band said "tap to reload", the operator tapped, and the
 * app had nothing to tell them but a reload it should not have done. The band reads this and says
 * "downloading" instead, so a wait looks like a wait.
 *
 * A store rather than a return value, because the fact outlives the call: the operator's tap is one
 * moment and the download is two minutes, and the automatic lane starts downloads nobody tapped for.
 */
export type UpdateStage = "idle" | "installing";

let stage: UpdateStage = "idle";
const stageListeners = new Set<() => void>();

export function getUpdateStage(): UpdateStage {
  return stage;
}

export function subscribeUpdateStage(listener: () => void): () => void {
  stageListeners.add(listener);
  return () => stageListeners.delete(listener);
}

function setStage(next: UpdateStage): void {
  if (stage === next) return;
  stage = next;
  if (next === "installing") installingSince = Date.now();
  else {
    installingSince = null;
    precacheProgress = null;
    for (const listener of progressListeners) listener();
  }
  for (const listener of stageListeners) listener();
}

/**
 * WHEN THE DOWNLOAD STARTED, so a download with no progress yet still has an age.
 *
 * The update screen needs it twice: to show elapsed time, and to tell a download that is slow from
 * one that has stopped (`lib/update-screen.ts`'s `DOWNLOAD_HUNG_MS`). Before the first asset lands
 * there is no progress message to date, and a row that said nothing until one arrived would be
 * silent for exactly the worst case.
 */
let installingSince: number | null = null;

export function getInstallingSince(): number | null {
  return installingSince;
}

/**
 * PROGRESS, COUNTED IN FILES, BECAUSE FILES ARE THE ONLY HONEST UNIT (M28/01).
 *
 * `src/sw.ts` adds a precache plugin whose `fetchDidSucceed` posts one message per COMPLETED asset.
 * That hook fires once per asset and carries no byte count, so a bar weighted by bytes would move in
 * file-sized jumps anyway while costing a build-time size stamp, an extra fetch and a fallback for
 * when the stamp is missing. `total` is the manifest's own length, which the worker knows exactly.
 *
 * `at` is the stamp of the message, not of the render: the screen asks "has anything arrived lately?"
 * and a value dated when it was read could never answer that.
 */
export interface PrecacheProgress {
  readonly done: number;
  readonly total: number;
  readonly at: number;
}

let precacheProgress: PrecacheProgress | null = null;
const progressListeners = new Set<() => void>();

export function getPrecacheProgress(): PrecacheProgress | null {
  return precacheProgress;
}

export function subscribePrecacheProgress(listener: () => void): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

/**
 * WHEN THE CONTROLLER SWAPPED, or null.
 *
 * Stamped before the reload, because the reload is what the swap causes and the stamp has to outlive
 * the decision to make it. A document that arrives with a stamp of null and a worker already in
 * charge is the ordinary case: the swap happened to the document that left.
 */
let controllerChangedAt: number | null = null;
const controllerListeners = new Set<() => void>();

export function getControllerChangedAt(): number | null {
  return controllerChangedAt;
}

export function subscribeControllerChanged(listener: () => void): () => void {
  controllerListeners.add(listener);
  return () => controllerListeners.delete(listener);
}

// The worker's own messages. Registered in module scope rather than inside `onRegisteredSW`, because
// a worker that was ALREADY installing when this document loaded starts posting before the
// registration callback has run.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
    // SAFETY: `MessageEvent.data` is `any` — a structured clone from our own registered worker, which
    // is the only thing that can reach this listener on a same-origin page. Every field is read
    // through a narrow shape and a payload of any other shape simply fails the comparison below.
    const data = event.data as { type?: string; done?: number; total?: number } | null;
    if (data?.type !== "precache-progress") return;
    const { done, total } = data;
    if (!Number.isFinite(done) || !Number.isFinite(total)) return;
    precacheProgress = { done: done ?? 0, total: total ?? 0, at: Date.now() };
    for (const listener of progressListeners) listener();
  });
}

/**
 * Follow a worker that is on its way in, and reload for NOTHING it does.
 *
 * The only thing done to it is the nudge out of `installed`: `sw.ts` calls `skipWaiting()` on
 * install, but a worker that parks in the waiting phase anyway is one message away from activating,
 * and an activation is what the page is waiting for. The reload itself belongs to
 * {@link onControllerChange} — see the rule at the top of this file.
 *
 * Returns whether there was a worker at all, so a caller can say "then there is nothing coming".
 */
function followWorker(worker: ServiceWorker | null): boolean {
  if (!worker) return false;
  if (worker.state === "redundant") return false;
  setStage("installing");
  nudge(worker);
  worker.addEventListener("statechange", () => {
    nudge(worker);
    // `activated` is NOT the reload (2026-09-12). It is the handler that sweeps the superseded
    // precache, and the controller swap is behind it. The band simply stops saying "downloading".
    if (worker.state === "activated" || worker.state === "redundant") setStage("idle");
  });
  return true;
}

function nudge(worker: ServiceWorker): void {
  if (worker.state !== "installed") return;
  // `ServiceWorker.postMessage(message, transfer)` — the second argument is a TRANSFER LIST, not a
  // target origin: the recipient is our own registered worker, reached by reference, so there is no
  // cross-origin window to address. Spelled out as empty because nothing is transferred.
  worker.postMessage({ type: "SKIP_WAITING" }, []);
}

if ("serviceWorker" in navigator) {
  void navigator.serviceWorker
    .register(mounted("/sw.js"), { scope: basePath() })
    .then(onRegistered)
    // An insecure context or a locked-down browser refuses the registration; the app runs without
    // a worker, as it always has there. Nothing to tell the user that the address bar has not.
    .catch(() => undefined);
}

function onRegistered(r: ServiceWorkerRegistration): void {
  {
    registration = r;
    // Any newly-found worker (from the poll below or a manual check) → follow it, and let the
    // controller swap behind it be what reloads the page.
    r.addEventListener("updatefound", () => followWorker(r.installing));
    // A worker that was ALREADY on its way in when this document loaded. A page reloaded by hand
    // mid-install never sees `updatefound` — it fired for the document that left — so without this
    // the new document would sit out the download with nothing to say and nothing nudging a worker
    // that parked in `waiting`.
    followWorker(workerOnItsWayIn(r));
    // A new SW taking control is the other reliable "we're updated now" signal — but only when it
    // *replaces* a prior controller (see onControllerChange); the first-visit initial claim is not
    // an update and must not reload.
    navigator.serviceWorker?.addEventListener("controllerchange", onControllerChange);
    // PAUSED WHILE UPDATE MODE HOLDS (ADR 0064). A worker found here mid-update installs, skips
    // waiting and takes control, which is this phone's reload arriving before the other machines are
    // done. Update mode asks for the new app itself when its phone step starts.
    setInterval(() => {
      if (isReloadHeldBy(UPDATE_MODE_HOLD)) return;
      void r.update().catch(() => {});
    }, UPDATE_CHECK_MS);
  }
}

// Force an immediate update check — the footer's manual "tap to update". A newer SW installs,
// skip-waits, activates, takes control, and the controller swap reloads us onto it (the happy path;
// since 2026-09-12 this function itself reloads for nothing a worker does). The ONE path that
// forceReload()s — unregistering the worker so the reload bypasses a stale precache — is when
// update() SUCCEEDS (so we're online) but finds nothing to activate while the footer shows us stale:
// the wedged-precache trap. Network-failure paths (a thrown update(), or the stuck-guard) fall back to
// a PLAIN reload instead — unregistering there would strand an offline PWA on an error page with its
// precache gone. With no SW at all (plain HTTP / insecure context) a plain reload already re-fetches.
// Since 2026-09-09 there is a SECOND way into forceReload(), at the top rather than the bottom: a tap
// that follows the stuck guard's own reload on a page that is still stale (see GUARD_RELOAD_KEY).
export async function checkForUpdate(options: { auto?: boolean } = {}): Promise<void> {
  // `auto` is the self-updater acting for itself, on a page that was hidden (lib/self-update.ts). Every
  // other caller is a person: the band's tap, the footer's, update mode's last step. A person asking
  // lets a visible page reload; the request is what the controller swap reads.
  const auto = options.auto === true;
  if (!auto) requestVisibleReload(getNewerBuild());
  // AN AUTOMATIC CHECK MUST NOT RELOAD A PAGE THAT CAME BACK TO THE SCREEN while it was waiting on
  // the worker: the timers and awaits below can outlive the hidden page that started them.
  const mustWait = (): boolean => auto && reloadWaitsForHidden(getNewerBuild());
  // The swap already happened and its reload is waiting (a hold, or a visible page). The new worker is
  // in control with the new precache, so a plain reload is the whole answer to a tap; an automatic
  // check has nothing to add, the waiting reload fires by itself.
  if (swapWaiting) {
    if (!auto) reloadOnce("manual");
    // An automatic check on a swap that waited past the 24 hour ceiling, at a quiet moment with no hold,
    // is the one automatic caller that ends the wait (lib/reload-guard.ts, THE CEILING).
    else if (swapMayReload()) reloadOnce("auto");
    return;
  }
  if (!("serviceWorker" in navigator)) {
    reloadOnce("manual");
    return;
  }
  // A WORKER ALREADY ON ITS WAY IN OUTRANKS EVERY BRANCH BELOW (2026-09-12, see the rule at the top).
  //
  // FIRST, and before the guard's note is even read: every other path here ends in a reload or in
  // dropping the precache, and both of those are wrong while a download is in progress. There is
  // nothing to ask the worker either — it is already doing the one thing this tap could start. So
  // the tap becomes a wait, the band says "downloading", and `controllerchange` reloads the page
  // when the new worker is actually in charge of it.
  //
  // The note is deliberately left unspent on this path. The guard can no longer fire while a worker
  // is on its way in, so a note that exists was left by a genuinely stuck page, and it stays in
  // sessionStorage for the tap that finds one.
  if (followWorker(workerOnItsWayIn(registration))) return;
  // Is this the tap AFTER a stuck-guard reload that landed straight back on the stale bundle
  // (2026-09-09, see GUARD_RELOAD_KEY)? Read before anything else, so the note is spent whatever this
  // tap turns into.
  const afterGuardReload = takeGuardReload();
  // THE TAP AFTER THE GUARD'S OWN RELOAD. The last tap already spent the guard on this same stale
  // bundle, so asking the worker again is those three minutes over: whatever is installing now is
  // what failed to activate last time. Unregister and go to the bridge instead — but only while the
  // bridge is answering, because dropping the precache offline is worse than a stale bundle.
  //
  // FIRST, above every other path here, because each of the others is a place this page can be stuck:
  //   * `registration` can be UNDEFINED on a perfectly healthy origin. `register()` is a job on the
  //     same per-scope queue as the wedged update, so on the page the guard just reloaded it may
  //     still be waiting behind it and `onRegisteredSW` has not run. Measured on 2026-09-09: the tap
  //     took the no-worker plain reload below and landed on the stale precache again — the same
  //     cycle, one branch further out.
  //   * `reg.update()` is on that queue too, so awaiting it waits on the wedged job as well.
  // `forceReload` needs neither of them: it asks the browser for the registrations itself.
  if (afterGuardReload && isStaleBuild(BUILD.id, getServerBuild()) && bridgeAnswering()) {
    await forceReload("manual");
    return;
  }
  if (!registration) {
    reloadOnce("manual");
    return;
  }
  const reg = registration;
  // Stuck-guard: if no fresh worker has activated in time, reload from the active worker so the
  // button never hangs. A plain reload (not forceReload) — a hung activation may just be a flaky network, and
  // dropping the precache offline would be worse than staying on the current build.
  setTimeout(() => {
    // A DOWNLOAD IS NOT A WEDGE (2026-09-12). Between arming this timer and it firing, `reg.update()`
    // may well have found a worker and started installing it — which is the incident exactly: the
    // guard reloaded a page out from under a 125-second precache install, onto a shell that was
    // about to be deleted. While something is on its way in the page waits for it, however long it
    // takes, and `controllerchange` is what ends the wait.
    if (workerOnItsWayIn(reg)) return;
    if (mustWait()) return;
    // The note for the tap after this one, left only when this timer is really the thing that
    // reloads the page — the same two conditions `reloadOnce` is about to apply. It has to be
    // written BEFORE `location.reload()`, which does not return.
    if (!navigating && !spent.has("manual")) rememberGuardReload();
    reloadOnce("manual");
  }, STUCK_GUARD_MS);
  try {
    await reg.update();
  } catch {
    // A thrown update() is a NETWORK failure (the browser fetches sw.js directly, bypassing the SW) —
    // not a wedged worker. Keep the precache and reload from it, so an offline PWA still works.
    if (mustWait()) return;
    reloadOnce("manual");
    return;
  }
  // `update()` resolves once the job has found the new script and handed it to Install, so this is
  // where a freshly-started download turns up. Following it is the whole answer: no reload here.
  if (followWorker(workerOnItsWayIn(reg))) return;
  // update() succeeded yet found nothing to activate, while the button only shows when we're provably
  // stale → the active worker is behind and won't self-update. The one place unregister-then-reload is
  // both safe (we're online) and necessary — bypass the wedged precache rather than re-serve it. It
  // is reachable only from here, with nothing installing, which is rule 3 of the 2026-09-12 fix: a
  // `forceReload` during an install would delete the very cache that install is filling.
  if (mustWait()) return;
  await forceReload("manual");
}
