import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivityLedger } from "../activity.ts";
import { AuditLog } from "../audit.ts";
import { ClientTokenStore, EMPTY_CLIENT_TOKENS, fileClientTokensIo, mintClientToken, writeClientTokensFile, type ClientTokenFile } from "../client-tokens.ts";
import { loadConfig } from "../config.ts";
import { muxOk } from "../mux/types.ts";
import { NotifyPrefsStore } from "../notify-prefs.ts";
import { filePairingIo, PairingStore } from "../pairing.ts";
import { Push } from "../push.ts";
import { startServer } from "../server.ts";
import { SessionRegistry, type SessionParts } from "../sessions.ts";
import { Snooze } from "../snooze.ts";
import type { UpdateMonitor } from "../update.ts";
import { ClientBoxes } from "../walky/client-box.ts";
import { asJsonObject, parseJsonObject } from "../../web/src/lib/json.ts";
import type { JsonObject } from "../json.ts";
import { askRig, uuid } from "./ask-rig.ts";
import { ClientAsks } from "./client-ask.ts";

// The ask routes of a `send` token (M109 spec 04, build 2) on the real front door, an ephemeral loopback port and a
// scratch state folder: who reaches them, a whole round from the post to the answer, and that no audit line holds
// the person's words. The work behind them is client-ask.test.ts.

function stubPart<T>(impl: Partial<T>): T {
  // SAFETY: a session with no panes is asked `current()`, `noteAttention()`, `listSessions`, `stop` and `clearAll` only.
  return impl as T;
}

const emptyParts = (): SessionParts => ({
  herdr: stubPart<SessionParts["herdr"]>({ listSessions: () => Promise.resolve(muxOk([])) }),
  engine: stubPart<SessionParts["engine"]>({ current: () => ({ agents: [], shellPanes: [], workspaces: [], tabs: [], bridge: "connected" }), noteAttention: () => undefined, stop: () => undefined }),
  poker: stubPart<SessionParts["poker"]>({ stop: () => undefined }),
  notifications: stubPart<SessionParts["notifications"]>({ clearAll: () => undefined }),
});

interface Minted {
  readonly file: ClientTokenFile;
  readonly token: string;
}

function mint(file: ClientTokenFile, name: string, owner = false): Minted {
  const request = { name, level: "read" as const, now: Date.now(), lifetimeMs: 86_400_000 };
  const made = mintClientToken(file, owner ? { ...request, owner: true } : request);
  if (!made.ok) throw new Error(made.reason);
  return { file: made.file, token: made.token };
}

describe("the ask routes of a send token", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "collie-client-ask-server-"));
  let base = "";
  let stop: () => void = () => undefined;
  const tokens = { phone: "", read: "", send: "", owner: "" };
  const audited: string[] = [];
  const r = askRig();

  beforeAll(async () => {
    const cfg = { ...loadConfig({ HOME: stateDir, COLLIE_STATE_DIR: stateDir }), host: "127.0.0.1", port: 0 };
    const pairing = new PairingStore(filePairingIo(stateDir));
    tokens.phone = (await pairing.enrolApproved("phone")).token;
    const a = mint(EMPTY_CLIENT_TOKENS, "reader");
    const b = mint(a.file, "nightly-report");
    const c = mint(b.file, "desk-tui", true);
    writeClientTokensFile(stateDir, { ...c.file, tokens: c.file.tokens.map((t) => (t.name === "nightly-report" ? { ...t, level: "send" } : t)) });
    tokens.read = a.token;
    tokens.send = b.token;
    tokens.owner = c.token;
    const clients = new ClientTokenStore(fileClientTokensIo(stateDir));
    const boxes = new ClientBoxes(join(stateDir, "walky"), (id) => clients.liveById(id, "send"));
    const hill = askRig(undefined, () => ({
      clientLive: (id) => clients.liveById(id, "send"),
      clientAnswered: (decision) => {
        const answer = decision.answer;
        if (decision.from.clientId === undefined || answer === null || decision.state !== "answered") return;
        boxes.addAnswer(decision.from.clientId, { askId: decision.id, state: decision.state, intent: answer.intent, label: answer.label, text: answer.text });
      },
      audit: (entry) => audited.push(JSON.stringify(entry)),
    }));
    Object.assign(r, hill);
    const clientAsks = new ClientAsks({ hill: hill.hill, boxes, audit: (action, detail) => audited.push(JSON.stringify({ action, detail })) });
    const updateMonitor: Pick<UpdateMonitor, "status"> = {
      status: () => ({ current: "1.0.0", latest: "1.0.0", latestUrl: null, releaseAvailable: false, majorAvailable: null, majorUrl: null, installKind: "binary", dismissedVersion: null, dismissedCrewVersion: null, bridgeStale: false, restartNeeded: false, checkedAt: null }),
    };
    const server = startServer({
      cfg,
      registry: new SessionRegistry({ configRoot: stateDir, primarySocketPath: join(stateDir, "herdr.sock"), factory: emptyParts, multiSession: false }),
      push: new Push(cfg),
      snooze: new Snooze(cfg),
      notifyPrefs: new NotifyPrefsStore(cfg),
      // SAFETY: the routes asked here never read the monitor; the snapshot route would read `status()` only.
      updateMonitor: updateMonitor as UpdateMonitor,
      version: "1.0.0",
      audit: new AuditLog((line) => {
        audited.push(JSON.stringify(line));
      }),
      activity: new ActivityLedger(cfg),
      crew: { mode: "solo", peerServesBrowser: false, conflict: null, trickReads: false },
      pairing,
      clients,
      clientAsks,
    });
    base = `http://127.0.0.1:${String(server.port)}`;
    stop = () => void server.stop(true);
  });

  afterAll(() => {
    stop();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  const question = { question: "Run the nightly report again?", options: [{ label: "Run it again now" }, { label: "Skip it tonight" }], requestId: "req-00000001" };
  const post = (token: string, payload: JsonObject = question): Promise<Response> => fetch(`${base}/api/client/ask`, { method: "POST", headers: headers(token), body: JSON.stringify(payload) });
  const json = async (res: Response) => asJsonObject(parseJsonObject(await res.text()));

  test("a paired device, the owner's client and a read token are refused on every ask route", async () => {
    for (const who of ["phone", "owner", "read"] as const) {
      const status = (await fetch(`${base}/api/client/ask/ak_000000000000`, { headers: headers(tokens[who]) })).status;
      const withdraw = (await fetch(`${base}/api/client/ask/ak_000000000000`, { method: "DELETE", headers: headers(tokens[who]) })).status;
      expect({ who, post: (await post(tokens[who])).status, status, withdraw }).toEqual({ who, post: 403, status: 403, withdraw: 403 });
    }
    expect(r.hill.list().open).toHaveLength(0);
  });

  test("a round: post, read, the person's answer, read again; nothing is typed and no audit line holds the words", async () => {
    const posted = await post(tokens.send);
    const text = await posted.text();
    expect({ status: posted.status, text }).toMatchObject({ status: 200 });
    const ask = asJsonObject(parseJsonObject(text))?.ask;
    const id = String(asJsonObject(ask)?.id ?? "");
    expect(asJsonObject(ask)).toMatchObject({ state: "open", question: "Run the nightly report again?" });
    const open = await json(await fetch(`${base}/api/client/ask/${id}`, { headers: headers(tokens.send) }));
    expect(asJsonObject(open?.ask)?.state).toBe("open");
    await r.hill.answerAsks({ rid: uuid(90), answers: [{ id, intent: "own", text: "SECRET-ANSWER-WORDS" }] }, "Pixel 9");
    const read = await json(await fetch(`${base}/api/client/ask/${id}?wait=2`, { headers: headers(tokens.send) }));
    expect(asJsonObject(read?.ask)).toMatchObject({ state: "answered", answer: { choice: "own", text: "SECRET-ANSWER-WORDS" } });
    expect(r.sent).toHaveLength(0);
    expect(audited.length).toBeGreaterThan(0);
    for (const line of audited) expect(line).not.toContain("SECRET-ANSWER-WORDS");
  });

  test("a body that names a file is ask.not_plain; a withdraw by another route works once", async () => {
    const bad = await post(tokens.send, { ...question, requestId: "req-00000002", files: ["/etc/hosts"] });
    expect(bad.status).toBe(400);
    expect((await json(bad))?.code).toBe("ask.not_plain");
    const made = await json(await post(tokens.send, { ...question, requestId: "req-00000004" }));
    const id = String(asJsonObject(made?.ask)?.id ?? "");
    expect((await fetch(`${base}/api/client/ask/${id}`, { method: "DELETE", headers: headers(tokens.send) })).status).toBe(200);
    const again = await fetch(`${base}/api/client/ask/${id}`, { method: "DELETE", headers: headers(tokens.send) });
    expect(again.status).toBe(409);
  });

  test("on a bridge with no crew a `?host=` of any other machine is refused on every ask route; no host is unchanged", async () => {
    const id = String(asJsonObject((await json(await post(tokens.send, { ...question, requestId: "req-00000005" })))?.ask)?.id ?? "");
    const open = r.hill.list().open.length;
    for (const host of ["desk", "inst-member-b2", "a%20b"]) {
      const path = (rest: string) => `${base}/api/client/ask${rest}?host=${host}`;
      const calls = [
        await fetch(path(""), { method: "POST", headers: headers(tokens.send), body: JSON.stringify({ ...question, requestId: "req-00000006" }) }),
        await fetch(path(`/${id}`), { headers: headers(tokens.send) }),
        await fetch(path(`/${id}`), { method: "DELETE", headers: headers(tokens.send) }),
      ];
      for (const call of calls) expect({ host, status: call.status, code: (await json(call))?.code }).toEqual({ host, status: 400, code: "ask.no_host" });
    }
    // Nothing was posted or taken back, and a blank host is this machine.
    expect(r.hill.list().open).toHaveLength(open);
    expect((await fetch(`${base}/api/client/ask/${id}?host=`, { headers: headers(tokens.send) })).status).toBe(200);
    expect((await fetch(`${base}/api/client/ask/${id}`, { method: "DELETE", headers: headers(tokens.send) })).status).toBe(200);
  });

  test("a bridge with a crew keeps the crew's host selector for these routes (pinned by source)", () => {
    const src = readFileSync(join(import.meta.dir, "../server.ts"), "utf8");
    expect(src).toContain("const clientHost = crewHandler ? host : selectHostFrom(url);");
    expect(src).toContain('if (clientHost.kind !== "local") return clientAnswerResponse(askRefusal("ask.no_host"));');
  });
});
