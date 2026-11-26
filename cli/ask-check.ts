import { isBareLabel } from "../bridge/hill/ask-rules.ts";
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
  HILL_ID_RE,
  HILL_MEDIA_CAPTION_MAX,
  HILL_MEDIA_MAX,
  HILL_MORE_CONTEXT,
  isHillOptionIntent,
  type HillAskFileInput,
  type HillImageInput,
} from "../web/src/lib/hill/wire.ts";
import { shown } from "./walky.ts";

// The one checker of an ask (the flags of `collie walky ask` and the file of `--from`). Both fill an
// {@link AskArgs}; {@link checkAsk} holds every limit and every rule of it, once. A front end brings its own
// way to say where (a flag, a JSON pointer) through {@link AskWords} and {@link AskView}; the numbers and
// the rules are not repeated anywhere else. The bridge checks the same ask again (bridge/hill/ask-rules.ts).

/** One option as the CLI read it. */
export interface AskOptionArg {
  readonly intent: string;
  readonly label: string;
  /** `--does`, absent when not given. */
  readonly detail?: string;
  /** `--cost`, absent when not given. */
  readonly cost?: string;
}

/** An `ask`'s arguments, checked as far as the CLI can check them without a file or a bridge. */
export interface AskArgs {
  readonly question: string;
  /** `--fact`, or `""` when not given. */
  readonly fact: string;
  readonly options: readonly AskOptionArg[];
  readonly recommends: { readonly intent: string; readonly why: string } | null;
  /** `--body <file>`, unread yet. */
  readonly bodyPath: string | null;
  /** The text after `--`, or null. */
  readonly inline: string | null;
  /** Each `--file` as given: the path and its place, unresolved. */
  readonly files: readonly HillAskFileInput[];
  readonly images: readonly HillImageInput[];
  readonly words: boolean;
  readonly replaces: string | null;
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly requestId: string | null;
}

/** One broken rule: where it is (a JSON pointer into the file; the flags ignore it) and what is wrong. */
export interface AskProblem {
  readonly at: string;
  readonly text: string;
}

/** The words of a message that name a field: the flag for the command line, the JSON key for a file. */
export interface AskWords {
  readonly fact: string;
  readonly body: string;
  /** `--option` or `"options"`. */
  readonly options: string;
  /** `--words` or `"words"`. */
  readonly words: string;
  readonly recommend: string;
  readonly why: string;
  readonly replaces: string;
  /** What the first heading character is called: `#heading` or `heading`. */
  readonly heading: string;
  /** What the line is called: `:line` or `line`. */
  readonly line: string;
  /** `--option id` or `option id`. */
  readonly optionId: string;
  readonly option: (id: string) => string;
  readonly does: (id: string) => string;
  readonly cost: (id: string) => string;
  /** The start of a message about one linked file: `--file <as given>: ` for a flag, nothing for a file. */
  readonly fileLead: (index: number) => string;
  readonly imageLead: (index: number) => string;
  readonly optionsRule: (min: number, max: number, given: number) => string;
  readonly listRule: (kind: "file" | "image", max: number, given: number) => string;
}

/** Where the entries of the draft sit in their source, and what the front end could not read. */
export interface AskView {
  readonly words: AskWords;
  /** The source index of draft option, file and image `i`; null when each sits where it is (the flags). */
  readonly place: { readonly options: readonly number[] | null; readonly files: readonly number[] | null; readonly images: readonly number[] | null };
  /** A file gave an `options` key, also an empty one: an ask with `words` takes none. */
  readonly optionsKey: boolean;
  /** An entry of `options` could not be read: the count and the recommended id say nothing then. */
  readonly optionsBroken: boolean;
}

/** One option; an absent field stays absent, so no `detail: undefined` key reaches the wire. */
export function optionArg(intent: string, label: string, detail: string | undefined, cost: string | undefined): AskOptionArg {
  if (detail !== undefined && cost !== undefined) return { intent, label, detail, cost };
  if (detail !== undefined) return { intent, label, detail };
  if (cost !== undefined) return { intent, label, cost };
  return { intent, label };
}

/** Characters as a person counts them (code points). */
export function chars(text: string): number {
  return [...text].length;
}

/** The line an old `dc_` id gets (ADR 0179): ids are `ak_` for every ask now, and the old cards stayed behind. */
export function oldIdLine(id: string): string {
  return `${shown(id)} is an old id: that ask is gone. An ask id is ak_ and 12 characters.`;
}

/** The words of the command line. `rawFiles` and `rawImages` are the values as typed, for the messages that quote them. */
export function flagView(rawFiles: readonly string[], rawImages: readonly string[]): AskView {
  const words: AskWords = {
    fact: "--fact",
    body: "the body after --",
    options: "--option",
    words: "--words",
    recommend: "--recommend",
    why: "--why",
    replaces: "--replaces",
    heading: "#heading",
    line: ":line",
    optionId: "--option id",
    option: (id) => `--option ${id}`,
    does: (id) => `--does ${id} text`,
    cost: (id) => `--cost ${id} text`,
    fileLead: (index) => `--file ${rawFiles[index] ?? ""}: `,
    imageLead: (index) => (rawImages[index] === undefined ? "--image: " : `--image ${rawImages[index]}: `),
    optionsRule: (min, max, given) => `--option must be given ${String(min)} to ${String(max)} times. You gave ${String(given)}. An ask with no options takes --words.`,
    listRule: (kind, max, given) => `--${kind} may be given at most ${String(max)} times. You gave ${String(given)}.`,
  };
  return { words, place: { options: null, files: null, images: null }, optionsKey: false, optionsBroken: false };
}

/** The words of a `--from` file. */
export const FILE_WORDS: AskWords = {
  fact: "the fact",
  body: "the body",
  options: '"options"',
  words: '"words"',
  recommend: "recommend",
  why: '"why"',
  replaces: "replaces",
  heading: "heading",
  line: "line",
  optionId: "option id",
  option: (id) => `option ${id}`,
  does: (id) => `the "does" text of option ${id}`,
  cost: (id) => `the "cost" text of option ${id}`,
  fileLead: () => "",
  imageLead: () => "",
  optionsRule: (min, max, given) => `"options" must hold ${String(min)} to ${String(max)} options. You gave ${String(given)}. An ask with no options takes "words": true.`,
  listRule: (kind, max, given) => `"${kind}s" may hold at most ${String(max)} entries. You gave ${String(given)}.`,
};

function place(list: readonly number[] | null, index: number): number {
  return list?.[index] ?? index;
}

/**
 * Every broken rule of an ask, in the order the fields come, or none. The command line reports the first;
 * a file reports them all. The text of each is the message the flags have always printed, with the words of
 * the front end in it.
 */
export function checkAsk(args: AskArgs, view: AskView): AskProblem[] {
  const w = view.words;
  const out: AskProblem[] = [];
  const bad = (at: string, text: string): void => {
    out.push({ at, text });
  };
  if (chars(args.question) > HILL_ASK_QUESTION_MAX) bad("/question", `the question has ${String(chars(args.question))} characters. The limit is ${String(HILL_ASK_QUESTION_MAX)}.`);
  if (!args.question.endsWith("?")) bad("/question", 'the question must end with "?".');
  if (chars(args.fact) > HILL_ASK_FACT_MAX) bad("/fact", `${w.fact} has ${String(chars(args.fact))} characters. The limit is ${String(HILL_ASK_FACT_MAX)}.`);
  const ids = new Set<string>();
  for (const [i, option] of args.options.entries()) {
    const at = `/options/${String(place(view.place.options, i))}`;
    const id = option.intent;
    if (id === HILL_MORE_CONTEXT || !isHillOptionIntent(id)) bad(`${at}/id`, `${w.optionId} "${id}" is not valid. Use a-z, 0-9 and -, start with a letter, at most 32 characters.`);
    else if (ids.has(id)) bad(`${at}/id`, `${w.optionId} "${id}" is used twice. Each id must be unique.`);
    ids.add(id);
    if (option.label === "") bad(`${at}/label`, `${w.option(id)} has an empty label. Give a label of at most ${String(HILL_ASK_LABEL_MAX)} characters.`);
    else if (chars(option.label) > HILL_ASK_LABEL_MAX) bad(`${at}/label`, `${w.option(id)} label has ${String(chars(option.label))} characters. The limit is ${String(HILL_ASK_LABEL_MAX)}.`);
    else if (isBareLabel(option.label)) bad(`${at}/label`, `${w.option(id)} label "${option.label}" is not allowed: an option says what happens, start it with a verb.`);
  }
  if (args.words && (args.options.length > 0 || view.optionsKey)) bad("/words", `${w.words} takes no ${w.options}: the answer is your operator's own words.`);
  else if (!args.words && !view.optionsBroken && (args.options.length < HILL_ASK_OPTIONS_MIN || args.options.length > HILL_ASK_OPTIONS_MAX)) {
    bad("/options", w.optionsRule(HILL_ASK_OPTIONS_MIN, HILL_ASK_OPTIONS_MAX, args.options.length));
  }
  for (const [i, option] of args.options.entries()) {
    const at = `/options/${String(place(view.place.options, i))}`;
    if (option.detail !== undefined && chars(option.detail) > HILL_ASK_DOES_MAX) bad(`${at}/does`, `${w.does(option.intent)} has ${String(chars(option.detail))} characters. The limit is ${String(HILL_ASK_DOES_MAX)}.`);
    if (option.cost !== undefined && chars(option.cost) > HILL_ASK_COST_MAX) bad(`${at}/cost`, `${w.cost(option.intent)} has ${String(chars(option.cost))} characters. The limit is ${String(HILL_ASK_COST_MAX)}.`);
  }
  if (args.recommends !== null) {
    const { intent, why } = args.recommends;
    if (args.words) bad("/recommend", `${w.recommend} needs options; a ${w.words} ask has none.`);
    else if (!view.optionsBroken && !ids.has(intent)) bad("/recommend/id", `${w.recommend} id "${intent}" is not one of the options (${[...ids].join(", ")}).`);
    if (why === "" || chars(why) > HILL_ASK_WHY_MAX) bad("/recommend/why", `${w.why} is 1 to ${String(HILL_ASK_WHY_MAX)} characters. You gave ${String(chars(why))}.`);
  }
  if (args.inline !== null && chars(args.inline) > HILL_ASK_BODY_MAX) bad("/body", `${w.body} has ${String(chars(args.inline))} characters. The limit is ${String(HILL_ASK_BODY_MAX)}.`);
  if (args.files.length > HILL_ASK_FILES_MAX) bad("/files", w.listRule("file", HILL_ASK_FILES_MAX, args.files.length));
  for (const [i, file] of args.files.entries()) {
    const at = `/files/${String(place(view.place.files, i))}`;
    if (file.heading !== undefined && chars(file.heading) > HILL_ASK_HEADING_MAX) bad(`${at}/heading`, `${w.fileLead(i)}the ${w.heading} has ${String(chars(file.heading))} characters. The limit is ${String(HILL_ASK_HEADING_MAX)}.`);
    if (file.line !== undefined && (!Number.isSafeInteger(file.line) || file.line < 1)) bad(`${at}/line`, `${w.fileLead(i)}the ${w.line} is a positive whole number`);
  }
  if (args.images.length > HILL_MEDIA_MAX) bad("/images", w.listRule("image", HILL_MEDIA_MAX, args.images.length));
  for (const [i, image] of args.images.entries()) {
    if (image.caption !== undefined && chars(image.caption) > HILL_MEDIA_CAPTION_MAX) bad(`/images/${String(place(view.place.images, i))}/caption`, `${w.imageLead(i)}an image caption is at most ${String(HILL_MEDIA_CAPTION_MAX)} characters.`);
  }
  const replaces = args.replaces;
  if (replaces !== null && HILL_ID_RE.test(replaces) && !HILL_ASK_ID_RE.test(replaces)) bad("/replaces", oldIdLine(replaces));
  else if (replaces !== null && !HILL_ASK_ID_RE.test(replaces)) bad("/replaces", `${w.replaces} "${replaces}" is not an ask id. An ask id is ak_ and 12 characters.`);
  return out;
}
