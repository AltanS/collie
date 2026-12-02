import { useId, type MouseEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { FOCUS_RING, TRIGGER_OPEN } from "@/components/ui/button";
import { UnseenMark } from "@/components/ui/unseen-mark";
import { STRIP_TAP_TARGET } from "@/components/ui/labelled-strip";
import { useLongPress } from "@/hooks/use-long-press";
import { StatusDot } from "@/components/status-badge";
import { CrossfadeText } from "@/components/ui/crossfade-text";
import { TRIAGE_STATUS, type TriageKey } from "@/lib/triage";
import { statusLabel } from "@/lib/types";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";

interface ChipProps {
  label: string;
  /**
   * What the label NAMES (a Space, a tab), when a rename can change it: the label then crossfades from
   * the old words to the new while this identity stays ({@link CrossfadeText}). Omit for a fixed word.
   */
  fade?: string;
  /**
   * A leading glyph, before the dot and the label, e.g. a server icon in a machine's tint. Drawn in
   * EVERY state the chip can take (resting, active, ringed, dimmed), so a state change repaints and
   * never re-lays-out (DESIGN.md §2). The caller sizes it, tints it and marks it `aria-hidden`; the
   * chip only gives it the slot.
   */
  glyph?: ReactNode;
  /**
   * The accessible name, for a chip whose tap does something its label does not say ("Show
   * devbox's panes"). Keep the visible label inside it (WCAG 2.5.3). The status words then move to
   * the chip's description, so the dot is still said out loud. Omit and the name is the chip's own
   * text, exactly as before.
   */
  ariaLabel?: string;
  active: boolean;
  /**
   * The chip is one choice of a set of which exactly one is picked: it carries `role="radio"` and
   * `aria-checked` in place of `aria-current`. The caller wraps the set in a `role="radiogroup"`
   * (the theme strip in Settings). Looks and box are the same, so nothing in a strip moves.
   */
  radio?: boolean;
  /** Subtle ring marking the item focused in the desktop TUI. */
  ring?: boolean;
  /**
   * The most urgent thing happening inside this space/tab ({@link worstTriage}) — drawn as a leading
   * dot in the same palette the herd list uses, so a chip and a row can't mean different things by
   * the same colour. Omit (or pass null) when the container holds no agent at all: that's not the
   * same as idle, and a resting dot would claim otherwise.
   */
  status?: TriageKey | null;
  /** Drawn at half strength: a hidden workspace on the dashboard's filter strip. The dot stays full. */
  dimmed?: boolean;
  onClick: () => void;
  /**
   * Long-press (or right-click / Android contextmenu) opens actions for this chip — e.g. the tab
   * rename sheet. Inert when unset (the space strip's chips don't wire it), so the handlers are safe
   * to spread unconditionally.
   */
  onLongPress?: () => void;
  /**
   * A plain tap when the chip is already `active` — opens actions instead of a no-op re-select,
   * mirroring the pane pill. Only meaningful alongside {@link onLongPress}. Gets the chip's own button,
   * for a menu beside it.
   */
  onTapActive?: (trigger: HTMLElement) => void;
  /**
   * The menu {@link onTapActive} opens is open. The chip then carries `aria-expanded` and the shared open
   * look (`TRIGGER_OPEN`, ui/button.tsx), on every width: on a phone the sheet covers part of the page and
   * the chip above it still says what it opened. Meaningful only on the active chip with `onTapActive`.
   */
  menuOpen?: boolean;
  /** The row's id for the drag that moves it in its strip (hooks/use-reorder-drag.ts, ADR 0202). Absent: not movable. */
  orderKey?: string;
}

// Pill button shared by the space and tab strips: active fill, an optional desktop-focus ring, and
// a leading status dot saying what's going on inside. Tab chips additionally wire a long-press to
// open their rename sheet (space chips leave it unset — the handlers stay inert).
//
// The dot leads the label rather than riding the corner as a badge: a corner badge needs a ring in
// the chip's own fill, and the chip has two fills (active/inactive). Inline, it just works, and it
// matches how the space rows and section headings already read.
export function Chip({
  label,
  fade,
  glyph,
  ariaLabel,
  active,
  radio = false,
  ring,
  status,
  dimmed,
  onClick,
  onLongPress,
  onTapActive,
  menuOpen = false,
  orderKey,
}: ChipProps) {
  useLocale();
  const longPress = useLongPress(onLongPress);
  const descriptionId = useId();
  // A chip named by its act keeps its status in words as its DESCRIPTION: `aria-label` replaces
  // everything the button holds, the sr-only status word and the unseen mark's name included.
  const named = ariaLabel !== undefined;
  // The active chip opens a menu when it is wired for one: that chip, and only it, answers hover and the open look.
  const opensMenu = active && onTapActive !== undefined;
  const statusWords =
    !named || !status ? null : status === "ready" ? t("home.row.unseen") : statusLabel(TRIAGE_STATUS[status]);

  // A long-press already suppresses the ensuing click (via longPress.onClickCapture), so this only
  // ever sees a genuine tap. Tapping the already-active chip opens actions (when wired) rather than a
  // dead re-select.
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
      {...longPress}
      data-order-key={orderKey}
      role={radio ? "radio" : undefined}
      aria-checked={radio ? active : undefined}
      aria-current={!radio && active ? "true" : undefined}
      aria-haspopup={opensMenu ? "dialog" : undefined}
      aria-expanded={opensMenu ? menuOpen : undefined}
      aria-label={ariaLabel}
      aria-describedby={statusWords === null ? undefined : descriptionId}
      className={cn(
        // select-none + -webkit-touch-callout:none stop iOS Safari's selection loupe / touch callout,
        // whose native long-press gesture otherwise fires pointercancel and kills the hold timer.
        // `rounded-md` (2px), not `rounded-full`: the chip is wider than it is tall, so full-round
        // would make it a stadium, and the mark holds no stadium. Full-round is reserved for shapes
        // whose width equals their height — the leading status dot below is one, the chip is not.
        //
        // The border is in the base string and transparent at rest, so every state — resting, active,
        // TUI-focused — occupies exactly the same box and only the paint changes. The desktop-focus
        // mark used to be `ring-1 ring-inset`, which also did not reflow; a border is the house
        // technique for state and keeps the ring slots free.
        //
        // The 44px tap floor is bought as HIT area, not as height: see STRIP_TAP_TARGET. Three of
        // these rows stack above the fold on a phone, so ten real pixels each is thirty pixels of
        // list the operator no longer sees — and a target does not have to be visible to be hit.
        // STRIP_TAP_TARGET carries the `relative` this needs anyway, plus the transparent ::before
        // that takes the drawn 34px box to a 46px TOUCH box. min-w-11 is the same floor in the other
        // axis: every chip but "All" is already past 44px wide, and "All" measured 43.
        STRIP_TAP_TARGET,
        "flex min-w-11 shrink-0 select-none items-center justify-center gap-1.5 [-webkit-touch-callout:none] whitespace-nowrap rounded-md border border-transparent px-3 py-1.5 text-sm font-medium transition-colors active:scale-95",
        FOCUS_RING,
        active
          ? cn("bg-primary text-primary-foreground", opensMenu && "hover:bg-primary/90")
          : "bg-muted text-muted-foreground hover:bg-muted/70",
        // After the fills above so the open look is the last word; it matches only while `aria-expanded` is true.
        opensMenu && TRIGGER_OPEN,
        ring && !active && "border-primary/40",
        dimmed && !active && "bg-transparent border-dashed border-border text-muted-foreground/60 line-through",
      )}
    >
      {glyph}
      {status === "ready" && <UnseenMark className="size-2.5" />}
      {status && status !== "ready" && (
        <>
          {/* A hollow resting dot is filled with the chip's own fill, which differs when active. */}
          <StatusDot
            status={TRIAGE_STATUS[status]}
            surface={active ? "bg-primary" : "bg-muted"}
            className="size-2.5"
          />
          {/* The mark is a shape and a colour; say it in words for screen readers. */}
          {!named && <span className="sr-only">{statusLabel(TRIAGE_STATUS[status])}</span>}
        </>
      )}
      {fade === undefined ? label : <CrossfadeText text={label} identity={fade} />}
      {dimmed && !named && <span className="sr-only">{t("home.workspace.hidden")}</span>}
      {statusWords !== null && (
        <span id={descriptionId} className="sr-only">
          {statusWords}
        </span>
      )}
    </button>
  );
}
