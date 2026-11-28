import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClientTokenStore, fileClientTokensIo, readClientTokensFile } from "../bridge/client-tokens.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, CONTROL_WARNING, LEVEL_LINES, type TokenDeps } from "./token.ts";

// `collie token mint --level control` (M109 spec 05): mintable now, with its warning before the mint, and refused
// in an agent's pane like every token verb. A scratch state folder only; the token printed here is a test's own.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

function deps(refuse = false) {
  const dir = mkdtempSync(join(tmpdir(), "collie-token-control-"));
  dirs.push(dir);
  const io = capture();
  const order: string[] = [];
  const d: TokenDeps = {
    ctx: context({}, { stateDir: dir }),
    io: { ...io, out: (line: string) => (order.push("out"), io.out(line)), err: (line: string) => (order.push(`err:${line}`), io.err(line)) },
    now: () => NOW,
    appendAudit: () => undefined,
    paneCheck: async () => ({ refuse, place: { kind: "shell" } }),
  };
  return { d, io, dir, order };
}

describe("a control token", () => {
  test("mint --level control prints the warning before it mints, then the level line", async () => {
    const { d, io, dir, order } = deps();
    expect(CONTROL_WARNING).toBe(
      "A control token can start the launchers.toml rows you mark with token = true, and stop the sessions it started. A row with a fixed folder starts only there; a row without one starts in any folder. A level is not a wall between programs of the same user: give this token only to a program you trust. Turn every token off with: collie token off",
    );
    expect(await cmdToken(d, "mint", ["conductor", "--level", "control"])).toBe(EXIT.OK);
    expect(order[0]).toBe(`err:${CONTROL_WARNING}`);
    expect(io.stdout[0]).toMatch(/^ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/u);
    expect(io.stdout.join("\n")).toContain(LEVEL_LINES.control);
    expect(LEVEL_LINES.control).toContain("experimental");
    expect(readClientTokensFile(dir).tokens.map((t) => [t.name, t.level])).toEqual([["conductor", "control"]]);
    expect(new ClientTokenStore(fileClientTokensIo(dir), () => NOW).resolve(io.stdout[0]!)).toMatchObject({ kind: "client", principal: { level: "control", name: "conductor" } });
    // A send token gets its own warning, never this one.
    const send = deps();
    expect(await cmdToken(send.d, "mint", ["bot", "--level", "send"])).toBe(EXIT.OK);
    expect(send.io.stderr.join("\n")).not.toContain(CONTROL_WARNING);
  });

  test("mint --level control is refused in an agent's pane, and nothing is minted", async () => {
    const { d, io, dir } = deps(true);
    expect(await cmdToken(d, "mint", ["conductor", "--level", "control"])).toBe(EXIT.REFUSED);
    expect(io.stdout).toEqual([]);
    expect(io.stderr.join("\n")).not.toContain(CONTROL_WARNING);
    expect(readClientTokensFile(dir).tokens).toEqual([]);
  });

  test("an owner token still takes no level, control included", async () => {
    const { d, dir } = deps();
    expect(await cmdToken(d, "mint", ["desk", "--owner", "--level", "control"])).toBe(EXIT.USAGE);
    expect(readClientTokensFile(dir).tokens).toEqual([]);
  });
});
