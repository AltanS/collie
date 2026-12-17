import { describe, expect, test } from "bun:test";

import { updateStartVerdict, type CrewUpdateRow } from "./update-action.ts";
import { encodeStyledRegion, styledRegionLines } from "../web/src/lib/styled-region.ts";

import {
  afterPaneInput,
  isHeldCancel,
  arrivedRoute,
  SEND_OFF_TEXT,
  isPaneInput,
  isTopologyWrite,
  freeSpaceName,
  paneGateLevel,
  blobRoute,
  BLOB_MAX_BYTES,
  sniffBlobType,
  bridgeConfigBody,
  muxConfigBody,
  muxLogoResponse,
  sessionConfigMux,
  sessionMuxWire,
  BUILD_HEADER,
  cacheControlFor,
  checkAccess,
  launch,
  renamePane,
  renameTab,
  createWorkspace,
  foldersBody,
  parseStarFolderRequest,
  serveFolderRoute,
  type FolderRouteCaller,
  marksPaneSeen,
  SEEN_HEADER,
  deviceAuth,
  guard,
  type PairingGate,
  historyParams,
  discoverProcesses,
  discoveryHints,
  journalRefOf,
  noSessionDetail,
  paneScreen,
  isHostAllowed,
  isLoopbackPeer,
  isReservedAuthPath,
  reservedAuthPlaceholder,
  reservedAuthReturn,
  keysPane,
  cacheRulesRoute,
  launchersRoute,
  normalizeTabLabel,
  renameSpace,
  durableConversations,
  durableConversationItems,
  reopenConversation,
  hasSplitUrl,
  paneReadResponse,
  paneChat,
  paneHistory,
  readPane,
  paneReadHint,
  parsePairRequest,
  parseSnoozeRequest,
  parseNotifyPrefsPatch,
  parseCacheWatchRequest,
  parseCacheWatchForget,
  cacheWatchable,
  replyPane,
  REPLY_OFF_TEXT,
  REPLY_OLD_PHONE_TEXT,
  requestBodyCap,
  pairedLabel,
  requestDevice,
  resetStaticGzipCache,
  resolveStaticPath,
  sendReplySteps,
  typeIntoFreshShell,
  serveStatic,
  STT_WORKER_CSP,
  isSttWorkerScript,
  staticGzipStats,
  startupWarnings,
  healthBody,
  withBuildHeader,
  type ReplySender,
  stripMount,
  mountIndexHtml,
  withHsts,
  arrivedOverHttps,
  chatBodyForMux,
  telemetryTroubleRoute,
  updateNotStarted,
} from "./server.ts";
import { createTelemetry, readTelemetryRecord, telemetryPath, type TroubleSignal } from "./telemetry.ts";
import {
  createPairLimiter,
  pairSourceKey,
  PAIR_ATTEMPTS_PER_WINDOW,
  PAIR_WINDOW_MS,
} from "./pair-limit.ts";
import { readFileSync } from "node:fs";
import { API_VERSION } from "../web/src/lib/api-version.ts";
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLog, type AuditEntry } from "./audit.ts";
import { KeyGate } from "./surface/key-gate.ts";
import { RowRing, SendProtocol, SessionLocks } from "./surface/protocol.ts";
import { RequestStore } from "./surface/requests.ts";
import type { SendReceipt } from "../web/src/lib/surface/send.ts";
import type { JsonValue } from "../web/src/lib/json.ts";
import { answerPane, memoryAnswerReceipts, NO_ANSWERS } from "./durable/answer.ts";
import { withOpenAsks, withTurn } from "./durable/pane-asks.ts";
import { controlPane, memoryControlReceipts, NO_CONTROLS, NO_RAW_INPUT, rawInputRefusal } from "./durable/control.ts";
import { DurableMux } from "./mux/durable/adapter.ts";
import { DurableSocketClient } from "./mux/durable/client.ts";
import { PairingStore, sha256Hex, type PairingIo } from "./pairing.ts";
import { FolderStore, MAX_FAVOURITES, MAX_FOLDER_CHARS } from "./folders.ts";
import type { SessionRuntime } from "./sessions.ts";
import type { Config } from "./config.ts";
import { declareCapabilities, MUX_CAPABILITIES } from "./mux/capabilities.ts";
import { withAgentBeacons } from "./beacon/decorate.ts";
import { fakeBeaconReader } from "./beacon/fake.ts";
import { withAgentHints } from "./beacon/hint.ts";
import { HerdrMux, herdrMuxFactory } from "./mux/herdr/adapter.ts";
import { withWorktreeCapability } from "./worktree-capability.ts";
import { tmuxMuxFactory } from "./mux/tmux/adapter.ts";
import type { HerdrClient, PaneRead } from "./mux/herdr/client.ts";
import {
  muxAck,
  muxGone,
  muxOk,
  muxRefused,
  muxUnconfirmed,
  muxUnreachable,
  type MuxConversationItems,
  type MuxConversationPage,
  type MuxHistoryPage,
  type MuxReopened,
  type MuxAck,
  type MuxAdapter,
  type MuxCreatedPane,
  type MuxGrid,
  type MuxGridRequest,
  type MuxOutcome,
  type MuxSpaceRequest,
  type MuxTabRequest,
} from "./mux/types.ts";
import { muxCaps, neverProxy } from "./crew/fixtures.ts";
import { crewRouteFor, forwardHeaders } from "./crew/forward.ts";
import { CWD_PARAM, leadRowsRead } from "./crew/launcher-rows.ts";
import { mergeLaunchers } from "./launcher-adds.ts";
import { crewDeviceOf, crewGate } from "./crew/peer-gate.ts";
import { CrewLead } from "./crew/lead.ts";
import { NARROW_PLAN, snapshotPlan } from "./crew/merge.ts";
import { CrewRegistry, selectHostFrom } from "./crew/registry.ts";
import { selectView } from "./sessions.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";
import { MAX_STT_AUDIO_BYTES } from "./stt/http.ts";
import { computeEtag } from "./http-cache.ts";
import { grokJournal } from "./journal/grok.ts";
import { museJournal } from "./journal/muse.ts";
import { TranscriptStore } from "./journal/store.ts";
import { LiveWindows } from "./journal/live.ts";
import { piJournal, piSessionFolderNames } from "./journal/pi.ts";
import type { JournalAdapter } from "./journal/types.ts";
import {
  MUX_LOGO_PATH,
  type AgentView,
  type TabView,
  type Launcher,
  type CacheRulesResponse,
  type FoldersResponse,
  type LaunchersResponse,
  type MuxConfig,
  type PaneReadResponse,
  type PaneWire,
  type SnapshotResponse,
} from "./types.ts";
import { StateEngine } from "./state-engine.ts";
import { paneName } from "./pane-name.ts";
import { HEAD_CASES, NOT_HEAD_CASES } from "./agent-view/testdata/head-cases.ts";
import { BAD_HEAD } from "../web/src/lib/agent-view/wire.ts";
import { readFileSync as readFixture } from "node:fs";
import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { detectPromptSelect } from "../web/src/lib/harness/claude/prompt-select.ts";
import { DIALOG_CONTRACT } from "../web/src/lib/harness/dialog-contract.ts";

// checkAccess is the API security gate (same-origin/CSRF + optional Tailscale identity). A
// regression here silently opens remote shell access, so it gets the most direct coverage.

// A real Request, not a fake: checkAccess reads only headers, and Bun's Headers already does the
// case-insensitive lookup (and keeps `host`, which a browser would strip) — so there is nothing left
// for a hand-rolled stub to get subtly wrong.
function req(headers: Record<string, string>): Request {
  return new Request("http://collie.invalid/api/snapshot", { headers });
}

describe("requestBodyCap", () => {
  test("is the upload cap plus headroom at the default", () => {
    expect(requestBodyCap(cfg())).toBe(DEFAULT_MAX_UPLOAD_BYTES + 2 * 1024 * 1024);
  });

  test("never drops below what /api/stt reads, so a small upload cap cannot mute the microphone", () => {
    // The floor `COLLIE_MAX_UPLOAD_MB=1` would otherwise stop the runtime at 3 MB, and a voice note
    // between 3 and 8 MB would die there instead of getting the handler's own `stt.too_large`.
    const cap = requestBodyCap(cfg({ maxUploadBytes: 1024 * 1024 }));
    expect(cap).toBeGreaterThan(MAX_STT_AUDIO_BYTES);
  });

  test("follows the operator's number up when it is the larger of the two", () => {
    expect(requestBodyCap(cfg({ maxUploadBytes: 64 * 1024 * 1024 }))).toBe(64 * 1024 * 1024 + 2 * 1024 * 1024);
  });
});

function cfg(overrides: Partial<Config> = {}): Config {
  return {
    mux: "herdr",
    muxEndpoint: "/tmp/herdr.sock",
    muxPickedBecause: "",
    muxNotPickedBecause: "",
    tmuxBin: "",
    zellijBin: "",
    ternBin: "",
    rexBin: "",
    socketPath: "/tmp/herdr.sock",
    port: 8787,
    host: "127.0.0.1",
    pollMs: 1500,
    pollIdleMs: 12_000,
    notifyDelayMs: 30_000,
    pushWords: false,
    cacheWarnSeconds: 300,
    readLines: 200,
    transcript: true,
    accountWindows: [],
    journalRoots: {
      agy: ["/nope/agy"],
      claude: ["/tmp/claude-projects"],
      codex: ["/nope/codex"],
      pi: ["/nope/pi"],
      opencode: ["/nope/opencode"],
      grok: ["/nope/grok"],
      hermes: ["/nope/hermes"],
      muse: ["/nope/muse"],
      openclaw: ["/nope/openclaw"],
      kiro: ["/nope/kiro"],
      "dsh-tui": ["/nope/dsh"],
      mcode: ["/nope/mcode"],
    },
    submitKeys: ["Enter"],
    commandsFile: "/nope/commands.toml",
    keysFile: "/nope/keys.toml",
    shortcutsFile: "/nope/shortcuts.toml",
    quickRepliesFile: "/nope/quick-replies.toml",
    themeFile: "/nope/theme.toml",
    fontsDir: "/nope/fonts",
    launchersFile: "/nope/launchers.toml",
    cacheRulesFile: "/nope/cache-rules.toml",
    trustedUser: "",
    trustedUserOptional: false,
    accessTeam: "",
    accessAud: [],
    auditContent: "preview",
    redact: true,
    sent: "on",
    deviceHeader: "",
    deviceAllowlist: [],
    allowedOrigins: [],
    publicHosts: [],
    tailscaleHosts: [],
    // Test default is permissive Host so CSRF/identity cases are not also host-rejected.
    // Product default is allowAnyHost: false (fail-closed).
    allowAnyHost: true,
    allowNonLoopbackBind: false,
    vapidPublic: "",
    vapidPrivate: "",
    vapidSubject: "mailto:admin@example.com",
    stateDir: "/tmp/state",
    multiSession: true,
    surfaceShadow: false,
    inside: false,
    sendProtocol: false,
    walky: true,
    doorAllowed: true,
    walkyPairLimit: 12,
    projectFiles: true,
    skipServe: false,
    basePath: "/",
    authReturn: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    uploadExtraTypes: [],
    ...overrides,
  };
}

describe("checkAccess — same-origin / CSRF gate", () => {
  test("allows a request with no Origin header (same-origin GET)", () => {
    expect(checkAccess(req({ host: "collie.example.ts.net" }), cfg())).toEqual({ ok: true });
  });

  test("allows when the Origin host equals the Host header", () => {
    const r = checkAccess(
      req({ origin: "https://collie.example.ts.net", host: "collie.example.ts.net" }),
      cfg(),
    );
    expect(r).toEqual({ ok: true });
  });

  test("rejects a genuine cross-origin request", () => {
    const r = checkAccess(
      req({ origin: "https://evil.example.com", host: "collie.example.ts.net" }),
      cfg(),
    );
    expect(r).toEqual({ ok: false, reason: "cross-origin rejected" });
  });

  // A loopback Origin is not trusted by its name. On a phone, any app can serve a page from its own
  // localhost; that page's requests to a collie carry `Origin: http://localhost…`, and trusting the
  // name let it drive every collie the phone could reach (2026-10-07).
  test("refuses a localhost / 127.0.0.1 / [::1] origin that is not the collie's own", () => {
    for (const origin of ["http://localhost", "http://localhost:8787", "http://127.0.0.1:3000", "http://[::1]:8080"]) {
      for (const level of ["read", "write"] as const) {
        expect(checkAccess(req({ origin, host: "collie.example.ts.net" }), cfg(), level), `${origin} ${level}`).toEqual({
          ok: false,
          reason: "cross-origin rejected",
        });
      }
    }
  });

  test("refuses a loopback origin on another port even when the Host is loopback too", () => {
    // A reverse proxy that rewrites Host to the upstream (nginx's default) makes every request look
    // loopback-to-loopback, so "both loopback" cannot stand in for "same origin".
    expect(
      checkAccess(req({ origin: "http://localhost:5173", host: "127.0.0.1:8787" }), cfg(), "write"),
    ).toEqual({ ok: false, reason: "cross-origin rejected" });
  });

  test("allows the collie's own loopback origin, and a listed one", () => {
    expect(checkAccess(req({ origin: "http://127.0.0.1:8787", host: "127.0.0.1:8787" }), cfg(), "write")).toEqual({
      ok: true,
    });
    expect(
      checkAccess(
        req({ origin: "http://localhost:5173", host: "127.0.0.1:8787" }),
        cfg({ allowedOrigins: ["http://localhost:5173"] }),
        "write",
      ),
    ).toEqual({ ok: true });
  });

  test("allows an explicitly-configured extra origin (COLLIE_ALLOWED_ORIGINS)", () => {
    const c = cfg({ allowedOrigins: ["https://collie.example.com"] });
    const r = checkAccess(
      req({ origin: "https://collie.example.com", host: "collie.example.ts.net" }),
      c,
    );
    expect(r).toEqual({ ok: true });
  });

  test("rejects an unparseable Origin", () => {
    expect(checkAccess(req({ origin: "notaurl", host: "h" }), cfg())).toEqual({
      ok: false,
      reason: "bad origin",
    });
  });
});

describe("checkAccess — Tailscale identity gate", () => {
  test("with no trusted user, any identity (or none) passes", () => {
    expect(checkAccess(req({ host: "h" }), cfg())).toEqual({ ok: true });
    expect(
      checkAccess(req({ host: "h", "tailscale-user-login": "anyone@example.com" }), cfg()),
    ).toEqual({ ok: true });
  });

  test("with a trusted user set, a matching login passes", () => {
    const c = cfg({ trustedUser: "me@example.com" });
    expect(
      checkAccess(req({ host: "h", "tailscale-user-login": "me@example.com" }), c),
    ).toEqual({ ok: true });
  });

  test("with a trusted user set, a mismatching login is rejected", () => {
    const c = cfg({ trustedUser: "me@example.com" });
    expect(
      checkAccess(req({ host: "h", "tailscale-user-login": "intruder@example.com" }), c),
    ).toEqual({ ok: false, reason: "identity not trusted" });
  });

  test("with a trusted user set, a missing header is rejected", () => {
    const c = cfg({ trustedUser: "me@example.com" });
    expect(checkAccess(req({ host: "h" }), c)).toEqual({
      ok: false,
      reason: "identity required",
    });
  });

  test("missing header is accepted when skipServe (no injector)", () => {
    const c = cfg({ trustedUser: "me@example.com", skipServe: true });
    expect(checkAccess(req({ host: "h" }), c)).toEqual({ ok: true });
  });

  test("missing header is accepted when trustedUserOptional", () => {
    const c = cfg({ trustedUser: "me@example.com", trustedUserOptional: true });
    expect(checkAccess(req({ host: "h" }), c)).toEqual({ ok: true });
  });
});

describe("checkAccess — Host-header validation (COLLIE_PUBLIC_HOSTS)", () => {
  const c = cfg({ allowAnyHost: false, publicHosts: ["collie.example.ts.net"] });

  test("DNS-rebinding: Origin==Host==evil host is rejected once publicHosts is set", () => {
    expect(
      checkAccess(req({ origin: "http://evil.example.com", host: "evil.example.com" }), c),
    ).toEqual({ ok: false, reason: "host not allowed" });
    // Fails closed even for a write with a matching evil Origin.
    expect(
      checkAccess(req({ origin: "http://evil.example.com", host: "evil.example.com" }), c, "write"),
    ).toEqual({ ok: false, reason: "host not allowed" });
  });

  test("a legit MagicDNS host with a matching Origin passes", () => {
    expect(
      checkAccess(
        req({ origin: "https://collie.example.ts.net", host: "collie.example.ts.net" }),
        c,
      ),
    ).toEqual({ ok: true });
  });

  test("loopback Host always passes even with publicHosts set (read and write)", () => {
    expect(checkAccess(req({ host: "127.0.0.1:8787" }), c)).toEqual({ ok: true });
    expect(checkAccess(req({ host: "localhost:8787" }), c, "write")).toEqual({ ok: true });
  });

  test("a Host derived from an allowed origin passes", () => {
    const c2 = cfg({
      publicHosts: ["collie.example.ts.net"],
      allowedOrigins: ["https://collie.example.com"],
    });
    expect(
      checkAccess(req({ origin: "https://collie.example.com", host: "collie.example.com" }), c2),
    ).toEqual({ ok: true });
  });

  test("empty publicHosts is fail-closed: Host==Origin==evil is rejected", () => {
    const defaultCfg = cfg({ allowAnyHost: false });
    expect(
      checkAccess(req({ origin: "https://evil.example.com", host: "evil.example.com" }), defaultCfg),
    ).toEqual({ ok: false, reason: "host not allowed" });
  });

  test("allowAnyHost opt-out restores permissive Host validation", () => {
    expect(
      checkAccess(
        req({ origin: "https://evil.example.com", host: "evil.example.com" }),
        cfg({ allowAnyHost: true }),
      ),
    ).toEqual({ ok: true });
  });

  // The gate the product actually ships: allowAnyHost off, and the whole way through guard() at
  // write level — a Host check that passes checkAccess but is not wired into the write path would
  // pass every test above and still let a rebound name type into a terminal.
  test("the shipped fail-closed default rejects an unlisted Host and admits an allowed one", () => {
    const shipped = cfg({ allowAnyHost: false, tailscaleHosts: ["collie.example.ts.net"] });
    const denied = guard(
      req({ origin: "https://evil.example.com", host: "evil.example.com" }),
      shipped,
      "write",
    );
    expect(denied?.status).toBe(403);
    expect(
      guard(
        req({ origin: "https://collie.example.ts.net", host: "collie.example.ts.net" }),
        shipped,
        "write",
      ),
    ).toBeNull();
  });

  test("a discovered Tailscale host is allowed without COLLIE_PUBLIC_HOSTS", () => {
    const c2 = cfg({
      allowAnyHost: false,
      tailscaleHosts: ["collie.example.ts.net"],
    });
    expect(
      checkAccess(
        req({ origin: "https://collie.example.ts.net", host: "collie.example.ts.net" }),
        c2,
      ),
    ).toEqual({ ok: true });
  });
});

describe("checkAccess — Origin required for writes", () => {
  test("write with no Origin from a non-loopback Host is rejected", () => {
    expect(checkAccess(req({ host: "collie.example.ts.net" }), cfg(), "write")).toEqual({
      ok: false,
      reason: "origin required",
    });
  });

  test("write with no Origin from loopback is allowed (curl on the host)", () => {
    expect(checkAccess(req({ host: "127.0.0.1:8787" }), cfg(), "write")).toEqual({ ok: true });
  });

  test("read with no Origin from a non-loopback Host still passes (the snapshot poll)", () => {
    expect(checkAccess(req({ host: "collie.example.ts.net" }), cfg(), "read")).toEqual({ ok: true });
  });

  test("write WITH a matching Origin passes (normal browser POST)", () => {
    expect(
      checkAccess(
        req({ origin: "https://collie.example.ts.net", host: "collie.example.ts.net" }),
        cfg(),
        "write",
      ),
    ).toEqual({ ok: true });
  });
});

describe("isHostAllowed", () => {
  test("loopback forms are always allowed", () => {
    const c = cfg({ publicHosts: ["a.ts.net"] });
    expect(isHostAllowed("127.0.0.1:8787", c)).toBe(true);
    expect(isHostAllowed("localhost", c)).toBe(true);
    expect(isHostAllowed("[::1]:8787", c)).toBe(true);
  });

  test("configured public host and allowed-origin host pass; anything else fails", () => {
    const c = cfg({ publicHosts: ["a.ts.net"], allowedOrigins: ["https://b.example.com"] });
    expect(isHostAllowed("a.ts.net", c)).toBe(true);
    expect(isHostAllowed("b.example.com", c)).toBe(true);
    expect(isHostAllowed("evil.com", c)).toBe(false);
    expect(isHostAllowed("", c)).toBe(false);
  });
});

describe("resolveStaticPath — static path traversal guard", () => {
  // `join`, because the resolver `normalize`s its result and the guard compares it to `webDir + sep`:
  // on Windows a `/`-spelled webDir would never match its own backslashed output.
  const WEB = join("/srv", "collie", "web", "dist");

  test("resolves a normal file under the web dir", () => {
    expect(resolveStaticPath("/assets/app.js", WEB)).toEqual({
      rel: "assets/app.js",
      full: join(WEB, "assets", "app.js"),
    });
  });

  test("maps / to index.html", () => {
    expect(resolveStaticPath("/", WEB)).toEqual({
      rel: "index.html",
      full: join(WEB, "index.html"),
    });
  });

  test("rejects a .. traversal attempt", () => {
    expect(resolveStaticPath("/../../etc/passwd", WEB)).toBeNull();
  });

  test("rejects a sibling dir that merely shares the prefix (web/dist-x)", () => {
    // normalize(join(WEB, "../dist-x/evil.js")) === "/srv/collie/web/dist-x/evil.js" — a bare
    // startsWith(WEB) would accept it; the `+ sep` boundary is what rejects it.
    expect(resolveStaticPath("/../dist-x/evil.js", WEB)).toBeNull();
  });
});

describe("sendReplySteps — two-step send & partial-failure clarity", () => {
  // A fake client that records calls and can be told to fail either step.
  class FakeClient implements ReplySender {
    readonly calls: string[] = [];
    constructor(private readonly failOn?: "text" | "keys" | "text-late" | "keys-late") {}
    typeText(_paneId: string, _text: string): Promise<MuxAck> {
      this.calls.push("text");
      if (this.failOn === "text-late") return Promise.resolve(muxUnconfirmed("the text may still arrive"));
      return this.failOn === "text" ? Promise.reject(new Error("text rejected")) : Promise.resolve(muxAck());
    }
    writeKeys(_paneId: string, _keys: readonly string[]): Promise<MuxAck> {
      this.calls.push("keys");
      if (this.failOn === "keys-late") return Promise.resolve(muxUnconfirmed("the keys may still arrive"));
      return this.failOn === "keys" ? Promise.reject(new Error("keys rejected")) : Promise.resolve(muxAck());
    }
  }

  test("types then submits on the happy path, with no wait between the two (the blind 350 ms is gone, M56 spec 06)", async () => {
    const client = new FakeClient();
    const out = await sendReplySteps(client, "p1", "hello", true, ["Enter"]);
    expect(out).toEqual({ ok: true, textDelivered: true });
    expect(client.calls).toEqual(["text", "keys"]);
  });

  test("text lands but submit fails → distinguishable error + textDelivered:true (don't resend)", async () => {
    const client = new FakeClient("keys");
    const out = await sendReplySteps(client, "p1", "hello", true, ["Enter"]);
    expect(out).toEqual({
      ok: false,
      textDelivered: true,
      error: "typed into the pane but not submitted — check the pane before resending",
      code: "reply.not_submitted",
    });
    expect(client.calls).toEqual(["text", "keys"]);
  });

  test("text step fails → nothing delivered, surfaces Herdr's message (safe to resend)", async () => {
    const client = new FakeClient("text");
    const out = await sendReplySteps(client, "p1", "hello", true, ["Enter"]);
    // The English is byte-for-byte the multiplexer's own words, as it always was; `code` and
    // `detail.reason` are the machine half the phone translates against (bridge/error-codes.ts).
    expect(out).toEqual({
      ok: false,
      textDelivered: false,
      error: "text rejected",
      code: "reply.send_failed",
      detail: { reason: "text rejected" },
    });
    expect(client.calls).toEqual(["text"]); // never reached the keys step
  });

  // M100 spec 03: a write not confirmed in time may still land. Never "not submitted" (which asks for a
  // second submit by hand), never "nothing delivered" (which lets a screen resend), and never a second key.
  test("a submit not confirmed in time answers keys.unconfirmed, the text delivered, the key pressed once", async () => {
    const client = new FakeClient("keys-late");
    const out = await sendReplySteps(client, "p1", "hello", true, ["Enter"]);
    expect(out).toMatchObject({ ok: false, textDelivered: true, code: "keys.unconfirmed", detail: { reason: "the keys may still arrive" } });
    expect(client.calls).toEqual(["text", "keys"]);
  });

  test("text not confirmed in time: no submit follows, and it is flagged delivered", async () => {
    const client = new FakeClient("text-late");
    const out = await sendReplySteps(client, "p1", "hello", true, ["Enter"]);
    expect(out).toMatchObject({ ok: false, textDelivered: true, code: "reply.send_failed", detail: { reason: "the text may still arrive" } });
    expect(client.calls).toEqual(["text"]);
  });

  test("submit-only (empty text) failure is a plain failure, not the partial-delivery message", async () => {
    const client = new FakeClient("keys");
    const out = await sendReplySteps(client, "p1", "", true, ["Enter"]);
    expect(out).toEqual({
      ok: false,
      textDelivered: false,
      error: "keys rejected",
      code: "reply.send_failed",
      detail: { reason: "keys rejected" },
    });
    expect(client.calls).toEqual(["keys"]); // no text typed
  });

  test("no-submit reply just types the text", async () => {
    const client = new FakeClient();
    const out = await sendReplySteps(client, "p1", "hello", false, ["Enter"]);
    expect(out).toEqual({ ok: true, textDelivered: true });
    expect(client.calls).toEqual(["text"]);
  });
});

describe("typeIntoFreshShell: the order of the writes", () => {
  test("writes the text first and the Enter second, with no wait between them", async () => {
    const events: string[] = [];
    let clock = 0;
    const client = {
      readGrid: (paneId: string): Promise<MuxOutcome<MuxGrid>> => {
        events.push("read");
        return Promise.resolve(muxOk({ paneId, text: "user@host:~$ ", truncated: false, revision: 1 }));
      },
      typeText: (_paneId: string, text: string): Promise<MuxAck> => {
        events.push(`text:${text}`);
        return Promise.resolve(muxAck());
      },
      writeKeys: (_paneId: string, keys: readonly string[]): Promise<MuxAck> => {
        events.push(`keys:${keys.join("+")}`);
        return Promise.resolve(muxAck());
      },
    };
    const sleep = (ms: number): Promise<void> => {
      events.push("sleep");
      clock += ms;
      return Promise.resolve();
    };
    const out = await typeIntoFreshShell(client, "p1", "ls -la", { sleep, now: () => clock }, "launch");
    expect(out).toEqual({ ok: true, textDelivered: true });
    const writes = events.filter((e) => e.startsWith("text:") || e.startsWith("keys:"));
    expect(writes).toEqual(["text:ls -la", "keys:Enter"]);
    // Nothing sits between the two writes: the blind settle of the old route is gone (M56 spec 06).
    expect(events.slice(events.indexOf("text:ls -la"))).toEqual(["text:ls -la", "keys:Enter"]);
  });
});

/**
 * HerdrClient carries private socket fields, so no fake can ever *be* one structurally.
 * `Partial<HerdrClient>` keeps the compiler checking every method a fake DOES supply against the
 * real client's signature — the only step asserted is "the rest is never reached".
 */
function asMux(fake: Partial<HerdrClient>): MuxAdapter {
  // SAFETY: the pane-write handlers under test reach exactly readPane / sendPaneText / sendPaneKeys,
  // all of which FakePaneClient implements; no other member is reachable from these code paths.
  // A pane write never asks for the session list, so an empty one is unobservable here.
  return new HerdrMux(fake as HerdrClient, () => []);
}

describe("pane write prompt binding", () => {
  type ReadArgs = Parameters<HerdrClient["readPane"]>;

  class FakePaneClient {
    text = "Approve this command?\n1. Yes\n2. No";
    readonly reads: ReadArgs[] = [];
    readonly texts: Array<[string, string]> = [];
    readonly keys: Array<[string, string[]]> = [];

    readPane(
      paneId: string,
      source: ReadArgs[1],
      lines: number,
      format: ReadArgs[3],
    ): Promise<PaneRead> {
      this.reads.push([paneId, source, lines, format]);
      return Promise.resolve({
        pane_id: paneId,
        text: this.text,
        truncated: false,
        revision: 1,
      });
    }

    sendPaneText(paneId: string, text: string): Promise<void> {
      this.texts.push([paneId, text]);
      return Promise.resolve();
    }

    sendPaneKeys(paneId: string, keys: string[]): Promise<void> {
      this.keys.push([paneId, keys]);
      return Promise.resolve();
    }
  }

  /**
   * A pane-action body as the phone posts it. `expected_prompt` is deliberately wider than the
   * handler's contract: two tests below post a non-string on purpose, and rejecting that IS the
   * behaviour under test, so the fixture type has to be able to express it.
   */
  interface PaneActionBody {
    keys?: string[];
    text?: string;
    submit?: boolean;
    id?: string;
    expected_prompt?: string | readonly string[] | number | null;
    expected_styled?: string | number | null;
    expected_columns?: { start: number; end: number } | number[] | string | null;
    expected_tail_lines?: number | string | null;
  }

  function request(body: PaneActionBody): Request {
    return new Request("http://localhost/api/pane/w1%3Ap1/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** One audit line as `JSON.parse` returns it: the entry as written, plus formatAuditLine's stamp. */
  type AuditLine = AuditEntry & { ts: string };

  function auditEntries() {
    const entries: AuditLine[] = [];
    return {
      audit: new AuditLog((line) => {
        // SAFETY: the appender is handed formatAuditLine's own output — this test never feeds it
        // anything else — so the parse round-trips the AuditEntry it just serialised.
        entries.push(JSON.parse(line) as AuditLine);
      }),
      entries,
    };
  }

  test("keys without expected_prompt writes without an extra pane read", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await keysPane(
      asMux(client),
      cfg(),
      "w1:p1",
      request({ keys: ["1"] }),
      audit,
      null,
      "default",
    );
    expect(res.status).toBe(200);
    expect(client.reads).toEqual([]);
    expect(client.keys).toEqual([["w1:p1", ["1"]]]);
  });

  test("Send now while the turn runs: the queue's declared keys pass with no read of the screen", async () => {
    // The screen of a running Claude Code 2.1.301 turn with a message queued (`ctrl+enter to send now`).
    // The keys door never asks the Surface: a running turn is never a refusal here, like the Stop key.
    const client = new FakePaneClient();
    client.text = readFileSync(join(import.meta.dir, "../web/src/fixtures/panes/claude--v2301-working-queued-message--w100.txt"), "utf8");
    const { audit } = auditEntries();
    const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["ctrl+Enter"] }), audit, "phone", "default");
    expect(res.status).toBe(200);
    expect(client.reads).toEqual([]);
    expect(client.keys).toEqual([["w1:p1", ["ctrl+Enter"]]]);
  });

  test("reply without expected_prompt writes without an extra pane read", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(
      asMux(client),
      cfg(),
      "w1:p1",
      request({ text: "hello", submit: false }),
      audit,
      null,
      "default",
    );
    expect(res.status).toBe(200);
    expect(client.reads).toEqual([]);
    expect(client.texts).toEqual([["w1:p1", "hello"]]);
  });

  test("matching expected_prompt reads the GET window then sends keys", async () => {
    const client = new FakePaneClient();
    const { audit, entries } = auditEntries();
    const res = await keysPane(
      asMux(client),
      cfg({ readLines: 321 }),
      "w1:p1",
      request({ keys: ["1"], expected_prompt: "Approve this command?\n1. Yes\n2. No" }),
      audit,
      "phone",
      "default",
    );
    expect(res.status).toBe(200);
    expect(client.reads).toEqual([["w1:p1", "recent", 321, "ansi"]]);
    expect(client.keys).toEqual([["w1:p1", ["1"]]]);
    expect(entries[0]?.detail).toMatchObject({
      promptBinding: { checked: true, passed: true },
    });
  });

  test("a bound region as wide as a full-screen picker on a wide pane is accepted", async () => {
    const client = new FakePaneClient();
    // 59 rows of 220 columns: 12,980 characters, over the old 8192 cap and inside the new one.
    const expected = Array.from({ length: 59 }, (_, index) => `${String(index).padStart(2, "0")}`.padEnd(220, "x")).join("\n");
    client.text = expected;
    const { audit } = auditEntries();
    const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["Enter"], expected_prompt: expected }), audit, null, "default");
    expect(res.status).toBe(200);
    expect(client.keys).toEqual([["w1:p1", ["Enter"]]]);
  });

  test("binding read depth grows beyond a small configured window to contain the expectation", async () => {
    const client = new FakePaneClient();
    const expected = Array.from({ length: 32 }, (_, index) => `prompt line ${index + 1}`).join("\n");
    client.text = expected;
    const { audit } = auditEntries();
    const res = await keysPane(
      asMux(client),
      cfg({ readLines: 20 }),
      "w1:p1",
      request({ keys: ["1"], expected_prompt: expected }),
      audit,
      null,
      "default",
    );

    expect(res.status).toBe(200);
    expect(client.reads).toHaveLength(1);
    expect(client.reads[0]?.[0]).toBe("w1:p1");
    expect(client.reads[0]?.[1]).toBe("recent");
    expect(client.reads[0]?.[2]).toBeGreaterThan(32);
    expect(client.reads[0]?.[3]).toBe("ansi");
    expect(client.keys).toEqual([["w1:p1", ["1"]]]);
  });

  test("matching expected_prompt reads the GET window then sends reply text", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(
      asMux(client),
      cfg({ readLines: 321 }),
      "w1:p1",
      request({
        text: "hello",
        submit: false,
        expected_prompt: "Approve this command?\n1. Yes\n2. No",
      }),
      audit,
      null,
      "default",
    );
    expect(res.status).toBe(200);
    expect(client.reads).toEqual([["w1:p1", "recent", 321, "ansi"]]);
    expect(client.texts).toEqual([["w1:p1", "hello"]]);
  });

  test("matching expected_prompt submits an existing Codex draft without retyping it", async () => {
    const client = new FakePaneClient();
    client.text = "some output\n\u203a ship it please\n\n  model \u00b7 project \u00b7 Context 99% left";
    const { audit } = auditEntries();
    const res = await replyPane(
      asMux(client),
      cfg(),
      "w1:p1",
      request({ text: "", submit: true, expected_prompt: "\u203a ship it please" }),
      audit,
      null,
      "default",
    );

    expect(res.status).toBe(200);
    expect(client.texts).toEqual([]);
    expect(client.keys).toEqual([["w1:p1", cfg().submitKeys]]);
  });

  test("stale expected_prompt returns prompt_changed and sends no keys", async () => {
    const client = new FakePaneClient();
    client.text = "Command finished";
    const { audit, entries } = auditEntries();
    const res = await keysPane(
      asMux(client),
      cfg(),
      "w1:p1",
      request({ keys: ["1"], expected_prompt: "Approve this command?\n1. Yes\n2. No" }),
      audit,
      null,
      "default",
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "prompt changed",
      code: "prompt_changed",
      reason: "not_found",
    });
    expect(client.keys).toEqual([]);
    expect(client.texts).toEqual([]);
    expect(entries[0]?.detail).toMatchObject({
      promptBinding: { checked: true, passed: false, reason: "not_found" },
    });
  });

  test("a reply that submits text never types blind: with no protocol it is refused 409 and nothing reaches the pane (M56 spec 06)", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(asMux(client), cfg(), "w1:p1", request({ text: "hello", submit: true, id: "phone-req-0001" }), audit, null, "default");
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(REPLY_OFF_TEXT);
    expect(client.texts).toEqual([]);
    expect(client.keys).toEqual([]);
  });

  test("a text submit with no request id is an old phone: refused at once, before any read or key (M56 compat)", async () => {
    const client = new FakePaneClient();
    const { audit, entries } = auditEntries();
    const bodies = [
      { text: "hello", submit: true },
      { text: "hello" },
      { text: "hello", submit: true, expected_prompt: "Approve this command?\n1. Yes\n2. No" },
    ];
    for (const body of bodies) {
      const res = await replyPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: false,
        textDelivered: false,
        error: REPLY_OLD_PHONE_TEXT,
        code: "reply.send_failed",
        detail: { reason: REPLY_OLD_PHONE_TEXT },
      });
    }
    expect(client.reads).toEqual([]);
    expect(client.texts).toEqual([]);
    expect(client.keys).toEqual([]);
    expect(entries[0]?.detail).toMatchObject({ submitted: false, textDelivered: false, reason: "old_phone" });
  });

  test.each(HEAD_CASES.map((c) => [c.name, c.text] as const))("rule 7 (reply door with submit false, review 9 R2, shared case table): text with a view head is refused and nothing reaches the pane: %s", async (_name, text) => {
    const client = new FakePaneClient();
    const { audit, entries } = auditEntries();
    const res = await replyPane(asMux(client), cfg(), "w1:p1", request({ text, submit: false }), audit, null, "default");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, textDelivered: false, error: BAD_HEAD, code: "reply.send_failed", detail: { reason: BAD_HEAD } });
    expect(client.reads).toEqual([]);
    expect(client.texts).toEqual([]);
    expect(client.keys).toEqual([]);
    expect(entries[0]?.detail).toMatchObject({ submit: false, submitted: false, textDelivered: false, reason: "bad_head" });
  });

  test.each(NOT_HEAD_CASES.filter((c) => !c.text.includes("\u001b")).map((c) => [c.name, c.text] as const))("rule 7 (reply door with submit false, shared case table): text with no head is typed: %s", async (_name, text) => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(asMux(client), cfg(), "w1:p1", request({ text, submit: false }), audit, null, "default");
    expect(res.status).toBe(200);
    expect(client.texts).toHaveLength(1);
  });

  test("an old phone's keys and its raw text with submit false still work (M56 compat)", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const typed = await replyPane(asMux(client), cfg(), "w1:p1", request({ text: "hello", submit: false }), audit, null, "default");
    expect(typed.status).toBe(200);
    expect(await typed.json()).toEqual({ ok: true });
    expect(client.texts).toEqual([["w1:p1", "hello"]]);
    const keyed = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"] }), audit, null, "default");
    expect(keyed.status).toBe(200);
    expect(client.keys).toEqual([["w1:p1", ["1"]]]);
  });

  test("a text submit that names an id runs the Send Protocol as before, so the old-phone rule does not widen (M56 compat)", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(asMux(client), cfg(), "w1:p1", request({ text: "hello", submit: true, id: "phone-req-0001" }), audit, null, "default");
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(REPLY_OFF_TEXT);
  });

  test("a submit with no text and no binding is refused: an unbound Enter is the blind path (M56 spec 06)", async () => {
    const client = new FakePaneClient();
    const { audit } = auditEntries();
    const res = await replyPane(asMux(client), cfg(), "w1:p1", request({ text: "", submit: true }), audit, null, "default");
    expect(res.status).toBe(400);
    expect(client.keys).toEqual([]);
  });

  test("stale expected_prompt returns prompt_changed and sends no reply text or keys", async () => {
    const client = new FakePaneClient();
    client.text = "Command finished";
    const { audit } = auditEntries();
    const res = await replyPane(
      asMux(client),
      cfg(),
      "w1:p1",
      request({
        text: "hello",
        submit: true,
        id: "phone-req-0001",
        expected_prompt: "Approve this command?\n1. Yes\n2. No",
      }),
      audit,
      null,
      "default",
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: "prompt_changed" });
    expect(client.keys).toEqual([]);
    expect(client.texts).toEqual([]);
  });

  test("a refused key batch carries the multiplexer's words AND a code the phone can translate", async () => {
    // The refusal an operator actually meets: the words are the multiplexer's, so they stay byte for
    // byte what they were, and the machine half rides beside them (bridge/error-codes.ts). A client
    // with no translation shows `error`; one with a translation reads `code` and quotes
    // `detail.reason`.
    const client = new FakePaneClient();
    client.sendPaneKeys = () => Promise.reject(new Error("no such pane"));
    const { audit } = auditEntries();
    const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"] }), audit, null, "default");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: false,
      error: "no such pane",
      code: "keys.send_failed",
      detail: { reason: "no such pane" },
    });
  });

  test("a key batch the multiplexer did not confirm in time answers keys.unconfirmed, never send_failed, and is audited as sent", async () => {
    // herdr-core held a terminal's keys behind its slow history reads and delivered them after the
    // client gave up (M78 report 10, case 2). "Couldn't be sent" was wrong and invited a second send.
    const mux = asMux(new FakePaneClient());
    let calls = 0;
    mux.writeKeys = () => {
      calls++;
      return Promise.resolve(muxUnconfirmed("herdr-core did not confirm the keys in time"));
    };
    const { audit, entries } = auditEntries();
    const res = await keysPane(mux, cfg(), "w1:p1", request({ keys: ["Down"] }), audit, null, "default");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: false,
      error: "the keys were not confirmed in time and may still arrive: check the pane before you send them again",
      code: "keys.unconfirmed",
      detail: { reason: "herdr-core did not confirm the keys in time" },
    });
    expect(calls).toBe(1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "keys", paneId: "w1:p1", detail: { keys: ["Down"], sent: "unconfirmed" } });
  });

  test("rejects oversized and non-string expected_prompt before a keys write", async () => {
    for (const expected_prompt of ["x".repeat(32_769), 42]) {
      const client = new FakePaneClient();
      const { audit } = auditEntries();
      const res = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["1"], expected_prompt }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("bad expected_prompt");
      expect(client.reads).toEqual([]);
      expect(client.keys).toEqual([]);
    }
  });

  test("rejects oversized and non-string expected_prompt before a reply write", async () => {
    for (const expected_prompt of ["x".repeat(32_769), null]) {
      const client = new FakePaneClient();
      const { audit } = auditEntries();
      const res = await replyPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ text: "hello", expected_prompt }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("bad expected_prompt");
      expect(client.reads).toEqual([]);
      expect(client.texts).toEqual([]);
      expect(client.keys).toEqual([]);
    }
  });

  // `expected_styled` (ADR 0080 point 7): the phone's canonical styled lines of the region
  // `expected_prompt` names, for a pointer drawn only as a background colour. Same single read.
  describe("expected_styled", () => {
    const E = "\u001b";
    const chips = (pointer: 0 | 1) =>
      [
        "Permission required",
        `${pointer === 0 ? `${E}[43m` : ""} Allow once ${E}[0m  ${pointer === 1 ? `${E}[43m` : ""} Reject ${E}[0m`,
      ].join("\n");
    const TEXT_REGION = "Permission required\n Allow once    Reject";
    const styledOf = (screen: string): string => encodeStyledRegion(styledRegionLines(screen));

    test("a matching pair sends the keys after ONE read, for keys and for reply", async () => {
      const client = new FakePaneClient();
      client.text = chips(0);
      const { audit, entries } = auditEntries();
      const body = { keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) };
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, "phone", "default");
      expect(res.status).toBe(200);
      expect(client.reads).toHaveLength(1);
      expect(client.keys).toEqual([["w1:p1", ["Enter"]]]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { checked: true, passed: true } });

      const replied = await replyPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ text: "", submit: true, expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      expect(replied.status).toBe(200);
      expect(client.reads).toHaveLength(2);
    });

    test("the highlight moved: the text still matches, the colours do not, so 409 and no keys", async () => {
      const client = new FakePaneClient();
      client.text = chips(1); // the pointer left the chip the phone verified
      const { audit, entries } = auditEntries();
      const res = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        ok: false,
        error: "prompt changed",
        code: "prompt_changed",
        reason: "style_not_found",
      });
      expect(client.reads).toHaveLength(1); // no second RPC
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).toMatchObject({
        promptBinding: { checked: true, passed: false, reason: "style_not_found" },
      });
    });

    test("the same text without expected_styled still passes (an older phone)", async () => {
      const client = new FakePaneClient();
      client.text = chips(1);
      const { audit } = auditEntries();
      const res = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(200);
      expect(client.keys).toEqual([["w1:p1", ["Enter"]]]);
    });

    test("a style refusal on reply types nothing and submits nothing", async () => {
      const client = new FakePaneClient();
      client.text = chips(1);
      const { audit } = auditEntries();
      const res = await replyPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ text: "hello", id: "phone-req-0001", expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(409);
      expect(client.texts).toEqual([]);
      expect(client.keys).toEqual([]);
    });

    test("a stale TEXT is still refused first, with the text check's own reason", async () => {
      const client = new FakePaneClient();
      client.text = "Command finished";
      const { audit, entries } = auditEntries();
      const res = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(409);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { reason: "not_found" } });
    });

    test("expected_styled without expected_prompt is a 400 before any read or write", async () => {
      for (const route of ["keys", "reply"] as const) {
        const client = new FakePaneClient();
        const { audit } = auditEntries();
        const body = { keys: ["Enter"], text: "hello", expected_styled: styledOf(chips(0)) };
        const res =
          route === "keys"
            ? await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default")
            : await replyPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
        expect(res.status).toBe(400);
        expect(await res.text()).toBe("bad expected_styled");
        expect(client.reads).toEqual([]);
        expect(client.keys).toEqual([]);
        expect(client.texts).toEqual([]);
      }
    });

    test("rejects non-string and over-cap values: the cap is four times the prompt's", async () => {
      for (const expected_styled of ["x".repeat(131_073), 42, null]) {
        const client = new FakePaneClient();
        const { audit } = auditEntries();
        const res = await keysPane(
          asMux(client),
          cfg(),
          "w1:p1",
          request({ keys: ["1"], expected_prompt: TEXT_REGION, expected_styled }),
          audit,
          null,
          "default",
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe("bad expected_styled");
        expect(client.reads).toEqual([]);
        expect(client.keys).toEqual([]);
      }
    });

    test("a value at the cap is accepted past the parse (and then judged on its merits)", async () => {
      const client = new FakePaneClient();
      client.text = chips(0);
      const { audit } = auditEntries();
      const res = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: `v1\n${"x".repeat(131_069)}` }),
        audit,
        null,
        "default",
      );
      expect(res.status).toBe(409); // read and judged: the colours are not those
      expect(client.reads).toHaveLength(1);
    });

    test("the 409 body names the refusing check by its reason code and carries no pane content", async () => {
      const client = new FakePaneClient();
      client.text = `${chips(1)}\nSECRET-PANE-CONTENT`;
      const { audit } = auditEntries();
      const stale = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      const body = await stale.text();
      expect(stale.status).toBe(409);
      expect(JSON.parse(body)).toEqual({
        ok: false,
        error: "prompt changed",
        code: "prompt_changed",
        reason: "style_not_found",
      });
      expect(body).not.toContain("SECRET-PANE-CONTENT");

      const empty = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: "v1" }),
        audit,
        null,
        "default",
      );
      expect(await empty.json()).toMatchObject({ reason: "style_empty" });
    });

    test("an unknown format version is skipped on both routes: the text check decides and the audit says so", async () => {
      // The highlight moved, which a v1 value would refuse, but the value is not v1.
      const future = `v2\n${styledRegionLines(chips(0)).join("\n")}`;
      const client = new FakePaneClient();
      client.text = chips(1);
      const { audit, entries } = auditEntries();
      const keyed = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: future }),
        audit,
        null,
        "default",
      );
      expect(keyed.status).toBe(200);
      expect(client.keys).toEqual([["w1:p1", ["Enter"]]]);
      expect(entries[0]?.detail).toMatchObject({
        promptBinding: { checked: true, passed: true, styled: "skipped_unknown_version" },
      });

      const replied = await replyPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ text: "", submit: true, expected_prompt: TEXT_REGION, expected_styled: future }),
        audit,
        null,
        "default",
      );
      expect(replied.status).toBe(200);
      expect(entries[1]?.detail).toMatchObject({
        promptBinding: { checked: true, passed: true, styled: "skipped_unknown_version" },
      });

      // A stale TEXT is still refused whatever the version says.
      client.text = "Command finished";
      const stale = await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: future }),
        audit,
        null,
        "default",
      );
      expect(stale.status).toBe(409);
    });

    test("a checked style is recorded as such, and an unbound style leaves no styled key", async () => {
      const client = new FakePaneClient();
      client.text = chips(0);
      const { audit, entries } = auditEntries();
      await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION, expected_styled: styledOf(chips(0)) }),
        audit,
        null,
        "default",
      );
      await keysPane(
        asMux(client),
        cfg(),
        "w1:p1",
        request({ keys: ["Enter"], expected_prompt: TEXT_REGION }),
        audit,
        null,
        "default",
      );
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { styled: "checked" } });
      expect(entries[1]?.detail).not.toHaveProperty("promptBinding.styled");
    });
  });

  // M56 spec 03, shadow mode: an input box under the bound region is recorded in the audit line and
  // never refuses (bridge/prompt-binding.ts composerBelowShadow says why: Muse draws a live question
  // above its own box).
  describe("an input box under the region (shadow)", () => {
    const RULE = "─".repeat(40);
    const REGION = ["Do you want to proceed?", "❯ 1. Yes", "  2. No"].join("\n");

    test("the keys go, and the audit records shadow composer_below", async () => {
      const client = new FakePaneClient();
      client.text = [REGION, "", RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n");
      const { audit, entries } = auditEntries();
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"], expected_prompt: REGION }), audit, null, "default");
      expect(res.status).toBe(200);
      expect(client.keys).toEqual([["w1:p1", ["1"]]]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { checked: true, passed: true, shadow: "composer_below" } });
    });

    test("no box under the region leaves no shadow key", async () => {
      const client = new FakePaneClient();
      client.text = [RULE, "❯ an old prompt", RULE, REGION].join("\n");
      const { audit, entries } = auditEntries();
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"], expected_prompt: REGION }), audit, null, "default");
      expect(res.status).toBe(200);
      expect(entries[0]?.detail).not.toHaveProperty("promptBinding.shadow");
    });
  });

  // `expected_columns` (web/src/lib/column-range.ts): the columns of each row the phone read its
  // region from, for a dialog beside something that moves on its own (Oh My Pi's side panel). The
  // fresh read is cut to those columns before it is compared. Same single read.
  describe("expected_columns", () => {
    const RULE = "─".repeat(12);
    const screen = (panel: string, question = "Pick a color?") =>
      [`${RULE}SESSION`, ` ${question}`.padEnd(12) + panel, " → 1. Red".padEnd(12) + "TOOLS 1", RULE, "status"].join("\n");
    const REGION = [RULE, " Pick a color?".slice(0, 12), " → 1. Red", RULE].join("\n");
    const COLUMNS = { start: 0, end: 12 };

    test("a change beside the range passes; the keys go after ONE read, and the audit records the range", async () => {
      const client = new FakePaneClient();
      client.text = screen("elapsed 1m22");
      const { audit, entries } = auditEntries();
      const body = { keys: ["1"], expected_prompt: REGION, expected_columns: COLUMNS };
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, "phone", "default");
      expect(res.status).toBe(200);
      expect(client.reads).toHaveLength(1);
      expect(client.keys).toEqual([["w1:p1", ["1"]]]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { checked: true, passed: true, columns: COLUMNS } });
    });

    test("a change inside the range is refused: 409 and no keys", async () => {
      const client = new FakePaneClient();
      client.text = screen("elapsed 1m22", "Pick a size?");
      const { audit, entries } = auditEntries();
      const body = { keys: ["1"], expected_prompt: REGION, expected_columns: COLUMNS };
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "prompt_changed", reason: "not_found" });
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { passed: false, columns: COLUMNS } });
    });

    test("without the range the same region is compared as whole rows, and refused (an older phone fails closed)", async () => {
      const client = new FakePaneClient();
      client.text = screen("elapsed 1m22");
      const { audit, entries } = auditEntries();
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"], expected_prompt: REGION }), audit, null, "default");
      expect(res.status).toBe(409);
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).not.toHaveProperty("promptBinding.columns");
    });

    test("expected_columns without expected_prompt, or not a range, is a 400 before any read or write", async () => {
      const bad: PaneActionBody["expected_columns"][] = [
        { start: 5, end: 5 },
        { start: -1, end: 4 },
        { start: 0, end: 4097 },
        { start: 0.5, end: 4 },
        [0, 12],
        "0-12",
        null,
      ];
      for (const route of ["keys", "reply"] as const) {
        for (const expected_columns of [...bad, COLUMNS]) {
          const client = new FakePaneClient();
          const { audit } = auditEntries();
          const alone = expected_columns === COLUMNS;
          const body = alone
            ? { keys: ["1"], text: "hello", expected_columns }
            : { keys: ["1"], text: "hello", expected_prompt: REGION, expected_columns };
          const res =
            route === "keys"
              ? await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default")
              : await replyPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
          expect(res.status).toBe(400);
          expect(await res.text()).toBe("bad expected_columns");
          expect(client.reads).toEqual([]);
          expect(client.keys).toEqual([]);
          expect(client.texts).toEqual([]);
        }
      }
    });
  });

  // `expected_tail_lines` (web/src/lib/tail-lines.ts): how many of the read's last non-blank rows the
  // region may end in, for a harness that paints its own live chrome under a dialog (Hermes's
  // spinner, countdown hint, status bar and input row). Same single read; the bridge only counts.
  describe("expected_tail_lines", () => {
    const PANEL = ["╭─ needs your input ─╮", "│ ❯ 1. Red          │", "╰────────────────────╯"];
    const CHROME = ["  spinner (12.0s)", "  hint (3540s)", " status ⏱ 12s", "────", "? ❯", "────"];
    const REGION = PANEL.join("\n");

    test("a region seven rows up passes with a window of 8; the keys go after ONE read, and the audit records it", async () => {
      const client = new FakePaneClient();
      client.text = [...PANEL, ...CHROME, "ticked"].join("\n");
      const { audit, entries } = auditEntries();
      const body = { keys: ["1"], expected_prompt: REGION, expected_tail_lines: 8 };
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, "phone", "default");
      expect(res.status).toBe(200);
      expect(client.reads).toHaveLength(1);
      expect(client.keys).toEqual([["w1:p1", ["1"]]]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { checked: true, passed: true, tailLines: 8 } });
    });

    test("the same region without the field is refused as not_in_tail (an older phone fails closed)", async () => {
      const client = new FakePaneClient();
      client.text = [...PANEL, ...CHROME].join("\n");
      const { audit, entries } = auditEntries();
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"], expected_prompt: REGION }), audit, null, "default");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "prompt_changed", reason: "not_in_tail" });
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).not.toHaveProperty("promptBinding.tailLines");
    });

    test("a region further up than the declared window is still refused", async () => {
      const client = new FakePaneClient();
      client.text = [...PANEL, ...CHROME, "a", "b"].join("\n");
      const { audit, entries } = auditEntries();
      const body = { keys: ["1"], expected_prompt: REGION, expected_tail_lines: 8 };
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "prompt_changed", reason: "not_in_tail" });
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { passed: false, tailLines: 8 } });
    });

    test("expected_tail_lines without expected_prompt, or not a window from 6 to 12, is a 400 before any read or write", async () => {
      const bad: PaneActionBody["expected_tail_lines"][] = [5, 13, 0, -8, 7.5, "8", null];
      for (const route of ["keys", "reply"] as const) {
        for (const expected_tail_lines of [...bad, 8]) {
          const client = new FakePaneClient();
          const { audit } = auditEntries();
          const alone = expected_tail_lines === 8;
          const body = alone
            ? { keys: ["1"], text: "hello", expected_tail_lines }
            : { keys: ["1"], text: "hello", expected_prompt: REGION, expected_tail_lines };
          const res =
            route === "keys"
              ? await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default")
              : await replyPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
          expect(res.status).toBe(400);
          expect(await res.text()).toBe("bad expected_tail_lines");
          expect(client.reads).toEqual([]);
          expect(client.keys).toEqual([]);
          expect(client.texts).toEqual([]);
        }
      }
    });
  });

  // A Claude permission with its self-answer countdown inside the dialog. The phone binds the rows
  // above the clock sentence and the rows below it as two literal parts; the bridge checks both.
  describe("a dialog whose own rows hold a self-answer countdown", () => {
    const BG = readFixture(new URL("../web/src/fixtures/panes/claude--v2303-permission-bash-bg-agent-rm--w160.txt", import.meta.url), "utf8");
    const sentence = (clock: string) =>
      `⚠ Claude Code will automatically deny this request in ${clock}, to avoid blocking progress on an unattended session`;
    /** The capture with the countdown under its explanation row; `other` swaps the command. */
    function screen(clock: string, other = false): string {
      const rows = (other ? BG.replace("level.py;", "level.sh;") : BG).split("\n");
      const at = rows.findIndex((row) => row.includes("Dangerous rm operation"));
      rows.splice(at + 1, 0, ` \u001b[0m\u001b[2m│\u001b[0m \u001b[38;2;255;193;7m${sentence(clock)}\u001b[0m\r`);
      return rows.join("\n");
    }
    /** What the phone puts in `expected_prompt` for the dialog it showed (dialog-guard `sendBoundKeys`). */
    function phoneBinding(text: string): string | readonly string[] {
      const model = detectPromptSelect(splitLines(parseAnsi(text)));
      expect(model).not.toBeNull();
      const contract = DIALOG_CONTRACT["prompt-select"];
      return contract.parts?.(model!) ?? contract.region(model!);
    }
    async function tapOn(shown: string, onScreen: string) {
      const client = new FakePaneClient();
      client.text = onScreen;
      const { audit, entries } = auditEntries();
      const res = await keysPane(asMux(client), cfg(), "w1:p1", request({ keys: ["1"], expected_prompt: phoneBinding(shown) }), audit, "phone", "default");
      return { res, client, entries };
    }

    test("the tap in A's last moment does not answer B, another command under the same question and options", async () => {
      expect(screen("1:20", true)).not.toBe(screen("1:20"));
      const { res, client, entries } = await tapOn(screen("0:01"), screen("1:20", true));
      expect(res.status).toBe(409);
      expect(client.keys).toEqual([]);
      expect(entries[0]?.detail).toMatchObject({ promptBinding: { checked: true, passed: false } });
    });

    test("the same dialog a second later, only the clock moved, takes the tap", async () => {
      for (const clock of ["1:19", "0:59", "0:05"]) {
        const { res, client } = await tapOn(screen("1:20"), screen(clock));
        expect(res.status).toBe(200);
        expect(client.keys).toEqual([["w1:p1", ["1"]]]);
      }
    });

    test("the binding is a list only with a clock in the dialog; without one it stays the one string", () => {
      const parts = phoneBinding(screen("1:20"));
      expect(Array.isArray(parts)).toBe(true);
      expect(parts).toHaveLength(2);
      expect(parts[0]).toContain("level.py;");
      for (const part of parts) expect(part).not.toContain("automatically deny");
      expect(Array.isArray(phoneBinding(BG))).toBe(false);
    });

    test("a list this bridge cannot check is refused with nothing typed", async () => {
      const [head, rest] = phoneBinding(screen("1:20"));
      const bad: PaneActionBody[] = [
        { keys: ["1"], expected_prompt: [rest!] },
        { keys: ["1"], expected_prompt: [head!, ""] },
        { keys: ["1"], expected_prompt: [head!, rest!, rest!, rest!, rest!] },
        { keys: ["1"], expected_prompt: [head!, rest!], expected_styled: "x" },
        { keys: ["1"], expected_prompt: [head!, rest!], expected_columns: { start: 0, end: 80 } },
      ];
      for (const body of bad) {
        const client = new FakePaneClient();
        client.text = screen("1:20");
        const { audit } = auditEntries();
        const res = await keysPane(asMux(client), cfg(), "w1:p1", request(body), audit, null, "default");
        expect(res.status).toBe(400);
        expect(await res.text()).toBe("bad expected_prompt");
        expect(client.reads).toEqual([]);
        expect(client.keys).toEqual([]);
      }
    });
  });
});

describe("paneReadResponse — pane read → REST body", () => {
  test("passes text, truncated, and the monotonic revision through", () => {
    const read: MuxGrid = { paneId: "w1:p1", text: "hello", truncated: true, revision: 42 };
    expect(paneReadResponse("w1:p1", read)).toEqual({
      paneId: "w1:p1",
      text: "hello",
      truncated: true,
      revision: 42,
    });
  });

  // M46: the mirror's one choke point. Placeholder only, joined at runtime so no secret scan trips.
  test("redact: a placeholder key is masked at the same width, its colours intact; off leaves it", () => {
    const key = ["AKIA", "PLACEHOLDER00000"].join("");
    const esc = String.fromCodePoint(0x1b);
    const text = `$ env\n${esc}[32mAWS_ACCESS_KEY_ID${esc}[0m=${key}\n$ `;
    const read: MuxGrid = { paneId: "w1:p1", text, truncated: false, revision: 7 };
    const masked = paneReadResponse("w1:p1", read, `AWS_ACCESS_KEY_ID=${key}`, true);
    expect(masked.text).toBe(`$ env\n${esc}[32mAWS_ACCESS_KEY_ID${esc}[0m=AKIA${"•".repeat(16)}\n$ `);
    expect(masked.text.length).toBe(text.length);
    expect(masked.logicalText).toBe(`AWS_ACCESS_KEY_ID=AKIA${"•".repeat(16)}`);
    expect(masked.revision).toBe(7);
    expect(paneReadResponse("w1:p1", read, undefined, false).text).toBe(text);
  });

  test("carries a zero revision unchanged (fresh pane) rather than dropping the field", () => {
    const read: MuxGrid = { paneId: "w2:p1", text: "", truncated: false, revision: 0 };
    expect(paneReadResponse("w2:p1", read)).toEqual({
      paneId: "w2:p1",
      text: "",
      truncated: false,
      revision: 0,
    });
  });
});

describe("historyParams — transcript paging params", () => {
  const params = (qs: string) => historyParams(new URL(`http://x/api/pane/w1:p1/history${qs}`));

  test("no params means the newest page at the default size", () => {
    expect(params("")).toEqual({ limit: 200 });
  });

  test("an explicit limit is honoured", () => {
    expect(params("?limit=10")).toEqual({ limit: 10 });
  });

  // "Show entire history" asks for the whole conversation, so the ceiling is a safety net against a
  // pathological log rather than a paging window.
  test("an absurd limit is clamped to the safety ceiling", () => {
    expect(params("?limit=99999")).toEqual({ limit: 5000 });
  });

  test.each([["zero", "?limit=0"], ["negative", "?limit=-5"], ["garbage", "?limit=abc"]])(
    "a %s limit falls back to the default",
    (_label, qs) => {
      expect(params(qs).limit).toBe(200);
    },
  );

  test("a cursor is carried through as an opaque string", () => {
    expect(params("?before=abc-123")).toEqual({ limit: 200, before: "abc-123" });
  });

  test("an absurdly long cursor is dropped rather than carried", () => {
    expect(params(`?before=${"x".repeat(500)}`)).toEqual({ limit: 200 });
  });

  test("an empty cursor is omitted, not passed as an empty match", () => {
    expect(params("?before=")).toEqual({ limit: 200 });
  });
});

describe("deviceAuth — per-device authorisation", () => {
  const HDR = "x-device-id";

  test("feature off: not enforced, fully authorised regardless of any header", () => {
    expect(deviceAuth(req({ host: "h" }), cfg())).toEqual({
      enforced: false,
      device: null,
      authorized: true,
    });
    // A stray header value is ignored entirely when the feature is off.
    expect(deviceAuth(req({ host: "h", "x-device-id": "phone" }), cfg())).toEqual({
      enforced: false,
      device: null,
      authorized: true,
    });
  });

  test("feature on, header absent: refused", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    expect(deviceAuth(req({ host: "h" }), c)).toEqual({
      enforced: true,
      device: null,
      authorized: false,
    });
    // A blank/whitespace header value is treated as absent, not as a device named "".
    expect(deviceAuth(req({ host: "h", "x-device-id": "  " }), c)).toEqual({
      enforced: true,
      device: null,
      authorized: false,
    });
  });

  // The absent-header case has no loopback exemption, and a loopback-looking Host must not create
  // one by the back door: Host is set by the caller and rewritten by the proxy, so it attests
  // nothing. This pins that no future "but it came from localhost" shortcut sneaks in here.
  test("feature on, header absent: a loopback Host does not buy an exemption", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    for (const host of ["127.0.0.1", "127.0.0.1:8787", "localhost", "[::1]:8787"]) {
      expect(deviceAuth(req({ host }), c).authorized).toBe(false);
    }
  });
});

// deviceAuth being right in isolation proves nothing if the wiring in guard() regresses, and that
// wiring is where the whole gate lives: it consults deviceAuth for "write" and deliberately not for
// "read". Both halves are asserted here, so neither the gate nor the read-only scope can drift
// silently. The write cases carry a matching Origin so checkAccess passes and the device decision is
// the only thing under test.
describe("guard applies the device gate to writes only", () => {
  const HDR = "x-device-id";
  const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
  const write = (headers: Record<string, string>) =>
    guard(req({ host: "collie.ts.net", origin: "https://collie.ts.net", ...headers }), c, "write");
  const read = (headers: Record<string, string>) =>
    guard(req({ host: "collie.ts.net", ...headers }), c, "read");

  test("write with no device header is refused with 403", () => {
    const denied = write({});
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
  });

  test("write with a non-allowlisted device is refused with 403", () => {
    const denied = write({ "x-device-id": "intruder" });
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
  });

  test("write with an allowlisted device proceeds", () => {
    expect(write({ "x-device-id": "phone" })).toBeNull();
  });

  // The scope of the gate, stated as a test rather than only in prose: a header-less caller keeps
  // READ access (it is read-only, not rejected outright). If someone later tightens this, it should
  // be a deliberate change with this test updated, not an accident.
  test("read with no device header still proceeds (read-only, not rejected)", () => {
    expect(read({})).toBeNull();
    expect(read({ "x-device-id": "intruder" })).toBeNull();
  });

  test("with the feature off, a write with no device header proceeds", () => {
    expect(guard(req({ host: "127.0.0.1:8787" }), cfg(), "write")).toBeNull();
  });

  test("feature on, allowlisted device: authorised and attributed (header is trimmed)", () => {
    const authCfg = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone", "laptop"] });
    expect(deviceAuth(req({ host: "h", "x-device-id": " phone " }), authCfg)).toEqual({
      enforced: true,
      device: "phone",
      authorized: true,
    });
  });

  test("feature on, non-allowlisted device: read-only (attributed but not authorised)", () => {
    const authCfg = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    expect(deviceAuth(req({ host: "h", "x-device-id": "intruder" }), authCfg)).toEqual({
      enforced: true,
      device: "intruder",
      authorized: false,
    });
  });

  test("the 'unknown' sentinel is never authorised, even if it appears in the allowlist", () => {
    const authCfg = cfg({ deviceHeader: HDR, deviceAllowlist: ["unknown"] });
    expect(deviceAuth(req({ host: "h", "x-device-id": "unknown" }), authCfg)).toEqual({
      enforced: true,
      device: "unknown",
      authorized: false,
    });
  });

  test("feature on with an empty allowlist: every header-carrying device is read-only (fail-closed)", () => {
    const authCfg = cfg({ deviceHeader: HDR, deviceAllowlist: [] });
    expect(deviceAuth(req({ host: "h", "x-device-id": "phone" }), authCfg)).toEqual({
      enforced: true,
      device: "phone",
      authorized: false,
    });
  });
});

// ── Device pairing composed into the write gate (bridge/pairing.ts) ────────────────────────────
// The pairing module is exhaustively covered in bridge/pairing.test.ts. What is pinned HERE is the
// wiring — which is where a security feature actually lives: that pairing is always on, so an empty
// registry refuses reads and writes alike; that a read needs the token as much as a write does
// (ADR 0086); that the two device gates compose by AND rather than either replacing the other; and
// that attribution prefers the label.
describe("guard — the pairing gate composes with the header gate", () => {
  const HDR = "x-device-id";
  /** A minimal PairingGate: `labels` are the paired tokens, keyed by token. */
  const gateOf = (tokens: Record<string, string>) => ({
    enforced: () => Object.keys(tokens).length > 0,
    resolve: (token: string | null) =>
      token !== null && tokens[token] !== undefined ? { label: tokens[token]! } : null,
  });
  const paired = gateOf({ "tok-phone": "phone" });
  const nothingPaired = gateOf({});

  const write = (c: Config, headers: Record<string, string>, gate?: PairingGate) =>
    guard(req({ host: "collie.ts.net", origin: "https://collie.ts.net", ...headers }), c, "write", gate);
  const read = (c: Config, headers: Record<string, string>, gate?: PairingGate) =>
    guard(req({ host: "collie.ts.net", ...headers }), c, "read", gate);

  test("empty registry: a read and a write are both refused as unpaired (always on, ADR 0086)", async () => {
    expect(await write(cfg(), {}, nothingPaired)!.text()).toBe("device not paired");
    expect(await read(cfg(), {}, nothingPaired)!.text()).toBe("device not paired");
    expect(read(cfg(), { authorization: "Bearer anything" }, nothingPaired)!.status).toBe(403);
    // Passing no gate at all is a server built without a store — a unit test's, never index.ts's.
    expect(write(cfg(), {})).toBeNull();
  });

  test("a non-empty registry refuses a write with no bearer token", async () => {
    const denied = write(cfg(), {}, paired);
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
    expect(await denied!.text()).toBe("device not paired");
  });

  test("a wrong or malformed bearer token is refused", () => {
    expect(write(cfg(), { authorization: "Bearer wrong" }, paired)!.status).toBe(403);
    expect(write(cfg(), { authorization: "Basic tok-phone" }, paired)!.status).toBe(403);
    expect(write(cfg(), { authorization: "tok-phone" }, paired)!.status).toBe(403);
  });

  test("a valid bearer token proceeds", () => {
    expect(write(cfg(), { authorization: "Bearer tok-phone" }, paired)).toBeNull();
    expect(write(cfg(), { authorization: "bearer  tok-phone " }, paired)).toBeNull();
  });

  test("read: refused without a token or with a wrong one, and passes with a valid one (ADR 0086)", async () => {
    const unpaired = read(cfg(), {}, paired)!;
    expect(unpaired.status).toBe(403);
    expect(await unpaired.text()).toBe("device not paired");
    expect(await read(cfg(), { authorization: "Bearer wrong" }, paired)!.text()).toBe("device not paired");
    // …with no Origin at all: a browser sends none on a same-origin GET.
    expect(read(cfg(), { authorization: "Bearer tok-phone" }, paired)).toBeNull();
  });

  test("read: the header gate stays write-only, so an unlisted device with a token still reads", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    expect(read(c, { [HDR]: "tablet", authorization: "Bearer tok-phone" }, paired)).toBeNull();
    expect(read(c, { authorization: "Bearer tok-phone" }, paired)).toBeNull();
  });

  test("read: an access refusal still comes first, so a cross-origin read names the origin", async () => {
    const denied = read(cfg(), { origin: "https://evil.example" }, paired)!;
    expect(await denied.text()).toBe("cross-origin rejected");
  });

  // The Files view (ADR 0083): a read that needs the write level's device factors, both of them,
  // without the write level's `Origin` rule — a browser sends no `Origin` on a same-origin GET.
  const deviceRead = (c: Config, headers: Record<string, string>, gate?: PairingGate) =>
    guard(req({ host: "collie.ts.net", ...headers }), c, "device-read", gate);

  test("device-read: pairing refuses an unpaired device and lets a paired one read, with no Origin", async () => {
    const denied = deviceRead(cfg(), {}, paired);
    expect(denied!.status).toBe(403);
    expect(await denied!.text()).toBe("device not paired");
    expect(deviceRead(cfg(), { authorization: "Bearer wrong" }, paired)!.status).toBe(403);
    expect(deviceRead(cfg(), { authorization: "Bearer tok-phone" }, paired)).toBeNull();
    // Nothing paired and no header gate: refused, like a write and a read are (always on).
    expect(await deviceRead(cfg(), {}, nothingPaired)!.text()).toBe("device not paired");
  });

  test("device-read: the header gate refuses an unlisted or absent device", async () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    expect(deviceRead(c, { [HDR]: "phone" })).toBeNull();
    const unlisted = deviceRead(c, { [HDR]: "tablet" });
    expect(unlisted!.status).toBe(403);
    expect(await unlisted!.text()).toBe("device not authorised");
    expect(deviceRead(c, {})!.status).toBe(403);
    // The same device may still read a pane: only files asks for the device.
    expect(read(c, { [HDR]: "tablet" })).toBeNull();
  });

  test("device-read: still an access check — a cross-origin Origin is refused", () => {
    expect(deviceRead(cfg(), { origin: "https://evil.example", authorization: "Bearer tok-phone" }, paired)!.status).toBe(403);
  });

  test("the two gates compose by AND: each refuses independently of the other", async () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    // Header ok, not paired → the pairing refusal.
    const noToken = write(c, { "x-device-id": "phone" }, paired)!;
    expect(await noToken.text()).toBe("device not paired");
    // Paired, header missing → the header refusal, which is checked first and names itself.
    const noHeader = write(c, { authorization: "Bearer tok-phone" }, paired)!;
    expect(await noHeader.text()).toBe("device not authorised");
    // Both satisfied → through.
    expect(write(c, { "x-device-id": "phone", authorization: "Bearer tok-phone" }, paired)).toBeNull();
  });

  // M46 spec 01: the real PairingStore, not a stub, so the refusal text is the one the phone gets.
  test("an expired token is refused with its own text, on a write and on a device-read", async () => {
    const hash = sha256Hex;
    const registry = {
      devices: [
        { label: "old", tokenHash: hash("tok-old"), createdAt: 1, lastSeenAt: 1, expiresAt: 1000 },
        { label: "phone", tokenHash: hash("tok-phone"), createdAt: 1, lastSeenAt: 1 },
      ],
    };
    const io: PairingIo = {
      readPending: async () => null,
      writePending: async () => {},
      deletePending: async () => {},
      readRegistry: async () => registry,
      writeRegistry: async () => {},
      readRegistrySync: () => registry,
    };
    const store = new PairingStore(io, () => 2000);
    const expired = write(cfg(), { authorization: "Bearer tok-old" }, store)!;
    expect(expired.status).toBe(403);
    expect(await expired.text()).toBe("device expired");
    expect(await deviceRead(cfg(), { authorization: "Bearer tok-old" }, store)!.text()).toBe("device expired");
    // Not paired stays "not paired", and a live token still passes.
    expect(await write(cfg(), { authorization: "Bearer nope" }, store)!.text()).toBe("device not paired");
    expect(await write(cfg(), {}, store)!.text()).toBe("device not paired");
    expect(write(cfg(), { authorization: "Bearer tok-phone" }, store)).toBeNull();
    // A read is refused the same way (ADR 0086): an expired token reads nothing either.
    expect(await read(cfg(), { authorization: "Bearer tok-old" }, store)!.text()).toBe("device expired");
    expect(read(cfg(), { authorization: "Bearer tok-phone" }, store)).toBeNull();
  });

  test("with nothing paired the header gate still answers first, and pairing then refuses", async () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["phone"] });
    expect((await write(c, {}, nothingPaired)!.text())).toBe("device not authorised");
    // An allowlisted header is no longer enough on its own: there is no "off until paired" state.
    expect(await write(c, { "x-device-id": "phone" }, nothingPaired)!.text()).toBe("device not paired");
  });

  test("the same-origin gate still runs first — a token is no substitute for an Origin", () => {
    const denied = guard(
      req({ host: "collie.ts.net", authorization: "Bearer tok-phone" }),
      cfg(),
      "write",
      paired,
    );
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
  });
});

// The pairing refusals carry no `Clear-Site-Data` (it was M46 spec 02's backstop, and was dropped):
// the header also clears the preferences in localStorage, unregisters the service worker and its
// precache, and on a shared origin reaches a sibling mount. The phone's own wipe is the one mechanism.
describe("guard — no pairing refusal carries Clear-Site-Data", () => {
  const paired = {
    resolve: (token: string | null) => (token === "tok-phone" ? { label: "phone" } : null),
    expired: (token: string | null) => token === "tok-old",
  };
  test("neither \"device not paired\" nor \"device expired\" asks the browser to clear anything", async () => {
    const write = (headers: Record<string, string>) =>
      guard(req({ host: "collie.ts.net", origin: "https://collie.ts.net", ...headers }), cfg(), "write", paired)!;
    const revoked = write({ authorization: "Bearer revoked" });
    expect(await revoked.text()).toBe("device not paired");
    expect(revoked.headers.get("clear-site-data")).toBeNull();
    const expired = write({ authorization: "Bearer tok-old" });
    expect(await expired.text()).toBe("device expired");
    expect(expired.headers.get("clear-site-data")).toBeNull();
  });
});

describe("requestDevice — attribution across both gates", () => {
  const HDR = "x-device-id";
  const gateOf = (tokens: Record<string, string>) => ({
    enforced: () => Object.keys(tokens).length > 0,
    resolve: (token: string | null) =>
      token !== null && tokens[token] !== undefined ? { label: tokens[token]! } : null,
  });
  const paired = gateOf({ "tok-phone": "phone" });

  test("with no store it is exactly deviceAuth; with an empty registry it is enforced and unauthorised", () => {
    for (const c of [cfg(), cfg({ deviceHeader: HDR, deviceAllowlist: ["desk"] })]) {
      const cases: Record<string, string>[] = [{ host: "h" }, { host: "h", "x-device-id": "desk" }];
      for (const headers of cases) {
        expect(requestDevice(req(headers), c)).toEqual(deviceAuth(req(headers), c));
        // Always on (ADR 0086): an empty registry reports enforcement and authorises nobody.
        expect(requestDevice(req(headers), c, gateOf({}))).toEqual({
          enforced: true,
          device: deviceAuth(req(headers), c).device,
          authorized: false,
        });
      }
    }
  });

  test("a token's label wins over the header name", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["desk"] });
    expect(requestDevice(req({ host: "h", "x-device-id": "desk", authorization: "Bearer tok-phone" }), c, paired)).toEqual(
      { enforced: true, device: "phone", authorized: true },
    );
  });

  test("without a token the header name still attributes, but is not authorised", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["desk"] });
    expect(requestDevice(req({ host: "h", "x-device-id": "desk" }), c, paired)).toEqual({
      enforced: true,
      device: "desk",
      authorized: false,
    });
  });

  test("pairing alone reports enforcement even with no header gate configured", () => {
    expect(requestDevice(req({ host: "h", authorization: "Bearer tok-phone" }), cfg(), paired)).toEqual({
      enforced: true,
      device: "phone",
      authorized: true,
    });
    expect(requestDevice(req({ host: "h" }), cfg(), paired)).toEqual({
      enforced: true,
      device: null,
      authorized: false,
    });
  });

  test("a paired device that the header gate refuses is not authorised", () => {
    const c = cfg({ deviceHeader: HDR, deviceAllowlist: ["desk"] });
    expect(
      requestDevice(req({ host: "h", "x-device-id": "intruder", authorization: "Bearer tok-phone" }), c, paired),
    ).toEqual({ enforced: true, device: "phone", authorized: false });
  });
});

describe("pairedLabel — the name Settings credits a change to", () => {
  const gate = {
    enforced: () => true,
    resolve: (token: string | null) => (token === "tok-phone" ? { label: "Pixel 8" } : null),
    local: (token: string | null) => token === "tok-local",
  };

  test("the pairing label of the token, and nothing else", () => {
    expect(pairedLabel(req({ host: "h", authorization: "Bearer tok-phone" }), gate)).toBe("Pixel 8");
    // A header name is for the gate, not for a screen.
    expect(pairedLabel(req({ host: "h", "x-device-id": "desk" }), gate)).toBeNull();
    expect(pairedLabel(req({ host: "h", authorization: "Bearer tok-unknown" }), gate)).toBeNull();
    expect(pairedLabel(req({ host: "h", authorization: "Bearer tok-local" }), gate)).toBeNull();
    expect(pairedLabel(req({ host: "h", authorization: "Bearer tok-phone" }))).toBeNull();
  });

  test("a registry that cannot be read names nobody", () => {
    const broken = {
      enforced: () => true,
      resolve: (): { label: string } | null => {
        throw new Error("unreadable");
      },
    };
    expect(pairedLabel(req({ host: "h", authorization: "Bearer tok-phone" }), broken)).toBeNull();
  });
});

// ── Open routes (M46 specs 03 and 06, ADR 0086) ─────────────────────────────────────────────
// Reads need the pairing token, and pairing is always on. The open-route list is short and named:
// `/api/health` and `/api/pair`. The crew surface (`/crew/v1/*`) and the standby door have their own
// admission and never reach `guard`. `bun test` cannot stand up `Bun.serve` (CLAUDE.md), so the
// route table is read from the source, the way `solo-baseline.test.ts` reads it: every block that
// claims an `/api` path must ask a gate before it answers, except the two named here.
describe("open routes — every /api route but health and pair asks the pairing gate", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const SITE =
    /^(\s*)(?:if \(|const \w+Match = )pathname(?: === ("\/api\/[^"]+"|MUX_LOGO_PATH)|\.startsWith\((OPERATOR_FONTS_PATH|"\/api\/")\)|\.match\((\w+_ROUTE)\))/;
  const GATE = /guard\(req, cfg|caller\.gate\(|browserGate\(/;

  /** Every route block in server.ts: the route's name and whether its body asks a gate. */
  function routeBlocks(): { route: string; gated: boolean }[] {
    const out: { route: string; gated: boolean }[] = [];
    let offset = 0;
    for (const line of src.split("\n")) {
      const m = SITE.exec(line);
      if (m !== null) {
        const end = src.indexOf(`\n${m[1]}}\n`, offset);
        const block = src.slice(offset, end);
        out.push({ route: m[2] ?? m[3] ?? m[4]!, gated: GATE.test(block) });
      }
      offset += line.length + 1;
    }
    return out;
  }

  test("open routes: only /api/health and /api/pair answer without asking a gate", () => {
    const blocks = routeBlocks();
    // The scan found the table, not a handful of lines: the pane family, the blobs, the snapshot.
    expect(blocks.length).toBeGreaterThan(30);
    expect(blocks.map((b) => b.route)).toContain("BLOB_ROUTE");
    expect(blocks.map((b) => b.route)).toContain('"/api/snapshot"');
    // The pairing request and its poll (ADR 0139) are open like `/api/pair`: the asking browser holds no
    // token. They still ask `checkAccess`, pinned below.
    expect(blocks.filter((b) => !b.gated).map((b) => b.route).toSorted()).toEqual([
      '"/api/health"',
      '"/api/pair"',
      '"/api/pair/request"',
      "PAIR_REQUEST_ROUTE",
    ]);
    // The approver's read and answer are gated.
    expect(blocks.filter((b) => b.gated).map((b) => b.route)).toContain("PAIR_APPROVE_ROUTE");
  });

  test("open routes: the snapshot asks guard, not a bare checkAccess", () => {
    const at = src.indexOf('if (pathname === "/api/snapshot")');
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('guard(req, cfg, "read", pairingGate)');
    expect(handler).not.toContain("checkAccess(");
  });

  test("open routes: an /api path no route claims is gated, then 404, never the app shell", () => {
    const at = src.indexOf('if (pathname.startsWith("/api/")) {');
    expect(at).toBeGreaterThan(src.indexOf('if (pathname === "/api/devices/revoke"'));
    expect(at).toBeLessThan(src.indexOf("return serveStatic(pathname"));
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('guard(req, cfg, "read", pairingGate)');
    expect(handler).toContain('text("not found", 404)');
  });

  test("open routes: the pair bootstrap still asks the front door, as a write", () => {
    const at = src.indexOf('if (pathname === "/api/pair" && req.method === "POST")');
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('checkAccess(req, cfg, "write")');
  });

  test("open routes: the pairing request asks the front door as a write, and its poll as a read", () => {
    const create = src.indexOf('if (pathname === "/api/pair/request" && req.method === "POST")');
    expect(src.slice(create, src.indexOf("\n      }\n", create))).toContain('checkAccess(req, cfg, "write")');
    const poll = src.indexOf("const pairRequestMatch = pathname.match(PAIR_REQUEST_ROUTE);");
    expect(src.slice(poll, src.indexOf("\n      }\n", poll))).toContain('checkAccess(req, cfg, "read")');
    const approve = src.indexOf("const pairApproveMatch = pathname.match(PAIR_APPROVE_ROUTE);");
    expect(src.slice(approve, src.indexOf("\n      }\n", approve))).toContain("guard(req, cfg, pairApproveGateLevel(req.method), pairingGate)");
  });

  // The crew path, end to end, in the three pieces `bun test` can reach (ADR 0086 "the crew
  // exception"): the lead's forward strips the phone's token (`forwardHeaders` in
  // bridge/crew/forward.ts); the peer's dispatch closure in server.ts gates with `crewGate`
  // (bridge/crew/peer-gate.ts), which takes no pairing input at all; and that closure never calls
  // `guard`. So a lead's forwarded read reaches a peer whose own registry is empty.
  test("open routes: a forwarded read reaches a peer whose registry is empty, on crew trust alone", async () => {
    const phone = new Request("https://lead.ts.net/api/pane/w1%3Ap1?host=laptop", {
      headers: { host: "lead.ts.net", authorization: "Bearer tok-phone", "x-collie-seen": "1" },
    });
    const forwarded = new Request("https://laptop/crew/v1/pane/w1%3Ap1", {
      headers: forwardHeaders(phone, "phone"),
    });
    // The token never crosses the link.
    expect(forwarded.headers.get("authorization")).toBeNull();
    // The peer's registry is empty. Through `guard` this read would be refused…
    const emptyRegistry: PairingIo = {
      readPending: async () => null,
      writePending: async () => {},
      deletePending: async () => {},
      readRegistry: async () => ({ devices: [] }),
      writeRegistry: async () => {},
      readRegistrySync: () => ({ devices: [] }),
    };
    const refused = guard(
      new Request("http://127.0.0.1/api/pane/w1%3Ap1", { headers: { host: "127.0.0.1" } }),
      cfg(),
      "read",
      new PairingStore(emptyRegistry),
    );
    expect(await refused!.text()).toBe("device not paired");
    // …but the peer asks `crewGate`, which admits a read on the link's own two factors.
    expect(crewGate("read", cfg(), crewDeviceOf(forwarded))).toEqual({ ok: true });
    expect(crewGate("read", cfg({ deviceHeader: "x-device", deviceAllowlist: [] }), null)).toEqual({ ok: true });
    // And the dispatch closure is the one that asks it, with no `guard` and no pairing store in it.
    const at = src.indexOf("dispatch: async (req, url, from, client) => {");
    expect(at).toBeGreaterThan(0);
    const dispatch = src.slice(at, src.indexOf("\n    },\n", at));
    expect(dispatch).toContain("crewGate(level, cfg, device)");
    expect(dispatch).not.toContain("guard(");
    expect(dispatch).not.toContain("pairing");
  });
});

describe("parsePairRequest — the bootstrap body", () => {
  test("both fields, with the label normalised", () => {
    expect(parsePairRequest({ code: "abcd-2345", label: "  Pixel 9 " })).toEqual({
      code: "abcd-2345",
      label: "Pixel 9",
    });
  });

  test("a missing, empty or oversized field is refused", () => {
    expect(parsePairRequest(null)).toBeNull();
    expect(parsePairRequest("code")).toBeNull();
    expect(parsePairRequest({ code: "abcd2345" })).toBeNull();
    expect(parsePairRequest({ label: "phone" })).toBeNull();
    expect(parsePairRequest({ code: "", label: "phone" })).toBeNull();
    expect(parsePairRequest({ code: "abcd2345", label: "   " })).toBeNull();
    expect(parsePairRequest({ code: "x".repeat(65), label: "phone" })).toBeNull();
    expect(parsePairRequest({ code: "abcd2345", label: "x".repeat(49) })).toBeNull();
    expect(parsePairRequest({ code: 12345678, label: "phone" })).toBeNull();
  });

  test("the code is passed through unjudged — shape-checking it would be a free oracle", () => {
    // Not code-shaped at all, but it is the hash compare's job to say so, in constant time.
    expect(parsePairRequest({ code: "!!!!", label: "phone" })?.code).toBe("!!!!");
  });
});

describe("parseNotifyPrefsPatch", () => {
  test("every notification kind can be switched, the cache warning included", () => {
    // The global cache switch was dropped here from 1.9.0 on: the parser listed three keys, so
    // `{ cache: true }` became an empty patch and the bridge answered with the old value.
    expect(parseNotifyPrefsPatch({ cache: true })).toEqual({ cache: true });
    expect(parseNotifyPrefsPatch({ machines: false })).toEqual({ machines: false });
    expect(parseNotifyPrefsPatch({ decisions: false })).toEqual({ decisions: false });
    expect(parseNotifyPrefsPatch({ individual: true })).toEqual({ individual: true });
    expect(parseNotifyPrefsPatch({ individual: "yes" })).toBeNull();
    expect(parseNotifyPrefsPatch({ blocked: false, done: true, updates: false, cache: false })).toEqual({
      blocked: false,
      done: true,
      updates: false,
      cache: false,
    });
  });

  test("a non-boolean value refuses the whole body, an unknown key is ignored", () => {
    expect(parseNotifyPrefsPatch({ cache: "yes" })).toBeNull();
    expect(parseNotifyPrefsPatch({ later: true })).toEqual({});
    expect(parseNotifyPrefsPatch(null)).toBeNull();
    expect(parseNotifyPrefsPatch([true])).toBeNull();
  });
});

describe("the cache-watch request parsers and the watchable gate", () => {
  test("only a boolean `on` is accepted", () => {
    expect(parseCacheWatchRequest({ on: true })).toEqual({ on: true });
    expect(parseCacheWatchRequest({ on: false })).toEqual({ on: false });
    expect(parseCacheWatchRequest({})).toBeNull();
    expect(parseCacheWatchRequest({ on: "yes" })).toBeNull();
    expect(parseCacheWatchRequest(null)).toBeNull();
    expect(parseCacheWatchRequest([true])).toBeNull();
  });

  test("only a non-empty string `id` is accepted", () => {
    expect(parseCacheWatchForget({ id: "b7f1c2a9" })).toBe("b7f1c2a9");
    expect(parseCacheWatchForget({ id: "" })).toBeNull();
    expect(parseCacheWatchForget({ id: 7 })).toBeNull();
    expect(parseCacheWatchForget({})).toBeNull();
    expect(parseCacheWatchForget("b7f1c2a9")).toBeNull();
  });

  test("a pane is watchable only once it has a reading that is not `unknown`", () => {
    const base = { key: "k", ref: "id:a", paneId: "w1:p1", label: "one" };
    const cache = {
      state: "warm" as const,
      expiresAt: 1,
      ttlSeconds: 600,
      ruleId: "r",
      confidence: "documented" as const,
    };
    expect(cacheWatchable({ ...base, cache })).toBe(true);
    expect(cacheWatchable({ ...base, cache: { ...cache, state: "cold" } })).toBe(true);
    // Nothing measured means nothing to warn about: the switch is disabled and says why.
    expect(cacheWatchable({ ...base, cache: { ...cache, state: "unknown" } })).toBe(false);
    expect(cacheWatchable(base)).toBe(false);
  });
});

describe("parseSnoozeRequest — absence is not null", () => {
  test("an explicit null clears the snooze", () => {
    expect(parseSnoozeRequest({ snoozedUntil: null })).toEqual({ ok: true, until: null });
  });

  test("a number is passed through as the deadline", () => {
    expect(parseSnoozeRequest({ snoozedUntil: 1_700_000_000_000 })).toEqual({
      ok: true,
      until: 1_700_000_000_000,
    });
  });

  test("an OMITTED field is refused — it must never read as a clear", () => {
    // The regression this pins: `{}` reaching `snooze.set(null)` would silently unmute every
    // session's notifications on a body that asked for nothing.
    expect(parseSnoozeRequest({})).toEqual({ ok: false });
    expect(parseSnoozeRequest({ snoozed_until: null })).toEqual({ ok: false });
    expect(parseSnoozeRequest({ snoozedUntil: undefined })).toEqual({ ok: false });
  });

  test("a body that is not an object is refused rather than dereferenced", () => {
    expect(parseSnoozeRequest(null)).toEqual({ ok: false });
    expect(parseSnoozeRequest("later")).toEqual({ ok: false });
    expect(parseSnoozeRequest([null])).toEqual({ ok: false });
  });

  test("a non-numeric value is refused", () => {
    expect(parseSnoozeRequest({ snoozedUntil: "1700000000000" })).toEqual({ ok: false });
    expect(parseSnoozeRequest({ snoozedUntil: true })).toEqual({ ok: false });
  });
});

describe("startupWarnings — security-posture nags", () => {
  const has = (ws: string[], needle: string) => ws.some((w) => w.includes(needle));

  test("skipServe + trustedUser: warns the identity gate is inert and points at the device header", () => {
    const ws = startupWarnings(cfg({ skipServe: true, trustedUser: "me@example.com" }));
    expect(has(ws, "COLLIE_TRUSTED_USER has no effect")).toBe(true);
    expect(has(ws, "COLLIE_DEVICE_HEADER")).toBe(true);
    // The pointer must name the doc the variant actually lives in — B–E moved to docs/deployment.md in
    // 0.31.0, while Variant A stayed in the README (pinned in the empty-trustedUser test below).
    expect(has(ws, "docs/deployment.md → Variant C")).toBe(true);
    // The Variant-A empty-trustedUser nag must NOT also fire (it's meaningless behind a proxy).
    expect(has(ws, "any tailnet device/user")).toBe(false);
  });

  test("skipServe + empty trustedUser: no empty-trustedUser warning at all", () => {
    const ws = startupWarnings(cfg({ skipServe: true, trustedUser: "" }));
    expect(has(ws, "COLLIE_TRUSTED_USER")).toBe(false);
  });

  test("no skipServe + empty trustedUser: the existing Variant-A warning still fires", () => {
    const ws = startupWarnings(cfg({ skipServe: false, trustedUser: "" }));
    expect(has(ws, "COLLIE_TRUSTED_USER is empty")).toBe(true);
    expect(has(ws, "README → Variant A")).toBe(true);
    // Pairing is always on (ADR 0086): an empty login no longer hands anyone write access, and the
    // warning must not say it does. The token is what is left.
    expect(has(ws, "full write access")).toBe(false);
    expect(has(ws, "pairing token alone")).toBe(true);
  });

  test("no skipServe + trustedUser set: no identity warning (correctly configured)", () => {
    const ws = startupWarnings(cfg({ skipServe: false, trustedUser: "me@example.com" }));
    expect(has(ws, "COLLIE_TRUSTED_USER")).toBe(false);
  });

  test("empty publicHosts and no discovered hosts: warns that only loopback Host is allowed", () => {
    const ws = startupWarnings(
      cfg({ allowAnyHost: false, publicHosts: [], tailscaleHosts: [], allowedOrigins: [] }),
    );
    expect(has(ws, "no non-loopback Host is allowed")).toBe(true);
    expect(has(ws, "COLLIE_SERVE_MODE")).toBe(false);
  });

  test("populated publicHosts: no empty-allowlist Host warning", () => {
    const ws = startupWarnings(cfg({ allowAnyHost: false, publicHosts: ["collie.example.ts.net"] }));
    expect(has(ws, "no non-loopback Host is allowed")).toBe(false);
  });

  test("allowAnyHost: warns that Host validation is OFF", () => {
    const ws = startupWarnings(cfg({ allowAnyHost: true }));
    expect(has(ws, "COLLIE_ALLOW_ANY_HOST=1")).toBe(true);
  });

  test("trustedUserOptional: warns the identity gate accepts an absent header", () => {
    const ws = startupWarnings(cfg({ trustedUser: "me@example.com", trustedUserOptional: true }));
    expect(has(ws, "COLLIE_TRUSTED_USER_OPTIONAL=1")).toBe(true);
  });

  test("wide bind via the escape hatch: warns the gates are client-settable", () => {
    const ws = startupWarnings(cfg({ host: "0.0.0.0", allowNonLoopbackBind: true }));
    expect(has(ws, "COLLIE_ALLOW_NON_LOOPBACK_BIND")).toBe(true);
  });
});

describe("isLoopbackPeer", () => {
  test("loopback IPv4, IPv6, and v4-mapped forms pass; LAN and public fail", () => {
    expect(isLoopbackPeer("127.0.0.1")).toBe(true);
    expect(isLoopbackPeer("127.5.5.5")).toBe(true);
    expect(isLoopbackPeer("::1")).toBe(true);
    expect(isLoopbackPeer("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackPeer(null)).toBe(true);
    expect(isLoopbackPeer("10.0.0.1")).toBe(false);
    expect(isLoopbackPeer("192.168.1.1")).toBe(false);
    expect(isLoopbackPeer("8.8.8.8")).toBe(false);
  });

  // The check's POSITION is the carve-out, and position is not something a pure function can carry.
  // `bun test` cannot stand up `Bun.serve` (CLAUDE.md), so the ordering is pinned by reading the one
  // source that registers it — the same idiom solo-baseline.test.ts uses for the route table.
  //
  // Why it matters: a crew peer binds off loopback by construction and its lead dials it from
  // another machine (CREW_PROTOCOL.md §3, ADR 0013). Were this check first, every `/crew/v1/*` call
  // would be refused before the surface that actually admits it — pinned mutual TLS plus the crew
  // secret — ever ran, and the crew link would be dead on a peer.
  test("the peer check runs AFTER the federated surface, so /crew/v1/* is never refused by it", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const dispatch = src.indexOf("const packed = await crewHandler(req, url);");
    const peerCheck = src.indexOf("isLoopbackPeer(server.requestIP(req)?.address)");
    expect(dispatch).toBeGreaterThan(-1);
    expect(peerCheck).toBeGreaterThan(-1);
    expect(peerCheck).toBeGreaterThan(dispatch);
  });
});

// A tab's label is a non-null, non-empty string (herdr rejects null and stores "" literally — no
// "clear" for a tab, unlike a pane). normalizeTabLabel is the gate that enforces that before the RPC.
describe("normalizeTabLabel", () => {
  test("accepts a non-empty string, trimming surrounding whitespace", () => {
    expect(normalizeTabLabel("deploy")).toEqual({ ok: true, label: "deploy" });
    expect(normalizeTabLabel("  deploy  ")).toEqual({ ok: true, label: "deploy" });
  });

  test("rejects a blank label (empty or whitespace-only) — a tab has no clear", () => {
    expect(normalizeTabLabel("")).toEqual({ ok: false, error: "label required" });
    expect(normalizeTabLabel("   ")).toEqual({ ok: false, error: "label required" });
  });

  test("rejects a non-string label (null / number / missing)", () => {
    expect(normalizeTabLabel(null)).toEqual({ ok: false, error: "bad label" });
    expect(normalizeTabLabel(42)).toEqual({ ok: false, error: "bad label" });
    expect(normalizeTabLabel(undefined)).toEqual({ ok: false, error: "bad label" });
  });
});

// A pane renamed from the phone also renames its tab when the pane is alone in it, so the terminal's tab bar
// shows the new name instead of the launcher row's label. A tab with two or more panes keeps its name.
describe("renamePane and its one-pane tab", () => {
  const request = (body: string) => new Request("http://x/api/pane/w1%3Ap1/rename", { method: "POST", body });
  const tab = (paneCount: number): TabView => ({ tabId: "w1:t1", workspaceId: "w1", number: 1, label: "cc danger", focused: true, paneCount });
  const rig = (opts: { paneCount: number; renameTab?: "ok" | "throws" | "refused" | "absent"; declared?: boolean }) => {
    const paneRenames: Array<[string, string | null]> = [];
    const tabRenames: Array<[string, string]> = [];
    const audit: AuditEntry[] = [];
    const mode = opts.renameTab ?? "ok";
    const adapter: Pick<MuxAdapter, "renamePane" | "renameTab" | "refresh" | "capabilities"> = {
      capabilities: declareCapabilities({
        supports: opts.declared === false ? ["renamePane"] : ["renamePane", "renameTab"],
        topologyLatency: { kind: "push" },
      }),
      refresh: async () => {},
      renamePane: async (id, label) => (paneRenames.push([id, label]), muxAck()),
      renameTab: async (id, label) => {
        tabRenames.push([id, label]);
        if (mode === "throws") throw new Error("tab rename blew up");
        return mode === "refused" ? muxRefused("no") : muxAck();
      },
    };
    const snapshot = {
      agents: [fakePaneIn("w1:p1")],
      shellPanes: [],
      workspaces: [],
      tabs: [tab(opts.paneCount)],
    };
    const stub: Partial<StateEngine> = { pokeNow: () => {}, current: () => ({ ...snapshot, bridge: "connected" }) };
    // SAFETY: renamePane reads only `current()`'s panes and tabs, and `pokeNow()`; the stub supplies both.
    const engine = stub as Pick<StateEngine, "current" | "pokeNow">;
    const run = (body: { label: string | null }) =>
      renamePane(adapter, engine, "w1:p1", request(JSON.stringify(body)), { record: (entry: AuditEntry) => void audit.push(entry) }, "pixel", "default");
    return { paneRenames, tabRenames, audit, run };
  };
  function fakePaneIn(paneId: string): AgentView {
    return {
      paneId,
      workspaceId: "w1",
      workspaceLabel: "Space",
      workspaceNumber: 1,
      tabId: "w1:t1",
      agent: "claude",
      status: "idle",
      cwd: "/home/op",
      focused: true,
    };
  }

  test("a pane alone in its tab renames the tab to the same label, and the audit line says so", async () => {
    const { run, paneRenames, tabRenames, audit } = rig({ paneCount: 1 });
    const res = await run({ label: "  agentbuffs " });
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(paneRenames).toEqual([["w1:p1", "agentbuffs"]]);
    expect(tabRenames).toEqual([["w1:t1", "agentbuffs"]]);
    expect(audit).toEqual([
      { action: "pane.rename", paneId: "w1:p1", session: "default", device: "pixel", detail: { label: "agentbuffs", tabRenamed: true } },
    ]);
  });

  test("a tab with two panes keeps its name", async () => {
    const { run, tabRenames, audit } = rig({ paneCount: 2 });
    expect((await run({ label: "agentbuffs" })).status).toBe(200);
    expect(tabRenames).toEqual([]);
    expect(audit[0]?.detail).toEqual({ label: "agentbuffs", tabRenamed: false });
  });

  test("an adapter that declares no renameTab is not asked, and the pane rename is still ok", async () => {
    const { run, tabRenames, paneRenames, audit } = rig({ paneCount: 1, declared: false });
    const res = await run({ label: "agentbuffs" });
    expect(await res.json()).toEqual({ ok: true });
    expect(paneRenames).toEqual([["w1:p1", "agentbuffs"]]);
    expect(tabRenames).toEqual([]);
    expect(audit[0]?.detail).toEqual({ label: "agentbuffs", tabRenamed: false });
  });

  test("a renameTab that throws costs the tab name, never the pane rename", async () => {
    const { run, tabRenames, audit } = rig({ paneCount: 1, renameTab: "throws" });
    const res = await run({ label: "agentbuffs" });
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(tabRenames).toEqual([["w1:t1", "agentbuffs"]]);
    expect(audit[0]?.detail).toEqual({ label: "agentbuffs", tabRenamed: false });
  });

  test("a renameTab the adapter refuses is tabRenamed false and the pane rename is still ok", async () => {
    const { run, audit } = rig({ paneCount: 1, renameTab: "refused" });
    expect(await (await run({ label: "agentbuffs" })).json()).toEqual({ ok: true });
    expect(audit[0]?.detail).toEqual({ label: "agentbuffs", tabRenamed: false });
  });

  test("clearing the label (null or blank) leaves the tab alone", async () => {
    for (const label of [null, "   "]) {
      const { run, paneRenames, tabRenames, audit } = rig({ paneCount: 1 });
      expect((await run({ label })).status).toBe(200);
      expect(paneRenames).toEqual([["w1:p1", null]]);
      expect(tabRenames).toEqual([]);
      expect(audit[0]?.detail).toEqual({ label: null, tabRenamed: false });
    }
  });
});

// A tab renamed from the phone renames the tab and nothing else (#810, #815). The new name reaches the session
// through the name rule: a named one-pane tab comes before the title the agent wrote. Driven through the real
// Herdr adapter and the real state engine, so the name is the one a screen would draw.
describe("renameTab and the name of its one pane", () => {
  const request = (body: string) => new Request("http://x/api/tab/w1%3At1/rename", { method: "POST", body });
  const rig = (opts: { paneLabel?: string } = {}) => {
    const tabRenames: Array<[string, string]> = [];
    const paneRenames: Array<[string, string | null]> = [];
    const wirePane = {
      pane_id: "w1:p1",
      terminal_id: "term",
      workspace_id: "w1",
      tab_id: "w1:t1",
      focused: true,
      cwd: "/home/op/demo",
      agent: "claude",
      agent_status: "idle",
      revision: 0,
      label: opts.paneLabel,
    };
    const wireTab = { tab_id: "w1:t1", workspace_id: "w1", number: 1, label: "1", focused: true, pane_count: 1, agent_status: "idle" };
    const wireSpace = { workspace_id: "w1", number: 1, label: "Space", focused: true, pane_count: 1, tab_count: 1, active_tab_id: "w1:t1", agent_status: "idle" };
    const fake: Partial<HerdrClient> = {
      // SAFETY: the wire rows above are plain records; the adapter reads their fields by name.
      sessionSnapshot: () => Promise.resolve({ version: "0.7.2", protocol: 16, workspaces: [wireSpace], tabs: [wireTab], panes: [wirePane] } as never),
      renameTab: (id: string, label: string) => (tabRenames.push([id, label]), (wireTab.label = label), Promise.resolve()),
      renamePane: (id: string, label: string | null) => (paneRenames.push([id, label]), Promise.resolve()),
    };
    // SAFETY: a poll and the two renames reach only the members above; the rest of the client is never touched.
    const mux = new HerdrMux(fake as HerdrClient, () => []);
    const real = new StateEngine(mux, 1500);
    const engine = { pokeNow: () => {} };
    const audit: AuditEntry[] = [];
    const run = async (label: string) => {
      const res = await renameTab(mux, engine, "w1:t1", request(JSON.stringify({ label })), { record: (entry: AuditEntry) => void audit.push(entry) }, "pixel", "default");
      await real["poll"]();
      return res;
    };
    // The pane as the phone draws it: the engine's view, with the title its agent wrote.
    const shownName = (agentTitle?: string) => {
      const view = real.current().agents[0]!;
      return paneName(agentTitle === undefined ? view : { ...view, agentTitle });
    };
    return { tabRenames, paneRenames, audit, run, shownName, poll: () => real["poll"](), setTab: (label: string) => void (wireTab.label = label) };
  };

  test("renames the tab and nothing else, and the audit line says only that", async () => {
    const { run, tabRenames, paneRenames, audit } = rig();
    const res = await run("  agentbuffs ");
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(tabRenames).toEqual([["w1:t1", "agentbuffs"]]);
    expect(paneRenames).toEqual([]);
    expect(audit).toEqual([{ action: "tab.rename", session: "default", device: "pixel", detail: { tabId: "w1:t1", label: "agentbuffs" } }]);
  });

  test("after the rename the session is named by the new tab name, not by the agent's own title", async () => {
    const { run, poll, shownName } = rig();
    await poll();
    expect(shownName("Tabs naming adjustment")).toBe("Tabs naming adjustment");
    await run("agentbuffs");
    expect(shownName("Tabs naming adjustment")).toBe("agentbuffs");
    expect(shownName()).toBe("agentbuffs");
  });

  test("a tab renamed on the phone and then renamed again elsewhere shows the newest tab name", async () => {
    const { run, setTab, poll, shownName } = rig();
    await run("agentbuffs");
    setTab("release notes"); // the second rename: the desktop, not this route
    await poll();
    expect(shownName("Tabs naming adjustment")).toBe("release notes");
  });

  test("a name set on the pane itself still comes first", async () => {
    const { run, shownName } = rig({ paneLabel: "plumbing" });
    await run("agentbuffs");
    expect(shownName("Tabs naming adjustment")).toBe("plumbing");
  });
});

// A space is renamed through `POST /api/space/:id/rename` (M53 spec 05), on an adapter that has `renameSpace`.
describe("renameSpace", () => {
  const request = (body: string) => new Request("http://x/api/space/triage/rename", { method: "POST", body });
  const rig = (rename?: (spaceId: string, label: string) => Promise<MuxAck>) => {
    const calls: string[] = [];
    const audit: AuditEntry[] = [];
    const adapter: Pick<MuxAdapter, "renameSpace" | "refresh"> = {
      refresh: async () => {
        calls.push("refresh");
      },
    };
    if (rename !== undefined) adapter.renameSpace = rename;
    const engine = { pokeNow: () => void calls.push("poke") };
    const run = (body: string) => renameSpace(adapter, engine, "triage", request(body), { record: (entry: AuditEntry) => void audit.push(entry) }, "pixel", "default");
    return { calls, audit, run };
  };

  test("it passes the trimmed label to the adapter, looks again, and writes an audit line", async () => {
    const seen: string[] = [];
    const { run, calls, audit } = rig(async (id, label) => (seen.push(`${id}|${label}`), muxAck()));
    const res = await run(JSON.stringify({ label: "  Support  " }));
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);
    expect(seen).toEqual(["triage|Support"]);
    expect(calls).toEqual(["refresh", "poke"]);
    expect(audit).toEqual([{ action: "space.rename", session: "default", device: "pixel", detail: { spaceId: "triage", label: "Support" } }]);
  });

  test("a blank label, a label that is not a string and a body that is not JSON are 400, and the adapter is not asked", async () => {
    const seen: string[] = [];
    const { run } = rig(async (id, label) => (seen.push(`${id}|${label}`), muxAck()));
    for (const body of [JSON.stringify({ label: "   " }), JSON.stringify({ label: 4 }), JSON.stringify({}), "not json"]) {
      expect((await run(body)).status).toBe(400);
    }
    expect(seen).toEqual([]);
  });

  test("the program's refusal rides the space.rename_failed code with its words, and nothing is audited", async () => {
    const { run, audit } = rig(async () => muxRefused("The durable agent did not accept this name."));
    const res = await run(JSON.stringify({ label: "Taken" }));
    expect(await res.json()).toMatchObject({ ok: false, code: "space.rename_failed", detail: { reason: "The durable agent did not accept this name." } });
    expect(audit).toEqual([]);
  });

  test("an adapter with no renameSpace answers unsupported in the same shape", async () => {
    const { run } = rig();
    const res = await run(JSON.stringify({ label: "x" }));
    expect(await res.json()).toMatchObject({ ok: false, code: "space.rename_failed", detail: { reason: expect.stringContaining("does not take a new name for a space") } });
  });

  test("the route is a write behind the device gate, ahead of the pane routes, and crosses a crew link", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    expect(src).toContain("const SPACE_ACTION_ROUTE = /^\\/api\\/space\\/([^/]+)\\/rename$/;");
    const at = src.indexOf("const spaceMatch = pathname.match(SPACE_ACTION_ROUTE);");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 400)).toContain('caller.gate("write")');
    expect(at).toBeLessThan(src.indexOf("const paneMatch = pathname.match(PANE_ROUTE);"));
    expect(crewRouteFor("/api/space/triage/rename")).toBe("space/triage/rename");
  });
});

// A durable program's own history (M53 spec 11): the list, the items of one, and a reopen.
describe("durable history routes", () => {
  const get = (path: string) => new Request(`http://x${path}`);
  // A placeholder key, as bridge/redact.test.ts writes one: the mask must hide it, and it is no secret.
  const KEY = `sk-ant-api03-your-key-here-${"0".repeat(30)}`;
  const ROW = { id: "conv-1", title: `Ticket ${KEY}`, subtitle: "open", startedAt: "2026-10-13T09:00:00.000Z", state: "open" as const, items: 2, paneId: "conv-1" };

  test("history: conversations passes the page through, keeps next, and masks the program's titles", async () => {
    const pages: MuxHistoryPage[] = [];
    const adapter: Pick<MuxAdapter, "listConversations"> = {
      listConversations: async (page) => (pages.push(page), muxOk<MuxConversationPage>({ items: [ROW], next: "c1" })),
    };
    const url = new URL("http://x/api/durable/conversations?after=c0&limit=20");
    const res = await durableConversations(adapter, url, get(url.pathname + url.search), true);
    const body = await res.json();
    expect(pages).toEqual([{ after: "c0", limit: 20 }]);
    expect(body).toMatchObject({ available: true, next: "c1", items: [{ id: "conv-1", state: "open", paneId: "conv-1", items: 2 }] });
    expect(body.items[0].title).not.toContain(KEY);
    // A limit that is not a whole number is not passed on: the program's own default stands.
    await durableConversations(adapter, new URL("http://x/api/durable/conversations?limit=x"), get("/"), true);
    expect(pages.at(-1)).toEqual({});
  });

  test("history: conversations on an adapter without the read, or a refusal, is an ordinary answer", async () => {
    const none = await durableConversations({}, new URL("http://x/api/durable/conversations"), get("/"), true);
    expect(await none.json()).toEqual({ available: false, reason: "unsupported" });
    const down: Pick<MuxAdapter, "listConversations"> = { listConversations: async () => muxUnreachable("program starting") };
    const res = await durableConversations(down, new URL("http://x/api/durable/conversations"), get("/"), true);
    expect(await res.json()).toEqual({ available: false, reason: "unreachable", detail: "program starting" });
  });

  test("history: items become History entries through the durable journal, with more and next", async () => {
    // The wire's items carry more than the mux names (`text`), so they are built first and passed as they are.
    const items = [
      { id: "u1", kind: "user", text: "hello", ts: "2026-10-13T09:00:00.000Z" },
      { id: "r1", kind: "reply", text: "hi there", ts: "2026-10-13T09:00:01.000Z" },
    ];
    const adapter: Pick<MuxAdapter, "conversationItems"> = {
      conversationItems: async (id) =>
        id === "conv-1" ? muxOk<MuxConversationItems>({ items, next: "i2", more: true }) : muxGone("The durable agent does not know this conversation."),
    };
    const res = await durableConversationItems(adapter, "conv-1", new URL("http://x/api/durable/conversation/conv-1/items"), get("/"), true);
    const body = await res.json();
    expect(body).toMatchObject({ available: true, id: "conv-1", next: "i2", more: true });
    expect(body.entries.map((entry: { uuid: string; role: string }) => [entry.uuid, entry.role])).toEqual([
      ["u1", "user"],
      ["r1", "assistant"],
    ]);
    const gone = await durableConversationItems(adapter, "nobody", new URL("http://x/"), get("/"), true);
    expect(await gone.json()).toEqual({ available: false, reason: "gone", detail: "The durable agent does not know this conversation." });
    expect(await (await durableConversationItems({}, "conv-1", new URL("http://x/"), get("/"), true)).json()).toEqual({ available: false, reason: "unsupported" });
  });

  test("reopen: one call to the adapter, an audit line, a fresh look, and the pane in the answer", async () => {
    const calls: string[] = [];
    const audit: AuditEntry[] = [];
    const adapter: Pick<MuxAdapter, "reopenConversation" | "refresh"> = {
      reopenConversation: async (id) => (calls.push(`reopen ${id}`), muxOk<MuxReopened>({ paneId: id })),
      refresh: async () => void calls.push("refresh"),
    };
    const engine = { pokeNow: () => void calls.push("poke") };
    const run = () => reopenConversation(adapter, engine, "conv-1", new Request("http://x/", { method: "POST" }), { record: (entry: AuditEntry) => void audit.push(entry) }, "pixel", "default");
    expect(await (await run()).json()).toEqual({ ok: true, paneId: "conv-1" });
    expect(calls).toEqual(["reopen conv-1", "refresh", "poke"]);
    expect(audit).toEqual([{ action: "durable.reopen", session: "default", device: "pixel", detail: { id: "conv-1" } }]);
  });

  test("reopen: a refusal rides durable.reopen_failed with its words, nothing is audited, and no adapter is unsupported", async () => {
    const audit: AuditEntry[] = [];
    const record = { record: (entry: AuditEntry) => void audit.push(entry) };
    const engine = { pokeNow: () => {} };
    const refused: Pick<MuxAdapter, "reopenConversation" | "refresh"> = { reopenConversation: async () => muxRefused("The durable agent did not bring this conversation back."), refresh: async () => {} };
    const res = await reopenConversation(refused, engine, "conv-1", new Request("http://x/", { method: "POST" }), record, "pixel", "default");
    expect(await res.json()).toMatchObject({ ok: false, code: "durable.reopen_failed", detail: { reason: "The durable agent did not bring this conversation back." } });
    const bare: Pick<MuxAdapter, "reopenConversation" | "refresh"> = { refresh: async () => {} };
    const none = await reopenConversation(bare, engine, "conv-1", new Request("http://x/", { method: "POST" }), record, "pixel", "default");
    expect(await none.json()).toMatchObject({ ok: false, code: "durable.reopen_failed" });
    expect(audit).toEqual([]);
  });

  test("history: the list and the items are reads, a reopen is a write, all ahead of the pane routes, and all cross a crew link", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const list = src.indexOf("if (DURABLE_CONVERSATIONS_ROUTE.test(pathname)) {");
    const one = src.indexOf("const conversationMatch = pathname.match(DURABLE_CONVERSATION_ROUTE);");
    expect(list).toBeGreaterThan(0);
    expect(src.slice(list, list + 200)).toContain('caller.gate("read")');
    expect(src.slice(one, one + 300)).toContain('caller.gate(reopen ? "write" : "read")');
    expect(one).toBeLessThan(src.indexOf("const paneMatch = pathname.match(PANE_ROUTE);"));
    expect(crewRouteFor("/api/durable/conversations")).toBe("durable/conversations");
    expect(crewRouteFor("/api/durable/conversation/conv-1/items")).toBe("durable/conversation/conv-1/items");
    expect(crewRouteFor("/api/durable/conversation/conv-1/reopen")).toBe("durable/conversation/conv-1/reopen");
    expect(crewRouteFor("/api/durable/conversation/conv-1")).toBeNull();
  });
});

// The X-Collie-Build response header is what a no-service-worker client polls to notice a live
// rebuild (web/src/lib/server-build.ts). withBuildHeader is the pure attach helper; the handlers
// that call it (snapshot/pane) stay untested by convention (they need Bun.serve + the socket).
describe("GET /api/health", () => {
  test("the health answer reports the running build — the health version IS the gate", () => {
    // The detached updater (M15/04) compares this string against the version it just flipped to. A
    // service that came back on the OLD code answers fine, so "did it answer" is not the question.
    expect(healthBody("1.2.3+ab12cd3", "solo")).toEqual({
      ok: true,
      version: "1.2.3+ab12cd3",
      deposed: false,
      mode: "solo",
    });
    // `deposed` is always false here because a deposed collie never reaches this route — its one
    // page answers every path first. The field states the rule the prober applies.
    expect(healthBody("1.2.3", "lead").deposed).toBe(false);
  });

  test("carries the Surface counters' totals when it has them, and no key at all when it has none (M56 spec 09)", () => {
    expect(healthBody("1.2.3", "solo", { free: 120, unknown: 7, manual: 2 })).toEqual({
      ok: true,
      version: "1.2.3",
      deposed: false,
      mode: "solo",
      surface: { free: 120, unknown: 7, manual: 2 },
    });
    expect("surface" in healthBody("1.2.3", "solo", null)).toBe(false);
    expect("surface" in healthBody("1.2.3", "solo")).toBe(false);
  });
});

describe("withBuildHeader", () => {
  test("sets the build header to the given id and returns the same response", () => {
    const res = new Response("body");
    const out = withBuildHeader(res, "0.13.0+abc.123");
    expect(out).toBe(res);
    expect(out.headers.get(BUILD_HEADER)).toBe("0.13.0+abc.123");
    expect(BUILD_HEADER).toBe("x-collie-build");
  });

  test("overwrites any existing build header (last write wins)", () => {
    const res = new Response(null, { headers: { [BUILD_HEADER]: "old" } });
    withBuildHeader(res, "new");
    expect(res.headers.get(BUILD_HEADER)).toBe("new");
  });

  test("preserves a 304's empty body and status", async () => {
    const res = withBuildHeader(new Response(null, { status: 304 }), "id-1");
    expect(res.status).toBe(304);
    expect(res.headers.get(BUILD_HEADER)).toBe("id-1");
    expect(await res.text()).toBe("");
  });
});

// Cache-Control selection for served dist files. Hashed assets cache hard; every other (mutable)
// dist file — crucially sw.js, which shipped with NO Cache-Control before — must be no-cache so a
// browser or reverse proxy always revalidates it and can't wedge the update pipeline on a stale copy.
describe("cacheControlFor", () => {
  test("hashed assets under assets/ are immutable", () => {
    expect(cacheControlFor("assets/index-B7cWgJ3M.js")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlFor("assets/index-abc.css")).toBe("public, max-age=31536000, immutable");
  });

  test("the hashed theme marks under marks/ are immutable too", () => {
    expect(cacheControlFor("marks/kawaii-mark-DkeR4B3b.js")).toBe("public, max-age=31536000, immutable");
    expect(cacheControlFor("marks/pixel-mark-axLcestm.js")).toBe("public, max-age=31536000, immutable");
  });

  test("the math engines under math/ carry no hash, so they revalidate", () => {
    for (const rel of [
      "math/math-markup.js",
      "math/katex/katex.js",
      "math/katex/KaTeX_Main-Regular.woff2",
      "math/mathjax/greek.js",
    ]) {
      expect(cacheControlFor(rel)).toBe("no-cache");
    }
  });

  test("sw.js and every other mutable dist-root file are no-cache", () => {
    for (const rel of [
      "sw.js",
      "index.html",
      "manifest.webmanifest",
      "build-info.json",
      "favicon.svg",
      "favicon.ico",
      "apple-touch-icon.png",
    ]) {
      expect(cacheControlFor(rel)).toBe("no-cache");
    }
  });
});

// serveStatic, against a real dist tree on disk. The bundle is the biggest thing a phone downloads
// — 869 kB of JavaScript on a precache — and it used to go out raw, which took a phone 125 seconds
// on a slow link with the app reading as offline for the whole minute. These pin that a text file
// ships gzipped when the client offers it, that an image never does, and that the compressed bytes
// are computed once per file rather than on every request.
describe("serveStatic — a text file ships gzipped", () => {
  /** A dist tree with one hashed asset, one image and an index.html. */
  async function distTree(): Promise<{ dir: string; js: string }> {
    const dir = await mkdtemp(join(tmpdir(), "collie-static-gzip-"));
    await mkdir(join(dir, "assets"), { recursive: true });
    // Repetitive on purpose: real bundle text compresses about 3.5x, and the point of the case is
    // the headers, not the ratio.
    const js = `${"export const greeting = 'hello collie';\n".repeat(200)}`;
    await writeFile(join(dir, "assets", "index-B7cWgJ3M.js"), js);
    await writeFile(join(dir, "index.html"), `<!doctype html>${"<p>hello</p>".repeat(200)}`);
    await Bun.write(join(dir, "apple-touch-icon.png"), new Uint8Array(4096).fill(7));
    return { dir, js };
  }

  test("with accept-encoding: gzip the asset arrives compressed and decompresses to the file", async () => {
    resetStaticGzipCache();
    const { dir, js } = await distTree();
    const res = await serveStatic("/assets/index-B7cWgJ3M.js", "gzip, deflate, br", dir);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toBe("accept-encoding");
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const body = new Uint8Array(await res.arrayBuffer());
    // The length a client reads is the COMPRESSED one, and it is smaller than the file on disk.
    expect(res.headers.get("content-length")).toBe(String(body.byteLength));
    expect(body.byteLength).toBeLessThan(js.length / 2);
    expect(new TextDecoder().decode(Bun.gunzipSync(body))).toBe(js);

    await rm(dir, { recursive: true, force: true });
  });

  test("without the header the same asset arrives raw", async () => {
    resetStaticGzipCache();
    const { dir, js } = await distTree();
    const res = await serveStatic("/assets/index-B7cWgJ3M.js", null, dir);

    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("vary")).toBeNull();
    expect(await res.text()).toBe(js);

    await rm(dir, { recursive: true, force: true });
  });

  test("a png is never compressed, however the client asks", async () => {
    resetStaticGzipCache();
    const { dir } = await distTree();
    const res = await serveStatic("/apple-touch-icon.png", "gzip", dir);

    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(staticGzipStats().entries).toBe(0);

    await rm(dir, { recursive: true, force: true });
  });

  test("a second request for the same asset reuses the compressed bytes", async () => {
    resetStaticGzipCache();
    const { dir } = await distTree();
    await serveStatic("/assets/index-B7cWgJ3M.js", "gzip", dir);
    expect(staticGzipStats()).toMatchObject({ entries: 1, hits: 0, misses: 1 });

    await serveStatic("/assets/index-B7cWgJ3M.js", "gzip", dir);
    expect(staticGzipStats()).toMatchObject({ entries: 1, hits: 1, misses: 1 });

    await rm(dir, { recursive: true, force: true });
  });

  test("index.html compresses and still revalidates on every load", async () => {
    resetStaticGzipCache();
    const { dir } = await distTree();
    const res = await serveStatic("/", "gzip", dir);

    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");

    await rm(dir, { recursive: true, force: true });
  });

  // ADR 0052: one build serves any mount. The shell on disk is root-absolute; at the root it goes
  // out as built, under a mount it is resolved to the mount the bridge was started with, raw and
  // gzipped alike, and two mounts served from one tree in one process never read each other's body
  // out of the gzip cache.
  const SHELL =
    '<!doctype html><html><head><meta name="collie-base" content="/" />' +
    '<script src="/theme-init.js"></script><style>@font-face{src:url("/fonts/a.woff2")}' +
    ".dog{background:url(/dog-gallop.png)}</style>" +
    '<script type="module" src="/assets/app.js"></script></head><body></body></html>';

  test("index.html goes out as built at the root, and resolved to the mount under a path", async () => {
    resetStaticGzipCache();
    const { dir } = await distTree();
    await writeFile(join(dir, "index.html"), SHELL);

    expect(await (await serveStatic("/", null, dir)).text()).toBe(SHELL);

    const mounted = await (await serveStatic("/space/w1", null, dir, "/collie/")).text();
    expect(mounted).toContain('<meta name="collie-base" content="/collie/" />');
    expect(mounted).toContain('src="/collie/theme-init.js"');
    expect(mounted).toContain('src="/collie/assets/app.js"');
    expect(mounted).toContain('url("/collie/fonts/a.woff2")');
    expect(mounted).toContain("url(/collie/dog-gallop.png)");
    expect(mounted).not.toContain('="/theme');

    await rm(dir, { recursive: true, force: true });
  });

  test("a gzipped shell is the mounted one, and the cache keeps the two mounts apart", async () => {
    resetStaticGzipCache();
    const { dir } = await distTree();
    // Past the gzip floor, so the compressed path is the one taken.
    await writeFile(join(dir, "index.html"), SHELL + "<!-- " + "pad ".repeat(400) + " -->");

    const read = async (base: string) => {
      const res = await serveStatic("/", "gzip", dir, base);
      expect(res.headers.get("content-encoding")).toBe("gzip");
      return new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer())));
    };
    expect(await read("/collie/")).toContain('content="/collie/"');
    expect(await read("/")).toContain('content="/" ');
    expect(await read("/collie/")).toContain('src="/collie/assets/app.js"');
    expect(staticGzipStats().entries).toBe(2);

    await rm(dir, { recursive: true, force: true });
  });
});

// ADR 0096 Decision 8: the speech worker and the engine glue run under a policy of their own, and
// that policy is the only one that lets wasm compile. The document's never does.
describe("serveStatic — the speech worker's own policy", () => {
  async function sttTree(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "collie-static-stt-"));
    await mkdir(join(dir, "assets"), { recursive: true });
    await mkdir(join(dir, "stt", "needle-3-test"), { recursive: true });
    await writeFile(join(dir, "index.html"), "<!doctype html><p>shell</p>");
    await writeFile(join(dir, "assets", "index-abc.js"), "export {};");
    await writeFile(join(dir, "stt", "worker-abc123.js"), "self.onmessage = () => {};");
    await writeFile(join(dir, "stt", "needle-3-test", "needle.js"), "var createNeedle = 1;");
    await Bun.write(join(dir, "stt", "needle-3-test", "needle.wasm"), new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    return dir;
  }

  test("the policy is exactly the ADR's", () => {
    expect(STT_WORKER_CSP).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'");
  });

  test("every .js under stt/ carries it, at the root and under a mount", async () => {
    resetStaticGzipCache();
    const dir = await sttTree();
    for (const base of ["/", "/collie/"]) {
      for (const path of ["/stt/worker-abc123.js", "/stt/needle-3-test/needle.js"]) {
        const res = await serveStatic(path, null, dir, base);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-security-policy")).toBe(STT_WORKER_CSP);
        expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      }
    }
    await rm(dir, { recursive: true, force: true });
  });

  test("an app bundle and the shell do not, and the shell's policy never grants wasm", async () => {
    resetStaticGzipCache();
    const dir = await sttTree();
    const asset = await serveStatic("/assets/index-abc.js", null, dir);
    expect(asset.headers.get("content-security-policy")).toBeNull();
    for (const base of ["/", "/collie/"]) {
      const shell = await serveStatic("/", null, dir, base);
      const policy = shell.headers.get("content-security-policy") ?? "";
      expect(policy).toContain("script-src 'self'");
      expect(policy).not.toContain("wasm-unsafe-eval");
      expect(policy).not.toBe(STT_WORKER_CSP);
    }
    // The SPA fallback under stt/ is the shell, with the shell's policy: an extension-less path.
    const fallback = await serveStatic("/stt/nothing", null, dir);
    expect(fallback.headers.get("content-security-policy")).not.toContain("wasm-unsafe-eval");
    await rm(dir, { recursive: true, force: true });
  });

  test("the wasm is application/wasm with nosniff, revalidated, and gzipped when asked", async () => {
    resetStaticGzipCache();
    const dir = await sttTree();
    const raw = await serveStatic("/stt/needle-3-test/needle.wasm", null, dir);
    expect(raw.headers.get("content-type")).toBe("application/wasm");
    expect(raw.headers.get("x-content-type-options")).toBe("nosniff");
    expect(raw.headers.get("cache-control")).toBe("no-cache");
    expect(raw.headers.get("content-security-policy")).toBeNull();
    // Past the gzip floor, so the compressed path is the one taken.
    await Bun.write(join(dir, "stt", "needle-3-test", "needle.wasm"), new Uint8Array(4096));
    const gz = await serveStatic("/stt/needle-3-test/needle.wasm", "gzip", dir);
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    expect(Bun.gunzipSync(new Uint8Array(await gz.arrayBuffer())).byteLength).toBe(4096);
    await rm(dir, { recursive: true, force: true });
  });

  test("isSttWorkerScript reads the mount-stripped relative path", () => {
    expect(isSttWorkerScript("stt/worker-a.js")).toBe(true);
    expect(isSttWorkerScript("stt/needle-3-x/needle.js")).toBe(true);
    expect(isSttWorkerScript("stt/needle-3-x/needle.wasm")).toBe(false);
    expect(isSttWorkerScript("assets/stt/worker.js")).toBe(false);
    expect(isSttWorkerScript("sttx/worker.js")).toBe(false);
    expect(isSttWorkerScript("index.html")).toBe(false);
  });
});

describe("stripMount — a proxy that forwards the mount instead of stripping it", () => {
  test("takes the mount off a path that carries it, and only then", () => {
    expect(stripMount("/collie/api/health", "/collie/")).toBe("/api/health");
    expect(stripMount("/collie/", "/collie/")).toBe("/");
    expect(stripMount("/collie", "/collie/")).toBe("/");
    expect(stripMount("/collie/space/w1", "/collie/")).toBe("/space/w1");
  });

  test("leaves a path outside the mount alone, including a mere prefix match", () => {
    expect(stripMount("/api/health", "/collie/")).toBe("/api/health");
    expect(stripMount("/collieX/api", "/collie/")).toBe("/collieX/api");
    expect(stripMount("/collie/api", "/")).toBe("/collie/api");
  });
});

describe("mountIndexHtml — the app shell resolved to its mount", () => {
  const shell =
    '<meta name="collie-base" content="/" /><script src="/t.js"></script>' +
    '<link href="/f.woff2" /><style>url("/a.png") url(\'/b.png\') url(/c.png)</style>' +
    '<a href="https://example.com/x">out</a><a href="//cdn.example/y">pr</a>';

  test("puts the mount in front of every root-absolute reference and the meta tag, nothing else", () => {
    const out = mountIndexHtml(shell, "/collie/");
    expect(out).toBe(
      '<meta name="collie-base" content="/collie/" /><script src="/collie/t.js"></script>' +
        '<link href="/collie/f.woff2" /><style>url("/collie/a.png") url(\'/collie/b.png\') url(/collie/c.png)</style>' +
        '<a href="https://example.com/x">out</a><a href="//cdn.example/y">pr</a>',
    );
  });

  test("at the root it is the identity", () => {
    expect(mountIndexHtml(shell, "/")).toBe(shell);
  });
});

// The other end of web/src/lib/sw-routes.ts. The service worker hands `/auth/` to the network; if
// the bridge doesn't recognise the same set, the SPA fallback answers with the app shell and the
// operator gets the very UI they were trying to escape. These two must agree exactly.
describe("isReservedAuthPath — the namespace a fronting proxy owns", () => {
  test("claims /auth with or without a trailing slash, and everything beneath it", () => {
    expect(isReservedAuthPath("/auth")).toBe(true);
    expect(isReservedAuthPath("/auth/")).toBe(true);
    expect(isReservedAuthPath("/auth/sign-in")).toBe(true);
    expect(isReservedAuthPath("/auth/oidc/callback")).toBe(true);
  });

  test("leaves Collie's own routes alone, including a mere prefix match", () => {
    for (const path of ["/", "/settings", "/pane/w1:p1", "/authors", "/api/snapshot"]) {
      expect(isReservedAuthPath(path)).toBe(false);
    }
  });
});

describe("reservedAuthPlaceholder — what /auth/ says when no proxy answers", () => {
  test("stays a 404 and keeps the strict CSP", async () => {
    const res = reservedAuthPlaceholder();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-security-policy")).toContain("default-src");
    const body = await res.text();
    expect(body).not.toMatch(/<script|<style|style=/i);
  });

  test("tells an unpaired device to pair, and links Settings next to the way back", async () => {
    const body = await reservedAuthPlaceholder().text();
    expect(body).toContain("<code>collie pair</code>");
    expect(body).toContain("enter the code in Settings");
    expect(body).toContain('<a href="/settings/devices">Open Settings</a>');
    expect(body).toContain('<a href="/">Back to Collie</a>');
    // The operator paragraph is still there, after the pairing one.
    expect(body.indexOf("collie pair")).toBeLessThan(body.indexOf("If you are the operator"));
  });

  test("under a mount both links carry it (ADR 0052)", async () => {
    const body = await reservedAuthPlaceholder("/collie/").text();
    expect(body).toContain('<a href="/collie/">Back to Collie</a>');
    expect(body).toContain('<a href="/collie/settings/devices">Open Settings</a>');
  });

  test("the mount is escaped, since the page is open to anyone", async () => {
    const body = await reservedAuthPlaceholder('/a"><b>/').text();
    expect(body).not.toContain('"><b>');
    expect(body).toContain('<a href="/a&#34;&#62;&#60;b&#62;/">Back to Collie</a>');
  });
});

describe("reservedAuthReturn — /auth/ under COLLIE_AUTH_RETURN=1", () => {
  test("a 303 to the root with no body, never cached", async () => {
    const res = reservedAuthReturn();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
  });

  test("under a mount it goes to the mount (ADR 0052)", () => {
    expect(reservedAuthReturn("/collie/").headers.get("location")).toBe("/collie/");
  });

  test("the placeholder names the setting to the operator", async () => {
    const body = await reservedAuthPlaceholder().text();
    expect(body).toContain("<code>COLLIE_AUTH_RETURN=1</code>");
    expect(body.indexOf("If you are the operator")).toBeLessThan(body.indexOf("COLLIE_AUTH_RETURN"));
  });
});

// marksPaneSeen guards the one place a READ mutates server state. checkAccess lets a read through
// without an Origin (browsers omit it on same-origin GETs), so without this a cross-site <img> at a
// guessed pane id could silently clear the "Ready · unseen" section.
describe("marksPaneSeen — CSRF guard on marking a pane seen", () => {
  const withHeader = (h: Record<string, string> = {}) => new Request("http://x/api/pane/w1:p1", { headers: h });

  test("a read carrying the client header counts — only our own page can set it", () => {
    expect(marksPaneSeen(withHeader({ [SEEN_HEADER]: "1" }), undefined)).toBe(true);
  });

  test("a bare cross-site GET does NOT count", () => {
    // What an <img src="…/api/pane/w1:p1"> produces: no Origin, no custom header.
    expect(marksPaneSeen(withHeader(), undefined)).toBe(false);
  });

  test("history is a read — it needs the header too", () => {
    expect(marksPaneSeen(withHeader(), "history")).toBe(false);
    expect(marksPaneSeen(withHeader({ [SEEN_HEADER]: "1" }), "history")).toBe(true);
  });

  test("changes is a read too — a git view of the folder does not mark the pane seen on its own", () => {
    expect(marksPaneSeen(withHeader(), "changes")).toBe(false);
  });

  test("write actions count without it — they already cleared the Origin-requiring write gate", () => {
    for (const action of ["reply", "keys", "upload", "close", "rename"]) {
      expect(marksPaneSeen(withHeader(), action)).toBe(true);
    }
  });

  test("any header value counts — presence is the proof, not the contents", () => {
    expect(marksPaneSeen(withHeader({ [SEEN_HEADER]: "" }), undefined)).toBe(true);
    expect(marksPaneSeen(withHeader({ [SEEN_HEADER]: "anything" }), undefined)).toBe(true);
  });
});

// GET /api/config is where a client learns the crew mode without probing behaviour (M4/01). The
// handler lives inside Bun.serve, which bun test cannot stand up (CLAUDE.md), so the body it emits
// is asserted through the pure builder the handler calls.
describe("bridgeConfigBody — /api/config reports the crew mode", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123" } as const;

  test("a solo instance emits today's exact body — no `mode` key at all", () => {
    const body = bridgeConfigBody({ ...base, mode: "solo" });
    expect(body).toEqual({ push: true, vapidPublicKey: "BKey", build: "abc123" });
    expect(Object.keys(body)).toEqual(["push", "vapidPublicKey", "build"]);
    expect("mode" in body).toBe(false);
    // Byte level, because the point is the serialized response, not the object.
    expect(JSON.stringify(body)).toBe('{"push":true,"vapidPublicKey":"BKey","build":"abc123"}');
  });

  test("a lead and a peer say so", () => {
    expect(bridgeConfigBody({ ...base, mode: "lead" }).mode).toBe("lead");
    expect(bridgeConfigBody({ ...base, mode: "peer" }).mode).toBe("peer");
  });

  test("the mode is appended, never reordering the fields a solo client already parses", () => {
    expect(Object.keys(bridgeConfigBody({ ...base, mode: "peer" }))).toEqual([
      "push",
      "vapidPublicKey",
      "build",
      "mode",
    ]);
  });

  test("push disabled still round-trips its key untouched", () => {
    const body = bridgeConfigBody({ push: false, vapidPublicKey: "", build: "unknown", mode: "solo" });
    expect(body).toEqual({ push: false, vapidPublicKey: "", build: "unknown" });
  });
});

describe("bridgeConfigBody: the operator's keyboard shortcuts", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123" } as const;

  test("an instance with no shortcuts.toml sends the same body as before", () => {
    const plain = JSON.stringify(bridgeConfigBody({ ...base, mode: "solo" }));
    expect(JSON.stringify(bridgeConfigBody({ ...base, mode: "solo", operatorShortcuts: null }))).toBe(plain);
    expect(JSON.stringify(bridgeConfigBody({ ...base, mode: "solo", operatorShortcuts: undefined }))).toBe(plain);
    expect("operatorShortcuts" in bridgeConfigBody({ ...base, mode: "solo", operatorShortcuts: null })).toBe(false);
  });

  test("a [keys] table rides the wire as it was read, after the Keys-tray rows", () => {
    const bindings = { prefix: ["ctrl+a"], zoom: [] };
    const body = bridgeConfigBody({
      ...base,
      mode: "solo",
      operatorKeys: [{ label: "A", keys: ["ctrl+a"], danger: false }],
      operatorShortcuts: bindings,
    });
    expect(body.operatorShortcuts).toEqual(bindings);
    expect(Object.keys(body).indexOf("operatorShortcuts")).toBe(Object.keys(body).indexOf("operatorKeys") + 1);
  });
});

// M102 spec 14 decision 4: the API number, appended last, so the phone can tell its bundle from the bridge.
describe("bridgeConfigBody — the API number", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;

  test("rides last when passed, the handler's own number, and is absent otherwise", () => {
    const body = bridgeConfigBody({ ...base, redact: false, apiVersion: API_VERSION });
    expect(body.apiVersion).toBe(API_VERSION);
    expect(Object.keys(body).at(-1)).toBe("apiVersion");
    expect("apiVersion" in bridgeConfigBody(base)).toBe(false);
    expect(readFileSync(join(import.meta.dir, "server.ts"), "utf8")).toContain("apiVersion: API_VERSION,");
  });
});

// The masking switch is published read-only so Settings can show it; the phone never sets it. The
// handler passes `cfg.redact` for the lead's own answer and nothing for a member-scoped one.
describe("bridgeConfigBody — the masking switch is reported, and omitted when unknown", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;

  test("true and false both round-trip", () => {
    expect(bridgeConfigBody({ ...base, redact: true }).redact).toBe(true);
    expect(bridgeConfigBody({ ...base, redact: false }).redact).toBe(false);
  });

  test("absent means no key at all, so a scoped answer and an older bridge read the same", () => {
    expect("redact" in bridgeConfigBody({ ...base })).toBe(false);
    expect("redact" in bridgeConfigBody({ ...base, redact: undefined })).toBe(false);
  });

  test("it is appended after the keys a client already parses", () => {
    expect(Object.keys(bridgeConfigBody({ ...base, redact: true }))).toEqual([
      "push",
      "vapidPublicKey",
      "build",
      "redact",
    ]);
  });
});

// M55: `/api/config?session=<name>` answers that session's capabilities. No `session` is the primary's
// body, byte for byte as before; an unknown name is the route's 404.
describe("/api/config?session= answers that session's capabilities (M55)", () => {
  const herdr = { mux: "herdr", capabilities: declareCapabilities({ supports: ["typeText", "sendKeys"], topologyLatency: { kind: "push" } }), logo: "<svg/>" };
  const program = { mux: "durable", capabilities: declareCapabilities({ supports: ["steerTurn"], topologyLatency: { kind: "bounded", ms: 10_000 } }), logo: "<svg/>" };

  test("no session, or the primary named: the route builds the body it always built", () => {
    expect(sessionConfigMux({ name: "default", isPrimary: true, herdr }, undefined)).toBeUndefined();
    expect(sessionConfigMux({ name: "default", isPrimary: true, herdr }, "default")).toBeUndefined();
  });

  test("a program session answers its own declaration, with its mark under its own name", () => {
    const wire = sessionConfigMux({ name: "desk", isPrimary: false, herdr: program }, "desk");
    expect(wire).toEqual({ ...muxConfigBody(program), logoUrl: `${MUX_LOGO_PATH}?session=desk` });
    if (wire === undefined || wire === "unknown") throw new Error("expected a block");
    expect(wire.capabilities.steerTurn).toBe(true);
    expect(wire.capabilities.typeText).toBe(false);
    expect(wire.name).toBe("durable");
  });

  test("an unknown named session is the route's 404; no session and no runtime is the primary's absence", () => {
    expect(sessionConfigMux(undefined, "nope")).toBe("unknown");
    expect(sessionConfigMux(undefined, undefined)).toBeUndefined();
  });

  test("a session with no mark publishes no logoUrl, and a name is encoded into the query", () => {
    expect("logoUrl" in sessionMuxWire({ name: "desk", herdr: { ...program, logo: undefined } })).toBe(false);
    expect(sessionMuxWire({ name: "a-b", herdr: program }).logoUrl).toBe(`${MUX_LOGO_PATH}?session=a-b`);
  });

  test("the route asks the helper, and the logo route reads the same `?session=`", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    expect(src).toContain("const localMux = host.kind === \"local\" ? sessionConfigMux(activeMux, sessionName) : null;");
    expect(src).toContain('const logo = registry.get(url.searchParams.get("session") ?? undefined)?.herdr.logo;');
  });
});

// ADR 0096: the Whistle block rides `/api/config` right after `stt`, and is absent on a peer's own
// answer. The routes are lead-local and gated like `/api/stt`; the handler lives inside Bun.serve, so
// the gate levels and the crew wiring are asserted on the source and through the pure pieces.
describe("the Whistle routes and the /api/config block", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
  const whistle = { state: "absent", bytes: 16919407, hostEngine: false, hostTaken: false } as const;
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const block = (start: string): string => {
    const at = src.indexOf(start);
    expect(at).toBeGreaterThan(0);
    return src.slice(at, src.indexOf("\n      }\n", at));
  };

  test("the block is carried right after stt, and absent means no key", () => {
    const stt = { provider: "whistle", available: true, input: "wav-16k", maxDurationMs: 240000 } as const;
    expect(Object.keys(bridgeConfigBody({ ...base, stt, whistle, redact: true }))).toEqual([
      "push",
      "vapidPublicKey",
      "build",
      "stt",
      "whistle",
      "redact",
    ]);
    expect(bridgeConfigBody({ ...base, whistle }).whistle).toEqual(whistle);
    expect("whistle" in bridgeConfigBody({ ...base })).toBe(false);
  });

  test("the config handler leaves it out on a peer's own answer, and carries the lead's under ?host=", () => {
    const handler = block('if (pathname === "/api/config") {');
    expect(handler).toContain('const whistleWire = crew.mode === "peer" ? undefined : await whistleStatus(whistleDeps);');
    expect(handler).toContain("whistle: whistleWire,");
  });

  test("reads need the pairing token, writes take the /api/stt write gate", () => {
    const status = block('if (pathname === "/api/stt/whistle") {');
    expect(status).toContain('const denied = guard(req, cfg, "read", pairingGate);');
    expect(status).toContain('const denied = guard(req, cfg, "write", pairingGate);');
    // The read answers before the write gate is reached, and nothing but GET is let through it.
    expect(status.indexOf('if (req.method === "GET")')).toBeLessThan(status.indexOf('"write"'));
    const host = block('if (pathname === "/api/stt/host") {');
    expect(host).toContain('const denied = guard(req, cfg, "read", pairingGate);');
    expect(host).toContain('const denied = guard(req, cfg, "write", pairingGate);');
    expect(host.indexOf('if (req.method === "GET")')).toBeLessThan(host.indexOf('"write"'));
    expect(host).toContain('if (req.method !== "PUT") return text("method not allowed", 405);');
    expect(block("const sttModelMatch = pathname.match(STT_MODEL_ROUTE);")).toContain('guard(req, cfg, "read", pairingGate)');
    expect(block('if (pathname === "/api/stt" && req.method === "POST")')).toContain('guard(req, cfg, "write", pairingGate)');
  });

  test("a change to the host's option is credited to the paired label, never to whois", () => {
    expect(block('if (pathname === "/api/stt/host") {')).toContain("sttHostPut(sttHostDeps, body, pairedLabel(req, pairingGate))");
    expect(block('if (pathname === "/api/stt/whistle") {')).toContain("whistleRemove(whistleDeps, pairedLabel(req, pairingGate))");
  });

  test("a model copy is handed the request's signal, so a client that leaves frees its place", () => {
    expect(block("const sttModelMatch = pathname.match(STT_MODEL_ROUTE);")).toContain("modelResponse(whistleDeps, sttModelMatch[1]!, req.signal)");
  });

  test("every write and every model copy is audited; the status poll is not", () => {
    for (const action of ["stt.whistle.download", "stt.whistle.remove", "stt.host", "stt.model.read"]) {
      expect(src).toContain(action);
    }
  });

  test("none of them is forwarded to a crew member, and none reads ?host=", () => {
    for (const path of ["/api/stt/whistle", "/api/stt/host", `/api/stt/model/${"a".repeat(64)}`, "/api/stt"]) {
      expect(crewRouteFor(path)).toBeNull();
    }
    for (const start of ['if (pathname === "/api/stt/whistle") {', 'if (pathname === "/api/stt/host") {', "const sttModelMatch = pathname.match(STT_MODEL_ROUTE);"]) {
      const handler = block(start);
      expect(handler).not.toContain("target(");
      expect(handler).not.toMatch(/\bhost\b(?!["/ ])|crewLead|searchParams/);
    }
  });
});

// The mux block (M10/06) — how the phone learns what the multiplexer underneath can do, without
// ever learning to branch on which one it is. Same reason as above: the handler is inside Bun.serve,
// so the shape is asserted through the pure builder it calls.
describe("chatBodyForMux — Send now is offered only where the multiplexer can press it", () => {
  const body = {
    page: "live" as const,
    gen: 1,
    session: "s1",
    rev: 3,
    head: 3,
    oldest: 1,
    hasOlder: false,
    upserts: [],
    queued: ["sign off"],
    sendQueuedNow: ["ctrl+Enter"],
  };
  const mux = (unsupportedKeys: string[]) =>
    declareCapabilities({ supports: ["sendKeys"], unsupportedKeys, topologyLatency: { kind: "push" } });

  test("a multiplexer that delivers the chord keeps the field", () => {
    expect(chatBodyForMux(body, mux([]))).toBe(body);
  });

  test("one that would deliver it as a plain Enter loses the field, and nothing else", () => {
    // tmux 3.6b and zellij 0.44.2 deliver ctrl+Enter as `^M`; Enter would SUBMIT the draft.
    const out = chatBodyForMux(body, mux(["ctrl+Enter"]));
    expect("sendQueuedNow" in out).toBe(false);
    const { sendQueuedNow: _dropped, ...rest } = body;
    expect(out).toEqual(rest);
  });

  test("a body without the field passes through untouched", () => {
    const { sendQueuedNow: _none, ...plain } = body;
    expect(chatBodyForMux(plain, mux(["ctrl+Enter"]))).toBe(plain);
  });
});

describe("muxConfigBody — the capability declaration, as the phone reads it", () => {
  const everything = declareCapabilities({
    supports: [...MUX_CAPABILITIES],
    unsupportedKeys: ["PageUp", "End"],
    notes: { gridScrollback: "developer prose about a capability this adapter HAS" },
    topologyLatency: { kind: "push" },
  });
  const partial = declareCapabilities({
    supports: ["paneGrid", "typeText", "sendKeys"],
    notes: {
      agentSessionRef: "a multiplexer keeps no agent session log for Collie to read.",
      createSpace: "one collie drives one session here, so a new one would not appear at all.",
    },
    topologyLatency: { kind: "bounded", ms: 12_000 },
  });

  test("capabilities are TOTAL — every name answered, so nothing reads as absent by omission", () => {
    const wire = muxConfigBody({ mux: "reference", capabilities: everything });
    expect(Object.keys(wire.capabilities).toSorted()).toEqual([...MUX_CAPABILITIES].toSorted());
    for (const cap of MUX_CAPABILITIES) expect(wire.capabilities[cap]).toBe(true);
  });

  test("an adapter missing capabilities says false, never omits the key", () => {
    const wire = muxConfigBody({ mux: "partial", capabilities: partial });
    expect(wire.capabilities.agentSessionRef).toBe(false);
    expect(wire.capabilities.createSpace).toBe(false);
    expect(wire.capabilities.paneGrid).toBe(true);
    expect("agentSessionRef" in wire.capabilities).toBe(true);
  });

  test("notes ride only for the capabilities the adapter LACKS", () => {
    expect(muxConfigBody({ mux: "reference", capabilities: everything }).notes).toEqual({});
    const notes = muxConfigBody({ mux: "partial", capabilities: partial }).notes;
    expect(Object.keys(notes).toSorted()).toEqual(["agentSessionRef", "createSpace"]);
  });

  test("how many spaces the multiplexer can hold rides too, and defaults to `many`", () => {
    // `partial` declares nothing about spaces, and the wire says `many` — the fail-open direction,
    // where at worst a space strip shows one chip instead of hiding navigation that exists.
    expect(muxConfigBody({ mux: "partial", capabilities: partial }).spaces).toBe("many");
    const single = declareCapabilities({
      supports: ["paneGrid"],
      spaces: "one",
      topologyLatency: { kind: "push" },
    });
    expect(muxConfigBody({ mux: "single", capabilities: single }).spaces).toBe("one");
  });

  test("the name and the refused keys ride verbatim", () => {
    const wire = muxConfigBody({ mux: "reference", capabilities: everything });
    expect(wire.name).toBe("reference");
    expect(wire.unsupportedKeys).toEqual(["PageUp", "End"]);
  });

  test("the wire is a copy — mutating it cannot reach the adapter's declaration", () => {
    const wire = muxConfigBody({ mux: "reference", capabilities: everything });
    wire.capabilities.paneGrid = false;
    wire.unsupportedKeys.push("Home");
    expect(everything.supports.paneGrid).toBe(true);
    expect(everything.unsupportedKeys).toEqual(["PageUp", "End"]);
  });

  test("the real Herdr adapter, as the bridge wraps it, publishes every capability — nothing changes for its operators", () => {
    const adapter = herdrMuxFactory.create({ endpoint: "/tmp/none.sock", timeoutMs: 100, options: {} });
    const wire = muxConfigBody(withWorktreeCapability(adapter, { git: "/usr/bin/git" }));
    // The controls of a durable program (M51 spec 08, M53 spec 05) are the program's to declare, never Herdr's.
    const program = new Set(["sendTurn", "steerTurn", "abortTurn", "starters", "renameSpace", "programActions", "programHistory", "reopenConversation"]);
    // Since M81 the bridge makes a worktree with git and Herdr opens it as a space: `createWorktree` is
    // lifted from `createSpace` by the wrapper above.
    for (const cap of MUX_CAPABILITIES) expect({ cap, on: wire.capabilities[cap] }).toEqual({ cap, on: !program.has(cap) });
    expect(wire.notes).toEqual({});
    // The adapter itself declares no worktree verb any more.
    expect(muxConfigBody(adapter).capabilities.createWorktree).toBe(false);
  });

  // The mark's URL is published like everything else here: as data the phone prints. An adapter
  // WITHOUT one must publish no key, because the key's absence is the whole instruction to render
  // the header's text alone — a `logoUrl` on an adapter with no logo is a 404 in every header.
  test("an adapter with a logo publishes its URL; one without publishes no key", () => {
    const withLogo = muxConfigBody({ mux: "reference", capabilities: everything, logo: "<svg/>" });
    expect(withLogo.logoUrl).toBe(MUX_LOGO_PATH);
    expect("logoUrl" in muxConfigBody({ mux: "reference", capabilities: everything })).toBe(false);
  });

  test("the real Herdr adapter ships a mark, so its header renders one", () => {
    const wire = muxConfigBody(herdrMuxFactory.create({ endpoint: "/tmp/none.sock", timeoutMs: 100, options: {} }));
    expect(wire.logoUrl).toBe(MUX_LOGO_PATH);
  });

  // …AND THROUGH THE WRAPPERS, which is where the first version of this shipped broken. `bridge/`
  // never hands `muxConfigBody` a raw adapter: index.ts wraps every one in the hint tier and a blind
  // one in the beacon decorator first, and both rebuild the adapter as a literal. Asserting the raw
  // adapter's mark proves nothing about the object the route actually holds — that is precisely the
  // gap that let three live instances publish no `logoUrl` while the suite stayed green.
  test("the mark survives the hint tier — the wrapper EVERY adapter gets", () => {
    const raw = herdrMuxFactory.create({ endpoint: "/tmp/none.sock", timeoutMs: 100, options: {} });
    const wrapped = withAgentHints(raw, { hooksInstalled: () => false });
    expect(muxConfigBody(wrapped).logoUrl).toBe(MUX_LOGO_PATH);
  });

  test("the mark survives BOTH wrappers on a blind adapter, stacked as index.ts stacks them", () => {
    const target = { endpoint: "collie-test", timeoutMs: 100, options: {} } as const;
    const raw = tmuxMuxFactory.create(target);
    const matcher = tmuxMuxFactory.beaconMatcher?.(target);
    if (matcher === undefined) throw new Error("the tmux factory must contribute a beacon matcher");
    const seeing = withAgentBeacons(raw, fakeBeaconReader([]), { matcher, hooksInstalled: () => false });
    const wrapped = withAgentHints(seeing, { hooksInstalled: () => false });
    expect(muxConfigBody(wrapped).logoUrl).toBe(MUX_LOGO_PATH);
  });
});

// GET /api/mux/logo.svg. The bytes are an ADAPTER's, so the headers are the containment: sandboxed
// (no script can run even if a future adapter's file carried some), nosniff (a browser may not
// re-decide what they are), and validated by ETag rather than pinned by a max-age, so a release that
// changes the mark is picked up on the next load.
describe("muxLogoResponse — serving an adapter's mark", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>`;

  test("answers the SVG with the image type and both hardening headers", async () => {
    const res = muxLogoResponse(svg, null);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe(svg);
  });

  test("carries a strong ETag and revalidates rather than pinning a max-age", () => {
    const res = muxLogoResponse(svg, null);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("etag")).toBe(computeEtag(svg));
  });

  test("a client holding the current bytes gets a bodiless 304 — still hardened", async () => {
    const res = muxLogoResponse(svg, computeEtag(svg));
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("etag")).toBe(computeEtag(svg));
  });

  test("a stale validator re-sends the body", () => {
    expect(muxLogoResponse(svg, `"stale"`).status).toBe(200);
  });
});

describe("bridgeConfigBody — the mux block is appended, never reordering what came before", () => {
  const base = { push: true, vapidPublicKey: "BKey", build: "abc123", mode: "solo" } as const;
  const mux = { mux: "reference", capabilities: declareCapabilities({ supports: ["paneGrid"], topologyLatency: { kind: "push" } }) };

  test("no adapter in hand: no key at all, which a client reads as an older bridge", () => {
    expect("mux" in bridgeConfigBody({ ...base })).toBe(false);
  });

  test("with one, it lands last", () => {
    expect(Object.keys(bridgeConfigBody({ ...base, mux }))).toEqual([
      "push",
      "vapidPublicKey",
      "build",
      "mux",
    ]);
    expect(Object.keys(bridgeConfigBody({ ...base, mode: "peer", mux }))).toEqual([
      "push",
      "vapidPublicKey",
      "build",
      "mode",
      "mux",
    ]);
  });

  test("it carries the declaration, not the adapter", () => {
    const body = bridgeConfigBody({ ...base, mux });
    expect(body.mux?.name).toBe("reference");
    expect(body.mux?.capabilities.paneGrid).toBe(true);
    expect(body.mux?.capabilities.createSpace).toBe(false);
  });

  // ── M22/03: `?host=<member>` answers that member's block, in the same position ──────────────
  //
  // The lead holds one block per member, learned from that member's `hello` (bridge/crew/lead.ts).
  // The route hands it here, and this is the whole difference between the two answers: the block's
  // contents change and nothing else does.

  test("a member's own block replaces the lead's, in the same position and with no other key moved", () => {
    const member: MuxConfig = {
      name: "member-reference",
      // The point of the feature: a capability this lead's own adapter does not have.
      capabilities: muxCaps({ createWorktree: true }),
      unsupportedKeys: [],
      notes: {},
    };
    const answered = bridgeConfigBody({ ...base, mux, muxWire: member });
    expect(Object.keys(answered)).toEqual(["push", "vapidPublicKey", "build", "mux"]);
    expect(answered.mux).toEqual(member);
    // And the lead's own answer, from the same call with no member named, is untouched.
    expect(bridgeConfigBody({ ...base, mux }).mux?.name).toBe("reference");
    expect(bridgeConfigBody({ ...base, mux }).mux?.capabilities.createWorktree).toBe(false);
  });

  test("no member named: the body is what it always was, byte for byte", () => {
    // §11's zero-tax contract. A solo install cannot even emit `host=`, so this is the only body
    // it can ever get, and `muxWire` must not be able to change it by being absent.
    expect(bridgeConfigBody({ ...base, mux, muxWire: undefined })).toEqual(bridgeConfigBody({ ...base, mux }));
  });
});

// ── The merged snapshot route (M4/04) ────────────────────────────────────────
// `/api/snapshot` is `crewLead ? crewLead.merge(body) : body`, inside Bun.serve — which bun test
// cannot stand up (CLAUDE.md). So the two halves are asserted where they actually live: the
// composition through the real CrewLead, and the routing invariants by reading the source that
// registers them. CREW_PROTOCOL.md §9.2, §10.2.

const snapshotSource = (): SnapshotResponse => ({
  bridge: "connected",
  agents: [
    {
      paneId: "w1:p1",
      workspaceId: "w1",
      workspaceLabel: "collie",
      workspaceNumber: 1,
      tabId: "w1:t1",
      agent: "claude",
      status: "blocked",
      cwd: "/home/you",
      focused: false,
      kind: "agent",
    },
  ],
  shellPanes: [],
  workspaces: [],
  tabs: [],
  sessions: [{ name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 1 }],
  ts: 1_754_000_000_000,
});

function leadOverDeadPeer(): CrewLead {
  const registry = new CrewRegistry({
    sessions: { get: () => undefined },
    self: "desk",
    members: () => [
      {
        memberId: "laptop",
        fingerprint: "a".repeat(64),
        certPem: "-----BEGIN CERTIFICATE-----\nunused-in-this-test\n-----END CERTIFICATE-----\n",
        address: "laptop.example:8787",
        role: "peer",
        status: "enrolled",
        enrolledAt: 0,
        secretGeneration: 1,
        signedAt: 0,
      },
    ],
  });
  return new CrewLead({
    log: () => {},
    registry,
    // Every dial fails, exactly as `PeerClient` reports a peer that is off: a value, not a throw.
    snapshot: async () => ({ ok: false, state: "unreachable", reason: "connection refused", receivedAt: 1 }),
    proxy: neverProxy,
    self: { id: "desk", name: "the herd" },
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
  });
}

describe("the merged snapshot — an unreachable peer degrades its entry, never the response", () => {
  test("a dead peer yields a body (which the route 200s), not a throw and not a 5xx", async () => {
    const lead = leadOverDeadPeer();
    await lead.sweep();
    // The route has no try/catch around this call and needs none — that is the contract.
    const merged = lead.merge(snapshotSource(), NARROW_PLAN);
    expect(merged.bridge).toBe("connected");
    expect(merged.servers).toEqual([
      { id: "desk", name: "the herd", isLead: true, reachable: true, protocol: "ok", lastSeenAt: expect.any(Number) },
      // One refused connection is well inside the retry budget, so the lead says it is reconnecting
      // rather than asking the operator for anything (§10.2's presentation split, M22/05).
      {
        id: "laptop",
        name: "laptop",
        isLead: false,
        reachable: false,
        protocol: "unknown",
        lastSeenAt: 0,
        linkState: "reconnecting",
      },
    ]);
    // The lead's own herd is untouched by its peer being down.
    expect(merged.agents.map((p) => p.paneId)).toEqual(["w1:p1"]);
    expect(JSON.parse(JSON.stringify(merged))).toBeTruthy();
  });

  test("with no lead runtime the body is passed through by identity — solo's zero tax at the seam", () => {
    const body = snapshotSource();
    // Character-for-character the route's own expression, with the route's own optional dep.
    const route = (crewLead: CrewLead | undefined, b: SnapshotResponse) =>
      crewLead ? crewLead.merge(b, NARROW_PLAN) : b;
    const out = route(undefined, body);
    expect(out).toBe(body);
    expect(JSON.stringify(out)).not.toMatch(/"servers"|"host"/);
  });
});

// ── M22/06: `?all=1` composes with `?host=` ──────────────────────────────────
// The route is `crewLead ? crewLead.merge(body, plan) : body` inside `Bun.serve`, so the two halves
// are asserted where they live: the PLAN is built here by the route's own expression, character for
// character, and the source assertions below pin that the route builds it the same way.

describe("the widened snapshot composes with the host scope (M22/06)", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  /** The route's own two lines, over a browser URL. Nothing here is a literal view. */
  const planFor = (query: string) => {
    const url = new URL(`http://collie.invalid/api/snapshot${query}`);
    const host = selectHostFrom(url);
    return snapshotPlan(host.kind === "member" ? host.id : null, selectView(url));
  };

  /** A member running two sessions, answering the sweep's widened ask: every pane is tagged. */
  const widenedPeerBody = {
    sessions: [
      { name: "default", isPrimary: true, reachable: true, agents: 1, working: 0, blocked: 0 },
      { name: "work", isPrimary: false, reachable: true, agents: 1, working: 0, blocked: 0 },
    ],
    agents: [
      { ...snapshotSource().agents[0]!, paneId: "l1:p1", session: "default" },
      { ...snapshotSource().agents[0]!, paneId: "l1:p2", session: "work" },
    ],
    shellPanes: [],
  };

  async function leadOverTwoSessionPeer(): Promise<CrewLead> {
    const registry = new CrewRegistry({
      sessions: { get: () => undefined },
      self: "desk",
      members: () => [
        {
          memberId: "laptop",
          fingerprint: "a".repeat(64),
          certPem: "-----BEGIN CERTIFICATE-----\nunused-in-this-test\n-----END CERTIFICATE-----\n",
          address: "laptop.example:8787",
          role: "peer",
          status: "enrolled",
          enrolledAt: 0,
          secretGeneration: 1,
          signedAt: 0,
        },
      ],
    });
    const lead = new CrewLead({
      log: () => {},
      registry,
      snapshot: async () => ({ ok: true, value: widenedPeerBody, status: 200, member: null, receivedAt: 1, date: null }),
      proxy: neverProxy,
      self: { id: "desk", name: "the herd" },
      maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    });
    await lead.sweep();
    return lead;
  }

  test("`?all=1&host=<member>` returns that member's other sessions", async () => {
    const lead = await leadOverTwoSessionPeer();
    const merged = lead.merge(snapshotSource(), planFor("?host=laptop&sessions=all"));
    expect(merged.agents.filter((p) => p.host === "laptop").map((p) => [p.paneId, p.session])).toEqual([
      ["l1:p1", "default"],
      ["l1:p2", "work"],
    ]);
    // And the LEAD is not widened by a request that is about another machine: its own body was built
    // from `plan.local`, which is the narrow view here.
    expect(planFor("?host=laptop&sessions=all").local).toEqual({ session: undefined, widen: false });
  });

  test("`?all=1` with no host is the lead's own sessions, exactly as today", async () => {
    const lead = await leadOverTwoSessionPeer();
    // The lead's half: the view reaches `localSnapshot` unchanged, which is what widens it.
    expect(planFor("?sessions=all").local).toEqual({ session: undefined, widen: true });
    expect(planFor("?sessions=all&session=work").local).toEqual({ session: "work", widen: true });
    // The member's half: still narrow, so its second session does not appear uninvited.
    const merged = lead.merge(snapshotSource(), planFor("?sessions=all"));
    expect(merged.agents.map((p) => p.paneId)).toEqual(["w1:p1", "l1:p1"]);
    expect(JSON.stringify(merged.agents)).not.toContain('"session"');
  });

  test("no param at all: every machine narrow, which is the only body a solo install can get", () => {
    expect(planFor("").local).toEqual(NARROW_PLAN.local);
    expect(planFor("").peer("laptop")).toEqual(NARROW_PLAN.peer("laptop"));
    expect(planFor("?s=work").local).toEqual({ session: undefined, widen: false });
  });

  test("the route reads the resolved host together with the view, and hands both to the merge", () => {
    const handler = src.slice(src.indexOf('if (pathname === "/api/snapshot")'));
    const route = handler.slice(0, handler.indexOf("// ── Session-scoped routes"));
    // The two params compose in ONE expression, from the host the request already resolved.
    expect(route).toContain('const plan = snapshotPlan(host.kind === "member" ? host.id : null, selectView(url));');
    expect(route).toContain("localSnapshot(plan.local.session, device.enforced ? device : null, plan.local.widen)");
    expect(route).toContain("crewLead ? crewLead.merge(body, plan) : body");
    // No literal view survives on this route: the switch is read once, by name.
    expect(route).not.toContain('url.searchParams.get("sessions")');
  });

  test("the peer surface answers the view the LEAD asked for, never a hard-coded one", () => {
    // The blocker M22/06 removed: `snapshot: (session) => localSnapshot(session, null, false)` made a
    // widened peer answer impossible, whatever the lead sent.
    // The fourth argument is the crew body (no tricks, review row 12): the view is still the lead's.
    expect(src).toContain("snapshot: (view) => localSnapshot(view.session, null, view.widen, true),");
    expect(src).not.toContain("localSnapshot(session, null, false)");
  });
});

// The serialiser lives in `serve()`, which bun test cannot stand up, so the Tasks mark's sources are
// pinned where they are read. Behaviour is in bridge/todos.test.ts (`JournalTodos`).
describe("the pane's todos: the journal plan is the third source, and takes the mask like the others", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  test("the tracker answers first, the journal plan only where it has nothing, and the mask covers both", () => {
    expect(src).toContain("const journalTodos = live === null || journals === null ? null : new JournalTodos(journals, live, () => Date.now());");
    expect(src).toContain("const readTodos = opts.todos?.get(p) ?? journalTodos?.get(p);");
    expect(src).toContain("const todos = readTodos !== undefined && cfg.redact ? maskTodoList(readTodos) : readTodos;");
  });
});

// Pinned where it is read, for the reason the Tasks block above gives. Behaviour, including the
// absent field and the mask itself, is in bridge/jobs-journal.test.ts (`JournalJobs`, `maskJobList`).
describe("the pane's jobs: read from the live windows, attached beside the subagents, and masked", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  test("the reader is built over the live windows and its list takes the mask before it is attached", () => {
    expect(src).toContain("const journalJobs = live === null || journals === null ? null : new JournalJobs(journals, live, () => Date.now());");
    expect(src).toContain("const readJobs = journalJobs?.get(p);");
    expect(src).toContain("const jobs = readJobs !== undefined && cfg.redact ? maskJobList(readJobs) : readJobs;");
  });

  test("a pane with no jobs gets no key: the field is spread only when the list is there", () => {
    expect(src).toContain("const withJobs = jobs === undefined ? withSubagents : { ...withSubagents, jobs };");
    expect(src).toContain("const withUsage = readUsage === undefined ? withJobs : { ...withJobs, usage: readUsage };");
  });
});

describe("the host gate — `?host=` selects among enrolled members and nothing else", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  test("the selector is parsed only when a crew surface is mounted", () => {
    // The same trust-store-existence predicate the crew router mounts on: a solo instance never
    // applies the `?host=` grammar to a URL at all (§11).
    expect(src).toContain("const host = crewHandler ? selectHostFrom(url) : LOCAL_HOST;");
  });

  test("every session-scoped route resolves through the gate, never past it", () => {
    // The load-bearing claim: `?h=laptop` + `w1:p1` must never be served the DESK's `w1:p1`, and
    // pane ids collide across machines, so a fall-through here is a cross-host write.
    //
    // All TWENTY-NINE session-scoped route handlers (tab create, workspace create, launch, this host's launcher
    // rows, this host's folder list and a star on it, one journal blob, a Claude subagent transcript, a workspace's Changes list,
    // a workspace's Files view, the Files existence check by pane or workspace, the Files image read
    // by pane or workspace (ADR 0090), the Claude commands a pane would load, tab action, the space rename (M53 spec 05), the pane family, "look now", the New sheet's
    // branch plan and create from a folder (ADR 0093), and the
    // three writes on a phone's own launcher rows, served by one function (ADR 0094), and the two
    // writes on this machine's one-off command history, served by one function (ADR 0095), and the
    // read that checks a typed line before it runs (ADR 0095, amendment), and a durable program's
    // conversation list and the items or reopen of one (M53 spec 11), and Sent's read and its two
    // writes, served by one function with one resolve for the read and one for the writes (ADR 0107),
    // and the New page's folder browser (#467) and its Folder field completion, and a session's walky talky off switch (M89 spec 04), and the two routes of this machine's "Worktree folder" setting (ADR 0093, note of 2026-11-13), and
    // this machine's accounts, one resolve for the read and one for the two writes (M101), and an
    // answer to an ask by id, the hook hold card's tap on a member's pane (M56 spec 12)) reach their runtime through the caller's resolver and
    // nothing else. One of them, the launcher rows, hands the resolver the lead's merge (ADR 0127), and
    // two, the launch and the branch create, hand it the lead's row carry (ADR 0127 point 3). The project
    // picture (ADR 0160) is one more read, resolved like a blob. The order of the rows (ADR 0202) is one more write.
    const carry = String.raw`undefined, leadRowCarry\(allowedLaunchers, homedir\(\)\)`;
    expect([...src.matchAll(new RegExp(String.raw`await caller\.resolve\((?:leadRows|${carry})?\);`, "g"))]).toHaveLength(36);
    expect([...src.matchAll(/await caller\.resolve\(leadRows\);/g)]).toHaveLength(1);
    expect([...src.matchAll(new RegExp(String.raw`await caller\.resolve\(${carry}\);`, "g"))]).toHaveLength(2);
    // Exactly nine `registry.get(` calls remain, and each is a sanctioned one, named here rather
    // than exempted: assembling THIS collie's own snapshot body; `localRuntime`, the single
    // "(session) → runtime, or 404" helper both callers share; `/api/config`, which reports THIS
    // collie's own multiplexer (M10/06) and is not session-scoped at all; `/api/mux/logo.svg`,
    // which serves that same local multiplexer's mark and is session-scoped no more than the config
    // that publishes its URL; the attention stamp on `/api/snapshot`, which is a fact about
    // THIS collie's own engine on a route that is already local-body-then-merge and has no `?h=`
    // branch to fall through; and the crew surface's own `mux` source, which answers an admitted
    // LEAD with this machine's block on `hello` and is the same local read `/api/config` makes
    // (M22/03); and the cache-watch resolver, which turns `(host, session, paneId)` into the watch key
    // a PREFERENCE is stored under — deliberately NOT through the gate, because that preference belongs
    // on the collie the phone is talking to and a forward would store it on the machine that holds no
    // push subscription (ADR 0042, CREW_PROTOCOL.md §5). It reads a peer's pane out of the lead's own
    // swept body instead, exactly as `bridge/crew/notify.ts` does, and writes to no terminal at all;
    // and the hot intent after an input FORWARDED to a member, which tightens THIS collie's primary
    // engine because the sweep that brings the member's answer back rides its tick (CREW_PROTOCOL.md
    // §10.1). It runs after the forward has answered and writes nothing; and a control token's start
    // (M109 spec 05, ADR 0189), which is THIS machine's primary session by design: its route refuses
    // `?host=` and every other query before it runs, so there is no member to resolve. A TENTH would be
    // a route reaching past the gate.
    expect([...src.matchAll(/registry\.get\(/g)]).toHaveLength(9);
    // The mux read is a read of a LOCAL session (the primary unless `?session=` names one, M55), never
    // `?host=`, because a peer's capabilities are its own business and reach the lead over the crew
    // API, never out of this registry.
    expect(src).toContain("const activeMux = registry.get(sessionName);");
    // An unknown or ill-formed host is a 404, mirroring unknownSession() (§4)… The words now come
    // from the error catalogue (bridge/error-codes.ts), so what this pins is the SELECTION — that
    // both host shapes still name themselves in the refusal, and both still land on `host.unknown`.
    expect(src).toContain(
      'apiError("host.unknown", { host: host.kind === "member" ? host.id : host.raw })',
    );
    // …and a KNOWN peer is forwarded, with the peer's own response handed back (§5, §9.1). The
    // forward is the gate's own branch — no route may grow a second one.
    expect([...src.matchAll(/crewLead!\.forward\(/g)]).toHaveLength(1);
    expect(src).not.toContain("per-pane proxying is not implemented in this build");
  });

  test("a peer's own routes are the SAME closure the browser's are (§5), with two callers", () => {
    // The 1:1 rule: `/crew/v1/pane/:id/reply` and `/api/pane/:id/reply` are not two handlers that
    // agree — they are one block reached by two callers. Exactly one definition, exactly two calls.
    expect([...src.matchAll(/const serveSessionRoute = async/g)]).toHaveLength(1);
    expect([...src.matchAll(/serveSessionRoute\(\s*req/g)]).toHaveLength(2);
    // The peer's caller supplies its OWN gate and its OWN audit attribution — the lead's verdict is
    // never an input, and the write lands in the peer's log marked crew-originated (§12).
    expect(src).toContain("crewGate(level, cfg, device)");
    expect(src).toContain('audit.scoped({ via: "crew", from })');
  });

  test('"seen" is marked once, on the owning host, and never for a remote pane (.adr/0003)', () => {
    // One call site, and it sits AFTER the resolver — so a pane on a peer has already returned the
    // peer's forwarded response and cannot reach it. The peer marks it, against its own ledger,
    // because the `x-collie-seen` header is forwarded verbatim. Two machines counting one look would
    // be exactly the "one shared fact" ADR 0003 forbids.
    // Two calls of one site: a read (`noteLooked`, which leaves a hand-set unseen mark, ADR 0201) and a write.
    for (const call of ["activity.noteSeen(", "activity.noteLooked("]) {
      expect(src.split(call).length - 1).toBe(1);
      expect(src.indexOf(call)).toBeGreaterThan(src.indexOf("await caller.resolve();"));
    }
    // And it is still keyed by (session, paneId) alone: the ledger's host dimension exists for the
    // LEAD's own bookkeeping, not for a peer marking its own panes (bridge/activity.ts).
    expect(src).toContain("activity.noteSeen(session, paneId)");
    expect(src).toContain("activity.noteLooked(session, paneId)");
  });
});

// ── POST /api/update: the update write gate (M15/05) ────────────────────────────────────────────
//
// The route starts a real update, so its gate is the one thing about it that must not be its own.
// It is the pane path's gate — literally, the same `browserGate` closure, passed to both call sites
// — and that is asserted two ways here: behaviourally, over a matrix that must produce the identical
// verdict for a send and for an update; and structurally, on the source, because behaviour agreeing
// today is exactly what two copies do right up until one of them is edited.
describe("the update write gate — POST api/update rides the pane path's own gate", () => {
  // The route starts a real update, so its gate is the one thing about it that must not be its own.
  // It is the pane path's gate — literally, the same `browserGate` closure, passed to both call
  // sites — and the test below asserts that ON THE SOURCE.
  //
  // ── WHAT USED TO BE HERE, AND WHY IT IS NOT ─────────────────────────────────
  // A ten-case matrix ran `guard(req(h), cfg, "write", pairing)` twice with character-identical
  // arguments and compared the two results to each other. Its own comment said the two were "the
  // same value by construction", which is the whole objection: it asserted that a pure function is
  // deterministic, not that the two routes agree. Every one of its ten postures is already covered
  // against the REAL routes above (`:188` and `:875`), where a wrong answer is a wrong answer rather
  // than a mirror. Removed 2026-10-01; 74 lines, no coverage lost.
  //
  // The source test below is the one that can fail. If someone re-spells either call site as its own
  // `guard(req, cfg, …)`, the two checks drift and this catches it, which is the thing a behavioural
  // matrix over one closure never could.
  test("same device auth as pane input: one gate expression, two call sites, no second guard() call", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // Defined once…
    expect([...src.matchAll(/const browserGate = \(level: GateLevel\)/g)]).toHaveLength(1);
    // …handed to the pane family…
    expect(src).toContain("gate: browserGate,");
    // …and used by the update route. If someone re-spells either as its own `guard(req, cfg, …)`
    // call, this fails — which is the whole point: two checks meant to be identical drift the moment
    // one of them is edited.
    expect(src).toContain('const denied = browserGate("write");');
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    expect(updateAt).toBeGreaterThan(0);
    const handler = src.slice(updateAt, updateAt + 2000);
    expect(handler).not.toContain("checkAccess(");
    expect(handler).not.toContain("deviceAuth(");
    expect(handler).not.toContain("guard(req");
  });

  test("api/update is a POST and nothing else — no GET trigger, no beacon path (ADR 0024)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const routes = [...src.matchAll(/pathname === "\/api\/update"[^)]*\)/g)].map((m) => m[0]);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toContain('req.method === "POST"');
    // And the read beside it is a read: the card's poll target takes no action and starts nothing.
    expect(src).toContain('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 1200);
    expect(checkHandler).toContain('guard(req, cfg, "read", pairingGate)');
    expect(checkHandler).not.toContain("updateAction.start");
  });

  test("update hands off: the route answers 202 and never awaits the update itself", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    const handler = src.slice(updateAt, src.indexOf("\n      }\n", updateAt));
    // Nothing here awaits the child, and the answer carries the 202 that says "started", not the 200
    // that would say "finished". The `await` is the LAUNCH decision (the bridge asks the service
    // manager, patiently, before it picks a tier: 1.28.1 rehearsal d-B); `start` never waits on the
    // runner itself, and its own seam (`launchUpdateRunner`) spawns and returns.
    expect(handler).toContain("const started = await action.start({ major: verdict.major, runId });");
    expect(handler).not.toContain(".exited");
    expect(handler).toContain("202,");
  });

  test("api/update/rollback is a POST through the same write gate, answers 202 and never awaits the runner (M60 spec 01)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const routes = [...src.matchAll(/pathname === "\/api\/update\/rollback"[^)]*\)/g)].map((m) => m[0]);
    expect(routes).toEqual(['pathname === "/api/update/rollback" && req.method === "POST")']);
    const at = src.indexOf('if (pathname === "/api/update/rollback" && req.method === "POST")');
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('const denied = browserGate("write");');
    expect(handler).not.toContain("guard(req");
    // Forced preflight, the pure verdict, and a plain call into the spawn.
    expect(handler).toContain("await action.preflight(true)");
    expect(handler).toContain("rollbackVerdict(parsed, {");
    expect(handler).toContain("const started = await action.rollback({ runId: verdict.runId });");
    // No crew run: a rollback levels nobody.
    expect(handler).not.toContain("beginCrewRun");
    expect(handler).toContain("202,");
  });

  test("api/update/back is the rollback route's shape: write gate, forced preflight, 202, no crew run (M60 spec 01)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/update/back" && req.method === "POST")');
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('const denied = browserGate("write");');
    expect(handler).toContain("await action.preflight(true)");
    expect(handler).toContain("backVerdict(parsed, {");
    expect(handler).toContain("const started = await action.back({ runId: verdict.runId, to: verdict.to });");
    expect(handler).not.toContain("beginCrewRun");
    expect(handler).toContain("202,");
  });

  test("the three update starts hold their connection past Bun's idle cut and answer a refusal by its own code", () => {
    // The forced preflight plus the launch's patient manager probe can outlast Bun's 10 s idle cut,
    // which would drop the connection and the refusal with it (1.28.1 rehearsal d-B).
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    for (const route of ['"/api/update"', '"/api/update/rollback"', '"/api/update/back"']) {
      const at = src.indexOf(`if (pathname === ${route} && req.method === "POST")`);
      expect(at).toBeGreaterThan(0);
      const handler = src.slice(at, src.indexOf("\n      }\n", at));
      expect(handler).toContain("server.timeout(req, UPDATE_ROUTE_BUDGET_S);");
      expect(handler).toContain("const refused = updateNotStarted(started);");
      expect(handler).not.toContain('apiError("update.start_failed"');
    }
  });

  test("updateNotStarted: the launcher's refusal is a 503 with its code; a failed spawn stays update.start_failed", () => {
    expect(updateNotStarted({ reason: "ignored", refusal: "update.manager_unreachable" })).toEqual({
      status: 503,
      body: {
        code: "update.manager_unreachable",
        error: "the update could not start: the service manager did not answer; run `collie update` in a shell on this machine",
      },
    });
    expect(updateNotStarted({ reason: "spawn ENOENT" })).toEqual({
      status: 500,
      body: { code: "update.start_failed", error: "the update could not be started: spawn ENOENT", detail: { reason: "spawn ENOENT" } },
    });
  });

  test("api/update/line: a read-gated GET, a write-gated POST with a receipt, and the switch installs nothing (M60 spec 01)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/update/line" && (req.method === "GET" || req.method === "POST"))');
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('guard(req, cfg, "read", pairingGate)');
    expect(handler).toContain('const denied = browserGate("write");');
    expect(handler).toContain("parseLineRequest(body)");
    expect(handler).toContain("requestId: parsed.requestId");
    expect(handler).toContain("updateMonitor.lineChanged();");
    // A switch changes what is offered; it never starts the updater.
    expect(handler).not.toContain("action.start");
    expect(handler).not.toContain("updateAction");
  });

  test("api/telemetry: a read-gated GET, a write-gated POST with a request id and a replay, and the route sends no ping (M86 spec 01)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/telemetry" && (req.method === "GET" || req.method === "POST"))');
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    // Both methods answer 503 without the seam, like the release line.
    expect(handler).toContain('text("telemetry unavailable", 503)');
    expect(handler).toContain('guard(req, cfg, "read", pairingGate)');
    expect(handler).toContain('const denied = browserGate("write");');
    expect(handler).toContain("parseTelemetryRequest(body)");
    // A body with no setting is 400; a body with a setting and no request id is 400 too.
    expect(handler).toContain("parsed.setting === null");
    expect(handler).toContain("parsed.requestId === null");
    expect(handler).toContain("jsonError(");
    expect(handler).toContain("400,");
    // Both refusals carry an api error code the phone translates, never a bare `{ error }` (M86 spec 02).
    expect(handler).toContain('apiError("telemetry.setting_invalid")');
    expect(handler).toContain('apiError("telemetry.request_id_required")');
    expect(handler).not.toContain("jsonError({ error:");
    // The replay answers the same body again and records nothing.
    expect(handler).toContain("ping.choose({ setting: parsed.setting, requestId: parsed.requestId })");
    expect(handler).toContain("if (!result.replay) {");
    expect(handler).toContain("receipt.replay = true;");
    // Only the timer sends: the route never reaches the network.
    expect(handler).not.toContain("fetch(");
    expect(handler).not.toContain("tick(");
  });

  test("api/telemetry/trouble: write-gated, no request id, no audit line, the body parsed by telemetryTroubleRoute (M86 spec 05)", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/telemetry/trouble" && req.method === "POST")');
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    expect(handler).toContain('const denied = browserGate("write");');
    expect(handler).toContain("return telemetryTroubleRoute(opts.telemetry, body);");
    // A count, not a command: no request id, nothing in the audit log, and never a ping from here.
    expect(handler).not.toContain("requestId");
    expect(handler).not.toContain("audit.record");
    expect(handler).not.toContain("fetch(");
    expect(handler).not.toContain("tick(");
  });

  describe("telemetryTroubleRoute (M86 spec 05)", () => {
    const SIGNAL: TroubleSignal = { kind: "send", harness: "claude", version: "2.1.316", mux: "herdr" };
    const telemetryIn = (stateDir: string, env: Record<string, string> = {}) =>
      createTelemetry({
        stateDir,
        env,
        origin: "env",
        version: "1.27.0+fd5a796587",
        installKind: "binary",
        line: () => "stable",
        crewMode: () => "solo",
        now: () => Date.UTC(2026, 10, 6, 12),
        fetch: async () => new Response("ok"),
        os: "linux",
        arch: "x64",
        newId: () => "1".repeat(32),
      });

    test("a good body is a 204 and counts one", async () => {
      const dir = await mkdtemp(join(tmpdir(), "collie-trouble-route-"));
      try {
        const ping = telemetryIn(dir);
        expect(telemetryTroubleRoute(ping, { ...SIGNAL }).status).toBe(204);
        expect(telemetryTroubleRoute(ping, { ...SIGNAL }).status).toBe(204);
        expect(readTelemetryRecord(dir).trouble).toEqual([{ ...SIGNAL, linked: false, count: 2 }]);
        expect(ping.view().next?.trouble).toEqual([{ ...SIGNAL, linked: false, count: 2 }]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("a body with a pane asks the link reader about that pane and stores only whether it was linked", async () => {
      const dir = await mkdtemp(join(tmpdir(), "collie-trouble-route-"));
      try {
        const asked: unknown[] = [];
        const ping = createTelemetry({
          stateDir: dir,
          env: {},
          origin: "env",
          version: "1.27.0+fd5a796587",
          installKind: "binary",
          line: () => "stable",
          crewMode: () => "solo",
          now: () => Date.UTC(2026, 10, 6, 12),
          fetch: async () => new Response("ok"),
          os: "linux",
          arch: "x64",
          newId: () => "1".repeat(32),
          linked: (where) => {
            asked.push(where);
            return where.paneId === "w1:p1";
          },
        });
        expect(telemetryTroubleRoute(ping, { ...SIGNAL, pane: "w1:p1", session: "default" }).status).toBe(204);
        expect(telemetryTroubleRoute(ping, { ...SIGNAL, pane: "w1:p2" }).status).toBe(204);
        expect(asked).toEqual([{ paneId: "w1:p1", session: "default" }, { paneId: "w1:p2", session: null }]);
        const text = readFileSync(telemetryPath(dir), "utf8");
        expect(text).not.toContain("w1:p1");
        expect(readTelemetryRecord(dir).trouble.map((row) => row.linked)).toEqual([true, false]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("a bad body is a 400 telemetry.trouble_invalid and stores nothing", async () => {
      const dir = await mkdtemp(join(tmpdir(), "collie-trouble-route-"));
      try {
        const ping = telemetryIn(dir);
        for (const body of [undefined, "send", { ...SIGNAL, paneId: "w1:p1" }, { ...SIGNAL, kind: "crash" }, { ...SIGNAL, mux: "bad mux" }]) {
          const res = telemetryTroubleRoute(ping, body);
          expect(res.status).toBe(400);
          expect(await res.text()).toBe("telemetry.trouble_invalid");
        }
        expect(readTelemetryRecord(dir).trouble).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("a dialog signal with a screen hash is a 204 and counts on its own row; a send with one is a 400 (1.27.4)", async () => {
      const dir = await mkdtemp(join(tmpdir(), "collie-trouble-route-"));
      try {
        const ping = telemetryIn(dir);
        const dialog = { kind: "dialog", harness: "codex", version: "0.167.0", mux: "herdr" } as const;
        expect(telemetryTroubleRoute(ping, { ...dialog, screen: "634c6530" }).status).toBe(204);
        expect(telemetryTroubleRoute(ping, { ...dialog }).status).toBe(204);
        for (const body of [{ ...SIGNAL, screen: "634c6530" }, { ...dialog, screen: "ENTER" }, { ...dialog, screen: "634c6530", row: "enter select" }]) {
          const res = telemetryTroubleRoute(ping, body);
          expect(res.status).toBe(400);
          expect(await res.text()).toBe("telemetry.trouble_invalid");
        }
        expect(readTelemetryRecord(dir).trouble).toEqual([
          { ...dialog, screen: "634c6530", linked: false, count: 1 },
          { ...dialog, linked: false, count: 1 },
        ]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("telemetry off: a 204, and the signal writes nothing", async () => {
      const dir = await mkdtemp(join(tmpdir(), "collie-trouble-route-"));
      try {
        const ping = telemetryIn(dir, { DO_NOT_TRACK: "1" });
        ping.observe();
        const before = readFileSync(telemetryPath(dir), "utf8");
        expect(telemetryTroubleRoute(ping, { ...SIGNAL }).status).toBe(204);
        expect(readFileSync(telemetryPath(dir), "utf8")).toBe(before);
        expect(readTelemetryRecord(dir).trouble).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test("no telemetry seam is a 503", () => {
      expect(telemetryTroubleRoute(undefined, { ...SIGNAL }).status).toBe(503);
    });
  });

  test("update check GET: an unknown latest triggers a bounded on-demand poll before answering", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 2000);
    // Right after a restart `latest` is null until the monitor's own delayed first poll — this read
    // must not answer "isn't known yet" over a healthy network just because it landed a second early,
    // so it triggers the SAME `checkRelease()` the timer would eventually run (de-duped there, not
    // reimplemented here) and waits a bounded moment for it.
    expect(checkHandler).toContain("if (updateMonitor.status().latest === null)");
    expect(checkHandler).toContain("updateMonitor.checkRelease()");
    expect(checkHandler).toContain("Promise.race([");
    expect(checkHandler).toContain("UPDATE_ON_DEMAND_POLL_TIMEOUT_MS");
  });

  // ── THE CREW'S HALF (M16/03) ───────────────────────────────────────────────
  // The card's read answers for every member, from what the sweep banked. The route itself lives
  // inside `Bun.serve` and cannot be stood up here (CLAUDE.md), so what is pinned is its SHAPE —
  // the same way every other assertion in this block is — and the decisions it delegates to are
  // exercised for real in `update-action.test.ts` and `lead.test.ts`.
  test("update check crew array: the key is always present, [] on a solo instance and on a peer", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 4500);
    // `?? []` is the whole of it: a solo instance and a peer build no `crewLead`, so the key is an
    // empty array rather than an absent one — `preflight: null`'s stated reason, one field over.
    expect(checkHandler).toContain("crew: opts.crewLead?.updateRows() ?? []");
    // Composed from the bank, not from a dial: the rows come off `CrewLead`, which reads `PeerState`.
    expect(checkHandler).not.toContain("crewLead.forward");
  });

  test("update check dials nobody: the rows are read from the sweep's bank, never fetched", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 4500);
    // The shape `status-wire.test.ts` uses: the surface the phone polls must not be able to make the
    // lead dial a member. The ONE thing here that reaches a peer is the sweep — the same sweep the
    // poll tick already runs, asked for one immediate pass and bounded — and nothing else.
    for (const forbidden of ["client.snapshot", "peerClient", "proxy(", "fetch("]) {
      expect(checkHandler).not.toContain(forbidden);
    }
    expect(checkHandler).toContain("opts.crewLead?.updateRows()");
  });

  test("update check preflight fresh: the on-demand read fires ONE sweep asking for a fresh check", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 4500);
    expect(checkHandler).toContain("opts.crewLead?.sweep({ freshPreflight: true })");
    expect([...checkHandler.matchAll(/sweep\(/g)]).toHaveLength(1);
  });

  test("update check answers a stale asOf, never a fabricated green: the wait is the existing bound", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const checkAt = src.indexOf('if (pathname === "/api/update/check" && req.method === "GET")');
    const checkHandler = src.slice(checkAt, checkAt + 4500);
    // The same race and the same constant the release check already uses. Past it the route answers
    // with what the lead has — whose `asOf` is the peer's own stamp and says how old it is.
    const races = [...checkHandler.matchAll(/Promise\.race\(\[/g)];
    expect(races).toHaveLength(2);
    expect([...checkHandler.matchAll(/UPDATE_ON_DEMAND_POLL_TIMEOUT_MS/g)]).toHaveLength(2);
    // Nothing invents a verdict when the wait runs out: there is no green written into this handler.
    expect(checkHandler).not.toContain('"green"');
  });

  test("the crew gates the confirm too: POST api/update reads the same banked rows", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    const handler = src.slice(updateAt, src.indexOf("\n      }\n", updateAt));
    // One confirm covers the crew, so one verdict covers the crew — and it is the SAME rows the
    // card showed, from the same bank, decided by the one merge function in `update-action.ts`.
    expect(handler).toContain("crew: opts.crewLead?.updateRows() ?? []");
  });

  test("the band's dismiss carries a scope, and the monitor decides what it costs", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf('if (pathname === "/api/update/dismiss" && req.method === "POST")');
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n      }\n", at));
    // Read-level, exactly like the snooze beside it — declining a notification about your own
    // machine is not terminal-driving.
    expect(handler).toContain('guard(req, cfg, "read", pairingGate)');
    // One call, and the monitor is what decides whether the digest is snoozed with it. If the route
    // ever spells that itself, the rule can be edited apart from the record it belongs to.
    expect(handler).toContain('await updateMonitor.dismiss(version, scope ?? "offer")');
    expect(handler).not.toContain("snoozeDigest");
    // WHICH band, because they are two decisions. An absent scope reads as the offer, which is what
    // every client before the crew states could close. 1.7.0's `"pack"` scope is no longer one of
    // them: an unknown scope is a 400, which is what an unknown scope has always been.
    expect(handler).toContain('scope !== "offer" && scope !== "crew"');
    expect(handler).toContain('text("bad scope", 400)');
    // A version, checked before anything is written: the band is keyed by version, so an empty one
    // would dismiss nothing and pin the store to a fact that is not one.
    expect(handler).toContain('typeof version !== "string"');
    expect(handler).toContain("400");
    // It answers the same object the snooze does, so the tab that tapped is already up to date.
    expect(handler).toContain("updateMonitor.status()");
    // And it starts nothing: closing a band is not an update.
    expect(handler).not.toContain("action.start");
  });

  test("update status: the run record reaches the phone through the status the card already polls", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // One status object, three surfaces: the snapshot's `update`, the forced check, and the card's
    // read. The run record rides all three rather than acquiring a fourth endpoint with its own
    // shape — the nine states are `bridge/update-run.ts`'s, and nothing re-spells them here.
    expect(src).toContain("update: updateStatusWithPeers(),");
    expect(src).toContain("...updateStatusWithPeers(), preflight: report");
    expect(src).not.toContain('"/api/update/status"');
  });

  test("GET /api/pane/:id/claude-commands: device-read-gated, local-only, and scans only for a Claude agent pane", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const at = src.indexOf("const claudeCommandsMatch = pathname.match(PANE_CLAUDE_COMMANDS_ROUTE);");
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf("\n    }\n", at));
    // A read of this machine's disk, so the Files level, and before any runtime is resolved.
    expect(handler).toContain('caller.gate("device-read")');
    expect(handler).not.toContain('caller.gate("read")');
    expect(handler.indexOf('caller.gate("device-read")')).toBeLessThan(handler.indexOf("await caller.resolve();"));
    expect(handler).toContain('if (req.method !== "GET") return text("method not allowed", 405);');
    expect(handler).toContain("await caller.resolve();");
    // Fail closed: a throw in the scan answers an empty list.
    expect(handler).toContain("catch (err)");
    expect(handler).toContain("rt.engine.current().agents.find");
    expect(handler).toContain('canonicalAgent(pane.agent?.toLowerCase().trim() ?? "") !== "claude"');
    expect(handler).toContain("discoverClaudeCommands(");
    const forwardableAt = src.indexOf("const FORWARDABLE");
    const forwardableBlock = src.slice(forwardableAt, forwardableAt + 1200);
    expect(forwardableBlock).not.toContain("claude-commands");
  });
});

// POST /api/launch — the launcher rows' one-tap: a Space whose cwd and label come from the row,
// then the command plus a bare Enter typed into its fresh shell. The configured rows ARE the
// allowlist, so the first thing asserted is that an unlisted command touches the multiplexer at all.
describe("launch — an allowlisted space create, then the command and Enter", () => {
  /** What a phone posts here: a row's `command`, and optionally the pane to open a tab beside. */
  interface LaunchBody {
    command?: string;
    paneId?: string;
  }

  function request(body: LaunchBody): Request {
    return new Request("http://localhost/api/launch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** One audit line as `JSON.parse` returns it: the entry as written, plus formatAuditLine's stamp. */
  type LaunchAuditLine = AuditEntry & { ts: string };

  function launchAudit() {
    const entries: LaunchAuditLine[] = [];
    return {
      audit: new AuditLog((line) => {
        // SAFETY: the appender is handed formatAuditLine's own output — this test never feeds it
        // anything else — so the parse round-trips the AuditEntry it just serialised.
        entries.push(JSON.parse(line) as LaunchAuditLine);
      }),
      entries,
    };
  }

  // A clock the test owns: `sleep` moves `now` and returns immediately, so a wait bounded in
  // milliseconds is asserted in milliseconds without any of them passing.
  function fakeClock() {
    let ms = 0;
    return {
      now: () => ms,
      sleep: (by: number): Promise<void> => {
        ms += by;
        return Promise.resolve();
      },
    };
  }

  // Only what `launch` reaches: create the space, read its grid, type, submit, and close on
  // rollback. `refresh` is there because every structural create settles the topology afterwards.
  class FakeLaunchMux {
    createArgs: MuxSpaceRequest | null = null;
    createTabArgs: MuxTabRequest | null = null;
    readonly texts: Array<[string, string]> = [];
    readonly keys: Array<[string, readonly string[]]> = [];
    readonly closes: string[] = [];
    readonly tabRenames: Array<[string, string]> = [];
    // A new space is followed by a tab rename, which `launch` asks the declaration about first.
    readonly capabilities = declareCapabilities({
      supports: ["createSpace", "createTab", "renameTab"],
      topologyLatency: { kind: "push" },
    });
    failOn: "create" | "text" | "keys" | null = null;
    closeThrows = false;
    /** Successive screens the new pane shows; the last one repeats for every further read. */
    screens: string[] = ["$ "];
    grids = 0;
    /** The fake clock's reading when the command was typed — what the wait is asserted against. */
    typedAtMs: number | null = null;
    constructor(private readonly now: () => number = () => 0) {}

    createSpace(request_: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
      this.createArgs = request_;
      if (this.failOn === "create") return Promise.resolve(muxRefused("create failed"));
      return Promise.resolve(
        muxOk({ paneId: "w1:p1", spaceId: "w1", spaceLabel: "MySpace", tabId: "w1:t1", cwd: "/home/op" }),
      );
    }
    createTab(request_: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>> {
      this.createTabArgs = request_;
      if (this.failOn === "create") return Promise.resolve(muxRefused("create failed"));
      return Promise.resolve(
        muxOk({ paneId: "w2:p9", spaceId: request_.spaceId, spaceLabel: "MySpace", tabId: "w2:t9", cwd: request_.cwd ?? "/home/op" }),
      );
    }
    renameTab(tabId: string, label: string): Promise<MuxAck> {
      this.tabRenames.push([tabId, label]);
      return Promise.resolve(muxAck());
    }
    readGrid(paneId: string): Promise<MuxOutcome<MuxGrid>> {
      // SAFETY: `screens` is never empty in this suite and the index is clamped to its last entry.
      const text = this.screens[Math.min(this.grids, this.screens.length - 1)] as string;
      this.grids += 1;
      return Promise.resolve(muxOk({ paneId, text, truncated: false, revision: this.grids }));
    }
    typeText(paneId: string, text: string): Promise<MuxAck> {
      this.typedAtMs ??= this.now();
      this.texts.push([paneId, text]);
      return this.failOn === "text" ? Promise.resolve(muxRefused("text failed")) : Promise.resolve(muxAck());
    }
    writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck> {
      this.keys.push([paneId, keys]);
      return this.failOn === "keys" ? Promise.resolve(muxRefused("keys failed")) : Promise.resolve(muxAck());
    }
    closePane(paneId: string): Promise<MuxAck> {
      this.closes.push(paneId);
      if (this.closeThrows) return Promise.reject(new Error("close failed"));
      return Promise.resolve(muxAck());
    }
    refresh(): Promise<void> {
      return Promise.resolve();
    }
  }

  // `Partial<T>` on both stubs keeps the compiler checking every member they DO supply against the
  // real contract, exactly as `asMux` above does for a HerdrClient fake.
  const engineStub: Partial<StateEngine> = {
    pokeNow: () => {},
    current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
  };
  // SAFETY: `launch` asks the engine for two things — `current()` (the names already taken, before a
  // new space is named after its folder) and `pokeNow()` after the create — and the
  // adapter for exactly the calls FakeLaunchMux implements (and its `capabilities` declaration). No other member of either is
  // reachable from this code path, which is the only step these two casts assert.
  const engine = engineStub as StateEngine;
  function asLaunchMux(fake: Partial<MuxAdapter>): MuxAdapter {
    // SAFETY: as above — only the calls the fake implements are reachable from `launch`.
    return fake as MuxAdapter;
  }
  const rowsOf = (rows: Launcher[]) => () => Promise.resolve(rows);
  const PEEK: Launcher = { command: "rumen-peek", label: "Runs & quota", cwd: "/home/op/project" };

  /** A minimal pane the "beside a pane" launch path can look up by id. */
  function fakePane(overrides: Partial<AgentView> = {}): AgentView {
    return {
      paneId: "w3:p1",
      workspaceId: "w3",
      workspaceLabel: "Beside",
      workspaceNumber: 1,
      tabId: "w3:t1",
      agent: "shell",
      status: "unknown",
      cwd: "/home/op/beside",
      focused: false,
      ...overrides,
    };
  }

  /** An engine whose snapshot lists exactly these panes — what `launch`'s `paneId` lookup reads. */
  function engineWithPanes(agents: AgentView[]): StateEngine {
    const stub: Partial<StateEngine> = {
      pokeNow: () => {},
      current: () => ({ agents, shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
    };
    // SAFETY: `launch`'s beside-pane path reaches only `current()` (for the pane lookup and the
    // tab-path's workspace-label fallback) and `pokeNow()` — the same two members every other
    // engine stub in this suite supplies.
    return stub as StateEngine;
  }

  test("an unlisted command is refused before anything is created", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    const { audit, entries } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "intruder" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, code: "launch.not_allowlisted" });
    expect(mux.createArgs).toBeNull();
    expect(mux.texts).toEqual([]);
    expect(mux.keys).toEqual([]);
    expect(entries).toHaveLength(0);
  });

  test("a listed row creates a space named after its folder, the tab takes the row's label, then types the command + Enter", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    const { audit, entries } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    // The row's own cwd, never the client's — the request carried none. The space takes the folder's
    // name (`basename` of that cwd) and the row's label goes on the tab.
    expect(mux.createArgs).toEqual({ cwd: "/home/op/project", label: "project" });
    expect(mux.tabRenames).toEqual([["w1:t1", "Runs & quota"]]);
    expect(mux.texts).toEqual([["w1:p1", "rumen-peek"]]);
    // A bare Enter, NOT cfg.submitKeys: this is a shell prompt, not an agent's composer.
    expect(mux.keys).toEqual([["w1:p1", ["Enter"]]]);
    expect(entries[0]?.action).toBe("workspace.launch");
    expect(entries[0]?.detail).toEqual({
      command: "rumen-peek",
      label: "Runs & quota",
      cwd: "/home/op/project",
    });
  });

  test("a send failure closes the created pane rather than leaving an empty shell", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    mux.failOn = "keys";
    const { audit } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(mux.closes).toEqual(["w1:p1"]);
    expect(res.status).toBe(200);
    // The text landed and the Enter did not, which `sendReplySteps` names precisely — the code and
    // its sentence ride out unchanged, because a launch is a reply into a shell by another name.
    expect(await res.json()).toMatchObject({ ok: false, code: "reply.not_submitted" });
  });

  test("a rollback that itself fails is swallowed — the send error is still the answer", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    mux.failOn = "text";
    mux.closeThrows = true;
    const { audit } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  test("a space the multiplexer refuses is reported, and nothing is typed", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    mux.failOn = "create";
    const { audit, entries } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(await res.json()).toMatchObject({ ok: false, code: "workspace.create_failed" });
    expect(mux.texts).toEqual([]);
    expect(entries).toHaveLength(0);
  });

  // The bug this route was shipped with: `createSpace` returns when the Space is ALLOCATED, so the
  // command used to be typed into a shell that had not drawn its prompt yet and was discarded.
  test("the command is typed only once the new pane's screen has stopped moving", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    // Two empty reads (no shell yet), then a greeting that is still growing, then it settles.
    mux.screens = ["", "", "Welcome", "Welcome\n$ ", "Welcome\n$ "];
    const { audit } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(res.status).toBe(200);
    // Five polls at 150ms: the fifth is the first that repeats a non-empty screen.
    expect(mux.grids).toBe(5);
    expect(mux.typedAtMs).toBe(750);
    expect(mux.texts).toEqual([["w1:p1", "rumen-peek"]]);
  });

  test("a screen that never settles is still launched into, once past the ceiling", async () => {
    const clock = fakeClock();
    const mux = new FakeLaunchMux(clock.now);
    // A screen that changes on every read — a `top`-like banner, or a shell that never stops.
    mux.screens = Array.from({ length: 200 }, (_, i) => `line ${i}`);
    const { audit } = launchAudit();
    const res = await launch(
      asLaunchMux(mux),
      engine,
      request({ command: "rumen-peek" }),
      audit,
      null,
      "default",
      rowsOf([PEEK]),
      clock,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    // The wait gives up at the 5000ms ceiling (the poll that crosses it is at 5100) and sends
    // anyway: a slow shell still runs what it is handed, and a swallowed launch is worse.
    expect(mux.typedAtMs).toBe(5100);
    expect(mux.texts).toEqual([["w1:p1", "rumen-peek"]]);
  });

  describe("beside a pane — a tab in that pane's Space, never a new Space", () => {
    const HERE: Launcher = { command: "htop", label: "Top" };

    test("a pinned row's cwd wins over the pane's own", async () => {
      const clock = fakeClock();
      const mux = new FakeLaunchMux(clock.now);
      const { audit, entries } = launchAudit();
      const pane = fakePane({ paneId: "w3:p1", workspaceId: "w3", cwd: "/home/op/pane-cwd" });
      const res = await launch(
        asLaunchMux(mux),
        engineWithPanes([pane]),
        request({ command: "rumen-peek", paneId: "w3:p1" }),
        audit,
        null,
        "default",
        rowsOf([PEEK]),
        clock,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, pane: { workspaceId: "w3" } });
      expect(mux.createArgs).toBeNull(); // never createSpace
      expect(mux.tabRenames).toEqual([]); // the tab already carries the row's label
      expect(mux.createTabArgs).toEqual({ spaceId: "w3", label: "Runs & quota", cwd: "/home/op/project" });
      expect(mux.texts).toEqual([["w2:p9", "rumen-peek"]]);
      expect(entries[0]?.action).toBe("tab.launch");
      expect(entries[0]?.detail).toEqual({
        command: "rumen-peek",
        label: "Runs & quota",
        cwd: "/home/op/project",
        besidePaneId: "w3:p1",
      });
    });

    test("an absent cwd resolves to the pane's own cwd, not the operator's home", async () => {
      const clock = fakeClock();
      const mux = new FakeLaunchMux(clock.now);
      const { audit, entries } = launchAudit();
      const pane = fakePane({ paneId: "w3:p1", workspaceId: "w3", cwd: "/home/op/pane-cwd" });
      const res = await launch(
        asLaunchMux(mux),
        engineWithPanes([pane]),
        request({ command: "htop", paneId: "w3:p1" }),
        audit,
        null,
        "default",
        rowsOf([HERE]),
        clock,
      );
      expect(res.status).toBe(200);
      expect(mux.createTabArgs).toEqual({ spaceId: "w3", label: "Top", cwd: "/home/op/pane-cwd" });
      expect(entries[0]?.detail).toMatchObject({ cwd: "/home/op/pane-cwd" });
    });

    test("an unknown paneId 404s with launch.pane_unknown, before anything is touched", async () => {
      const clock = fakeClock();
      const mux = new FakeLaunchMux(clock.now);
      const { audit, entries } = launchAudit();
      const res = await launch(
        asLaunchMux(mux),
        engineWithPanes([]),
        request({ command: "rumen-peek", paneId: "ghost" }),
        audit,
        null,
        "default",
        rowsOf([PEEK]),
        clock,
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ ok: false, code: "launch.pane_unknown" });
      expect(mux.createArgs).toBeNull();
      expect(mux.createTabArgs).toBeNull();
      expect(mux.texts).toEqual([]);
      expect(entries).toHaveLength(0);
    });

    test("a failed send closes the created TAB, same rollback as the Space path", async () => {
      const clock = fakeClock();
      const mux = new FakeLaunchMux(clock.now);
      mux.failOn = "keys";
      const { audit } = launchAudit();
      const pane = fakePane({ paneId: "w3:p1", workspaceId: "w3" });
      const res = await launch(
        asLaunchMux(mux),
        engineWithPanes([pane]),
        request({ command: "rumen-peek", paneId: "w3:p1" }),
        audit,
        null,
        "default",
        rowsOf([PEEK]),
        clock,
      );
      expect(mux.closes).toEqual(["w2:p9"]);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: false, code: "reply.not_submitted" });
    });

    test("without a paneId, the Space path runs exactly as before", async () => {
      const clock = fakeClock();
      const mux = new FakeLaunchMux(clock.now);
      const { audit, entries } = launchAudit();
      const res = await launch(
        asLaunchMux(mux),
        engineWithPanes([]),
        request({ command: "rumen-peek" }),
        audit,
        null,
        "default",
        rowsOf([PEEK]),
        clock,
      );
      expect(res.status).toBe(200);
      expect(mux.createArgs).toEqual({ cwd: "/home/op/project", label: "project" });
      expect(mux.tabRenames).toEqual([["w1:t1", "Runs & quota"]]);
      expect(mux.createTabArgs).toBeNull();
      expect(entries[0]?.action).toBe("workspace.launch");
    });
  });
});

describe("GET /api/launchers — this host's own rows, home included", () => {
  test("answers the rows this getLaunchers gives, plus this host's home dir", async () => {
    const rows: Launcher[] = [{ command: "rumen-peek", label: "Runs & quota", cwd: "/home/op/project" }];
    const res = await launchersRoute(() => Promise.resolve(rows), null);
    expect(res.status).toBe(200);
    // SAFETY: `launchersRoute` is the only writer of this body (this test calls it directly, two
    // lines up), so the shape it satisfies itself with (`LaunchersResponse`) is what comes back.
    const body = (await res.json()) as LaunchersResponse;
    expect(body.launchers).toEqual(rows);
    expect(body.home).toBe(homedir());
  });

  test("no launchers.toml answers an empty list, never an error", async () => {
    const res = await launchersRoute(() => Promise.resolve([]), null);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ launchers: [], home: homedir() });
  });
});

// ── ADR 0127: the lead's rows for any host ─────────────────────────────────────────────────────
//
// The route itself lives inside `Bun.serve`, so the halves are held here: the member's answer is
// the real `launchersRoute` (with the lead's folder questions), the lead's merge is the real
// `leadRowsRead`, and the source read pins the glue between them.
describe("GET /api/launchers?host= — the lead's rows on a member's answer (ADR 0127)", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const NOW = 1_700_000_000_000;
  const LEAD_FILE = "/lead/launchers.toml";
  const switches = { adds: true, freeText: true, run: true };
  const probe = { list: () => Promise.resolve([{ id: "claude", label: "Claude Code", found: true }]) };
  const leadRows: Launcher[] = [
    { command: "make test", label: "Tests (lead)", cwd: join(homedir(), "m82-no-such-folder") },
    { command: "htop", label: "Top (lead)" },
    { command: "du -sh", label: "Disk", cwd: homedir() },
  ];
  const memberRows: Launcher[] = [{ command: "htop", label: "Top (member)" }];

  /** The member's own answer, as its route builds it, to the folder questions the lead asked. */
  async function memberAnswer(asked: readonly string[] | undefined): Promise<Response> {
    const adding = {
      merged: () => Promise.resolve(mergeLaunchers(memberRows, [], switches)),
      file: "/member/launchers.toml",
      recent: () => Promise.resolve([{ line: "ls", cwd: null, at: NOW, noPrompts: false }]),
    };
    return launchersRoute(() => Promise.resolve(memberRows), null, probe, adding, undefined, asked);
  }

  function leadMerge() {
    return leadRowsRead(
      () => Promise.resolve({ merged: mergeLaunchers(leadRows, [], switches), file: LEAD_FILE, home: homedir() }),
      (body) => Response.json(body),
    );
  }

  async function bodyOf(res: Response): Promise<LaunchersResponse> {
    // SAFETY: both writers here (`launchersRoute` and the merge's `Response.json`) answer a `LaunchersResponse`.
    return (await res.json()) as LaunchersResponse;
  }

  test("the lead's rows ride the member's answer, marked `from: \"lead\"`, after the member's own", async () => {
    const merge = leadMerge();
    const asked = await merge.ask(new URL("https://lead/api/launchers?host=laptop"));
    const body = await bodyOf(await merge.answer(await memberAnswer(asked.searchParams.getAll(CWD_PARAM))));
    const rows = body.items!.filter((i) => i.command !== undefined);
    expect(rows.map((i) => [i.command, i.from])).toEqual([
      ["htop", undefined],
      ["make test", "lead"],
      ["du -sh", "lead"],
    ]);
    // `adding` is the lead's: a phone's row lands in the lead's store (ADR 0127 point 4).
    expect(body.adding?.file).toBe(LEAD_FILE);
    // The member's own history and rows stay its own; the folder answers were the lead's alone.
    expect(body.recentRuns?.map((r) => r.line)).toEqual(["ls"]);
    expect(body.launchers.map((r) => r.command)).toEqual(["htop"]);
    expect(body.folders).toBeUndefined();
  });

  test("the member's own row wins on the same command", async () => {
    const merge = leadMerge();
    const asked = await merge.ask(new URL("https://lead/api/launchers?host=laptop"));
    const body = await bodyOf(await merge.answer(await memberAnswer(asked.searchParams.getAll(CWD_PARAM))));
    const htop = body.items!.filter((i) => i.command === "htop");
    expect(htop).toHaveLength(1);
    expect(htop[0]!.label).toBe("Top (member)");
    expect(htop[0]!.from).toBeUndefined();
  });

  test("a pinned folder the member says is absent is `no_folder`; one it has stays available", async () => {
    const merge = leadMerge();
    const asked = await merge.ask(new URL("https://lead/api/launchers?host=laptop"));
    expect(asked.searchParams.getAll(CWD_PARAM)).toEqual(["~/m82-no-such-folder", "~"]);
    const answer = await memberAnswer(asked.searchParams.getAll(CWD_PARAM));
    const body = await bodyOf(await merge.answer(answer));
    expect(body.items!.find((i) => i.command === "make test")).toMatchObject({ available: false, reason: "no_folder" });
    expect(body.items!.find((i) => i.command === "du -sh")).toMatchObject({ available: true });
  });

  test("an old member (no `folders`) leaves availability to the harness check", async () => {
    const body = await bodyOf(await leadMerge().answer(await memberAnswer(undefined)));
    const fromLead = body.items!.filter((i) => i.from === "lead");
    expect(fromLead).toHaveLength(2);
    expect(fromLead.every((i) => i.available && i.reason === undefined)).toBe(true);
  });

  test("solo and the lead's own host answer unchanged: no `from`, no `folders`", async () => {
    const body = await bodyOf(await memberAnswer(undefined));
    expect(body.folders).toBeUndefined();
    expect(body.items!.some((i) => i.from !== undefined)).toBe(false);
    expect(body.adding?.file).toBe("/member/launchers.toml");
  });

  test("the glue: the route hands the resolver the merge, and answers folders to a crew caller only", () => {
    const route = src.slice(src.indexOf('if (pathname === "/api/launchers" && req.method === "GET")'));
    const block = route.slice(0, route.indexOf("\n    }\n"));
    expect(block).toContain("const leadRows = leadRowsRead(");
    expect(block).toContain("await caller.resolve(leadRows);");
    expect(block).toContain('caller.via === "crew" ? url.searchParams.getAll(CWD_PARAM) : undefined');
    // The forward is still the gate's one branch; a merge only changes what is asked and what comes back.
    expect(src).toContain("const askUrl = merge === undefined ? url : await merge.ask(url);");
    expect(src).toContain("if (merge !== undefined) return merge.answer(forwarded);");
  });
});

// ── ADR 0127 point 3: a launch of a lead row on a member carries the row ─────────────────────────
// The member's half (take `row` from the lead only, own row wins) is pinned in launch-by-id.test.ts
// and worktree-route.test.ts; the lead's half (`leadRowCarry`) in crew/forward.test.ts. What is
// pinned HERE is the glue: both routes hand the resolver the carry, the member learns the crew call
// from `caller.via`, and the carry runs only on the forward, never on a call the lead answers itself.
describe("POST /api/launch and /api/worktree?host= — the lead's row rides the forward (ADR 0127)", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const blockOf = (start: string): string => {
    const route = src.slice(src.indexOf(start));
    return route.slice(0, route.indexOf("\n    }\n"));
  };

  test("both routes carry the lead's row on a forward and take one from the crew caller only", () => {
    for (const start of ['if (pathname === "/api/launch" && req.method === "POST")', 'if (pathname === "/api/worktree" && req.method === "POST")']) {
      const block = blockOf(start);
      expect(block).toContain("await caller.resolve(undefined, leadRowCarry(allowedLaunchers, homedir()));");
      expect(block).toContain('viaCrew: caller.via === "crew",');
    }
    // The member's gate on both: the crew link AND the lead's `X-Collie-Lead-Row` mark (spec 07).
    expect([...src.matchAll(/leadRowGate\(req, deps\.viaCrew, /g)]).toHaveLength(2);
    expect(src).toContain("fromLead: viaCrew === true && leadRowMarked(req.headers)");
  });

  test("the carry rewrites only the request a forward sends; a local runtime reads the phone's own body", () => {
    const gate = src.slice(src.indexOf("const target = async (merge?: LeadMerge, write?: LeadWrite)"));
    const peer = gate.slice(0, gate.indexOf('if (resolved.kind === "peer")') + 1);
    // Nothing before the peer branch touches `write`; inside it, the rewritten request is what is sent.
    expect(peer).not.toContain("write.request");
    expect(gate).toContain("const carried = write === undefined ? { request: req, leadRow: false } : await write.request(req);");
    expect(gate).toContain("const askReq = merge === undefined ? carried.request : mergeAskRequest(askUrl, req);");
    // The mark rides the forward as the carry's own flag, never as a header of the phone's.
    expect(gate).toContain("leadRow: carried.leadRow,");
  });
});

// ── ADR 0127 point 5: a leading deputy's rows include the copy it holds ──────────────────────────
// What the copy is, whose it is and how it merges is pinned in crew/standby-launchers.test.ts. What is
// pinned HERE is the one seam: every read of "this machine's rows" goes through `crewMerged`, so the
// launch allowlist, the New screen's list, the lead rows offered to a member (spec 02) and the row
// carried to one (spec 03) all see the copy while it is served, and none of them see it otherwise.
describe("the crew's rows on a leading deputy — one seam (ADR 0127 point 5)", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  test("the allowlist and the merged view both read through the copy seam", () => {
    expect(src).toContain("withCopyRows(await readMerged(launcherSources), opts.launcherCopy?.served() ?? null, homedir());");
    expect(src).toContain("return (await crewMerged()).rows;");
    expect(src).toContain("merged: crewMerged,");
    // No other read of the merged rows survives beside the seam.
    expect([...src.matchAll(/readMerged\(launcherSources\)/g)]).toHaveLength(1);
  });

  test("the deputy's copy is sent from the very list a launch here matches", () => {
    expect(src).toContain("opts.launcherCopy?.source(allowedLaunchers);");
  });
});

// ── The new-space folder list (#289, M40/02) ─────────────────────────────────────────────────
// The store itself is pinned in folders.test.ts. What is pinned HERE is the two places the HTTP
// layer touches it: the space create that records a folder, and the two routes that read and star.

describe("POST /api/workspace — a create that worked records the folder the multiplexer reported", () => {
  /** Only what `createWorkspace` reaches: the create, and the refresh every structural create settles on. */
  class FakeSpaceMux {
    created: MuxSpaceRequest | null = null;
    constructor(
      private readonly reported: string,
      private readonly refuse = false,
    ) {}
    createSpace(request_: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
      this.created = request_;
      if (this.refuse) return Promise.resolve(muxRefused("no such directory"));
      return Promise.resolve(
        muxOk({ paneId: "w4:p1", spaceId: "w4", spaceLabel: "proj", tabId: "w4:t1", cwd: this.reported }),
      );
    }
    refresh(): Promise<void> {
      return Promise.resolve();
    }
  }
  const engineStub: Partial<StateEngine> = {
    pokeNow: () => {},
    current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
  };
  // SAFETY: a `createWorkspace` asks the engine for two things, `current()` (the panes it knew before the create) and `pokeNow()` —
  // and the adapter for exactly the two calls FakeSpaceMux implements. Nothing else is reachable.
  const engine = engineStub as StateEngine;
  function asSpaceMux(fake: Partial<MuxAdapter>): MuxAdapter {
    // SAFETY: as above — only `createSpace` and `refresh` are reachable from `createWorkspace`.
    return fake as MuxAdapter;
  }
  function body(json: string): Request {
    return new Request("http://localhost/api/workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: json,
    });
  }
  const HOME = "/home/op";

  async function create(requestBody: string, mux: FakeSpaceMux) {
    const dir = await mkdtemp(join(tmpdir(), "collie-ws-folders-"));
    const store = new FolderStore({ stateDir: dir }, HOME);
    try {
      const res = await createWorkspace(asSpaceMux(mux), engine, body(requestBody), new AuditLog(() => {}), null, "default", store);
      return { res, lists: store.current(), written: await Bun.file(join(dir, "folders.json")).exists() };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("records the REPORTED folder, not the typed text", async () => {
    const mux = new FakeSpaceMux("/home/op/proj");
    const { res, lists, written } = await create(JSON.stringify({ cwd: "~/proj" }), mux);
    expect(res.status).toBe(200);
    expect(mux.created?.cwd).toBe("~/proj");
    expect(lists.recent).toEqual(["/home/op/proj"]);
    expect(written).toBe(true);
  });

  test("a refused create records nothing", async () => {
    const { res, lists, written } = await create(JSON.stringify({ cwd: "/srv/typo" }), new FakeSpaceMux("", true));
    expect(await res.json()).toMatchObject({ ok: false, code: "workspace.create_failed" });
    expect(lists.recent).toEqual([]);
    expect(written).toBe(false);
  });

  test("a blank or whitespace field means home and records nothing", async () => {
    for (const requestBody of [JSON.stringify({}), JSON.stringify({ cwd: "" }), JSON.stringify({ cwd: "   " })]) {
      // Even when the multiplexer reports a real folder: the operator named none.
      const { lists, written } = await create(requestBody, new FakeSpaceMux("/srv/somewhere"));
      expect(lists.recent).toEqual([]);
      expect(written).toBe(false);
    }
  });

  test("an empty reported folder, or home itself, records nothing", async () => {
    for (const reported of ["", HOME]) {
      const { res, lists, written } = await create(JSON.stringify({ cwd: "/srv/x" }), new FakeSpaceMux(reported));
      expect(res.status).toBe(200);
      expect(lists.recent).toEqual([]);
      expect(written).toBe(false);
    }
  });

  test("an empty folder opens in the session's own folder when the operator named one", async () => {
    const mux = new FakeSpaceMux("/srv/yt");
    await createWorkspace(asSpaceMux(mux), engine, body(JSON.stringify({ cwd: "" })), new AuditLog(() => {}), null, "project-yt", undefined, "/srv/yt");
    expect(mux.created?.cwd).toBe("/srv/yt");
    await createWorkspace(asSpaceMux(mux), engine, body(JSON.stringify({ cwd: "/srv/typed" })), new AuditLog(() => {}), null, "project-yt", undefined, "/srv/yt");
    expect(mux.created?.cwd).toBe("/srv/typed");
  });

  test("a session folder is the operator's default, not the person's ask: it never joins Recent", async () => {
    const recorded: string[] = [];
    const store = { recordRecent: (f: string) => Promise.resolve(void recorded.push(f)) };
    const mux = new FakeSpaceMux("/srv/yt");
    await createWorkspace(asSpaceMux(mux), engine, body(JSON.stringify({ cwd: "" })), new AuditLog(() => {}), null, "project-yt", store, "/srv/yt");
    expect(mux.created?.cwd).toBe("/srv/yt");
    expect(recorded).toEqual([]);
  });

  test("with no store (a bridge built by hand), the create is exactly today's", async () => {
    const mux = new FakeSpaceMux("/home/op/proj");
    const res = await createWorkspace(asSpaceMux(mux), engine, body(JSON.stringify({ cwd: "~/proj" })), new AuditLog(() => {}), null, "default");
    expect(await res.json()).toMatchObject({ ok: true, pane: { cwd: "/home/op/proj" } });
  });
});

describe("the folder routes — GET /api/folders and POST /api/folders/star", () => {
  const HOME = "/home/op";
  const runtimeStub: Partial<SessionRuntime> = { name: "default" };
  // SAFETY: the folder routes only test `rt instanceof Response` and never read a member of the
  // runtime, so a stub with none of them is enough to stand for "resolved locally".
  const localRuntime = runtimeStub as SessionRuntime;

  /** A caller that resolves locally and whose gate says `denyAt` (or nothing). Records what was asked. */
  function caller(opts: { denyAt?: "read" | "write"; resolve?: Response } = {}) {
    const asked: string[] = [];
    const c: FolderRouteCaller = {
      gate: (level) => {
        asked.push(`gate:${level}`);
        return level === opts.denyAt ? new Response("read-only device", { status: 403 }) : null;
      },
      resolve: () => {
        asked.push("resolve");
        return Promise.resolve(opts.resolve ?? localRuntime);
      },
    };
    return { c, asked };
  }
  function get(): Request {
    return new Request("http://localhost/api/folders");
  }
  function star(payload: string): Request {
    return new Request("http://localhost/api/folders/star", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
  }
  async function storeWith(recent: string[]): Promise<{ store: FolderStore; dir: string }> {
    const dir = await mkdtemp(join(tmpdir(), "collie-folder-route-"));
    const store = new FolderStore({ stateDir: dir }, HOME);
    for (const f of recent.toReversed()) await store.recordRecent(f);
    return { store, dir };
  }
  async function read(res: Response | null): Promise<FoldersResponse> {
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    // SAFETY: a 200 from either folder route is `foldersBody`'s output, and `foldersBody` is typed
    // to return `FoldersResponse`.
    return (await res!.json()) as FoldersResponse;
  }

  test("a path that is neither route is not answered here", async () => {
    const { c, asked } = caller();
    expect(await serveFolderRoute(get(), "/api/launchers", c, undefined)).toBeNull();
    // A GET on the star path is not the star route either.
    expect(await serveFolderRoute(new Request("http://localhost/api/folders/star"), "/api/folders/star", c, undefined)).toBeNull();
    expect(asked).toEqual([]);
  });

  test("read: both lists and this machine's home, gated as a READ", async () => {
    const { store, dir } = await storeWith(["/srv/a", "/srv/b"]);
    try {
      await store.star("/srv/b", true);
      const { c, asked } = caller();
      expect(await read(await serveFolderRoute(get(), "/api/folders", c, store))).toEqual({
        recent: ["/srv/a"],
        favourites: ["/srv/b"],
        home: HOME,
      });
      expect(asked).toEqual(["gate:read", "resolve"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a read-only device can read the list", async () => {
    const { store, dir } = await storeWith(["/srv/a"]);
    try {
      const { c } = caller({ denyAt: "write" });
      expect((await read(await serveFolderRoute(get(), "/api/folders", c, store))).recent).toEqual(["/srv/a"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("star, then unstar: the answer is the new list, and the file says the same", async () => {
    const { store, dir } = await storeWith(["/srv/a", "/srv/b"]);
    try {
      const { c, asked } = caller();
      const starred = await read(await serveFolderRoute(star(JSON.stringify({ folder: "/srv/b", starred: true })), "/api/folders/star", c, store));
      expect(starred).toEqual({ recent: ["/srv/a"], favourites: ["/srv/b"], home: HOME });
      expect(asked).toEqual(["gate:write", "resolve"]);
      expect(await Bun.file(join(dir, "folders.json")).json()).toEqual({ recent: ["/srv/a"], favourites: ["/srv/b"] });

      const unstarred = await read(await serveFolderRoute(star(JSON.stringify({ folder: "/srv/b", starred: false })), "/api/folders/star", c, store));
      expect(unstarred).toEqual({ recent: ["/srv/b", "/srv/a"], favourites: [], home: HOME });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("refused: a read-only device — before the resolver, and nothing is written", async () => {
    const { store, dir } = await storeWith(["/srv/a"]);
    try {
      const before = await Bun.file(join(dir, "folders.json")).text();
      const { c, asked } = caller({ denyAt: "write" });
      const res = await serveFolderRoute(star(JSON.stringify({ folder: "/srv/a", starred: true })), "/api/folders/star", c, store);
      expect(res!.status).toBe(403);
      expect(asked).toEqual(["gate:write"]);
      expect(store.current().favourites).toEqual([]);
      expect(await Bun.file(join(dir, "folders.json")).text()).toBe(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the real write gate refuses a device the allowlist does not name, and lets it read", () => {
    // The gate the browser caller hands in is `guard(req, cfg, level)`; this is its answer for the
    // two levels the folder routes ask at, for a device that is read-only under the header gate.
    const c = cfg({ deviceHeader: "x-device-id", deviceAllowlist: ["phone"] });
    const headers = { host: "collie.ts.net", origin: "https://collie.ts.net", "x-device-id": "tablet" };
    expect(guard(new Request("http://collie.ts.net/api/folders/star", { method: "POST", headers }), c, "write")!.status).toBe(403);
    expect(guard(new Request("http://collie.ts.net/api/folders", { headers }), c, "read")).toBeNull();
  });

  test("refused: an unknown folder, as a coded 409, and nothing is written", async () => {
    const { store, dir } = await storeWith(["/srv/a"]);
    try {
      const { c } = caller();
      const res = await serveFolderRoute(star(JSON.stringify({ folder: "/etc", starred: true })), "/api/folders/star", c, store);
      expect(res!.status).toBe(409);
      expect(await res!.json()).toMatchObject({ code: "folders.unknown", detail: { folder: "/etc" } });
      expect(store.current()).toEqual({ recent: ["/srv/a"], favourites: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("refused: a thirteenth favourite, as a coded 409 naming the bound", async () => {
    const recent = Array.from({ length: MAX_FAVOURITES + 1 }, (_, i) => `/srv/p${i}`);
    const dir = await mkdtemp(join(tmpdir(), "collie-folder-route-"));
    try {
      const store = new FolderStore({ stateDir: dir }, HOME);
      const { c } = caller();
      // Record-and-star one at a time: Recent holds eight, so it has to be refilled as it goes.
      for (const f of recent.slice(0, MAX_FAVOURITES)) {
        await store.recordRecent(f);
        await store.star(f, true);
      }
      await store.recordRecent(recent[MAX_FAVOURITES]!);
      const res = await serveFolderRoute(star(JSON.stringify({ folder: recent[MAX_FAVOURITES], starred: true })), "/api/folders/star", c, store);
      expect(res!.status).toBe(409);
      expect(await res!.json()).toMatchObject({ code: "folders.favourites_full", detail: { max: MAX_FAVOURITES } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("refused: a bad body, as a plain 400, and nothing is written", async () => {
    const { store, dir } = await storeWith(["/srv/a"]);
    try {
      const { c } = caller();
      for (const payload of [
        "{ not json",
        JSON.stringify(null),
        JSON.stringify(["/srv/a"]),
        JSON.stringify({ folder: "/srv/a" }),
        JSON.stringify({ starred: true }),
        JSON.stringify({ folder: 7, starred: true }),
        JSON.stringify({ folder: "/srv/a", starred: "yes" }),
        JSON.stringify({ folder: "", starred: true }),
        JSON.stringify({ folder: `/${"a".repeat(MAX_FOLDER_CHARS)}`, starred: true }),
      ]) {
        const res = await serveFolderRoute(star(payload), "/api/folders/star", c, store);
        expect(res!.status).toBe(400);
      }
      expect(store.current()).toEqual({ recent: ["/srv/a"], favourites: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a ?host= call answered by the resolver is handed back untouched; this store is never read", async () => {
    // What a lead's resolver returns for a peer: the PEER's answer. The lead's own list must not leak
    // into it, and a star must not land in the lead's file.
    const { store, dir } = await storeWith(["/srv/lead-only"]);
    try {
      const peerAnswer = new Response(JSON.stringify({ recent: ["/peer/x"], favourites: [], home: "/home/p" }));
      const { c } = caller({ resolve: peerAnswer });
      expect(await serveFolderRoute(get(), "/api/folders", c, store)).toBe(peerAnswer);
      const peerStar = new Response("{}");
      const { c: c2 } = caller({ resolve: peerStar });
      expect(await serveFolderRoute(star(JSON.stringify({ folder: "/srv/lead-only", starred: true })), "/api/folders/star", c2, store)).toBe(peerStar);
      expect(store.current()).toEqual({ recent: ["/srv/lead-only"], favourites: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a bridge with no store answers both routes 404 — the shape a phone reads as 'no list'", async () => {
    const { c } = caller();
    expect((await serveFolderRoute(get(), "/api/folders", c, undefined))!.status).toBe(404);
    expect((await serveFolderRoute(star(JSON.stringify({ folder: "/a", starred: true })), "/api/folders/star", c, undefined))!.status).toBe(404);
  });

  test("the star body parser takes one bounded folder string and one boolean", () => {
    expect(parseStarFolderRequest({ folder: "/srv/a", starred: false })).toEqual({ folder: "/srv/a", starred: false });
    // Extra keys are ignored rather than refused.
    expect(parseStarFolderRequest({ folder: "/srv/a", starred: true, label: "x" })).toEqual({ folder: "/srv/a", starred: true });
    expect(parseStarFolderRequest(undefined)).toBeNull();
    expect(parseStarFolderRequest({ folder: "/srv/a", starred: 1 })).toBeNull();
  });

  test("foldersBody never carries more than the two lists and home", async () => {
    const { store, dir } = await storeWith(["/srv/a"]);
    try {
      expect(Object.keys(foldersBody(store)).toSorted()).toEqual(["favourites", "home", "recent"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the session dispatch reaches the folder routes through this one function", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // Wired once, inside serveSessionRoute, so a crew peer's dispatch reaches it too (§5).
    expect([...src.matchAll(/await serveFolderRoute\(req, pathname, caller, folders, folderBrowse\)/g)]).toHaveLength(1);
    // And the create is handed the same store, so a peer records into its OWN list.
    expect(src).toContain("return createWorkspace(rt.herdr, rt.engine, req, caller.audit, caller.device(), rt.name, folders, await sessionFolderOf(rt.name), { receipts: launchReceipts });");
    // A launch reads the same session folder, so both creates from the dashboard open in one place.
    expect(src).toContain("sessionFolder: await sessionFolderOf(rt.name),");
  });
});

describe("GET /api/cache-rules — the catalog behind every cache chip", () => {
  test("answers every shipped rule with its source and its date", async () => {
    const res = await cacheRulesRoute(() => Promise.resolve([]), null, null);
    expect(res.status).toBe(200);
    // SAFETY: `cacheRulesRoute` is the only writer of this body (this test calls it directly, two
    // lines up), so the shape it satisfies itself with (`CacheRulesResponse`) is what comes back.
    const body = (await res.json()) as CacheRulesResponse;
    expect(body.rules.map((r) => r.id)).toContain("claude.subscription");
    const claude = body.rules.find((r) => r.id === "claude.subscription");
    expect(claude?.ttlSeconds).toBe(3600);
    expect(claude?.confidence).toBe("documented");
    expect(claude?.retrievedAt).toBe("2026-08-24");
    expect(claude?.sourceUrl).toBe("https://code.claude.com/docs/en/prompt-caching");
    expect(claude?.overridden).toBeUndefined();
    // No shipped rule may reach the sheet without a page and a date behind it (ADR 0041).
    for (const rule of body.rules) {
      expect(rule.sourceUrl).not.toBe("");
      expect(rule.retrievedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test("marks an overridden rule with the OPERATOR's own url and date, not the vendor's", async () => {
    const res = await cacheRulesRoute(
      () =>
        Promise.resolve([
          {
            ruleId: "claude.api",
            ttlSeconds: 3600,
            sourceUrl: "https://our.gateway.invalid/notes",
            retrieved: "2026-09-12",
            note: "our gateway sends ttl 1h",
          },
        ]),
      null,
      null,
    );
    // SAFETY: as above — this test is the only caller, so the body is the one this route composed.
    const body = (await res.json()) as CacheRulesResponse;
    const row = body.rules.find((r) => r.id === "claude.api");
    expect(row?.ttlSeconds).toBe(300);
    expect(row?.overridden).toEqual({
      ttlSeconds: 3600,
      sourceUrl: "https://our.gateway.invalid/notes",
      retrieved: "2026-09-12",
      note: "our gateway sends ttl 1h",
    });
  });

  test("answers 304 with the ETag and no body when the phone already has it", async () => {
    const first = await cacheRulesRoute(() => Promise.resolve([]), null, null);
    const etag = first.headers.get("etag");
    expect(etag).not.toBeNull();
    const again = await cacheRulesRoute(() => Promise.resolve([]), null, etag);
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
    expect(await again.text()).toBe("");
  });

  test("the ETag moves when an override moves a number", async () => {
    const plain = await cacheRulesRoute(() => Promise.resolve([]), null, null);
    const moved = await cacheRulesRoute(
      () =>
        Promise.resolve([
          { ruleId: "codex.api", ttlSeconds: 1800, sourceUrl: "https://x.invalid", retrieved: "2026-09-13" },
        ]),
      null,
      null,
    );
    expect(moved.headers.get("etag")).not.toBe(plain.headers.get("etag"));
  });
});

// ── GET /api/blobs/<hash> ────────────────────────────────────────────────────
// The route in full, against a real blob store on disk: every branch a phone can reach. It takes
// its roots as an argument for exactly this reason — `Bun.serve` cannot be stood up under
// `bun test` (CLAUDE.md), so the handler is what is exercised rather than a re-implementation.

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

/** A pi-shaped `sessions/` root with a sibling `blobs/`, which is where a blob is looked for. */
async function blobStore(): Promise<{ sessions: string; blobs: string; base: string }> {
  const base = await mkdtemp(join(tmpdir(), "collie-blob-route-"));
  const sessions = join(base, "sessions");
  const blobs = join(base, "blobs");
  await mkdir(sessions, { recursive: true });
  await mkdir(blobs, { recursive: true });
  return { sessions, blobs, base };
}

describe("GET /api/blobs/<hash> — one content-addressed image, off the disk that holds it", () => {
  const hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  test("a name that is not a 64-hex digest is refused before any path exists", async () => {
    const { sessions, base } = await blobStore();
    for (const bad of ["not-a-hash", "1234", "../../etc/passwd", `${hash}x`]) {
      const res = await blobRoute(bad, [sessions]);
      expect(res.status).toBe(400);
    }
    await rm(base, { recursive: true, force: true });
  });

  test("a well-formed hash nothing holds is a 404 — the same answer containment failure gives", async () => {
    const { sessions, base } = await blobStore();
    const res = await blobRoute(hash, [sessions]);
    expect(res.status).toBe(404);
    await rm(base, { recursive: true, force: true });
  });

  test("a blob over BLOB_MAX_BYTES is a 413, not a stalled download", async () => {
    const { sessions, blobs, base } = await blobStore();
    const path = join(blobs, hash);
    await writeFile(path, "");
    // Sparse, so the test costs no 16 MiB of bytes to prove the cap is on the SIZE.
    await truncate(path, BLOB_MAX_BYTES + 1);
    const res = await blobRoute(hash, [sessions]);
    expect(res.status).toBe(413);
    expect(await res.text()).toContain("too large");
    await rm(base, { recursive: true, force: true });
  });

  test("a png answers 200 with its sniffed type, private no-store, and no ETag", async () => {
    const { sessions, blobs, base } = await blobStore();
    await Bun.write(join(blobs, hash), PNG_HEAD);
    const res = await blobRoute(hash, [sessions]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    // Session content: the browser's HTTP cache survives the phone's wipe, so nothing keeps it.
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // No validator: with nothing stored, no browser has one to send back.
    expect(res.headers.get("etag")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG_HEAD);
    await rm(base, { recursive: true, force: true });
  });

  test("a jpeg is sniffed from its own bytes — the file has no extension to guess from", async () => {
    const { sessions, blobs, base } = await blobStore();
    await Bun.write(join(blobs, hash), JPEG_HEAD);
    const res = await blobRoute(hash, [sessions]);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    await rm(base, { recursive: true, force: true });
  });

  test("the magic table names what it knows and guesses at nothing else", () => {
    expect(sniffBlobType(PNG_HEAD)).toBe("image/png");
    expect(sniffBlobType(JPEG_HEAD)).toBe("image/jpeg");
    expect(sniffBlobType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBe("image/gif");
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(sniffBlobType(webp)).toBe("image/webp");
    // RIFF without WEBP at offset 8 is some other RIFF container, not a picture.
    const riff = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]);
    expect(sniffBlobType(riff)).toBe("application/octet-stream");
    expect(sniffBlobType(new Uint8Array([1, 2, 3, 4]))).toBe("application/octet-stream");
  });

  // THE GATE, pinned at the registration site. A blob is a picture the pane text already refers to,
  // so it is a READ: a read-only device and a paired one both pass, exactly as they do for the pane
  // read and for `history`. `guard`'s own read/write behaviour is asserted above; what this pins is
  // that the route asks for the read tier and resolves through the host gate, so a `?host=` blob is
  // fetched from the member whose journal named it rather than off the lead's own disk.
  test("the route is gated as a READ and resolves through the host gate", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const start = src.indexOf("const blobMatch = pathname.match(BLOB_ROUTE);");
    expect(start).toBeGreaterThan(0);
    const block = src.slice(start, src.indexOf("\n    }", start));
    expect(block).toContain('caller.gate("read")');
    expect(block).not.toContain('caller.gate("write")');
    expect(block).toContain("await caller.resolve()");
  });
});

// ── THE CREW'S RUN (M16/04) ─────────────────────────────────────────────────
// The peer legs and the peers-only retry, both decided by the pure verdict and both read off what
// the sweep banked. This route dials nobody, and a peers-only start spawns nothing here.

describe("update status peers — the legs of a crew-wide run", () => {
  test("update status peers ride the run record BOTH surfaces already poll, from one composer", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // ONE composer, and both readers take it. The band reads the snapshot's `update`; the Updates
    // page reads `GET /api/update/check`. Two compositions would be two objects that could disagree
    // about the same run.
    expect(src).toContain("update: updateStatusWithPeers(),");
    expect(src).toContain("...updateStatusWithPeers(), preflight: report");
    // From the queue the sweep folds, never from a dial: `updatePeers()` is a read of banked state,
    // exactly as `updateRows()` is.
    const at = src.indexOf("function updateStatusWithPeers()");
    const composer = src.slice(at, at + 3400);
    expect(composer).toContain("opts.crewLead?.updatePeers() ?? []");
    expect(composer).toContain("return { ...status, run: { ...status.run, ...crewState } };");
    // §20's one clock (M20/01), on the same composer and never a second one.
    expect(composer).toContain("opts.crewLead?.updateSettledAt() ?? null");
    // M20/09: a peers-only run has no local record, so the legs ride the STATUS instead of being
    // dropped. The guard that dropped them is gone, and nothing has taken its place.
    expect(composer).toContain("return { ...status, ...statusState };");
    expect(composer).not.toContain("status.run === null || legs.length === 0");
    expect(composer).not.toContain("sweep(");
    // M20/01, after review: the legs outlive their run, so the composer names the run they describe
    // before it attaches them to the run on screen.
    expect(composer).toContain("opts.crewLead?.updateLegsRun() !== status.run.runId");
    // And after counsel: legs from another run FALL to the top level, they are not discarded. A local
    // update leaves a `done` record behind, so the commonest peers-only run there is — "Retry crew
    // update" after an update — has a different run id and would otherwise be invisible for its whole
    // life, which is spec 09's bug wearing spec 01's guard.
    expect(composer).toContain("!== status.run.runId) return { ...status, ...statusState };");
    expect(composer).not.toContain("!== status.run.runId) return status;");
    // M32: legs that ride the STATUS carry their run's target, so the phone can tell a peers-only
    // run (target = this lead's version) from a full run whose record has not landed yet. Never on
    // the run record, whose own `to` says it.
    expect(composer).toContain("opts.crewLead?.updateLegsTo() ?? null");
    expect(composer).toContain("{ ...crewState, peersTo: legsTo }");
    expect(composer).toContain("return { ...status, run: { ...status.run, ...crewState } };");
    // And there is still no fourth endpoint with a fifth shape.
    expect(src).not.toContain('"/api/update/status"');
  });

  test("retry crew update: a peers-only run has peer legs only and never touches a current lead", () => {
    const current = "1.5.0";
    const behind: CrewUpdateRow = { name: "desk", version: "1.4.1", verdict: "green", reasons: [], asOf: 1 };
    const state = {
      current,
      // A current lead has nothing above it to take. That is exactly when "Retry crew update" is the
      // page's one action, and exactly when an ordinary start would refuse with `none_available`.
      latest: current,
      majorAvailable: null,
      run: null,
      lockHeld: false,
      preflight: { schema: 1, verdict: "green" as const, checks: [] },
      crew: [behind],
    };
    const verdict = updateStartVerdict({ confirm: true, target: null, major: false, peersOnly: true }, state);
    expect(verdict).toEqual({ kind: "peers", to: current });

    // Nothing to level ⇒ nothing to start. The button is not offered here, and the route refuses it.
    const levelled: CrewUpdateRow = { ...behind, version: current };
    expect(
      updateStartVerdict({ confirm: true, target: null, major: false, peersOnly: true }, { ...state, crew: [levelled] }),
    ).toMatchObject({ kind: "refuse", status: 409 });

    // A member that rolled back is the other half of the case, read off the legs, for as long as the
    // census does not show it level. `attic` has no census row, so nobody knows its version.
    expect(
      updateStartVerdict(
        { confirm: true, target: null, major: false, peersOnly: true },
        { ...state, crew: [levelled], peers: [{ name: "attic", state: "rolled-back" }] },
      ),
    ).toEqual({ kind: "peers", to: current });

    // And once the census shows the member that rolled back at the lead's version, its old leg is
    // no longer something to retry: the legs outlive their run, and a member that levelled itself
    // afterwards must not keep a retry alive.
    expect(
      updateStartVerdict(
        { confirm: true, target: null, major: false, peersOnly: true },
        { ...state, crew: [levelled], peers: [{ name: "desk", state: "rolled-back" }] },
      ),
    ).toMatchObject({ kind: "refuse", status: 409 });
  });

  test("retry crew update: one confirm still covers the crew, so a red member refuses it", () => {
    const red: CrewUpdateRow = {
      name: "desk",
      version: "1.4.1",
      verdict: "red",
      reasons: ["less than 200 MB free on /"],
      asOf: 1,
    };
    const verdict = updateStartVerdict(
      { confirm: true, target: null, major: false, peersOnly: true },
      {
        current: "1.5.0",
        latest: "1.5.0",
        majorAvailable: null,
        run: null,
        lockHeld: false,
        preflight: { schema: 1, verdict: "green", checks: [] },
        crew: [red],
      },
    );
    expect(verdict).toMatchObject({ kind: "refuse", status: 412 });
  });

  test("retry crew update: a confirm is still required, and a run in flight still refuses", () => {
    const state = {
      current: "1.5.0",
      latest: "1.5.0",
      majorAvailable: null,
      run: null,
      lockHeld: true,
      preflight: { schema: 1, verdict: "green" as const, checks: [] },
      crew: [],
    };
    expect(
      updateStartVerdict({ confirm: false, target: null, major: false, peersOnly: true }, state),
    ).toMatchObject({ kind: "refuse", status: 400 });
    expect(
      updateStartVerdict({ confirm: true, target: null, major: false, peersOnly: true }, state),
    ).toMatchObject({ kind: "refuse", status: 409 });
  });

  test("the run id is minted once per confirm, on the server, and rides both legs of the start", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    const handler = src.slice(updateAt, src.indexOf("\n      }\n", updateAt));
    expect(handler).toContain("const runId = action.newRunId();");
    expect(handler).toContain("action.beginCrewRun?.({ runId, to: verdict.to })");
    // A peers-only run starts no updater on this machine.
    const peersBranch = handler.slice(handler.indexOf('if (verdict.kind === "peers")'));
    expect(peersBranch.slice(0, peersBranch.indexOf("return json"))).not.toContain("action.start");
  });

  test("the verdict reads the build this process answers the crew with, and a refusal queues no leg", () => {
    // `status.current` is `package.json`'s plain version and never says `-dev`; `opts.version` is the
    // build the crew reads. A development build refuses as `update.dev_lead` (2026-11-09), and the
    // refusal returns before the run id is minted or any crew run begins.
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    const handler = src.slice(updateAt, src.indexOf("\n      }\n", updateAt));
    expect(handler).toContain("build: opts.version,");
    const refusedAt = handler.indexOf('if (verdict.kind === "refuse")');
    expect(refusedAt).toBeGreaterThan(0);
    expect(refusedAt).toBeLessThan(handler.indexOf("action.newRunId()"));
    expect(refusedAt).toBeLessThan(handler.indexOf("action.beginCrewRun?."));
  });

  test("both 202s carry the id this confirm minted, beside the record read before the start", () => {
    // `run` in the 202 is `status.run`, read BEFORE the start: on a lead that has updated before it is
    // the LAST run's record, and the new run writes its own a beat later. So the new run's id travels
    // on its own, or the phone keys its claim on the old record and shows its Done (2026-09-26).
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    const updateAt = src.indexOf('if (pathname === "/api/update" && req.method === "POST")');
    const handler = src.slice(updateAt, src.indexOf("\n      }\n", updateAt));
    const accepted = [...handler.matchAll(/return json\(\s*(\{[^}]*\})/g)].map((m) => m[1] ?? "");
    expect(accepted).toHaveLength(2);
    for (const body of accepted) {
      // The start's own 202 names the begun run's record once it is on disk (`awaitStartedRun`, R4),
      // and only a record carrying this confirm's id; else the record read before the start.
      expect(body).toMatch(/run: (begun \?\? )?status\.run \?\? null/);
      expect(body).toMatch(/\brunId\b/);
    }
  });
});

describe("hasSplitUrl — is a URL cut by the pane's column edge?", () => {
  test("a URL running to the end of a row is a split", () => {
    expect(
      hasSplitUrl("$ gcloud auth login --no-launch-browser\n    https://accounts.google.com/o/oauth2/auth?client_id=1&scope=x\n&response_type=code"),
    ).toBe(true);
  });

  test("Herdr's CR row terminator does not hide the split", () => {
    // A row that ends `…&s\r` is the shape a real read hands over; without the CR the gate would
    // never fire on the pane this exists for.
    expect(hasSplitUrl("\u001b[36mhttps://a.dev/x?y=1\u001b[0m\r\nnext")).toBe(true);
  });

  test("styling does not hide the split", () => {
    expect(hasSplitUrl("\u001b[34mhttps://a.dev/x?y=1\u001b[0m\n\u001b[34m&z=2\u001b[0m")).toBe(true);
  });

  test("a URL with nothing that could continue it is not worth the read", () => {
    // The last row, a blank row, an indented row, a padded URL row: the client repairs none of them,
    // so the gate must not pay for a read on them either.
    expect(hasSplitUrl("done\nhttps://a.dev/x?y=1")).toBe(false);
    expect(hasSplitUrl("https://a.dev/x?y=1\n\nnext")).toBe(false);
    expect(hasSplitUrl("https://a.dev/x?y=1\r\n  indented")).toBe(false);
    expect(hasSplitUrl("https://a.dev/x?y=1   \nnext")).toBe(false);
  });

  test("a URL that ends with prose after it is not a split", () => {
    expect(hasSplitUrl("open https://a.dev/x then")).toBe(false);
    expect(hasSplitUrl("https://a.dev/x, and more")).toBe(false);
  });

  test("no URL at all is not a split", () => {
    expect(hasSplitUrl("$ echo hello\nworld")).toBe(false);
  });
});

describe("readPane — the logical read is asked for only when it can repair something", () => {
  /** A pane read that answers with `grid`, and remembers whether the logical read was reached. */
  function paneStub(grid: string, logical: string) {
    let logicalReads = 0;
    const stub: Partial<MuxAdapter> = {
      mux: "herdr",
      readGrid: (paneId: string) => Promise.resolve(muxOk({ paneId, text: grid, truncated: false, revision: 7 })),
      readLogicalText: () => {
        logicalReads += 1;
        return Promise.resolve(muxOk(logical));
      },
    };
    // SAFETY: `readPane` reaches `mux` for its error text and these two reads, all present above.
    const adapter = stub as MuxAdapter;
    return { adapter, reads: () => logicalReads };
  }

  const get = (paneId: string) =>
    new Request(`http://x/api/pane/${encodeURIComponent(paneId)}`);
  const url = new URL("http://x/api/pane/w1:p1");

  test("a grid with no split URL is served from the grid alone", async () => {
    const { adapter, reads } = paneStub("$ echo hi\nhi", "unused");
    const res = await readPane(adapter, cfg(), "w1:p1", url, get("w1:p1"));
    // SAFETY: the bridge's own JSON, served by the call above.
    const body = (await res.json()) as PaneReadResponse;
    expect(reads()).toBe(0);
    expect(body.logicalText).toBeUndefined();
    expect(body.text).toBe("$ echo hi\nhi");
  });

  test("a split URL brings the logical text in, with its styling stripped", async () => {
    const grid = "run:\n\u001b[36mhttps://a.dev/auth?client=1&s\u001b[0m\ntate=y then";
    const logical = "\u001b[36mrun:\nhttps://a.dev/auth?client=1&state=y then\u001b[0m";
    const { adapter, reads } = paneStub(grid, logical);
    const res = await readPane(adapter, cfg(), "w1:p1", url, get("w1:p1"));
    // SAFETY: the bridge's own JSON, served by the call above.
    const body = (await res.json()) as PaneReadResponse;
    expect(reads()).toBe(1);
    expect(body.logicalText).toBe("run:\nhttps://a.dev/auth?client=1&state=y then");
    // The mirror keeps its own rows, styling and all — only the hrefs are repaired downstream.
    expect(body.text).toBe(grid);
  });

  test("?logical=0 keeps the default: omitted without a split URL, SGR-stripped with one", async () => {
    const url0 = new URL("http://x/api/pane/w1:p1?logical=0");
    const req0 = new Request(url0);
    const plain = paneStub("$ echo hi\nhi", "unused");
    const resPlain = await readPane(plain.adapter, cfg(), "w1:p1", url0, req0);
    // SAFETY: the bridge's own JSON, served by the call above.
    const bodyPlain = (await resPlain.json()) as PaneReadResponse;
    expect(plain.reads()).toBe(0);
    expect(bodyPlain.logicalText).toBeUndefined();

    const grid = "run:\n\u001b[36mhttps://a.dev/auth?client=1&s\u001b[0m\ntate=y then";
    const logical = "\u001b[36mrun:\nhttps://a.dev/auth?client=1&state=y then\u001b[0m";
    const split = paneStub(grid, logical);
    const resSplit = await readPane(split.adapter, cfg(), "w1:p1", url0, req0);
    // SAFETY: the bridge's own JSON, served by the call above.
    const bodySplit = (await resSplit.json()) as PaneReadResponse;
    expect(split.reads()).toBe(1);
    expect(bodySplit.logicalText).toBe("run:\nhttps://a.dev/auth?client=1&state=y then");
  });

  test("?logical=1 always populates logicalText and keeps SGR styling even without a split URL", async () => {
    const grid = "\u001b[32m$ echo hello world\u001b[0m\nhello \nworld";
    const logical = "\u001b[32m$ echo hello world\u001b[0m\n\u001b[1mhello world\u001b[0m";
    const { adapter, reads } = paneStub(grid, logical);
    const logicalUrl = new URL("http://x/api/pane/w1:p1?logical=1");
    const res = await readPane(adapter, cfg(), "w1:p1", logicalUrl, new Request(logicalUrl));
    // SAFETY: the bridge's own JSON, served by the call above.
    const body = (await res.json()) as PaneReadResponse;
    expect(reads()).toBe(1);
    expect(body.logicalText).toBe(logical);
    expect(body.text).toBe(grid);

    const etag = res.headers.get("etag");
    expect(etag).toBeTruthy();
    const res304 = await readPane(
      adapter,
      cfg(),
      "w1:p1",
      logicalUrl,
      new Request(logicalUrl, { headers: { "if-none-match": etag ?? "" } }),
    );
    expect(res304.status).toBe(304);
    expect(res304.headers.get("etag")).toBe(etag);
  });

  test("?logical=1 leaves logicalText absent when the multiplexer has no readLogicalText", async () => {
    const stub: Partial<MuxAdapter> = {
      mux: "tmux",
      readGrid: (paneId: string) =>
        Promise.resolve(muxOk({ paneId, text: "$ echo hi\nhi", truncated: false, revision: 7 })),
    };
    // SAFETY: `readPane` only reaches `mux`, `readGrid` and optional `readLogicalText`.
    const adapter = stub as MuxAdapter;
    const logicalUrl = new URL("http://x/api/pane/w1:p1?logical=1");
    const res = await readPane(adapter, cfg(), "w1:p1", logicalUrl, new Request(logicalUrl));
    // SAFETY: the bridge's own JSON, served by the call above.
    const body = (await res.json()) as PaneReadResponse;
    expect(body.logicalText).toBeUndefined();
    expect("logicalText" in body).toBe(false);
  });

  test("?logical=1 with redaction masks a secret split mid-token by SGR escapes while keeping colour", async () => {
    const keyTail = "PLACEHOLDER00000";
    const splitAws = `AWS_ACCESS_KEY_ID=AKIA\u001b[31m${keyTail}\u001b[0m`;
    const splitSk = `sk-proj-\u001b[32m${"1234567890".repeat(2)}\u001b[0m`;
    const logical = `${splitAws}\n${splitSk}`;
    const { adapter } = paneStub("$ env\n", logical);
    const logicalUrl = new URL("http://x/api/pane/w1:p1?logical=1");
    const res = await readPane(adapter, { ...cfg(), redact: true }, "w1:p1", logicalUrl, new Request(logicalUrl));
    // SAFETY: the bridge's own JSON, served by the call above.
    const body = (await res.json()) as PaneReadResponse;
    expect(body.logicalText).toBe(
      `AWS_ACCESS_KEY_ID=AKIA\u001b[31m${"•".repeat(16)}\u001b[0m\nsk-p${"•".repeat(4)}\u001b[32m${"•".repeat(20)}\u001b[0m`,
    );
    expect(body.logicalText).not.toContain(keyTail);
    expect(body.logicalText).not.toContain("1234567890");
  });
});

describe("the state engine's blocked hint reaches the pane's recent reads (herdr-core history reads hold keys)", () => {
  test("a pane the engine reads as blocked passes hint.blocked to the mirror read and the binding read; a working pane passes none", async () => {
    // The engine lifts pi to `blocked` from the screen's ask while herdr-core reports `working`.
    const engine = { current: () => ({ agents: [{ paneId: "w1:p1", status: "blocked" as const }, { paneId: "w1:p2", status: "working" as const }] }) };
    const requests: Array<[string, MuxGridRequest]> = [];
    const stub: Partial<MuxAdapter> = {
      mux: "herdr-core",
      readGrid: (paneId: string, request: MuxGridRequest) => {
        requests.push([paneId, request]);
        return Promise.resolve(muxOk({ paneId, text: "Allow edit to src/x.ts?\n1. Yes\n2. No", truncated: true, revision: 3 }));
      },
      writeKeys: () => Promise.resolve(muxAck()),
    };
    // SAFETY: readPane and keysPane reach `mux`, `readGrid` and the key write, all present above.
    const adapter = stub as MuxAdapter;
    expect(paneReadHint(engine, "w1:p1")).toEqual({ blocked: true });
    expect(paneReadHint(engine, "w1:p2")).toBeUndefined();
    expect(paneReadHint(engine, "w9:p9")).toBeUndefined();
    const get = (paneId: string) => readPane(adapter, cfg(), paneId, new URL(`http://x/api/pane/${paneId}`), new Request(`http://x/api/pane/${paneId}`), paneReadHint(engine, paneId));
    expect((await get("w1:p1")).status).toBe(200);
    expect((await get("w1:p2")).status).toBe(200);
    const keys = new Request("http://x/api/pane/w1:p1/keys", { method: "POST", body: JSON.stringify({ keys: ["1"], expected_prompt: "Allow edit to src/x.ts?" }) });
    await keysPane(adapter, cfg(), "w1:p1", keys, new AuditLog(() => undefined), "phone", "default", paneReadHint(engine, "w1:p1"));
    expect(requests.map(([paneId, request]) => [paneId, request.scope, request.hint])).toEqual([
      ["w1:p1", "recent", { blocked: true }],
      ["w1:p2", "recent", undefined],
      ["w1:p1", "recent", { blocked: true }],
    ]);
    expect("hint" in (requests[1]?.[1] ?? {})).toBe(false);
  });
});

describe("a pane that stopped on an error is no question (PR 787)", () => {
  test("it gets no blocked hint, so Load older reads its history; a plain blocked and a lifted ask still get one", () => {
    const engine = {
      current: () => ({
        agents: [
          { paneId: "w1:p1", status: "blocked" as const, blockedBy: "error" as const },
          { paneId: "w1:p2", status: "blocked" as const },
        ],
      }),
    };
    expect(paneReadHint(engine, "w1:p1")).toBeUndefined();
    expect(paneReadHint(engine, "w1:p2")).toEqual({ blocked: true });
  });
});

describe("the read's purpose: the mirror's poll, or Load older (M79 spec 01)", () => {
  test("`?purpose=older` reaches the adapter as purpose older with its note on the body; any other read carries no purpose and no note", async () => {
    const requests: MuxGridRequest[] = [];
    const stub: Partial<MuxAdapter> = {
      mux: "herdr-core",
      readGrid: (paneId: string, request: MuxGridRequest) => {
        requests.push(request);
        const grid = { paneId, text: "$ ls", truncated: true, revision: 3 };
        return Promise.resolve(muxOk(request.purpose === "older" ? { ...grid, olderNote: "wait" } : grid));
      },
      writeKeys: () => Promise.resolve(muxAck()),
    };
    // SAFETY: readPane and keysPane reach `mux`, `readGrid` and the key write, all present above.
    const adapter = stub as MuxAdapter;
    const read = async (query: string) => {
      const res = await readPane(adapter, cfg(), "w1:p1", new URL(`http://x/api/pane/w1:p1${query}`), new Request(`http://x/api/pane/w1:p1${query}`));
      // SAFETY: the bridge's own JSON, served by the call above.
      return (await res.json()) as PaneReadResponse;
    };
    const older = await read("?lines=1000&purpose=older");
    const poll = await read("?lines=1000");
    const other = await read("?lines=1000&purpose=history");
    const keys = new Request("http://x/api/pane/w1:p1/keys", { method: "POST", body: JSON.stringify({ keys: ["1"], expected_prompt: "$ ls" }) });
    await keysPane(adapter, cfg(), "w1:p1", keys, new AuditLog(() => undefined), "phone", "default");
    expect(requests.map((request) => request.purpose)).toEqual(["older", undefined, undefined, undefined]);
    expect(requests.slice(1).every((request) => !("purpose" in request))).toBe(true);
    expect(older.olderNote).toBe("wait");
    expect("olderNote" in poll).toBe(false);
    expect("olderNote" in other).toBe(false);
  });
});

// ── The hot intent after an input (state-engine.ts § noteInput) ─────────────────────────────────
//
// Herdr announces nothing when an agent reports its session, so a bridge relaxed to its 12 s idle
// tick saw a Codex session, reported on the first prompt, up to one tick late. A landed input now
// puts the engine that owns the pane into its fast cadence for a bounded count of polls.
describe("an input written to a pane makes its engine hot", () => {
  test("isPaneInput names the two input routes, as POSTs, and nothing else", () => {
    expect(isPaneInput("/api/pane/w1%3Ap1/reply", "POST")).toBe(true);
    expect(isPaneInput("/api/pane/w1%3Ap1/keys", "POST")).toBe(true);
    expect(isPaneInput("/api/pane/w1%3Ap1/reply", "GET")).toBe(false);
    for (const action of ["upload", "close", "rename", "focus", "history", "chat", "changes", "files"]) {
      expect(isPaneInput(`/api/pane/w1%3Ap1/${action}`, "POST")).toBe(false);
    }
    expect(isPaneInput("/api/pane/w1%3Ap1", "POST")).toBe(false);
    expect(isPaneInput("/api/tab/w1%3At1/close", "POST")).toBe(false);
  });

  // A pane launched on desk stayed a shell on the phone for up to 12 s (2026-10-14): the lead's
  // sweep of the member rode a cold engine, and only inputs warmed it.
  test("isTopologyWrite names the launch, create, close and rename routes, as POSTs, and nothing else", () => {
    for (const path of ["/api/launch", "/api/workspace", "/api/worktree", "/api/tab", "/api/tab/w1%3At1/close", "/api/tab/w1%3At1/rename"]) {
      expect(isTopologyWrite(path, "POST")).toBe(true);
    }
    expect(isTopologyWrite("/api/pane/w1%3Ap1/close", "POST")).toBe(true);
    expect(isTopologyWrite("/api/pane/w1%3Ap1/rename", "POST")).toBe(true);
    // A walky talky switch set on a member buys the same hot spell (M89 spec 04).
    expect(isTopologyWrite("/api/walky/off", "POST")).toBe(true);
    expect(isTopologyWrite("/api/launch", "GET")).toBe(false);
    expect(isTopologyWrite("/api/worktree/plan", "GET")).toBe(false);
    for (const path of ["/api/launch/recent/clear", "/api/launch/check", "/api/launchers", "/api/folders/star", "/api/pane/w1%3Ap1/reply", "/api/pane/w1%3Ap1/focus", "/api/pane/w1%3Ap1/upload"]) {
      expect(isTopologyWrite(path, "POST")).toBe(false);
    }
  });

  // Issue 740: the Cancel or Dismiss on a crew member's queued row rides the pane route. Only a DELETE
  // ends a held send; any other method at `held` is answered 405 by the pane block.
  test("isHeldCancel takes a DELETE at a pane's held route and nothing else", () => {
    expect(isHeldCancel("/api/pane/w1%3Ap1/held", "DELETE")).toBe(true);
    for (const method of ["GET", "HEAD", "POST", "PUT"]) expect(isHeldCancel("/api/pane/w1%3Ap1/held", method)).toBe(false);
    expect(isHeldCancel("/api/pane/w1%3Ap1/held/req00001", "DELETE")).toBe(false);
    expect(isHeldCancel("/api/pane/w1%3Ap1", "DELETE")).toBe(false);
    expect(isHeldCancel("/api/pane/w1%3Ap1/pins", "DELETE")).toBe(false);
    expect(isHeldCancel("/api/send/req00001", "DELETE")).toBe(false);
    // The gate asks for an authorised device on every method at `held`, a GET included.
    expect(paneGateLevel("held", "GET")).toBe("write");
    expect(paneGateLevel("held", "DELETE")).toBe("write");
  });

  test("afterPaneInput tells the engine only when the write landed, and hands the response back", () => {
    let noted = 0;
    const engine = { noteInput: () => void noted++ };
    const ok = new Response("{}", { status: 200 });
    expect(afterPaneInput(engine, ok)).toBe(ok);
    expect(noted).toBe(1);
    for (const status of [400, 403, 404, 409, 502]) afterPaneInput(engine, new Response("{}", { status }));
    expect(noted).toBe(1);
  });

  test("the reply and keys routes, and the lead's forward of them, all pass through it", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // On the owning host: the browser's request and a member's crew dispatch share this block.
    expect(src).toContain("return afterPaneInput(rt.engine, await replyPane(");
    expect(src).toContain("return afterPaneInput(rt.engine, await keysPane(");
    // On the lead: the forward's answer, so the lead's sweep follows the member it typed into.
    // An ask answer counts too (M56 spec 12): the hold it ends on a member must leave the phone on the next sweep.
    expect(src).toContain("const input = isPaneInput(pathname, req.method) || isTopologyWrite(pathname, req.method) || (ASK_ROUTE.test(pathname) && req.method === \"POST\");");
    expect(src).toContain("return input && own !== undefined ? afterPaneInput(own, forwarded) : forwarded;");
    expect([...src.matchAll(/afterPaneInput\(/g)]).toHaveLength(4); // the definition and three calls
  });
});

// M46 spec 05: the response headers every answer carries, and the blob cache rule.
describe("security headers on the app shell", () => {
  async function shell() {
    const dir = await mkdtemp(join(tmpdir(), "collie-shell-"));
    await writeFile(join(dir, "index.html"), "<!doctype html><title>x</title>");
    const res = await serveStatic("/", null, dir);
    await rm(dir, { recursive: true, force: true });
    return res;
  }

  test("Permissions-Policy denies the unused features and keeps microphone=(self)", async () => {
    const policy = (await shell()).headers.get("permissions-policy") ?? "";
    expect(policy).toContain("microphone=(self)");
    for (const denied of ["camera=()", "geolocation=()", "payment=()", "usb=()"]) {
      expect(policy).toContain(denied);
    }
  });

  test("the CSP adds object-src 'none' and form-action 'self' and keeps the rest", async () => {
    const csp = (await shell()).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
  });

  test("Strict-Transport-Security is absent over plain HTTP", async () => {
    const handler = withHsts(async () => new Response("ok"));
    const res = await handler(new Request("http://lodge:8788/"));
    expect(res.headers.get("strict-transport-security")).toBeNull();
  });

  test("Strict-Transport-Security is sent when x-forwarded-proto says https", async () => {
    const handler = withHsts(async () => new Response("ok"));
    const res = await handler(new Request("http://127.0.0.1:8788/", { headers: { "x-forwarded-proto": "https" } }));
    expect(res.headers.get("strict-transport-security")).toBe("max-age=63072000");
  });

  test("Strict-Transport-Security is sent on a TLS listener's own https URL", async () => {
    const handler = withHsts(async () => new Response("ok"));
    const res = await handler(new Request("https://collie.example/"));
    expect(res.headers.get("strict-transport-security")).toBe("max-age=63072000");
    expect(arrivedOverHttps(new Request("http://collie.example/", { headers: { "x-forwarded-proto": "http" } }))).toBe(false);
  });
});

// M46 spec 05: the POST /api/pair outer brake. The route itself needs Bun.serve, so the limiter and
// the source key are exercised directly.
describe("pair attempt rate limit", () => {
  test("the 11th attempt inside a minute is refused, and the burst is flagged once", () => {
    const limiter = createPairLimiter();
    for (let i = 0; i < PAIR_ATTEMPTS_PER_WINDOW; i++) {
      expect(limiter.hit("100.64.10.2", 1_000 + i).allowed).toBe(true);
    }
    // `retryAfterMs` is how long until the oldest attempt (at 1_000) leaves the window.
    expect(limiter.hit("100.64.10.2", 2_000)).toEqual({ allowed: false, first: true, retryAfterMs: 59_000 });
    expect(limiter.hit("100.64.10.2", 2_001)).toEqual({ allowed: false, first: false, retryAfterMs: 58_999 });
  });

  test("another address is not affected by the first one's burst", () => {
    const limiter = createPairLimiter();
    for (let i = 0; i < PAIR_ATTEMPTS_PER_WINDOW + 2; i++) limiter.hit("100.64.10.2", 1_000);
    expect(limiter.hit("100.64.10.10", 1_001).allowed).toBe(true);
  });

  test("the window slides: attempts older than a minute stop counting", () => {
    const limiter = createPairLimiter();
    for (let i = 0; i < PAIR_ATTEMPTS_PER_WINDOW; i++) limiter.hit("a", 1_000);
    expect(limiter.hit("a", 1_000 + PAIR_WINDOW_MS - 1).allowed).toBe(false);
    expect(limiter.hit("a", 1_000 + PAIR_WINDOW_MS).allowed).toBe(true);
  });

  test("the counter map stays bounded and expired entries are pruned", () => {
    const limiter = createPairLimiter(10, PAIR_WINDOW_MS, 8);
    for (let i = 0; i < 100; i++) limiter.hit(`10.0.0.${String(i)}`, 1_000);
    expect(limiter.size()).toBe(8);
    limiter.hit("late", 1_000 + PAIR_WINDOW_MS + 1);
    expect(limiter.size()).toBe(1);
  });
});

describe("pair source key (forwarded header trust)", () => {
  test("a non-loopback peer is keyed by its socket address; an untrusted x-forwarded-for does not change it", () => {
    const a = pairSourceKey("100.64.10.2", false, "1.1.1.1");
    const b = pairSourceKey("100.64.10.2", false, "2.2.2.2");
    expect(a).toBe("100.64.10.2");
    expect(b).toBe(a);
  });

  test("a loopback peer (the front door) is keyed by the RIGHTMOST x-forwarded-for entry, the one the proxy appended", () => {
    expect(pairSourceKey("127.0.0.1", true, "203.0.113.7, 10.0.0.1")).toBe("10.0.0.1");
    expect(pairSourceKey("127.0.0.1", true, "100.64.10.2")).toBe("100.64.10.2");
  });

  test("entries a client wrote to the left of the proxy's own cannot rotate the key", () => {
    const a = pairSourceKey("127.0.0.1", true, "1.1.1.1, 100.64.10.2");
    const b = pairSourceKey("127.0.0.1", true, "2.2.2.2, 3.3.3.3, 100.64.10.2");
    expect(a).toBe("100.64.10.2");
    expect(b).toBe(a);
  });

  test("blank entries are skipped, so a trailing comma is not an address", () => {
    expect(pairSourceKey("127.0.0.1", true, "100.64.10.2, ")).toBe("100.64.10.2");
    expect(pairSourceKey("127.0.0.1", true, " , ")).toBe("loopback");
  });

  test("a loopback peer with no forwarded header shares one local key", () => {
    expect(pairSourceKey("127.0.0.1", true, null)).toBe("loopback");
    expect(pairSourceKey(undefined, true, "")).toBe("loopback");
  });
});

describe("paneScreen: the screen journal discovery may read", () => {
  test("one viewport read with styling kept, escapes dropped, memoised per route call", async () => {
    const asked: MuxGridRequest[] = [];
    const esc = String.fromCharCode(27);
    const mux = {
      readGrid: async (paneId: string, request: MuxGridRequest) => {
        asked.push(request);
        return muxOk({ paneId, text: `${esc}[2m agent main (main) | session work${esc}[0m`, truncated: false, revision: 1 });
      },
    };
    const screen = paneScreen(mux, "w1:p1");
    expect(asked).toEqual([]);
    expect(await screen()).toBe(" agent main (main) | session work");
    expect(await screen()).toBe(" agent main (main) | session work");
    expect(asked).toEqual([{ scope: "viewport", lines: 200, styling: "preserve" }]);
  });

  test("a refused or failed read is null, never a throw", async () => {
    expect(await paneScreen({ readGrid: async () => muxGone("no pane") }, "w1:p1")()).toBeNull();
    expect(await paneScreen({ readGrid: async () => Promise.reject(new Error("socket")) }, "w1:p1")()).toBeNull();
  });
});

describe("journalRefOf — which session the history and chat routes read", () => {
  const reported = { kind: "id" as const, value: "00000000-0000-7000-8000-00000000a001" };
  const resumed = { kind: "id" as const, value: "00000000-0000-7000-8000-00000000b002" };
  const pane = (overrides: Partial<AgentView>): AgentView => ({
    paneId: "w1:p1",
    workspaceId: "w1",
    workspaceLabel: "Main",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "grok",
    status: "idle",
    cwd: "/home/op/proj",
    focused: false,
    ...overrides,
  });
  // journalRefOf reads only agent, discover and reconcile; the rest never runs here.
  const adapter = (extra: Partial<JournalAdapter>): JournalAdapter => ({
    ...grokJournal([]),
    discover: undefined,
    reconcile: undefined,
    ...extra,
  });

  test("a live grok pane reads the session the adapter reconciles to", async () => {
    const seen: string[] = [];
    const a = adapter({
      reconcile: async (ref, cwd) => {
        seen.push(`${ref.value}@${cwd}`);
        return resumed;
      },
    });
    expect(await journalRefOf(a, pane({ agentSession: reported }), [])).toEqual(resumed);
    expect(seen).toEqual([`${reported.value}@/home/op/proj`]);
  });

  test("a pane whose grok exited keeps the reported ref: nothing live to move to", async () => {
    const a = adapter({ reconcile: async () => resumed });
    expect(await journalRefOf(a, pane({ agent: "shell", agentSession: reported }), [])).toEqual(reported);
  });

  test("a pane with no reported ref still falls back to discovery", async () => {
    const a = adapter({ reconcile: async () => resumed, discover: async () => resumed });
    expect(await journalRefOf(a, pane({}), [])).toEqual(resumed);
  });

  test("the foreground hint rides through to discover", async () => {
    const seen: unknown[] = [];
    const processes = [{ argv: ["muse", "resume", resumed.value] }];
    const a = adapter({
      discover: async (cwd, hint) => {
        seen.push([cwd, hint]);
        return resumed;
      },
    });
    expect(await journalRefOf(a, pane({}), [], { processes })).toEqual(resumed);
    expect(seen).toEqual([["/home/op/proj", { processes }]]);
  });

  test("no hint reads as undefined, never as an empty group", async () => {
    const seen: unknown[] = [];
    const a = adapter({
      discover: async (_cwd, hint) => {
        seen.push(hint);
        return null;
      },
    });
    await journalRefOf(a, pane({}), []);
    expect(seen).toEqual([undefined]);
  });

  test("two omp panes in one folder share it under pi's adapter, so the folder walk answers no session (#508)", async () => {
    // omp is pi's alias: the adapter is named `pi`, the panes `omp`. A walk would hand both one log.
    const seen: unknown[] = [];
    const a = adapter({
      agent: "pi",
      sharedFolderBlind: true,
      discover: async (_cwd, hint) => {
        seen.push(hint);
        return hint?.shared === true ? null : resumed;
      },
    });
    const mine = pane({ agent: "omp" });
    const other = pane({ paneId: "w1:p2", agent: "omp" });
    expect(await journalRefOf(a, mine, [mine, other])).toBeNull();
    expect(seen).toEqual([{ shared: true }]);
    expect(await noSessionDetail(a, mine, [mine, other])).toBe("shared-folder");
    // A pi pane beside an omp pane is the same: either one's log could be the newest.
    expect(await journalRefOf(a, pane({ agent: "pi" }), [pane({ agent: "pi" }), other])).toBeNull();
    // Alone in the folder, the walk answers.
    expect(await journalRefOf(a, mine, [mine, pane({ paneId: "w1:p3", agent: "omp", cwd: "/elsewhere" })])).toEqual(resumed);
  });

  describe("another pane in the folder", () => {
    const calls: string[] = [];
    const a = adapter({
      reconcile: async (ref) => {
        calls.push(ref.value);
        return resumed;
      },
    });
    const mine = pane({ agentSession: reported });

    test("another grok pane in the same cwd blocks the correction", async () => {
      calls.length = 0;
      const other = pane({ paneId: "w1:p2", agentSession: resumed });
      expect(await journalRefOf(a, mine, [mine, other])).toEqual(reported);
      expect(calls).toEqual([]);
    });

    test("another grok pane in a different cwd leaves the correction on", async () => {
      calls.length = 0;
      const other = pane({ paneId: "w1:p2", cwd: "/home/op/elsewhere" });
      expect(await journalRefOf(a, mine, [mine, other])).toEqual(resumed);
      expect(calls).toEqual([reported.value]);
    });

    test("a non-grok pane in the same cwd does not block the correction", async () => {
      calls.length = 0;
      const other = pane({ paneId: "w1:p2", agent: "shell" });
      expect(await journalRefOf(a, mine, [mine, other])).toEqual(resumed);
      expect(calls).toEqual([reported.value]);
    });
  });

  // #508: a folder walk cannot tell two same-harness panes in one folder apart, so discovery is told.
  describe("discovery hears about a same-harness neighbour in the folder", () => {
    const seen: unknown[] = [];
    const a = adapter({
      discover: async (_cwd, hint) => {
        seen.push(hint);
        return null;
      },
    });
    const mine = pane({});
    const processes = [{ argv: ["muse"] }];

    test("a neighbour adds shared: true beside the foreground hint", async () => {
      seen.length = 0;
      await journalRefOf(a, mine, [mine, pane({ paneId: "w1:p2" })], { processes });
      expect(seen).toEqual([{ processes, shared: true }]);
    });

    test("a neighbour with no other hint still says shared", async () => {
      seen.length = 0;
      await journalRefOf(a, mine, [mine, pane({ paneId: "w1:p2" })]);
      expect(seen).toEqual([{ shared: true }]);
    });

    test("a pane in another folder or another harness is no neighbour", async () => {
      seen.length = 0;
      const elsewhere = pane({ paneId: "w1:p2", cwd: "/home/op/elsewhere" });
      const shell = pane({ paneId: "w1:p3", agent: "shell" });
      await journalRefOf(a, mine, [mine, elsewhere, shell], { processes });
      expect(seen).toEqual([{ processes }]);
    });
  });

  // The screen is a thunk the route hands over untouched: discovery decides whether to read it.
  test("discovery receives the pane's screen beside its folder, and only reads it when it asks", async () => {
    let reads = 0;
    const screen = async () => {
      reads += 1;
      return " agent main (main) | session work | m | deliver:off";
    };
    const byFolder = adapter({ discover: async (cwd) => ({ kind: "id", value: cwd }) });
    expect(await journalRefOf(byFolder, pane({}), [], { screen })).toEqual({ kind: "id", value: "/home/op/proj" });
    expect(reads).toBe(0);
    const byScreen = adapter({
      discover: async (_cwd, hints) => {
        const text = (await hints?.screen?.()) ?? "";
        return text.includes("session work") ? resumed : null;
      },
    });
    expect(await journalRefOf(byScreen, pane({}), [], { screen })).toEqual(resumed);
    expect(reads).toBe(1);
    // A reported ref never reaches discovery, so the screen is not read for it either.
    expect(await journalRefOf(byScreen, pane({ agentSession: reported }), [], { screen })).toEqual(reported);
    expect(reads).toBe(1);
  });

  test("an adapter without reconcile reads the reported ref as before", async () => {
    expect(await journalRefOf(adapter({}), pane({ agentSession: reported }), [])).toEqual(reported);
  });
  // The cases above stub reconcile; this one keeps the real grok adapter, so dropping its reconcile
  // binding leaves the stale id in place and fails here.
  test("the real grok adapter moves a stale id to the one live session grok lists", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-grok-wire-")));
    try {
      await mkdir(join(base, "sessions"), { recursive: true });
      const row = { session_id: resumed.value, pid: process.pid, cwd: "/home/op/proj" };
      await writeFile(join(base, "active_sessions.json"), JSON.stringify([row]));
      const real = grokJournal([join(base, "sessions")]);
      expect(await journalRefOf(real, pane({ agentSession: reported }), [])).toEqual(resumed);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
  test("pi panes through cwd aliases refuse shared guessing but accept each contained named resume", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-pi-alias-wire-")));
    try {
      const cwd = join(base, "project");
      const alias = join(base, "project-alias");
      await mkdir(cwd, { recursive: true });
      await symlink(cwd, alias);
      const root = join(base, "sessions");
      const folder = piSessionFolderNames(cwd, { home: homedir(), tmp: tmpdir() })[0]!;
      const folderPath = join(root, folder);
      await mkdir(folderPath, { recursive: true });
      const older = "019f4665-7df0-7540-a64f-7068335f2201";
      const newer = "019f4665-7df0-7540-a64f-7068335f2202";
      const log = (id: string) => join(folderPath, `2026-10-30T10-00-00-000Z_${id}.jsonl`);
      const header = (id: string) => JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-10-30T10:00:00.000Z", cwd });
      await writeFile(log(older), `${header(older)}\n`);
      await writeFile(log(newer), `${header(newer)}\n`);

      const aliasedPiJournal = piJournal(root);
      const aliased = pane({ agent: "omp", cwd: alias });
      const canonical = pane({ paneId: "w1:p2", agent: "pi", cwd });
      const panes = [aliased, canonical];
      expect(await journalRefOf(aliasedPiJournal, aliased, panes)).toBeNull();
      expect(await journalRefOf(aliasedPiJournal, canonical, panes)).toBeNull();
      expect(await noSessionDetail(aliasedPiJournal, aliased, panes)).toBe("shared-folder");
      expect(await noSessionDetail(aliasedPiJournal, canonical, panes)).toBe("shared-folder");

      const olderRef = await journalRefOf(aliasedPiJournal, aliased, panes, { processes: [{ argv: ["omp", "--resume", log(older)] }] });
      const newerRef = await journalRefOf(aliasedPiJournal, canonical, panes, { processes: [{ argv: ["pi", "--session", log(newer)] }] });
      expect(olderRef).toEqual({ kind: "id", value: older });
      expect(newerRef).toEqual({ kind: "id", value: newer });
      expect(await aliasedPiJournal.source.resolve(olderRef!)).toBe(log(older));
      expect(await aliasedPiJournal.source.resolve(newerRef!)).toBe(log(newer));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // The cases above prove journalRefOf; this one proves the routes use it. Put a route back on the
  // reported ref and every case above still passes while the resumed session goes unread again.
  test("every journal route reads the ref journalRefOf settles on, never the reported one", () => {
    const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
    // history, chat, the subagent transcript read, the pins (M90) and the take-back of a waiting message (it
    // reads the session log to check the queue came back), each handing discovery the hints built for the
    // pane (screen and argv)
    expect([...src.matchAll(/journalRefOf\(adapter, pane, panes, await discoveryHints\(/g)]).toHaveLength(5);
    expect(src).not.toMatch(/pane\.agentSession \?\?/);
  });
});

// ── Asks as data, and the answer route (ADR 0100) ────────────────────────────
describe("asks on the pane wire", () => {
  const wire: PaneWire = {
    paneId: "w1:p1",
    workspaceId: "w1",
    workspaceLabel: "collie",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "claude",
    status: "blocked",
    cwd: "/home/you",
    focused: false,
    kind: "agent",
  };

  test("asks: no existing pane gains one; a Herdr pane comes back as the same object", () => {
    const herdr = withAgentHints(asMux({}), { hooksInstalled: () => false });
    expect("openAsks" in herdr).toBe(false);
    expect(withOpenAsks(wire, herdr)).toBe(wire);
    expect("asks" in withOpenAsks(wire, herdr)).toBe(false);
  });

  test("asks: the durable adapter's two ask methods survive the decorator the bridge wraps every adapter in", () => {
    const durable = withAgentHints(new DurableMux(new DurableSocketClient(undefined)), { hooksInstalled: () => false });
    expect(durable.openAsks).toBeInstanceOf(Function);
    expect(durable.answerAsk).toBeInstanceOf(Function);
    // Nothing read yet: the pane carries no field until the program has been read.
    expect(withOpenAsks(wire, durable)).toBe(wire);
  });
});

describe("the pins route (M90)", () => {
  test("pins: a GET reads and every other method writes, it never marks the pane seen, and it crosses a crew link", () => {
    expect(paneGateLevel("pins", "GET")).toBe("read");
    expect(paneGateLevel("pins", "POST")).toBe("write");
    expect(paneGateLevel("pins", "DELETE")).toBe("write");
    expect(paneGateLevel("pins")).toBe("write");
    expect(marksPaneSeen(new Request("http://x/api/pane/w1/pins", { method: "POST" }), "pins")).toBe(false);
    expect(marksPaneSeen(new Request("http://x/api/pane/w1/pins", { headers: { "x-collie-seen": "1" } }), "pins")).toBe(true);
    expect(isPaneInput("/api/pane/w1/pins", "POST")).toBe(false);
    expect(isTopologyWrite("/api/pane/w1/pins", "POST")).toBe(false);
    expect(crewRouteFor("/api/pane/w1/pins")).toBe("pane/w1/pins");
  });
});

describe("the answer route", () => {
  test("answer: rides the pane grammar as a write that needs a device, is not typed input, and crosses a crew link", () => {
    expect(paneGateLevel("answer")).toBe("write");
    expect(isPaneInput("/api/pane/conv-02/answer", "POST")).toBe(false);
    expect(crewRouteFor("/api/pane/conv-02/answer")).toBe("pane/conv-02/answer");
  });

  test("answer: a Herdr pane, whose adapter takes no answers, gets the unsupported refusal and nothing is recorded", async () => {
    const receipts = memoryAnswerReceipts();
    const audit: AuditEntry[] = [];
    const reply = await answerPane(
      "w1:p1",
      { requestId: "0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c", askId: "a", revision: 1, optionId: "allow" },
      { adapter: asMux({}), receipts, audit: { record: (entry) => audit.push(entry) }, device: "pixel", session: "default" },
    );
    expect(reply).toEqual({ status: 409, body: { ok: false, outcome: "refused", reason: "unsupported", detail: NO_ANSWERS } });
    expect(receipts.get("0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c")).toBeUndefined();
    expect(audit).toEqual([]);
  });
});

// ── Send and abort name the turn they saw (ADR 0101) ─────────────────────────
describe("the send and abort routes", () => {
  const src = readFileSync(join(import.meta.dir, "server.ts"), "utf8");
  const REQUEST_ID = "0b9e6a1c-3f2d-4c5e-8a7b-1d2e3f4a5b6c";

  test("send and abort: ride the pane grammar as writes that need a device, are not typed input, and cross a crew link", () => {
    for (const action of ["send", "abort"]) {
      expect(paneGateLevel(action)).toBe("write");
      expect(isPaneInput(`/api/pane/conv-02/${action}`, "POST")).toBe(false);
      expect(crewRouteFor(`/api/pane/conv-02/${action}`)).toBe(`pane/conv-02/${action}`);
    }
  });

  test("send and abort: a Herdr pane, whose adapter takes no controls, gets the unsupported refusal and nothing is recorded", async () => {
    const receipts = memoryControlReceipts();
    const audit: AuditEntry[] = [];
    const deps = { adapter: asMux({}), receipts, audit: { record: (entry: AuditEntry) => audit.push(entry) }, device: "pixel", session: "default" };
    const sent = await controlPane("send", "w1:p1", { requestId: REQUEST_ID, text: "go", turnId: "t1" }, deps);
    const stopped = await controlPane("abort", "w1:p1", { requestId: REQUEST_ID, turnId: "t1" }, deps);
    for (const reply of [sent, stopped]) {
      expect(reply).toEqual({ status: 409, body: { ok: false, outcome: "refused", reason: "unsupported", detail: NO_CONTROLS } });
    }
    expect(receipts.get(REQUEST_ID)).toBeUndefined();
    expect(audit).toEqual([]);
  });

  test("reply and keys: a durable pane refuses both with `unsupported`, a Herdr pane keeps both as they are", () => {
    const durable = withAgentHints(new DurableMux(new DurableSocketClient(undefined)), { hooksInstalled: () => false });
    expect(durable.paneTurn).toBeInstanceOf(Function);
    expect(durable.controlTurn).toBeInstanceOf(Function);
    expect(rawInputRefusal(durable)).toEqual({ status: 409, body: { ok: false, outcome: "refused", reason: "unsupported", detail: NO_RAW_INPUT } });
    const herdr = withAgentHints(asMux({}), { hooksInstalled: () => false });
    expect("controlTurn" in herdr).toBe(false);
    expect(rawInputRefusal(herdr)).toBeNull();
    // The refusal sits in front of both raw routes, so neither handler is reached for such a pane.
    const refusal = src.indexOf("const refusal = rawInputRefusal(herdr);");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(src.indexOf("await replyPane(herdr, cfg, paneId, req, audit_, device, session, { ...replySendOf(rt)"));
    expect(refusal).toBeLessThan(src.indexOf("await keysPane(herdr, cfg, paneId, req, audit_, device, session, paneReadHint(rt.engine, paneId))"));
  });

  test("turnId: no existing pane gains one; the durable adapter names none before the program was read", () => {
    const wire: PaneWire = {
      paneId: "w1:p1",
      workspaceId: "w1",
      workspaceLabel: "collie",
      workspaceNumber: 1,
      tabId: "w1:t1",
      agent: "claude",
      status: "idle",
      cwd: "/home/you",
      focused: false,
      kind: "agent",
    };
    const herdr = withAgentHints(asMux({}), { hooksInstalled: () => false });
    expect(withTurn(wire, herdr)).toBe(wire);
    const durable = withAgentHints(new DurableMux(new DurableSocketClient(undefined)), { hooksInstalled: () => false });
    expect(withTurn(wire, durable)).toBe(wire);
    // The snapshot puts it beside the asks, through the same serialise-time call.
    expect(src).toContain("withTurn(withOpenAsks(toPaneWire(");
  });
});

describe("discoverProcesses — the foreground hint for session discovery", () => {
  const procs = [{ argv: ["muse", "resume", "x"] }];

  test("a multiplexer without the call yields no hint", async () => {
    await expect(discoverProcesses({}, "w1:p1")).resolves.toBeUndefined();
  });

  test("an ok answer passes through", async () => {
    const mux = { foregroundProcesses: async () => muxOk(procs) };
    await expect(discoverProcesses(mux, "w1:p1")).resolves.toEqual(procs);
  });

  test("a refusal reads as no hint, not an error", async () => {
    const mux = { foregroundProcesses: async () => muxRefused("pane gone") };
    await expect(discoverProcesses(mux, "w1:p1")).resolves.toBeUndefined();
  });

  test("a throw reads as no hint, not an error", async () => {
    const mux = {
      foregroundProcesses: async (): Promise<never> => {
        throw new Error("socket died");
      },
    };
    await expect(discoverProcesses(mux, "w1:p1")).resolves.toBeUndefined();
  });
});

describe("discoveryHints — what a pane's journal discovery gets", () => {
  const view = (agentSession?: { kind: "id"; value: string }): AgentView => {
    const base: AgentView = {
      paneId: "w1:p1",
      workspaceId: "w1",
      workspaceLabel: "Main",
      workspaceNumber: 1,
      tabId: "w1:t1",
      agent: "muse",
      status: "idle",
      cwd: "/home/op/proj",
      focused: false,
    };
    if (agentSession !== undefined) base.agentSession = agentSession;
    return base;
  };
  const discovering = { ...grokJournal([]), discover: async () => null };
  let fetched = 0;
  const mux = {
    readGrid: async () => muxGone("no screen"),
    foregroundProcesses: async () => {
      fetched += 1;
      return muxOk([{ argv: ["muse", "resume", "x"] }]);
    },
  };

  test("a discovering adapter on a pane with no session gets the agent, the screen and the argv", async () => {
    fetched = 0;
    const hints = await discoveryHints(discovering, view(), mux, "w1:p1");
    expect(hints?.agent).toBe("muse");
    expect(hints?.processes).toEqual([{ argv: ["muse", "resume", "x"] }]);
    expect(await hints?.screen?.()).toBeNull();
    expect(fetched).toBe(1);
  });

  test("a pane that already reports its session, or an adapter that never discovers, costs no fetch", async () => {
    fetched = 0;
    const reported = { kind: "id" as const, value: "00000000-0000-7000-8000-00000000a001" };
    expect(await discoveryHints(discovering, view(reported), mux, "w1:p1")).toBeUndefined();
    expect(await discoveryHints({ ...grokJournal([]), discover: undefined }, view(), mux, "w1:p1")).toBeUndefined();
    expect(fetched).toBe(0);
  });
});

describe("paneHistory — two muse tabs in one workspace read their own transcripts", () => {
  const UUID_A = "00000000-0000-4000-8000-00000000a001";
  const UUID_B = "00000000-0000-4000-8000-00000000b002";

  /** The two muse payload shapes this fixture writes: a chat acceptance and a root record. */
  type MuseFixturePayload =
    | {
        surface: string;
        semantic_kind: { kind: string };
        model_messages: { role: string; content: { kind: string; text: string }[] }[];
      }
    | { record: { kind: string; workspace_root: string } };

  function logRow(payloadType: string, payload: MuseFixturePayload): string {
    return JSON.stringify({
      schema_version: 1,
      id: "row-1",
      stream: { kind: "session", id: UUID_A },
      sequence: 1,
      recorded_at: 1790904354495081,
      record_type: "event",
      durability: "durable",
      causation_id: null,
      payload_type: payloadType,
      payload_schema_version: 1,
      payload,
    });
  }

  function accepted(text: string): string {
    return logRow("runtime.user_intent.accepted", {
      surface: "main",
      semantic_kind: { kind: "chat" },
      model_messages: [{ role: "user", content: [{ kind: "text", text }] }],
    });
  }

  function metadata(root: string): string {
    return logRow("runtime.session.metadata", {
      record: { kind: "metadata", workspace_root: root },
    });
  }

  async function sessionLog(root: string, uuid: string, lines: string[]): Promise<void> {
    const dir = join(root, "2026", "10", "02", uuid);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "session.jsonl"), `${lines.join("\n")}\n`);
  }

  const view = (paneId: string): AgentView => ({
    paneId,
    workspaceId: "w1",
    workspaceLabel: "Main",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "muse",
    status: "idle",
    cwd: "/same",
    focused: false,
  });

  test("each pane's foreground argv resolves its own session", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-muse-route-")));
    try {
      await sessionLog(base, UUID_A, [metadata("/same"), accepted("alpha from session A")]);
      await sessionLog(base, UUID_B, [metadata("/same"), accepted("beta from session B")]);
      const journals = { muse: museJournal([base]) };
      const transcripts = new TranscriptStore();
      const stub: Partial<StateEngine> = {
        current: () => ({
          agents: [view("w1:p1"), view("w1:p2")],
          shellPanes: [],
          workspaces: [],
          tabs: [],
          bridge: "connected",
        }),
      };
      // SAFETY: paneHistory reaches only `current()` (for the pane lookup) — the one member
      // present above, mirroring the engine stubs elsewhere in this suite.
      const engine = stub as StateEngine;
      const argvFor = (uuid: string) => [{ argv: ["muse", "resume", uuid] }];
      const mux = {
        readGrid: async () => muxGone("no screen"),
        foregroundProcesses: async (paneId: string) =>
          muxOk(argvFor(paneId === "w1:p1" ? UUID_A : UUID_B)),
      };
      const read = async (paneId: string) => {
        const url = new URL(`http://x/api/pane/${paneId}/history`);
        const res = await paneHistory(
          cfg(),
          journals,
          transcripts,
          engine,
          mux,
          paneId,
          url,
          new Request(url),
        );
        // SAFETY: the bridge's own JSON, served by the call above.
        return (await res.json()) as { available: boolean; entries?: unknown[] };
      };
      const a = await read("w1:p1");
      const b = await read("w1:p2");
      expect(a.available).toBe(true);
      expect(b.available).toBe(true);
      expect(JSON.stringify(a.entries)).toContain("alpha from session A");
      expect(JSON.stringify(a.entries)).not.toContain("beta from session B");
      expect(JSON.stringify(b.entries)).toContain("beta from session B");
      expect(JSON.stringify(b.entries)).not.toContain("alpha from session A");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // #508: two fresh `muse` panes name no session in argv, and the folder walk would hand both the
  // newest log. Neither may read a conversation that could be the other's.
  test("two panes whose argv names no session read no session, not the newest log", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-muse-route-")));
    try {
      await sessionLog(base, UUID_A, [metadata("/same"), accepted("alpha from session A")]);
      await sessionLog(base, UUID_B, [metadata("/same"), accepted("beta from session B")]);
      const journals = { muse: museJournal([base]) };
      const transcripts = new TranscriptStore();
      const stub: Partial<StateEngine> = {
        current: () => ({
          agents: [view("w1:p1"), view("w1:p2")],
          shellPanes: [],
          workspaces: [],
          tabs: [],
          bridge: "connected",
        }),
      };
      // SAFETY: paneHistory reaches only `current()` (for the pane lookup) — the one member
      // present above, mirroring the engine stubs elsewhere in this suite.
      const engine = stub as StateEngine;
      const mux = {
        readGrid: async () => muxGone("no screen"),
        foregroundProcesses: async () => muxOk([{ argv: ["muse"] }]),
      };
      for (const paneId of ["w1:p1", "w1:p2"]) {
        const url = new URL(`http://x/api/pane/${paneId}/history`);
        const res = await paneHistory(cfg(), journals, transcripts, engine, mux, paneId, url, new Request(url));
        // SAFETY: the bridge's own JSON, served by the call above.
        const body = (await res.json()) as { available: boolean; reason?: string };
        expect(body).toMatchObject({ available: false, reason: "no-session" });
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // #508: the chat route says WHY there is no session, so the phone can name the remedy.
  test("the chat route names a shared folder, and only for the pane that shares one", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-muse-route-")));
    try {
      await sessionLog(base, UUID_A, [metadata("/same"), accepted("alpha from session A")]);
      const journals = { muse: museJournal([base]) };
      const live = new LiveWindows(new TranscriptStore());
      let agents: AgentView[] = [view("w1:p1"), view("w1:p2")];
      const stub: Partial<StateEngine> = {
        current: () => ({ agents, shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      };
      // SAFETY: paneChat reaches only `current()` (for the pane lookup) on the paths read here.
      const engine = stub as StateEngine;
      const mux = {
        capabilities: declareCapabilities({ supports: ["paneGrid"], topologyLatency: { kind: "push" } }),
        readGrid: async () => muxGone("no screen"),
        foregroundProcesses: async () => muxOk([{ argv: ["muse"] }]),
      };
      const read = async () => {
        const url = new URL("http://x/api/pane/w1:p1/chat");
        const res = await paneChat(cfg(), journals, live, engine, mux, "w1:p1", url, new Request(url));
        // SAFETY: the bridge's own JSON, served by the call above.
        return (await res.json()) as { paneId: string; available: boolean; reason?: string; detail?: string };
      };
      expect(await read()).toEqual({ paneId: "w1:p1", available: false, reason: "no-session", detail: "shared-folder" });
      // Alone in the folder, the same pane reads the folder's log: no reason to give.
      agents = [view("w1:p1")];
      expect(await read()).toMatchObject({ available: true });
      // A neighbour in ANOTHER folder is no reason either: no log there means the plain no-session.
      agents = [{ ...view("w1:p1"), cwd: "/empty" }, view("w1:p2")];
      expect(await read()).toEqual({ paneId: "w1:p1", available: false, reason: "no-session" });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // ADR 0122: the route hands the window the pane's open queued sends, and masks their texts with the rest.
  test("the chat route carries the pane's queued sends from the receipts, masked; a harness that records its queue keeps only returned rows", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-muse-route-")));
    try {
      await sessionLog(base, UUID_A, [metadata("/same"), accepted("alpha from session A")]);
      const journals = { muse: museJournal([base]) };
      const live = new LiveWindows(new TranscriptStore());
      const stub: Partial<StateEngine> = {
        current: () => ({ agents: [view("w1:p1")], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      };
      // SAFETY: paneChat reaches only `current()` (for the pane lookup) on the paths read here.
      const engine = stub as StateEngine;
      const mux = {
        capabilities: declareCapabilities({ supports: ["paneGrid"], topologyLatency: { kind: "push" } }),
        readGrid: async () => muxGone("no screen"),
        foregroundProcesses: async () => muxOk([{ argv: ["muse"] }]),
      };
      const key = `sk-or-v1-your-key-here-${"0".repeat(40)}`;
      const asked: string[] = [];
      const queuedOf = (paneId: string) => {
        asked.push(paneId);
        return [
          { requestId: "req-queued-0001", text: "still waiting", at: Date.now(), state: "queued" as const },
          { requestId: "req-back-00001", text: `deploy with ${key}`, at: Date.now(), state: "returned" as const },
        ];
      };
      const url = new URL("http://x/api/pane/w1:p1/chat");
      const res = await paneChat(cfg(), journals, live, engine, mux, "w1:p1", url, new Request(url), queuedOf);
      const text = await res.text();
      expect(text).not.toContain(key);
      // SAFETY: the bridge's own JSON, served by the call above.
      const body = JSON.parse(text) as { queued: string[]; queuedSends?: { requestId: string; state: string; text: string }[] };
      expect(asked).toEqual(["w1:p1"]);
      // Muse records its queue in its log: the journal stays the source, the returned row rides along.
      expect(body.queued).toEqual([]);
      expect(body.queuedSends).toHaveLength(1);
      expect(body.queuedSends![0]).toMatchObject({ requestId: "req-back-00001", state: "returned" });
      expect(body.queuedSends![0]!.text.startsWith("deploy with sk-o")).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("a multiplexer without the call keeps the newest-wins fallback", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "collie-muse-route-")));
    try {
      await sessionLog(base, UUID_A, [metadata("/same"), accepted("alpha from session A")]);
      await sessionLog(base, UUID_B, [metadata("/same"), accepted("beta from session B")]);
      // Pinned mtimes order the newest-first walk; two writes in the same millisecond could tie.
      const at = (uuid: string) => join(base, "2026", "10", "02", uuid, "session.jsonl");
      await utimes(at(UUID_A), new Date("2026-10-02T00:00:00Z"), new Date("2026-10-02T00:00:00Z"));
      await utimes(at(UUID_B), new Date("2026-10-02T01:00:00Z"), new Date("2026-10-02T01:00:00Z"));
      const journals = { muse: museJournal([base]) };
      const transcripts = new TranscriptStore();
      const stub: Partial<StateEngine> = {
        current: () => ({
          agents: [view("w1:p1")],
          shellPanes: [],
          workspaces: [],
          tabs: [],
          bridge: "connected",
        }),
      };
      // SAFETY: paneHistory reaches only `current()` (for the pane lookup) — the one member
      // present above, mirroring the engine stubs elsewhere in this suite.
      const engine = stub as StateEngine;
      const url = new URL("http://x/api/pane/w1:p1/history");
      const res = await paneHistory(
        cfg(),
        journals,
        transcripts,
        engine,
        { readGrid: async () => muxGone("no screen") },
        "w1:p1",
        url,
        new Request(url),
      );
      // SAFETY: the bridge's own JSON, served by the call above.
      const body = (await res.json()) as { available: boolean; entries?: unknown[] };
      expect(body.available).toBe(true);
      expect(JSON.stringify(body.entries)).toContain("beta from session B");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

// A launcher row in a new space takes its folder's name (2026-10-14). tmux refuses a second session
// of one name, so a second launch from the same folder must not ask for a taken one.
describe("freeSpaceName — a folder-named space never takes a name already in use", () => {
  test("the folder's own name when it is free, then -2, -3 in order", () => {
    expect(freeSpaceName("app", [])).toBe("app");
    expect(freeSpaceName("app", [{ label: "other" }])).toBe("app");
    expect(freeSpaceName("app", [{ label: "app" }])).toBe("app-2");
    expect(freeSpaceName("app", [{ label: "app" }, { label: "app-2" }])).toBe("app-3");
    expect(freeSpaceName("app", [{ label: "app-2" }])).toBe("app");
  });
});

// `POST /api/pane/:id/arrived` (M102 spec 01): the person's "It arrived" on a send Collie could not tell.
describe("It arrived", () => {
  const withRuntime = async (run: (kit: { rt: Parameters<typeof arrivedRoute>[0]; send: SendProtocol; store: RequestStore; audit: AuditLog; lines: string[] }) => Promise<void>): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "collie-arrived-"));
    try {
      const store = new RequestStore(join(dir, "sends"), () => 1_000);
      const pane = { writeKeys: () => Promise.resolve(muxAck()) };
      const send = new SendProtocol({
        mux: { readGrid: (paneId: string) => Promise.resolve(muxOk({ paneId, text: "", truncated: false, revision: 1 })), typeText: () => Promise.resolve(muxAck()) },
        gate: new KeyGate(pane, () => 1_000),
        store,
        locks: new SessionLocks(),
        ring: new RowRing(),
        profile: () => Promise.resolve(null),
        generation: () => "gen",
      });
      const lines: string[] = [];
      const rt = { send, name: "main" };
      await run({ rt, send, store, audit: new AuditLog((line) => void lines.push(line)), lines });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  /** A settled receipt on pane `paneId`, ended as `outcome`. */
  const settle = (store: RequestStore, id: string, outcome: SendReceipt["outcome"], paneId = "%1"): void => {
    const { record } = store.accept({ id, session: "main", paneId, paneGeneration: "gen", surfaceRevision: 0, mode: "send", text: "was it typed" });
    const { reason: _crash, ...rest } = SendProtocol.crashReceipt(record);
    store.settle(id, { ...rest, harness: "claude", version: "2.1.200", profileId: "claude", profileStatus: "verified", outcome });
  };
  const context = (audit: AuditLog, device: string | null = "phone") => ({ audit, device, acceptEncoding: null });

  test("marks an unknown receipt arrived: a 200 with the word, the stored receipt and the list carry it, one audit line with no text", async () => {
    await withRuntime(async ({ rt, send, store, audit, lines }) => {
      settle(store, "arrived-req-0001", "unknown");
      const res = await arrivedRoute(rt, "%1", { requestId: "arrived-req-0001" }, context(audit));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ word: "arrived" });
      expect(store.get("arrived-req-0001")?.receipt).toMatchObject({ outcome: "unknown", word: "arrived" });
      expect(send.recent("%1")[0]).toMatchObject({ requestId: "arrived-req-0001", outcome: "unknown", word: "arrived" });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('"action":"send-arrived"');
      expect(lines[0]).toContain('"outcome":"marked"');
      expect(lines[0]).not.toContain("was it typed");
    });
  });

  test("refuses an id of another pane and an id nobody sent with the same 404", async () => {
    await withRuntime(async ({ rt, store, audit }) => {
      settle(store, "arrived-req-0002", "unknown", "%2");
      const other = await arrivedRoute(rt, "%1", { requestId: "arrived-req-0002" }, context(audit));
      const nobody = await arrivedRoute(rt, "%1", { requestId: "arrived-req-9999" }, context(audit));
      expect([other.status, nobody.status]).toEqual([404, 404]);
      expect(await other.text()).toBe(await nobody.text());
      expect(store.get("arrived-req-0002")?.receipt?.word).toBeUndefined();
    });
  });

  test("refuses a receipt that did not end unknown with a 409", async () => {
    await withRuntime(async ({ rt, store, audit }) => {
      settle(store, "arrived-req-0003", "sent");
      const res = await arrivedRoute(rt, "%1", { requestId: "arrived-req-0003" }, context(audit));
      expect(res.status).toBe(409);
      expect(store.get("arrived-req-0003")?.receipt?.word).toBeUndefined();
    });
  });

  test("refuses a second mark with a 409", async () => {
    await withRuntime(async ({ rt, store, audit }) => {
      settle(store, "arrived-req-0004", "unknown");
      expect((await arrivedRoute(rt, "%1", { requestId: "arrived-req-0004" }, context(audit))).status).toBe(200);
      const again = await arrivedRoute(rt, "%1", { requestId: "arrived-req-0004" }, context(audit));
      expect(again.status).toBe(409);
      expect(store.get("arrived-req-0004")?.receipt?.word).toBe("arrived");
    });
  });

  test("refuses a bad id or a body that is no object with a 400, and answers 404 with the protocol off", async () => {
    await withRuntime(async ({ rt, audit }) => {
      for (const body of [{ requestId: "../x" }, { requestId: 5 }, {}, "arrived-req-0005", null, undefined]) {
        // SAFETY: each case is plain JSON data (or undefined), a JsonValue.
        expect((await arrivedRoute(rt, "%1", body as JsonValue | undefined, context(audit))).status).toBe(400);
      }
      const off = await arrivedRoute({ send: undefined, name: "main" }, "%1", { requestId: "arrived-req-0006" }, context(audit));
      expect(off.status).toBe(404);
      expect(await off.text()).toBe(SEND_OFF_TEXT);
    });
  });

  test("the route is a write: any method at arrived asks for an authorised device", () => {
    expect(paneGateLevel("arrived", "POST")).toBe("write");
    expect(paneGateLevel("arrived", "GET")).toBe("write");
    expect(isHeldCancel("/api/pane/w1%3Ap1/arrived", "DELETE")).toBe(false);
  });
});

// ── Changes keeps the bounds of Files (ADR 0150, M103) ──────────────────────────────────────────
// The dispatcher lives inside Bun.serve, so the wiring is pinned by source, as the Files gate is in
// bridge/api-front-gate.test.ts. The behaviour of each scope is tested in bridge/changes-root.test.ts.

describe("the changes routes read under the caller's own Files right", () => {
  const code = readFileSync(join(import.meta.dir, "server.ts"), "utf8");

  test("changes: both routes build their scope from the caller, never from a fixed level", () => {
    expect(code).toContain("return workspaceChanges(rt.engine, workspaceId, url, req, changesScope(cfg, caller), cfg.redact);");
    expect(code).toContain('if (action === "changes" && req.method === "GET") return paneChanges(rt.engine, paneId, url, req, changesScope(cfg, caller), cfg.redact);');
    // The two routes are the only callers of the two handlers in the dispatcher.
    expect([...code.matchAll(/return (paneChanges|workspaceChanges)\(/g)]).toHaveLength(2);
  });

  test("changes: the scope asks the caller's device-read gate and carries the bridge's private folders", () => {
    const start = code.indexOf("function changesScope(");
    expect(start).toBeGreaterThan(0);
    const body = code.slice(start, code.indexOf("\n}\n", start));
    expect(body).toContain('wide: caller.gate("device-read") === null');
    expect(body).toContain("privateFolders: filesPrivateFolders(cfg)");
  });

  test("changes: a crew member's routes answer through the same closure, so its own gate decides", () => {
    // The member's `caller.gate` is `crewGate` over the forwarded device (bridge/crew/peer-gate.ts).
    expect(code).toContain("crewGate(level, cfg, device)");
    expect([...code.matchAll(/serveSessionRoute\(\s*req/g)]).toHaveLength(2);
  });
});
