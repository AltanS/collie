// THE DOOR'S RECEIPTS FOR KEYS (the local door, ADR 0181).
//
// A send keeps its request id and its receipt on disk (bridge/surface/requests.ts). Keys on the phone's
// path have no id: a retry may press them twice. On the door, `/keys` must name an `id`, and this store
// answers a second request with the same id with the first one's answer, without pressing anything,
// for {@link KEY_RECEIPT_MS}. A request that is still running is joined, not run again.
//
// IN MEMORY, ON PURPOSE, AND THE GAP IS DOCUMENTED: a bridge restart forgets the receipts, so a retry
// after a restart inside those ten minutes presses again (docs/local-door.md). The phone's path does not
// change.

/** How long a keys receipt answers a retry. */
export const KEY_RECEIPT_MS = 10 * 60 * 1000;
/** The most receipts kept; the oldest go first. */
export const KEY_RECEIPT_MAX = 1000;

interface Kept {
  readonly at: number;
  readonly answer: Promise<{ readonly status: number; readonly type: string | null; readonly body: string }>;
}

export class DoorKeyReceipts {
  private readonly kept = new Map<string, Kept>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The answer of the first request with this id, running `press` only when no live receipt holds one. */
  async once(id: string, press: () => Promise<Response>): Promise<Response> {
    this.sweep();
    const held = this.kept.get(id);
    if (held !== undefined) return this.replay(await held.answer);
    const answer = press().then(async (res) => ({ status: res.status, type: res.headers.get("content-type"), body: await res.text() }));
    this.kept.set(id, { at: this.now(), answer });
    try {
      return this.replay(await answer);
    } catch (err) {
      // Nothing was answered, so nothing is kept: the next try with this id runs.
      this.kept.delete(id);
      throw err;
    }
  }

  /** How many receipts are kept: for a test. */
  size(): number {
    return this.kept.size;
  }

  private replay(answer: { status: number; type: string | null; body: string }): Response {
    const headers = new Headers();
    if (answer.type !== null) headers.set("content-type", answer.type);
    return new Response(answer.body, { status: answer.status, headers });
  }

  private sweep(): void {
    const at = this.now();
    for (const [id, kept] of this.kept) {
      if (at - kept.at >= KEY_RECEIPT_MS) this.kept.delete(id);
    }
    while (this.kept.size >= KEY_RECEIPT_MAX) {
      const oldest = this.kept.keys().next().value;
      if (oldest === undefined) break;
      this.kept.delete(oldest);
    }
  }
}
