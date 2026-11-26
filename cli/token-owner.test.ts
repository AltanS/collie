import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClientTokenStore, fileClientTokensIo, readClientTokensFile } from "../bridge/client-tokens.ts";
import { asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, OWNER_SENTENCE, TOKEN_HONEST_LIMIT, type TokenDeps } from "./token.ts";

// `collie token mint --owner` and `--out` (M109 spec 04a). The other verbs are token.test.ts.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const TOKEN = /ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}/u;

function deps(over: Partial<TokenDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "collie-token-owner-"));
  dirs.push(dir);
  const io = capture();
  const audit: string[] = [];
  const d: TokenDeps = {
    ctx: context({}, { stateDir: join(dir, "state") }),
    io,
    now: () => NOW,
    appendAudit: (line) => audit.push(line),
    paneCheck: async () => ({ refuse: false, place: { kind: "shell" } }),
    ...over,
  };
  return { d, io, audit, dir, stateDir: join(dir, "state") };
}

describe("collie token mint --owner", () => {
  test("--owner with --level is refused", async () => {
    for (const args of [["desk", "--owner", "--level", "read"], ["desk", "--level", "see", "--owner"], ["desk", "--owner", "--level", "control"]]) {
      const { d, io, stateDir } = deps();
      expect(await cmdToken(d, "mint", args)).toBe(EXIT.USAGE);
      expect(io.stderr[0]).toBe("error: --owner takes no --level: an owner token is your own client, and its reach is fixed");
      expect(io.stdout).toEqual([]);
      expect(existsSync(join(stateDir, "client-tokens.json"))).toBe(false);
    }
  });

  test("mint --owner prints the sentence and, with --out, no token", async () => {
    expect(OWNER_SENTENCE).toBe(
      "This token acts as you, here and on every machine of the crew this machine leads: it can type into every session, answer permission questions, start and close sessions. Any program that runs as you can read the file that holds it. Give it only to your own client.",
    );
    // Without --out: the token once, then the kind, the sentence and the honest limit.
    const plain = deps();
    expect(await cmdToken(plain.d, "mint", ["desk-tui", "--owner"])).toBe(EXIT.OK);
    expect(plain.io.stdout[0]).toMatch(new RegExp(`^${TOKEN.source}$`, "u"));
    expect(plain.io.stdout).toContain(OWNER_SENTENCE);
    expect(plain.io.stdout).toContain(TOKEN_HONEST_LIMIT);
    expect(plain.io.stdout.join("\n")).toContain("kind owner");
    expect(readClientTokensFile(plain.stateDir).tokens).toMatchObject([{ name: "desk-tui", level: "read", owner: true }]);
    const principal = new ClientTokenStore(fileClientTokensIo(plain.stateDir), () => NOW).resolve(plain.io.stdout[0]!);
    expect(principal).toMatchObject({ kind: "client", principal: { name: "desk-tui", owner: true } });
    // The audit says the kind and never the secret.
    expect(parseJsonObject(plain.audit[0]!)).toMatchObject({ action: "token.mint", detail: { name: "desk-tui", kind: "owner", level: "read" } });
    expect(plain.audit.join("\n")).not.toMatch(TOKEN);

    // With --out: the token is in the file, owner-only, and nowhere in the output.
    const withOut = deps();
    const path = join(withOut.dir, "tui-token");
    expect(await cmdToken(withOut.d, "mint", ["desk-tui", "--owner", "--out", path])).toBe(EXIT.OK);
    const printed = withOut.io.stdout.join("\n") + withOut.io.stderr.join("\n");
    expect(printed).not.toMatch(TOKEN);
    expect(printed).toContain(path);
    expect(withOut.io.stdout).toContain(OWNER_SENTENCE);
    const held = readFileSync(path, "utf8");
    expect(held).toMatch(new RegExp(`^${TOKEN.source}\\n$`, "u"));
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(new ClientTokenStore(fileClientTokensIo(withOut.stateDir), () => NOW).resolve(held.trim()).kind).toBe("client");
  });

  test("--out never writes over a file, and a refused --out mints nothing", async () => {
    const { d, io, dir, stateDir } = deps();
    const path = join(dir, "in-the-way");
    writeFileSync(path, "keep me\n");
    expect(await cmdToken(d, "mint", ["desk-tui", "--owner", "--out", path])).toBe(EXIT.STATE);
    expect(io.stderr.join("\n")).toContain("Collie never writes over a file");
    expect(readFileSync(path, "utf8")).toBe("keep me\n");
    expect(readClientTokensFile(stateDir).tokens).toEqual([]);
    // A file that cannot be made private is removed again, and nothing is minted.
    const noAcl = deps({ makePrivate: () => "icacls exited 5" });
    const other = join(noAcl.dir, "tui-token");
    expect(await cmdToken(noAcl.d, "mint", ["desk-tui", "--owner", "--out", other])).toBe(EXIT.FAIL);
    expect(noAcl.io.stderr.join("\n")).toContain("could not make");
    expect(existsSync(other)).toBe(false);
    expect(readClientTokensFile(noAcl.stateDir).tokens).toEqual([]);
    // A folder that is not there: refused the same way.
    expect(await cmdToken(noAcl.d, "mint", ["desk-tui", "--owner", "--out", join(noAcl.dir, "no-such", "t")])).toBe(EXIT.FAIL);
    expect(readClientTokensFile(noAcl.stateDir).tokens).toEqual([]);
  });

  test("--json with --out names the file and no token; list shows the kind", async () => {
    const { d, io, dir, stateDir } = deps();
    const path = join(dir, "tui-token");
    expect(await cmdToken(d, "mint", ["desk-tui", "--owner", "--out", path, "--json"])).toBe(EXIT.OK);
    const answer = parseJsonObject(io.stdout[0]!) ?? {};
    expect(answer.token).toBeUndefined();
    expect(asJsonString(answer.tokenFile)).toBe(path);
    expect(answer.kind).toBe("owner");
    expect(io.stdout.join("\n")).not.toMatch(TOKEN);
    // A plain client minted beside it, and the list.
    expect(await cmdToken(d, "mint", ["orchestrator", "--out", join(dir, "agent-token")])).toBe(EXIT.OK);
    io.stdout.length = 0;
    expect(await cmdToken(d, "list", [])).toBe(EXIT.OK);
    const table = io.stdout.join("\n");
    expect(table).toMatch(/desk-tui\s+[a-z2-7]{8}\s+read\s+owner/u);
    expect(table).toMatch(/orchestrator\s+[a-z2-7]{8}\s+read\s+client/u);
    io.stdout.length = 0;
    expect(await cmdToken(d, "list", ["--json"])).toBe(EXIT.OK);
    const listed = parseJsonObject(io.stdout[0]!)?.tokens;
    expect(Array.isArray(listed) ? listed.map((t) => [parseJsonObject(JSON.stringify(t))?.name, parseJsonObject(JSON.stringify(t))?.kind]) : []).toEqual([
      ["desk-tui", "owner"],
      ["orchestrator", "client"],
    ]);
    expect(readClientTokensFile(stateDir).tokens).toHaveLength(2);
  });
});
