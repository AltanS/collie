import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClientTokenStore, fileClientTokensIo, readClientTokensFile } from "../bridge/client-tokens.ts";
import { parseJsonObject } from "../web/src/lib/json.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, TOKEN_HONEST_LIMIT, writeNewSecretFile, type TokenDeps } from "./token.ts";

// `collie token mint <name> --out <file>` (M109 spec 03): the token goes into a new owner-only file, never
// onto the screen. The rest of the verb is token.test.ts.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const ANY_CLIENT_TOKEN = /ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}/u;

function deps(refuse = false) {
  const dir = mkdtempSync(join(tmpdir(), "collie-token-out-"));
  dirs.push(dir);
  const io = capture();
  const d: TokenDeps = {
    ctx: context({}, { stateDir: join(dir, "state") }),
    io,
    now: () => NOW,
    appendAudit: () => undefined,
    paneCheck: async () => ({ refuse, place: refuse ? { kind: "agent", session: "s1", paneId: "w1:p1" } : { kind: "shell" } }),
  };
  return { d, io, dir };
}

describe("collie token mint --out", () => {
  test("mint --out writes an owner-only file and refuses to overwrite", async () => {
    const { d, io, dir } = deps();
    const out = join(dir, "orchestrator.token");
    expect(await cmdToken(d, "mint", ["orchestrator", "--out", out])).toBe(EXIT.OK);
    // The file holds the token on its first line; the screen says where, never what.
    const token = readFileSync(out, "utf8").split("\n")[0]!;
    expect(token).toMatch(ANY_CLIENT_TOKEN);
    expect([...io.stdout, ...io.stderr].join("\n")).not.toMatch(ANY_CLIENT_TOKEN);
    expect(io.stdout[0]).toBe(`The token is in ${out}, readable by your account only. It is not shown here.`);
    expect(io.stdout).toContain(TOKEN_HONEST_LIMIT);
    if (process.platform !== "win32") expect(statSync(out).mode & 0o777).toBe(0o600);
    // The bridge accepts it.
    expect(new ClientTokenStore(fileClientTokensIo(join(dir, "state")), () => NOW).resolve(token).kind).toBe("client");

    // A second mint to the same path: refused, the file unchanged, and no second token minted.
    expect(await cmdToken(d, "mint", ["other", "--out", out])).toBe(EXIT.STATE);
    expect(io.stderr.join("\n")).toContain("Collie never writes over a file");
    expect(readFileSync(out, "utf8").split("\n")[0]).toBe(token);
    expect(readClientTokensFile(join(dir, "state")).tokens.map((t) => t.name)).toEqual(["orchestrator"]);
  });

  test("--json with --out names the file and holds no token", async () => {
    const { d, io, dir } = deps();
    const out = join(dir, "w.token");
    expect(await cmdToken(d, "mint", ["watcher", "--level", "see", "--out", out, "--json"])).toBe(EXIT.OK);
    const body = parseJsonObject(io.stdout[0] ?? "");
    expect(body).toMatchObject({ tokenFile: out, name: "watcher", level: "see", experimental: true });
    expect(io.stdout.join("\n")).not.toMatch(ANY_CLIENT_TOKEN);
  });

  test("the pane guard refuses --out as it refuses mint, and writes no file", async () => {
    const { d, dir } = deps(true);
    const out = join(dir, "agent.token");
    expect(await cmdToken(d, "mint", ["sneaky", "--out", out])).toBe(EXIT.REFUSED);
    expect(existsSync(out)).toBe(false);
  });

  test("a token file that cannot be written removes the new file again", async () => {
    const { d, dir } = deps();
    // The state folder's place holds a file, so the token file cannot be written there.
    writeFileSync(join(dir, "state"), "not a folder");
    const out = join(dir, "x.token");
    expect(await cmdToken(d, "mint", ["x", "--out", out])).toBe(EXIT.FAIL);
    expect(existsSync(out)).toBe(false);
  });

  test("the writer creates, never replaces", () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-token-out-"));
    dirs.push(dir);
    const path = join(dir, "t");
    expect(writeNewSecretFile(path, "one\n")).toEqual({ ok: true });
    const again = writeNewSecretFile(path, "two\n");
    expect(again.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("one\n");
  });
});
