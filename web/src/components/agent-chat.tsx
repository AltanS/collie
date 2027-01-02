import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useRevalidator } from "react-router";
import { useReadingReleasesKeyboard } from "@/hooks/use-reading-releases-keyboard";
import { useKeyboardOpen } from "@/hooks/use-keyboard";
import { useWidthClass } from "@/hooks/use-width-class";
import { useSheetPull } from "@/hooks/use-sheet-pull";
import { usePaneNavigation } from "@/components/pane-nav";
import { besideOf, useNewTabOrSheet } from "@/hooks/use-new-tab-or-sheet";
import { useShortcutHandler } from "@/hooks/use-shortcut-handler";
import { tabCreateKey, useSpaceActions } from "@/hooks/use-spaces";
import { isQuestion, shownStatus } from "@/lib/triage";
import { useNav } from "@/hooks/use-nav";
import { useNewEntry } from "@/hooks/use-new-entry";
import { useDashPrefs, openForCount } from "@/hooks/use-dash-prefs";
import { useAgentStart } from "@/hooks/use-agent-start";
import { useLaunchers } from "@/lib/launchers";
import { shortenHome } from "@/lib/shorten-home";
import { useNoPromptsGuard } from "@/hooks/use-no-prompts-guard";
import { buzz } from "@/lib/haptics";
import { handOf, mirrorFont, paneNavOf, suggestedPromptsOf, useDisplayPrefs } from "@/hooks/use-display-prefs";
import { useChatWindow } from "@/hooks/use-chat-window";
import { useStartupReadiness } from "@/hooks/use-startup-readiness";
import type { AgentLaunch } from "@/lib/agent-startup";
import { useChatReady } from "@/hooks/use-chat-ready";
import { startStatusOf, usePaneStart } from "@/hooks/use-pane-start";
import { useHandover, useHeldBody } from "@/hooks/use-handover";
import { isScrollbarPress } from "@/hooks/use-long-press";
import { useLatestReply } from "@/hooks/use-latest-reply";
import { useComposerOffscreenWatch } from "@/hooks/use-composer-offscreen";
import { finishedTurnKey, useMirrorImages } from "@/hooks/use-mirror-images";
import { useStableTerminalDraft } from "@/hooks/use-terminal-draft";
import { useLocale } from "@/hooks/use-locale";
import { isConnecting } from "@/lib/connection";
import { canCopyText, copyText } from "@/lib/clipboard";
import { t, type MessageKey } from "@/lib/i18n";
import { savedAtLabel } from "@/lib/format";
import { SETTLE_DEADLINE_MS, settleAfterSend } from "@/lib/harness/guard";
import { currentStatus, releaseStatus, setStatus } from "@/lib/status";
import { setFollowing as publishFollowing } from "@/lib/poll-intent";
import { useHarnessStatusLineShown } from "@/lib/harness-prefs";
import { stopFor } from "@/lib/harness-bar";
import { useAutoZenEnabled, useZenEnabled } from "@/lib/zen";
import { useFloatingClear } from "@/hooks/use-floating-clear";
import { useMediaQuery } from "@/hooks/use-media-query";
import { setStripsCollapsed, useStripsCollapsed } from "@/lib/strips-collapsed";
import { ChatMessageList, TailRoomContext, type ChatMessageListHandle } from "@/components/ui/chat/chat-message-list";
import { StretchTextContext } from "@/components/markdown-text";
import { FabButton } from "@/components/ui/fab";
import { Button, FOCUS_RING, FOCUS_RING_INSET, HOVER_FILL, TRIGGER_OPEN } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { BottomSheet, SHEET_BODY_STICKY } from "@/components/ui/sheet";
import { DisplayPrefsContent } from "@/components/display-prefs";
import { Collapse, CollapseSwap } from "@/components/ui/collapse";
import { AuthedImageCard } from "@/components/authed-image-card";
import { RouteHeader } from "@/components/app-header";
import { HeaderStatus } from "@/components/header-status";
import { AgentStart } from "@/components/agent-start";
import { AnsiOutput } from "@/components/ansi-output";
import { OutputZoom } from "@/components/output-zoom";
import { CardDock, dockFits, hasDialogCard } from "@/components/card-dock";
import { detectNoEchoPrompt } from "@/lib/no-echo";
import { SessionTrickCards, useSessionProposalWaiting } from "@/components/session-trick-card";
import { AskCard } from "@/components/ask-card";
import { HookHoldCard } from "@/components/hook-hold-card";
import { MIRROR_SPACE, MIRROR_INVERT, MUSE_MIRROR, segmentStyle } from "@/components/mirror-space";
import { AgentsFooter } from "@/components/agents-footer";
import { shortcutTarget } from "@/lib/shortcuts/target";
import { cn } from "@/lib/utils";
import { parseAnsi } from "@/lib/ansi";
import { splitLines } from "@/lib/blocks";
import { adapterFor, buildBlocks, rendersNativeMirror } from "@/lib/harness";
import { withoutQuestionCard } from "@/lib/question-card";
import { waitingQuestionNote } from "@/lib/question-waiting";
import { blockOwnsKeyboard } from "@/lib/harness/dialog-contract";
import { paneSurface } from "@/lib/send-slot";
import { readsUnread } from "@/lib/send-protocol";
import { answerAsk, cardHashOf, type AskTapResult } from "@/lib/dialog-ask";
import { askExitKey, cardExitKey, dialogExitKey, EXIT_SENTENCE, exitOfAsk, exitOfGuard, holdExitKey, type AnswerExitWhy } from "@/lib/answer-exit";
import { holdAskOfNote, screenCardMayAnswer } from "@/lib/surface/hold";
import { readRows } from "@/lib/surface/split";
import { askOptionFor } from "@/lib/ask-reply";
import { apiErrorStatus, cancelHeldSend, cancelWalky, deliverWalky, dequeuePane, dropWalky, isApiErrorStatus, refreshNow, setWalkyOff } from "@/lib/api";
import { dequeueMove } from "@/lib/dequeue-words";
import { claimPendingDequeue, landTaken, loadPendingDequeue, mergeIntoStoredDraft, registerTaker, savePendingDequeue, settleDequeue, type DequeueSettle } from "@/lib/dequeue-pending";
import { mintRequestId } from "@/lib/worktree-name";
import { describeThrownError } from "@/lib/api-error-message";
import { sameKeys } from "@/lib/harness/prompt-model";
import { askOf, type Ask } from "@/lib/surface/surface";
import { focusQuestionCard } from "@/lib/dialog-focus";
import { isLive, useLive } from "@/lib/liveness";
import { FindBar } from "@/components/find-bar";
import { LatestReply } from "@/components/latest-reply";
import { Composer, type ComposerHandle, type ViewTap } from "@/components/composer";
import type { CannotTellFacts } from "@/components/cannot-tell-card";
import { AgentViewScreen } from "@/components/agent-view-screen";
import { useAgentViewPane } from "@/hooks/use-agent-view-pane";
import { useTrickHandlers } from "@/hooks/use-trick-handlers";
import { DurableComposer } from "@/components/durable-composer";
import { ThreadSidebar } from "@/components/agent-sidebar";
import { AgentTile } from "@/components/agent-tile";
import { TabStrip } from "@/components/tab-strip";
import { PaneStrip } from "@/components/pane-strip";
import { StripsSummary } from "@/components/strips-summary";
import { PaneMeta } from "@/components/pane-meta";
import { BranchLabel } from "@/components/ui/branch-label";
import { paneGitHead } from "@/lib/git-head";
import { CacheSheet } from "@/components/cache-sheet";
import { PaneActionsSheet, togglePanePin } from "@/components/pane-actions-sheet";
import { openActionsPalette, useActionsPaletteOpen } from "@/lib/actions-palette/state";
import { CardWaitingCtx } from "@/components/chat-cards";
import { chatStatusKey, SavedCopyRow, SessionStream, sharedFolderLine, type QueuedCardAction, type QueuedCardResult } from "@/components/session-stream";
import { readingRefusal } from "@/components/send-notice";
import { sendText } from "@/lib/reply-action";
import type { IntentId } from "@/lib/durable-control";
import { RETURNED_CARD_DROPPED } from "@/lib/surface/send";
import { PaneSettingsSheet } from "@/components/pane-settings-sheet";
import { WalkyOpenProvider, WalkyPanesProvider, type WalkyPanes } from "@/components/walky-log";
import { paneAddress, takeBackNote } from "@/lib/walky";
import { WalkySheet } from "@/components/walky-sheet";
import { BlockActionsSheet } from "@/components/block-actions-sheet";
import { useHostVersion } from "@/hooks/use-host-version";
import { useMessagePins } from "@/hooks/use-message-pins";
import type { ChatItem } from "@/lib/chat-items";
import { hostKeepsPins } from "@/lib/message-pins";
import { CompactStripLabels, LabelledStrip, STRIP_TAP_TARGET, TAB_ROW_SQUARE_TAP_TARGET } from "@/components/ui/labelled-strip";
import { ReadOnlyBanner } from "@/components/read-only-banner";
import { HostStaleBanner } from "@/components/host-stale-banner";
import { MaskedHint } from "@/components/masked-hint";
import { drawnModel, drawnUsage, hasFigure, MODEL_TAG_ROOM, ModelTag, modelTagShows } from "@/components/model-tag";
import { useModelOnScreen } from "@/hooks/use-model-on-screen";
import { modelLabel } from "@/lib/model-label";
import { useMaskedHintRetired } from "@/lib/masked-hint";
import { entriesHoldMask, holdsMask } from "@/lib/masked-text";
import { useCrew, useHostHealth } from "@/components/crew-provider";
import { writeRefusal } from "@/lib/host-health";
import { StatusArea } from "@/components/status-area";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { StatusDot } from "@/components/status-badge";
import { submitPromptFeedback, submitPromptOption } from "@/lib/prompt-action";
import { submitWizardAnswer, submitWizardKeys } from "@/lib/wizard-action";
import { submitPreviewKeys, submitPreviewNote, submitPreviewOption } from "@/lib/preview-action";
import { submitMultiSelectIntent, type MultiSelectIntent } from "@/lib/multi-select-action";
import { submitMenuKeys } from "@/lib/menu-action";
import { sendBoundKeys, sendGuardedKeys } from "@/lib/dialog-guard";
import type { PromptBlockAction } from "@/components/prompt-select-block";
import type { PreviewBlockAction } from "@/components/preview-select-block";
import type { MenuBlockAction } from "@/components/menu-block";
import { locateReply } from "@/lib/latest-reply";
import { askOlderRows, canGrowRequestedLines, getRequestedLines, growRequestedLines } from "@/lib/loaders";
import { paneName, panePlaceParts } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { paneHeaderLine, paneProgress, paneSubtitle } from "@/lib/pane-marks";
import { PaneSignalBar } from "@/components/pane-signal-bar";
import { PaneSignalsStrip } from "@/components/pane-signals-strip";
import { paneSignalProgress } from "@/lib/pane-signals";
import { landingAfterPaneClose, landingAfterTabClose, useCloseOrder } from "@/lib/close-neighbour";
import { panesOfTab } from "@/lib/pane-ordinal";
import { ExperimentalBadge } from "@/components/experimental-badge";
import { durableChromeDrawn } from "@/lib/durable-chrome";
import { paneSessionLog, useMuxCapability, useMuxDeclared } from "@/lib/mux-capability";
import { paneInRepo } from "@/lib/branch-off";
import { paneSpace, repoNameOf } from "@/lib/spaces";
import { useOptionalRootData } from "@/lib/route-data";
import { hasJournalAdapter, reportsSessionOnFirstPrompt } from "@/lib/journal-agents";
import { journalReadingOf, paneBody, type JournalReading } from "@/lib/chat-gate";
import { useActiveTheme } from "@/lib/theme/store";
import { composerLayout } from "@/lib/composer-layout";
import { useTabLook } from "@/lib/tab-look";
import { pickTabPane } from "@/lib/tab-pane-memory";
import { zoomPillShown } from "@/lib/zoom-pill";
import { CrossfadeText } from "@/components/ui/crossfade-text";
import { paneRowKey, paneScope, paneSpaceKey } from "@/lib/hosts";
import { isLead, paneScopeKey } from "@/lib/scope";
import { useAccounts } from "@/lib/accounts";
import { openReport, signalTrouble, unreadDialogReport } from "@/lib/report/store";
import { unreadDialogScreen } from "@/lib/report/screen";
import { unreadDialogOutline } from "@/lib/report/outline";
import { answerRouteFor, cardsOnOlderMember, holdAnswerRouteFor, textRouteFor } from "@/lib/send-path";
import { useSessionCard, wearsExperimental } from "@/lib/session-cards";
import { pinMatcher, usePins } from "@/lib/pins";
import { paneFilesDir } from "@/lib/file-paths";
import { changeLoginPath, changesPath, filesPath, historyPath, trickSessionPath, newPath, panePath, spacePath } from "@/lib/nav";
import { beltMarksOf, beltTapHandlers } from "@/components/belt-trick-mark";
import { statusItemsOf } from "@/components/trick-status-item";
import { useTrickParts } from "@/lib/tricks/store";
import { isReadOnly, statusLabel } from "@/lib/types";
import { usePairing } from "@/lib/pairing";
import type { AgentView, BridgeStatus, DeviceAuth, PinRow, ServerSummary, TabView } from "@/lib/types";
import type {
  MenuModel,
  MultiSelectModel,
  PreviewSelectModel,
  PromptModel,
  UnreadDialogModel,
  WizardModel,
} from "@/lib/blocks";
import { paneMirrorOverride, setPaneMirrorOverride } from "@/lib/mirror-invert";
import type { Scope } from "@/lib/scope";
import { Icon } from "@/components/icons/icon";

interface AgentChatProps {
  paneId: string;
  /** Which machine + which named session this pane lives in — scopes every read/write + the safety chip. */
  scope?: Scope;
  agent: AgentView | undefined;
  /** A launch this phone started, scoped to this pane: Send stays gated until its first screen is read. */
  agentLaunch?: AgentLaunch;
  /** Retires {@link agentLaunch} once its gate opens. Sends nothing. */
  onLaunchReady?: () => void;
  agents: AgentView[];
  shellPanes: AgentView[];
  tabs: TabView[];
  /** The snapshot's machine list, for the switcher's machine order (the lead first). Absent when solo. */
  servers?: readonly ServerSummary[] | undefined;
  /** Pane output from the route loader (refreshed by polling/revalidation). */
  text: string;
  /** The same rows with soft wraps undone, present only when {@link text} splits a URL — frozen
   * alongside it so the autolinker never pairs a stale mirror with a fresh logical read. */
  logicalText?: string;
  /** The scrollback window `text` was fetched with — tells a grown fetch from a stale in-flight poll. */
  requestedLines?: number;
  /**
   * The multiplexer cut the scrollback above `text`. Only herdr-core sets it: its poll reads the
   * screen alone, and Load older is how its rows above the screen are asked for (M79 spec 01).
   */
  truncated?: boolean;
  /** `text` answers a Load older tap, not the poll (`PaneData.olderRead`). Only such a result is adopted after a tap. */
  olderRead?: boolean;
  /** Why that Load older came back without older rows, in the multiplexer's words. */
  olderNote?: string | undefined;
  /** The pane's `revision` for `text` — the race guard checks a tapped menu against this. */
  revision?: number;
  /** Per-device auth from the snapshot; an unauthorised device drops the composer to read-only. */
  device?: DeviceAuth;
  // Global connection state, used HERE to dim the stale status dot while the data on screen is not
  // live. It no longer feeds the header: the Collie mark lives in the one hoisted shell now
  // (app-header.tsx) and reads bridge/error off the root snapshot itself, so this pane and that mark
  // cannot be handed different answers. Defaults describe a healthy link so tests that don't care
  // render "live".
  bridge?: BridgeStatus | undefined;
  error?: boolean;
  stalled?: boolean;
  /**
   * The pane's text is the SAVED COPY (M46 spec 10, `PaneData.stale`): the bridge did not answer and
   * this is what the phone kept. The view draws the saved-copy notice over either body, and hands the
   * flag to the card dock and the composer, which act on nothing while it is set (spec 11).
   */
  stale?: boolean;
  /** When the saved mirror was fetched, for the notice's "Saved copy from {time}". */
  lastSeenAt?: number;
  /**
   * The pane's read got no answer and the phone keeps no text for it. The empty mirror then says so,
   * rather than "no recent output", which would claim a read that never landed.
   */
  noSavedCopy?: boolean;
  /** Up one level: the header's back arrow (the Collie mark) and every exit from a pane that closed. */
  onBack: () => void;
  /**
   * The header's back arrow alone, when it does more than `onBack`: the glide back into the row this
   * pane was opened from (routes/detail.tsx, lib/glide.ts). A pane that closed under you leaves by
   * `onBack` and never glides.
   */
  onBackArrow?: () => void;
  /**
   * The output, zoomed (components/output-zoom.tsx): `open` while the route is `/pane/:id/zoom`,
   * `onOpen` the belt's Zoom pill (a step down), `onClose` its ✕ (an up). Absent, no pill and no view:
   * a caller that is not the pane route, as in this component's own tests.
   */
  zoom?: { open: boolean; onOpen: () => void; onClose: () => void };
  onSelect: (paneId: string) => void;
  /**
   * Drawn as the focused column of a large screen's strip (ADR 0120): the view fills the column it is
   * given instead of centring under the phone's width ladder, and the belt's Switch pill stands down,
   * because the sidebar beside the strip is the switcher there.
   */
  inStrip?: boolean;
  /** A half-open foldable in tabletop (ADR 0120): the chrome block stands in the bottom segment. */
  tabletop?: boolean;
}

/** How many rows at the raw screen's tail count as its footer when the model label asks if it is named. */
const RAW_FOOTER_ROWS = 8;
const NO_ROWS: readonly string[] = [];

/** The plain text of one parsed terminal row. */
const rowText = (line: { segments: readonly { text: string }[] }): string =>
  line.segments.map((segment) => segment.text).join("");

/**
 * The fold chevron's accessible name, chosen for what is actually on screen. The glyph names
 * nothing, and "Hide tabs and panes" over a screen with no pane row is a promise about a row that
 * is not there — the summary bar's own name is built the same way, from the same two counts.
 */
function foldLabelKey(tabCount: number, paneCount: number): MessageKey {
  if (tabCount > 0 && paneCount > 1) return "chat.strips.hide.both";
  if (tabCount > 0) return "chat.strips.hide.tabs";
  return "chat.strips.hide.panes";
}

// At most one drawer/sheet is open at a time; null = none. (The composer's own Keys/Quick/Agent
// sheets are separate and live inside <Composer>.)
type Drawer = "switcher" | "paneMenu" | "paneSettings" | "messages" | "display" | null;

// The detail view mirrors a terminal pane, NOT a chat thread. The pane's output comes from the
// route loader (`text`); polling revalidates it. Replies/keys are confirmed via the header status
// line (`setStatus`), then a revalidation pulls the fresh output.
//
// This shell owns the pane frame: the header (the find bar takes it over while find is open), the
// terminal mirror (freeze, find highlighting, load-older scrollback), and navigation (the nav hub +
// swipe-up switcher). The composer cluster — draft, send, keys, quick actions, slash-commands, image
// upload, display prefs, and the find-in-output trigger — lives in <Composer>; it reaches back here
// only to re-follow the tail after a send, say a key went out (a scrolled-up mirror then takes the screen it
// produced), focus on a mirror tap, and open find (which freezes the tail).
export function AgentChat({
  paneId,
  scope,
  agent,
  agentLaunch,
  onLaunchReady,
  agents,
  shellPanes,
  tabs,
  servers,
  text,
  logicalText,
  requestedLines = 0,
  truncated = false,
  olderRead = false,
  olderNote,
  revision = 0,
  device,
  bridge = "connected",
  error = false,
  stalled = false,
  stale = false,
  lastSeenAt,
  noSavedCopy = false,
  onBack,
  onBackArrow,
  zoom,
  onSelect,
  inStrip = false,
  tabletop = false,
}: AgentChatProps) {
  const revalidator = useRevalidator();
  // A refused dialog tap (the guard found another dialog on the screen, or none): the notice stays
  // until the refresh it starts has landed, so the person never looks at the same card under a notice
  // that already went away. The usual countdown starts only then.
  const noticeUntilRefreshed = useCallback(
    async (words: string) => {
      setStatus(words, "warn", null);
      const notice = currentStatus();
      try {
        await revalidator.revalidate();
      } finally {
        if (notice !== null) releaseStatus(notice.id);
      }
    },
    [revalidator],
  );
  const nav = useNav();
  const { revision: localeRevision } = useLocale();
  useTabNameFirst();
  // Poll-truth "is the data on screen not live". The one header shell derives the same boolean from
  // the same two root-snapshot fields to drive the Collie mark; here we use it to dim the header's
  // status dot AND its status word, so the pane stops presenting the last snapshot's status as
  // current while we're reconnecting/lost, and restores instantly on recovery. Both marks dim
  // together — dimming only one of them would leave a frozen reading looking half live.
  const connecting = isConnecting({ bridge, error, stalled });
  // The pane view's own liveness for the structural writes (a "+", a launcher row, a branch-off): the
  // hook already refuses on a saved HERD, and this adds what only this view knows, that THIS pane's
  // last read failed or its screen is a saved copy. Set below, once both facts exist.
  const structuralWritesOff = useRef(false);
  const canWriteHere = useCallback(() => !structuralWritesOff.current, []);
  const spaceActions = useSpaceActions(canWriteHere);
  const { launch, launching, creatingTab } = spaceActions;
  // The tab bar's "+" offers this machine's agents in a sheet, or makes the shell it always made (M91).
  const plus = useNewTabOrSheet(spaceActions, scope, !inStrip);
  // The pane's light-theme inversion override (lib/mirror-invert.ts). Read once at mount, which is
  // enough: DetailRoute keys this component by `paneScopeKey(scope, paneId)` — the full address, not
  // the id, for the reason that file records — so a walk to another pane, session or host remounts it
  // and re-reads. Both halves of the stored key therefore change with the mount.
  const [mirrorOverride, setMirrorOverride] = useState<boolean | undefined>(() =>
    paneMirrorOverride(scope, paneId),
  );
  const chooseMirrorOverride = useCallback(
    (next: boolean | undefined) => {
      setMirrorOverride(next);
      setPaneMirrorOverride(scope, paneId, next);
    },
    [scope, paneId],
  );
  const agentNative = rendersNativeMirror(agent?.agent);
  const mirrorNative = rendersNativeMirror(agent?.agent, mirrorOverride);
  const setMirrorNative = useCallback(
    (next: boolean) => {
      // Choosing the agent's own answer CLEARS the override instead of pinning it, so a pane does
      // not freeze on today's answer if .adr/0047's set changes under it later.
      chooseMirrorOverride(next === agentNative ? undefined : next);
    },
    [chooseMirrorOverride, agentNative],
  );

  // On a large screen's strip the sidebar lists the launchers and the switcher is not drawn, so the
  // pane does not read them a second time (ADR 0120).
  const { launchers, home: launchersHome } = useLaunchers(scope, !inStrip);
  // A row that skips permission prompts is confirmed once per device before it starts (ADR 0094).
  const { guard: guardNoPrompts, sheet: noPromptsSheet } = useNoPromptsGuard();
  // "New agent in a worktree" (ADR 0089, M48): offered for a pane whose space sits in a Git repo, read
  // off the root snapshot's spaces. The other two gates (the capability, the lead scope) are the
  // actions sheet's own. It goes to the New page on this pane's folder with the worktree switch on.
  const rootData = useOptionalRootData();
  const rootSpaces = rootData?.workspaces;
  const branchOffOffered = agent !== undefined && rootSpaces !== undefined && paneInRepo(rootSpaces, agent.workspaceId);
  // Single display-prefs instance: the View controls (in <Composer>) write it, the mirror reads it.
  const {
    prefs,
    setWrap,
    stepFontSize,
    stepChatFontSize,
    setRawTerminal,
    setTapToFocus,
    setExpandClippedReply,
    setStretchText,
  } = useDisplayPrefs();
  // The chosen terminal font (Settings → Terminal font), applied by re-pointing `--font-mono` on
  // the two mirror surfaces below and NOWHERE else — see mirrorFont() for how, and why it is not a
  // custom property. Scoped to terminal CONTENT on purpose: app chrome that happens to be monospace
  // (the pane index badge, the cwd line) keeps the app's own face. Same boundary MIRROR_SPACE draws.
  const mirrorFace = mirrorFont(prefs.fontFamily);
  // Raw-terminal escape hatch: when on, every Claude grammar is bypassed and the plain mirror shows,
  // so a mis-detected/mis-rendered dialog can always be driven by hand with the keys pad.
  //
  // THE SCREEN PILL (M56 spec 07) is the same hatch in one tap, for this view of the pane only: the
  // composer's belt turns the rows on and off, in every state of the Surface, and nothing is stored.
  // It ends when the pane is left (this component is keyed by pane), and a pane with no screen has no
  // pill (Chat is its only body).
  const [screenForced, setScreenForced] = useState(false);
  const grammarsOn = !prefs.rawTerminal && !screenForced;
  const isShell = agent?.kind === "shell";
  // A bare shell that just became an agent pane. The hook is the EDGE and nothing else: opening a
  // pane that has been running Claude for an hour announces nothing, because this mount never
  // watched it turn over (hooks/use-agent-start.ts).
  const agentStart = useAgentStart(paneId, agent?.agent, isShell);
  // LINE 1 IS THE NAME, LINE 2 IS THE PLACE — the one rule every other surface follows
  // (lib/pane-name.ts). The header used to lead with the ADDRESS and never consult the terminal
  // title at all, so a pane the dashboard called "Collie playground sync check" was called
  // "collie-workspace › UI work" here: one pane, two names, and the reader had to work out they
  // were the same pane. The address did not vanish, it moved down one line, where an address belongs.
  const name = agent === undefined ? "" : paneName(agent);
  // A pane in a linked worktree names its REPOSITORY here: Herdr's worktree slug is a random word that
  // tells nobody which project it is (issue #666). A root checkout, or an older bridge that sends no
  // repo facts, keeps the workspace's own name.
  const paneSpaceRow = agent === undefined ? undefined : paneSpace(agent, rootSpaces);
  const worktreeRepo = paneSpaceRow?.isWorktree === true ? repoNameOf(paneSpaceRow) : null;
  const workspace = agent === undefined ? "" : (worktreeRepo ?? panePlaceParts(agent, tabs).space);
  // A durable program's own line under the title (WIRE.md 7.11). The header's second line is 12px and its
  // geometry is a stated sum (20 + 4 + 12), so the subtitle takes the line the workspace holds; the
  // workspace is still named by the line's tap target (`chat.header.openOverviewAria`).
  const subtitle = agent === undefined ? null : paneSubtitle(agent);
  // How far a working durable conversation is (WIRE.md 7.12), while the pane works or waits. Null on every
  // pane with a screen, which is what leaves them unchanged.
  const progress = agent === undefined ? null : paneProgress(agent);
  // THE HEADER IS TWO LINES (M53 spec 12): the title, and under it the running step ("Step 2 of 3: write a
  // note"), else the percent with its label, else the subtitle, else the workspace every other pane shows.
  // The progress row with its bar that sat under the header is gone: the step is said here, in the line the
  // header already holds, and the dashboard row keeps the hairline bar.
  const headerLine = paneHeaderLine(progress, subtitle);
  // What the program in the pane reports (ADR 0206): its progress is a 2px bar on the header's lower edge, which adds
  // no height; its ports and a text it copied are the signals strip under the header.
  const signalProgress = agent === undefined ? null : paneSignalProgress(agent);
  // The branch the pane's folder is on, beside the workspace on line 2 (lib/git-head.ts).
  const gitHead = agent === undefined ? null : paneGitHead(agent);
  // The panes that share this tab (agents + shells), in the strip's stable order (lib/pane-ordinal.ts
  // § panesOfTab: position in the tab, never status). Computed here, once: the row is far from the
  // header in this file and the two must not disagree about which panes there are.
  const tabPanes = useMemo(
    () => (agent === undefined ? [] : panesOfTab(agent, agents, shellPanes)),
    [agent, agents, shellPanes],
  );
  // Every pane of the herd, for the pane menu's Pin to top row on both doors (lib/pins.ts reads it to
  // tell a live pin from a dormant one), and this device's pins, for the switcher's Pinned section.
  const herd = useMemo(() => [...agents, ...shellPanes], [agents, shellPanes]);
  const pins = usePins();
  // This device may not type into agents: the backend rejects every write, so the composer drops to
  // read-only (and shows a banner). The mirror still polls (reading is fine). Either write gate puts
  // us here — the proxy-asserted allowlist, or a missing/rejected pairing credential — and the
  // ReadOnlyBanner names which.
  const { refused: notPaired } = usePairing();
  const readOnly = isReadOnly(device) || notPaired;
  // The Switch pane sheet's New button: the dashboard's own, drawn on the dashboard's own terms and
  // going where its tap goes (`useNewEntry`). The saved copy is the HERD's, as on the dashboard.
  const newEntry = useNewEntry({
    scope,
    saved: rootData?.stale === true,
    readOnly,
    launcherCount: launchers.length,
  });
  // TIER 2: is the machine THIS pane lives on still answering the lead? Read off the pane's own host
  // — never the ambient scope — because the pane row is what carries the truth about where it lives;
  // `scope.host` is the fallback for a pane the snapshot has already dropped (an absent `?h=` is the
  // lead, which `useHostHealth` resolves through the roster).
  //
  // Two separate answers, deliberately: `hostHealth` drives PRESENTATION (the mirror below is
  // last-good, and says so), while `hostBlock` — the §10.3 refusal — drives WRITES. They differ by
  // §10.2's tolerance, so a single missed sweep never flashes a banner, but a member the lead
  // currently believes unreachable is refused the instant it says so. Neither one touches the global
  // clock: the lead answered, so this poll was live, and the ConnectionBanner stays silent.
  const hostHealth = useHostHealth(agent?.host ?? scope?.host);
  const hostBlock = writeRefusal(hostHealth);
  // Whether the pane's own multiplexer can rename it: gates the Rename row in Pane settings, the way
  // the ⋮ sheet gates its own (components/pane-actions-sheet.tsx asks the same question).
  const canRenamePane = useMuxCapability("renamePane", { host: agent?.host, session: scope?.session });
  // …and close it, for the Actions palette's Close pane, which opens the ⋮ sheet on that row (ADR 0165).
  const canClosePane = useMuxCapability("closePane", { host: agent?.host, session: scope?.session });
  // Whether this machine opens a tab by hand, for the palette's New shell (the tab bar "+" asks the same).
  const canCreateTab = useMuxCapability("createTab", scope);
  /**
   * The ONE reason this pane currently refuses a write, or undefined when it accepts them. Every
   * write handler below starts with it, so there is a single place that decides both which gates
   * exist and in what order they speak — the device gate first (it is about YOU and holds on every
   * machine), then the host gate (it is about ONE machine and clears on the next poll).
   *
   * Deliberately a function of both gates rather than two checks per handler: five handlers × two
   * gates is exactly the shape where the sixth handler gets written with one of them missing, and a
   * missing host gate here means keys typed at a terminal the lead can't reach.
   */
  const refuseWrite = useCallback(
    (): string | undefined => (readOnly ? t("chat.status.readOnly") : hostBlock),
    [readOnly, hostBlock],
  );

  // Drawers/sheets are mutually exclusive — at most one open. A single value makes that invariant
  // unrepresentable to violate.
  const [drawer, setDrawer] = useState<Drawer>(null);
  // The prompt-cache sheet is NOT one of the mutually-exclusive drawers above: it is a reading with no
  // control in it, opened from the header rather than from the composer, and it closes nothing the
  // operator was in the middle of. Its own boolean says so.
  const [cacheSheetOpen, setCacheSheetOpen] = useState(false);
  const closeDrawer = () => {
    setDrawer(null);
    setPull(0);
  };
  // The ⋮ button, when a tap on it opened the pane menu: on a wide window the menu then stands beside it
  // (ui/sheet.tsx `anchor`). Null for every other door (the name tap, a shortcut), which keeps the dialog.
  const paneMenuFrom = useRef<HTMLElement | null>(null);
  // The ⋮ button itself, for the Pane menu action (`prefix+m`): it opens the menu beside this button, as a tap does.
  const paneMenuButton = useRef<HTMLButtonElement | null>(null);
  // The menu was opened by the key: its first row takes the focus, so Up, Down and Enter work at once.
  const [paneMenuByKey, setPaneMenuByKey] = useState(false);
  useEffect(() => {
    if (drawer === "paneMenu") return;
    paneMenuFrom.current = null;
    setPaneMenuByKey(false);
  }, [drawer]);
  // The walky talky message the Messages sheet opens on: a tapped Chat card, or an id chip. The pane menu's
  // own row clears it, so that way in shows the list from the top.
  const [walkyFocus, setWalkyFocus] = useState<string | null>(null);
  // ONE predicate for "this pane has a Messages sheet" (a member's pane too: the lead forwards its list).
  // The pane menu's row, a Chat card's tap and an id chip's tap all read it, so no tap opens a sheet the
  // menu would not offer.
  const messagesSheet = agent !== undefined;
  // Deliver now (M99 spec 05) on a held message of a linked session; `deliverOffered` below says where.
  const onDeliverNow = useCallback(
    async (id: string) => {
      const end = await deliverWalky(paneId, id, scope);
      revalidator.revalidate();
      return end;
    },
    [paneId, scope, revalidator],
  );
  const { lead: crewLead } = useCrew();
  const walkySelf = paneAddress(paneId, scope, crewLead, agent?.instance);
  // A trick proposal of this session waits at the tail: the jump-to-latest arrow wears its dot (parity with new output).
  const trickWaiting = useSessionProposalWaiting(walkySelf) && agent !== undefined;
  // The live panes a walky talky message names its sessions from, and the opener a name chip uses: the
  // switcher's own (M80 spec 12). `switchToPane` is a hoisted function, and resolves the target's own host.
  const walkyLive = useMemo(() => ({ panes: herd, lead: crewLead }), [herd, crewLead]);
  const walkyPanes: WalkyPanes = { live: walkyLive, open: switchToPane };
  const openWalkyMessage = useCallback((id: string) => {
    setWalkyFocus(id);
    setDrawer("messages");
  }, []);
  // Pane settings' Rename row opens the ⋮ sheet on its rename view (one rename flow, not two). A
  // flag and not a drawer value, because the drawer is which sheet and this is how it opens. It
  // lasts until the ⋮ sheet is no longer the open one, so a later ⋮ tap opens the list as ever.
  const [renameOnOpen, setRenameOnOpen] = useState(false);
  // The Actions palette's Close pane opens the ⋮ sheet with its Close row armed (ADR 0165), by the same
  // kind of flag, for the same reason, and for as long.
  const [armCloseOnOpen, setArmCloseOnOpen] = useState(false);
  useEffect(() => {
    if (drawer === "paneMenu") return;
    setRenameOnOpen(false);
    setArmCloseOnOpen(false);
  }, [drawer]);

  // ── ZEN MODE — chrome-free, mirror-only viewing ───────────────────────────────
  // On a phone the chrome IS most of the viewport: measured at 390x844 this route spends 199px above
  // the mirror on the header and the two strips alone, before the statusline, the handle and the
  // composer underneath. Reading a long build log or a wide TUI, all of it is in the way. Zen takes
  // every Collie surface off the screen and leaves the terminal mirror, without changing one thing
  // about how the mirror renders or polls.
  //
  // TWO HALVES, AND ONLY ONE OF THEM PERSISTS. `zenAvailable` is the per-device Settings toggle
  // (lib/zen.ts) and it gates the ENTRY POINT, nothing else — it decides whether the pane's actions
  // sheet offers the row at all. `zen` itself is transient local state: DetailRoute keys this
  // component by paneId, so switching pane remounts it and a pane always opens with its chrome, and
  // a reload does the same. Deliberately NOT a DisplayPrefs field — if stickiness is ever wanted
  // that is where it goes, but nobody has asked and a chrome-free view leaking into the next pane is
  // the worse default.
  const [zen, setZen] = useState(false);
  const zenAvailable = useZenEnabled();

  // Escape leaves, because every other full-screen surface in this app already binds it (BottomSheet
  // and the sheets it backs) and zen would otherwise be the one that ignores the convention. It
  // costs nothing on a phone, which has no Escape key, and it is the whole keyboard story: there is
  // no focus to hand back on exit, since the row that entered zen belongs to a sheet that closed
  // itself in the same commit.
  useEffect(() => {
    if (!zen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zen]);

  // Entering must first clear the chrome that carries state of its own: the find bar lives IN the
  // header row that is about to leave, and a sheet left open would survive into zen as a covering
  // panel whose trigger is gone. `setDrawer(null)` also discards a sequence staged in the Keys dock
  // WITHOUT that dock's two-tap confirm — the parent cannot reach that choke point — which is
  // accepted for the reason ADR 0005 gives: a queue never outlives its dock, and `switchTo` already
  // destroys one the same way.
  function enterZen() {
    // Blur BEFORE the composer unmounts. On iOS the soft keyboard belongs to the focused node, so
    // unmounting a focused <textarea> can leave the keyboard standing over a screen that no longer
    // has an input. The sheet this is called from has usually taken focus already, so this is
    // insurance rather than the common path — and it is blunt on purpose: everything that could be
    // holding focus here is about to leave, so working out which costs more than it saves.
    // SAFETY: `activeElement` is typed `Element | null`; the optional call is the narrowing — a
    // non-HTMLElement (an <svg>, or null) simply has no `blur` and the call is a no-op.
    (document.activeElement as HTMLElement | null)?.blur();
    setDrawer(null);
    closeFind();
    setZen(true);
  }
  // Auto-zen follows PHYSICAL ROTATION, and only that rotation: turning the phone sideways enters zen
  // (a narrow tall mirror becomes a short wide one, and every chrome row costs terminal lines),
  // turning it back leaves. The query asks for a SHORT landscape viewport, not landscape alone:
  // under 520px of height is a phone on its side, where the chrome rows hurt. The physical orientation
  // check matters on a narrow cover display: opening its keyboard can make CSS report landscape
  // without any rotation, and entering zen would unmount the focused textarea. A desktop window and
  // a tablet are landscape all day and have the height to spare, so neither one ever matches. But only a zen this effect entered — a hand-entered zen (the actions
  // sheet's row, tapped in either orientation) is the operator's explicit choice and rotation must
  // not steal it, so `autoZen` marks the effect's own entry and the portrait exit fires only on a
  // marked one. Gated on `autoZenActive` — BOTH the Settings availability toggle and its own
  // landscape sub-toggle (lib/zen.ts) must be on — so either one going off kills both paths; losing
  // it mid-zen exits a marked entry rather than stranding it. Entry goes through `enterZen`, never
  // bare setZen, so the find bar, sheets and staged key queue clear exactly as they do on a manual
  // entry.
  //
  // The effect fires on every one of its deps changing — including the `zen` change a hand exit
  // just made — so it acts ONLY on a flip (`wasLandscape`), never re-asserts. Without that, tapping
  // the floating way out in landscape would exit and instantly re-enter. The ref starts portrait so
  // mounting already sideways counts as a flip and opens chrome-free, matching a reload in hand.
  const shortViewport = useMediaQuery("(max-height: 520px)");
  // A browser with no `screen.orientation` (iOS Safari before 16.4) falls back to the CSS query it
  // always used, so auto-zen still follows the rotation there.
  const cssLandscape = useMediaQuery("(orientation: landscape)");
  const [physicalLandscape, setPhysicalLandscape] = useState(
    () => window.screen.orientation?.type.startsWith("landscape") ?? null,
  );
  useEffect(() => {
    const orientation = window.screen.orientation;
    if (!orientation) return;
    const update = () => setPhysicalLandscape(orientation.type.startsWith("landscape"));
    orientation.addEventListener("change", update);
    update();
    return () => orientation.removeEventListener("change", update);
  }, []);
  // A soft keyboard can make a portrait cover display wider than its remaining viewport height.
  // CSS orientation then says landscape although the phone has not rotated; physical orientation
  // keeps auto-zen from unmounting the focused composer in that state.
  const landscape = (physicalLandscape ?? cssLandscape) && shortViewport;
  const autoZenSetting = useAutoZenEnabled();
  const autoZenActive = zenAvailable && autoZenSetting;
  const autoZen = useRef(false);
  const wasLandscape = useRef(false);
  useEffect(() => {
    const flipped = landscape !== wasLandscape.current;
    wasLandscape.current = landscape;
    // Not in zen means the mark is stale, whoever cleared it: the floating way out, a pane switch,
    // the setting going off. Clearing it here means a zen the operator exits by hand and then opens
    // by hand again is HIS zen, and the rotation back to portrait leaves it alone.
    if (!zen) autoZen.current = false;
    if (!autoZenActive) {
      if (zen && autoZen.current) {
        autoZen.current = false;
        setZen(false);
      }
      return;
    }
    if (!flipped) return;
    if (landscape && !zen) {
      enterZen();
      autoZen.current = true;
    } else if (!landscape && zen && autoZen.current) {
      autoZen.current = false;
      setZen(false);
    }
  }, [landscape, zen, autoZenActive]);
  const listRef = useRef<ChatMessageListHandle>(null);
  const composerRef = useRef<ComposerHandle>(null);
  // THE "CANNOT TELL" CARD (M102 spec 04): the composer reports the send that ended `unknown`, the dock draws the
  // card where the unread card sits, and its two answers go back through the composer, which owns the send. The
  // ring is a tick the composer raises when a tap on Send met the unchanged kept draft.
  const [cannotTell, setCannotTell] = useState<CannotTellFacts | null>(null);
  const [cannotTellRing, setCannotTellRing] = useState(0);
  // A trick's own session, one level down: the one way a belt mark, a status item and the switcher open it. It is
  // opened FOR this pane's session, so a draft button there fills this pane's reply box (when it is empty).
  const openTrickSession = useCallback((pane: AgentView) => nav.down(trickSessionPath(pane.paneId), { forSession: true }), [nav]);
  // THE TRICKS' BELT MARKS (M94 slice 03): one per `belt` part, in manifest order, at the end of the belt's
  // scrolling strip after Collie's own pills, never in its pinned block. A tap goes to the trick with this
  // pane as `from`; it never touches this pane's reply box.
  const beltParts = useTrickParts("belt");
  const trickSessions = rootData?.trickSessions;
  const beltMarks = useMemo(() => {
    if (beltParts.length === 0) return undefined;
    return beltMarksOf({
      parts: beltParts,
      pane: agent,
      handlersFor: (host) => beltTapHandlers(agent, host),
      sessions: trickSessions ?? [],
      onOpenSession: openTrickSession,
    });
  }, [beltParts, trickSessions, agent, openTrickSession]);
  // THE TRICKS' STATUS ITEMS (M94 re-cut, the `status` place): one per `status` part, in manifest order,
  // in the usage row above the belt, at its left end (the model and the usage stay at the right). A tap opens the trick's session, if it has one.
  const statusParts = useTrickParts("status");
  const statusItems = useMemo(() => {
    if (statusParts.length === 0) return undefined;
    return statusItemsOf({ parts: statusParts, sessions: trickSessions ?? [], onOpenSession: openTrickSession });
  }, [statusParts, trickSessions, openTrickSession]);
  // The box the composer's terminal-draft notice floats in (ADR 0061), at the mirror's bottom edge.
  // State rather than a ref: the composer portals into it, so it must re-render once it exists.
  const [draftNoticeSlot, setDraftNoticeSlot] = useState<HTMLDivElement | null>(null);
  const floatingClear = useFloatingClear(draftNoticeSlot);

  // "GONE" IS A FACT ONLY A LIVE ANSWER CAN STATE (M46 spec 10). With the bridge away the herd on
  // screen is what the phone kept, and a pane missing from it is a pane this phone cannot place, not
  // a pane that closed: it may simply never have been kept. So `gone` needs a live herd, and the other
  // case is `unplaced`: the header names the pane by its id, nothing says "gone", and nothing acts.
  const gone = !agent && !error && !stale;
  const unplaced = !agent && !gone;

  // Drag the ACTIONS BELT up to bring up the pane switcher, tracked finger-by-finger so the sheet
  // peeks up under the thumb rather than appearing on release. The whole belt is the drag surface —
  // `ref` goes on the band, not on the chevron riding its rule — because the chevron alone was a
  // good sign and a poor target, which is what Altan reported from the phone. Tapping the chevron is
  // still the reliable fallback (its own onClick). `pull` is the live upward travel in px, fed
  // straight to the switcher BottomSheet's `pull` prop; a release past the open threshold buzzes and
  // opens for real, a release short of it snaps back to 0. `pullFrom` is the BELT's own distance
  // from the viewport bottom, measured once per gesture (useSheetPull's `onAnchor`) — the belt has
  // the whole input row below it, so without it the peek would rise from the screen's bottom edge
  // with the composer sandwiched between the panel and the thumb. The belt is also a sideways
  // scroller, so the hook arbitrates per gesture which axis a touch belongs to; use-sheet-pull.ts's
  // header holds that rule.
  const [pull, setPull] = useState(0);
  const [pullFrom, setPullFrom] = useState(0);
  const sheetPull = useSheetPull({
    onPull: setPull,
    onAnchor: setPullFrom,
    onOpen: () => {
      buzz();
      setDrawer("switcher");
      setPull(0);
      setPullFrom(0);
    },
    onCancel: () => {
      setPull(0);
      setPullFrom(0);
    },
  });
  // THE MARK AND THE DRAG, handed to the composer, which hands both to the actions belt — the belt
  // owns the rule the mark is drawn on and the band the drag runs over, so the belt wires both
  // (actions-row.tsx: `ref` to the band, `onClick` to the chevron). `undefined` means neither: no
  // mark, and the belt is not a drag surface.
  //
  // Shown whenever there is somewhere to go: a pane to switch to, a shell, or a launcher to start.
  // Launchers count on their own, because a lone pane with launchers still needs a way to reach
  // them, and the sheet is that way.
  //
  // `composing` IS NOT IN THIS CONDITION ANY MORE, and its absence is the decision. The old band
  // stood down while the soft keyboard was up because it cost 30px at the one moment the screen had
  // none to give. The mark costs 0px in every state, so there is nothing left to buy back by hiding
  // it — and the switcher sheet is now reachable mid-sentence, which it never was before.
  // ANOTHER PANE NEEDS YOU: a red dot on the switcher mark when any pane but this one is blocked.
  // Red only, on purpose: an unseen reply or a working pane is not worth pulling the eye off the
  // pane you are in, and the pane on screen already shows its own state.
  const hereKey = agent ? paneRowKey(agent) : null;
  const elsewhereNeedsYou = agents.some((a) => shownStatus(a) === "blocked" && paneRowKey(a) !== hereKey);
  // The Actions button is pinned on every width class. On a large screen's strip the sidebar beside it is
  // the switcher, so there the belt is not a drag surface (no `ref`) and `pullHandle` is only the button;
  // `switcherReachable` keeps the drag, the pane-nav handle and the `switch_pane` shortcut a phone-only thing.
  const paletteOpen = useActionsPaletteOpen();
  const hasSomewhereToGo = agents.length + shellPanes.length > 0 || launchers.length > 0;
  const switcherReachable = !inStrip && hasSomewhereToGo;
  const pullHandle = hasSomewhereToGo
    ? {
        ref: inStrip ? undefined : sheetPull.ref,
        // The pill opens the Actions palette (ADR 0165); the drag up on the belt, and the pane-nav handle's,
        // still bring up the Switch pane sheet.
        onClick: openActionsPalette,
        label: t(elsewhereNeedsYou ? "actions.open.ariaNeedsYou" : "actions.open.aria"),
        alert: elsewhereNeedsYou,
        open: paletteOpen,
      }
    : undefined;
  // ── PANE NAVIGATION BY GESTURE (M70 spec 03, ADR 0121) ────────────────────────
  // Two fingers (the default): hold one finger still on the reading area, then swipe a second finger.
  // Joystick: hold the handle above the belt, then steer with the same finger. Off: neither. The axes
  // are niri's: left and right walk this space's panes in the sidebar's order, up and down the spaces.
  // A commit is a sideways move to the target, exactly as the space header's up and down are, so on a
  // large screen the strip follows the URL. The setting is read at mount, like the hand.
  // Text selection is never touched at rest, nor by a lone hold, however long: the mode arms, and holds
  // the page off, only when a second finger lands after the hold (ADR 0121).
  const paneNav = usePaneNavigation({
    method: paneNavOf(prefs),
    agent,
    agents,
    shellPanes,
    tabs,
    servers,
    scope,
    // A quick drag up on the handle is the Switch pill's drag: the switcher sheet, where there is one.
    onSwitcher:
      !switcherReachable
        ? undefined
        : () => {
            buzz();
            setDrawer("switcher");
          },
  });
  // The reading area is the pane-nav gesture's surface and also where a finger scroll up closes the
  // keyboard while the reply box keeps its draft (hooks/use-reading-releases-keyboard.ts, Altan,
  // 2026-11-07). One element, one ref callback for both; `paneNav.setReading` is a state setter, so
  // this callback is stable.
  const [readingArea, setReadingArea] = useState<HTMLElement | null>(null);
  const setPaneNavReading = paneNav.setReading;
  const setReading = useCallback(
    (node: HTMLElement | null) => {
      setPaneNavReading(node);
      setReadingArea(node);
    },
    [setPaneNavReading],
  );
  // ── COMPOSING MODE — read ONCE, here, for the whole pane ──────────────────────
  // The soft keyboard takes roughly 45% of a phone. What is left has to hold the header, the tab
  // strip, the agent's statusline, the grab handle, the status band, the controls row and the draft
  // — and the operator measured the result: the mirror shows ZERO rows of what the agent said while
  // three rows of cache percentages hold their ground, and the send button lands under the keyboard.
  //
  // So two rows stand down while the keyboard is up, and both are chosen on the same test: is this
  // read BEFORE typing, or DURING it? The pane switcher is read before — nobody switches panes
  // mid-sentence — and the statusline is reference data. Both come back untouched the instant the
  // keyboard closes, which is a state the operator causes and understands.
  //
  // WHAT DOES NOT STAND DOWN IS THE STATUS BAND, and that is the operator's own suggestion declined
  // with a reason. It is 14px, the cheapest row on the screen, and it is the only place the pane's
  // state is spelled as a WORD rather than a coloured dot — which is why it exists (WCAG 1.4.1,
  // status-badge.tsx holds the measurement). It is also read at exactly this moment: it answers
  // "is this agent even waiting for me?" while the thumb is over Send. The 30px handle and the
  // 21–112px statusline are 4–8x the pixels at none of the cost.
  //
  // Read once and passed down, never called again in a child: two components calling this hook
  // separately is two thresholds, two ideas of when the mode starts, and one boundary animating out
  // of step with itself.
  const composing = useKeyboardOpen();

  // ── THE FOLDED STRIPS, AND THE ONE STATE THEY HAVE ───────────────────────────
  // The tab row and the pane row fold together into `StripsSummary`, a 24px bar of beads. One
  // toggle, not two: they are one band of "chrome about the pane", they leave in one gesture, and a
  // screen where the operator can hide the tabs but not the panes is a setting, not a fold.
  //
  // ONE TIER, AND THE KEYBOARD IS NOT A SECOND ONE (2026-10-16). `stripsPref` is the operator's
  // device-level choice (lib/strips-collapsed.ts), it persists, and it is the whole state: the rows
  // are shown or folded exactly as the last tap left them, keyboard up or not.
  //
  // There WAS a second tier. While the composer's soft keyboard was up the rows stood down whatever
  // the preference said, on the argument that the rows are read before typing and the keyboard
  // takes 45% of the phone; an expand taken under the keyboard was transient and died with it. The
  // operator read that as two things, both wrong on his phone: the band folding on its own the
  // moment the field took focus moved the mirror under his eyes, a layout shift the fold's own
  // animation only made longer, and the rows coming back on their own undid a choice he had just
  // made. A preference the screen overrides is not a preference. So the auto-fold is gone: fold
  // the rows and they stay folded, expand them and they stay expanded, until the next tap. The
  // operator who wants the pixels back while typing folds once and keeps them.
  //
  // What this also ends: the ownership question (whose keyboard is it?) that once gated the
  // auto-fold, so the rename sheet inside this band could survive its own field's keyboard. With no
  // keyboard-driven fold there is nothing for the rename field's keyboard to trigger, and the test
  // that guards the sheet keeps guarding it on the one state that is left.
  const stripsPref = useStripsCollapsed();
  const stripsFolded = stripsPref;
  function toggleStrips() {
    setStripsCollapsed(!stripsFolded);
  }
  // Is there anything to fold, and is there anywhere to put the control that folds it? TabStrip
  // renders null when this space reports no tabs and PaneStrip renders null below two panes, so with
  // both silent there is no band — no summary bar and no chevron, because a fold over nothing is a
  // control that lies. The chevron itself is pinned to the TAB row's trailing end (see TabStrip's
  // `trailing` slot), so the fold is offered exactly when that row exists: a snapshot that somehow
  // carries panes but no tab for them keeps its pane row and is simply not foldable, which is the
  // honest answer and not a second placement to maintain.
  const stripTabs =
    agent === undefined ? [] : tabs.filter((tab) => tab.workspaceId === agent.workspaceId);
  const canFold = stripTabs.length > 0;
  // Whether the pane's multiplexer hands over a screen (`paneGrid`). Without one the pane is a durable
  // program's conversation, and the two strips are not drawn at all (M53 spec 12): its tabs and panes are
  // the program's own bookkeeping, the conversation list on the dashboard is how one reaches another, and
  // the back arrow goes there. The pane keeps its header, its thread and its composer.
  const paneGrid = useMuxCapability("paneGrid", scope);
  // A pane of a program session wears the Experimental mark beside its name (M55 spec 02), the same
  // badge its row wears in the Spaces list. A terminal session's header is untouched.
  const experimental = wearsExperimental(useSessionCard(scope));
  const gridless = !paneGrid.capable;
  // A program's own caps decide what its bottom block holds (lib/durable-chrome.ts). Each is read as ABSENT
  // until the bridge says `true`, so a program that takes no text from here has no text box.
  const programSend = useMuxDeclared("sendTurn", scope);
  const programStop = useMuxDeclared("abortTurn", scope);
  const programActionsDeclared = useMuxDeclared("programActions", scope);
  const programStarters = useMuxDeclared("starters", scope);
  const durableChrome = durableChromeDrawn({
    send: programSend,
    asks: (agent?.asks?.length ?? 0) > 0,
    actions: programActionsDeclared && (agent?.actions?.length ?? 0) > 0,
    stop: programStop,
    starters: programStarters,
  });
  // The block under the conversation is drawn for every pane with a screen, and for a program's pane only
  // while it has a control to hold.
  const chromeDrawn = !gridless || durableChrome;
  // If the reply box ends up below the screen, the phone sends its heights to the bridge, once, with no content
  // (lib/composer-offscreen.ts). Draws nothing and changes nothing on screen.
  useComposerOffscreenWatch({ zen, keyboardOpen: composing, paneKind: gridless ? "screenless" : isShell ? "shell" : "agent" });
  const paneLive = useLive(paneId, scope);
  // AGENT VIEWS, the session's third body (components/agent-view-screen.tsx, hooks/use-agent-view-pane.ts):
  // a real agent session with a screen, on the lead (views live on the lead only; a crew member's routes
  // answer 400). `agentView.aside` is the body the operator looks at instead, the view staying on.
  const agentView = useAgentViewPane({
    address: walkySelf,
    eligible: !gridless && !isShell && agent !== undefined && isLead(scope),
    onChanged: () => revalidator.revalidate(),
  });
  const { linkFor } = useTrickHandlers();
  const viewLink = useMemo(() => linkFor(scope?.host ?? crewLead ?? ""), [linkFor, scope?.host, crewLead]);
  // A tap in the view goes through the composer's own send path (the request id, the refusal notice) with
  // the screen's rev and the control: the bridge builds the line from its own stored screen.
  const tapInView = useCallback((tap: ViewTap) => composerRef.current?.sendViewTap(tap) ?? Promise.resolve({ sent: false, line: null, code: null }), []);
  // A launch this phone started: Send waits for the bridge to read the agent's first screen, the read
  // that also ends the bridge's launch window, so the button never offers a send the bridge refuses.
  const startup = useStartupReadiness({
    launch: gridless ? undefined : agentLaunch,
    agent: agent?.agent,
    surface: agent?.surface,
    live: paneLive && !connecting && !stale && !noSavedCopy && hostBlock === undefined,
    onReady: onLaunchReady,
  });
  // In a large screen's strip the space header holds the tabs and the sidebar the panes (ADR 0120).
  const stripsExist = !inStrip && !gridless && (canFold || tabPanes.length > 1);
  const folded = canFold && stripsFolded;
  // WHO OWNS THE 4px ABOVE THE MIRROR'S RULE.
  //
  // It reads as the mirror's own margin and it is not: it is the PAGE AN OPEN FOLDER TAB SITS ON,
  // and the mirror's comment below states at length why it may not be 0 while such a tab exists.
  // Parked on the mirror it was unconditional, so folded — no tab, nothing sitting on anything — it
  // was 4px of nothing under a 24px bar, which is what the operator saw.
  //
  // So it moves to the row that needs it: the strips' own `pb-1`, INSIDE their `Collapse`. There it
  // arrives and leaves with them, animated by the same 240ms, instead of popping on a boolean. The
  // mirror then keeps a copy for exactly the states where that Collapse is not there to provide one
  // — no strips at all, and zen, where the band is closed and the 4px is the hidden header's air
  // rather than a tab's floor. Zen's resting geometry is byte-identical either way, which is the
  // point of naming it here rather than folding it into `stripsExist`.
  const mirrorGap = stripsExist && !zen ? "mt-0" : "mt-1";
  // THE FOLDER LOOK (a theme's `tabs: folder`, lib/tab-look.ts) draws the opposite of the paragraphs
  // above on purpose: its open tab is meant to join what is under it. The tab row carries its own
  // baseline rule, so the 4px page and the mirror's top rule would stack a second line 4px under it
  // (Altan, 2026-11-05: "the double line looks weird"). Under folder the strips drop their `pb-1`,
  // and when no pane row stands between the tab row and the mirror, the mirror's top rule goes
  // transparent, so the open tab sits straight on the reading area. With a pane row, that row is
  // the inside of the folder and the mirror's rule stays as its floor.
  const tabLook = useTabLook();
  const folderJoins = tabLook === "folder" && stripsExist && !zen && !folded;
  // THE PHONE'S ROWS (ADR 0171): at the compact width the tab row and the pane row are drawn at the 44px tap floor,
  // and the space's door is the tab row's first cell, so the pane's name in the header is one 60px target. Only
  // while the tab row is on screen: folded, in zen or with no row, the door stays the header's second line.
  const widthClass = useWidthClass();
  const phoneRows = !inStrip && widthClass === "compact";
  const doorInRow = phoneRows && stripsExist && !zen && !folded && agent != null;
  // Fold state for the "Switch pane" sheet's two long tails, shared with the dashboard so one
  // "hide the long tail" preference means the same thing in both places.
  const dash = useDashPrefs();
  // The per-device switch for the scroll release above (Settings, Appearance).
  useReadingReleasesKeyboard(readingArea, dash.prefs.scrollClosesKeyboard);
  // The theme on screen: its `zoom` word is the fallback for the Zoom pill (lib/zoom-pill.ts).
  const activeTheme = useActiveTheme();
  // Where the belt's Files button goes. The root of Files is the workspace's folder (ADR 0083), and a
  // pane that has `cd`-ed into a subfolder would land above where it works, so the tree opens ON the
  // pane's folder when that lies below the root. The root screen stays as it was when the pane sits
  // at the root, outside it or reports no folder, and when the operator chose Changes only: the root
  // then opens as the list, and a folder would have shown the tree instead. The arrow from that folder
  // steps back to this pane (`from`), and the breadcrumb still reaches the root.
  const filesDir = useMemo(
    () =>
      agent === undefined || rootSpaces === undefined
        ? null
        : paneFilesDir({ pane: agent, panes: herd, workspaces: rootSpaces, home: launchersHome }),
    [agent, herd, rootSpaces, launchersHome],
  );
  const filesEntryPath =
    filesDir === null || dash.prefs.changesOnly ? changesPath(paneId, scope) : filesPath(paneId, scope, { dir: filesDir });

  // Mirror freeze: at the bottom we follow live output; the moment you scroll up to read backscroll
  // we hold the text steady (no reflow / no re-pin) until you jump back to latest — so a long
  // message stays put long enough to read instead of sliding out of the rolling window.
  //
  // The frozen snapshot is a {text, revision, logicalText} TRIPLE captured at the same instant: the
  // prompt-select race guard must check a tap against the revision of what the user is LOOKING AT.
  // The live `revision` prop keeps advancing with background polls while the mirror is frozen — comparing
  // against it would blind the guard to drift that happened before the freeze (live-vs-live always
  // matches). While following, the frozen pair IS the live pair by definition.
  const [following, setFollowing] = useState(true);
  // The same intent, mirrored out to lib/poll-intent so the POLLER can see it: it is mounted at the
  // data root, above this subtree, and a mirror the operator has scrolled away from is not one to
  // keep re-reading quickly (hooks/use-polling.ts). Published from an effect on the value rather
  // than from each of the eight call sites that set it, so the store can never learn about a change
  // that the mirror itself did not take.
  useEffect(() => {
    publishFollowing(following);
  }, [following]);
  // Leaving the pane hands the flag back to its "nothing is open" value. Without this, closing a
  // pane you had scrolled up in would leave the poller believing nobody is following anything.
  useEffect(() => () => publishFollowing(true), []);
  // `truncated` rides along: it says whether the text on display has its scrollback cut, which is
  // what offers Load older on a multiplexer that cannot say how deep its scrollback is (herdr-core).
  const [shown, setShown] = useState({ text, revision, logicalText, truncated });
  // A key press is the one thing that moves a mirror the operator has scrolled up in (#977): they sent it to
  // change the screen they are reading. After the last key the live pair is taken as it lands, without
  // following, so the scroll position stays, until SETTLE_DEADLINE_MS has passed AND no read is in flight:
  // on a slow link the read that carries the redraw lands after the bound. Find and Load older keep holding:
  // their match positions and older rows would be lost. `null` is no key waiting.
  const [keyWait, setKeyWait] = useState<{ due: boolean } | null>(null);
  useEffect(() => {
    if (keyWait === null || keyWait.due) return;
    const timer = setTimeout(() => setKeyWait({ due: true }), SETTLE_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [keyWait]);
  // The read's data and its "idle" arrive in one render, so the copy below still takes that screen.
  useEffect(() => {
    if (keyWait?.due && revalidator.state === "idle") setKeyWait(null);
  }, [keyWait, revalidator.state]);
  const [findOpen, setFindOpen] = useState(false);
  // Older rows stay on screen until the operator is back at the tail.
  const [olderPinned, setOlderPinned] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => {
    if (following) setOlderPinned(false);
  }, [following]);
  useEffect(() => {
    if (following || findOpen || olderPinned) setKeyWait(null);
  }, [following, findOpen, olderPinned]);
  const takingKeys = keyWait !== null && !findOpen && !olderPinned && !loadingOlder;
  useEffect(() => {
    if (!following && !takingKeys) return;
    // Functional update that returns the previous object when nothing changed keeps React's
    // Object.is bailout — no re-render per poll while the pane is quiet.
    setShown((prev) =>
      prev.text === text && prev.revision === revision && prev.logicalText === logicalText && prev.truncated === truncated
        ? prev
        : { text, revision, logicalText, truncated },
    );
  }, [text, revision, logicalText, truncated, following, takingKeys]);
  const display = shown.text;
  const hasNew = !following && (display !== text || trickWaiting);

  // The agent's own statusline (model · ctx% · cwd · branch · tokens · permission mode) is stripped
  // off the mirror by stripChrome so it doesn't duplicate the composer — but it carries real context
  // (the branch, most notably), so we re-surface it as app chrome just above the composer, where it
  // sat in the TUI. ALL its rows: a configured statusline is routinely 2–3 rows tall, and we used to
  // surface only the first, silently losing the rest. Routed through the SAME adapter (adapterFor)
  // whose buildBlocks strips the chrome, so the two can't drift; empty when there's no adapter for
  // the agent, a menu is up, or no box at the tail, in which case the strip is hidden. A second parse
  // of `display`, but memoised on it, so it only recomputes when the buffer content changes — off the
  // render hot path.
  const statusLines = useMemo(
    () =>
      grammarsOn ? adapterFor(agent?.agent)?.extractStatusLines(readRows(display)) ?? [] : [],
    [display, agent?.agent, grammarsOn],
  );
  // Settings → Chat and terminal: whether this device draws the lifted status line, and for
  // Claude Code the background-agents block under it, for THIS pane's harness (lib/harness-prefs.ts).
  // Keyed by the same exact agent string `adapterFor` takes. Only the DRAWING is gated: the parses
  // above still run and the Terminal body still shows the real rows, which is why the strip's
  // `Collapse` below closes instead of the lines being dropped here.
  const statusLineShown = useHarnessStatusLineShown(agent?.agent);

  // The background-agents block the harness paints under its statusline (issue #242). stripChrome
  // peels it off the mirror with the box, and the strip stops above it, so this is its one surface.
  // Same adapter and same parse source as the strip, so the two cannot disagree on where it starts.
  const agentsFooter = useMemo(
    () =>
      grammarsOn
        ? adapterFor(agent?.agent)?.extractAgentsFooter?.(readRows(display)) ?? []
        : [],
    [display, agent?.agent, grammarsOn],
  );

  // A question waits in the terminal that no card can answer (OmO's `? Question pending` banner over a
  // ready editor, pi/ask.ts). Same parse source and adapter as the probes around it. Chat draws one
  // status line for it; the terminal view shows the banner itself, so nothing else reads this.
  const questionPending = useMemo(
    () => grammarsOn && adapterFor(agent?.agent)?.questionPending?.(readRows(display)) === true,
    [display, agent?.agent, grammarsOn],
  );

  // A user draft stranded on the input box's "❯" line — a message queued while the agent was busy
  // then recalled, which persists across turns. stripChrome peels the box off the mirror so it goes
  // invisible, and (worse) pane.send_text appends to it, corrupting the next send. We surface it to
  // the composer as a read-only preview the user can deliberately Take over — the input is otherwise
  // exclusively phone-owned. Same parse source + same adapter as the statusline, so the two can't
  // drift; null when raw-terminal is on, there's no adapter, no box is at the tail, or the line is empty.
  const rawTerminalDraft = useMemo(
    () =>
      grammarsOn
        ? adapterFor(agent?.agent)?.extractInputDraft(readRows(display)) ?? null
        : null,
    [display, agent?.agent, grammarsOn],
  );
  // Is a dialog (prompt/wizard/preview/multi-select/menu) on screen right now? A block whose screen
  // owns the TUI's keyboard means the composer must refuse a free-text send: the text would be
  // swallowed and the submit key would answer the dialog (#34). Same parse source and adapter as the
  // two probes above, so the three can't drift. This is the zero-latency fail-fast; the load-bearing
  // protection is reply-action's verify-before-submit, which also covers a dialog that appears after
  // this render.
  //
  // "Owns the keyboard" is asked of the dialog contract (`blockOwnsKeyboard`), not spelled as
  // `kind !== "raw"`. The two were the same set until a PRESENTATIONAL non-raw kind shipped: the
  // slash-command `autocomplete` popup is painted while the agent's input box is live under it, so
  // treating it as a dialog would lock the composer out of a pane that is demonstrably typeable.
  //
  // ONE BUILD, THREE READERS (.adr/0059). These are the blocks the mirror draws (AnsiOutput, raw
  // blocks only), the blocks the card dock draws (CardDock, the one lifted card) and the blocks this
  // lock reads, built once per `display`. They used to be two builds: AnsiOutput built its own, and
  // this lock called the adapter directly. `buildBlocks` runs the unread-dialog post-pass itself
  // (.adr/0053), and its native-mirror decoration touches raw blocks only, so the kinds this lock
  // asks about are exactly the ones the separate call produced.
  //
  // The AGENT bit only, deliberately, NOT `mirrorOverride`, for the mirror's identity. Native-mirror
  // agents keep it with raw-terminal on: the pref bypasses block GRAMMARS, and native rendering is
  // display faithfulness, not a grammar. Dropping the agent here would re-invert a Muse pane
  // (.adr/0047), so the agent stays and `grammars` is what turns its adapter off. The override
  // travels as `nativeMirror`, and buildBlocks resolves the pair itself.
  const mirrorAgent = grammarsOn || rendersNativeMirror(agent?.agent) ? agent?.agent : undefined;
  const blocks = useMemo(
    () =>
      buildBlocks(splitLines(parseAnsi(display)), {
        agent: mirrorAgent,
        grammars: grammarsOn,
        nativeMirror: mirrorOverride,
      }),
    [display, mirrorAgent, grammarsOn, mirrorOverride],
  );
  // Whether a card the mirror drew owns the keyboard. It no longer reaches the composer (M56 spec 06:
  // the composer reads the Surface only); it still keeps the queued-keys card and the dialog taps
  // from writing an unbound key into a dialog (below).
  const dialogPresent = useMemo(() => blocks.some(blockOwnsKeyboard), [blocks]);
  // The question the agent's plugin handed over as data has a card of its own, so the dock leaves out the
  // card the screen's grammar lifted for the same dialog (lib/question-card.ts).
  const question = agent?.question;
  const dockBlocks = useMemo(() => withoutQuestionCard(blocks, question), [blocks, question]);
  const screenLines = useMemo(() => splitLines(parseAnsi(display)), [display]);
  // Hard stop 6b: a screen that asks for a secret gets no "Send past this screen" on the card.
  const unreadSecret = useMemo(() => detectNoEchoPrompt(screenLines) !== null, [screenLines]);
  // The docked card fits the dock (a permission card with subject rows, card-dock.tsx): the reading
  // box's floor turns soft for it, below.
  const cardFits = useMemo(() => dockFits(dockBlocks), [dockBlocks]);
  // The composer's Surface (M56 spec 06): the bridge's read, with the facts the phone knows before
  // any read folded in as `composer: unreachable` (lib/send-slot.ts, `paneSurface`).
  const boxOnScreen = useMemo(
    () => !dialogPresent && adapterFor(agent?.agent)?.composerReady?.(screenLines) === true,
    [dialogPresent, agent?.agent, screenLines],
  );
  const { surface: composerSurface, unreachableNote } = useMemo(
    () => paneSurface(agent?.surface, agent?.sendProtocol === true, hostBlock, boxOnScreen),
    [agent?.surface, agent?.sendProtocol, hostBlock, boxOnScreen],
  );
  // THE UNREAD CARD A REFUSAL OPENS (M102 spec 03): a send refused on a screen Collie cannot read opens the unread
  // card with no declared key, on the screen as it is. Never over a card a grammar lifted: a read permission prompt
  // or question keeps its own card (hard stop 6a). It stays while the pane is unread, whatever its rows or revision
  // do, and goes when a read LATER than the one it opened on is one Collie can read, or the pane changes (the M102
  // review 2, H). A later read only: the phone's own read may be a moment old when the refusal comes back.
  // `past`: whether the refusal that opened it is one an override can go past (overridePasses); false hides Send anyway.
  // `agent`: the program the pane ran then, the part of the pane's generation the phone sees. Another program in the
  // pane (an agent started in a shell, or died back to it) is another screen, so the card goes (2026-12-04: it stayed
  // over a live agent's rows, its new reads still unread, until the next send).
  const [unreadOpenedOn, setUnreadOpenedOn] = useState<{ readonly paneId: string; readonly agent: string; readonly revision: number; readonly past: boolean } | null>(null);
  const composerRevisionRef = useRef(composerSurface.revision);
  composerRevisionRef.current = composerSurface.revision;
  const paneProgram = agent?.agent ?? "";
  const unreadHere = unreadOpenedOn !== null && unreadOpenedOn.paneId === paneId && unreadOpenedOn.agent === paneProgram;
  useEffect(() => {
    if (unreadOpenedOn === null) return;
    const ended = !unreadHere || (composerSurface.revision > unreadOpenedOn.revision && !readsUnread(composerSurface));
    if (ended) setUnreadOpenedOn(null);
  }, [unreadOpenedOn, unreadHere, composerSurface]);
  const unreadFallback = unreadHere && !hasDialogCard(blocks) ? screenLines : null;
  const unreadPast = !unreadHere || unreadOpenedOn.past;
  const unreadOnScreen = blocks.find((b) => b.kind === "unread-dialog");
  // The unread STATE the composer's Keys drawer follows: a word, never the rows (the M102 review 2, I).
  const unreadState = unreadOnScreen !== undefined || unreadFallback !== null ? "unread" : null;
  // Change login (M101): a sign-in card opens its address through one button, only on the hosts the
  // agent's adapter lists (`signInHosts` on GET /api/accounts of the pane's machine). The list is read
  // only while the screen holds a sign-in field under a box card. An agent with no hosts listed keeps
  // the card as it was.
  const signInScreen = composerSurface.field === "secret" && blocks.some((b) => b.kind === "box-text");
  const signInAccounts = useAccounts(scope, signInScreen);
  const signInHosts = signInScreen ? signInAccounts.body?.harnesses.find((h) => h.id === agent?.agent)?.signInHosts : undefined;
  // The card is a sign-in card from its first frame, so its button's row is held while that read is in flight.
  const signInPending = signInScreen && signInAccounts.status === "loading";
  // Ask v1 (M56 spec 08): a tap on a dialog card answers the ask the bridge's Surface carries, by its
  // single-use id. A refusal for a changed dialog hands back the bridge's ask for the screen now; the
  // next tap uses it while the snapshot still names the id that was refused, and the snapshot's own
  // ask wins as soon as it names another. A crew member's pane, a pane the bridge does not mark for
  // the Send Protocol and a pane with no ask on its Surface keep the guarded key route.
  const [askReplaced, setAskReplaced] = useState<{ readonly pane: string; readonly refused: string; readonly ask: Ask | null } | null>(null);
  const surfaceAsk = agent?.surface === undefined ? null : askOf(agent.surface.modal);
  const paneAsk =
    askReplaced !== null && askReplaced.pane === paneId && (surfaceAsk === null || surfaceAsk.id === askReplaced.refused) ? askReplaced.ask : surfaceAsk;
  // THE EXIT OF AN ANSWER THAT CANNOT GO (M102 spec 10, lib/answer-exit.ts). A tap on an ask card that
  // is refused, cannot be planned or gets no word in time opens one exit: a line, the live screen and
  // the person's Keys pad, in place of the card it is about. It belongs to ONE dialog: it shows only
  // while that dialog's key is on screen, and it is dropped for good the moment it is not, so it never
  // shows on the next dialog. `n` counts the exits raised, so each opens the Keys drawer once.
  const [answerExit, setAnswerExit] = useState<{ readonly pane: string; readonly key: string; readonly why: AnswerExitWhy; readonly n: number } | null>(null);
  const exitCount = useRef(0);
  const composerAsk = askOf(composerSurface.modal);
  // A dialog with no top edge (a dialog taller than the screen): the bridge marks its ask and refuses
  // every answer to it, so the card offers no option and the person answers with the keys. Only over a
  // permission or question card the mirror lifted; the key is the dialog's own words, so the Keys pad
  // opens once for it and stays as the person left it while it is up.
  const noEdgeKey = composerAsk?.edge === "missing" && dockBlocks.some((b) => b.kind === "prompt-select") ? cardExitKey(dockBlocks) : null;
  const exitKeysNow = useMemo(() => {
    const keys = new Set<string>();
    const card = cardExitKey(dockBlocks);
    if (card !== null) keys.add(card);
    if (agent?.hold?.state === "held") keys.add(holdExitKey(agent.hold.askId));
    // A dialog the Surface carries and the phone draws no card for (the composer's `answer` slot).
    if (composerAsk !== null && !hasDialogCard(blocks)) keys.add(askExitKey(composerAsk));
    return keys;
  }, [blocks, dockBlocks, agent?.hold, composerAsk]);
  const exitShown = answerExit !== null && answerExit.pane === paneId && exitKeysNow.has(answerExit.key) ? answerExit : null;
  useEffect(() => {
    if (answerExit !== null && exitShown === null) setAnswerExit(null);
  }, [answerExit, exitShown]);
  const raiseExit = useCallback(
    (key: string | null, why: AnswerExitWhy | null) => {
      if (key === null || why === null) return;
      exitCount.current += 1;
      setAnswerExit({ pane: paneId, key, why, n: exitCount.current });
    },
    [paneId],
  );
  // Where a tap and a text go, by the session kind and the crew link (lib/send-path.ts, M56 spec 14).
  const sendPlace = { program: gridless, crew: !isLead(scope), sendProtocol: agent?.sendProtocol === true, askRoute: agent?.askRoute === true };
  // A crew member too old to take a card's tap by id: its cards keep the key route, and the dock says why (M102 spec 14).
  const olderMemberCards = cardsOnOlderMember(sendPlace);
  const asksAnswered = answerRouteFor(sendPlace) === "api-ask";
  // The hook hold card answers its ask on a crew member too, carried by the lead (M56 spec 12).
  const holdsAnswered = holdAnswerRouteFor(sendPlace) === "api-ask";
  // A program pane's taps answer the contract ask its Surface carries, when the card is the oldest open ask.
  const oldestAsk = agent?.asks?.[0];
  const programContract = gridless && asksAnswered && surfaceAsk !== null && oldestAsk !== undefined ? { ask: surfaceAsk, oldest: oldestAsk.id } : null;
  // The session page's Recent sends: a program pane has receipts only where its texts take the Send Protocol.
  const programReceipts = gridless && textRouteFor(sendPlace) === "api-send";
  // The dock's box, for the "Answer the dialog" word to scroll to and focus.
  const cardDockRef = useRef<HTMLDivElement>(null);
  // This chat's own root: the way to a program's question card looks inside it and nowhere else.
  const chatRootRef = useRef<HTMLDivElement>(null);
  /** Why the docked card's buttons are off, in the composer placeholder's own words; undefined when they are on. */
  function cardOffWords(): string | undefined {
    if (gone) return t("composer.placeholder.gone");
    if (readOnly) return t("composer.placeholder.readOnly");
    return undefined;
  }
  const answerDialog = useCallback((): boolean => {
    // A program's question card sits in the thread, not in the dock: the first open one in THIS chat takes the focus.
    // The answer says whether one did, so a tap that found no card is told so (M102 spec 11).
    return focusQuestionCard(cardDockRef.current, chatRootRef.current);
  }, []);

  // Both are threaded to the composer: the RAW value (live) plus a stabilised one. extractInputDraft
  // is stateless, so it can't distinguish a stranded draft from the ~350ms flash where our OWN
  // just-sent reply sits on the "❯" line waiting for the bridge's pending Enter. The stabilised value
  // (same text must persist ~1.5s) gates the preview's APPEARANCE so that flash never surfaces (the
  // composer adds a second guard: it suppresses a draft matching what it just sent); once shown, the
  // preview's text tracks the RAW line live, so host typing streams in without ever touching the input.
  const terminalDraft = useStableTerminalDraft(rawTerminalDraft);

  // Find-in-output: search the already-fetched buffer. The bar takes over the header while open;
  // AnsiOutput highlights matches and reports the count back here; prev/next scrolls the focused
  // match into view. Opening freezes the tail so matches don't shift under you as polls land.
  const [findQuery, setFindQuery] = useState("");
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatch, setCurrentMatch] = useState(0);
  useEffect(() => {
    setCurrentMatch(0); // a fresh query starts from the first match
  }, [findQuery]);
  const handleMatchCount = useCallback((n: number) => {
    setMatchCount(n);
    setCurrentMatch((c) => (n === 0 ? 0 : Math.min(c, n - 1)));
  }, []);
  function gotoMatch(delta: number) {
    if (matchCount === 0) return;
    setFollowing(false); // freeze the tail so scroll-into-view doesn't fight the live re-pin
    setCurrentMatch((c) => (c + delta + matchCount) % matchCount);
  }
  function openFind() {
    setFollowing(false); // freeze the buffer so the search target is stable while you type
    setFindOpen(true);
  }
  function closeFind() {
    setFindOpen(false);
    setFindQuery("");
  }

  // Copy the pane's buffered terminal output to the clipboard, from the FROZEN snapshot the operator
  // is looking at (`shown`, not the live props) so a poll landing mid-tap can't swap what gets
  // copied. Prefer the unwrapped logical text — the buffer without the phone-width hard wraps, so a
  // paste reads as real lines — and fall back to the display text when the agent reports no unwrapped
  // form. `navigator.clipboard` is absent over plain HTTP (an insecure context, a supported deploy), so
  // `copyText` falls back to the legacy copy command there; `canCopyOutput` keeps the row off a browser
  // with neither, and the catch keeps a failure honest rather than claiming a copy that never happened.
  const canCopyOutput = canCopyText();
  async function copyOutput() {
    try {
      await copyText(shown.logicalText || shown.text);
      setStatus(t("chat.copyOutput.done"), "success");
    } catch {
      setStatus(t("chat.copyOutput.failed"), "error");
    }
  }

  // What the top of the buffer can offer — see the JSX for why these are mutually exclusive.
  // `historyAvailable`: the pane reported an agent session, so a transcript exists to open.
  // `moreScrollback`: Herdr says this pane can still yield lines beyond the window we've asked for,
  // AND we're under the cap Herdr's own read clamp imposes. `readableLines` is undefined on an older
  // bridge/Herdr; treat that as "no idea" and stay hidden rather than offer a tap that fetches nothing.
  // A THIRD state joins those two on a multiplexer that keeps no agent session log at all
  // (M10/06). It is not the same fact as `hasSession`: that one says "this pane never named a
  // session", which is a per-pane answer an operator can act on by starting an agent; this one says
  // "nothing here will ever name one", which is a property of the multiplexer and needs saying out
  // loud. Hiding it is what leaves someone wondering whether Collie is broken.
  // A pane that already has a session (a harness that finds its own by folder) reads its log whatever
  // the multiplexer names (lib/mux-capability.ts paneSessionLog).
  const sessionLog = paneSessionLog(useMuxCapability("agentSessionRef", scope), agent?.hasSession);
  const historyAvailable = Boolean(agent?.hasSession) && sessionLog.capable;
  // A FOURTH state, and the per-pane sibling of the third (#137). `hasSession` folds two facts into
  // one flag bridge-side — "this pane named a session" AND "this agent has a journal adapter" — so
  // its absence alone cannot say which half failed, and the two want opposite words. On an agent
  // with no journal adapter there is nothing to explain and nothing renders. On one that HAS a
  // journal adapter, an absent session means the agent never reported a session ref to Herdr, which
  // is what the `herdr integration install <agent>` hook does at agent session start — missing or
  // outdated, it hides both history affordances with no explanation anywhere.
  //
  // It EXPLAINS, it never offers: this decides no button and does not touch `historyAvailable` (a
  // pane with no session still has no transcript to open, and a tap that fetched nothing would be
  // the worse answer). `sessionLog.capable` is required as well, because when the MULTIPLEXER keeps
  // no agent session log the note above already says so in the adapter's own words — and telling
  // the operator to reinstall a hook that could never help would contradict it.
  //
  // Codex reports its session only once its first prompt is submitted (#294, the reason sits at
  // `REPORTS_SESSION_ON_FIRST_PROMPT` in bridge/journal/registry.ts), so on a fresh Codex pane the
  // absent session is expected, not a broken hook. Its note says so and names the remedy only for
  // a note that outlives a reply. The bridge keeps no "has had a turn" fact to hide it with instead.
  const noSessionReported =
    sessionLog.capable && hasJournalAdapter(agent?.agent) && !agent?.hasSession;
  const noSessionKey = reportsSessionOnFirstPrompt(agent?.agent)
    ? "chat.scrollback.noSessionYet"
    : "chat.scrollback.noSessionReported";
  // ── THE PANE'S SECOND BODY: CHAT (M41/11) ───────────────────────────────────
  //
  // Chat is a MODE, not a route: `nav.ts`'s two leaf lists are untouched, and nothing below this
  // line moves the header, the strips, the card dock, the belt or the composer. What swaps is the
  // box between the mirror's own top rule and the chrome block, and only that.
  //
  // CHAT IS THE DEFAULT (1.17.0, ADR 0082). `paneView` is the device's standing choice, `chat` until
  // the operator picks the terminal from the pane's ⋮ menu, the one place it is written
  // (lib/pane-view.ts). Which body a pane on a Chat device draws is lib/chat-gate.ts's call, and it
  // is about the PANE: one that reads its session draws Chat, one that is NEW draws Chat with a line
  // that says how to begin even before a session or a log exists (Codex reports its session on the
  // first prompt, pi writes its log after the first reply), and one whose session or log should have
  // come and did not falls back to the terminal, with the ⋮ row and a muted line saying why. The
  // row never hides, because a control that disappears on some panes is how an operator concludes
  // the app is broken.
  //
  // A PANE WITH NO SCREEN IS CHAT ONLY (ADR 0099 point 9). When the pane's multiplexer cannot hand
  // over a screen (`paneGrid`), Chat is the only body: the device's standing choice does not apply,
  // the gate below has no terminal to fall back to, and every offer of the Terminal (the ⋮ row, the
  // Display dock's View switch) is withdrawn. A link that asked for the terminal of such a pane
  // lands here, on Chat, because the choice it names does not exist for the pane.
  //
  // A CONVERSATION THE PROGRAM DROPPED (decided in spec 05, the smallest honest behaviour). The
  // program omits it from its snapshot, so it is not in the census and the dashboard does not list
  // it. This page adds nothing for it: a link to it takes the existing `gone` path below ("Pane
  // closed", the controls locked, and a step back to the list once connected). No ghost row, no
  // history kept on the phone, no recovery verb. A dropped conversation that comes back in a later
  // snapshot is simply a pane again.
  const chatChosen = gridless || ((agentView.aside ?? dash.prefs.paneView) === "chat" && !screenForced);
  // Where a pick of Terminal or Chat goes: the device's standing choice, or, with a view on, a look for
  // this session that leaves the view on (hooks/use-agent-view-pane.ts).
  const paneViewChange = agentView.on ? agentView.setAside : dash.setPaneView;
  // The chat route is asked only where a session exists to read: a pane with none has nothing for
  // it to answer. The poll that already exists moves it (ADR 0073); disabled is free.
  const chatFetch = chatChosen && historyAvailable;
  // WARMED BEFORE THE TAP. The read starts when the menu that holds the switch opens, not when the
  // switch is pressed, so by the time it is the answer is already in hand and the swap lands with the
  // sheet's own close instead of after it. Only for a pane that has a journal and only while one of
  // the two sheets that carry the switch is open, so a terminal-only operator pays nothing standing
  // still on a pane.
  const switchSheetOpen = drawer === "paneMenu" || drawer === "display";
  const warming = historyAvailable && switchSheetOpen;
  // `savedCopy`: when the loaders drew the mirror from the saved copy, an empty Chat window reads its
  // own saved copy at once rather than waiting for its read to fail (M46 pass 3).
  const chatFeed = useChatWindow({
    paneId,
    scope,
    instance: agent?.instance,
    // The agent view reads the same window for the agent's text answer (no fetch of its own).
    enabled: chatFetch || warming || (agentView.showing && historyAvailable),
    savedCopy: stale,
  });
  const chatStatus = chatFeed.window.status;
  const journal: JournalReading = journalReadingOf(chatStatus);
  // A session can precede its log. Keep discovery enabled, but offer retained terminal rows
  // instead of a transcript the bridge has confirmed it cannot read.
  const transcriptReadable = historyAvailable && journal !== "missing" && journal !== "off";
  // What this view has seen of how the agent began, for the gate (hooks/use-pane-start.ts): the
  // events, and whether the journal read that followed the turn's end has answered.
  const paneStart = usePaneStart(
    paneId,
    agent?.agent,
    isShell,
    // A turn that stopped on an error ended; it is not a question that holds the terminal body.
    startStatusOf(agent),
    chatFeed,
    Boolean(agent?.hasSession) && journal !== "missing" && journal !== "off",
    Boolean(agent?.hasSession),
    agent?.noPromptYet === true,
  );
  // A harness draws Chat when the multiplexer keeps a session log and Collie reads this harness's
  // log. A pane that reported a session is one by construction (the bridge's `hasSession` already
  // folds the adapter in), so an older phone that does not know a newer harness still draws it.
  const chatHarness =
    !isShell && sessionLog.capable && (Boolean(agent?.hasSession) || hasJournalAdapter(agent?.agent));
  const body = paneBody({
    grid: !gridless,
    chat: chatChosen && chatHarness,
    session: Boolean(agent?.hasSession),
    journal,
    history: paneStart.history,
    activity: paneStart.activity,
    settled: paneStart.settled,
    // A harness Collie has no screen reader for asks in a dialog no card can lift, so the question
    // is on screen only in the terminal (lib/chat-gate.ts, rule 1b).
    // A pane that stopped on an error asks nothing, so it keeps its body (lib/triage.ts `isQuestion`).
    unreadQuestion: agent !== undefined && isQuestion(agent) && adapterFor(agent.agent) === undefined,
  });
  const chatBody = body !== "terminal";
  // What the Chat body's running question card says about the dialog below it. Chat body only: the
  // terminal body draws no cards, so nothing there reads it. `localeRevision` is READ by the note's
  // `t()` and keys the memo so the sentence follows a language change.
  const questionNotes = useMemo(() => {
    void localeRevision;
    return waitingQuestionNote(chatFeed.window.entries, blocks, composerSurface.modal === "unreadable", question !== undefined);
  }, [chatFeed.window.entries, blocks, composerSurface.modal, question, localeRevision]);
  // THE HANDOVER OWNS THE SWAP WHILE A SHELL BECOMES AN AGENT (hooks/use-handover.ts). The bloom
  // and the body swap are one sequence: the swap is held while the layer covers, applies at its
  // rest, and the reveal follows the rest with nothing else to wait for, because the gate above
  // already names the body that stays.
  const handover = useHandover(agentStart.started !== null, agentStart.clear);
  // WHICH BODY IS ON SCREEN. `chatBody` is what the gate chose; the body drawn lags it by one answer
  // when the swap happens on an open pane (the ⋮ switch, or a session that arrives after a
  // fallback). The swap used to land on an empty stream in the same tick the menu started to close,
  // so the turns popped in after it; the terminal now stays up until Chat's first read for this pane
  // comes back (hooks/use-chat-ready.ts). A read that FAILED comes back too, so a broken read cannot
  // strand the terminal, and no clock is involved. A pane with no session to ask has nothing to wait
  // for, and neither has a handover, whose cover is what hides the swap.
  const chatAnswered =
    !chatFetch || chatStatus.kind !== "empty" || chatFeed.tried || handover.phase !== "idle";
  const chatReadyBody = useChatReady(chatBody, chatAnswered);
  const chatShown = useHeldBody(chatReadyBody, handover.phase);
  // Whether the text the operator is looking at holds the bridge's mask, for the one-time hint that
  // explains the dots. One check over whichever body is on screen, from data already in scope (no new
  // fetch): the Chat window's turns, or the mirror as `shown` last settled (`display`).
  const chatEntries = chatFeed.window.entries;
  const maskOnScreen = useMemo(
    () => (chatShown ? entriesHoldMask(chatEntries) : holdsMask(display)),
    [chatShown, chatEntries, display],
  );
  const maskedHintRetired = useMaskedHintRetired();
  // THE MODEL LABEL STANDS DOWN WHILE THE SCREEN NAMES THE MODEL. The label above the belt would say it
  // twice beside a statusline or footer that already prints it (Claude's configured statusline, Codex's
  // footer, pi's footer). The rows judged are the ones this phone DRAWS near the bottom: the lifted
  // statusline strip for a harness with an adapter, in either body (the strip stands below Chat too),
  // and the last rows of the raw screen for one without (pi) or in raw-terminal mode, which only the
  // Terminal body draws. Zen hides the strip, so it hides the footer for the adapter case. The bridge
  // parses no screen, so the already-computed `statusLines` is the signal; hooks/use-model-on-screen.ts
  // holds the answer across frames so a dialog or a redraw cannot blink the label.
  const modelWords = modelLabel(agent?.model);
  const footerLifted = grammarsOn && adapterFor(agent?.agent) !== undefined;
  // The same goes for a strip the operator turned off for this harness (`statusLineShown`): it draws
  // no footer, so nothing names the model and the label comes back, exactly as in zen.
  const footerRows = useMemo(() => {
    if (footerLifted) return statusLineShown ? statusLines.map(rowText) : NO_ROWS;
    if (chatShown) return NO_ROWS; // Chat draws no raw footer, so there is nothing to parse
    return splitLines(parseAnsi(display)).slice(-RAW_FOOTER_ROWS).map(rowText);
  }, [footerLifted, statusLineShown, statusLines, display, chatShown]);
  const modelOnScreen = useModelOnScreen(
    `${paneId}|${modelWords ?? ""}`,
    footerLifted ? !zen && statusLineShown : !chatShown,
    footerRows,
    modelWords,
  );
  // THE MODEL TAG'S PROPS, one set for the tag and for the room the scrollers keep clear of it (#759):
  // a model ALONE stands down while the screen names it, and the tag draws nothing at all without
  // figures, so the scrollers reserve its height only while it shows.
  const tagUsage = drawnUsage(agent?.usage, dash.prefs.usageRow);
  const tagProps = {
    model: modelOnScreen && !hasFigure(tagUsage) ? undefined : drawnModel(agent?.model, dash.prefs.usageRow),
    usage: tagUsage,
    trailing: statusItems,
  };
  const tagShown = modelTagShows(tagProps);
  const maskedHintOpen = maskOnScreen && !maskedHintRetired;
  // THE SAVED COPY'S DATE, for whichever body is on screen (M46 specs 09 and 10). Chat dates its own
  // window, read back from the Chat tail the phone kept; the terminal dates the last-seen mirror the
  // loader restored. The Terminal body has no offline read beyond that mirror: the raw screen is
  // never cached as Chat. `null` while what is drawn is live.
  const savedCopyAt = chatShown ? chatFeed.window.savedAt : stale ? (lastSeenAt ?? null) : null;
  // The dated sentence both bodies draw at the top of their scrolled text (session-stream.tsx §
  // SavedCopyRow). It stands in the top slot instead of "Load older" and "Start of the conversation".
  const savedCopyLine = savedCopyAt === null ? null : t("chat.savedCopy", { time: savedAtLabel(savedCopyAt) });
  // Nothing on a saved copy may act (spec 11): the dock and the composer read this. A Chat window
  // read back from the store is a saved copy even when the mirror's own read is not.
  // A pane this phone cannot place, or whose read got no answer with nothing kept, is no live pane
  // either.
  const actsDisabledByCache = stale || savedCopyAt !== null || unplaced || noSavedCopy;
  // THE AGENT'S SUGGESTED NEXT PROMPTS, as chips above the composer (ADR 0200). The list is the bridge's
  // answer, already gated on the agent being idle or done and already cleaned, so this side keeps only the
  // gates of where a tap can land: Chat body, the composer mounted and allowed to write, a live pane, and no
  // dialog that owns the keyboard. The person's own switch (Settings, Chat) turns the row off. A tap puts the
  // text in the box and focuses it, and never sends.
  const suggestions = suggestedPromptsOf(prefs) ? (agent?.suggestions ?? []) : [];
  // The strip over the box belongs to the token under the caret (ADR 0203): while it shows a typed `@`, `/` or
  // `$` token's chips, the suggested-prompt row stands down, so the two never share the space over the box.
  const [tokenStripOpen, setTokenStripOpen] = useState(false);
  const suggestionsShown =
    chatShown &&
    !gridless &&
    suggestions.length > 0 &&
    !dialogPresent &&
    !connecting &&
    !readOnly &&
    !gone &&
    hostBlock === undefined &&
    !actsDisabledByCache;
  // Why this pane keeps the terminal, in the operator's own terms — and ONLY for the half of that
  // question this side can answer. There are two layers and the split is deliberate: a pane that
  // draws Chat says what it is waiting for in the stream, in its own words, while a pane that keeps
  // the terminal says it on the ⋮ row here. Saying both would put "this pane keeps the terminal" on
  // a menu row above a chat stream.
  //
  // The multiplexer's own words come first where it has any, because a multiplexer that keeps no
  // agent session log at all is not Collie's fault and Collie does not say it is. A device on the
  // terminal reads exactly the row it read before the gate existed.
  // The bridge refused to guess this pane's session because another pane runs the same harness in
  // its folder (#508). Said wherever the pane says why it has no Chat, in place of "no transcript
  // file", which would be wrong: nothing is missing, the bridge will not pick.
  const sharedFolder = sharedFolderLine(chatStatus, agent?.agent);
  const chatReason = !sessionLog.capable
    ? sessionLog.note || t("history.unavailable.noLog")
    : chatChosen
      ? chatBody
        ? null
        : journal === "off"
          ? // The server's own reason: reading switched off, or a member older than the chat route.
            t(chatStatusKey(chatStatus) ?? "history.unavailable.disabled")
          : agent?.hasSession && journal === "missing"
            ? (sharedFolder ?? t("history.unavailable.noLog"))
            : t("history.unavailable.noSession")
      : historyAvailable
        ? null
        : t("history.unavailable.noSession");
  const chatNote = chatReason === null ? undefined : t("chat.mode.noChat", { reason: chatReason });
  // The terminal's own line for a pane that fell back with a session but no log to read. The
  // no-session half has its line already (`noSessionReported`, below in the mirror).
  const noLogFallback =
    chatChosen && chatHarness && !chatBody && Boolean(agent?.hasSession) && journal === "missing";

  // Scrollback has its own capability, and it is a genuinely different one: a multiplexer can keep
  // screen history while knowing nothing about agents. Hidden rather than explained when absent —
  // "there is nothing older to load" is not a fact anyone comes looking for.
  //
  // Two ways to know there is more. A multiplexer that reports `readableLines` says how deep the
  // scrollback is, and the window grows toward it. herdr-core reports no depth, and its poll reads
  // the screen alone (`truncated`), so there Load older stands while the text on display is cut, and
  // each tap is one read of the rows above the screen.
  const scrollback = useMuxCapability("gridScrollback", scope);
  const moreScrollback =
    scrollback.capable &&
    (agent?.readableLines !== undefined
      ? requestedLines < agent.readableLines && canGrowRequestedLines(paneId, scope)
      : shown.truncated);

  // The newest reply, REPLACING the mirror rows that could only hold its end.
  //
  // The mirror IS the viewport for an agent pane (alternate screen, no scrollback ring), so a reply
  // longer than the pane is tall has lost its opening by the time you read it, and getting it back
  // used to mean leaving for the history route. The journal has it; `locateReply` decides whether this
  // particular turn is the one on screen and whether its start is missing — and answers "not this
  // message" for a stale/streaming/clamped read, which is the case that must render nothing rather
  // than pass an older reply off as the current one (lib/latest-reply.ts).
  //
  // It also returns where those rows END, and the card takes their place rather than sitting on top of
  // them: rendering the message in full above its own last few terminal rows printed the same text
  // twice. Everything BELOW the reply — tool calls, a dialog, the cursor — is untouched, so the mirror
  // still reads as the live screen, just starting where the message finished.
  //
  // Memoised on the DISPLAYED text: it folds a whole screenful, and it runs beside the grammar
  // passes above on every poll.
  const latestReply = useLatestReply({
    paneId,
    scope,
    enabled: historyAvailable && prefs.expandClippedReply,
    mirrorText: display,
  });
  const placement = useMemo(
    () => (latestReply ? locateReply(display, latestReply) : null),
    [latestReply, display],
  );

  // Terminal graphics: the mirror tells us how many image placeholders it is showing, and only a
  // count that GREW costs a journal read. An agent that draws pictures with no placeholder (pi,
  // #292) costs one read per finished turn instead, for its newest turn's picture. The pane read
  // carries no image field and the bridge does no journal work on the poll path — see
  // hooks/use-mirror-images.ts for the whole cadence.
  const [imageClusterCount, setImageClusterCount] = useState(0);
  const mirrorImages = useMirrorImages({
    paneId,
    scope,
    enabled: historyAvailable,
    clusterCount: imageClusterCount,
    finishedTurn: finishedTurnKey(agent),
  });
  // A picture whose load failed stands down rather than show a broken-image glyph.
  const [failedTurnImage, setFailedTurnImage] = useState<string | null>(null);
  const turnImage = mirrorImages.turnImage !== failedTurnImage ? mirrorImages.turnImage : null;
  // Find searches the mirror, so while it is open the mirror is WHOLE and the card stands down —
  // otherwise a hit inside the reply would be unfindable in the one surface find can highlight.
  const clippedReply = placement?.fit === "clipped" && !findOpen ? latestReply : null;
  // Collapsing the card is a judgement about ONE message ("show me the raw rows instead"), so it is
  // remembered by uuid: a new reply arrives expanded without an effect to reset anything.
  const [collapsedReply, setCollapsedReply] = useState<string | null>(null);
  const replyOpen = clippedReply !== null && collapsedReply !== clippedReply.uuid;
  const hiddenMirrorLines = replyOpen && placement ? placement.endLine + 1 : 0;

  // Load older scrollback: raise the per-pane requested line count and refetch. The enlarged buffer
  // prepends older lines at the top, so we adopt it into the frozen display and re-anchor the scroll
  // position (measure height before, restore after) to keep the content you were reading in place.
  const olderAnchor = useRef<{ height: number; top: number } | null>(null);
  const adoptTarget = useRef<number | null>(null); // the requestedLines a pending grow is waiting on
  const pendingRestore = useRef(false); // re-anchor scroll after the enlarged display paints
  // Why the last Load older brought no older rows (herdr-core: the agent waits on you, or the core
  // still reads them). Shown under the button until the next tap.
  const [olderHeld, setOlderHeld] = useState<string | null>(null);
  function loadOlder() {
    if (loadingOlder) return;
    const grows = canGrowRequestedLines(paneId, scope);
    if (!grows && !shown.truncated) return;
    const el = listRef.current?.getScrollElement();
    olderAnchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null;
    setLoadingOlder(true);
    setOlderHeld(null);
    setFollowing(false); // stay put in history rather than snapping to the tail
    adoptTarget.current = grows ? growRequestedLines(paneId, scope) : getRequestedLines(paneId, scope);
    // The next read asks for the rows above the screen (`?purpose=older`); every other read is the
    // poll, which herdr-core answers from the screen alone.
    askOlderRows(paneId, scope);
    revalidator.revalidate();
  }
  // Adopt the enlarged buffer into the frozen display once the Load older read lands — keyed on the
  // requested line count and on `olderRead`, so a stale in-flight poll can't adopt early.
  // Adopts the whole {text, revision} pair (props from the same loader result) so the frozen
  // snapshot stays coherent for the race guard.
  useEffect(() => {
    const target = adoptTarget.current;
    if (target === null || requestedLines < target || !olderRead) return;
    adoptTarget.current = null;
    setLoadingOlder(false);
    setOlderHeld(olderNote ?? null);
    if (text === display) {
      olderAnchor.current = null; // nothing new arrived (buffer shorter than the window)
      return;
    }
    setOlderPinned(true);
    pendingRestore.current = true;
    setShown({ text, revision, logicalText, truncated });
  }, [requestedLines, text, revision, logicalText, truncated, olderRead, olderNote, display]);
  // After the enlarged display paints, keep the previously-visible content anchored (content grew at
  // the top, so push scrollTop down by the height delta).
  useLayoutEffect(() => {
    if (!pendingRestore.current) return;
    pendingRestore.current = false;
    const anchor = olderAnchor.current;
    const el = listRef.current?.getScrollElement();
    if (anchor && el) el.scrollTop = anchor.top + (el.scrollHeight - anchor.height);
    olderAnchor.current = null;
  }, [display]);

  // Opening / switching into this pane must land on the live tail. Stickiness usually handles it,
  // but the first flex layout + AnsiOutput paint can race; pin once after mount so a tab/pane open
  // never strands you at the oldest scrollback.
  useLayoutEffect(() => {
    listRef.current?.scrollToBottom();
  }, []);

  // After a successful send, snap the mirror back to the live tail so the reply's result is visible.
  const onSent = () => {
    // A prompt sent from here is work begun: it arms the Chat gate's last resort on a harness whose
    // status never moves (hooks/use-pane-start.ts).
    paneStart.markSent();
    setFollowing(true);
    revalidator.revalidate();
    listRef.current?.scrollToBottom();
  };

  // The tail of every dialog tap that SENT: wait for the TUI to repaint, then show it. The read a
  // card revalidates on can land before the repaint (measured: the screen changes about 19 ms after
  // the key), and a card left on the old highlight refuses its next committing tap, whose guard
  // compares the full signature against a fresh read. The card's buttons stay disabled while the
  // `onAction` promise is pending, so awaiting this keeps the card inactive until its picture is
  // fresh. A key that changes nothing just runs out the bound (lib/harness/guard.ts). The poll burst
  // is not started here: `sendKeys` in lib/api.ts stamps it for every key written.
  const showAfterSend = useCallback(async () => {
    await settleAfterSend({ paneId, requestedLines, scope });
    setFollowing(true);
    revalidator.revalidate();
    listRef.current?.scrollToBottom();
  }, [paneId, requestedLines, scope, revalidator]);

  // What an ask answer's reply does on the phone (M56 spec 08). Nothing here is a next step a person
  // must take in the header: a changed dialog is drawn as its new card, a gone one is read again.
  // A dead end (refused, unknown, error) also opens the exit, keyed on `exitKey`: the dialog card the tap
  // came from, or the hold's ask (M102 spec 10). The status line stays beside it.
  const settleAskTap = useCallback(
    async (refusedId: string, result: AskTapResult, exitKey: string | null): Promise<boolean> => {
      raiseExit(exitKey, exitOfAsk(result));
      switch (result.status) {
        case "sent":
          setStatus(t("chat.status.sent"), "success");
          await showAfterSend();
          return true;
        case "changed":
          if (result.why !== "card") console.info("collie: ask refused", result.why);
          setAskReplaced({ pane: paneId, refused: refusedId, ask: result.ask });
          setStatus(t("chat.status.askChanged"), "warn");
          revalidator.revalidate();
          return false;
        case "mismatch":
          setAskReplaced({ pane: paneId, refused: refusedId, ask: result.ask });
          setStatus(t("chat.status.askMismatch"), "warn");
          revalidator.revalidate();
          return false;
        case "desk":
          setAskReplaced({ pane: paneId, refused: refusedId, ask: null });
          setStatus(result.detail ?? t("chat.status.askDesk"), "note");
          revalidator.revalidate();
          return false;
        case "moved":
          // A hold ended under the tap (its limit, a stopped hook): the card becomes the screen
          // dialog's card in this one step, and the words say the tap did nothing (M102 spec 14).
          setAskReplaced({ pane: paneId, refused: refusedId, ask: result.ask });
          setStatus(t("chat.status.askMoved"), "warn");
          revalidator.revalidate();
          return false;
        case "gone":
          setAskReplaced({ pane: paneId, refused: refusedId, ask: null });
          setStatus(t("chat.status.askGone"), "warn");
          await refreshNow(scope);
          revalidator.revalidate();
          return false;
        case "unknown":
          setStatus(result.detail ?? t("chat.status.askUnknown"), "warn");
          revalidator.revalidate();
          return false;
        case "refused":
          setStatus(result.detail ?? t("chat.status.sendFailed"), "error");
          revalidator.revalidate();
          return false;
        case "error":
          setStatus(result.error || t("chat.status.sendFailed"), "error");
          return false;
      }
    },
    [showAfterSend, revalidator, scope, paneId, raiseExit],
  );

  // Tap an option on the hook card (M56 spec 12): one Answer to the hook-held ask, never a key.
  // Resolves false when the answer met a dead end and the exit opened, so the card says so too.
  const handleHoldAnswer = useCallback(
    async (index: number): Promise<boolean | undefined> => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return undefined;
      }
      // The note carries the hold ask's id, hash and labels: the card answers it even while the
      // Surface carries the keys ask of another dialog on the screen.
      const note = agent?.hold;
      if (note === undefined || note.state !== "held") return undefined;
      const label = note.options[index];
      if (label === undefined) return undefined;
      const ask = holdAskOfNote(note);
      const tap = { card: "prompt-select", index, label } as const;
      const result = await answerAsk({ paneId, scope, ask, tap, via: "hold-card" });
      await settleAskTap(ask.id, result, holdExitKey(note.askId));
      return exitOfAsk(result) === null;
    },
    [refuseWrite, agent?.hold, paneId, scope, settleAskTap],
  );

  // Tap a prompt-select option. This can type into a real terminal, so it runs the revision-based
  // race guard first (fresh fetch → revision + re-derived-menu equality); only a clean match sends
  // the option's keys. The guard checks against the FROZEN pair's revision — the menu the user
  // tapped was derived from `shown.text`, so `shown.revision` is the revision of what they saw
  // (the live `revision` prop may have advanced under a frozen mirror). A stale tap is discarded
  // with a "menu changed" notice and a revalidate; a clean send snaps back to the tail so the
  // result is visible. The composer stays live for the free-text rows we don't render as buttons.
  const handlePromptAction = useCallback(
    async (action: PromptBlockAction, prompt: PromptModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return false;
      }
      // An option on a pane whose Surface carries an ask is one Answer to it (M56 spec 08). A focused
      // feedback field keeps the guarded path, which refuses it. So does a card the ask does not
      // name (another kind, or another label at that row): the guarded path re-reads the screen and
      // binds the keys to the card's own region, so a disagreement never locks the dialog.
      if (action.kind === "option" && asksAnswered && paneAsk !== null && prompt.feedback?.focused !== true) {
        // A hook ask the hold did not take from this screen is answered from the hold card only.
        if (!screenCardMayAnswer(paneAsk, agent?.hold)) {
          setStatus(t("chat.hold.cardMismatch"), "warn");
          revalidator.revalidate();
          return false;
        }
        const tap = { card: "prompt-select", index: prompt.options.indexOf(action.option), label: action.option.label } as const;
        if (askOptionFor(paneAsk, tap) !== null) return settleAskTap(paneAsk.id, await answerAsk({ paneId, scope, ask: paneAsk, tap }), dialogExitKey("prompt-select", prompt));
        // A hook-held ask (M56 spec 12) never falls back to keys: a key would answer the held dialog
        // behind the hook's back. The card and the ask disagree, so nothing is sent.
        if (paneAsk.channel === "hook") {
          setStatus(t("chat.hold.cardMismatch"), "warn");
          revalidator.revalidate();
          return false;
        }
        console.info("collie: the card is not the pane's ask, the tap keeps the guarded route");
      }
      const base = {
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        prompt,
      };
      // Two recipes behind one block: a single guarded keystroke for an option, and the plan
      // dialog's multi-step feedback sequence (digit → verify focus → type → Enter, which denies the
      // plan and hands the agent the text — see lib/prompt-action.ts).
      const result =
        action.kind === "option"
          ? await submitPromptOption({ ...base, option: action.option })
          : await submitPromptFeedback({ ...base, text: action.text });
      // An option the guard or the bridge refused, or that got no word, opens the exit (M102 spec 10). A
      // typed feedback text keeps today's ending: the card holds the person's draft, and the exit would
      // stand in for that card.
      if (action.kind === "option") raiseExit(dialogExitKey("prompt-select", prompt), exitOfGuard(result.status));
      if (result.status === "sent") {
        const sentStatus =
          action.kind === "option"
            ? t("chat.status.sent")
            : prompt.feedback?.purpose === "answer"
              ? t("chat.status.answerSent")
              : t("chat.status.feedbackSent");
        setStatus(sentStatus, "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        // Which step refused, for a person with the console open (`why` is a diagnosis, never UI
        // text). A harness drift shows up here as the one field that differed.
        if (result.why !== undefined) console.info("collie: tap refused", result.why);
        void noticeUntilRefreshed(t("chat.status.menuChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
      // Reported back so the block can keep a refused feedback draft on screen rather than discard
      // what someone just thumb-typed. Option taps ignore it.
      return result.status === "sent";
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, revalidator, showAfterSend, asksAnswered, paneAsk, settleAskTap, agent?.hold, noticeUntilRefreshed, raiseExit],
  );

  // Tap a wizard control (an option digit, step navigation, or the review step's submit/cancel).
  // Same shape as handlePromptAction — the guard re-derives the wizard from a FRESH read and only
  // a clean match sends the single keystroke (incremental round-trip; grammar/WIZARD_NOTES.md).
  // gate: Claude's adapter is the only one that emits `wizard` (buildBlocks routes through the pane's
  // adapter — see harness/registry.ts), so this handler cannot fire for any other agent. omp has an
  // adapter now and still never lifts this kind; it is Tier 1 and emits raw only.
  const handleWizardAction = useCallback(
    async (keys: string[], wizard: WizardModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return;
      }
      const result = await submitWizardKeys({
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        wizard,
        keys,
      });
      raiseExit(dialogExitKey("wizard", wizard), exitOfGuard(result.status));
      if (result.status === "sent") {
        setStatus(t("chat.status.sent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        void noticeUntilRefreshed(t("chat.status.wizardChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, showAfterSend, noticeUntilRefreshed, raiseExit],
  );

  // Send an answer typed on the phone into a wizard step's field (ADR 0113): the shared recipe
  // reaches, clears and fills the field, then one bound Enter answers the step and advances it.
  // Resolves whether it was sent, so the card keeps a refused draft on screen.
  const handleWizardAnswer = useCallback(
    async (answer: string, wizard: WizardModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return false;
      }
      const result = await submitWizardAnswer({
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        wizard,
        text: answer,
      });
      if (result.status === "sent") {
        setStatus(t("chat.status.answerSent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        // Which step refused, for a person with the console open (`why` is a diagnosis, never UI text).
        if (result.why !== undefined) console.info("collie: answer refused", result.why);
        void noticeUntilRefreshed(t("chat.status.wizardChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
      return result.status === "sent";
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, showAfterSend, noticeUntilRefreshed],
  );

  // Tap a preview-dialog control (an option, the note add/edit/remove, or the wizard step nav).
  // Same guard-first shape as the two handlers above, but the choreography behind an intent is
  // MULTI-step (digit→verify→Enter; n→verify→type→Escape — see lib/preview-action.ts and
  // grammar/NOTES_NOTES.md), so the handler dispatches on the intent kind.
  // gate: Claude's adapter is the only one that emits `preview-select` — no other registered adapter
  // lifts this kind, so this handler cannot fire for another agent.
  const handlePreviewAction = useCallback(
    async (action: PreviewBlockAction, preview: PreviewSelectModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return;
      }
      const base = {
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        preview,
      };
      const result =
        action.kind === "option"
          ? await submitPreviewOption({ ...base, option: action.option })
          : action.kind === "note"
            ? await submitPreviewNote({ ...base, text: action.text })
            : await submitPreviewKeys({ ...base, keys: action.keys });
      // A note is typed text the card holds; it keeps today's ending, as plan feedback does.
      if (action.kind !== "note") raiseExit(dialogExitKey("preview-select", preview), exitOfGuard(result.status));
      if (result.status === "sent") {
        setStatus(
          action.kind === "note"
            ? action.text
              ? t("chat.status.noteSaved")
              : t("chat.status.noteRemoved")
            : t("chat.status.sent"),
          "success",
        );
        await showAfterSend();
      } else if (result.status === "changed") {
        void noticeUntilRefreshed(t("chat.status.dialogChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
        revalidator.revalidate();
      }
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, revalidator, showAfterSend, noticeUntilRefreshed, raiseExit],
  );

  // Tap a multi-select control (toggle a checkbox, Submit, the "Chat about this" escape, or the
  // review screen's confirm/cancel). Same guard-first shape as the wizard handler — the guard
  // re-derives the dialog from a FRESH read; toggle sends one digit, Submit drives the closed-loop
  // Down→Up→verify→Enter macro (see lib/multi-select-action.ts). gate: Claude's adapter is the only
  // one that emits `multi-select`, so this handler cannot fire for another agent.
  const handleMultiSelectAction = useCallback(
    async (action: MultiSelectIntent, multi: MultiSelectModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return;
      }
      const result = await submitMultiSelectIntent({
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        multi,
        intent: action,
      });
      raiseExit(dialogExitKey("multi-select", multi), exitOfGuard(result.status));
      if (result.status === "sent") {
        setStatus(t("chat.status.sent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        void noticeUntilRefreshed(t("chat.status.selectionChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, showAfterSend, noticeUntilRefreshed, raiseExit],
  );

  // An answer typed into a multi-select question's own field (ADR 0113): the `type` intent, under the
  // same per-pane lock as every multi-select tap. It ticks the answer and leaves Submit/Next to the
  // person. Resolves whether it was sent, so the card keeps a refused draft in its editor.
  const handleMultiSelectAnswer = useCallback(
    async (answer: string, multi: MultiSelectModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return false;
      }
      const result = await submitMultiSelectIntent({
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        multi,
        intent: { kind: "type", text: answer },
      });
      if (result.status === "sent") {
        setStatus(t("chat.status.answerSent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        // Which step refused, for a person with the console open (`why` is a diagnosis, never UI text).
        if (result.why !== undefined) console.info("collie: answer refused", result.why);
        void noticeUntilRefreshed(t("chat.status.selectionChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
      return result.status === "sent";
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, showAfterSend, noticeUntilRefreshed],
  );

  // Tap a generic-menu control (a footer-named key like Enter/s/Esc, or an arrow). Same guard-first
  // shape as the handlers above; the arrow taps pass `nav`, which swaps the guard's signature check
  // for an identity-only one (moving the highlight is the tap's own effect — see lib/menu-action.ts).
  // gate: Claude's adapter is the only one that emits `menu` — omp's modals deliberately stay raw
  // (harness/omp/index.ts), so this handler cannot fire for another agent.
  const handleMenuAction = useCallback(
    async (action: MenuBlockAction, menu: MenuModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return;
      }
      // A footer action on a pane whose Surface carries an ask is one Answer to it (M56 spec 08). An
      // arrow only moves the highlight, which the next commit's hash check covers: it keeps its route.
      // A card the ask does not name keeps the guarded route, as for a prompt card above.
      if (!action.nav && asksAnswered && paneAsk !== null) {
        if (!screenCardMayAnswer(paneAsk, agent?.hold)) {
          setStatus(t("chat.hold.cardMismatch"), "warn");
          revalidator.revalidate();
          return;
        }
        const index = menu.actions.findIndex((a) => sameKeys(a.keys, action.keys));
        const tap = { card: "menu", index, label: menu.actions[index]?.label ?? "" } as const;
        if (askOptionFor(paneAsk, tap) !== null) {
          // A footer key commits the highlighted row, and the labels match on every row. The card is
          // drawn from the mirror and the ask from the Surface, so after an arrow the card can be
          // newer (or, under a frozen mirror, older) than the ask: the answer carries the card's own
          // hash and goes out only under an ask with it (lib/dialog-ask.ts).
          const seen = cardHashOf(blocks, menu);
          await settleAskTap(paneAsk.id, await answerAsk({ paneId, scope, ask: paneAsk, tap, seen }), dialogExitKey("menu", menu));
          return;
        }
        // A hook-held ask never falls back to keys (M56 spec 12), as for a prompt card above.
        if (paneAsk.channel === "hook") {
          setStatus(t("chat.hold.cardMismatch"), "warn");
          revalidator.revalidate();
          return;
        }
        console.info("collie: the card is not the pane's ask, the tap keeps the guarded route");
      }
      const result = await submitMenuKeys({
        paneId,
        scope,
        requestedLines,
        detectedRevision: shown.revision,
        agent: agent?.agent,
        menu,
        keys: action.keys,
        nav: action.nav,
      });
      raiseExit(dialogExitKey("menu", menu), exitOfGuard(result.status));
      if (result.status === "sent") {
        setStatus(t("chat.status.sent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        void noticeUntilRefreshed(t("chat.status.screenChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, revalidator, showAfterSend, asksAnswered, paneAsk, settleAskTap, agent?.hold, blocks, noticeUntilRefreshed, raiseExit],
  );

  // The unread-dialog card's one control (.adr/0053). Same guard as every other dialog tap — the
  // card has a row in the dialog contract, so `sendGuardedKeys` re-reads the pane and refuses if the
  // screen moved. No wrapper in lib/ because there is no judgement call to make: one key, it commits,
  // and the default `commits` comparison is the right one.
  const handleUnreadDialogAction = useCallback(
    async (key: string, cancel: UnreadDialogModel) => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return;
      }
      const result = await sendGuardedKeys(
        {
          paneId,
          scope,
          requestedLines,
          detectedRevision: shown.revision,
          agent: agent?.agent,
          kind: "unread-dialog",
          model: cancel,
        },
        [key],
      );
      if (result.status === "sent") {
        setStatus(t("chat.status.sent"), "success");
        await showAfterSend();
      } else if (result.status === "changed") {
        void noticeUntilRefreshed(t("chat.status.screenChanged"));
      } else {
        setStatus(result.error || t("chat.status.sendFailed"), "error");
      }
    },
    [refuseWrite, paneId, scope, requestedLines, shown.revision, agent?.agent, showAfterSend, noticeUntilRefreshed],
  );

  // Chat's "Send now" on the Waiting to send card: press the keys the BRIDGE declared for this
  // session's harness (`ChatWindow.sendQueuedNow`), through the one-shot key door every dialog tap
  // ends in. The write is unbound, exactly like a key from the Keys tray, which is why it must never
  // be reachable while a dialog is up: a queue is non-empty exactly while the agent works, which is
  // when a permission or question dialog appears, and the declared keys (Enter, Ctrl+Enter) would
  // ANSWER that dialog. So the card is not given the handler while one is on screen, and the handler
  // refuses on its own as the backstop behind it. Same write gates as every handler above;
  // `refuseWrite` and the saved-copy rule decide whether the card was given this handler at all, and
  // `isLive` is the liveness backstop `sendGuardedReply` and the Keys tray have (M46 spec 11).
  // Resolves false when no key went out, which is the card's cue to drop its pending face at once.
  const dialogPresentRef = useRef(dialogPresent);
  dialogPresentRef.current = dialogPresent;
  // The same fact for the structural writes: the tab and pane sheets (rename, close, focus) take it
  // as `savedCopy`, and the create hook above reads it through the ref. Nothing saved can act.
  const savedCopyWrites = actsDisabledByCache || !paneLive;
  // Deliver now (M99 spec 05) on a held message of a linked session: a write, behind the gates Reply rides, and on
  // this machine's own panes only, like Drop (a member's message is delivered on that machine).
  const deliverOffered = agent?.linked === true && isLead(scope) && !readOnly && !savedCopyWrites && hostBlock === undefined && !gone;
  structuralWritesOff.current = savedCopyWrites;

  // ── PINNED MESSAGES (M90) ─────────────────────────────────────────────────────────────────────────────────────────────
  // The pins of this pane's session, held here so the stream (a mark on each pinned block, the way in), the belt (the
  // Pins mark and its count) and the sheets read one list. READING needs the pane to be a session the machine can
  // answer for and the machine to be there: not a bare shell, not a pane that is gone, not a machine whose Collie
  // predates pins (read off the lead's census for a member, hooks/use-host-version.ts), not a saved copy or a refused
  // host. WRITING (the ⋯ and the hold on a block) needs everything a write needs on top.
  const hostVersion = useHostVersion(agent?.host ?? scope?.host);
  const pinsKept = agent !== undefined && agent.kind !== "shell" && !gone && hostKeepsPins(hostVersion);
  const pinsReadable = pinsKept && !savedCopyWrites && !connecting && hostBlock === undefined;
  const messagePins = useMessagePins({ paneId, scope, enabled: pinsReadable, wireCount: agent?.pins ?? 0 });
  const pinsWritable = pinsReadable && !readOnly;
  // The belt's mark and its sheet follow the wire like the Agents and Jobs marks (and like a column's belt,
  // components/strip-column.tsx), so a pane the phone cannot ask right now (connecting, a saved copy, a refused
  // host) still shows the mark the machine last counted; only the reading and the writing are gated above.
  const pinsOnBelt = agent !== undefined && agent.kind !== "shell" && !gone;
  // The block whose actions sheet is open, as the stream handed it over.
  const [blockActions, setBlockActions] = useState<ChatItem | null>(null);
  // Filled by the stream with "scroll to the block this pin came from" (Show in Chat on the Pins sheet).
  const revealPin = useRef<((pin: Pick<PinRow, "itemId" | "anchor">) => boolean) | null>(null);
  const showPin = (pin: PinRow): boolean => revealPin.current?.(pin) ?? false;
  const pinnedPinId = (item: ChatItem): string => messagePins.pinned.get(item.id) ?? "";
  const pinBlock = (item: ChatItem) => {
    const refusal = refuseWrite();
    if (refusal) {
      setStatus(refusal, "error");
      return;
    }
    void messagePins.pin(item);
  };
  const unpinById = (pinId: string) => {
    const refusal = refuseWrite();
    if (refusal) {
      setStatus(refusal, "error");
      return;
    }
    if (pinId !== "") void messagePins.unpin(pinId);
  };
  const unpinBlock = (item: ChatItem) => unpinById(pinnedPinId(item));
  const handleSendQueuedNow = useCallback(
    async (keys: readonly string[]): Promise<boolean> => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return false;
      }
      if (dialogPresentRef.current) {
        setStatus(t("chat.status.screenChanged"), "warn");
        return false;
      }
      if (!isLive(paneId, scope)) {
        setStatus(t("composer.send.reconnect"), "error");
        return false;
      }
      const result = await sendBoundKeys({ paneId, scope }, [...keys]);
      if (result.status === "sent") {
        setStatus(t("chat.status.sent"), "success");
        revalidator.revalidate();
        return true;
      }
      setStatus(result.status === "error" && result.error ? result.error : t("chat.status.sendFailed"), "error");
      return false;
    },
    [refuseWrite, paneId, scope, revalidator],
  );

  // Edit on the waiting card (ADR 0122, the 2026-11-22 addendum): ONE bridge request that takes the agent's whole
  // queue back with its own dequeue key, proved from its journal. Its texts go into the composer; every other end
  // is one status line or none. The same gates as Send now, and a dialog refuses it here too (the key would move in
  // the dialog). The request id is minted on the phone and kept while no answer came back, so a second tap replays
  // the first request and never presses the key twice; nothing here asks again by itself.
  // The words of a take-back land in this pane's composer while this view is open (lib/dequeue-pending.ts): an
  // answer that comes after a switch or a reload finds the composer that is open then, or the stored draft.
  useEffect(
    () =>
      registerTaker(scope, paneId, (taken) => {
        const composer = composerRef.current;
        if (composer !== null) composer.takeIn(taken);
        else mergeIntoStoredDraft(scope, paneId, taken);
      }),
    [scope, paneId],
  );
  // One take-back's end, acted on once: only the caller that claims the pending id moves words or says a line.
  const applyDequeue = useCallback(
    (requestId: string, settle: DequeueSettle): boolean => {
      // No answer at all: the id stays, and the next open, return to view or reconnect asks again.
      if (settle.kind === "lost") {
        setStatus(t("composer.held.unknown"), "warn");
        return false;
      }
      if (!claimPendingDequeue(scope, paneId, requestId)) return settle.kind === "receipt";
      if (settle.kind === "stated") {
        setStatus(describeThrownError(settle.error), "error");
        return false;
      }
      revalidator.revalidate();
      const move = dequeueMove(settle.receipt);
      if (move.kind === "take") {
        landTaken(scope, paneId, move.text);
        if (move.note !== undefined) setStatus(t(move.note), "warn");
        return true;
      }
      if (move.kind === "quiet") return true;
      setStatus(t(move.key), "warn");
      return false;
    },
    [paneId, scope, revalidator],
  );
  const askDequeue = useCallback(
    (requestId: string, tap: boolean) =>
      settleDequeue(requestId, tap, { post: (replay) => dequeuePane(paneId, requestId, scope, replay), statusOf: apiErrorStatus }),
    [paneId, scope],
  );
  // A take-back whose answer was lost (a dead network, a reload, a pane switch): asked for again by itself, with
  // the same id, when this view opens, when the page comes back into view and when the network comes back. A replay
  // never presses a key, so this asks for words that left the agent, never for a new take-back.
  useEffect(() => {
    const resume = () => {
      const requestId = loadPendingDequeue(scope, paneId);
      if (requestId === null) return;
      void askDequeue(requestId, false).then((settle) => applyDequeue(requestId, settle));
    };
    resume();
    const onVisible = () => {
      if (document.visibilityState === "visible") resume();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", resume);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", resume);
    };
  }, [paneId, scope, askDequeue, applyDequeue]);
  const handleEditQueued = useCallback(async (): Promise<boolean> => {
    const refusal = refuseWrite();
    if (refusal) {
      setStatus(refusal, "error");
      return false;
    }
    if (dialogPresentRef.current) {
      setStatus(t("chat.status.screenChanged"), "warn");
      return false;
    }
    if (!isLive(paneId, scope)) {
      setStatus(t("composer.send.reconnect"), "error");
      return false;
    }
    // The id is kept before the post, so a lost answer can be asked for again from anywhere (lib/dequeue-pending.ts).
    const requestId = loadPendingDequeue(scope, paneId) ?? mintRequestId();
    savePendingDequeue(scope, paneId, requestId);
    return applyDequeue(requestId, await askDequeue(requestId, true));
  }, [refuseWrite, paneId, scope, askDequeue, applyDequeue]);

  // A tap on a receipt card (ADR 0122). Send or Discard on a returned card is a NEW request that names
  // the card in `resendOf` with an empty text: the bridge acts on its own copy of the text, never the
  // phone's (it may be masked), after a fresh read of the box under the pane lock. An answer that never
  // came keeps its intent, so a second tap asks with the same request id and never sends twice. Discard
  // on an unconfirmed card goes through the held-cancel route, which drops the card and presses nothing.
  const returnedIntents = useRef(new Map<string, IntentId>());
  const handleReturned = useCallback(
    async (requestId: string, action: QueuedCardAction, cardText: string): Promise<QueuedCardResult> => {
      const refusal = refuseWrite();
      if (refusal) {
        setStatus(refusal, "error");
        return false;
      }
      if (dialogPresentRef.current) {
        setStatus(t("chat.status.screenChanged"), "warn");
        return false;
      }
      if (!isLive(paneId, scope)) {
        setStatus(t("composer.send.reconnect"), "error");
        return false;
      }
      // Send again on an unconfirmed card (M102 spec 04): the card is dropped first, through the same request as
      // Discard, and only when the bridge says it dropped THAT card is its text sent again, as a new send from the
      // composer (a new id, the whole protocol). A card that is no longer waiting, answered by a refusal or by
      // "no such send", sends nothing, so a stale card can never send twice. Any other failure sends nothing either.
      // The composer is asked first whether it can send now (a send still running, a dialog, a sign-in field, a
      // launch): when it cannot, its notice says why, and the card stays with nothing dropped (the M102 review, G).
      if (action === "sendAgain") {
        const composer = composerRef.current;
        if (composer === null) {
          setStatus(t("chat.status.sendFailed"), "error");
          return false;
        }
        if (!composer.lineCanStart()) return false;
        try {
          const answer = await cancelHeldSend(requestId, paneId, scope);
          revalidator.revalidate();
          if (answer.result !== "dismissed") return "gone";
        } catch (e) {
          if (isApiErrorStatus(e, 404)) {
            revalidator.revalidate();
            return "gone";
          }
          setStatus(describeThrownError(e), "error");
          return false;
        }
        // The card is gone now. While the Discard was on its way a send may have started, the code field may have
        // appeared, or the link may have dropped: asked again, a composer that refuses says why, and the card's words
        // go back as a calm send's text does: into an empty box, or onto the Put back notice when the box holds a draft,
        // never merged into it (the M102 review 2, G; review 3). Nothing sends them by itself.
        if (!composer.lineCanStart()) {
          composer.keepLine(cardText);
          return false;
        }
        return composer.sendLine(cardText);
      }
      if (action === "dismiss") {
        try {
          const answer = await cancelHeldSend(requestId, paneId, scope);
          if (answer.result === "refused") {
            setStatus(t("chat.status.sendFailed"), "error");
            return false;
          }
          revalidator.revalidate();
          return true;
        } catch (e) {
          setStatus(describeThrownError(e), "error");
          return false;
        }
      }
      // Edit on a returned card (the 2026-11-22 addendum of ADR 0122) is that card's Discard, and only once the
      // bridge emptied the box does the card's text go into the composer.
      const mode = action === "edit" ? "discard" : action;
      const key = `${requestId}\u0000${action}`;
      const result = await sendText({ paneId, scope, text: "", mode, resendOf: requestId, held: returnedIntents.current.get(key) ?? null });
      if (result.status === "noAnswer") {
        returnedIntents.current.set(key, result.intent);
        setStatus(result.error, "error");
        return false;
      }
      returnedIntents.current.delete(key);
      if (result.status === "refused") {
        setStatus(result.error, "error");
        return false;
      }
      if (result.reading.clear || result.reading.note === "discarded") {
        revalidator.revalidate();
        if (action === "edit") {
          landTaken(scope, paneId, cardText);
          return true;
        }
        setStatus(t(action === "submit" ? "chat.status.sent" : "composer.protocol.discarded"), "success");
        return true;
      }
      // Discard on a box that changed since: the bridge pressed nothing and dropped only the card.
      if (result.reply.detail === RETURNED_CARD_DROPPED) {
        setStatus(t("chat.status.returnedDropped"), "warn");
        revalidator.revalidate();
        return true;
      }
      setStatus(readingRefusal(result.reading).sentence, "error");
      return false;
    },
    [refuseWrite, paneId, scope, revalidator],
  );

  // NOTE: the composer is deliberately NOT auto-focused on open/switch — that would pop the Android
  // keyboard and cover the output. You read the pane first, then tap the input to type. (Explicit
  // actions inside the composer still focus it; the mirror tap focuses it via composerRef.)

  // Switch to another thread by its bare id — the in-pane tab bar and the pane strip (goToTab,
  // closeCurrentTab below), where every candidate already shares THIS pane's host and session, so
  // the id alone is unambiguous. (DetailRoute keys AgentChat by pane, so this remounts fresh —
  // composer resets — same as opening from home.)
  function switchTo(id: string) {
    closeDrawer();
    if (id !== paneId) onSelect(id);
  }

  // Switch to a pane from the CREW-AWARE switcher (ThreadSidebar's swipe-up sheet), whose list spans
  // every machine — `w1:p1` can name a different terminal on another host, so the target's own host
  // has to travel with it. `switchTo`'s bare id forwards to `onSelect`, which DetailRoute resolves
  // WITHIN THE CURRENT scope's host; handed a peer's row that would silently reopen this host's own
  // identically-numbered pane instead. This resolves the pane's OWN scope via `paneScope` first, the
  // same call home.tsx's dashboard `open` makes to open a crew-wide row correctly.
  function openTrickSessionFromDrawer(pane: AgentView) {
    closeDrawer();
    openTrickSession(pane);
  }

  function switchToPane(pane: AgentView) {
    closeDrawer();
    if (paneRowKey(pane) === hereKey) return;
    // Sideways: a replace that keeps the pane's way up (ADR 0067).
    nav.side(panePath(pane.paneId, paneScope(scope ?? {}, pane, servers)));
  }

  // Jump to another tab in this space by opening one of its panes (the in-pane tab bar).
  function goToTab(tabId: string) {
    if (!agent || tabId === agent.tabId) return;
    // The pane the tab was last open on, else its first (lib/tab-pane-memory.ts).
    const target = pickTabPane(
      [...agents, ...shellPanes].filter((p) => p.tabId === tabId),
      { host: agent.host, session: agent.session, tabId },
    );
    if (target) switchTo(target.paneId);
  }

  // Closing the tab you are IN must not read as "leave the pane view" — it should read as closing a
  // browser tab: you stay put and land on another tab of the same space. "Neighbouring" means what
  // the strip on screen shows: TabStrip's own order, `tabs` filtered to this workspaceId (see
  // tab-strip.tsx's `wsTabs`) — not `tabs` unfiltered, which would jump you across spaces.
  //
  // Preference order is next-in-strip first, previous only when the closed tab was last (so closing
  // the middle of three lands right, closing the last lands left, matching how a browser tab bar
  // behaves). Beyond that immediate neighbour, keep walking the same directions — forward through the
  // rest, then backward through what's left before it — because a neighbouring tab can be a bare
  // empty tab with no pane to land on (goToTab silently no-ops for one), and the empty tab must not
  // strand the close. onBack() (Home) is the last resort, only when no tab in the space resolves to
  // an open pane at all.
  // The strips as the last snapshot that still held this pane showed them: the close may reach us after
  // the snapshot dropped the pane or its tab, and the neighbour is the one the person saw.
  const closeOrderFor = useCloseOrder(agent, { tabs, agents, shellPanes });

  function closeCurrentTab(tabId: string) {
    // ── IT SAYS SO, AND THE ORBIT TURNS WITH IT ─────────────────────────────────
    // `closeTab` is classified `"echo"` in lib/ack-manifest.ts — the tab leaving the strip IS the
    // outcome, so the ✓ on the tapped control carries only the acceptance. That reasoning is right
    // for closing ANOTHER tab and wrong for this path, and the manifest's own neighbouring entry is
    // the proof: `createTab` takes `"status"` because "the app navigates to the new pane, so the
    // operator's eye has already left the control that was tapped". This function navigates too.
    // The echo is on a button inside a strip that is about to unmount, on a screen the operator is
    // about to leave — so the acknowledgement is drawn where nobody can be looking, which is the
    // same as not drawing one. The operator reported it as the orbit not turning; the orbit not
    // turning is the visible half of that.
    //
    // `setStatus` is the app's ONE definition of "worth telling the operator about" (lib/status.ts),
    // and every publish turns the mark's orbit one round. Published BEFORE the navigation, on both
    // exits, because it is the same fact either way — the tab you were in is gone and you are
    // somewhere else now. The status layer is module-scoped and outlives the route change, which is
    // the same thing routes/detail.tsx relies on when a pane closes under you.
    setStatus(t("space.tab.closed"), "info");
    if (!agent) return onBack();
    const target = landingAfterTabClose(agent, tabId, { tabs, agents, shellPanes }, closeOrderFor(agent));
    if (target) return switchTo(target.paneId);
    onBack();
  }

  // Closing the pane you are IN lands on a neighbouring pane of the SAME tab, in the pane strip's own
  // order (lib/close-neighbour.ts: the next pane, the previous when it was last, then on in both
  // directions), and when the tab has no other pane, which closes the tab with it, on the tab rule
  // above. Home (onBack) only when the space has nothing left to land on. `switchTo` is a sideways
  // replace (routes/detail.tsx `onSelect`), so the closed pane never stays in history as a back target.
  // No status line: no pane-closed string exists, and the new pane on screen is the outcome.
  function closeCurrentPane() {
    if (!agent) return onBack();
    const target = landingAfterPaneClose(agent, { tabs, agents, shellPanes }, closeOrderFor(agent));
    if (target) return switchTo(target.paneId);
    onBack();
  }

  // Open a space from the nav hub — go to its detail route (its tabs + panes, incl. shells). A step
  // back up out of the pane to that named parent: a step back when the space opened this pane, else
  // a replace, so the pane never stays under its own space (ADR 0067).
  function openSpace(workspaceId: string) {
    closeDrawer();
    nav.upTo(spacePath(workspaceId, scope));
  }

  // Tapping the terminal mirror focuses the composer so you can start typing right away. Three bails:
  //  - the operator turned "Tap to type" off (View). It is on by default and always has been — the
  //    mirror as one big "start typing" target is the fastest path from reading to replying on a
  //    phone. But the same handler makes the mirror unable to behave like a document, which is what
  //    someone expects who is trying to interact with a LINE rather than reply to it, and they read
  //    it as the tap being absorbed. Off, the mirror keeps its buttons and its links; it just stops
  //    volunteering the keyboard. (What it still cannot offer is a tappable agent-printed hyperlink:
  //    herdr's `pane.read` strips OSC 8, so the link target never reaches Collie at all.)
  //  - the tap landed on an interactive control INSIDE the mirror — a native prompt/wizard/preview
  //    button, the Load-older button, or the note editor's own textarea. Their click bubbles up to
  //    this handler, and focusing the composer here would pop the soft keyboard on every option tap
  //    (and steal focus from the note editor). Only a tap on the raw terminal text should focus.
  //  - the user is selecting text (a long-press selection), so copy works instead of the tap
  //    collapsing the selection and popping the keyboard.
  function focusFromMirror(e: ReactMouseEvent<HTMLDivElement>) {
    if (!prefs.tapToFocus) return;
    // Clicking or releasing on a native scrollbar (wide table, code block, terminal mirror) drives
    // scrolling and must never steal focus to the composer (#935).
    if (isScrollbarPress(e)) return;
    // SAFETY: a React mouse event's `target` is the DOM node the tap landed on — an Element by
    // construction for a click inside this div. React types it as the generic `EventTarget`, which
    // has no `closest`; the optional call below still covers a target that somehow isn't one.
    const target = e.target as Element | null;
    // The `a` is what keeps a tap on an autolinked URL (components/ansi-output) from popping the
    // keyboard on top of the page it just opened. Don't trim it out of this selector.
    if (target?.closest?.("button, a, input, textarea, select, [role='textbox'], [role='button']")) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    composerRef.current?.focusInput();
  }

  // ── The keyboard (M108): each shortcut calls the act a control of this pane already makes ─────────
  // Offered only where that control is drawn. Zen's way in is the pane menu's row (and a floating way
  // out), the switcher is the pull handle (the strip's sidebar stands in for it), find is withheld in
  // Chat, and the Chat/Terminal choice is withdrawn on a pane with no screen.
  useShortcutHandler("zen_mode", zen ? () => setZen(false) : zenAvailable && display ? enterZen : undefined);
  useShortcutHandler("switch_pane", !switcherReachable ? undefined : () => setDrawer("switcher"));
  useShortcutHandler("find", display && !chatShown && !agentView.showing ? openFind : undefined);
  useShortcutHandler("toggle_chat_terminal", gridless ? undefined : () => paneViewChange(chatShown ? "terminal" : "chat"));
  useShortcutHandler("focus_composer", () => composerRef.current?.focusInput());

  // ── The Actions palette's commands (ADR 0165): each runs what the pane menu's row, or the belt's
  // control, already runs, and is offered on exactly the terms that row is drawn on.
  const paneWrites = agent !== undefined && !readOnly && !savedCopyWrites && hostBlock === undefined;
  useShortcutHandler("copy_output", display && canCopyOutput ? () => void copyOutput() : undefined);
  useShortcutHandler("conversation_history", !gridless && historyAvailable ? () => nav.down(historyPath(paneId, scope)) : undefined);
  useShortcutHandler(
    "walky_messages",
    messagesSheet
      ? () => {
          setWalkyFocus(null);
          setDrawer("messages");
        }
      : undefined,
  );
  useShortcutHandler("pane_settings", gridless && !programReceipts ? undefined : () => setDrawer("paneSettings"));
  // The Pane menu is the ⋮ button's menu, so it is offered where that button is drawn (a pane that is there, and not in zen, which takes the header off).
  useShortcutHandler(
    "pane_menu",
    agent !== undefined && !zen
      ? () => {
          paneMenuFrom.current = paneMenuButton.current;
          setPaneMenuByKey(true);
          setDrawer("paneMenu");
        }
      : undefined,
  );
  useShortcutHandler("pin_pane", agent !== undefined && !gridless ? () => togglePanePin({ pane: agent, pinned: pinMatcher(pins)(agent), herd }) : undefined);
  useShortcutHandler(
    "rename_pane",
    paneWrites && canRenamePane.capable
      ? () => {
          setRenameOnOpen(true);
          setDrawer("paneMenu");
        }
      : undefined,
  );
  useShortcutHandler(
    "close_pane",
    paneWrites && canClosePane.capable
      ? () => {
          setArmCloseOnOpen(true);
          setDrawer("paneMenu");
        }
      : undefined,
  );
  useShortcutHandler("open_files", agent?.cwd ? () => nav.down(filesEntryPath) : undefined);
  // Open this space (open_space): the door the name and chevron make, where the space has a page. On a large screen it has none
  // (ADR 0173), and the layout answers instead: the Dashboard, landed on the space (wide-layout.tsx).
  useShortcutHandler("open_space", agent !== undefined && !gridless && widthClass !== "expanded" ? () => openSpace(agent.workspaceId) : undefined);
  // New shell is the tab bar "+"'s plain create, a shell in a new tab of this space ("Just a shell").
  useShortcutHandler(
    "new_shell",
    agent !== undefined && !gridless && canCreateTab.capable && !creatingTab.has(tabCreateKey(agent.workspaceId, scope))
      ? () => void spaceActions.newTab(agent.workspaceId)
      : undefined,
  );
  // New agent is the Switch pane sheet's New button: the New page, as the dashboard's.
  useShortcutHandler("new_agent", newEntry.offered && rootData?.stale !== true ? newEntry.open : undefined);

  // A trick this session proposed (package I): Collie's own card, last in whichever body is on screen (Chat, the
  // mirror, or an agent view standing in for both), in that body's own scroll like a message (session-trick-card.tsx), never a band of its own. Opening its code brings
  // the fold's row to the top and stops the list following the tail, so the code grows below the row (the check is
  // only that its end was on screen, session-trick-card.tsx).
  const trickCards =
    agent === undefined ? null : <SessionTrickCards self={walkySelf} onReadCode={(row) => void listRef.current?.scrollToChild(row, true)} />;

  return (
    // The pane route draws its strips WITHOUT their names. The breadcrumb two rows up already says
    // which space and tab you are in, so TABS and PANES restate it — and here, unlike anywhere else,
    // two strips stack. Measured at 390x844: 231px of chrome above the mirror, 27% of the viewport,
    // 126px of it these two rows. Unpainting both labels takes them to 47px each, the tap floor,
    // and the chrome to 199px.
    //
    // It wraps the WHOLE route, not the two strips, on purpose: a strip added to this screen later
    // cannot land outside it and end up 16px taller than its neighbours. That is the fault the old
    // per-strip `hideLabel` prop could not prevent, which is why this is a context and not a prop.
    <CompactStripLabels>
      {/* `max-w-[100dvw]` is the phone bound and it stays: a mirror line wider than the screen used
          to blow the viewport out sideways and let the whole page pan (85f777b, "viewport blowout").
          Each cap above it is by definition no more than 100dvw at the breakpoint that turns it on,
          so the bounds never contradict each other; `mx-auto` then centres what is left.
          `overflow-x-hidden`, `min-w-0` and `w-full` are all still doing the phone's job underneath.

          The column GROWS in four steps rather than stopping at 768px, and this route is the reason
          the dashboard's does not (#166). What sits under it is a terminal mirror with a column
          count of its own. Every pixel the cap withholds is a mirror line the browser has to wrap,
          clip or pan, which is the work blocks.ts and ansi-output.tsx keep doing on the phone and
          should not have to do on a desktop: an 80-column mirror wants ~640px of text, a 120-column
          one ~960px, and neither fits in 768. A list row on the dashboard has no such number, so
          widening THAT column buys nothing and costs line length. 1400px at 2xl is the last step,
          because past it a mirror runs out of columns and the row grows margins instead.
          The phone is untouched, in portrait and in landscape: 390px and 844px both still land on
          the 768px step, the width the pane was given on 2026-09-04. A portrait iPad at 1024px now
          reaches its own cap exactly, so it runs edge to edge, which is a wider mirror and still one
          right edge. app-header.tsx's `wide` claim carries the identical ladder, or the header and
          the mirror stop sharing that edge. */}
      {/* In a large screen's column the column is the bound (ADR 0120), so the ladder stands down there. */}
      <div ref={chatRootRef} className={cn("flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-x-hidden", !inStrip && "mx-auto max-w-[100dvw] md:max-w-screen-md lg:max-w-screen-lg xl:max-w-screen-xl 2xl:max-w-[1400px]")}>
        {/* Header — this route's contribution to the ONE header shell, which is mounted above the
            outlet in RootLayout and is the same element on every screen (so the Collie mark is not
            only identical, it is literally the same drawing, still turning). The pane's own bits are
            portalled into it: the `space › tab` breadcrumb as the center, the ⋮ as the right-cluster
            lead, and the find bar as the full-row takeover while searching.

            `width="wide"`: the pane is edge to edge below 768px, and from 768px up it is a centred
            column — which a phone in landscape reaches too, at 844px, giving it 38px each side, the
            same look the dashboard already has on a portrait iPad. It stops growing because the
            mirror can never be wider than the mux pane it mirrors.
            Measured on a 1366px landscape iPad: an 80-column pane renders a ~620px block of text
            starting at x≈20 and ending near 640px, while the header, both strips, the bottom toolbar
            and the composer each ran the whole 1366px. One route with two right edges, which is what
            DESIGN.md §4 forbids — every top-level block "begins and ends on the same x". 768px and
            not the 640px every other route uses: a 640px column minus its 16px gutters clips an
            80-column mirror, so the pane pair get their own claim. */}
        <RouteHeader
          onHome={onBackArrow ?? onBack}
          width="wide"
          // The mark says an agent is starting, and the title says so too (`condition` below).
          starting={startup.starting}
          // Zen takes the whole row off the screen — the one shell owns the <header> element, so
          // only the shell can stop drawing it, and this is how a route asks. See HeaderClaim.hidden
          // for what survives (the element, its safe-area inset, its reserved rule) and why.
          hidden={zen}
          edge={zen || signalProgress === null ? undefined : <PaneSignalBar progress={signalProgress} />}
          override={
            findOpen ? (
              <FindBar
                query={findQuery}
                onQueryChange={setFindQuery}
                count={matchCount}
                current={currentMatch}
                onPrev={() => gotoMatch(-1)}
                onNext={() => gotoMatch(1)}
                onClose={closeFind}
              />
            ) : undefined
          }
          // Right cluster: ONE control. Find and History used to sit here as two 32px icons; they
          // are now the first two rows of the pane's own actions sheet, which a ⋮ opens. The
          // operator's ask was to unclutter the row, and the sheet already existed — the pane pill
          // has opened it (rename / show in terminal / close) since it was written, so this is a
          // second door onto the same menu rather than a new one. It is also the only door when the
          // tab holds a single pane: PaneStrip renders nothing below two, so on most panes rename
          // and close had no reachable entry point at all.
          //
          // A ⋮ and not a labelled button: at this width a word costs more than the two icons it
          // replaced, and ⋮ is the one glyph a phone user reads as "the rest of this thing's
          // actions" without being taught. Its accessible name says what it opens, because the glyph
          // itself names nothing.
          //
          // WHAT THIS COSTS, stated rather than buried: two visible actions become zero. Find in
          // particular is a repeat action — you search, read, search again — and every one of those
          // now costs a tap, a sheet animation and a second tap. That is the trade the ask makes;
          // the sheet's read rows lead the list so the second tap is the shortest one available.
          //
          // The status pill is deliberately not in here either: it was the widest fixed item in the
          // row (the Spanish "desconocido" chip measures 111px and left the pane name 24px at 390px), and it was
          // sitting in the row's action neighbourhood while being the one thing here that is not an
          // action. It moved into the identity block, where the state belongs to the pane it
          // describes — the dot badged onto the agent's own tile. The WORD that rides with it has
          // since moved on again, down to the composer's status strip beside the host, and the dot
          // stayed: DESIGN.md's reason for having both is unchanged, only where the word stands.
          // The budget rule this holds to: one Leave (the Collie mark) + one flexible Identity, which
          // carries the state + at most two Actions. The Identity is the only flexible element; when
          // the row would squeeze it below a recognisable handle, the newest FIXED element leaves —
          // never the Identity. The cluster now spends one Action slot, not two.
          //
          // Find stays anchored to THIS screen — the bar it opens takes over this very header row
          // (see `override` above), so the trigger and its surface are still in the same place even
          // with a sheet between them. Offered only when there's buffered output to search; opening
          // it freezes the tail. History opens the agent's own transcript, the only real conversation
          // history a Claude pane has: its terminal runs on the alternate screen, so the mirror below
          // can never show more than the visible viewport. Offered only when the pane reported an
          // agent session id, so the row never leads to an empty screen. Both gates are now `undefined`
          // callbacks rather than unrendered buttons; the sheet hides a row it was given no callback for.
          // THE CORNER IS THE ⋮ AND NOTHING ELSE. It held a stack too — the bordered host tag over
          // the bare cache reading — and Altan, reading his own phone: "the top section with host and
          // cache stuff is not where it needs to be yet". The fault was weight, not position: a
          // bordered pill stacked over a bare tinted word, with a third loose glyph beside them, is
          // three objects in one corner however well they line up. So the pair left the corner
          // altogether and joined the PATH LINE below the pane's name (see `pane-meta.tsx`'s
          // `inline` layout, and the line itself further down this file). What is left here is a
          // menu, which was never part of a pane's address anyway.
          //
          // THE TAP BOX IS DRAWN, because the column has room for it: `w-11` (44px) wide
          // and `self-stretch` tall against a 44px button, a real target rather than a `size-5` glyph
          // reaching out with a `::before`. A real box can show it was pressed, which is why
          // `active:bg-muted/60` is back. The column is 44px in every state — when there is no pane
          // to act on it stands empty rather than collapsing, so nothing in this corner ever moves
          // (DESIGN.md §2).
          //
          // IT STILL COSTS THE ROW NOTHING. Altan, on the header before all this: the cache button
          // and the host name "are super ugly and increasing header row height". They were, at 69px
          // against a 44px identity block, which pushed the row off its `min-h-15` floor (60px,
          // app-header.tsx) to 77px. The only thing here now is the 44px menu, under the floor, so
          // the floor is what sets the height and nothing in this corner can raise it.
          //
          // RIGHT EDGES. `pr-3` is the line the corner lands on: the menu column's own edge. The
          // meta on the path line ends where this column begins, because it lives in the row's centre
          // region and this is the right cluster; the two never share an edge and never had to.
          rightLead={
            <div className="flex items-stretch gap-2 pr-3">
              {agent ? (
                <button
                  ref={paneMenuButton}
                  type="button"
                  onClick={(e) => {
                    paneMenuFrom.current = e.currentTarget;
                    setDrawer("paneMenu");
                  }}
                  {...shortcutTarget("pane_menu")}
                  aria-label={t("chat.paneMenu.aria")}
                  aria-haspopup="dialog"
                  // The menu opens beside this button on a wide window and over the page on a phone; the
                  // button wears the shared open look while either is open (ui/button.tsx `TRIGGER_OPEN`).
                  aria-expanded={drawer === "paneMenu"}
                  className={cn(
                    "grid w-11 min-h-11 shrink-0 place-items-center self-stretch rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground active:bg-muted/60 active:text-foreground",
                    FOCUS_RING,
                    TRIGGER_OPEN,
                  )}
                >
                  <Icon name="pane-menu" className="size-5" />
                </button>
              ) : (
                // The pane is gone. The column stays, empty, so the title beside it does not slide.
                <div className="w-11 shrink-0" />
              )}
            </div>
          }
        >
          {/* Title block: the agent's brand logo and the space › tab share line 1 (the agent name
              would just repeat the icon, so it's dropped), and the working directory has line 2 to
              itself. Tapping it leaves the pane for the space overview (all its tabs + panes).

              Wrapped in HeaderStatus: while a status is live (lib/status.ts) it takes this whole
              slot over, in the same box, rather than floating a toast over the tab strip's own "+"
              — see that component's header for the reasoning and what replaced. */}
          <HeaderStatus condition={startup.starting ? { text: t("newPage.starting"), tone: "note" } : undefined}>
          {agent ? (
            // THE TAP SURFACE IS A SIBLING OF THE LINES, NOT THEIR PARENT, and that is what lets the
            // meta ride on line 2. The block used to BE the button, so anything with a tap of its own
            // — the cache reading — could not stand inside it: a button inside a button is invalid
            // markup and a control no reader can reach. The button is now a box laid over the whole
            // block (`absolute inset-0`), the lines paint above it and pass their taps straight
            // through (`pointer-events-none`), and the one thing that wants its own tap takes it back
            // (`pointer-events-auto`, on the meta). Nothing is lost for a screen reader: an
            // aria-label on a button replaces everything inside it, so this block's text never
            // reached one anyway — and now the lines are read as the text they are, beside a button
            // that still says where it goes.
            //
            // A REAL 44px HIT BOX, stated here rather than on the button: this is the only way off
            // the pane to the space overview and it measured 39px — under the floor, in the row that
            // states the floor for everything else. `min-h-11` is 44px and the button, covering this
            // box, is exactly as tall. With the caption line gone the lines are 36px (name 20 + gap 4
            // + meta line 12), so the floor catches every case rather than only the short one. No
            // vertical padding on top of it, for the reason it never had any: lines plus padding must
            // stay inside the row's 52px content box or the header grows on the pane route alone —
            // the route-local growth `min-h-15` exists to prevent.
            <div
              data-slot="pane-identity-block"
              // The pane pair's destination (lib/glide.ts): a dashboard or space row's dot, tile and
              // name fly into the three marked below, and back down on the back arrow. Only this
              // block is marked, so the tab strip's cell, which can read the same word as the name,
              // never takes a part.
              data-glide-destination="pane"
              className="relative -mx-1 flex min-h-11 min-w-0 flex-1 items-center rounded-lg px-1 text-left"
            >
              {/* THE TAP SURFACE IS TWO BUTTONS, one per line (1.17.0): the name line opens Pane
                  settings, the place line opens the space. They are siblings that together fill a
                  layer laid over the block, split at the line boundary, and each spans the block's
                  full width. The layer reaches 8px past the block top and bottom (`-inset-y-2`),
                  which is where the row's own 4px padding and the 4px of air the 44px block leaves
                  around its 36px of lines already are, so the two targets are 30px tall each, half
                  the 60px row, and nothing outside the row is covered. The lines paint above the
                  layer and pass their taps through, as before; the cache reading takes its own back.
                  `data-slot="pane-identity"` stays on the place button, which keeps the overview
                  label and the status suffix a screen reader needs. */}
              {/* A pane with no screen has neither target (durable-simple, 2026-10-13): its settings row is a
                  prompt-cache warning a program has no cache for, and its workspace is the program's own
                  bookkeeping, which the conversation list behind the back arrow already lays out. The lines
                  stay; the state is still named by the dot's own label. */}
              {!gridless && (
              // In a large screen's column the docked row is 54px (app-header.tsx), so the layer reaches 4px past the
              // block, not 8, and stays inside the header.
              <div data-slot="pane-identity-taps" className={cn("absolute inset-x-0 flex flex-col rounded-lg", inStrip ? "-inset-y-1" : "-inset-y-2")}>
                <button
                  type="button"
                  onClick={() => setDrawer("paneSettings")}
                  aria-label={t("chat.header.openPaneSettingsAria", { name })}
                  data-slot="pane-identity-name"
                  className={cn("min-h-0 flex-1 rounded-t-lg transition-colors active:bg-muted/60", doorInRow && "rounded-b-lg", FOCUS_RING_INSET, HOVER_FILL)}
                />
                {/* On the phone with the tab row shown the door to the space is that row's first cell, not this line. */}
                {!doorInRow && (
                <button
                  type="button"
                  onClick={() => openSpace(agent.workspaceId)}
                  // The state has to be spelled into the label itself, or moving the status word into
                  // this block would have taken the pane's status out of the accessibility tree
                  // entirely. The suffix is a locale string, not a "," glued on in code, because where
                  // the punctuation goes is a translator's decision (host-chip.tsx does the same with
                  // its unreachable suffix).
                  aria-label={t("chat.header.openOverviewAria", {
                    workspace: agent.workspaceLabel,
                    status: t("chat.header.statusAria", {
                      label: isShell ? t("status.shellBadge") : statusLabel(shownStatus(agent)),
                    }),
                  })}
                  // The block's geometry is a rule that spans two files — this one states the line
                  // boxes, app-header.tsx states the row floor and the padding that has to hold them —
                  // so it is asserted mechanically in agent-chat.test.tsx. These slots are what that
                  // test reads; renaming one without updating it fails there rather than on a phone.
                  data-slot="pane-identity"
                  className={cn("min-h-0 flex-1 rounded-b-lg transition-colors active:bg-muted/60", FOCUS_RING_INSET, HOVER_FILL)}
                />
                )}
              </div>
              )}
              {/* TWO lines with 4px between them — see the row's own note in app-header.tsx for why
                  the air moved from outside the block to inside it. Each line states its own height
                  (20 / 12) so the block is a sum of boxes: as bare inline spans they inherit the
                  body's 1.45 strut and the block silently becomes taller than the row was measured
                  for.

                  THE CAPTION LINE IS GONE, and the word it held is not. Line 1 carried the status
                  word alone once the host left for the composer, so the top of the pane spent a
                  whole line of a 60px row on one word — the operator asked for that top back. The
                  word DID NOT get deleted with the line: simulated on the app's own `--status-*`
                  tokens, a deuteranope reads blocked / working / done as ONE colour in light theme
                  and "needs you" against "done" collapses in BOTH, so a dot alone cannot carry this
                  range and deleting the word would have re-opened that failure (status-badge.tsx
                  states the measurement). It moved DOWN, onto the composer's status strip beside the
                  host, where "which machine, and what is it doing" reads as one sentence at the
                  surface you are typing into. The dot badged onto the agent's tile above STAYS — it
                  is the anchor that welds the state to its subject, and its ring is what separates
                  it from the Claude tile's own orange.

                  Since issue 420 that dot is also a SHAPE (a triangle for "needs you", a half-filled
                  circle for working, a disc, a ring), so the range no longer rests on hue alone; the
                  word stays down on the strip, and the badge keeps its name.

                  The row does not shrink for the missing line: `min-h-15` is a FLOOR (app-header.tsx),
                  36px of lines centred in it still measures 60px, and that floor is shared by every
                  route and must not be lowered to fit this one. */}
              <div
                data-slot="pane-lines"
                // Above the tap surface, and transparent to it: `relative` puts these lines over the
                // absolutely-positioned button with no z-index to tune, and `pointer-events-none`
                // hands every tap on them back to it. Exactly one descendant takes its taps back.
                className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1"
              >
                {/* Line 1: the agent's own mark, then the name. The mark used to stand OUTSIDE this
                    column, centred against both lines, which spent the block's entire left edge on it
                    and pushed the path in under the name with nothing above it. On line 1 it reads as
                    what it is — a mark ON the name, the way a favicon sits on a title — and line 2
                    reclaims the full width of the block for the path.

                    16px, not the 24px it was. Beside 16px semibold text, inside a 20px line box, and
                    in a row that also holds the 32px Collie mark: the pane's subject may be the thing
                    the eye lands on and may not be the heaviest mark in the header.

                    The subject carries the state BADGED onto its corner — `agent-card.tsx`'s pattern,
                    not a new one. In dark theme the Claude tile's orange (oklch 0.672 0.131 39) and
                    --status-blocked (0.700 0.200 24) are 0.028 apart in lightness and 15° in hue: as
                    two loose marks on one line they are one colour, and "blocked" — the state that
                    most needs to be seen — would disappear into the subject glyph. The ring separates
                    them physically instead of by tuning colours. The badge is the status mark's own 12px
                    box (a shape does not read at 8px, issue 420), badged on the tile's corner and
                    absolute, so it is paint and moves nothing in the header.

                    The line states its own 20px height either way (`items-center` over a 16px mark in
                    a 20px line box), so the block is still 20 + 4 + 12 and the header row's floor is
                    untouched — DESIGN.md §2. A user-set pane label leads when present (the identifier
                    they chose), then Claude's own /rename session name, otherwise the default
                    space › tab. */}
                <div className="flex min-w-0 items-center gap-2 leading-5">
                  <div className="relative shrink-0">
                    {isShell ? (
                      <div data-glide="tile" className="flex size-4 items-center justify-center rounded-sm border bg-muted">
                        <Icon name="shell-pane" className="size-2.5 text-muted-foreground" />
                        {/* A shell pane has no agent status, so there is no dot to name — and the
                            composer's status band, which used to say "shell" in words a thumb's
                            width below, is gone. Unpainted the word costs nothing and a reader
                            still learns what kind of pane this is; the tile alone said it only to
                            the eye. */}
                        <span className="sr-only">{t("status.shellBadge")}</span>
                      </div>
                    ) : (
                      <AgentTile pane={agent} className="size-4" surface="ring-background" glide="tile" />
                    )}
                    {/* A shell pane has no agent status, so it gets no badge — the tile alone says
                        what it is, and the composer strip's "shell" says it in words. The dot IS
                        named here, unlike every other StatusDot in the app: it is the only one that
                        stands alone rather than leading a word, so unnamed it would be an empty span
                        that names nothing and matches no text query. In focus mode the button's own
                        aria-label is what a screen reader reads (a label replaces the content beneath
                        it) and that label already carries the status; this name is what answers a
                        browse-mode read of the glyph itself, and the fallback if that label ever
                        loses its suffix. */}
                    {!isShell && (
                      <StatusDot
                        status={shownStatus(agent)}
                        label={statusLabel(shownStatus(agent))}
                        stale={connecting}
                        surface="bg-background"
                        backed
                        glide="dot"
                        className="absolute -bottom-1 -right-1 size-3 rounded-full ring-2 ring-background"
                      />
                    )}
                  </div>
                  <span data-slot="pane-name" data-glide="name" className="block truncate font-semibold leading-5">
                    <CrossfadeText text={name} identity={paneRowKey(agent)} />
                  </span>
                  {experimental && <ExperimentalBadge className="shrink-0" />}
                </div>
                {/* LINE 2 NAMES THE WORKSPACE, END TO END: the workspace on the left, which machine
                    it sits on and how long its prompt cache stays warm on the right. The two used to
                    be a stack in the corner above; they read as one sentence here and the corner is
                    the menu's alone (see the rightLead note above).

                    The WORKSPACE, not the place. This line used to carry `space › tab`, the same
                    crumb the dashboard row and the switcher row carry — but the tab strip sits right
                    under this header and already names the open tab, so the crumb repeated a fact
                    the screen was already showing one row down, and on a narrow phone it was the
                    reason the trailing meta crowded the line into truncating. The workspace alone
                    still answers "where does this pane sit" at the level this header owns; the cwd is
                    gone from this line for the same old reason, it answered a question nobody asked
                    here. A pane that sits somewhere other than its space root still says so in the
                    space view's card, which is the list already scoped to one tab and therefore the
                    one with room for a path.

                    The row is always mounted and its height never depends on its content, at the
                    line's own 12px, so a pane whose cache reading arrives on the next poll keeps the
                    block at 20 + 4 + 12 = 36px and nothing above or below moves (DESIGN.md §2).

                    WHO GIVES WAY: the place. It is `min-w-0 truncate` and the meta is `flex-none`, so
                    a long tab name ends in an ellipsis and the machine's name and the countdown are
                    never cut. Line 1 is untouched by all of it — the meta is inside this row, not
                    beside the block, so the pane's own name still has the full width.

                    THE ROW STANDS ON ONE BASELINE, `items-baseline` and not `items-center`, and it
                    still states its own `h-3` so the 36px sum above never depends on it. Centring the
                    two boxes put the place text's ink foot a measured 8px above `PaneMeta`'s own — a
                    flex container centres CHILDREN as boxes, and `pane-place`'s 12px line box and
                    `PaneMeta`'s stated 12px box are not the same shape once their ink is accounted
                    for. On the baseline the place text's own font baseline sets the line, and
                    `PaneMeta` reports the baseline of its own first baseline-bearing descendant — the
                    same chain `pane-meta.tsx`'s header already measured ink for. Measured in real
                    Chromium at device-pixel resolution (3x, on the playground's workshop mock), the
                    place text's ink foot lands flush with the host name, the digits, the hourglass
                    and the server glyph — `items-baseline` alone closes it, no nudge of its own. */}
                <div className="flex h-3 min-w-0 items-baseline gap-2">
                  <span
                    data-slot="pane-place"
                    // ONE SIZE FOR THE LINE (2026-11-21): in a large screen's column the place, the branch, the account,
                    // the machine and the time are all 12px, and their glyphs are drawn at full strength (pane-meta.tsx).
                    // The size goes first: tailwind-merge drops a line height that comes before a font size.
                    className={cn(inStrip ? "text-xs" : "text-[11px]", "min-w-0 shrink-[3] truncate leading-3 text-muted-foreground")}
                  >
                    {/* In a strip the space header names the space, so the line keeps only the pane's own. */}
                    {headerLine ?? (inStrip || doorInRow ? null : <CrossfadeText text={workspace} identity={paneSpaceKey(agent)} />)}
                  </span>
                  {/* The branch the pane's folder is on, after the workspace and in the same 12px
                      line box, so the 36px block above holds with or without it. The workspace gives
                      way first, then the branch, keeping its tail; the meta never does. */}
                  {gitHead !== null && <BranchLabel head={gitHead} className={cn(inStrip && "text-xs", "shrink leading-3 text-muted-foreground")} />}
                  {/* The added account the session runs under (M101), a word after the branch. It stays whole
                      before the place and the branch give way. Nothing for a pane with none. */}
                  {agent.account !== undefined && (
                    <span data-slot="pane-account" className={cn(inStrip ? "text-xs" : "text-[11px]", "max-w-[35%] shrink-0 truncate leading-3 text-muted-foreground")}>
                      {agent.account.label}
                    </span>
                  )}
                  <PaneMeta
                    host={agent.host}
                    cache={agent.cache}
                    onOpenCache={() => setCacheSheetOpen(true)}
                    full={inStrip}
                    // The one descendant that takes its taps back from the surface under these lines.
                    className="pointer-events-auto ml-auto"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <span className="truncate font-semibold">{unplaced ? paneId : t("chat.header.agentGone")}</span>
            </div>
          )}
          </HeaderStatus>
        </RouteHeader>

        {/* Content region below the header — the mirror inside is the scroller. `relative` is for the
            zen exit button below (`absolute right-3 top-3`), the one thing in this region still
            positioned against it — the status toast that used to need it too is gone from this
            screen's non-zen path: it now rides in the header's own title slot (HeaderStatus, wrapped
            around RouteHeader's children above) rather than floating over this region. See that
            component's header for why. */}
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col",
            // The composer carried the bottom inset, and in zen the composer is gone — so this
            // region takes it over, or the mirror's last row runs under the home indicator. The TOP
            // inset is deliberately NOT taken: the header element stays mounted above this region
            // even while its row is collapsed away, and the notch is reserved exactly once up there
            // — by the strip band while it is showing something, by the header itself while it is
            // not (`app-header.tsx`). Claiming it here would pay for it twice, whichever of the two
            // currently holds it.
            zen && "[padding-bottom:env(safe-area-inset-bottom)]",
          )}
        >
          {/* THE HANDOFF. A shell pane became an agent pane, so the Collie mark flies out of the
              header's own mark, blooms over the mirror and hands the pane to the agent's mark. It is
              absolutely positioned against this region, holds no space and moves nothing (§2), and a
              tap ends it at once. It marks a fact the poll has already found; it never predicts one. */}
          {agentStart.started !== null && (
            <AgentStart
              harness={agentStart.started}
              phase={handover.phase}
              calm={handover.calm}
              onCovered={handover.onCovered}
              onFinish={handover.onFinish}
            />
          )}
          {/* THE ONE WAY OUT OF ZEN. A single floating affordance over the mirror rather than a
              strip, so "everything hides" stays literally true, and TOP-right so entering (the ⋮ that
              opened the sheet) and leaving happen in the same corner — opposite corners would make
              you re-aim on every toggle.

              A plain conditional and NOT `Collapse`, which is not a contradiction of DESIGN.md §1:
              that rule governs a surface IN FLOW, whose arrival pushes its neighbours around. This
              one is `absolute`, holds no space, and moves nothing — §2 has nothing to say about it
              either. It is the first child of this region so it leads the tab order, which matters
              because it is the only structural control left in zen, and it is anchored to the region
              rather than to the mirror because the mirror's top neighbour renders nothing when idle:
              anchored there, the one way out would slide down by the height of a toast and back up
              again 2.5s later.

              `size-11` is 44px, drawn — the tap floor as a real box (DESIGN.md §6), because this is
              the last control in the app that should be under-sized. `bg-chrome` and not a
              translucent page colour: in dark `--background` IS the mirror's own fill
              (mirror-space.ts), so a control painted in it would have no ground at all (DESIGN.md
              §4). Full-round is allowed here because the box is square, which is what §3 reserves it
              for. */}
          {zen && (
            <button
              type="button"
              onClick={() => setZen(false)}
              aria-label={t("chat.zen.exitAria")}
              {...shortcutTarget("zen_mode")}
              className="absolute right-3 top-3 z-20 grid size-11 place-items-center rounded-full border border-rule bg-chrome text-muted-foreground transition-colors active:bg-muted/60"
            >
              <Icon name="zen-exit" className="size-5" />
            </button>
          )}

          {/* The status line — "Sent", "wrap changed", a send error. An EVENT in DESIGN.md §11's
              sense: it passes on its own, so on every OTHER screen it FLOATS and never holds space.
              On THIS screen it no longer floats over content at all: it rides in the header's own
              title slot (HeaderStatus, wrapped around RouteHeader's children above), because a toast
              docked at the top of this region sat exactly where the tab strip's "+" (new tab) lives
              — the first status a fresh tab ever earns ("Tab ready") landed on the control the
              operator had just tapped to make it. The strip was never free real estate; it is where
              the control you just pressed lives. Floating the toast over the TERMINAL TAIL instead
              (the newest output, the reason the screen is open) was tried on this very screen even
              earlier and reverted too — see ToastViewport's own doc for that experiment.

              Zen has no header row to ride in, so it keeps the old bottom-docked toast: there is no
              composer to collide with in zen either, so `dock="bottom"` costs it nothing.
              `StatusArea` stays MOUNTED here either way — it renders nothing when idle, and it is
              zen's only surface for a prompt-tap failure ("menu changed", a read-only refusal).
              Hiding it would silently eat errors. */}
          {zen && (
            <ToastViewport>
              <StatusArea />
            </ToastViewport>
          )}

          {/* THE CHROME ABOVE THE MIRROR, AS ONE ROW THAT LEAVES. In zen these four surfaces go
              together — they are Collie talking about the pane, not the pane's own output — and they
              go through `Collapse`, DESIGN.md §1's only sanctioned way an in-flow surface arrives or
              leaves. One wrapper and not four: they leave in the same gesture, so four independent
              240ms slides would be four separate movements where the operator asked for one. The
              banners keep their OWN presence animations inside it; nesting is what `Collapse` is
              for, and a banner that appears while zen is on simply appears inside a closed box.
              `Collapse` unmounts at the end of the exit, so every pill in both strips leaves the tab
              order with the pixels. */}
          <Collapse open={!zen}>
            {/* THE SIGNALS STRIP, directly under the header: the ports the pane's programs listen on and a text one
                copied. Nothing, and no room, while the pane has neither. In flow and not in a `Collapse`: it comes and
                goes by its own 44px once, and nothing under it animates (ADR 0206). */}
            {agent !== undefined && <PaneSignalsStrip pane={agent} scope={scope} canCopy={!readOnly && hostBlock === undefined} />}

            {/* Read-only notice when this device isn't allowlisted (the composer below is disabled too). */}
            <ReadOnlyBanner device={device} />

            {/* The pane's MACHINE is not answering the lead — the mirror below is last-good and the
                composer is locked. Its tier-1 twin (the app-wide ConnectionBanner) lives up in
                RootLayout; this one is scoped to the pane because the phone's link is fine. Renders
                nothing on a solo install, or while the host is live. */}
            <HostStaleBanner health={hostHealth} className="mx-3 mt-1.5" />

            {/* The one-time line that explains the dots (lib/masked-hint.ts). In the same chrome band
                as the banners, so it leaves with them in zen, and in a Collapse of its own so it
                slides in and out rather than pushing the mirror by a jump. */}
            <MaskedHint open={maskedHintOpen} className="mx-3 mt-1.5" />

            {/* THE TWO STRIPS, AND THE THIN BAR THAT STANDS IN FOR THEM — one band that morphs, not
                two rows taking turns. `CollapseSwap` is nested inside zen's `Collapse`, so zen still
                takes the whole band folded or not: the bar is chrome about the pane exactly as the
                rows are. Whichever surface is not on screen is unmounted, so a folded screen has no
                tab in the tab order and an unfolded one has no bar in it.

                It was two sibling `Collapse`s on opposite gates, which is the obvious spelling and
                the wrong one — the leaving bar was pushed the height of the band downward by the
                arriving rows. CollapseSwap's own header carries that measurement; do not unpick it
                back into siblings.

                Rendered at all only when a row would have drawn: `stripsExist`. Nothing to fold is
                not a folded thing. */}
            {stripsExist && (
              <CollapseSwap
                open={!folded}
                // The BAND, not two rows that happen to take turns in it — see CollapseSwap for what
                // the two-sibling spelling did to the expand gesture. The bar is the stand-in: it is
                // the shorter surface, so it holds the band's floor while the rows grow out of it.
                standIn={
                  agent && (
                    <StripsSummary
                      workspaceId={agent.workspaceId}
                      tabs={tabs}
                      agents={agents}
                      host={agent.host}
                      selectedTabId={agent.tabId}
                      // The SAME list PaneStrip draws, so the bead group and the pill row can never
                      // disagree about how many panes there are or which one is open.
                      panes={tabPanes}
                      currentPaneId={paneId}
                      onExpand={toggleStrips}
                    />
                  )
                }
              >
                {/* `pb-1` — the 4px of page the open folder tab sits on, which lives HERE rather than
                    on the mirror so that it leaves with the tabs. See `mirrorGap` above. */}
                {/* With the pane row on the phone, two 44px rows with their own air, the plain look's 4px is that row's. */}
                <div className={tabLook === "folder" || (phoneRows && tabPanes.length > 1) ? undefined : "pb-1"}>
                {/* In-pane tab bar: the current space's tabs above the mirror — switch tab without
                    leaving the pane, or create one with +. No "All" here (you're always in a
                    specific tab). */}
                {agent && (
                  <TabStrip
                    workspaceId={agent.workspaceId}
                    host={agent.host}
                    tabs={tabs}
                    agents={agents}
                    selected={agent.tabId}
                    onSelect={(id) => id && goToTab(id)}
                    onNewTab={(workspaceId) =>
                      plus.request({
                        workspaceId,
                        label: agent.workspaceLabel,
                        beside: besideOf(herd, workspaceId, agent.host),
                      })
                    }
                    onNewStarters={() => nav.down(newPath({ machine: scope?.host, pane: paneId, session: scope?.session }))}
                    creatingTab={creatingTab.has(tabCreateKey(agent.workspaceId, scope))}
                    allowAll={false}
                    scope={scope}
                    readOnly={readOnly}
                    savedCopy={savedCopyWrites}
                    onRenamed={() => revalidator.revalidate()}
                    // Closing the tab this pane lives in must not eject you to Home — see closeCurrentTab:
                    // it lands you on a neighbouring tab of this space, and only falls back to onBack() when
                    // the space has nothing left to land on. Closing any other tab just revalidates so it
                    // drops out of the strip.
                    onClosed={(tabId) => (agent?.tabId === tabId ? closeCurrentTab(tabId) : revalidator.revalidate())}
                    // THE SPACE'S DOOR, the row's first cell on the phone (ADR 0171): the space's name and a chevron,
                    // 44px tall, where the header's second line used to be the way to the space overview. It keeps
                    // that button's slot and its label, the space and the pane's state, for a screen reader.
                    leading={
                      doorInRow ? (
                        <button
                          type="button"
                          data-slot="pane-identity"
                          onClick={() => openSpace(agent.workspaceId)}
                          aria-label={t("chat.header.openOverviewAria", {
                            workspace: agent.workspaceLabel,
                            status: t("chat.header.statusAria", { label: isShell ? t("status.shellBadge") : statusLabel(shownStatus(agent)) }),
                          })}
                          className={cn("-ml-2 flex h-11 max-w-[40%] shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-semibold text-foreground transition-colors", FOCUS_RING_INSET, "focus-visible:-outline-offset-4", HOVER_FILL)}
                        >
                          <span className="min-w-0 truncate">{agent.workspaceLabel}</span>
                          <Icon name="row-go" className="size-3.5 shrink-0 text-muted-foreground" />
                        </button>
                      ) : undefined
                    }
                    // The fold's own control, pinned to the row's trailing end where it costs no height:
                    // a 28px circle centred in the 30px tab row, its hit box the row itself and no
                    // lower (the way every tab's is: a reach below the row steals taps from the content). A transparent
                    // border is reserved (the reach's numbers assume one). The "+" in the row is drawn like this one,
                    // a bare glyph with the same ink, hover and press, in a 24px box with its own reach
                    // (TAB_ROW_ADD_TAP_TARGET); this one keeps its 28px box.
                    trailing={
                      <button
                        type="button"
                        onClick={toggleStrips}
                        aria-expanded={true}
                        aria-label={t(foldLabelKey(stripTabs.length, tabPanes.length))}
                        className={cn(
                          // The phone draws it at the 44px floor, the row's whole height; a wider window keeps the 28px circle.
                          phoneRows ? "size-11 rounded-md" : cn(TAB_ROW_SQUARE_TAP_TARGET, "size-7 rounded-full"),
                          "flex shrink-0 items-center justify-center border border-transparent text-muted-foreground transition-colors hover:bg-accent active:scale-95",
                          FOCUS_RING,
                        )}
                      >
                        <Icon name="tab-fold" className="size-4" />
                      </button>
                    }
                  />
                )}

                {/* Pane switcher: the panes that share this tab (space › tab › pane). Mobile shows them as a
                    tabbed row rather than tiling the panes; only appears when the tab holds more than one. */}
                {agent && (
                  <PaneStrip
                    // Hoisted above, because this row and the header read one list. The header no
                    // longer decorates its title from it — telling panes apart is this row's job, and
                    // only this row's (pane-strip.tsx says why).
                    panes={tabPanes}
                    currentPaneId={paneId}
                    onSelect={switchTo}
                    scope={scope}
                    readOnly={readOnly}
                    savedCopy={savedCopyWrites}
                    onRenamed={() => revalidator.revalidate()}
                    // Closing the open pane lands on its neighbour (closeCurrentPane), else revalidate.
                    onClosed={(id) => (id === paneId ? closeCurrentPane() : revalidator.revalidate())}
                    onSeenChange={() => revalidator.revalidate()}
                    herd={herd}
                  />
                )}
                </div>
              </CollapseSwap>
            )}
          </Collapse>

          {/* Terminal mirror — tapping it focuses the composer so you can start typing right away
              (unless you're selecting text to copy, which the tap must not collapse). */}
          {/* min-w-0 only — do NOT set overflow-x-hidden here: that forces overflow-y to `auto` (CSS
              quirk) and makes this wrapper a second vertical scroller competing with ChatMessageList. */}
          {/* THE MIRROR'S OWN TOP EDGE, and the PAGE the folder tab opens onto — `mt-1
              border-t border-rule`, one set, do not separate them.

              ── WHY THIS IS 4px AND NOT 0, WHICH IS WHAT WAS ASKED FOR ──────────────────
              The operator wanted the tab row denser and chose this gap over shrinking the tab, which
              was the right call: the tab is `h-11` and that 44px IS the tap target, so every pixel
              off the tab is a pixel off the thumb. This gap costs no target at all. But it cannot go
              to ZERO, and the reason is measured and sits three paragraphs below: the active tab's
              fill and the terminal's ground are byte-identical under BOTH themes, on purpose, so
              with no page between them the open tab has no floor and bleeds into the mirror. Closed
              flush, the baseline rule and the mirror's top rule also land adjacent and read as one
              doubled 2px hairline, which DESIGN.md §4 forbids by name.
              4px keeps both properties — the tab still opens onto page, and the two rules still read
              as two boundaries — and returns half the gap. It is the whole saving available above
              the tap floor on this row; the row itself is 45px and 44 of that is the target.

              The tab above is deliberately open at its bottom edge: that is what makes it a tab and
              not a pill, and a tab opening downward promises continuity with the surface beneath it.
              Beneath it here is the terminal mirror, which is a FOREIGN surface — a fixed ANSI
              palette the light theme inverts wholesale (components/mirror-space.ts). Worse, the two
              grounds are byte-identical on purpose: `--background` is oklch(0.145) = #0a0a0a in dark,
              which is MIRROR_SPACE's own fill, and oklch(0.97) = rgb(245) in light, which is exactly
              what that fill inverts to (index.css:44-48 says so, and closing the mirror's seam
              against the page is why the value was chosen). So the active tab's `bg-background` fill
              and the terminal ground were literally the same colour, under both themes: the tab had
              no floor and read as bleeding into the terminal.

              The fix is not a second rule at the tab's baseline. That was tried and is wrong twice
              over: the baseline already carries one, and the active tab covers it for its own width
              with a 1px cover strip, so a rule drawn flush from below is a pixel the tab cannot
              reach and shows through under the open tab. The fix is to give the tab something of its
              own to sit on. `mt-1` is 4px of PAGE below the baseline — the tab now opens onto the
              page, which is what a folder tab's open edge promises — and `border-t` is then the
              mirror's own top edge, clear of the baseline, so the two lines read as two
              boundaries and never as one doubled hairline. (It was 8px; see the header for why it
              is now 4 and why it may not be 0.)

              It costs nothing. `ChatMessageList` below dropped the matching 12px of scroller
              `pt` in the same edit: the padding was invisible (page colour on page colour when at
              the top of the buffer, and gone entirely the moment the mirror follows the tail, which
              is nearly always), so 12px of nothing became 9px of an actual boundary — the stack
              above the first terminal glyph got 3px SHORTER. A terminal draws to its own edges;
              flush against its top rule is the honest rendering, and the bottom keeps its `pb-3`
              because the tail wants clearance from the composer.

              THE RULE IS UNCONDITIONAL. THE GAP IS NOT, AND THE SPLIT IS THE WHOLE POINT.
              `border-t border-rule` is drawn in every state, always, at the same weight: it is the
              mirror's own top edge and the one seam between chrome and output, so there is no state
              in which that boundary is drawn differently (DESIGN.md §2). Whether PaneStrip renders,
              whether the strips are folded, whether zen took the band entirely — the line is there.
              What moves is the 4px above it (`mirrorGap`, stated where `folded` is), because that
              4px was never the mirror's: it is the page an open FOLDER TAB sits on, and it exists
              only while a folder tab does. Folded, the tab row is gone and the bead bar that stands
              in for it is not attached to anything, so the page it would sit on is dead space — the
              operator read it as such. Nothing about the seam changes; only who is standing on it. */}
          {/* `role="presentation"` because that is what this element is: a layout wrapper with no
              semantics of its own. Its click handler adds nothing a keyboard user needs — focusing the
              composer is what a keyboard user already has (the textarea is the next tabbable thing),
              and `focusFromMirror` deliberately declines a tap that landed on a control or a text
              selection. It is a touch convenience layered over an already-reachable action. */}
          <div
            ref={setReading}
            role="presentation"
            data-slot="pane-reading"
            className={cn(
              mirrorGap,
              // `relative` anchors the floating terminal-draft notice's slot, the last child below.
              "relative min-w-0 flex-1 border-t border-rule",
              folderJoins && tabPanes.length < 2 && "border-t-transparent",
              // THE READING FLOOR (#667). The docked card below shrinks before this box does, so a tall
              // card (an unread-dialog card carrying the whole pane) can never squeeze the chat to three
              // lines under the floating tags. The floor is a share of the viewport, and `dvh` already
              // follows the keyboard, so it is lower while the keyboard is up. On a tall screen the
              // box is far above it and the floor changes nothing.
              // A SOFT FLOOR for a card that fits the dock (card-dock.tsx, a permission card with
              // subject rows): the same share, as the box's flex basis, not its min-height, and the
              // first box to shrink (weight 1000, the dock 1). The dock gives up its spare subject
              // rows before this box goes under the share, and this box goes under it rather than
              // push the card's buttons out of the dock: a short phone shows the whole question and
              // every button, and less chat, while the card is up. An answer's exit stands in for the card
              // and never fits (M102 spec 10).
              cardFits && exitShown === null && noEdgeKey === null
                ? composing
                  ? "min-h-0 flex-[1_1000_20dvh]"
                  : "min-h-0 flex-[1_1000_30dvh]"
                : composing
                  ? "min-h-[20dvh]"
                  : "min-h-[30dvh]",
              mirrorFace.className,
            )}
            style={mirrorFace.style}
            onClick={focusFromMirror}
          >
            {/* THE TWO BODIES. One box, one top rule, one face, one list handle — a send snaps
                whichever body is on screen back to its tail without knowing which one it is. The
                draft-notice slot below is outside the swap on purpose: the composer portals into it
                and the notice floats over both bodies alike (ADR 0061). Both bodies draw agent
                replies, so whether this device draws their stretches is read once, here. */}
            <StretchTextContext.Provider value={prefs.stretchText}>
            <TailRoomContext.Provider value={tagShown ? MODEL_TAG_ROOM : 0}>
            {/* THE THIRD BODY, an agent view: it stands in for both while it shows. */}
            {agentView.showing && (
              <AgentViewScreen
                name={agentView.name ?? ""}
                session={walkySelf}
                view={agentView.view}
                request={agentView.request}
                sent={agentView.sent}
                drawing={agentView.drawing}
                pressed={agentView.pressed}
                onPressed={agentView.notePressed}
                working={agent?.status === "working" && !connecting}
                question={agentView.question}
                stale={agentView.stale}
                changed={agentView.changed}
                entries={chatEntries}
                canAct={!(readOnly || hostBlock !== undefined || actsDisabledByCache || connecting || !paneLive || gone)}
                onTap={tapInView}
                onStale={agentView.noteChanged}
                onLink={viewLink}
                tail={trickCards}
              />
            )}
            {!agentView.showing && (chatShown ? (
              <WalkyPanesProvider value={walkyPanes}>
              <WalkyOpenProvider open={messagesSheet ? openWalkyMessage : null} self={walkySelf}>
              <CardWaitingCtx.Provider value={questionNotes}>
                <SessionStream
                  feed={chatFeed}
                  clearBottom={floatingClear}
                  address={paneScopeKey(scope, paneId)}
                  // The pane record's own status, the one live fact both bodies share. The mirror gets
                  // this for free — the agent's spinner is in the output it draws — so only this body
                  // has to be told (session-stream.tsx § LIVE_ROW). `connecting` withholds it for the
                  // same reason the status dot dims: a frozen reading must not animate as if it were
                  // arriving.
                  working={agent?.status === "working" && !connecting}
                  // A question the terminal shows and no card answers (OmO's banner). Withheld on a
                  // frozen reading, like `working`: it is a statement about the live screen.
                  questionPending={questionPending && !connecting}
                  // A new pane with nothing to read yet: one line that says how to begin, never the
                  // "no transcript file" reading, which is only true of a pane that should have one.
                  starting={body === "start"}
                  agent={agent?.agent}
                  // The pinned messages (M90): the mark on a pinned block always, the way in to Pin only where a
                  // write is allowed (`pinsWritable`).
                  pins={{ pinned: messagePins.pinned, onActions: pinsWritable ? setBlockActions : undefined, reveal: revealPin }}
                  // A pane with no screen is a durable conversation: its thread shows the person's line at once,
                  // a working row while the program thinks, and a cursor on a reply still being written.
                  durable={gridless}
                  asks={
                    agent?.asks === undefined
                      ? undefined
                      : {
                          list: agent.asks,
                          card: {
                            paneId,
                            scope,
                            disabled: readOnly || hostBlock !== undefined || gone,
                            offline: savedCopyWrites || connecting,
                            onSettled: () => revalidator.revalidate(),
                            contract: programContract,
                          },
                        }
                  }
                  showToolCalls={dash.prefs.showToolCalls}
                  showCompactions={dash.prefs.showCompactions}
                  fontSize={prefs.chatFontSize}
                  listRef={listRef}
                  savedCopy={savedCopyLine}
                  // Withheld, not disabled, wherever nothing may act: a read-only device, a refused
                  // host, a saved copy, a frozen read (M46: nothing saved on the phone can act), a
                  // pane the bridge has not answered lately, and a dialog on screen (its answer
                  // is the dialog's, and these keys would give it).
                  onSendQueuedNow={
                    readOnly || hostBlock !== undefined || actsDisabledByCache || connecting || dialogPresent || !paneLive
                      ? undefined
                      : handleSendQueuedNow
                  }
                  // The same gates: Edit presses the agent's own dequeue key (ADR 0122, the 2026-11-22 addendum).
                  onEditQueued={
                    readOnly || hostBlock !== undefined || actsDisabledByCache || connecting || dialogPresent || !paneLive
                      ? undefined
                      : handleEditQueued
                  }
                  // The same gates: a returned card acts on the input box.
                  onReturned={
                    readOnly || hostBlock !== undefined || actsDisabledByCache || connecting || dialogPresent || !paneLive
                      ? undefined
                      : handleReturned
                  }
                  tail={trickCards}
                  hasNew={trickWaiting}
                />
              </CardWaitingCtx.Provider>
              </WalkyOpenProvider>
              </WalkyPanesProvider>
            ) : (
            <ChatMessageList
              ref={listRef}
              clearBand={0}
              clearBottom={floatingClear}
              dep={display}
              onAtBottomChange={setFollowing}
              hasNew={hasNew}
              // `pt-0`, stated and not merely omitted — ChatMessageList's own base is `px-3 py-4`,
              // so dropping the `pt` from this override would let 16px BACK in, not 0. The 12px this
              // row used to carry paid for the mirror's new top rule above; it was never visible
              // anyway (page colour on page colour at the top of the buffer, and scrolled away the
              // moment the mirror follows the tail). `pb-3` stays: the tail wants clearance from the
              // composer.
              className="px-2 pt-0 pb-[max(0.75rem,var(--tail-room,0px))]"
            >
              {display ? (
                <>
                  {/* Top-of-buffer affordance, reached by scrolling up. WHICH button appears is decided
                      by what the pane can actually offer, because the two are never both possible:

                        • an agent pane with a transcript the bridge can read → "Show entire history".
                          Its terminal runs on the alternate screen, which keeps no scrollback ring, so the mirror can never
                          show more than the viewport — the agent's own session log is the only history
                          that exists (see bridge/transcript.ts).
                        • a pane with real scrollback (a shell, on the primary screen) → "Load older",
                          which grows the requested window. So does an agent pane whose session names
                          a log the bridge cannot find or read.
                        • neither → nothing.

                      This used to be gated on `truncated`, which Herdr never sets true — so the button
                      rendered on no pane at all. `readableLines` (scrollback depth + viewport) is the
                      signal that actually works.

                      A SAVED COPY takes the slot instead of either button (M46 specs 09 and 10):
                      both reach the bridge, and there is no bridge. The dated sentence says so here,
                      at the top of the text it dates, rather than in a bar above the mirror. */}
                  {savedCopyLine !== null ? (
                    <SavedCopyRow text={savedCopyLine} />
                  ) : transcriptReadable ? (
                    <button
                      type="button"
                      onClick={() => nav.down(historyPath(paneId, scope))}
                      className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium text-muted-foreground transition-colors active:bg-muted/50"
                    >
                      <Icon name="history-screen" className="size-3.5" />
                      {t("chat.scrollback.showHistory")}
                    </button>
                  ) : moreScrollback ? (
                    <button
                      type="button"
                      onClick={loadOlder}
                      disabled={loadingOlder}
                      className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium text-muted-foreground transition-colors active:bg-muted/50 disabled:opacity-60"
                    >
                      {loadingOlder ? (
                        <Icon name="busy" className="size-3.5 animate-spin" />
                      ) : (
                        <Icon name="load-earlier" className="size-3.5" />
                      )}
                      {loadingOlder ? t("chat.scrollback.loading") : t("chat.scrollback.loadOlder")}
                    </button>
                  ) : null}
                  {/* Why the last Load older brought no older rows, in the multiplexer's own words
                      (herdr-core: the agent waits on you, or the core still reads them). The button
                      above stays, so a second tap asks again. */}
                  {savedCopyLine === null && !transcriptReadable && moreScrollback && olderHeld !== null ? (
                    <p data-slot="older-note" className="mb-2 px-2 text-center text-xs text-muted-foreground">
                      {olderHeld}
                    </p>
                  ) : null}
                  {/* EXPLAIN, don't hide (M10/06): on a multiplexer that keeps no agent session log,
                      "Show entire history" is not merely unavailable — it can never appear, and a
                      button that is simply absent reads as a bug. One muted line, in the ADAPTER's
                      own words (it names the multiplexer; Collie is not at fault and does not say it
                      is), at the exact place the missing button would have been.

                      It renders under "Load older" rather than instead of it: screen scrollback and
                      an agent's transcript are different capabilities, and a multiplexer can perfectly
                      well have the first while lacking the second. Nothing renders on Herdr, which
                      declares the capability — this whole branch is dead code there. */}
                  {!sessionLog.capable && sessionLog.note !== "" && (
                    <p className="mb-2 px-2 py-1 text-center text-xs leading-snug text-muted-foreground">
                      {sessionLog.note}
                    </p>
                  )}
                  {/* The same rule one level down, per PANE rather than per multiplexer (#137): this
                      agent CAN keep a session log, and this pane reported none. A muted line and not
                      a control — there is nothing here to open, and a button that fetched nothing
                      would be the worse answer. The remedy is the operator's own, on the machine the
                      agent runs on, so the sentence names it and stops. */}
                  {noSessionReported && (
                    <p className="mb-2 px-2 py-1 text-center text-xs leading-snug text-muted-foreground">
                      {t(noSessionKey, { agent: agent?.agent ?? "" })}
                    </p>
                  )}
                  {/* The other half of the Chat fallback: the pane named a session, and its log was
                      still not there when its first turn ended (lib/chat-gate.ts). The stream's own sentence
                      for that reading, on the body the operator now has. */}
                  {noLogFallback && (
                    <p className="mb-2 px-2 py-1 text-center text-xs leading-snug text-muted-foreground">
                      {sharedFolder ?? t("history.unavailable.noLog")}
                    </p>
                  )}
                  {/* The newest reply in full, standing IN PLACE OF the rows it covers (the mirror
                      below starts after it — see hideLeadingLines). It appears above a bottom-pinned
                      scroller, which ChatMessageList's child-list observer re-pins, so the live tail
                      never moves. */}
                  {clippedReply && (
                    <LatestReply
                      entry={clippedReply}
                      agent={agent?.agent}
                      open={replyOpen}
                      onToggle={() => setCollapsedReply(replyOpen ? clippedReply.uuid : null)}
                      scope={scope}
                    />
                  )}
                  <AnsiOutput
                    text={display}
                    logicalText={shown.logicalText}
                    wrap={prefs.wrap}
                    fontSize={prefs.fontSize}
                    query={findOpen ? findQuery : ""}
                    currentMatch={findOpen ? currentMatch : -1}
                    onMatchCount={findOpen ? handleMatchCount : undefined}
                    // `mirrorAgent`: see where `blocks` is built for why this is the agent bit
                    // only. The blocks come built; `agent`/`grammars`/`nativeMirror` still travel
                    // because the <pre>'s colour space and find highlight read them.
                    agent={mirrorAgent}
                    grammars={grammarsOn}
                    nativeMirror={mirrorOverride}
                    blocks={blocks}
                    hideLeadingLines={hiddenMirrorLines}
                    images={mirrorImages.images}
                    onImageClusterCount={setImageClusterCount}
                  />
                  {/* THE NEWEST TURN'S PICTURE, RIGHT AFTER THE MIRROR (M39, #292). pi draws a
                      picture by direct placement, which leaves only blank rows on the grid, so
                      there is no row to put it at; it comes from the journal instead. Placement
                      was decided between three (2026-09-26, after a live pi run): A, the full-reply
                      card's slot above the mirror, is the top of pi's scrollback (pi renders
                      inline), so the card sat out of sight; C, at the reply's own rows, needs a
                      text probe too fragile for a two-letter reply; B, here, is what the
                      bottom-pinned view shows a few rows under the reply. A direct child of the
                      scroller, so ChatMessageList re-pins when it appears or its picture loads,
                      and only while the operator is following the tail. */}
                  {turnImage && (
                    <AuthedImageCard
                      src={turnImage}
                      alt={t("mirror.imageAlt")}
                      caption={t("mirror.turnImageCaption")}
                      surface="page"
                      onError={() => setFailedTurnImage(turnImage)}
                    />
                  )}
                </>
              ) : (
                <>
                  {/* An empty saved copy still says what it is, unless there is no copy at all. */}
                  {savedCopyLine !== null && !noSavedCopy && <SavedCopyRow text={savedCopyLine} />}
                  <div className="py-16 text-center text-sm text-muted-foreground">
                    {t(noSavedCopy ? "pane.saved.none" : "chat.output.empty")}
                  </div>
                </>
              )}
              {trickCards}
            </ChatMessageList>
            ))}
            </TailRoomContext.Provider>
            </StretchTextContext.Provider>
            {/* THE TERMINAL-DRAFT NOTICE FLOATS HERE (ADR 0061). The composer portals the notice
                into this box, pinned to the mirror's bottom edge: above the card dock when a card
                is docked, else above the chrome block and its belt. Absolute, so it covers the
                mirror's last rows and changes the height of nothing: not the scroller, not the dock,
                not the composer. `pointer-events-none` lets a touch on its empty part reach the
                mirror; the notice itself takes touches back. */}
            <div
              ref={setDraftNoticeSlot}
              data-slot="draft-notice-slot"
              className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 pb-2"
            />
            {/* The pane's model and its usage dots, small on the mirror's bottom-right corner, over both
                bodies alike and under the notice slot above (model-tag.tsx says why there). With a
                gauge or a cost to draw, the tag is the whole row Claude Code has, model first, whatever the
                screen prints (Altan, 2026-10-25); a model ALONE stands down while the screen names
                it, the duplicate `modelOnScreen` exists to avoid. */}
            <ModelTag {...tagProps} effort={agent?.effort} />
          </div>

          {/* THE CARD DOCK (.adr/0059). The lifted card used to render inside the scroller above,
              after the mirror text, so its bottom edge moved with the text, the trailing rows and
              the scroll position, and on a short screen it floated mid-page. It docks here instead:
              out of every scroller, below the mirror, directly above the chrome block, the same
              bottom edge for every card kind on every harness. Renders nothing without a card.

              OUTSIDE the bottom region's zen `Collapse`, on purpose. The card is the pane's own
              dialog, not Collie's chrome, and zen hides only chrome; inside that row a dialog would
              vanish with the belt. Nothing comes between a dialog card and the chrome block: the
              statusline strip and the agents footer both need an input box at the tail, most dialogs
              leave none, and for a dialog drawn OVER a box that stays on screen (#947) both stand
              down on `dialogPresent` below. A notice card over a live box owns no keyboard, so it
              keeps them. */}
          {/* A hook-held permission (M56 spec 12): the request a subagent holds with no dialog on the
              screen, or the outcome note of a held request (Sent, answered at the desk, voided). It
              sits where the docked card sits, and answers through the same ask route, no key sent. */}
          {agent?.hold !== undefined && (
            <HookHoldCard
              note={agent.hold}
              disabled={readOnly || gone || !holdsAnswered}
              disabledReason={t(gone ? "chat.hold.gone" : readOnly ? "chat.hold.readOnly" : "chat.hold.oldBridge")}
              onAnswer={handleHoldAnswer}
              // An answer that threw opens the same exit as a refused one (M102 spec 10).
              onExit={() => raiseExit(holdExitKey(agent.hold?.askId ?? ""), "error")}
            />
          )}
          {/* The agent's own question, as data (bridge/inside/questions.ts). It answers by id, no key sent, and
              it shows over whatever the screen draws. Same place and height as the dock. */}
          {question !== undefined && (
            <div data-slot="question-dock" className={cn("min-h-0 shrink overflow-y-auto overscroll-contain border-t border-border bg-background px-3 pt-2 pb-2", composing ? "max-h-[40dvh]" : "max-h-[55dvh]")}>
              <AskCard
                key={question.id}
                ask={question}
                paneId={paneId}
                scope={scope}
                disabled={readOnly || hostBlock !== undefined || gone}
                offline={savedCopyWrites || connecting}
                onSettled={() => revalidator.revalidate()}
              />
            </div>
          )}
          {display && olderMemberCards && hasDialogCard(dockBlocks) && (
            <div className="px-3 pb-1">
              <Notice tone="neutral" variant="box">
                {t("sent.machine.old", { machine: agent?.host ?? scope?.host ?? "" })}
              </Notice>
            </div>
          )}
          {display && (
            <CardDock
              ref={cardDockRef}
              blocks={dockBlocks}
              onPromptAction={handlePromptAction}
              onWizardAction={handleWizardAction}
              onWizardAnswer={handleWizardAnswer}
              onPreviewAction={handlePreviewAction}
              onMultiSelectAction={handleMultiSelectAction}
              onMultiSelectAnswer={handleMultiSelectAnswer}
              onMenuAction={handleMenuAction}
              onUnreadDialogAction={handleUnreadDialogAction}
              // The unread card's own ways on (M102 spec 03): a cap for a core key the person's board lacks
              // goes through the Keys pad's road; "Send past this screen" arms one send past this screen.
              unreadFallback={unreadFallback}
              // The exit of an answer that cannot go (M102 spec 10): its line, the live screen, the Keys pad.
              answerExit={
                exitShown === null ? null : { caption: t(EXIT_SENTENCE[exitShown.why]), lines: screenLines, onClose: () => setAnswerExit(null) }
              }
              noEdge={noEdgeKey !== null}
              onUnreadPadKeys={(keys) => composerRef.current?.padKeys(keys) ?? Promise.resolve(false)}
              onUnreadTypeAnyway={unreadPast ? () => composerRef.current?.typeAnyway() : undefined}
              unreadSecret={unreadSecret || composerSurface.field === "secret"}
              // The send Collie cannot tell about: the screen as it is now, and the person's two answers (M102 spec 04).
              cannotTell={
                cannotTell === null
                  ? null
                  : {
                      facts: cannotTell,
                      lines: screenLines,
                      wrap: prefs.wrap,
                      ring: cannotTellRing,
                      onArrived: () => composerRef.current?.markArrived() ?? Promise.resolve("failed"),
                      onClose: () => composerRef.current?.closeCannotTell(),
                      onAgain: () => composerRef.current?.answerAgain(),
                    }
              }
              // Report a problem from the card (ADR 0123, amendment 2026-10-28): this machine's panes only,
              // as in the pane menu, since the report route reads no member's pane yet.
              onUnreadDialogReport={isLead(scope) ? (cancel) => openReport(unreadDialogReport(paneId, scope, cancel)) : undefined}
              // The trouble signal (M86 spec 05): the bridge counts the card once per instance. Not from
              // a screen drawn from the on-device cache; the live read that follows signals instead. The
              // signal carries the hash of the card's key-hint row (1.27.4) and the hash of its rows' skeleton
              // of classes and interface words (ping v4), never the rows.
              onUnreadDialogShown={
                actsDisabledByCache
                  ? undefined
                  : (cancel) => void signalTrouble({ kind: "dialog", paneId, scope, agent: cancel.agent, screen: unreadDialogScreen(cancel), outline: unreadDialogOutline(cancel) })
              }
              promptDisabled={readOnly || gone}
              // Why the card's buttons are off, as a line on the card (M102 spec 11): the placeholder's words.
              promptDisabledReason={cardOffWords()}
              paneId={paneId}
              scope={scope}
              signInHosts={signInHosts}
              signInPending={signInPending}
              stale={actsDisabledByCache}
              composing={composing}
              wrap={prefs.wrap}
              faceClassName={mirrorFace.className}
              faceStyle={mirrorFace.style}
              onClick={focusFromMirror}
            />
          )}

          {/* Bottom region, in the order it paints: the agent's own statusline (the mirror's last row),
              the pane-switch handle, the composer. The connection status line USED to float here as an
              overlay just above the composer, but it covered the terminal tail (the prompt/cursor and
              up-levelled prompt buttons) — it now lives as a slim row just below the header.

              ── `shrink-0`, STATED, AND WHY IT IS NOT `min-h-0` ──────────────────────────
              This is the flex sibling of the mirror inside a `h-(--app-h)` column. The mirror above
              carries `min-h-0 flex-1`, so IT is the row that gives — and it gives all the way to
              zero. What happens after that is what the operator reported as "the bottom is cut off":
              nothing else in this column can shrink, so the surplus paints past the bottom edge of
              the viewport, under the soft keyboard, and the send button becomes unreachable.

              `min-h-0` here would be the wrong repair. It would let this region shrink too — and
              since nothing inside it scrolls, it would clip the composer from the bottom instead of
              overflowing it, which is the same loss with a tidier edge. The region must keep its
              size; the fix is that its size must be BOUNDED. So every part of it that can grow is
              capped as a fraction of the viewport rather than at a constant: the agent statusline
              just below, and the draft field (`ui/chat/chat-input.tsx`, `min(10rem,30dvh)`). `dvh`
              already tracks the keyboard — the viewport meta is `interactive-widget=resizes-content`
              (hooks/use-keyboard.ts) — so the bound follows the real device instead of encoding one
              phone's pixels. `shrink-0` is what makes that bound the whole story. */}
          {/* …AND THE CHROME BELOW IT, the same way. The whole bottom region is ONE row of this
              column — the statusline, the grab handle, the status band and the composer are its
              parts, not its siblings — so zen takes it out as one row, through `Collapse`. Wrapping
              the region rather than each part is what keeps the parts' own relationships intact: the
              statusline is still the row immediately before the chrome block, and the handle is
              still the last thing before the composer, in zen and out of it. Tests read the ROW
              rather than the element for exactly this reason (agent-chat.test.tsx says so at the
              docking test). */}
          <Collapse open={!zen}>
            <div data-slot="pane-bottom" className="relative shrink-0">

              {/* The agent's statusline, re-surfaced as app chrome (its branch/model/ctx/permission mode
                  would otherwise vanish with the stripped input box). It is the LAST ROW OF THE MIRROR,
                  so it is welded to the mirror's bottom edge and nothing may come between the two — it
                  was cut from the pane tail and it reads as the bottom of the screen it was cut from,
                  exactly as it did in the TUI. Verbatim text — React text nodes, so no XSS surface.

                  STACKED, one row per line, each truncated — deliberately, over the two alternatives:
                  joining the rows with a separator would put ~150 chars on a strip that fits ~55 at this
                  size on a phone, truncating away exactly the fields (branch, permission mode) this
                  exists to surface; wrapping makes the strip's height depend on the pane width and turns
                  a column-aligned statusline into ragged prose. Stacking also preserves the shape the
                  user themselves configured in the TUI, so it reads as the same thing they know.
                  THE UPSTREAM CAP IS A ROW COUNT, AND A ROW COUNT IS NOT A HEIGHT. The profile's `idle.volatile.below.maxRows`
                  bounds what stripChrome will claim (8), which was read here as "bounded, nothing more
                  to do" — and that held only while the viewport was tall. With the soft keyboard up the
                  page is ~440px on a phone, so eight rows of `CTX:44% CACHE:100% LIMITS…` is a quarter
                  of everything on screen, held against a mirror that is already showing zero rows of
                  what the agent actually SAID. So there is a second cap now, and it is a fraction of
                  the viewport rather than a number of pixels: `max-h-[18dvh]`, which `dvh` keeps
                  honest on every device and through the keyboard. `overflow-y-auto` rather than
                  `overflow-hidden` so a row past the cap is scrolled to, never destroyed — this strip
                  carries the permission mode, and silently eating that row is worse than any height. */}
              {/* Stands down while the keyboard is up (see `composing` above): this is the largest block
                  below the mirror and the one whose absence costs the least mid-sentence. Through
                  `Collapse`, which DESIGN.md §1 names as the only sanctioned way an in-flow surface
                  arrives or leaves — a bare conditional here is the §2 fault at its full height, the
                  mirror teleporting 50px twice per message. `Collapse` also UNMOUNTS at the end of the
                  exit, so nothing is left focusable behind a row that is not on screen.

                  Stands down for a dialog card too (`dialogPresent`): on a phone these rows take the
                  height the docked card needs to show its last button. */}
              <Collapse open={!dialogPresent && !composing && statusLineShown && statusLines.length > 0}>
                {statusLineShown && statusLines.length > 0 && (
                <div
                  className={cn(
                    "max-h-[18dvh] overflow-y-auto overscroll-contain border-t border-border/40 px-3 py-1 font-mono text-[11px] leading-tight",
                    // The strip carries the agent's OWN terminal colour, so it renders in the mirror's
                    // dark space and inverts in light with it (ADR 0002) — a bright statusline colour is
                    // chosen against a near-black background and is illegible re-themed onto app chrome.
                    // It also makes the strip read as the bottom of the pane it was cut from, which is
                    // where the TUI drew it. So it follows the mirror all the way: a native-mirror
                    // agent's strip stands on the native ground and is not inverted (.adr/0047).
                    rendersNativeMirror(agent?.agent) ? MUSE_MIRROR : MIRROR_SPACE,
                    rendersNativeMirror(agent?.agent) ? null : MIRROR_INVERT,
                    mirrorFace.className,
                  )}
                  style={mirrorFace.style}
                >
                  {statusLines.map((row, i) => (
                    // Index key: these rows are a positional snapshot of the pane tail, re-derived on
                    // every poll — there is no identity to preserve across renders.
                    <div key={i} className="truncate">
                      {row.segments.map((s, si) => (
                        // Text nodes only — colour and weight come from the ANSI parse, never markup.
                        // Same XSS boundary as the mirror.
                        <span
                          key={si}
                          style={segmentStyle(s)}
                          className={s.mobileTransparentBg ? "terminal-mobile-transparent-bg" : undefined}
                        >
                          {s.text}
                        </span>
                      ))}
                    </div>
                  ))}
                </div>
                )}
              </Collapse>

              {/* Background agents, under the statusline as the TUI drew them. Its own element and its
                  own budget, one row until tapped (agents-footer.tsx). Stands down with the strip
                  while the keyboard is up or a dialog card shows, through `Collapse` for the same
                  DESIGN.md reason. */}
              <Collapse open={!dialogPresent && !composing && statusLineShown && agentsFooter.length > 0}>
                {statusLineShown && agentsFooter.length > 0 && <AgentsFooter rows={agentsFooter} face={mirrorFace} />}
              </Collapse>

              {/* THE PANE SWITCHER'S MARK IS NOT A ROW ANY MORE. It was a 30px full-width band here,
                  directly above the composer: `py-3` around a 6px grip, tap or drag, gated on there
                  being somewhere to go. The band is gone and a small up-chevron rides the ACTIONS
                  BELT'S TOP RULE instead — a small patch straddling the hairline, half above and
                  half below, absolutely positioned so it costs NO height at all (actions-row.tsx
                  draws it and holds the geometry). The chrome block is 30px shorter and nothing else
                  moved, which is the whole point: the mirror gets a row back for a control that is
                  still there.

                  THE TAP AND THE DRAG NOW LIVE ON TWO ELEMENTS. `setDrawer("switcher")` is the
                  chevron's onClick; `sheetPull.ref` is on the BELT, so an upward drag from anywhere
                  on the band opens the same sheet. The chevron was the only drag target for half a
                  day and Altan's verdict from the phone was that it is "kinda difficult to hit" — a
                  28x16 mark on a hairline says where the sheet comes from well and receives a thumb
                  badly. The DRAG ANCHOR is unchanged by any of it: useSheetPull measures its node's
                  distance from the viewport bottom, the chevron is centred ON the belt's top edge,
                  so the belt and the chevron report the same line. That is the right place — the
                  belt is the top of the chrome block's working area, and the peek should rise from
                  the chrome, not from behind it.

                  The old position lesson survives the move by construction. The band used to render
                  ABOVE the agent's statusline, so its height was a function of what the terminal had
                  printed (the strip is 1–3 rows, re-derived every poll) and the thumb's target moved
                  50px between panes — DESIGN.md §2. The mark now lives INSIDE the composer, below
                  every one of those rows, so nothing the terminal prints can relocate it. */}
              {/* THE CHROME BLOCK, DRAWN ONCE. Everything the thumb operates — the switcher mark, the
                  controls, the input — stands on ONE surface, closed against the terminal above by ONE
                  rule. The handle used to stand OUTSIDE it, on the mirror's own black: the dock read as
                  chrome and the handle floating above it read as part of the terminal, a control with
                  no ground. That is what "hard to distinguish" meant in dark, where `--background` IS
                  the mirror's fill (mirror-space.ts) and a 6px grip at `bg-muted-foreground/50` was the
                  only thing on screen saying a control was there. The mark is on the chrome now in the
                  strongest sense there is: it is drawn on the belt's own rule.

                  The rule and the fill live HERE rather than on the composer's dock so that boundary
                  is UNCONDITIONAL: the grip inside is gated on there being a pane to switch to, this
                  block is not, so the mirror is closed by one hairline in every state (DESIGN.md §2,
                  §4). The composer keeps its own `bg-chrome` — the same value, so nothing changes
                  visually — which leaves it self-sufficient wherever it is mounted alone.

                  THE FILL IS `--chrome`, NOT `--muted`. Chrome is normally the page colour separated
                  by a rule, and this is the one place that rule cannot hold: the block sits on the
                  terminal mirror, and in dark `--background` IS the mirror's fill (mirror-space.ts).
                  It needs a fill. --muted was the wrong one — rgb(38) under a rgb(10) terminal, a
                  bright slab across the bottom of a dark screen, and the operator asked for it
                  darker. --chrome is rgb(23) in dark, the same raised surface the sheets stand on,
                  and unchanged at rgb(235) in light, where --card would be pure white and land
                  1.04:1 against the inverted mirror. index.css states the whole argument. */}
              {/* `relative` is the box the voice takeover is drawn over: it is `absolute inset-0` in this
                  block, a sibling of the composer, so it fills exactly the composer's own box and
                  adds no height (components/voice-takeover.tsx). */}
              {chromeDrawn && (
              <div data-slot="chrome-block" data-segment={tabletop ? "bottom" : undefined} className="relative border-t border-rule bg-chrome">
                {/* The suggestion chips: the first row of the chrome block, above the composer and outside its
                    box. Agent text, so React text nodes only, cut short with an ellipsis on the chip; the whole
                    text lands in the draft. Stands down while the soft keyboard is up (`composing` above): the
                    row is 60px, and the keyboard is what took the pixels, so the keyboard may spend them. In and
                    out through `Collapse`, which unmounts at the end of its exit. */}
                <Collapse open={suggestionsShown && !composing && !tokenStripOpen}>
                  {suggestionsShown && (
                    <LabelledStrip label={t("chat.suggestions.label")}>
                      {suggestions.map((suggestion, i) => (
                        <Button
                          // Index key: the list is the bridge's ordered answer, re-read on every poll, and a
                          // tag and a ghost may say the same thing in two polls.
                          key={i}
                          type="button"
                          variant="outline"
                          size="sm"
                          data-source={suggestion.source}
                          className={cn(STRIP_TAP_TARGET, "min-w-11 max-w-64")}
                          onClick={() => composerRef.current?.insertDraft(suggestion.text)}
                        >
                          <span className="min-w-0 truncate">{suggestion.text}</span>
                        </Button>
                      ))}
                    </LabelledStrip>
                  )}
                </Collapse>
                {gridless ? (
                  // The composer of a pane with no screen: text goes through the send route with the
                  // turn the phone saw, and a Stop control posts the abort route. The keys bar, the
                  // Type button and the terminal-draft machinery are not mounted (ADR 0101).
                  <DurableComposer
                    paneId={paneId}
                    scope={scope}
                    turnId={agent?.turnId}
                    asks={agent?.asks}
                    actions={agent?.actions}
                    status={agent?.status}
                    sendProtocol={agent?.sendProtocol === true}
                    revision={agent?.surface?.revision ?? 0}
                    locked={gone || readOnly || hostBlock !== undefined}
                    lockedWhy={
                      gone
                        ? t("composer.placeholder.gone")
                        : readOnly
                          ? t("composer.placeholder.readOnly")
                          : (hostBlock ?? "")
                    }
                    offline={savedCopyWrites || connecting}
                    composing={composing}
                    display={{
                      open: drawer === "display",
                      onToggle: () => setDrawer(drawer === "display" ? null : "display"),
                    }}
                    // No Switch pill and no Files pill (durable-simple, 2026-10-13): the conversation list
                    // behind the back arrow is how one reaches another conversation, and a program has no
                    // folder on this machine to show. The belt keeps Display and the program's own section.
                    hand={handOf(prefs)}
                    aboveBelt={paneNav.handle}
                    onSent={onSent}
                    onReload={() => revalidator.revalidate()}
                    onAnswerDialog={answerDialog}
                  />
                ) : (
                <Composer
                  ref={composerRef}
                  paneId={paneId}
                  instance={agent?.instance}
                  // What owns the agent's keyboard, as the bridge read it (M56 spec 06). See
                  // `composerSurface` above for the facts folded in before any read.
                  surface={composerSurface}
                  starting={startup.starting}
                  unreachableNote={unreachableNote}
                  scope={scope}
                  stale={actsDisabledByCache}
                  agent={agent?.agent}
                  canSteer={agent?.canSteer}
                  // A crew member on an older Collie types a code without checking that the sign-in field is still
                  // there: the field says so (the M102 review 3). The same mark as the card dock's line.
                  olderMember={olderMemberCards ? agent?.host || scope?.host || "" : undefined}
                  // A queued message Stop gave back stands in the box: a draft refusal points at its card (ADR 0122).
                  returnedDraft={chatFeed.window.queuedSends.some((row) => row.state === "returned")}
                  isShell={isShell}
                  cwd={agent?.cwd || undefined}
                  filesDir={filesDir}
                  // ADR 0203: the harness's own form of a file reference; without it the `@` strip offers nothing.
                  mention={agent?.mention}
                  onTokenStrip={setTokenStripOpen}
                  held={agent?.held}
                  // The screen a held row that waited two minutes shows under its label (M102 spec 12).
                  heldScreen={{ lines: screenLines, wrap: prefs.wrap }}
                  // Stop on the belt (M68 spec 02): the bridge says the profile has an interrupt key (live
                  // while the turn runs, dimmed otherwise). The rule is lib/harness-bar.ts `stopFor`; a gone pane or a read-only device has none.
                  stopOffered={stopFor(agent) && !gone && !readOnly}
                  // The Chat window's turns: the composer reads them only to settle a send that
                  // ended `unknown` once its text lands as a user turn (#511).
                  chatEntries={chatEntries}
                  // The agent view on screen: its sends go as typed with the `view` field, and the bridge
                  // writes the line. With a question waiting, none: the text answers the question, plain.
                  agentView={agentView.target}
                  // And it tells the view the text when the send starts, how it ended, and the line typed.
                  onViewRequest={agentView.noteRequest}
                  // NO `status` AND NO `stale` GO DOWN ANY MORE. The composer drew the state as a
                  // word on a 14px band above its controls row; Altan asked for that band's status
                  // half to go, so the prop went with it. The state is stated up here instead — the
                  // named StatusDot badged on the agent's tile below, which reads without colour —
                  // and on the dashboard.
                  // The one read of the keyboard, handed down. See `composing` above.
                  composing={composing}
                  gone={gone}
                  readOnly={readOnly}
                  onAnswerDialog={answerDialog}
                  // The dock draws a dialog card only with a text to draw from (see the CardDock below).
                  dialogCard={question !== undefined || (display ? hasDialogCard(dockBlocks) || unreadFallback !== null || exitShown !== null : false)}
                  // An exit's Keys drawer opens once per exit raised, as the unread card's does once per screen.
                  unreadState={display ? (exitShown !== null ? `exit:${exitShown.n}` : noEdgeKey !== null ? `no-edge:${noEdgeKey}` : unreadState) : null}
                  onScreenUnread={(past) => setUnreadOpenedOn({ paneId, agent: paneProgram, revision: composerRevisionRef.current, past })}
                  // The `answer` slot with no card for its dialog (M102 spec 10, diagnosis B): the exit opens.
                  onAnswerUnseen={() => raiseExit(composerAsk === null ? null : askExitKey(composerAsk), "unseen")}
                  onCannotTell={setCannotTell}
                  onCannotTellRing={() => setCannotTellRing((n) => n + 1)}
                  // The card shows where no dialog card lifts and the unread card does not stand (see the CardDock above).
                  cannotTellInView={display ? !hasDialogCard(dockBlocks) && unreadFallback === null && exitShown === null : false}
                  text={text}
                  terminalDraft={terminalDraft}
                  rawTerminalDraft={rawTerminalDraft}
                  prefs={prefs}
                  // Settings → Hand: which thumb the belt and the reply box are laid out for.
                  hand={handOf(prefs)}
                  // The reply box's shape: the active theme's `composer` word (`field`, today's box, or `box`, the chat-box shape).
                  layout={composerLayout(activeTheme.theme.surface?.composer)}
                  // Settings → Pane navigation → Joystick: the handle band, just above the belt (ADR 0121).
                  aboveBelt={paneNav.handle}
                  beltMarks={beltMarks}
                  todos={agent?.todos}
                  subagents={agent?.subagents}
                  jobs={agent?.jobs}
                  pins={
                    pinsOnBelt
                      ? { count: messagePins.count, rows: messagePins.rows, onUnpin: unpinById, onOpened: messagePins.refresh, onShow: showPin }
                      : undefined
                  }
                  // The belt's ⚙: the button is the composer's, the sheet it opens is mounted below
                  // beside the switcher's, for the stacking-context reason the pane-menu note gives.
                  display={{
                    open: drawer === "display",
                    onToggle: () => setDrawer(drawer === "display" ? null : "display"),
                  }}
                  onSent={onSent}
                  onKeysSent={() => {
                    if (!following && !findOpen && !olderPinned && !loadingOlder) setKeyWait({ due: false });
                  }}
                  walkyLinked={deliverOffered}
                  onDeliverNow={deliverOffered ? onDeliverNow : undefined}
                  // The held mark above the box (M62 spec 03) opens the Messages sheet, from the top.
                  onOpenMessages={
                    messagesSheet
                      ? () => {
                          setWalkyFocus(null);
                          setDrawer("messages");
                        }
                      : undefined
                  }
                  // The Screen pill on the belt: the raw rows, in one tap, in every state (M56 spec 07).
                  screen={gridless ? undefined : { on: screenForced, onToggle: () => setScreenForced((on) => !on) }}
                  // The switcher mark, for the actions belt's top rule — see the condition at
                  // `pullHandle` above, and actions-row.tsx for what it draws.
                  pullHandle={pullHandle}
                  // EXPERIMENT (operator, 2026-09-23): the Changes entry rides the belt's pinned
                  // block beside the switcher mark instead of the ⋮ sheet. Hidden when the pane
                  // reports no folder: zellij before 0.44 gives an empty cwd, and the view would
                  // only be able to say so (ADR 0065).
                  changesPill={
                    agent?.cwd
                      ? { onClick: () => nav.down(filesEntryPath), label: t("chat.changes.label") }
                      : undefined
                  }
                  // The output, zoomed: the pill beside the switcher mark opens it full screen. A text
                  // field gives up focus first, so the soft keyboard is not left standing over a view
                  // with no input in it (the reason `enterZen` blurs). Any other focus stays, so the
                  // view hands it back to the pill when it closes.
                  // Drawn in the Screen view only, and not at all when the device or the theme says so
                  // (lib/zoom-pill.ts). The body that decides is the one on screen: a Chat device whose
                  // pane fell back to the terminal shows the pill, a Screen pill tap does too.
                  zoomPill={
                    zoom && zoomPillShown({ body, device: dash.prefs.zoomPill, themeWord: activeTheme.theme.surface?.zoom })
                      ? {
                          onClick: () => {
                            const active = document.activeElement;
                            if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) active.blur();
                            zoom.onOpen();
                          },
                          label: t("zoom.open"),
                        }
                      : undefined
                  }
                  draftNoticeSlot={draftNoticeSlot}
                  // The fullscreen editor takes the reading area's column, the whole app height.
                  expandArea={readingArea}
                  floatingHint={paneNav.hint}
                />
                )}
              </div>
              )}
            </div>
          </Collapse>
        </div>

        {/* The pane navigation overlay: portalled, fixed, drawn only while a gesture is armed (ADR 0121). */}
        {paneNav.overlay}
        {/* The Two fingers first-arm hint (ADR 0121). With a Composer it rides that composer's floating
            group; a pane with no screen has none, so the hint takes the same slot by itself. */}
        {gridless && paneNav.hint !== undefined && draftNoticeSlot !== null
          ? createPortal(<div data-slot="floating-cards" className="pointer-events-none flex flex-col gap-1.5">{paneNav.hint}</div>, draftNoticeSlot)
          : null}

        {/* Swipe-up quick switcher — just the panes (agents + shells), reached by the thumb gesture.
            Switch-only for panes: pane closing lives in the pane pill's long-press sheet, not here.
            A trailing Launch section rides along (see ThreadSidebar): this is the launcher's other
            home now that the pane header's rocket is gone, and the one reachable from inside a pane
            without going home first. `pull` is the only BottomSheet this drag reveal drives. */}
        <BottomSheet
          open={drawer === "switcher"}
          onClose={closeDrawer}
          title={t("chat.switcher.title")}
          pull={pull}
          pullFrom={pullFrom}
          // Not drawn while the herd is a saved copy (`rootData.stale`): the dashboard keeps its button and
          // refuses on the tap, but here a tap that closed the sheet and then showed an error line would read
          // as a mis-tap on Close.
          action={
            newEntry.offered && rootData?.stale !== true ? (
              <FabButton
                size="compact"
                label={t("home.new.label")}
                onClick={() => {
                  // Close first, as the launch below does: the New page is a level below this pane, so
                  // Back returns to the pane with the sheet closed.
                  closeDrawer();
                  newEntry.open();
                }}
              />
            ) : undefined
          }
        >
          <ThreadSidebar
            agents={agents}
            shellPanes={shellPanes}
            // The full row identity, not the bare id (`hereKey`, computed above for the same reason
            // the "elsewhere needs you" dot is): on a crew this sheet lists every machine's panes,
            // and a peer's row can share this pane's own id.
            currentPaneKey={hereKey ?? ""}
            onSelect={switchToPane}
            // The Tricks Space's sessions (M94 slice 03), one level down from here, so back comes back.
            trickSessions={rootData?.trickSessions}
            onSelectTrick={openTrickSessionFromDrawer}
            tabs={tabs}
            servers={servers}
            // The snapshot's spaces fold a worktree under its open root and head an unfolded one
            // `repo › slug`, as on the dashboard (issue #666).
            workspaces={rootSpaces}
            scope={scope}
            sessions={rootData?.sessions}
            // This device's pins lead the sheet in a Pinned section (ADR 0070). The sheet itself
            // stays switch-only: pinning is the pane menu's row, never a hold here.
            pins={pins}
            // Shells fold on the same count rule Spaces uses: on a herd with dozens of bare shells
            // they'd otherwise bury the agents you opened this sheet to reach.
            shellsOpen={openForCount(dash.prefs.shellsOpen, shellPanes.length)}
            onShellsOpenChange={dash.setShellsOpen}
            launchers={launchers}
            launchersHome={launchersHome}
            // Withheld on a read-only device: the same gate the dashboard's own LaunchStrip needs
            // is enforced in useSpaceActions().launch itself, but leaving onLaunch undefined here is
            // what hides the section rather than offering a write the bridge would refuse anyway.
            // A host-level refusal (this pane's own machine, not the device) keeps the section but
            // disables each row instead — see `launchRefusal` below.
            onLaunch={
              readOnly
                ? undefined
                : (command: string) => {
                    const row = launchers.find((l) => l.command === command);
                    guardNoPrompts({
                      item: row ?? { command },
                      machine: scope?.host ?? "",
                      folder: shortenHome(row?.cwd ?? agent?.cwd ?? launchersHome, launchersHome) || "~",
                      go: () => {
                        // Close first: the launch navigates into the new pane, and a sheet still up
                        // while the route changes under it would have to be dismissed on the screen
                        // you just arrived at (same order the deleted LaunchSheet used).
                        closeDrawer();
                        // Beside THIS pane — the switcher's launch always opens a tab in this pane's
                        // Space, on this pane's own host (server.ts resolves `paneId` there).
                        void launch(command, paneId, row?.kind === "agent" ? row.harness : undefined);
                      },
                    });
                  }
            }
            launching={launching}
            launchRefusal={hostBlock}
            launchOpen={openForCount(dash.prefs.launchOpen, launchers.length)}
            onLaunchOpenChange={dash.setLaunchOpen}
            // Place or activity (ADR 0071), the operator's own standing choice, stored per device
            // beside the two folds above. The sheet's toggle and the Settings row write this same
            // value, so a person who taps it here finds it there.
            order={dash.prefs.paneOrder}
            onOrderChange={dash.setPaneOrder}
            className="px-0 py-1"
            // The filter field sticks under the sheet's own sticky head, across the panel's width.
            filterClassName={SHEET_BODY_STICKY}
          />
        </BottomSheet>

        {/* The belt's ⚙ — how this pane is DRAWN, which body and how that body reads.
            A sheet and no longer the in-flow ComposerDock it rode until 2026-09-30. The dock took
            its height out of the mirror, so opening the settings moved the thing you had opened them
            to look at, and the two row lists are different lengths, so switching bodies moved it
            again. This covers instead of pushing, and nothing above it shifts by a pixel.
            Mounted HERE and not in the composer, for the reason the pane-menu sheet below states:
            a BottomSheet is a plain `fixed inset-0` element with no portal, so it is positioned by
            the nearest transformed ancestor, and the composer sits inside an animating Collapse. */}
        <BottomSheet
          open={drawer === "display"}
          onClose={closeDrawer}
          title={t("composer.controls.display")}
        >
          <DisplayPrefsContent
            prefs={prefs}
            mirrorNative={mirrorNative}
            setMirrorNative={setMirrorNative}
            setWrap={setWrap}
            stepFontSize={stepFontSize}
            setRawTerminal={setRawTerminal}
            setTapToFocus={setTapToFocus}
            setExpandClippedReply={setExpandClippedReply}
            setStretchText={setStretchText}
            // THE BODY SWITCH, second door. The ⋮ menu writes the same value; this is the one an
            // operator opens to change how a pane LOOKS, which is the question it answers. `chosen`
            // and `showing` are both passed because they differ on a pane with no journal, and the
            // sheet draws rows for what is on screen, not for what was picked.
            paneView={{
              chosen: agentView.aside ?? dash.prefs.paneView,
              showing: chatShown ? "chat" : "terminal",
              // With a view on, Terminal and Chat are a look for this session, never a device preference.
              onChange: paneViewChange,
              agentView: agentView.on && agentView.label !== undefined ? { label: agentView.label, selected: agentView.showing, onPick: () => agentView.setAside(null) } : undefined,
              note: chatNote,
              terminalOffered: !gridless,
              showToolCalls: dash.prefs.showToolCalls,
              setShowToolCalls: dash.setShowToolCalls,
              showCompactions: dash.prefs.showCompactions,
              setShowCompactions: dash.setShowCompactions,
              chatFontSize: prefs.chatFontSize,
              stepChatFontSize,
            }}
          />
        </BottomSheet>

        {/* The pane menu the header's ⋮ opens — the SAME sheet the pane pill opens, given the two
            read rows the strip can't offer (see its props). Mounted HERE, a sibling of the switcher
            sheet, and deliberately NOT inside the header slot that triggers it: the sheet is a
            plain `fixed inset-0` element with no portal (ui/sheet.tsx — "no Radix, no portals"), so
            it is positioned by the nearest transformed/filtered ancestor and stacks within the
            nearest stacking context. The header is `sticky z-20` and animates; a sheet mounted inside
            it would be laid out and z-ordered against the header rather than the viewport.

            FOCUS, for the find row specifically: the row calls `onClose()` and then `openFind()` in
            one React event, so a single commit unmounts the sheet and renders the FindBar into the
            header's `override`. React runs the unmounting tree's effect cleanups before the mounting
            tree's effects, so BottomSheet's focus-restore fires first — and it aims at the ⋮ button,
            which the override has just removed from the document, so it is a no-op on a detached
            node. FindBar's own mount effect then focuses the input and pops the keyboard. Verified in
            agent-chat.test.tsx rather than reasoned about, because the ordering is the whole
            argument. */}
        {/* The rule behind the header chip's number: its source, the date it was last checked, and on a
            peer's pane the sentence that says why the source is not quoted. A reading, with no control
            in it — the only lever is `cache-rules.toml` on the machine that computed the number. */}
        <CacheSheet
          open={cacheSheetOpen}
          onClose={() => setCacheSheetOpen(false)}
          cache={agent?.cache}
          host={agent?.host}
        />
        <PaneActionsSheet
          open={drawer === "paneMenu"}
          focusFirstRow={paneMenuByKey}
          onClose={closeDrawer}
          anchor={paneMenuFrom}
          pane={agent ?? null}
          scope={scope}
          readOnly={readOnly}
          savedCopy={savedCopyWrites}
          // The pane you have open: the table gives it no Mark as unseen, since opening a pane marks it seen.
          row="open-pane"
          paneOpen
          onRenamed={() => revalidator.revalidate()}
          onClosed={(id) => (id === paneId ? closeCurrentPane() : revalidator.revalidate())}
          // Find searches the MIRROR, and highlights its hits there. In chat mode the mirror is
          // not on screen, so the row would open a bar over a surface with nothing to show —
          // withheld, the way the sheet withholds every row it was given nothing for.
          onFind={display && !chatShown && !agentView.showing ? openFind : undefined}
          // No History row on a pane with no screen (M53 spec 12): the conversation list on the dashboard is
          // the program's history, a tap away on the back arrow. `/pane/:id/history` stays reachable by URL.
          onHistory={!gridless && historyAvailable ? () => nav.down(historyPath(paneId, scope)) : undefined}
          // Copy the buffered output — gated on there being output AND a clipboard to write to (absent
          // over plain HTTP), so the row hides where it could only fail, the way find hides with no
          // output. Same read-row family as find and history.
          onCopyOutput={display && canCopyOutput ? copyOutput : undefined}
          // ZEN'S ONE ENTRY POINT, and the absence of this callback IS the gate — the sheet hides a
          // row it was given nothing for, exactly as it does for find and history. Gated twice: the
          // Settings toggle decides whether this phone offers zen at all, and `display` keeps it off
          // a pane with nothing to look at, the way find is gated.
          //
          // It lives in the sheet rather than as a second header button because this header states
          // its own budget: one Leave (the Collie mark) + one flexible Identity + at most two
          // Actions, and the row already spent its Action slot on the ⋮ when find and history moved
          // in here. A third icon would take that width back off the pane name, which is the one
          // flexible element the budget protects. Zen is also the same FAMILY as the two rows it
          // joins — "look at the output differently" — so the menu it belongs in already existed.
          onZen={zenAvailable && display ? enterZen : undefined}
          // The settings row, opened from the ⋮ for the reason zen is: the header's Action slot is
          // already spent. It hands over to the sheet below in one React event, so the actions sheet
          // unmounts in the same commit the settings sheet mounts.
          // On a pane with no screen only for its Recent sends: the cache switch is not drawn there, because a
          // program has no prompt cache to warn about (M56 spec 14).
          onSettings={gridless && !programReceipts ? undefined : () => setDrawer("paneSettings")}
          // The pane's walky talky messages (M62), a read row with the others. A member's pane too: the
          // lead forwards its list from that member's own log (CREW_PROTOCOL.md §21).
          // Report a problem (ADR 0123): this machine's panes only, since the bridge reads no member's pane yet.
          onReport={isLead(scope) ? () => openReport({ paneId, scope }) : undefined}
          onMessages={
            messagesSheet
              ? () => {
                  setWalkyFocus(null);
                  setDrawer("messages");
                }
              : undefined
          }
          // A durable conversation: the writes only, and Close names what it closes.
          conversation={gridless}
          openInRename={renameOnOpen}
          armCloseOnOpen={armCloseOnOpen}
          // THE BODY SWITCH. `chatNote` is why this pane keeps the terminal when it does. One
          // standing per-device value, written here and nowhere else.
          // No Terminal row on a pane with no screen: Chat is its only view.
          paneView={gridless ? undefined : (agentView.aside ?? dash.prefs.paneView)}
          onPaneViewChange={gridless ? undefined : paneViewChange}
          paneViewNote={chatNote}
          // Agent views: the way back to the one on, and a switch per trick, a write behind the gates the
          // WalkyTalky switch rides.
          agentViews={
            agentView.available
              ? {
                  rows: agentView.rows,
                  label: agentView.label,
                  on: agentView.on,
                  showing: agentView.showing,
                  onShow: () => agentView.setAside(null),
                  onSwitch: !readOnly && !savedCopyWrites && hostBlock === undefined && !gone ? agentView.setOn : undefined,
                }
              : undefined
          }
          // Pin to top / Unpin, the last read row (ADR 0070). No `onPinChange`: the Pinned group is
          // on the dashboard and in the switcher, not on this screen, so the sheet says it in a toast.
          herd={herd}
          onBranchOff={
            branchOffOffered
              ? () => nav.down(newPath({ machine: scope?.host, pane: paneId, session: scope?.session }))
              : undefined
          }
        />
        {/* What a hold (or the ⋯) on a Chat block offers: Pin or Unpin, and Copy text (M90). */}
        <BlockActionsSheet
          item={blockActions}
          pinned={blockActions !== null && messagePins.pinned.has(blockActions.id)}
          pinning={blockActions !== null && messagePins.pinned.get(blockActions.id) === ""}
          onClose={() => setBlockActions(null)}
          onPin={pinBlock}
          onUnpin={unpinBlock}
        />
        {/* The pane's walky talky messages (M62). Reply hands the sender to the composer, which sends through
            the bridge's walky route with `replyTo`; the sheet itself sends nothing. A reply is a write, so a
            read-only device, a saved copy, a quiet machine and a pane that is gone get the list without the button. */}
        <WalkyPanesProvider value={walkyPanes}>
        <WalkySheet
          open={drawer === "messages"}
          onClose={closeDrawer}
          canReply={!readOnly && !savedCopyWrites && hostBlock === undefined && !gone}
          focusId={walkyFocus}
          self={walkySelf}
          // The two take-backs of a held message (M62 spec 03). The routes answer per target; the list
          // is read again at once so the row's own receipt shows the end of the hold.
          onCancel={async (row) => {
            try {
              const results = await cancelWalky(row.id);
              revalidator.revalidate();
              return takeBackNote(results);
            } catch (thrown) {
              return t("walky.sheet.takeBackFailed", { error: describeThrownError(thrown) });
            }
          }}
          onDrop={async (row) => {
            try {
              const results = await dropWalky(paneId, row.id, scope);
              revalidator.revalidate();
              return takeBackNote(results);
            } catch (thrown) {
              return t("walky.sheet.takeBackFailed", { error: describeThrownError(thrown) });
            }
          }}
          linked={deliverOffered}
          onDeliverNow={deliverOffered ? onDeliverNow : undefined}
          // The session's walky talky switch (M89 spec 04): a write, behind the gates Reply rides, on an agent pane only.
          walkyOff={agent?.walkyOff === true}
          onWalkyOff={
            !readOnly && !savedCopyWrites && hostBlock === undefined && !gone && agent !== undefined && agent.kind !== "shell"
              ? async (off) => {
                  try {
                    await setWalkyOff(paneId, off, scope);
                    revalidator.revalidate();
                    return null;
                  } catch (thrown) {
                    return t("walky.off.failed", { error: describeThrownError(thrown) });
                  }
                }
              : undefined
          }
          onReply={(row) => {
            closeDrawer();
            if (row.from.address === null) return;
            composerRef.current?.startMessage({ to: row.from.address, replyTo: row.id, label: row.from.label });
          }}
        />
        </WalkyPanesProvider>
        {/* This pane's own settings — one switch today, the prompt-cache warning (ADR 0042). Scoped to
            the PANE's machine, because `?host=` there names where the pane lives; the preference itself
            lands on the collie this phone is talking to, which is the only one that can push. */}
        <PaneSettingsSheet
          open={drawer === "paneSettings"}
          onClose={closeDrawer}
          paneId={paneId}
          scope={scope}
          hooks={agent?.hooks}
          program={gridless}
          // Change login (M101) for the profile this session runs in: this machine's panes only, on a
          // device that may write, never a program. The row itself shows only when a profile's list names this pane.
          changeLogin={
            agent && agent.kind !== "shell" && !readOnly && !gridless && isLead(scope)
              ? {
                  harness: agent.agent,
                  onOpen: (accountId) => {
                    closeDrawer();
                    nav.down(changeLoginPath(accountId, scope));
                  },
                }
              : undefined
          }
          // The header's name tap lands here, so the row that edits the name is here too. It hands
          // over to the ⋮ sheet's rename view in one event. Hidden where that view cannot save: a
          // read-only device, an unreachable machine, a multiplexer with no rename.
          onRename={
            agent && !readOnly && hostBlock === undefined && canRenamePane.capable
              ? () => {
                  setRenameOnOpen(true);
                  setDrawer("paneMenu");
                }
              : undefined
          }
        />
        {/* "Start without prompts?" for a Launch row that skips permission prompts. */}
        {noPromptsSheet}
        {/* The tab bar "+"'s New tab sheet (M91). */}
        {plus.sheet}
        {/* The output, zoomed (`/pane/:id/zoom`). Mounted here, a sibling of the sheets, for their
            reason: it is a `fixed` element with no portal, so it must not sit inside the animating
            Collapse or the sticky header. It reads the LIVE text, not the mirror's frozen `display`:
            a reader who scrolled the mirror up still gets the pane as it is now. The grammars do not
            run there, so a dialog the dock lifted reads in place as the rows it was. */}
        {zoom?.open && !gridless && (
          <OutputZoom
            text={text}
            logicalText={logicalText}
            fontSize={prefs.fontSize}
            agent={agent?.agent}
            nativeMirror={mirrorOverride}
            face={mirrorFace}
            title={name}
            hand={handOf(prefs)}
            onClose={zoom.onClose}
          />
        )}
      </div>
    </CompactStripLabels>
  );
}
