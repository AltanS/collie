import { describe, expect, test } from "bun:test";

import { CLIENT_OPS, flagOf } from "./api.ts";
import { VALUE_FLAGS } from "./ask.ts";
import { ASK_VALUES, WORD_VERBS, wordIndexes } from "./plain-words.ts";
import { COMMANDS } from "./program.ts";
import { parseSendArgs } from "./walky.ts";

// The one table of the verbs whose rest is text (M116 spec 02), held against the verbs' own parsers: a row
// that names a verb the table does not have, or misses a value flag the parser reads, fails here.

const rowFor = (...path: string[]) => {
  const row = WORD_VERBS.find((one) => one.path.join(" ") === path.join(" "));
  if (row === undefined) throw new Error(`no row for ${path.join(" ")}`);
  return row;
};

describe("the table of verbs that take words", () => {
  test("every row names a verb and a sub-verb of the command table", () => {
    for (const row of WORD_VERBS) {
      const command = COMMANDS.find((one) => one.name === row.path[0]);
      expect(command).toBeDefined();
      const sub = row.path[1];
      // `api` reads its operation words itself; the others are rows of the table.
      if (row.path[0] !== "api") expect(command?.subcommands?.some((one) => one.name === sub)).toBe(true);
    }
  });

  test("walky ask: the value flags are the ask parser's", () => {
    const ours: readonly string[] = ASK_VALUES;
    expect(ours.toSorted()).toEqual([...VALUE_FLAGS].toSorted());
  });

  test("api: the value flags are the operation's own, plus --token-file and --instance", () => {
    for (const name of ["message send", "ask post"]) {
      const op = CLIENT_OPS.find((one) => one.name === name);
      const own = (op?.flags ?? []).map((flag) => flagOf(flag.name));
      expect([...rowFor("api", ...name.split(" ")).values].toSorted()).toEqual([...own, "--token-file", "--instance"].toSorted());
    }
  });

  test("walky send and reply: each value flag of the row takes a value in the parser, and a bare flag does not", () => {
    for (const flag of rowFor("walky", "send").values) {
      expect(parseSendArgs([flag])).toEqual({ error: `\`${flag}\` needs a value` });
    }
    for (const flag of ["--json", "--wake", "--outside"]) expect("error" in parseSendArgs([flag])).toBe(false);
    expect(rowFor("walky", "reply").values).toEqual(rowFor("walky", "send").values);
  });

  test("the words start where the parser starts the text", () => {
    // parseSendArgs: once the address is named, the first word that is not a flag starts the text.
    const argv = ["walky", "send", "--wake", "a/1", "--outside", "hello", "--json", "there"];
    const parsed = parseSendArgs(argv.slice(2));
    expect("error" in parsed ? null : parsed.text).toBe("hello --json there");
    expect([...wordIndexes(argv)]).toEqual([5, 6, 7]);
  });

  test("a verb outside the table has no words", () => {
    expect(wordIndexes(["walky", "who", "--plain"]).size).toBe(0);
    expect(wordIndexes(["crew", "invite", "--label", "--plain"]).size).toBe(0);
    expect(wordIndexes([]).size).toBe(0);
  });
});
