import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUSY_RENAME_TRIES, busyError, busyPauseMs, renameBusy, renameBusySync } from "./busy-rename.ts";
import {
  CLIENT_SEEN_FILENAME,
  CLIENT_TOKENS_FILENAME,
  EMPTY_CLIENT_TOKENS,
  fileClientTokensIo,
  mintClientToken,
  readClientTokensFile,
  writeClientTokensFile,
} from "./client-tokens.ts";

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "collie-busy-rename-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

function code(name: string): Error {
  return Object.assign(new Error(`${name}: operation not permitted, rename`), { code: name });
}

function minted(name: string) {
  const out = mintClientToken(EMPTY_CLIENT_TOKENS, { name, level: "read", now: NOW, lifetimeMs: null });
  if (!out.ok) throw new Error(out.reason);
  return out.file;
}

describe("a rename over a live file on Windows", () => {
  test("a rename that fails busy twice succeeds on the third try, and one that never succeeds leaves the old file and no temp file", () => {
    const dir = scratch();
    writeClientTokensFile(dir, minted("first"));

    const pauses: number[] = [];
    let calls = 0;
    writeClientTokensFile(dir, minted("second"), {
      rename: (from, to) => {
        calls += 1;
        if (calls <= 2) throw code(calls === 1 ? "EPERM" : "EBUSY");
        renameSync(from, to);
      },
      pause: (ms) => pauses.push(ms),
    });
    expect(calls).toBe(3);
    expect(pauses).toEqual([busyPauseMs(1), busyPauseMs(2)]);
    expect(readClientTokensFile(dir).tokens.map((t) => t.name)).toEqual(["second"]);

    let tries = 0;
    const waited: number[] = [];
    expect(() =>
      writeClientTokensFile(dir, minted("third"), {
        rename: () => {
          tries += 1;
          throw code("EPERM");
        },
        pause: (ms) => waited.push(ms),
      }),
    ).toThrow("EPERM: operation not permitted, rename");
    expect(tries).toBe(BUSY_RENAME_TRIES);
    // About one second in all, growing.
    expect(waited.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(800);
    expect(waited.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1200);
    expect(waited).toEqual(waited.toSorted((a, b) => a - b));
    expect(readClientTokensFile(dir).tokens.map((t) => t.name)).toEqual(["second"]);
    expect(readdirSync(dir)).toEqual([CLIENT_TOKENS_FILENAME]);
  });

  test("an error that is not busy is thrown at once", () => {
    let tries = 0;
    expect(() =>
      renameBusySync("a", "b", {
        rename: () => {
          tries += 1;
          throw code("ENOENT");
        },
        pause: () => undefined,
      }),
    ).toThrow("ENOENT");
    expect(tries).toBe(1);
    expect(busyError(code("EACCES"))).toBe(true);
    expect(busyError(code("ENOSPC"))).toBe(false);
  });

  test("the bridge's seen file is tried again too, and a stamp that never lands leaves no temp file", async () => {
    const dir = scratch();
    let calls = 0;
    const io = fileClientTokensIo(dir, {
      renames: {
        rename: async (from, to) => {
          calls += 1;
          if (calls === 1) throw code("EACCES");
          await rename(from, to);
        },
        pause: async () => undefined,
      },
    });
    await io.writeSeen(new Map([["abcdefgh", NOW]]));
    expect(calls).toBe(2);
    expect(JSON.parse(readFileSync(join(dir, CLIENT_SEEN_FILENAME), "utf8"))).toEqual({ seen: { abcdefgh: NOW } });

    const stuck = fileClientTokensIo(dir, {
      renames: {
        rename: async () => {
          throw code("EBUSY");
        },
        pause: async () => undefined,
      },
    });
    let failed = false;
    await stuck.writeSeen(new Map([["abcdefgh", NOW + 1]])).catch(() => {
      failed = true;
    });
    expect(failed).toBe(true);
    expect(readdirSync(dir)).toEqual([CLIENT_SEEN_FILENAME]);
  });

  test("the async form gives up after the same number of tries", async () => {
    let tries = 0;
    let threw = false;
    await renameBusy("a", "b", {
      rename: async () => {
        tries += 1;
        throw code("EPERM");
      },
      pause: async () => undefined,
    }).catch(() => {
      threw = true;
    });
    expect(threw).toBe(true);
    expect(tries).toBe(BUSY_RENAME_TRIES);
  });
});
