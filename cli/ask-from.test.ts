import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { walkySocketPath } from "../bridge/walky/socket.ts";
import { askInput, askRig, ONE, posted } from "../bridge/hill/ask-rig.ts";
import type { JsonObject, JsonValue } from "../bridge/json.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject } from "../web/src/lib/json.ts";
import {
  HILL_ASK_BODY_MAX,
  HILL_ASK_COST_MAX,
  HILL_ASK_DOES_MAX,
  HILL_ASK_FACT_MAX,
  HILL_ASK_FILES_MAX,
  HILL_ASK_HEADING_MAX,
  HILL_ASK_LABEL_MAX,
  HILL_ASK_OPTIONS_MAX,
  HILL_ASK_QUESTION_MAX,
  HILL_ASK_WHY_MAX,
  HILL_MEDIA_CAPTION_MAX,
  HILL_MEDIA_MAX,
} from "../web/src/lib/hill/wire.ts";
import { skillHash } from "../web/e2e/rig/replay/skill-text.ts";
import { ASK_DRY_RUN, ASK_HELP, cmdWalkyAsk } from "./ask.ts";
import { ASK_FROM_ERRORS_MAX, ASK_FROM_MAX, ASK_IDENTITY_KEYS, askSchema, readAskFrom } from "./ask-from.ts";
import { capture, context } from "./fakes.ts";
import type { HillDeps } from "./hill.ts";
import { EXIT } from "./io.ts";
import { realFiles, type Files } from "./sys.ts";

// `collie walky ask --from <file.json | ->` (2026-11-26). The reader and the checker are in cli/ask-from.ts
// and cli/ask-check.ts; the flags' own cases stay in cli/ask.test.ts.

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function scratch(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "collie-ask-from-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SOCKET = walkySocketPath(join(tmpdir(), "collie-ask-from-bridge"));
const SOCKET_FOLDERS = new Set([dirname(SOCKET), dirname(dirname(SOCKET))]);
const SOCKET_FILES: Files = {
  ...realFiles,
  entryType: (path) => (path === SOCKET ? "other" : SOCKET_FOLDERS.has(path) ? "directory" : realFiles.entryType(path)),
  mode: (path) => (SOCKET_FOLDERS.has(path) ? 0o700 : realFiles.mode(path)),
};

interface Scripted {
  readonly d: HillDeps & { readonly io: ReturnType<typeof capture> };
  readonly lines: JsonObject[];
}

/** Deps whose one bridge answers `reply` to every line, and keeps each line it got. */
function scripted(reply: (line: JsonObject) => object, over: Partial<HillDeps> = {}): Scripted {
  const io = capture();
  const lines: JsonObject[] = [];
  const d: HillDeps & { readonly io: ReturnType<typeof capture> } = {
    ctx: context({ TMUX: "/tmp/tmux-1/default,123,0", TMUX_PANE: "%1" }, { stateDir: scratch() }),
    stagingRoot: () => scratch(),
    files: SOCKET_FILES,
    uid: undefined,
    platform: "linux",
    readStdin: async () => "",
    stdinIsTty: true,
    ask: async (_path, line) => {
      const row = parseJsonObject(line) ?? {};
      lines.push(row);
      return `${JSON.stringify(reply(row))}\n`;
    },
    sockets: () => [SOCKET],
    mintRequestId: () => "0f8b5c1e-5a7d-4b8e-9f00-1a2b3c4d5e6f",
    now: () => 1000,
    ...over,
    io,
  };
  return { d, lines };
}

/** A scripted bridge that answers every ask.post with one stored ask. */
function bridge(over: Partial<HillDeps> = {}): Scripted {
  const r = askRig();
  const stored = posted(r.hill.post(ONE, askInput(1, { body: "Line one.\nLine two." })));
  return scripted(() => ({ ok: true, decision: stored }), over);
}

const BASE = ["Ship the fix on Edge first?", "--fact", "The fix is green on the leg.", "--option", "edge=Ship it on Edge first", "--does", "edge=Testers get it today.", "--option", "stable=Ship it on Stable now", "--does", "stable=Everyone gets it today."];

const FILE_ASK = {
  question: "Ship the fix on Edge first?",
  fact: "The fix is green on the leg.",
  options: [
    { id: "edge", label: "Ship it on Edge first", does: "Testers get it today." },
    { id: "stable", label: "Ship it on Stable now", does: "Everyone gets it today." },
  ],
};

/** Write a file of the ask from a value. */
function put(dir: string, name: string, value: JsonValue): string {
  writeFileSync(join(dir, name), JSON.stringify(value));
  return name;
}

/** Write a file with this text exactly. */
function putText(dir: string, name: string, text: string): void {
  writeFileSync(join(dir, name), text);
}

describe("an ask from a file", () => {
  test("an ask from a file posts the same op as the same ask from flags", async () => {
    const dir = scratch();
    writeFileSync(join(dir, "body.md"), "## Found\n\nIt works.");
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "a.md"), "x");
    const flags = bridge({ cwd: () => dir });
    const flagArgs = [...BASE, "--cost", "edge=One more day.", "--recommend", "edge", "--why", "Testers see it first.", "--body", "body.md", "--file", "docs/a.md#Top", "--file", "docs/a.md:3", "--replaces", "ak_aaaaaaaaaaaa"];
    expect(await cmdWalkyAsk(flags.d, flagArgs)).toBe(EXIT.OK);
    const file = bridge({ cwd: () => dir });
    const name = put(dir, "ask.json", {
      ...FILE_ASK,
      options: [
        { id: "edge", label: "Ship it on Edge first", does: "Testers get it today.", cost: "One more day." },
        { id: "stable", label: "Ship it on Stable now", does: "Everyone gets it today." },
      ],
      recommend: { id: "edge", why: "Testers see it first." },
      body: { file: "body.md" },
      files: [{ path: "docs/a.md", heading: "Top" }, { path: "docs/a.md", line: 3 }],
      replaces: "ak_aaaaaaaaaaaa",
    });
    expect(await cmdWalkyAsk(file.d, ["--from", name])).toBe(EXIT.OK);
    expect(file.lines).toHaveLength(1);
    expect(file.lines[0]).toEqual(flags.lines[0]!);
    expect(file.d.io.stdout).toEqual(flags.d.io.stdout);
    expect(file.lines[0]).toMatchObject({ op: "ask.post", supersedes: "ak_aaaaaaaaaaaa", ask: { words: false, files: [{ path: join(dir, "docs", "a.md"), heading: "Top" }, { path: join(dir, "docs", "a.md"), line: 3 }] } });
  });

  test("a body in the file, a --words ask and a picture post what the flags post", async () => {
    const dir = scratch();
    // The same 1x1 PNG a picture test needs: the bridge reads it, the CLI only stages the path.
    writeFileSync(join(dir, "shot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==", "base64"));
    const a = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(a.d, ["What should the page say?", "--fact", "It is blank.", "--words", "--image", "shot.png=The page", "--", "The background."])).toBe(EXIT.OK);
    const b = bridge({ cwd: () => dir });
    put(dir, "w.json", { question: "What should the page say?", fact: "It is blank.", words: true, body: "The background.", images: [{ path: "shot.png", caption: "The page" }] });
    expect(await cmdWalkyAsk(b.d, ["--from", "w.json"])).toBe(EXIT.OK);
    expect(b.lines[0]).toMatchObject({ text: "required", body: "The background.", options: [], ask: { words: true } });
    expect(b.lines[0]!.images).toHaveLength(1);
    // The staged copy has a name of its own each time; the rest of the line is the same.
    const strip = (line: JsonObject): JsonObject => {
      const { images: _images, ...rest } = line;
      return rest;
    };
    expect(strip(b.lines[0]!)).toEqual(strip(a.lines[0]!));
  });

  test("--from with a content flag is a usage error", async () => {
    const dir = scratch();
    put(dir, "ask.json", FILE_ASK);
    const cases: ReadonlyArray<readonly [string[], string]> = [
      [["Ship it?"], "the question"],
      [["--option", "a=Ship it"], "--option"],
      [["--words"], "--words"],
      [["--fact", "x"], "--fact"],
      [["--does", "a=x"], "--does"],
      [["--cost", "a=x"], "--cost"],
      [["--recommend", "edge"], "--recommend"],
      [["--why", "x"], "--why"],
      [["--body", "b.md"], "--body"],
      [["--file", "a.md"], "--file"],
      [["--image", "a.png"], "--image"],
      [["--replaces", "ak_aaaaaaaaaaaa"], "--replaces"],
      [["--", "text"], "the text after --"],
    ];
    for (const [extra, named] of cases) {
      const s = bridge({ cwd: () => dir });
      expect(await cmdWalkyAsk(s.d, ["--from", "ask.json", ...extra]), named).toBe(EXIT.USAGE);
      const line = s.d.io.stderr.at(-1) ?? "";
      expect(line, named).toStartWith("ask: --from and ");
      expect(line, named).toContain(named);
      expect(s.lines, named).toHaveLength(0);
    }
    // Both at once are both named.
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "ask.json", "--fact", "x", "--option", "a=Ship it"])).toBe(EXIT.USAGE);
    expect(s.d.io.stderr.at(-1)).toContain("--option, --fact");
    // The flags that stay flags work beside it.
    const ok = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(ok.d, ["--from", "ask.json", "--request-id", "1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b", "--json"])).toBe(EXIT.OK);
    expect(ok.lines[0]).toMatchObject({ requestId: "1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b" });
    expect(JSON.parse(ok.d.io.stdout[0]!)).toHaveProperty("ask");
    expect(await cmdWalkyAsk(ok.d, ["--from", "ask.json", "--request-id", "nope"])).toBe(EXIT.USAGE);
  });

  test("every error is named with its pointer in one run", async () => {
    const dir = scratch();
    put(dir, "bad.json", {
      question: "Ship it",
      fact: "y".repeat(HILL_ASK_FACT_MAX + 1),
      options: [
        { id: "a", label: "Ship it", does: "d".repeat(HILL_ASK_DOES_MAX + 1) },
        { id: "Bad Id", label: "Yes" },
        { id: "a", label: "Hold it", cost: "c".repeat(HILL_ASK_COST_MAX + 1) },
      ],
      recommend: { id: "zz", why: "w".repeat(HILL_ASK_WHY_MAX + 1) },
      files: [{ path: "a.md", heading: "h", line: 2 }, { path: "b.md", line: 0 }],
      replaces: "wt_aaaaaaaaaaaa",
    });
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "bad.json"])).toBe(EXIT.USAGE);
    expect(s.lines).toHaveLength(0);
    expect(s.d.io.stderr).toEqual([
      'ask: /files/0: give "heading" or "line", not both.',
      'ask: /question: the question must end with "?".',
      "ask: /fact: the fact has 241 characters. The limit is 240.",
      'ask: /options/1/id: option id "Bad Id" is not valid. Use a-z, 0-9 and -, start with a letter, at most 32 characters.',
      'ask: /options/1/label: option Bad Id label "Yes" is not allowed: an option says what happens, start it with a verb.',
      'ask: /options/2/id: option id "a" is used twice. Each id must be unique.',
      'ask: /options/0/does: the "does" text of option a has 301 characters. The limit is 300.',
      'ask: /options/2/cost: the "cost" text of option a has 301 characters. The limit is 300.',
      'ask: /recommend/id: recommend id "zz" is not one of the options (a, Bad Id).',
      'ask: /recommend/why: "why" is 1 to 200 characters. You gave 201.',
      "ask: /files/1/line: the line is a positive whole number",
      'ask: /replaces: replaces "wt_aaaaaaaaaaaa" is not an ask id. An ask id is ak_ and 12 characters.',
    ]);
  });

  test("more errors than the cap print the cap, then how many more", async () => {
    const dir = scratch();
    put(dir, "many.json", { ...FILE_ASK, files: Array.from({ length: 25 }, (_, i) => ({ path: `f${String(i)}.md`, heading: "h", line: 1 })) });
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "many.json"])).toBe(EXIT.USAGE);
    // 25 files with both keys, and a list of 25 that is over the limit of 10: 26 errors in all.
    expect(s.d.io.stderr).toHaveLength(ASK_FROM_ERRORS_MAX + 1);
    expect(s.d.io.stderr[0]).toBe('ask: /files/0: give "heading" or "line", not both.');
    expect(s.d.io.stderr[ASK_FROM_ERRORS_MAX - 1]).toBe('ask: /files/11: give "heading" or "line", not both.');
    expect(s.d.io.stderr.at(-1)).toBe("ask: And 14 more.");
  });

  test("a path that is missing is named at its pointer, every one of them", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "docs"));
    put(dir, "gone.json", { ...FILE_ASK, body: { file: "gone.md" }, files: [{ path: "docs/gone.md" }, { path: "docs" }], images: [{ path: "nowhere/a.png" }] });
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "gone.json"])).toBe(EXIT.USAGE);
    expect(s.d.io.stderr).toEqual([
      "ask: /body/file: body file gone.md does not exist.",
      "ask: /files/0/path: file docs/gone.md does not exist.",
      "ask: /files/1/path: file docs is not a regular file.",
      "ask: /images/0/path: image nowhere/a.png: no such folder.",
    ]);
    expect(s.lines).toHaveLength(0);
  });

  test("an unknown key and an identity key are refused by name", async () => {
    const dir = scratch();
    const identity = Object.fromEntries(ASK_IDENTITY_KEYS.map((key) => [key, "x"]));
    expect([...ASK_IDENTITY_KEYS]).toEqual(["from", "about", "replyTo", "priority", "address", "session"]);
    put(dir, "keys.json", {
      ...FILE_ASK,
      ...identity,
      colour: "red",
      options: [{ id: "edge", label: "Ship it on Edge first", sticker: 1 }, { id: "stable", label: "Ship it on Stable now" }],
      recommend: { id: "edge", why: "Testers see it first.", note: "x" },
      body: { file: "b.md", more: true },
      files: [{ path: "a.md", root: "/" }],
      images: [{ path: "a.png", alt: "x" }],
    });
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "keys.json"])).toBe(EXIT.USAGE);
    const named = "Remove it.";
    expect(s.d.io.stderr).toEqual([
      ...ASK_IDENTITY_KEYS.map((key) => `ask: /${key}: "${key}" is not part of an ask. ${named} Collie takes who asks from the pane.`),
      `ask: /colour: "colour" is not part of an ask. ${named}`,
      `ask: /options/0/sticker: "sticker" is not part of an ask. ${named}`,
      `ask: /recommend/note: "note" is not part of an ask. ${named}`,
      `ask: /body/more: "more" is not part of an ask. ${named}`,
      `ask: /files/0/root: "root" is not part of an ask. ${named}`,
      `ask: /images/0/alt: "alt" is not part of an ask. ${named}`,
    ]);
  });

  test("a wrong type is one error, not a chain of them", () => {
    const read = readAskFrom(JSON.stringify({ question: 7, fact: ["x"], options: "a", words: false, recommend: { id: 1 }, body: 3, files: {}, images: [1], replaces: 9 }), "--from x", { dryRun: false, json: false, requestId: null });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems.map((problem) => `${problem.at}: ${problem.text}`)).toEqual([
      "/question: must be text.",
      "/fact: must be text.",
      "/options: must be a list of options.",
      '/words: must be true. Leave it out for an ask with "options".',
      "/recommend/id: must be text.",
      "/recommend/why: is required.",
      '/body: must be text, or an object with "file".',
      "/files: must be a list of files.",
      '/images/0: must be an object with "path".',
      "/replaces: must be text.",
    ]);
  });

  test("stdin works and a terminal is refused", async () => {
    const text = JSON.stringify(FILE_ASK);
    let reads = 0;
    const piped = bridge({ stdinIsTty: false, readStdin: async () => { reads += 1; return text; } });
    expect(await cmdWalkyAsk(piped.d, ["--from", "-"])).toBe(EXIT.OK);
    // The file is the whole of stdin: it is never read again as the body.
    expect(reads).toBe(1);
    expect(piped.lines[0]).toMatchObject({ op: "ask.post", title: "Ship the fix on Edge first?", body: "" });
    const terminal = bridge({ stdinIsTty: true });
    expect(await cmdWalkyAsk(terminal.d, ["--from", "-"])).toBe(EXIT.USAGE);
    expect(terminal.d.io.stderr).toEqual(["ask: --from - reads the ask from stdin, and stdin is a terminal. Pipe the file in, or give its path."]);
    expect(terminal.lines).toHaveLength(0);
    // Stdin that is no JSON is one line.
    const junk = bridge({ stdinIsTty: false, readStdin: async () => "not json" });
    expect(await cmdWalkyAsk(junk.d, ["--from", "-"])).toBe(EXIT.USAGE);
    expect(junk.d.io.stderr).toHaveLength(1);
    expect(junk.d.io.stderr[0]).toStartWith("ask: stdin is not valid JSON: ");
    expect(junk.d.io.stderr[0]).toContain("JSON Parse error");
  });

  test("a file larger than the cap is refused unread, naming the number", async () => {
    expect(ASK_FROM_MAX).toBe(HILL_ASK_BODY_MAX * 6 + 64 * 1024);
    const dir = scratch();
    putText(dir, "big.json", `{"question":"Ship?","body":"${"x".repeat(ASK_FROM_MAX)}"}`);
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "big.json"])).toBe(EXIT.USAGE);
    expect(s.d.io.stderr).toEqual([`ask: --from big.json is larger than ${String(ASK_FROM_MAX)} bytes. The ask file takes at most that.`]);
    const missing = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(missing.d, ["--from", "nope.json"])).toBe(EXIT.USAGE);
    expect(missing.d.io.stderr).toEqual(["ask: --from nope.json: no such file, or it cannot be read."]);
    const folder = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(folder.d, ["--from", "."])).toBe(EXIT.USAGE);
    expect(folder.d.io.stderr).toEqual(["ask: --from . is not a regular file."]);
  });

  test("--dry-run prints the card from a file", async () => {
    const dir = scratch();
    writeFileSync(join(dir, "a.md"), "x");
    put(dir, "ask.json", { ...FILE_ASK, recommend: { id: "edge", why: "Testers see it first." }, body: "Line one.\nLine two.", files: [{ path: "a.md", line: 3 }] });
    const s = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(s.d, ["--from", "ask.json", "--dry-run"])).toBe(EXIT.OK);
    expect(s.lines).toHaveLength(0);
    expect(s.d.io.stdout[0]).toBe(ASK_DRY_RUN);
    expect(s.d.io.stdout).toContain("Question: Ship the fix on Edge first?");
    expect(s.d.io.stdout).toContain("  edge: Ship it on Edge first (recommended)");
    expect(s.d.io.stdout).toContain("Why: Testers see it first.");
    expect(s.d.io.stdout).toContain("  Line one.");
    expect(s.d.io.stdout).toContain(`  ${join(dir, "a.md")}:3`);
    // The same card as the same ask from flags.
    const flags = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(flags.d, [...BASE, "--recommend", "edge", "--why", "Testers see it first.", "--file", "a.md:3", "--dry-run", "--", "Line one.\nLine two."])).toBe(EXIT.OK);
    expect(s.d.io.stdout).toEqual(flags.d.io.stdout);
  });

  test("a file that is not JSON, or not an object, is one line", async () => {
    const dir = scratch();
    putText(dir, "junk.json", "{ nope");
    putText(dir, "list.json", "[1]");
    const a = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(a.d, ["--from", "junk.json"])).toBe(EXIT.USAGE);
    expect(a.d.io.stderr).toHaveLength(1);
    expect(a.d.io.stderr[0]).toStartWith("ask: --from junk.json is not valid JSON: ");
    const b = bridge({ cwd: () => dir });
    expect(await cmdWalkyAsk(b.d, ["--from", "list.json"])).toBe(EXIT.USAGE);
    expect(b.d.io.stderr).toEqual(["ask: the file holds one JSON object with the ask in it."]);
  });
});

// ── The schema and the reader ────────────────────────────────────────────────────────────────────

type Schema = JsonObject;

/** The part of JSON Schema the ask schema uses, and no more: numbers and keys, compared structurally. */
function valid(schema: Schema, value: JsonValue | undefined): boolean {
  const text = asJsonString(value);
  const number = asJsonNumber(value);
  const row = asJsonObject(value);
  const list = Array.isArray(value) ? value : undefined;
  if (schema.type === "string" && text === undefined) return false;
  if (schema.type === "integer" && !Number.isInteger(number)) return false;
  if (schema.type === "object" && row === undefined) return false;
  if (schema.type === "array" && list === undefined) return false;
  if ("const" in schema && value !== schema.const) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value ?? null)) return false;
  if (text !== undefined) {
    const max = asJsonNumber(schema.maxLength);
    const min = asJsonNumber(schema.minLength);
    const pattern = asJsonString(schema.pattern);
    if (max !== undefined && [...text].length > max) return false;
    if (min !== undefined && [...text].length < min) return false;
    if (pattern !== undefined && !new RegExp(pattern, "u").test(text)) return false;
  }
  const minimum = asJsonNumber(schema.minimum);
  if (number !== undefined && minimum !== undefined && number < minimum) return false;
  if (list !== undefined) {
    const minItems = asJsonNumber(schema.minItems);
    const maxItems = asJsonNumber(schema.maxItems);
    const items = asJsonObject(schema.items);
    if (minItems !== undefined && list.length < minItems) return false;
    if (maxItems !== undefined && list.length > maxItems) return false;
    if (items !== undefined && !list.every((item) => valid(items, item))) return false;
  }
  if (row !== undefined) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    const props = asJsonObject(schema.properties) ?? {};
    if (!required.every((key) => {
      const name = asJsonString(key);
      return name !== undefined && name in row;
    })) return false;
    if (schema.additionalProperties === false && !Object.keys(row).every((key) => key in props)) return false;
    for (const [key, sub] of Object.entries(props)) {
      const subSchema = asJsonObject(sub);
      if (key in row && subSchema !== undefined && !valid(subSchema, row[key])) return false;
    }
  }
  const not = asJsonObject(schema.not);
  if (not !== undefined && valid(not, value)) return false;
  if (Array.isArray(schema.oneOf)) {
    const matching = schema.oneOf.filter((sub) => {
      const subSchema = asJsonObject(sub);
      return subSchema !== undefined && valid(subSchema, value);
    });
    if (matching.length !== 1) return false;
  }
  return true;
}

const OPTIONS: JsonObject[] = [{ id: "edge", label: "Ship it on Edge first" }, { id: "stable", label: "Ship it on Stable now" }];
const ok = (over: JsonObject): JsonObject => ({ question: "Ship it?", options: OPTIONS, ...over });
const opt = (over: JsonObject): JsonObject => ({ options: [{ ...OPTIONS[0]!, ...over }, OPTIONS[1]!] });

/** Each row: what the file is, and the verdict both the reader and the schema must give. */
const TABLE: ReadonlyArray<readonly [string, JsonObject, boolean]> = [
  ["a plain ask", ok({}), true],
  ["no question", { options: OPTIONS }, false],
  ["a question at the limit", ok({ question: `${"x".repeat(HILL_ASK_QUESTION_MAX - 1)}?` }), true],
  ["a question over the limit", ok({ question: `${"x".repeat(HILL_ASK_QUESTION_MAX)}?` }), false],
  ["a question with no question mark", ok({ question: "Ship it." }), false],
  ["a fact at the limit", ok({ fact: "x".repeat(HILL_ASK_FACT_MAX) }), true],
  ["a fact over the limit", ok({ fact: "x".repeat(HILL_ASK_FACT_MAX + 1) }), false],
  ["one option", ok({ options: [OPTIONS[0]!] }), false],
  ["the most options", ok({ options: Array.from({ length: HILL_ASK_OPTIONS_MAX }, (_, i) => ({ id: `o${String(i)}`, label: `Ship it ${String(i)}` })) }), true],
  ["one option too many", ok({ options: Array.from({ length: HILL_ASK_OPTIONS_MAX + 1 }, (_, i) => ({ id: `o${String(i)}`, label: `Ship it ${String(i)}` })) }), false],
  ["neither options nor words", { question: "Ship it?" }, false],
  ["words and no options", { question: "Ship it?", words: true }, true],
  ["words and options", ok({ words: true }), false],
  ["words and an empty options list", { question: "Ship it?", words: true, options: [] }, false],
  ["words false", { question: "Ship it?", words: false }, false],
  ["an id with a space", ok(opt({ id: "Bad Id" })), false],
  ["an id that starts with a digit", ok(opt({ id: "1a" })), false],
  ["an id of 32 characters", ok(opt({ id: `a${"b".repeat(31)}` })), true],
  ["an id of 33 characters", ok(opt({ id: `a${"b".repeat(32)}` })), false],
  ["a reserved id", ok(opt({ id: "more-context" })), false],
  ["a label at the limit", ok(opt({ label: "x".repeat(HILL_ASK_LABEL_MAX) })), true],
  ["a label over the limit", ok(opt({ label: "x".repeat(HILL_ASK_LABEL_MAX + 1) })), false],
  ["an empty label", ok(opt({ label: "" })), false],
  ["no label", ok({ options: [{ id: "edge" }, OPTIONS[1]!] }), false],
  ["a does at the limit", ok(opt({ does: "x".repeat(HILL_ASK_DOES_MAX) })), true],
  ["a does over the limit", ok(opt({ does: "x".repeat(HILL_ASK_DOES_MAX + 1) })), false],
  ["a cost at the limit", ok(opt({ cost: "x".repeat(HILL_ASK_COST_MAX) })), true],
  ["a cost over the limit", ok(opt({ cost: "x".repeat(HILL_ASK_COST_MAX + 1) })), false],
  ["a recommendation", ok({ recommend: { id: "edge", why: "x".repeat(HILL_ASK_WHY_MAX) } }), true],
  ["a reason over the limit", ok({ recommend: { id: "edge", why: "x".repeat(HILL_ASK_WHY_MAX + 1) } }), false],
  ["a recommendation with no reason", ok({ recommend: { id: "edge" } }), false],
  ["a body at the limit", ok({ body: "x".repeat(HILL_ASK_BODY_MAX) }), true],
  ["a body over the limit", ok({ body: "x".repeat(HILL_ASK_BODY_MAX + 1) }), false],
  ["a body file", ok({ body: { file: "notes.md" } }), true],
  ["a body object with no file", ok({ body: {} }), false],
  ["the most files", ok({ files: Array.from({ length: HILL_ASK_FILES_MAX }, (_, i) => ({ path: `f${String(i)}.md` })) }), true],
  ["one file too many", ok({ files: Array.from({ length: HILL_ASK_FILES_MAX + 1 }, (_, i) => ({ path: `f${String(i)}.md` })) }), false],
  ["a heading at the limit", ok({ files: [{ path: "a.md", heading: "h".repeat(HILL_ASK_HEADING_MAX) }] }), true],
  ["a heading over the limit", ok({ files: [{ path: "a.md", heading: "h".repeat(HILL_ASK_HEADING_MAX + 1) }] }), false],
  ["a line", ok({ files: [{ path: "a.md", line: 1 }] }), true],
  ["line zero", ok({ files: [{ path: "a.md", line: 0 }] }), false],
  ["a line that is not whole", ok({ files: [{ path: "a.md", line: 1.5 }] }), false],
  ["a heading and a line", ok({ files: [{ path: "a.md", heading: "h", line: 1 }] }), false],
  ["a file with no path", ok({ files: [{ heading: "h" }] }), false],
  ["the most images", ok({ images: Array.from({ length: HILL_MEDIA_MAX }, (_, i) => ({ path: `p${String(i)}.png` })) }), true],
  ["one image too many", ok({ images: Array.from({ length: HILL_MEDIA_MAX + 1 }, (_, i) => ({ path: `p${String(i)}.png` })) }), false],
  ["a caption at the limit", ok({ images: [{ path: "a.png", caption: "c".repeat(HILL_MEDIA_CAPTION_MAX) }] }), true],
  ["a caption over the limit", ok({ images: [{ path: "a.png", caption: "c".repeat(HILL_MEDIA_CAPTION_MAX + 1) }] }), false],
  ["an ask id to replace", ok({ replaces: "ak_aaaaaaaaaaaa" }), true],
  ["a message id to replace", ok({ replaces: "wt_aaaaaaaaaaaa" }), false],
  ["an old card id to replace", ok({ replaces: "dc_aaaaaaaaaaaa" }), false],
  ["an unknown key", ok({ colour: "red" }), false],
  ["an identity key", ok({ from: "me" }), false],
  ["an unknown key inside an option", ok(opt({ sticker: 1 })), false],
];

describe("the schema", () => {
  test("the schema and the reader agree", () => {
    const schema = askSchema();
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.additionalProperties).toBe(false);
    for (const [name, file, verdict] of TABLE) {
      const read = readAskFrom(JSON.stringify(file), "--from x", { dryRun: false, json: false, requestId: null });
      expect(read.ok, `the reader: ${name}`).toBe(verdict);
      expect(valid(schema, file), `the schema: ${name}`).toBe(verdict);
    }
  });

  test("every object in the schema is closed, and the limits are the constants", () => {
    const closed: string[] = [];
    const walk = (node: JsonValue, path: string): void => {
      if (Array.isArray(node)) return node.forEach((item, i) => walk(item, `${path}/${String(i)}`));
      const row = asJsonObject(node);
      if (row === undefined) return;
      if (row.type === "object" && row.additionalProperties !== false) closed.push(path);
      for (const [key, sub] of Object.entries(row)) if (sub !== undefined) walk(sub, `${path}/${key}`);
    };
    walk(askSchema(), "");
    expect(closed).toEqual([]);
    const props = asJsonObject(askSchema().properties) ?? {};
    expect(props.question).toMatchObject({ maxLength: HILL_ASK_QUESTION_MAX });
    expect(props.options).toMatchObject({ minItems: 2, maxItems: HILL_ASK_OPTIONS_MAX });
    expect(props.files).toMatchObject({ maxItems: HILL_ASK_FILES_MAX });
    expect(props.images).toMatchObject({ maxItems: HILL_MEDIA_MAX });
  });

  test("--schema prints it, and takes nothing else", async () => {
    const s = bridge();
    expect(await cmdWalkyAsk(s.d, ["--schema"])).toBe(EXIT.OK);
    expect(JSON.parse(s.d.io.stdout.join("\n"))).toEqual(askSchema());
    expect(s.lines).toHaveLength(0);
    expect(await cmdWalkyAsk(s.d, ["--schema", "--dry-run"])).toBe(EXIT.USAGE);
    expect(s.d.io.stderr.at(-1)).toBe("ask: --schema takes nothing else: it prints the JSON Schema of the ask file.");
  });
});

describe("the help and the skill", () => {
  test("the help stays under its cap", () => {
    expect(new TextEncoder().encode(ASK_HELP.join("\n")).byteLength).toBeLessThan(1500);
    const text = ASK_HELP.join("\n");
    expect(text).toContain("--from <file.json | ->");
    expect(text).toContain("--schema");
  });

  test("the skill's recording key did not move", () => {
    // The key of the rig's recordings (web/e2e/rig/replay/skill-text.ts). The rig renders the skill with the
    // Asks block off, so a change inside that block keeps it; a change outside it moves it, and every
    // recording of the browser leg is made again. It moved last for the thread depth recovery and pair-limit fix (#934).
    expect(skillHash()).toBe("55ac12bd8360b11d");
  });
});
