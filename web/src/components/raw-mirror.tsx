import { useEffect, useImperativeHandle, useMemo, useRef, type ReactNode, type Ref } from "react";

import type { AnsiSegment } from "@/lib/ansi";
import { lineText, type StyledLine } from "@/lib/blocks";
import { isPlainClick, useFileLinks, type FileLinkOpener, type FileLinkTarget } from "@/components/file-links";
import { MIRROR_INVERT, MIRROR_SPACE, styleFor } from "@/components/mirror-space";
import { renderCells, renderWideCells } from "@/components/painted-cells";
import { findFilePaths } from "@/lib/file-paths";
import { cutSidePanel, uncutRows } from "@/lib/side-panel";
import { cn } from "@/lib/utils";

// A path the agent printed is a link here too (ADR 0088), found per ROW on the row's plain text,
// after the ANSI parse. A path the terminal wrapped onto two rows is two pieces, and neither is
// joined to the other this round: each half is tried alone, and usually neither resolves. Only a
// path the bridge said exists is a link; the opener asks for the others and they stay text. The
// link keeps the agent's colours and adds only the mirror's own link mark, an underline in
// `currentColor`, the way an autolinked URL in the pane mirror reads (`ansi-output.tsx`), with the
// same free em-relative tap pad. A tap on the link opens the file; a tap anywhere else does what it
// did before, because the pane's tap-to-focus already lets a tap on an `a` through.
const MIRROR_LINK_CLASS = "underline decoration-1 underline-offset-2 cursor-pointer py-[0.35em]";

/** The styled spans of one row's slice `[from, to)`, keyed so siblings never collide. */
function styledSlice(segments: readonly AnsiSegment[], from: number, to: number, paintCells: typeof renderCells): ReactNode[] {
  const nodes: ReactNode[] = [];
  let at = 0;
  segments.forEach((s, si) => {
    const start = at;
    at += s.text.length;
    const a = Math.max(from, start);
    const b = Math.min(to, at);
    if (a >= b) return;
    nodes.push(
      <span key={`${si}:${a}`} style={styleFor(s)}>
        {paintCells(s.text.slice(a - start, b - start))}
      </span>,
    );
  });
  return nodes;
}

/** The paths in one row that the screen can open, in order, with where each leads. */
function rowLinks(text: string, open: FileLinkOpener): { start: number; end: number; target: FileLinkTarget }[] {
  const links: { start: number; end: number; target: FileLinkTarget }[] = [];
  for (const f of findFilePaths(text)) {
    const target = open(f);
    if (target !== null) links.push({ start: f.start, end: f.end, target });
  }
  return links;
}

/** One row: its styled spans, and any path in it wrapped in a link that keeps those spans. */
function MirrorRow({ line, open, wrap }: { line: StyledLine; open: FileLinkOpener | null; wrap: boolean }) {
  const text = useMemo(() => line.segments.map((s) => s.text).join(""), [line]);
  const links = useMemo(() => (open === null ? [] : rowLinks(text, open)), [text, open]);
  const paintCells = wrap ? renderCells : renderWideCells;
  if (links.length === 0) {
    return line.segments.map((s, si) => (
      <span key={si} style={styleFor(s)}>
        {paintCells(s.text)}
      </span>
    ));
  }
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const { start, end, target } of links) {
    if (start > at) nodes.push(...styledSlice(line.segments, at, start, paintCells));
    nodes.push(
      <a
        key={`link:${start}`}
        href={target.href}
        onClick={(e) => {
          if (e.defaultPrevented || !isPlainClick(e)) return;
          e.preventDefault();
          target.onOpen();
        }}
        className={MIRROR_LINK_CLASS}
      >
        {styledSlice(line.segments, start, end, paintCells)}
      </a>,
    );
    at = end;
  }
  if (at < text.length) nodes.push(...styledSlice(line.segments, at, text.length, paintCells));
  return nodes;
}

/**
 * The raw region a lifted card replaced, mirrored verbatim — the ONE implementation shared by
 * every card's terminal-mode toggle (ADR 0056) plus the two cards that used to inline this
 * themselves (the generic menu and the unread-dialog card). Same treatment as the pane mirror:
 * React text nodes only (the XSS boundary is unchanged — nothing is ever set as innerHTML), and
 * the agent's own terminal colours (MIRROR_SPACE / MIRROR_INVERT, ADR 0002). Scrolls horizontally
 * on its own so a wide screen never makes the page pan.
 *
 * `wrap` breaks long rows instead, anywhere, the way the pane mirror's Wrap does: the prompt card's
 * subject (a command, a diff, a warning) must be readable at phone width without a sideways pan.
 * `className` adds to the box, e.g. a height cap with its own vertical scroll; `ref` reaches the
 * <pre>, the element that scrolls, for a caller that measures it.
 *
 * `anchor="bottom"` (opt-in) scrolls the box to its last row when it mounts and whenever its text
 * changes, for a mirror whose point is at the tail (the unread-dialog card: the dialog is the last
 * rows of the pane, #667). It only does something when the caller gave the box a height cap and
 * `overflow-y-auto` through `className`; every other mirror keeps opening at its top.
 *
 * `rowTone` (opt-in) names a row the caller marks as a WARNING: the row takes the caution ink,
 * `--status-working` (ui/notice.tsx's `caution` tone, which "doubles as warning app-wide"), and
 * `data-tone="warning"`. A token, not a literal (DESIGN.md: a literal colour is a theme bug); inside
 * the mirror's `color-scheme: dark` its `light-dark()` value resolves to the dark half, which is the
 * half authored for this ground (ADR 0002, rule 2), and the light theme's invert maps it as it maps
 * every other row. A segment the agent painted keeps its own colour; the ink reaches the rest.
 */
export function RawMirror({
  lines,
  wrap = false,
  className,
  anchor,
  rowTone,
  ref,
}: {
  lines: StyledLine[];
  wrap?: boolean;
  className?: string;
  anchor?: "bottom";
  rowTone?: (index: number) => "warning" | undefined;
  ref?: Ref<HTMLPreElement>;
}) {
  const open = useFileLinks();
  // A side panel stands beside the text only where the columns are kept. Row for row, so `rowTone` still counts the caller's rows.
  const rows = useMemo(() => (wrap ? cutSidePanel(lines) : uncutRows(lines)), [lines, wrap]);
  const box = useRef<HTMLPreElement>(null);
  // The caller's ref still reaches the <pre>; ours reads it for the scroll.
  useImperativeHandle(ref, () => box.current!, []);
  // Keyed on the text, not the array: a poll that hands over equal rows must not yank a person who
  // scrolled up to read.
  const text = useMemo(() => (anchor === "bottom" ? lines.map(lineText).join("\n") : ""), [anchor, lines]);
  useEffect(() => {
    const el = box.current;
    if (anchor !== "bottom" || el === null) return;
    el.scrollTop = el.scrollHeight;
  }, [anchor, text]);
  return (
    <pre
      ref={box}
      className={cn(
        "m-0 rounded-lg px-2 py-1.5 font-mono text-[11px] leading-[1.25]",
        wrap ? "whitespace-pre-wrap wrap-anywhere" : "content-x-scroll overflow-x-auto whitespace-pre",
        MIRROR_SPACE,
        MIRROR_INVERT,
        className,
      )}
    >
      {rows.map((line, li) => {
        const tone = rowTone?.(li);
        return (
          <span key={li} data-tone={tone} className={tone === "warning" ? "text-status-working" : undefined}>
            {li > 0 ? "\n" : null}
            <MirrorRow line={line} open={open} wrap={wrap} />
          </span>
        );
      })}
    </pre>
  );
}
