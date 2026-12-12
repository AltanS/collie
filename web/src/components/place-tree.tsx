import { Fragment, useId, type ReactNode } from "react";

import { StartedByLine, TreeRow } from "@/components/ui/tree-row";
import { paneRowKey } from "@/lib/hosts";
import { paneName } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { nestInPlace, startedByOf } from "@/lib/pane-tree";
import { foldBranch, unfoldBranches, useTreeFolds } from "@/lib/tree-fold";
import type { AgentView } from "@/lib/types";

/**
 * What a row in a nesting list draws on its own line 1: what a fold hides. `nested` is true for a row drawn under
 * its parent: it moves with its parent, so the list gives it no order key (lib/pane-tree.ts `treeMoveIds`).
 */
export interface TreeMarks {
  readonly hidden: number;
  readonly waiting: number;
  readonly nested: boolean;
  /** The pane id of the row this one is drawn under, for a nested row (ADR 0205's drop onto a row); absent for a root. */
  readonly under?: string | undefined;
}

const NO_FOLDS: ReadonlySet<string> = new Set();

/**
 * ONE GROUP'S ROWS WITH EVERY CHILD UNDER ITS PARENT (ADR 0204), in the place order the bridge sent. Each row
 * is the list's own row (`render`), wrapped in a {@link TreeRow} only when it sits in a tree: a list with no
 * relation draws exactly what it drew before. A child whose parent stands in another space or on another
 * machine keeps its place and gets one "Started by" line that opens the parent (`onOpenParent`).
 *
 * `all` is every row the list holds (to find a parent outside the group); `nest` off (a query, a flat order)
 * draws every row bare, with no fold, so a match is never folded away.
 */
export function PlaceTreeRows({
  rows,
  all,
  render,
  onOpenParent,
  nest = true,
  ownBlock,
}: {
  rows: readonly AgentView[];
  all: readonly AgentView[];
  render: (pane: AgentView, marks: TreeMarks | undefined) => ReactNode;
  onOpenParent: (parent: AgentView) => void;
  nest?: boolean;
  /**
   * A child a person may move by hand (ADR 0205) drags as a block of its own: its wrapper moves for it, and the rows drawn
   * under it travel with it. Asked for each nested row; true gives that row a block id. Absent: no nested row has one,
   * and the markup is what it was.
   */
  ownBlock?: (pane: AgentView) => boolean;
}) {
  const folds = useTreeFolds();
  useTabNameFirst();
  const entries = nestInPlace(rows, nest ? folds : NO_FOLDS, nest);
  // THE BLOCKS OF A DRAG (hooks/use-reorder-drag.ts). A root row moves with everything drawn under it: its wrapper is
  // the element that moves (`data-order-item`), and its "Started by" line and every wrapper and line of its
  // descendants are attached to it (`data-order-with`). The id is unique to this drawn list, so a row shown in two
  // lists never mixes them. The entries run in the order they are drawn, so a nested entry belongs to the last root.
  const list = useId();
  let root = "";
  // The block id of the row drawn at each depth, kept only where that row has a block of its own: a nested row is attached
  // to the root's block and to every own block that encloses it, so whichever of them is dragged carries it.
  const blocks: (string | undefined)[] = [];
  return (
    <>
      {entries.map((entry, index) => {
        const { pane } = entry;
        const key = paneRowKey(pane);
        const outside = nest ? startedByOf(pane, all) : undefined;
        const nested = entry.guides.length > 0;
        const inTree = nested || entry.branch || outside !== undefined;
        if (!inTree) return <Fragment key={key}>{render(pane, undefined)}</Fragment>;
        const marks: TreeMarks = { hidden: entry.hidden, waiting: entry.waiting, nested, under: nested ? pane.relation?.parent.paneId : undefined };
        const block = `${list}:${String(index)}`;
        if (!nested) root = block;
        const own = nested ? (ownBlock?.(pane) === true ? block : undefined) : root;
        const enclosing = blocks.slice(0, entry.guides.length).filter((id) => id !== undefined);
        blocks.length = entry.guides.length;
        blocks[entry.guides.length] = own;
        return (
          <Fragment key={key}>
            <TreeRow
              guides={entry.guides}
              branch={entry.branch}
              folded={entry.folded}
              name={paneName(pane)}
              orderItem={own}
              orderWith={nested ? enclosing.join(" ") : undefined}
              onToggle={() => (entry.folded ? unfoldBranches([key]) : foldBranch(key))}
            >
              {render(pane, marks)}
            </TreeRow>
            {outside !== undefined && <StartedByLine name={paneName(outside)} orderWith={root} onOpen={() => onOpenParent(outside)} />}
          </Fragment>
        );
      })}
    </>
  );
}
