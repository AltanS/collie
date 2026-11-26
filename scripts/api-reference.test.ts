// The API reference page (docs/api.md) is the rights table's output: a route that gains or loses a client
// row, or changes its level or its reason, fails here until `bun scripts/api-reference.ts --write` runs.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { API_MARKER, API_MARKER_HEADER, HTTP_ROUTES } from "../bridge/api/http-routes.ts";
import { ANSWER_TYPES, bodyOf, clientRows, displayPath, REFERENCE_COMMAND, REFERENCE_PAGE, renderReference } from "./api-reference.ts";

const ROOT = join(import.meta.dir, "..");

/** A text file of the checkout with LF line ends: a Windows checkout may hand back CRLF. */
function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");
}

const PAGE = read(REFERENCE_PAGE);

describe("the API reference page", () => {
  test("the reference page equals the table", () => {
    expect(PAGE, `docs/api.md is stale. Run: ${REFERENCE_COMMAND}`).toBe(renderReference());
  });

  test("every client row is on the page, with its level, its operation and its reason, and no device row is", () => {
    const rows = clientRows();
    expect(rows.length).toBeGreaterThanOrEqual(14);
    for (const row of rows) {
      const line = PAGE.split("\n").find((l) => l.startsWith("| ") && l.includes(`\`${displayPath(row.path)}\``));
      expect(line, displayPath(row.path)).toBeDefined();
      expect(line).toContain(`\`${row.level}\``);
      expect(line).toContain(`\`${row.op}\``);
      expect(line).toContain(row.reason);
      expect(line).toContain(bodyOf(row));
    }
    const tableLines = PAGE.split("\n").filter((l) => l.startsWith("| GET") || l.startsWith("| POST"));
    expect(tableLines.length).toBe(rows.length);
    for (const row of HTTP_ROUTES.filter((r) => r.level === "device")) expect(PAGE).not.toContain(row.reason);
  });

  test("every client row names the type of its answer, or says none, and every named type is declared in its file", () => {
    const shown = new Set(clientRows().map((row) => displayPath(row.path)));
    expect([...ANSWER_TYPES.keys()].toSorted()).toEqual([...shown].toSorted());
    for (const named of ANSWER_TYPES.values()) {
      if (named === null) continue;
      const source = read(named.file);
      expect({ type: named.name, declared: new RegExp(`(?:interface|type)\\s+${named.name}\\b`, "u").test(source) }).toEqual({ type: named.name, declared: true });
    }
  });

  test("the page says experimental, names the marker and the token's source, and never shows a token", () => {
    expect(PAGE).toContain("Experimental");
    expect(PAGE).toContain(`${API_MARKER_HEADER}: ${API_MARKER}`);
    expect(PAGE).toContain("Authorization: Bearer $COLLIE_API_TOKEN");
    expect(PAGE).toContain("(tokens.md)");
    expect(PAGE).toContain("Any program that runs as you can read a file that holds this token");
    expect(PAGE).not.toMatch(/ct_[a-z2-7]{8}_/u);
  });

  test("a path is shown with <id> and {a,b} in place of the patterns", () => {
    const shown = clientRows().map((row) => displayPath(row.path));
    expect(shown).toContain("/api/pane/<id>");
    expect(shown).toContain("/api/pane/<id>/{chat,history,pins,claude-commands}");
    expect(shown.every((path) => !/[\\^$()[\]]/u.test(path))).toBe(true);
  });
});
