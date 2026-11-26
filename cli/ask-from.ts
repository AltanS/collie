import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import type { JsonObject } from "../bridge/json.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJson } from "../web/src/lib/json.ts";
import {
  HILL_ASK_BODY_MAX,
  HILL_ASK_COST_MAX,
  HILL_ASK_DOES_MAX,
  HILL_ASK_FACT_MAX,
  HILL_ASK_FILES_MAX,
  HILL_ASK_HEADING_MAX,
  HILL_ASK_ID_RE,
  HILL_ASK_LABEL_MAX,
  HILL_ASK_OPTIONS_MAX,
  HILL_ASK_OPTIONS_MIN,
  HILL_ASK_QUESTION_MAX,
  HILL_ASK_WHY_MAX,
  HILL_INTENT_RE,
  HILL_MEDIA_CAPTION_MAX,
  HILL_MEDIA_MAX,
  HILL_RESERVED_INTENTS,
  type HillAskFileInput,
  type HillImageInput,
} from "../web/src/lib/hill/wire.ts";
import { checkAsk, FILE_WORDS, optionArg, type AskArgs, type AskOptionArg, type AskProblem, type AskView } from "./ask-check.ts";
import type { HillDeps } from "./hill.ts";

// `collie walky ask --from <file.json | ->` (2026-11-26): the whole ask as one JSON file. The file is read
// into the same {@link AskArgs} the flags fill, and cli/ask-check.ts runs the same checks on it, so a limit
// lives once. What this file adds is the shape (which keys, which types), the pointer on every error, and
// the schema that says the same in JSON Schema.

/**
 * The file's size cap, in bytes: the longest body (20,000 characters) at the most a character can take in
 * JSON text (6 bytes, `\u0000`), and 64 KiB for every other field. A file over it is refused unread.
 */
export const ASK_FROM_MAX = HILL_ASK_BODY_MAX * 6 + 64 * 1024;

/** How many errors one run prints before it says how many more there are. */
export const ASK_FROM_ERRORS_MAX = 12;

/** Keys that say who asks or where it goes. The bridge takes them from the pane, never from the file. */
export const ASK_IDENTITY_KEYS: readonly string[] = ["from", "about", "replyTo", "priority", "address", "session"];

/** The top-level keys of the file. */
const TOP_KEYS = ["question", "fact", "options", "words", "recommend", "body", "files", "images", "replaces"] as const;

/** A JSON pointer one step down (RFC 6901 escaping). */
function step(base: string, key: string | number): string {
  return `${base}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

/** A text field that is blank counts as not given, as an empty `--does id=` does. */
function trimmed(value: string | null): string | null {
  return value === null || value.trim() === "" ? null : value.trim();
}

/** What the runtime's JSON parser says of a text it cannot read: what it met, not where (Bun gives no line, column or offset). */
function parserSaid(text: string): string {
  try {
    JSON.parse(text);
    return "it cannot be read";
  } catch (error) {
    return error instanceof Error ? error.message : "it cannot be read";
  }
}

/** What the file gives: the ask and how to say where, or the problems that stop it. */
export type AskFromRead =
  | { readonly ok: true; readonly args: AskArgs; readonly view: AskView }
  | { readonly ok: false; readonly problems: AskProblem[] };

/** The flags that stay flags beside `--from`. */
export interface AskFromExtras {
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly requestId: string | null;
}

/**
 * The file's text as an ask, with every problem of it in one list: the shape first as the keys come, then
 * what {@link checkAsk} says of what could be read. A field the shape could not read is left out of the
 * checks that follow, so one wrong type is one error, not three.
 */
export function readAskFrom(text: string, source: string, extras: AskFromExtras): AskFromRead {
  const document = parseJson(text);
  if (document === undefined) return { ok: false, problems: [{ at: "", text: `${source} is not valid JSON: ${parserSaid(text)}` }] };
  const parsed = asJsonObject(document);
  if (parsed === undefined) return { ok: false, problems: [{ at: "", text: "the file holds one JSON object with the ask in it." }] };
  const problems: AskProblem[] = [];
  const bad = (at: string, why: string): void => {
    problems.push({ at, text: why });
  };

  /** Refuse every key that is not in `allowed`, naming it; an identity key gets its reason too. */
  const only = (obj: JsonObject, allowed: readonly string[], base: string): void => {
    for (const key of Object.keys(obj)) {
      if (allowed.includes(key)) continue;
      const why = ASK_IDENTITY_KEYS.includes(key) ? " Collie takes who asks from the pane." : "";
      bad(step(base, key), `"${key}" is not part of an ask. Remove it.${why}`);
    }
  };
  /** A text field's value; null when it is absent (said when it is required) or not text (always said). */
  const str = (obj: JsonObject, key: string, base: string, required: boolean): string | null => {
    const value = obj[key];
    if (value === undefined) {
      if (required) bad(step(base, key), "is required.");
      return null;
    }
    const given = asJsonString(value);
    if (given === undefined) bad(step(base, key), "must be text.");
    return given ?? null;
  };
  only(parsed, TOP_KEYS, "");

  // A field that could not be read becomes a value that passes, so the checks do not repeat the error.
  const question = str(parsed, "question", "", true)?.trim() ?? "?";
  const fact = str(parsed, "fact", "", false)?.trim() ?? "";

  const options: AskOptionArg[] = [];
  const optionPlace: number[] = [];
  let optionsBroken = false;
  const rawOptions = parsed.options;
  if (rawOptions !== undefined && !Array.isArray(rawOptions)) {
    bad("/options", "must be a list of options.");
    optionsBroken = true;
  }
  for (const [i, entry] of (Array.isArray(rawOptions) ? rawOptions : []).entries()) {
    const at = step("/options", i);
    const row = asJsonObject(entry);
    if (row === undefined) {
      bad(at, 'must be an object with "id" and "label".');
      optionsBroken = true;
      continue;
    }
    only(row, ["id", "label", "does", "cost"], at);
    const id = str(row, "id", at, true);
    const label = str(row, "label", at, true);
    const does = trimmed(str(row, "does", at, false));
    const cost = trimmed(str(row, "cost", at, false));
    if (id === null || label === null) {
      optionsBroken = true;
      continue;
    }
    options.push(optionArg(id, label.trim(), does ?? undefined, cost ?? undefined));
    optionPlace.push(i);
  }

  let words = false;
  if (parsed.words !== undefined) {
    words = parsed.words === true;
    if (!words) bad("/words", 'must be true. Leave it out for an ask with "options".');
  }

  let recommends: AskArgs["recommends"] = null;
  if (parsed.recommend !== undefined) {
    const row = asJsonObject(parsed.recommend);
    if (row === undefined) bad("/recommend", 'must be an object with "id" and "why".');
    else {
      only(row, ["id", "why"], "/recommend");
      const id = str(row, "id", "/recommend", true);
      const why = str(row, "why", "/recommend", true);
      if (id !== null && why !== null) recommends = { intent: id, why: why.trim() };
    }
  }

  let bodyPath: string | null = null;
  let inline: string | null = null;
  if (parsed.body !== undefined) {
    const row = asJsonObject(parsed.body);
    const given = asJsonString(parsed.body);
    if (given !== undefined) inline = given;
    else if (row === undefined) bad("/body", 'must be text, or an object with "file".');
    else {
      only(row, ["file"], "/body");
      const file = str(row, "file", "/body", true);
      if (file !== null && file.trim() === "") bad("/body/file", "is empty.");
      else bodyPath = file;
    }
  }

  const files: HillAskFileInput[] = [];
  const filePlace: number[] = [];
  if (parsed.files !== undefined && !Array.isArray(parsed.files)) bad("/files", "must be a list of files.");
  for (const [i, entry] of (Array.isArray(parsed.files) ? parsed.files : []).entries()) {
    const at = step("/files", i);
    const row = asJsonObject(entry);
    if (row === undefined) {
      bad(at, 'must be an object with "path".');
      continue;
    }
    only(row, ["path", "heading", "line"], at);
    const path = str(row, "path", at, true);
    const heading = str(row, "heading", at, false);
    const line = asJsonNumber(row.line);
    if (row.line !== undefined && line === undefined) bad(step(at, "line"), "must be a whole number.");
    if (heading !== null && heading.trim() === "") bad(step(at, "heading"), "is empty. Leave it out for none.");
    if (path !== null && path.trim() === "") bad(step(at, "path"), "is empty.");
    if (row.heading !== undefined && row.line !== undefined) bad(at, 'give "heading" or "line", not both.');
    if (path === null || path.trim() === "") continue;
    const place = row.heading === undefined && line !== undefined ? { line } : row.line === undefined && heading !== null && heading.trim() !== "" ? { heading: heading.trim() } : {};
    files.push({ path, ...place });
    filePlace.push(i);
  }

  const images: HillImageInput[] = [];
  const imagePlace: number[] = [];
  if (parsed.images !== undefined && !Array.isArray(parsed.images)) bad("/images", "must be a list of pictures.");
  for (const [i, entry] of (Array.isArray(parsed.images) ? parsed.images : []).entries()) {
    const at = step("/images", i);
    const row = asJsonObject(entry);
    if (row === undefined) {
      bad(at, 'must be an object with "path".');
      continue;
    }
    only(row, ["path", "caption"], at);
    const path = str(row, "path", at, true);
    const caption = str(row, "caption", at, false);
    if (path !== null && path.trim() === "") bad(step(at, "path"), "is empty.");
    if (caption !== null && caption.trim() === "") bad(step(at, "caption"), "is empty. Leave it out for none.");
    if (path === null || path.trim() === "") continue;
    const note = trimmed(caption);
    images.push(note === null ? { path } : { path, caption: note });
    imagePlace.push(i);
  }

  const replaces = str(parsed, "replaces", "", false);

  const args: AskArgs = { question, fact, options, recommends, bodyPath, inline, files, images, words, replaces, dryRun: extras.dryRun, json: extras.json, requestId: extras.requestId };
  const view: AskView = { words: FILE_WORDS, place: { options: optionPlace, files: filePlace, images: imagePlace }, optionsKey: parsed.options !== undefined, optionsBroken };
  const all = [...problems, ...checkAsk(args, view)];
  return all.length > 0 ? { ok: false, problems: all } : { ok: true, args, view };
}

/** The lines `ask:` prints for these problems: one each as `<pointer>: <reason>` (a problem of the whole file has no pointer), at most {@link ASK_FROM_ERRORS_MAX}, then the rest as a count. */
export function problemLines(problems: readonly AskProblem[]): string[] {
  const lines = problems.slice(0, ASK_FROM_ERRORS_MAX).map((problem) => (problem.at === "" ? problem.text : `${problem.at}: ${problem.text}`));
  if (problems.length > ASK_FROM_ERRORS_MAX) lines.push(`And ${String(problems.length - ASK_FROM_ERRORS_MAX)} more.`);
  return lines;
}

/**
 * The file's text, from a path (relative to the folder `collie` runs in, as every path of an ask is) or from
 * stdin with `-`. A terminal on `-` is refused, and a file over {@link ASK_FROM_MAX} bytes unread.
 */
export async function readFromSource(deps: Pick<HillDeps, "cwd" | "readStdin" | "stdinIsTty">, source: string): Promise<{ readonly text: string } | { readonly error: string }> {
  const tooBig = `${source === "-" ? "stdin" : `--from ${source}`} is larger than ${String(ASK_FROM_MAX)} bytes. The ask file takes at most that.`;
  if (source === "-") {
    if (deps.stdinIsTty) return { error: "--from - reads the ask from stdin, and stdin is a terminal. Pipe the file in, or give its path." };
    const text = await deps.readStdin();
    return new TextEncoder().encode(text).byteLength > ASK_FROM_MAX ? { error: tooBig } : { text };
  }
  const path = resolve((deps.cwd ?? (() => process.cwd()))(), source);
  let bytes: Buffer;
  try {
    const st = statSync(path);
    if (!st.isFile()) return { error: `--from ${source} is not a regular file.` };
    if (st.size > ASK_FROM_MAX) return { error: tooBig };
    bytes = readFileSync(path);
  } catch {
    return { error: `--from ${source}: no such file, or it cannot be read.` };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: `--from ${source} is not UTF-8 text.` };
  }
}

// ── The schema ───────────────────────────────────────────────────────────────────────────────────

/** An option id as the reader takes it: the intent pattern, never a reserved word. */
const ID_SCHEMA: JsonObject = { type: "string", pattern: HILL_INTENT_RE.source, not: { enum: [...HILL_RESERVED_INTENTS] } };
/** Text with a limit that holds something: not only blanks. */
const filled = (max: number): JsonObject => ({ type: "string", maxLength: max, pattern: "\\S" });

/**
 * The JSON Schema (draft 2020-12) of an ask file, made from the same constants the reader checks with
 * (`HILL_ASK_*`). It states the limits and the shape. What a schema cannot say stays with the reader: an
 * option label that is a bare word, an id used twice, a recommended id that is no option, and a path that
 * does not exist. A relative path in the file is read from the folder `collie` runs in.
 */
export function askSchema(): JsonObject {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "A Collie ask file",
    description: "The whole ask for `collie walky ask --from <file.json | ->`. Give `options` (2 to 5) or `words: true`, never both. A relative path is read from the folder collie runs in, a linked file's path is at most 4096 bytes once resolved. Who asks is never in the file: Collie takes it from the pane.",
    type: "object",
    additionalProperties: false,
    required: ["question"],
    properties: {
      question: { type: "string", maxLength: HILL_ASK_QUESTION_MAX, pattern: "\\?\\s*$", description: "The decision. Ends with a question mark." },
      fact: { type: "string", maxLength: HILL_ASK_FACT_MAX, description: "What decides it." },
      options: {
        type: "array",
        minItems: HILL_ASK_OPTIONS_MIN,
        maxItems: HILL_ASK_OPTIONS_MAX,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "label"],
          properties: {
            id: ID_SCHEMA,
            label: { ...filled(HILL_ASK_LABEL_MAX), description: "Starts with a verb. Never a bare Yes, No, OK or Cancel." },
            does: { type: "string", maxLength: HILL_ASK_DOES_MAX, description: "What happens if this option is picked." },
            cost: { type: "string", maxLength: HILL_ASK_COST_MAX, description: "What this option costs." },
          },
        },
      },
      words: { const: true, description: "The answer is the operator's own words, with no options." },
      recommend: {
        type: "object",
        additionalProperties: false,
        required: ["id", "why"],
        properties: { id: ID_SCHEMA, why: filled(HILL_ASK_WHY_MAX) },
        description: "One of the options, and why.",
      },
      body: {
        description: "The background in Markdown: the text, or a file that holds it.",
        oneOf: [
          { type: "string", maxLength: HILL_ASK_BODY_MAX },
          { type: "object", additionalProperties: false, required: ["file"], properties: { file: { type: "string", minLength: 1 } } },
        ],
      },
      files: {
        type: "array",
        maxItems: HILL_ASK_FILES_MAX,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["path"],
          properties: { path: { type: "string", minLength: 1 }, heading: filled(HILL_ASK_HEADING_MAX), line: { type: "integer", minimum: 1 } },
          not: { required: ["heading", "line"] },
        },
      },
      images: {
        type: "array",
        maxItems: HILL_MEDIA_MAX,
        items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1 }, caption: filled(HILL_MEDIA_CAPTION_MAX) } },
      },
      replaces: { type: "string", pattern: HILL_ASK_ID_RE.source, description: "The id of an open ask that this one replaces." },
    },
    oneOf: [
      { required: ["options"], not: { required: ["words"] } },
      { required: ["words"], not: { required: ["options"] } },
    ],
  };
}
