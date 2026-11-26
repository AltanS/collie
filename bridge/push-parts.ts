import type { PushTitleCode, PushTitleDetail } from "./push-titles.ts";
import type { PushMessage } from "./push.ts";

// ── A HERD PUSH IS THREE PARTS, AND EACH HAS ONE BUILDER ─────────────────────────────────────────
//
// A push for a pane (needs you, done, an ask, the digest, a crew member's pane) carries:
//
//   • WORDS: the title (with the code and values it was rendered from) and the body. Built by
//     `titleOf` and `bodyOf` in `notifications.ts`, and nowhere else. These are the only parts the
//     agent's own words (`waiting-words.ts`, ADR 0186) or a program's ask words may change.
//   • ROUTE: the slot (`tag`), the collapse topic, the pane, session and machine it opens, whether it
//     buzzes again, and the slot's share of the icon count. Built by `routeOf` in `notifications.ts`
//     and by the sink (`makeNotifySink`), which knows the slot and the machine.
//   • PICTURES: the icon, the badge glyph and the large image. NONE OF THEM RIDES IN THE PAYLOAD. The
//     service worker draws them from the route alone (`web/src/lib/push-decision.ts`, `pushPicturesOf`):
//     the pane's project picture looked up by `paneId` and `host` (ADR 0160), else Collie's mark; the
//     badge glyph is always Collie's; no push sets `image`. So a push whose route is unchanged shows
//     the same pictures, byte for byte, whatever its words say.
//
// {@link assemblePushMessage} is the one place a herd payload is put together from its parts.
// `push-words-web-contract.test.ts` pins that words on and words off give the same route and pictures for
// every kind of herd push, and that the worker reads the same two field lists.

/** What a push says: the only part the words of an agent or a program may change. */
export interface PushWords {
  title: string;
  /** The catalogue code the title was rendered from. Absent when the title is someone's own words. */
  titleCode?: PushTitleCode;
  titleDetail?: PushTitleDetail;
  body: string;
}

/** Where a push goes and how it behaves. Never built from words. */
export interface PushRoute {
  /** The notification slot: the same tag replaces the notification on it. */
  tag: string;
  /** The push service's collapse topic, for a pane's own slot. Never sent to the device. */
  topic?: string;
  /** The pane a tap opens, and that the worker looks the project picture up by. */
  paneId?: string;
  /** The registry name of the pane's session. Absent for the primary. */
  session?: string;
  /** The crew member the pane lives on. Absent for this machine's own panes. */
  host?: string;
  renotify: boolean;
  /** How many alerts the slot holds: its share of the app icon's count. A number, not a picture. */
  badge: number;
}

/** Every field of a {@link PushWords}. `web/src/lib/push-decision.ts` keeps the same list. */
export const PUSH_WORD_FIELDS = ["title", "titleCode", "titleDetail", "body"] as const satisfies readonly (keyof PushWords)[];

/** Every field of a {@link PushRoute}. `web/src/lib/push-decision.ts` keeps the same list. */
export const PUSH_ROUTE_FIELDS = ["tag", "topic", "paneId", "session", "host", "renotify", "badge"] as const satisfies readonly (keyof PushRoute)[];

/** The fields a picture is drawn from, on the worker: a subset of the route. */
export const PUSH_PICTURE_INPUTS = ["paneId", "host"] as const satisfies readonly (keyof PushRoute)[];

/**
 * Put a herd push together from its words and its route. An absent optional field stays absent
 * (omitted, never `undefined` written out as a key), so a solo payload keeps the shape an older
 * service worker was built against.
 */
export function assemblePushMessage(words: PushWords, route: PushRoute): PushMessage {
  const msg: PushMessage = { title: words.title, body: words.body, tag: route.tag, paneId: route.paneId, renotify: route.renotify, badge: route.badge };
  if (words.titleCode !== undefined) msg.titleCode = words.titleCode;
  if (words.titleDetail !== undefined) msg.titleDetail = words.titleDetail;
  if (route.session !== undefined) msg.session = route.session;
  if (route.host !== undefined) msg.host = route.host;
  if (route.topic !== undefined) msg.topic = route.topic;
  return msg;
}
