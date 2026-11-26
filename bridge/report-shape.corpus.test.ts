// Every stored screen under web/src/fixtures/ blanked (ADR 0123, amendment 2026-11-25): each row of each
// capture holds no letter but a and A (and the wide ones), no digit but zeros that is not alone in its token, and
// keeps its display width; each packed size reads back through the decoder's own check. About 1500
// files, so the test has its own long timeout.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import { readSilhouetteBody, silhouetteTextProblem } from "../web/src/lib/report/shape-format.ts";
import { displayWidth } from "../web/src/lib/text-width.ts";
import { blankSilhouette, blankText, silhouetteVariants, silhouetteWindow } from "./report-shape.ts";

// fileURLToPath, not `.pathname`: on Windows the pathname is "/C:/..." and no folder (bridge/host-guard.test.ts).
const ROOT = fileURLToPath(new URL("../web/src/fixtures/", import.meta.url));

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return screens(path);
    return name.endsWith(".txt") ? [path] : [];
  });
}

describe("the fixture corpus, blanked", () => {
  test(
    "every stored screen blanks to letters a and A, zeros for every digit not alone in its token, the same widths, and packs to bodies the decoder accepts",
    () => {
      const files = screens(ROOT);
      expect(files.length).toBeGreaterThan(1000);
      const failures: string[] = [];
      for (const file of files) {
        const rows = splitLines(parseAnsi(readFileSync(file, "utf8")));
        for (const row of rows) {
          const text = row.segments.map((s) => s.text).join("");
          const out = blankText(text);
          const problem = silhouetteTextProblem(out);
          // The file name only, never a row: a failure line holds no fixture text.
          if (problem !== null) failures.push(`${file.slice(ROOT.length)}: ${problem}`);
          if (displayWidth(out) !== displayWidth(text)) failures.push(`${file.slice(ROOT.length)}: a row changed its width`);
        }
        const capture = blankSilhouette(silhouetteWindow(rows).rows);
        for (const variant of silhouetteVariants(capture)) {
          const read = readSilhouetteBody(inflateRawSync(Buffer.from(variant.packed, "base64url")).toString("utf8"));
          if (!read.ok) failures.push(`${file.slice(ROOT.length)}: ${read.why}`);
        }
      }
      expect(failures.slice(0, 20)).toEqual([]);
    },
    300_000,
  );
});
