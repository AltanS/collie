import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { DOC_PAGE_ALIASES, DOC_PAGES, findDocPage, RENAMED_DOC_PAGES, renamedDocPageLine, SKILL_TEMPLATE } from "./docs-embed.ts";
import { EXIT } from "./io.ts";
import { cmdDocs, docsTable, pageTitle } from "./docs.ts";

// The drift guard. `cli/docs-embed.ts` is a hand-written list of ten imports, so a page added to
// `docs/` without a line there would simply not be in the binary and nothing would say so.
//
// `import.meta.dir` is used on purpose. The ban that `bridge/root.test.ts` enforces covers shipped
// modules, because under `bun build --compile` it resolves into the embedded bundle; a test only
// ever runs from the checkout, and its own comment says tests are exempt.
const DOCS_DIR = join(import.meta.dir, "..", "docs");

/** The stems of `docs/*.md`. The glob is `*.md`, because `docs/images/` is a directory in there. */
function pagesOnDisk(): string[] {
  return readdirSync(DOCS_DIR)
    .filter((n) => n.endsWith(".md"))
    .map((n) => n.slice(0, -".md".length))
    .toSorted();
}

describe("the embedded docs registry", () => {
  test("every page on disk is embedded, and every embedded page is on disk", () => {
    expect(DOC_PAGES.map((p) => p.name).toSorted()).toEqual(pagesOnDisk());
  });

  test("the registry names each page once", () => {
    const names = DOC_PAGES.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("every embedded page carries text and a `# ` heading of its own", () => {
    for (const page of DOC_PAGES) {
      expect(page.text.length).toBeGreaterThan(0);
      expect(page.text.split("\n").some((l) => l.startsWith("# "))).toBe(true);
      // The heading line above is the proof; a title may equal the file stem (`tmux`, `zellij`), so no `not.toBe` here.
      expect(pageTitle(page).length).toBeGreaterThan(0);
    }
  });

  test("every page carries a one-line purpose, with no table cell separator in it", () => {
    for (const page of DOC_PAGES) {
      expect(page.purpose.trim().length).toBeGreaterThan(0);
      expect(page.purpose).not.toContain("|");
      expect(page.purpose).not.toContain("\n");
    }
  });

  test("the multiplexers purpose names every terminal the page's COLLIE_MUX row lists", () => {
    const page = DOC_PAGES.find((p) => p.name === "multiplexers");
    const row = page?.text.split("\n").find((l) => l.startsWith("| `COLLIE_MUX` |"));
    expect(row).toBeDefined();
    const values = [...row!.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]!).filter((v) => v !== "COLLIE_MUX");
    expect(values).toContain("herdr-core");
    // The core reads "the Herdr core" in prose, never `herdr-core`.
    for (const value of values) expect(page!.purpose.toLowerCase()).toContain(value === "herdr-core" ? "herdr core" : value);
  });

  test("Terminals opens with a list that links every terminal page, and each page links back", () => {
    const overview = DOC_PAGES.find((p) => p.name === "multiplexers")!.text;
    const firstSection = overview.split("\n").find((l) => l.startsWith("## "));
    expect(firstSection).toBe("## Pick your terminal");
    const section = overview.split("\n## ")[1]!.split("\n## ")[0]!;
    for (const name of ["herdr", "tmux", "zellij", "rex"]) {
      expect(section).toContain(`](${name}.md)`);
      expect(DOC_PAGES.find((p) => p.name === name)?.text).toContain("](multiplexers.md)");
    }
  });

  test("each terminal page opens with a Set it up section that holds how to turn it on", () => {
    for (const name of ["herdr", "tmux", "zellij", "rex"]) {
      const text = DOC_PAGES.find((p) => p.name === name)!.text;
      const sections = text.split("\n## ");
      // Title and opening paragraph first, then Set it up before any notes.
      expect(sections[1]!.startsWith("Set it up\n")).toBe(true);
      // Rex's notes already hold its start line, so its section links to them instead of saying it twice.
      const holds = name === "rex" ? "](#rex-notes)" : `COLLIE_MUX=${name} collie start`;
      expect(sections[1]).toContain(holds);
      expect(sections[1]).toContain("collie restart");
    }
  });

  test("the generated table names every registry key and every title", () => {
    const table = docsTable().join("\n");
    for (const page of DOC_PAGES) {
      expect(table).toContain(`\`${page.name}\``);
      expect(table).toContain(pageTitle(page));
      expect(table).toContain(page.purpose);
    }
    // Two header rows plus one row per page, so a page cannot go missing from the middle.
    expect(docsTable()).toHaveLength(DOC_PAGES.length + 2);
  });

  test("an old page name resolves to the page that carries the text now", () => {
    // ADR 0038 renamed the page an operator reads from `crew` to `crew` and kept the old name
    // working until 2.0.0, so `collie docs pack` on a 1.7.0 binary must print the crew page.
    expect(findDocPage("pack")).toBe(findDocPage("crew"));
    expect(findDocPage("crew")?.name).toBe("crew");
  });

  test("no alias shadows a page on disk, and every alias has a target", () => {
    for (const [alias, target] of Object.entries(DOC_PAGE_ALIASES)) {
      expect(DOC_PAGES.map((p) => p.name)).not.toContain(alias);
      expect(DOC_PAGES.map((p) => p.name)).toContain(target);
    }
  });

  test("an unknown name resolves to nothing", () => {
    expect(findDocPage("herd")).toBeUndefined();
  });

  test("the Hill page is Asks now: the old name is unknown, and the error line names the new page", () => {
    expect(findDocPage("hill")).toBeUndefined();
    expect(findDocPage("asks")?.name).toBe("asks");
    expect(renamedDocPageLine("hill")).toBe("hill is now asks");
    expect(renamedDocPageLine("herd")).toBeUndefined();
    expect(renamedDocPageLine("constructor")).toBeUndefined();
    const out: string[] = [];
    const err: string[] = [];
    expect(cmdDocs({ out: (line) => out.push(line), err: (line) => err.push(line) }, ["hill"])).toBe(EXIT.USAGE);
    expect(out).toEqual([]);
    expect(err[0]).toBe("error: no page named `hill` is embedded in this binary");
    expect(err[1]).toBe("hill is now asks");
  });

  test("a renamed page points at a page that exists, and is not itself a page", () => {
    for (const [old, now] of Object.entries(RENAMED_DOC_PAGES)) {
      expect(DOC_PAGES.map((p) => p.name)).not.toContain(old);
      expect(DOC_PAGES.map((p) => p.name)).toContain(now);
    }
  });

  test("the skill text holds both placeholders the printer resolves", () => {
    // The repo has no `.gitattributes` eol rule, so a Windows checkout (core.autocrlf) reads the file
    // with CRLF line ends. The claim is about lines, not about which break ends them.
    const skill = SKILL_TEMPLATE.replaceAll("\r\n", "\n");
    expect(skill).toContain("{{COLLIE_DOCS_TABLE}}");
    expect(skill).toContain("{{COLLIE_VERSION}}");
    expect(skill.split("\n")[0]).toBe("---");
    expect(skill).toContain("\nname: collie\n");
  });
});
