import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClientTokenStore, fileClientTokensIo, readClientTokensFile } from "../bridge/client-tokens.ts";
import { clientBoxesDir, clientBoxPath } from "../bridge/walky/client-box.ts";
import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, LEVEL_LINES, SEND_WARNING, type TokenDeps } from "./token.ts";

// `collie token mint --level send` (M109 spec 04): the warning before the mint, and the mailbox that goes with a
// revoke. A scratch state folder only; the token printed here is a test's own and stays in memory.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

function deps() {
  const dir = mkdtempSync(join(tmpdir(), "collie-token-send-"));
  dirs.push(dir);
  const io = capture();
  const order: string[] = [];
  const d: TokenDeps = {
    ctx: context({}, { stateDir: dir }),
    io: { ...io, out: (line: string) => (order.push("out"), io.out(line)), err: (line: string) => (order.push(`err:${line}`), io.err(line)) },
    now: () => NOW,
    appendAudit: () => undefined,
    paneCheck: async () => ({ refuse: false, place: { kind: "shell" } }),
  };
  return { d, io, dir, order };
}

describe("a send token", () => {
  test("mint --level send prints the decided warning before it mints, then the level line", async () => {
    const { d, io, dir, order } = deps();
    expect(SEND_WARNING).toBe(
      "This token can put messages into every agent session, here and on every machine of the crew this machine leads. The agent sees that a program wrote them. Any program that runs as you can read the file that holds it.",
    );
    expect(await cmdToken(d, "mint", ["build-bot", "--level", "send"])).toBe(EXIT.OK);
    // The warning is the first line written, on stderr, before the token appears on stdout.
    expect(order[0]).toBe(`err:${SEND_WARNING}`);
    expect(io.stdout[0]).toMatch(/^ct_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/u);
    expect(io.stdout.join("\n")).toContain(LEVEL_LINES.send);
    expect(readClientTokensFile(dir).tokens.map((t) => [t.name, t.level])).toEqual([["build-bot", "send"]]);
    expect(new ClientTokenStore(fileClientTokensIo(dir), () => NOW).resolve(io.stdout[0]!)).toMatchObject({ kind: "client", principal: { level: "send", name: "build-bot" } });
    // A read token gets no warning.
    const read = deps();
    expect(await cmdToken(read.d, "mint", ["reader", "--level", "read"])).toBe(EXIT.OK);
    expect(read.io.stderr).toEqual([]);
  });

  test("revoke deletes the token's mailbox file", async () => {
    const { d, dir } = deps();
    expect(await cmdToken(d, "mint", ["build-bot", "--level", "send", "--json"])).toBe(EXIT.OK);
    const id = readClientTokensFile(dir).tokens[0]!.id;
    const boxes = clientBoxesDir(dir);
    mkdirSync(boxes, { recursive: true, mode: 0o700 });
    const box = clientBoxPath(boxes, id);
    writeFileSync(box, JSON.stringify({ v: 1, seq: 0, sent: [], replies: [] }), { mode: 0o600 });
    const other = clientBoxPath(boxes, "zzzzzzzz");
    writeFileSync(other, "{}", { mode: 0o600 });
    expect(await cmdToken(d, "revoke", ["build-bot"])).toBe(EXIT.OK);
    expect(existsSync(box)).toBe(false);
    // Another token's box stays.
    expect(existsSync(other)).toBe(true);
  });
});
