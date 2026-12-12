import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@/components/icons/icon";

import { BottomSheet } from "@/components/ui/sheet";
import { MoveRows, sendParent, type MoveAxis } from "@/components/move-rows";
import { MoveUnderView } from "@/components/move-under-view";
import { useOrder } from "@/hooks/use-order";
import { usePaneRelation } from "@/hooks/use-pane-relation";
import { canPlace, moveEdges, spaceMoveEdges, type SpaceRow } from "@/lib/order-move";
import { placeTargets } from "@/lib/pane-tree";
import { UnseenMark } from "@/components/ui/unseen-mark";
import { WalkyIcon, WalkyOffIcon } from "@/components/walky-icon";
import { ActionRow, DestructiveActionRow, RenameView } from "@/components/action-sheet-rows";
import { TrickMenuGroups } from "@/components/trick-menu-group";
import type { TricksStore } from "@/lib/tricks/store";
import { HostChip } from "@/components/host-chip";
import { useHostWriteBlock, useCrew } from "@/components/crew-provider";
import { useActionEcho } from "@/hooks/use-action-echo";
import { usePendingConfirm } from "@/hooks/use-pending-confirm";
import { useLocale } from "@/hooks/use-locale";
import * as api from "@/lib/api";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import { shortcutTarget } from "@/lib/shortcuts/target";
import { useMuxCapability, useMuxName } from "@/lib/mux-capability";
import { branchOffOffered } from "@/lib/branch-off";
import { setStatus } from "@/lib/status";
import { stampTopology } from "@/lib/poll-intent";
import { CrossfadeText } from "@/components/ui/crossfade-text";
import { paneRowKey } from "@/lib/hosts";
import { paneName, soleTabName } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { dropPin, pinMatcher, setPinned, usePins } from "@/lib/pins";
import { isTrickPane } from "@/lib/tricks/places";
import { rowMenu, type RowFacts, type RowKind } from "@/lib/row-menu";
import { isUnseen } from "@/lib/triage";
import { usePaneSeen } from "@/hooks/use-pane-seen";
import type { PaneView } from "@/lib/pane-view";
import type { AgentView, TabView } from "@/lib/types";
import type { Scope } from "@/lib/scope";

interface PaneActionsSheetProps {
  open: boolean;
  onClose: () => void;
  /** The pane these actions target. Null while nothing is selected (sheet closed). */
  pane: AgentView | null;
  /** Session scope for the rename/close writes (undefined = primary). */
  scope?: Scope;
  /** This device isn't authorised to write — show a read-only note instead of the actions. */
  readOnly?: boolean;
  /**
   * What is on screen is a SAVED COPY, or the pane has not answered lately (`lib/liveness.ts`): the
   * ids here may name panes that no longer exist or have been reused, so Rename, Focus, Close and
   * the branch-off are replaced by a note, exactly as `readOnly` replaces them. Pin stays: it is
   * this device's own preference and writes nothing to the machine.
   */
  savedCopy?: boolean;
  /** Fired after a successful rename so the parent can revalidate. The sheet also stamps a topology
   *  burst (lib/poll-intent.ts), so the label lands within a beat even when that read is early. */
  onRenamed: () => void;
  /** Fired after a successful close, with the closed pane id — the parent navigates Home if it's the
   *  pane currently open, or revalidates so it drops out of the list. */
  onClosed: (paneId: string) => void;

  /* The READ rows. All are optional and all are omitted by the pane strip, because they only
   * mean anything for the pane you are LOOKING AT: "find in output" searches the buffer this screen
   * has already fetched, and a strip pill can open this sheet on a pane whose output was never
   * loaded. The pane header passes them; the strip does not. Each is `undefined` when the caller has
   * nothing to offer (no buffered output yet; no agent session, so no transcript; a device that never
   * asked for zen), and a row with no callback is HIDDEN — the same "a sheet is a list of things you
   * can do" rule the capability gates below follow. The sheet closes itself before firing any of
   * them, so the surface a row leads to (the header's find bar, the history route, the bare mirror)
   * is the only thing on screen when it arrives. */

  /** Open find-in-output. The pane header's find bar takes over the header row. */
  onFind?: () => void;
  /** Open the agent's own transcript. */
  onHistory?: () => void;
  /** Copy the pane's buffered terminal output to the clipboard. The sheet closes and a status toast
   *  reports the result. Gated by the caller on there being output AND a usable clipboard (it is
   *  absent over plain HTTP, a supported deploy), so an unusable row is HIDDEN — the same "a row is a
   *  thing you can do" rule find/history/zen follow. */
  onCopyOutput?: () => void;
  /**
   * Open the pane's Messages sheet (M62): the walky talky messages kept for this pane, newest first. A
   * read in the sense find and history are, so the row sits with them and outside every write gate. The
   * pane view passes it; the strip does not, and absence is the gate as it is for the others.
   */
  onMessages?: () => void;
  /** Open this pane's own settings — today one switch, the prompt-cache warning (ADR 0042).
   *
   *  The FOURTH read row, and it is a read in the sense the other three are: it changes a preference on
   *  this collie and types into nothing. Absence is the gate, as it is for find, history and zen — the
   *  pane strip passes no callback, so a strip pill opens the sheet it always did. */
  onSettings?: () => void;
  /**
   * Open the Report a problem sheet for this pane (ADR 0123). A read in the sense the others are: it
   * opens a sheet that sends nothing on its own. The pane view passes it for a pane on this machine only
   * (a crew member's pane is the next slice); absence is the gate, as for the rows above.
   */
  onReport?: () => void;
  /**
   * Open on the rename view instead of the action list. The pane name in the header opens Pane
   * settings (1.17.0) and its Rename row lands here, so there is one rename flow and not two. Read
   * when the sheet opens; ignored where the pane cannot be renamed.
   */
  openInRename?: boolean;
  /**
   * Open with the Close row already armed ("Tap again to close"), so one more tap closes. The Actions
   * palette's Close pane (ADR 0165) opens the menu this way: the confirm a person sees is this sheet's
   * own, and nothing closes without a tap on it. Read when the sheet opens, like {@link openInRename}.
   */
  armCloseOnOpen?: boolean;
  /**
   * WHICH BODY THE PANE DRAWS, and the one place that value is written (ADR 0071's shape).
   *
   * Absent is the gate, as it is for find, history and zen: the pane view always passes it since
   * Chat became the default (1.17.0, ADR 0082), and a caller with no body to switch passes nothing.
   *
   * It lives here rather than in the header or on the belt for three reasons. ADR 0009 makes a
   * generic menu the place a pane's actions live, and Find and History are already in it. 1.9.0
   * spent a whole milestone clearing chrome, so the header names the workspace alone and the belt
   * is already eight items on a small phone. And two taps is the right price for a choice made
   * rarely, which ONE STANDING PER-DEVICE VALUE makes it: there is no per-pane override, so this is
   * a thing you set, not a thing you flick.
   */
  paneView?: PaneView;
  /** Write the standing choice. Required alongside {@link paneView}; both or neither. */
  onPaneViewChange?: (view: PaneView) => void;
  /**
   * Why THIS pane keeps the terminal whatever the standing choice says — a pane with no session, a
   * machine one release behind, a multiplexer that keeps no session log at all.
   *
   * The row never hides on it. A control that disappears on some panes is how an operator concludes
   * the app is broken, and it would be worst for exactly the person whose standing mode is Chat:
   * their pane would open on the terminal with nothing saying why.
   */
  paneViewNote?: string;
  /** Enter zen mode — hide every Collie surface and leave the mirror alone on the screen.
   *
   *  The THIRD read row, and it is gated twice through this one prop: `Settings → Zen mode` decides
   *  whether this phone offers zen at all, and the pane header only passes a callback when there is
   *  buffered output to look at. Absence IS the gate, exactly as it is for find and history above —
   *  a device that never asked for zen sees a sheet byte-identical to today's. */
  onZen?: () => void;

  /**
   * Every pane the caller's list holds, agents and shells. The pins store reads it on a pin or unpin
   * to tell a live pin from a dormant one and to spot a reused pane id (lib/pins.ts). Omit and only
   * this pane counts as live.
   */
  herd?: readonly AgentView[];
  /**
   * After a pin or unpin, with the pane and its new state. The dashboard passes it, because the row
   * moves right there and is the answer (it scrolls the row into view and focuses it). Omit, as the
   * pane view does, and a success toast says it instead, because the outcome is on another screen.
   */
  onPinChange?: (pane: AgentView, pinned: boolean) => void;
  /**
   * WHICH ROW OPENED THIS MENU. `lib/row-menu.ts` says which entries that kind of row has, and the sheet draws
   * exactly those, so the phone's list, the large-screen sidebar, the pane row and the pane's own header menu
   * cannot drift. Default `list-pane`: the phone's list.
   */
  row?: RowKind;
  /** The pane is the one on screen. Opening a pane marks it seen, so its menu offers no Mark as unseen. */
  paneOpen?: boolean;
  /**
   * The sidebar's two acts on this device's layout (ADR 0120): put the pane in the column, or beside it. Drawn
   * first, and only for the `sidebar-pane` row; they change no pane, so no write gate covers them. The caller
   * closes nothing: the sheet closes itself before it runs one.
   */
  onOpenHere?: () => void;
  onOpenBeside?: () => void;
  /**
   * Fired after a manual Mark as seen / Mark as unseen answers, so the list that holds the row can read again.
   * The row itself is drawn by the table (`row`, `paneOpen`) and by the machine's `paneSeen`, not by this callback.
   */
  onSeenChange?: (paneId: string, seen: boolean) => void;
  /**
   * Open "New agent in a worktree" for this pane (ADR 0089): the New page with "New worktree" on,
   * on this pane's repo.
   *
   * Absence is the first gate, as it is for the read rows: the caller passes it only for a pane whose
   * space sits in a Git repo. The sheet adds the other itself, because it is the same on every door:
   * the pane's own machine declares `createWorktree` (ADR 0126: the worktree is made where the pane's
   * folder is, and a crew forwards the route there). A write, so read-only hides it too.
   */
  onBranchOff?: () => void;
  /**
   * The pane is a durable program's conversation (a pane with no screen). Its sheet holds the writes only:
   * no Pin to top, since the conversation list orders itself and ignores pins, and Close says what it
   * closes (durable-simple, 2026-10-13).
   */
  conversation?: boolean;
  /**
   * AGENT VIEWS, the session's third body (components/agent-view-screen.tsx, hooks/use-agent-view-pane.ts).
   * Absent on a pane that has none (a shell, a durable conversation, a bridge without agent views, no
   * trick that offers one): the sheet is byte-identical to before.
   *
   * With a view on, the body switch row above becomes the way back: while the view shows it opens the
   * standing body (Chat or Terminal) for this session and leaves the view on, and while that body shows a
   * "<name> view" row returns. One switch row per trick that offers a view, labelled with the trick's
   * name; at most one is on, and the bridge's answer is what they show. `onSwitch` is a write, absent
   * where nothing may write, and then no switch row is drawn.
   */
  agentViews?: {
    /** One per trick that offers a view: its id, its name cut for the row, and whether its view is on. */
    rows: readonly { readonly trick: string; readonly label: string; readonly on: boolean }[];
    /** The name of the view that is on, cut for the row; undefined with none on. */
    label: string | undefined;
    on: boolean;
    /** The view is on screen. */
    showing: boolean;
    onShow: () => void;
    onSwitch?: (trick: string, on: boolean) => Promise<string | null>;
  };
  /** The tricks store the trick groups read, for a test or the playground. Absent: the app's own. */
  tricksStore?: TricksStore;
  /** The button the sheet was opened from, when a tap on it opened it: on a wide window the sheet is then
   *  a menu beside it (ui/sheet.tsx `anchor`). Absent for a hold, the Actions palette or a shortcut. */
  anchor?: RefObject<HTMLElement | null>;
  /** The menu was opened by the Pane menu key: beside its button, the first row takes the focus (ui/sheet.tsx `focusFirstRow`). */
  focusFirstRow?: boolean;
  /**
   * The ids of the panes drawn beside this one in the list the menu was opened from, in their order, and the way
   * that list runs, for the Move entries (ADR 0202). Absent: no Move (the header menu, a list not in place order).
   */
  move?: { readonly ids: readonly string[]; readonly axis: MoveAxis } | { readonly rows: readonly SpaceRow[]; readonly axis: MoveAxis };
  /**
   * The list the menu was opened from is in place order, and this device may write there: the row may offer Move under
   * and Move out (ADR 0205). The sessions the picker lists come from `herd`, in the order of `tabs`. Absent: neither entry
   * (the header menu, a list not in place order). The sheet adds the rest itself: the pane's own machine says `paneRelation`
   * 2 or more, and the multiplexer holds no parent for the row (`canPlace`).
   */
  parent?: { readonly tabs?: readonly TabView[] | undefined };
}

const NO_HERD: readonly AgentView[] = [];

type Mode = "actions" | "rename" | "under";

// The actions for a single pane. THREE entry points, one sheet: long-pressing (or re-tapping) a pane
// pill in the strip, the ⋮ button in the pane header — which is why find, history and zen live
// here rather than in a second menu of their own — and a hold on a dashboard row (ADR 0070). The
// header used to spend two of its four slots on those two icons; the pane already had a menu, so they
// became rows in it.
// Rename (set/clear its label) and close (kill). Opens on an action-list view; rename is a second
// tap away so the sheet doesn't shove a keyboard-triggering input at you just to close a pane. The
// action rows + rename view are the SHARED pieces (action-sheet-rows) the tab sheet also uses, so the
// two stay identical. The label is user text rendered only into an <input> value / text node — never
// markup — so it stays within the pane-output XSS boundary. Both actions are writes, so under
// read-only they're replaced by a note.
/** The icon of a row of this sheet. */
const ROW_ICON = "size-4 shrink-0 text-muted-foreground";

/**
 * Pin or unpin a pane on this device, the Pin to top row's act: the pin store's write, then the answer,
 * either the caller's (the dashboard moves the row and shows it) or a toast. The Actions palette's
 * `pin_pane` runs the same function from the pane view (ADR 0165).
 */
export function togglePanePin(input: {
  pane: AgentView;
  pinned: boolean;
  herd: readonly AgentView[];
  onPinChange?: ((pane: AgentView, pinned: boolean) => void) | undefined;
}): void {
  const next = !input.pinned;
  setPinned(input.pane, next, input.herd);
  if (input.onPinChange) input.onPinChange(input.pane, next);
  else setStatus(next ? t("paneActions.pin.done") : t("paneActions.unpin.done"), "success");
}

/**
 * Where the body switch row takes the operator: the other body, or, while an agent view shows, the
 * standing body itself (the way back from the view, which leaves it on).
 */
function bodyRowTarget(paneView: PaneView, viewShowing: boolean): PaneView {
  if (viewShowing) return paneView;
  return paneView === "chat" ? "terminal" : "chat";
}

export function PaneActionsSheet({
  open,
  onClose,
  pane,
  scope,
  readOnly = false,
  savedCopy = false,
  onRenamed,
  onClosed,
  onFind,
  onHistory,
  onCopyOutput,
  onSettings,
  onReport,
  onMessages,
  openInRename = false,
  armCloseOnOpen = false,
  onZen,
  paneView,
  onPaneViewChange,
  paneViewNote,
  herd = NO_HERD,
  onPinChange,
  row = "list-pane",
  paneOpen = false,
  onOpenHere,
  onOpenBeside,
  onSeenChange,
  onBranchOff,
  conversation = false,
  agentViews,
  tricksStore: trickStore,
  anchor,
  focusFirstRow,
  move,
  parent,
}: PaneActionsSheetProps) {
  useLocale();
  const tabFirst = useTabNameFirst();
  const renameHint = tabFirst && pane !== null && soleTabName(pane) !== null ? t("paneActions.rename.tabNameFirstHint") : undefined;
  // Whether this pane is pinned on this device, read live from the store so the row's word is right
  // on every door (lib/pins.ts).
  const pins = usePins();
  const pinned = pane !== null && pinMatcher(pins)(pane);
  // A list can refresh after a 409 while the sheet still holds the pane from the long press.
  const currentPane = pane === null || herd === NO_HERD
    ? pane
    : herd.find((candidate) => paneRowKey(candidate) === paneRowKey(pane));
  const paneUnseen = currentPane != null && isUnseen(currentPane);
  const [markingSeen, setMarkingSeen] = useState(false);
  // A session that turned its walky talky off (M89): the Messages row says so.
  const walkyOff = pane?.walkyOff === true;
  const [mode, setMode] = useState<Mode>("actions");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  // Close runs under the shared press echo (hooks/use-action-echo.ts) rather than a bare `closing`
  // boolean. The bare boolean acknowledged the tap with a spinner and NOTHING else; on success the
  // sheet slid away and the row itself did not disappear from the strip until the next poll landed
  // (up to ~1.5s later), so the gap between "I confirmed a kill" and any visible consequence was
  // long enough to re-tap. The echo closes that gap at the control: `run` buzzes and goes `pending`
  // synchronously with the tap, before any network wait. The ✓ phase is never reached here — the
  // success branch closes the sheet — and that is correct: the pane VANISHING is the outcome, and a
  // success `setStatus` on top of it would announce a fact the screen is already making.
  const closeEcho = useActionEcho();
  const { pending, confirm, reset, arm } = usePendingConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  // Rename and close are writes, and both are §10.3 writes to a specific machine — the PANE's, read
  // off the row rather than from the ambient scope, because a pane's host is the only thing that
  // says where closing it kills a terminal. Undefined on a solo install and on a reachable host, so
  // this sheet is byte-identical to today everywhere except a crew with a quiet member.
  const hostBlock = useHostWriteBlock(pane?.host);
  // What the multiplexer underneath can actually do to a pane (M10/06) — asked per row, below.
  // Asked of the PANE's own machine, for `hostBlock`'s reason one step on (M22/03): a member runs
  // its own multiplexer, so a row this sheet offers has to be a row that machine can carry out.
  // Undefined on a solo install and for a pane on the lead, which is the lead's own answer.
  // The session comes off the sheet's scope (M55): a program session's panes answer for their program.
  const paneHost = { host: pane?.host, session: scope?.session };
  const canRename = useMuxCapability("renamePane", paneHost);
  const canClose = useMuxCapability("closePane", paneHost);
  const canFocus = useMuxCapability("setFocus", paneHost);
  // Asked of the PANE's own machine, like the rows above: the worktree is made where the pane's folder
  // is (ADR 0126), and a crew forwards the create there. In the session the sheet acts in (M55): a
  // program session makes no worktree, whatever its terminal neighbour can do.
  const canWorktree = useMuxCapability("createWorktree", paneHost);
  // The seen route's number of the pane's own machine: the Mark seen row stays out until a bridge says it has it.
  const paneSeen = usePaneSeen(pane?.host);
  // The order route's number of the pane's own machine (ADR 0202): no Move entry until a bridge says it has it.
  const order = useOrder(pane?.host);
  // The relation contract's number of the same machine (ADR 0205): no Move under or out until it says 2 or more.
  const relation = usePaneRelation(pane?.host);
  const edges =
    move !== undefined && pane !== null && (order ?? 0) >= 1
      ? "rows" in move
        ? spaceMoveEdges(move.rows, pane.paneId)
        : moveEdges(move.ids, pane.paneId)
      : undefined;
  // THE ROW MENU TABLE (lib/row-menu.ts): which entries this row has. The capability reads above stay the
  // truth about what the machine can do; the table takes them as facts and says which rows to draw.
  const facts: RowFacts = {
    kind: row,
    can: { rename: canRename.capable, focus: canFocus.capable, close: canClose.capable, worktree: branchOffOffered(canWorktree.capable) },
    paneSeen,
    conversation,
    open: paneOpen,
    branchOff: onBranchOff !== undefined,
  };
  if (edges !== undefined) facts.move = edges;
  // THE PICKER'S ROWS (ADR 0205), by the live herd so a poll that lands while the sheet is open is what it lists.
  const targets =
    parent !== undefined && pane !== null && currentPane != null && canPlace({ route: relation, writable: !readOnly && !savedCopy && !hostBlock, source: currentPane.relation?.source, unpaned: currentPane.unpaned === true })
      ? placeTargets(herd === NO_HERD ? [pane] : herd, currentPane, parent.tabs)
      : undefined;
  if (targets !== undefined && currentPane != null) {
    facts.parent = { source: currentPane.relation?.source, unpaned: currentPane.unpaned === true, targets: targets.length };
  }
  if (currentPane != null) facts.pane = { kind: currentPane.kind, status: currentPane.status, lastActiveAt: currentPane.lastActiveAt, trick: isTrickPane(currentPane) };
  const menu = rowMenu(facts);
  const canToggleSeen = menu.includes("mark_seen");
  const [focusing, setFocusing] = useState(false);
  // The mux name for the "Focus in <mux>" row and its toast — see `focusMux` below for why this
  // is gated to panes on the LOCAL machine before it's trusted.
  const localMuxName = useMuxName();
  const { lead } = useCrew();
  // `useMuxName()` always answers for the collie THIS PAGE IS RUNNING ON (its own `/api/config`,
  // never a peer's — see that hook's own comment). A pane's `host` is undefined on a solo install
  // and, on a crew, is the LEAD's own id for a lead-hosted pane (lib/types.ts's doc on `host`) — so
  // either of those means "focus" runs on the mux this page already knows the name of. A pane whose
  // `host` names some OTHER member may be driven by a different multiplexer entirely, and naming the
  // local one would be a guess dressed as a fact. `focusMux` is `""` in that case, which is also the
  // "bridge hasn't answered yet" case `useMuxName()` itself returns — both get the same generic,
  // never-wrong fallback copy below.
  const focusMux = pane?.host === undefined || pane.host === lead ? localMuxName : "";

  // Reset to the action list — and reprefill the label — whenever the sheet opens on a (new) pane,
  // AND whenever it closes, so reopening never lands you mid-rename. Intentionally NOT keyed on the
  // live label, so a background poll landing while you type can't clobber your edit.
  useEffect(() => {
    setMode(open && openInRename && canRename.capable ? "rename" : "actions");
    if (!open) return;
    setLabel(pane?.paneLabel ?? "");
    reset();
    if (armCloseOnOpen && pane && canClose.capable) arm(pane.paneId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pane?.paneId]);

  // Autofocus the label input when rename mode opens, so the phone keyboard pops without a second tap.
  useEffect(() => {
    if (mode === "rename") inputRef.current?.focus();
  }, [mode]);

  async function save() {
    if (!pane || saving || savedCopy) return;
    const next = label.trim();
    setSaving(true);
    try {
      const res = await api.renamePane(pane.paneId, next, scope);
      if (res.ok) {
        setStatus(next ? t("paneActions.status.renamed") : t("paneActions.status.labelCleared"), "success");
        // The same catch-up as a close. The bridge pokes its own re-read before it answers but does
        // not wait for it, so the revalidate below can still read the old name; the burst brings
        // the new one within a beat instead of after a gap timed for an idle screen.
        stampTopology();
        onRenamed();
        onClose();
      } else {
        setStatus(describeApiError(res, t("paneActions.status.renameFailed")), "error");
      }
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      setSaving(false);
    }
  }

  // Two-tap: the first tap arms (row flips to "Tap again to close"), the second closes.
  //
  // The echo's `action` must resolve the bridge's verdict as a boolean, and BOTH failure branches
  // stay here rather than moving to `lib/mutate.ts`: this row already reports every refusal in its
  // own words (`closeFailed` is the fallback for a body that carried none), so it is not a swallow
  // site. `pane` is copied to a local first — narrowing does not survive into the async closure.
  async function requestClose() {
    if (!pane || closeEcho.pending || savedCopy) return;
    const target = pane;
    if (!confirm(target.paneId)) return;
    await closeEcho.run(target.paneId, async () => {
      try {
        const res = await api.closePane(target.paneId, scope);
        if (!res.ok) {
          setStatus(describeApiError(res, t("paneActions.status.closeFailed")), "error");
          return false;
        }
        onClose();
        // A pane closed from Collie takes its pin with it (ADR 0070), on every door this sheet has.
        // A pane closed in the terminal only leaves its pin dormant: absence never prunes.
        dropPin(target);
        // Same catch-up as a create: the list the operator just closed a pane out of should not
        // wait out an idle-timed gap to show it gone.
        stampTopology();
        onClosed(target.paneId);
        return true;
      } catch (e) {
        setStatus(describeThrownError(e), "error");
        return false;
      }
    });
  }

  /**
   * Put this pane on the operator's own screen.
   *
   * The ONE act in the app that moves a terminal nobody is holding, which is why it is a row you
   * tap and never a consequence of navigating (ADR 0031). No confirm: it is reversible by the
   * operator's own keyboard, unlike the close below it.
   *
   * The sheet closes on success, because the answer to "show it in the terminal" is on the other
   * screen and the operator is about to look there.
   */
  async function showInTerminal() {
    if (!pane || focusing || savedCopy) return;
    setFocusing(true);
    try {
      const res = await api.focusPane(pane.paneId, scope);
      if (res.ok) {
        setStatus(t("paneActions.focus.done"), "success");
        onClose();
      } else {
        setStatus(describeApiError(res, t("paneActions.focus.failed")), "error");
      }
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      setFocusing(false);
    }
  }

  /**
   * Pin or unpin this pane on this device. Close first, then act, for the reason the find row
   * states: the sheet's focus-restore then runs before whatever the caller does with focus.
   */
  function togglePin() {
    if (!pane) return;
    onClose();
    togglePanePin({ pane, pinned, herd, onPinChange });
  }

  async function toggleSeen(nextSeen: boolean) {
    if (!pane || markingSeen || savedCopy) return;
    const target = pane;
    setMarkingSeen(true);
    try {
      const res = await api.setPaneSeen(target.paneId, nextSeen, scope);
      if (res.ok) {
        setStatus(t(nextSeen ? "paneActions.markSeen.done" : "paneActions.markUnseen.done"), "success");
        onClose();
        stampTopology();
        onSeenChange?.(target.paneId, nextSeen);
      } else {
        setStatus(
          describeApiError(res, t(nextSeen ? "paneActions.markSeen.failed" : "paneActions.markUnseen.failed")),
          "error",
        );
        stampTopology();
        onSeenChange?.(target.paneId, !nextSeen);
      }
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      setMarkingSeen(false);
    }
  }

  const confirming = !!pane && pending === pane.paneId;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      anchor={anchor}
      focusFirstRow={focusFirstRow}
      title={
        pane ? (
          // Every row below acts on THIS pane on THIS machine — rename, close, focus — so the
          // machine belongs beside the name in the one place every one of those rows sits under:
          // the title. `HostChip` self-hides on a solo install (its own `multi` gate), so this
          // row is byte-identical to the old plain-string title everywhere except a crew.
          //
          // The pane name truncates; the host does not. `min-w-0 truncate` on the name plus
          // `HostChip`'s own `shrink-0` is what makes that trade: the host is short, bounded, and
          // is the disambiguator that makes "close" and "focus" safe to tap — a truncated machine
          // name is worse than a truncated pane name, because it is the half that keeps you from
          // acting on the wrong one.
          <span className="flex min-w-0 items-center gap-1.5">
            <span data-slot="pane-actions-title-name" className="min-w-0 truncate">
              <CrossfadeText text={paneName(pane, { tabNameFirst: tabFirst })} identity={paneRowKey(pane)} />
            </span>
            <HostChip host={pane.host} variant="target" />
          </span>
        ) : (
          t("paneActions.title.fallback")
        )
      }
    >
      {/* The READ rows lead, and they sit OUTSIDE the read-only / host-unreachable gates below on
          purpose. Neither of those refusals is about them: find searches a buffer this phone already
          holds, and history opens a transcript the lead reads off its own disk — a device that may
          not write, or a member machine that has stopped answering, takes away nothing either one
          needs. Folding them under the gate would have made "the machine is quiet" the reason you
          cannot search the last output you got from it, which is precisely when you want to.
          They lead rather than trail because they are the cheap, repeatable, reversible half of this
          sheet; rename and close are the half you arrive at deliberately.
          Hidden in `rename` mode with the rest of the list — that view is a sub-screen, not a
          section.
          Pin to top / Unpin (ADR 0070) is the LAST of them, so no row the operator knows moves on
          the ⋮, and so the first row on the two doors that pass no reads (a dashboard row's hold, the
          pane pill's hold). It is a read in the same sense as settings: it changes this device and
          types into no terminal, so a read-only device and a pane on a quiet machine can still pin. */}
      {mode === "actions" && pane && (
        <div className="mb-1 flex flex-col gap-1">
          {/* The sidebar's own two acts lead (the table's `open_here` and `open_beside`). They put the pane in
              this device's layout and write nothing, so they sit outside every gate below. */}
          {menu.includes("open_here") && onOpenHere && (
            <ActionRow
              icon={<Icon name="open-here" className={ROW_ICON} />}
              label={t("wide.openHere")}
              onClick={() => {
                onClose();
                onOpenHere();
              }}
            />
          )}
          {menu.includes("open_beside") && onOpenBeside && (
            <ActionRow
              icon={<Icon name="open-beside" className={ROW_ICON} />}
              label={t("wide.openBeside")}
              onClick={() => {
                onClose();
                onOpenBeside();
              }}
            />
          )}
          {onFind && (
            <ActionRow
              icon={<Icon name="find-in-pane" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("chat.find.label")}
              target={shortcutTarget("find")}
              onClick={() => {
                // Close FIRST, then act. Both land in one React event, so the sheet unmounts in the
                // same commit that mounts the find bar — see the focus note in agent-chat.tsx.
                onClose();
                onFind();
              }}
            />
          )}
          {onHistory && (
            <ActionRow
              icon={<Icon name="history-screen" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("chat.history.label")}
              onClick={() => {
                onClose();
                onHistory();
              }}
            />
          )}
          {/* Copy the buffered terminal output. Same "act on the output you're looking at" family as
              find and history, so it sits with them. Close-then-act like the rows above — the copy
              fires inside this same tap, so the clipboard write still counts as user-initiated even as
              the sheet unmounts. */}
          {onCopyOutput && (
            <ActionRow
              icon={<Icon name="copy" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("chat.copyOutput.label")}
              onClick={() => {
                onClose();
                onCopyOutput();
              }}
            />
          )}
          {/* The pane's walky talky messages: one more way to LOOK at what happened here, so it sits with
              the looking rows. Close-then-act, for the reason the find row states. */}
          {onMessages && (
            <ActionRow
              // A session that turned its walky talky off (M89) wears the struck radio, and the row says so.
              icon={walkyOff ? <WalkyOffIcon className={ROW_ICON} /> : <WalkyIcon className={ROW_ICON} />}
              label={t(walkyOff ? "walky.off.row" : "walky.sheet.row")}
              onClick={() => {
                onClose();
                onMessages();
              }}
            />
          )}
          {/* THE BODY SWITCH, with find/history/copy above it: it is the same family — "look at this
              pane differently" — and it is the most standing of them, so it sits after the three
              you reach for inside one visit and before the two that take the screen over.
              Close-then-act, for the reason the find row states. The label names WHERE IT TAKES
              YOU, the way every row above it does. */}
          {paneView !== undefined && onPaneViewChange && (
            <ActionRow
              icon={
                bodyRowTarget(paneView, agentViews?.showing === true) === "terminal" ? (
                  <Icon name="view-terminal" className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Icon name="view-chat" className="size-4 shrink-0 text-muted-foreground" />
                )
              }
              label={t(bodyRowTarget(paneView, agentViews?.showing === true) === "terminal" ? "chat.mode.terminal" : "chat.mode.chat")}
              target={shortcutTarget("toggle_chat_terminal")}
              hint={paneViewNote}
              onClick={() => {
                onClose();
                onPaneViewChange(bodyRowTarget(paneView, agentViews?.showing === true));
              }}
            />
          )}
          {/* Back to the agent view, while Chat or the terminal stands in for it. Close-then-act. */}
          {agentViews !== undefined && agentViews.on && !agentViews.showing && agentViews.label !== undefined && (
            <ActionRow
              icon={<Icon name="view-preview" className={ROW_ICON} />}
              label={t("view.back", { name: agentViews.label })}
              onClick={() => {
                onClose();
                agentViews.onShow();
              }}
            />
          )}
          {/* The switch of each trick that offers a view is in that trick's group, after Close
              (TrickMenuGroups below): it is labelled with the trick's name, so it does not sit among
              Collie's own rows. */}
          {/* Pane settings sits between the looking rows and zen: it is the one row here that opens a
              control rather than a view, and it is still the cheap, reversible half of this sheet — a
              preference on this collie, typed into no terminal. Close-then-act, for the reason the find
              row states. */}
          {onSettings && (
            <ActionRow
              icon={<Icon name="pane-settings" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("paneActions.settings.label")}
              target={shortcutTarget("pane_settings")}
              onClick={() => {
                onClose();
                onSettings();
              }}
            />
          )}
          {/* Zen trails find and history rather than leading them: it is the same family — "look at
              the output differently" — but it is the one row here that takes the whole screen over,
              so it is the deliberate tap at the end of the run rather than the first thing under the
              thumb. Close-then-act, for the reason the find row states: both land in one React
              event, so the sheet unmounts in the same commit the chrome starts leaving. */}
          {onZen && (
            <ActionRow
              icon={<Icon name="zen-enter" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("chat.zen.label")}
              target={shortcutTarget("zen_mode")}
              onClick={() => {
                onClose();
                onZen();
              }}
            />
          )}
          {menu.includes("pin") && (
          <ActionRow
            icon={
              pinned ? (
                <Icon name="unpin" className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <Icon name="pin" className="size-4 shrink-0 text-muted-foreground" />
              )
            }
            label={pinned ? t("paneActions.unpin.label") : t("paneActions.pin.label")}
            onClick={togglePin}
          />
          )}
          {/* Report a problem trails Pin, so no row the operator knows moves when it appears.
              Close-then-act, for the reason the find row states. */}
          {onReport && (
            <ActionRow
              icon={<Icon name="report-problem" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("paneActions.report.label")}
              onClick={() => {
                onClose();
                onReport();
              }}
            />
          )}
        </div>
      )}
      {readOnly ? (
        <p className="py-2 text-sm text-muted-foreground">{t("paneActions.readOnly")}</p>
      ) : savedCopy ? (
        <p className="py-2 text-sm text-muted-foreground">{t("space.readOnly.savedCopy")}</p>
      ) : hostBlock ? (
        // Refused BEFORE anything is attempted (§10.3): no queue, no retry, no "try anyway" — the
        // lead would answer `host_unreachable` and the operator would be left guessing whether a
        // close half-landed. Offering the actions greyed out would suggest they're one tap from
        // working; naming the machine and its last-seen age says what to actually wait for.
        <p className="py-2 text-sm text-muted-foreground">
          {t("paneActions.hostBlockSuffix", { hostBlock })}
        </p>
      ) : mode === "actions" ? (
        <div className="flex flex-col gap-1">
          {/* Close kills a real terminal, and on a crew the sheet says which machine's — but that
              chip now lives in the TITLE row above (beside the pane name), since every row here,
              not just Close, acts on this pane's machine. Nothing to render here on its own. */}
          {/* Each row asks its OWN capability, not one "can this sheet do things" flag: a
              multiplexer that renames but will not close is an ordinary shape, and a single gate
              would take the other row down with it. A row a multiplexer cannot back is HIDDEN — the
              sheet is a list of things you can do, and a permanently dead entry in it is worse than
              a shorter list (the same argument the host block above makes about greying out). Both
              rows are present on every adapter shipped today. */}
          {menu.includes("rename") && (
            <ActionRow
              icon={<Icon name="edit" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("paneActions.rename.label")}
              hint={renameHint}
              onClick={() => setMode("rename")}
            />
          )}
          {menu.includes("focus") && (
            <ActionRow
              icon={<Icon name="focus-on-machine" className="size-4 shrink-0 text-muted-foreground" />}
              label={
                focusMux
                  ? t("paneActions.focus.labelWithMux", { mux: focusMux })
                  : t("paneActions.focus.labelFallback")
              }
              onClick={() => void showInTerminal()}
            />
          )}
          {/* A second agent in a worktree of this pane's repo (ADR 0089). Above Close, so the
              destructive row stays last; close-then-act, so the sheet is gone before the page opens. */}
          {menu.includes("branch_off") && (
            <ActionRow
              icon={<Icon name="branch-off" className="size-4 shrink-0 text-muted-foreground" />}
              label={t("paneActions.branchOff.label")}
              onClick={() => {
                onClose();
                onBranchOff?.();
              }}
            />
          )}
          {/* Move (ADR 0202), by the table: above Mark seen and Close, so the destructive row stays last. */}
          {pane && move !== undefined && (
            <MoveRows
              menu={menu}
              level="pane"
              id={pane.paneId}
              {...("rows" in move ? { rows: move.rows } : { ids: move.ids })}
              axis={move.axis}
              scope={scope}
              onClose={onClose}
              onMoved={onRenamed}
            />
          )}
          {/* Put the session under another one, or out of its parent (ADR 0205), by the table: right after the Move rows.
              Move under opens the picker, a second view of this sheet as Rename is; Move out is one tap. Both
              close the sheet and send one write, and a refusal says the bridge's own words in a toast. */}
          {menu.includes("move_under") && (
            <ActionRow
              icon={<Icon name="move-right" className={ROW_ICON} />}
              label={t("paneActions.moveUnder.label")}
              onClick={() => setMode("under")}
            />
          )}
          {menu.includes("move_out") && pane && (
            <ActionRow
              icon={<Icon name="move-left" className={ROW_ICON} />}
              label={t("paneActions.moveOut.label")}
              onClick={() => {
                onClose();
                void sendParent(pane.paneId, null, scope, onRenamed);
              }}
            />
          )}
          {/* Right above Close, below the Move rows (ADR 0201). A mark on a finished session (ADR 0003, 0201); the table
              (`mark_seen`) decides that this row, this pane and this machine have it. */}
          {canToggleSeen && (
            <ActionRow
              icon={
                paneUnseen ? (
                  <Icon name="done" className={ROW_ICON} />
                ) : (
                  <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    <UnseenMark on decorative className="size-3" />
                  </span>
                )
              }
              label={t(paneUnseen ? "paneActions.markSeen.label" : "paneActions.markUnseen.label")}
              disabled={markingSeen}
              onClick={() => void toggleSeen(paneUnseen)}
            />
          )}
          {menu.includes("close") && (
            <DestructiveActionRow
              icon={<Icon name="close-pane" className="size-4 shrink-0" />}
              label={conversation ? t("paneActions.close.conversation") : t("paneActions.close.label")}
              confirmLabel={t("paneActions.close.confirm")}
              closingLabel={t("paneActions.close.closing")}
              armed={confirming}
              // `pending` rather than `phaseOf(id)`: close is the only member of this echo group,
              // so the group flag says the same thing without needing a pane that may be null here.
              closing={closeEcho.pending}
              onClick={() => void requestClose()}
            />
          )}
          {/* An EMPTY sheet is the one case that must speak. Long-pressing a pane and being handed
              a blank box says nothing at all, so when every row is gone the adapter's own reason
              takes their place — hide the meaningless, explain the expected. */}
          {!menu.includes("rename") && !menu.includes("close") && !menu.includes("focus") && !menu.includes("branch_off") && !canToggleSeen && edges === undefined && !menu.includes("move_under") && !menu.includes("move_out") && (
            <p className="py-2 text-sm leading-snug text-muted-foreground">
              {canRename.note || canClose.note || canFocus.note || t("paneActions.empty.fallback")}
            </p>
          )}
        </div>
      ) : mode === "under" ? (
        <MoveUnderView
          targets={targets ?? []}
          onBack={() => setMode("actions")}
          onPick={(target) => {
            if (!pane) return;
            onClose();
            void sendParent(pane.paneId, target.paneId, scope, onRenamed);
          }}
        />
      ) : (
        <RenameView
          inputRef={inputRef}
          label={label}
          onLabelChange={setLabel}
          onSave={() => void save()}
          onBack={() => setMode("actions")}
          saving={saving}
          // A blank pane field clears the label (blank → null on the bridge), so Save stays enabled.
          canSave={true}
          placeholder={t("paneActions.rename.placeholder")}
          note={renameHint}
        />
      )}
      {/* THE TRICKS' GROUPS (the menu place, contract 2), after Collie's rows and Close, one per trick in
          a frame of its own under "From the trick <name>": a trick's rows, and its agent view switch. The
          rows freeze when the sheet opens. Agent sessions only; trick rows only where this device may
          write. */}
      {mode === "actions" && (
        <TrickMenuGroups
          open={open}
          pane={pane}
          canWrite={!readOnly && !savedCopy}
          {...(trickStore === undefined ? {} : { store: trickStore })}
          {...(agentViews === undefined ? {} : { views: agentViews.onSwitch === undefined ? { rows: agentViews.rows } : { rows: agentViews.rows, onSwitch: agentViews.onSwitch } })}
        />
      )}
    </BottomSheet>
  );
}
