import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CLIENT_SEEN_FILENAME,
  CLIENT_TOKENS_FILENAME,
  ClientTokenStore,
  ClientTokensUnreadableError,
  coerceClientTokens,
  EMPTY_CLIENT_TOKENS,
  fileClientTokensIo,
  findClient,
  isClientTokenText,
  mintClientToken,
  readClientSeenFile,
  readClientTokensFile,
  revokeClientToken,
  splitClientToken,
  switchClientTokens,
  writeClientTokensFile,
} from "./client-tokens.ts";
import { isStateSecretName } from "./acl-policy.ts";
import { coerceRegistry, DEVICES_FILENAME, filePairingIo, PairingStore, sha256Hex } from "./pairing.ts";
import { syncedDevicesOf } from "./crew/standby-devices.ts";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "collie-client-tokens-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

/** A file with one minted token, and the token text. */
function minted(level: "see" | "read" = "read", name = "orchestrator", lifetimeMs: number | null = 86_400_000) {
  const out = mintClientToken(EMPTY_CLIENT_TOKENS, { name, level, now: NOW, lifetimeMs });
  if (!out.ok) throw new Error(out.reason);
  return out;
}

describe("the token text", () => {
  test("a minted token is ct_<8 base32>_<43 base64url>, and only the hash of its secret is stored", () => {
    const { token, entry, file } = minted();
    expect(token).toMatch(/^ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/u);
    const parts = splitClientToken(token)!;
    expect(parts.id).toBe(entry.id);
    expect(entry.tokenHash).toBe(sha256Hex(parts.secret));
    expect(JSON.stringify(file)).not.toContain(parts.secret);
  });

  test("a device token and a run token are never read as client tokens", () => {
    const device = Buffer.alloc(32, 7).toString("base64url");
    expect(device.length).toBe(43);
    expect(isClientTokenText(device)).toBe(false);
    expect(isClientTokenText(null)).toBe(false);
  });

  test("a wrong secret, an unknown id, a malformed bearer and an expired token are all nobody", () => {
    const { token, file, entry } = minted();
    expect(findClient(file, token, NOW)?.name).toBe("orchestrator");
    const parts = splitClientToken(token)!;
    expect(findClient(file, `ct_${parts.id}_${"A".repeat(43)}`, NOW)).toBeNull();
    expect(findClient(file, `ct_aaaaaaaa_${parts.secret}`, NOW)).toBeNull();
    expect(findClient(file, "ct_short", NOW)).toBeNull();
    expect(findClient(file, token, entry.expiresAt!)).toBeNull();
  });

  test("control cannot be minted in this build; send can (M109 spec 04)", () => {
    expect(mintClientToken(EMPTY_CLIENT_TOKENS, { name: "x", level: "send", now: NOW, lifetimeMs: null })).toMatchObject({ ok: true, entry: { level: "send" } });
    for (const level of ["control"] as const) {
      expect(mintClientToken(EMPTY_CLIENT_TOKENS, { name: "x", level, now: NOW, lifetimeMs: null })).toEqual({ ok: false, reason: "level-not-in-build" });
    }
  });

  test("a name is letters, digits and ._- and never holds a colon; a taken name is refused", () => {
    expect(mintClientToken(EMPTY_CLIENT_TOKENS, { name: "token:x", level: "read", now: NOW, lifetimeMs: null })).toEqual({ ok: false, reason: "bad-name" });
    const { file } = minted();
    expect(mintClientToken(file, { name: "orchestrator", level: "see", now: NOW, lifetimeMs: null })).toEqual({ ok: false, reason: "name-taken" });
  });
});

describe("the file's reading rule", () => {
  test("a malformed level or expiry drops or expires the entry", () => {
    const { entry } = minted();
    const read = coerceClientTokens({
      version: 1,
      tokens: [
        { ...entry, level: "admin" },
        { ...entry, id: "bbbbbbbb", name: "two", expiresAt: "soon" },
        { ...entry, id: "cccccccc", name: "three", tokenHash: "" },
        { ...entry, id: "dddddddd", name: "four", expiresAt: null },
      ],
    });
    expect(read.tokens.map((t) => [t.name, t.expiresAt])).toEqual([
      ["two", 0],
      ["four", null],
    ]);
    expect(read.off).toBe(false);
    expect(coerceClientTokens({ off: "yes" }).off).toBe(true);
  });

  test("a record with no kind is a device with full rights: the phone's registry does not change", () => {
    const device = { label: "phone", tokenHash: sha256Hex("t"), createdAt: 1, lastSeenAt: 2 };
    // Read exactly as before: no new field, no level, no kind.
    expect(coerceRegistry({ devices: [device] })).toEqual({ devices: [device] });
  });

  test("syncedDevicesOf never holds a client: tokens are not in the registry the deputy gets", () => {
    const dir = scratch();
    writeClientTokensFile(dir, minted().file);
    writeFileSync(join(dir, DEVICES_FILENAME), JSON.stringify({ devices: [{ label: "phone", tokenHash: sha256Hex("t"), createdAt: 1, lastSeenAt: 1 }] }));
    const registry = new PairingStore(filePairingIo(dir)).registry();
    expect(syncedDevicesOf(registry).map((d) => d.label)).toEqual(["phone"]);
  });

  test("the token files are state secrets (acl-policy, Files view)", () => {
    expect(isStateSecretName(CLIENT_TOKENS_FILENAME)).toBe(true);
    expect(isStateSecretName(CLIENT_SEEN_FILENAME)).toBe(true);
    expect(isStateSecretName(`${CLIENT_TOKENS_FILENAME}.4242.tmp`)).toBe(true);
  });
});

describe("the store over real files", () => {
  test("revoke and off apply to the next request", () => {
    const dir = scratch();
    const one = minted();
    const two = mintClientToken(one.file, { name: "script", level: "see", now: NOW, lifetimeMs: null });
    if (!two.ok) throw new Error(two.reason);
    writeClientTokensFile(dir, two.file);
    const store = new ClientTokenStore(fileClientTokensIo(dir), () => NOW);
    expect(store.resolve(one.token).kind).toBe("client");
    writeClientTokensFile(dir, revokeClientToken(readClientTokensFile(dir), "orchestrator")!.file);
    expect(store.resolve(one.token).kind).toBe("unknown");
    expect(store.resolve(two.token).kind).toBe("client");
    writeClientTokensFile(dir, switchClientTokens(readClientTokensFile(dir), true));
    expect(store.resolve(two.token).kind).toBe("off");
    writeClientTokensFile(dir, switchClientTokens(readClientTokensFile(dir), false));
    expect(store.resolve(two.token).kind).toBe("client");
  });

  test("a missing file is no client; an unreadable one throws, and the CLI read throws too", () => {
    const dir = scratch();
    const store = new ClientTokenStore(fileClientTokensIo(dir), () => NOW);
    expect(store.resolve(minted().token).kind).toBe("unknown");
    writeFileSync(join(dir, CLIENT_TOKENS_FILENAME), "{ torn");
    expect(() => store.resolve(minted().token)).toThrow(ClientTokensUnreadableError);
    expect(() => readClientTokensFile(dir)).toThrow(ClientTokensUnreadableError);
  });

  test("a revoke by the CLI is not undone by a seen stamp: the bridge never writes the token file", async () => {
    const dir = scratch();
    const one = minted();
    writeClientTokensFile(dir, one.file);
    const store = new ClientTokenStore(fileClientTokensIo(dir), () => NOW);
    expect(store.resolve(one.token).kind).toBe("client");
    const before = readFileSync(join(dir, CLIENT_TOKENS_FILENAME), "utf8");
    writeClientTokensFile(dir, revokeClientToken(readClientTokensFile(dir), one.entry.id)!.file);
    const revoked = readFileSync(join(dir, CLIENT_TOKENS_FILENAME), "utf8");
    store.noteUsed(one.entry.id);
    await store.idle();
    expect(readFileSync(join(dir, CLIENT_TOKENS_FILENAME), "utf8")).toBe(revoked);
    expect(revoked).not.toBe(before);
    expect(Object.fromEntries(readClientSeenFile(dir))).toEqual({ [one.entry.id]: NOW });
    expect(store.resolve(one.token).kind).toBe("unknown");
  });
});
