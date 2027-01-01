// A deliberately small Markdown parser for transcript prose.
//
// WHY HAND-ROLLED. Agent output is Markdown, and reading it raw on a phone (`## Heading`, `**bold**`)
// is worse than reading it formatted. But the repo's hard rule is that pane/agent text renders as
// React TEXT NODES, never `innerHTML` — that's the XSS boundary (CLAUDE.md §"Security posture",
// ARCHITECTURE.md §6). So this produces an AST, and the renderer turns it into React elements. No
// HTML string is ever constructed here. Math bodies go separately to the math component, which
// typesets them with KaTeX and also produces React elements rather than injecting markup.
//
// SCOPE. The subset agents actually emit: headings, fenced code, lists, blockquotes, rules,
// paragraphs, GFM tables, math; inline bold/italic/code/links. Not HTML passthrough. An image is never
// loaded here: it reads as its alt text (a badge is a link whose label is the alt text), unless the
// caller asks for image spans, and then the SCREEN decides what to load (the Files preview, ADR 0090).
//
// ONE NESTING, BOUNDED. A blockquote's body is parsed as blocks, so a list, a table or a second
// quote inside it keeps its shape: agents quote a PR body or a plan with its bullets, and read flat
// it was one run-on paragraph. That is the only nesting. A list item stays flat, so a table or a
// sub-list inside an item is read as the item's text: opening items too means indentation-aware
// item bodies, a different program from this one. Quotes nest at most `MAX_QUOTE_DEPTH` deep, and
// a deeper body reads as text.
//
// TWO DELIBERATE OMISSIONS, both because this content is code-heavy:
//  - `_underscore_` emphasis is NOT supported. It would mangle `snake_case_identifiers`, which
//    appear constantly in agent output, and Claude writes emphasis with asterisks anyway.
//  - `*emphasis*` requires non-space just inside both delimiters, so a shell glob like
//    "rename *.ts to *.tsx" isn't silently swallowed into an italic run.

import { readDisplayMath, readInlineMath, type MdMath } from "./markdown-math";

/**
 * An inline run within a paragraph/heading/list item.
 *
 * Emphasis and links carry CHILD SPANS, not a flat string, because agents nest them constantly —
 * ``**`c6fe96`**`` (bold wrapping code) is routine in agent prose, and a flat model rendered those
 * backticks literally. Code and math are leaves: their contents are never parsed as Markdown.
 */
export type MdSpan =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | MdMath
  | { kind: "bold"; spans: MdSpan[] }
  | { kind: "italic"; spans: MdSpan[] }
  /**
   * `href` is already scheme-checked; anything unsafe never becomes a link (see `classifyHref`).
   * `rel` marks a link that is NOT a web address: a relative path (`./other.md`, `docs/x.md`), a
   * root-absolute one (`/x`) or a fragment (`#top`). The parser cannot say where those lead, only
   * the screen that shows the text can, so the renderer asks a resolver and, with none, shows the
   * label as plain text.
   */
  | { kind: "link"; href: string; spans: MdSpan[]; rel?: true }
  /**
   * `![alt](src)`, kept as an image only when the caller asked for images (`parseMarkdown`'s
   * `images`), which the Files preview does and the transcript does not. `src` is the address AS
   * WRITTEN and nothing has vetted it: the screen decides whether it names a file it may load, and
   * draws `alt` otherwise (ADR 0090).
   */
  | { kind: "image"; alt: string; src: string }
  /**
   * A closed stretchtext stretch: `spans` is its short form, `key` names it for opening, `hue` is its
   * colour (0 to 3). Produced only by `liftStretches` in lib/stretch.ts, never by this parser.
   */
  | { kind: "stretch"; key: string; hue: number; spans: MdSpan[] }
  /** The closer after an open stretch's long form, in its stretch's hue. Produced only by `liftStretches` in lib/stretch.ts, never by this parser. */
  | { kind: "stretch-close"; key: string; hue: number }
  /**
   * Words an open stretch's long form added, in its stretch's hue, `faded` unless that stretch was
   * opened last. Produced only by `liftStretches` in lib/stretch.ts, never by this parser.
   */
  | { kind: "tint"; hue: number; faded: boolean; spans: MdSpan[] };

export type MdBlock =
  | { kind: "heading"; level: number; spans: MdSpan[] }
  | { kind: "paragraph"; spans: MdSpan[] }
  /** Fenced code. `text` is verbatim — never inline-parsed. */
  | { kind: "code"; lang: string; text: string }
  | MdMath
  /**
   * `start` is the first item's number, on an ordered list only. List items don't nest, so an
   * indented bullet under `1.` ends the list and `2.` opens a new one; without its own number that
   * one rendered as `1.` again, and every option in a "pick one" list read as option 1.
   */
  | { kind: "list"; ordered: boolean; start?: number; items: MdSpan[][] }
  /** A blockquote's body, parsed as blocks to a bounded depth (`MAX_QUOTE_DEPTH`). */
  | { kind: "quote"; blocks: MdBlock[] }
  /**
   * GFM table. `align` is one entry per column (null = unaligned), and every row is padded or
   * truncated to that width so the renderer never has to reason about ragged input.
   */
  | { kind: "table"; source: string; align: MdAlign[]; header: MdSpan[][]; rows: MdSpan[][][] }
  | { kind: "rule" };

export type MdAlign = "left" | "center" | "right" | null;

// Only these schemes may become a real link. Everything else (javascript:, data:, file:, vbscript:,
// or a made-up one) renders as its label, never as an anchor and never as its raw source: a link is
// the one place this view could otherwise hand a URL straight to the browser.
const SAFE_SCHEME = /^(https?:|mailto:)/i;
// Any scheme at all: letters first, then letters, digits, `+`, `-`, `.`, then the colon.
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// A C0 control or DEL anywhere in a target. Browsers strip some of these before they read a scheme
// (`java\x01script:`), so a target holding one is refused outright rather than reasoned about.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR = /[\x00-\x1f\x7f]/;

/**
 * What a link target is: `external` for http(s) and mailto, `rel` for a scheme-less target (a
 * relative path, a root-absolute one or a fragment, kept as written), and null for everything else,
 * which must not become a link at all. A protocol-relative `//host` is null: it inherits the page
 * scheme and is a real navigation to a stranger's host, so it is as unsafe as a scheme.
 */
export function classifyHref(raw: string): { href: string; rel: boolean } | null {
  const href = raw.trim();
  if (href === "" || CONTROL_CHAR.test(href)) return null;
  if (SAFE_SCHEME.test(href)) return { href, rel: false };
  if (ANY_SCHEME.test(href)) return null;
  if (href.startsWith("//") || href.startsWith("/\\") || href.startsWith("\\")) return null;
  return { href, rel: true };
}

/** The href of an EXTERNAL link (http, https, mailto), or null for anything else. */
function externalHref(raw: string): string | null {
  const target = classifyHref(raw);
  return target !== null && !target.rel ? target.href : null;
}

// A URL AN AGENT WROTE AS ITSELF, with no brackets around it. Agents do this constantly — a server
// they started, a PR they opened — and until 2026-09-30 every one of them rendered as dead text a
// reader had to select by hand on a phone. It is the LAST alternative on purpose: `[text](url)`
// starts at its `[`, a code span at its backtick, and both sit left of the `h`, so the leftmost-match
// rule hands those to their own branch and a URL inside them never reaches this one.
//
// The lookbehind keeps it to a URL that STARTS somewhere: no `xhttp://`, and no second match inside
// a URL this alternative already took. The tail class is what stops "see http://x." from swallowing
// the full stop, and "(http://x)" from swallowing the bracket — a URL may not END on sentence
// punctuation, though it may contain it. Neither class takes a stretch marker (U+E000 to U+E006, see
// lib/stretch.ts), so a URL that ends a stretch's short form or a tinted run stops before the marker that ends it.
const BARE_URL = "(?<![\\w@/.-])((?:https?://|mailto:)[^\\s<>`\"'\\uE000-\\uE006]*[^\\s<>`\"'.,:;!?)\\]}\\uE000-\\uE006])";

/** One bare web address found inside a longer string: `[start, end)` and the href. */
export interface BareUrl {
  start: number;
  end: number;
  href: string;
}

/**
 * Every bare `http://`, `https://` or `mailto:` address in `text`, by the SAME rule the prose
 * autolinker uses ({@link BARE_URL}) and through the same scheme gate, so a code span and a sentence
 * agree on what an address is. A host with no dot (`http://lodge:8788`) counts. Claude Code prints
 * most addresses inside backticks, which the inline parser reads as a code span, so the renderer asks
 * this for the code span's own text.
 */
export function findBareUrls(text: string): BareUrl[] {
  const found: BareUrl[] = [];
  const re = new RegExp(BARE_URL, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const href = externalHref(m[1]!);
    if (href !== null) found.push({ start: m.index, end: m.index + m[1]!.length, href });
  }
  return found;
}

// The pieces of a link, each bounded, each with a branch that cannot match what the other can:
//  - LABEL holds anything but a bracket, or ONE image (`![alt](src)`), which is how a badge is
//    written: `[![build](badge.svg)](https://ci)`. An image always opens with `![`, and a plain
//    character can never be `[`, so the two branches never match the same text.
//  - URL_BODY holds anything but a paren or a space, or one level of balanced parens, which is how
//    a wiki address is written: `https://en.wikipedia.org/wiki/Foo_(bar)`.
//  - TITLE is the optional `"title"` or `'title'` after the address. It is dropped.
// Excluding `[` from a label also makes a run of `[` fail in one step each instead of 500.
const LABEL = String.raw`(?:[^\[\]\n]|!\[[^\[\]\n]{0,500}\]\([^)\s]{0,500}\)){0,500}`;
const URL_BODY = String.raw`(?:[^()\s]|\([^()\s]{0,200}\)){1,500}`;
const TITLE = String.raw`(?:\s{1,20}(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'))?`;
const DEST = String.raw`\(\s{0,20}(${URL_BODY})${TITLE}\s{0,20}\)`;

// Ordered so the greedier delimiters win: ``code`` before **bold** before *italic*.
// Emphasis bodies forbid a leading/trailing space (see the glob note above) and can't span a newline.
const INLINE_PARTS = [
    "(`+)([^`]+?)\\1", // 1,2   inline code
    "\\*\\*(\\S(?:[^\\n]{0,500}?\\S)?)\\*\\*", // 3     bold
    "\\*(\\S(?:[^\\n*]*?\\S)?)\\*", // 4     italic
    String.raw`!\[([^\[\]\n]{0,500})\]\(\s{0,20}(?:${URL_BODY})${TITLE}\s{0,20}\)`, // 5     an image, read as its alt text
    String.raw`\[(${LABEL})\]${DEST}`, // 6,7   [label](url "title")
    String.raw`\[(${LABEL})\]\[([^\[\]\n]{0,200})\]`, // 8,9   [label][ref] and [label][]
    String.raw`\[([^\[\]\n]{1,200})\]`, // 10    [ref], when a definition names it
    "<((?:https?://|mailto:)[^\\s<>]{1,500})>", // 11    <https://x>
    BARE_URL, // 12    a bare URL
];
const INLINE_RE = new RegExp(INLINE_PARTS.join("|"), "g");
// With math on (`parseMarkdown`'s `math`), one more alternative, last so no group above renumbers.
// It consumes a backslash run with its marker so escaped dollars and delimiters have one owner.
const INLINE_MATH_RE = new RegExp(
  [...INLINE_PARTS, String.raw`(?<math>(?<!\\)\\+(?:\(|\$)|\$+)`].join("|"),
  "g",
);

// Emphasis nests, so parsing recurses into each body. Every level strips at least one delimiter pair,
// so it always terminates — this bound is belt-and-braces against pathological input, past which the
// remaining text is simply left as text.
const MAX_INLINE_DEPTH = 6;

/** Link reference definitions of one document: normalised label to the address it names. */
export type RefDefs = ReadonlyMap<string, string>;

/**
 * How many more `![alt](src)` of one document may become image spans. Shared by every inline parse
 * of the document and spent in reading order, so a file of a thousand pictures asks for the first
 * few and reads the rest as their alt text.
 */
export interface ImageBudget {
  left: number;
}

/** The most images one document asks the screen to draw, when it asks for any (ADR 0090). */
export const MAX_DOCUMENT_IMAGES = 20;

/** What every inline parse of one document shares: its definitions, and its image budget if any. */
interface DocContext {
  defs: RefDefs;
  images?: ImageBudget;
  /** Read `$…$`, `\(…\)`, `$$…$$` and `\[…\]` as math. Off, the parse is the one before math existed. */
  math?: boolean;
  /** Skip an HTML comment that stands as a block ({@link commentEnd}). Off, it reads as text, as it always did. */
  hideComments?: boolean;
}

// The parts of an image, re-read off the whole match: the alternation's own group holds only the alt.
const IMAGE_PARTS = new RegExp(String.raw`^!\[([^\[\]\n]{0,500})\]\(\s{0,20}(${URL_BODY})${TITLE}\s{0,20}\)$`);

/** `[Foo  Bar]` and `[foo bar]` name the same definition. */
const refKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/** How much of a math marker the formula's opener is: `\(`, a lone `$`, or `$$` (inline display math). */
function openerLength(marker: string): number {
  if (marker.endsWith("(")) return 2;
  return marker === "$$" ? 2 : 1;
}

/**
 * Recognize complete equations before matching surrounding emphasis. Only their asterisks are
 * hidden in this comparison string, at the same offsets; every emitted value comes from `text`.
 * The same inline grammar skips code, image alt text and link destinations, and descends into
 * labels that Markdown will parse. An incomplete equation changes nothing.
 */
function protectMathInEmphasis(text: string, depth: number, inLink: boolean, defs?: RefDefs): string {
  if (depth >= MAX_INLINE_DEPTH || !text.includes("*")) return text;
  const re = new RegExp(INLINE_MATH_RE.source, "g");
  let last = 0;
  let masked = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[3] !== undefined || m[4] !== undefined) {
      // Walk inside the opener: its apparent closer may be a TeX asterisk.
      re.lastIndex = m.index + (m[3] !== undefined ? 2 : 1);
      continue;
    }
    let start = m.index;
    let end = re.lastIndex;
    let replacement: string | undefined;
    const marker = m.groups?.math;
    if (marker !== undefined) {
      start = end - openerLength(marker);
      const math = readInlineMath(text, start);
      if (math === null) continue;
      end = re.lastIndex = math.end;
      replacement = math.math.source.replace(/\*/g, "\uFFFC");
    } else if (m[6] !== undefined || m[8] !== undefined || m[10] !== undefined) {
      const label = m[6] ?? m[8] ?? m[10]!;
      const reference = refKey(m[9] === undefined || m[9].trim() === "" ? label : m[9]);
      if (m[6] !== undefined || (!inLink && defs?.has(reference))) {
        start++;
        end = start + label.length;
        replacement = protectMathInEmphasis(label, depth + 1, true, defs);
      } else if (!defs?.has(reference)) {
        re.lastIndex = m.index + 1;
      }
    }
    if (replacement !== undefined && replacement !== text.slice(start, end)) {
      masked += text.slice(last, start) + replacement;
      last = end;
    }
  }
  return masked + text.slice(last);
}

/**
 * Parse one line/paragraph of inline Markdown. Pure, and recursive through emphasis/link bodies.
 *
 * `inLink` is off everywhere but inside a link's own body, where it turns the bare-URL branch back
 * into plain text. `[the docs](https://a)` recurses into its label, and a label that is itself a URL
 * (or holds one) would otherwise nest an anchor inside an anchor, which is not a thing the DOM has.
 *
 * `defs` are the document's `[ref]: url` definitions, from `parseMarkdown`'s first pass. Without
 * them `[a][ref]` and `[ref]` stay text, which is also what they are when no definition names them.
 */
export function parseInline(
  text: string,
  depth = 0,
  inLink = false,
  defs?: RefDefs,
  images?: ImageBudget,
  math = false,
): MdSpan[] {
  const spans: MdSpan[] = [];
  const push = (span: MdSpan) => {
    if (span.kind === "text" && span.text === "") return;
    // Two runs of text side by side are one run: a bracket that turned out to be prose is pushed on
    // its own, and the reader (and a test) should not see where the parser changed its mind.
    const prev = spans[spans.length - 1];
    if (span.kind === "text" && prev?.kind === "text") spans[spans.length - 1] = { kind: "text", text: prev.text + span.text };
    else spans.push(span);
  };
  if (depth >= MAX_INLINE_DEPTH) {
    push({ kind: "text", text });
    return spans;
  }

  /**
   * One link to `rawHref` with `label` read as Markdown. A target that may not become a link leaves
   * its LABEL (never the `[a](javascript:...)` source, which would show the address it refused);
   * a label with nothing in it falls back to the address.
   */
  const pushLink = (label: string, rawHref: string) => {
    const target = classifyHref(rawHref);
    const body = parseInline(label, depth + 1, true, defs, undefined, math);
    if (target === null) {
      for (const span of body) push(span);
      return;
    }
    const labelSpans = body.length > 0 ? body : [{ kind: "text" as const, text: target.href }];
    push(
      target.rel
        ? { kind: "link", href: target.href, spans: labelSpans, rel: true }
        : { kind: "link", href: target.href, spans: labelSpans },
    );
  };

  // A fresh regex per call: INLINE_RE is stateful (`g`), and recursion would otherwise clobber the
  // parent's lastIndex mid-scan.
  const re = new RegExp((math ? INLINE_MATH_RE : INLINE_RE).source, "g");
  const masked = math ? protectMathInEmphasis(text, depth, inLink, defs) : text;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(masked)) !== null) {
    push({ kind: "text", text: text.slice(last, m.index) });
    last = m.index + m[0].length;
    const marker = m.groups?.math;
    if (marker !== undefined) {
      if (marker.startsWith("\\") && marker.endsWith("$") && (marker.length - 1) % 2 === 1) {
        push({ kind: "text", text: marker.slice(0, -2) + "$" });
        continue;
      }
      const offset = marker.length - openerLength(marker);
      const formula = readInlineMath(text, m.index + offset);
      if (formula === null) push({ kind: "text", text: marker });
      else {
        push({ kind: "text", text: marker.slice(0, offset) });
        push(formula.math);
        last = re.lastIndex = formula.end;
      }
    } else if (m[2] !== undefined) push({ kind: "code", text: m[2] }); // leaf: content is verbatim
    else if (m[3] !== undefined || m[4] !== undefined) {
      const bold = m[3] !== undefined;
      const size = bold ? 2 : 1;
      push({
        kind: bold ? "bold" : "italic",
        spans: parseInline(text.slice(m.index + size, last - size), depth + 1, inLink, defs, images, math),
      });
    }
    else if (m[5] !== undefined) {
      // An image is its alt text, unless the caller asked for images and the budget lasts. Inside a
      // link's label it stays text, so a badge is still one link and never a picture inside one.
      const src = images !== undefined && images.left > 0 && !inLink ? IMAGE_PARTS.exec(m[0])?.[2] : undefined;
      if (src !== undefined && images !== undefined) {
        images.left--;
        push({ kind: "image", alt: m[5], src });
      } else push({ kind: "text", text: m[5] });
    }
    else if (m[6] !== undefined && m[7] !== undefined) pushLink(text.slice(m.index + 1, m.index + 1 + m[6].length), m[7]);
    else if (m[8] !== undefined || m[10] !== undefined) {
      // `[label][ref]`, `[label][]` and `[ref]`: the address is a definition's, found by its key.
      const label = text.slice(m.index + 1, m.index + 1 + (m[8] ?? m[10]!).length);
      const key = refKey(m[9] === undefined || m[9].trim() === "" ? label : m[9]);
      const rawHref = defs?.get(key);
      if (rawHref !== undefined && !inLink) pushLink(label, rawHref);
      else if (rawHref !== undefined) push({ kind: "text", text: label });
      else {
        // No such definition: it is a bracket in prose. Take the `[` as text and rescan after it, so
        // `[**a**]` keeps its bold and a link further along the line still links.
        push({ kind: "text", text: "[" });
        last = re.lastIndex = m.index + 1;
      }
    } else if (m[11] !== undefined) {
      // `<https://x>` reads as the address itself, without the angle brackets.
      const href = inLink ? null : externalHref(m[11]);
      if (href) push({ kind: "link", href, spans: [{ kind: "text", text: m[11] }] });
      else push({ kind: "text", text: m[11] });
    } else if (m[12] !== undefined) {
      // Its own text is its label, so the reader sees the address they would tap. Through the same
      // gate as every other link, even though the pattern already limited the scheme: one gate.
      const href = inLink ? null : externalHref(m[12]);
      if (href) push({ kind: "link", href, spans: [{ kind: "text", text: m[12] }] });
      else push({ kind: "text", text: m[12] });
    }
  }
  push({ kind: "text", text: text.slice(last) });
  return spans;
}

// A SOURCE LINE this long is a minified file or a data dump, not prose, and every inline branch is
// superlinear in the worst case. It renders as plain text. The Files view reaches this parser with a
// whole 1 MiB file, so the bound is the guard, not a nicety. The joined-paragraph bound catches the
// other door: a million short lines of `[` that a paragraph glues into one run.
const MAX_LINE_CHARS = 2000;
const MAX_JOINED_CHARS = 50_000;

/** Inline-parse `text`, unless any of the source `lines` it came from is too long to try. */
function parseBounded(text: string, lines: readonly string[], doc: DocContext): MdSpan[] {
  if (text.length > MAX_JOINED_CHARS || lines.some((l) => l.length > MAX_LINE_CHARS)) {
    return text === "" ? [] : [{ kind: "text", text }];
  }
  return parseInline(text, 0, false, doc.defs, doc.images, doc.math === true);
}

// A LINK REFERENCE DEFINITION: `[ref]: https://x "Title"` on a line of its own, up to three spaces in.
// It names an address for `[text][ref]` and `[ref]`, and is not itself drawn. `[^1]:` is a footnote,
// not a definition, and stays a paragraph. Every part is bounded.
const REF_DEF = /^ {0,3}\[([^[\]\n^][^[\]\n]{0,199})\]:[ \t]{1,20}(<[^<>\s]{1,500}>|\S{1,500})(?:[ \t]{1,20}(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'|\([^()\n]{0,300}\)))?[ \t]{0,20}$/;
// More definitions than any README holds is a hostile file; the rest are left as paragraphs.
const MAX_REF_DEFS = 1000;

/** The definition on `line`, as `[key, address]`, or null. */
function readRefDef(line: string): [string, string] | null {
  if (line.length > MAX_LINE_CHARS) return null;
  const m = REF_DEF.exec(line);
  if (!m) return null;
  const target = m[2]!;
  return [refKey(m[1]!), target.startsWith("<") ? target.slice(1, -1) : target];
}

/** First pass: definitions outside code and math. The first definition of a label wins. */
function collectRefDefs(lines: readonly string[], math: boolean): RefDefs {
  const defs = new Map<string, string>();
  let open: RegExpExecArray | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (open !== null) {
      if (closesFence(open, line)) open = null;
      continue;
    }
    open = FENCE.exec(line);
    if (open !== null || defs.size >= MAX_REF_DEFS) continue;
    const display = math ? readDisplayMath(lines, i) : null;
    if (display !== null) {
      i = display.end - 1;
      continue;
    }
    const def = readRefDef(line);
    if (def !== null && !defs.has(def[0])) defs.set(def[0], def[1]);
  }
  return defs;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*(\S*)/;
/**
 * Whether `line` closes the block the line `open` opened ({@link FENCE}'s match): its own marks are of the
 * same character, at least as many, with nothing after them, and it is not indented four columns deeper.
 * Any other fence is a line of the block, so a block that shows a block stays whole. CommonMark's rule, but
 * with the indent counted from the opening fence: a block in a nested list stands as deep as its item.
 */
const closesFence = (open: RegExpExecArray, line: string): boolean => {
  const marks = line.trim();
  return marks.length >= open[1]!.length && marks === open[1]![0]!.repeat(marks.length) && indentOf(line) < indentOf(open[0]) + 4;
};
/** The column a line's text starts in; a tab goes to the next multiple of four. */
const indentOf = (line: string): number => {
  let column = 0;
  for (const ch of line.slice(0, line.length - line.trimStart().length)) column += ch === "\t" ? 4 - (column % 4) : 1;
  return column;
};
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL_ITEM = /^\s*[-*+]\s+(.*)$/;
const OL_ITEM = /^\s*\d+[.)]\s+(.*)$/;
const OL_NUMBER = /^\s*(\d+)[.)]/;
const QUOTE = /^\s*>\s?(.*)$/;

// A table is recognised by its DELIMITER row, never by the header alone: a line of prose containing
// a pipe is common, `| --- | :-: |` under it is not. Both spellings agents emit are accepted —
// with outer pipes and without — but the row must carry at least one pipe, so a bare `---` stays a
// horizontal rule, and every cell must be dashes (optionally colon-flanked), so `|---|:` is not one.
const TABLE_DELIM = /^\s*\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?\s*\|?\s*$/;

/** Split one table row into raw cell strings. `\|` is an escaped pipe, not a column break. */
function splitRow(line: string, math = false): string[] {
  const cells: string[] = [];
  let cur = "";
  let codeEnd = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (math && ch === "`" && line[i - 1] !== "`" && i >= codeEnd) {
      const code = /^(`+)([^`]+?)\1/.exec(line.slice(i));
      if (code !== null) codeEnd = i + code[0].length;
    }
    // Pipes and backslashes inside an equation are TeX, including \| (a norm delimiter).
    const formula = math && i >= codeEnd && (ch === "$" || ch === "\\") ? readInlineMath(line, i) : null;
    if (formula !== null) {
      cur += formula.math.source;
      i = formula.end - 1;
      continue;
    }
    if (ch === "\\" && line[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cur);
      cur = "";
    } else cur += ch;
  }
  cells.push(cur);
  // Outer pipes produce empty edge cells; they are punctuation, not columns.
  if (cells.length > 1 && cells[0]!.trim() === "") cells.shift();
  if (cells.length > 1 && cells[cells.length - 1]!.trim() === "") cells.pop();
  return cells.map((c) => c.trim());
}

function parseAlign(line: string): MdAlign[] {
  return splitRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

/**
 * Pad/truncate a BODY row to the header's width, so the renderer can assume a rectangle. Ragged body
 * rows are legal GFM and agents emit them; a ragged delimiter row is not — see `startsTable`.
 */
function fitRow(line: string, width: number, doc: DocContext): MdSpan[][] {
  const cells = splitRow(line, doc.math === true)
    .slice(0, width)
    .map((cell) => parseBounded(cell, [line], doc));
  while (cells.length < width) cells.push([]);
  return cells;
}

/**
 * True when `line` opens a table — i.e. the line under it is a delimiter row of the SAME width.
 *
 * The width check is what GFM requires, and it is load-bearing here rather than pedantic: without
 * it, any prose line containing a pipe that happens to sit above a dashed line becomes a table split
 * at that pipe. Matching the spec keeps the false positives out.
 *
 * Two side doors remain, both rare enough to leave: a header that also parses as a list item
 * (`1. Name | Value`) is claimed by the list branch, which runs first, and the body loop below takes
 * any pipe-bearing line — so two tables with no blank line between them merge into one.
 */
const startsTable = (line: string, next: string | undefined, math: boolean) =>
  line.includes("|") &&
  next !== undefined &&
  // A line this long is a data dump, not a table, and the delimiter test is superlinear on spaces.
  line.length <= MAX_LINE_CHARS &&
  next.length <= MAX_LINE_CHARS &&
  TABLE_DELIM.test(next) &&
  splitRow(next).length === splitRow(line, math).length;

/**
 * Parse Markdown into blocks. Pure — no React, no DOM — so the whole grammar is unit-testable and
 * the renderer stays a dumb mapping from AST to elements.
 *
 * `images` asks for `![alt](src)` as image spans, the first {@link MAX_DOCUMENT_IMAGES} of the
 * document in reading order; without it every image is its alt text, as the transcript wants.
 *
 * `math` reads LaTeX delimiters as math spans and blocks (`markdown-math.ts`). It is the device's
 * choice (Settings → Look and feel), off by default, and off the parse is exactly the one before math
 * existed: a `$` is a dollar, `\$` is two characters, and a pipe in a code span still splits a cell.
 *
 * `hideComments` skips an HTML comment that stands as a block, as a rendered page does everywhere
 * else: a file's preview asks for it, because a comment there is a note to whoever edits the file
 * (`<!-- This page is generated by ... -->`), not text for its reader. The transcript does not ask:
 * what an agent wrote is shown as it wrote it.
 */
export function parseMarkdown(source: string, opts: { images?: boolean; math?: boolean; hideComments?: boolean } = {}): MdBlock[] {
  const lines = source.split("\n");
  const math = opts.math === true;
  const defs = collectRefDefs(lines, math);
  const doc: DocContext = { defs, math };
  if (opts.hideComments === true) doc.hideComments = true;
  if (opts.images === true) doc.images = { left: MAX_DOCUMENT_IMAGES };
  return parseBlocks(lines, doc, 0);
}

// How far a comment's close is looked for. A real comment is a few lines; an opener with no close in
// this many lines is text, so a file of ten thousand unclosed `<!--` lines costs a bounded scan each.
const MAX_COMMENT_LINES = 400;

/**
 * The index of the line that closes the HTML comment opening on `lines[start]`, or null when that
 * line opens none or none closes within {@link MAX_COMMENT_LINES}. The close may stand on the opening
 * line; whatever follows `-->` on its line goes with the comment, as in CommonMark's HTML block. A
 * comment that never closes is not one: it stays text, so a stray `<!--` cannot swallow a page.
 */
function commentEnd(lines: readonly string[], start: number): number | null {
  const first = lines[start]!;
  const opener = first.indexOf("<!--");
  if (opener < 0 || first.slice(0, opener).trim() !== "") return null;
  if (first.includes("-->", opener + 4)) return start;
  const last = Math.min(lines.length, start + MAX_COMMENT_LINES);
  for (let at = start + 1; at < last; at++) {
    if (lines[at]!.includes("-->")) return at;
  }
  return null;
}

// How many quotes may nest, the outermost counted as one. The body of the innermost one allowed
// is read as one run of text. Real prose quotes a quote once, rarely twice; `> > > …` a hundred deep is a
// hostile file, and the Files view hands this parser whole files.
const MAX_QUOTE_DEPTH = 4;

/** The block loop over `lines`. `depth` is how many quotes these lines sit inside. */
function parseBlocks(lines: readonly string[], doc: DocContext, depth: number): MdBlock[] {
  const math = doc.math === true;
  const displayAt = (at: number) => (math ? readDisplayMath(lines, at) : null);
  const commentAt = (at: number) => (doc.hideComments === true ? commentEnd(lines, at) : null);
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code first: its body is literal, so nothing inside is parsed as Markdown.
    const fence = FENCE.exec(line);
    if (fence) {
      const lang = fence[2] ?? "";
      const body: string[] = [];
      i++;
      while (i < lines.length && !closesFence(fence, lines[i]!)) body.push(lines[i++]!);
      i++; // consume the closing fence (or run off the end on an unterminated block)
      blocks.push({ kind: "code", lang, text: body.join("\n") });
      continue;
    }

    const display = displayAt(i);
    if (display !== null) {
      blocks.push(display.math);
      i = display.end;
      continue;
    }

    // A comment draws nothing. After the fence, so a comment shown in a code block stays there.
    const comment = commentAt(i);
    if (comment !== null) {
      i = comment + 1;
      continue;
    }

    // A definition names an address for the links that use it and draws nothing itself.
    if (readRefDef(line) !== null) {
      i++;
      continue;
    }

    // A rule must be checked before list items, or "---" reads as a bullet.
    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i++;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1]!.length,
        spans: parseBounded(heading[2] ?? "", [line], doc),
      });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const q = QUOTE.exec(lines[i]!);
        if (!q) break;
        body.push(q[1] ?? "");
        i++;
      }
      // The body is parsed as blocks of its own, so a quoted PR body keeps its bullets and its
      // paragraph breaks. Past the depth bound it is one run of text.
      const inner: MdBlock[] =
        depth + 1 < MAX_QUOTE_DEPTH
          ? parseBlocks(body, doc, depth + 1)
          : [{ kind: "paragraph", spans: parseBounded(body.join(" ").trim(), body, doc) }];
      blocks.push({ kind: "quote", blocks: inner });
      continue;
    }

    const isItem = (l: string) => UL_ITEM.exec(l) ?? OL_ITEM.exec(l);
    const firstItem = isItem(line);
    if (firstItem) {
      const ordered = OL_ITEM.test(line);
      const items: MdSpan[][] = [];
      while (i < lines.length) {
        const item = isItem(lines[i]!);
        // A run stays one list only while its marker kind holds — a switch starts a new block.
        if (!item || OL_ITEM.test(lines[i]!) !== ordered) break;
        items.push(parseBounded(item[1] ?? "", [lines[i]!], doc));
        i++;
      }
      blocks.push(
        ordered ? { kind: "list", ordered, start: Number(OL_NUMBER.exec(line)![1]), items } : { kind: "list", ordered, items },
      );
      continue;
    }

    // Tables come last of the recognised blocks: every other construct wins a line that could be
    // read as either, and a table is the only one that needs to look ahead.
    if (startsTable(line, lines[i + 1], math)) {
      const start = i;
      const header = splitRow(line, math).map((cell) => parseBounded(cell, [line], doc));
      // Widths already match — `startsTable` refused the row otherwise — so the columns line up
      // without padding either side.
      const align = parseAlign(lines[i + 1]!);
      i += 2;
      const rows: MdSpan[][][] = [];
      // The body runs until a blank line or anything that isn't a pipe row — a table that bumps
      // into a heading or a fence ends there rather than swallowing it.
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|") && displayAt(i) === null) {
        rows.push(fitRow(lines[i]!, header.length, doc));
        i++;
      }
      blocks.push({ kind: "table", source: lines.slice(start, i).join("\n"), align, header, rows });
      continue;
    }

    // Paragraph: consecutive lines until a blank or a line that starts some other block. Joined with
    // a space, since a hard-wrapped paragraph should reflow to the phone's width, not keep its
    // source line breaks.
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i]!;
      if (
        l.trim() === "" ||
        HEADING.test(l) ||
        FENCE.test(l) ||
        RULE.test(l) ||
        QUOTE.test(l) ||
        isItem(l) ||
        readRefDef(l) !== null ||
        displayAt(i) !== null ||
        commentAt(i) !== null ||
        startsTable(l, lines[i + 1], math)
      )
        break;
      para.push(l.trim());
      i++;
    }
    blocks.push({ kind: "paragraph", spans: parseBounded(para.join(" "), para, doc) });
  }

  return blocks;
}

/** What a run of spans reads as, flattened: the text a heading slug or a length check is made of. */
export function spansText(spans: readonly MdSpan[]): string {
  return spans
    .map((s) => spanText(s))
    .join("");
}

function spanText(span: MdSpan): string {
  switch (span.kind) {
    case "text":
    case "code":
    case "math":
      return span.text;
    case "image":
      return span.alt;
    case "stretch-close":
      return "";
    default:
      return spansText(span.spans);
  }
}

/**
 * The anchor name GitHub gives a heading: lowercase, spaces to `-`, and every character that is not
 * a letter, a digit, `_` or `-` dropped. Bounded: a heading is one source line, already capped.
 */
export function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
}

/**
 * One anchor per block, in document order: the slug for a heading, null for any other block. A slug
 * that was already taken gets `-1`, then `-2`, as GitHub does, and a heading that slugs to nothing
 * gets no anchor.
 */
export function headingAnchors(blocks: readonly MdBlock[]): (string | null)[] {
  const taken = new Map<string, number>();
  return blocks.map((block) => {
    if (block.kind !== "heading") return null;
    const slug = headingSlug(spansText(block.spans));
    if (slug === "") return null;
    const seen = taken.get(slug) ?? 0;
    taken.set(slug, seen + 1);
    return seen === 0 ? slug : `${slug}-${seen}`;
  });
}
