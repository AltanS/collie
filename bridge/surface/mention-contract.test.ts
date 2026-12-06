// The file mention as a contract (ADR 0208): every shipped profile with a `mention` block has one row here, and
// the row's recordings answer the three questions the block stands on.
//
//   FORM   what the harness's own list wrote into its box when a file was picked: `lead`, then the path, quoted or
//          bare as `quote` says (`picked`, `spaced`)
//   END    a text whose last word starts with `opens`, written as one bracketed paste (`pairs[].open`), and the same
//          text with one space (`pairs[].closed`). `space`: the space leaves no list and the box holds the text;
//          `submit`: the submit key ignores the list (the popups block; protocol.queued.test.ts sends through it)
//   START  a text that starts with the mention, and the same with one space (`start`): the box holds the text
//
// Every "no list" claim stands beside a positive control: the same detector finds the harness's list on the
// row's own `list` recording, so a blank or misread screen cannot pass as "no list".
//
// The recordings come from scripts/mention-proof.ts and live in web/src/fixtures/panes/. A harness joins with its
// block, its recordings and a row in ROWS; a profile with no block has no row and offers nothing.

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { lineText } from "../../web/src/lib/blocks.ts";
import { loadProfiles, profileFor, type MentionProfile } from "../../web/src/lib/surface/profile.ts";
import { agentOf, fixtureRows, idleFor, PANES_DIR, readScreen } from "../../web/src/test/surface-corpus.ts";
import { endsOnMention, mentionAsMessage, withMentionEnd, type SendRequest } from "./protocol.ts";

/** A text written into the box, the recording of it, and the recording of it with one space. */
interface Pair {
  readonly text: string;
  readonly file: string;
  readonly open: string;
  readonly closed: string;
  /** Whether the harness's list is open on `open`. Every recorded harness opens it; a row may say otherwise. */
  readonly listOnPaste: boolean;
}

interface Row {
  readonly id: string;
  /** The version the recordings were taken on. */
  readonly version: string;
  readonly end: MentionProfile["end"];
  /** The list typed open on a partial name, and the text typed: the detector's positive control. */
  readonly list: { readonly name: string; readonly typed: string; readonly file: string };
  /** The box after the pick of `README.md` and of `my notes.md`, typed after `please read `. Absent: not recorded. */
  readonly picked?: { readonly file: string; readonly spaced: string };
  readonly pairs: readonly Pair[];
  readonly start?: Pair;
  /** The mode a `command` that starts with `opens` takes: `command` where the sign is reserved, else `send`. */
  readonly startMode: SendRequest["mode"];
  /** Whether the profile's own reader reads this version's box; Codex 0.174.0's it does not (ADR 0208). */
  readonly reads: boolean;
}

const at = (id: string, version: string, name: string): string => `${id}--v${version.replaceAll(".", "-")}-at-${name}--w120.txt`;

const ROWS: readonly Row[] = [
  {
    id: "omp",
    version: "18.6.1",
    end: "submit",
    list: { name: "omp--v18-6-1-at-popup--w120.txt", typed: "please read @READ", file: "README.md" },
    pairs: [],
    startMode: "send",
    reads: true,
  },
  {
    id: "claude",
    version: "2.1.336",
    end: "space",
    list: { name: at("claude", "2.1.336", "popup"), typed: "please read @READ", file: "README.md" },
    picked: { file: at("claude", "2.1.336", "picked"), spaced: at("claude", "2.1.336", "picked-spaced") },
    pairs: [
      { text: "please read @README.md", file: "README.md", open: at("claude", "2.1.336", "ends-on-form"), closed: at("claude", "2.1.336", "ends-on-form-space"), listOnPaste: true },
      { text: 'please read @"my notes.md"', file: "my notes.md", open: at("claude", "2.1.336", "ends-on-form-spaced"), closed: at("claude", "2.1.336", "ends-on-form-spaced-space"), listOnPaste: true },
    ],
    start: { text: "@README.md", file: "README.md", open: at("claude", "2.1.336", "start"), closed: at("claude", "2.1.336", "start-space"), listOnPaste: true },
    startMode: "command",
    reads: true,
  },
  {
    id: "agy",
    version: "1.5.24",
    end: "space",
    list: { name: at("agy", "1.5.24", "popup"), typed: "please read @READ", file: "README.md" },
    picked: { file: at("agy", "1.5.24", "picked"), spaced: at("agy", "1.5.24", "picked-spaced") },
    pairs: [{ text: "please read @README.md", file: "README.md", open: at("agy", "1.5.24", "ends-on-form"), closed: at("agy", "1.5.24", "ends-on-form-space"), listOnPaste: true }],
    start: { text: "@README.md", file: "README.md", open: at("agy", "1.5.24", "start"), closed: at("agy", "1.5.24", "start-space"), listOnPaste: true },
    startMode: "command",
    reads: true,
  },
  {
    id: "codex",
    version: "0.174.0",
    end: "space",
    list: { name: at("codex", "0.174.0", "popup"), typed: "please read @READ", file: "README.md" },
    picked: { file: at("codex", "0.174.0", "picked"), spaced: at("codex", "0.174.0", "picked-spaced") },
    pairs: [
      { text: "please read @README.md", file: "README.md", open: at("codex", "0.174.0", "paste-file"), closed: at("codex", "0.174.0", "paste-file-space"), listOnPaste: true },
      { text: "please read @READ", file: "README.md", open: at("codex", "0.174.0", "paste-partial"), closed: at("codex", "0.174.0", "paste-partial-space"), listOnPaste: true },
      { text: "please read @src/", file: "app.ts", open: at("codex", "0.174.0", "paste-folder"), closed: at("codex", "0.174.0", "paste-folder-space"), listOnPaste: true },
    ],
    start: { text: "@README.md", file: "README.md", open: at("codex", "0.174.0", "start"), closed: at("codex", "0.174.0", "start-space"), listOnPaste: true },
    startMode: "send",
    reads: false,
  },
];

const BLOCKS: ReadonlyMap<string, MentionProfile> = new Map([...loadProfiles()].flatMap(([id, profile]) => (profile.mention === undefined ? [] : [[id, profile.mention] as const])));

function blockOf(id: string): MentionProfile {
  const block = BLOCKS.get(id);
  if (block === undefined) throw new Error(`${id} ships no mention block`);
  return block;
}

/** The fixture names a note mentions. */
function namedIn(note: string): string[] {
  return [...note.matchAll(/[a-z][a-z0-9-]*--[A-Za-z0-9.-]+\.txt/gu)].map((hit) => hit[0]);
}

/** The rows of a recording as text. */
const rowsOf = (name: string): string[] => fixtureRows(name).map((row) => lineText(row));

/** The rows of a recording that name the file but do not hold the text: the harness's list, wherever it draws. */
function listRows(name: string, text: string, file: string): string[] {
  return rowsOf(name).filter((row) => row.includes(file) && !row.includes(text));
}

/** Whether some row holds the text and nothing but white space after it: the box with that text in it. */
function boxHolds(name: string, text: string): boolean {
  return rowsOf(name).some((row) => row.trimEnd().endsWith(text));
}

/** The recording read as the bridge reads a pane: the profile's own readers and fold. */
function read(id: string, name: string) {
  return readScreen(fixtureRows(name), agentOf(id), idleFor(id));
}

/** The match the bridge makes for a pane of `id` at `version`, with the once-per-version note kept quiet. */
const matchOf = (id: string, version: string | null) => profileFor(id, version, { log: () => {} });

const request = (text: string, over: Partial<SendRequest> = {}): SendRequest => ({ id: "req-contract-001", text, mode: "send", ...over });

/** The files a row stands on. */
function recordingsOf(row: Row): string[] {
  const pairs = [...row.pairs, ...(row.start === undefined ? [] : [row.start])].flatMap((pair) => [pair.open, pair.closed]);
  return [row.list.name, ...(row.picked === undefined ? [] : [row.picked.file, row.picked.spaced]), ...pairs];
}

describe("the mention contract: one row per shipped block", () => {
  test("every profile with a block has a row, and every row a block of its end", () => {
    expect(ROWS.map((row) => row.id).toSorted()).toEqual([...BLOCKS.keys()].toSorted());
    for (const row of ROWS) expect(blockOf(row.id).end, row.id).toBe(row.end);
  });

  test("a profile with no block offers nothing: no space and no change of mode", () => {
    for (const [id, profile] of loadProfiles()) {
      if (profile.mention !== undefined) continue;
      const match = matchOf(id, null);
      expect(withMentionEnd(request("look at @README.md"), match).text, id).toBe("look at @README.md");
      expect(mentionAsMessage(request("@README.md", { mode: "command" }), match).mode, id).toBe("command");
    }
  });
});

for (const row of ROWS) {
  describe(`${row.id} (${row.end})`, () => {
    const block = blockOf(row.id);
    const match = matchOf(row.id, row.version);

    test("the note names recordings that exist, and every recording of this row", () => {
      const inNote = namedIn(block.note);
      expect(inNote.length).toBeGreaterThan(0);
      for (const name of inNote) expect(existsSync(join(PANES_DIR, name)), name).toBe(true);
      for (const name of recordingsOf(row)) expect(inNote, name).toContain(name);
    });

    test("positive control: the list detector finds the harness's list on the typed list recording", () => {
      expect(row.list.typed.endsWith(`${block.opens}READ`)).toBe(true);
      expect(listRows(row.list.name, row.list.typed, row.list.file).length).toBeGreaterThan(0);
    });

    const { picked } = row;
    if (picked !== undefined) {
      test("FORM: the pick wrote `lead` and the path, and the name with a space quoted or bare as `quote` says", () => {
        expect(boxHolds(picked.file, `please read ${block.lead}README.md`)).toBe(true);
        const spaced = block.quote === "double" ? `${block.lead}"my notes.md"` : `${block.lead}my notes.md`;
        expect(boxHolds(picked.spaced, `please read ${spaced}`)).toBe(true);
      });
    }

    for (const pair of row.pairs) {
      test(`END: ${JSON.stringify(pair.text)} ends on the list sign, and one space ends it`, () => {
        expect(endsOnMention(pair.text, block.opens)).toBe(true);
        expect(endsOnMention(`${pair.text} `, block.opens)).toBe(false);
      });

      test(`END: ${JSON.stringify(pair.text)} pasted ${pair.listOnPaste ? "opens the list" : "opens no list"}, and with one space no list stays and the box keeps the text`, () => {
        expect(listRows(pair.open, pair.text, pair.file).length > 0).toBe(pair.listOnPaste);
        expect(listRows(pair.closed, pair.text, pair.file)).toEqual([]);
        expect(boxHolds(pair.closed, pair.text)).toBe(true);
        if (!row.reads) return;
        const after = read(row.id, pair.closed);
        expect({ turn: after.surface.turn, modal: after.surface.modal, composer: after.surface.composer }).toEqual({ turn: "idle", modal: "none", composer: "draft" });
        expect(after.frame?.interior.text).toBe(pair.text);
      });
    }

    const { start } = row;
    if (start !== undefined) {
      test(`START: ${JSON.stringify(start.text)} pasted at the start ${start.listOnPaste ? "opens the list" : "opens no list"}; with one space the box holds the text and no list`, () => {
        expect(start.text.startsWith(block.opens)).toBe(true);
        expect(listRows(start.open, start.text, start.file).length > 0).toBe(start.listOnPaste);
        expect(listRows(start.closed, start.text, start.file)).toEqual([]);
        expect(boxHolds(start.closed, start.text)).toBe(true);
        if (!row.reads) return;
        const after = read(row.id, start.closed);
        expect({ turn: after.surface.turn, modal: after.surface.modal, composer: after.surface.composer }).toEqual({ turn: "idle", modal: "none", composer: "draft" });
        expect(after.frame?.interior.text).toBe(start.text);
      });
    }

    test(`START: a command that starts with the list sign goes as a ${row.startMode}`, () => {
      expect(mentionAsMessage(request(`${block.opens}README.md`, { mode: "command" }), match).mode).toBe(row.startMode);
    });

    if (row.end === "submit") {
      test("the submit end adds no space: the submit key ignores the list", () => {
        expect(withMentionEnd(request(row.list.typed), match).text).toBe(row.list.typed);
      });
      return;
    }

    test("END: the Send Protocol types exactly one space after it for a send and a command, and none for a sign-in code", () => {
      const text = row.pairs[0]?.text ?? "";
      expect(withMentionEnd(request(text), match).text).toBe(`${text} `);
      expect(withMentionEnd(request(text, { mode: "command" }), match).text).toBe(`${text} `);
      expect(withMentionEnd(request(text, { secret: true }), match).text).toBe(text);
      expect(withMentionEnd(request(`${text} please`), match).text).toBe(`${text} please`);
    });
  });
}
