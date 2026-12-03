// A real front door for the tests of a client's tricks read: an ephemeral loopback port, a scratch state folder, a
// paired phone, the host's local key, and one client token of each kind. The tricks are a stand-in surface that
// answers what a test hands it and counts the looks. Test support only; nothing in the bridge imports it.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
import { localCredentialOf, mintLocalSecret } from "../local-secret.ts";
import { declareCapabilities } from "../mux/capabilities.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import type { TricksReply } from "../../web/src/lib/tricks/schema.ts";
import type { TrickSessionPanes } from "./panes.ts";
import type { ClientTricksSource } from "./read.ts";
import type { TricksSurface } from "./service.ts";

/** Who calls: a paired phone, the host's local key, a client token of each level, the owner's client. */
export type Caller = "phone" | "local" | "see" | "read" | "send" | "control" | "owner";

export const CALLERS: readonly Caller[] = ["phone", "local", "see", "read", "send", "control", "owner"];

/** What the stand-in surface answers, and what it saw. */
export interface TricksStandIn {
  source: ClientTricksSource;
  reply: TricksReply;
  /** `null`: tricks run here; a line: the Windows gate. */
  gate: string | null;
  /** Leave `clientRead` out, as a surface that serves no such read. */
  noRead: boolean;
  /** This machine schedules no tricks (a crew member, a deputy, a deposed lead): `servesClientRead` says no. */
  runsElsewhere: boolean;
  /** Make the read fail: `reject` as a read that throws, `bad` as a source the projection cannot copy. */
  failRead: "reject" | "bad" | null;
  /** The Tricks Space the snapshot carries; undefined for none. */
  sessionPanes: TrickSessionPanes | undefined;
  looks: number;
  reads: number;
}

export interface ReadRig {
  readonly base: string;
  readonly tokens: Readonly<Record<Caller, string>>;
  readonly tricks: TricksStandIn;
  /** Every line the audit log wrote. */
  readonly lines: string[];
  stop(): void;
}

function stub<T>(impl: Partial<T>): T {
  // SAFETY: the routes these tests ask reach only the members each stub names.
  return impl as T;
}

/** A token file with one more token, and that token. */
interface Minted {
  file: ClientTokenFile;
  token: string;
}

function mint(file: ClientTokenFile, name: string, level: "see" | "read" | "send" | "control", owner = false): Minted {
  const request = { name, level, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, level: "read" as const, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

/** The headers of one caller. */
export function headersOf(rig: ReadRig, who: Caller) {
  return { authorization: `Bearer ${rig.tokens[who]}` };
}

/** A GET as one caller, or with no token at all (`null`), or with a token nobody minted (`"unknown"`). */
export function get(rig: ReadRig, path: string, who: Caller | null | "unknown", method = "GET"): Promise<Response> {
  const headers: Record<string, string> = {};
  if (who === "unknown") headers.authorization = "Bearer ct_unknownunknownunknownunknown.unknownunknownunknownunknown";
  else if (who !== null) Object.assign(headers, headersOf(rig, who));
  if (method === "GET") return fetch(`${rig.base}${path}`, { headers });
  headers["content-type"] = "application/json";
  // A write's body: one empty object, so a refusal is the gate's and never the body's.
  const write: RequestInit = { method, headers };
  write.body = "{}";
  return fetch(`${rig.base}${path}`, write);
}

/** `real`: a real tricks service behind the route instead of the stand-in (the stand-in then sees nothing). */
export async function startReadRig(source: ClientTricksSource, reply: TricksReply, real?: TricksSurface): Promise<ReadRig> {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-tricks-read-"));
  const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
  const pairing = new PairingStore(filePairingIo(stateDir));
  const phone = (await pairing.enrolApproved("phone")).token;
  const a = mint(EMPTY_CLIENT_TOKENS, "watcher", "see");
  const b = mint(a.file, "reader", "read");
  const c = mint(b.file, "build-bot", "send");
  const d = mint(c.file, "conductor", "control");
  const e = mint(d.file, "desk", "read", true);
  writeClientTokensFile(stateDir, e.file);
  const secret = mintLocalSecret();
  const tricks: TricksStandIn = { source, reply, gate: null, noRead: false, runsElsewhere: false, failRead: null, sessionPanes: undefined, looks: 0, reads: 0 };
  const surface = stub<TricksSurface>({
    rev: () => tricks.source.rev,
    noteWatched: () => {
      tricks.looks += 1;
    },
    reply: () => Promise.resolve(tricks.reply),
    gateLine: () => tricks.gate,
    // The service's own rule (service.ts `servesClientRead`): no gate, and tricks scheduled here.
    servesClientRead: () => tricks.gate === null && !tricks.runsElsewhere,
    switchedOn: () => true,
    sessionPanes: () => tricks.sessionPanes,
  });
  // The read is there unless a test takes it away, read through a getter so the switch needs no new server.
  Object.defineProperty(surface, "clientRead", {
    get: () =>
      tricks.noRead
        ? undefined
        : () => {
            tricks.reads += 1;
            if (tricks.failRead === "reject") return Promise.reject(new Error("the planted read failed"));
            // A source with no rev, as a broken service might hand over: the projection must refuse it.
            const bad: ClientTricksSource = JSON.parse('{"tricks":[],"parts":[],"order":[]}');
            return Promise.resolve(tricks.failRead === "bad" ? bad : tricks.source);
          },
  });
  const parts = (): SessionParts => ({
    herdr: stub<SessionParts["herdr"]>({
      mux: "herdr",
      capabilities: declareCapabilities({ supports: [], topologyLatency: { kind: "push" } }),
      listSessions: () => Promise.resolve({ ok: true, value: [] }),
    }),
    engine: stub<SessionParts["engine"]>({
      current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }),
      noteAttention: () => undefined,
      onUpdate: () => () => undefined,
      pokeNow: () => undefined,
      stop: () => undefined,
    }),
    poker: stub<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: stub<SessionParts["notifications"]>({ clearAll: () => undefined }),
  });
  const updateMonitor: Pick<UpdateMonitor, "status"> = {
    status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
  };
  const lines: string[] = [];
  const server = startServer({
    cfg,
    registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: parts, multiSession: false }),
    push: new Push(cfg),
    snooze: new Snooze(cfg),
    notifyPrefs: new NotifyPrefsStore(cfg),
    // SAFETY: the routes asked here never read the monitor but its status.
    updateMonitor: updateMonitor as UpdateMonitor,
    version: "1.0.0",
    audit: new AuditLog((line) => {
      lines.push(line);
    }),
    activity: new ActivityLedger(cfg),
    crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
    pairing,
    clients: new ClientTokenStore(fileClientTokensIo(stateDir)),
    localCredential: localCredentialOf(secret),
    tricks: real ?? surface,
  });
  return {
    base: `http://127.0.0.1:${String(server.port)}`,
    tokens: { phone, local: secret, see: a.token, read: b.token, send: c.token, control: d.token, owner: e.token },
    tricks,
    lines,
    stop: () => {
      void server.stop(true);
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}
