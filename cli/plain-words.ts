// Where `--plain` is the output switch, and where it is a word of a message (M116 spec 02).
//
// `--plain` is taken out of argv before the parser sees it, so it works in every position of every verb
// (`cli/render.ts` `takePlainFlag`). A few verbs carry a person's or an agent's text on the command line:
// there a bare `--plain` can be a word of the message, and taking it out lost that word and switched the
// output. The rule: in the verbs of the table below, `--plain` is the switch only BEFORE the free words, and
// never after a `--`. Among or after the words, and as the value of a flag, it stays where it is. Every verb
// that is not in the table takes `--plain` out of every position, as it always did.
//
// THE ONE TABLE. No verb decides this for itself: a row names the verb words, the flags whose next word is
// their value, and how many operands come before the free words. `cli/plain-words.test.ts` holds each row
// against the verb's own parser, so a new value flag that is missing here fails a test.
//
// Data and one scan, with no import: `cli/main.ts` reaches this module on the bare-checkout path to
// `build` (`cli/main.test.ts`), which must stay free of packages.

/** One verb whose rest is a person's or an agent's text. */
export interface WordVerb {
  /** The verb words, as typed after `collie`. */
  readonly path: readonly string[];
  /** The flags that take the next word as their value, text or not: that word is never the switch. */
  readonly values: readonly string[];
  /**
   * How many operands come before the free words: the first word that is not a flag after them starts the
   * words. `null`: the words are only the values of the flags in `values` and what follows `--`.
   */
  readonly operands: number | null;
  /** The flags whose value is the first operand (`walky send --to <address>`). */
  readonly names?: readonly string[];
}

/** The flags `walky send` and `walky reply` read (`parseSendArgs`, cli/walky.ts). */
const SEND_VALUES = ["--to", "--reply-to", "--subject"] as const;

/** The flags of `walky ask` that take a value (`VALUE_FLAGS`, cli/ask.ts). */
export const ASK_VALUES = ["--fact", "--option", "--does", "--cost", "--recommend", "--why", "--body", "--file", "--image", "--replaces", "--request-id", "--from"] as const;

/** Every `collie api` operation reads these two (`parseArgs`, cli/api.ts; `chooseDoctorInstance`). */
const API_SHARED_VALUES = ["--token-file", "--instance"] as const;

/** The table. */
export const WORD_VERBS: readonly WordVerb[] = [
  // `walky send <address> [flags] <text...>`: once the address is named, the first word that is not a flag starts the text.
  { path: ["walky", "send"], values: SEND_VALUES, operands: 1, names: ["--to"] },
  // `walky reply <id> [flags] <text...>`: the id may also be given as `--reply-to` or `--to`.
  { path: ["walky", "reply"], values: SEND_VALUES, operands: 1, names: ["--to", "--reply-to"] },
  // `walky ask "<question>" --option ... [-- <body>]`: the question is one quoted word; the body follows `--`.
  { path: ["walky", "ask"], values: ASK_VALUES, operands: null },
  // `walky cancel <ak_id> --because <reason>`.
  { path: ["walky", "cancel"], values: ["--because"], operands: null },
  // `api message send <session> --text <text> [--subject <text>]`.
  { path: ["api", "message", "send"], values: ["--text", "--subject", "--request-id", ...API_SHARED_VALUES], operands: null },
  // `api ask post --question <text> --option <text> ... [--details <text>]`.
  { path: ["api", "ask", "post"], values: ["--question", "--option", "--details", "--expires-hours", "--request-id", ...API_SHARED_VALUES], operands: null },
];

/** The next index at or after `from` that is not a flag: `--instance` takes its value with it, and `--` stops the walk. */
function skipFlags(argv: readonly string[], from: number): number {
  let i = from;
  while (i < argv.length) {
    const arg = argv[i] ?? "";
    if (arg === "--" || !arg.startsWith("-")) return i;
    i += arg === "--instance" ? 2 : 1;
  }
  return argv.length;
}

/** The row an argv names, and the index of the first word after its verb words; null for every other verb. */
function rowOf(argv: readonly string[]): { readonly row: WordVerb; readonly after: number } | null {
  for (const row of WORD_VERBS) {
    let at = 0;
    let matched = true;
    for (const word of row.path) {
      at = skipFlags(argv, at);
      const arg = argv[at];
      if (arg === undefined || arg === "--" || arg !== word) {
        matched = false;
        break;
      }
      at += 1;
    }
    if (matched) return { row, after: at };
  }
  return null;
}

/**
 * The indexes of `argv` that are words of a message or a flag's value, in a verb of {@link WORD_VERBS}: a
 * `--plain` there is not the switch. Empty for every other verb.
 */
export function wordIndexes(argv: readonly string[]): ReadonlySet<number> {
  const found = rowOf(argv);
  const words = new Set<number>();
  if (found === null) return words;
  const { row, after } = found;
  let operands = 0;
  for (let i = after; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--") {
      for (let k = i + 1; k < argv.length; k += 1) words.add(k);
      return words;
    }
    const isFlag = arg.startsWith("--");
    if (row.operands !== null && operands >= row.operands && !isFlag) {
      for (let k = i; k < argv.length; k += 1) words.add(k);
      return words;
    }
    if (row.values.includes(arg)) {
      if (row.names?.includes(arg) === true) operands = Math.max(operands, 1);
      words.add(i + 1);
      i += 1;
      continue;
    }
    if (!isFlag) operands += 1;
  }
  return words;
}
