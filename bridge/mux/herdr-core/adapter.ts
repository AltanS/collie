// HERDR-CORE, BEHIND THE CONTRACT: the adapter for the new Herdr core (`herdr-core`, CLI `hc`),
// over the core's JSON-RPC socket. Milestone M74.
//
// Everything above this file talks the mux port (../types.ts); everything below it (client.ts,
// keys.ts, layout.ts, events.ts) talks the core. Every fact cited here is in HC_API.md, probed on
// hc 0.1.14, protocol generation 1, on 2026-10-29.
//
// NOT THE `herdr` ADAPTER. `herdr` drives the Herdr TUI over `herdr.sock`; this one drives the
// core that herdr-app draws on. They run side by side on one host, they share no socket and no
// code, and `HERDR_SOCKET_PATH` means nothing here.
//
// ── WHAT THE CORE IS, IN THE PORT'S WORDS ────────────────────────────────────────────────────────
//
// The core keeps TERMINALS, not panes, tabs or spaces. herdr-app keeps its spaces and tabs in a
// core document and tags each terminal with them; layout.ts reads both, and a terminal herdr-app
// does not show sits in one implicit space. A pane id is the terminal's address (`t7`), which the
// core never reuses and which survives a core restart (identity rules 2 and 4).
//
// Only LOCAL terminals are panes. A terminal on a machine the core added (`box/t7`) is dropped from
// the snapshot and answers `gone` to every call, because it belongs to the Collie on that machine
// (ADR 0036). The crew stays the multi-machine layer.
//
// ── WHAT IS DECLARED, AND WHAT IS NOT ────────────────────────────────────────────────────────────
//
// Declared, each from a probe: the grid (plain text, a derived revision), scrollback, agent
// detection (the program's own OSC 7501 report; where a program sends none, an exact, known foreground
// program name from the same table is a provisional identity with status `unknown`, never a status word), typing (a framed attach, see client.ts), keys,
// closing a pane, a new tab and a new space (a shell carrying herdr-app's labels), and both push channels.
// Declined: focus, every rename, closing a tab, sessions, and an agent
// session ref. The core has no verb for any of them, and the layout belongs to herdr-app, which
// says to change it through its own commands. M74 spec 05 plans a herdr-app mod for those.

import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isQuestionPane } from "../../types.ts";
import { declareCapabilities } from "../capabilities.ts";
import type { ForegroundProcess } from "../../journal/types.ts";
import { EXTENDED_ONLY_CHORDS } from "../keys.ts";
import type { MuxAdapterFactory, MuxTarget } from "../registry.ts";
import {
  muxAck,
  muxGone,
  muxOk,
  muxRefused,
  muxUnconfirmed,
  muxUnreachable,
  muxUnsupported,
  requestedCwd,
  type MuxAck,
  type MuxAdapter,
  type MuxCreatedPane,
  type MuxGrid,
  type MuxGridRequest,
  type MuxOutcome,
  type MuxRefusalOutcome,
  type MuxSession,
  type MuxSnapshot,
  type MuxSpaceRequest,
  type MuxSubscription,
  type MuxSplitRequest,
  type MuxTabRequest,
  type MuxWatchOptions,
} from "../types.ts";
import { DEFAULT_HC_TIMEOUT_MS, defaultHcSocket, HC_GENERATION, HcClient, HcError, HcNoReply, HcTimeout, type HcRpc, type WireForeground, type WireLayout, type WireRead, type WireTerminal } from "./client.ts";
import { routeEvent } from "./events.ts";
import { herdrCoreMachineCandidates } from "./machine-list.ts";
import { herdrCoreBeaconMatcher } from "./markers.ts";
import { HERDR_CORE_LOGO_SVG } from "./logo.ts";
import { HC_UNSENDABLE_KEYS, isRawKeyText, toHcKey, type HcKey } from "./keys.ts";
import { folderName, IMPLICIT_SPACE_ID, isLocalAddress, SPACE_LABEL, TAB_LABEL, toSnapshot } from "./layout.ts";

type MutableGrid = { -readonly [K in keyof MuxGrid]: MuxGrid[K] };

/** The registry name this adapter answers to, and the value of {@link HerdrCoreMux.mux}. */
export const HERDR_CORE_MUX = "herdr-core";

const HERDR_CORE_CAPABILITIES = declareCapabilities({
  supports: [
    "paneGrid",
    "gridScrollback",
    "agentDetection",
    "typeText",
    "sendKeys",
    "closePane",
    "createTab",
    "createSpace",
    "pushTopologyEvents",
    "pushPaneEvents",
  ],
  unsupportedKeys: [...HC_UNSENDABLE_KEYS, ...EXTENDED_ONLY_CHORDS],
  // The stream announces a terminal appearing, ending and being relabelled, and herdr-app's layout
  // document changing, which is every structure change Collie shows. So no census and no number.
  topologyLatency: { kind: "push" },
  notes: {
    paneGrid: "herdr-core hands out the screen as plain text, so the mirror shows no colour.",
    agentDetection:
      "herdr-core names the agent in a terminal from the agent's own status report. A program that sends no report is named from the process in the foreground, through the same table (omp sends none), and then has no status. A shell, or a process Collie has no harness for, reads as a shell.",
    agentSessionRef:
      "herdr-core keeps an agent's status but not its conversation id. The agent's own hook supplies it: install the hooks with `collie hooks install claude`, and for Codex `collie hooks install codex --native`. A `<harness>.session_file` terminal label is read as a discovery hint (ADR 0024), not reported as a ref.",
    sendKeys:
      "herdr-core presses keys by name. A Super or Command chord, Ctrl+Enter, and a modified key it has no name for (such as Ctrl+$) are refused.",
    renamePane: "herdr-core has no command that renames a terminal.",
    setFocus: "herdr-core does not know which terminal a screen shows. herdr-app keeps that on its own screen.",
    createTab:
      "A new tab is a new shell that herdr-app shows as a new tab in that space. A tab name cannot be set from the phone yet.",
    renameTab: "Tab names belong to herdr-app, and Collie does not change its layout.",
    renameSpace: "Space names belong to herdr-app, and Collie does not change its layout.",
    closeTab: "Tabs belong to herdr-app, and Collie does not change its layout.",
    createSpace:
      "A new space is a new shell with fresh herdr.space and herdr.tab labels, which herdr-app shows as a new space and names after its folder. A space name cannot be set from the phone yet.",
    listSessions:
      "Each herdr-core session has its own socket. One collie drives one session; point a second collie at another with HC_SESSION.",
  },
  spaces: "many",
});

/** Error kinds that mean "it existed and does not any more", or "it is another machine's". */
const GONE_KINDS: ReadonlySet<string> = new Set(["not_found", "finished", "machine_unknown"]);

/**
 * Which refusal an exception off the socket is. A core error kind for something gone is `gone`,
 * any other kind is the core understanding and saying no (`refused`), and an exception with no
 * kind is the transport failing (`unreachable`), a connection that died mid-call included
 * (MUX_CONTRACT.md § Transport death).
 */
function refusalFor<T>(err: T): MuxRefusalOutcome {
  if (err instanceof HcError) return GONE_KINDS.has(err.kind) ? muxGone(err.message) : muxRefused(err.message);
  return muxUnreachable(err instanceof Error ? err.message : String(err));
}

/**
 * The refusal for a failure of a CREATE call. A `runShell` the core did not answer in time, or whose
 * connection closed after it carried the request, may still have started the shell, so it is
 * `unconfirmed` and not `unreachable`: the route looks in the snapshot before it says anything
 * (bridge/create-confirm.ts).
 */
function createRefusal<T>(err: T): MuxRefusalOutcome {
  return err instanceof HcTimeout || err instanceof HcNoReply ? muxUnconfirmed(err.message) : refusalFor(err);
}

/** A pane id this adapter may address: a local terminal. Another machine's is `gone` here. */
function remoteRefusal(paneId: string): MuxRefusalOutcome | null {
  return isLocalAddress(paneId) ? null : muxGone(`${paneId} is a terminal on another machine; its own Collie shows it`);
}

/**
 * One pane's derived revision. The core reports none, so the adapter counts: the number moves when
 * the pane's screen text differs from the last screen text any read saw, and never goes back.
 */
interface PaneRevision {
  revision: number;
  lastScreen: string;
}

/**
 * How long an `older` read waits for the core's history read before the screen alone answers it. A
 * read with `lines` above 0 is the core's history read (`how: history`, or `how: stitched` for a
 * full-screen app, HC_API.md § terminal.read), and it can hang: while a pi dialog stood, `lines: 60`
 * gave no answer in 30 s and the plain screen read (`lines: 0`) answered in 0.1 s (M78 spec 03, pi
 * cases 2 and 3). The client's own call budget is 5 s. The screen read runs beside the history read;
 * past this budget its rows answer, marked `truncated`, with {@link OLDER_NOTE_READING}.
 */
export const HISTORY_READ_BUDGET_MS = 2000;

/**
 * What an `older` read on a pane that waits on a person answers beside the screen's rows. The bridge's
 * hint or the program's `blocked` says so; the core would hold the pane's keys behind the history read.
 */
export const OLDER_NOTE_BLOCKED = "On the Herdr core, Load older waits until the agent is no longer waiting on you.";

/** What an `older` read answers beside the screen's rows while the core still runs this pane's history read. */
export const OLDER_NOTE_READING = "The Herdr core is still reading the older rows of this pane. Try Load older again in a moment.";

/**
 * The least time between a text write to a pane and a raw control key (Enter, Backspace, Tab, Ctrl+J or Ctrl+Q) right after it.
 *
 * Since PR 637 these three keys go to the core as raw bytes (`\r`, `\x7f`, `\t`), so the core's key
 * hold no longer spaces them. Codex reads text and `\r` that arrive together as a paste and inserts a
 * newline instead of submitting; the same `\r` written 300 ms after the text submits (lab,
 * 2026-11-01). Collie's Send Protocol reads the screen between its writes, but a read can pass at once
 * when the app has not drained its input, and a stalled receiver drains the pty in one chunk. This
 * floor keeps the gap in the adapter, whatever the caller does. It applies to every raw key on the
 * core, for every harness, and to no other adapter. The gap now also applies to the raw LF (Ctrl+J) and
 * DC1 (Ctrl+Q) bytes that carry a newline and Oh My Pi's submit.
 *
 * Only a key whose pane's last write was TEXT waits: the paste-burst is text and a key in one chunk
 * (text and `\r`, a probe character and `\x7f`). Two raw keys in a row need no gap. A clear of a
 * draft is a run of raw Backspaces after the probe's Backspace; paced one by one, 25 of them took
 * 3.75 s and ran past the clear's 3 s bound (browser leg on the core, case 22, 2026-11-01).
 */
export const RAW_KEY_GAP_MS = 150;

/** The time the raw key gap runs on. A test hands in one that waits for nothing. */
export interface RawKeyClock {
  now(): number;
  wait(ms: number): Promise<void>;
}

const REAL_CLOCK: RawKeyClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** What a test may change about the adapter: the history read's budget, where its log lines go, and the clock of the raw key gap. */
export interface HerdrCoreOptions {
  readonly historyBudgetMs?: number;
  readonly log?: (line: string) => void;
  readonly clock?: RawKeyClock;
}

export class HerdrCoreMux implements MuxAdapter {
  readonly mux = HERDR_CORE_MUX;
  readonly capabilities = HERDR_CORE_CAPABILITIES;
  readonly logo = HERDR_CORE_LOGO_SVG;

  private readonly revisions = new Map<string, PaneRevision>();

  /**
   * Per terminal, the foreground record of the last read of it: the snapshot's list, replaced whole on
   * each snapshot, and a terminal this adapter started. `foregroundProcesses` answers from it, so the
   * argv costs no call of its own. The core reads the foreground about twice a second (HC_API.md), and
   * the snapshot is as fresh as the last poll.
   */
  private foregrounds = new Map<string, WireForeground | null>();

  /**
   * Per terminal, the labels of the last snapshot, replaced whole on each one. `paneLabels` answers
   * from it, so a label a program sets with `hc label` costs no call of its own.
   */
  private labels = new Map<string, Record<string, string>>();

  /** Whether the core on the socket was last seen speaking our generation. `null`: not asked yet. */
  private compatible: boolean | null = null;

  /** Per pane, the history read the core still runs, until it settles; Collie's budget does not end it. */
  private readonly historyPending = new Map<string, Promise<WireRead>>();
  /**
   * Panes whose program reported `blocked` in the last snapshot: a dialog is up. Not a pane that stopped
   * on an error (`blockedBy: "error"`): no dialog is open there, so Load older reads its history.
   */
  private readonly blockedPanes = new Set<string>();
  private readonly historyBudgetMs: number;
  private readonly log: (line: string) => void;
  private readonly clock: RawKeyClock;
  /** Per pane, the last raw write to it: when it finished, on {@link clock}, and whether it was text (not a raw key). */
  private readonly lastRawWrite = new Map<string, { readonly at: number; readonly text: boolean }>();

  constructor(
    private readonly rpc: HcRpc,
    private readonly home: string = homedir(),
    options: HerdrCoreOptions = {},
  ) {
    this.historyBudgetMs = options.historyBudgetMs ?? HISTORY_READ_BUDGET_MS;
    this.log = options.log ?? ((line) => console.log(line));
    this.clock = options.clock ?? REAL_CLOCK;
  }

  /** Is a core answering, at generation 1? A core at another generation reads as unreachable. */
  async reachable(): Promise<boolean> {
    try {
      return (await this.compatibility()) === null;
    } catch {
      return false;
    }
  }

  /**
   * Every local live terminal, in herdr-app's spaces and tabs.
   *
   * Two reads side by side: `terminal.list` and herdr-app's layout document. A failure of the list
   * PROPAGATES, because the snapshot is the floor and has no refusal view. A failure of the
   * document does not: without it the names fall back to herdr-app's `where` label and the folders.
   */
  async snapshot(): Promise<MuxSnapshot> {
    const problem = await this.compatibility();
    if (problem !== null) throw new Error(problem);
    let read: [WireTerminal[], WireLayout | null];
    try {
      read = await Promise.all([this.rpc.listTerminals(), this.rpc.readLayout().catch(() => null)]);
    } catch (err) {
      this.compatible = null;
      throw err;
    }
    const snapshot = toSnapshot(read[0], read[1], this.home);
    this.foregrounds = new Map(read[0].map((terminal) => [terminal.address, terminal.foreground]));
    this.labels = new Map(read[0].map((terminal) => [terminal.address, terminal.labels]));
    this.forgetGonePanes(snapshot);
    this.noteHistoryState(snapshot);
    return snapshot;
  }

  /**
   * The pane's foreground process as argv, for a journal that names its session there (#675). One entry
   * (the core reports the foreground group's leader): `pid` only when the core sent a positive integer,
   * `argv` as sent or `[]`, as the Herdr adapter does. No foreground is an empty list. A terminal the
   * last snapshot did not list is asked for once, so an unknown one is the core's own refusal.
   */
  async foregroundProcesses(paneId: string): Promise<MuxOutcome<readonly ForegroundProcess[]>> {
    const remote = remoteRefusal(paneId);
    if (remote !== null) return remote;
    try {
      let foreground = this.foregrounds.get(paneId);
      if (foreground === undefined) {
        foreground = (await this.rpc.getTerminal(paneId)).foreground;
        this.foregrounds.set(paneId, foreground);
      }
      if (foreground === null) return muxOk([]);
      const argv = foreground.argv ?? [];
      return muxOk([foreground.pid === undefined ? { argv } : { argv, pid: foreground.pid }]);
    } catch (err) {
      return refusalFor(err);
    }
  }

  /**
   * The terminal's labels as of the last snapshot, for a journal that reads a hint there (#675,
   * `DiscoverHints.labels`). A terminal the snapshot did not list has none to give.
   */
  paneLabels(paneId: string): Record<string, string> | undefined {
    return this.labels.get(paneId);
  }

  /** A no-op that resolves, as Herdr's is: every snapshot is a fresh read, and the watch pushes. */
  refresh(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * One pane's rendered screen, as plain text: the core gives no colour, so `preserve` and `strip`
   * read the same text, which carries no escape at all.
   *
   * A read the core calls incomplete (`complete: false`, HC_API.md § terminal.read: part of it may be
   * missing while a full-screen app works) is handed over with `partial` set, on any read: the mirror
   * shows it, and the Send Protocol takes it as no read and decides nothing on it.
   *
   * A `recent` read reads history on demand only. A `poll` (the default, MuxGridRequest.purpose)
   * reads the screen alone and answers its rows marked `truncated`: the scrollback above them is cut.
   * An `older` read, a person's Load older, asks for `lines` lines of history and keeps the last
   * `lines` of what comes back (see {@link olderRows}).
   *
   * WHY: hc 0.1.14 runs a terminal's history reads and key presses one at a time, and under pi's
   * permission dialog one history read took 25 s and answered `complete: false, how: screen`; every
   * `terminal.keys` on that terminal waited behind it (M78 report 10, case 2). The phone polls the
   * mirror every 1.5 s, so a history read per poll held the pane's keys for minutes. 1.25.2 kept one
   * history read per pane and backed off after a slow one, but the one read still held the keys for up
   * to 25 s after a dialog appeared (M79 spec 01: pi 3 and pi 26 refused `probe_failed`). A poll that
   * reads no history cannot hold a key.
   */
  async readGrid(paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> {
    const remote = remoteRefusal(paneId);
    if (remote !== null) return remote;
    const lines = Math.max(1, request.lines);
    try {
      if (request.scope === "viewport") {
        const screen = await this.rpc.readTerminal(paneId, 0);
        return muxOk(this.gridOf(paneId, screen, screen, { keep: null, truncated: false }));
      }
      if (request.purpose !== "older") {
        const screen = await this.rpc.readTerminal(paneId, 0);
        return muxOk(this.gridOf(paneId, screen, screen, { keep: lines, truncated: true }));
      }
      const answered = await this.olderRows(paneId, lines, request.hint?.blocked === true);
      return muxOk(this.gridOf(paneId, answered.read, answered.screen, { keep: lines, truncated: answered.note !== undefined, note: answered.note }));
    } catch (err) {
      return refusalFor(err);
    }
  }

  /**
   * An `older` read: the history read of `lines`, or the screen read beside it with a note for the
   * person. A history read that fails inside the budget fails the read; a late answer is dropped.
   *
   * At most one history read per pane runs on the core. While the program reports `blocked` or the
   * bridge's hint does (`hintBlocked`), none starts and the screen answers with
   * {@link OLDER_NOTE_BLOCKED}. A pane that stopped on an error is neither (`noteHistoryState`,
   * server.ts `paneReadHint`), so its history is read. On a full-screen program the core may answer
   * that read with the screen alone and `complete: false`; that answer carries no note, because
   * neither note is true for it. While one runs, a second `older` read waits for that one within the
   * budget. Past the budget the screen answers with {@link OLDER_NOTE_READING}.
   */
  private async olderRows(paneId: string, lines: number, hintBlocked: boolean): Promise<{ read: WireRead; screen: WireRead; note?: string }> {
    const screen = this.rpc.readTerminal(paneId, 0);
    // Whichever is not used must not surface as an unhandled rejection.
    screen.catch(() => undefined);
    if (this.blockedPanes.has(paneId) || hintBlocked) {
      const shown = await screen;
      return { read: shown, screen: shown, note: OLDER_NOTE_BLOCKED };
    }
    const history = this.historyPending.get(paneId) ?? this.startHistoryRead(paneId, lines);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.historyBudgetMs);
    });
    try {
      const read = await Promise.race([history, late]);
      if (read !== null) return { read, screen: await screen };
    } finally {
      clearTimeout(timer);
    }
    this.log(`[herdr-core] pane ${paneId}: history read slow (no answer in ${String(this.historyBudgetMs)} ms), Load older answered the screen alone`);
    const shown = await screen;
    return { read: shown, screen: shown, note: OLDER_NOTE_READING };
  }

  /** One history read on the core, remembered as the pane's pending one until it settles, however late. */
  private startHistoryRead(paneId: string, lines: number): Promise<WireRead> {
    const history = this.rpc.readTerminal(paneId, lines);
    this.historyPending.set(paneId, history);
    const settled = () => {
      if (this.historyPending.get(paneId) === history) this.historyPending.delete(paneId);
    };
    history.then(settled, settled);
    return history;
  }

  /**
   * One read as a grid: its rows (the last `keep` of them, when set), `partial` when the core says so,
   * and a revision derived from `screen`, the screen read beside it (the read itself for a viewport
   * read), never from the rows of `read`.
   */
  private gridOf(paneId: string, read: WireRead, screen: WireRead, cut: { keep: number | null; truncated: boolean; note?: string | undefined }): MuxGrid {
    const rows = read.text.replace(/\n$/u, "").split("\n");
    const text = (cut.keep === null ? rows : rows.slice(-cut.keep)).join("\n");
    const grid: MutableGrid = { paneId, text, truncated: cut.truncated, unstyled: true, revision: this.revisionFor(paneId, screen.text.replace(/\n$/u, "")) };
    if (!read.complete) grid.partial = true;
    if (cut.note !== undefined) grid.olderNote = cut.note;
    return grid;
  }

  /** Literal text, written to the terminal as raw input through a framed attach, submitting nothing. */
  async typeText(paneId: string, text: string): Promise<MuxAck> {
    const remote = remoteRefusal(paneId);
    if (remote !== null) return remote;
    if (text.length === 0) return muxAck();
    // A write the core did not confirm, by a time-out or a closed connection after the text went out, may
    // still land: `unconfirmed`, and the caller's next read decides, as for keys ({@link attemptKeys}).
    try {
      await this.writeRaw(paneId, text);
      return muxAck();
    } catch (err) {
      if (err instanceof HcTimeout) {
        return muxUnconfirmed(`herdr-core did not confirm the text written to ${paneId} in time (${err.message}). It may still arrive, so it was not written again.`);
      }
      if (err instanceof HcNoReply) {
        return muxUnconfirmed(`herdr-core closed the connection before it confirmed the text written to ${paneId} (${err.message}). It may have arrived, so it was not written again.`);
      }
      return refusalFor(err);
    }
  }

  /**
   * A raw Enter, Backspace, Tab, Ctrl+J or Ctrl+Q right after a text write to the same pane first waits
   * until {@link RAW_KEY_GAP_MS} has passed since that write. A raw key after another key goes at once.
   * Text is never paced and never shares a write with a key (every call here carries either the text
   * or the one key).
   */
  private async writeRaw(paneId: string, text: string): Promise<void> {
    const key = isRawKeyText(text);
    const last = this.lastRawWrite.get(paneId);
    if (key && last?.text === true) {
      const remaining = last.at + RAW_KEY_GAP_MS - this.clock.now();
      if (remaining > 0) await this.clock.wait(remaining);
    }
    try {
      await this.rpc.typeRaw(paneId, text);
    } finally {
      this.lastRawWrite.set(paneId, { at: this.clock.now(), text: !key });
    }
  }

  /**
   * Keys in the contract's spelling, translated whole before anything is sent. Consecutive key
   * names go in one `terminal.keys` call; a plain character the core cannot name goes as raw
   * input in between, so the order holds.
   */
  async writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck> {
    const remote = remoteRefusal(paneId);
    if (remote !== null) return remote;
    const translated: HcKey[] = [];
    for (const key of keys) {
      const result = toHcKey(key);
      if (!result.ok) {
        if (result.reason === "meta") {
          return muxRefused(`herdr-core is not known to deliver a Super or Command key, so ${key} is refused. Use alt for the Alt key.`);
        }
        if (result.reason === "extended") {
          return muxRefused(`${key} is not known to reach a herdr-core terminal as itself rather than as the plain key, so it is refused rather than mis-sent`);
        }
        if (result.reason === "unnamed") return muxRefused(`herdr-core has no name for ${key}`);
        return muxRefused(`not a key: ${key}`);
      }
      translated.push(result.key);
    }
    if (translated.length === 0) return muxAck();
    return this.attemptKeys(paneId, async () => {
      let names: string[] = [];
      const flush = async () => {
        if (names.length === 0) return;
        const batch = names;
        names = [];
        await this.rpc.pressKeys(paneId, batch);
      };
      for (const key of translated) {
        if (key.kind === "key") {
          names.push(key.name);
          continue;
        }
        await flush();
        await this.writeRaw(paneId, key.text);
      }
      await flush();
    });
  }

  /**
   * End the terminal's program. A terminal that already finished is `gone`: the core answers a kill
   * of a finished record with the record, which would read as success for a pane that was not there.
   */
  async closePane(paneId: string): Promise<MuxAck> {
    const remote = remoteRefusal(paneId);
    if (remote !== null) return remote;
    try {
      const terminal = await this.rpc.getTerminal(paneId);
      if (terminal.state !== "live") return muxGone(`${paneId} has already ended`);
      await this.rpc.killTerminal(paneId);
      this.lastRawWrite.delete(paneId);
      return muxAck();
    } catch (err) {
      return refusalFor(err);
    }
  }

  /** Declared absent (M110): herdr-app owns the split tree of a tab, and a terminal Collie starts cannot ask it for a place */
  splitPane(_request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    return Promise.resolve(muxUnsupported("splitPane", "herdr-app owns the split tree of a tab, and a terminal Collie starts cannot ask it for a place"));
  }

  /**
   * A new tab: a shell started with herdr-app's labels for this space and a new tab id, which
   * herdr-app shows as a new tab ("an id Herdr doesn't know becomes a new space or tab", AGENTS.md).
   * Collie writes no layout document. In the implicit space the new shell joins its one tab.
   */
  async createTab(request: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    let snapshot: MuxSnapshot;
    try {
      snapshot = await this.snapshot();
    } catch (err) {
      return refusalFor(err);
    }
    const space = snapshot.spaces.find((candidate) => candidate.spaceId === request.spaceId);
    if (space === undefined) return muxGone(`herdr-core shows no space ${request.spaceId}`);
    const implicit = space.spaceId === IMPLICIT_SPACE_ID;
    const tabId = implicit ? space.activeTabId : `tb${randomUUID().replaceAll("-", "")}`;
    const labels: Record<string, string> = implicit ? {} : { [SPACE_LABEL]: space.spaceId, [TAB_LABEL]: tabId };
    const asked = requestedCwd(request.cwd) ?? space.folder;
    try {
      const created = await this.rpc.runShell(asked === undefined ? { labels } : { labels, cwd: asked });
      this.foregrounds.set(created.address, created.foreground);
      return muxOk({ paneId: created.address, spaceId: space.spaceId, spaceLabel: space.label, tabId, cwd: created.cwd });
    } catch (err) {
      return createRefusal(err);
    }
  }

  /**
   * A new space: a shell started with a fresh `herdr.space` and a fresh `herdr.tab` label, the way
   * {@link createTab} starts one for a known space. herdr-app shows an id it does not know as a new
   * space and tab, and its adoption turns core keep on ("an id Herdr doesn't know becomes a new
   * space or tab", AGENTS.md). Collie writes no layout document and no `where` label (that one is
   * herdr-app's). `request.label` is accepted but cannot be applied: the core has no name for a
   * space and herdr-app names it itself, after the folder. So the label returned is the one the next
   * snapshot shows for this space (see `toSnapshot`), which is that folder's name.
   */
  async createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    const spaceId = `sp${randomUUID().replaceAll("-", "")}`;
    const tabId = `tb${randomUUID().replaceAll("-", "")}`;
    const labels = { [SPACE_LABEL]: spaceId, [TAB_LABEL]: tabId };
    const asked = requestedCwd(request.cwd);
    try {
      const created = await this.rpc.runShell(asked === undefined ? { labels } : { labels, cwd: asked });
      this.foregrounds.set(created.address, created.foreground);
      const spaceLabel = folderName(created.foreground?.cwd || created.cwd, this.home) || spaceId;
      return muxOk({ paneId: created.address, spaceId, spaceLabel, tabId, cwd: created.cwd });
    } catch (err) {
      return createRefusal(err);
    }
  }

  // ── Declined: the core has no verb, or the layout is herdr-app's ──────────────────────────────

  renamePane(_paneId: string, _label: string | null): Promise<MuxAck> {
    return Promise.resolve(muxUnsupported("renamePane", "herdr-core has no command that renames a terminal"));
  }

  setFocus(_paneId: string): Promise<MuxAck> {
    return Promise.resolve(muxUnsupported("setFocus", "herdr-core does not know which terminal a screen shows"));
  }

  renameTab(_tabId: string, _label: string): Promise<MuxAck> {
    return Promise.resolve(muxUnsupported("renameTab", "tab names belong to herdr-app"));
  }

  closeTab(_tabId: string): Promise<MuxAck> {
    return Promise.resolve(muxUnsupported("closeTab", "tabs belong to herdr-app"));
  }

  listSessions(): Promise<MuxOutcome<readonly MuxSession[]>> {
    return Promise.resolve(muxUnsupported("listSessions", "one collie drives one herdr-core session"));
  }

  /**
   * The contract's watch over one `events.subscribe` stream. The snapshot answer brings it up; a
   * heartbeat keeps it up; silence, a close or an error brings it down once, and the event poker
   * reconnects with its own backoff (bridge/event-poker.ts). Routing is events.ts.
   */
  watch(options: MuxWatchOptions): MuxSubscription {
    const watched = new Set(options.panes);
    return this.rpc.subscribe({
      onUp: () => options.onUp(),
      onEvent: (event) => {
        const route = routeEvent(event.type, event.terminal, watched);
        if (route.kind === "topology") options.onTopologyChange();
        else if (route.kind === "pane") options.onPaneChange(route.paneId);
      },
      onDown: (reason) => options.onDown(reason),
    });
  }

  // ── Internals ─────────────────────────────────────────────────────────────────────────────────

  /** What is wrong with the core on the socket, or `null`. `hello` is asked again after a failure. */
  private async compatibility(): Promise<string | null> {
    if (this.compatible === true) return null;
    try {
      const hello = await this.rpc.hello();
      this.compatible = hello.generation === HC_GENERATION;
      return this.compatible
        ? null
        : `This herdr-core (${hello.version}) speaks protocol generation ${String(hello.generation)}, and this Collie speaks ${String(HC_GENERATION)}. Update Collie or herdr-core so the two match.`;
    } catch (err) {
      this.compatible = null;
      if (err instanceof HcError && err.kind === "unsupported_generation") {
        return `This herdr-core does not speak protocol generation ${String(HC_GENERATION)}, which this Collie needs. Update Collie or herdr-core so the two match. herdr-core said: ${err.message}`;
      }
      throw err;
    }
  }

  /**
   * The ack-or-refusal of a key call. A call the core did not answer in time, or whose connection closed
   * after it carried the keys, is `unconfirmed`, not a failure:
   * the core may still deliver the key (it did, M78 report 10 case 2). Nothing here sends it again;
   * the next read of the pane shows whether it landed.
   */
  private async attemptKeys(paneId: string, call: () => Promise<void>): Promise<MuxAck> {
    try {
      await call();
      return muxAck();
    } catch (err) {
      if (err instanceof HcTimeout) {
        return muxUnconfirmed(`herdr-core did not confirm the keys on ${paneId} in time (${err.message}). They may still arrive, so they were not sent again.`);
      }
      if (err instanceof HcNoReply) {
        return muxUnconfirmed(`herdr-core closed the connection before it confirmed the keys on ${paneId} (${err.message}). They may have arrived, so they were not sent again.`);
      }
      return refusalFor(err);
    }
  }

  /** What the last snapshot says about history reads: which panes are blocked on a question. */
  private noteHistoryState(snapshot: MuxSnapshot): void {
    this.blockedPanes.clear();
    for (const pane of snapshot.panes) {
      if (isQuestionPane(pane)) this.blockedPanes.add(pane.paneId);
    }
  }

  /**
   * The revision of a pane: one counter per pane that moves exactly when the pane's SCREEN text
   * differs from the last screen text any read saw. The core has no revision of its own, and the
   * phone's tap guard compares the revision of the card it drew with that of a fresh read, so every
   * view (the phone's 40 lines, the rig's 80, the bridge's own poll) must see the same number for one
   * screen. A counter per view bumped once per view for one change and made the guard refuse a tap
   * right after the screen changed as "changed". History and stitched rows never feed it.
   */
  private revisionFor(paneId: string, screenText: string): number {
    const entry = this.revisions.get(paneId);
    if (entry === undefined) {
      this.revisions.set(paneId, { revision: 1, lastScreen: screenText });
      return 1;
    }
    if (entry.lastScreen === screenText) return entry.revision;
    entry.revision += 1;
    entry.lastScreen = screenText;
    return entry.revision;
  }

  /** Drop the revision of every pane the core no longer lists. The map's only shrink path. */
  private forgetGonePanes(snapshot: MuxSnapshot): void {
    if (this.revisions.size === 0) return;
    const live = new Set(snapshot.panes.map((pane) => pane.paneId));
    for (const paneId of this.revisions.keys()) {
      if (!live.has(paneId)) this.revisions.delete(paneId);
    }
  }
}

/**
 * How long {@link HerdrCoreMux.foregroundProcesses} may trail a process that just took a terminal. It
 * answers from the last snapshot. The core reads the foreground about twice a second, and its
 * `foreground` event pokes a fresh snapshot at once; with the event stream down the poll runs every 1.5 s
 * (`COLLIE_POLL_MS`). So a new foreground shows within about 2.2 s, and a hook edge an agent typed into
 * the terminal's shell sends before that is held this long instead of dropped (bridge/surface/edges.ts).
 */
export const HERDR_CORE_FOREGROUND_LAG_MS = 3000;

/**
 * herdr-core's entry in the mux registry.
 *
 * `endpoint` is the core's client socket (`COLLIE_MUX_ENDPOINT_HERDR_CORE`). Empty means the one an
 * `hc` in the bridge's environment would dial: `HC_SOCKET`, else
 * `$XDG_RUNTIME_DIR/herdr-core/<HC_SESSION or default>.sock`, else the same under `/run/user/<uid>`.
 */
export const herdrCoreMuxFactory: MuxAdapterFactory = {
  mux: HERDR_CORE_MUX,
  create(target: MuxTarget) {
    return new HerdrCoreMux(new HcClient(herdrCoreSocketFor(target.endpoint), target.timeoutMs || DEFAULT_HC_TIMEOUT_MS));
  },
  /**
   * herdr-core's half of the beacon join (M74 spec 04): the hook edges land on a core terminal, and
   * a Claude's session id reaches the pane, because `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` name it.
   */
  beaconMatcher(target: MuxTarget) {
    return herdrCoreBeaconMatcher(HERDR_CORE_MUX, herdrCoreSocketFor(target.endpoint));
  },
  foregroundLagMs: HERDR_CORE_FOREGROUND_LAG_MS,
  describeTarget(endpoint: string) {
    return `socket ${herdrCoreSocketFor(endpoint)}`;
  },
  hostCandidates: herdrCoreMachineCandidates,
};

/** The socket an endpoint names: itself, or the core's own default when it is blank. */
export function herdrCoreSocketFor(endpoint: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const named = endpoint.trim();
  return named.length > 0 ? named : defaultHcSocket(env, process.getuid?.() ?? 0);
}
