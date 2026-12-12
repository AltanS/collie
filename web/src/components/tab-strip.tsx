import { useRef, useState, type MouseEvent, type ReactNode } from "react";

import { AddButton, type AddButtonSize } from "@/components/ui/add-button";
import {
  STRIP_TAP_TARGET,
  TAB_ROW_ADD_TAP_TARGET_EXPANDED,
  TAB_ROW_ADD_TAP_TARGET_MEDIUM,
} from "@/components/ui/labelled-strip";
import { TabActionsSheet } from "@/components/tab-actions-sheet";
import { sendMove } from "@/components/move-rows";
import { canReorder } from "@/lib/order-move";
import { useOrder } from "@/hooks/use-order";
import { useReorderDrag } from "@/hooks/use-reorder-drag";
import { StatusDot } from "@/components/status-badge";
import { UnseenMark } from "@/components/ui/unseen-mark";
import { useLongPress } from "@/hooks/use-long-press";
import { useRevealActive } from "@/hooks/use-reveal-active";
import { useWidthClass } from "@/hooks/use-width-class";
import { shortcutTarget, type ShortcutTarget } from "@/lib/shortcuts/target";
import { cn } from "@/lib/utils";
import { FOCUS_RING_INSET, HOVER_FILL, TRIGGER_OPEN } from "@/components/ui/button";
import { useTabLook, type TabLook } from "@/lib/tab-look";
import { TRIAGE_STATUS, worstTriage, type TriageKey } from "@/lib/triage";
import { CrossfadeText } from "@/components/ui/crossfade-text";
import { hostKey, tabKey } from "@/lib/hosts";
import { tabCellTitle, type TabTitle } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { statusLabel } from "@/lib/types";
import type { AgentView, TabView } from "@/lib/types";
import { useMuxCapability, useMuxDeclared } from "@/lib/mux-capability";
import { useAmbientHost, useHostWriteBlock } from "@/components/crew-provider";
import type { Scope } from "@/lib/scope";
import { t as translate } from "@/lib/i18n";
import { useLocale } from "@/hooks/use-locale";
import { useShortcutHandler } from "@/hooks/use-shortcut-handler";
import type { WidthClass } from "@/lib/wide-layout";

interface TabStripProps {
  workspaceId: string;
  tabs: TabView[];
  agents: AgentView[];
  /** The machine this space is on — tab ids collide across a crew, so status is counted per host. */
  host?: string;
  /** Selected tab id, or null for "All" (every tab's panes). */
  selected: string | null;
  onSelect: (tabId: string | null) => void;
  onNewTab: (workspaceId: string) => void;
  /**
   * Where the "+" goes on a machine that makes no tab by hand but offers its program's starters (a
   * durable program, M51 spec 08): the New page for that machine. Drawn instead of `onNewTab` only
   * when the machine declares no `createTab` and does declare `starters`. Absent: the "+" hides as
   * it always did.
   */
  onNewStarters?: () => void;
  /** True while this Space's own "+" create is in flight — disables the button and swaps its icon
   *  for a spinner, so a second tap during the round trip is refused rather than silently ignored
   *  (the hook already ignores it; this is the feedback that stops the operator tapping twice). */
  creatingTab?: boolean;
  /** Show the leading "All" tab (home space view); off for the in-pane tab bar. */
  allowAll?: boolean;
  /** Session scope for the long-press tab actions (rename/close); undefined = primary. */
  scope?: Scope;
  /** Drop the long-press write actions when the device isn't authorised (the sheet shows a note). */
  readOnly?: boolean;
  /** A saved copy is on screen: the long-press sheet shows a note in place of rename and close. */
  savedCopy?: boolean;
  /** Revalidate after a rename. Long-press tab actions turn on only when this AND onClosed are set. */
  onRenamed?: () => void;
  /** Refresh/fall back after a close. Enables long-press together with onRenamed. */
  onClosed?: (tabId: string) => void;
  /**
   * A control PINNED to the row's trailing end, outside the scroller — the pane screen's fold
   * chevron, and nothing else so far.
   *
   * It is a slot rather than a named prop because this row must not learn what the pane screen is
   * doing with it. Two things follow from "outside the scroller", and both are the point: it does
   * not scroll away with the tabs (a control you can lose by swiping is not an affordance), and it
   * costs no height at all: it is a 28px square centred in the 30px row, and its hit box is the row
   * itself, 44px wide (`TAB_ROW_SQUARE_TAP_TARGET`), so the control adds no pixel the row was not
   * already spending.
   *
   * The cost, stated: with a trailing control the last tab can no longer scroll clean off the screen
   * edge, because the edge now belongs to the control. That is the `-mx-4 px-4` trick below, and it
   * survives on the LEFT (the first tab still starts on the route's gutter) while the right half is
   * traded for the pin. Passing nothing leaves the row byte-identical to what it always was.
   */
  trailing?: ReactNode;
  /**
   * A cell at the row's LEADING end, inside the scroller, before the first tab: the pane screen's door to its
   * space on the phone (agent-chat.tsx). It scrolls with the tabs, because it belongs to the row they make.
   */
  leading?: ReactNode;
  /** The row's own box, merged last: a large screen's space header seats the row inside its bar. */
  className?: string;
  /**
   * The row is seated in the large screen's space bar (wide-layout.tsx), on the bar's firm lower edge
   * (`--edge-firm`). Both looks stand on that edge: `folder` draws the open tab as a folder of the page
   * colour whose top and sides are the same edge, opening into the page band under the bar; `plain` marks
   * the open tab with a 2px bar of ink on the edge. Every tab but the open one is regular weight.
   */
  bar?: boolean;
}

/** One step of the tab row's size, read off the window's width class. */
interface Step {
  /** The cell: its height (the row's whole height), its minimum width, its padding and its text size. */
  cell: string;
  /** The folder look's padding, which replaces the plain one on both states. */
  folderPx: string;
  /** The tab group's negative margin, the cell's padding cancelled so the first label sits on the gutter. */
  group: string;
  folderGroup: string;
  /** The "+": its box and its reach, which ends on the row's edges at every step. */
  add: AddButtonSize;
  addReach: string;
  /** The "+"'s own box, merged last: the phone draws it as a 44px square, the row's whole height. */
  addBox: string;
  /**
   * Where the folder look keeps its 6px of ground above the tabs. `nav` on the larger steps; on the phone the
   * tab group holds it, so the "+", the fold and the space's door stand in the row's whole 44px beside it.
   */
  folderTop: "nav" | "group";
  /** The folder look's cell, merged after `cell`: on the phone the 44px row less its 6px of ground. */
  folderCell: string;
  /** The folder cell's reach, merged after the base reach: on the phone up over the 6px, so a tab answers 44px. */
  folderReach: string;
}

// THE ROW STEPS UP BY WIDTH CLASS, NEVER BY A CONTINUOUS SCALE (2026-11-07). On a foldable held open
// (about 700px, two columns) the phone's 30px row of 11px type read as "a bit finnicky"; Altan's answer
// was "a bit larger in steps depending on the device width/size. Not totally responsive." So the window's
// width class (ADR 0120, `useWidthClass`) picks one of three fixed sizes, read here, so every tab row on
// screen steps together and no caller passes a size:
//
//   compact   44px cell, 12px text, 44px minimum, 8px padding, 44px "+" (the phone, ADR 0171)
//   medium    36px cell, 12px text, 52px minimum, 8px padding, 28px "+"
//   expanded  40px cell, 13px text, 56px minimum, 10px padding, 32px "+"
//
// The row is as tall as its cell at every step, and the hit box is the drawn cell at every step
// (`before:inset-y-0`): nothing hangs below the row and nothing reaches into the header (the
// scroller's comment says why). The folder look's `px-3` grows the same 2px a step, and each group
// margin is its padding cancelled, so the first label stays on the route's gutter. The scroller's
// `gap-3` does not step. The wide layout's bar is 48px, so the 40px cell (46px under folder) fits.
const STEP = {
  // THE PHONE'S ROW IS 44px (strip-head round, ADR 0171): the tap floor, drawn rather than reached, so no
  // reach hangs over the content below or the header above. The folder look keeps its 6px of ground inside
  // the group (`folderTop`), so the row is 44px in both looks: a 38px folder tab that answers the whole 44.
  compact: {
    cell: "h-11 min-w-11 px-2 text-[12px]",
    folderPx: "px-3",
    group: "-mx-2",
    folderGroup: "-mx-3",
    add: "md",
    addReach: "relative",
    addBox: "size-11 rounded-md",
    folderTop: "group",
    folderCell: "h-9.5",
    folderReach: "before:-top-1.5",
  },
  medium: {
    cell: "h-9 min-w-13 px-2 text-[12px]",
    folderPx: "px-3.5",
    group: "-mx-2",
    folderGroup: "-mx-3.5",
    add: "sm",
    addReach: TAB_ROW_ADD_TAP_TARGET_MEDIUM,
    addBox: "",
    folderTop: "nav",
    folderCell: "",
    folderReach: "",
  },
  expanded: {
    cell: "h-10 min-w-14 px-2.5 text-[13px]",
    folderPx: "px-4",
    group: "-mx-2.5",
    folderGroup: "-mx-4",
    add: "md",
    addReach: TAB_ROW_ADD_TAP_TARGET_EXPANDED,
    addBox: "",
    folderTop: "nav",
    folderCell: "",
    folderReach: "",
  },
} as const satisfies Record<WidthClass, Step>;

// The selected space's tabs, drawn as PLAIN CELLS on the composer's chrome ground — not the
// file-folder kind this row used to draw.
//
// The folder illusion is gone. It drew a full-width baseline rule under the whole row, bordered the
// active tab on three sides and covered the baseline under it with an absolutely-positioned strip so
// the tab and the content below read as one continuous piece. On a phone that geometry read as clutter
// rather than as a drawer: Altan, on the compact row this became, "the top tabs area has a lot of
// weird lines now" — and the call was not to tune the lines but to drop them. "Completely remove
// horizontal borders and just have vertical ones for tab items."
//
// THE FOLDER LOOK IS A THEME'S CHOICE, NOT THE DEFAULT (surface word `tabs`, lib/tab-look.ts). Under
// `tabs: folder` the open tab is drawn as a folder tab after all, and the paragraphs below describe
// the PLAIN look, which is what every theme gets that does not ask. The folder is the plain row plus:
// one 1px `rule` line under the whole row (an inset shadow of the nav, so nothing hangs below it and
// the scroller's clip never meets it); an open tab filled with the page colour (`bg-background`),
// so it joins the pane row under it, with a 1px `rule` line on each side, a 2px top edge in the
// theme's `tab-active` colour (an inset shadow, so the hit box and the label do not move) and no
// line below, so its fill covers the row's rule; the label stays semibold ink. Every other tab keeps
// the plain look; it carries the same transparent side borders as the open one, so a selection moves
// nothing, and `StableLabel` still holds the label's width. The row is exactly as tall as before.
//
// So this row now draws NO horizontal rule of its own, top or bottom, on the `<nav>` or on the
// scroller inside it. It sits on the composer's own chrome ground (`bg-chrome`) rather than on a
// ground of its own, the same fill the header above and the input row below both stand on, so the
// row reads as part of that block rather than as a bordered strip laid over it. A HEADER above this
// row keeps its own bottom rule where one exists; that boundary belongs to the header, not to this
// component, and is unaffected by anything here.
//
// THIS ROW DRAWS NO HAIRLINE AT ALL, NOT EVEN A VERTICAL ONE. The vertical `divide-x divide-border`
// between adjacent tabs is gone: Altan, on the phone, past the horizontal-rule fix above, "the
// border left is weird, I'd prefer a full border on the item" — a `divide-x` seam sits on ONE side
// of whichever tab happens to be next to it, which reads as a stray border stuck to that tab's edge
// rather than as a boundary between two. A group with nothing dividing it needs a real gap instead,
// so adjacent inactive tabs (both plain, both on the row's own ground) stay legible as separate
// cells. The gap is now 12px of visible air between two labels, bought as each tab's own `px-1.5`
// rather than as a flex `gap`, so the hit boxes of two neighbours touch instead of leaving a 12px
// dead strip between them.
//
// THE OPEN TAB IS MARKED BY INK AND WEIGHT, AND BY NOTHING ELSE (option 3 of the 2026-09-23 top-bar
// deck). It has been an inverted pill, then a 2px underline in full ink; both cost height, and the
// underline with its padding made this row 44px of a phone screen for one line of 11px type. Altan
// picked the variant with no mark at all: the open tab is `text-foreground font-semibold`, every
// other tab `text-muted-foreground font-medium`, and no cell draws a fill, a border, a bar or a
// radius. The row is 30px, the tab's own drawn height. The weight change would re-flow the row on a
// selection (a semibold label is wider), so every label reserves its semibold width with an
// invisible copy of itself (`StableLabel` below): the row keeps one width per tab in both states.
// The dashed desktop-focus ring is still gone (see the cell's own comment on why).
//
// A CELL NAMES WHAT THE HEADER NAMES (lib/pane-name.ts § tabCellTitle). A one-pane tab reads its
// pane's name — `plumbing`, the same word the pane header shows — not the tab's own label, so the
// open cell and the header agree. The tab label stays for a tab that is a real group. And no brand
// tile: the header already carries the agent's mark once, and a tile on every cell repeated it four
// times across the row, which is what made the belt read as a list of agents rather than as a row of
// tabs. The status dot stays; it is the one fact the eye scans the whole row for.
//
// This row draws no name. The shape announces itself — that is the operator's reason for choosing
// it — so `LabelledStrip` is gone from here and the structure it provided lives inline: the <nav>,
// the accessible name (now an `aria-label`, since there is no visible word to point at), and the
// `-mx-4 px-4` that lets the last tab scroll clean off the screen while the first still starts on
// the route's 16px gutter. Spaces and Panes keep the primitive and keep their labels.
export function TabStrip({
  workspaceId,
  tabs,
  agents,
  host,
  selected,
  onSelect,
  onNewTab,
  onNewStarters,
  creatingTab = false,
  allowAll = true,
  scope,
  readOnly,
  savedCopy,
  onRenamed,
  onClosed,
  trailing,
  leading,
  className,
  bar = false,
}: TabStripProps) {
  useLocale();
  const tabFirst = useTabNameFirst();
  const look = useTabLook();
  const widthClass = useWidthClass();
  const step = STEP[widthClass];
  // THE CLEAR TYPE (ADR 0171): in the large screen's bar and in the phone's 44px row, every tab but the open one is
  // regular weight in the muted ink, the resting rings are at full stroke, and the plain look's open tab has its bar
  // of ink. Only the bar puts the folder tab on the firm edge; the phone's folder keeps its theme's `tab-active`.
  const clear = bar || widthClass === "compact";
  const [sheetTab, setSheetTab] = useState<TabView | null>(null);
  // How the sheet opens: on its list (a hold), or on the view the Actions palette named (ADR 0165).
  const [sheetDoor, setSheetDoor] = useState<"list" | "rename" | "close">("list");
  // The tab whose tap opened the sheet, for a menu beside it on a wide window; null for a hold or the palette.
  const sheetAnchor = useRef<HTMLElement | null>(null);
  const openSheet = (tab: TabView, door: "list" | "rename" | "close", trigger: HTMLElement | null = null) => {
    sheetAnchor.current = trigger;
    setSheetDoor(door);
    setSheetTab(tab);
  };
  // Asked of the machine these tabs live on (M22/03); absent scope is the lead, as everywhere.
  const newTab = useMuxCapability("createTab", scope);
  const startersOpen = useMuxDeclared("starters", scope) && onNewStarters !== undefined;
  // Actions need both callbacks wired (revalidate on rename, fall back on close); without them the
  // tabs stay plain tap-to-switch — long-press is inert.
  const actionsEnabled = !!onRenamed && !!onClosed;
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Keyed on `selected` (not `workspaceId`): a many-tab strip must reveal the active tab on mount
  // AND every time the operator switches tabs, and `selected` is the value that changes on a switch.
  // With `trailing` this is the pane screen's row, which remounts for every pane it opens; the memory
  // key keeps the row where it stood, so a tapped tab stays under the finger.
  useRevealActive(scrollerRef, selected, `tabs:${trailing ? "pane" : "space"}:${host ?? ""}:${workspaceId}`);

  // Tab status is computed over THIS machine's panes only: tab ids (`w1:t1`) collide across a crew
  // exactly as pane and workspace ids do, so an unfiltered merged list would paint a peer's blocked
  // agent onto the lead's tab. Solo panes are untagged and `host` is undefined — same set as before.
  const here = agents.filter((a) => hostKey(a) === (host ?? ""));
  const wsTabs = tabs.filter((t) => t.workspaceId === workspaceId);
  // ── The keyboard (M108): the same acts the row's tabs and its "+" make, for the space you are in.
  // Not on the space page's row, which has an "All" and no tab of its own to step from. The "+" is
  // offered only where it is drawn, so a multiplexer that makes no tab by hand gets no `new_tab`.
  const at = wsTabs.findIndex((tab) => tab.tabId === selected);
  const toTabAt = (to: number) => {
    const tab = wsTabs[to];
    if (tab !== undefined && tab.tabId !== selected) onSelect(tab.tabId);
  };
  const canStep = !allowAll && at >= 0 && wsTabs.length > 1;
  const canAdd = !allowAll && !creatingTab && (newTab.capable || startersOpen);
  useShortcutHandler("new_tab", canAdd ? () => (newTab.capable ? onNewTab(workspaceId) : onNewStarters?.()) : undefined);
  useShortcutHandler("previous_tab", canStep ? () => toTabAt((at - 1 + wsTabs.length) % wsTabs.length) : undefined);
  useShortcutHandler("next_tab", canStep ? () => toTabAt((at + 1) % wsTabs.length) : undefined);
  useShortcutHandler("switch_tab", allowAll ? undefined : (index) => (index === undefined ? undefined : toTabAt(index - 1)));
  // The open tab's Rename and Close, the Actions palette's (ADR 0165): the sheet a hold on the tab opens,
  // on its rename view, or with Close tab armed. Only where the strip offers that sheet, for the tab open
  // here, on a device and a machine that may write, and on a multiplexer that does it.
  const openTab = allowAll ? undefined : wsTabs[at];
  const tabHost = useAmbientHost(scope?.host);
  const tabHostBlock = useHostWriteBlock(tabHost);
  const tabWrites = actionsEnabled && readOnly !== true && savedCopy !== true && tabHostBlock === undefined;
  const canRenameTab = useMuxCapability("renameTab", scope).capable;
  const canCloseTab = useMuxCapability("closeTab", scope).capable;
  useShortcutHandler("rename_tab", openTab !== undefined && tabWrites && canRenameTab ? () => openSheet(openTab, "rename") : undefined);
  useShortcutHandler("close_tab", openTab !== undefined && tabWrites && canCloseTab ? () => openSheet(openTab, "close") : undefined);
  // HOLD, THEN DRAG a tab to another place in the row (ADR 0202): where the tab's machine takes `POST /api/order`,
  // and where this device may write. The Move entries of the tab's menu do the same without a drag.
  const order = useOrder(tabHost);
  const tabIds = wsTabs.map((tab) => tab.tabId);
  const reorder = useReorderDrag({
    axis: "x",
    enabled: canReorder({ route: order, writable: tabWrites }) && wsTabs.length > 1,
    scroller: () => scrollerRef.current,
    onMove: (id, before) => sendMove({ level: "tab", id, before }, scope, onRenamed),
    // The tab's menu opens at the lift of a still hold (hooks/use-row-hold.ts), the sheet a hold has always opened.
    onMenu: (id) => {
      const tab = wsTabs.find((x) => x.tabId === id);
      if (tab !== undefined && actionsEnabled) openSheet(tab, "list");
    },
  });

  if (wsTabs.length === 0) return null;

  return (
    <>
      <nav
        // The row's accessible name, which used to come from the visible word via aria-labelledby.
        // The word is gone; the name is not. A row of buttons with no name is an unnamed run of
        // buttons to a screen reader, which is the fault LabelledStrip was written to fix.
        aria-label={translate("space.tabStrip.title")}
        // shrink-0: this is a child of a `flex-1 flex-col` scroller, so without it the row shrinks
        // while its tabs overflow and the row below paints over them.
        // bg-chrome: the row's own ground — see the header comment above for why this replaces the
        // baseline rule the folder shape used to draw. No border-t and no border-b: this row draws no
        // horizontal rule of its own, and a header above it keeps whatever rule it already had.
        // `flex items-stretch` only when something is pinned to the trailing end; otherwise a
        // `flow-root` block.
        // Under the folder look the row also carries ONE 1px `rule` line along its bottom edge, an
        // inset shadow and not a border: the open tab fills the last pixel row and paints over it,
        // which a border (outside the scroller's clip) could not be covered from inside.
        className={cn(
          "shrink-0 bg-chrome px-4",
          trailing ? "flex items-stretch" : "flow-root",
          // Under `folder` the row keeps 6px of its own ground above the tabs, so the open tab rises out of
          // the row instead of touching the header's bottom line.
          look === "folder" && cn(step.folderTop === "nav" && "pt-1.5", bar ? "shadow-[inset_0_calc(var(--surface-border-width)*-1)_0_0_var(--edge-firm)]" : "shadow-[inset_0_-1px_0_0_var(--rule)]"),
          className,
        )}
      >
        <div
          ref={scrollerRef}
          // -mx-4 px-4: the gutter moves onto the scroller and is cancelled by the negative margin,
          // so the last tab scrolls clean off the screen edge while the first still starts on the
          // route's 16px gutter. The two halves are ONE number and must move together.
          //
          // NOTHING HANGS BELOW THE ROW. A tab draws the row's whole height (44px on a phone since ADR 0171, 36 and
          // 40 at the larger width classes, STEP above), and its hit box is that height (and at
          // least 44px wide: `min-w-11` on a phone). The tap floor used to hang 14px below the row
          // (`pb-3.5 -mb-3.5` here, `before:-bottom-3.5 before:z-[1]` on the tab) to reach 44px
          // tall. That 14px lay over the first lines of whatever came next, the chat or the terminal
          // mirror, and took the tap off a file-path link standing there: measured 2026-10-07 at
          // 412x915, `elementFromPoint` over a link 1px under the row returned the tab's button for
          // 13 of the link's 20px. A content link must win every tap inside the content area, so
          // the floor gave way, and 30px stayed past WCAG 2.5.8's 24px. The alternative was a
          // 44px row, 14px of phone screen the operator already asked back. ADR 0171 took that alternative: the
          // phone's row is the 44px floor, drawn, with no reach, and the header above lost nothing. It cannot go UP
          // either: the header above is a sticky `z-20` bar with 44px buttons of its own.
          //
          // The pane row under this one (when the tab holds several panes) is a plain neighbour
          // now, not a rival: the two rows' hit boxes meet on their shared edge and never overlap.
          className={cn(
            "flex items-center gap-3 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            // With a pinned control the right half of the edge-to-edge trick is spent on it: the
            // scroller becomes the flex row's growing child, keeps the LEFT gutter cancellation so
            // the first tab still starts on the route's 16px, and stops at the control instead of at
            // the screen. `min-w-0` is what lets it actually shrink rather than push the control off.
            trailing ? "-ml-4 min-w-0 flex-1 pl-4 pr-3" : "-mx-4 px-4",
          )}
        >
          {/* THE TAB GROUP: every tab cell, separated by air rather than a hairline, no `divide-x`
              any more (the header comment above says why). The air is each tab's own `px-1.5`, so
              the group itself has no gap, and `-mx-1.5` pulls the first LABEL back onto the route's
              16px gutter that the first tab's padding would otherwise push it off. It is its own flex
              child of the scroller so the "+" button, a sibling outside this group, keeps the
              scroller's own `gap-3` from the group: the "+" reaches 10px sideways, and 12px of gap
              keeps that reach off the last tab's label (TAB_ROW_ADD_TAP_TARGET has the numbers). */}
          {leading}
          <div {...reorder} data-order-axis="x" className={cn("flex shrink-0 items-stretch", look === "folder" ? step.folderGroup : step.group, look === "folder" && step.folderTop === "group" && "self-stretch pt-1.5")}>
            {allowAll && (
              <Tab
                look={look}
                bar={bar}
                clear={clear}
                step={step}
                label={translate("space.tabStrip.all")}
                active={selected === null}
                onClick={() => onSelect(null)}
              />
            )}
            {wsTabs.map((t) => {
              const inTab = here.filter((a) => a.tabId === t.tabId);
              const visibleInTab = inTab.filter((a) => !a.unpaned);
              return (
              <Tab
                key={t.tabId}
                look={look}
                bar={bar}
                clear={clear}
                step={step}
                label={t.label}
                orderKey={t.tabId}
                // The tab's number is its key (`prefix+1..9`): the tabs past the ninth have none.
                target={wsTabs.indexOf(t) < 9 ? shortcutTarget("switch_tab", { index: wsTabs.indexOf(t) + 1 }) : undefined}
                title={tabCellTitle(t.label, visibleInTab, { tabNameFirst: tabFirst })}
                fade={tabKey(host, t.tabId)}
                active={selected === t.tabId}
                // What's actually going on in there — blocked / ready / working / idle — instead of a
                // dot that only ever appeared for blocked and left every other state unreadable.
                status={worstTriage(inTab)}
                onClick={() => onSelect(t.tabId)}
                // Long-press (and a tap on the already-active tab) opens the actions sheet — only when
                // the parent wired the actions; otherwise the tabs stay plain tap-to-switch.
                onLongPress={actionsEnabled ? () => openSheet(t, "list") : undefined}
                onTapActive={actionsEnabled ? (trigger) => openSheet(t, "list", trigger) : undefined}
                // The menu is open on this tab: a hold opens the same sheet, so the tab shows it on every width.
                menuOpen={sheetTab?.tabId === t.tabId}
              />
              );
            })}
          </div>
          {/* HIDE, don't explain (M10/06). A "+" at the end of the tab row is an affordance, not a
              promise: nobody arrives at Collie needing to know why a particular multiplexer will not
              open a tab, the way they arrive needing to know where their agent's history went. Every
              adapter shipped today declares `createTab`, so this hides on none of them — it asks
              anyway, because the alternative is a fourth adapter discovering the answer by 500ing. */}
          {(newTab.capable || startersOpen) && (
            // The bare glyph in a 24px box (`xs`, `face="bare"`), 30x44 hit. No ring: in this row, beside a
            // folder tab's card and the ringless fold chevron, the dashed circle read as a placeholder, and
            // a 28px ring sat on the folder row's bottom rule. Centred in the 30px row the box keeps 3px of
            // air above and below, level with the labels. The hit is TAB_ROW_ADD_TAP_TARGET's: the row's own
            // 30px, and 10px out on each side of the box, where it is last in the row. It does not reach
            // below the row (the scroller's comment says why).
            // At the larger width classes the box and its reach step up with the row (STEP above):
            // 28px in the 36px row, 32px in the 40px one, each still 44px wide and on the row's edges.
            <AddButton
              size={step.add}
              face="bare"
              reach={step.addReach}
              label={translate("space.tabStrip.new.aria")}
              target={shortcutTarget("new_tab")}
              busy={creatingTab}
              onClick={() => (newTab.capable ? onNewTab(workspaceId) : onNewStarters?.())}
              // Under `folder` the group's `-mx-3` cancels the tab's `px-3`, so the last tab's CARD
              // (its side rule, when it is the open one) ends exactly where the scroller's 12px gap
              // would start, and the "+" touched it. `ml-3` adds the 12px back, the same air a
              // folder tab leaves from its card to the next label. Plain draws no card: its `-mx-1.5`
              // leaves the 12px between two labels already.
              className={cn(look === "folder" && "ml-3", step.addBox)}
            />
          )}
        </div>
        {/* The pinned slot. `self-center`: whatever stands here is a control beside the tabs, not a
            tab, so it centres in the 30px row. It sits outside the scroller, so nothing clips its
            reach; the caller gives it TAB_ROW_SQUARE_TAP_TARGET so it answers the same 44px the
            "+" does. */}
        {trailing !== undefined && (
          <div className="flex shrink-0 self-center pl-1.5">{trailing}</div>
        )}
      </nav>

      {actionsEnabled && (
        <TabActionsSheet
          open={sheetTab !== null}
          onClose={() => setSheetTab(null)}
          tab={sheetTab}
          scope={scope}
          readOnly={readOnly}
          savedCopy={savedCopy}
          onRenamed={onRenamed}
          onClosed={onClosed}
          openInRename={sheetDoor === "rename"}
          armCloseOnOpen={sheetDoor === "close"}
          anchor={sheetAnchor}
          siblings={tabIds}
        />
      )}
    </>
  );
}

interface TabProps {
  /** The theme's tab look (lib/tab-look.ts): `plain` is today's row, `folder` draws the open tab as a folder tab. */
  look: TabLook;
  /** Seated in the large screen's space bar ({@link TabStripProps.bar}). */
  bar: boolean;
  /** The clear type: regular weight off the open tab, full-stroke rings, the plain open tab's bar of ink. */
  clear: boolean;
  /** The row's size at this width class (STEP above). */
  step: Step;
  /** The tab's raw label — the spoken fallback when the cell has no title to draw. */
  label: string;
  /** What the cell says ({@link tabCellTitle}); the "All" cell passes its word as a plain title. */
  title?: TabTitle | null;
  /** The tab's identity ({@link tabKey}): a rename of this tab fades its words in ({@link CrossfadeText}). */
  fade?: string;
  /** The shortcut that goes to this tab (`shortcutTarget`), for the key hint the prefix shows on it. */
  target?: ShortcutTarget;
  active: boolean;
  /**
   * The most urgent thing happening inside this tab ({@link worstTriage}) — drawn as a leading dot
   * in the same palette the herd list uses. Omit (or pass null) when the tab holds no agent at all:
   * that's not the same as idle, and a resting dot would claim otherwise.
   */
  status?: TriageKey | null;
  onClick: () => void;
  /** Long-press (or right-click / Android contextmenu) opens actions. Inert when unset. */
  onLongPress?: () => void;
  /** A plain tap when the tab is already `active` — opens actions instead of a no-op re-select. Gets the
   *  tab's own button, for a menu beside it. */
  onTapActive?: (trigger: HTMLElement) => void;
  /** The menu {@link onTapActive} opens is open: `aria-expanded` and the shared open look (`TRIGGER_OPEN`). */
  menuOpen?: boolean;
  /** The tab's id for the drag that moves it (hooks/use-reorder-drag.ts); absent on the "All" cell. */
  orderKey?: string;
}

// One plain tab cell.
function Tab({
  look,
  bar,
  clear,
  step,
  label,
  title: titleProp,
  fade,
  target,
  active,
  status,
  onClick,
  onLongPress,
  onTapActive,
  menuOpen = false,
  orderKey,
}: TabProps) {
  // The open tab opens a menu when it is wired for one: it alone answers hover and the open look.
  const opensMenu = active && onTapActive !== undefined;
  const longPress = useLongPress(onLongPress);
  // A cell given no title (the "All" cell) says its label, plainly.
  const title: TabTitle | null = titleProp === undefined ? { text: label, positional: false } : titleProp;
  // The title is decided by the caller (lib/pane-name.ts § tabCellTitle): a one-pane tab's pane
  // name, else the tab's own name, else its POSITION in the lighter ink — `tab 2`, the same words
  // every other surface gives a tab the multiplexer only numbered. Only a tab with no label at all
  // (no name, no digit) falls to the dot: it keeps its status dot, the one fact about it that is
  // real. The label is still the button's accessible name then, because a screen reader has no row
  // to look at and a word beats a glyph it cannot speak.

  // A long-press already suppresses the ensuing click (via longPress.onClickCapture), so this only
  // ever sees a genuine tap. Tapping the already-active tab opens actions rather than a dead
  // re-select.
  function handleClick(e: MouseEvent<HTMLButtonElement>) {
    if (active && onTapActive) {
      onTapActive(e.currentTarget);
      return;
    }
    onClick();
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      {...target}
      {...longPress}
      data-order-key={orderKey}
      // Not role="tab". These do not swap a panel in place — they navigate: on the space route the
      // selection is the route's own tab filter, and in the pane view a tap goes to another pane's
      // URL. `role="tablist"` would promise arrow-key roving over panels that are not there and
      // would fight the surrounding <nav>. A nav with aria-current is what this actually is, and it
      // is what the space and pane strips already say.
      aria-current={active ? "true" : undefined}
      aria-haspopup={opensMenu ? "dialog" : undefined}
      aria-expanded={opensMenu ? menuOpen : undefined}
      className={cn(
        // select-none + -webkit-touch-callout:none stop iOS Safari's selection loupe / touch
        // callout, whose native long-press gesture otherwise fires pointercancel and kills the hold
        // timer.
        //
        // NO BOX AT ALL, IN EITHER STATE. No border, no fill, no radius, no underline: the open tab
        // differs from the rest only by ink and weight (the header comment above has the history).
        // So there is no border-box to reserve and no C1 trick to keep; the one thing a selection
        // could still move is the label's WIDTH, because semibold is wider than medium, and
        // `StableLabel` below holds that still.
        //
        // COMPACT (until ADR 0171, now `h-11` and 12px, STEP above): `h-7.5` drew a 30px tab, the row's whole height, and `text-[11px]` the size of
        // the header's path line. The hit box is not this box: `before:inset-y-0` overrides
        // STRIP_TAP_TARGET's symmetric 7px, so the reach is exactly the 30px row, never below it
        // (the scroller's comment says why). The tab has no border, so the inset resolves against
        // the drawn edge and needs no extra pixel the way a bordered pill's does.
        STRIP_TAP_TARGET,
        // LARGER WINDOWS: `step.cell` is that compact box, or the medium or expanded one (STEP above).
        // The hit box rule is the same at every step: `before:inset-y-0`, the drawn height.
        step.cell,
        "relative flex shrink-0 select-none items-center justify-center gap-1.5 [-webkit-touch-callout:none] whitespace-nowrap transition-colors before:inset-y-0",
        FOCUS_RING_INSET,
        // The open look and the hover are fills: the plain cell has no corner of its own, so the one that opens a menu takes the house one (the folder tab keeps its own).
        // In the bar the plain open tab keeps square ends, so its mark of ink is a straight bar on the edge.
        opensMenu && look === "plain" && !clear && "rounded-md",
        // INK AND WEIGHT ARE THE ONLY MARK. Full ink and semibold for the open tab; the muted ink
        // and medium weight for every other, with the full ink as the hover answer on a device that
        // has one. Two exceptions paint a fill, and only while they last: the open tab answers a pointer
        // with the accent fill when a tap on it opens a menu, and wears the shared open look while that
        // menu stands (TRIGGER_OPEN below). Neither changes the box.
        active
          ? cn("font-semibold text-foreground", opensMenu && HOVER_FILL)
          : clear
            ? // THE BAR (strip-head round, 2026-11-21): every other tab is regular weight in the muted ink, which holds
              // 4.5:1 on the recess of every bundled theme, and a pointer lays a state layer of ink over it (10% of
              // the theme's own foreground, so it reads on a light recess and a dark one alike).
              "font-normal text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
            : "font-medium text-muted-foreground hover:text-foreground",
        // THE PLAIN LOOK IN THE BAR: the open tab stands on the bar's firm edge with a 2px bar of the theme's ink,
        // as wide as the tab, square ends. An inset shadow, so the box and the label do not move.
        clear && look === "plain" && active && "shadow-[inset_0_-2px_0_0_var(--foreground)]",
        // The focus ring 2px clear of the tab's own edge: the folder tab's top and sides and the plain tab's bar of
        // ink are 1 to 2px of the firm edge or of full ink, and a ring laid against them measured 1.0:1 on that side
        // (e2e/themes, R5). The offset is the ring's outer edge, so -6px draws it 4 to 6px inside.
        clear && "focus-visible:-outline-offset-6",
        // THE FOLDER LOOK (`tabs: folder`). Both states carry the same 1px side borders, so the
        // box is one size and only the paint changes; the open tab paints them in `rule`, fills with
        // the page colour and wears the 2px `tab-active` edge as an inset shadow (no top border, so
        // the 30px hit box and the label's centre stay where they are). `rounded-t-sm` is the
        // theme's own step. No bottom border: the fill reaches the row's last pixel row and covers
        // the nav's rule there.
        look === "folder" &&
          (active
            ? bar
              ? // THE FOLDER IN THE BAR: the page colour, and the bar's firm edge on its top and its sides, so the
                // tab and the page band under the bar are one surface inside one line in every theme.
                cn("rounded-t-sm border-x-[1px] border-x-edge-firm bg-background shadow-[inset_0_2px_0_0_var(--edge-firm)]", step.folderPx)
              : cn("rounded-t-sm border-x-[1px] border-x-rule bg-background shadow-[inset_0_2px_0_0_var(--tab-active)]", step.folderPx)
            : cn("border-x-[1px] border-x-transparent", step.folderPx)),
        // On the phone the folder cell is the row less its 6px of ground, and its reach rises over that ground.
        look === "folder" && cn(step.folderCell, step.folderReach),
        // Last, so the open look wins over the folder tab's page fill and over hover.
        opensMenu && TRIGGER_OPEN,
        // NO DESKTOP-FOCUS RING. `TabView.focused` (the tab the desktop TUI is looking at) used to
        // paint a dashed outline on its cell. On the phone that read as a second selection beside the
        // solid pill, and the phone's reader does not care where the desktop is looking. It is gone;
        // the open tab's border is the only box any cell draws.
      )}
    >
      {status === "ready" && <UnseenMark className="size-2.5" />}
      {status && status !== "ready" && (
        <>
          {/* A hollow resting dot is filled with the surface it sits ON, and every tab, open or
              not, sits on the row's bare chrome ground: no cell draws a fill of its own. */}
          <StatusDot
            status={TRIAGE_STATUS[status]}
            surface={look === "folder" && active ? "bg-background" : "bg-chrome"}
            // In the bar: the 12px box a shape needs, and a resting ring at full strength (one mark per tab).
            full={clear}
            className={clear ? "size-3" : "size-2.5"}
          />
          {/* The mark is a shape and a colour; say it in words for screen readers. */}
          <span className="sr-only">{statusLabel(TRIAGE_STATUS[status])}</span>
        </>
      )}
      {title === null ? (
        <>
          {/* `bg-current`, so the dot takes the tab's own text colour in both states and nothing has
              to be themed twice. 4px, the smallest mark the row already uses. Only an EMPTY label
              falls here now — a numbered one reads its position instead, below. */}
          <span aria-hidden="true" className="size-1 shrink-0 rounded-full bg-current opacity-50" />
          <span className="sr-only">{label}</span>
        </>
      ) : title.positional ? (
        // The tab's position, a step lighter than a name someone chose so it never reads as one:
        // an inactive position is a step lighter than an inactive name. The
        // open one takes the full ink like any open tab, because ink is half of the only mark.
        // In the bar the muted ink itself, the lightest ink that holds 4.5:1 there; the regular weight already
        // sets a position apart from the open tab.
        <StableLabel className={active || clear ? undefined : "text-muted-foreground/70"}>{title.text}</StableLabel>
      ) : (
        <StableLabel fade={fade}>{title.text}</StableLabel>
      )}
    </button>
  );
}

// A label that is as wide in medium as in semibold, so opening a tab never re-flows the row (Rule
// E). Two copies share one grid cell: the invisible one is always semibold and sets the cell's
// width, the visible one takes the tab's own weight and is centred over it. The copy is
// `aria-hidden`, so the button's accessible name is the label once, not twice.
// `fade` is the tab's identity: given, a rename crossfades the visible copy (the invisible one takes
// the new width at once).
function StableLabel({ children, className, fade }: { children: string; className?: string; fade?: string }) {
  return (
    <span className={cn("grid justify-items-center", className)}>
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-semibold">
        {children}
      </span>
      <span className="col-start-1 row-start-1">
        {fade === undefined ? children : <CrossfadeText text={children} identity={fade} />}
      </span>
    </span>
  );
}
