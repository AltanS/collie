#!/usr/bin/env bun
// The screen and outline hash lookup. A "Cannot read a dialog" row of the daily ping may carry `screen`
// (1.27.4), 8 hex characters the phone hashed from the dialog's key-hint row
// (web/src/lib/report/screen.ts), and `outline` (ping v4), 8 hex characters it hashed from a skeleton of
// the rows the card was drawn from (web/src/lib/report/outline.ts). This script hashes every pane fixture
// the same two ways and prints one line per fixture, `screen<TAB>outline<TAB>fixture`, sorted, so a hash
// read off Matomo or the stats endpoint can be looked up. A fixture whose key-hint row fails the gate
// prints `-` for its screen. With `--outline` the columns are `outline<TAB>screen<TAB>fixture`, sorted
// by outline, so fixtures that share an outline sit next to each other. `--skeleton` adds the skeleton itself
// after the name (class words and listed interface words only, never a row's text).
//
//   bun scripts/trouble-screens.ts                    # every fixture in web/src/fixtures/panes
//   bun scripts/trouble-screens.ts <dir-or-file>...   # other captures, for example a lab's
//   bun scripts/trouble-screens.ts | grep ^634c6530   # one screen hash
//   bun scripts/trouble-screens.ts --outline | grep ^0a4465f5   # one outline hash
//
// Every fixture, not only the ones that draw the card today: a screen a reader claims now may draw the
// card on the next agent version. Reads files only and writes nothing; not part of CI.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

import { parseAnsi } from "../web/src/lib/ansi.ts";
import { lineText, splitLines } from "../web/src/lib/blocks.ts";
import { dialogScreenHash } from "../web/src/lib/report/screen.ts";
import { dialogOutlineHash, dialogSkeleton } from "../web/src/lib/report/outline.ts";

const root = resolve(import.meta.dirname, "..");
const panes = join(root, "web/src/fixtures/panes");

/** The capture files a path names: the `.txt` files of a folder, or the file itself. */
function capturesOf(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((name) => name.endsWith(".txt"))
    .toSorted()
    .map((name) => join(path, name));
}

/** A capture's rows as plain text, as the unread-dialog card's signature holds them. */
const rowsOf = (file: string): string[] => splitLines(parseAnsi(readFileSync(file, "utf8"))).map(lineText);

const args = process.argv.slice(2);
const byOutline = args.includes("--outline");
const withSkeleton = args.includes("--skeleton");
const asked = args.filter((arg) => arg !== "--outline" && arg !== "--skeleton");
const files = (asked.length === 0 ? [panes] : asked.map((path) => resolve(path))).flatMap(capturesOf);

const lines = files.flatMap((file) => {
  const rows = rowsOf(file);
  const outline = dialogOutlineHash(rows);
  if (outline === null) return [];
  const screen = dialogScreenHash(rows) ?? "-";
  const name = file.startsWith(panes) ? basename(file) : relative(process.cwd(), file);
  const columns = byOutline ? [outline, screen, name] : [screen, outline, name];
  if (withSkeleton) columns.push(dialogSkeleton(rows).join(" | "));
  return [columns.join("\t")];
});

for (const line of lines.toSorted()) console.log(line);
