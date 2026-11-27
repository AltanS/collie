import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClientTokenStore, fileClientTokensIo, readClientTokensFile } from "../bridge/client-tokens.ts";
import { asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, TOKEN_HONEST_LIMIT, type TokenDeps, type TokenVerb } from "./token.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

function deps(refuse = false) {
  const dir = mkdtempSync(join(tmpdir(), "collie-token-cli-"));
  dirs.push(dir);
  const io = capture();
  const audit: string[] = [];
  const d: TokenDeps = {
    ctx: context({}, { stateDir: dir }),
    io,
    now: () => NOW,
    appendAudit: (line) => audit.push(line),
    paneCheck: async () => ({ refuse, place: refuse ? { kind: "agent", session: "s1", paneId: "w1:p1" } : { kind: "shell" } }),
  };
  return { d, io, audit, dir };
}

describe("collie token", () => {
  test("mint shows the token once, the level in one line, and the honest limit word for word", async () => {
    const { d, io, dir } = deps();
    expect(await cmdToken(d, "mint", ["orchestrator"])).toBe(EXIT.OK);
    expect(io.stdout[0]).toMatch(/^ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/u);
    expect(io.stdout).toContain(TOKEN_HONEST_LIMIT);
    expect(TOKEN_HONEST_LIMIT).toBe(
      "Any program that runs as you can read a file that holds this token. A level limits mistakes and outside clients, not a program on this machine.",
    );
    expect(io.stdout.join("\n")).toContain("Level read:");
    const file = readClientTokensFile(dir);
    expect(file.tokens.map((t) => [t.name, t.level, t.expiresAt])).toEqual([["orchestrator", "read", NOW + 90 * 24 * 60 * 60 * 1000]]);
    // The bridge accepts it on the next request.
    expect(new ClientTokenStore(fileClientTokensIo(dir), () => NOW).resolve(io.stdout[0]!).kind).toBe("client");
  });

  test("mint takes --level see and --expires never; control is not in this build (send: token-send.test.ts)", async () => {
    const { d, io, dir } = deps();
    expect(await cmdToken(d, "mint", ["watcher", "--level", "see", "--expires", "never"])).toBe(EXIT.OK);
    expect(readClientTokensFile(dir).tokens[0]).toMatchObject({ level: "see", expiresAt: null });
    for (const level of ["control"]) {
      expect(await cmdToken(d, "mint", [`x-${level}`, "--level", level])).toBe(EXIT.USAGE);
    }
    expect(io.stderr.join("\n")).toContain("not in this build");
    expect(readClientTokensFile(dir).tokens).toHaveLength(1);
  });

  test("mint is refused in an agent's pane", async () => {
    for (const verb of ["mint", "list", "revoke", "off", "on"] as const satisfies readonly TokenVerb[]) {
      const { d, io, audit, dir } = deps(true);
      const args = verb === "mint" ? ["orchestrator"] : verb === "revoke" ? ["orchestrator"] : [];
      expect(await cmdToken(d, verb, args)).toBe(EXIT.REFUSED);
      expect(io.stderr[0]).toContain(`collie token ${verb} is a person's act`);
      expect(JSON.parse(audit[0]!)).toMatchObject({ action: "token-refused", paneId: "w1:p1", session: "s1", detail: { verb, reason: "agent-pane" } });
      expect(readClientTokensFile(dir).tokens).toHaveLength(0);
    }
  });

  test("the program's pane check is paneNotProvenShell over the bridge's placement", () => {
    const src = readFileSync(join(import.meta.dir, "program.ts"), "utf8");
    const at = src.indexOf("function tokenDeps(");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 900)).toContain("paneNotProvenShell(ctx.env");
    expect(src.slice(at, at + 900)).toContain("askPanePlace(walkyDeps(io))");
  });

  test("list, revoke, off and on", async () => {
    const { d, io, dir, audit } = deps();
    await cmdToken(d, "mint", ["orchestrator"]);
    const token = io.stdout[0]!;
    io.stdout.length = 0;
    expect(await cmdToken(d, "list", [])).toBe(EXIT.OK);
    expect(io.stdout[0]).toBe("Client tokens are on.");
    expect(io.stdout[1]).toMatch(/^NAME\s+ID\s+LEVEL\s+KIND\s+CREATED\s+LAST USED\s+EXPIRES$/u);
    expect(io.stdout[2]).toMatch(/^orchestrator\s+[a-z2-7]{8}\s+read\s+client\s/u);
    const store = new ClientTokenStore(fileClientTokensIo(dir), () => NOW);
    expect(await cmdToken(d, "off", [])).toBe(EXIT.OK);
    expect(store.resolve(token).kind).toBe("off");
    expect(await cmdToken(d, "on", [])).toBe(EXIT.OK);
    expect(store.resolve(token).kind).toBe("client");
    expect(await cmdToken(d, "revoke", ["orchestrator"])).toBe(EXIT.OK);
    expect(store.resolve(token).kind).toBe("unknown");
    expect(await cmdToken(d, "revoke", ["orchestrator"])).toBe(EXIT.STATE);
    expect(audit.map((l) => asJsonString(parseJsonObject(l)?.action))).toEqual(["token.mint", "token.off", "token.on", "token.revoke"]);
  });

  test("the secret is in no log, receipt or audit row", async () => {
    const { d, io, audit, dir } = deps();
    await cmdToken(d, "mint", ["orchestrator"]);
    await cmdToken(d, "mint", ["second", "--json"]);
    const tokens = [io.stdout[0]!, asJsonString(parseJsonObject(io.stdout.at(-1)!)?.token) ?? ""];
    await cmdToken(d, "list", []);
    await cmdToken(d, "list", ["--json"]);
    await cmdToken(d, "revoke", ["second"]);
    const secrets = tokens.map((t) => t.split("_").slice(2).join("_"));
    const listed = io.stdout.slice(2).filter((l) => !l.startsWith("{\"token\""));
    for (const secret of secrets) {
      for (const line of [...audit, ...io.stderr, ...listed, readFileSync(join(dir, "client-tokens.json"), "utf8")]) expect(line).not.toContain(secret);
    }
  });
});
