import type { ReactNode } from "react";

import { Icon } from "@/components/icons/icon";
import { StatusDot } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/hooks/use-locale";
import { t, tn } from "@/lib/i18n";
import type { TreeGuide } from "@/lib/pane-tree";
import { cn } from "@/lib/utils";

/**
 * The box lines in front of a nested row (`├`, `└`, `│`), one 14px cell per depth step, so a child reads
 * under its parent at a glance without taking width from a root row. Decorative: the row's own words say
 * the same to a screen reader.
 */
export function TreeGuides({ guides, className }: { guides: readonly TreeGuide[]; className?: string }) {
  if (guides.length === 0) return null;
  return (
    <span aria-hidden data-slot="tree-guides" className={cn("flex shrink-0 items-stretch self-stretch", className)}>
      {guides.map((guide, depth) => (
        <span key={`${String(depth)}-${guide}`} className="relative w-3.5 shrink-0">
          {(guide === "│" || guide === "├") && <span className="absolute inset-y-0 left-1 w-px bg-border" />}
          {guide === "└" && <span className="absolute top-0 bottom-1/2 left-1 w-px bg-border" />}
          {(guide === "├" || guide === "└") && <span className="absolute top-1/2 right-0.5 left-1 h-px bg-border" />}
        </span>
      ))}
    </span>
  );
}

/**
 * ONE ROW OF A LIST THAT NESTS CHILDREN UNDER THEIR PARENT (lib/pane-tree.ts), around the list's own row: the
 * guides for its depth, then a 28px column that holds the fold toggle when the row has children and stays
 * empty otherwise, so siblings line up. The toggle is a SIBLING of the row's button, never inside it
 * (DESIGN.md: no control is nested in the button), 44px tall like the row. A row with no relation and no
 * children in the list is drawn bare by the caller, exactly as before.
 */
export function TreeRow({
  guides,
  branch,
  folded,
  name,
  onToggle,
  orderItem,
  orderWith,
  children,
}: {
  guides: readonly TreeGuide[];
  /** True when the row has children the toggle can fold. */
  branch: boolean;
  folded: boolean;
  /** The row's name, for the toggle's accessible name. */
  name: string;
  onToggle: () => void;
  /** The block id of a row that moves with the children and lines under it: this wrapper is what moves (hooks/use-reorder-drag.ts). */
  orderItem?: string;
  /** The block id of the row this one is drawn under: it moves with that row's block. */
  orderWith?: string;
  children: ReactNode;
}) {
  useLocale();
  return (
    // `data-nested`: a row drawn under its parent, which moves with it and takes no drop of its own (ADR 0204).
    <div
      data-slot="tree-row"
      data-nested={guides.length > 0 ? "" : undefined}
      data-order-item={orderItem}
      data-order-with={orderWith}
      className="flex min-w-0 items-stretch"
    >
      <TreeGuides guides={guides} />
      {branch ? (
        <button
          type="button"
          data-slot="tree-toggle"
          aria-expanded={!folded}
          aria-label={t(folded ? "tree.expand" : "tree.collapse", { name })}
          onClick={onToggle}
          className="flex min-h-11 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground active:bg-muted"
        >
          <Icon name="disclosure" className={cn("size-4 motion-safe:transition-transform", !folded && "rotate-90")} aria-hidden />
        </button>
      ) : (
        <span aria-hidden className="w-7 shrink-0" />
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * What a folded parent hides, beside its name: the sessions inside that need the person, in the blocked ink
 * with the status mark, and a muted count of everything it hides. Nothing when it hides none. Those sessions
 * also stay in the Needs you lists, which never fold.
 */
export function FoldSummary({ hidden, waiting, className }: { hidden: number; waiting: number; className?: string }) {
  useLocale();
  if (hidden === 0) return null;
  return (
    <span data-slot="fold-summary" className={cn("flex shrink-0 items-center gap-1", className)}>
      {/* The counts are drawn for the eye; the words say the same to a screen reader. */}
      <span className="sr-only">
        {waiting > 0 && `${tn("tree.waiting", waiting)}, `}
        {tn("tree.hidden", hidden)}
      </span>
      {waiting > 0 && (
        <Badge variant="secondary" aria-hidden className="h-4 gap-1 px-1 py-0 text-[11px] leading-none tabular-nums text-status-blocked">
          <StatusDot status="blocked" surface="bg-secondary" className="size-2.5" />
          {waiting}
        </Badge>
      )}
      <span aria-hidden className="text-[11px] leading-none tabular-nums text-muted-foreground">
        +{hidden}
      </span>
    </span>
  );
}

/**
 * The one line under a child whose parent stands in another space or on another machine: "Started by <name>",
 * a tap that opens the parent. 44px tall, its own button beside the row's, never inside it.
 */
export function StartedByLine({
  name,
  onOpen,
  orderWith,
  className,
}: {
  name: string;
  onOpen: () => void;
  /** The block id of the row this line stands under: the line moves with that row (hooks/use-reorder-drag.ts). */
  orderWith?: string;
  className?: string;
}) {
  useLocale();
  return (
    <button
      type="button"
      data-slot="started-by"
      data-order-with={orderWith}
      onClick={onOpen}
      className={cn(
        "flex min-h-11 w-full min-w-0 items-center gap-1.5 rounded-sm pl-9 text-left text-xs text-muted-foreground active:bg-muted",
        className,
      )}
    >
      <Icon name="disclosure" className="size-3.5 shrink-0 -rotate-90" aria-hidden />
      <span className="truncate">{t("tree.startedBy", { name })}</span>
    </button>
  );
}
