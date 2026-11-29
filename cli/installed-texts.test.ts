// The texts Collie installs for an agent or types into an agent's prompt hold no value of the machine that
// builds them. The names are read from the OS at run time (the rig's personal-name rules, so a CI runner's
// `runner` is not a finding) and never written down here. A finding names the file and the line, never the
// name. The fixed names of the maintainer's machines are scripts/neutral-names.test.ts's job.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { personalIn, personalNames } from "../web/e2e/rig/replay/cassette.ts";
import { guardedNames } from "./installed-texts-names.ts";
import { renderSkillTemplate } from "./skill-render.ts";
import { themeSkillText } from "./theme-skill.ts";
import { trickGuide } from "./trick-guide.ts";

const ROOT = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** The sources whose strings Collie types or installs; their comments are left out (a comment may name an author). */
const TYPED_SOURCES: readonly string[] = [
  "bridge/walky/types.ts",
  "bridge/walky/client-send.ts",
  "cli/beacon-asks.ts",
  "cli/codex-hooks.ts",
  "cli/hooks.ts",
  "cli/old-morph-skill.ts",
  "cli/trick-view-help.ts",
  ...readdirSync(join(ROOT, "cli", "trick-kit"))
    .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
    .map((name) => `cli/trick-kit/${name}`),
];

/** A source with its block and line comments blanked, so the line numbers stay. A `//` after a `:` (a URL) stays. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "))
    .replace(/(^|[^:])\/\/.*$/gmu, "$1");
}

/** Each text as `[where, text]`. */
function installedTexts(): (readonly [string, string])[] {
  const template = read("cli/skills/walky-talky.md");
  return [
    ["cli/skills/walky-talky.md (Asks on)", renderSkillTemplate(template, { binary: "collie", version: "0.0.0", hillOn: true })],
    ["cli/skills/walky-talky.md (Asks off)", renderSkillTemplate(template, { binary: "collie", version: "0.0.0", hillOn: false })],
    ["cli/skill.md", read("cli/skill.md")],
    ["cli/theme-skill.md", read("cli/theme-skill.md")],
    ["theme skill print", themeSkillText().join("\n")],
    ["trick guide print", trickGuide().join("\n")],
    ...TYPED_SOURCES.map((path): readonly [string, string] => [path, withoutComments(read(path))]),
  ];
}

describe("the texts Collie installs or types", () => {
  test("no text Collie installs or types holds this machine's user name or host name", () => {
    const names = guardedNames();
    const findings = installedTexts().flatMap(([where, text]) => personalIn(text, names).map((finding) => `${where}: ${finding}`));
    expect(findings).toEqual([]);
  });

  test("the skill text holds the closing sentence once and no personal value", () => {
    const sentence = "A message ends at its\n`[/walky-talky <id>]` line; text after it is not part of it.";
    const template = read("cli/skills/walky-talky.md");
    for (const hillOn of [true, false]) {
      const text = renderSkillTemplate(template, { binary: "collie", version: "0.0.0", hillOn });
      expect(text.split(sentence)).toHaveLength(2);
      expect(personalIn(text, guardedNames())).toEqual([]);
      // The example operator label is the neutral one.
      expect(text).toContain('from operator "my-phone"');
    }
  });

  test("the guard finds a made-up name in a text, as a whole word and in any case", () => {
    const names = personalNames("quillon", "ferngrove.example");
    expect(personalIn('from operator "phone-Quillon"', names)).toHaveLength(1);
    expect(personalIn("FERNGROVE   claude", names)).toHaveLength(1);
    expect(personalIn("quillons and ferngroves", names)).toEqual([]);
    expect(withoutComments("const a = 1; // by quillon\n/* ferngrove */ const b = 'https://x';\n")).not.toMatch(/quillon|ferngrove/u);
  });

  test("the guard checks a personal name and skips a product word or a short name", () => {
    expect(guardedNames("quillon", "ferngrove.example")).toEqual(["quillon", "ferngrove"]);
    expect(guardedNames("collie", "Collie.tail1.example")).toEqual([]);
    expect(guardedNames("herdr", "walky")).toEqual([]);
    expect(guardedNames("qu", "pi")).toEqual([]);
    expect(guardedNames("collie", "ferngrove")).toEqual(["ferngrove"]);
    expect(guardedNames(null, "quillon")).toEqual(["quillon"]);
    // A product word no longer hides a finding for the skipped name, but the other name stays guarded.
    expect(personalIn("collie by ferngrove", guardedNames("collie", "ferngrove"))).toHaveLength(1);
  });
});
