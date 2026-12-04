import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";

import { isConnecting } from "@/lib/connection";
import { useNav } from "@/hooks/use-nav";
import { t } from "@/lib/i18n";
import { shortcutTarget } from "@/lib/shortcuts/target";
import { cn } from "@/lib/utils";
import { useLocale } from "@/hooks/use-locale";
import { useMuxLogo, useMuxName } from "@/lib/mux-capability";
import { useConnectionLost, useConnectionTrouble } from "@/hooks/use-connection-lost";
import { useLoadingStalled } from "@/hooks/use-loading-stalled";
import { useOnline } from "@/hooks/use-online";
import { homePath, resolveHomeScope, settingsPath } from "@/lib/nav";
import { requestBundleFocus, useBundleApply } from "@/lib/bundle-apply";
import { useReconnected } from "@/lib/reconnected";
import { useOptionalRootData } from "@/lib/route-data";
import { releaseOffered } from "@/lib/update-ribbon";
import { CollieHome, type MarkTarget } from "@/components/collie-home";
import { AlphaBar } from "@/components/alpha-bar";
import { Collapse } from "@/components/ui/collapse";
import { SectionLabel } from "@/components/ui/section-label";
import type { BridgeStatus } from "@/lib/types";
import type { Scope } from "@/lib/scope";
import { Icon } from "@/components/icons/icon";
import { NAV_EDGE, RECESS_ACCENT } from "@/components/ui/nav-edge";

/** What a route claims about the SHAPE of the shared row, as opposed to the content it portals into
 *  it. These are the three things the shell itself has to draw differently, and every one of them is
 *  a primitive — which is what makes the claim safe to hold in state: `setClaim` bails out when the
 *  incoming value is equal, so a route re-rendering ten times a second never re-renders the header. */
interface HeaderClaim {
  /** Show the stacked identity beside the mark: the "Collie" brand line over the "on <mux>" line. */
  wordmark: boolean;
  /** `column` = the header is as wide as the route's own `max-w-screen-sm` content column (640px),
   *  which is what the dashboard, space, Settings, Crew and Updates screens have always been;
   *  `wide` = a LADDER rather than one number: 768px from `md`, then 1024, 1280 and 1400px at `lg`,
   *  `xl` and `2xl`, which is what the pane and history screens claim — they were `full` until
   *  landscape on a tablet showed what that costs, then flat at 768px until a desktop showed what
   *  THAT costs (#166); `full` = edge to edge, the default, which the unclaimed shell and any route
   *  that names no width get. Invisible on a portrait phone, where the viewport is narrower than
   *  either column; on a desktop it is the difference between a 640px rule under the header and a
   *  1400px one, so it is a real property of the route and not a default.
   *
   *  The pane pair grow and the other five do not, because what sits under the pane pair is a
   *  terminal mirror with a column count of its own: a 640px column minus its 16px gutters clips an
   *  80-column mirror, and a 768px one clips a 120-column mirror. A dashboard row has no such
   *  number. AgentChat's wrapper carries the measurement and the same four classes; the two must
   *  not drift, or the header and the mirror stop sharing a right edge.
   *
   *  A NUMBER is a column of exactly that many px, centred: the dashboard on a large screen, whose grid of
   *  Spaces sets its own width (`lib/wide-dashboard.ts`, ADR 0158). */
  width: "column" | "wide" | "full" | number;
  /** The route has taken the whole row (Settings, Crew, and either find bar). The shell then draws
   *  no mark, no caption and no slots — see `RouteHeader`. */
  override: boolean;
  /** The route wants the row GONE, not merely empty — the pane's zen mode, and nothing else today.
   *
   *  It is a claim rather than a prop for the same reason the other three are: the shell owns the
   *  `<header>` element, so only the shell can stop drawing it, and the route that wants it gone is
   *  mounted below it. The element itself STAYS, with its reserved rule and with whatever safe-area
   *  inset it is currently holding (see the class list); the
   *  row inside it leaves through `Collapse` — DESIGN.md §1's only sanctioned way an in-flow surface
   *  arrives or leaves, and §2's reason for not tearing 60px out of the top of the page in one frame.
   *  Keeping the inset is deliberate: the notch is not screen a mirror could use anyway, and a route
   *  that took the inset over would double it against the header's own the moment the row came back. */
  hidden: boolean;
  /** An agent is starting on this screen: the mark turns with most of its beads in the info colour
   *  (`CollieHome`'s `starting`). A claim, not a prop on the mark, because the shell owns the mark. */
  starting: boolean;
  /** The large-screen dashboard (ADR 0158, addendum 2026-11-21): the bar spans the window on the navigation's
   *  recess with the `NAV_EDGE` under it, and only its ROW keeps the numeric `width`, so the mark stays over the
   *  grid's first column. The row is 48px, the pane view's top strip, so the top edge does not move between the
   *  dashboard and a pane, and the mark is drawn at {@link NAV_MARK_PX}, the sidebar head's size. */
  span: boolean;
}

// What a route gets when no route has claimed the row: the bare shell. This is the FORGOT case, and
// it is deliberately benign rather than empty — the mark, the strip, the rule and the 60px floor are
// all the shell's own, so a route that renders no <RouteHeader/> at all still gets a real header of
// the right height. The one thing it cannot get wrong is the thing the operator was looking at.
const UNCLAIMED: HeaderClaim = { wordmark: false, width: "full", override: false, hidden: false, starting: false, span: false };

function sameClaim(a: HeaderClaim, b: HeaderClaim): boolean {
  return (
    a.wordmark === b.wordmark &&
    a.width === b.width &&
    a.override === b.override &&
    a.hidden === b.hidden &&
    a.starting === b.starting &&
    a.span === b.span
  );
}

/** The wiring `RouteHeader` needs to reach the one shell: the three portal hosts, the claim setter,
 *  and the ref the mark's tap is dispatched through. */
interface HeaderSlots {
  center: HTMLElement | null;
  right: HTMLElement | null;
  override: HTMLElement | null;
  /** The header's lower edge: a box over its last 2px, for a route's bar that adds no height (`RouteHeader`'s `edge`). */
  edge: HTMLElement | null;
  /** Set by the route that currently owns the row; read (never subscribed to) by the shell's mark.
   *  A ref and not state because `onHome` is a fresh closure on every route render and nothing about
   *  the header RENDERS differently for it — putting it in the claim would churn the shell once per
   *  route render for a value only a click ever reads. */
  home: RefObject<{ owner: string; fn?: () => void } | null>;
  claim: (owner: string, claim: HeaderClaim) => void;
  release: (owner: string) => void;
}

const HeaderSlotContext = createContext<HeaderSlots | null>(null);

/** The Collie mark's drawing on the large screen's navigation rows, in px: the pane view's sidebar head and the
 *  dashboard's spanned header. Its tap box stays 44px. */
export const NAV_MARK_PX = 32;

/**
 * WHERE THE ONE HEADER STANDS ON A LARGE SCREEN (ADR 0120). On the pane route at 600px and up the
 * screen is a sidebar beside a strip of columns, and the header belongs to the FOCUSED column, not to
 * the top of the window: the pane's identity, its status and its ⋮ sit over the pane they are about.
 * The Collie mark moves to the sidebar's top row. A dock names the two places; while one is set the
 * shell portals its `<header>` into `row` and the mark into `mark`, and adds a trailing host in the
 * row (`trail`) for the column's own controls. Nothing else changes: the slots, the claim and the
 * mark's one instance are the same as at the top of the window, and with no dock the shell draws
 * exactly what it always drew.
 */
export interface HeaderDock {
  /** The box at the top of the focused column the `<header>` is drawn in. */
  row: HTMLElement | null;
  /** The box the Collie mark is drawn in (the sidebar's top row, or the rail's). */
  mark: HTMLElement | null;
  /** The ground under the mark there, for its knockout (`var(--card)` on the sidebar). */
  paper: string;
  /** How large the mark is drawn there, in px. Absent is the header's own 40; its box stays 44 either way. */
  markSize?: number;
}

interface HeaderDockApi {
  dock: (owner: string, dock: HeaderDock) => void;
  undock: (owner: string) => void;
  /** The trailing host in the docked row, for the column's own controls; null while undocked. */
  trail: HTMLElement | null;
}

const HeaderDockContext = createContext<HeaderDockApi | null>(null);

/**
 * Dock the one header into a large screen's focused column (see {@link HeaderDock}) for as long as
 * the caller is mounted with a `row` set. Returns the trailing host the caller may portal its own
 * controls into. Outside an `AppHeaderHost` (a unit test of a bare component) it docks nothing.
 */
export function useHeaderDock(dock: HeaderDock): HTMLElement | null {
  const api = useContext(HeaderDockContext);
  const owner = useId();
  const { row, mark, paper, markSize } = dock;
  useLayoutEffect(() => {
    if (api === null) return;
    if (row === null) {
      api.undock(owner);
      return;
    }
    const next: HeaderDock = { row, mark, paper };
    if (markSize !== undefined) next.markSize = markSize;
    api.dock(owner, next);
  }, [api, owner, row, mark, paper, markSize]);
  const undock = api?.undock;
  useLayoutEffect(() => () => undock?.(owner), [undock, owner]);
  return api?.trail ?? null;
}

interface AppHeaderHostProps {
  // Connection state — the inputs that drive the CollieHome dog. The dog blooms on sustained trouble
  // (≥4s not-live) and rests muted once lost (≥15s), both derived here from the SAME shared connection-
  // health clock the ConnectionBanner reads, so the header mark and the top connection bar can never
  // disagree. Taken from the ROOT snapshot, once, rather than from each route: every route was
  // forwarding the same two fields off the same loader, so there was a way for them to disagree and
  // no way for them to be right differently.
  bridge: BridgeStatus | undefined;
  error: boolean;
  /** When the data on screen was last read live — the same stamp the connection strip dates its
   *  saved-copy sentence by (`shownLastSeenAt` in routes/root.tsx). The mark speaks it while lost, so
   *  the time is still there for a screen reader once the strip has been dismissed. */
  lastSeenAt?: number;
  /** The routes below it. Not a sibling: the host RENDERS the outlet, so there is no arrangement of
   *  this app in which a route is mounted without a header above it. */
  children: ReactNode;
}

/**
 * THE ONE HEADER, mounted once above the outlet — the sticky, safe-area-aware bar with the Collie
 * mark on the left, an optional route breadcrumb in the middle, and the route's right cluster.
 *
 * It is here, and not in each route, because a header inside `<Outlet/>` is a header that UNMOUNTS
 * on every navigation. That cost more than a re-render: the mark is 37 CSS animations on seven
 * orbiting beads at durations from 17.8s to 48s, and a remount restarts every one of them at zero,
 * so the orbit jumped back to its start each time the operator opened a pane. It also threw away the
 * mark's `useId()`-derived gradient/filter/mask ids (rebuilt from scratch, real DOM churn) and its
 * `was` rate-change ref, which is what carries the phase across a loading↔idle switch — reinitialised
 * to the current value, so the very next toggle read as "no change" and skipped the carry-over
 * entirely. None of that is reachable by memoising inside the mark: the `useMemo` on its markup is
 * per-instance, and a new instance is exactly what was happening.
 *
 * The pattern is `RootLayout`'s existing one: mounted above the outlet, so it survives navigation.
 * It is the FIRST thing on that shelf: the strip band (`ui/strip-host.tsx`, with UpdateRibbon and
 * ConnectionBanner registering into it) is one of its children. Its zero-height anchor comes right
 * after this bar, and the band hangs from it as an overlay over the top of the outlet, so this bar's
 * bottom edge is the band's top edge and the outlet below it never moves.
 *
 * Routes feed it through `<RouteHeader/>`; see the note there for why that is a portal and not a
 * store of nodes.
 */
export function AppHeaderHost({ bridge, error, lastSeenAt, children }: AppHeaderHostProps) {
  // The same two shared-clock signals the ConnectionBanner reads, so the dog and the bar agree by
  // construction: bloom while troubled (≥4s not-live), rest muted once lost (≥15s, latched).
  useLocale();
  // Read here rather than forwarded by each route, for the same reason `bridge`/`error` are: it is a
  // pure function of the router's own navigation/revalidation state, so it is the same boolean in
  // every route and there is nothing for a route to decide about it.
  const stalled = useLoadingStalled();
  const connecting = isConnecting({ bridge, error, stalled });
  const trouble = useConnectionTrouble(connecting);
  const lost = useConnectionLost(connecting);
  // Which icon the lost badge on the mark wears: the phone's own offline flag, the same fact the
  // strip's sentence turns on. Read here, beside `lost`, so the mark stays a function of its props.
  const online = useOnline();
  // A new app build being applied on this phone (`lib/bundle-apply.ts`). The mark carries it, which is
  // the band's old download row moved onto the mark (2026-11-06), and it changes what a tap does.
  const applying = useBundleApply() !== null;
  // The link just came back after a bar the operator saw (`lib/reconnected.ts`): one green turn of
  // the mark, which is the band's old "Connected" strip moved onto the mark (2026-11-07). The tap
  // keeps its ordinary meaning.
  const reconnected = useReconnected();
  const nav = useNav();
  const { pathname, search, state } = useLocation();
  // What this collie drives, printed beside the wordmark. It ALWAYS describes the LOCAL collie and
  // never changes with the viewed scope: `/api/config`'s mux block is this bridge's own, and a peer's
  // is not fetched (the crew link carries runtime data, not a second config channel). So on `?h=peer`
  // the line still reads "on <the lead's mux>" — the name of the thing the page you are running is
  // built on, which is what a support question needs.
  const mux = useMuxName();
  // The mark that goes with that name, served by the bridge from the ADAPTER's own bytes. Empty
  // whenever no logo was published, and empty renders nothing — see useMuxLogo. While the bytes are
  // still being read, `held` keeps the mark's box in place so the word does not move.
  const { url: muxLogo, held: muxLogoHeld } = useMuxLogo();

  const [center, setCenter] = useState<HTMLElement | null>(null);
  const [right, setRight] = useState<HTMLElement | null>(null);
  const [overrideHost, setOverrideHost] = useState<HTMLElement | null>(null);
  const [edgeHost, setEdgeHost] = useState<HTMLElement | null>(null);
  const [claim, setClaim] = useState<HeaderClaim>(UNCLAIMED);
  const home = useRef<{ owner: string; fn?: () => void } | null>(null);
  // Who owns the row right now. THE TRANSITION FRAME: React tears the leaving route's fibers down
  // before it runs the arriving route's layout effects, so the normal order is release-then-claim and
  // the arriving route always wins. This token makes that ordering irrelevant — a release only lands
  // if the releasing route is still the owner, so a late teardown can never blank a row somebody else
  // has already taken. Without it, the failure is a header that goes back to a bare mark mid-navigation.
  const owner = useRef<string | null>(null);

  const claimRow = useCallback((id: string, next: HeaderClaim) => {
    owner.current = id;
    setClaim((prev) => (sameClaim(prev, next) ? prev : next));
  }, []);
  const releaseRow = useCallback((id: string) => {
    if (owner.current !== id) return;
    owner.current = null;
    setClaim((prev) => (sameClaim(prev, UNCLAIMED) ? prev : UNCLAIMED));
  }, []);

  const slots = useMemo<HeaderSlots>(
    () => ({ center, right, override: overrideHost, edge: edgeHost, home, claim: claimRow, release: releaseRow }),
    [center, right, overrideHost, edgeHost, claimRow, releaseRow],
  );

  // The large screen's dock (see HeaderDock). One owner at a time, by the claim's own token rule.
  const [docked, setDocked] = useState<HeaderDock | null>(null);
  const dockOwner = useRef<string | null>(null);
  const [trail, setTrail] = useState<HTMLElement | null>(null);
  const dockRow = useCallback((id: string, next: HeaderDock) => {
    dockOwner.current = id;
    setDocked((prev) =>
      prev !== null && prev.row === next.row && prev.mark === next.mark && prev.paper === next.paper && prev.markSize === next.markSize
        ? prev
        : next,
    );
  }, []);
  const undockRow = useCallback((id: string) => {
    if (dockOwner.current !== id) return;
    dockOwner.current = null;
    setDocked(null);
  }, []);
  const dockApi = useMemo<HeaderDockApi>(
    () => ({ dock: dockRow, undock: undockRow, trail: docked === null ? null : trail }),
    [dockRow, undockRow, docked, trail],
  );
  const dockedRow = docked?.row ?? null;
  // THE MARK'S TAP. Normally the route's own (`RouteHeader`'s `onHome`, which may be up one level or
  // nothing at all). While the app is updating it is the DASHBOARD, from every route, because that is
  // where the update line says what is happening; the flag asks the dashboard to bring that line into
  // view once. On the dashboard already there is nowhere to go, and the dashboard reacts to the flag
  // in place. Up, not down: the dashboard is every route's ancestor (ADR 0067). `upTo`, the move to
  // one NAMED parent, and not `up`: from a pane opened out of a space, `up` steps back to the space.
  // Not while `lost`, when the mark does not show the update and the tap keeps its ordinary meaning.
  // WHICH of the two is the mark's own reading (`markReading` in collie-home.tsx), the same one that
  // picks its state, so the tap goes where the mark points and nowhere else.
  const onHome = (target: MarkTarget) => {
    if (target === "update-line") {
      requestBundleFocus();
      if (pathname !== "/") nav.upTo(homePath(resolveHomeScope(pathname, search, state)));
      return;
    }
    home.current?.fn?.();
  };
  const homeMark = (paper?: string, markSize?: number) => (
    <CollieHome
      onHome={onHome}
      trouble={trouble}
      lost={lost}
      applying={applying}
      reconnected={reconnected}
      starting={claim.starting}
      online={online}
      lastSeenAt={lastSeenAt}
      {...(paper === undefined ? {} : { paper })}
      {...(markSize === undefined ? {} : { markSize })}
    />
  );

  // A claim of a number of px (the large-screen dashboard's grid), as that number; the three words give null.
  const claimedPx = claim.width === "column" || claim.width === "wide" || claim.width === "full" ? null : claim.width;
  const spanned = dockedRow === null && claim.span;
  const header = (
    <>
      {/* A column, not a row: the sticky bar reserves the safe-area inset (see the class list), and
          stacks the (usually absent) prerelease strip above the header row
          proper, which keeps its original padding. On a stable
          build AlphaBar renders null and the geometry is byte-for-byte what it always was — the inset +
          the row's own py-2 reproduce the old `calc(safe-area + 0.5rem)` top padding exactly. The strip
          sits ABOVE everything including the find-bar override: while you're searching an alpha it is
          still an alpha. It is also mounted exactly ONCE now, for the first time — six routes each
          mounting this shell meant six AlphaBars over the app's lifetime, one at a time.
          Chrome is the PAGE colour, separated by a rule — not a fill. The old `bg-muted` band was a
          step below the page, and on the pane screen that stacked 235 (header) → 241 (tab strip wash)
          → 245 (mirror) in the 120px where --background's 0.97 was picked precisely to close the seam
          against the inverted mirror. The band only existed because `border-border/60` measures 1.09:1
          on the page and could not carry the separation alone; `border-rule` is 1.34:1 light / 2.06:1
          dark and can. The fill is `bg-band-ground`, which IS the page colour unless a theme says
          `chrome: band` (M57 spec 17, then the secondary fill and a --border rule). COUPLED: CollieHome's
          `paper` is the knockout colour and must name this same token or every near-side bead grows a
          halo, and app-header.test.tsx asserts the two agree.
          `mx-auto w-full max-w-screen-sm` on the claim's say-so: the header used to live INSIDE each
          route's own content column, so it inherited that column's width for free. Hoisted, it has to
          state it — otherwise the dashboard's 640px rule would silently become the viewport's. */}
      <header
        data-slot="app-header"
        className={cn(
          "sticky top-0 z-20 flex flex-col border-b bg-band-ground",
          /*
           * THE NOTCH IS THIS BAR'S, ALWAYS. The header is the first thing on the screen in every
           * state: the strip band (`ui/strip-host.tsx`) hangs UNDER it as an overlay, never above it,
           * so nothing else ever sits at the top edge and nothing else reserves the inset. It used to
           * hand the inset to the band while a strip showed above it (a context flag and a 240ms
           * padding transition kept the two in step); moving the band below the bar on 2026-10-07
           * made that handover, and the jog of the whole page it caused, unnecessary.
           *
           * DOCKED, IT IS NOT AT THE TOP EDGE, so it reserves nothing. On the large screen the bar
           * sits in the focused column, under the space's tab row, and the layout's two top rows
           * (the sidebar and the tab row, wide-layout.tsx) take the inset instead. Padding here as
           * well pushed the pane's title down by the inset while those rows sat under the status bar
           * (a foldable's screen recording, 1.27.1).
           */
          dockedRow === null && "[padding-top:env(safe-area-inset-top)]",
          // The rule is RECOLOURED, never removed — DESIGN.md §2's own technique, and the width stays
          // reserved in the base string above. While a route has the row hidden (zen) there are no
          // two regions left to cut apart, so the edge goes transparent; nothing moves by a pixel
          // when it comes back.
          // Docked in a large screen's column the header closes on the firm edge (`--edge-firm`), 3:1 or more against
          // the header and the transcript in every bundled theme: its own band, not a faint rule (2026-11-21).
          claim.hidden ? "border-transparent" : spanned ? NAV_EDGE : dockedRow !== null ? "border-edge-firm" : "border-band-rule",
          spanned && ["w-full bg-surface-recess [--band-ground:var(--surface-recess)] [--chrome:var(--surface-recess)]", RECESS_ACCENT],
          dockedRow === null && claim.width === "column" && "mx-auto w-full max-w-screen-sm",
          dockedRow === null && claimedPx !== null && !spanned && "mx-auto w-full",
          dockedRow === null &&
            claim.width === "wide" &&
            "mx-auto w-full max-w-screen-md lg:max-w-screen-lg xl:max-w-screen-xl 2xl:max-w-[1400px]",
        )}
        style={dockedRow === null && claimedPx !== null && !spanned ? { maxWidth: claimedPx } : undefined}
      >
        {/* The row and the prerelease strip leave TOGETHER, and through `Collapse` — DESIGN.md §1's
            only sanctioned way an in-flow surface arrives or leaves, which is what makes "hide the
            chrome" a 240ms slide instead of 60px vanishing between two frames. `Collapse` unmounts at
            the end of its exit, so the mark, the route's ⋮ and its breadcrumb leave the tab order
            with the pixels: the portal HOSTS live in here, so a route portalling into them simply
            finds no target and renders nothing. */}
        <Collapse open={!claim.hidden}>
          <AlphaBar />
          {/* The row has a FLOOR, not a fixed height: `min-h-15` (60px) = the 44px tap target every
              icon control in here is built to + this row's own `py-2`. Before it, the row simply took
              the height of the tallest thing a caller happened to pass, so the header was 60px on the
              dashboard (the 44px SettingsGear) and 56px inside a pane (no gear, so the 40px mark was
              tallest) — a 4px jump on every dashboard→pane navigation. A row whose height is decided by
              its props cannot be stable, so the floor is stated here, once, and no caller can lower it.
              `min-h` rather than `h`: a future child taller than 44px still GROWS the row instead of
              being clipped or overflowing it — the header would get taller (on every route at once,
              because they all mount this row), which is a visible design decision rather than a silent
              overlap.

              `py-1`, not `py-2` — and the 4px it gives back is not a saving, it is a RELOCATION. The
              pane's identity block is three lines now (caption / name / cwd), and with 8px of outer
              padding it had one leftover pixel to divide between them: measured, 8px above the block
              against a 1px gap between its lines, an 8 : 1 ratio where the two-line block had been 5 : 1.
              The line count rose 50% and the air between the lines halved, which is why fewer items did
              not produce a calmer row — it reads as one grey paragraph rather than three lines. At `py-1`
              the content box is 52px and the block spends it 12 / 4 / 20 / 4 / 12, so outer air and inner
              air are both 4px and the row still measures exactly 60px on every route. Nothing moves and
              nothing is clipped. What it gives up is the 8px of breathing room a future taller-than-44px
              child would have got; it gets 4.

              SINCE THEN the pane's block lost its caption line — the status word moved down to the
              composer's status strip — so it is TWO lines and 36px, not three and 52px. `py-1` is
              therefore no longer load-bearing here: 36px of lines centred inside a 60px floor leaves
              12px of air above and below whether this padding is 4px or 8px, measured both ways. So
              `py-2` would now read identically and would hand a future taller-than-44px child its 8px
              back. That is a PROPOSAL, not a change — the number is left exactly where it was measured,
              one variable at a time. */}
          {/* Spanned (the large-screen dashboard): 48px, the pane view's top strip, with 2px above and below the
              44px tap boxes; `pl-[18px]` puts the 32px drawing in its 44px box (6px of air) on the grid's 24px edge.
              `relative`: the views control is placed in this row (`DashboardViews`). */}
          <div
            data-slot="header-row"
            // A route that owns the spanned row (the large-screen Settings) leads with a 44px control at 4px, so its 20px icon
            // stands on the 16px ink edge of the list below it.
            // Docked in a large screen's column the floor is 54px, not 60: the space bar's page band takes the other
            // 6px, so the transcript under the header keeps its top and its height (wide-layout.tsx).
            className={cn("flex items-center gap-2 pr-2", spanned ? cn("relative mx-auto min-h-12 w-full py-0.5", claim.override ? "pl-1" : "pl-[18px]") : cn(dockedRow !== null ? "min-h-13.5" : "min-h-15", "py-1 pl-4"))}
            style={spanned && claimedPx !== null ? { maxWidth: claimedPx } : undefined}
          >
            {!claim.override && (
              <>
                {/* The mark is the shell's, not a slot — which is now literal rather than a promise: it
                    is mounted once for the life of the app, so no route can forget it and no navigation
                    can restart it. `onHome` is dispatched through the owner's ref, so the tap still does
                    the route's own thing (space → dashboard, pane → dashboard, history → the pane)
                    without the callback's identity re-rendering anything. */}
                {/* Docked on a large screen, the mark stands in the sidebar instead (HeaderDock). */}
                {dockedRow === null && (spanned ? homeMark(undefined, NAV_MARK_PX) : homeMark())}
                {/* THE IDENTITY, STACKED: the brand over the multiplexer this collie drives, both
                    beside the mark. It was ONE 18px line — "Collie on <mux>" — and on a phone that
                    line ran out of room inside the multiplexer's NAME, the one word here the reader
                    does not already know; the operator's screenshot had it down to a single letter.
                    Stacking inverts what gives way. The two runs no longer compete for one line's
                    width, so the brand costs the name nothing and the name gets the whole block.

                    THE BLOCK NEVER GIVES WAY (2026-10-07). It is `shrink-0 whitespace-nowrap`, so
                    it is always as wide as its longer line and neither line wraps or clips. It was
                    `min-w-0` with `truncate` on both lines, and a phone with the right cluster full
                    (two chips, the gear, and a saved-copy badge that has since left the bar)
                    squeezed it to ~20px: the operator saw "C." over "o". What gives way now is the
                    RIGHT cluster: `header-right` is `min-w-0`, and the host and session chips in it
                    are `min-w-0` with a `truncate` name, so their names shorten first. The gear and
                    the mark are `shrink-0` and keep their 44px.

                    The brand wears the app's EXISTING 11px uppercase tracked tier — `SectionLabel`,
                    DESIGN.md §1 — and not a new type style. It reads as the eyebrow over the line
                    that carries the information, which is the right emphasis: which multiplexer is
                    under this collie is what a support question needs; that the app is called Collie
                    is not.

                    THE MUX LINE IS THE ONLY LINE WITH HEIGHT; the brand rides above it in a
                    zero-height box. This is what puts "on <mux>" on the same visual line as the row's other
                    centred children (the host/session chips, the gear): the row centres every
                    child, so whatever height this block CONTRIBUTES is what gets centred — and
                    when it contributed both lines (40.5px), the mux line's centre landed 8px below
                    everything else's, which read as the right cluster floating on its own line
                    between the two left ones. The eyebrow is a `flex h-0 items-end` box: it adds
                    no height, and its text sits on that box's bottom edge, which is the block's top
                    edge, so it overflows UP exactly as `absolute bottom-full` used to. It stays in
                    flow for its WIDTH: the block is as wide as the longer of the two lines even
                    before a mux name has arrived, when the absolute eyebrow sat in a 0px box and
                    spilled over the right cluster. The block contributes exactly the mux line's
                    24px box, so that line's centre IS the row's
                    centre, shared with every chip. The alignment holds by construction, not by a
                    compensating offset that would drift the next time a size changes.

                    THE ROW'S HEIGHT STILL DOES NOT MOVE (DESIGN.md §2, §6). The row is `min-h-15`
                    (60px) with `py-1`, a 52px content box, and its tallest child is the mark's 44px
                    tap box — this block now contributes 24px, less than before, so nothing grows.
                    The eyebrow is 11px at `leading-none` (the arbitrary size would otherwise take
                    the body's 1.5 and draw 16.5px): from the block's top at 18px it reaches up to
                    7px from the row's top edge, inside the row's own box with the top padding to
                    spare. The mux logo changes none of it: 1.15em on a -0.2em baseline shift stays inside the
                    line box the type already asked for.

                    IT IS MOUNTED ONCE AND HIDDEN off the wordmark routes, rather than rendered
                    conditionally. It shows where the claim asks for it (dashboard + space, never the
                    pane, where the breadcrumb owns the width), but the node stays: rendering it on
                    the claim unmounted it on every dashboard → pane → dashboard move, and each
                    remount built a fresh mux-logo `<img>`, which the bridge answers with a
                    conditional request before the picture paints. On a phone over Tailscale that is
                    a blank logo box for a round trip on every dashboard open, reproduced 2026-09-10.
                    The switch is the HTML `hidden` ATTRIBUTE and not a `hidden` utility class:
                    Tailwind's preflight gives `[hidden]` `display: none !important`, so the block
                    takes no width and leaves the accessibility tree, and no later display utility
                    can undo it. It also states the fact in the DOM, where a test and a screen
                    reader read it without a stylesheet.

                    It sits OUTSIDE the home button, as the mux line always has: that button's
                    aria-label would otherwise replace both lines for a screen reader. The brand word moved out of the button with it, so the tap target
                    is the mark's own 44px box and nothing else — the floor §6 asks for, and the same
                    box the gear at the other end of the row has. */}
                {/* SPANNED (the large-screen 48px header) the block is CENTRED ON THE ROW, not hung from the mux line:
                    the eyebrow is in flow, and the mux line is drawn only once a name has arrived, so one line
                    ("Collie" alone) sits on the mark's middle and two lines sit there as a pair (11 + 2 + 20 = 33px
                    in 44, 5px or more above and below). The 60px row keeps the hung eyebrow described above. */}
                <div
                  data-slot="header-identity"
                  hidden={!claim.wordmark}
                  className={cn("shrink-0 whitespace-nowrap", spanned && "flex flex-col justify-center gap-0.5")}
                >
                  <SectionLabel className={spanned ? "block leading-none" : "flex h-0 items-end leading-none"}>
                    Collie
                  </SectionLabel>
                  {/* The line the freed width is FOR — "on <mux>", the sentence the brand line
                      above starts. `min-h-6` RESERVES it whether or not a name has arrived:
                      nothing renders until a bridge has actually named one (an old bridge, a
                      cached page or a read still in flight all leave it empty, never an "on
                      unknown" placeholder), and a box with no line box inside it is 0px tall — so
                      without the reservation the brand line would jump 24px upward the moment
                      /api/config landed. DESIGN.md §2: a state with nothing to say keeps its slot.

                      The prefix stays a dictionary string and stays on this line. It is the word
                      that makes two stacked runs one sentence rather than two loose labels, and it
                      is the only translated word here — the brand and the multiplexer's own name
                      are names, and names are not translated. */}
                  {/* In the spanned 48px row the line is 20px (`text-sm`), and absent until a name arrives. */}
                  <span className={cn("block", spanned ? "text-sm leading-5" : "min-h-6 text-base")} hidden={spanned && mux === ""}>
                    {mux !== "" && (
                      <>
                        {t("nav.mux.onPrefix")}{" "}
                        {/* The multiplexer's own mark, between "on" and its name. `alt=""` and
                            nothing else: the name is right there in the same sentence, so a screen
                            reader announcing the picture too would read the multiplexer twice —
                            this is decoration OF that word. An `<img>` and never inline SVG: these
                            bytes come from an adapter, and the one way to be certain adapter-
                            supplied markup can never become document markup is to never put it in
                            the document (the mirror's XSS boundary, same rule). The bridge serves
                            it sandboxed. Sized in `em` so it tracks this line's own type rather
                            than a pixel guess, and inline so the line stays ONE text run — the
                            sentence is still "on <name>" to a screen reader and to a text query.
                            Nothing renders when the bridge published no URL. */}
                        {muxLogo !== "" && (
                          <img
                            src={muxLogo}
                            alt=""
                            className="mr-1 inline-block size-[1.15em] align-[-0.2em]"
                          />
                        )}
                        {/* The mark is known to come (the config named it) and its bytes are still being
                            read, a second request that ends after the first paint. This empty box has
                            the image's exact size, gap and alignment, so when the picture lands the
                            word beside it stays where it was (DESIGN.md §2). When the read fails, or
                            the bridge named no mark, the box is not drawn: one shift, once. */}
                        {muxLogo === "" && muxLogoHeld && (
                          <span
                            aria-hidden="true"
                            data-slot="mux-logo-hold"
                            className="mr-1 inline-block size-[1.15em] align-[-0.2em]"
                          />
                        )}
                        {mux}
                      </>
                    )}
                  </span>
                </div>
                {/* Center region: the breadcrumb (or, on the dashboard/space, an empty flex-1 spacer that
                    pushes the right cluster to the edge). min-w-0 so the breadcrumb truncates when tight.
                    Unmounted, not hidden, while a route owns the row: an empty `flex-1` box left standing
                    would still eat the row's free width and push a find bar off the right edge. */}
                <div
                  data-slot="header-center"
                  ref={setCenter}
                  className={cn("flex min-w-0 flex-1 items-center", !spanned && "relative")}
                />
                {/* gap-1, not gap-3: the icon buttons now carry their own 12px of padding to reach 44px,
                    so a 12px gap on top of that reads as a gulf. 4px keeps the apparent spacing between
                    icons close to what it was. */}
                <div data-slot="header-right" ref={setRight} className="flex min-w-0 items-center gap-1" />
              </>
            )}
            {/* The takeover host. `display: contents` so the route's own children are direct flex items
                of this row, exactly as they were when `override` was a prop the row spread inline —
                a wrapper box here would give Settings' back button a second, unpadded parent. Always
                mounted (a portal needs a live target in the same commit the route renders into it) and
                contributes no box of its own when empty. */}
            <div data-slot="header-override" ref={setOverrideHost} style={{ display: "contents" }} />
            {/* The focused column's own controls on a large screen (HeaderDock), at the row's end. */}
            {dockedRow !== null && (
              <div data-slot="header-dock-trail" ref={setTrail} className="flex shrink-0 items-center gap-1" />
            )}
          </div>
        </Collapse>
        {/* THE LOWER EDGE (ADR 0206): the last 2px of the header, over its own box and above its rule. A route's bar
            portals in here (`RouteHeader`'s `edge`). It has no size and no pointer events, so nothing moves and
            nothing under it loses a tap. Always mounted, as the other hosts are, and `empty:hidden`: with no bar in it
            the host draws no box at all, so a screen whose pane reports no progress is the screen it was. */}
        <div
          data-slot="header-edge"
          ref={setEdgeHost}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 empty:hidden"
        />
      </header>
    </>
  );

  return (
    <HeaderSlotContext.Provider value={slots}>
      <HeaderDockContext.Provider value={dockApi}>
        {dockedRow === null ? header : createPortal(header, dockedRow)}
        {docked !== null && docked.mark !== null ? createPortal(homeMark(docked.paper, docked.markSize), docked.mark) : null}
        {children}
      </HeaderDockContext.Provider>
    </HeaderSlotContext.Provider>
  );
}

interface RouteHeaderProps {
  /** Tapping the Collie mark returns to the dashboard. A callback, not a `<Link to="/">`: the
   *  dashboard and the drilled-in space view share the "/" route, so a same-route link would no-op. */
  onHome?: () => void;
  /** Show the stacked identity beside the mark — "Collie" over "on <mux>" (dashboard + space). Omit
   *  inside a pane: the breadcrumb in `children` carries the context there, and the mark stands alone
   *  to save width. */
  wordmark?: boolean;
  /** Whether this route's header is as wide as its `max-w-screen-sm` content column (`column`), as
   *  the pane pair's growing 768-to-1400px one (`wide`), or edge to edge (`full`). See
   *  `HeaderClaim.width`. Defaults to `full`, which is the plainest of the three. */
  width?: "column" | "wide" | "full" | number;

  /** Route-specific center content — the pane's `space › tab` breadcrumb. Rendered in a `flex-1
   *  min-w-0` region so a long breadcrumb truncates instead of pushing the pill off the row. Empty on
   *  the dashboard/space, where the region is just the spacer that pushes the right cluster over. */
  children?: ReactNode;
  /** Right-cluster lead items (the dashboard's SessionSwitcher; the pane's StatusBadge). */
  rightLead?: ReactNode;
  /** Right-cluster trailing items (the Settings gear). */
  rightTrail?: ReactNode;

  /** Full-width takeover of the header row: the caller supplies the row's whole content instead of
   *  the mark + breadcrumb + right cluster. Two users, and they are deliberately the same mechanism.
   *  The pane's FIND BAR sets it while searching, so the find bar owns the row one-handed. Settings
   *  and Crew set it permanently, because they lead with a back button where the mark stands rather
   *  than with the mark. Either way the row still lives inside this one shell, so the
   *  sticky/safe-area/prerelease-strip/rule/height recipe is never copy-pasted — which is what a
   *  hand-rolled `<header>` on those two routes had been doing, 20px shorter and with no AlphaBar. */
  override?: ReactNode;

  /** Take the header row off the screen entirely — the pane's zen mode, and nothing else today. See
   *  `HeaderClaim.hidden` for what survives (the element, its inset, its reserved rule) and why. */
  hidden?: boolean;

  /** An agent is starting on this screen (the bridge has not read its first screen yet). The mark
   *  turns at the loading pace with three beads in four in the info colour. See `HeaderClaim.starting`. */
  starting?: boolean;
  /** A bar on the header's lower edge, 2px high and the header's whole width, adding no height: the pane's own
   *  progress report (ADR 0206). Drawn in a find bar's takeover too. Fill the box (`h-full w-full`). */
  edge?: ReactNode;
  /** Span the window on the recess, 48px tall, the row at `width` (the large-screen dashboard). See `HeaderClaim.span`. */
  span?: boolean;
}

/**
 * A route's contribution to the one header. Renders NO chrome of its own: it portals its nodes into
 * the shell's hosts and states the four shape facts the shell has to draw (`HeaderClaim`).
 *
 * WHY A PORTAL, and not a context the route writes its nodes into. The nodes are the point: the
 * pane's breadcrumb closes over `openSpace`, the find bar over `setFindQuery` and the match cursor.
 * Pushing live nodes through state means writing them in an effect, which is one render LATE by
 * construction (the header paints the previous route's items for a frame, or none), and re-writing
 * them on every route render, which is a fresh object every time and therefore either a render loop
 * or a hand-rolled external store. A portal has neither problem: the children are rendered by the
 * ROUTE, in the same commit as the route, so the header's contents are exactly as fresh as the
 * screen under it and there is no extra render pass at all.
 *
 * It also keeps the right things resetting. Everything a route puts in the row still LIVES in the
 * route's tree, so the find bar's query, the switchers' open sheets and the pane's identity all
 * still unmount with their route, exactly as before. The hoist deliberately preserves only what the
 * shell owns — the mark, the strip, the rule, the height — and every one of those is global by
 * nature. A stateful hoisted header would have carried one screen's find bar into the next screen.
 *
 * TWO ROUTES DURING A TRANSITION. React commits the leaving route's teardown before the arriving
 * route's layout effects, so the ordinary sequence is release → claim and the arriving route wins.
 * `owner` in the shell makes the reverse order harmless too. And because the claim is four
 * primitives, `setClaim` bails out when nothing actually changed, so a route re-rendering on every
 * poll does not re-render the header — which is the whole point of not remounting it.
 */
export function RouteHeader({
  onHome,
  wordmark = false,
  width = "full",
  children,
  rightLead,
  rightTrail,
  override,
  hidden = false,
  starting = false,
  edge,
  span = false,
}: RouteHeaderProps) {
  const slots = useContext(HeaderSlotContext);
  // Loud, not lenient. A <RouteHeader/> outside the host means a route was mounted with no header
  // above it, which on a phone is a screen with no way home — silently falling back to an inline
  // header would hide exactly the mistake this refactor exists to make impossible.
  if (!slots) throw new Error("<RouteHeader> must be rendered inside <AppHeaderHost>");
  const owner = useId();
  const overridden = override !== undefined;
  const { home, claim, release } = slots;

  // Every dep is a primitive, so this runs on a real change and not once per route render. A LAYOUT
  // effect, not a passive one: it lands in the same commit the portal's children do, before the
  // browser paints, so there is no frame in which the row's shape and its contents disagree.
  useLayoutEffect(() => {
    claim(owner, { wordmark, width, override: overridden, hidden, starting, span });
    return () => release(owner);
  }, [claim, release, owner, wordmark, width, overridden, hidden, starting, span]);

  // The mark's tap. No deps: `onHome` is a new closure on every render and the shell reads this
  // through a ref at click time, so keeping it current costs one assignment and re-renders nothing.
  useLayoutEffect(() => {
    home.current = { owner, fn: onHome };
  });
  // Cleared only if this route still owns it, for the same reason the claim is — a leaving route
  // must not disarm the arriving route's mark.
  useLayoutEffect(
    () => () => {
      if (home.current?.owner === owner) home.current = null;
    },
    [home, owner],
  );

  // `override ?? (…)`, moved a level out: while a route owns the row, its center and right items are
  // not rendered at all rather than rendered and hidden — same as when this was one component, and
  // the reason `queryByText` for a yielded breadcrumb still finds nothing.
  const edgeBar = edge === undefined || !slots.edge ? null : createPortal(edge, slots.edge);
  if (overridden) {
    return (
      <>
        {slots.override ? createPortal(override, slots.override) : null}
        {edgeBar}
      </>
    );
  }
  return (
    <>
      {edgeBar}
      {slots.center ? createPortal(children, slots.center) : null}
      {slots.right ? createPortal(<>{rightLead}{rightTrail}</>, slots.right) : null}
    </>
  );
}

// The Settings gear, shared so the dashboard and space headers don't each hand-roll it. Session-scoped
// so the navigation stays on the session you're viewing.
export function SettingsGear({ scope }: { scope?: Scope }) {
  const nav = useNav();
  useLocale();
  // The same reading the update band makes of "a release is on offer and not put down", so the dot
  // and the band cannot disagree. Read off the snapshot, so closing the band on any device drops it.
  const update = useOptionalRootData()?.update;
  const offered = releaseOffered(update, update?.dismissedVersion);
  return (
    <button
      type="button"
      onClick={() => nav.down(settingsPath(scope))}
      aria-label={t(offered ? "nav.settings.updateAvailable.aria" : "nav.settings.aria")}
      {...shortcutTarget("settings")}
      // A real 44px box, NOT padding pulled back by a negative margin. The negative-margin trick
      // keeps icons visually tight but lets adjacent boxes overlap (two -m-3 buttons pull 24px
      // against a 12px gap, so a neighbour steals 12px of this one's hit area) and drags the last
      // one past the header's padding into document overflow. Costs horizontal room, which the
      // breadcrumb absorbs — it already truncates by design.
      className="relative grid size-11 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-foreground"
    >
      <Icon name="settings" className="size-5" />
      {offered && (
        // 6px, in the corner of the icon and inside the 44px box: a fact about the app, not a control.
        <span
          aria-hidden="true"
          data-slot="update-dot"
          className="absolute right-2.5 top-2.5 size-1.5 rounded-full bg-primary"
        />
      )}
    </button>
  );
}
