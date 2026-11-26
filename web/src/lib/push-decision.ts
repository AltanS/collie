// Pure decision logic for the service worker's `push` handler, split out of sw.ts so it's
// unit-testable without service-worker globals (sw.ts itself can't run under Vitest-on-Node — it
// touches `self`, workbox, and `__WB_MANIFEST`). The SW keeps only the glue: parse the event, read
// client visibility, then perform the side effect this returns. Everything *decided* — suppress vs
// show vs clear, tag derivation, title/renotify defaults, and the URL a tap opens — is plain data
// in, plain data out.

import { interpolate } from "./i18n/template";
import { asJsonString, type JsonValue } from "./json";
import { machinePath, machinesPath } from "./machine-paths";
import { isPushTitleCode, type PushTitleDetail } from "./push-title-codes";
import type { PushTitleTemplates } from "./push-title-store";
import { scopeSearch } from "./scope";

// Payload shape is whatever bridge/push.ts sends: a render → { title, body, tag, renotify,
// data: { paneId } }; a retraction → { type: "clear", tag }.
export interface PushPayload {
  /**
   * `clear` retracts a slot. `machine` is a sustained-load alert for a crew member (ADR 0084) and
   * `update` is the update push; both are the bridge's own spellings (bridge/push.ts). Only `machine`
   * changes a decision here: it is never suppressed (see {@link decidePush}).
   */
  type?: "clear" | "update" | "machine";
  title?: string;
  /**
   * The catalogue code `title` was rendered from, and the values it was filled with
   * (bridge/push-titles.ts). Kept loose (`string`, not the code union) because it is read off the
   * wire: a code a newer bridge invented is a value this build must recognise as unknown, not a type
   * error — `localisedTitle` narrows it.
   */
  titleCode?: string;
  titleDetail?: PushTitleDetail;
  body?: string;
  /** Notification slot. The bridge sends one shared "collie:herd" tag so the herd coalesces. */
  tag?: string;
  /**
   * A clear that closes several slots at once (bridge/push.ts, one clear per burst). `tag` is the
   * first of them, so an older worker that reads only `tag` still closes that one.
   */
  tags?: JsonValue;
  /** Icon counts this worker missed while its device was looking at the app (lib/app-badge.ts). */
  badgeSlots?: JsonValue;
  /** Re-alert when replacing the slot (a new agent arrived) vs. update it silently (a retraction). */
  renotify?: boolean;
  /** How many alerts this slot holds: its share of the icon's badge (lib/app-badge.ts). */
  badge?: number;
  /**
   * `session` is the registry name the pane lives in — carried so the click deep-links into it.
   * `host` is the crew member the pane lives ON, stamped by the bridge for a peer's pane only
   * (`bridge/push.ts` adds it to `data` exactly the way it adds `session`, so a solo/lead payload is
   * byte-identical to the pre-crew one). `target` names a non-pane destination for the tap (e.g.
   * "settings" for an update notification); absent = the default agent deep-link path.
   */
  data?: NotifData;
}

/**
 * What the bridge puts in `Notification.data`, and therefore what a tap has to work from. Declared
 * here rather than in sw.ts so the payload shape and the tap shape cannot drift — they are the same
 * object, written on one side of `showNotification` and read on the other.
 */
export interface NotifData {
  paneId?: string;
  /** Registry name of the pane's session (undefined = primary) — the deep-link scopes to it. */
  session?: string;
  /** Crew member the pane lives on (undefined = the lead) — the deep-link scopes to it. */
  host?: string;
  /** Non-pane tap destination (e.g. "settings"); absent = the default agent deep-link. */
  target?: string;
  /** The crew member a `target: "machine"` alert is about, as `/api/machines` names it. Not `host`. */
  machine?: string;
  /** The Decision a `target: "hill"` push is about (bridge/hill/push.ts): the tap opens its card. */
  decision?: string;
}

export type PushDecision =
  /** Close any notification on these tags (retraction) — runs regardless of client visibility.
   *  `tag` is the first of `tags`. */
  | { kind: "clear"; tag: string; tags: string[] }
  /** A Collie tab is already visible and showing this; don't raise a redundant system notification. */
  | { kind: "suppress" }
  /** Show (or replace) the notification on this tag. */
  | {
      kind: "show";
      title: string;
      body: string;
      tag: string;
      paneId?: string;
      /** Registry name of the pane's session (undefined = primary) — for the click deep-link. */
      session?: string;
      /** Crew member the pane lives on (undefined = the lead) — for the click deep-link. */
      host?: string;
      /** Non-pane tap destination (e.g. "settings"); undefined = the default agent deep-link. */
      target?: string;
      /** The crew member a machine alert is about; undefined for every other push. */
      machine?: string;
      /** The Decision a Hill push is about; undefined for every other push. */
      decision?: string;
      renotify: boolean;
    };

/** The options of a shown push. `renotify` is not in this TS lib's NotificationOptions yet, though
 *  browsers that support it honour it (it needs a tag). */
export type PushOptions = NotificationOptions & { renotify?: boolean };

// ── A SHOWN PUSH IS THREE PARTS, AND EACH HAS ONE BUILDER (bridge/push-parts.ts) ─────────────────
// WORDS (`pushWordsOf`): the title and the body, the only part an agent's or a program's words may
// change. ROUTE (`pushRouteOf`): the slot, the buzz and the tap's data. PICTURES (`pushPicturesOf`):
// the icon and the badge glyph, drawn from the project picture the worker looked up by the route's
// `paneId` and `host` alone (`pictureKeyOf`), and never `image`. So two pushes with the same route
// show the same pictures, whatever they say. `bridge/push-words-web-contract.test.ts` pins it.

/** The payload fields that are words. The same list as `PUSH_WORD_FIELDS` in bridge/push-parts.ts. */
export const PUSH_WORD_FIELDS = ["title", "titleCode", "titleDetail", "body"] as const;

/** The route fields a picture is looked up by. The same list as `PUSH_PICTURE_INPUTS` in bridge/push-parts.ts. */
export const PUSH_PICTURE_INPUTS = ["paneId", "host"] as const;

type ShownPush = Extract<PushDecision, { kind: "show" }>;

/** What a shown push says. */
export interface ShownPushWords {
  /** The first argument of `showNotification`. */
  title: string;
  body: string;
}

/** Where a shown push sits and what a tap works from. */
export interface ShownPushRoute {
  data: NotifData;
  tag: string;
  renotify: boolean;
}

/** What a push's project picture is looked up by. */
export interface PushPictureKey {
  paneId: string | undefined;
  host: string | undefined;
}

/** The pictures of a shown push. There is no `image`, on purpose. */
export interface ShownPushPictures {
  icon: string;
  badge: string;
}

/** What a shown push says: its title (the first argument of `showNotification`) and its body. */
export function pushWordsOf(decision: ShownPush): ShownPushWords {
  return { title: decision.title, body: decision.body };
}

/** The slot, the buzz and what a tap works from. Built from no word of the push. */
export function pushRouteOf(decision: ShownPush): ShownPushRoute {
  return {
    data: {
      paneId: decision.paneId,
      session: decision.session,
      host: decision.host,
      target: decision.target,
      machine: decision.machine,
      decision: decision.decision,
    } satisfies NotifData,
    tag: decision.tag,
    renotify: decision.renotify,
  };
}

/** What the worker looks a push's project picture up by: the route's pane and machine, nothing else. */
export function pictureKeyOf(decision: ShownPush): PushPictureKey {
  return { paneId: decision.paneId, host: decision.host };
}

/**
 * The pictures of a shown push. The icon is the page's square copy of the pane's project picture when
 * one was found (lib/project-picture-push.ts), else Collie's mark. The badge is always Collie's, and no
 * push sets `image`: Android draws it full width, far larger than a picture needs.
 */
export function pushPicturesOf(art: ShownPushPictures, picture: string | null): ShownPushPictures {
  return { icon: picture ?? art.icon, badge: art.badge };
}

/** The options `showNotification` gets for a push to show, put together from the three parts above. */
export function pushOptions(decision: ShownPush, art: { icon: string; badge: string }, picture: string | null): PushOptions {
  const route = pushRouteOf(decision);
  const pictures = pushPicturesOf(art, picture);
  const options: PushOptions = {
    body: pushWordsOf(decision).body,
    data: route.data,
    icon: pictures.icon,
    badge: pictures.badge,
    tag: route.tag,
    renotify: route.renotify,
  };
  return options;
}

/**
 * Separates a notification slot's base from the host that owns it — the frontend half of
 * `bridge/crew/tags.ts`'s `HOST_TAG_SEP`, which the bridge documents at length and this side must
 * reproduce exactly (the bridge writes the tag on a render, this file re-derives it on a fallback,
 * and a retraction has to close the slot the render opened).
 *
 * `@` and not `:` for the injectivity argument recorded there: a member id is
 * `[a-z0-9][a-z0-9-]{0,62}` and so contains neither separator, which makes the character right after
 * the base the discriminator — `@` ⇒ a peer's slot, `:` ⇒ a name on this machine.
 */
export const HOST_TAG_SEP = "@";

/** An ask id as the bridge mints it (`HILL_ID_RE` in lib/hill/wire.ts, restated so the worker stays small). */
const HILL_DECISION_ID = /^ak_[a-z0-9]{12}$/;

/**
 * Qualify a notification slot with the host that owns it. `host === undefined` (solo, or the lead's
 * own pane) returns the base UNTOUCHED — the lead's `collie:herd` must not move when it grows a
 * crew, or every alert outstanding on the phone at `collie join` time orphans into a slot nothing
 * will ever clear (`bridge/sessions.ts`'s reasoning, one dimension out).
 */
export const hostSlot = (base: string, host?: string): string =>
  host ? `${base}${HOST_TAG_SEP}${host}` : base;

// Notifications share a slot so a replacement updates rather than stacks. The bridge sets the tag
// explicitly ("collie:herd" / "collie:herd@<host>"); we only fall back to a per-pane tag for
// direct/manual pushes — host-qualified the same way, so two machines' identical pane ids can never
// coalesce into one slot and silently replace each other's alert.
export const tagFor = (paneId?: string, host?: string): string => {
  const base = hostSlot("collie", host);
  return paneId ? `${base}:${paneId}` : base;
};

/**
 * The title in this device's language, or `undefined` when there is none to give: no code on the push
 * (an older bridge, or a title the operator typed), a code this build does not know (a newer bridge),
 * or no template stored for it (the page has not run since the worker was installed, or storage was
 * refused). Every `undefined` falls through to the bridge's own English title.
 */
export function localisedTitle(payload: PushPayload, templates: PushTitleTemplates): string | undefined {
  const code = payload.titleCode;
  if (!isPushTitleCode(code)) return undefined;
  const template = templates[code];
  if (template === undefined) return undefined;
  return interpolate(template, payload.titleDetail);
}

/** Every slot a clear names: its `tag` first, then each other string of `tags`, once. */
export function clearTags(tag: string, tags: JsonValue | undefined): string[] {
  const out = [tag];
  if (!Array.isArray(tags)) return out;
  for (const extra of tags) {
    const name = asJsonString(extra);
    if (name !== undefined && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Decide what the SW should do with a push. `hasVisibleClient` = a Collie tab is open and visible
 * (the in-app status already surfaces the alert, so the redundant system notification is suppressed
 * — but a clear still runs, since a retraction must close regardless). `templates` is the device's
 * push title table (lib/push-title-store.ts); an empty one shows every title in the bridge's English.
 */
export function decidePush(
  payload: PushPayload,
  hasVisibleClient: boolean,
  templates: PushTitleTemplates = {},
): PushDecision {
  const paneId = payload.data?.paneId;
  const session = payload.data?.session;
  const host = payload.data?.host;
  const target = payload.data?.target;
  const machine = payload.data?.machine;
  const decision = payload.data?.decision;
  // ONE derivation, both directions. A retraction that computed a different tag than its render did
  // would leave a dead notification on the lock screen forever, with nothing left that will ever
  // close it — so `clear` and `show` resolve the slot on this single line, before they diverge.
  const tag = payload.tag ?? tagFor(paneId, host);
  if (payload.type === "clear") return { kind: "clear", tag, tags: clearTags(tag, payload.tags) };
  // A machine alert is the one push a visible tab does not stand in for. The in-app status line speaks
  // for panes: it says an agent needs you, and says nothing about a machine running hot. Suppressing
  // it because a Collie tab happens to be open would swallow the only signal there is (1.17.0 review).
  if (hasVisibleClient && payload.type !== "machine") return { kind: "suppress" };
  return {
    kind: "show",
    title: localisedTitle(payload, templates) ?? payload.title ?? "Collie",
    body: payload.body ?? "",
    tag,
    paneId,
    session,
    host,
    target,
    machine,
    decision,
    renotify: payload.renotify ?? false,
  };
}

/**
 * The URL a notification tap opens — `/settings/updates` for an update alert, the Hill at its card for
 * a `now` Decision, otherwise the agent's pane scoped to the machine and session it actually lives on.
 *
 * The WIRE spelling stays `"settings"` (bridge/push.ts) while the destination moves, and that is
 * deliberate: an old cached service worker holds its own copy of this function, sends the tap to
 * `/settings` and lands the operator on a real page one row away from the one they wanted. Renaming
 * the field would have sent it to `/` instead. Same graceful degradation `host` documents below.
 *
 * **This is the app's own URL builder, not a second one.** The query comes from `lib/scope`'s
 * {@link scopeSearch}, so the string the service worker constructs is by construction the string the
 * router already produced for that scope — which is what keeps sw.ts's `client.url !== url` check
 * from firing a redundant navigate on every tap of an already-open pane. It also lives here, rather
 * than in sw.ts, so it is testable at all: sw.ts cannot be imported under Vitest.
 *
 * A SW predating the host field ignores `data.host` and opens the bare pane path, landing on the
 * lead — a reachable screen, and the same graceful degradation `target` already documents. That is
 * why the LEAD is the no-param default and not "the host you last looked at": degrading onto the
 * wrong machine's pane id is exactly the failure the host dimension exists to prevent.
 */
export function notificationPath(data: NotifData = {}): string {
  if (data.target === "settings") return "/settings/updates";
  // A machine alert (ADR 0084) opens that machine's page. `machine` is the crew member id the bridge
  // stamped, which is the row id `/api/machines` answers with. `host` is NOT read for this target: it
  // names where a pane lives, and a machine alert has no pane. A push without a machine has nowhere
  // better to go than Machines itself. The paths are nav.ts's own (kept in machine-paths.ts for the worker), unscoped: the page is the lead's.
  if (data.target === "machine") return data.machine ? machinePath(data.machine) : machinesPath();
  // A `now` ask (bridge/hill/push.ts) opens Asks at its card, named by the hash the route scrolls to
  // (routes/hill.tsx). Asks is the lead's, so unscoped. An id of any other shape opens the board. The
  // payload's `target: "hill"` is the bridge's own wire and stays (ADR 0179); the address is `/asks`.
  if (data.target === "hill") return data.decision !== undefined && HILL_DECISION_ID.test(data.decision) ? `/asks#${data.decision}` : "/asks";
  const base = data.paneId && data.paneId !== "test" ? `/pane/${encodeURIComponent(data.paneId)}` : "/";
  return `${base}${scopeSearch({ host: data.host, session: data.session })}`;
}
