// The Send Protocol against the scripted fake multiplexer: part owner (M109 spec 04a). A send of the owner's
// own client is the owner's own turn, through the same entry a phone's and a door's send take: the record
// and the receipts route say `via: "token"` and the client record, where the door writes its caller. The rig
// is `protocol.rig.ts`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJsonObject } from "../../web/src/lib/json.ts";
import { runAsClient } from "../client-mark.ts";
import { sendReceiptsRoute } from "../server.ts";
import { RequestStore } from "./requests.ts";
import { nextId, rig, useScratchDir } from "./protocol.rig.ts";

useScratchDir();

const stores: string[] = [];
afterEach(() => {
  for (const made of stores.splice(0)) rmSync(made, { recursive: true, force: true });
});

const OWNER = { kind: "owner", name: "desk-tui", id: "abcdefgh", claims: "collie-tui/0.0.11" } as const;

describe("a send of the owner's client", () => {
  test("an owner send is the owner's turn with via token on the receipt", async () => {
    const storeDir = mkdtempSync(join(tmpdir(), "collie-owner-sends-"));
    stores.push(storeDir);
    const { deps, pane, protocol } = rig({ storeDir });
    const id = nextId();
    const answer = await runAsClient(OWNER, () => protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    // The same send a phone makes: typed, submitted, sent.
    expect(answer.receipt?.outcome).toBe("sent");
    expect(pane.calls.length).toBeGreaterThan(0);
    expect(deps.store.get(id)).toMatchObject({ via: "token", client: OWNER });
    expect(deps.store.get(id)?.caller).toBeUndefined();
    // On disk, across a restart, and on the receipts route.
    expect(new RequestStore(storeDir, () => 0).get(id)).toMatchObject({ via: "token", client: OWNER });
    const wire = parseJsonObject(await sendReceiptsRoute({ send: protocol, driver: undefined }, "%1", null).text());
    const rows = Array.isArray(wire?.receipts) ? wire.receipts : [];
    expect(rows.map((row) => parseJsonObject(JSON.stringify(row)))).toEqual([expect.objectContaining({ requestId: id, outcome: "sent", via: "token", client: OWNER })]);
    // The record holds the name and the public id, never a token.
    for (const name of readdirSync(storeDir)) expect(readFileSync(join(storeDir, name), "utf8")).not.toContain("ct_");
    // A retry with the same id types nothing again, as for the phone.
    const typed = pane.calls.length;
    const again = await runAsClient(OWNER, () => protocol.handle({ id, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    expect(again.receipt?.requestId).toBe(id);
    expect(pane.calls.length).toBe(typed);
  });

  test("a send of a plain client or of the phone names no client", async () => {
    const { deps, protocol } = rig();
    const phone = nextId();
    await protocol.handle({ id: phone, text: "hello there, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" });
    expect(deps.store.get(phone)?.via).toBeUndefined();
    expect(deps.store.get(phone)?.client).toBeUndefined();
    const plain = nextId();
    await runAsClient({ name: "orchestrator", id: "bcdefghi" }, () => protocol.handle({ id: plain, text: "and once more, agent", mode: "send" }, { session: "main", paneId: "%1", harness: "claude" }));
    expect(deps.store.get(plain)?.client).toBeUndefined();
  });

  test("a stored client that is not an owner record is dropped, and the record stays", () => {
    const storeDir = mkdtempSync(join(tmpdir(), "collie-owner-sends-"));
    stores.push(storeDir);
    const { deps } = rig({ storeDir });
    const id = nextId();
    runAsClient(OWNER, () => deps.store.accept({ id, session: "main", paneId: "%1", paneGeneration: "g", surfaceRevision: 1, mode: "send", text: "x" }));
    const path = join(storeDir, readdirSync(storeDir).find((n) => n.includes(id))!);
    const raw = parseJsonObject(readFileSync(path, "utf8"))!;
    for (const client of [{ ...OWNER, kind: "device" }, { kind: "owner", name: "", id: "abcdefgh" }, "owner"]) {
      writeFileSync(path, JSON.stringify({ ...raw, client }));
      const read = new RequestStore(storeDir, () => 0).get(id);
      expect(read?.id).toBe(id);
      expect(read?.client).toBeUndefined();
      expect(read?.via).toBeUndefined();
    }
  });
});
