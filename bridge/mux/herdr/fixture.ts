// HERDR'S CONFORMANCE FIXTURE — what lets the reference adapter be proved with no Herdr on the box.
//
// NOT a production module and not imported by one. `bridge/index.ts` builds `HerdrMux` over a real
// `HerdrClient`; this file builds the same adapter over a fake of the same shape (`HerdrRpc`), so the
// conformance engine (../conformance.ts) drives the WHOLE translation layer — the wire joins, the key
// spelling, the event split, the refusal mapping — without a socket.
//
// WHY A HAND-WRITTEN FAKE AND NOT `bridge/crew/fake-herdr.ts`. That one is a real unix-socket daemon,
// because its subject is the crew TRANSPORT: two Collie processes and a live connection between them.
// Conformance's subject is the adapter, and the five things it has to simulate — a reconnect, a
// multiplexer restart, an out-of-band rename, changed pane content, a pane dying — are state
// transitions, not bytes. Doing them in memory keeps the pure layer deterministic and keeps it
// runnable where a unix socket is not.
//
// WHAT IT MODELS, AND WHY EACH DETAIL IS THERE. Every answer below is Herdr's documented behaviour
// (HERDR_API.md), because a fake that is kinder than the real server proves nothing:
//   • an unknown id answers `pane_not_found` / `tab_not_found` / `workspace_not_found` — the codes the
//     adapter turns into the contract's `gone`;
//   • `pane.read` never sets `truncated` (it is always false on the real server, which is why
//     `readableLines` exists at all) and `visible` vs `recent` really do return different depths;
//   • `format:"ansi"` carries SGR and `format:"text"` carries none, so the contract's `styling`
//     request is a real branch rather than a field nobody reads;
//   • ids are the session's, so they survive a restart — that is the Herdr promise identity rule 2
//     rests on, and the fake would be lying if it minted fresh ones.

import type { AgentStatus } from "../../types.ts";
import type { MuxConformanceFixture, MuxConformanceWorld, MuxWrite, MuxWriteFailure } from "../conformance.ts";
import { HerdrMux } from "./adapter.ts";
import type {
  CreatedShell,
  EventStream,
  HerdrRpc,
  PaneLayout,
  PaneRead,
  SubscribeOptions,
  WireForegroundProcess,
  WirePane,
  WireProcessInfo,
  WireSnapshot,
  WireTab,
  WireWorkspace,
} from "./client.ts";
import { HerdrNoReply, HerdrTimeout } from "./client.ts";

const IDLE: AgentStatus = "idle";

// SGR only — a colour on and a reset off. `pane.read format:"ansi"` carries exactly this much and no
// cursor sequence, which is the whole reason Collie can render the grid without an emulator.
const GREEN = "\u001b[32m";
const RESET = "\u001b[0m";

/** One live subscriber of the fake's event stream. */
interface Subscriber {
  readonly opts: SubscribeOptions;
  down: boolean;
}

/** A pane's rendered text, split the way Herdr's two read sources split it. */
interface FakeScreen {
  /** Lines that have scrolled off the viewport — what only a `recent` read reaches. */
  history: string[];
  /** Lines on screen now — what a `visible` read returns. */
  viewport: string[];
}

/** The error a Herdr server answers with for an id it does not know. `client.ts` folds it into this. */
function notFound(method: string, code: string, id: string): Error {
  return new Error(`herdr ${method}: ${code}: ${id} not found`);
}

/**
 * What the client gives for a dead socket: the dial's own error. On Linux and macOS the client dials
 * with Bun.connect, which says "Failed to connect" with the system code (ECONNREFUSED for a socket
 * nobody listens on, ENOENT for a missing one; read off Bun 2026-11-13). Nothing went out, so the
 * adapter answers `unreachable`.
 */
function dialRefused(): Error {
  return Object.assign(new Error("Failed to connect"), { code: "ECONNREFUSED", errno: -111, syscall: "connect" });
}

/**
 * A Herdr control socket, in memory, behaving as the documented one does.
 *
 * Implements {@link HerdrRpc} — the narrow shape `HerdrMux` depends on — so the adapter under test is
 * the real one, unmodified.
 */
export class FakeHerdr implements HerdrRpc {
  /**
   * The next text write fails once (M100 spec 03): `stall` gets no answer in time, `refuse` is told no,
   * `closed` loses its connection after the request went out.
   */
  nextWrite: MuxWriteFailure | null = null;
  /** The next key write fails once, the same three ways (M100 spec 03). */
  nextKeys: MuxWriteFailure | null = null;

  private workspaces: WireWorkspace[] = [];
  private tabs: WireTab[] = [];
  private panes: WirePane[] = [];
  private readonly screens = new Map<string, FakeScreen>();
  /** Foreground processes per pane — what `pane.process_info` answers. Empty unless seeded. */
  private readonly processes = new Map<string, WireForegroundProcess[]>();
  private readonly subscribers = new Set<Subscriber>();
  private readonly recorded: MuxWrite[] = [];
  /** Every `worktree.open` the adapter asked for, in order. */
  readonly worktreeOpens: { cwd: string; path: string; label?: string }[] = [];
  /** The space `worktree.open` made for each checkout path, so a second open finds it. */
  private readonly openedWorktrees = new Map<string, CreatedShell>();
  /** Never decreases, and never reused — so a fresh pane can never land on a dead pane's id. */
  private minted = 0;
  /** False while the adapter's connection is down: every RPC rejects, as a closed socket does. */
  private connected = true;
  /** Tabs that show one pane zoomed (`pane.zoom`). Read by `pane.layout`; a split unzooms, as herdr 0.9.5 does. */
  private readonly zoomedTabs = new Set<string>();
  /** Pane sizes in cells, for `pane.layout`. A pane not named here is 120 by 40. */
  private readonly sizes = new Map<string, { width: number; height: number }>();
  /** Verbs this server answers "unknown variant" for, as a Herdr that predates them does. */
  readonly unknownVerbs = new Set<string>();

  constructor() {
    this.seed();
  }

  // ── What the fixture drives ────────────────────────────────────────────────

  writes(): readonly MuxWrite[] {
    return this.recorded;
  }

  /**
   * The connection drops and comes back.
   *
   * Invisible to a caller by construction, and that is the Herdr truth rather than a shortcut: RPC is
   * one-shot, so every call already opens its own connection (HERDR_API.md § Transport). What the
   * conformance check is really asking is whether the adapter mints ids per-connection — it must not,
   * and this proves it does not.
   */
  async reconnect(): Promise<void> {
    this.connected = false;
    await Promise.resolve();
    this.connected = true;
  }

  /**
   * The multiplexer process restarts with its session intact.
   *
   * Every record is REBUILT as a fresh object carrying the same ids and the same values, which is
   * what makes the identity check meaningful: an adapter caching object identity, or deriving an id
   * from anything ephemeral, fails here and nowhere else.
   */
  async restartMux(): Promise<void> {
    this.workspaces = this.workspaces.map((workspace) => ({ ...workspace }));
    this.tabs = this.tabs.map((tab) => ({ ...tab }));
    this.panes = this.panes.map((pane) => ({ ...pane }));
    for (const subscriber of this.subscribers) this.fireDown(subscriber, "connection closed");
    await Promise.resolve();
  }

  /** The operator renames a pane in Herdr's own TUI. Collie learns it on the next poll. */
  async renameOutOfBand(paneId: string, label: string): Promise<void> {
    const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane !== undefined) pane.label = label;
    await Promise.resolve();
  }

  /**
   * The PROGRAM in a pane prints an OSC title. Herdr keeps it in its OWN field, so this fixture is
   * the one that shows what a two-slot multiplexer gets for free: the operator's `label` is not
   * touched, and the adapter needs no memory to keep the two apart.
   */
  async setProgramTitle(paneId: string, title: string): Promise<void> {
    const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane !== undefined) pane.terminal_title = title;
    await Promise.resolve();
  }

  /** The pane paints another line. What a keystroke landing would have done. */
  async changePane(paneId: string): Promise<void> {
    const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
    const screen = this.screens.get(paneId);
    if (pane !== undefined && screen !== undefined) {
      screen.viewport.push(`● changed at ${String(pane.revision + 1)}`);
      pane.revision += 1;
    }
    await Promise.resolve();
  }

  /** The pane's process ends; Herdr drops it from `pane.list` and answers `pane_not_found` after. */
  async endPane(paneId: string): Promise<void> {
    this.panes = this.panes.filter((pane) => pane.pane_id !== paneId);
    this.screens.delete(paneId);
    this.processes.delete(paneId);
    await Promise.resolve();
  }

  /**
   * The operator scrolls a pane's viewport up `offset` rows (0 is the live bottom), as `pane.scroll`
   * does: never past the top of the scrollback.
   */
  scrollPane(paneId: string, offset: number): void {
    const pane = this.pane("pane.scroll", paneId);
    if (!pane.scroll) throw new Error(`fake herdr: ${paneId} has no scroll geometry`);
    const history = this.screens.get(paneId)?.history.length ?? 0;
    pane.scroll = { ...pane.scroll, offset_from_bottom: Math.max(0, Math.min(offset, history)) };
  }

  /** The pane's foreground group becomes these processes. */
  setProcesses(paneId: string, processes: WireForegroundProcess[]): void {
    this.processes.set(paneId, processes);
  }

  /** The operator renames a tab in Herdr's own TUI, with the event stream saying nothing. */
  async pokeTopologyOutOfBand(): Promise<void> {
    const tab = this.tabs[0];
    if (tab !== undefined) tab.label = `out-of-band-${String(this.tabs.length)}`;
    await Promise.resolve();
  }

  /** Announce a herd-structure change on the event stream. */
  pokeTopology(): void {
    this.emit("pane_created", { pane_id: "" });
  }

  /** Announce one pane's change on the event stream. */
  pokePane(paneId: string): void {
    this.emit("pane_agent_status_changed", { pane_id: paneId });
  }

  /** Bring every stream down and forget them. Idempotent. */
  shutdown(): void {
    for (const subscriber of this.subscribers) this.fireDown(subscriber, "closed");
    this.subscribers.clear();
  }

  // ── The RPCs (HerdrRpc) ────────────────────────────────────────────────────

  async ping(): Promise<boolean> {
    return this.connected;
  }

  async sessionSnapshot(): Promise<WireSnapshot> {
    this.assertConnected();
    return {
      version: "0.7.5",
      protocol: 16,
      workspaces: this.workspaces,
      tabs: this.tabs,
      panes: this.panes,
    };
  }

  async listWorkspaces(): Promise<WireWorkspace[]> {
    this.assertConnected();
    return this.workspaces;
  }

  async listPanes(): Promise<WirePane[]> {
    this.assertConnected();
    return this.panes;
  }

  async getPane(paneId: string): Promise<WirePane> {
    return this.pane("pane.get", paneId);
  }

  async listTabs(): Promise<WireTab[]> {
    this.assertConnected();
    return this.tabs;
  }

  async readPane(paneId: string, source: string, lines: number, format = "text"): Promise<PaneRead> {
    const pane = this.pane("pane.read", paneId);
    const screen = this.screens.get(paneId) ?? { history: [], viewport: [] };
    // A `visible` read is the viewport where the operator left it: scrolled up `offset_from_bottom`
    // rows, it shows older rows and not the live screen, as Herdr's own does.
    const offset = pane.scroll?.offset_from_bottom ?? 0;
    const rows = [...screen.history, ...screen.viewport];
    const all =
      source === "visible"
        ? rows.slice(Math.max(0, rows.length - offset - screen.viewport.length), rows.length - offset)
        : rows;
    const shown = all.slice(Math.max(0, all.length - lines));
    // SGR only, and only in `ansi` — colour and weight, never a cursor move (ADR 0008).
    const paint = (line: string) => (format === "ansi" ? `${GREEN}${line}${RESET}` : line);
    return {
      pane_id: paneId,
      text: shown.map(paint).join("\n"),
      // Herdr's own flag is ALWAYS false, even when a read demonstrably cut scrollback off. A fake
      // that set it would let an adapter gate on a signal the real server never raises.
      truncated: false,
      revision: pane.revision,
    };
  }

  async processInfo(paneId: string): Promise<WireProcessInfo> {
    this.pane("pane.process_info", paneId);
    return { pane_id: paneId, foreground_processes: this.processes.get(paneId) ?? [] };
  }

  async sendPaneText(paneId: string, text: string): Promise<void> {
    this.pane("pane.send_text", paneId);
    const failing = this.nextWrite;
    this.nextWrite = null;
    if (failing === "stall") throw new HerdrTimeout("pane.send_text", 5000);
    if (failing === "closed") throw new HerdrNoReply("pane.send_text");
    if (failing === "refuse") throw new Error("herdr pane.send_text: internal_error: the pane did not take the input");
    this.recorded.push({ paneId, kind: "text", payload: [text] });
  }

  async sendPaneKeys(paneId: string, keys: string[]): Promise<void> {
    this.pane("pane.send_keys", paneId);
    const failing = this.nextKeys;
    this.nextKeys = null;
    if (failing === "stall") throw new HerdrTimeout("pane.send_keys", 5000);
    if (failing === "closed") throw new HerdrNoReply("pane.send_keys");
    if (failing === "refuse") throw new Error("herdr pane.send_keys: internal_error: the pane did not take the keys");
    this.recorded.push({ paneId, kind: "keys", payload: [...keys] });
  }

  async renamePane(paneId: string, label: string | null): Promise<void> {
    const pane = this.pane("pane.rename", paneId);
    if (label === null) delete pane.label;
    else pane.label = label;
  }

  async closePane(paneId: string): Promise<void> {
    this.pane("pane.close", paneId);
    await this.endPane(paneId);
  }

  /**
   * Focus one pane — and exactly one, across the whole herd.
   *
   * The real server moves the tab and the workspace with the pane (client.ts § focusPane), and the
   * fixture's tabs and workspaces carry their own `focused` flags, so both are moved here too. Anything
   * less would let an adapter pass conformance while leaving two panes claiming the operator's screen.
   */
  async focusPane(paneId: string): Promise<void> {
    const target = this.pane("pane.focus", paneId);
    for (const pane of this.panes) pane.focused = pane.pane_id === target.pane_id;
    for (const tab of this.tabs) tab.focused = tab.tab_id === target.tab_id;
    for (const workspace of this.workspaces) workspace.focused = workspace.workspace_id === target.workspace_id;
  }

  async createTab(workspaceId: string, opts: { label?: string; cwd?: string } = {}): Promise<CreatedShell> {
    const workspace = this.workspace("tab.create", workspaceId);
    const tab = this.newTab(workspace, opts.label ?? String(workspace.tab_count + 1));
    const pane = this.newPane(tab, opts.cwd ?? "/tmp");
    return { paneId: pane.pane_id, workspaceId: workspace.workspace_id, tabId: tab.tab_id, cwd: pane.cwd };
  }

  /**
   * `pane.split`, as the real server answered it on a scratch session (client.ts § splitPane): a new pane in the
   * anchor's tab, the anchor's folder when none is asked, and NO focus change anywhere.
   */
  async splitPane(paneId: string, direction: "right" | "down", opts: { cwd?: string } = {}): Promise<CreatedShell> {
    this.refuseUnknown("pane.split");
    const anchor = this.pane("pane.split", paneId);
    const tab = this.tab("pane.split", anchor.tab_id);
    const pane = this.newPane(tab, opts.cwd ?? anchor.cwd);
    // As probed on herdr 0.9.5: the split unzooms its tab, and halves the anchor with no border cell, a 1 wide
    // anchor giving a 0 wide pane. It refuses neither.
    this.zoomedTabs.delete(tab.tab_id);
    const size = this.sizeOf(paneId);
    const half = direction === "right" ? { width: Math.ceil(size.width / 2), height: size.height } : { width: size.width, height: Math.ceil(size.height / 2) };
    this.sizes.set(paneId, half);
    this.sizes.set(pane.pane_id, direction === "right" ? { width: size.width - half.width, height: size.height } : { width: size.width, height: size.height - half.height });
    return { paneId: pane.pane_id, workspaceId: pane.workspace_id, tabId: pane.tab_id, cwd: pane.cwd };
  }

  /** `pane.layout`: whether the pane's tab is zoomed, and the size of each pane in it. */
  async paneLayout(paneId: string): Promise<PaneLayout> {
    this.refuseUnknown("pane.layout");
    const anchor = this.pane("pane.layout", paneId);
    const panes = this.panes.filter((pane) => pane.tab_id === anchor.tab_id).map((pane) => {
      const size = this.sizeOf(pane.pane_id);
      return { paneId: pane.pane_id, width: size.width, height: size.height };
    });
    return { zoomed: this.zoomedTabs.has(anchor.tab_id), panes };
  }

  /** Zoom the tab a pane is in, as `pane.zoom { mode: "on" }` would, but moving no focus (a test's set-up). */
  zoomTab(paneId: string): void {
    this.zoomedTabs.add(this.pane("pane.zoom", paneId).tab_id);
  }

  /** Whether the tab with this id is zoomed. Read by the unit tests. */
  tabZoomed(tabId: string): boolean {
    return this.zoomedTabs.has(tabId);
  }

  /** Set one pane's size in cells, as a person's terminal and earlier splits would have made it. */
  setPaneSize(paneId: string, width: number, height: number): void {
    this.sizes.set(paneId, { width, height });
  }

  private sizeOf(paneId: string): { width: number; height: number } {
    return this.sizes.get(paneId) ?? { width: 120, height: 40 };
  }

  /** The error a Herdr that predates a verb answers, as the client folds it (`herdr <verb>: invalid_request: …`). */
  private refuseUnknown(verb: string): void {
    if (!this.unknownVerbs.has(verb)) return;
    throw new Error(`herdr ${verb}: invalid_request: invalid request: unknown variant \`${verb}\`, expected one of \`ping\`, \`pane.list\``);
  }

  async renameTab(tabId: string, label: string): Promise<void> {
    this.tab("tab.rename", tabId).label = label;
  }

  /** `workspace.move`: a gap index counted before the workspace is taken out, as herdr 0.9.5 reads it. Renumbers. */
  async moveWorkspace(workspaceId: string, insertIndex: number): Promise<void> {
    this.refuseUnknown("workspace.move");
    const moved = this.workspace("workspace.move", workspaceId);
    if (insertIndex > this.workspaces.length) throw new Error(`herdr workspace.move: workspace_move_failed: insert_index ${String(insertIndex)} is out of bounds`);
    const from = this.workspaces.indexOf(moved);
    const to = from < insertIndex ? insertIndex - 1 : insertIndex;
    this.workspaces = this.workspaces.toSpliced(from, 1).toSpliced(to, 0, moved);
    this.workspaces.forEach((workspace, i) => {
      workspace.number = i + 1;
    });
  }

  /** `tab.move`: the same gap index inside the tab's workspace. The tab keeps its number, as in herdr. */
  async moveTab(tabId: string, insertIndex: number): Promise<void> {
    this.refuseUnknown("tab.move");
    const moved = this.tab("tab.move", tabId);
    const siblings = this.tabs.filter((tab) => tab.workspace_id === moved.workspace_id);
    if (insertIndex > siblings.length) throw new Error(`herdr tab.move: tab_move_failed: insert_index ${String(insertIndex)} is out of bounds`);
    const from = siblings.indexOf(moved);
    const to = from < insertIndex ? insertIndex - 1 : insertIndex;
    const reordered = siblings.toSpliced(from, 1).toSpliced(to, 0, moved);
    const others = this.tabs.filter((tab) => tab.workspace_id !== moved.workspace_id);
    const first = this.tabs.findIndex((tab) => tab.workspace_id === moved.workspace_id);
    this.tabs = [...others.slice(0, first), ...reordered, ...others.slice(first)];
  }

  async closeTab(tabId: string): Promise<void> {
    this.tab("tab.close", tabId);
    // A tab close is a bulk pane close — live-verified against the real server.
    for (const pane of this.panes.filter((candidate) => candidate.tab_id === tabId)) {
      this.screens.delete(pane.pane_id);
    }
    this.panes = this.panes.filter((pane) => pane.tab_id !== tabId);
    this.tabs = this.tabs.filter((tab) => tab.tab_id !== tabId);
  }

  async createWorkspace(opts: { cwd: string; label?: string }): Promise<CreatedShell> {
    const workspace = this.newWorkspace(opts.label ?? `space ${String(this.workspaces.length + 1)}`);
    const tab = this.newTab(workspace, "1");
    const pane = this.newPane(tab, opts.cwd);
    return {
      paneId: pane.pane_id,
      workspaceId: workspace.workspace_id,
      workspaceLabel: workspace.label,
      tabId: tab.tab_id,
      cwd: pane.cwd,
    };
  }

  /**
   * `worktree.open`: the same space a `workspace.create` makes, and the call recorded so a test can
   * see that the adapter asked for it. A checkout that is already open answers with the space that
   * shows it, as Herdr does (`already_open: true`), and opens no second one. The fixture keeps no
   * other worktree record.
   */
  async openWorktree(opts: { cwd: string; path: string; label?: string }): Promise<CreatedShell> {
    this.worktreeOpens.push(opts);
    const open = this.openedWorktrees.get(opts.path);
    if (open !== undefined) return open;
    const created = opts.label === undefined
      ? await this.createWorkspace({ cwd: opts.path })
      : await this.createWorkspace({ cwd: opts.path, label: opts.label });
    this.openedWorktrees.set(opts.path, created);
    return created;
  }

  subscribeEvents(opts: SubscribeOptions): EventStream {
    const subscriber: Subscriber = { opts, down: false };
    this.subscribers.add(subscriber);
    // The real client acks on a round trip, so `up` is never synchronous with the call.
    queueMicrotask(() => {
      if (!subscriber.down) opts.onUp();
    });
    return { close: () => this.fireDown(subscriber, "closed") };
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private assertConnected(): void {
    if (!this.connected) throw dialRefused();
  }

  private pane(method: string, paneId: string): WirePane {
    this.assertConnected();
    const pane = this.panes.find((candidate) => candidate.pane_id === paneId);
    if (pane === undefined) throw notFound(method, "pane_not_found", paneId);
    return pane;
  }

  private tab(method: string, tabId: string): WireTab {
    this.assertConnected();
    const tab = this.tabs.find((candidate) => candidate.tab_id === tabId);
    if (tab === undefined) throw notFound(method, "tab_not_found", tabId);
    return tab;
  }

  private workspace(method: string, workspaceId: string): WireWorkspace {
    this.assertConnected();
    const workspace = this.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (workspace === undefined) throw notFound(method, "workspace_not_found", workspaceId);
    return workspace;
  }

  private emit(event: string, data: { pane_id: string }): void {
    for (const subscriber of this.subscribers) {
      if (!subscriber.down) subscriber.opts.onEvent(event, data);
    }
  }

  private fireDown(subscriber: Subscriber, reason: string): void {
    if (subscriber.down) return;
    subscriber.down = true;
    subscriber.opts.onDown(reason);
  }

  private newWorkspace(label: string): WireWorkspace {
    this.minted += 1;
    const workspace: WireWorkspace = {
      workspace_id: `w${String(this.minted)}`,
      number: this.workspaces.length + 1,
      label,
      focused: this.workspaces.length === 0,
      pane_count: 0,
      tab_count: 0,
      active_tab_id: "",
      agent_status: IDLE,
    };
    this.workspaces.push(workspace);
    return workspace;
  }

  private newTab(workspace: WireWorkspace, label: string): WireTab {
    this.minted += 1;
    const tab: WireTab = {
      tab_id: `t${String(this.minted)}`,
      workspace_id: workspace.workspace_id,
      number: workspace.tab_count + 1,
      label,
      focused: workspace.tab_count === 0,
      pane_count: 0,
      agent_status: IDLE,
    };
    workspace.tab_count += 1;
    if (workspace.active_tab_id === "") workspace.active_tab_id = tab.tab_id;
    this.tabs.push(tab);
    return tab;
  }

  private newPane(tab: WireTab, cwd: string, agent?: string): WirePane {
    this.minted += 1;
    const paneId = `${tab.workspace_id}:p${String(this.minted)}`;
    const pane: WirePane = {
      pane_id: paneId,
      terminal_id: `term${String(this.minted)}`,
      workspace_id: tab.workspace_id,
      tab_id: tab.tab_id,
      focused: false,
      cwd,
      agent_status: agent === undefined ? "unknown" : IDLE,
      revision: 1,
      scroll: { offset_from_bottom: 0, max_offset_from_bottom: 40, viewport_rows: 24 },
    };
    if (agent !== undefined) pane.agent = agent;
    this.panes.push(pane);
    tab.pane_count += 1;
    const workspace = this.workspaces.find((candidate) => candidate.workspace_id === tab.workspace_id);
    if (workspace !== undefined) workspace.pane_count += 1;
    this.screens.set(paneId, {
      history: Array.from({ length: 30 }, (_, i) => `scrollback line ${String(i)} of ${paneId}`),
      viewport: [`$ shell in ${cwd}`, `pane ${paneId} on screen`],
    });
    return pane;
  }

  /**
   * The world every conformance world starts in: three live panes across two spaces and two tabs,
   * one of them an agent pane that has named its session.
   *
   * The engine's world contract asks for exactly this, and the reason is that half the suite would
   * otherwise pass vacuously — a single bare shell proves nothing about `agentDetection`, about a
   * space join, or about an id staying unique across two spaces.
   */
  private seed(): void {
    const first = this.newWorkspace("collie");
    const firstTab = this.newTab(first, "agents");
    const agentPane = this.newPane(firstTab, "/home/dev/collie", "claude");
    agentPane.focused = true;
    agentPane.agent_session = { source: "claude", agent: "claude", kind: "id", value: "0a1b2c3d-session" };
    agentPane.terminal_title = "✳ Writing the conformance suite";
    this.newPane(firstTab, "/home/dev/collie");

    const second = this.newWorkspace("scratch");
    const secondTab = this.newTab(second, "shell");
    this.newPane(secondTab, "/tmp");
  }
}

/**
 * Herdr's entry in the fixture registry (../fixtures.ts).
 *
 * The world is the real {@link HerdrMux} over a {@link FakeHerdr} — the same adapter
 * `bridge/index.ts` builds, with only the socket replaced.
 */
export const herdrConformanceFixture: MuxConformanceFixture = {
  mux: "herdr",
  create(): Promise<MuxConformanceWorld> {
    const fake = new FakeHerdr();
    // Two sessions, because the `listSessions` leg of conformance has to see a real answer: the
    // primary's own socket plus one named session, exactly the shape `./sessions.ts` reads off disk.
    const adapter = new HerdrMux(fake, () => [
      { name: "default", endpoint: "/tmp/collie-conformance/herdr.sock" },
      { name: "conformance", endpoint: "/tmp/collie-conformance/sessions/conformance/herdr.sock" },
    ]);
    return Promise.resolve({
      adapter,
      writes: () => fake.writes(),
      failNextWrite: (how: MuxWriteFailure) => {
        fake.nextWrite = how;
      },
      failNextKeys: (how: MuxWriteFailure) => {
        fake.nextKeys = how;
      },
      connection: true,
      reconnect: () => fake.reconnect(),
      restartMux: () => fake.restartMux(),
      renameOutOfBand: (paneId, label) => fake.renameOutOfBand(paneId, label),
      setProgramTitle: (paneId, title) => fake.setProgramTitle(paneId, title),
      // The operator moves focus in their own TUI. Herdr's own `pane.focus` does exactly this, so the
      // perturbation is the same state change arriving without Collie having asked for it.
      focusOutOfBand: (paneId) => fake.focusPane(paneId),
      changePane: (paneId) => fake.changePane(paneId),
      endPane: (paneId) => fake.endPane(paneId),
      pokeTopologyOutOfBand: () => fake.pokeTopologyOutOfBand(),
      pokeTopology: () => fake.pokeTopology(),
      pokePane: (paneId) => fake.pokePane(paneId),
      close: () => {
        fake.shutdown();
        return Promise.resolve();
      },
    });
  },
};
