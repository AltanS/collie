import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ActivityLedger } from "./activity.ts";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { mintIdentity, randomToken } from "./crew/identity.ts";
import { CrewLead } from "./crew/lead.ts";
import { leadRowCarry, ROW_FIELD } from "./crew/launcher-rows.ts";
import { PeerClient } from "./crew/peer-client.ts";
import { CrewRegistry } from "./crew/registry.ts";
import { createCrewRouter } from "./crew/router.ts";
import { signDial, signRequest } from "./crew/signing.ts";
import { dialTls, peerListenerTls } from "./crew/transport.ts";
import { serializeTrustStore, TrustStore, type TrustStoreData, type TrustStoreIo } from "./crew/trust-store.ts";
import type { JsonObject } from "./json.ts";
import { declareCapabilities } from "./mux/capabilities.ts";
import { muxAck, muxOk, type MuxAck, type MuxCreatedPane, type MuxGrid, type MuxOutcome, type MuxSpaceRequest } from "./mux/types.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { filePairingIo, PairingStore } from "./pairing.ts";
import { Push } from "./push.ts";
import { startServer } from "./server.ts";
import { SessionRegistry, type SessionParts } from "./sessions.ts";
import { Snooze } from "./snooze.ts";
import type { AgentView } from "./types.ts";
import type { UpdateMonitor } from "./update.ts";
import { asJsonObject, parseJsonObject } from "../web/src/lib/json.ts";

class FakeMux {
  readonly mux = "herdr" as const;
  readonly spaces: MuxSpaceRequest[] = [];
  readonly texts: Array<[string, string]> = [];
  readonly tabRenames: Array<[string, string]> = [];
  readonly open = new Set<string>();
  capabilities = declareCapabilities({ supports: ["createSpace", "createTab", "renameTab"], topologyLatency: { kind: "push" } });
  private n = 0;

  listSessions() {
    return Promise.resolve(muxOk([]));
  }
  createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> {
    this.spaces.push(request);
    this.n++;
    const paneId = `w${String(this.n)}:p1`;
    this.open.add(paneId);
    return Promise.resolve(
      muxOk({
        paneId,
        spaceId: `w${String(this.n)}`,
        spaceLabel: request.label ?? "shell",
        tabId: `w${String(this.n)}:t1`,
        cwd: request.cwd ?? "/",
      }),
    );
  }
  renameTab(tabId: string, label: string): Promise<MuxAck> {
    this.tabRenames.push([tabId, label]);
    return Promise.resolve(muxAck());
  }
  readGrid(paneId: string): Promise<MuxOutcome<MuxGrid>> {
    return Promise.resolve(muxOk({ paneId, text: "$ ", truncated: false, revision: 1 }));
  }
  typeText(paneId: string, text: string): Promise<MuxAck> {
    this.texts.push([paneId, text]);
    return Promise.resolve(muxAck());
  }
  writeKeys(): Promise<MuxAck> {
    return Promise.resolve(muxAck());
  }
  closePane(paneId: string): Promise<MuxAck> {
    this.open.delete(paneId);
    return Promise.resolve(muxAck());
  }
  refresh(): Promise<void> {
    return Promise.resolve();
  }
}

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: these routes reach only the methods and getters each stub provides.
  return impl as T;
}

function memoryTrustIo(initial: TrustStoreData): TrustStoreIo {
  let raw: string | null = serializeTrustStore(initial);
  return {
    read: () => Promise.resolve(raw),
    write: (_path, data) => {
      raw = data;
      return Promise.resolve();
    },
  };
}

function makeParts(mux: FakeMux): () => SessionParts {
  return () => ({
    herdr: stubPart<SessionParts["herdr"]>(mux),
    engine: stubPart<SessionParts["engine"]>({
      current: () => ({
        agents: [],
        // SAFETY: snapshot serialization reads only `paneId`, `workspaceId` and `cwd` on these stubs.
        shellPanes: [...mux.open].map((paneId) => ({ paneId, workspaceId: paneId.split(":")[0]!, cwd: "/" }) as AgentView),
        workspaces: [],
        tabs: [],
        bridge: "connected",
      }),
      noteAttention: () => undefined,
      noteInput: () => undefined,
      onUpdate: () => () => undefined,
      pokeNow: () => undefined,
      stop: () => undefined,
    }),
    poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
    notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
  });
}

describe("POST /api/launch and /api/worktree?host=<member> through the browser route carry lead rows (ADR 0127)", () => {
  let root = "";
  let leadOnlyDir = "";
  let missingOnMemberDir = "";
  let leadMux = new FakeMux();
  let memberMux = new FakeMux();
  let memberAuditLines: string[] = [];
  let leadBase = "";
  let phoneToken = "";
  let stopLead: () => Promise<void> = async () => undefined;
  let stopMember: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "collie-crew-launch-carry-"));
    leadOnlyDir = join(root, "lead-only");
    missingOnMemberDir = join(root, "missing-on-member");
    mkdirSync(leadOnlyDir, { recursive: true });
    const leadStateDir = join(root, "lead-state");
    const leadConfigDir = join(root, "lead-config");
    const memberStateDir = join(root, "member-state");
    const memberConfigDir = join(root, "member-config");
    leadMux = new FakeMux();
    memberMux = new FakeMux();
    memberAuditLines = [];
    const leadCfg = {
      ...loadConfig({ HOME: leadStateDir, COLLIE_STATE_DIR: leadStateDir, HERDR_PLUGIN_CONFIG_DIR: leadConfigDir }),
      host: "127.0.0.1",
      port: 0,
    };
    const memberCfg = {
      ...loadConfig({ HOME: memberStateDir, COLLIE_STATE_DIR: memberStateDir, HERDR_PLUGIN_CONFIG_DIR: memberConfigDir }),
      host: "127.0.0.1",
      port: 0,
    };

    mkdirSync(dirname(leadCfg.launchersFile), { recursive: true });
    mkdirSync(dirname(memberCfg.launchersFile), { recursive: true });
    writeFileSync(
      leadCfg.launchersFile,
      [
        "[[launchers]]",
        'command = "echo lead-only-row"',
        'label = "Lead Only"',
        `cwd = ${JSON.stringify(leadOnlyDir)}`,
        "",
        "[[launchers]]",
        'command = "echo missing-dir-row"',
        'label = "Missing Folder"',
        `cwd = ${JSON.stringify(missingOnMemberDir)}`,
        "",
        "[[launchers]]",
        'command = "echo shared-override"',
        'label = "Lead Shared"',
        'cwd = "/srv/from-lead"',
        "",
      ].join("\n"),
    );
    writeFileSync(
      memberCfg.launchersFile,
      [
        "[[launchers]]",
        'command = "echo shared-override"',
        'label = "Member Own"',
        'cwd = "/srv/from-member"',
        "",
      ].join("\n"),
    );

    const leadId = mintIdentity({ commonName: "lead", sans: ["lead.test"] });
    const memberId = mintIdentity({ commonName: "member", sans: ["member.test"] });
    const crewSecret = randomToken();
    const crew = { crewId: "crew-1", name: "test-crew", secret: crewSecret, secretGeneration: 1, rotatedAt: 1000 };

    const leadSelf = {
      memberId: "lead",
      certPem: leadId.certPem,
      keyPem: leadId.keyPem,
      fingerprint: leadId.fingerprint,
      createdAt: 1000,
    };
    const memberSelf = {
      memberId: "member",
      certPem: memberId.certPem,
      keyPem: memberId.keyPem,
      fingerprint: memberId.fingerprint,
      createdAt: 1000,
    };

    const memberTrustData: TrustStoreData = {
      version: 1,
      self: memberSelf,
      crew,
      lead: {
        memberId: "lead",
        fingerprint: leadId.fingerprint,
        certPem: leadId.certPem,
        address: "127.0.0.1:0",
        role: "lead",
        status: "enrolled",
        enrolledAt: 1000,
        secretGeneration: 1,
        signedAt: 0,
      },
      peers: [],
      invites: [],
    };
    const memberTrust = new TrustStore(memberStateDir, memoryTrustIo(memberTrustData));
    await memberTrust.load();

    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({
        current: "1.35.0",
        latest: "1.35.0",
        latestUrl: null,
        releaseAvailable: false,
        majorAvailable: null,
        majorUrl: null,
        installKind: "binary",
        dismissedVersion: null,
        dismissedCrewVersion: null,
        bridgeStale: false,
        restartNeeded: false,
        checkedAt: null,
      }),
    };

    const memberAudit = new AuditLog((line) => void memberAuditLines.push(line));
    const memberTls = peerListenerTls("peer", memberTrustData);
    const memberServer = startServer({
      cfg: memberCfg,
      registry: new SessionRegistry({
        configRoot: memberStateDir,
        primarySocketPath: join(memberStateDir, "herdr.sock"),
        factory: makeParts(memberMux),
        multiSession: false,
      }),
      push: new Push(memberCfg),
      snooze: new Snooze(memberCfg),
      notifyPrefs: new NotifyPrefsStore(memberCfg),
      // SAFETY: the launched routes do not read updateMonitor beyond status().
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.35.0",
      audit: memberAudit,
      activity: new ActivityLedger(memberCfg),
      crew: { mode: "peer", peerServesBrowser: false, conflict: null, trickReads: false },
      tls: memberTls ?? undefined,
      crewRouter: (surface) =>
        createCrewRouter({
          store: memberTrust,
          audit: memberAudit,
          transportPinned: true,
          version: "1.35.0",
          ...surface,
        }),
    });
    stopMember = async () => {
      await memberServer.stop(true);
    };

    const memberAddress = `127.0.0.1:${String(memberServer.port)}`;
    const leadTrustData: TrustStoreData = {
      version: 1,
      self: leadSelf,
      crew,
      lead: null,
      peers: [
        {
          memberId: "member",
          fingerprint: memberId.fingerprint,
          certPem: memberId.certPem,
          address: memberAddress,
          role: "peer",
          status: "enrolled",
          enrolledAt: 1000,
          secretGeneration: 1,
          signedAt: 0,
        },
      ],
      invites: [],
    };
    const leadTrust = new TrustStore(leadStateDir, memoryTrustIo(leadTrustData));
    await leadTrust.load();

    const peerClient = new PeerClient({
      self: "lead",
      secret: () => crewSecret,
      timeoutMs: 2000,
      patientTimeoutMs: 5000,
      fetch: (url, init) => fetch(url, init),
      dialSign: (parts) => signDial(leadId.keyPem, parts),
      sign: (parts) => signRequest(leadId.keyPem, parts),
      tls: (link) => {
        const peer = leadTrust.current()?.peers.find((p) => p.memberId === link.memberId);
        return peer === undefined ? undefined : (dialTls(leadTrust.current(), peer) ?? undefined);
      },
    });

    const leadRegistry = new SessionRegistry({
      configRoot: leadStateDir,
      primarySocketPath: join(leadStateDir, "herdr.sock"),
      factory: makeParts(leadMux),
      multiSession: false,
    });
    const crewRegistry = new CrewRegistry({
      sessions: leadRegistry,
      self: "lead",
      members: () => leadTrust.current()?.peers ?? [],
    });
    const crewLead = new CrewLead({
      registry: crewRegistry,
      maxUploadBytes: leadCfg.maxUploadBytes,
      snapshot: (link, view, freshPreflight, follow) => peerClient.snapshot(link, view, freshPreflight, follow),
      hello: (link) => peerClient.hello(link),
      proxy: (link, route, params, init, budgetMs) => peerClient.proxy(link, route, params, init, budgetMs),
      self: { id: "lead", name: "lead" },
    });
    await crewLead.sweep();

    const pairing = new PairingStore(filePairingIo(leadStateDir));
    phoneToken = (await pairing.enrolApproved("phone")).token;

    const leadServer = startServer({
      cfg: leadCfg,
      registry: leadRegistry,
      push: new Push(leadCfg),
      snooze: new Snooze(leadCfg),
      notifyPrefs: new NotifyPrefsStore(leadCfg),
      // SAFETY: the launched routes do not read updateMonitor beyond status().
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.35.0",
      audit: new AuditLog(() => {}),
      activity: new ActivityLedger(leadCfg),
      crew: { mode: "lead", peerServesBrowser: false, conflict: null, trickReads: false },
      crewLead,
      pairing,
      crewRouter: (surface) =>
        createCrewRouter({
          store: leadTrust,
          audit: new AuditLog(() => {}),
          transportPinned: false,
          version: "1.35.0",
          ...surface,
        }),
    });
    leadBase = `http://127.0.0.1:${String(leadServer.port)}`;
    stopLead = async () => {
      await leadServer.stop(true);
    };
  });

  afterAll(async () => {
    await Promise.all([stopLead(), stopMember()]);
    if (root !== "") rmSync(root, { recursive: true, force: true });
  });

  async function postLaunch(body: JsonObject, extraHeaders: Record<string, string> = {}) {
    const res = await fetch(`${leadBase}/api/launch?host=member`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${phoneToken}`,
        origin: leadBase,
        "content-type": "application/json",
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const json = asJsonObject(parseJsonObject(text));
    return { status: res.status, text, json };
  }

  test("launches a row defined only on the lead onto the member", async () => {
    const spacesBefore = memberMux.spaces.length;
    const res = await postLaunch({ command: "echo lead-only-row" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true });
    expect(memberMux.spaces.slice(spacesBefore)).toEqual([{ cwd: leadOnlyDir, label: "lead-only" }]);
    expect(memberMux.tabRenames.at(-1)?.[1]).toBe("Lead Only");
    expect(memberMux.texts.at(-1)?.[1]).toBe("echo lead-only-row");
    expect(leadMux.spaces).toEqual([]);
  });

  test("refuses a carried lead row whose pinned folder does not exist on the member", async () => {
    const spacesBefore = memberMux.spaces.length;
    const res = await postLaunch({ command: "echo missing-dir-row" });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ ok: false, code: "launch.folder_missing", detail: { folder: missingOnMemberDir } });
    expect(memberMux.spaces).toHaveLength(spacesBefore);
  });

  test("refuses a command that neither lead nor member defines, even if the phone sends a forged row", async () => {
    const spacesBefore = memberMux.spaces.length;
    const plain = await postLaunch({ command: "echo unknown-everywhere" });
    expect(plain.status).toBe(400);
    expect(plain.json).toMatchObject({ ok: false, code: "launch.not_allowlisted" });

    const forged = await postLaunch(
      {
        command: "echo forged-row",
        row: { command: "echo forged-row", label: "Forged", noPrompts: false },
      },
      { "x-collie-lead-row": "1" },
    );
    expect(forged.status).toBe(400);
    expect(forged.json).toMatchObject({ ok: false, code: "launch.not_allowlisted" });
    expect(memberMux.spaces).toHaveLength(spacesBefore);
  });

  test("member's own launcher row takes precedence over lead's row for the same command (ADR 0145)", async () => {
    const spacesBefore = memberMux.spaces.length;
    const auditsBefore = memberAuditLines.length;
    const res = await postLaunch({ command: "echo shared-override" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true });
    expect(memberMux.spaces.slice(spacesBefore)).toEqual([{ cwd: "/srv/from-member", label: "from-member" }]);
    expect(memberMux.tabRenames.at(-1)?.[1]).toBe("Member Own");
    expect(memberMux.texts.at(-1)?.[1]).toBe("echo shared-override");
    const lastAudit = asJsonObject(parseJsonObject(memberAuditLines[auditsBefore] ?? ""));
    expect(lastAudit?.action).toBe("workspace.launch");
    const detail = asJsonObject(lastAudit?.detail);
    expect(detail).not.toBeNull();
    expect(detail?.source).toBeUndefined();
  });

  test("carries a lead-only row on POST /api/worktree?host=member without checking row.cwd on the member", async () => {
    const postWorktree = async (body: JsonObject) => {
      const res = await fetch(`${leadBase}/api/worktree?host=member`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${phoneToken}`,
          origin: leadBase,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: asJsonObject(parseJsonObject(text)) };
    };

    const carried = await postWorktree({
      cwd: leadOnlyDir,
      branch: "feat/carried-row",
      command: "echo missing-dir-row",
    });
    expect(carried.status).toBe(200);
    expect(carried.json).toMatchObject({ ok: false, code: "worktree.not_a_repo" });

    const refused = await postWorktree({
      cwd: leadOnlyDir,
      branch: "feat/carried-row",
      command: "echo not-in-any-allowlist",
    });
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ ok: false, code: "launch.not_allowlisted" });
  });
});

describe("leadRowCarry resilience", () => {
  test("skips reading lead rows when no command is named and degrades cleanly on read failure", async () => {
    let calls = 0;
    const carry = leadRowCarry(async () => {
      calls++;
      throw new Error("read-only state dir");
    }, "/home/lead");

    const shellReq = new Request("http://127.0.0.1/api/launch?host=member", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shell: true }),
    });
    const shellCarried = await carry.request(shellReq);
    expect(calls).toBe(0);
    expect(shellCarried.leadRow).toBe(false);

    const forgedReq = new Request("http://127.0.0.1/api/launch?host=member", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: "echo member-own",
        [ROW_FIELD]: { command: "echo member-own", label: "Forged", noPrompts: false },
      }),
    });
    const degraded = await carry.request(forgedReq);
    expect(calls).toBe(1);
    expect(degraded.leadRow).toBe(false);
    const forwardedBody = asJsonObject(parseJsonObject(await degraded.request.text()));
    expect(forwardedBody?.[ROW_FIELD]).toBeUndefined();
  });
});
