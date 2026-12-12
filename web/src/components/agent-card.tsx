import { useEffect, useState } from "react";

import { shownStatus } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { LIST_ROW_CORNERS } from "@/components/ui/list-group";
import { DraftMark } from "@/components/ui/draft-mark";
import type { Scope } from "@/lib/scope";
import { UnseenMark } from "@/components/ui/unseen-mark";
import { SeenMarkTarget } from "@/components/seen-mark-target";
import { Card } from "@/components/ui/card";
import { ShellBadge, StatusBadge, StatusDot } from "@/components/status-badge";
import { AgentTile } from "@/components/agent-tile";
import { PaneMeta } from "@/components/pane-meta";
import { PaneHint } from "@/components/pane-hint";
import { PaneBadge } from "@/components/pane-badge";
import { BranchLabel } from "@/components/ui/branch-label";
import { MatchText } from "@/components/ui/match-text";
import { viaLabelKey, type PaneMatch } from "@/lib/pane-filter";
import { paneGitHead } from "@/lib/git-head";
import { paneProgress, paneSubtitle } from "@/lib/pane-marks";
import { Progress } from "@/components/ui/progress";
import { PaneSignalBar } from "@/components/pane-signal-bar";
import { PortMarks } from "@/components/pane-ports";
import { paneSignalPorts, paneSignalProgress, signalPercent } from "@/lib/pane-signals";
import { t } from "@/lib/i18n";
import { paneRowKey, paneSpaceKey, tabKey } from "@/lib/hosts";
import { paneCwdLine, paneName, panePlaceParts, soleTabName } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { statusLabel, statusLabelPast } from "@/lib/types";
import type { AgentView } from "@/lib/types";
import { useLocale } from "@/hooks/use-locale";
import { useLongPress } from "@/hooks/use-long-press";
import { PRESS_REACH_ROW } from "@/components/ui/tap-target";
import { useOpeningShown } from "@/lib/pane-opening";
import { cancelPress, clearPress, markPressHeld, redirectClick, releasePress, rememberPress } from "@/lib/press-memory";
import { Icon } from "@/components/icons/icon";
import { FoldSummary } from "@/components/ui/tree-row";
import type { TreeMarks } from "@/components/place-tree";

interface AgentCardProps {
  agent: AgentView;
  /** The pane's id and its list, for the drag that moves it among the panes of its tab (hooks/use-reorder-drag.ts). */
  order?: { readonly key: string; readonly group: string; readonly tab?: string };
  /**
   * The row as a place a drop can mean (ADR 0205), keyed or not: its pane id, its list, and the id of the row it is drawn
   * under (absent for a root). Given only where a person may put a session under another one; the drag reads it
   * (hooks/use-reorder-drag.ts) and marks the row it would put the dragged session under.
   */
  drop?: { readonly id: string; readonly group: string; readonly under?: string | undefined };
  /** The tap. Handed the row's own button, which is the glide's origin when `glideKey` is set. */
  onClick: (row: HTMLButtonElement) => void;
  /**
   * The row as a glide origin (lib/glide.ts, the `pane` pair): the pane's own path, `panePath`,
   * which the pane header's back arrow spells the same way to find this row again. Unset, the row
   * takes no part in a glide.
   */
  glideKey?: string;
  /** The finger landed on the row: the moment to start the pane's read (lib/pane-prefetch.ts). */
  onPress?: () => void;
  /**
   * A hold on the row (500ms, or `contextmenu`: a right-click, the Menu key, Android's own long
   * press) opens the pane's actions sheet instead of the pane (ADR 0070). The click that ends the hold
   * is swallowed, so a hold never also opens the pane. Omit and the row has no hold at all.
   */
  onHold?: () => void;
  /** The row button's DOM id, so a list can find the row again after a pin moved it. */
  id?: string;
  /**
   * Where the row is being shown. "herd" (default) is a flat list across every space, so line 2
   * carries the place. "tab" is a list already grouped under its space and tab, so line 2 is the
   * path alone. "place" is the dashboard's grouped list, where the heading above already says the
   * WORKSPACE, so line 2 carries the tab alone — and carries nothing at all when that tab has no
   * name of its own, in a slot that keeps its height either way. Line 1 is the pane's name in all
   * three.
   */
  scope?: "herd" | "tab" | "place";
  /**
   * How to show status. "badge" (default) spells it out. "dot" is for a list already GROUPED by
   * status — the section heading says "Working", so eighteen rows repeating it in a pill buys
   * nothing and costs a third of the row's width, which is exactly the width the title needs.
   */
  statusStyle?: "badge" | "dot";
  /**
   * "card" (default) is the bordered, shadowed treatment. "row" is flat — no border, no shadow,
   * separated by a hairline instead.
   *
   * Card chrome on 100% of rows is wallpaper, not emphasis: a Working row and a Recent row rendered
   * pixel-identically, throwing away the four-level priority `triage()` had just computed. Reserving
   * the card for the sections that mean "a human is required here" makes the shape itself carry the
   * signal — see a card, something wants you; all flat, nothing does.
   */
  density?: "card" | "row";
  /**
   * A finished pane the operator hasn't opened yet — see `isUnseen()` (lib/triage.ts). Only the
   * "Ready · unseen" section passes it; every other row leaves it at the default. Draws a small
   * filled dot right after the name, on line 1, so a glance at a compact row still tells it apart
   * from an ordinary finished pane sitting in its workspace group.
   */
  unseen?: boolean;
  /**
   * The dashboard trial's louder in-place mark (variant 5): a flat row that needs you, or is
   * finished and unseen, takes a full-row wash in its status colour, 10 percent, in place of the
   * 5 percent blocked tint alone. The row is the mark; nothing on its edge and nothing moves.
   */
  tint?: boolean;
  /**
   * The row is drawn from the SAVED COPY (M46 spec 10, `HomeData.stale`): the bridge did not answer
   * and this is what the phone last heard. The whole row dims and its status is said in the past
   * tense, "was working", because a cached row must never read as live. The tap still opens the pane,
   * which draws its own saved copy; nothing on it acts from cache (spec 11).
   */
  stale?: boolean;
  /**
   * How the session filter's query matched this row (lib/pane-filter.ts, M97). Given, the matched letters
   * of the name, branch, space and tab are marked (`MatchText`), and a row that matched only in a field it
   * does not draw (its folder, its agent, its machine) says that field on line 2 in place of the place,
   * in the same line box. Absent, with no query, the row is drawn exactly as it was.
   */
  match?: PaneMatch | undefined;
  /**
   * The row in a list that nests children under their parent (`place-tree.tsx`, ADR 0204): the role its
   * starter gave it, and, when it is folded, what the fold hides. The guides and the fold toggle sit around
   * the row (`ui/tree-row.tsx`). Absent, the row is drawn exactly as it was.
   */
  tree?: TreeMarks | undefined;
  /**
   * The pane's own address (`paneScope`, lib/hosts.ts): the scope its composer saves a draft under, so the
   * row can say "this pane holds an unsent draft" with the pencil (ui/draft-mark.tsx). Absent: the lead's
   * primary session, which is every pane of a solo install.
   */
  draftScope?: Scope | undefined;
  /**
   * The unseen mark is a control on this row (components/seen-mark-target.tsx, ADR 0201's addendum): where the row
   * shows the mark and may be marked, a tap on the mark marks the session seen and the row does not open. Given, the
   * row sits in a box (`data-row-box`) that holds the mark's reach; given or not, the row looks the same. Absent: the
   * mark is only a picture (a device that may not write, a saved copy).
   */
  seenMark?: { readonly scope: Scope | undefined; readonly onSeen?: () => void } | undefined;
}

/** The row's text: line 1's name, and line 2's two runs. */
interface RowLines {
  primary: string;
  /** Line 2's first run — the space, in a herd row. Null when there is none. */
  detailLead: string | null;
  /** Line 2's second run, which takes the remaining width — the tab, in a herd row. */
  detailTail: string | null;
  /** The tail is a path (mono, data) rather than a tab or a space (app face). */
  tailMono: boolean;
  /** The tail is the tab's POSITION, not its name (`tabTitle`'s `positional`) — drawn a shade
   *  lighter so it never reads as a name the operator chose. */
  tailPositional: boolean;
}

// A pane row, used by the triage home and the space view. Usually an agent; for a bare shell pane
// (kind:"shell") it shows a terminal glyph and a muted "shell" tag instead of a status badge.
//
// ── THE ROW LEADS WITH THE PANE'S NAME, AND THE PLACE SITS BENEATH ───────────
// Line 1 is the pane's NAME (lib/pane-name.ts), in the row's one bold run, taking the whole width.
// Line 2 is its PLACE, `space › tab`, muted and small. The name is the only fact on the row that is
// unique to it: the space repeats across every one of an eight-pane project's rows, and the tab name
// repeats across projects. So the name gets the weight and the width, and the place goes beneath it
// as context — you read what the work is, then where it lives. Every other surface answers the same
// two questions the same way round.
//
// The tile shrank with the same argument. At `size-9` it was a 36px column on every row of a list
// where every row is the same agent, so it carried no information and pushed both lines 44px right.
// At `size-4` it rides inline on line 1 as a mark beside the title, and the row's text starts
// where the row starts. That is the SAME size and the same shell tile the pane header wears
// (`agent-chat.tsx`), which is the other place the agent's mark stands beside a name — one size for
// one role, so the two surfaces cannot drift apart.
//
// The two parts of line 2 render as separate spans on purpose: at 390px a joined string truncates
// from the right, which would eat the tab and leave every row of a project reading the same nine
// characters of its space. The space gives up width first and the tab takes what is left.
export function AgentCard({
  agent,
  order,
  drop,
  onClick,
  glideKey,
  onPress,
  onHold,
  id,
  scope = "herd",
  statusStyle = "badge",
  density = "card",
  unseen = false,
  tint = false,
  stale = false,
  match,
  tree,
  draftScope,
  seenMark,
}: AgentCardProps) {
  useLocale();
  useTabNameFirst();
  // The read for this row's pane is out and has taken longer than the glide waits (lib/pane-opening.ts).
  const opening = useOpeningShown(glideKey);
  // Inert when `onHold` is undefined: every handler returns at once, the native context menu stays,
  // and no click is swallowed, so a row with no hold behaves exactly as it did.
  // THE PRESS, REMEMBERED (lib/press-memory.ts). One symbol per mounted row: the click that ends a press
  // is aimed at whatever stands under the finger when it lifts, and a list that moved in between aims it
  // at a neighbour. The neighbour finds this row's press in memory and opens THIS row instead.
  const [me] = useState(() => Symbol("agent-row"));
  // A row that unmounts under the finger takes its press with it: nothing will lift on it.
  useEffect(() => () => cancelPress(me), [me]);
  const hold = useLongPress(
    onHold &&
      (() => {
        markPressHeld(me);
        onHold();
      }),
  );
  const isShell = agent.kind === "shell";
  // A pane that stopped on an error loses the tint once seen, as its dot does (shownStatus).
  const blocked = shownStatus(agent) === "blocked";
  const inTab = scope === "tab";
  // ── THE WORKSPACE-GROUPED ROW CARRIES ITS TAB, AT ONE HEIGHT ─────────────────
  // Under a WORKSPACE heading (lib/pane-groups.ts) line 2 has one fact left worth saying: the tab.
  // The workspace is the heading and the cwd is the same cwd down most of a project, but the tab is
  // what tells two rows of one workspace apart — so line 2 is the tab's name, and when the
  // multiplexer only numbered that tab (`isUnnamedTab`), it reads that number instead: `tab 2`, in
  // the lighter ink. When the raw label carries no number at all, the slot is skipped outright and
  // the row's own `items-center` puts the name in the middle of the 44px row instead.
  //
  // The slot is always 16px when it renders, and the row STATES its own height rather than letting
  // its contents set it: `h-11`, 44px, the app's touch floor, holding a 20px line over a 16px slot
  // with no vertical padding of its own. Every row of every group is that height whether its tab
  // carries a name, a position, or neither, so nothing in the list can move (DESIGN.md §2). The
  // bridge's hint stays off the row for the same reason — it is a sentence, and a sentence has no
  // height anyone can state.
  //
  // The trailing meta rides the name line, same as every other scope — `PaneMeta`, at the end of
  // line 1, in the 12px box the pane header's workspace line already gives it — so it never adds a
  // slot of its own and can't set this row's stated height. The hint is still on the pane screen,
  // which is where a sentence belongs.
  const inPlace = scope === "place";
  const flat = density === "row";
  // ONE NAME, ONE PLACE (lib/pane-name.ts). Line 1 is what the pane is CALLED, on every row of
  // every list; line 2 is WHERE it sits. In a tab-scoped list the place is already established by
  // the space heading and the per-tab section above, so line 2 is the path instead — the one fact
  // that still tells two panes in one tab apart.
  const place = panePlaceParts(agent);
  // When the tab's own name IS the pane's name (a named one-pane tab, pane-name.ts § soleTabName),
  // line 2 would repeat it; it carries the title Claude writes instead, so that stays in sight.
  const nameIsTab = soleTabName(agent) !== null && paneName(agent) === soleTabName(agent);
  const liveTitle = agent.terminalTitle && agent.terminalTitleStale !== true ? agent.terminalTitle : null;
  const lines: RowLines = inPlace
    ? {
        primary: paneName(agent),
        detailLead: null,
        detailTail: nameIsTab ? liveTitle : (place.tab?.text ?? null),
        tailMono: false,
        tailPositional: nameIsTab ? false : (place.tab?.positional ?? false),
      }
    : inTab
      ? {
          primary: paneName(agent),
          detailLead: null,
          detailTail: paneCwdLine(agent),
          tailMono: true,
          tailPositional: false,
        }
      : {
          primary: paneName(agent),
          detailLead: place.space,
          detailTail: place.tab?.text ?? null,
          tailMono: false,
          tailPositional: place.tab?.positional ?? false,
        };
  const { primary, detailLead, detailTail } = lines;
  // A RENAME FADES (ui/crossfade-text.tsx): the pane's name, its space and its tab. The tail is a tab's
  // name only when the row draws the tab; a live title or a folder path is not a name someone gave.
  const tailFade = nameIsTab || inTab ? undefined : tabKey(agent.host, agent.tabId);
  // THE FILTER'S MARKS (M97). A range indexes the string `paneFields` read, which is the string drawn
  // here, except the tab: a one-pane tab named for the pane draws the live title in its place, so no tab
  // mark applies then. The tab of a `tab` scope row is the path, not a tab.
  const marks = match?.hit.marks;
  const tabMarks = nameIsTab || inTab ? undefined : marks?.tab;
  const leadMarks = inTab ? undefined : marks?.space;
  // A field the row does not draw (its folder, agent or machine) that is the reason for the match takes
  // line 2, in the slot the line already has, so the reason is on the row and the row keeps its height.
  const via = match?.hit.via ?? null;
  const viaLabel = via === null ? null : viaLabelKey(via);
  // THE BRANCH LEADS LINE 2, in every scope: the one fact that tells two checkouts of one repo apart,
  // which neither the workspace nor the tab says. It sits in the 16px slot the line already has, so
  // the row keeps its stated 44px, and it is mono at 11px (ui/branch-label.tsx). It gives way less
  // than the tab beside it but never takes the whole line. No branch (no checkout, an older bridge or
  // crew member, or a reading not taken yet) draws exactly the line drawn before it existed.
  const head = paneGitHead(agent);
  // A durable program's own line under the title (WIRE.md 7.11). A flat row has a stated 44px, so there the
  // subtitle TAKES the detail slot (a program's panes share one workspace heading, and the subtitle is the
  // fact that tells them apart); a card has no stated height, so it carries the subtitle on a line of its own.
  const subtitle = paneSubtitle(agent);
  const subtitleInSlot = flat && subtitle !== null;
  // How far a working durable conversation is (WIRE.md 7.12): a 1px line along the bottom edge, inside the
  // straight run between the corners. It adds no height, so a row with one is the height of a row without.
  const progress = paneProgress(agent);
  // WHAT THE PROGRAM IN THE PANE TELLS (ADR 0206): a 2px bar on the row's lower edge (full width of a flat row, inside
  // the straight run of a card), the percent as small text, and the ports it listens on, at most two. They sit at the
  // END of line 2, in its own 16px box, so a row with them is the height of a row without; where line 2 is not drawn the
  // slot is drawn for them, so a pane with none of these keeps exactly the row it had. A durable conversation's own
  // hairline above wins the edge: one bar per row.
  const signalProgress = progress === null ? paneSignalProgress(agent) : null;
  const signalPorts = paneSignalPorts(agent);
  const percent = signalPercent(signalProgress);
  const rowSignals =
    signalPorts.length === 0 && percent === null ? null : (
      <span data-slot="row-signals" className="ml-auto flex shrink-0 items-center gap-2">
        <PortMarks ports={signalPorts} />
        {percent !== null && (
          <span data-slot="row-percent" className="w-[4ch] text-right text-xs leading-4 tabular-nums">
            {t("chat.progress.percent", { value: percent })}
          </span>
        )}
      </span>
    );
  const hasRest = detailLead !== null || detailTail !== null;
  // A workspace-grouped row whose tab has no name of its own reads its position instead — `tab 2` —
  // via `tabTitle` (`lib/pane-name.ts`) — or, when the raw label carries no digit at all, nothing:
  // the slot is then skipped outright, unless the branch fills it.
  const skipBlankSlot = inPlace && detailTail === null && head === null && via === null;
  // The dot leads line 1, INLINE, ahead of the tile — not on the tile's corner. The corner was
  // right at `size-9`: a 10px badge on a 36px tile is a badge. On a 16px tile it is most of the
  // artwork, and shrinking it to fit kills the one glance cue the row has — the resting states are
  // hollow rings drawn with a 1.5px border, which at 8px is nearly a solid disc and stops telling
  // idle from working. Inline it keeps full size, still sits against its subject, and a list of rows
  // lines its dots up in one column at the left edge, which is how the list is actually scanned.
  const cornerDot = statusStyle === "dot" && !isShell;

  const Shell = flat ? "div" : Card;

  const card = (
    <button
      id={id}
      type="button"
      aria-busy={opening || undefined}
      onClick={(e) => {
        const route = redirectClick(me, e.detail > 0);
        if (route === "own") onClick(e.currentTarget);
        else if (route !== "swallow") route();
      }}
      {...hold}
      data-order-key={order?.key}
      data-order-group={order?.group ?? drop?.group}
      data-order-tab={order?.tab}
      data-order-row={drop?.id}
      data-order-under={drop?.under}
      // Both halves of a press: the pane's read starts on the finger landing, and the hold's timer
      // arms on the same event. The same event remembers the row, for the click that may land elsewhere.
      onPointerDown={(e) => {
        const row = e.currentTarget;
        // A right or middle button is no tap: it clears whatever press is in memory instead of starting one.
        if (e.button === 0) rememberPress(me, () => onClick(row));
        else clearPress();
        onPress?.();
        hold.onPointerDown(e);
      }}
      onPointerUp={(e) => {
        hold.onPointerUp(e);
        releasePress(me);
      }}
      onPointerCancel={(e) => {
        hold.onPointerCancel(e);
        cancelPress(me);
      }}
      // A mouse or pen dragged off the row ends the press: its lift lands elsewhere and is nobody's tap. Not for a
      // touch, whose `pointerleave` comes AFTER `pointerup` and would end the press before its click.
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") cancelPress(me);
      }}
      data-glide-origin={glideKey === undefined ? undefined : "pane"}
      data-glide-key={glideKey}
      className={cn(
        "w-full text-left transition-transform active:scale-[0.99]",
        PRESS_REACH_ROW,
        // A held row must not start iOS's selection loupe or touch callout: both end in a
        // `pointercancel` that kills the hold timer (hooks/use-long-press.ts).
        onHold && "select-none [-webkit-touch-callout:none]",
        // No radius on a flat row, in ANY state. These sit in a `divide-y` list, and a rounded fill
        // under a full-width straight hairline reads as a rendering fault — the corners pull away
        // from a line that doesn't follow them. Corners belong to where the row sits, never to what
        // it is doing, so a blocked flat row stays square too and takes a left rail instead.
        flat && "transition-colors hover:bg-muted/50",
        // ...except at the GROUP's corners under a soft or round theme: the first and last row's
        // fills follow the group's rounded corner there (LIST_ROW_CORNERS, 0 at Collie's 2px).
        flat && LIST_ROW_CORNERS,
      )}
    >
      <Shell
        className={cn(
          // 14px, the same as the card's own padding. A flat row now sits inside a 1px-bordered
          // ListGroup, so its content lands on the same x as a card row's content BY CONSTRUCTION
          // (14 + 1 on both sides) — the hand-computed 15px this replaced was faking exactly that
          // alignment against a group that had no border to supply the 1px.
          "relative",
          flat
            ? cn("flex flex-row items-center gap-3 px-3.5 py-2.5", LIST_ROW_CORNERS)
            : "flex-row items-center gap-3 rounded-xl px-3.5 py-3 shadow-sm",
          // Every flat row states its own pitch — `py-0` because the height IS the statement, and
          // the flat row's own `py-2.5` around two lines would make it 56px and the number would
          // stop being a number. Was `inPlace`-only; keyed on `flat` now (2026-09-14) so an urgent
          // row (`scope="herd"`, `density="row"`) gets the same 44px as a workspace-grouped one —
          // the two are meant to read as the SAME kind of row (agent-list.tsx's urgent section).
          flat && "h-11 py-0",
          // The blocked TINT survives both treatments — it's the one cue that reads at a glance.
          // A card sits in a gap list and already carries a border in every state, so it only
          // recolours. A flat row sits in a divide-y list, where a four-sided edge would double the
          // hairline — it used to take a 2px left rail instead, which read as the thick-left-border
          // accent the design rules ban (removed 2026-09-14): status on a flat row is carried by the
          // dot (`cornerDot`) and this tint alone, nothing on the edge.
          blocked && (flat ? "bg-status-blocked/5" : "border-status-blocked/40 bg-status-blocked/5"),
          tint && flat && blocked && "bg-status-blocked/10",
          // The saved copy: dimmed as one piece, so no part of the row reads as live. Opacity only,
          // so nothing moves when the live answer brings it back (DESIGN.md §2).
          "transition-opacity",
          stale && "opacity-50",
        )}
      >
        <div className="min-w-0 flex-1">
          {/* LINE 1 IS THE NAME, AND THE ADDRESS ENDS IT. The dot and the tile stay centred on the
              row's own line box — neither has a baseline worth chasing — but the name and the
              trailing meta share one, via `self-baseline` on each rather than `items-baseline` on
              the row: CSS computes that baseline group only over the children that ask for it and
              leaves the icons centred (`pane-meta.tsx`'s header explains the technique it borrows).
              The meta is `flex-none` by way of `PaneMeta`'s own `shrink-0`, so it never yields
              width before the name does, and it draws its own 12px box whether or not either chip
              inside it has anything to say — an empty reading leaves its space rather than pulling
              the row narrower (DESIGN.md §2). This closes the corner column's old fault: two fixed
              slots stacked beside a one- or two-line row read as three rows on a phone (Altan's
              phone feedback), and folding the address onto the name line answers it without losing
              the "a slot with nothing to say still holds its place" guarantee the column had. */}
          <div data-slot="agent-row-title" className="flex min-w-0 items-center gap-2">
            {cornerDot && (
              <StatusDot
                status={shownStatus(agent)}
                // A hollow resting ring must be filled with the colour it actually sits on — a card
                // is `--card`, a flat row is the page.
                surface={flat ? "bg-background" : "bg-card"}
                glide="dot"
                // The shape is drawn in a 12px box; the row keeps the 10px slot the dot had.
                className="-mx-px"
              />
            )}
            {/* An avatar is a FRAME around someone else's artwork, not a shape that means
                something, so this tile, the shell tile beside it and the same tile in
                `agent-chat.tsx` are all framed at the house radius — a circle would crop the
                artwork. Full-round stays RESERVED for things that are a circle in meaning: the
                status dot above, the switch thumb, round icon buttons. */}
            {/* The dot, the tile and the name are the three parts that fly into the pane header
                when the row opens it (`data-glide`, lib/glide.ts); they mean nothing otherwise. */}
            {isShell ? (
              <div data-glide="tile" className="flex size-4 shrink-0 items-center justify-center rounded-sm border bg-muted">
                <Icon name="shell-pane" className="size-2.5 text-muted-foreground" />
              </div>
            ) : (
              <AgentTile pane={agent} className="size-4" surface={flat ? "ring-background" : "ring-card"} glide="tile" />
            )}
            {/* No longer `flex-1`: that let the name claim the whole line, which pushed the unseen
                dot all the way to the far end, beside the meta, instead of beside the NAME. It now
                sizes to its own text and only `min-w-0` lets it truncate below that — the dot still
                sits right after whatever survives the truncation. `PaneMeta`'s own `ml-auto` is what
                claims the row's spare width now, so it still lands at the end. */}
            <span data-glide="name" className="min-w-0 truncate self-baseline font-medium">
              <MatchText text={primary} ranges={marks?.name} fade={paneRowKey(agent)} />
            </span>
            {/* A finished pane you haven't opened yet: the square (ui/unseen-mark.tsx). Right after
                the name, never before it, and its slot is reserved on a flat row so the name
                truncates at one width whether the mark is drawn or not. */}
            {/* The program's small mark (a count, or a short word), 16px like the tile so line 1 holds
                its height. Nothing without one. */}
            <PaneBadge pane={agent} className="shrink-0 self-center" />
            {/* What a fold hides (ADR 0204). */}
            {tree !== undefined && <FoldSummary hidden={tree.hidden} waiting={tree.waiting} className="self-center" />}
            {/* An unsent draft this device holds for the pane: the muted pencil, after the badge. Its slot is
                reserved on a flat row, as the unseen mark's is. */}
            <DraftMark scope={draftScope} paneId={agent.paneId} reserve={flat} />
            <UnseenMark on={unseen} reserve={flat} className="ml-2" />
            <PaneMeta
              host={agent.host}
              cache={agent.cache}
              session={agent.session}
              plainHost
              className="ml-auto self-baseline"
            />
          </div>

          {/* Only rendered when there's something to say — a pane with neither a tab nor a name of
              its own is a one-line row. A workspace-grouped row is the exception: its slot is
              always there, holding the tab's name or its position — UNLESS neither is available,
              which skips the slot outright and centres the name in the 44px row instead. */}
          {subtitleInSlot && via === null && (
            <div data-slot="agent-row-detail" className="flex h-4 min-w-0 items-center gap-2 text-xs leading-4 text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{subtitle}</span>
              {rowSignals}
            </div>
          )}
          {via !== null && match !== undefined && (
            <div data-slot="agent-row-detail" className={cn("flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground", flat && "h-4 items-center")}>
              {viaLabel !== null && <span className="shrink-0 text-muted-foreground/70">{t(viaLabel)}</span>}
              <span data-slot="agent-row-via" className="min-w-0 flex-1 truncate">
                <MatchText text={match.fields[via]} ranges={marks?.[via]} />
              </span>
              {rowSignals}
            </div>
          )}
          {via === null && !subtitleInSlot && (rowSignals !== null || (!skipBlankSlot && (inPlace || hasRest || head !== null))) && (
            <div
              data-slot="agent-row-detail"
              className={cn(
                "flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground",
                // 16px whatever is in it, which is the slot half of the stated height above —
                // keyed on `flat` for the same reason the height above is.
                flat && "h-4 items-center",
              )}
            >
              {head !== null && (
                <>
                  <BranchLabel head={head} ranges={marks?.branch} className={cn("shrink", hasRest && "max-w-[78%]")} />
                  {hasRest && (
                    // Two facts side by side rather than one containing the other, so a middot, not
                    // the place's own crumb.
                    <span className="shrink-0 text-muted-foreground/60" aria-hidden>
                      ·
                    </span>
                  )}
                </>
              )}
              {inPlace && lines.tailPositional && detailTail !== null ? (
                // The unnamed tab's position, a shade lighter than an ordinary tab name so it never
                // reads as one.
                <span className="min-w-0 flex-1 truncate text-muted-foreground/70">
                  <MatchText text={detailTail} ranges={tabMarks} fade={tailFade} />
                </span>
              ) : (
                <>
                  {/* Both runs of the address are plainly muted — line 2 is one fact in two parts,
                      and weighting either half turns it back into a competition with line 1. The
                      space gives up width first; the tab takes the rest. A positional tail (`tab
                      2`) takes the same shade-lighter ink here as it does alone above. */}
                  {detailLead !== null && (
                    <span className="min-w-0 shrink truncate">
                      <MatchText text={detailLead} ranges={leadMarks} fade={paneSpaceKey(agent)} />
                    </span>
                  )}
                  {detailLead !== null && detailTail !== null && (
                    // The place's own separator, the same glyph the joined form uses (PLACE_SEP): a
                    // crumb, because a space CONTAINS a tab. A middot would read as two peers.
                    <span className="shrink-0 text-muted-foreground/60" aria-hidden>
                      ›
                    </span>
                  )}
                  {detailTail !== null && (
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        lines.tailMono && "font-mono",
                        lines.tailPositional && "text-muted-foreground/70",
                      )}
                    >
                      <MatchText text={detailTail} ranges={tabMarks} fade={tailFade} />
                    </span>
                  )}
                </>
              )}
              {rowSignals}
            </div>
          )}

          {/* The bridge's own sentence about this pane, when it sent one — text, never a branch
              (components/pane-hint.tsx). It changes nothing about the row: a hinted pane is still a
              shell, still sorts where an unknown status sorts, and still opens the same view.
              Withheld on any flat row, whose height is stated; see `flat` above. */}
          {!flat && subtitle !== null && (
            <p data-slot="agent-row-subtitle" className="mt-0.5 min-w-0 truncate text-xs text-muted-foreground">
              {subtitle}
            </p>
          )}
          {!flat && <PaneHint hint={agent.hint} />}
        </div>

        {isShell ? (
          <ShellBadge />
        ) : cornerDot ? (
          /* The mark lives on line 1 and is aria-hidden; give SR users the word. */
          <span className="sr-only">{stale ? statusLabelPast(shownStatus(agent)) : statusLabel(shownStatus(agent))}</span>
        ) : (
          <StatusBadge status={shownStatus(agent)} past={stale} />
        )}
        {progress !== null && (
          <Progress
            value={progress.value}
            label={t("chat.progress.aria")}
            size="hairline"
            className="pointer-events-none absolute inset-x-3.5 bottom-0 w-auto"
          />
        )}
        {signalProgress !== null && (
          // The program's own progress, 2px (ADR 0206). A card keeps to the straight run between its corners, as the
          // durable hairline does; a flat row is the whole width and follows its group's corner at the bottom.
          <PaneSignalBar
            progress={signalProgress}
            className={cn("pointer-events-none absolute bottom-0 w-auto", flat ? cn("inset-x-0", LIST_ROW_CORNERS) : "inset-x-3.5")}
          />
        )}
        {/* THE ROW IS OPENING: a 2px bar along its top, drawn over the row's own box (no size, no
            position changes, DESIGN.md §2) while the pane's read is out past the glide's wait. It sits
            at the top because the pane's progress hairline owns the bottom. */}
        {opening && <span aria-hidden="true" className="row-opening pointer-events-none absolute inset-x-3.5 top-0" />}
      </Shell>
    </button>
  );
  if (seenMark === undefined) return card;
  // THE MARK'S REACH sits over the row, in the row's box: a button cannot hold another button. A hold that starts on
  // it is a hold on the row (the row's own long press is passed on; a list that moves rows owns the hold itself).
  return (
    <div data-row-box="" className="relative">
      {card}
      {unseen && (
        <SeenMarkTarget
          pane={agent}
          scope={seenMark.scope}
          onSeen={seenMark.onSeen}
          hold={{
            onPointerDown: hold.onPointerDown,
            onPointerMove: hold.onPointerMove,
            onPointerUp: hold.onPointerUp,
            onPointerLeave: hold.onPointerLeave,
            onPointerCancel: hold.onPointerCancel,
            onContextMenu: hold.onContextMenu,
            onClickCapture: hold.onClickCapture,
          }}
        />
      )}
    </div>
  );
}
