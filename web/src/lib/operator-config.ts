import { noteServerApiVersion } from "./api-skew";
import { useEffect, useSyncExternalStore } from "react";

import { fetchConfig } from "@/lib/api";
import { acceptOperatorFonts, applyOperatorFonts, type OperatorFontFace } from "@/lib/operator-fonts";
import { designPrefs, subscribeDesign } from "@/lib/design";
import { getDeviceToken, subscribePairing } from "@/lib/pairing";
import { readRememberedMux, readRememberedSttOffered, rememberMux, rememberStt } from "@/lib/remembered-mux";
import { normalizeScope, scopeKey, type Scope } from "@/lib/scope";
import type {
  MuxConfig,
  OperatorCommand,
  OperatorKeyRow,
  OperatorQuickReplyRow,
  SttCapability,
  UploadCapability,
  WhistleStatus,
} from "@/lib/types";

/** The wire shape of `operatorShortcuts`, read-only once held. */
export type OperatorShortcutsWire = { readonly [name: string]: readonly string[] };

// The startup-resolved half of /api/config, read ONCE and held in module state: the operator's own
// rows (their `commands.toml` palette, their `keys.toml` tray presets and their
// `quick-replies.toml` dock groups) and the multiplexer's declared
// capabilities (M10/06). They all ride the same request because they are the same kind of thing —
// config the bridge resolves at startup and the client reads once.
//
// THE CAPABILITIES BELONG HERE RATHER THAN IN A SECOND STORE for the reason the header already
// gives: this is ONE /api/config call, never a second channel. A capability store with its own
// fetch would double the request and could disagree with this one about what the same response
// said. lib/mux-capability.ts holds the POLICY (what an absent answer means, which control asks
// what); this file holds only the bytes.
//
// Modelled on the lib/server-build.ts store idiom: plain module state + subscribe + a
// useSyncExternalStore hook, so the composer participates without prop-drilling through the route
// tree.
//
// THE CONTRACT: one SUCCESSFUL read is cached for the life of the page; a failed attempt is not
// cached, so a later mount tries again. Never polled, and deliberately not folded into the 1.5s
// snapshot: this is startup config on the bridge side (loadConfig() runs once, bridge/index.ts), so
// re-reading it every tick would spend bytes on a value that cannot change without a bridge
// restart. Which is also why changing it takes a bridge restart AND a page load, not just the
// restart — the same contract every other COLLIE_* var has, and what `.env.example` promises.
//
// A FAILED FETCH IS NOT AN ERROR STATE. With no rows, every pane falls back to its shipped catalog,
// which is exactly what a user without this var already sees. So a refusal (read-only
// device, auth lapse) or an offline start leaves an empty list and no status noise, and the single
// in-flight promise is cleared so a later MOUNT retries. Retry granularity is the reason the kick
// below lives in an effect and not in the render body: the composer re-renders on every 1.5s
// snapshot, so a render-phase kick would turn one refusal into a request per tick, forever.

let current: readonly OperatorCommand[] = [];
let currentKeys: readonly OperatorKeyRow[] = [];
// The operator's raw keyboard shortcuts (`shortcuts.toml`). `null` until a read succeeds and on a bridge
// with no such file or older than the field. The strings are not parsed here: the keymap owns the grammar.
let currentShortcuts: OperatorShortcutsWire | null = null;
let currentReplies: readonly OperatorQuickReplyRow[] = [];
// The operator's typefaces, already re-validated: nothing downstream of this store should ever see
// a row this client would refuse to render (lib/operator-fonts.ts owns the grammar).
let currentFonts: readonly OperatorFontFace[] = [];
// `null` until a read succeeds, AND on a bridge that publishes none — the two are deliberately the
// same value, because both mean "nothing said otherwise" and mux-capability.ts answers both the
// same way: capable.
//
// THE SEED: at module load it starts from the last known answer of THIS machine (lib/remembered-mux.ts),
// so the first frame draws the controls where they stood last time. The rule is "last known, else
// capable; a real read replaces it": with nothing remembered it is `null` and mux-capability.ts's
// fail-open default holds, and a successful read below replaces it in full, never merging into it.
// Only this front machine's block is seeded; a member's and a session's blocks (below) keep their
// maps empty until their own read, because the remembered answers are per mount and never per host.
let currentMux: MuxConfig | null = readRememberedMux();
// `null` until a read succeeds AND on every bridge whose operator configured no provider — the two
// are the same value on purpose, because both mean "there is no microphone here" (ADR 0029). Absent
// is the feature being off, so nothing has to distinguish them.
let currentStt: SttCapability | null = null;
// Whether the last read offered a speech provider, remembered on this device (lib/remembered-mux.ts).
// It is NOT put into `currentStt`: Settings names the provider from that block and a remembered
// boolean has no provider to name. `getSttCapabilityOrSeed` below hands the composer's microphone a
// disabled placeholder while the first read of this page is in flight, and nothing else.
let seededStt = readRememberedSttOffered();
// `null` until a read succeeds AND on every bridge older than the field. The two are the same value
// on purpose: both mean "nothing said otherwise", and lib/attachments.ts answers both with the
// contract that shipped before attachments existed — 10 MB, images only.
let currentUpload: UploadCapability | null = null;
// `null` until a read succeeds, on a bridge older than the field, and on a crew member's own answer.
// All three mean "this collie offers no Whistle setup", which Settings answers by drawing nothing.
// Unlike the rest of this store it moves at runtime: the setup tap starts a download and the poll
// reports it, so `noteWhistleStatus` (below) writes the newest answer back.
let currentWhistle: WhistleStatus | null = null;
// The seen route's number (`paneSeen`, ADR 0201) of the front machine, and of each member below. `undefined` until
// a read succeeds AND on a bridge older than the field: both mean "no route that a client can name yet", so
// the Mark seen row stays out of a menu until a bridge has said it takes it.
let currentPaneSeen: number | undefined;
// The order route's number (`order`, ADR 0202), on the same terms: no Move entry and no drag until a bridge says it.
let currentOrder: number | undefined;
// The relation contract's number (`paneRelation`, ADR 0204 and 0205): 2 or more means the machine takes a person's choice of
// a pane's parent. The same terms again: no way to put a session under another one until a bridge says it can.
let currentPaneRelation: number | undefined;
let inflight: Promise<void> | null = null;
// Bumped by the test reset. A read that started before a reset and answers after it must not write
// into the fresh state: its answer is the previous case's `/api/config`, and it would land on top of
// the next case's own read whenever that one answered first.
let generation = 0;
let loaded = false;
// True once any read has succeeded, and unlike `loaded` it stays true through `refreshOperatorConfig`,
// so a page that must tell "not asked yet" from "asked, and nothing was offered" does not flicker.
let everLoaded = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

// Reads need the pairing token (ADR 0086), so an unpaired cold open is refused this one-shot read.
// The moment a token arrives, ask again: the freshly paired phone gets its rows, its faces and its
// multiplexer block without a reload. Nothing happens once a read has succeeded.
subscribePairing(() => {
  if (!loaded && inflight === null && getDeviceToken() !== null) void loadOperatorCommands();
});

/** Read the list once per page load. Concurrent callers share the one in-flight request. */
export function loadOperatorCommands(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (inflight) return inflight;
  const startedIn = generation;
  inflight = (async () => {
    try {
      const cfg = await fetchConfig();
      if (startedIn !== generation) return;
      // The bridge's API number against this bundle's: words once when they differ (M102 spec 14).
      noteServerApiVersion(cfg.apiVersion);
      current = cfg.operatorCommands ?? [];
      currentKeys = cfg.operatorKeys ?? [];
      currentShortcuts = cfg.operatorShortcuts ?? null;
      currentReplies = cfg.operatorQuickReplies ?? [];
      currentFonts = acceptOperatorFonts(cfg.operatorFonts ?? []);
      // The server's rows are now the authority, superseding the single face design.ts mirrored into
      // storage for this cold load. Applied here rather than by a component so a face the operator
      // DELETED stops rendering even on a page that never mounts the Typeface card — this call
      // emits less CSS than the mirror did, which is how the removal takes effect.
      applyOperatorFonts(currentFonts, designPrefs().font);
      currentMux = cfg.mux ?? null;
      currentStt = cfg.stt ?? null;
      // Remember this machine's own answer for the next cold load (after the swap above, so a failure to
      // write never costs the read).
      rememberMux(cfg.mux);
      rememberStt(cfg.stt);
      currentUpload = cfg.upload ?? null;
      currentWhistle = cfg.whistle ?? null;
      currentPaneSeen = cfg.paneSeen;
      currentOrder = cfg.order;
      currentPaneRelation = cfg.paneRelation;
      loaded = true;
      everLoaded = true;
      emit();
    } catch {
      // Additive feature — see the header. Leave the list empty and allow a later retry.
    } finally {
      if (startedIn === generation) inflight = null;
    }
  })();
  return inflight;
}

/**
 * Read the config again, once, now. For the few facts a person's own tap changes on the host: the
 * Whistle switch turns the `stt` provider on and off, and the composer's microphone follows it.
 * Everything else here is startup config and is not asked twice.
 */
export function refreshOperatorConfig(): Promise<void> {
  loaded = false;
  return loadOperatorCommands();
}

export function getOperatorCommands(): readonly OperatorCommand[] {
  return current;
}

export function getOperatorKeys(): readonly OperatorKeyRow[] {
  return currentKeys;
}

/**
 * The operator's keyboard shortcuts exactly as the bridge sent them: action name to binding strings,
 * `[]` meaning unbound. `null` when there is none to apply. Parsing and validating belong to the
 * keymap, so one grammar lives in one place.
 */
export function getOperatorShortcuts(): OperatorShortcutsWire | null {
  return currentShortcuts;
}

export function getOperatorQuickReplies(): readonly OperatorQuickReplyRow[] {
  return currentReplies;
}

/**
 * The operator's typefaces, validated. Empty until a read succeeds, on a bridge with no `theme.toml`,
 * and on one older than the field — all three mean "this collie offers no extra faces", which is the
 * same thing the picker should show for each.
 */
export function getOperatorFonts(): readonly OperatorFontFace[] {
  return currentFonts;
}

/**
 * The multiplexer block, or `null` when nothing has said otherwise (no read yet, a failed read, or a
 * bridge older than the field). Every consumer goes through lib/mux-capability.ts, which is where
 * `null` is turned into an answer.
 */
export function getMuxConfig(): MuxConfig | null {
  return currentMux;
}

// ── ONE MEMBER's OWN BLOCK (M22/03) ─────────────────────────────────────────────────────────────
//
// The store above is the LEAD's answer, read once and held for the page. A crew member runs its own
// multiplexer, so a control on that member's pane has to ask that member's declaration, and the lead
// answers it on `/api/config?host=<member>` from what the member's last `hello` taught it.
//
// A SECOND MAP RATHER THAN A SECOND STORE, and it stays out of the one-shot read's way:
//
//  • **Cached per host id, for the life of the page**, exactly as the lead's read is cached. The
//    block cannot change without that member's bridge restarting, which the phone cannot miss.
//  • **Issued ONLY when a scope names a non-lead host.** A solo install has no `?h=` to emit, so it
//    never reaches this map and never makes a second request — the zero-tax rule, client side.
//  • **A miss is `null`, and `null` means "use the lead's".** So the read in flight, the failed read
//    and the member that publishes no block all render the answer the phone gives today.
//  • **A failed read is not cached**, on the same terms the lead's read is not, so a later mount
//    tries again.

const hostMux = new Map<string, MuxConfig | null>();
// The same read's `paneSeen`: a member's own number, as the lead publishes it (the lower of the two).
const hostPaneSeen = new Map<string, number | undefined>();
// The same read's `order` (ADR 0202): a member's own number, the lower of the member's and the lead's.
const hostOrder = new Map<string, number | undefined>();
// The same read's `paneRelation` (ADR 0205): a member's own number, capped at the lead's.
const hostPaneRelation = new Map<string, number | undefined>();
const hostMuxInflight = new Map<string, Promise<void>>();

/**
 * Read one member's own mux block, once per host id per page load. Concurrent callers share the one
 * in-flight request.
 */
export function loadHostMuxConfig(host: string): Promise<void> {
  if (hostMux.has(host)) return Promise.resolve();
  const running = hostMuxInflight.get(host);
  if (running) return running;
  const started = (async () => {
    try {
      // The HOST alone. A session's own block is a separate read (`loadSessionMuxConfig` below), so a
      // member's machine-wide answer is never filed under one of its sessions.
      const cfg = await fetchConfig({ host });
      hostMux.set(host, cfg.mux ?? null);
      hostPaneSeen.set(host, cfg.paneSeen);
      hostOrder.set(host, cfg.order);
      hostPaneRelation.set(host, cfg.paneRelation);
      emit();
    } catch {
      // Additive feature — see the header. Nothing is cached, so a later mount asks again.
    } finally {
      hostMuxInflight.delete(host);
    }
  })();
  hostMuxInflight.set(host, started);
  return started;
}

/**
 * One member's own mux block, or `null` when nothing has said otherwise: no read yet, a failed read,
 * or a member the lead has no declaration for. All three mean "use the lead's answer", which is what
 * lib/mux-capability.ts turns them into.
 */
export function getHostMuxConfig(host: string): MuxConfig | null {
  return hostMux.get(host) ?? null;
}

/**
 * The version of the seen route a machine reads (`paneSeen` of `/api/config`, ADR 0201): the front machine's
 * when no host is named, a member's own otherwise. `undefined` means no route to offer: an older bridge or
 * member, or a read that has not landed yet. A client hides its Mark seen row from that, never from a failed tap.
 */
export function getPaneSeen(host?: string): number | undefined {
  return host === undefined ? currentPaneSeen : hostPaneSeen.get(host);
}

/**
 * The version of the order route a machine reads (`order` of `/api/config`, ADR 0202), as {@link getPaneSeen}
 * reads `paneSeen`. `undefined` means no move to offer: the rows show no Move entry and take no drag.
 */
export function getOrder(host?: string): number | undefined {
  return host === undefined ? currentOrder : hostOrder.get(host);
}

/**
 * The version of the relation contract a machine reads (`paneRelation` of `/api/config`, ADR 0205), as {@link getOrder}
 * reads `order`. 2 or more: the machine takes a person's choice of a pane's parent. Below 2, or `undefined`: no
 * Move under entry and no drop onto a row for that machine's rows.
 */
export function getPaneRelation(host?: string): number | undefined {
  return host === undefined ? currentPaneRelation : hostPaneRelation.get(host);
}

// ── ONE SESSION's OWN BLOCK (M55) ───────────────────────────────────────────────────────────────
//
// Since M55 one collie can carry a terminal multiplexer and one or more durable programs, each its own
// session, so "can you do this?" has an answer per (host, session). The snapshot's session card
// normally carries that answer (lib/session-cards.ts), and then nothing is fetched. This map is the
// fallback for a card with no `caps`: `/api/config?session=<name>`, on the same terms as the member
// map above.
//
//  • **Cached per (host, session), for the life of the page.**
//  • **Issued ONLY for a named, non-primary session whose card carries no capability set.** The
//    primary session keeps today's one read, so a solo install with one session never reaches this.
//  • **A miss is `null`, and `null` means "use the machine's block".** A bridge older than the
//    `session` parameter answers with the primary's block, which is the answer the phone gave before.
//  • **A failed read is not cached**, so a later mount asks again.

const sessionMux = new Map<string, MuxConfig | null>();
const sessionMuxInflight = new Map<string, Promise<void>>();

/** Read one session's own mux block, once per (host, session) per page load. */
export function loadSessionMuxConfig(scope: Scope): Promise<void> {
  const key = scopeKey(scope);
  if (sessionMux.has(key)) return Promise.resolve();
  const running = sessionMuxInflight.get(key);
  if (running) return running;
  const started = (async () => {
    try {
      const cfg = await fetchConfig(normalizeScope(scope));
      sessionMux.set(key, cfg.mux ?? null);
      emit();
    } catch {
      // Additive feature, as above. Nothing is cached, so a later mount asks again.
    } finally {
      sessionMuxInflight.delete(key);
    }
  })();
  sessionMuxInflight.set(key, started);
  return started;
}

/** One session's own mux block, or `null` when nothing has said otherwise. */
export function getSessionMuxConfig(scope: Scope): MuxConfig | null {
  return sessionMux.get(scopeKey(scope)) ?? null;
}

/**
 * The speech-to-text block, or `null` when nothing said otherwise (no read yet, a failed read, or a
 * bridge with no provider configured). Consumers go through lib/stt.ts, which owns the rule that
 * turns this plus the browser's own microphone support into "draw the button or don't".
 */
export function getSttCapability(): SttCapability | null {
  return currentStt;
}

/**
 * What the composer's microphone asks: the real block, or, until the first read of this page lands, a
 * DISABLED placeholder when the last read on this device offered a provider, so the small microphone
 * is drawn in its place from the first frame. Disabled because a remembered boolean cannot say whether
 * the provider can serve right now, nor what it takes (`input`); the real block enables it in the same
 * slot. `null` when nothing was offered, nothing is remembered, or the read has landed with no provider.
 */
export function getSttCapabilityOrSeed(): SttCapability | null {
  if (currentStt !== null) return currentStt;
  return seededStt && !everLoaded ? SEEDED_STT : null;
}

const SEEDED_STT: SttCapability = { provider: "", available: false };

/**
 * What this collie accepts as an attachment, or `null` when nothing has said otherwise (no read yet,
 * a failed read, or a bridge older than the field). Consumers go through lib/attachments.ts, which
 * is where `null` becomes an answer.
 */
export function getUploadCapability(): UploadCapability | null {
  return currentUpload;
}

/**
 * Put the operator's faces into the document at startup, and keep them there.
 *
 * TWO THINGS, and the first is the cold-load story. /api/config has not answered yet — it may never
 * answer, offline — so a device set to an operator face has nothing to render it with except the one
 * face `lib/design.ts` mirrored into storage when the reader picked it. Injecting that mirror here,
 * before the network, is what makes the swap happen ONCE ever rather than on every launch. The
 * server's rows supersede it wholesale as soon as they land (see {@link loadOperatorCommands}),
 * which is how a face the operator DELETED stops rendering.
 *
 * The second is the subscription: `--font-operator-family` has to be rewritten when the reader moves
 * onto or off an operator face, and `lib/design.ts` deliberately does not know the face list. This
 * module does, so the wiring lives here. Called once from main.tsx, after `initDesign`.
 */
export function initOperatorFonts(): void {
  const stored = designPrefs();
  // Only as a seed, and only while nothing better exists: `acceptOperatorFonts` re-validates it
  // exactly as if it had come off the wire, because a localStorage blob is no more trustworthy than
  // a response — it is the same string, one page load later.
  if (currentFonts.length === 0 && stored.operatorFont !== undefined) {
    currentFonts = acceptOperatorFonts([stored.operatorFont]);
  }
  applyOperatorFonts(currentFonts, stored.font);
  subscribeDesign(() => applyOperatorFonts(currentFonts, designPrefs().font));
}

export function subscribeOperatorConfig(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Reactive read. Kicks the one-shot fetch on mount, so the only thing a call site has to do is read
 * the value — there is no "load this somewhere at startup" step to forget.
 */
export function useOperatorCommands(): readonly OperatorCommand[] {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(subscribeOperatorConfig, getOperatorCommands, getOperatorCommands);
}

/** Reactive read of the Keys-tray presets. Same one-shot fetch, same contract. */
export function useOperatorKeys(): readonly OperatorKeyRow[] {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(subscribeOperatorConfig, getOperatorKeys, getOperatorKeys);
}

/** Reactive read of the operator's keyboard shortcuts, raw as the bridge sent them. Same one-shot fetch, same contract. */
export function useOperatorShortcuts(): OperatorShortcutsWire | null {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(subscribeOperatorConfig, getOperatorShortcuts, getOperatorShortcuts);
}

/** Reactive read of the operator's typefaces. Same one-shot fetch, same contract. */
export function useOperatorFonts(): readonly OperatorFontFace[] {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(subscribeOperatorConfig, getOperatorFonts, getOperatorFonts);
}

/** Reactive read of the attachment limits. Same one-shot fetch, same contract. */
export function useUploadCapability(): UploadCapability | null {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(subscribeOperatorConfig, getUploadCapability, getUploadCapability);
}

/** Reactive read of the Quick-dock groups. Same one-shot fetch, same contract. */
export function useOperatorQuickReplies(): readonly OperatorQuickReplyRow[] {
  useEffect(() => {
    void loadOperatorCommands();
  }, []);
  return useSyncExternalStore(
    subscribeOperatorConfig,
    getOperatorQuickReplies,
    getOperatorQuickReplies,
  );
}

/** Test helper — reset module state between cases. */
export function __resetOperatorCommands(): void {
  hostMux.clear();
  hostPaneSeen.clear();
  hostOrder.clear();
  hostPaneRelation.clear();
  hostMuxInflight.clear();
  sessionMux.clear();
  sessionMuxInflight.clear();
  current = [];
  currentKeys = [];
  currentShortcuts = null;
  currentReplies = [];
  currentFonts = [];
  currentMux = null;
  currentStt = null;
  seededStt = false;
  currentWhistle = null;
  currentPaneSeen = undefined;
  currentOrder = undefined;
  currentPaneRelation = undefined;
  currentUpload = null;
  inflight = null;
  generation++;
  loaded = false;
  everLoaded = false;
  listeners.clear();
}

/**
 * Test helper: start the store from what this device remembers, as a page load does. The reset above
 * leaves it empty, so a case that wants a seed writes the answers first and then calls this.
 */
export function __seedOperatorConfig(): void {
  currentMux = readRememberedMux();
  seededStt = readRememberedSttOffered();
}

/** Whether a read of the config has ever succeeded in this page session. */
export function operatorConfigRead(): boolean {
  return everLoaded;
}

/** The host's Whistle model status, or `null` when this collie offers none. Read through lib/stt.ts. */
export function getWhistleStatus(): WhistleStatus | null {
  return currentWhistle;
}

/** Record a newer Whistle status, from the setup tap, a poll or a switch, and tell every reader. */
export function noteWhistleStatus(status: WhistleStatus): void {
  currentWhistle = status;
  emit();
}
