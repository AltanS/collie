import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@/components/icons/icon";

import { BottomSheet } from "@/components/ui/sheet";
import { ActionRow, DestructiveActionRow, RenameView } from "@/components/action-sheet-rows";
import { HostChip } from "@/components/host-chip";
import { MoveRows } from "@/components/move-rows";
import { useAmbientHost, useHostWriteBlock } from "@/components/crew-provider";
import { useActionEcho } from "@/hooks/use-action-echo";
import { usePendingConfirm } from "@/hooks/use-pending-confirm";
import * as api from "@/lib/api";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { useMuxCapability } from "@/lib/mux-capability";
import { MOVE_ENTRIES, rowMenu, type RowFacts } from "@/lib/row-menu";
import { setStatus } from "@/lib/status";
import { stampTopology } from "@/lib/poll-intent";
import type { TabView } from "@/lib/types";
import type { Scope } from "@/lib/scope";
import { t, tn } from "@/lib/i18n";
import { useLocale } from "@/hooks/use-locale";
import { useOrder } from "@/hooks/use-order";
import { moveEdges } from "@/lib/order-move";

interface TabActionsSheetProps {
  open: boolean;
  onClose: () => void;
  /** The tab these actions target. Null while nothing is selected (sheet closed). */
  tab: TabView | null;
  /** Session scope for the rename/close writes (undefined = primary). */
  scope?: Scope;
  /** This device isn't authorised to write — show a read-only note instead of the actions. */
  readOnly?: boolean;
  /** A saved copy is on screen (see PaneActionsSheet.savedCopy): the writes are replaced by a note. */
  savedCopy?: boolean;
  /** Fired after a successful rename so the parent can revalidate (the label lands on the next poll). */
  onRenamed: () => void;
  /** Fired after a successful close, with the closed tab id — the parent falls back to "All"/Home if
   *  it was the selected/viewed tab, or revalidates so it drops out of the strip. */
  onClosed: (tabId: string) => void;
  /** Open on the rename view, as the pane sheet's `openInRename`: the Actions palette's Rename tab (ADR 0165). */
  openInRename?: boolean;
  /** Open with Close tab already armed, as the pane sheet's `armCloseOnOpen`: the palette's Close tab. */
  armCloseOnOpen?: boolean;
  /** The button the sheet was opened from, when a tap on it opened it: on a wide window the sheet is then
   *  a menu beside it (ui/sheet.tsx `anchor`). Absent for a hold, the Actions palette or a shortcut. */
  anchor?: RefObject<HTMLElement | null>;
  /** The ids of the tabs drawn beside this one, in their order, for the Move entries (ADR 0202). Absent: no Move. */
  siblings?: readonly string[];
}

type Mode = "actions" | "rename";

// Long-press actions for a single tab — the SAME structure as the pane sheet (the user asked for
// them to match): opens on an action-list view (Rename / Close tab), with rename tucked behind its
// own tap so opening the sheet never shoves a keyboard-triggering input at you. Shares the action
// rows + rename view (action-sheet-rows) with the pane sheet so the two can't drift. Two differences
// from a pane, both live-verified: a tab label can't be cleared (herdr stores "" literally and
// rejects null), so a blank field can't be saved; and closing a tab kills EVERY pane inside it, so
// the confirm names the blast radius. The label is user text rendered only into an <input> value /
// text node — never markup. Both actions are writes, so under read-only they're replaced by a note.
export function TabActionsSheet({
  open,
  onClose,
  tab,
  scope,
  readOnly = false,
  savedCopy = false,
  onRenamed,
  onClosed,
  openInRename = false,
  armCloseOnOpen = false,
  anchor,
  siblings,
}: TabActionsSheetProps) {
  useLocale();
  const [mode, setMode] = useState<Mode>("actions");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  // Same press echo as the pane sheet's close row, for the same reason and deliberately in the same
  // shape — these two sheets are required to stay identical, which is why their rows are shared
  // components. See components/pane-actions-sheet.tsx for the full argument; the short form is that
  // a spinner alone acknowledged nothing until the next poll dropped the tab out of the strip, and
  // this tap kills every pane in the tab, so it is the last one that should feel unheard.
  const closeEcho = useActionEcho();
  const { pending, confirm, reset, arm } = usePendingConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  // The tab verbs the multiplexer underneath declares (M10/06) — asked per row, below, and asked of
  // the machine the write will land on (M22/03), which is the same scope `hostBlock` reads.
  const canRename = useMuxCapability("renameTab", scope);
  const canClose = useMuxCapability("closeTab", scope);
  // A tab has no host of its own — the tab list is the LEAD's, and both writes here are addressed by
  // the ambient scope. So the chip names the machine the write will land on: `?h=` when set,
  // otherwise the lead. Nothing renders on a single-host install.
  const host = useAmbientHost(scope?.host);
  // Move (ADR 0202): only where that machine says it takes `POST /api/order`, and the strip passed the tabs beside it.
  const order = useOrder(host);
  const edges = siblings !== undefined && tab !== null && (order ?? 0) >= 1 ? moveEdges(siblings, tab.tabId) : undefined;
  // The entries of a tab chip's menu, by the row menu table (lib/row-menu.ts): the same table the pane sheets read.
  const facts: RowFacts = { kind: "tab", can: { rename: canRename.capable, close: canClose.capable } };
  if (edges !== undefined) facts.move = edges;
  const menu = rowMenu(facts);
  const hasRename = menu.includes("rename");
  const hasClose = menu.includes("close");
  const hasMove = MOVE_ENTRIES.some((entry) => menu.includes(entry));

  // Reset to the action list — and reprefill the label — whenever the sheet opens on a (new) tab, AND
  // whenever it closes, so reopening never lands you mid-rename. Intentionally NOT keyed on the live
  // label, so a background poll landing while you type can't clobber your edit. A door that names a
  // view (the Actions palette's Rename tab or Close tab) opens on it instead.
  useEffect(() => {
    setMode(open && openInRename && canRename.capable ? "rename" : "actions");
    if (!open) return;
    setLabel(tab?.label ?? "");
    reset();
    if (armCloseOnOpen && tab && canClose.capable) arm(tab.tabId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab?.tabId]);

  // Autofocus the label input when rename mode opens, so the phone keyboard pops without a second tap.
  useEffect(() => {
    if (mode === "rename") inputRef.current?.focus();
  }, [mode]);

  const trimmed = label.trim();

  async function save() {
    if (!tab || saving || !trimmed || savedCopy) return;
    setSaving(true);
    try {
      const res = await api.renameTab(tab.tabId, trimmed, scope);
      if (res.ok) {
        setStatus(t("space.tab.renamed"), "success");
        // The same catch-up as a close: the strip should not wait out an idle-timed gap to show
        // the new name (pane-actions-sheet.tsx says why the revalidate alone can read the old one).
        stampTopology();
        onRenamed();
        onClose();
      } else {
        setStatus(describeApiError(res, t("space.tab.renameFailed")), "error");
      }
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      setSaving(false);
    }
  }

  // Two-tap: the first tap arms (row flips to the blast-radius confirm), the second closes.
  //
  // Both failure branches stay at this call site — the refusal is already reported in this sheet's
  // own words, so it is not a `lib/mutate.ts` swallow site. No success `setStatus`: the tab leaving
  // the strip is the outcome, and the echo is the acceptance. `tab` is copied to a local first,
  // because narrowing does not survive into the async closure.
  async function requestClose() {
    if (!tab || closeEcho.pending || savedCopy) return;
    const target = tab;
    if (!confirm(target.tabId)) return;
    await closeEcho.run(target.tabId, async () => {
      try {
        const res = await api.closeTab(target.tabId, scope);
        if (!res.ok) {
          setStatus(describeApiError(res, t("space.tab.closeFailed")), "error");
          return false;
        }
        onClose();
        // Same catch-up as a create: the strip the operator just closed a tab out of should not
        // wait out an idle-timed gap to show it gone.
        stampTopology();
        onClosed(target.tabId);
        return true;
      } catch (e) {
        setStatus(describeThrownError(e), "error");
        return false;
      }
    });
  }

  const confirming = !!tab && pending === tab.tabId;
  // …and the same host is what decides whether either write may be attempted at all (§10.3). Same
  // gate as the pane sheet, one dimension up: undefined on a solo install and on a reachable host.
  const hostBlock = useHostWriteBlock(host);
  // Closing a tab kills every pane in it — name the blast radius on the confirm so it's honest. The
  // count rides on the tab record (snapshot `pane_count`); fall back to a plain confirm if it's 0.
  const paneCount = tab?.paneCount ?? 0;
  const confirmLabel = paneCount > 0 ? tn("space.tab.closeConfirm", paneCount) : t("space.tab.closeConfirmPlain");

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      anchor={anchor}
      title={tab ? t("space.tab.titleWithLabel", { label: tab.label }) : t("space.tab.titleFallback")}
    >
      {readOnly ? (
        <p className="py-2 text-sm text-muted-foreground">{t("space.tab.readOnly")}</p>
      ) : savedCopy ? (
        <p className="py-2 text-sm text-muted-foreground">{t("space.readOnly.savedCopy")}</p>
      ) : hostBlock ? (
        // Refused before it is attempted (§10.3) — closing a tab kills every pane in it, and a
        // half-known outcome on that is the worst one to hand somebody.
        <p className="py-2 text-sm text-muted-foreground">
          {t("space.tab.hostBlockSuffix", { hostBlock })}
        </p>
      ) : mode === "actions" ? (
        <div className="flex flex-col gap-1">
          <HostChip host={host} variant="target" className="mb-1 self-start" />
          {/* Per-row capability gating, one dimension up from the pane sheet and for exactly the
              same reasons — see the note there. The two sheets must stay identical in shape, which
              is why the rows themselves are shared components. */}
          {hasRename && (
            <ActionRow
              icon={<Icon name="edit" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("space.tab.rename")}
              onClick={() => setMode("rename")}
            />
          )}
          {/* Move (ADR 0202): left, right, to the start, to the end, by the table. Above the divider, away from Close. */}
          {tab !== null && siblings !== undefined && (
            <MoveRows menu={menu} level="tab" id={tab.tabId} ids={siblings} axis="x" scope={scope} onClose={onClose} onMoved={onRenamed} />
          )}
          {/* Rename and Close tab are never neighbours: Close ends every pane in the tab, so it sits
              last, behind a divider and a gap of its own (a thumb aiming at Rename must not reach it).
              The divider only draws when both rows do. */}
          {(hasRename || hasMove) && hasClose && (
            <hr data-slot="tab-actions-divider" className="my-2 border-border" />
          )}
          {hasClose && (
            <DestructiveActionRow
              icon={<Icon name="close-pane" className="size-4 shrink-0" />}
              label={t("space.tab.close")}
              confirmLabel={confirmLabel}
              closingLabel={t("space.tab.closing")}
              armed={confirming}
              // The only member of this echo group, so the group flag says the same thing as
              // `phaseOf(tabId)` without needing a tab that may be null here.
              closing={closeEcho.pending}
              onClick={() => void requestClose()}
            />
          )}
          {!hasRename && !hasClose && !hasMove && (
            <p className="py-2 text-sm leading-snug text-muted-foreground">
              {canRename.note || canClose.note || t("space.tab.empty.fallback")}
            </p>
          )}
        </div>
      ) : (
        <RenameView
          inputRef={inputRef}
          label={label}
          onLabelChange={setLabel}
          onSave={() => void save()}
          onBack={() => setMode("actions")}
          saving={saving}
          // A tab has no "clear" (herdr stores "" literally, rejects null), so a blank field can't be
          // saved — Save disables. This is the one rename difference from a pane.
          canSave={!!trimmed}
          placeholder={t("space.tab.placeholder")}
        />
      )}
    </BottomSheet>
  );
}
