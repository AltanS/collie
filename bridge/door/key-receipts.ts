// THE DOOR'S RECEIPTS FOR KEYS (the local door, ADR 0181).
//
// A send keeps its request id and its receipt on disk (bridge/surface/requests.ts). Keys on the phone's
// path have no id: a retry may press them twice. On the door, `/keys` must name an `id`, and this store
// answers a second request with the same uid, pane, id and body with the first one's answer, without
// pressing anything, for {@link KEY_RECEIPT_MS}. A request that is still running is joined, not run
// again. The same id with another body is refused (`door.id_reused`), and only a 2xx answer is kept.
//
// IN MEMORY, ON PURPOSE, AND THE GAP IS DOCUMENTED: a bridge restart forgets the receipts, so a retry
// after a restart inside those ten minutes presses again (docs/local-door.md). The phone's path does not
// change.
//
// THE OWNER'S CLIENT SHARES IT (M109 spec 04a, bridge/owner-client.ts): its own instance, keyed on the token's
// id instead of a uid, with its own refusal. The same bound, the same ten minutes, the same restart gap.

import { doorRefusal } from "./refusals.ts";

/** How long a keys receipt answers a retry. */
export const KEY_RECEIPT_MS = 10 * 60 * 1000;
/** The most receipts kept; the oldest go first. */
export const KEY_RECEIPT_MAX = 1000;

/** One keys request as the store keys it: who, which pane, which id, and a digest of the body. */
export interface KeyRequest {
  /** Who asks: the door caller's kernel uid, or `ct:<id>` for the owner's client token (bridge/owner-client.ts). */
  readonly uid: number | string;
  readonly paneId: string;
  readonly id: string;
  readonly body: string;
}

interface Answer {
  readonly status: number;
  readonly type: string | null;
  readonly body: string;
}

interface Kept {
  readonly at: number;
  readonly digest: string;
  readonly answer: Promise<Answer>;
}

/** The store's key: the uid, the pane and the id, so one caller's id never answers for another pane. */
function keyOf(req: KeyRequest): string {
  return JSON.stringify([req.uid, req.paneId, req.id]);
}

function digestOf(body: string): string {
  return new Bun.CryptoHasher("sha256").update(body).digest("hex");
}

export class DoorKeyReceipts {
  private readonly kept = new Map<string, Kept>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly max: number = KEY_RECEIPT_MAX,
    /** The answer to the same id with another body. */
    private readonly reused: () => Response = () => doorRefusal("door.id_reused"),
  ) {}

  /**
   * The answer of the first request with this uid, pane and id, running `press` only when no live
   * receipt holds one. The same id with another body is `409 door.id_reused`. Only a 2xx answer is kept:
   * a refused try (a 409 for a changed prompt, a 404) leaves the id free for the next try.
   */
  async once(req: KeyRequest, press: () => Promise<Response>): Promise<Response> {
    this.sweep();
    const key = keyOf(req);
    const digest = digestOf(req.body);
    const held = this.kept.get(key);
    if (held !== undefined) {
      if (held.digest !== digest) return this.reused();
      return this.replay(await held.answer);
    }
    const answer = press().then(async (res): Promise<Answer> => ({ status: res.status, type: res.headers.get("content-type"), body: await res.text() }));
    this.kept.set(key, { at: this.now(), digest, answer });
    let got: Answer;
    try {
      got = await answer;
    } catch (err) {
      // Nothing was answered, so nothing is kept: the next try with this id runs.
      this.kept.delete(key);
      throw err;
    }
    if (got.status < 200 || got.status > 299) this.kept.delete(key);
    return this.replay(got);
  }

  /** How many receipts are kept: for a test. */
  size(): number {
    return this.kept.size;
  }

  private replay(answer: Answer): Response {
    const headers = new Headers();
    if (answer.type !== null) headers.set("content-type", answer.type);
    return new Response(answer.body, { status: answer.status, headers });
  }

  private sweep(): void {
    const at = this.now();
    for (const [key, kept] of this.kept) {
      if (at - kept.at >= KEY_RECEIPT_MS) this.kept.delete(key);
    }
    while (this.kept.size >= this.max) {
      const oldest = this.kept.keys().next().value;
      if (oldest === undefined) break;
      this.kept.delete(oldest);
    }
  }
}
