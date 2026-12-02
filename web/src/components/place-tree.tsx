import { Fragment, type ReactNode } from "react";

import { StartedByLine, TreeRow } from "@/components/ui/tree-row";
import { paneRowKey } from "@/lib/hosts";
import { paneName } from "@/lib/pane-name";
import { nestInPlace, startedByOf } from "@/lib/pane-tree";
import { foldBranch, unfoldBranches, useTreeFolds } from "@/lib/tree-fold";
import type { AgentView } from "@/lib/types";

/** What a row in a nesting list draws on its own line 1: the role its starter gave it, and what a fold hides. */
export interface TreeMarks {
  readonly role?: string;
  readonly hidden: number;
  readonly waiting: number;
}

const NO_FOLDS: ReadonlySet<string> = new Set();

function marksOf(role: string | undefined, entry: { readonly hidden: number; readonly waiting: number }): TreeMarks {
  return role === undefined ? { hidden: entry.hidden, waiting: entry.waiting } : { role, hidden: entry.hidden, waiting: entry.waiting };
}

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
}: {
  rows: readonly AgentView[];
  all: readonly AgentView[];
  render: (pane: AgentView, marks: TreeMarks | undefined) => ReactNode;
  onOpenParent: (parent: AgentView) => void;
  nest?: boolean;
}) {
  const folds = useTreeFolds();
  const entries = nestInPlace(rows, nest ? folds : NO_FOLDS, nest);
  return (
    <>
      {entries.map((entry) => {
        const { pane } = entry;
        const key = paneRowKey(pane);
        const outside = nest ? startedByOf(pane, all) : undefined;
        const role = pane.relation?.role;
        const inTree = entry.guides.length > 0 || entry.branch || outside !== undefined || role !== undefined;
        if (!inTree) return <Fragment key={key}>{render(pane, undefined)}</Fragment>;
        const marks = marksOf(role, entry);
        return (
          <Fragment key={key}>
            <TreeRow
              guides={entry.guides}
              branch={entry.branch}
              folded={entry.folded}
              name={paneName(pane)}
              onToggle={() => (entry.folded ? unfoldBranches([key]) : foldBranch(key))}
            >
              {render(pane, marks)}
            </TreeRow>
            {outside !== undefined && <StartedByLine name={paneName(outside)} onOpen={() => onOpenParent(outside)} />}
          </Fragment>
        );
      })}
    </>
  );
}
