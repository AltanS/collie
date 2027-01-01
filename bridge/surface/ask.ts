// Ask v1 (M56 spec 08; the contract is in the M56 README, "Ask", and
// experiments/reader-stability/ARCHITECTURE.md section 3). Every dialog the phone can answer is an
// `Ask` with a single-use id and a content hash. Two parts:
//
//  - `AskBook`: the bridge mints an ask when a read lifts a dialog. The id is bound to the ask's
//    content hash, the pane generation and the literal text of the lifted block, never to the read
//    revision: Herdr reads every pane at revision 0. The same dialog on the same pane keeps its id
//    across polls until the id is spent (answered) or voided (replaced, or gone from the screen past
//    the profile's ask lifetime); after that the same screen gets a new id.
//  - `AskAnswerer`: `POST /api/ask/<id>`. The answer is written to disk before any key. The bridge
//    reads the screen again, lifts the dialog again and requires the same binding; else it refuses
//    `ask_changed`, publishes the new ask with a new id, and the old tap sends nothing. Walk, read
//    back, commit (ADR 0080 stays): the arrows through the key gate, then a read that shows the
//    pointer on the chosen option with the same label, then the commit keys through the gate on that
//    read's revision. A mismatch refuses `ask_mismatch` with no Enter.
//
// Every key leaves through the key gate (key-gate.ts) on a token with origin `person_tap`: the answer
// is a person's tap, bound to the read the bridge checked it on. Receipts go to the same store as the
// send receipts (requests.ts). No harness name lives here (no-harness-names.test.ts scans this folder).

import { randomUUID } from "node:crypto";
import type { MuxGrid, MuxGridRequest, MuxOutcome } from "../mux/types.ts";
import { DIALOG_CONTRACT, dialogModelOf } from "../../web/src/lib/harness/dialog-contract.ts";
import { commitKeysFor, echoNames, shownRows, splitWalk } from "../../web/src/lib/harness/prompt-model.ts";
import { readRows } from "../../web/src/lib/surface/split.ts";
import type { AskReason, AskReceipt, AskReply, Answer, AskOutcome } from "../../web/src/lib/surface/ask.ts";
import { surfaceOfScreen } from "../../web/src/lib/surface/fold.ts";
import { rowText } from "../../web/src/lib/surface/frame.ts";
import { answerEchoOf, askOfLift, hashDialogsAs, liftDialog, readerBlocks, type LiftedDialog } from "../../web/src/lib/surface/lift.ts";
import type { ProfileMatch } from "../../web/src/lib/surface/profile.ts";
import { ANOTHER_SEND, type ReadMark } from "../../web/src/lib/surface/send.ts";
import { askOf, shortHash, type Ask, type Surface } from "../../web/src/lib/surface/surface.ts";
import { redactText } from "../redact.ts";
import type { KeyGate } from "./key-gate.ts";
import type { RowRing, SessionLocks } from "./protocol.ts";
import type { AskRecord, RequestStore } from "./requests.ts";
import type { Held, HoldBook } from "./hold.ts";

/** An ask's lifetime when its profile names none: older than this and off the screen, it is voided. */

/**
 * Hash every ask over the rows the phone reads: masked when this bridge masks its mirror (`redact`,
 * bridge/redact.ts), as they are when it does not. A menu card's tap is answered only under the hash
 * of the dialog the phone lifted from its own rows (lib/dialog-ask.ts), so the two must be taken over
 * the same text (web/src/lib/surface/lift.ts `hashDialogsAs`). Called once at the bridge's start.
 */
export function hashAsksAsThePhoneReads(redact: boolean): void {
  hashDialogsAs(redact ? redactText : null);
}

export const ASK_LIFETIME_MS = 5000;

/** The answer's step bounds, written as (max reads, max ms). */
export const ASK_BOUNDS = {
  check: { reads: 1, ms: 1200 },
  readBack: { reads: 4, ms: 1500 },
  after: { reads: 6, ms: 3000 },
} as const;

/** The pane lock an answer holds at most: the sum of its step bounds. */
export const ASK_LOCK_MS = ASK_BOUNDS.check.ms + ASK_BOUNDS.readBack.ms + ASK_BOUNDS.after.ms;

/** Rows one answer read asks for, as the Send Protocol reads them. */
const ASK_READ_LINES = 120;
/** The gap before the first poll of a step; each later gap doubles. */
const FIRST_GAP_MS = 80;
/** How many ids the book remembers, newest kept. An id it forgot answers `ask_unknown`. */
const BOOK_SIZE = 512;

/**
 * The binding an ask id is minted for: the pane generation, the content hash and the dialog block's
 * literal text, from its top edge to the footer. Never the rows above the dialog. A dialog with no
 * edge binds to its hash alone, and the answer refuses every tap on it (see `steps`).
 */
export function askBinding(generation: string, dialog: LiftedDialog): string {
  return shortHash(`${generation}\n${dialog.hash}\n${dialog.region ?? ""}`);
}

/** {@link askBinding} by the rows a side panel beside the dialog does not move (`shownRows`). */
function shownBinding(generation: string, dialog: LiftedDialog): string {
  return shortHash(`${generation}\n${dialog.shownHash}\n${shownRows(dialog.region ?? "")}`);
}

/**
 * Whether `dialog` is the one `entry` was minted for: the same binding, or, once a side panel stood
 * beside it on either reading, the same one by the rows a panel does not move. A panel that opens or
 * closes between two reads is no change of the dialog. An ask no panel stood beside keeps the exact check.
 */
function boundTo(entry: AskEntry, generation: string, dialog: LiftedDialog): boolean {
  if (askBinding(generation, dialog) === entry.binding) return true;
  return (entry.besidePanel || dialog.besidePanel) && shownBinding(generation, dialog) === entry.shownBinding;
}

/**
 * The detail of an answer whose committing keys the multiplexer did not confirm in time, and whose
 * dialog still shows after them. The keys may still land, so they are never sent again (MuxRefusal,
 * `unconfirmed`): the receipt says `unknown`, never a failure.
 */
/** A check read the multiplexer marked partial, twice (M100 spec 03): nothing was sent. */
export const PARTIAL_ASK_READ = "The terminal says rows may be missing from the screen it reads, so Collie cannot see the dialog whole. Nothing was sent. Tap again.";

/** A check read that failed twice, on a pane the multiplexer does not call gone (M100 spec 03): nothing was sent. */
export const FAILED_ASK_READ = "The screen could not be read, so Collie cannot see the dialog. Nothing was sent. Tap again.";

export const UNCONFIRMED_COMMIT_DETAIL = "The keys were not confirmed in time and the dialog still shows. They may still arrive, so Collie did not send them again.";

/** The detail of a commit after which the dialog did not show the tap's answer: it still shows, or it closed on another answer. */
export const ANSWER_NOT_SHOWN_DETAIL = "The keys went out, but the dialog did not show it was answered.";

/** The detail of a walk whose arrows were not confirmed in time and whose highlight did not reach the choice. */
export const UNCONFIRMED_WALK_DETAIL = "The arrow keys were not confirmed in time and the highlight did not reach your choice, so Enter was not sent. Check the screen before you tap again.";

/** The detail of a refused tap on a dialog whose top edge Collie did not find. */
export const NO_EDGE_DETAIL = "Collie did not find the top edge of this dialog, so it does not answer it from here. Use the screen and the keys.";

/** The lifetime an ask on this harness gets: its profile's, else the default. */
export function askLifetimeOf(match: ProfileMatch | null): number {
  return match?.profile.ask?.lifetimeMs ?? ASK_LIFETIME_MS;
}

type EntryState = "live" | "spent" | "voided";

/** One minted ask and what it is bound to. */
export interface AskEntry {
  /** Its hash becomes the dialog's `shownHash` once a side panel stood beside it. */
  ask: Ask;
  /** Every hash the ask went out under: a phone may still hold the one before a panel opened. */
  readonly hashes: Set<string>;
  readonly paneId: string;
  readonly generation: string;
  readonly binding: string;
  readonly shownBinding: string;
  /** A side panel stood beside the dialog on one read at least. */
  besidePanel: boolean;
  readonly mintedAt: number;
  readonly lifetimeMs: number;
  state: EntryState;
}

/**
 * The bridge's single-use ask ids, one book per session. The poll's Surface, the Send Protocol's reads
 * and the answerer all lift through it, so the id on the phone is the id the answer route knows.
 */
export class AskBook {
  private readonly byId = new Map<string, AskEntry>();
  private readonly current = new Map<string, string>();
  private serial = 0;

  /** The session's hook-held permissions (M56 spec 12), when the bridge takes holds. */
  holds: HoldBook | null = null;

  constructor(
    private readonly now: () => number = () => Date.now(),
    /** Random per book, so a restart never mints an id a stored receipt already holds. */
    private readonly salt: string = randomUUID(),
  ) {}

  /**
   * Take the session's holds. Every read of a pane with a live hold then publishes the hook ask, and
   * a hold that opens voids the pane's keys ask, so a tap on it can never send a key into the dialog.
   */
  attachHolds(holds: HoldBook): void {
    this.holds = holds;
    holds.voidKeysAsk = (paneId) => this.voidPane(paneId);
  }

  /** The pane's live keys ask is voided: a tap on its id answers `ask_gone`. */
  voidPane(paneId: string): void {
    const live = this.liveEntry(paneId);
    if (live !== null) live.state = "voided";
  }

  /**
   * One read of a pane lifted `dialog` (or nothing): the ask with its id. The same binding on a live
   * entry keeps the id, and so does a side panel that opened or closed beside it (`boundTo`); any other dialog voids the live entry and mints a new id; a spent or voided
   * entry never comes back. With nothing lifted, a live ask older than its lifetime is voided; a
   * younger one is kept, since one read can miss a dialog that is still up.
   */
  publish(paneId: string, generation: string, dialog: LiftedDialog | null, lifetimeMs: number = ASK_LIFETIME_MS): Ask | null {
    // A live hook hold owns the pane's ask (M56 spec 12). It returns null when this read ended it:
    // the screen's dialog then gets a keys ask with a new id below.
    if (this.holds?.live(paneId) === true) {
      const held = this.holds.claim(paneId, generation, dialog);
      if (held !== null) return held;
    }
    const now = this.now();
    const live = this.liveEntry(paneId);
    if (dialog === null) {
      if (live !== null && now - live.mintedAt > live.lifetimeMs) live.state = "voided";
      return null;
    }
    const binding = askBinding(generation, dialog);
    if (live !== null && boundTo(live, generation, dialog)) {
      if (dialog.besidePanel && !live.besidePanel) {
        live.besidePanel = true;
        live.ask = { ...live.ask, hash: dialog.shownHash };
        live.hashes.add(dialog.shownHash);
      }
      return live.ask;
    }
    if (live !== null) live.state = "voided";
    this.serial++;
    const id = `ask-${shortHash(`${this.salt}\n${String(this.serial)}\n${binding}`)}`;
    const entry: AskEntry = {
      ask: askOfLift(dialog, id),
      hashes: new Set([dialog.hash]),
      paneId,
      generation,
      binding,
      shownBinding: shownBinding(generation, dialog),
      besidePanel: dialog.besidePanel,
      mintedAt: now,
      lifetimeMs,
      state: "live",
    };
    this.byId.set(id, entry);
    this.current.set(paneId, id);
    while (this.byId.size > BOOK_SIZE) {
      const oldest = this.byId.keys().next().value;
      if (oldest === undefined) break;
      this.byId.delete(oldest);
    }
    return entry.ask;
  }

  /** The entry an id names, or undefined when the book never minted it or forgot it. */
  entry(id: string): AskEntry | undefined {
    return this.byId.get(id);
  }

  /** The pane's live ask, or null. */
  currentAsk(paneId: string): Ask | null {
    return this.liveEntry(paneId)?.ask ?? null;
  }

  private liveEntry(paneId: string): AskEntry | null {
    const id = this.current.get(paneId);
    const entry = id === undefined ? undefined : this.byId.get(id);
    return entry !== undefined && entry.state === "live" ? entry : null;
  }

  /** An answer took the id: it is never live again. */
  spend(id: string): void {
    const entry = this.byId.get(id);
    if (entry !== undefined && entry.state === "live") entry.state = "spent";
  }

  /** The id's dialog is gone or replaced. */
  void(id: string): void {
    const entry = this.byId.get(id);
    if (entry !== undefined && entry.state !== "spent") entry.state = "voided";
  }
}

// ── Plans ──────────────────────────────────────────────────────────────────────────────────────

/** How one option is answered: the walk's arrows (maybe none), then the commit keys. */
export interface AskPlan {
  readonly walk: readonly string[];
  readonly commit: readonly string[];
  readonly label: string;
  /** The answer the harness echoes once the dialog closes on this option (`PromptOption.echo`), when its reader names one. */
  readonly echo?: string;
}

/**
 * The keys of option `index` on the lifted dialog, or null when the bridge does not send it: a dialog
 * whose text field has focus (keys would be typed into it), and the kinds whose answer is a multi-step
 * flow (the preview note, the multi-select toggles and Submit walk), which keep their guarded path on
 * the phone. A plan is the option's own keys as the grammar built them (ADR 0080 point 5): a walk
 * splits into arrows and the commit; a pointed row's commit is the contract's `commitKeysFor`.
 */
export function planFor(dialog: LiftedDialog, index: number): AskPlan | null {
  const block = dialog.block;
  switch (dialog.blockKind) {
    case "prompt-select": {
      const m = dialogModelOf(block, "prompt-select");
      const option = m?.options[index];
      if (m === null || m === undefined || option === undefined || m.feedback?.focused === true) return null;
      const split = splitWalk(option.keys);
      const echo = option.echo === undefined ? {} : { echo: option.echo };
      if (split === null) return { walk: [], commit: option.keys, label: option.label, ...echo };
      return { walk: split.walk, commit: commitKeysFor(m, index), label: option.label, ...echo };
    }
    case "wizard": {
      const m = dialogModelOf(block, "wizard");
      if (m === null || m.phase !== "question" || m.field?.focused === true) return null;
      const option = m.options[index];
      if (option === undefined) return null;
      const split = splitWalk(option.keys);
      return split === null ? { walk: [], commit: option.keys, label: option.label } : { walk: split.walk, commit: split.commit, label: option.label };
    }
    case "menu": {
      const m = dialogModelOf(block, "menu");
      const action = m?.actions[index];
      if (action === undefined || action.keys.length === 0) return null;
      return { walk: [], commit: action.keys, label: action.label };
    }
    case "preview-select":
    case "multi-select":
    case "unread-dialog":
      return null;
  }
}

/** The navigation keys of a profile: the arrows, the confirm key and the cancel key. */
export type NavigationKeys = ProfileMatch["profile"]["keys"]["navigation"];

/**
 * A plan's keys in the harness's own names: the readers write the walk and the commit in the generic
 * names (`Up`, `Down`, `Enter`, `Escape`), and the profile's `keys.navigation` says which key each one
 * is on this harness. Any other key (a digit, a letter shortcut) stays as the reader wrote it. With no
 * profile the plan is sent as written.
 */
export function planKeysFor(plan: AskPlan, navigation: NavigationKeys | null): AskPlan {
  if (navigation === null) return plan;
  const named = new Map([
    ["Up", navigation.up],
    ["Down", navigation.down],
    ["Enter", navigation.confirm],
    ["Escape", navigation.cancel],
  ]);
  const map = (keys: readonly string[]): string[] => keys.map((key) => named.get(key) ?? key);
  return { ...plan, walk: map(plan.walk), commit: map(plan.commit) };
}

/** Whether two lifts of one screen show the same content: by hash, or by the hash a side panel beside one of them does not move. */
function sameHash(a: LiftedDialog, b: LiftedDialog): boolean {
  return a.hash === b.hash || ((a.besidePanel || b.besidePanel) && a.shownHash === b.shownHash);
}

/** Whether two lifts are the same dialog, by the contract's identity (the pointer may have moved). */
export function sameDialog(a: LiftedDialog, b: LiftedDialog): boolean {
  if (a.blockKind !== b.blockKind) return false;
  switch (a.blockKind) {
    case "prompt-select": {
      const [x, y] = [dialogModelOf(a.block, "prompt-select"), dialogModelOf(b.block, "prompt-select")];
      return x !== null && y !== null && DIALOG_CONTRACT["prompt-select"].identity(x, y);
    }
    case "wizard": {
      const [x, y] = [dialogModelOf(a.block, "wizard"), dialogModelOf(b.block, "wizard")];
      return x !== null && y !== null && DIALOG_CONTRACT.wizard.identity(x, y);
    }
    case "menu": {
      const [x, y] = [dialogModelOf(a.block, "menu"), dialogModelOf(b.block, "menu")];
      return x !== null && y !== null && DIALOG_CONTRACT.menu.identity(x, y);
    }
    case "preview-select": {
      const [x, y] = [dialogModelOf(a.block, "preview-select"), dialogModelOf(b.block, "preview-select")];
      return x !== null && y !== null && DIALOG_CONTRACT["preview-select"].identity(x, y);
    }
    case "multi-select": {
      const [x, y] = [dialogModelOf(a.block, "multi-select"), dialogModelOf(b.block, "multi-select")];
      return x !== null && y !== null && DIALOG_CONTRACT["multi-select"].identity(x, y);
    }
    case "unread-dialog":
      return false;
  }
}

/**
 * The read back: the highlighted row is option `index` with the chosen label, which the grammar
 * says by giving that row a plan with no walk left (the pointer stands on it, ADR 0080).
 */
export function pointerOn(dialog: LiftedDialog, index: number, label: string): boolean {
  const options =
    dialog.blockKind === "prompt-select"
      ? dialogModelOf(dialog.block, "prompt-select")?.options
      : dialog.blockKind === "wizard"
        ? (() => {
            const m = dialogModelOf(dialog.block, "wizard");
            return m !== null && m.phase === "question" ? m.options : undefined;
          })()
        : undefined;
  const option = options?.[index];
  if (option === undefined || option.label !== label) return false;
  const split = splitWalk(option.keys);
  return split !== null && split.walk.length === 0;
}

// ── The answer ─────────────────────────────────────────────────────────────────────────────────

/** What the answerer needs of a multiplexer besides keys (which only the gate sends). */
export interface AskMux {
  readGrid(paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>>;
}

/** The pane an answer is for, as the bridge's own snapshot names it. */
export interface AskTarget {
  readonly session: string;
  readonly paneId: string;
  readonly harness: string;
}

export interface AskDeps {
  readonly mux: AskMux;
  readonly gate: KeyGate;
  readonly store: RequestStore;
  readonly locks: SessionLocks;
  readonly book: AskBook;
  readonly ring?: RowRing;
  /** The harness's profile; with `paneId`, at the version of the pane's own program when the bridge can see it (SendDeps.profile). */
  readonly profile: (harness: string, paneId?: string) => Promise<ProfileMatch | null>;
  readonly generation: (paneId: string) => string | null;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Where a refused tap is told, one line each. Defaults to `console.log`. */
  readonly log?: (line: string) => void;
}

/** One read as the answerer sees it. */
interface AskSnap {
  readonly revision: number;
  readonly gateRevision: number;
  readonly hash: string;
  /** The rows as text, for the hold's evidence line. Never stored. */
  readonly texts: readonly string[];
  readonly dialog: LiftedDialog | null;
  /** The answer the newest closed dialog echoes at the tail (`answerEchoOf`); null when none is read. */
  readonly echo: string | null;
  readonly surface: Surface;
}

interface AskRun {
  readonly answer: Answer;
  readonly target: AskTarget;
  readonly record: AskRecord;
  readonly entry: AskEntry | undefined;
  readonly match: ProfileMatch | null;
  readonly lockKey: string;
  readonly deadline: number;
  readonly marks: { check: AskSnap | null; readBack: AskSnap | null; after: AskSnap | null };
  readonly keys: string[];
  /** The steps whose keys left and the multiplexer did not confirm in time: they may still land. */
  readonly unconfirmed: Set<"walk" | "commit">;
  /** The newest read came back marked partial (`MuxGrid.partial`) and was taken as no read. */
  partialRead?: boolean;
  /** The newest read failed because the multiplexer says the pane is gone. */
  readGone?: boolean;
}

class AskEnded extends Error {
  constructor(
    readonly outcome: AskOutcome,
    readonly reason: AskReason | undefined,
    readonly extra: { detail?: string; snap?: AskSnap | null; ask?: Ask | null } = {},
  ) {
    super(`${outcome}${reason === undefined ? "" : `(${reason})`}`);
  }
}

function markOf(snap: AskSnap | null): ReadMark | null {
  return snap === null ? null : { revision: snap.revision, hash: snap.hash };
}

/** The sentence a refusal carries for the person, or undefined when the step names its own. */
function sentenceOf(reason: AskReason): string | undefined {
  switch (reason) {
    case "ask_unknown":
      return "Collie does not know this dialog any more. Check the screen and tap again.";
    case "ask_answered":
      return "This dialog was already answered with another choice.";
    case "ask_changed":
      return "The dialog changed since you looked. Nothing was sent; check the new one.";
    case "ask_gone":
      return "This dialog is gone from the screen. Nothing was sent.";
    case "ask_desk":
      return "The desk answered first. Collie did not use your tap.";
    case "ask_mismatch":
      return "The highlight did not reach your choice, so Enter was not sent.";
    case "no_plan":
      return "Collie does not answer this choice from here. Use the screen and the keys.";
    case "busy":
      return ANOTHER_SEND;
    case "pane_gone":
      return "The pane holds another program now, or cannot be read.";
    default:
      return undefined;
  }
}

export class AskAnswerer {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly inFlight = new Map<string, Promise<AskReply>>();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: AskDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.log = deps.log ?? ((line) => console.log(line));
  }

  /** The receipt an answer that never settled gets after a restart (RequestStore.recoverAsks). */
  static crashReceipt(record: AskRecord): AskReceipt {
    return {
      askId: record.id,
      session: record.session,
      paneId: record.paneId,
      paneGeneration: record.paneGeneration,
      harness: "-",
      kind: "permission",
      hash: record.hash,
      optionId: record.optionId,
      origin: "person_tap",
      check: null,
      readBack: null,
      after: null,
      keys: [],
      outcome: "unknown",
      reason: "crash",
    };
  }

  /**
   * One answer, start to receipt. Never throws for a pane's state; every end is a reply. A refused tap
   * leaves one log line with the ask id, the pane and the reason, so a refusal the phone showed can be
   * found in the bridge's log (M78 spec 03: a `no_plan` refusal left none).
   */
  async handle(answer: Answer, target: AskTarget): Promise<AskReply> {
    const reply = await this.answerOnce(answer, target);
    const { receipt } = reply;
    if (receipt?.outcome === "refused" && reply.replayed !== true) {
      const detail = reply.detail === undefined ? "" : `: ${reply.detail}`;
      this.log(`[ask] ${receipt.askId} on pane ${receipt.paneId} refused (${receipt.reason ?? "no reason"})${detail}`);
    }
    return reply;
  }

  private async answerOnce(answer: Answer, target: AskTarget): Promise<AskReply> {
    const running = this.inFlight.get(answer.askId);
    if (running !== undefined) {
      await running;
      return this.answerOnce(answer, target);
    }
    // A hook-held permission (M56 spec 12) is answered through its hook. It never reaches the keys.
    const held = this.deps.book.holds?.byAskId(answer.askId);
    if (held !== undefined && held.paneId === target.paneId) {
      const work = this.answerHold(answer, target, held);
      this.inFlight.set(answer.askId, work);
      try {
        return await work;
      } finally {
        this.inFlight.delete(answer.askId);
      }
    }
    const entry = this.deps.book.entry(answer.askId);
    const stored = this.deps.store.getAsk(answer.askId);
    if (stored === null && (entry === undefined || entry.paneId !== target.paneId)) {
      // Never minted here (or forgotten after a restart): nothing is stored under an id the bridge
      // does not know. The pane's live ask, if any, rides along so the phone draws the new card.
      const ask = this.deps.book.currentAsk(target.paneId);
      const receipt = this.bareReceipt(answer, target, null, "-", "refused", "ask_unknown", []);
      return ask === null ? { receipt, detail: sentenceOf("ask_unknown")! } : { receipt, ask, detail: sentenceOf("ask_unknown")! };
    }
    const accepted = this.deps.store.acceptAsk({
      id: answer.askId,
      session: target.session,
      paneId: target.paneId,
      paneGeneration: entry?.generation ?? stored?.paneGeneration ?? "-",
      hash: answer.hash,
      optionId: answer.optionId,
    });
    if (accepted.kind === "answered") {
      // The id is spent, so the phone must not tap it again: the dialog on the screen now, if any,
      // rides along under its own new id (a look, no key).
      const receipt = this.bareReceipt(answer, target, entry ?? null, accepted.record.paneGeneration, "refused", "ask_answered", []);
      const ask = await this.look(target, entry?.generation ?? accepted.record.paneGeneration);
      return ask === null ? { receipt, detail: sentenceOf("ask_answered")! } : { receipt, ask, detail: sentenceOf("ask_answered")! };
    }
    if (accepted.kind === "replay") {
      const kept = accepted.record.receipt;
      if (kept !== undefined) return { receipt: kept, replayed: true };
      // Unsettled and not running here: the bridge died while it ran. It ends unknown now.
      const receipt = { ...AskAnswerer.crashReceipt(accepted.record), harness: target.harness };
      this.deps.store.settleAsk(answer.askId, receipt);
      return { receipt, replayed: true, detail: "The bridge restarted during this answer, so Collie cannot say whether it went out. Check the screen." };
    }
    if (entry !== undefined) {
      if (entry.state === "voided") this.deps.book.void(answer.askId);
      else this.deps.book.spend(answer.askId);
    }
    const work = this.run(answer, target, accepted.record, entry);
    this.inFlight.set(answer.askId, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(answer.askId);
    }
  }

  // ── A hook-held permission (M56 spec 12) ──

  /**
   * One tap on a hook-held ask. No key is sent on any path: the gate is never asked. The answer is
   * stored before the decision, single use like a keys answer. The decision goes to the hook only
   * when the id is the hold's live one, the hash matches, the option names a decision, and the
   * dialog the ask was read from is still on the screen. Else the reply says why, and a hash mismatch
   * releases the hook with no decision.
   */
  private async answerHold(answer: Answer, target: AskTarget, held: Held): Promise<AskReply> {
    const holds = this.deps.book.holds!;
    // A hold with no adopted dialog takes a tap only from its own hold card. A screen card shows
    // another dialog then, or none; its tap must never become a decision for this request. Refused
    // before the id is taken, so the hold card can still answer.
    if (held.state === "held" && held.dialog === null && answer.via !== "hold-card") {
      return this.holdReply(answer, target, held, "refused", "ask_changed", null, {
        ask: await this.look(target, held.generation),
        detail: "That card shows another dialog. Collie did not use your tap.",
      });
    }
    // An option the hook cannot state is refused before the id is taken: nothing happened, so the
    // same card stays answerable with Yes or No. Found in the lab: the refusal had spent the id.
    const live = held.state === "held" && held.ask !== null && held.ask.id === answer.askId && held.ask.hash === answer.hash ? held.ask : null;
    if (live !== null) {
      const at = live.options.findIndex((option) => option.id === answer.optionId);
      if (at < 0 || (held.decisions[at] ?? null) === null) {
        return this.holdReply(answer, target, held, "refused", "no_plan", null, { detail: "The hook answers Yes or No only. Use the screen and the keys for this choice." });
      }
    }
    const accepted = this.deps.store.acceptAsk({
      id: answer.askId,
      session: target.session,
      paneId: target.paneId,
      paneGeneration: held.generation,
      hash: answer.hash,
      optionId: answer.optionId,
    });
    if (accepted.kind === "answered") {
      return this.holdReply(answer, target, held, "refused", "ask_answered", null, { ask: held.state === "held" ? held.ask : await this.look(target, held.generation) });
    }
    if (accepted.kind === "replay") {
      const kept = accepted.record.receipt;
      if (kept !== undefined) return { receipt: kept, replayed: true };
      const receipt: AskReceipt = { ...AskAnswerer.crashReceipt(accepted.record), harness: target.harness, channel: "hook" };
      this.deps.store.settleAsk(answer.askId, receipt);
      return { receipt, replayed: true, detail: "The bridge restarted during this answer. Check the screen." };
    }
    if (held.state === "ended" || held.state === "sent") {
      const first = held.outcome === "desk" || held.outcome === "elsewhere";
      if (first) return this.holdReply(answer, target, held, "refused", "ask_desk", null, { detail: held.outcome === "elsewhere" ? "Another Collie answered. Collie did not use your tap." : undefined });
      if (held.state === "sent") return this.holdReply(answer, target, held, "refused", "ask_answered", null, {});
      return this.holdReply(answer, target, held, "refused", "ask_gone", null, { ask: await this.look(target, held.generation), detail: "Collie let the hook go. The dialog on the screen is a new card." });
    }
    const ask = held.ask;
    if (ask === null || ask.id !== answer.askId) {
      // An id this hold replaced (its labels came from the screen a moment later): the same request,
      // so the hook stays held, and the reply carries the live ask.
      return this.holdReply(answer, target, held, "refused", "ask_changed", null, { ask });
    }
    if (held.state !== "held") return this.holdReply(answer, target, held, "refused", "busy", null, {});
    if (answer.hash !== ask.hash) {
      holds.end(held, "mismatch");
      return this.holdReply(answer, target, held, "refused", "ask_changed", null, {
        ask: await this.look(target, held.generation),
        detail: "The request changed since you looked. Collie let the hook go. Check the dialog on the screen.",
      });
    }
    const index = ask.options.findIndex((option) => option.id === answer.optionId);
    const decision = index < 0 ? null : (held.decisions[index] ?? null);
    if (decision === null) {
      return this.holdReply(answer, target, held, "refused", "no_plan", null, { detail: "The hook answers Yes or No only. Use the screen and the keys for this choice." });
    }

    const lockKey = `${target.session}\u0000${target.paneId}`;
    const deadline = this.now() + ASK_LOCK_MS;
    if (!this.deps.locks.acquire(lockKey, answer.askId, deadline, this.now())) {
      return this.holdReply(answer, target, held, "refused", "busy", null, {});
    }
    held.state = "answering";
    const state: AskRun = {
      answer,
      target,
      record: accepted.record,
      entry: undefined,
      match: await this.deps.profile(target.harness, target.paneId),
      lockKey,
      deadline,
      marks: { check: null, readBack: null, after: null },
      keys: [],
      unconfirmed: new Set(),
    };
    try {
      if (held.dialog !== null) {
        // The dialog the ask was read from must still be on the screen: else the desk answered.
        const check = await this.wholeRead(state, "check", ASK_BOUNDS.check.ms).catch(() => null);
        state.marks.check = check;
        // A read the multiplexer marked partial, twice, proves nothing about the dialog: the hook stays held.
        if (check === null && state.partialRead === true) {
          return this.holdReply(answer, target, held, "refused", "unreadable", state, { detail: PARTIAL_ASK_READ });
        }
        if (check === null || check.dialog === null || !sameDialog(held.dialog, check.dialog)) {
          holds.end(held, "desk");
          return this.holdReply(answer, target, held, "refused", "ask_desk", state, {});
        }
        state.marks.readBack = check;
      }
      if (!holds.decide(held, decision)) {
        return this.holdReply(answer, target, held, "refused", "ask_gone", state, { ask: await this.look(target, held.generation), detail: "The hook stopped before your tap reached it. The dialog on the screen is a new card." });
      }
      if (held.dialog === null) {
        // No dialog on the screen (a subagent's request): the hook took the decision. The tool edge
        // or the hold's own note ends the Sent card.
        holds.settle(held, "phone");
        return this.holdReply(answer, target, held, "sent", undefined, state, {}, decision);
      }
      // Only a line that is new since the check read counts: an older turn's line may still show
      // above the dialog. Found in the lab: the line of an earlier allow read as this answer's.
      const decided = new RegExp(decision === "allow" ? held.profile.decidedLine : held.profile.deniedLine, "u");
      const countOf = (texts: readonly string[]): number => texts.filter((row) => decided.test(row)).length;
      const before = state.marks.check === null ? 0 : countOf(state.marks.check.texts);
      let sawLine = false;
      // The tool edge of this very call is proof of an allow too (it settles the hold as phone). Claude
      // Code draws one hook line for a group of calls, so a second call of a group adds no line. Found
      // in the lab. A tool edge after a deny is proof of the desk (it settles the hold as desk).
      const edgeAllowed = (): boolean => held.outcome === "phone" && decision === "allow";
      const after = await this.poll(state, "after", ASK_BOUNDS.after, (snap) => {
        if (countOf(snap.texts) > before || edgeAllowed()) {
          sawLine = true;
          return "pass";
        }
        return held.outcome === "desk" ? "pass" : "wait";
      }).catch(() => ({ snap: null, verdict: "wait" as const }));
      state.marks.after = after.snap;
      if (held.outcome === "desk") {
        return this.holdReply(answer, target, held, "refused", "ask_desk", state, { detail: "The desk answered first. Collie did not use your answer." }, decision);
      }
      if (sawLine || edgeAllowed()) {
        holds.settle(held, "phone");
        return this.holdReply(answer, target, held, "sent", undefined, state, {}, decision);
      }
      if (after.snap !== null && (after.snap.dialog === null || !sameDialog(held.dialog, after.snap.dialog))) {
        // The dialog closed with no line from the hook: the desk's key landed first, and the
        // harness ignored the hook's answer. The phone's answer is void, and the reply says so.
        holds.settle(held, "desk");
        return this.holdReply(answer, target, held, "refused", "ask_desk", state, { detail: "The desk answered first. Collie did not use your answer." }, decision);
      }
      return this.holdReply(answer, target, held, "unknown", "no_evidence", state, { detail: "Your answer went to the hook, but the screen did not show it yet." }, decision);
    } finally {
      this.deps.locks.release(lockKey, answer.askId);
    }
  }

  private holdReply(
    answer: Answer,
    target: AskTarget,
    held: Held,
    outcome: AskOutcome,
    reason: AskReason | undefined,
    state: AskRun | null,
    extra: { ask?: Ask | null; detail?: string | undefined },
    decision?: "allow" | "deny",
  ): AskReply {
    const base: AskReceipt = {
      askId: answer.askId,
      session: target.session,
      paneId: target.paneId,
      paneGeneration: held.generation,
      harness: target.harness,
      kind: "permission",
      hash: held.ask?.hash ?? answer.hash,
      optionId: answer.optionId,
      origin: "person_tap",
      check: markOf(state?.marks.check ?? null),
      readBack: markOf(state?.marks.readBack ?? null),
      after: markOf(state?.marks.after ?? null),
      keys: [],
      outcome,
      channel: "hook",
    };
    const withReason: AskReceipt = reason === undefined ? base : { ...base, reason };
    const receipt: AskReceipt = decision === undefined ? withReason : { ...withReason, decision };
    this.deps.store.settleAsk(answer.askId, receipt);
    let reply: AskReply = { receipt };
    const detail = extra.detail ?? (reason === undefined ? undefined : sentenceOf(reason));
    if (detail !== undefined) reply = { ...reply, detail };
    const snap = state?.marks.after ?? state?.marks.check ?? null;
    if (snap !== null) reply = { ...reply, surface: snap.surface };
    if (extra.ask !== undefined && extra.ask !== null) reply = { ...reply, ask: extra.ask };
    return reply;
  }

  private bareReceipt(answer: Answer, target: AskTarget, entry: AskEntry | null, generation: string, outcome: AskOutcome, reason: AskReason | undefined, keys: readonly string[]): AskReceipt {
    const base: AskReceipt = {
      askId: answer.askId,
      session: target.session,
      paneId: target.paneId,
      paneGeneration: entry?.generation ?? generation,
      harness: target.harness,
      kind: entry?.ask.kind ?? "permission",
      hash: entry?.ask.hash ?? answer.hash,
      optionId: answer.optionId,
      origin: "person_tap",
      check: null,
      readBack: null,
      after: null,
      keys: [...keys],
      outcome,
    };
    return reason === undefined ? base : { ...base, reason };
  }

  private async run(answer: Answer, target: AskTarget, record: AskRecord, entry: AskEntry | undefined): Promise<AskReply> {
    const match = await this.deps.profile(target.harness, target.paneId);
    const state: AskRun = {
      answer,
      target,
      record,
      entry,
      match,
      lockKey: `${target.session}\u0000${target.paneId}`,
      deadline: record.acceptedAt + ASK_LOCK_MS,
      marks: { check: null, readBack: null, after: null },
      keys: [],
      unconfirmed: new Set(),
    };
    const { locks } = this.deps;
    if (!locks.acquire(state.lockKey, record.id, state.deadline, this.now())) {
      return this.settle(state, new AskEnded("refused", "busy"));
    }
    try {
      await this.steps(state);
      return this.settle(state, new AskEnded("sent", undefined));
    } catch (err) {
      if (err instanceof AskEnded) return this.settle(state, err);
      throw err;
    } finally {
      locks.release(state.lockKey, record.id);
    }
  }

  private settle(state: AskRun, end: AskEnded): AskReply {
    const { answer, target, entry } = state;
    const base = this.bareReceipt(answer, target, entry ?? null, state.record.paneGeneration, end.outcome, end.reason, state.keys);
    const receipt: AskReceipt = { ...base, check: markOf(state.marks.check), readBack: markOf(state.marks.readBack), after: markOf(state.marks.after) };
    this.deps.store.settleAsk(answer.askId, receipt);
    let reply: AskReply = { receipt };
    const detail = end.extra.detail ?? (end.reason === undefined ? undefined : sentenceOf(end.reason));
    if (detail !== undefined) reply = { ...reply, detail };
    const snap = end.extra.snap ?? state.marks.after ?? state.marks.readBack ?? state.marks.check;
    if (snap !== null && snap !== undefined) reply = { ...reply, surface: snap.surface };
    if (end.extra.ask !== undefined && end.extra.ask !== null) reply = { ...reply, ask: end.extra.ask };
    return reply;
  }

  private generationOf(state: AskRun): string {
    return state.entry?.generation ?? state.record.paneGeneration;
  }

  // ── The steps ──

  private async steps(state: AskRun): Promise<void> {
    const { answer, entry, target } = state;
    if (entry === undefined) throw new AskEnded("refused", "ask_gone");
    if (entry.state === "voided") {
      // Voided is not always gone: a newer read minted another ask when the dialog CHANGED (an
      // arrow moved the highlight a moment before the tap). The reply then carries the screen's ask,
      // so the phone redraws the card and the next tap uses the new id. "Gone" told it the dialog
      // had closed while it was still up (the /model picker, 2026-10-17).
      const replaced = await this.look(target, entry.generation);
      if (replaced !== null && replaced.id !== answer.askId) throw new AskEnded("refused", "ask_changed", { ask: replaced });
      throw new AskEnded("refused", "ask_gone");
    }
    if (!entry.hashes.has(answer.hash)) {
      // Not the dialog the id was minted for. The id is spent by now, so the reply carries the
      // screen's ask under a new id (a look, no key), or the phone would tap the spent id again.
      throw new AskEnded("refused", "ask_changed", { ask: await this.look(target, entry.generation) });
    }
    const index = entry.ask.options.findIndex((option) => option.id === answer.optionId);
    if (index < 0) throw new AskEnded("refused", "no_plan", { detail: "This dialog has no such option." });
    if (this.deps.generation(target.paneId) !== entry.generation) throw new AskEnded("refused", "pane_gone");

    // The check: a fresh read, the dialog lifted again, the same binding. Before any key.
    const check = await this.readOnce(state, "check", ASK_BOUNDS.check.ms);
    state.marks.check = check;
    if (check.dialog === null) {
      this.deps.book.void(answer.askId);
      throw new AskEnded("refused", "ask_gone");
    }
    // No edge, no binding: a tap is refused, never bound to the rows above the dialog instead.
    if (check.dialog.region === null) throw new AskEnded("refused", "no_plan", { detail: NO_EDGE_DETAIL });
    if (!boundTo(entry, this.generationOf(state), check.dialog)) {
      throw new AskEnded("refused", "ask_changed", { ask: askOf(check.surface.modal) });
    }
    const read = planFor(check.dialog, index);
    if (read === null || read.label !== entry.ask.options[index]!.label) throw new AskEnded("refused", "no_plan");
    // Walk, read back, commit, in the keys the profile names for this harness.
    const plan = planKeysFor(read, state.match?.profile.keys.navigation ?? null);

    let bound = check;
    if (plan.walk.length > 0) {
      await this.keys(state, plan.walk, check, "walk");
      const back = await this.poll(state, "readBack", ASK_BOUNDS.readBack, (snap) => {
        if (snap.dialog === null) return "wait";
        if (!sameDialog(check.dialog!, snap.dialog)) return "fail";
        return pointerOn(snap.dialog, index, plan.label) ? "pass" : "wait";
      });
      state.marks.readBack = back.snap;
      if (back.verdict !== "pass" || back.snap === null) {
        const ask = back.snap === null ? null : askOf(back.snap.surface.modal);
        if (state.unconfirmed.has("walk")) throw new AskEnded("refused", "ask_mismatch", { snap: back.snap, ask, detail: UNCONFIRMED_WALK_DETAIL });
        throw new AskEnded("refused", "ask_mismatch", { snap: back.snap, ask });
      }
      bound = back.snap;
    } else {
      // No walk: the check read is the read the commit is bound to. A pointed row's plan has no walk
      // only while the pointer stands on it, so this read already shows the highlight on the option.
      state.marks.readBack = check;
    }

    // A hold that did not adopt this dialog loses its hook to this commit: its note then says so.
    this.deps.book.holds?.keysCommitting(state.target.paneId);
    await this.keys(state, plan.commit, bound, "commit");

    // The dialog closed or changed is the evidence. A harness that echoes the answer it took (the option
    // carries `echo`) must echo the tap: the read goes on while the dialog is gone and the echo is not the
    // tap's yet, because the harness may draw it a frame after the dialog leaves, and a frame may still
    // show an earlier answer's echo at the tail. The bound's last read decides (below).
    const after = await this.poll(state, "after", ASK_BOUNDS.after, (snap) => {
      if (snap.dialog !== null) return sameHash(snap.dialog, bound.dialog!) ? "wait" : "pass";
      if (plan.echo === undefined) return "pass";
      return snap.echo !== null && echoNames(snap.echo, plan.echo) ? "pass" : "wait";
    });
    state.marks.after = after.snap;
    if (after.verdict === "pass") return;
    const last = after.snap;
    if (last !== null && last.dialog === null) {
      // Only an option with an echo waits on a closed dialog. Its echo never showed: a layout the reader
      // cannot read is no evidence against the tap, and the dialog closed stands, as with no echo. An echo
      // of another answer, or of none, means the dialog closed on an answer that is not the tap.
      if (last.echo === null) return;
      throw new AskEnded("unknown", "no_evidence", { detail: ANSWER_NOT_SHOWN_DETAIL });
    }
    if (state.unconfirmed.has("commit")) throw new AskEnded("unknown", "no_evidence", { detail: UNCONFIRMED_COMMIT_DETAIL });
    throw new AskEnded("unknown", "no_evidence", { detail: ANSWER_NOT_SHOWN_DETAIL });
  }

  /**
   * The pane's live ask, or one read of the pane lifted and published when the book holds none (the
   * id just spent was the live one). Sends no key and takes no lock; a read that fails or runs past
   * the check's bound is null.
   */
  private async look(target: AskTarget, generation: string): Promise<Ask | null> {
    const live = this.deps.book.currentAsk(target.paneId);
    if (live !== null) return live;
    if (this.deps.generation(target.paneId) !== generation) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ASK_BOUNDS.check.ms);
    });
    try {
      const grid = await Promise.race([this.deps.mux.readGrid(target.paneId, { scope: "viewport", lines: ASK_READ_LINES, styling: "preserve" }), late]);
      // A partial read publishes nothing: a dialog missing from it would void the live ask.
      if (grid === null || !grid.ok || grid.value.partial === true) return null;
      const dialog = liftDialog(readerBlocks(readRows(grid.value.text), target.harness));
      const match = await this.deps.profile(target.harness, target.paneId);
      return this.deps.book.publish(target.paneId, generation, dialog, askLifetimeOf(match));
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private publish(state: AskRun, dialog: LiftedDialog | null): Ask | null {
    return this.deps.book.publish(state.target.paneId, this.generationOf(state), dialog, askLifetimeOf(state.match));
  }

  /**
   * Keys through the gate on a token minted on `snap`'s revision. A gate refusal sends nothing, so it
   * is `refused` (after a walk the arrows moved a highlight at most; nothing was committed). A commit
   * the multiplexer did not answer inside the bound may have gone out: `unknown`.
   *
   * Keys the multiplexer took and did not confirm in time (`unconfirmed`) may still land. They count
   * as sent and are NEVER sent again: the step goes on, and its next read decides. After a walk the
   * read back must still show the pointer on the choice before Enter goes; after a commit the dialog
   * must close, or the answer ends `unknown`.
   */
  private async keys(state: AskRun, keys: readonly string[], snap: AskSnap, step: "walk" | "commit"): Promise<void> {
    this.guard(state, "refused");
    const { gate } = this.deps;
    const token = gate.mint(state.target.paneId, keys, snap.gateRevision, "person_tap");
    const result = await this.within(state, gate.commit(token), state.deadline, step === "commit" ? "unknown" : "refused");
    if (!result.ok && result.reason === "mux" && result.refusal.reason === "unconfirmed") {
      state.unconfirmed.add(step);
      state.keys.push(...keys);
      return;
    }
    if (!result.ok) {
      const reason: AskReason = result.reason === "mux" ? "write_failed" : result.reason;
      const detail = result.reason === "mux" ? result.refusal.detail : result.detail;
      throw new AskEnded("refused", reason, { detail });
    }
    state.keys.push(...keys);
  }

  private guard(state: AskRun, outcome: "refused" | "unknown"): void {
    if (this.now() > state.deadline) throw new AskEnded(outcome, "bound", { detail: "The answer ran past its bound." });
  }

  private async within<T>(state: AskRun, work: Promise<T>, until: number, outcome: "refused" | "unknown"): Promise<T> {
    const left = Math.min(until, state.deadline) - this.now();
    const late = (): AskEnded => new AskEnded(outcome, "bound", { detail: "The multiplexer did not answer inside the bound." });
    if (left <= 0) throw late();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(late()), left);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** One read of the pane, the dialog lifted and published, cut at the bound. */
  private async read(state: AskRun, step: string, until: number, outcome: "refused" | "unknown"): Promise<AskSnap | null> {
    this.guard(state, outcome);
    const { paneId, harness } = state.target;
    const grid = await this.within(state, this.deps.mux.readGrid(paneId, { scope: "viewport", lines: ASK_READ_LINES, styling: "preserve" }), until, outcome);
    const gateRevision = this.deps.gate.noteRead(paneId);
    state.partialRead = false;
    state.readGone = !grid.ok && grid.reason === "gone";
    if (!grid.ok) return null;
    // The multiplexer says rows may be missing: no read, and nothing published. A dialog missing from it
    // would void the ask as gone (M100 spec 03).
    if (grid.value.partial === true) {
      state.partialRead = true;
      return null;
    }
    const rows = readRows(grid.value.text);
    const texts = rows.map((row) => rowText(row).trimEnd());
    this.deps.ring?.push({ requestId: state.answer.askId, step, at: this.now(), rows: texts });
    const dialog = liftDialog(readerBlocks(rows, harness));
    // Every read publishes what it lifted, like the poll does. The id being answered is spent, so even
    // the same dialog gets a new id here: a tap after a refusal carries the id of the screen it saw.
    const ask = this.publish(state, dialog);
    const idle = state.match?.profile.idle ?? null;
    const { surface } = surfaceOfScreen({ seq: 0, source: "screen", at: this.now(), revision: grid.value.revision, rows, ask }, idle);
    const echo = dialog === null ? answerEchoOf(rows, harness) : null;
    return { revision: grid.value.revision, gateRevision, hash: shortHash(texts.join("\n")), texts, dialog, echo, surface };
  }

  /**
   * A whole read before any key (M100 spec 03): a read that failed or came back partial is no read, so
   * one more is taken inside the same bound. Null when that one is no whole read either; `partialRead`
   * then says whether it was partial.
   */
  private async wholeRead(state: AskRun, step: string, ms: number): Promise<AskSnap | null> {
    const until = this.now() + ms;
    const first = await this.read(state, step, until, "refused");
    if (first !== null) return first;
    if (until - this.now() <= FIRST_GAP_MS) return null;
    await this.sleep(FIRST_GAP_MS);
    return this.read(state, step, until, "refused");
  }

  /**
   * The check's read: a whole one ({@link wholeRead}), or the answer ends `refused(unreadable)` with no
   * key sent. A read that failed or was partial says nothing of the dialog or the program, so it is
   * never `ask_gone` and never `pane_gone`.
   */
  private async readOnce(state: AskRun, step: string, ms: number): Promise<AskSnap> {
    const snap = await this.wholeRead(state, step, ms);
    if (snap !== null) return snap;
    // The multiplexer itself says the pane is gone: that one is true.
    if (state.readGone === true) throw new AskEnded("refused", "pane_gone");
    throw new AskEnded("refused", "unreadable", { detail: state.partialRead === true ? PARTIAL_ASK_READ : FAILED_ASK_READ });
  }

  /** Reads until the test passes or fails, inside the step's (reads, ms) bound. */
  private async poll(state: AskRun, step: string, bound: { reads: number; ms: number }, test: (snap: AskSnap) => "pass" | "wait" | "fail"): Promise<{ snap: AskSnap | null; verdict: "pass" | "wait" | "fail" }> {
    const until = Math.min(this.now() + bound.ms, state.deadline);
    let gap = FIRST_GAP_MS;
    let last: AskSnap | null = null;
    for (let reads = 0; reads < bound.reads; reads++) {
      const left = until - this.now();
      if (left <= 0) break;
      await this.sleep(Math.min(gap, left));
      gap *= 2;
      let snap: AskSnap | null;
      try {
        snap = await this.read(state, step, until, "unknown");
      } catch (err) {
        // The step's own bound cut the read short: the step ran out. The request's bound ends it.
        if (err instanceof AskEnded && this.now() <= state.deadline) break;
        throw err;
      }
      if (snap === null) continue;
      last = snap;
      const verdict = test(snap);
      if (verdict !== "wait") return { snap, verdict };
    }
    return { snap: last, verdict: "wait" };
  }
}
