// TERN, BEHIND THE CONTRACT — driving the Tern terminal multiplexer.

import { declareCapabilities } from "../capabilities.ts";
import { TERN_LOGO_SVG } from "./logo.ts";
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
  type MuxPane,
  type MuxRefusalOutcome,
  type MuxSession,
  type MuxSnapshot,
  type MuxSpace,
  type MuxSpaceRequest,
  type MuxSubscription,
  type MuxTab,
  type MuxSplitRequest,
  type MuxTabRequest,
  type MuxWatchOptions,
} from "../types.ts";
import {
  resolveTernBinary,
  SpawnTernExec,
  TIMED_OUT_CODE,
  type TernExec,
  type TernRunResult,
} from "./exec.ts";
import { EXTENDED_ONLY_CHORDS } from "../keys.ts";
import { toTernKey, TERN_UNSENDABLE_KEYS } from "./keys.ts";
import { ternBeaconMatcher } from "./markers.ts";
import {
  parseListing,
  saysNoBlock,
  saysNoSession,
  saysUnreachable,
  type TernLsResult,
} from "./protocol.ts";
import { TernWatch } from "./watch.ts";

export const TERN_MUX = "tern";

/** `MuxTarget.options` key carrying the tern binary's absolute path. Opaque to the registry, by rule. */
export const TERN_BINARY_OPTION = "ternBin";

/**
 * The upper bound on one typed message, in UTF-8 bytes.
 *
 * Text rides argv, and Linux caps a single argv element at `MAX_ARG_STRLEN`, 128 KiB including the
 * terminating NUL. Past it `Bun.spawn` throws, which would read as `unreachable`. A message past the
 * bound is `refused` and NOT split: ADR 0010, because an agent reads a burst of input as one paste.
 * Tern's stdin form, which would lift the cap and keep the text out of `ps`, is not probed yet.
 */
export const MAX_TYPED_BYTES = 128 * 1024 - 1;

interface RevisionEntry {
  revision: number;
  variants: Map<string, string>;
}

export class TernMux implements MuxAdapter {
  readonly mux = TERN_MUX;
  readonly logo = TERN_LOGO_SVG;

  readonly capabilities = declareCapabilities({
    supports: [
      "paneGrid",
      "gridScrollback",
      "typeText",
      "sendKeys",
      "closePane",
      "setFocus",
      "createTab",
      "renameTab",
      "closeTab",
      "createSpace",
      "pushTopologyEvents",
    ],
    spaces: "many",
    topologyLatency: { kind: "push" },
    unsupportedKeys: [...TERN_UNSENDABLE_KEYS, ...EXTENDED_ONLY_CHORDS],
  });

  private readonly revisions = new Map<string, RevisionEntry>();

  constructor(private readonly exec: TernExec) {}

  async reachable(): Promise<boolean> {
    try {
      const res = await this.exec.run(["ls", "--json"]);
      return res.code === 0;
    } catch {
      return false;
    }
  }

  async snapshot(): Promise<MuxSnapshot> {
    const res = await this.attemptSnapshot();
    if (!res.ok) {
      if (res.reason === "unreachable") throw new Error(res.detail);
      throw new Error(`failed to read tern snapshot: ${res.detail}`);
    }
    return res.value;
  }

  /**
   * The snapshot as an outcome. The write methods that must look before they act use this one, so a
   * tern that is down answers `unreachable` like every other write, and never throws past the port.
   */
  private async attemptSnapshot(): Promise<MuxOutcome<MuxSnapshot>> {
    const res = await this.attemptRun(["ls", "--json"]);
    if (!res.ok) return res;
    try {
      return muxOk(this.buildSnapshot(parseListing(res.value.stdout)));
    } catch (err) {
      return muxRefused(`unreadable tern listing: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async refresh(): Promise<void> {
    // Round trips to tern CLI are always fresh.
    return Promise.resolve();
  }

  async readGrid(paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> {
    const args = ["capture", paneId];
    if (request.styling === "preserve") args.push("--ansi");
    if (request.scope === "recent") args.push("--scrollback");

    const result = await this.attemptRun(args);
    if (!result.ok) return result;

    const captured = result.value.stdout.replace(/\n$/u, "").split("\n");
    const kept = captured.slice(Math.max(0, captured.length - request.lines));
    const text = kept.join("\n");
    return muxOk({
      paneId,
      text,
      truncated: captured.length > kept.length,
      revision: this.advanceRevision(paneId, `${request.scope}|${request.styling}|${String(request.lines)}`, text),
    });
  }

  async readLogicalText(paneId: string, lines: number): Promise<MuxOutcome<string>> {
    const result = await this.attemptRun(["capture", paneId]);
    if (!result.ok) return result;
    const captured = result.value.stdout.replace(/\n$/u, "").split("\n");
    const kept = captured.slice(Math.max(0, captured.length - lines));
    return muxOk(kept.join("\n"));
  }

  async typeText(paneId: string, text: string): Promise<MuxAck> {
    if (text.length === 0) return muxAck();
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_TYPED_BYTES) {
      return muxRefused(
        `tern takes typed text as a command-line argument, which the kernel caps at ${String(MAX_TYPED_BYTES)} bytes — this message is ${String(bytes)}`,
      );
    }
    // `--` ends Tern's options, so a text that starts with a dash is typed and not read as a flag.
    // Probed on 0.4.5 for `text`: without it `--help` printed Tern's help, and with it `--help` and
    // `- item` were typed as written (PR 356). `paste` takes the same form.
    const args = ["send", paneId, text.includes("\n") ? "paste" : "text", "--", text];
    const res = await this.attemptWrite(args, (detail) =>
      muxUnconfirmed(`Tern did not confirm the text written to ${paneId} in time (${detail}). It may still arrive, so it was not written again.`),
    );
    if (!res.ok) return res;
    return muxAck();
  }

  async writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck> {
    const translated: string[] = [];
    for (const key of keys) {
      const res = toTernKey(key);
      if (!res.ok) {
        if (res.reason === "meta") {
          return muxRefused("Tern cannot send meta chords: terminal PTYs do not receive Super/Command");
        }
        if (res.reason === "extended") {
          return muxRefused(`${key} is not known to reach a Tern pane as itself rather than as the plain key, so it is refused rather than mis-sent`);
        }
        return muxRefused(`Tern cannot send key: ${key}`);
      }
      translated.push(res.key);
    }
    const res = await this.attemptWrite(["send", paneId, "keys", ...translated], (detail) =>
      muxUnconfirmed(`Tern did not confirm the keys on ${paneId} in time (${detail}). They may still arrive, so they were not sent again.`),
    );
    if (!res.ok) return res;
    return muxAck();
  }

  async renamePane(_paneId: string, _label: string | null): Promise<MuxAck> {
    return muxUnsupported("renamePane", "Tern does not support renaming individual panes");
  }

  async closePane(paneId: string): Promise<MuxAck> {
    const res = await this.attemptRun(["close", paneId]);
    if (!res.ok) return res;
    return muxAck();
  }

  async setFocus(paneId: string): Promise<MuxAck> {
    const res = await this.attemptRun(["focus", paneId]);
    if (!res.ok) return res;
    return muxAck();
  }

  /** Declared absent (M110): Tern has no verb that splits one pane beside another */
  splitPane(_request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    return Promise.resolve(muxUnsupported("splitPane", "Tern has no verb that splits one pane beside another"));
  }

  async createTab(request: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    const looked = await this.attemptSnapshot();
    if (!looked.ok) return looked;
    const before = looked.value;
    const args = ["new", "tab"];
    if (request.spaceId) {
      const space = before.spaces.find((s) => s.spaceId === request.spaceId);
      // Without the name tern would put the tab in whichever session it defaults to.
      if (!space) return muxGone(`space ${request.spaceId} is gone`);
      args.push(space.label);
    }
    const cwd = requestedCwd(request.cwd);
    if (cwd) args.push("--cwd", cwd);

    const result = await this.attemptCreate(args);
    if (!result.ok) return result;

    // The tab is made. A snapshot that cannot be read now, or shows no fresh pane, does not say it failed:
    // the route looks (bridge/create-confirm.ts) before anything is said or made again.
    const afterLook = await this.attemptSnapshot();
    if (!afterLook.ok) return muxUnconfirmed(afterLook.detail);
    const beforeIds = new Set(before.panes.map((p) => p.paneId));
    const created = afterLook.value.panes.find((p) => p.alive && !beforeIds.has(p.paneId));
    if (created) {
      if (request.label && request.label.trim()) {
        await this.attemptRun(["rename", created.paneId, request.label.trim()]);
      }
      return muxOk({
        paneId: created.paneId,
        spaceId: created.spaceId,
        spaceLabel: created.spaceLabel,
        tabId: created.tabId,
        cwd: created.cwd,
      });
    }
    return muxUnconfirmed("tab was created but fresh pane was not found");
  }

  async renameTab(tabId: string, label: string): Promise<MuxAck> {
    const looked = await this.attemptSnapshot();
    if (!looked.ok) return looked;
    const snap = looked.value;
    const tab = snap.tabs.find((t) => t.tabId === tabId);
    if (!tab) return muxGone(`tab ${tabId} is gone`);
    const pane = snap.panes.find((p) => p.tabId === tabId && p.alive);
    if (!pane) return muxGone(`tab ${tabId} has no live panes`);
    const res = await this.attemptRun(["rename", pane.paneId, label]);
    if (!res.ok) return res;
    return muxAck();
  }

  async closeTab(tabId: string): Promise<MuxAck> {
    const looked = await this.attemptSnapshot();
    if (!looked.ok) return looked;
    const tabPanes = looked.value.panes.filter((p) => p.tabId === tabId);
    if (tabPanes.length === 0) return muxGone(`tab ${tabId} is gone`);
    for (const pane of tabPanes) {
      const res = await this.attemptRun(["close", pane.paneId]);
      if (!res.ok && res.reason !== "gone") return res;
    }
    return muxAck();
  }

  async createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    const looked = await this.attemptSnapshot();
    if (!looked.ok) return looked;
    const before = looked.value;
    const label = request.label?.trim() || `session-${String(Date.now())}`;
    const args = ["new", "session", label];
    const cwd = requestedCwd(request.cwd);
    if (cwd) args.push("--cwd", cwd);

    const result = await this.attemptCreate(args);
    if (!result.ok) return result;

    // The session is made: see createTab for why a failed read is not a failed create.
    const afterLook = await this.attemptSnapshot();
    if (!afterLook.ok) return muxUnconfirmed(afterLook.detail);
    const beforeIds = new Set(before.panes.map((p) => p.paneId));
    const created = afterLook.value.panes.find((p) => p.alive && !beforeIds.has(p.paneId));
    if (created) {
      return muxOk({
        paneId: created.paneId,
        spaceId: created.spaceId,
        spaceLabel: created.spaceLabel,
        tabId: created.tabId,
        cwd: created.cwd,
      });
    }
    return muxUnconfirmed("space was created but fresh pane was not found");
  }

  async listSessions(): Promise<MuxOutcome<readonly MuxSession[]>> {
    return muxUnsupported("listSessions", "Tern spaces are its sessions; listing separate daemons is not supported");
  }

  watch(options: MuxWatchOptions): MuxSubscription {
    return new TernWatch(this.exec, options);
  }

  /**
   * A create's own run. One killed on its budget (`TIMED_OUT_CODE`) may still have made the tab or the
   * session, so it is `unconfirmed` and not `unreachable`: the route looks in the snapshot before it says
   * anything (bridge/create-confirm.ts).
   */
  private async attemptCreate(args: readonly string[]): Promise<MuxOutcome<TernRunResult>> {
    let result: TernRunResult;
    try {
      result = await this.exec.run(args);
    } catch (err) {
      return muxUnreachable(err instanceof Error ? err.message : String(err));
    }
    if (result.code === TIMED_OUT_CODE) return muxUnconfirmed(result.stderr.trim());
    return result.code === 0 ? muxOk(result) : refusalFor(result);
  }

  private async attemptRun(args: readonly string[], stdin?: string): Promise<MuxOutcome<TernRunResult>> {
    let result: TernRunResult;
    try {
      result = await this.exec.run(args, stdin);
    } catch (err) {
      return muxUnreachable(err instanceof Error ? err.message : String(err));
    }
    return result.code === 0 ? muxOk(result) : refusalFor(result);
  }

  /**
   * One run that writes into a pane (M100 spec 03). A tern killed on its time budget
   * ({@link TIMED_OUT_CODE}) is no refusal: it may have taken the text or the keys before it hung, so it
   * answers `unconfirmed` with the caller's sentence, and the Send Protocol's next read decides. Every
   * other answer is {@link attemptRun}'s.
   */
  private async attemptWrite(args: readonly string[], unconfirmed: (detail: string) => MuxRefusalOutcome): Promise<MuxOutcome<TernRunResult>> {
    let result: TernRunResult;
    try {
      result = await this.exec.run(args);
    } catch (err) {
      return muxUnreachable(err instanceof Error ? err.message : String(err));
    }
    if (result.code === TIMED_OUT_CODE) return unconfirmed(result.stderr.trim() || `tern exited ${String(result.code)}`);
    return result.code === 0 ? muxOk(result) : refusalFor(result);
  }

  private advanceRevision(paneId: string, variant: string, text: string): number {
    const tracked = this.revisions.get(paneId) ?? { revision: 1, variants: new Map<string, string>() };
    this.revisions.set(paneId, tracked);
    const digest = contentDigest(text);
    const previous = tracked.variants.get(variant);
    if (previous === undefined) {
      if (tracked.variants.size > 0) tracked.revision += 1;
    } else if (previous !== digest) {
      tracked.revision += 1;
    }
    tracked.variants.delete(variant);
    tracked.variants.set(variant, digest);
    return tracked.revision;
  }

  private buildSnapshot(ls: TernLsResult): MuxSnapshot {
    const spaces: MuxSpace[] = [];
    const tabs: MuxTab[] = [];
    const panes: MuxPane[] = [];

    for (let sIdx = 0; sIdx < ls.sessions.length; sIdx++) {
      const s = ls.sessions[sIdx];
      if (!s) continue;
      const spaceId = String(s.id);
      const spaceLabel = s.name;
      const spaceNumber = sIdx + 1;
      const liveBlocksInSession = s.tabs.flatMap((t) => t.blocks).filter((b) => b.live && b.exited == null);
      const activeTab = s.tabs.find((t) => t.shown) ?? s.tabs[0];
      const activeTabId = activeTab ? String(activeTab.id) : "";

      spaces.push({
        spaceId,
        number: spaceNumber,
        label: spaceLabel,
        focused: s.shown,
        activeTabId,
        tabCount: s.tabs.length,
        paneCount: liveBlocksInSession.length,
        folder: liveBlocksInSession[0]?.cwd,
      });

      for (const t of s.tabs) {
        const tabId = String(t.id);
        const liveBlocksInTab = t.blocks.filter((b) => b.live && b.exited == null);

        tabs.push({
          tabId,
          spaceId,
          number: t.number,
          // The bare number, as Herdr labels an unnamed tab: the web hides a positional label
          // (`isUnnamedTab`), and would show `Tab 1` as if somebody had chosen it.
          label: t.name ?? String(t.number),
          focused: t.shown,
          paneCount: liveBlocksInTab.length,
        });

        for (const b of t.blocks) {
          const paneId = String(b.id);
          const alive = Boolean(b.live && b.exited == null);

          const pane: MuxPane = {
            paneId,
            spaceId,
            spaceLabel,
            spaceNumber,
            tabId,
            tabLabel: t.name ?? undefined,
            tabNamed: t.name != null ? true : undefined,
            cwd: b.cwd ?? "",
            // Tern's `focused` is per TAB: every tab remembers its own focused block, so a session
            // with three tabs reports three. The block the terminal shows is the one focused in the
            // shown tab of the shown session — the contract allows one per space, never one per tab.
            focused: Boolean(s.shown && t.shown && b.focused),
            alive,
            agent: "shell",
            status: "unknown",
            terminalTitle: b.title ?? undefined,
            readableLines: (b.rows ?? 24) + 10000,
          };
          panes.push(pane);
        }
      }
    }
    return { panes, spaces, tabs };
  }
}

function refusalFor(result: TernRunResult): MuxRefusalOutcome {
  if (saysNoBlock(result.stderr)) return muxGone(result.stderr.trim());
  if (saysNoSession(result.stderr)) return muxGone(result.stderr.trim());
  if (saysUnreachable(result.code, result.stderr)) return muxUnreachable(result.stderr.trim());
  return muxRefused(result.stderr.trim() || `tern exited ${String(result.code)}`);
}

function contentDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

export const ternMuxFactory: MuxAdapterFactory = {
  mux: TERN_MUX,
  create(target: MuxTarget) {
    const binary = resolveTernBinary(target.options[TERN_BINARY_OPTION] ?? "");
    const exec = new SpawnTernExec(binary, target.endpoint, target.timeoutMs || 5000);
    return new TernMux(exec);
  },
  beaconMatcher(target: MuxTarget) {
    const binary = resolveTernBinary(target.options[TERN_BINARY_OPTION] ?? "");
    const exec = new SpawnTernExec(binary, target.endpoint, target.timeoutMs || 5000);
    return ternBeaconMatcher(TERN_MUX, exec, target.endpoint);
  },
  describeTarget(endpoint: string) {
    return endpoint.trim() ? `socket ${endpoint.trim()}` : "its default socket";
  },
};
