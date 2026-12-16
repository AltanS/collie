import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

import { useFileLinks, type FileLinkTarget } from "@/components/file-links";
import { CopyableBlock } from "@/components/ui/copyable-block";
import { MathText } from "@/components/math-text";
import { WalkyIdChip, WalkyIds } from "@/components/walky-id-chip";
import { useWalkyChips } from "@/components/walky-log";
import { useLocale } from "@/hooks/use-locale";
import { useChatLook } from "@/lib/chat-look";
import { mathEngineOf, useDesignPrefs } from "@/lib/design";
import { codeSpanPath, findFilePaths } from "@/lib/file-paths";
import { t } from "@/lib/i18n";
import { linkTargetBeside } from "@/lib/link-target";
import { findBareUrls, headingAnchors, parseMarkdown, spansText, type MdBlock, type MdSpan } from "@/lib/markdown";
import { closeStretch, composeStretches, liftStretches, parseStretches, stretches as allStretches } from "@/lib/stretch";
import { splitHighlight } from "@/lib/transcript-search";
import type { MdMath } from "@/lib/markdown-math";

// Renders the Markdown AST as React elements. Every string from the log reaches the DOM as a TEXT
// NODE — there is no `dangerouslySetInnerHTML` here and there must never be one. That is the repo's
// XSS boundary (CLAUDE.md §"Security posture"): the parser decides *structure*, never markup, so a
// transcript containing `<script>` renders those characters and nothing executes.
//
// Sizing/colour deliberately track the surrounding transcript styles rather than introducing a
// prose theme — this is a reading view inside a terminal-ish app, not a document viewer.

// The active find query, threaded via context rather than a prop drilled through every nested span —
// highlighting is a cross-cutting display concern, and the AST walk is already recursive.
const QueryContext = createContext("");

// A find hit, as text or as a whole formula. One class string for both, on the theme token `--find`
// (DESIGN.md §13), the same ground `ui/match-text.tsx` marks matched letters with.
const FIND_MARK = "rounded-sm bg-find text-inherit";

/** Find searches the original TeX; paint the equation as a whole without breaking its layout. */
function MathRun({ math, display = false }: { math: MdMath; display?: boolean }) {
  const query = useContext(QueryContext).trim().toLowerCase();
  return (
    <MathText
      text={math.text}
      source={math.source}
      display={display || math.display === true}
      mark={query !== "" && math.source.toLowerCase().includes(query) ? FIND_MARK : undefined}
    />
  );
}

/**
 * Where a link that is NOT a web address leads, as the screen showing the text decides it.
 *
 * The parser keeps a relative path (`./other.md`), a root-absolute one and a `#fragment` as links
 * flagged `rel`, because only the screen knows what they are relative to. `local` is a link the
 * screen can open itself: `href` is what a middle-click or a long-press copies, `onOpen` is the tap.
 * `text` is a link that leads nowhere here, and reads as its label.
 */
export type LinkTarget = { kind: "local"; href: string; onOpen: () => void } | { kind: "text" };

/** Asks the screen where one `rel` link leads. Never called for an http(s) or mailto link. */
export type LinkResolver = (href: string) => LinkTarget;

// The resolver, threaded the way the find query is. With none (the transcript) a `rel` link is its
// label as plain text: a dead anchor would be worse than none, and raw Markdown worse still.
const LinkContext = createContext<LinkResolver | null>(null);

/**
 * Whether an outside link whose label is not its address shows the address beside it. Only a Decision's
 * body asks for it (`showLinkTargets`): a Decision asks for a person's attention, and a label can hide
 * a wrong page. Chat and every other screen leave it off and draw links as they always did.
 */
const LinkTargetsContext = createContext(false);

/**
 * What the screen draws for one `![alt](src)` (ADR 0090), or null to draw the alt text, as an image
 * has always read. Only a screen that passes one gets image spans at all: the parse is asked for
 * them only then, so the transcript's images stay their alt text.
 */
export type ImageResolver = (src: string, alt: string) => ReactNode | null;

const ImageContext = createContext<ImageResolver | null>(null);

/**
 * Whether this device draws cc-stretch `{{short|long}}` stretches in agent replies as tappable
 * phrases (Settings → Display, `stretchText`). The screen provides it, reading its display prefs once:
 * `useDisplayPrefs` holds its state per call, so a read in every MarkdownText would be dozens of
 * separate copies. Without a provider it is false, and the markup reads as written.
 */
export const StretchTextContext = createContext(false);

/** How a stretch span or its closer changes which of this text's stretches are open, by key. */
interface StretchControl {
  open: (key: string) => void;
  close: (key: string) => void;
}

// Threaded the way the find query is, so a stretch deep inside emphasis or a table cell reaches it.
const StretchControlContext = createContext<StretchControl | null>(null);

/** Enter and Space press an inline `role="button"`, as they press a real button. */
function onPressKey(e: React.KeyboardEvent, press: () => void): void {
  if (e.key !== "Enter" && e.key !== " ") return;
  // Space would otherwise scroll the page.
  e.preventDefault();
  press();
}

const FOCUS_RING = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** One stretch hue's classes: a closed stretch's underline, and the ink of an open one's added words and closer. */
interface StretchHueClass {
  underline: string;
  soft: string;
  faded: string;
}

/**
 * Each stretch hue's classes, by the hue lib/stretch.ts gives it (0 to 3). Literal strings, so
 * Tailwind finds every class; the colours are the `--stretch-*` tokens in index.css.
 */
const STRETCH_HUE_CLASS = new Map<number, StretchHueClass>([
  [0, { underline: "decoration-stretch-1", soft: "text-stretch-1", faded: "text-stretch-1-faded" }],
  [1, { underline: "decoration-stretch-2", soft: "text-stretch-2", faded: "text-stretch-2-faded" }],
  [2, { underline: "decoration-stretch-3", soft: "text-stretch-3", faded: "text-stretch-3-faded" }],
  [3, { underline: "decoration-stretch-4", soft: "text-stretch-4", faded: "text-stretch-4-faded" }],
]);

/** lib/stretch.ts hands out hues 0 to 3 only; a hue outside them would be its bug, drawn in the primary ink stretches had before they had hues. */
const NO_HUE_CLASS: StretchHueClass = { underline: "decoration-primary", soft: "text-primary", faded: "text-primary" };

function hueClass(hue: number): StretchHueClass {
  return STRETCH_HUE_CLASS.get(hue) ?? NO_HUE_CLASS;
}

/**
 * A closed stretch: its short form, in its own ink, underlined in its hue, and pressed to open.
 * An inline span and not a <button>, because a button is an atomic inline box and a phrase several
 * words long has to wrap across lines like the prose around it.
 */
function StretchSpan({ span }: { span: Extract<MdSpan, { kind: "stretch" }> }) {
  const control = useContext(StretchControlContext);
  if (control === null) return <Spans spans={span.spans} />;
  const press = () => control.open(span.key);
  return (
    <span
      role="button"
      tabIndex={0}
      aria-expanded={false}
      onClick={press}
      onKeyDown={(e) => onPressKey(e, press)}
      className={`cursor-pointer underline decoration-2 underline-offset-2 ${hueClass(span.hue).underline} ${FOCUS_RING}`}
    >
      <Spans spans={span.spans} />
    </span>
  );
}

/** Words an open stretch added, in its hue: soft for the stretch opened last, faded for the others. */
function TintSpan({ span }: { span: Extract<MdSpan, { kind: "tint" }> }) {
  const colours = hueClass(span.hue);
  return (
    <span className={span.faded ? colours.faded : colours.soft}>
      <Spans spans={span.spans} />
    </span>
  );
}

/**
 * The `«` after an open stretch's long form, in its stretch's soft hue, pressed to close it and every
 * stretch opened inside it. Its hit area reaches past the glyph by a transparent `::before`, so a
 * one-character target is tappable without drawing any larger (DESIGN.md §6).
 */
function StretchClose({ span }: { span: Extract<MdSpan, { kind: "stretch-close" }> }) {
  useLocale();
  const control = useContext(StretchControlContext);
  if (control === null) return null;
  const press = () => control.close(span.key);
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={t("markdown.stretch.close")}
      onClick={press}
      onKeyDown={(e) => onPressKey(e, press)}
      className={`relative cursor-pointer ${hueClass(span.hue).soft} before:absolute before:-inset-x-2 before:-inset-y-1.5 before:content-[''] ${FOCUS_RING}`}
    >
      «
    </span>
  );
}

/** One image span: the screen's drawing of it, or its alt text when the screen draws none. */
function ImageSpan({ src, alt }: { src: string; alt: string }) {
  const resolve = useContext(ImageContext);
  const drawn = resolve?.(src, alt) ?? null;
  return drawn ?? <TextRun text={alt} />;
}

/** Literal text with find hits marked. Still text nodes — `<mark>` is structure, never parsed markup. */
function Hit({ text }: { text: string }) {
  const query = useContext(QueryContext);
  if (query.trim() === "") return <>{text}</>;
  const pieces = splitHighlight(text, query);
  if (pieces.length === 1 && !pieces[0]!.hit) return <>{text}</>;
  return (
    <>
      {pieces.map((piece, i) =>
        piece.hit ? (
          <mark key={i} className={FIND_MARK}>
            {piece.text}
          </mark>
        ) : (
          <span key={i}>{piece.text}</span>
        ),
      )}
    </>
  );
}

/**
 * How long a chip or a link may be and still refuse to break at all.
 *
 * ── WHY THIS IS A NUMBER AND NOT A CSS PROPERTY ──────────────────────────────
 * A hyphen and a slash are ORDINARY wrap opportunities. No `overflow-wrap` setting changes that,
 * and `word-break: keep-all` does not either (measured in Chromium, 2026-09-30: it suppresses
 * nothing in Latin text). So `--force` broke as `--` / `force` and `readme-herdr-client` broke
 * after either hyphen, whenever one happened to land near the right edge. The only property that
 * forbids those breaks is `white-space: nowrap`, and that one forbids the break we DO want: a 78
 * character path under it ran 312px past the column, off the side of a phone.
 *
 * So the renderer decides, because it is the one thing here that can see the text. Short enough to
 * fit a line of its own: never break it. Longer than that: break anywhere, since it has to break
 * somewhere.
 *
 * ── AND WHY 24 ───────────────────────────────────────────────────────────────
 * Measured against the built stylesheet at this face and size: the first chip to overrun a column
 * is 36 characters at 280px, 42 at 320px and 44 at 340px. 280px is about as narrow as this prose
 * ever gets (a 320px phone, less the stream's padding and a list's indent), so 24 keeps a third of
 * that narrowest measure in hand for a device whose OS font scale is turned up. It covers what
 * agents actually write in backticks: a flag, a short sha, a file name, a branch, `origin/main`.
 */
const NO_BREAK_MAX = 24;

/** How a chip or a link is allowed to break, given the text it holds. See {@link NO_BREAK_MAX}. */
export function breakClass(text: string): string {
  return text.length <= NO_BREAK_MAX ? "whitespace-nowrap" : "wrap-anywhere";
}

/** What a run of spans reads as, flattened — for length, never for rendering. */
const flatten = spansText;

/** A plain click on a local link is the screen's to handle; a modified one is the browser's. */
function isPlainClick(e: React.MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** A host this long or shorter never breaks inside; a longer one could not fit a phone line, so it may. */
const HOST_NO_BREAK_MAX = 32;

export const LINK_CLASS = "text-primary underline underline-offset-2";

// Inside a link's label nothing else may be a link: an anchor inside an anchor is invalid HTML, and
// the outer one is what the author meant.
const InLinkContext = createContext(false);

/**
 * THE CODE CHIP. The same blue the docs site draws (`collie-website/src/components/prose.tsx`): one
 * blue at 10% fill, 20% edge and full ink. See the `code` case of `Span` for why each part is what it is.
 */
const CHIP_CLASS =
  "rounded-sm border border-status-info/20 bg-status-info/10 px-1 py-px font-mono text-[0.9em] [font-variant-ligatures:none] text-status-info";

/** Chat look I (lib/chat-look.ts): the chip on the neutral ground a code block takes under E. */
const CHIP_CLASS_NEUTRAL =
  "rounded-sm border border-border bg-muted px-1 py-px font-mono text-[0.9em] [font-variant-ligatures:none] text-foreground";

function useChipClass(): string {
  return useChatLook().chip === "neutral" ? CHIP_CLASS_NEUTRAL : CHIP_CLASS;
}

/**
 * A path the agent printed, as a chip that opens it in Files (ADR 0088). The chip is the code chip,
 * and the link affordance is the one every in-app link here wears, an underline, in the chip's own
 * ink: no new colour. A plain tap moves inside the app; a modified click is the browser's.
 */
function PathChip({ target, text }: { target: FileLinkTarget; text: string }) {
  const chip = useChipClass();
  return (
    <a
      href={target.href}
      onClick={(e) => {
        if (e.defaultPrevented || !isPlainClick(e)) return;
        e.preventDefault();
        target.onOpen();
      }}
      className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <code className={`${chip} underline underline-offset-2 ${breakClass(text)}`}>
        <Hit text={text} />
      </code>
    </a>
  );
}

/**
 * Plain prose, with find hits marked and each walky talky message id the pane's log holds drawn as a chip
 * that opens the Messages sheet on it (components/walky-id-chip.tsx). Inside a link the text stays text:
 * a button in an anchor is not a thing. An id the log lacks is the text it was.
 */
function ProseHit({ text }: { text: string }) {
  const inLink = useContext(InLinkContext);
  if (inLink) return <Hit text={text} />;
  return <WalkyIds text={text} plain={Hit} />;
}

/**
 * A run of plain prose. Every path in it that resolves under the Changes root, and that the bridge
 * said exists (ADR 0088), becomes a chip; the rest, and every other path, stays text. Asking the
 * opener is what queues a path for that check. With no opener (History, a Files preview)
 * this is the plain run it always was.
 */
function TextRun({ text }: { text: string }) {
  const open = useFileLinks();
  const inLink = useContext(InLinkContext);
  const found = useMemo(() => (open === null || inLink ? [] : findFilePaths(text)), [open, inLink, text]);
  if (open === null || found.length === 0) return <ProseHit text={text} />;
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const f of found) {
    const target = open(f);
    if (target === null) continue;
    if (f.start > at) nodes.push(<ProseHit key={`t${at}`} text={text.slice(at, f.start)} />);
    nodes.push(<PathChip key={`p${f.start}`} target={target} text={text.slice(f.start, f.end)} />);
    at = f.end;
  }
  if (nodes.length === 0) return <ProseHit text={text} />;
  if (at < text.length) nodes.push(<ProseHit key={`t${at}`} text={text.slice(at)} />);
  return <>{nodes}</>;
}

/**
 * A web address inside a code span, as a link in the chip's own ink. Claude Code prints most
 * addresses in backticks, so a code span that holds one is a link to it: new tab, `noopener`, the
 * way every other web link here opens. This is the anchor inside a longer span; the
 * whole-span case wraps the chip instead (see {@link CodeSpan}), so the whole chip is the tap target.
 */
function UrlLink({ href, text }: { href: string; text: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <Hit text={text} />
    </a>
  );
}

/**
 * A code span: a chip. Tappable when the whole span is a path that resolves and exists (ADR 0088),
 * or when it holds a web address: the address alone is the whole chip's link, and an address among
 * other words links only its own token. The address wins over the path rule, since neither rule
 * takes the other's text (a `://` run is never a file path).
 */
function CodeSpan({ text }: { text: string }) {
  const chip = useChipClass();
  const open = useFileLinks();
  const inLink = useContext(InLinkContext);
  const chips = useWalkyChips();
  const urls = useMemo(() => (inLink ? [] : findBareUrls(text)), [inLink, text]);
  // A span that is one message id the log holds is the id chip; a span that holds more than an id stays the code chip.
  if (chips !== null && !inLink && chips.holds(text.trim())) return <WalkyIdChip id={text.trim()} onOpen={chips.open} />;
  const only = urls.length === 1 && text.slice(0, urls[0]!.start).trim() === "" && text.slice(urls[0]!.end).trim() === "" ? urls[0]! : null;
  if (only !== null) {
    return (
      <a
        href={only.href}
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <code className={`${chip} underline underline-offset-2 ${breakClass(text)}`}>
          <Hit text={text} />
        </code>
      </a>
    );
  }
  if (urls.length > 0) {
    const nodes: ReactNode[] = [];
    let at = 0;
    for (const u of urls) {
      if (u.start > at) nodes.push(<Hit key={`t${at}`} text={text.slice(at, u.start)} />);
      nodes.push(<UrlLink key={`u${u.start}`} href={u.href} text={text.slice(u.start, u.end)} />);
      at = u.end;
    }
    if (at < text.length) nodes.push(<Hit key={`t${at}`} text={text.slice(at)} />);
    return <code className={`${chip} ${breakClass(text)}`}>{nodes}</code>;
  }
  const found = open === null || inLink ? null : codeSpanPath(text);
  const target = found === null || open === null ? null : open(found);
  if (target !== null) return <PathChip target={target} text={text} />;
  return (
    <code className={`${chip} ${breakClass(text)}`}>
      <Hit text={text} />
    </code>
  );
}

function LinkSpan({ span }: { span: Extract<MdSpan, { kind: "link" }> }) {
  const resolve = useContext(LinkContext);
  const showTargets = useContext(LinkTargetsContext);
  const label = (
    <InLinkContext.Provider value>
      <Spans spans={span.spans} />
    </InLinkContext.Provider>
  );
  if (!span.rel) {
    // `href` was scheme-checked in the parser. noreferrer/noopener because these URLs come from
    // agent output, and target=_blank keeps the PWA shell alive behind the tap.
    //
    // Same break rule as a chip, and for the same reason: `http://lodge:8788` is full of slashes
    // and colons, every one of them a wrap opportunity, and an address split across two lines is
    // one you have to reassemble in your head before you trust the tap.
    const anchor = (
      <a
        href={span.href}
        target="_blank"
        rel="noopener noreferrer"
        className={`${LINK_CLASS} ${breakClass(flatten(span.spans))}`}
      >
        {label}
      </a>
    );
    const beside = showTargets ? linkTargetBeside(flatten(span.spans), span.href) : null;
    if (beside === null) return anchor;
    // Plain text after the anchor, so the link's name stays its label and a screen reader reads the address next.
    return (
      <>
        {anchor}
        <span data-slot="link-target" className="font-mono text-[11px] text-muted-foreground">
          {" ("}
          {/* The host is one word to read: it moves to a new line whole, and breaks only when it is longer than a line. */}
          <span className={beside.host.length <= HOST_NO_BREAK_MAX ? "whitespace-nowrap" : "break-all"}>{beside.host}</span>
          <span className="break-all">{`${beside.rest})`}</span>
        </span>
      </>
    );
  }
  const target = resolve?.(span.href);
  if (target === undefined || target.kind === "text") return label;
  return (
    <a
      href={target.href}
      onClick={(e) => {
        if (e.defaultPrevented || !isPlainClick(e)) return;
        e.preventDefault();
        target.onOpen();
      }}
      className={`${LINK_CLASS} ${breakClass(flatten(span.spans))}`}
    >
      {label}
    </a>
  );
}

// Emphasis and links hold child spans (agents nest them — ``**`sha`**`` is routine), so this recurses
// through <Spans>. Code and math stay opaque to this walk.
function Span({ span }: { span: MdSpan }) {
  switch (span.kind) {
    case "math":
      return <MathRun math={span} />;
    case "bold":
      return (
        <strong className="font-semibold">
          <Spans spans={span.spans} />
        </strong>
      );
    case "italic":
      return (
        <em className="italic">
          <Spans spans={span.spans} />
        </em>
      );
    case "code":
      // THE SAME CHIP THE DOCS SITE DRAWS (`collie-website/src/components/prose.tsx`): one blue at
      // 10% fill, 20% edge and full ink. A flat `bg-muted` chip was grey ink on a grey wash inside
      // grey prose, so a reader scanning a paragraph for "which bit of this is a literal" had no
      // colour to search for. Same token on both sides, so a command looks like one thing wherever
      // it is read.
      //
      // `wrap-anywhere` AND NOT `break-all`. `break-all` breaks at whatever character the line ends
      // on, so a short sha split as `6c` / `70894d` across two lines with room to spare on the next
      // one. `anywhere` breaks only a token that cannot fit a line of its own, which is the case the
      // rule was there for.
      //
      // THE VERTICAL PADDING IS 1px AND THAT IS A MEASUREMENT, not a taste. A chip is a box around a
      // MONO glyph inside a PROPORTIONAL line: the mono content area is 17px at this size, so `py-0.5`
      // plus the 1px edge made the box 23px tall inside a 22.75px line, and two chips on consecutive
      // wrapped lines touched. At 1px the box is 19px and the rhythm holds. The horizontal padding
      // is untouched; that one is only ever about the glyphs.
      //
      // A span that is one path the screen can open is the same chip, tappable (`CodeSpan`).
      return <CodeSpan text={span.text} />;
    case "link":
      return <LinkSpan span={span} />;
    case "image":
      return <ImageSpan src={span.src} alt={span.alt} />;
    case "stretch":
      return <StretchSpan span={span} />;
    case "stretch-close":
      return <StretchClose span={span} />;
    case "tint":
      return <TintSpan span={span} />;
    default:
      return <TextRun text={span.text} />;
  }
}

const Spans = ({ spans }: { spans: MdSpan[] }) => (
  <>
    {spans.map((span, i) => (
      <Span key={i} span={span} />
    ))}
  </>
);

// Maps, not object literals: both are addressed with a value parsed out of the agent's own
// markdown (a heading level, a column alignment), so an object lookup could reach an inherited name.
const HEADING_CLASS = new Map<number, string>([
  [1, "text-base font-semibold"],
  [2, "text-[0.95rem] font-semibold"],
  [3, "text-sm font-semibold"],
]);

// A DOCUMENT (the Files preview of a README) is read, not skimmed, so its headings take a real scale
// where Chat's stay one step apart: the title clearly above the section, the section above the
// subsection, and more air above a heading than below it so each one belongs to what follows. Margins
// collapse between blocks, so `mt-*` is the gap above and `mb-*` the gap below, and `first:mt-0` keeps
// a title at the top of the page from starting low. Levels 4 to 6 stay body size, in semibold.
const DOCUMENT_HEADING_CLASS = new Map<number, string>([
  [1, "mt-8 mb-2 text-2xl font-bold leading-tight tracking-tight"],
  [2, "mt-6 mb-2 text-xl font-semibold leading-tight"],
  [3, "mt-5 mb-1.5 text-base font-semibold leading-snug"],
]);
const DOCUMENT_HEADING_FALLBACK = "mt-4 mb-1 text-sm font-semibold leading-snug";

// Chat look G2 (lib/chat-look.ts): one step larger than HEADING_CLASS, measured from the stream's own
// text token so the reader's text size still moves them, and more air above than below.
const HEADING_CLASS_LARGE = new Map<number, string>([
  [1, "mt-5 text-[length:calc(var(--text-sm)*1.35)] font-semibold"],
  [2, "mt-5 text-[length:calc(var(--text-sm)*1.2)] font-semibold"],
  [3, "mt-5 text-[length:calc(var(--text-sm)+1px)] font-semibold"],
]);

/** Chat look E (lib/chat-look.ts): a fenced block's box, by word. `today` is the string Chat has always drawn. */
const CODE_CLASS = {
  today: "content-x-scroll overflow-x-auto rounded-md border border-status-info/20 bg-status-info/5 px-2 py-1.5 font-mono text-[11px] leading-snug [font-variant-ligatures:none]",
  neutral: "content-x-scroll overflow-x-auto rounded-md border border-border bg-muted px-2 py-1.5 font-mono text-[11px] leading-snug [font-variant-ligatures:none]",
  "neutral-12": "content-x-scroll overflow-x-auto rounded-md border border-border bg-muted px-2.5 py-2 font-mono text-xs leading-normal [font-variant-ligatures:none]",
} as const;

/** Chat look F (lib/chat-look.ts): a table's cells, by word. `today` boxes every cell. */
const TABLE_CELL = {
  today: { th: "border px-2 py-1 font-semibold", td: "border px-2 py-1 align-top", tr: "" },
  rules: {
    th: "border-b border-rule px-2 py-1.5 text-[11px] font-semibold label-caps text-muted-foreground",
    td: "border-b border-border px-2 py-1.5 align-top",
    tr: "",
  },
  bands: {
    th: "border-b border-rule px-2 py-1.5 text-[11px] font-semibold label-caps text-muted-foreground",
    td: "border-b border-border px-2 py-1.5 align-top",
    tr: "even:bg-muted/50",
  },
} as const;

const ALIGN_CLASS = new Map<string, string>([
  ["left", "text-left"],
  ["center", "text-center"],
  ["right", "text-right"],
]);

/** This text's open stretches, each by the sequence it was opened at, and the last sequence handed out. */
interface OpenStretches {
  keys: ReadonlyMap<string, number>;
  opened: number;
}

/**
 * The blocks to draw and the control over this text's stretches. With `drawn` false the control is
 * null and the blocks are the plain parse, exactly as the text was drawn before stretches existed.
 */
function useStretchBlocks(text: string, withImages: boolean, drawn: boolean, query: string, math: boolean, hideComments: boolean) {
  const segments = useMemo(() => (drawn ? parseStretches(text, math) : null), [drawn, text, math]);
  const [open, setOpen] = useState<OpenStretches>(() => ({ keys: new Map(), opened: 0 }));
  // A FIND ALWAYS WINS (transcript-view.tsx): while a query is on screen every stretch is drawn open,
  // so a hit inside a long form is painted rather than hidden behind its short form. Sequence 0 makes
  // none of them the newest, so every one is drawn faded.
  const finding = drawn && query.trim() !== "";
  const blocks = useMemo(() => {
    if (segments === null) return parseMarkdown(text, { images: withImages, math, hideComments });
    const shown = finding ? new Map(allStretches(segments).map((s) => [s.key, 0])) : open.keys;
    const composed = composeStretches(segments, shown);
    return liftStretches(parseMarkdown(composed.source, { images: withImages, math, hideComments }), composed);
  }, [segments, text, withImages, finding, open, math, hideComments]);
  const control = useMemo<StretchControl>(
    () => ({
      open: (key) => setOpen((was) => ({ keys: new Map(was.keys).set(key, was.opened + 1), opened: was.opened + 1 })),
      close: (key) => setOpen((was) => ({ ...was, keys: closeStretch(was.keys, key) })),
    }),
    [],
  );
  return { blocks, control: segments === null ? null : control };
}

/** `chat` is agent prose, sized for a phone transcript. `document` is a file the operator opened to read. */
export type MarkdownVariant = "chat" | "document";

function Block({ block, anchor, variant }: { block: MdBlock; anchor: string | null; variant: MarkdownVariant }) {
  const look = useChatLook();
  switch (block.kind) {
    case "math":
      return (
        <CopyableBlock text={block.source}>
          <MathRun math={block} display />
        </CopyableBlock>
      );
    case "heading": {
      // Levels 4-6 are rare in agent prose and don't earn another size step on a phone.
      if (variant === "document") {
        const cls = DOCUMENT_HEADING_CLASS.get(block.level) ?? DOCUMENT_HEADING_FALLBACK;
        return (
          <div
            id={anchor ?? undefined}
            data-heading-level={block.level}
            className={`${cls} first:mt-0 ${anchor === null ? "" : "scroll-mt-28"}`}
          >
            <Spans spans={block.spans} />
          </div>
        );
      }
      if (look.prose === "15-headings") {
        const large = HEADING_CLASS_LARGE.get(block.level) ?? "mt-5 text-[length:calc(var(--text-sm)+1px)] font-semibold";
        return (
          <div id={anchor ?? undefined} className={`${large} leading-snug first:mt-0 ${anchor === null ? "" : "scroll-mt-28"}`}>
            <Spans spans={block.spans} />
          </div>
        );
      }
      const cls = HEADING_CLASS.get(block.level) ?? "text-sm font-semibold";
      // `scroll-mt-28` clears the Files screen's sticky file bar, so a tap on `#install` leaves the
      // heading in view and not behind it. Harmless where nothing sticks.
      return (
        <div id={anchor ?? undefined} className={`${cls} mt-1 leading-snug ${anchor === null ? "" : "scroll-mt-28"}`}>
          <Spans spans={block.spans} />
        </div>
      );
    }
    case "code":
      return (
        <CopyableBlock text={block.text}>
          <pre className={CODE_CLASS[look.code]}>
            <Hit text={block.text} />
          </pre>
        </CopyableBlock>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      // `leading-relaxed`, the same as a paragraph. Without it a list took `text-sm`'s own 20px line
      // and a paragraph took 22.75px, so the SAME prose read at two different paces depending on
      // whether it had a bullet in front of it, and a list was the one place a code chip did not fit.
      return (
        <Tag
          start={block.start}
          className={`ml-4 space-y-0.5 leading-relaxed ${block.ordered ? "list-decimal" : "list-disc"} marker:text-muted-foreground`}
        >
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5">
              <Spans spans={item} />
            </li>
          ))}
        </Tag>
      );
    }
    case "quote":
      return (
        // Italic only on the quote's prose: a code block or a table in it stays upright, as it reads
        // everywhere else. `space-y-2` is the outer stack's, which does not reach inside.
        <blockquote className="space-y-2 border-l-2 pl-2.5 leading-relaxed text-muted-foreground [&>:is(p,ul,ol)]:italic">
          {block.blocks.map((inner, i) => (
            <Block key={i} block={inner} anchor={null} variant={variant} />
          ))}
        </blockquote>
      );
    case "table":
      // Columns can't be made to fit a phone, so the table keeps its real widths and pans inside its
      // own scroller — the same thing a mobile browser does with a table on any normal page.
      return (
        // `w-fit max-w-full` makes the wrapper the table's own width (the scroller's content is `w-max`)
        // up to the column, so a narrow table's icon sits at the table's corner and a wide one's at the
        // scroller's visible corner.
        <CopyableBlock text={block.source} className="w-fit max-w-full">
          <div className="content-x-scroll overflow-x-auto">
            <table className="w-max border-collapse text-xs">
              <thead>
                <tr>
                  {block.header.map((cell, i) => (
                    <th
                      key={i}
                      className={`${TABLE_CELL[look.table].th} ${ALIGN_CLASS.get(block.align[i] ?? "left") ?? "text-left"}`}
                    >
                      <Spans spans={cell} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r} className={TABLE_CELL[look.table].tr || undefined}>
                    {row.map((cell, c) => (
                      <td
                        key={c}
                        className={`${TABLE_CELL[look.table].td} ${ALIGN_CLASS.get(block.align[c] ?? "left") ?? "text-left"}`}
                      >
                        <Spans spans={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CopyableBlock>
      );
    case "rule":
      return <hr className="border-border" />;
    default:
      return (
        <p className="leading-relaxed">
          <Spans spans={block.spans} />
        </p>
      );
  }
}

/**
 * Render agent prose as formatted Markdown. Memoised on the source string: a transcript page holds
 * dozens of these and the parse is pure, so re-parsing on every unrelated re-render is pure waste.
 *
 * `resolveLink` is for a screen that knows what a relative link is relative to (the Files preview).
 * `headingIds` gives each heading its GitHub-style anchor id, for that same screen's `#fragment`
 * links; the transcript leaves both off, so its links and ids are what they always were.
 */
export function MarkdownText({
  text,
  className,
  query = "",
  resolveLink,
  resolveImage,
  headingIds = false,
  variant = "chat",
  stretches = false,
  showLinkTargets = false,
}: {
  text: string;
  className?: string;
  /** Active find query — occurrences render as marks. Empty disables highlighting entirely. */
  query?: string;
  /** Where a relative or fragment link leads. Without it such a link reads as its label. */
  resolveLink?: LinkResolver;
  /** How an image is drawn. Without it every image reads as its alt text, and none is parsed as one. */
  resolveImage?: ImageResolver;
  /** Give each heading an `id` (its anchor). Off by default: an id on every transcript heading is a collision. */
  headingIds?: boolean;
  /** `document` sizes headings as a page. Chat, the default, renders exactly as it always did. */
  variant?: MarkdownVariant;
  /**
   * This text is agent reply prose, which may carry cc-stretch `{{short|long}}` stretches. They are
   * drawn as tappable phrases only where the screen's {@link StretchTextContext} says so too.
   */
  stretches?: boolean;
  /**
   * Show the address beside an outside link whose label is not that address: `the CI run (ci.example/run/1)`.
   * Off by default, so Chat is unchanged. A Decision's body turns it on (lib/link-target.ts).
   */
  showLinkTargets?: boolean;
}) {
  const withImages = resolveImage !== undefined;
  const drawsStretches = useContext(StretchTextContext);
  // Math is the device's choice (Settings → Look and feel). Off, `$` is a dollar and the parse is the
  // one before math existed.
  const math = mathEngineOf(useDesignPrefs()) !== "off";
  const { blocks, control } = useStretchBlocks(
    text,
    withImages,
    stretches && drawsStretches && text.includes("{{"),
    query,
    math,
    // A file's preview is a rendered page: a comment in it is a note for whoever edits the file.
    variant === "document",
  );
  const anchors = useMemo(() => (headingIds ? headingAnchors(blocks) : null), [blocks, headingIds]);
  // Chat look G (lib/chat-look.ts): agent reply prose one pixel over the stream's text token. `stretches`
  // is the prop that already says "this text is agent reply prose", so thinking, notices and History keep text-sm.
  const prose = useChatLook().prose;
  const size = stretches && prose !== "today" ? "text-[length:calc(var(--text-sm)+1px)]" : "text-sm";
  return (
    <QueryContext.Provider value={query}>
      <LinkContext.Provider value={resolveLink ?? null}>
        <ImageContext.Provider value={resolveImage ?? null}>
          <StretchControlContext.Provider value={control}>
            <LinkTargetsContext.Provider value={showLinkTargets}>
              <div className={`font-content space-y-2 ${size} break-words ${className ?? ""}`}>
                {blocks.map((block, i) => (
                  <Block key={i} block={block} anchor={anchors?.[i] ?? null} variant={variant} />
                ))}
              </div>
            </LinkTargetsContext.Provider>
          </StretchControlContext.Provider>
        </ImageContext.Provider>
      </LinkContext.Provider>
    </QueryContext.Provider>
  );
}
