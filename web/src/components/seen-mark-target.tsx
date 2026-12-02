import { useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { FOCUS_RING } from "@/components/ui/button";
import { usePaneSeen } from "@/hooks/use-pane-seen";
import { useLocale } from "@/hooks/use-locale";
import * as api from "@/lib/api";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { hasResizeObserver } from "@/lib/env";
import { t } from "@/lib/i18n";
import { stampTopology } from "@/lib/poll-intent";
import { canMarkSeen } from "@/lib/row-menu";
import { setStatus } from "@/lib/status";
import { isUnseen } from "@/lib/triage";
import type { Scope } from "@/lib/scope";
import type { AgentView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { mintRequestId } from "@/lib/worktree-name";

// THE UNSEEN MARK IS THE CONTROL (ADR 0201, addendum of 2026-12-02). The frequent act on a finished session nobody
// looked at is to clear its mark without opening it; the rare act is to set one. So on a row that shows the mark,
// a tap ON the mark marks the session seen, through the seen route (`POST /api/pane/<id>/seen`, a fresh `requestId`,
// the route's refusals in the status line), and the row does not open. "Mark as unseen" and "Mark as seen" stay in
// the row's menu.
//
// NO NEW LOOK. The mark stays where it is and keeps its look (ui/unseen-mark.tsx); only its reach grows. A row is a
// `<button>`, and a button cannot hold another, so the reach is a transparent button of its own, drawn over the row
// in the row's box (`data-row-box`), 44 by 44 px and centred on the mark, which this measures after every render and
// on every resize of the box. The row's text does not move. Only the keyboard's focus ring draws on it.
//
// A HOLD ON THE MARK IS A HOLD ON THE ROW. A press here belongs to the row in the same box (lib/row-hold-dom.ts): in
// a list whose rows can move, the list's hold arms the row; elsewhere the row's own long press is passed in
// (`hold`) and opens the menu at the mark, as a hold anywhere on the row does. A completed hold swallows the click,
// so only a tap marks.
//
// WHERE. Only on a row that shows the mark (`isUnseen`), that may be marked (`canMarkSeen`, the menu's own rule),
// whose machine has the route (`paneSeen` 1 or more), on a device that may write. Elsewhere nothing is drawn and the
// mark is the picture it was.

/** The reach of the mark: the app's touch floor. */
export const SEEN_MARK_REACH_PX = 44;

/** The pointer handlers of the row's own long press, passed on so a hold on the mark is a hold on the row. */
export interface RowHoldHandlers {
  onPointerDown?: (e: ReactPointerEvent) => void;
  onPointerMove?: (e: ReactPointerEvent) => void;
  onPointerUp?: (e: ReactPointerEvent) => void;
  onPointerLeave?: (e: ReactPointerEvent) => void;
  onPointerCancel?: (e: ReactPointerEvent) => void;
  onContextMenu?: (e: ReactMouseEvent) => void;
  onClickCapture?: (e: ReactMouseEvent) => void;
}

/** Whether a row's unseen mark is a control: the row shows the mark and the session may be marked. */
export function seenMarkTappable(pane: AgentView, paneSeen: number | undefined): boolean {
  return (paneSeen ?? 0) >= 1 && isUnseen(pane) && canMarkSeen(pane);
}

/** Mark one session seen from its row. A refusal says why in the status line; the poll brings the row back as seen. */
export async function markSeenFromRow(pane: AgentView, scope: Scope | undefined, onSeen?: () => void): Promise<void> {
  try {
    const res = await api.setPaneSeen(pane.paneId, true, scope, mintRequestId());
    stampTopology();
    if (res.ok) onSeen?.();
    else setStatus(describeApiError(res, t("paneActions.markSeen.failed")), "error");
  } catch (e) {
    setStatus(describeThrownError(e), "error");
  }
}

export function SeenMarkTarget({
  pane,
  scope,
  hold,
  onSeen,
}: {
  pane: AgentView;
  /** The pane's own address (`paneScope`): the route goes to the pane's machine. */
  scope: Scope | undefined;
  /** The row's own long press, for a row whose list does not move rows. */
  hold?: RowHoldHandlers;
  /** After the bridge took the mark: the caller reads the sessions again. */
  onSeen?: () => void;
}) {
  useLocale();
  const paneSeen = usePaneSeen(pane.host);
  const self = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const on = seenMarkTappable(pane, paneSeen);

  // Centre the reach on the mark, in the box's own coordinates. Read after every render (a rename, a badge or a fold
  // count moves the mark) and on every resize of the box (the width of the screen).
  useLayoutEffect(() => {
    const button = self.current;
    const box = button?.parentElement;
    if (!on || button === null || box === null || box === undefined) return;
    const place = () => {
      const mark = box.querySelector('[data-slot="unseen-mark"]');
      if (mark === null) return;
      const b = box.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      const half = SEEN_MARK_REACH_PX / 2;
      const next = { left: Math.round(m.left + m.width / 2 - b.left - half), top: Math.round(m.top + m.height / 2 - b.top - half) };
      setAt((prev) => (prev !== null && prev.left === next.left && prev.top === next.top ? prev : next));
    };
    place();
    if (!hasResizeObserver()) return;
    const watch = new ResizeObserver(place);
    watch.observe(box);
    return () => watch.disconnect();
  });

  if (!on) return null;
  return (
    <button
      ref={self}
      type="button"
      data-slot="seen-mark-target"
      aria-label={t("paneActions.markSeen.label")}
      aria-busy={busy || undefined}
      {...hold}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void markSeenFromRow(pane, scope, onSeen).finally(() => setBusy(false));
      }}
      // The reach takes no room and draws nothing: the mark under it is the picture.
      className={cn(
        "absolute z-[1] select-none [-webkit-touch-callout:none] rounded-md bg-transparent",
        FOCUS_RING,
        at === null && "invisible",
      )}
      style={{ width: SEEN_MARK_REACH_PX, height: SEEN_MARK_REACH_PX, left: at?.left ?? 0, top: at?.top ?? 0 }}
    />
  );
}
