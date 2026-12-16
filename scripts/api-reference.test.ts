// The API reference page (docs/api.md) is the rights table's output: a route that gains or loses a client
// row, or changes its level or its reason, fails here until `bun scripts/api-reference.ts --write` runs.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { API_MARKER, API_MARKER_HEADER, HTTP_ROUTES } from "../bridge/api/http-routes.ts";
import { ANSWER_TYPES, answerTypeList, bodyOf, clientRows, displayPath, ownerIdRule, ownerRows, REFERENCE_COMMAND, REFERENCE_PAGE, renderReference } from "./api-reference.ts";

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
      const methods = (row.methods === "*" ? ["*"] : row.methods).join(", ");
      // Two rows can share a path (GET and DELETE of one ask), so the method picks the line.
      const line = PAGE.split("\n").find((l) => l.startsWith(`| ${methods} | `) && l.includes(`\`${displayPath(row.path)}\``));
      expect(line, displayPath(row.path)).toBeDefined();
      expect(line).toContain(`\`${row.level}\``);
      expect(line).toContain(`\`${row.op}\``);
      expect(line).toContain(row.reason);
      expect(line).toContain(bodyOf(row));
    }
    const routes = PAGE.slice(PAGE.indexOf("## The routes"), PAGE.indexOf("## The owner's client"));
    const tableLines = routes.split("\n").filter((l) => l.startsWith("| GET") || l.startsWith("| POST") || l.startsWith("| DELETE"));
    expect(tableLines.length).toBe(rows.length);
    // A device row is on the page only in the owner's table, and only when it is marked `owner`.
    for (const row of HTTP_ROUTES.filter((r) => r.level === "device" && r.owner !== true)) expect(PAGE).not.toContain(row.reason);
  });

  test("every client row names the type of its answer, or says none, and every named type is declared in its file", () => {
    const shown = new Set(clientRows().map((row) => displayPath(row.path)));
    expect([...ANSWER_TYPES.keys()].toSorted()).toEqual([...shown].toSorted());
    for (const spec of ANSWER_TYPES.values()) {
      for (const named of answerTypeList(spec)) {
        const source = read(named.file);
        expect({ type: named.name, declared: new RegExp(`(?:interface|type)\\s+${named.name}\\b`, "u").test(source) }).toEqual({ type: named.name, declared: true });
      }
    }
    expect(PAGE).toContain("`PaneChatResponse` (`/chat`), `PaneHistoryResponse` (`/history`), `PinRow` (`/pins` items)");
    expect(PAGE).toContain("`SendReceiptsAnswer`");
    expect(PAGE).toContain("`inbox.bad_query`");
    expect(PAGE).toContain("`inbox.too_many_waits`");
  });

  test("the page says experimental, names the marker and the token's source, and never shows a token", () => {
    expect(PAGE).toContain("Experimental");
    expect(PAGE).toContain(`${API_MARKER_HEADER}: ${API_MARKER}`);
    expect(PAGE).toContain("Authorization: Bearer $COLLIE_API_TOKEN");
    expect(PAGE).toContain("(tokens.md)");
    expect(PAGE).toContain("Any program that runs as you can read a file that holds this token");
    expect(PAGE).not.toMatch(/ct_[a-z2-7]{8}_/u);
  });

  test("the owner's table lists every row marked owner, with its request id rule, and nothing else", () => {
    const owner = PAGE.slice(PAGE.indexOf("## The owner's client"), PAGE.indexOf("## What this page does not say"));
    const lines = owner.split("\n").filter((l) => /^\| (?:GET|POST|DELETE) /u.test(l));
    const rows = ownerRows().flatMap((row) => (row.methods === "*" ? [] : row.methods.map((method) => ({ row, method }))));
    expect(rows.length).toBe(25);
    expect(lines.length).toBe(rows.length);
    for (const { row, method } of rows) {
      const line = lines.find((l) => l.startsWith(`| ${method} | \`${displayPath(row.path)}\` |`));
      expect(line, `${method} ${displayPath(row.path)}`).toBeDefined();
      expect(line).toContain(ownerIdRule(row, method));
      expect(line).toContain(row.reason);
    }
    // The rule per route, for the client's author.
    const rule = (method: string, path: string) => ownerIdRule(ownerRows().find((r) => displayPath(r.path) === path)!, method);
    expect(rule("POST", "/api/launch")).toContain("`requestId`, required");
    expect(rule("POST", "/api/pane/<id>/close")).toContain("`requestId`, required");
    expect(rule("POST", "/api/tab/<id>/close")).toContain("`requestId`, required");
    expect(rule("POST", "/api/pane/<id>/abort")).toContain("`requestId`, required");
    expect(rule("POST", "/api/pane/<id>/parent")).toContain("`requestId`, required");
    expect(rule("POST", "/api/pane/<id>/keys")).toContain("`id`, required");
    expect(rule("POST", "/api/pane/<id>/reply")).toContain("`id`, required");
    expect(rule("GET", "/api/pane/<id>/files")).toBe("none: it changes nothing");
    expect(rule("GET", "/api/pane/<id>/changes")).toBe("none: it changes nothing");
    expect(rule("GET", "/api/workspace/<id>/changes")).toBe("none: it changes nothing");
    expect(rule("POST", "/api/pane/<id>/upload")).toBe("none: multipart form data; saves a temporary upload file swept after 48 hours");
    expect(rule("GET", "/api/pane/<id>/claude-commands")).toBe("none: it changes nothing");
    // Guard: no non-GET owner route (other than read-only `files/exist`) may silently fall into the no-op wording.
    const readOnlyOwnerPosts = new Set(["POST /api/pane/<id>/files/exist"]);
    for (const { row, method } of rows) {
      if (method === "GET") continue;
      const key = `${method} ${displayPath(row.path)}`;
      if (readOnlyOwnerPosts.has(key)) continue;
      expect({ key, rule: ownerIdRule(row, method) }).not.toEqual({ key, rule: "none: it changes nothing" });
    }
    expect(owner).toContain("owner.member_too_old");
    expect(owner).toContain("owner.not_from_token");
  });

  test("a path is shown with <id> and {a,b} in place of the patterns", () => {
    const shown = clientRows().map((row) => displayPath(row.path));
    expect(shown).toContain("/api/pane/<id>");
    expect(shown).toContain("/api/pane/<id>/{chat,history,pins}");
    expect(shown.every((path) => !/[\\^$()[\]]/u.test(path))).toBe(true);
  });
});
