import { cn } from "@/lib/utils";

/**
 * How far something is, as one bar. The fill is a width inside a box whose height is stated, so a
 * value that moves repaints and never re-lays-out (DESIGN.md section 2).
 *
 * Three sizes, all with the house 2px corner on the fill and the track:
 *  - `thin`: a 4px bar on a `--muted` track, for a row of its own (Chat's progress row).
 *  - `hairline`: a 1px line with NO track, for the bottom edge of a card or a row, where an empty
 *    track would read as a second border.
 *  - `edge`: the same with 2px, for the pane signals' bar (a program's own progress report, ADR 0206), on the
 *    lower edge of a row and of the pane's header.
 *
 * `tone` is the fill's colour: `primary` (a bar that runs), `muted` (a bar that waits, in the muted ink) or
 * `danger` (a bar that failed, the `--status-blocked` token DESIGN.md names for something gone wrong). `moving` is a bar that knows nothing of its total and says it is alive: a
 * segment that travels along the bar, and under `prefers-reduced-motion` the same segment held still at half the
 * width. It carries no `aria-valuenow`, like `value: null`. `full` is a bar with no value that stands across the whole
 * track, a state with no number to show (a paused or a failed program that said no percent).
 *
 * It owns the look and the `progressbar` role. It owns no words: the caller passes `label` for the
 * screen reader and draws any visible text beside it.
 *
 * `value: null` is a bar that does not know its total yet: the track with no fill and NO
 * `aria-valuenow`, which is how ARIA says "indeterminate". Never a bar that claims 0%.
 */
export type ProgressTone = "primary" | "muted" | "danger";

const FILL = {
  primary: "bg-primary",
  muted: "bg-muted-foreground",
  danger: "bg-status-blocked",
} as const satisfies Record<ProgressTone, string>;

export function Progress({
  value,
  label,
  size = "thin",
  tone = "primary",
  moving = false,
  full = false,
  className,
}: {
  /** 0 to 100. Anything outside is clamped, so a bad number never draws past the track. Null: not known yet. */
  value: number | null;
  /** What the bar measures, for a screen reader. */
  label: string;
  size?: "thin" | "hairline" | "edge";
  tone?: ProgressTone;
  /** A segment that travels, for a bar with no value. Only with `value: null`. */
  moving?: boolean;
  /** The fill stands across the whole bar and the bar claims no value. Only with `value: null`. */
  full?: boolean;
  className?: string;
}) {
  const percent = value === null ? null : Math.min(100, Math.max(0, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.round(percent)}
      data-slot="progress"
      data-size={size}
      data-tone={tone}
      data-indeterminate={percent === null ? "" : undefined}
      className={cn("w-full overflow-hidden rounded-sm", size === "thin" ? "h-1 bg-muted" : size === "edge" ? "h-0.5" : "h-px", className)}
    >
      <div
        data-slot="progress-fill"
        data-moving={moving && percent === null ? "" : undefined}
        className={cn(
          "h-full rounded-sm",
          FILL[tone],
          moving && percent === null ? "progress-moving" : "transition-[width] duration-300 ease-out motion-reduce:transition-none",
        )}
        style={moving && percent === null ? undefined : { width: `${percent ?? (full ? 100 : 0)}%` }}
      />
    </div>
  );
}
