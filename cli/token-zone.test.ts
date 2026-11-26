import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { capture, context } from "./fakes.ts";
import { EXIT } from "./io.ts";
import { cmdToken, localStampWithOffset, type TokenDeps } from "./token.ts";

const dirs: string[] = [];
const zone = process.env.TZ;
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// 2026-11-26 14:22:30 UTC.
const NOW = Date.UTC(2026, 10, 26, 14, 22, 30);

describe("collie token list shows the zone", () => {
  test("token list prints the offset", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collie-token-zone-"));
    dirs.push(dir);
    const io = capture();
    const d: TokenDeps = {
      ctx: context({}, { stateDir: dir }),
      io,
      now: () => NOW,
      appendAudit: () => undefined,
      paneCheck: async () => ({ refuse: false, place: { kind: "shell" } }),
    };
    expect(await cmdToken(d, "mint", ["orchestrator"])).toBe(EXIT.OK);
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["Europe/Berlin", "2026-11-26 15:22 +01:00"],
      ["Asia/Kolkata", "2026-11-26 19:52 +05:30"],
      ["America/St_Johns", "2026-11-26 10:52 -03:30"],
      ["UTC", "2026-11-26 14:22 +00:00"],
    ];
    for (const [tz, want] of cases) {
      process.env.TZ = tz;
      expect(localStampWithOffset(NOW)).toBe(want);
      io.stdout.length = 0;
      expect(await cmdToken(d, "list", [])).toBe(EXIT.OK);
      // CREATED is the mint time; LAST USED has not happened.
      expect(io.stdout[2]).toContain(`${want}  never`);
    }
  });
});
