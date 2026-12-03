import { Icon } from "@/components/icons/icon";
import type { IconKey } from "@/components/icons/keys";
import { ActionRow } from "@/components/action-sheet-rows";
import * as api from "@/lib/api";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/messages/en";
import { beforeForStep, moveForStep, type MoveStep, type SpaceRow } from "@/lib/order-move";
import { stampTopology } from "@/lib/poll-intent";
import { MOVE_ENTRIES, type RowEntry } from "@/lib/row-menu";
import type { Scope } from "@/lib/scope";
import { setStatus } from "@/lib/status";
import type { OrderLevel } from "@/lib/types";

// THE MOVE ENTRIES OF A ROW'S MENU (ADR 0202, pull request 708). One component for every sheet that draws them (the
// pane, tab and space sheets, the Groups sheet), so the words, the icons and the write are the same everywhere. The
// table (lib/row-menu.ts) decides which of the four a row has; this draws them and sends the move.
//
// The sheet closes first and then the move is sent: the answer is the row standing in its new place on the next
// poll (`stampTopology` brings it at once). A refusal says so in a toast, in the bridge's own words.

/** A list runs down (the list, the sidebar, a sheet) or across (a strip of chips or pills). */
export type MoveAxis = "y" | "x";

const STEP = {
  move_back: "back",
  move_forward: "forward",
  move_start: "start",
  move_end: "end",
} as const satisfies Readonly<Record<(typeof MOVE_ENTRIES)[number], MoveStep>>;

type StepLook = Readonly<Record<MoveStep, { readonly icon: IconKey; readonly label: MessageKey }>>;

const LOOK = {
  y: {
    back: { icon: "move-up", label: "order.move.up" },
    forward: { icon: "move-down", label: "order.move.down" },
    start: { icon: "move-to-top", label: "order.move.top" },
    end: { icon: "move-to-bottom", label: "order.move.bottom" },
  },
  x: {
    back: { icon: "move-left", label: "order.move.left" },
    forward: { icon: "move-right", label: "order.move.right" },
    start: { icon: "move-to-start", label: "order.move.start" },
    end: { icon: "move-to-end", label: "order.move.end" },
  },
} as const satisfies Readonly<Record<MoveAxis, StepLook>>;

/** One move, as the route names it. */
export interface MoveRequest {
  level: OrderLevel;
  id: string;
  before: string | null;
}

/**
 * Send one move and report a refusal; `onMoved` runs after a move the bridge took. Shared by the Move entries and
 * the drag (hooks/use-reorder-drag.ts). Returns `true` when the bridge took the move, `false` when refused or failed.
 */
export async function sendMove(move: MoveRequest, scope: Scope | undefined, onMoved?: () => void): Promise<boolean> {
  try {
    const res = await api.moveRow(move, scope);
    stampTopology();
    if (res.ok) {
      onMoved?.();
      return true;
    }
    setStatus(describeApiError(res, t("order.move.failed")), "error");
    return false;
  } catch (e) {
    setStatus(describeThrownError(e), "error");
    return false;
  }
}

/**
 * Put a session under another one of its space, or out of its parent (`parent: null`), and say a refusal in the
 * bridge's own words (ADR 0205). Shared by the row menu's two entries and the drag. `true` when the bridge changed
 * the tree; `false` when it refused, failed, or already held exactly that choice (nothing moves, so nothing to wait for).
 */
export async function sendParent(paneId: string, parent: string | null, scope: Scope | undefined, onMoved?: () => void): Promise<boolean> {
  try {
    const res = await api.setPaneParent(paneId, parent, scope);
    stampTopology();
    if (!res.ok) {
      setStatus(describeApiError(res, t("order.parent.failed")), "error");
      return false;
    }
    if (res.receipt.outcome === "unchanged") return false;
    onMoved?.();
    return true;
  } catch (e) {
    setStatus(describeThrownError(e), "error");
    return false;
  }
}

export interface MoveRowsProps {
  /** The row's menu, by the table: only its Move entries are drawn here. */
  menu: readonly RowEntry[];
  level: OrderLevel;
  /** The row's id, and the ids of the rows drawn beside it in their order, the row among them. */
  id: string;
  ids?: readonly string[] | undefined;
  /** Space-wide rows (pane id + tab id) for a session row that moves across its whole space. */
  rows?: readonly SpaceRow[] | undefined;
  axis: MoveAxis;
  scope?: Scope | undefined;
  onClose: () => void;
  /** After a move the bridge took, for a caller that revalidates. */
  onMoved?: (() => void) | undefined;
}

export function MoveRows({ menu, level, id, ids, rows, axis, scope, onClose, onMoved }: MoveRowsProps) {
  const entries = MOVE_ENTRIES.filter((entry) => menu.includes(entry));
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry) => {
        const step = STEP[entry];
        const look = LOOK[axis][step];
        return (
          <ActionRow
            key={entry}
            icon={<Icon name={look.icon} className="size-4 shrink-0 text-muted-foreground" />}
            label={t(look.label)}
            onClick={() => {
              const next: MoveRequest | undefined =
                rows !== undefined
                  ? moveForStep(rows, id, step)
                  : (() => {
                      const before = beforeForStep(ids ?? [], id, step);
                      return before === undefined ? undefined : { level, id, before };
                    })();
              onClose();
              if (next === undefined) return;
              void sendMove(next, scope, onMoved);
            }}
          />
        );
      })}
    </>
  );
}
