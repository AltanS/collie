import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { ChangeEvent, ClipboardEvent, CSSProperties, FocusEvent, MouseEvent, ReactNode } from "react";
import { useRevalidator } from "react-router";

import { StatusDot } from "@/components/status-badge";
import { applyDraftFontSize, fontStack, inputFocusZoomsPage, reportOfferOf, sentSuggestionsOf } from "@/hooks/use-display-prefs";
import type { DisplayPrefs, Hand } from "@/hooks/use-display-prefs";
import { usePendingConfirm } from "@/hooks/use-pending-confirm";
import { useDirectTyping } from "@/hooks/use-direct-typing";
import { usePaneKeySink } from "@/hooks/use-shortcut-handler";
import { useLocale } from "@/hooks/use-locale";
import { useKeyboardOpen } from "@/hooks/use-keyboard";
import { enterKeyAnswer } from "@/lib/enter-key";
import { setEnterSends, useEnterSendsChoice } from "@/lib/enter-sends-store";
import { t as translate, tn as translatePlural } from "@/lib/i18n";
import { serverSkewMs } from "@/lib/server-clock";
import { holdsMask } from "@/lib/masked-text";
import { clearStatus, currentStatus, setStatus } from "@/lib/status";
import { buzz } from "@/lib/haptics";
import { stampSend } from "@/lib/poll-intent";
import { useBusyWhile } from "@/lib/busy";
import { shortcutTarget } from "@/lib/shortcuts/target";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TOOLBAR_TAP_TARGET } from "@/components/ui/tap-target";
import { ChatInput } from "@/components/ui/chat/chat-input";
import { NavTray } from "@/components/nav-tray";
import { KeyBoardEditor } from "@/components/key-board-editor";
import { CommandPalette, useClaudeCommands } from "@/components/command-palette";
import { SentSheet } from "@/components/sent-sheet";
import { SuggestionStrip } from "@/components/suggestion-strip";
import { useFileSuggestions } from "@/hooks/use-file-suggestions";
import { useSentSuggestions } from "@/hooks/use-sent-suggestions";
import { applyFileSuggestion, findAtToken, type FileSuggestion } from "@/lib/file-suggest";
import { QuickActionsContent } from "@/components/quick-actions";
import { ActionsRow, type BeltMark, type GeneralAction } from "@/components/actions-row";
import { SectionLabel } from "@/components/ui/section-label";
import { Collapse } from "@/components/ui/collapse";
import { BottomSheet } from "@/components/ui/sheet";
import { SendOfferStrip } from "@/components/send-offer-strip";
import { offerDraft, opensAsModal, SendOfferModal, type OfferDraft } from "@/components/send-offer-modal";
import { HeldCard, drawnHeldRows, type HeldAction } from "@/components/composer-held";
import { offerMode, overridePasses, type SendNote } from "@/lib/send-protocol";
import { continuesTakenOver, isSameDraft } from "@/lib/same-draft";
import { SecretField } from "@/components/secret-field";
import { modeFor, sendText, unansweredSubmit } from "@/lib/reply-action";
import { viewRefusalKey, type ViewRequestNote } from "@/lib/agent-view/reader";
import { fieldLocked, sendSlot, unreachable, type SendSlot } from "@/lib/send-slot";
import { wayOut } from "@/lib/way-out";
import { askOf, type Surface } from "@/lib/surface/surface";
import { parseAnsi } from "@/lib/ansi";
import { splitLines, type StyledLine } from "@/lib/blocks";
import { detectNoEchoPrompt } from "@/lib/no-echo";
import type { HeldRow, SendMode, SendOffer, SendRequestBody, SendWhen } from "@/lib/surface/send";
import { Notice, NOTICE_ACTION } from "@/components/ui/notice";
import { ActionRow } from "@/components/action-sheet-rows";
import { AnchoredMenu } from "@/components/ui/anchored-menu";
import { WalkyAimStrip, WalkyHeldStrip, WalkyNoteStrip } from "@/components/walky-composer-strip";
import { WalkyIcon } from "@/components/walky-icon";
import { slideOut, useFlip } from "@/hooks/use-flip";
import { addPending, dropPending, handOverPending, setPendingState } from "@/lib/durable-pending";
import { ExpandedEditor } from "@/components/composer-expanded";
import { useVisibleHeight } from "@/hooks/use-visible-height";
import { DRAFT_LINE_HEIGHT, draftCapPx, pastDraftCap } from "@/lib/draft-cap";
import { useLongPress } from "@/hooks/use-long-press";
import { useWalkyComposer, type WalkyAim } from "@/hooks/use-walky-composer";
import type { DeliverNow } from "@/lib/walky";
import * as api from "@/lib/api";
import { describeApiError, describeThrownError } from "@/lib/api-error-message";
import { commandsFor, suggestCommands, type AgentCommand } from "@/lib/agent-commands";
import { useMuxCapability, useMuxUnsupportedKeys } from "@/lib/mux-capability";
import { useOperatorCommands, useOperatorKeys, useUploadCapability } from "@/lib/operator-config";
import {
  acceptAttribute,
  attachmentKind,
  composeLine,
  expandAttachmentInText,
  insertMarker,
  isCollapsiblePaste,
  limitMb,
  markerFor,
  markerMissing,
  nextMarkerNumber,
  offersFiles,
  pasteLineCount,
  pastePreviewName,
  PHOTO_ACCEPT,
  rejectAttachment,
  removeMarker,
  uploadLimits,
} from "@/lib/attachments";
import { ctrlPresetsFor } from "@/lib/operator-keys";
import { useKeyBoard } from "@/lib/key-board-store";
import { isDestructiveInput } from "@/lib/destructive";
import { asksSendAgain, forgetUnknownSend, rememberUnknownSend, SEND_AGAIN_CONFIRM_DELAY_MS, sendAgainId, sentForm } from "@/lib/send-again";
import { useHostLabel } from "@/components/crew-provider";
import { fitsDraftStore, loadDraftEntry, loadPutBack, saveDraft, savePutBack, type PutBackItem } from "@/lib/drafts";
import { mergedDraft } from "@/lib/dequeue-words";
import { clearIntent, clearIntentIfDraftChanged, loadIntent, saveIntent } from "@/lib/send-intent";
import type { IntentId } from "@/lib/durable-control";
import { wipeDevice } from "@/lib/wipe";
import { AttachmentChip, type ComposerAttachment } from "@/components/attachment-chip";
import { ImageEditor } from "@/components/image-editor";
import {
  canvasAvailable,
  isEditableImage,
  sameEditTarget,
  type EditTarget,
} from "@/lib/image-edit";
import { useHoldReload } from "@/lib/reload-guard";
import { isSelfEcho, normalizeDraft } from "@/hooks/use-terminal-draft";
import { adapterFor } from "@/lib/harness";
import { useLive } from "@/lib/liveness";
import { useCatchingUp, useLocked } from "@/lib/idle";
import { ClearNotice, OfflineDraftNote, TerminalDraftPreview, TerminalOnlyDraft } from "@/components/terminal-draft-preview";
import { ReportCard } from "@/components/report-card";
import { SEND_SLOW_MS, SendToast, useHeldThroughExit, useSendToastFade } from "@/components/send-toast";
import { textToKeySequence } from "@/lib/key-queue";
import { isLead, paneScopeKey, scopeKey, type Scope } from "@/lib/scope";
import { closeTrouble, noteSend, openReport, streakIds, useTroubleOffer } from "@/lib/report/store";
import { takeBeltIntent } from "@/lib/belt-intent";
import type { PaneJob, PaneMention, PaneSubagent, PaneTodo, PinRow } from "@/lib/types";
import { AgentsSheet, subagentName } from "@/components/agents-sheet";
import { JobsSheet } from "@/components/jobs-sheet";
import { PinsSheet } from "@/components/pins-sheet";
import { SubagentSheetCtx, type SubagentTarget } from "@/components/chat-cards";
import { DirectTypingStrip } from "@/components/direct-typing-strip";
import { VoiceTakeover } from "@/components/voice-takeover";
import { usePhoneEngineUse } from "@/hooks/use-phone-engine";
import { useSttRecorder } from "@/hooks/use-stt-recorder";
import { useHandsFree, useSttCapability } from "@/lib/stt";
import { NoEchoNotice } from "@/components/no-echo-notice";
import type { TranscriptEntry } from "@/lib/types";
import { findUnknownSendMatch, type UnknownSend } from "@/lib/unknown-send";
import { clearNotice, phoneRefusal, readingRefusal, RefusalActions, refusalKey, SendRefusalNotice, stepLabel, stopNotice, type SendRefusal } from "@/components/send-notice";
import { mintRequestId } from "@/lib/worktree-name";
import { Icon } from "@/components/icons/icon";
import type { ArrivedAnswer, CannotTellFacts } from "@/components/cannot-tell-card";

/** The status line a verified send leaves, by where the text went. */
const STATUS_KEY = {
  sent: "composer.status.sent",
  queued: "composer.protocol.queued",
  held: "composer.protocol.held",
  steered: "composer.steer.steered",
  queuedInstead: "composer.steer.queuedInstead",
} as const;

/** What a cleared reading tells the status line; a steer the harness queued says so (M69). */
/**
 * The sentence the notice says, where the answer's own note is not the whole story: a returned draft,
 * an override typed after words already in the agent's box (`draftSeen`), and an override the screen
 * moved under, which comes back armed on the screen now (M102 spec 12).
 */
function refusalSentence(
  sentence: string,
  facts: { returnedDraft: boolean; note: SendNote; draftSeen: boolean; overrideMoved: boolean; alreadyTyped: boolean },
): string {
  if (facts.returnedDraft && facts.note === "draft") return translate("composer.protocol.draftIsReturned");
  // The box already held this text: nothing typed again, no key (spec 12, the lead's decision 2026-11-17).
  if (facts.alreadyTyped) return translate("composer.protocol.alreadyTyped");
  if (facts.note === "overrideTyped" && facts.draftSeen) return translate("composer.protocol.overrideTypedDraft");
  if (facts.overrideMoved) return translate("composer.protocol.overrideMoved");
  return sentence;
}

function verifiedNote(note: SendNote, when: SendWhen | undefined): keyof typeof STATUS_KEY {
  if (note === "steered" || note === "held") return note;
  if (note === "queued") return when === "steer" ? "queuedInstead" : "queued";
  return "sent";
}

export interface ComposerHandle {
  /** Focus the input and put the caret at the end — used by the mirror-tap-to-focus in AgentChat. */
  focusInput: () => void;
  /**
   * Open the box for a message to another session (M62): the Reply of the pane's Messages sheet. The
   * strip above the box names the target, and Send posts through `POST /api/walky` with `replyTo`,
   * until the person turns it off or the message leaves.
   */
  startMessage: (aim: WalkyAim) => void;
  /**
   * Send a tap in the agent view on screen through this composer's own send path (`send`): the same Send
   * Protocol request with its request id and the same refusal notice at the thumb. The request carries
   * the view's key, the screen's rev and the control and no text: the bridge builds the line from its own
   * stored screen (agent views SECURITY rule 2). Answers how it ended (components/agent-view-screen.tsx).
   */
  sendViewTap: (tap: ViewTap) => Promise<ViewSendResult>;
  /** The unread card's caps (M102 spec 03): keys through the Keys pad's own road, with its receipt. */
  padKeys: (keys: string[]) => Promise<boolean>;
  /** The unread card's "Send past this screen": the Keys drawer goes, the field takes the focus, one send past the screen is armed. */
  typeAnyway: () => void;
  /**
   * The "cannot tell" card's "It arrived" (M102 spec 04): marks the unknown send `arrived` on the bridge, then clears the
   * kept draft through the belt's own clear (so "Undo clear" shows) and ends the card. Resolves false when the bridge
   * could not record it, and nothing else changes.
   */
  markArrived: () => Promise<ArrivedAnswer>;
  /** The "cannot tell" card's Close after a final answer to "It arrived": the question ends; nothing is sent or cleared. */
  closeCannotTell: () => void;
  /**
   * The "cannot tell" card's second button: Send again (a new request through the whole Send Protocol, no "Send it
   * again?" asked on top), or for a sign-in code Enter it again (the field opens empty, nothing is restored).
   */
  answerAgain: () => void;
  /**
   * Send a text again as a new send from this composer (M102 spec 04, the queued card's Send again): a new request id
   * through the Send Protocol, never a draft, so the box keeps whatever the person is typing. Resolves true when it went.
   */
  sendLine: (line: string) => Promise<boolean>;
  /**
   * Whether a `sendLine` could start now (the M102 review, G): false raises the composer's notice with the reason and
   * sends nothing, so a caller that would drop something first (the queued card) keeps it.
   */
  lineCanStart: () => boolean;
  /**
   * Keep a text the composer could not start (the M102 review 2, G): the queued card's Send again dropped its card, and
   * then the composer refused. It takes the calm send's road for a text that did not go (M104): into an empty box, or,
   * when the box holds a draft, onto the Put back notice, never merged into the draft (the M102 review 3). Nothing
   * sends it by itself.
   */
  keepLine: (line: string) => void;
  /**
   * Take a message that has not gone out back into this box (ADR 0122, the 2026-11-22 addendum): Edit on the
   * chat's waiting card or on the "Back in the box" card. The text goes in first, then one newline, then the
   * draft the box already held, so nothing is dropped; the caret goes to the end. Where the box cannot take
   * it (a sign-in code field, a prompt that does not echo, an open Undo window from the belt's X), the text
   * goes onto the Put back notice instead, as `keepLine`'s does. Nothing sends it by itself.
   */
  takeIn: (text: string) => void;
  /**
   * Put `text` in the draft and focus the input, with the caret at the end: the agent's suggested prompts
   * (ADR 0200). An empty draft becomes `text`; any other draft gets it appended after one space, so what the
   * person had begun is kept. The rule every client follows (docs/api.md). It never sends, and it disarms
   * "Type into terminal" rather than typing through it.
   */
  insertDraft: (text: string) => void;
}

/** A tap in an agent view: the screen's rev and the control path the bridge reads, and the words it names (display only). */
export interface ViewTap {
  readonly rev: number;
  readonly control: string;
  /** What the tap names on the screen the phone holds (`tapped "<label>"`), for the view's receipt while it is in flight. Never sent. */
  readonly words: string;
  /** What the tap answered on that screen (`tapAbout`: the question or the title), for the receipt. Never sent. */
  readonly about: string | null;
}

/** How a send from an agent view ended. */
export interface ViewSendResult {
  /** The bridge took it. */
  readonly sent: boolean;
  /** The exact text the bridge typed (its answer's `view.line`), or null. */
  readonly line: string | null;
  /** The bridge's refusal code before the Send Protocol (`stale_view`, `busy`...), or null. */
  readonly code: string | null;
}

/** The last send from this composer, for Send again. A sign-in code names no text: it is never kept. */
type LastSend = { readonly secret: false; readonly value: string; readonly isDraft: boolean } | { readonly secret: true };
const SECRET_SEND: LastSend = { secret: true };

/**
 * A sent text the box let go of at the tap (M104): what the box held (text and chips) and whose box it was. It goes
 * back into that box on any end that is not a success, or waits beside the notice (Put back, stored with the pane's
 * draft in lib/drafts.ts) when the box holds a new text or an open Undo window by then. `intent` is the request id a lost answer left, so a text put back sends again under that id.
 */
interface SentBack {
  readonly draft: string;
  readonly chips: readonly ComposerAttachment[];
  readonly pane: string;
  readonly scope: Scope | undefined;
  readonly line: string;
  readonly intent?: IntentId;
}

/** A stored Put back item's request id, as the optional field of a {@link SentBack} (never an `intent: undefined`). */
function intentOf(item: PutBackItem): { intent?: IntentId } {
  return item.intent === undefined ? {} : { intent: item.intent };
}

/** A box send in flight (M104): its text, and its line in Chat (`row`), which a pane with no thread does not get. */
interface CalmSend extends SentBack {
  readonly row: { readonly key: string; readonly id: string } | null;
}

interface ComposerProps {
  paneId: string;
  /** The pane's current session instance (`AgentView.instance`). "Send as message" addresses it. */
  instance?: string | undefined;
  /**
   * The pane's input surface as the bridge last read it (M56 spec 06): what owns the agent's keyboard.
   * The Send slot is a pure function of this and the three facts below (`lib/send-slot.ts`). The
   * caller turns a fact it knows before any read into `composer: unreachable` (a machine the lead
   * cannot reach, a bridge whose Send Protocol is off), and names the reason in `unreachableNote`.
   */
  surface: Surface;
  /**
   * A launch this phone started has not shown its first screen to the bridge yet: the draft stays
   * editable and on the phone, and nothing sends it. The keys and Send anyway stay as they are.
   */
  starting?: boolean;
  /** Why the box cannot be reached, for the placeholder, when `surface.composer` is `unreachable`. */
  unreachableNote?: string;
  /** Which machine + which named session the pane lives in — scopes every write to the right Herdr. */
  scope?: Scope;
  /** The pane's agent name — drives the slash-command palette and the reply-vs-shell placeholder. */
  agent: string | undefined | null;
  /**
   * The pane's profile has a steer key and the pane is a trusted screen pane (`AgentView.canSteer`,
   * M69). While the turn runs, the Send button's long-press menu then offers "Steer". Absent or false:
   * the menu has no such row, whatever the harness is.
   */
  canSteer?: boolean | undefined;
  /**
   * The pane's Chat holds a returned queued card (ADR 0122): a Stop put a queued message back in the
   * box. A send refused `draft_present` then points at that card instead of at an unseen draft.
   */
  returnedDraft?: boolean;
  /** True for a bare shell pane — tweaks the placeholder copy. */
  isShell: boolean;
  /** The pane's folder, absolute. Sent (M61) lists "This folder" with it; absent, it offers the machine only. */
  cwd?: string | undefined;
  /** The pane's folder relative to the Files root (ADR 0150), when known on the pane view. */
  filesDir?: string | null | undefined;
  /**
   * The pane's harness form of a file reference, off the pane row (ADR 0203). The `@` strip offers files only
   * with it, and a tap writes the path in that form. Absent: no strip, whatever is typed.
   */
  mention?: PaneMention | undefined;
  /**
   * Called with true while the strip over the box shows a typed token's chips (files for `@`, commands for `/`
   * or `$`), and with false when it closes (ADR 0203: the strip belongs to the token under the caret, and the
   * suggested-prompt chips stand down while it shows).
   */
  onTokenStrip?: ((open: boolean) => void) | undefined;
  /* NO `status` AND NO `stale` HERE ANY MORE. The composer took the pane's state as a prop for one
     reason: the status band above the controls row drew it as a word. That band is gone (see the
     long note at the row below), the word went with it rather than moving, and the state is the
     pane header's and the dashboard's to state. A composer that knows what the pane is DOING is a
     composer that will be asked to draw it again; it does not know any more. */
  /** Pane is gone (no agent) — locks the composer with a distinct placeholder. */
  gone: boolean;
  /** This device isn't authorised to type — locks the composer with a distinct placeholder. */
  readOnly: boolean;
  /**
   * The soft keyboard is up, so this dock is standing on it rather than on the screen's own bottom
   * edge. Read ONCE by the pane (agent-chat.tsx, `composing`) and passed down — never re-derived
   * here, or the boundary animates out of step with the two rows above that read the same fact.
   *
   * All it changes in this file is the bottom pad. `env(safe-area-inset-bottom)` reserves room for
   * the home indicator, and the keyboard is already covering the home indicator: while it is up the
   * inset is a second reservation for the same strip of glass, ~24px of it, paid at the exact moment
   * the screen has none to give. The `0.5rem` of real breathing room stays, in both states.
   */
  composing?: boolean;
  /**
   * The belt draws Stop (M68 spec 02): the bridge says a key exists (`stopFor`, lib/harness-bar.ts,
   * decided by the pane). The turn only decides whether it is live or dimmed. Absent or false and no
   * Stop is drawn.
   */
  stopOffered?: boolean;
  /** The "Answer the dialog" word's tap: scroll to the dialog card and focus its first button. It sends
   * no text and no key. The same tap is the control of a refusal notice whose screen holds an ask or
   * an overlay Collie cannot read. */
  onAnswerDialog?: () => boolean | void;
  /** A dialog card stands in the card dock. A refusal notice offers "Answer the dialog" only then: an
   *  unreadable screen with no card has nothing to go to (the 2026-10-16 field case). */
  dialogCard?: boolean;
  /** Latest pane text — clears the pending-send preview once the mirror echoes the send back. */
  text: string;
  /** A user draft stranded on the terminal's "❯" input line (extractInputDraft), STABILISED across
   * polls (useStableTerminalDraft) — non-null only once the same text has held for ~1.5s. Gates the
   * APPEARANCE of the read-only draft preview, so a one-poll blip or an in-flight send never flashes it. */
  terminalDraft: string | null;
  /** Defined when the shared ruled-frame policy applies. The value reports draft occupancy. */
  ruledDraft?: boolean | undefined;
  /** The SAME draft, but the RAW per-poll value (pre-stabilisation). Once the preview is showing, its
   * text tracks this live so host typing streams into it, and it unmounts the preview when it goes
   * null. Never written into the input, and never swept by the phone: since M56 spec 06 the bridge
   * refuses a send onto a draft (`draft_present`) and offers Add, Replace or Cancel. */
  rawTerminalDraft: string | null;
  /** Mirror display prefs — the mirror (in AgentChat) reads the same single instance, so they're
   * threaded through rather than each calling useDisplayPrefs. Only the DRAFT field's own size and
   * the terminal face are read here; the rows that write any of this moved to AgentChat's ⚙ sheet. */
  prefs: DisplayPrefs;
  /**
   * The ⚙ on the belt, whose sheet AgentChat owns and mounts.
   *
   * The button stays here because it is one of four on one row and the row is this file's. The
   * PANEL moved out: a sheet is a `fixed inset-0` element with no portal, so it must not be mounted
   * inside the composer's animated, sticky ancestry (see the note beside the pane-menu sheet in
   * agent-chat.tsx).
   */
  display: { open: boolean; onToggle: () => void };
  /** Snap the mirror to the live tail (follow + revalidate + scroll) after a successful send. */
  onSent: () => void;
  /** A raw key reached the pane: the Keys board, Type mode or a prompt button that hands keys to the tray. */
  onKeysSent?: () => void;
  /**
   * Opens the pane's Messages sheet (M62 spec 03): where the held mark above the box takes a tap. Absent
   * where the pane has no sheet, and then no mark is drawn.
   */
  onOpenMessages?: (() => void) | undefined;
  /** Whether this session has the data transport (the pane read's `linked`). Deliver now on the held mark needs it. */
  walkyLinked?: boolean | undefined;
  /** Deliver now (the seam, `DeliverNow`). Absent: the mark has no button. */
  onDeliverNow?: DeliverNow | undefined;
  /**
   * The pane's held sends from the snapshot (M56 spec 15), oldest first: a send the harness could not
   * take mid-turn, kept by the bridge and sent when the pane reads free. One queued row each, above the box,
   * except a WalkyTalky message's row (its `walky` field): the held mark and the Messages sheet carry that.
   */
  held?: readonly HeldRow[] | undefined;
  /**
   * The pane's live screen, the rows AgentChat already parsed. A held row that waited two minutes draws it
   * under its label, so the person can look before tapping Send it now (M102 spec 12). Absent: no screen box.
   */
  heldScreen?: { lines: StyledLine[]; wrap: boolean } | undefined;
  /**
   * The Chat window's journal turns, as AgentChat already read them. Their one job here is settling
   * a send that ended `unknown` (#511, `lib/unknown-send.ts`): when the sent text lands as a new
   * user turn, the kept draft and its notice retire as sent. Absent or empty until Chat is read —
   * then nothing retires, which is the safe side.
   */
  chatEntries?: readonly TranscriptEntry[] | undefined;

  /**
   * The pane switcher, in two pieces: a Switch pill pinned at the actions belt's right end
   * (`onClick`, the tap) and the belt itself as a drag surface (`ref`, the finger-tracked pull).
   * Threaded straight through to {@link import("@/components/actions-row").ActionsRow} — this file
   * decides nothing about either and draws none of it.
   *
   * Absent, rather than flagged off: the pane passes nothing here when there is nowhere to switch
   * to.
   */
  pullHandle?: {
    ref?: (node: HTMLElement | null) => void;
    onClick: () => void;
    label: string;
    open?: boolean;
    /** Another pane needs you: the switcher mark wears a red dot. */
    alert?: boolean;
  };

  /**
   * Where the floating cards go (ADR 0061): an absolutely positioned box the pane view keeps at the
   * bottom edge of the mirror, above the card dock and the belt. The terminal-draft notice (or the
   * offline note) and the held-send card are portalled into it, so they cover terminal text and never
   * take a row of the composer's own flow. Absent (a composer mounted alone, as in its tests), they
   * float above the composer itself.
   */
  draftNoticeSlot?: HTMLElement | null;

  /**
   * The pane's reading area (the mirror or the Chat stream). The fullscreen editor takes its left edge
   * and width, so a wide layout covers only this pane's column (components/composer-expanded.tsx).
   * Absent, the open box shows no Expand button: a composer mounted alone has no pane to cover.
   */
  expandArea?: HTMLElement | null;

  /** EXPERIMENT (operator, 2026-09-23): the Changes pill on the belt's pinned block, beside the
   *  switcher mark (actions-row.tsx's `changes`). Absent when the pane reports no folder. */
  changesPill?: { onClick: () => void; label: string };

  /** The output, zoomed: the Zoom pill on the belt's pinned block, directly left of the switcher
   *  mark (actions-row.tsx's `zoom`). Absent where there is no screen to zoom. */
  zoomPill?: { onClick: () => void; label: string };

  /**
   * The parent drew this pane from the on-device cache (M46 spec 10), so nothing it shows is proven
   * current. Together with a lapsed liveness stamp (lib/liveness.ts) it turns the SEND paths off while
   * typing, and the draft's own save, stay on. M46 spec 11: no queue, no retry and no auto-send when
   * the bridge comes back, because the words may answer a screen that has moved on.
   */
  stale?: boolean;

  /**
   * Which thumb the pane is laid out for (the Settings "Hand" choice). `"right"` (default) is the
   * shipped layout, unchanged. `"left"` mirrors the two ends a thumb has to reach: the belt turns
   * round, with its pinned block at the left end above Send and the pills running right to left
   * from Keys ({@link Hand} in actions-row.tsx), and in the reply box Send and Attach move to the
   * left of the field, Send on the outer edge, Attach beside the field.
   */
  hand?: Hand;

  /**
   * How the reply box is laid out. `"field"` (default) is the shipped box: one row, the field with
   * Attach and the primary action beside it, always. `"box"` is the chat-box shape with two states:
   * at rest ONE slim row (Attach, the field's single line, the microphone as the main button), and
   * open (holding a draft, a chip or Type mode; focus alone does not open it) the field takes the full width on top and
   * the buttons drop to a row of their own inside the box, so they never narrow the text. Layout
   * only: the same buttons, the same send logic, the same placeholder, the same field element.
   */
  layout?: "field" | "box";

  /**
   * Drawn directly above the actions belt, under any open dock: the pane's joystick handle band when
   * Settings → Pane navigation is Joystick (ADR 0121). The pane decides; absent, nothing is drawn.
   */
  aboveBelt?: ReactNode;
  /** The tricks' marks (M94 slice 03), in manifest order, at the end of the belt's scrolling strip, never in its pinned block. Absent: the belt is what it was. */
  beltMarks?: readonly BeltMark[];

  /**
   * One more floating notice from the pane, nearest the belt in the floating group (ADR 0061): the Two
   * fingers first-arm hint (ADR 0121). The pane decides; absent, nothing is drawn.
   */
  floatingHint?: ReactNode;

  /**
   * The Screen pill on the belt (M56 spec 07): the raw rows of the terminal, without cards, one tap
   * away in every state. `on` is true while those rows are what the pane draws; `onToggle` turns
   * them on and off. Absent on a pane with no screen (Chat is its only body, ADR 0099 point 9), where
   * the pill would have nothing to show.
   */
  screen?: { on: boolean; onToggle: () => void };
  /**
   * The name of the crew member this pane lives on, when that member runs an older Collie (lib/send-path.ts
   * `cardsOnOlderMember`): its bridge types a code without checking that the sign-in field is still there, and the
   * field says so in one line (the M102 review 3). Empty when the member's name is not known. Absent on every other pane.
   */
  olderMember?: string;
  /** The pane's active todo list, drawn as a belt pill and an in-flow dock when non-empty. */
  todos?: readonly PaneTodo[];
  /**
   * The pane's subagents that have not finished yet (bridge/subagents.ts), drawn as the agents mark
   * on the belt's fixed block and an in-flow dock when non-empty. A finished one leaves the list and stays in Chat.
   */
  subagents?: readonly PaneSubagent[];
  /**
   * The pane's background jobs (bridge/jobs-journal.ts), running or ended in the last minutes, drawn as
   * the jobs mark on the belt's fixed block and the Jobs sheet it opens, while the list is non-empty.
   */
  jobs?: readonly PaneJob[];
  /**
   * The session's pinned messages (M90): the pins mark on the belt's fixed block, with the count, and the Pins sheet
   * it opens. The pane view passes it where pins are read at all; the mark shows while `count` is above zero.
   */
  pins?: {
    count: number;
    rows: readonly PinRow[];
    onUnpin: (pinId: string) => void;
    /** The list is read again each time the sheet opens. */
    onOpened: () => void;
    /** Show in Chat. False when the block is not loaded. */
    onShow: (pin: PinRow) => boolean;
  };
  /**
   * The agent view on screen, `{ trick, session }` (hooks/use-agent-view-pane.ts). While it is set, every
   * text this composer sends goes as typed with a `view` field: the bridge puts the head and the tail on
   * it (a head typed by any other door is refused `bad_head`). The phone adds nothing. Absent (no view, or
   * a question waits in the session, so the text answers it): sending is exactly as before.
   */
  agentView?: { readonly trick: string; readonly session: string } | undefined;
  /**
   * Told when a send from the view starts, and how it ended: the text as typed (or the words a tap names),
   * the phase, the refusal's own words for a send that failed, and the exact line the bridge typed.
   */
  onViewRequest?: ((note: ViewRequestNote) => void) | undefined;
  /**
   * The pane's unread state, or null when it has none: a word for the state ("unread", or the answer exit's own), never
   * the screen's rows. The Keys drawer opens once when the pane goes into a state, and not again until it ends
   * (the M102 review 2, I). It also asks Enter on the Keys pad for a second tap.
   */
  unreadState?: string | null | undefined;
  /**
   * A send was refused on a screen Collie cannot read: the pane opens the unread card (M102 spec 03). `past`
   * is false where no override can go past that screen ({@link overridePasses}): the card then offers no Send anyway.
   */
  onScreenUnread?: ((past: boolean) => void) | undefined;
  /**
   * A send met the `answer` slot while no card shows its dialog (M102 spec 10, the sign-in code case): the
   * pane opens the exit, the live screen and the person's Keys pad. Absent, the slot only says to answer first.
   */
  onAnswerUnseen?: (() => void) | undefined;
  /**
   * The send that ended `unknown` asks the pane for its card (M102 spec 04): called with the card's facts while that
   * send stands unsettled, and with null when it is settled, answered or superseded. Absent, there is no card: the
   * notice and the second-tap question are all that speak, as before.
   */
  onCannotTell?: ((card: CannotTellFacts | null) => void) | undefined;
  /** A tap on Send over the unchanged kept draft sent nothing: the pane puts a ring on the card (spec 04). */
  onCannotTellRing?: (() => void) | undefined;
  /**
   * The card is on screen (the dock shows it: no dialog card lifts, no unread card stands). While it is, the box's own
   * notice for the unknown send stays down and a tap on Send over the unchanged draft only rings the card. Default:
   * true when `onCannotTell` is given.
   */
  cannotTellInView?: boolean | undefined;
}


// The composer cluster at the bottom of the pane view — everything a phone keyboard can't do on its
// own: quick actions, an agent-aware slash-command palette, an inline key tray (via
// `pane.send_keys`), attachment upload, display prefs, and the reply Send (with a destructive-command
// two-tap guard). Its state (draft, sending, upload, pending preview, its own Keys/Quick/Agent
// sheets) is entirely local; it reaches AgentChat only through `onSent` (to re-follow the tail) and
// exposes `focusInput` so the mirror tap can bring up the keyboard.
//
// "display" joined the drawer union when the permanent icon-only View row was retired: wrap / raw
// terminal / font size are settings you touch once, so they cost a whole row of a phone viewport for
// nothing, and the raw-terminal toggle in particular was an unlabelled `>_` glyph nobody could
// decode. They now live behind the ⚙ on the actions row, as labelled rows in the same
// in-flow dock (they change how the mirror LOOKS, so the mirror has to stay visible while you flip
// them). Find moved the other way — to the header, where its find bar already takes over the row.
type ComposerDrawer = "quick" | "cmd" | "keys" | "todos" | null;

/** The card key a subagent sheet opened from the belt carries. No Chat card uses it. */
const BELT_SUBAGENT_KEY = "belt-subagent:";



// Grace window after a send during which a terminal draft matching what we just sent is treated as
// our own in-flight reply (still on the "❯" line before the bridge's Enter lands), NOT a
// stranded draft. Wide enough to cover a slow tailnet round-trip; the parent's cross-poll
// stabilisation (useStableTerminalDraft) closes the other half of the same window.
const SENT_ECHO_GRACE_MS = 5_000;

// Burst window for post-keypress revalidation (see scheduleKeyRevalidate).
const KEY_REVALIDATE_MS = 300;

// Shared in-flow dock chrome for Keys/Quick — an IN-FLOW panel (never an overlay), so the terminal
// mirror's flex-1 box shrinks and its tail stays visible while the dock is open (a covering sheet
// hid exactly the prompt you were driving). Full-bleed top border + capped height keep the mirror
// usable on a phone. The header (title + Close X) is a NON-scrolling child of a flex column; only the
// body below it scrolls (max-h + overflow), so the Close X can never scroll out of reach on a short
// viewport with a tall tray. One wrapper so Keys and Quick can't drift apart.
function ComposerDock({
  title,
  onEdit,
  onClose,
  children,
}: {
  title: string;
  /** Draws a pencil beside the label, centred on it. Only the Keys dock has one (ADR 0092). */
  onEdit?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="-mx-3 mb-2 flex flex-col border-t border-border bg-background">
      <div className="flex items-center justify-between px-3 pt-2">
        <div className="flex min-w-0 items-center gap-2">
          <SectionLabel>{title}</SectionLabel>
          {onEdit !== undefined && (
            // 28px drawn, 44px reached: the `::before` reaches 8px past each edge into the header's own
            // padding and the dock's gap, the same trade the Close X beside it makes (DESIGN.md §6).
            <Button
              variant="ghost"
              size="icon"
              className="relative -ml-1 size-7 text-muted-foreground before:absolute before:-inset-2 before:content-['']"
              onClick={onEdit}
              aria-label={translate("composer.dock.editKeys")}
            >
              <Icon name="edit" className="size-3.5" />
            </Button>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground"
          onClick={onClose}
          aria-label={translate("composer.dock.closeAria", { title })}
        >
          <Icon name="close" className="size-4" />
        </Button>
      </div>
      <div className="max-h-[45dvh] min-h-0 overflow-y-auto">{children}</div>
    </div>
  );
}

/** How long the attach button holds its pressed tone, in ms. Just under the sheet's own 240ms
 *  entrance, so the flash hands over to the sheet rather than lingering behind it. */
const ATTACH_PRESS_MS = 220;
/** Frames the composer keeps asking for focus back after the voice takeover goes (about 250 ms at 60 Hz). */
const TAKEOVER_FOCUS_FRAMES = 15;


/**
 * A photo chip's thumbnail source: a blob URL for the picked file, valid for this page session only
 * (ADR 0060). Undefined where the browser has no object URLs (jsdom), which draws the icon tile. The
 * bridge's CSP admits `blob:` in `img-src` for exactly this; a blob URL is minted by this page's own
 * script, so it opens no new origin.
 */
function makePreview(file: File): string | undefined {
  if (!("createObjectURL" in URL)) return undefined;
  try {
    return URL.createObjectURL(file);
  } catch {
    return undefined;
  }
}

/** Release a chip's thumbnail. Called when the chip is removed, sent, or its pane is left, and for a
 *  chip the belt's X took out, when its Undo window ends without an Undo. */
function revokePreview(attachment: ComposerAttachment) {
  if (attachment.previewUrl === undefined || !("revokeObjectURL" in URL)) return;
  URL.revokeObjectURL(attachment.previewUrl);
}

/** What the belt's X took out of the box, held in memory for its Undo (M40 spec 04). */
/** What the last Clear answered, while its floating notice stands (ADR 0116, the Clear paragraph). */
interface ClearNote {
  /** The pane the Clear was for: the notice never shows on another. */
  readonly paneId: string;
  readonly refusal: SendRefusal;
  /** The text the Clear removed, while Restore is offered; null once it is not. */
  readonly draft: string | null;
  /** When the receipt came back: the notice goes after {@link CLEAR_NOTE_MS}. */
  readonly at: number;
  /** A read since the Clear showed the box without a draft (see the composer's effect). */
  readonly seenEmpty: boolean;
}

/** How long a Clear's floating notice, and its Restore, stand. */
export const CLEAR_NOTE_MS = 120_000;

/** The text and the chips the box held at one moment (a send's start). */
interface ComposerDraftNow {
  text: string;
  chips: readonly ComposerAttachment[];
}

interface ClearedDraft {
  text: string;
  /** The chips, preview URLs included: those stay alive until the window ends. */
  attachments: ComposerAttachment[];
  /** The number the next chip would have got. A clear restarts it at 1; Undo puts it back. */
  next: number;
  /** Where the caret stood, or null when the field never reported one. */
  caret: number | null;
}


/** Focus `to` with the caret (or the selection) `from` held, so a draft moved between fields keeps its place. */
function moveCaret(from: HTMLTextAreaElement | null, to: HTMLTextAreaElement | null) {
  if (to === null) return;
  const start = from?.selectionStart ?? to.value.length;
  const end = from?.selectionEnd ?? start;
  to.focus();
  to.setSelectionRange(start, end);
}

/** A file the box would have taken, dropped because the field locked after the tap (M102 spec 11). */
function sayFileLocked(): void {
  setStatus(translate("composer.tap.fileLocked"), "warn");
}

/** Why a locked field is locked, in the placeholder's own words (M102 spec 11); null when it is not locked. */
/**
 * The receipt's wait end, a moment on the bridge's clock, moved onto the phone's, so the card's timer
 * and the bridge agree on when the agent's own word stops being awaited (M102 spec 04, decision 7). A
 * sign-in code waits too: entering it twice is worse than waiting. Null when the bridge awaits nothing.
 */
function awaitingOnPhone(until: number | undefined): number | null {
  return until === undefined ? null : until - serverSkewMs();
}

function lockWordsFor(slot: SendSlot, unreachableWords: string): string | null {
  switch (slot) {
    case "gone":
      return translate("composer.placeholder.gone");
    case "readOnly":
      return translate("composer.placeholder.readOnly");
    case "unreachable":
      return unreachableWords;
    default:
      return null;
  }
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { paneId, instance, surface, starting = false, unreachableNote, scope, stopOffered = false, agent, canSteer, returnedDraft = false, isShell, cwd, filesDir, mention, onTokenStrip, gone, readOnly, composing, onAnswerDialog, dialogCard = false, text, terminalDraft, ruledDraft, rawTerminalDraft, prefs, display, onSent, onKeysSent, onOpenMessages, walkyLinked = false, onDeliverNow, held: heldRows, chatEntries, pullHandle, draftNoticeSlot, expandArea, changesPill, zoomPill, stale, hand = "right", layout = "field", aboveBelt, beltMarks, floatingHint, screen, todos, subagents, jobs, pins, agentView, onViewRequest, unreadState = null, onScreenUnread, onAnswerUnseen, onCannotTell, onCannotTellRing, cannotTellInView, heldScreen, olderMember },
  ref,
) {
  const revalidator = useRevalidator();
  useLocale();
  // The mirror-family stack for the draft field, or undefined when the operator kept the default
  // (the stylesheet's `font-mono` then answers alone). Derived once; the ChatInput below wears it.
  const terminalFace = fontStack(prefs.fontFamily);
  // The draft field's px, with the iOS floor already applied — hooks/use-display-prefs.ts owns both
  // the number and the browser fact behind the floor. Read at render rather than memoised: it is two
  // string tests on `navigator`, and the alternative is a cached answer that would survive a device
  // it was not measured on.
  const draftFontPx = applyDraftFontSize(prefs.draftFontSize, inputFocusZoomsPage());
  // ONE style object for the field, built here rather than at the prop. `fontSize` is always written
  // — the field has a size of its own now, so there is no "leave it alone" value — while
  // `fontFamily` is written ONLY for a non-default family, so an install that never opened the
  // setting renders from the stylesheet's own `--font-mono`, byte for byte as before.
  //
  // `--draft-cap` is the field's max height (lib/draft-cap.ts): the smaller of five rows and a fifth
  // of the visible height, measured with the keyboard up. A variable rather than `maxHeight`, so the
  // tabletop fold's own `max-height: none` (index.css) still wins inside its bottom segment. The
  // padding is the field's larger one, 12px (`py-1.5`); the open box's 10px leaves 2px more text.
  const visiblePx = useVisibleHeight();
  const draftCap = draftCapPx({ fontPx: draftFontPx, paddingPx: 12, visiblePx });
  // SAFETY: `CSSProperties` has no index signature for custom properties, and React passes them to
  // the DOM as written. Every value here is a string built on this line, so the assertion widens the
  // key names only and asserts nothing about the values.
  const draftStyle = { fontSize: `${draftFontPx}px`, "--draft-cap": `${draftCap}px` } as CSSProperties;
  if (terminalFace !== undefined) draftStyle.fontFamily = terminalFace;
  // THE SEND SLOT (M56 spec 06): one pure function of the pane's Surface and three facts (gone,
  // read-only, offline), in lib/send-slot.ts. The multiplexer underneath that cannot type into a pane
  // at all (M10/06) is one more way the box is out of reach, so it folds into `composer: unreachable`
  // with the multiplexer's own words, as the caller folds a machine the lead cannot reach. Two
  // capabilities, one fact: a reply is `typeText` then `sendKeys` (bridge/mux/capabilities.ts), and
  // half a reply is not a feature. Asked of the machine this row is on (M22/03).
  const canType = useMuxCapability("typeText", scope);
  const canSendKeys = useMuxCapability("sendKeys", scope);
  const missingSend = !canType.capable ? canType : !canSendKeys.capable ? canSendKeys : null;
  const shownSurface = missingSend !== null ? unreachable(surface) : surface;
  // A sign-in field (the Surface's `field: "secret"`): the agent asks for the code or the redirect
  // address a login page shows, or for a key. What is typed for it is a secret: it is never written to
  // the draft store or the request-id store, the send names it to the bridge, and the "sent" line does
  // not repeat it. A ref beside it, because the draft write-through reads it in the tick it changes.
  const hasCannotTellHost = onCannotTell !== undefined;
  const secretField = surface.field === "secret";
  const secretFieldRef = useRef(secretField);
  secretFieldRef.current = secretField;
  // THE FRAMED SIGN-IN FIELD (M102 spec 06): while the screen asks for a code, the box gives way to
  // `SecretField`, which holds its own text, so the normal draft is kept apart. Its cross closes it for
  // this field and sends nothing; the notice then offers it back. A field that goes away resets it.
  const [secretClosed, setSecretClosed] = useState(false);
  // "Enter it again" on the "cannot tell" card (M102 spec 04) opens the frame EMPTY and takes the focus: the field's text
  // is its own state, so a new key remounts it. 0 is the frame as it stands, with no focus taken.
  const [secretFresh, setSecretFresh] = useState(0);
  useEffect(() => {
    if (!secretField) setSecretClosed(false);
  }, [secretField]);
  const unreachableWords =
    missingSend !== null
      ? missingSend.note || translate("composer.placeholder.noMuxSend")
      : (unreachableNote ?? translate("composer.placeholder.unreachable"));
  // The machine every write on this row lands on, as words for a confirm. The Keys dock header used
  // to carry a chip for it; that header now holds the KEYS label and the pencil and nothing else
  // (M48 spec 03), because the pane header already names the machine.
  // Its display name, or undefined when there is no crew — the copy-level half of the hide rule.
  const writeHostLabel = useHostLabel(scope?.host);
  // M46 spec 11: nothing is sent from cached state. The field stays typeable while the bridge is
  // away (the draft saves as before, drafts.ts); the slot gates every path that reaches the pane
  // (send, raw keys, the belt) and nothing else. There is no outbox: a send refused here is gone, the
  // draft stays in the box.
  const live = useLive(paneId, scope);
  const offline = stale === true || !live;
  // A fact blocks the box: the caller's note (a host it cannot reach, sending off) or a multiplexer that
  // cannot type into a pane at all. Both lock. A box the read could not reach takes the override
  // (M102 spec 03).
  const blocked = unreachableNote !== undefined || missingSend !== null;
  const slot = sendSlot(shownSurface, { gone, readOnly, offline, blocked });
  // THE WAY OUT (M56 spec 07, lib/way-out.ts): which state this is, and whether the Keys dock opens and
  // can send. The rule is one function so that no refusal, no flag and no lock can hide the key pad on
  // its own; only a pane that is gone, a device that may not write and a multiplexer that sends no key
  // at all do.
  const way = wayOut(shownSurface, { gone, readOnly, offline, blocked }, { keysCapable: canSendKeys.capable });
  // The field itself is off only when nothing typed here can ever leave for this pane: a gone pane,
  // a read-only device, a box out of reach. Derived from the slot, never passed in.
  const locked = fieldLocked(slot);
  // WHY THE FIELD IS LOCKED, as one sentence (M102 spec 11): the field's placeholder, the notice a refused tap
  // raises, the sign-in frame's line and the Mic's reason all read it, so the words never drift apart.
  const lockWords = lockWordsFor(slot, unreachableWords);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // Clear (ADR 0116) is offered while the box holds a draft and no dialog owns the keys. The Surface's own
  // words, so a stale or unreadable read greys it; the keys door and the link are `way.keysSendable`.
  const emptyOnly = ruledDraft !== undefined;
  const clearOffered = !emptyOnly && way.keysSendable && shownSurface.composer === "draft" && shownSurface.modal === "none";
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  // The one-line note while Send is off for want of a live read: what happens to the words already
  // typed. It floats in the terminal-draft notice's slot (see `floatingNotice`), so it moves nothing.
  // It appears only on the first keystroke made while offline that leaves text in the field (see
  // `noteOfflineKeystroke`): not on going offline, not for a draft restored from the store, not for
  // an emptied field. Once per pane view (this component is keyed by pane): spent when its x is
  // tapped or when the pane is live again, so a flaky link does not repeat it.
  const [draftNote, setDraftNote] = useState<"idle" | "shown" | "spent">("idle");
  useEffect(() => {
    if (draftNote === "shown" && !offline) setDraftNote("spent");
  }, [draftNote, offline]);
  const noteOfflineKeystroke = (value: string) => {
    if (value === "" || !offlineRef.current) return;
    setDraftNote((note) => (note === "idle" ? "shown" : note));
  };

  // The phone-owned draft, restored from (and written through to) the per-pane draft store — the
  // pane view is keyed by paneId, so without this, stepping over to another tab mid-reply ate the
  // message. Lazy initialiser so the restore happens on the mount, before first paint.
  const [restoredDraft] = useState(() => loadDraftEntry(scope, paneId));
  const [input, setInput] = useState(restoredDraft?.text ?? "");
  // The attachments waiting as chips above the field (ADR 0060), and the number the next one gets.
  // Each chip's `[Image #N]` / `[File #N]` marker sits in `input` where it was added; Send swaps
  // the marker for the chip's path (lib/attachments.ts, `composeLine`). Refs beside the state for
  // the same reason `inputValueRef` exists: the write-through reads them in the tick they change.
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(restoredDraft?.attachments ?? []);
  const attachmentsRef = useRef<ComposerAttachment[]>(attachments);
  const nextAttachmentRef = useRef(restoredDraft?.next ?? 1);
  const [editingPaste, setEditingPaste] = useState<{
    paneId: string;
    scopeId: string;
    n: number;
  } | null>(null);
  // Where the caret last stood in the field, so an upload that lands after the field lost focus (a
  // native picker took it) still puts its marker where the operator was. Null means "no caret
  // yet", which puts the marker at the end.
  const caretRef = useRef<number | null>(null);
  const [atCaretState, setAtCaretState] = useState<{ paneKey: string; caret: number | null }>({
    paneKey: "",
    caret: null,
  });
  const [drillingToken, setDrillingToken] = useState<{ paneKey: string; start: number } | null>(null);
  const suggestionStripRef = useRef<HTMLDivElement | null>(null);
  // Mirror of `input` for the write-through path: updateInput needs the previous value to apply a
  // functional update AND to persist the result, without either reading stale state or doing the
  // save inside a (double-invoked) state updater.
  const inputValueRef = useRef(input);
  // Which pane the current `input` belongs to. DetailRoute keys AgentChat by paneId, so in the app a
  // pane→pane navigation remounts this component and the lazy initialiser above does the work — but
  // the component must not depend on that: if it is ever rendered with a changed paneId/session in
  // place, the effect below saves the outgoing pane's draft and loads the incoming one, so pane A's
  // text can never surface in pane B.
  // Compared by VALUE (its cache key), never by object identity: a scope is a value passed as an
  // object, and an identity compare here would re-run the save/restore below on every poll.
  const scopeId = scopeKey(scope);
  // Report a problem (ADR 0123): this pane's failure streak, and whether this device offers the card.
  const reportKey = paneScopeKey(scope, paneId);
  function syncCaret(caret: number | null, activeCaret: number | null = caret) {
    caretRef.current = caret;
    setAtCaretState({ paneKey: reportKey, caret: activeCaret });
    if (activeCaret === null) setDrillingToken(null);
  }
  const resetAtCaretRef = useRef<() => void>(() => {});
  const reportOn = isLead(scope) && reportOfferOf(prefs);
  const reportCount = useTroubleOffer(reportKey);
  const draftPaneRef = useRef({ scope, scopeId, paneId });
  // The image editor's open session. Epoch bumps on pane/scope change, lock, or unmount so a confirm
  // that resolves after the operator has moved on cannot upload into the pane now on screen.
  const [editSession, setEditSession] = useState<{ id: number; file: File; startInEdit: boolean } | null>(null);
  const editSessionSeq = useRef(0);
  const editResolveRef = useRef<((result: File | "cancel") => void) | null>(null);
  const editEpoch = useRef(0);
  const editTargetRef = useRef<(EditTarget & { epoch: number }) | null>(null);
  // A chip edit's session carries the picked file; "Use this image" with no change hands the same
  // object back, and that means: nothing to upload, nothing to replace.
  const editReplaceRef = useRef<File | null>(null);
  // The bytes behind each photo chip made in this page session, so Edit needs no re-download. The
  // bridge's CSP (`connect-src 'self'`) blocks fetching the chip's blob: URL. Keyed by the chip
  // object, so a chip that leaves takes its file with it, and a restored chip has none (no Edit).
  const attachmentFilesRef = useRef(new WeakMap<ComposerAttachment, File>());
  const mountedRef = useRef(true);
  const abortEditRef = useRef<() => void>(() => {});
  // THE BELT'S X AND ITS UNDO (M40 spec 04, issue #291). The X empties this box in one tap
  // (`clearByHand`); until the operator's next act the same slot is Undo, and this is what Undo puts
  // back. NO TIMER (Altan, 2026-09-27): a slot that left on a clock would narrow the pinned block
  // under a tap on its way, and the pill beside it can be a harness command (DESIGN.md §2). Undo
  // ends on the next act instead: a keystroke, a chip, a send, arming Type, leaving the pane, or a
  // tap on any other belt control. A sideways scroll of the belt is looking, not acting, and keeps it. MEMORY ONLY and for this pane view only: never stored, dropped on a pane switch and on
  // unmount, the posture ADR 0005 gives a key queue. State for the render, a ref for the handlers
  // that read it in the tick it changes, as with the chips above.
  const [clearedDraft, setClearedDraft] = useState<ClearedDraft | null>(null);
  const clearedDraftRef = useRef<ClearedDraft | null>(null);

  /**
   * Set the draft AND persist it. Every write to `input` goes through here — an empty value removes
   * the stored key, so the deliberate-clear paths (verified send, user emptying the box) need no
   * special case.
   *
   * PERSISTENCE STOPS while a password prompt is on screen (#103). By the time the notice appears the
   * secret is already in the 48h store — the write-through ran on every keystroke, before any send was
   * attempted — so `noEchoRef` gates the save AND the pane-leave save below, and the outcome that sets
   * it removes the stored copy outright. The button was never enough: the operator who taps Send,
   * gives up and walks to a laptop (which is exactly what #103 reports doing, for three days) never
   * presses anything, and the pane-leave path would have re-saved it on the way out.
   *
   * Gating on a REF, not the state, because the two must change in the same tick as the outcome that
   * decides it — a render behind is a render in which the next keystroke is still being stored.
   * The in-memory draft is untouched: a false positive costs one draft its ability to survive the OS
   * killing the PWA, which is a cheap price for never storing a real one.
   */
  /** The draft field's change, for the box's field and the fullscreen editor's alike: one draft. */
  function onDraftChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const field = e.currentTarget;
    const nextCaret = field.selectionStart === field.selectionEnd ? field.selectionStart : null;
    const nextAt = findAtToken(field.value, nextCaret);
    setDrillingToken((prev) =>
      prev !== null && prev.paneKey === reportKey && nextAt !== null && nextAt.start === prev.start ? prev : null,
    );
    rememberCaret(e);
    updateInput(e.target.value);
    noteOfflineKeystroke(e.target.value);
  }

  function updateInput(value: string) {
    // Anything written INTO the box ends the belt X's Undo window (M40 spec 04): a keystroke, a
    // chip's marker, a transcript, a Take over, a slash command. An Undo after that would overwrite
    // what the operator just put there. The clear itself writes "" and so never ends its own window.
    if (value !== "" || attachmentsRef.current.length > 0) endUndoWindow();
    inputValueRef.current = value;
    // Text typed while a sign-in field is up stays out of the store until the field is emptied, also
    // after the field has gone: it may be a code that was never sent.
    secretDraftRef.current = value !== "" && (secretFieldRef.current || secretDraftRef.current);
    setInput(value);
    persistDraft();
    // A draft that changed is no longer the text a send left without an answer: its request id goes.
    clearIntentIfDraftChanged(scope, paneId, composeLine(value, attachmentsRef.current, isShell));
  }

  /** The write-through, text and chips together. The chip writers (addAttachment, removeAttachment,
   *  clearComposedDraft) set the chip ref first and then write the text through updateInput, so
   *  one save carries both. An empty draft (no text, no chips) also forgets its chip
   *  numbering, so the next draft starts at #1 again; lib/drafts.ts forgets it on disk the same way. */
  function persistDraft() {
    if (inputValueRef.current.trim() === "" && attachmentsRef.current.length === 0) {
      nextAttachmentRef.current = 1;
    }
    if (noEchoRef.current !== null || secretDraftRef.current) return;
    saveDraft(scope, paneId, inputValueRef.current, attachmentsRef.current, nextAttachmentRef.current);
  }

  /** {@link updateInput} for the appenders, which need the current value to build the next one.
   *  Split from it rather than overloaded on the argument: the two callers are different shapes,
   *  and the ref — not React state — is what carries "the current value" here. */
  function updateInputFrom(next: (prev: string) => string) {
    updateInput(next(inputValueRef.current));
  }

  useEffect(() => {
    const prev = draftPaneRef.current;
    if (prev.paneId === paneId && prev.scopeId === scopeId) return;
    if (noEchoRef.current === null && !secretDraftRef.current) {
      saveDraft(prev.scope, prev.paneId, inputValueRef.current, attachmentsRef.current, nextAttachmentRef.current);
    }
    // The outgoing pane's previews die here: its chips come back from the store as icon tiles.
    for (const attachment of attachmentsRef.current) revokePreview(attachment);
    // So does an open Undo window from the belt's X: it held the outgoing pane's draft, and it
    // never outlives that pane's view.
    endUndoWindowRef.current();
    abortEditRef.current();
    draftPaneRef.current = { scope, scopeId, paneId };
    const restored = loadDraftEntry(scope, paneId);
    inputValueRef.current = restored?.text ?? "";
    secretDraftRef.current = false;
    setInput(inputValueRef.current);
    attachmentsRef.current = restored?.attachments ?? [];
    setAttachments(attachmentsRef.current);
    nextAttachmentRef.current = restored?.next ?? 1;
    // This pane's Put back list, and never the outgoing pane's.
    setPutBackList(loadPutBack(scope, paneId));
    setHeldBackFull(false);
    resetAtCaretRef.current();
    setPreviewDismissed(false); // it was about the pane we just left
    noticeNoEchoRef.current(null); // it described the pane we just left
  }, [scope, scopeId, paneId]);
  const [sending, setSending] = useState(false);
  // The Send Protocol's held intent (its request id) lives in lib/send-intent.ts, per pane, so a pane
  // switch, a reload or a killed tab keeps it with the draft; the offers its last answer made sit below (M56 spec 05).
  // A send that ended `unknown`, remembered until the journal settles it (#511, lib/unknown-send.ts):
  // the person may submit the stranded text by hand, and the user turn landing in Chat is then the
  // proof it went through. Memory only, like the notice it retires; a new send replaces it.
  const [pendingUnknown, setPendingUnknown] = useState<UnknownSend | null>(null);
  // WHAT THE "CANNOT TELL" CARD IS ABOUT (M102 spec 04): the request id of the `unknown` send, whether it was a sign-in
  // code, how long the agent's own word may still come, and which notice the send raised (so the card, while it is
  // on screen, can stand in for exactly that one). It lives and goes with `pendingUnknown`: one open question.
  const [unknownAnswer, setUnknownAnswer] = useState<{ requestId: string; secret: boolean; awaitingUntil: number | null; noticeKey: string; interrupted: boolean } | null>(null);
  const unknownAnswerRef = useRef(unknownAnswer);
  unknownAnswerRef.current = unknownAnswer;
  // THE WAIT OF AN `unknown` SEND (spec 13), for every Send again of it, the card's and the notice's alike
  // (the M102 review, E): while the agent's own word may still come, Send again sends nothing. A clock
  // that turns Send again on when the wait ends; it never sends.
  const awaitingUntil = unknownAnswer?.awaitingUntil ?? null;
  const [awaitNow, setAwaitNow] = useState(() => Date.now());
  useEffect(() => {
    if (awaitingUntil === null) return;
    const left = awaitingUntil - Date.now();
    if (left <= 0) {
      if (awaitNow < awaitingUntil) setAwaitNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setAwaitNow(Date.now()), Math.min(left, 60_000));
    return () => clearTimeout(timer);
  }, [awaitingUntil, awaitNow]);
  const awaitingWord = awaitingUntil !== null && awaitNow < awaitingUntil;
  const onCannotTellRef = useRef(onCannotTell);
  onCannotTellRef.current = onCannotTell;
  const cannotTellFacts = useMemo<CannotTellFacts | null>(
    () => (unknownAnswer === null || !hasCannotTellHost ? null : { requestId: unknownAnswer.requestId, secret: unknownAnswer.secret, readOnly, awaitingUntil: unknownAnswer.awaitingUntil, interrupted: unknownAnswer.interrupted }),
    [unknownAnswer, hasCannotTellHost, readOnly],
  );
  useEffect(() => {
    onCannotTellRef.current?.(cannotTellFacts);
  }, [cannotTellFacts]);
  useEffect(
    () => () => {
      onCannotTellRef.current?.(null);
    },
    [],
  );
  // The journal as this render has it, for the send path to snapshot which turns predate a send.
  const chatEntriesRef = useRef(chatEntries);
  chatEntriesRef.current = chatEntries;
  // The settling effect below must fire on the journal and the remembered send, not on every
  // render's fresh closure — the latest-value ref says that outright, as `noticeNoEchoRef` does.
  const clearComposedDraftRef = useRef(clearComposedDraft);
  clearComposedDraftRef.current = clearComposedDraft;
  const [storedOffer, setProtocolOffer] = useState<{ text: string; isDraft: boolean; rowsHash: string | null; offers: readonly SendOffer[]; capAck: boolean; draft: OfferDraft | null } | null>(null);
  const [uploading, setUploading] = useState(false);
  const activeUploadsRef = useRef(0);
  // Pending-send preview: set when a confirmed send is still not echoed `SEND_SLOW_MS` after the tap, cleared when the
  // mirror catches up (next text update) or 6s after it showed. Shows "You sent: …" so the user knows the message
  // landed. A toast over the mirror (`SendToast`), never a row: nothing moves when it comes or goes.
  const [lastSent, setLastSent] = useState<string | null>(null);
  const sendToast = useHeldThroughExit(lastSent, useSendToastFade());
  const [justSent, setJustSent] = useState(false); // brief ✓ on the send button after a send
  // Terminal-draft preview bookkeeping. The composer input is EXCLUSIVELY phone-owned — a host draft
  // is never written into it implicitly; it only surfaces in a read-only preview the user can
  // deliberately Take over. The x (ADR 0061) hides it until the host line clears; otherwise it stays
  // visible until the host line clears, the user takes it over, or the user sends. `handledKey` is the NORMALISED text the user has handled (took
  // over or sent) — the preview stays hidden while the live draft still normalises to it, so it can't
  // re-latch onto the same text we just copied/sent (the raw line still holds it until the host clears
  // or Enter lands); a genuinely different draft is fair game again. `previewLatched` is the show/hide
  // latch: a STABLE draft flips it on (gating appearance behind the 1.5s stability), and it stays on —
  // its text tracking the RAW draft live — until the host line clears or the user acts (see the effects
  // below).
  const [handledKey, setHandledKey] = useState<string | null>(null);
  const [previewLatched, setPreviewLatched] = useState(false);
  // The notice's x (ADR 0061): hidden until the terminal draft is gone. Not keyed on the text, so a
  // host that keeps typing into the same line keeps it hidden; the line clearing (below, where the
  // latch drops) is the only thing that lifts it. In memory and per pane: the pane-change effect
  // resets it, and nothing stores it.
  const [previewDismissed, setPreviewDismissed] = useState(false);
  // Composer sheets are mutually exclusive — at most one open (Keys / Quick / Agent / Display).
  const [drawer, setDrawer] = useState<ComposerDrawer>(null);
  // The drawer as it is now, for an answer that arrives after the render its send started in.
  const drawerRef = useRef<ComposerDrawer>(null);
  drawerRef.current = drawer;
  // Keys staged in the (unmounted-on-close) NavTray, pushed up so leaving the Keys dock can guard a
  // composed sequence. See requestDrawer.
  const [queuedKeys, setQueuedKeys] = useState(0);
  // Two-tap guard for discarding that sequence. Separate from sendConfirm so an armed "Really send?"
  // and an armed discard can't clobber each other.
  const discardConfirm = usePendingConfirm();

  // The SINGLE choke point for every drawer transition. Closing the Keys dock destroys the composed
  // queue (NavTray unmounts, useKeyQueue resets) — deliberate, because a queue that survived into a
  // later open would let Send fire yesterday's chord sequence into today's TUI state, and this
  // surface's whole safety story is "you review exactly what is about to go on the wire". So the fix
  // for a mis-tap is a confirm, not persistence.
  //
  // Routed through here rather than guarding the dock's ✕ alone: the Keys toggle and the Quick /
  // Agent / Display buttons all unmount the tray just as effectively. An armed-but-EMPTY queue (a
  // lone `once` modifier, no chips) does not arm the confirm — one tap of setup isn't work worth
  // protecting, and over-guarding just trains you to double-tap through it reflexively.
  function requestDrawer(next: ComposerDrawer) {
    if (drawer === "keys" && next !== "keys" && queuedKeys > 0 && !discardConfirm.confirm("discard")) {
      setStatus(
        translatePlural("composer.discard.confirmKeys", queuedKeys, { count: queuedKeys }),
        "info",
      );
      return;
    }
    discardConfirm.reset();
    setDrawer(next);
  }
  const closeDrawer = () => requestDrawer(null);
  // THE UNREAD CARD'S KEYS ARE THE PERSON'S OWN PAD (M102 spec 03, option "Your Keys pad"): when a pane goes into
  // an unread state, the Keys drawer opens, once, and only when no drawer is open. A drawer the person opened or
  // closed while the state lasts is left as it is, whatever the rows do; the state's end lets the next one open it
  // again (the M102 review 2, I). The pad's "123" chip stays as the person left it: a digit is never an offer.
  const unreadOpened = useRef<string | null>(null);
  useEffect(() => {
    if (unreadState === null) {
      unreadOpened.current = null;
      return;
    }
    const state = `${paneId}\n${unreadState}`;
    if (unreadOpened.current === state) return;
    unreadOpened.current = state;
    if (drawer === null && !locked) setDrawer("keys");
    // A later change of the drawer or the lock finds the same state and does nothing.
  }, [unreadState, paneId, drawer, locked]);
  // Two-tap guard for destructive commands (rm -rf, force-push, …): the first tap arms a "Really
  // send?" state on the Send button (auto-disarms after 3 s), the second actually sends. Same shared
  // confirm the command palette uses for /clear.
  const sendConfirm = usePendingConfirm();
  const armedWhen = useRef<SendWhen | undefined>(undefined);
  // When "Send it again?" was armed (ms since the epoch): a confirming tap counts only after a short delay.
  const sendAgainArmedAt = useRef(0);
  // True for the first SEND_AGAIN_CONFIRM_DELAY_MS (700 ms) after "Send it again?" is armed: the word cannot confirm yet, so it
  // is drawn at reduced opacity (a cue that a tap now does nothing, not a frozen button). Flipped by a timer set at the arm.
  const [sendAgainWaiting, setSendAgainWaiting] = useState(false);
  const sendAgainWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sendAgainWaitTimer.current !== null) clearTimeout(sendAgainWaitTimer.current);
    },
    [],
  );
  // The password prompt the last refused send was looking at, if it was one (#103). Since M56 spec 06
  // the phone reads nothing before a send; this is a display read of the screen the composer already
  // has (`text`), taken when the bridge refused or left the text unsubmitted, and only to say so and
  // offer Type. Cleared by the x, by arming Type, by a send that goes through, and by leaving the
  // pane. Not persisted: it is a statement about what is on screen right now.
  //
  // It is state AND a ref because it has two jobs on two clocks: the strip renders from the state,
  // while the draft write-through (updateInput, above) has to stop storing keystrokes in the same tick
  // the outcome lands, not on the render after. `noticeNoEcho` is the only writer of both — go through
  // it, or the two disagree and the gap is measured in stored passwords.
  const [noEcho, setNoEcho] = useState<{ prompt: string; typed: boolean } | null>(null);
  // True while Type mode was armed by the password-prompt handoff: the field then shows dots.
  // `noEcho` cannot gate that, because arming clears the notice and it also gates draft saves and
  // the refusal strip. Set in the handoff, cleared by the effect after useDirectTyping below.
  const [handoffMask, setHandoffMask] = useState(false);
  // Why the last text did not go, or what became of it: the sentence, what the bridge saw on the screen,
  // its own words, and the way on (the card, the screen, the Keys dock). It stands at the Send slot until
  // the next send, a tap on an offer, or the strip's x. Every outcome that is not a send lands here and
  // nowhere in the header, which a phone has scrolled off or put under the keyboard when Send is tapped
  // (field case 2026-10-15, M56 spec 07): a refusal, a text left in the box, a send that ended unknown,
  // no answer, a link that is down, a dialog that owns the keys.
  const [sendRefusal, setSendRefusalState] = useState<SendRefusal | null>(null);
  // The sentence of the notice just raised, for the agent view's "Not sent" line to mirror (`onViewRequest`).
  const refusalWordsRef = useRef<string | null>(null);
  // The text of the last send from this composer, for the notice's Send again (M102 spec 02). A send
  // from the field is sent again from the field as it reads now; a quick reply keeps its own words.
  // A sign-in code is never kept (the M102 review, A): its entry names no text, and its Send again is
  // "Enter it again", the code field opened empty.
  const lastSendRef = useRef<LastSend | null>(null);
  // ── ONE MOVE AT THE TAP (M104) ──────────────────────────────────────────────
  // A send of the box lets go of the box at the tap: the box empties and takes its closed shape in that frame with no
  // animation, and the person's line stands in Chat at once (lib/durable-pending.ts, the line a durable pane draws).
  // The text is held here until the send has an end. A success leaves it in Chat. Any other end takes the line out of
  // Chat in the frame its notice shows and puts the text back into the box when the box is still empty; when the person
  // has typed since, it waits beside the notice with Put back, and two texts are never merged. The store of drafts keeps
  // the sent text until the end, so a reload in between loses nothing. A sign-in code, a text typed while a sign-in
  // field is up and a text for a prompt that does not echo never take this road: they are never held or shown.
  const calmRef = useRef<CalmSend | null>(null);
  const [calmHeld, setCalmHeld] = useState(false);
  // ── THE SEND CLOSES THE SOFT KEYBOARD (Altan, 2026-11-18) ───────────────────
  // The reply is what the person wants to see next, and the keyboard covers it. So a box send that let go of the
  // box (`startCalm`) also blurs the field, when a SOFT keyboard is up (`useKeyboardOpen`: the viewport shrank AND a
  // field that types has focus). A hardware keyboard or a wide layout shows no such keyboard and keeps the focus, so
  // the next message can be typed at once. The blur needs no answer from the bridge. The first tap still sends (issue
  // 691: the press never moved the focus, so the click reaches Send); the blur comes after the send is dispatched.
  // `keyboardReleased` is the calm send whose blur we did, so a send that fails (its text goes back into the box)
  // can give the focus back: a try, since iPhone WebKit raises no keyboard from a focus outside a tap.
  const softKeyboard = useKeyboardOpen();
  // Whether a bare Enter from a hardware keyboard sends (Settings → Enter sends, ADR 0157): the person's own
  // choice on this device, or null before they made one. A guess never sets it, only a tap does.
  const enterChoice = useEnterSendsChoice();
  // The one-time offer of that switch, above the box. It shows after a bare Enter that looks like a real keyboard's
  // while nothing is chosen, goes with the pane or a reload, and never shows again once a choice is stored.
  const [enterOffer, setEnterOffer] = useState(false);
  useEffect(() => setEnterOffer(false), [paneId]);
  const keyboardReleased = useRef<CalmSend | null>(null);
  const flipInstantRef = useRef(false);
  // The texts waiting on Put back for the pane on screen, oldest first (the M102 review 3): stored with the pane's draft
  // (lib/drafts.ts), so a pane switch or a reload keeps them, and never a list with a cap, so none is dropped.
  const [putBackList, setPutBackList] = useState<readonly PutBackItem[]>(() => loadPutBack(scope, paneId));
  const [heldBackFull, setHeldBackFull] = useState(false);
  // A line the bridge held: it waits for the held row above the box and goes in the frame that row arrives.
  const handoverRef = useRef<{ readonly key: string; readonly id: string; readonly requestId: string } | null>(null);
  // Set when a code send ended `unknown`: the code may have gone, so the code field empties (`sendSecret`).
  const secretSpentRef = useRef(false);
  // The request of a code send whose answer was lost (the M102 review 2, D): the next tap on the same code asks with
  // the same id, so the bridge's "one id writes once" holds. In memory only, and it names no code: the intent's key
  // leaves the text out (`sendText`), and the id is dropped when the field's text changes, the field goes, or any
  // answer arrives. `where` is the pane it was for.
  const secretIntentRef = useRef<{ readonly where: string; readonly intent: IntentId } | null>(null);
  // What the bridge said of the last send from an agent view: the line it typed, or its refusal code.
  const viewAnswerRef = useRef<{ line: string | null; code: string | null }>({ line: null, code: null });
  // Which notice that is (send-notice.tsx `refusalKey`: the screen it is about and its words), and
  // the one the person hid with its ✕ or the offers' ✕. A hidden notice stays hidden until a refusal
  // reads another Surface (its hash or its revision) or says other words, or a tap meets the same
  // refusal with no offers (see setSendRefusal).
  const [shownRefusalKey, setShownRefusalKey] = useState<string | null>(null);
  const [hiddenRefusalKey, setHiddenRefusalKey] = useState<string | null>(null);
  /**
   * Raise or clear the notice. `on` is the Surface the bridge's answer carried, else the one on screen.
   * A refusal with no offers that repeats the hidden notice shows it again: with no offers strip,
   * the notice is the tap's only visible answer (review of 2026-10-16). With offers, the strip answers.
   */
  function setSendRefusal(next: SendRefusal | null, on: Surface | null = shownSurface, offers = false) {
    refusalWordsRef.current = next?.sentence ?? null;
    setSendRefusalState(next);
    const key = next === null ? null : refusalKey(next, on);
    setShownRefusalKey(key);
    if (key !== null && !offers) setHiddenRefusalKey((hidden) => (hidden === key ? null : hidden));
  }
  const hideRefusal = () => setHiddenRefusalKey(shownRefusalKey);
  // A notice about a dialog goes when that dialog does. Only a later send used to clear it, so "A dialog
  // is waiting" stood over an idle box after the dialog was answered or dismissed.
  const askOnScreen = askOf(shownSurface.modal) !== null;
  const askWasOnScreen = useRef(askOnScreen);
  useEffect(() => {
    const ended = askWasOnScreen.current && !askOnScreen;
    askWasOnScreen.current = askOnScreen;
    if (ended && (sendRefusal?.toCard === true || sendRefusal?.ofDialog === true)) setSendRefusal(null);
  });
  // STOP (M68 spec 02): one fresh request id per second tap, the bridge's receipt told in the notice a send's
  // refusal uses. The bridge presses the profile's interrupt key as this person's tap, so nothing is typed
  // and no draft is touched; a refusal says why nothing was pressed. A thrown error that says nothing about
  // the key (a timeout, a dropped link, a body the phone cannot read) is the Stop's `unknown`: the key may
  // have gone in. A refusal that came back as an error (an unknown host) is the status line's.
  async function stopTurn(): Promise<void> {
    const requestId = mintRequestId();
    try {
      const receipt = await api.abortPane(paneId, { requestId }, scope);
      setSendRefusal({ ...stopNotice(receipt), isReceipt: true }, shownSurface);
      if (receipt.keys !== undefined) onSent();
    } catch (e) {
      if (api.outcomeUnknown(e)) setSendRefusal({ ...stopNotice({ requestId, outcome: "unknown" }), isReceipt: true }, shownSurface);
      else setStatus(describeThrownError(e), "error");
    }
  }
  // What the last Clear answered, for the floating notice: its words, and the text it cleared while Restore
  // is offered. `seenEmpty` turns true once a read shows the box without a draft, so the read from before the
  // Clear, still on screen when the receipt lands, does not end the offer.
  const [clearNote, setClearNote] = useState<ClearNote | null>(null);
  // CLEAR (ADR 0116, the Clear paragraph): the Keys board's button that empties the harness's box. One fresh
  // request id per tap; the bridge presses the profile's clear key as this person's tap and reads back. No arm:
  // Restore types a cleared draft back (below). A thrown
  // error that says nothing about the key (a timeout, a dropped link) is the Clear's `unknown`. The button is
  // offered only while the Surface reads a draft and no dialog, and the link is up; the bridge decides again.
  //
  // The receipt floats above the belt with the other floating notices (`floating`, ADR 0061), not in the
  // send notice under the box: a notice that came and went there moved the composer and the belt (Altan's
  // phone, 2026-10-24). A `cleared` receipt carries the text it cleared, and the notice offers Restore.
  async function clearBox(): Promise<void> {
    if (emptyOnly) return;
    const requestId = mintRequestId();
    try {
      const receipt = await api.clearPane(paneId, { requestId }, scope);
      const draft = receipt.outcome === "cleared" && receipt.draft !== undefined && receipt.draft !== "" ? receipt.draft : null;
      setClearNote({ paneId, refusal: clearNotice(receipt), draft, at: Date.now(), seenEmpty: false });
    } catch (e) {
      if (api.outcomeUnknown(e)) setClearNote({ paneId, refusal: clearNotice({ requestId, outcome: "unknown" }), draft: null, at: Date.now(), seenEmpty: false });
      else setStatus(describeThrownError(e), "error");
    }
  }
  // RESTORE (ADR 0116, the Clear paragraph): the cleared text typed back into the box as this person's taps
  // through the keys route (`POST /api/pane/:id/keys`, the key gate's `person_tap`, the way Type mode types),
  // with no Enter: a line break or a tab in the text becomes a space (`boundedDraft`), so no key in it
  // submits. The keys route audits a typed character only as a mask, never the text. One Restore per Clear:
  // the offer goes as the tap leaves, so a second tap cannot type the text twice; a refusal that says
  // nothing was typed gives it back.
  const [restoring, setRestoring] = useState(false);
  async function restoreDraft(): Promise<void> {
    const note = clearNote;
    if (emptyOnly || note === null || note.draft === null || restoring) return;
    const keys = textToKeySequence(note.draft.replace(/[\r\n\t]+/gu, " "));
    setRestoring(true);
    setClearNote({ ...note, draft: null });
    try {
      const res = await api.sendKeys(paneId, keys, scope, undefined, undefined, undefined, undefined, "restore_draft");
      if (res.ok) {
        setClearNote(null);
        onSent();
      } else {
        if (res.code !== "keys.terminal_draft") setClearNote((now) => (now === null ? now : { ...now, draft: note.draft }));
        setStatus(describeApiError(res), "error");
      }
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      setRestoring(false);
    }
  }
  // The Clear notice's lifetime. It goes after CLEAR_NOTE_MS, and on another pane. Restore ends, with the
  // notice, once a read after the Clear shows a draft in the box again: the person typed there, or Restore
  // did, so the text the Clear took is no longer what the box lacks.
  useEffect(() => {
    if (clearNote === null) return;
    const left = clearNote.at + CLEAR_NOTE_MS - Date.now();
    const timer = setTimeout(() => setClearNote(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [clearNote]);
  useEffect(() => {
    setClearNote((note) => (note === null || note.paneId === paneId ? note : null));
  }, [paneId]);
  const boxComposer = shownSurface.composer;
  useEffect(() => {
    setClearNote((note) => {
      if (note === null) return note;
      if (boxComposer !== "draft") return note.seenEmpty ? note : { ...note, seenEmpty: true };
      return note.seenEmpty && note.draft !== null ? null : note;
    });
  }, [boxComposer, clearNote?.at]);
  // The reason a destructive line is held for a second tap, said at the Send slot (it was a header line,
  // which holds nothing a person must act on, M56 spec 07). Shown only while the confirm is armed.
  const [destructiveNote, setDestructiveNote] = useState<string | null>(null);
  const noEchoRef = useRef<{ prompt: string; typed: boolean } | null>(null);
  // True while the field holds text typed for a sign-in field (see `secretField`): the draft store skips it.
  const secretDraftRef = useRef(false);

  /** Raise or clear the password-prompt notice. Raising it also DROPS the stored draft: at that moment
   *  we know the field holds a secret the pane never accepted, and leaving it in a 48h store to be
   *  restored on the next visit is the leak #103 asked about. The in-memory value stays — the operator
   *  can still read it, hand it to Type, or dismiss the notice and carry on. The drop goes through the
   *  one wipe routine with this pane named (lib/wipe.ts, M46 spec 02); its draft half is synchronous,
   *  so the store is empty in this tick. */
  function noticeNoEcho(next: { prompt: string; typed: boolean } | null) {
    noEchoRef.current = next;
    setNoEcho(next);
    if (next !== null) void wipeDevice("password", { scope, paneId });
  }

  // The pane-change effect below is a LIFECYCLE handler, not a reactive computation: it must fire
  // when the addressed pane changes and on nothing else. `noticeNoEcho` is re-created every render,
  // so naming it as a dependency would re-run the effect on every render instead. A latest-value
  // ref says that outright and still calls the current closure.
  const noticeNoEchoRef = useRef(noticeNoEcho);
  noticeNoEchoRef.current = noticeNoEcho;

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // The camera-roll half of the picker. See the two inputs below.
  const photoRef = useRef<HTMLInputElement>(null);
  // The idle cover leaves this composer mounted. Its inert wrapper blocks new DOM input, but
  // cannot revoke keys already waiting in direct mode's sender; the mode must disarm explicitly.
  const idleLocked = useLocked();
  const catchingUp = useCatchingUp();
  const directSuspended = locked || idleLocked || catchingUp;
  // SEND PAST THIS SCREEN (M102 spec 03, spec 01's override): the rows hash of the screen the card showed at
  // the tap, read fresh by a `prepare`. The next send from the field carries it with `override`, so the
  // bridge types only while the screen still hashes the same. One send; any answer disarms it.
  const [overrideHash, setOverrideHash] = useState<string | null>(null);
  // A sign-in field ends the arm (the M102 review, L): the arm was for another screen, a code never goes with
  // `override` or its rows hash, and an arm left standing would go out with the next normal send after the field.
  useEffect(() => {
    if (secretField) setOverrideHash(null);
  }, [secretField]);
  // The send in flight is the one "Send past this screen" armed (not a commit tap's override): only its refusal
  // re-arms on the rows the bridge read now.
  const typeAnywaySendRef = useRef(false);
  // What Take over last copied from the terminal (lib/same-draft.ts).
  const takenOverRef = useRef<string | null>(null);
  const direct = useDirectTyping({
    paneKey: `${scopeId}\0${paneId}`,
    inputRef,
    // The ref, not `input`: the password-prompt handoff clears the draft and arms in one tick.
    replyDraft: () => inputValueRef.current,
    canActivate: () => !(directSuspended || sending || uploading),
    // Why a tap on Type armed nothing (M102 spec 11): the lock's words, a send or an upload that runs, or the
    // idle cover and the catch-up after it.
    refusalWords: () => {
      if (locked) return lockWords ?? unreachableWords;
      if (sending || uploading) return translate("composer.tap.typeBusy");
      return translate("composer.tap.typeWait");
    },
    // Field locks and the idle cover both revoke direct mode. A LOST CONNECTION is deliberately
    // not added here: the mode already disarms on a failed batch, the same event observed directly
    // rather than inferred from a timer, whether or not a banner has declared the connection lost.
    suspended: directSuspended,
    sendKeys: pressKeys,
    onActivate: () => {
      sendConfirm.reset();
      setSendRefusal(null);
      noticeNoEcho(null); // the notice's whole job was to get you here
      // The field is a live keyboard from here, not a draft, so an Undo would have nowhere to go.
      endUndoWindow();
    },
    focusInput: focusInputEnd,
    // Identity for the agent-change disarm: the mode belongs to the session
    // that armed it. "shell" when the pane has no agent (agent exits, pane
    // falls back to shell) — a change there disarms with a notice.
    agentKey: agent ?? "shell",
  });
  // The mask belongs to the handoff's armed session only. A refused arm, a Stop or any disarm ends
  // it, so a later Type mode armed by hand shows clear text.
  useEffect(() => {
    if (handoffMask && !direct.active) setHandoffMask(false);
  }, [direct.active, handoffMask]);

  // ── VOICE (ADR 0029) ──────────────────────────────────────────────────────────────────────────
  //
  // `null` unless the bridge published a provider AND this browser can actually record — one
  // predicate in lib/stt.ts, so the button here and the row in Settings can never disagree. Absent
  // is the feature being off: no button at all, not a disabled one.
  const stt = useSttCapability();
  // THE TWO ENGINES (ADR 0096). The microphone exists when the host has a provider, or when this
  // device chose "On this phone" and the phone can run it. It is ENABLED when the host's provider can
  // serve, or the phone engine is the one that will run: a phone-only device has no host provider
  // to be unavailable. The engine is the phone's whenever the device chose it and the browser can run
  // it; the recorder reads that once, as the clip starts. A phone whose copy is gone stays on the
  // phone engine (`paused`): the clip fails there with the reason and offers Send to host as a tap,
  // and never reaches the host by itself (ADR 0096 Decision 12).
  const phoneUse = usePhoneEngineUse();
  const phoneUsable = phoneUse === "phone";
  const micShown = stt !== null || phoneUsable;
  const micAvailable = phoneUsable || stt?.available === true;
  const handsFree = useHandsFree();
  // The microphone is armed state, and it obeys the same rules as "Type into terminal": it dies on a
  // pane switch, on any composer lock, and on a hidden page, and it is never persisted. The clip is
  // DISCARDED on each of those, not finished — see the hook's header for why an orphaned transcript
  // is worse than no transcript.
  const recorder = useSttRecorder({
    enabled: micAvailable && !locked && !direct.active,
    engine: phoneUse === "host" ? "host" : "phone",
    host: stt,
    paneKey: `${scopeId}\0${paneId}`,
    suspended: locked || direct.active,
    onTranscript: acceptTranscript,
    onError: (message) => setStatus(message, "error"),
  });
  // ── THE ORBIT TURNS WHILE THE OPERATOR'S WORK IS IN FLIGHT (lib/busy.ts) ───────────────────────
  //
  // Three intervals, declared where the state already lives, so the Collie mark in the header spins
  // for exactly as long as the work does and not a frame longer. `sending` spans the whole Send
  // Protocol request (the bridge reads, types, checks and presses Enter), which is the interval the
  // operator is actually waiting through; `uploading` spans the attachment POST; the recorder's
  // `transcribing` phase spans the trip to the provider. Each is a boolean this component already
  // renders from, so nothing new is tracked: the mark just reads what the composer already knows.
  //
  // NOT the poll, and not `recorder.busy`: the poll is ambient (lib/busy.ts says why at the counter),
  // and a RECORDING is the operator working, not the app — the voice takeover already says
  // so, in words, and a spinning mark would claim the phone was busy while it waits on a human.
  useBusyWhile(sending);
  useBusyWhile(uploading);
  useBusyWhile(recorder.phase === "transcribing");

  // Whether the round button at the end of the row is the microphone rather than Send. True only on
  // an EMPTY box, which is the one state where Send can do nothing anyway; the first character typed
  // hands the button straight back. `direct.active` keeps it, because there the same button is the
  // "stop typing into the terminal" control and that must not be displaceable.
  // A chip is something to send (ADR 0060), so a box holding only chips shows Send, not the mic.
  // Message mode (M62): "Send as message" from the Send button's long press, and a Reply handed in by
  // the pane's Messages sheet. The draft goes when the bridge took the message, as a reply's does.
  const walky = useWalkyComposer({
    paneId,
    instance,
    scope,
    stamp: draftNow,
    onTaken: (sent) => {
      clearSentDraft(sent);
      revalidator.revalidate();
    },
    onChanged: () => revalidator.revalidate(),
  });

  // Deliver now, from the held mark: the call, then the note over the box that the person's text stays.
  const { delivered, tooLate } = walky;
  const deliverNow = useMemo(
    () =>
      onDeliverNow === undefined
        ? undefined
        : async (id: string) => {
            const end = await onDeliverNow(id);
            // "gone": it no longer waited at the tap, so no note says delivered or still waiting.
            if (end === "gone") tooLate();
            // "unknown": it may have arrived, so no note says delivered; the row says the rest.
            else if (end !== "unknown") delivered();
            return end;
          },
    [onDeliverNow, delivered, tooLate],
  );

  const hasDraft = input.trim() !== "" || attachments.length > 0;
  const micIsPrimary = micShown && !direct.active && !hasDraft;
  // The Send button's hold (M62). Offered only where a message could leave: not on a locked field, not
  // offline, not while Type mode owns the button as its Stop control, and not mid-send.
  const canMessage = hasDraft && !starting && !locked && !offline && !direct.active && !sending && !walky.sending;
  // M69: the Steer row of that menu. Only while the turn reads running, only where the bridge says the
  // profile has a steer key, and never for a reply in message mode (a walky message always queues).
  const steerRow = canSteer === true && shownSurface.turn === "running" && walky.aim === null;
  // The Send button when it cannot act: it stays focusable and under the finger instead of `disabled`.
  const sendInert = locked || sending || ((starting || offline) && !direct.active);
  // THE BOX IS OFF WHILE A LAUNCH STARTS (Altan, 2026-11-17): a launch this phone started refuses every send until
  // the bridge has read the agent's first screen (`starting`, hooks/use-startup-readiness.ts: at most
  // STARTUP_GATE_MS, 2 minutes, then it ends by itself), so the field is off for exactly that time, in the look of a
  // locked one, and its placeholder says "Starting…". Type mode is not held (it sends keys, `sendInert` above lets it
  // through), and a real lock keeps its own words. The draft is not touched: it comes back editable with the box.
  // A box the phone cannot read live (a failed read, a reconnect, a stale copy) is not held either: it takes the
  // ordinary offline rules, where the draft is saved and nothing is sent, and the hold comes back with the read.
  const startHeld = starting && !locked && !offline && !direct.active;
  const sendHold = useLongPress(canMessage ? () => setSendMenu(true) : undefined);

  // ── THE VOICE TAKEOVER (design 3.3) ───────────────────────────────────────────────────────────
  //
  // Open for exactly as long as a clip exists: the permission prompt, the recording and the
  // transcription. It is drawn absolutely over this block (below), so opening it moves nothing.
  const takeoverOpen = recorder.busy;
  // The block's bottom padding. Named once because the takeover repeats it on its own column, which
  // is what puts OK on the mic's exact spot. See `composing` on the props above for the why.
  const blockPad = composing ? "pb-2" : "pb-[calc(env(safe-area-inset-bottom)_+_0.5rem)]";
  const blockRef = useRef<HTMLDivElement>(null);
  const openedByKeyboard = useRef(false);
  // Which mic opened the takeover, so focus returns to that button: the round primary one on an empty
  // box, or the small one beside Attach while the box holds a draft.
  const micOpener = useRef<"primary" | "draft">("primary");
  // When the takeover goes away, focus goes back to the round button at the end of the row (the mic,
  // or Send once a transcript landed), but only if focus was on the takeover or nowhere: a pane
  // switch that moved focus elsewhere is not ours to take back.
  const wasTakeoverOpen = useRef(false);
  useEffect(() => {
    const returning = wasTakeoverOpen.current && !takeoverOpen;
    wasTakeoverOpen.current = takeoverOpen;
    if (!returning) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && !blockRef.current?.contains(active)) return;
    // The controls were `inert` and `invisible` a moment ago, and WebKit does not count them
    // focusable until it has painted them back: the buttons carry `transition-all`, which includes
    // `visibility`, so for the first frame or few after the takeover goes the round button still
    // computes `hidden` there and `focus()` is a silent no-op (measured: about 1 run in 20 in
    // `voice-takeover.spec.ts`, a keyboard user left with focus on the body). So ask each frame
    // until the focus took, for at most a quarter of a second, and stop the moment it took or the
    // operator put focus somewhere of their own.
    let frame = 0;
    let frames = 0;
    const settle = () => {
      const block = blockRef.current;
      const target =
        (micOpener.current === "draft"
          ? block?.querySelector<HTMLElement>('[data-slot="composer-mic-draft"]')
          : null) ?? block?.querySelector<HTMLElement>('[data-slot="composer-primary"]');
      if (!target) return;
      const now = document.activeElement;
      if (now !== null && now !== document.body && !blockRef.current?.contains(now)) return;
      target.focus({ preventScroll: true });
      if (document.activeElement === target || (frames += 1) >= TAKEOVER_FOCUS_FRAMES) return;
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [takeoverOpen]);

  /**
   * What happens to a finished transcript.
   *
   * DEFAULT: it lands in the draft at the caret, and the operator reads it before sending — a
   * transcript is text of unusually low confidence going into a real terminal.
   *
   * HANDS-FREE: it goes out through `send()`, the same Send Protocol request the Send button makes,
   * with the bridge's guard intact (ADR 0029: through the guards, never around them). Three
   * things withdraw it, and all three fall back to inserting rather than refusing:
   *
   *  • **A draft is already in the box.** Merging dictated words onto text the operator typed and
   *    sending the result would send a sentence nobody has read. The two get combined in the box
   *    instead, where the Send button is still theirs to press.
   *  • **A password prompt is on screen** (ADR 0017). Typing behaves the same way there — the pane
   *    gets nothing until the operator acts — and a spoken secret is the last thing to auto-submit.
   *  • **The composer can't send at all** (the field is locked, the pane is offline, or a modal ask
   *    owns the keyboard). `send()` would refuse anyway; inserting keeps the words.
   */
  function acceptTranscript(transcript: string) {
    const draftEmpty = inputValueRef.current.trim() === "" && attachmentsRef.current.length === 0;
    const mayHandsFree =
      handsFree && draftEmpty && noEchoRef.current === null && !starting && !locked && !offline && slot !== "answer";
    if (mayHandsFree) {
      void send(transcript, false);
      return;
    }
    insertTranscript(transcript);
  }

  /** Splice a transcript into the draft AT THE CARET (the field is where the operator left it, and
   *  dictating a clause into the middle of a sentence is the whole point of a caret), padded with a
   *  space when it would otherwise weld itself to the word in front of it. */
  function insertTranscript(transcript: string) {
    direct.deactivateSilently();
    const el = inputRef.current;
    const prev = inputValueRef.current;
    const start = el?.selectionStart ?? prev.length;
    const end = el?.selectionEnd ?? prev.length;
    const before = prev.slice(0, start);
    const after = prev.slice(end);
    const inserted = before !== "" && !/\s$/.test(before) ? ` ${transcript}` : transcript;
    updateInput(`${before}${inserted}${after}`);
    const caret = start + inserted.length;
    // Deferred like every other focus in this component: React has to swap the controlled value
    // before a selection range means anything.
    setTimeout(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(caret, caret);
    }, 0);
  }

  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The timer that shows the preview once the send is slow, and the tap it counts from.
  const lastSentShowRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapAtRef = useRef(0);
  // What we last sent, and when — so we can recognise our OWN reply momentarily echoing on the "❯"
  // line (between the bridge's type and its Enter) and NOT treat it as a stranded draft. A
  // ref, not state: it feeds a render-time derivation but must not itself trigger re-renders.
  const lastSentRef = useRef<{ text: string; at: number } | null>(null);
  // Trailing-edge debounce for post-keypress revalidation: a burst of raw key sends (arrow-key
  // spam) coalesces into a single pane refetch instead of one per press.
  const keyRevalidateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The pane's harness adapter, resolved HERE (this is where the agent is known) so the neutral
  // draft helpers below stay harness-free: they take the capability, never the grammar. Undefined for
  // any agent without an adapter, which is exactly the "no idea" case those helpers already handle.
  const adapter = adapterFor(agent ?? undefined);

  // Guard against a false stranded-draft: if the detected draft is what we JUST sent, it's our own
  // reply still echoing on the "❯" line before the bridge's Enter, so suppress the preview. Applied
  // to the raw and the stabilised value alike (during the echo both carry our text). Recomputed each
  // render (each poll re-renders), so it
  // lapses on its own once the grace expires or the echo resolves; a genuinely stranded draft (never
  // matches a recent send) is untouched.
  const suppressEcho = (draft: string | null): string | null => {
    if (
      draft !== null &&
      lastSentRef.current !== null &&
      Date.now() - lastSentRef.current.at < SENT_ECHO_GRACE_MS &&
      isSelfEcho(draft, lastSentRef.current.text, adapter?.draftCarriesSend)
    ) {
      return null;
    }
    return draft;
  };
  // effectiveStable gates the preview's APPEARANCE (stabilised value); effectiveRaw is the live line
  // its text tracks.
  // A sign-in field's text is no draft to take over: it is a secret, and the field may show only its mask.
  const effectiveStable = secretField || emptyOnly ? null : suppressEcho(terminalDraft);
  const effectiveRaw = secretField || emptyOnly ? null : suppressEcho(rawTerminalDraft);

  const startMessage = walky.startMessage;
  // The latest `send`, for the handle's `sendViewTap`: the handle is made once per `startMessage`, and a
  // send must read this render's gates (sending, locked, the Surface), never the first render's.
  const sendViewTapRef = useRef<(tap: ViewTap) => Promise<ViewSendResult>>(() => Promise.resolve({ sent: false, line: null, code: null }));
  const padKeysRef = useRef<(keys: string[]) => Promise<boolean>>(() => Promise.resolve(false));
  const typeAnywayRef = useRef<() => void>(() => undefined);
  const markArrivedRef = useRef<() => Promise<ArrivedAnswer>>(() => Promise.resolve("failed"));
  const closeCannotTellRef = useRef<() => void>(() => undefined);
  const answerAgainRef = useRef<() => void>(() => undefined);
  const sendLineRef = useRef<(line: string) => Promise<boolean>>(() => Promise.resolve(false));
  const lineCanStartRef = useRef<() => boolean>(() => false);
  const keepLineRef = useRef<(line: string) => void>(() => undefined);
  const takeInRef = useRef<(text: string) => void>(() => undefined);
  const insertDraftRef = useRef<(text: string) => void>(() => undefined);
  useImperativeHandle(
    ref,
    () => ({
      focusInput: focusInputImmediately,
      startMessage: (aim) => {
        startMessage(aim);
        focusInputImmediately();
      },
      sendViewTap: (tap) => sendViewTapRef.current(tap),
      padKeys: (keys) => padKeysRef.current(keys),
      typeAnyway: () => typeAnywayRef.current(),
      markArrived: () => markArrivedRef.current(),
      closeCannotTell: () => closeCannotTellRef.current(),
      answerAgain: () => answerAgainRef.current(),
      sendLine: (line) => sendLineRef.current(line),
      lineCanStart: () => lineCanStartRef.current(),
      keepLine: (line) => keepLineRef.current(line),
      takeIn: (taken) => takeInRef.current(taken),
      insertDraft: (draft) => insertDraftRef.current(draft),
    }),
    [startMessage],
  );

  useEffect(
    () => () => {
      if (sentTimer.current) clearTimeout(sentTimer.current);
      if (lastSentTimerRef.current) clearTimeout(lastSentTimerRef.current);
      if (lastSentShowRef.current) clearTimeout(lastSentShowRef.current);
      if (keyRevalidateTimer.current) clearTimeout(keyRevalidateTimer.current);
      for (const attachment of attachmentsRef.current) revokePreview(attachment);
      // An open Undo window dies with the view, and so do the previews it was holding.
      for (const attachment of clearedDraftRef.current?.attachments ?? []) revokePreview(attachment);
    },
    [],
  );

  // When the mirror delivers fresh output (text changed), the send has been echoed back — clear the
  // pending preview immediately regardless of the 6s fallback timer.
  useEffect(() => {
    setLastSent(null);
    if (lastSentTimerRef.current) {
      clearTimeout(lastSentTimerRef.current);
      lastSentTimerRef.current = null;
    }
    // A send echoed within `SEND_SLOW_MS` never shows the preview: the wait for it ends here too.
    if (lastSentShowRef.current) {
      clearTimeout(lastSentShowRef.current);
      lastSentShowRef.current = null;
    }
  }, [text]);

  // Block a self-update reload while there's unsent work here: real typed text OR an upload in flight.
  // The composer input is phone-owned, so any non-empty value is genuine unsent work. A terminal draft
  // is SAFE on its own — it lives on the "❯" line and its preview re-derives after a reload — so it
  // never holds. When held, the self-updater shows the "tap to update" banner instead and updates once
  // the hold clears (see lib/self-update.ts). Keyed by pane so panes don't clobber each other's hold.
  // An open Undo window from the belt's X holds too: the box looks empty, but the draft it held is
  // still one tap from coming back, and a reload would take that tap away.
  useHoldReload(
    `composer:${paneId}`,
    hasDraft ||
      calmHeld ||
      putBackList.length > 0 ||
      clearedDraft !== null ||
      direct.active ||
      direct.value !== "" ||
      direct.busy ||
      uploading ||
      editSession !== null,
  );

  // Preview appearance latch. A STABLE, non-echo, not-already-handled draft flips the preview on —
  // this is the ONLY gate that waits for the 1.5s stability, so a blip or an in-flight send never
  // flashes it. Deliberately one-directional: once latched, rapid host typing (which keeps blanking
  // the stabilised value) can't turn it back off — the raw-tracking + unlatch effects own the hide
  // side. Skipped when the pane is gone, and while a send is in flight: the staged line then
  // carries our own text (attachments go out as host paths), and even a foreign draft waits until
  // the send completes rather than fighting it for the mirror.
  useEffect(() => {
    if (gone || sending) return;
    if (effectiveStable !== null && normalizeDraft(effectiveStable) !== handledKey) {
      setPreviewLatched(true);
    }
  }, [effectiveStable, handledKey, gone, sending]);

  // Unlatch when the host clears the "❯" line — the draft was submitted or wiped on the host, or our
  // own send echoed back and got suppressed to null. The preview unmounts on the next render. Also
  // forget the handled key: it exists only to stop the JUST-handled text re-latching before the line
  // clears — once the line has actually emptied, a later re-strand of the same text is a fresh draft
  // and must surface again (without this, taking over "continue" once muted every future "continue"
  // in the pane until you navigated away).
  useEffect(() => {
    if (effectiveRaw === null) {
      setPreviewLatched(false);
      setHandledKey(null);
      setPreviewDismissed(false);
    }
  }, [effectiveRaw]);

  // The journal settling an `unknown` send (#511): the sent text has landed as a user turn, so it
  // DID go through — however the person got it submitted. The notice and any offer retire, and the
  // draft goes ONLY while the field still holds exactly what it held at the tap: words typed since
  // are the person's next message, never this send's to clear. No "Sent ✓" and no preview — the
  // phone never saw this send land; it only stops claiming the outcome is unknown. A stranded
  // terminal line still echoing the same text is marked handled, as a verified send marks it, so
  // the "Draft in terminal" preview drops instead of outliving its own submission.
  useEffect(() => {
    if (pendingUnknown === null || chatEntries === undefined) return;
    if (findUnknownSendMatch(pendingUnknown, chatEntries) === undefined) return;
    setPendingUnknown(null);
    setUnknownAnswer(null);
    forgetUnknownSend(scope, paneId, pendingUnknown.sentText, isShell); // it went: nothing is left to ask about
    setProtocolOffer(null);
    setSendRefusal(null);
    if (
      pendingUnknown.isDraft &&
      inputValueRef.current === pendingUnknown.draftText &&
      composeLine(inputValueRef.current, attachmentsRef.current, isShell) === pendingUnknown.sentText
    ) {
      clearComposedDraftRef.current();
    }
    if (effectiveRaw !== null && normalizeDraft(effectiveRaw) === normalizeDraft(pendingUnknown.sentText)) {
      setHandledKey(normalizeDraft(effectiveRaw));
      setPreviewLatched(false);
    }
  }, [pendingUnknown, chatEntries, effectiveRaw, isShell, scope, paneId]);

  // Show the preview while it's latched, the host line still carries a (non-echo) draft, and the user
  // hasn't already handled this exact text. Its displayed text is the LIVE raw line — host typing
  // streams straight into it (display-only; it can never write back into the phone-owned input). There
  // is no dismiss action — this is the ONLY way the preview hides short of the host line itself
  // clearing, since a draft that still normalises to `handledKey` is the one the user just took over
  // or sent, not a fresh one to re-show. Not gated on `locked`: read-only devices get the preview +
  // Take over (a local text copy); only the actual Send stays gated.
  const showPreview =
    !gone &&
    !sending &&
    previewLatched &&
    effectiveRaw !== null &&
    normalizeDraft(effectiveRaw) !== handledKey;

  // The floating notice (ADR 0061). The wrapper passes touches through (`pointer-events-none`) and
  // the notice takes them back, so the mirror under the empty part of the slot still scrolls.
  // `floating` below puts it in the pane view's slot when there is one; otherwise it floats above
  // this composer's own top edge.
  const draftNotice =
    ruledDraft === true && !gone && !screen?.on ? (
      <div data-slot="terminal-draft-notice" className="pointer-events-none">
        <TerminalOnlyDraft onOpen={screen?.onToggle} />
      </div>
    ) : showPreview && !previewDismissed && effectiveRaw !== null ? (
      <div data-slot="terminal-draft-notice" className="pointer-events-none">
        <TerminalDraftPreview
          text={effectiveRaw}
          // No Take over when the line is only the harness's own opaque token (Claude's
          // `[Pasted text #N +M lines]`): pulling that into the composer would send the literal
          // string. The preview keeps showing it — the screen really does say that.
          onTakeOver={adapter?.draftIsOpaque?.(effectiveRaw) ? null : takeOverDraft}
          onDismiss={() => setPreviewDismissed(true)}
        />
      </div>
    ) : null;

  // The offline draft note shares that place, and it holds one notice: when both are due, the
  // terminal draft wins and the note waits (still `shown`) until that notice is gone or dismissed.
  const offlineNote =
    draftNotice === null && draftNote === "shown" && offline ? (
      <div data-slot="offline-draft-note" className="pointer-events-none">
        <OfflineDraftNote onDismiss={() => setDraftNote("spent")} />
      </div>
    ) : null;
  const floatingNotice = draftNotice ?? offlineNote;

  // The sends the bridge holds for this pane (M56 spec 15) float in the same place as ONE card, so a
  // held send moves nothing (ADR 0061, amended 2026-10-18). It is keyed by pane: the card's Show all
  // is per pane and in memory, and a pane switch starts it collapsed. Rendered only while there is a
  // row, so an empty queue leaves nothing in the slot.
  // A WalkyTalky message's row is left out (`drawnHeldRows`): its mark and the Messages sheet carry it.
  const drawnHeld = heldRows === undefined ? undefined : drawnHeldRows(heldRows);
  // A line the bridge held leaves Chat in the frame its held row arrives above the box (M104), before the paint.
  useLayoutEffect(() => {
    const handover = handoverRef.current;
    if (handover === null || heldRows === undefined || !heldRows.some((row) => row.requestId === handover.requestId)) return;
    handoverRef.current = null;
    dropPending(handover.key, [handover.id]);
  }, [heldRows]);
  const heldCard =
    drawnHeld !== undefined && drawnHeld.length > 0 ? (
      <HeldCard
        key={`${scopeId}|${paneId}`}
        paneId={paneId}
        scope={scope}
        rows={drawnHeld}
        canAct={!locked}
        canSend={isLead(scope)}
        canActOnDraft={!emptyOnly}
        onTerminal={!screen?.on ? screen?.onToggle : undefined}
        sending={sending || starting}
        onSend={resendHeld}
        onChanged={onSent}
        onReturn={(words) => returnHeldWords(words, paneId)}
        onSendNow={sendHeldNow}
        {...(heldScreen === undefined ? {} : { screen: heldScreen })}
      />
    ) : null;

  // Report a problem (ADR 0123): after three failed sends in a row on this pane, a card offers the report
  // sheet. It floats with the others, under the held card, so it moves nothing; the cross keeps it quiet
  // until the streak ends. Off on a crew member's pane (the next slice) and when Settings turned it off.
  const reportCard =
    reportOn && reportCount > 0 ? (
      <ReportCard
        count={reportCount}
        onReport={() => openReport({ paneId, scope, requestIds: streakIds(reportKey) })}
        onClose={() => closeTrouble(reportKey)}
      />
    ) : null;

  // The place both float in: a column, the held card on top and the draft or offline notice nearest
  // the belt, with a small gap. Pass-through wrapper (`pointer-events-none`); each card takes touches
  // back. In the pane view's slot the slot does the positioning; alone, the column floats above this
  // composer's own top edge. No `Collapse`: it is absolute, so it holds no space at all.
  // The last Clear's answer floats nearest the belt (ADR 0116, the Clear paragraph): its words, and Restore
  // while the cleared text is kept, the box reads empty and no dialog owns the keys, so the text is never
  // typed into a dialog or onto a draft.
  const restoreOpen =
    !emptyOnly && clearNote !== null && clearNote.draft !== null && clearNote.seenEmpty && way.keysSendable && shownSurface.composer === "empty" && shownSurface.modal === "none";
  const clearCard =
    clearNote !== null && clearNote.paneId === paneId ? (
      <ClearNotice refusal={clearNote.refusal} onRestore={restoreOpen ? () => void restoreDraft() : null} restoring={restoring} onDismiss={() => setClearNote(null)} />
    ) : null;
  const floating =
    sendToast.held !== null || heldCard !== null || reportCard !== null || floatingNotice !== null || clearCard !== null || (floatingHint !== undefined && floatingHint !== null) ? (
      <div
        data-slot="floating-cards"
        className={cn(
          "pointer-events-none flex flex-col gap-1.5",
          draftNoticeSlot ? undefined : "absolute inset-x-3 bottom-full z-20 mb-2",
        )}
      >
        {/* First, so the column's bottom edge is the belt's and the toast coming or going moves no card under it. */}
        {sendToast.held !== null && <SendToast text={sendToast.held} open={sendToast.open} />}
        {heldCard}
        {reportCard}
        {floatingNotice}
        {clearCard}
        {floatingHint}
      </div>
    ) : null;

  // Take over: the explicit "I'll handle this on mobile now" action. One-shot COPY of the current raw
  // draft into the composer (set on an empty input, else appended on a new line so mobile-typed work
  // survives), mark that exact text handled (so it can't instantly re-latch the preview — the raw line
  // still holds it until the host clears it), and hide the preview. No keys touch the terminal here,
  // and the phone never sweeps the line: a send onto it meets the bridge's draft offers. If the host
  // keeps typing and produces a DIFFERENT draft afterwards, the preview honestly reappears with the
  // new text.
  function takeOverDraft() {
    if (effectiveRaw === null) return;
    const draft = effectiveRaw;
    direct.deactivateSilently();
    takenOverRef.current = draft;
    updateInputFrom((prev) => (prev.trim() ? `${prev.trimEnd()}\n${draft}` : draft));
    setHandledKey(normalizeDraft(draft));
    setPreviewLatched(false);
    focusInputEnd();
  }

  // The operator's own palette rows, resolved against the shipped catalog for both the button's
  // visibility test here and the palette's own list below (same call, same arguments).
  const operatorCommands = useOperatorCommands();
  const claudeCommands = useClaudeCommands(drawer === "cmd", agent, paneId, scope, operatorCommands);
  const commands = commandsFor(agent, operatorCommands, claudeCommands);
  const todoList = todos ?? [];
  const todoDone = todoList.filter((item) => item.status === "completed").length;
  const todoLabel =
    todoList.length > 0
      ? translate("composer.controls.tasks", { done: todoDone, total: todoList.length })
      : "";
  // The running subagents: the agents mark on the belt's fixed block, and the Agents sheet it opens
  // (agents-sheet.tsx). The list is a sheet over the page, not a dock in flow, so opening it moves
  // nothing (Altan, 2026-10-19: "we hate layout shifts"). A tap on a row opens the SAME sheet an Agent
  // card in Chat opens (subagent-sheet.tsx), through the context the pane route provides, as a second
  // layer over the list: the list stays open under it, so closing the transcript comes back to it.
  const subagentList = subagents ?? [];
  const agentsLabel =
    subagentList.length > 0 ? translate("composer.controls.agents", { count: subagentList.length }) : "";
  const [agentsOpen, setAgentsOpen] = useState(false);
  const subagentSheet = useContext(SubagentSheetCtx);
  const beltSubagent = useRef<SubagentTarget | null>(null);
  const openSubagent = (subagent: PaneSubagent) => {
    if (subagentSheet === null) return;
    // `agent` is the name `agentLabel` draws; absent, the sheet reads plain "Agent", as a card does.
    const target: SubagentTarget = {
      cardKey: `${BELT_SUBAGENT_KEY}${subagent.agentId}`,
      agent: subagentName(subagent),
      summary: subagent.description,
      agentId: subagent.agentId,
      status: "running",
    };
    beltSubagent.current = target;
    subagentSheet.open(target);
  };
  // Both sheets hear one Escape (each listens on the window), so the list ignores a close while a
  // transcript it opened stands over it: Escape takes the top layer away and leaves the list.
  const transcriptOver = subagentSheet?.activeCardKey?.startsWith(BELT_SUBAGENT_KEY) === true;
  const closeAgents = () => {
    if (!transcriptOver) setAgentsOpen(false);
  };
  // A sheet opened from the belt has no Chat card to tell it the subagent ended. When the subagent
  // leaves the running list, the sheet hears it from here, stops polling and shows the report.
  const runningIds = subagentList.map((s) => s.agentId).join(" ");
  const activeSheetKey = subagentSheet?.activeCardKey ?? null;
  const syncSubagent = subagentSheet?.sync;
  useEffect(() => {
    const target = beltSubagent.current;
    if (target === null || syncSubagent === undefined || activeSheetKey !== target.cardKey) return;
    if (target.agentId !== undefined && runningIds.split(" ").includes(target.agentId)) return;
    syncSubagent({ ...target, status: "done" });
  }, [activeSheetKey, runningIds, syncSubagent]);
  // The background jobs (issue 670, ADR 0128): the jobs mark beside the agents mark, and the Jobs sheet
  // it opens, a sheet over the page for the same reason. The badge counts the running ones; the mark
  // stays while a job that ended in the last minutes is listed, so its result can be read.
  const jobList = jobs ?? [];
  const runningJobs = jobList.filter((job) => job.endedAt === undefined).length;
  const jobsLabel = jobList.length > 0 ? translate("belt.jobs.label", { count: runningJobs }) : "";
  const [jobsOpen, setJobsOpen] = useState(false);
  // The pinned messages (M90): the pins mark beside the jobs mark, and the Pins sheet it opens. The mark and the sheet
  // go together when the last pin is unpinned, because both read the same count.
  const pinCount = pins?.count ?? 0;
  const pinsLabel = pinCount > 0 ? translate("pins.belt.label", { count: pinCount }) : "";
  const [pinsOpen, setPinsOpen] = useState(false);
  // The last Unpin shuts the sheet for good: a pin made later must not find it still "open" and pop it up.
  // The sheet and the mark it was opened from both leave then, so focus goes to the belt instead of nowhere.
  useEffect(() => {
    if (pinCount > 0 || !pinsOpen) return;
    setPinsOpen(false);
    document.querySelector<HTMLElement>('[data-slot="composer-actions"] button')?.focus();
  }, [pinCount, pinsOpen]);
  // The suggestions above the box read the agent's command list only (the shipped catalog, or the
  // operator's rows): never the skill and command files the palette finds on disk.
  const commandSuggestions = locked || direct.active || isShell ? [] : suggestCommands(input, commandsFor(agent, operatorCommands));
  // What this collie takes as an attachment, off the same one-shot /api/config read. On a bridge
  // that publishes nothing (older than the field, or the read has not landed) `uploadLimits` answers
  // with the contract that shipped before attachments — images, 10 MB — so the button is never
  // dead and never offers what this host would refuse.
  const limits = uploadLimits(useUploadCapability());
  const accept = acceptAttribute(limits);
  // Whether the attach button ASKS. On a host that takes images and nothing else there is one
  // answer, so it opens the camera roll and no sheet is drawn.
  const asksWhich = offersFiles(limits);
  const [picking, setPicking] = useState(false);
  // The Send button's long-press menu (M62): one row today, "Send as message". Opened by a HOLD, never
  // armed by it: the row is a named choice, and the hold alone sends nothing.
  const [sendMenu, setSendMenu] = useState(false);
  /**
   * THE ATTACH BUTTON'S OWN PRESS ECHO.
   *
   * Every other control on this row acknowledges a tap by changing what is on screen at once: Send
   * empties the box, the mic starts counting, a key press flips its row accent. Attach hands the
   * tap to something that is NOT on screen yet — a sheet 240ms away, or a native picker whose delay
   * belongs to the phone and not to this app — so for that beat the tap looked lost.
   *
   * Two channels, deliberately, and the buzz is the one that matters: it lands under the thumb
   * before any pixel can (`lib/haptics.ts`'s whole argument). The accent tone is the same "your
   * press landed" language `quick-actions.tsx` and the dialog option rows already speak, so this
   * adds no new vocabulary — only a control that was missing it.
   *
   * NOT `useActionEcho`: that hook's phases are about a bridge accepting an action, and there is no
   * bridge here. Opening a picker is fire-and-forget, so the echo is a timer and nothing else.
   */
  const [pressed, setPressed] = useState(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (pressTimer.current !== null) clearTimeout(pressTimer.current);
    };
  }, []);

  function echoAttachPress() {
    buzz();
    setPressed(true);
    if (pressTimer.current !== null) clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => setPressed(false), ATTACH_PRESS_MS);
  }
  // The Keys tray's preset row, resolved the same way from the same one-shot read of /api/config.
  const keyPresets = ctrlPresetsFor(agent, useOperatorKeys());
  // The key board (ADR 0092): the pad the Keys dock draws. A hook, so an edit made in the
  // editor sheet shows in the dock at once.
  const keyBoard = useKeyBoard();
  const [keysEditorOpen, setKeysEditorOpen] = useState(false);
  // Empty on every adapter that refuses nothing, and empty for Herdr's six as far as this tray is
  // concerned — it offers none of the paging/edit keys Herdr rejects, so nothing greys out there.
  const unsupportedKeys = useMuxUnsupportedKeys();

  function focusInputImmediately() {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }

  function focusInputEnd() {
    setTimeout(focusInputImmediately, 0);
  }

  // SENT (M61): on a shell pane, the lines sent through Collie come back from a sheet (the belt's
  // Sent, or the strip's "All") and as suggestions above the box. Both only put a line in the box.
  // Sending it is the person's own tap on Send, which runs the ordinary Send Protocol with a request
  // id of its own.
  const [sentOpen, setSentOpen] = useState(false);
  // Whether the text box has focus: the suggestion strip is there only then, like a keyboard's.
  const [boxFocused, setBoxFocused] = useState(false);
  const suggestionsOn = isShell && sentSuggestionsOf(prefs);
  const suggestions = useSentSuggestions({ enabled: suggestionsOn, scope, cwd });
  function pickSent(line: string) {
    direct.deactivateSilently();
    updateInput(line);
    focusInputEnd();
  }

  /** What the box holds now: its text and its chips. Read when a send starts, it says what went out. */
  function draftNow(): ComposerDraftNow {
    return { text: inputValueRef.current, chips: attachmentsRef.current };
  }

  /** The draft of a send that landed goes only while the box still holds what went out (as the `unknown`
   *  path settles it). A box that still begins with the sent text keeps only what came after it (leading
   *  whitespace trimmed), stored as the draft, with the chips added since; the chips that went out leave
   *  with their markers. A box edited inside the sent text keeps everything: nothing says what is new.
   *  No snapshot: the box goes whole. */
  function clearSentDraft(sent: ComposerDraftNow | undefined) {
    if (sent === undefined || inputValueRef.current === sent.text) return clearComposedDraft();
    const wentOut = (a: ComposerAttachment) => sent.chips.some((c) => c.n === a.n && c.path === a.path);
    const now = inputValueRef.current;
    let kept = sent.text !== "" && now.startsWith(sent.text) ? now.slice(sent.text.length).trimStart() : now;
    for (const a of attachmentsRef.current.filter(wentOut)) {
      revokePreview(a);
      kept = removeMarker(kept, markerFor(a));
    }
    attachmentsRef.current = attachmentsRef.current.filter((a) => !wentOut(a));
    setAttachments(attachmentsRef.current);
    updateInput(kept);
  }

  // What a confirmed send (`sent` or `effective`) does to this composer: the draft goes, the check
  // mark flashes, the pill says sent, the preview keeps the text.
  // `note` says where the text went: out (`sent`), into the harness's own queue (`queued`), or into the
  // bridge's held row above the box (`held`), which is not a send yet and so leaves no "You sent" preview.
  function afterVerifiedSend(t: string, isDraft: boolean, note: "sent" | "queued" | "held" | "steered" | "queuedInstead" = "sent", sent?: ComposerDraftNow) {
    // Read before the draft is cleared below: a text for a sign-in field is not repeated on screen.
    const secret = secretFieldRef.current || secretDraftRef.current;
    // The bridge has a new line now (a shell pane only: the read is off elsewhere).
    suggestions.refresh();
    // Phone-owned input, cleared once the reply is on its way. Via updateInput, so the stored
    // draft goes with it (an empty value removes the key).
    // The chips go with the text: their paths were in the line that just went out.
    // A box that let go of the text at the tap (M104) holds only what was typed since: nothing of it goes.
    if (isDraft && calmRef.current === null) clearSentDraft(sent);
    // Remember what/when we sent, so the next few polls recognise this text echoing on the "❯"
    // line as our own in-flight reply rather than a stranded draft (suppressEcho above).
    if (note !== "held") lastSentRef.current = { text: t, at: Date.now() };
    // The stranded line was just swept and our text sent, so mark it handled and drop the preview so
    // it can't flash back before the mirror echoes the cleared line.
    if (effectiveRaw !== null) {
      setHandledKey(normalizeDraft(effectiveRaw));
      setPreviewLatched(false);
    }
    // ✓ flash on the send button + status line acknowledge a VERIFIED send (the text was seen in
    // the input box before the submit key went out), so this lands slightly later than the old
    // fire-and-forget ✓ but is now actually true. The "You sent: …" pending preview keeps the
    // typed text visible until the mirror catches up (cleared by the next text update or a 6s
    // safety timeout).
    if (note !== "held") {
      setJustSent(true);
      if (sentTimer.current) clearTimeout(sentTimer.current);
      sentTimer.current = setTimeout(() => setJustSent(false), 1500);
    }
    // A send that went in while the agent worked waits for the turn's end: the status line says so,
    // in the place "Sent" stands, never as a refusal.
    // A steer (M69) has two more words: `steered`, and `queuedInstead` when the harness queued the text
    // the person asked to steer with. A steer never leaves a plain "Sent" behind that says neither.
    // Beside the session's name and time in the header, never in their place (M104).
    setStatus(translate(STATUS_KEY[note]), "success", undefined, true);
    if (note !== "held") {
      const preview = secret ? "••••••" : t.length > 60 ? `${t.slice(0, 57)}…` : t;
      // Only a send still not echoed `SEND_SLOW_MS` after the tap says so, and the clock counts from the tap, not from
      // the answer: the wait the person sees began when they pressed Send.
      const show = () => {
        lastSentShowRef.current = null;
        setLastSent(preview);
        if (lastSentTimerRef.current) clearTimeout(lastSentTimerRef.current);
        lastSentTimerRef.current = setTimeout(() => setLastSent(null), 6000);
      };
      if (lastSentShowRef.current) clearTimeout(lastSentShowRef.current);
      const wait = SEND_SLOW_MS - (Date.now() - tapAtRef.current);
      if (wait <= 0) show();
      else lastSentShowRef.current = setTimeout(show, wait);
    }
    setSendRefusal(null); // a clean send answers the last refusal
    noticeNoEcho(null); // whatever prompt it described, the pane has moved past it
    onSent(); // you just acted, so snap the mirror back to the live tail to see the result
  }

  // Resolves true only on a send the bridge confirmed (`sent` or `effective`). The quick-reply grid
  // consumes the verdict to drive its own check mark and to decide whether to close its dock, so
  // every early return below has to answer honestly.
  //
  // THE ONE TEXT PATH (M56 spec 06). Every text goes to the bridge as one Send Protocol request: the
  // bridge reads the screen fresh, refuses a dialog, a draft or a screen it cannot read before any key,
  // probes where it must, and answers with a receipt. The phone reads nothing before a send and sends
  // no key of its own: no pre-flight, no type-then-verify, no sweep of a stranded draft (a draft in
  // the box is refused `draft_present` and offered Add, Replace or Cancel). A text that starts with a
  // reserved lead (`/`, `!`, `@`) goes as a `command`, whose popup under the box is expected.
  /** The words for a send that cannot start now: the lock, the launch, or the send still running. */
  function refusedTapWords(): string | null {
    // The lock speaks through the field's own placeholder (`lockedWhy`), so only a launch needs this line.
    if (starting && !locked) return translate("newPage.starting");
    if (sending) return translate("composer.tap.sending");
    return null;
  }
  /** Say why a tap did nothing, in the notice at the Send slot (M102 spec 11). */
  function sayTap(words: string): void {
    setSendRefusal(phoneRefusal(words));
  }
  /** The round Send button while it cannot act: the reason, never a dead tap. A running send keeps its spinner. */
  function onInertSendTap(): void {
    if (locked) {
      sayTap(lockWords ?? unreachableWords);
      return;
    }
    if (sending) {
      // The spinner is the answer, except where this button is the Type-mode stop and shows no spinner.
      if (direct.active) sayTap(translate("composer.tap.sending"));
      return;
    }
    if (offline) {
      sayTap(translate("composer.send.reconnect"));
      return;
    }
    if (starting) sayTap(translate("newPage.starting"));
  }
  /** The line under the sign-in frame while it waits: the launch, else an older crew member's missing check. */
  function secretReason(): string | null {
    // The lock speaks through the field's own placeholder (`lockedWhy`), so only a launch needs this line.
    if (starting && !locked) return translate("newPage.starting");
    if (olderMember === undefined) return null;
    // An unknown name gets a neutral word (the M102 review 3), never a sentence that starts with a space.
    if (olderMember.trim() === "") return translate("composer.secret.olderMachineUnnamed");
    return translate("composer.secret.olderMachine", { machine: olderMember });
  }
  /** The "Answer the dialog" word and the notice's card button: a tap that found no card says so. */
  function answerDialog(): void {
    if (onAnswerDialog !== undefined && onAnswerDialog() !== false) return;
    // No card shows the dialog at all (the sign-in code case, M102 spec 10): the pane opens the exit, the
    // live screen and the person's Keys pad, rather than send the person to look for a card.
    if (!dialogCard && onAnswerUnseen !== undefined) {
      onAnswerUnseen();
      setSendRefusal({ ...phoneRefusal(translate("answerExit.unseen")), ofDialog: true });
      return;
    }
    setSendRefusal({ ...phoneRefusal(translate("composer.tap.noCard")), screen: true, ofDialog: true });
  }
  /**
   * The code field's own send (M102 spec 06): the one path a text for a sign-in field takes. True when the
   * frame should empty: the code went, or it may have gone (`unknown`). A code that may have gone is not
   * left in the field for a tap that would send it twice; "Enter it again" is the way on (the M102 review, D).
   */
  async function sendSecret(code: string): Promise<boolean> {
    secretSpentRef.current = false;
    // A code never carries an armed Send past this screen (the M102 review, L): the arm goes with this send.
    setOverrideHash(null);
    const went = await send(code, false, undefined, undefined, true);
    return went || secretSpentRef.current;
  }
  /**
   * Why a text from elsewhere (not the code field, not a view tap) cannot start now, in the order `send` asks: a
   * launch or a running send, a sign-in field, a link that is down, a dialog that owns the keys. Null: it can.
   */
  function lineRefusal(): SendRefusal | null {
    const tapWords = refusedTapWords();
    if (tapWords !== null) return phoneRefusal(tapWords);
    const notTheField = secretRefusal(false);
    if (notTheField !== null) return notTheField;
    if (offlineRef.current) return phoneRefusal(translate("composer.send.reconnect"));
    if (slot === "answer") return phoneRefusal(translate("composer.status.dialogWaiting"), true);
    return null;
  }
  /** Why a send that did not come from the code field cannot go now (the M102 review, B), or null. */
  function secretRefusal(fromSecret: boolean): SendRefusal | null {
    return secretFieldRef.current && !fromSecret ? phoneRefusal(translate("composer.secret.onlyField")) : null;
  }
  async function send(value: string, isDraft: boolean, when?: SendWhen, tap?: ViewTap, fromSecret = false): Promise<boolean> {
    // A shell line keeps its leading space or tab, which keeps it out of Sent (M61): the bridge checks
    // the raw text. An agent pane's text is trimmed at both ends, as it always was. The emptiness
    // check and the mode read the fully trimmed text on both, so neither sees a difference.
    const trimmed = value.trim();
    const t = isShell ? value.trimEnd() : trimmed;
    if (!trimmed) return false;
    // A tap that cannot go out says why (M102 spec 11): the quick reply, the palette, the harness pill and the
    // view tap have no spinner of their own. Only the round Send button answers these states by itself.
    const tapWords = refusedTapWords();
    if (tapWords !== null) {
      const refusal = phoneRefusal(tapWords);
      setSendRefusal(refusal);
      if (agentView !== undefined) onViewRequest?.({ text: t, phase: "failed", reason: refusal.sentence, line: null, about: tap?.about ?? null });
      return false;
    }
    // While the screen asks for a sign-in code, a text from anywhere but the code field (a quick reply, a
    // harness command, a Send again, the queued card, the normal box behind a closed frame) would be typed
    // into that field and submitted. The phone refuses it, with words, and sends nothing (the M102 review, B).
    const notTheField = secretRefusal(fromSecret);
    if (notTheField !== null) {
      setSendRefusal(notTheField);
      if (agentView !== undefined) onViewRequest?.({ text: t, phase: "failed", reason: notTheField.sentence, line: null, about: tap?.about ?? null });
      return false;
    }
    // AN AGENT VIEW ON SCREEN: the text goes as typed with the view's key, and a tap goes with the
    // screen's rev and its control and no text at all. The bridge builds the line, head and tail included,
    // from its own stored screen (agent views SECURITY rule 2); the phone adds nothing. A send from the view
    // is a request to it: the view is told the words now, and how it ended, with the line the bridge typed.
    const view = agentView === undefined ? undefined : tap === undefined ? { trick: agentView.trick, session: agentView.session } : { trick: agentView.trick, session: agentView.session, rev: tap.rev, control: tap.control };
    if (tap !== undefined && view === undefined) return false;
    viewAnswerRef.current = { line: null, code: null };
    if (view === undefined) lastSendRef.current = fromSecret ? SECRET_SEND : { secret: false, value, isDraft };
    const tell = (phase: ViewRequestNote["phase"], reason: string | null = null): void => {
      if (view !== undefined) onViewRequest?.({ text: t, phase, reason, line: phase === "sent" ? viewAnswerRef.current.line : null, about: tap?.about ?? null });
    };
    if (offlineRef.current) {
      const refusal = phoneRefusal(translate("composer.send.reconnect"));
      setSendRefusal(refusal);
      tell("failed", refusal.sentence);
      return false;
    }
    // A modal ask is a parsed fact: its own buttons answer it, and its word stands in the Send slot.
    // A typed text would be refused by the bridge anyway; the phone does not ask (spec 10). A send that
    // comes from elsewhere (a quick reply, a harness command) is told so at the Send slot.
    if (slot === "answer") {
      // With no card for that dialog, "Answer it first" has nowhere to go: the pane opens the exit, the
      // screen and the Keys pad, and the words say so (M102 spec 10, diagnosis B). Nothing is typed.
      const unseen = !dialogCard && onAnswerUnseen !== undefined;
      const refusal = unseen ? { ...phoneRefusal(translate("answerExit.unseen")), ofDialog: true } : phoneRefusal(translate("composer.status.dialogWaiting"), true);
      if (unseen) onAnswerUnseen();
      setSendRefusal(refusal);
      tell("failed", refusal.sentence);
      return false;
    }
    tell("sending");
    try {
      // "Send past this screen" armed one send past the screen the card showed: it carries that screen's rows
      // hash and the person's word, override, and the armed state goes with this send (M102 spec 03).
      const past = tap === undefined && view === undefined && !fromSecret ? overrideHash : null;
      if (past !== null) setOverrideHash(null);
      typeAnywaySendRef.current = past !== null;
      const sent =
        past !== null
          ? await sendThroughProtocol(t, isDraft, modeFor(trimmed), past, false, undefined, undefined, undefined, t, true).finally(() => {
              typeAnywaySendRef.current = false;
            })
          : await sendThroughProtocol(tap === undefined ? t : "", isDraft, tap === undefined ? modeFor(trimmed) : "send", null, false, undefined, view === undefined ? when : undefined, view, t, false, fromSecret);
      tell(sent ? "sent" : "failed", sent ? null : refusalWordsRef.current);
      return sent;
    } catch (thrown) {
      tell("failed", thrown instanceof Error ? thrown.message : String(thrown));
      throw thrown;
    }
  }
  // "Send past this screen" (M102 spec 03): the Keys drawer goes, the field takes the focus, and a `prepare`
  // reads the screen fresh for the rows hash the next send carries with `override` (spec 01). Nothing is
  // typed here. A read that brings back no hash says so, and the send stays the ordinary two taps.
  async function typeAnyway(): Promise<void> {
    if (locked) {
      sayTap(lockWords ?? unreachableWords);
      return;
    }
    requestDrawer(null);
    inputRef.current?.focus();
    // The read takes up to 20 s, so the status line says what the wait is (M102 spec 11), and goes with it.
    const reading = translate("unreadDialog.reading");
    setStatus(reading, "info", null);
    try {
      const reply = await api.postSend({ id: mintRequestId(), pane: paneId, text: "", mode: "prepare" }, scope);
      if (reply.rowsHash === null) {
        setSendRefusal(phoneRefusal(translate("unreadDialog.typeAnywayFailed")));
        return;
      }
      setOverrideHash(reply.rowsHash);
    } catch (e) {
      setStatus(describeThrownError(e), "error");
    } finally {
      if (currentStatus()?.text === reading) clearStatus();
    }
  }
  padKeysRef.current = (keys) => direct.sendPaneKeys(keys);
  // The desktop shortcuts' literal prefix (`ctrl+b` twice) goes out the way a Keys-tray tap does, through
  // the Type mode queue when it is armed, and while it is armed only the prefix is the shortcuts' (M108).
  usePaneKeySink({ send: (keys) => direct.sendPaneKeys(keys), isDirectTyping: () => direct.active });
  typeAnywayRef.current = () => void typeAnyway();
  markArrivedRef.current = markUnknownArrived;
  closeCannotTellRef.current = endCannotTell;
  answerAgainRef.current = answerCannotTellAgain;
  sendLineRef.current = (line) => send(line, false);
  lineCanStartRef.current = () => {
    const refusal = lineRefusal();
    if (refusal !== null) setSendRefusal(refusal);
    return refusal === null;
  };
  keepLineRef.current = (line) => giveBack({ draft: line, chips: [], pane: paneId, scope, line });
  // The suggestion chips' tap (ADR 0200): the slash-command rule, read from this render so the draft is saved
  // under the CURRENT pane, as the other handle members are.
  insertDraftRef.current = insertCommand;
  takeInRef.current = (taken) => {
    // A code field, a prompt that does not echo, or an Undo window: no box to merge into. The notice keeps it.
    if (noEchoRef.current !== null || secretFieldRef.current || clearedDraftRef.current !== null) {
      putAside({ draft: taken, chips: [], pane: paneId, scope, line: taken });
      return;
    }
    const draft = inputValueRef.current;
    // The taken text first, in queue order, then the draft the person had begun; the chips stay where they are.
    updateInput(mergedDraft(taken, draft));
    focusInputEnd();
  };
  sendViewTapRef.current = async (tap) => {
    const sent = await send(tap.words, false, undefined, tap);
    return { sent, ...viewAnswerRef.current };
  };

  /** This composer shows the box of `back`'s pane now. */
  function boxOf(back: SentBack): boolean {
    return draftPaneRef.current.paneId === back.pane && scopeKey(draftPaneRef.current.scope) === scopeKey(back.scope);
  }
  /** The box holds nothing: no text, no chip. */
  function boxEmpty(): boolean {
    return inputValueRef.current.trim() === "" && attachmentsRef.current.length === 0;
  }
  /** Write `back` into its box, or into the stored draft of its pane when another pane is shown. The stored intent stays. */
  function writeBack(back: SentBack): void {
    if (boxOf(back)) {
      // Not through updateInput: its intent check would drop the request id a lost answer left with this very text.
      inputValueRef.current = back.draft;
      attachmentsRef.current = [...back.chips];
      setInput(back.draft);
      setAttachments(attachmentsRef.current);
      persistDraft();
    } else {
      const next = back.chips.reduce((n, chip) => Math.max(n, chip.n + 1), 1);
      saveDraft(back.scope, back.pane, back.draft, back.chips, next);
    }
    if (back.intent !== undefined) saveIntent(back.scope, back.pane, back.intent, back.line);
  }
  /**
   * Whether `back`'s box (shown, or stored for another pane) is free for it. An open Undo window from the belt's X is not
   * free (the M102 review 3): its draft is one tap from coming back, and that tap would write over the returned text.
   */
  function roomFor(back: SentBack): boolean {
    if (boxOf(back)) return boxEmpty() && clearedDraftRef.current === null;
    const stored = loadDraftEntry(back.scope, back.pane);
    return stored === null || (stored.text.trim() === "" && stored.attachments.length === 0);
  }
  /** The tap of a box send that may go (M104): the box lets go, and the line stands in Chat. */
  function startCalm(sent: ComposerDraftNow, t: string, mode: SendMode, seen: ReadonlySet<string>, at: number): CalmSend {
    const row = !isShell && mode === "send" ? { key: paneScopeKey(scope, paneId), id: `calm-${mintRequestId()}` } : null;
    if (row !== null) addPending(row.key, { requestId: row.id, text: t, at, state: "sending", seen });
    const calm: CalmSend = { draft: sent.text, chips: sent.chips, pane: paneId, scope, line: t, row };
    calmRef.current = calm;
    setCalmHeld(true);
    flipInstantRef.current = true;
    inputValueRef.current = "";
    attachmentsRef.current = [];
    setInput("");
    setAttachments([]);
    // Only the reply field: another field that has focus (the code field, a rename) keeps its keyboard.
    const field = inputRef.current;
    if (softKeyboard && field !== null && document.activeElement === field) {
      field.blur();
      keyboardReleased.current = calm;
    }
    return calm;
  }
  /**
   * The end of a box send that let go of the box (M104). `sent`: the line stays in Chat until the log has it.
   * `handover`: the bridge held or queued it, and the line waits for that row. `failed`: every other end; the line
   * goes now, in the frame the notice shows, and the text goes back (`writeBack`) or waits beside the notice.
   */
  function settleCalm(calm: CalmSend, end: "sent" | "handover" | "failed", requestId: string | null, intent?: IntentId): void {
    if (calmRef.current === calm) {
      calmRef.current = null;
      setCalmHeld(false);
    }
    const released = keyboardReleased.current === calm;
    if (released) keyboardReleased.current = null;
    if (end === "failed") {
      if (calm.row !== null) dropPending(calm.row.key, [calm.row.id]);
      giveBack(intent === undefined ? calm : { ...calm, intent });
      // The send did not go and its words are back: the keyboard we put away comes back, unless the person has
      // moved on to another control since (focus on the page body only).
      const field = inputRef.current;
      const idle = document.activeElement === null || document.activeElement === document.body;
      if (released && idle && field !== null && boxOf(calm)) field.focus({ preventScroll: true });
      return;
    }
    if (calm.row !== null && end === "sent") setPendingState(calm.row.key, calm.row.id, "sent");
    if (calm.row !== null && end === "handover") {
      handOverPending(calm.row.key, calm.row.id);
      if (requestId !== null) handoverRef.current = { key: calm.row.key, id: calm.row.id, requestId };
    }
    // The chips went out with the line: their previews go, and the stored draft is the box as it is now.
    for (const chip of calm.chips) if (!attachmentsRef.current.includes(chip)) revokePreview(chip);
    if (boxOf(calm)) persistDraft();
  }
  /**
   * A text that did not go comes back (M104): into its box when that box is empty, else onto the Put back notice, never
   * merged into a draft. A calm send that did not land and the queued card's text the composer refused (`keepLine`, the
   * M102 review 3) both take this one road.
   */
  function giveBack(back: SentBack): void {
    if (roomFor(back)) {
      writeBack(back);
      return;
    }
    putAside(back);
  }
  /** A text kept on its pane's Put back notice: appended to the stored list, shown at once when that pane is the one in view. */
  function putAside(back: SentBack): void {
    // Appended to its pane's stored list, never in place of a text already there (the M102 review 3).
    const item: PutBackItem = { draft: back.draft, chips: [...back.chips], line: back.line };
    if (back.intent !== undefined) item.intent = back.intent;
    const list = [...loadPutBack(back.scope, back.pane), item];
    savePutBack(back.scope, back.pane, list);
    // The store keeps no preview; a chip put back later draws its icon tile, as a restored draft's does.
    for (const chip of back.chips) revokePreview(chip);
    if (!boxOf(back)) return;
    setPutBackList(list);
    setHeldBackFull(false);
  }
  /**
   * Put back, beside the notice: the newest kept text goes into its box once that box is empty, and the next one shows.
   * Never merged, never over a text or an open Undo window.
   */
  function putBack(): void {
    const list = loadPutBack(scope, paneId);
    const newest = list[list.length - 1];
    if (newest === undefined) return;
    const back: SentBack = { draft: newest.draft, chips: newest.chips, pane: paneId, scope, line: newest.line, ...intentOf(newest) };
    if (!roomFor(back)) {
      setHeldBackFull(true);
      return;
    }
    const rest = list.slice(0, -1);
    savePutBack(scope, paneId, rest);
    setPutBackList(rest);
    setHeldBackFull(false);
    writeBack(back);
  }

  // One Send Protocol request (lib/reply-action.ts). The id is kept for a retry of the same intent
  // (mode, rows hash, text) until an answer arrives, so a lost answer never sends twice; an answer
  // ends the intent, and every offer it makes is a new one with a new id. Resolves true only on
  // `sent`, `effective` or a `discarded` the bridge took.
  // `resend` is a resend of an ended held row: the request carries the old id and an empty text, the
  // bridge takes the row's own text, and `shown` (the row's text, maybe masked) is only for the preview.
  // `shown` is the text the person sees as sent when it is not `t`: a tap's words, whose request carries no text.
  // `fromSecret` is true only for the code field's own send: it alone is sent as `secret`, and while the
  // screen asks for a code it alone may go (the M102 review, B, here as the backstop for every caller).
  async function sendThroughProtocol(t: string, isDraft: boolean, mode: SendMode, rowsHash: string | null, capAck = false, resend?: { oldId: string; shown: string }, when?: SendWhen, view?: SendRequestBody["view"], shown?: string, override = false, fromSecret = false): Promise<boolean> {
    if (starting) return false;
    const notTheField = secretRefusal(fromSecret);
    if (notTheField !== null) {
      setSendRefusal(notTheField);
      return false;
    }
    setSending(true);
    setSendRefusal(null);
    setPendingUnknown(null); // a new send supersedes the last one's open question (#511)
    setUnknownAnswer(null);
    // What an `unknown` answer would have to be settled against (#511): when this send started,
    // which journal turns already stood, and what the field held. Snapshotted before the request,
    // so a turn landing while it is in flight still counts as this send's.
    const sentAt = Date.now();
    tapAtRef.current = sentAt;
    const seenUserUuids = new Set((chatEntriesRef.current ?? []).map((entry) => entry.uuid));
    const sentFrom = draftNow();
    const draftAtSend = sentFrom.text;
    // The draft's own text when this send carries it, for the stored request id to follow the draft (lib/send-intent.ts).
    const draftLine = isDraft && t === composeLine(draftAtSend, sentFrom.chips, isShell) ? t : null;
    // A send ends the belt X's Undo window: the operator has moved on, and an Undo landing after
    // the send would put back a draft the pane has since answered.
    endUndoWindow();
    // The operator has just acted on this pane, so the poller should watch it land, from the tap on.
    stampSend(paneId);
    // The box send that let go of the box at the tap (M104), and how it ended: `failed` unless an answer says otherwise.
    let calm: CalmSend | null = null;
    let calmEnd: "sent" | "handover" | "failed" = "failed";
    let calmRequest: string | null = null;
    let calmIntent: IntentId | undefined;
    try {
      // A text for a sign-in field says so (`secret`): the bridge writes no `line` of it, only its hash and length.
      // Only the code field's own send is one, so a text from anywhere else is never typed into that field.
      const secret = fromSecret && resend === undefined && view === undefined;
      const where = paneScopeKey(scope, paneId);
      const secretHeld = secret && secretIntentRef.current?.where === where ? secretIntentRef.current.intent : null;
      const base: Parameters<typeof sendText>[0] = { paneId, text: t, scope, mode, rowsHash, capAck, resendOf: resend?.oldId, when, held: secret ? secretHeld : loadIntent(scope, paneId), secret, override };
      // The box lets go here, after the stored intent of this text was read for the request (M104).
      if (isDraft && !secret && resend === undefined && view === undefined && t.trim() !== "" && composeLine(draftAtSend, sentFrom.chips, isShell).trim() === t.trim() && !secretDraftRef.current && noEchoRef.current === null) {
        calm = startCalm(sentFrom, t, mode, seenUserUuids, sentAt);
      }
      const plainSend = !emptyOnly && mode === "send" && rowsHash === null && !capAck && !override && !secret && resend === undefined && view === undefined && when === undefined;
      // The last tap submitted this text from the box and no answer came: this tap asks for that request again.
      const unanswered = plainSend ? unansweredSubmit(base.held, t) : null;
      let res = await sendText(view === undefined ? (unanswered === null ? base : { ...base, mode: "submit", rowsHash: unanswered }) : { ...base, view });
      // The box already holds this very text (Take over copies it to the phone and leaves the box as it is): the
      // box is submitted as it stands, on the rows the refusal read, so the words go out once (2026-12-23). One
      // more request of the SAME send: what the person typed since the tap is theirs, and the box settles once.
      if (plainSend && unanswered === null && res.status === "answered" && res.reply.reason === "draft_present" && res.reply.rowsHash !== null && isSameDraft(t, res.reply, takenOverRef.current)) {
        res = await sendText({ ...base, mode: "submit", rowsHash: res.reply.rowsHash, held: null });
      }
      if (res.status === "noAnswer") {
        calmIntent = res.intent;
        // No answer: the id stays, so the next tap on the same text asks for the same request. A sign-in code's
        // intent is never stored: it stays in memory, bound to the field's text until that changes (the M102 review 2, D).
        if (secret) secretIntentRef.current = { where, intent: res.intent };
        else saveIntent(scope, paneId, res.intent, draftLine);
        // A code's notice still asks the person to look first: the field may have closed, or its text changed, since.
        setSendRefusal(phoneRefusal(secret ? translate("composer.protocol.retrySecret") : translate("composer.protocol.retry", { error: res.error })));
        return false;
      }
      // Any answer ends the intent. A refusal from the phone itself (offline) asked nothing, so an earlier id stays.
      if (res.status !== "refused" || res.reason !== "offline") {
        if (secret) secretIntentRef.current = null;
        else clearIntent(scope, paneId);
      }
      if (res.status === "refused") {
        if (res.reason === "view") {
          // A refusal of a send from a view, before the protocol: Collie's words for its code, never the code.
          viewAnswerRef.current = { line: null, code: res.code };
          setSendRefusal(phoneRefusal(translate(viewRefusalKey(res.code))));
          return false;
        }
        setSendRefusal(phoneRefusal(res.error));
        return false;
      }
      const { reply, reading } = res;
      if (view !== undefined && reply.reason === "terminal_draft") viewAnswerRef.current = { line: null, code: reply.reason };
      else if (view !== undefined) viewAnswerRef.current = { line: reply.viewLine ?? null, code: null };
      // A send from a view the protocol refused (over the person's draft, at a question, a pane with no
      // profile, a turn, a screen that moved): one quiet line in Collie's words and no offer. The draft in
      // the session's box and the text in this box stay as they are; nothing retries.
      if (view !== undefined && reply.outcome === "refused" && reading.step !== "terminal") {
        viewAnswerRef.current = { line: null, code: reply.reason };
        setProtocolOffer(null);
        const words = phoneRefusal(translate(viewRefusalKey(reply.reason, reply.detail)));
        setSendRefusal(reply.reason === "draft_present" ? { ...words, tone: "neutral" } : words, reply.surface ?? shownSurface, false);
        return false;
      }
      // Report a problem (ADR 0123): the answer joins this pane's streak. Plain rules over the outcome and
      // reason (lib/report/trouble.ts); nothing is sent and nothing is retried. This machine's panes only.
      if (reportOn && reply.outcome !== null) {
        const settledAt = Date.now();
        noteSend(reportKey, paneId, { requestId: res.requestId, outcome: reply.outcome, reason: reply.reason, cap: reply.cap !== null, at: settledAt }, settledAt, scope);
      }
      // A known answer, gone or not gone, ends the question about this text.
      if (reading.note !== "unknown" && t !== "") forgetUnknownSend(scope, paneId, t, isShell);
      if (reading.clear) {
        setProtocolOffer(null);
        const note = verifiedNote(reading.note, when);
        calmEnd = note === "held" || note === "queued" || note === "queuedInstead" ? "handover" : "sent";
        calmRequest = res.requestId;
        afterVerifiedSend(resend?.shown ?? shown ?? t, isDraft, note, sentFrom);
        return true;
      }
      // Text the bridge typed and left in the box (`typed_not_submitted`) is this send's own, not a draft
      // someone typed in the terminal (field case 2026-11-13): the "Draft in terminal" preview must not
      // offer it back to Take over, which would put it into the field a second time. A Send of the same
      // text again finishes it on the bridge (only the submit key goes out).
      if (reading.note === "typed" && t !== "") {
        setHandledKey(normalizeDraft(t));
        setPreviewLatched(false);
      }
      // A resend makes no offer: an offer would carry the row's text, which may be masked. A sign-in code
      // makes none either: an offer keeps the text for a later tap, and a code is never kept (the M102 review, A).
      const offered = reading.offers.length > 0 && resend === undefined && !secret;
      // A text that starts with the draft taken over from this box: Add would send the draft twice.
      const offers = continuesTakenOver(t, reply, takenOverRef.current) ? reading.offers.filter((offer) => offer !== "append") : reading.offers;
      setProtocolOffer(offered ? { text: t, isDraft, rowsHash: reply.rowsHash, offers, capAck: reading.cap !== null, draft: offerDraft(reply) } : null);
      // The revision the answer read: a Send again that waits for another send turns on once a later read differs.
      const refusal = { ...readingRefusal(reading), atRevision: (reply.surface ?? shownSurface).revision };
      // A screen Collie cannot read: the pane opens its card, with the person's Keys pad and "Type it
      // anyway", instead of a sentence only (M102 spec 03).
      // A not_free refusal now offers Send anyway (invariant I4), so its step is the offer; the card of a screen
      // Collie cannot read opens for it all the same.
      if (reading.step === "screen" || (reading.offers.includes("commit") && (reading.surface === "unknown" || reading.surface === "unreachable" || reading.surface === "unreadable"))) onScreenUnread?.(overridePasses(reply));
      // An override that met a menu, or whose text waits for the person's Enter (M102 spec 12): the Keys
      // pad opens, unless the person has a drawer open. A refused override carries the screen now and
      // its hash, so "Send past this screen" stays armed on the rows the card shows next.
      if (reply.reason === "menu_open" || reading.note === "overrideTyped" || reply.textAlreadyTyped === true) {
        if (drawerRef.current === null) requestDrawer("keys");
      }
      if (override && typeAnywaySendRef.current && reply.outcome === "refused" && reply.cap === null && reply.rowsHash !== null) setOverrideHash(reply.rowsHash);
      const noticeOn = reply.surface ?? shownSurface;
      const notice: SendRefusal = { ...refusal, sentence: refusalSentence(refusal.sentence, { returnedDraft, note: reading.note, draftSeen: reply.draftSeen === true, alreadyTyped: reply.textAlreadyTyped === true, overrideMoved: override && reply.outcome === "refused" && (reply.reason === "stale_surface" || reply.reason === "stale_view") && reply.rowsHash !== null }) };
      setSendRefusal(notice, noticeOn, offered);
      // An `unknown` outcome is an open question the journal can still answer (#511): remember the
      // send, so its text landing as a user turn retires this notice and the kept draft. A resend
      // carries no text of its own to recognise, so it is never remembered.
      if (reading.note === "unknown" && resend === undefined) {
        if (secret) secretSpentRef.current = true;
        // A sign-in code is remembered by no text at all: nothing of it is kept for a resend (the M102 review, A).
        setPendingUnknown({ sentText: secret ? "" : t, draftText: secret ? "" : draftAtSend, isDraft, at: sentAt, seenUserUuids });
        // The next tap on this same text asks "Send it again?" first (lib/send-again.ts, memory only).
        if (isDraft && t !== "") rememberUnknownSend(scope, paneId, t, Date.now(), isShell);
        // The bridge took the text and could not see it land: the pane's card asks which it was (M102 spec 04). Only
        // an `unknown` receipt has a request to mark; a sign-in code keeps no text, so it awaits nothing to send again.
        if (reply.outcome === "unknown") setUnknownAnswer({ requestId: res.requestId, secret, awaitingUntil: awaitingOnPhone(reply.awaitingUntil), noticeKey: refusalKey(notice, noticeOn), interrupted: reply.reason === "interrupted" });
      }
      // A password prompt on the screen the composer already shows (#103): the bridge could not see
      // the text land, because the prompt never echoes it. Say so, drop the stored draft, offer Type.
      // A display read only; the bridge's answer is the verdict.
      const prompt = detectNoEchoPrompt(splitLines(parseAnsi(text)));
      if (prompt !== null) noticeNoEcho({ prompt, typed: reading.note === "typed" || reading.note === "unknown" });
      // The person's next look is the pane: snap the mirror to the live tail, as a send does.
      onSent();
      // A discard the bridge took clears nothing of the draft, but the request went through: a held row's Discard dismisses on it.
      return reading.note === "discarded";
    } finally {
      if (calm !== null) settleCalm(calm, calmEnd, calmRequest, calmIntent);
      setSending(false);
    }
  }

  // Cancel on a held send gives its words back on the road a text that did not go takes (`giveBack`, M104): into
  // the box of the pane they came from when it is empty, else onto that pane's Put back notice, never merged into
  // the words already there and never dropped (ADR 0122, the 2026-11-22 addendum). Cancel is not Edit.
  function returnHeldWords(words: string, fromPane: string) {
    giveBack({ draft: words, chips: [], pane: fromPane, scope, line: words });
  }

  // A tap on an ended held row. Resend: a NEW request (a new id) that names the old one in `resendOf`
  // with an empty text; the bridge sends the row's stored text and mode and drops the old row itself,
  // so the phone never sends the row's text back (it may be masked). Submit and Discard on a row that
  // ended `typed_not_submitted` go the way the offer strip's do (mode `submit` or `discard`, the text
  // the box holds). Never a draft, so the box keeps whatever the person is typing now. True when the
  // bridge took it.
  function resendHeld(row: HeldRow, action: HeldAction): Promise<boolean> {
    if (starting || sending || locked || row.terminalOnly === true || (emptyOnly && action !== "resend")) return Promise.resolve(false);
    if (action === "resend") return sendThroughProtocol("", false, row.mode, null, false, { oldId: row.requestId, shown: row.text });
    return sendThroughProtocol(row.text, false, action, null);
  }

  // Send it now on a held row that waited two minutes (M102 spec 12). The person looked at the screen and
  // chose: the row is cancelled first (so the bridge never sends it too), then its text goes once with
  // `override` and a rows hash read fresh. A read that gives no hash, or a cancel that finds the row gone
  // out, sends nothing and leaves the row as it was. A send that fails gives the words back to the box.
  // Only the tap runs this; nothing here sends by itself. True when the bridge took the send.
  async function sendHeldNow(row: HeldRow): Promise<boolean> {
    if (locked) {
      sayTap(lockWords ?? unreachableWords);
      return false;
    }
    const tapWords = refusedTapWords();
    if (tapWords !== null) {
      sayTap(tapWords);
      return false;
    }
    const reading = translate("unreadDialog.reading");
    setStatus(reading, "info", null);
    let hash: string | null;
    try {
      hash = (await api.postSend({ id: mintRequestId(), pane: paneId, text: "", mode: "prepare" }, scope)).rowsHash;
    } catch (e) {
      setStatus(describeThrownError(e), "error");
      return false;
    } finally {
      if (currentStatus()?.text === reading) clearStatus();
    }
    if (hash === null) {
      setSendRefusal(phoneRefusal(translate("unreadDialog.typeAnywayFailed")));
      return false;
    }
    try {
      const answer = await api.cancelHeldSend(row.requestId, paneId, scope);
      if (answer.result !== "cancelled") {
        setStatus(translate(answer.receipt === undefined ? "composer.held.cancelLate" : "composer.held.wentOut"), "warn");
        return false;
      }
    } catch (e) {
      // An unknown id is a row another phone already took away.
      if (!api.isApiErrorStatus(e, 404)) setStatus(describeThrownError(e), "error");
      return false;
    }
    typeAnywaySendRef.current = true;
    const sent = await sendThroughProtocol(row.text, false, row.mode, hash, false, undefined, undefined, undefined, row.text, true).finally(() => {
      typeAnywaySendRef.current = false;
    });
    if (!sent) returnHeldWords(row.text, paneId);
    return sent;
  }

  const protocolOffer = emptyOnly && storedOffer?.offers.some((offer) => offer === "replace" || offer === "append" || offer === "submit" || offer === "discard")
    ? null
    : storedOffer;

  // A tap on an offer the last answer made: a new request with a new id, or nothing (`cancel`).
  function onProtocolOffer(offer: SendOffer) {
    if (starting) return;
    const held = protocolOffer;
    setProtocolOffer(null);
    setSendRefusal(null);
    if (held === null || sending || locked) return;
    const mode = offerMode(offer, held.text);
    if (mode === null) return;
    // Added to a draft, the text starts after one space, as a person typing on would put it.
    const words = offer === "append" && !/^\s/u.test(held.text) ? ` ${held.text}` : held.text;
    // Every offer that acts carries the rows hash of the answer the person read: the bridge goes ahead
    // only while the screen still shows what they saw. Add to it and Replace are a yes to the draft the
    // offer showed, and to no other (ADR 0166). After the cap's notice the commit is the extra confirm:
    // it carries `capAck` (M56 spec 09).
    const seen = held.rowsHash;
    // The commit is the person's tap through a screen Collie could not read: it says so (M102 spec 01).
    void sendThroughProtocol(words, held.isDraft, mode, seen, offer === "commit" && held.capAck, undefined, undefined, undefined, undefined, offer === "commit");
  }

  // Gate the composer's Send through the destructive-input confirm: a matching command arms the
  // "Really send?" state instead of sending; the confirming second tap goes through. Non-destructive
  // input sends immediately (and any stray armed state is cleared).
  // `when` is M69's explicit choice from the Send button's menu: `steer` takes the text into the running
  // turn. A destructive line arms "Really send?", and the confirming tap must send what was armed, so
  // `armedWhen` keeps the choice across the two taps (the confirm button calls this with it).
  function onSendClick(when?: SendWhen) {
    if (starting) {
      sayTap(translate("newPage.starting"));
      return;
    }
    // A reply in message mode goes to the other session through the bridge's walky route, and is not
    // typed into this pane by us, so the destructive-command guard (a shell concern) does not apply.
    if (walky.aim !== null) {
      void walky.sendMessage(composeLine(input, attachments));
      return;
    }
    // The line the terminal gets: every chip's marker swapped for its path (ADR 0060). Both the
    // destructive check and the send read THIS, never the draft with its markers in it.
    const line = composeLine(input, attachments, isShell);
    // THE "CANNOT TELL" CARD IS ON SCREEN (M102 spec 04): a tap on Send over the draft the unknown send left sends nothing.
    // The card asks better than a guess does ("It arrived", "Send again"), so the tap puts a ring on it and brings it
    // into view. A changed draft is a new message and goes as usual. Where no card shows (a dialog card or the
    // unread card is up, or no pane hosts one), send-again.ts's second-tap question below still guards.
    if (
      cannotTellInScreen &&
      pendingUnknown !== null &&
      pendingUnknown.isDraft &&
      unknownAnswer !== null &&
      sentForm(line, isShell) === pendingUnknown.sentText
    ) {
      onCannotTellRing?.();
      return;
    }
    const reason = isDestructiveInput(line);
    // The confirm is armed on this line, so a line edited after the first tap asks again.
    if (reason && !sendConfirm.confirm(line)) {
      armedWhen.current = when;
      // On a crew the confirm names the machine as well as the pattern: "rm -r" is a different
      // sentence depending on whose disk it runs on, and this line is the last thing read before the
      // second tap. Solo copy is unchanged, byte for byte.
      setDestructiveNote(
        writeHostLabel
          ? translate("composer.destructive.confirmOnHost", { reason, host: writeHostLabel })
          : translate("composer.destructive.confirm", { reason }),
      );
      return;
    }
    // A second tap on the text of a send that ended unknown, moments ago, on this pane: ask once. A
    // destructive line has had its own confirm by now; this one is about a message that may have gone.
    // The memory holds the text as `send` types it, and both ends read it through `sentForm` (lib/send-again.ts).
    if (asksSendAgain(scope, paneId, line, Date.now(), isShell)) {
      // A tap on the armed word within SEND_AGAIN_CONFIRM_DELAY_MS of the arm (700 ms) is a double tap by habit: it does
      // nothing, so the word stays and the shared confirm's 3 seconds keep running from the arm.
      if (sendConfirm.pending === sendAgainId(line) && Date.now() - sendAgainArmedAt.current < SEND_AGAIN_CONFIRM_DELAY_MS) return;
      if (!sendConfirm.confirm(sendAgainId(line))) {
        sendAgainArmedAt.current = Date.now();
        setSendAgainWaiting(true);
        if (sendAgainWaitTimer.current !== null) clearTimeout(sendAgainWaitTimer.current);
        sendAgainWaitTimer.current = setTimeout(() => setSendAgainWaiting(false), SEND_AGAIN_CONFIRM_DELAY_MS);
        armedWhen.current = when;
        setDestructiveNote(null);
        return;
      }
    }
    sendConfirm.reset();
    setDestructiveNote(null);
    armedWhen.current = undefined;
    forgetUnknownSend(scope, paneId, line, isShell); // the confirming tap ends it; an unknown answer arms it afresh
    void send(line, true, when);
  }
  // Armed on the composed line: an edited line no longer stands armed, and the note goes with it.
  const confirmLine = composeLine(input, attachments, isShell);
  const confirmingDestructive = sendConfirm.pending !== null && sendConfirm.pending === confirmLine;
  // The same slot and the same word-in-the-Send-button, asked of a line whose last send ended unknown.
  const confirmingAgain = sendConfirm.pending !== null && sendConfirm.pending === sendAgainId(confirmLine);
  const confirmingSend = confirmingDestructive || confirmingAgain;
  // A modal ask owns the agent's keyboard: the Send slot says so (spec 10). The placeholder stays the
  // plain reply line (d3c647fb7, 2026-10-17): it names only the facts listed above `placeholderWords`.
  const askOwnsKeys = slot === "answer" && !direct.active;
  // The mic beside Attach, for a box that holds a draft or a chip (issue 573): the round button is Send
  // then, and a second clip is how a person adds to what is already written. Two mics never show at
  // once. It stays away while the round slot holds a word ("Answer the dialog" / "Really send?"), where
  // the row is already tight.
  const confirmWord = translate(confirmingAgain ? "composer.send.sendAgain" : "composer.send.reallySend");
  const draftMicShown = micShown && !direct.active && hasDraft && !askOwnsKeys && !confirmingSend;
  const micAriaLabel = !micAvailable
    ? (stt?.reason ?? translate("composer.mic.unavailable"))
    : recorder.phase === "recording"
      ? translate("composer.mic.stopAria")
      : translate("composer.mic.recordAria");
  const micIcon =
    recorder.phase === "transcribing" ? (
      <Icon name="busy" className="size-4 animate-spin" />
    ) : recorder.phase === "recording" ? (
      <Icon name="stop" className="size-4" />
    ) : (
      <Icon name="mic" className="size-4" />
    );
  // A mic that cannot record keeps the tap and says why (M102 spec 11): a phone shows no `title`, so a
  // disabled button with its reason only there is a dead one. Only a running send or a clip on its way to
  // the provider disables it, and the spinner beside it is that state's word.
  const micBusy = sending || recorder.phase === "transcribing";
  const micInert = !micAvailable || locked || startHeld || offline;
  function micOffWords(): string {
    if (!micAvailable) return stt?.reason ?? translate("composer.mic.unavailable");
    if (locked) return lockWords ?? unreachableWords;
    if (startHeld) return translate("newPage.starting");
    return translate("composer.send.reconnect");
  }
  function onMicClick(e: MouseEvent, opener: "primary" | "draft") {
    if (micInert && recorder.phase !== "recording") {
      setStatus(micOffWords(), "info");
      return;
    }
    // `detail` is 0 for a click the keyboard made: the takeover then shows its focus mark.
    openedByKeyboard.current = e.detail === 0;
    micOpener.current = opener;
    if (recorder.phase === "recording") recorder.stopAndSend();
    else recorder.start();
  }
  // The refusal's reason at the thumb. Not in Type mode, and not beside the password notice, which
  // already says why at this spot. With an ask it stands beside the "Answer the dialog" word: a send
  // that came from a quick reply has no other place to be told.
  // M102 spec 11: Type mode hides nothing (a Stop's receipt and a quick reply's refusal stand there too), and
  // only the password notice keeps a refused SEND under it. A Stop's receipt shows under it as well.
  const underPasswordNotice = noEcho !== null && sendRefusal?.isReceipt !== true;
  // While the "cannot tell" card is on screen it carries the sentence of the unknown send, so that notice stays down
  // (M102 spec 04). Only that one: a later refusal (a link that is down, a lock) has words the card does not.
  const cannotTellInScreen = cannotTellFacts !== null && (cannotTellInView ?? true);
  const cardStandsIn = cannotTellInScreen && unknownAnswer !== null && shownRefusalKey === unknownAnswer.noticeKey;
  // The draft offers open as a modal (trial, send-offer-modal.tsx), which says the refusal itself: its notice waits.
  const draftModalOpen = protocolOffer !== null && opensAsModal(protocolOffer.offers);
  const refusalShown = sendRefusal !== null && shownRefusalKey !== hiddenRefusalKey && !underPasswordNotice && !cardStandsIn && !draftModalOpen;
  // The offers' ✕, and the sheet's close without a choice: the offer goes, its notice hides, nothing is sent.
  const dismissOffers = () => {
    setProtocolOffer(null);
    hideRefusal();
  };
  // The way on, as buttons in the notice: the card, the screen, the Keys dock. Each only where it can do
  // something: the Screen when it is not showing, the Keys dock when it can open and is not open.
  const refusalCard = sendRefusal?.toCard === true && onAnswerDialog !== undefined && dialogCard;
  const refusalScreen = sendRefusal?.screen === true && screen !== undefined && !screen.on;
  const refusalKeys = sendRefusal?.step !== "terminal" && way.keysOpen && drawer !== "keys";
  // The sign-in field the person closed is one tap away again, from the notice that says it is closed.
  const refusalSecret = secretField && secretClosed;
  const secretOpen = secretField && !secretClosed && !direct.active;
  // The offer of "Enter sends" shows only while nothing is chosen, and never in Type mode (its Enter is its own).
  const enterOfferShown = enterOffer && enterChoice === null && !direct.active;
  // THE STEP (M102 spec 02): the one button that changes the situation, first in the notice. The card (or,
  // with no card, the Screen) and Open Keys follow it, so the notice holds at most two buttons plus the
  // card. A step that cannot act here draws nothing: the card and the Keys pad still show.
  const refusalStep = sendRefusal?.step ?? null;
  // Send again after a refusal for another running send waits until a later read differs and the box
  // holds no text (the other send went or was taken back). It never sends by itself.
  const otherSendWaiting =
    refusalStep === "sendAgain" &&
    sendRefusal?.waits === true &&
    sendRefusal.atRevision !== undefined &&
    (shownSurface.revision === sendRefusal.atRevision || shownSurface.composer === "draft");
  // A Send again of an `unknown` send also waits for the agent's own word, as the card's does (spec 13).
  const stepWaiting = otherSendWaiting || (refusalStep === "sendAgain" && awaitingWord);
  const stepButton =
    refusalStep === "sendAgain"
      ? !locked && lastSendRef.current !== null && (!lastSendRef.current.secret || secretField)
      : refusalStep === "stop"
        ? stopOffered
        : refusalStep === "emptyBox"
          ? way.keysSendable
          : (refusalStep === "screen" || refusalStep === "terminal") && screen !== undefined && !screen.on;
  // A code's Send again is "Enter it again": nothing of it was kept to send (the M102 review, A).
  const stepWord = refusalStep === "sendAgain" && lastSendRef.current?.secret === true ? translate("cannotTell.enterAgain") : stepLabel(refusalStep);
  function onRefusalStep(): void {
    if (refusalStep === "stop") {
      void stopTurn();
      return;
    }
    if (refusalStep === "emptyBox") {
      void clearBox();
      return;
    }
    if (refusalStep === "screen" || refusalStep === "terminal") {
      screen?.onToggle();
      return;
    }
    if (refusalStep !== "sendAgain" || stepWaiting) return;
    sendAgainNow();
  }
  /** "Enter it again" for a sign-in code: the code field opens empty and takes the focus. Nothing is restored or sent. */
  function enterSecretAgain(): void {
    setSendRefusal(null);
    setSecretClosed(false);
    setSecretFresh((n) => n + 1);
  }
  /**
   * The person's tap on a Send again (the notice's step, or the "cannot tell" card's button): the last send once more, as a
   * new request through the whole Send Protocol. The tap is the decision, so the "Send it again?" second tap is not
   * asked on top of it. A send that ended unknown is sent again by its OWN text (`pendingUnknown.sentText`), never by the
   * field as it reads now: words typed or edited since are the next message (the M102 review, C). The field is left as
   * it is, unless it still holds exactly that text, which then goes as the draft it is. Any other draft is sent from the
   * field as it reads now.
   */
  function sendAgainNow(): void {
    const last = lastSendRef.current;
    if (last === null) return;
    // The one wait guard for both buttons: while the agent's own word may still come, nothing goes (spec 13).
    const until = unknownAnswerRef.current?.awaitingUntil ?? null;
    if (until !== null && Date.now() < until) return;
    // A code has no text kept to send again: the field opens empty, while the screen still asks for one.
    if (last.secret) {
      if (secretFieldRef.current) enterSecretAgain();
      return;
    }
    const field = composeLine(input, attachments, isShell);
    if (pendingUnknown !== null && pendingUnknown.sentText !== "") {
      const kept = pendingUnknown.sentText;
      forgetUnknownSend(scope, paneId, kept, isShell);
      void send(kept, last.isDraft && sentForm(field, isShell) === kept);
      return;
    }
    const line = last.isDraft ? field : last.value;
    forgetUnknownSend(scope, paneId, line, isShell);
    void send(line, last.isDraft);
  }
  // What the field's placeholder says: the facts first (a pane that is gone, a device that may not
  // write, a box out of reach), then Type mode, then the shell line, then (M69) the Steer hint while a
  // turn runs on a harness that can steer, then the ordinary reply line. The placeholder names no other
  // state: the notices, the Screen pill and the Send slot carry those.
  //
  // THE STEER HINT LIVES HERE, NOT IN A ROW OF ITS OWN. It was a line above the box inside a Collapse,
  // so it opened and closed with every turn and moved the belt and the field (Altan, 2026-10-25: a
  // composer hint must not shift the layout). A placeholder takes no height of its own, and it goes
  // when the first character is typed, which is when the operator no longer needs it.
  // The hint is ONE short sentence so it never wraps at placeholder:text-xs; a wrapped placeholder grows a
  // `field-sizing-content` field.
  const steerWords =
    way.state !== "gone" && way.state !== "readOnly" && way.state !== "unreachable" && !direct.active && !isShell && steerRow;
  // A box the bridge proved stale (2026-10-25: the screen shows an input box that did not take keys)
  // says so in the same place, before the Steer hint: a send probes the box first, so the person knows
  // why a send may come back refused.
  const staleWords = way.state !== "gone" && way.state !== "readOnly" && way.state !== "unreachable" && !direct.active && !isShell && surface.staleFrame === true;
  // A box the read could not reach is not a lock any more (spec 03, I4): it stays typeable, and the
  // placeholder still names it, from the way out rather than the slot.
  const placeholderWords =
    lockWords !== null
      ? lockWords
      : way.state === "unreachable"
        ? unreachableWords
        : startHeld
        ? translate("newPage.starting")
        : direct.active
        ? translate("composer.placeholder.direct")
        : isShell
          ? translate("composer.placeholder.shell")
          : secretField
            ? translate("composer.secret.hint")
            : overrideHash !== null
              ? translate("unreadDialog.typeAnywayHint")
              : staleWords
                ? translate("composer.stale.hint")
                : steerWords
                  ? translate("composer.steer.hint")
                  : translate("composer.placeholder.reply");

  // Coalesce revalidations from a burst of key presses, LEADING edge first: the first press in a
  // burst refetches immediately, and only presses that arrive inside the window collapse into one
  // trailing refetch. It used to be trailing-only, which meant a lone press — the common case — sat
  // out the full window before its fetch even *started*, and if that fetch then beat the TUI's
  // repaint you waited a whole 1.5s poll to see anything. Arrow-key spam still coalesces exactly as
  // before: presses 2..n only ever schedule the one trailing refetch.
  function scheduleKeyRevalidate() {
    if (keyRevalidateTimer.current === null) {
      revalidator.revalidate(); // leading edge
      // Cooldown only — it fires nothing itself; a press landing before it expires replaces it with
      // the trailing refetch below.
      keyRevalidateTimer.current = setTimeout(() => {
        keyRevalidateTimer.current = null;
      }, KEY_REVALIDATE_MS);
      return;
    }
    clearTimeout(keyRevalidateTimer.current);
    keyRevalidateTimer.current = setTimeout(() => {
      keyRevalidateTimer.current = null;
      revalidator.revalidate(); // trailing edge — one refetch for the whole burst
    }, KEY_REVALIDATE_MS);
  }

  // Raw key send (nav tray). Resolves the bridge's verdict so the pressed button can echo it — the
  // mirror is still the source of truth for what the key DID, but it can be ~2s behind, and this
  // path used to be silent on success, so a press looked like it went nowhere. Errors still go to
  // the status channel; the echo just falls back to idle.
  async function pressKeys(k: string[]): Promise<boolean> {
    // Only a pane that is gone, a device that may not write, or a multiplexer with no key to send stops
    // the pad (lib/way-out.ts): a box out of reach, a refused send and a stale read never do.
    if (!way.keysOpen) {
      setStatus(lockWords ?? unreachableWords, "info");
      return false;
    }
    if (offlineRef.current) {
      setStatus(translate("composer.send.reconnect"), "error");
      return false;
    }
    // Every raw key reaches the pane through here — the Keys dock (NavTray's `onSend`), the direct
    // typing mode (useDirectTyping's `sendKeys`) and the prompt buttons that hand keys to the tray.
    // No stamp here: `api.sendKeys` starts the poll burst for every key written.
    try {
      const res = await api.sendKeys(paneId, k, scope);
      if (!res.ok) {
        setStatus(describeApiError(res), "error");
        return false;
      }
      scheduleKeyRevalidate();
      onKeysSent?.();
      return true;
    } catch (e) {
      setStatus(describeThrownError(e), "error");
      return false;
    }
  }

  // Insert "/cmd " into the composer (arg-taking commands) and focus it. Appends to any draft already
  // typed (with a separating space) rather than clobbering it; an empty draft just gets set.
  function insertCommand(value: string) {
    direct.deactivateSilently();
    updateInputFrom((prev) => (prev.trim() ? `${prev.trimEnd()} ${value}` : value));
    focusInputEnd();
  }
  function selectSuggestion(command: AgentCommand) {
    direct.deactivateSilently();
    updateInput(`${command.command} `);
    focusInputEnd();
  }

  // Upload an attachment; on success it becomes a chip above the field, and its marker lands in the
  // draft where the caret stood (ADR 0060). Shared by the file picker and clipboard paste.
  //
  // The two local refusals below are an ECONOMY, never a gate: the bridge asks the same two
  // questions again on arrival, and its answer is the one that counts (it can read the bytes, which
  // is the only way to catch a binary wearing a `.md` name). Spending a phone's uplink on 40 MB to
  // be told 10 is the limit is the thing worth not doing.
  function beginUpload() {
    activeUploadsRef.current += 1;
    if (mountedRef.current) setUploading(true);
  }

  function endUpload() {
    activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
    if (mountedRef.current && activeUploadsRef.current === 0) setUploading(false);
  }

  function finishEdit(result: File | "cancel") {
    const resolve = editResolveRef.current;
    editResolveRef.current = null;
    editTargetRef.current = null;
    editReplaceRef.current = null;
    // Batch `uploading = true` into the same commit that clears `editSession` so `useHoldReload`
    // never drops to false during the Promise microtask between `finishEdit` and `uploadFile`.
    const acquiredUpload = mountedRef.current && result !== "cancel" && resolve !== null;
    if (acquiredUpload) beginUpload();
    if (mountedRef.current) setEditSession(null);
    resolve?.(acquiredUpload ? result : "cancel");
  }

  function abortEdit() {
    editEpoch.current += 1;
    finishEdit("cancel");
  }

  // Epoch stays put while an edit is open. Abort is the only thing that moves it, so a confirm
  // callback captured by the dialog can see that it no longer belongs to this pane.
  function requestEdit(file: File, startInEdit = false): Promise<File | "cancel"> {
    const epoch = editEpoch.current;
    const target = draftPaneRef.current;
    editTargetRef.current = { paneId: target.paneId, scopeId: target.scopeId, epoch };
    editReplaceRef.current = startInEdit ? file : null;
    editSessionSeq.current += 1;
    const sessionId = editSessionSeq.current;
    return new Promise((resolve) => {
      editResolveRef.current = resolve;
      setEditSession({ id: sessionId, file, startInEdit });
    });
  }

  function confirmEdit(file: File) {
    const target = editTargetRef.current;
    if (target === null || target.epoch !== editEpoch.current) return;
    if (!sameEditTarget(target, draftPaneRef.current)) return;
    if (lockedRef.current) {
      sayFileLocked();
      return;
    }
    if (editReplaceRef.current !== null && file === editReplaceRef.current) {
      finishEdit("cancel");
      return;
    }
    if (offlineRef.current) {
      setStatus(translate("composer.send.reconnect"), "error");
      return;
    }
    if (file.size === 0) {
      setStatus(translate("composer.imageEdit.failed"), "error");
      return;
    }
    const refusal = rejectAttachment(file, limits);
    if (refusal === "tooLarge") {
      setStatus(translate("composer.upload.tooLarge", { max: limitMb(limits) }), "error");
      return;
    }
    if (refusal === "badType") {
      setStatus(translate("composer.upload.badType", { name: file.name }), "error");
      return;
    }
    finishEdit(file);
  }

  useEffect(() => {
    mountedRef.current = true;
    // Assigned here, not during render: both only touch refs and stable setters, so the first closure stays valid.
    abortEditRef.current = abortEdit;
    resetAtCaretRef.current = () => {
      caretRef.current = null;
      setAtCaretState({ paneKey: "", caret: null });
      setDrillingToken(null);
    };
    return () => {
      mountedRef.current = false;
      abortEditRef.current();
    };
  }, []);

  useEffect(() => {
    if (editSession === null || !locked) return;
    sayFileLocked();
    abortEditRef.current();
  }, [editSession, locked]);

  // Upload an attachment. `targetPaneId` is the pane the file was accepted for: an edit confirmed
  // after the operator switched panes must not follow the closure's latest paneId.
  async function uploadFile(
    file: File,
    targetPaneId = paneId,
    targetScope = scope,
    alreadyHeld = false,
    replaceN?: number,
  ) {
    if (lockedRef.current) {
      sayFileLocked();
      return;
    }
    const refusal = rejectAttachment(file, limits);
    if (refusal === "tooLarge") {
      setStatus(translate("composer.upload.tooLarge", { max: limitMb(limits) }), "error");
      return;
    }
    if (refusal === "badType") {
      setStatus(translate("composer.upload.badType", { name: file.name }), "error");
      return;
    }
    if (!alreadyHeld) beginUpload();
    try {
      const res = await api.uploadFile(targetPaneId, file, targetScope);
      if (res.ok) {
        direct.deactivateSilently();
        if (replaceN === undefined) addAttachment(file, res.path);
        else if (draftPaneRef.current.paneId === targetPaneId) replaceAttachment(replaceN, file, res.path);
        setStatus(translate("composer.upload.success"), "success");
      } else {
        setStatus(describeApiError(res), "error");
      }
    } catch (err) {
      setStatus(describeThrownError(err), "error");
    } finally {
      if (!alreadyHeld) endUpload();
    }
  }

  /**
   * A finished upload joins the draft: a chip with the next number, and its marker at the caret.
   *
   * The caret is the field's own while it has focus (the attach button keeps focus on the field by
   * refusing its own `pointerdown`), else the last one `caretRef` saw, else the end. After the
   * insert the caret stands past the marker, so a multi-photo pick lays its markers down in pick
   * order, each after the one before.
   */
  function addAttachment(file: File, path: string) {
    const n = nextMarkerNumber(inputValueRef.current, nextAttachmentRef.current);
    nextAttachmentRef.current = n + 1;
    const kind = attachmentKind(file, limits);
    const attachment: ComposerAttachment = { n, path, name: file.name, kind };
    if (kind === "image") {
      const previewUrl = makePreview(file);
      if (previewUrl !== undefined) attachment.previewUrl = previewUrl;
      attachmentFilesRef.current.set(attachment, file);
    }
    const field = inputRef.current;
    const caret =
      field !== null && document.activeElement === field ? field.selectionStart : caretRef.current;
    const placed = insertMarker(inputValueRef.current, caret, markerFor(attachment));
    attachmentsRef.current = [...attachmentsRef.current, attachment];
    setAttachments(attachmentsRef.current);
    syncCaret(placed.caret);
    updateInput(placed.text);
    focusInputAt(placed.caret);
  }

  /**
   * The chip's Edit, after a finished upload: the same chip (its number, so its marker in the text
   * stays where it is) now points at the new path and shows the new picture. The old upload is not
   * deleted: the bridge has no delete route, and the file is only a path in the pane's folder that
   * nothing refers to any more. A chip the person removed while the upload ran is not brought back.
   */
  function replaceAttachment(n: number, file: File, path: string) {
    const old = attachmentsRef.current.find((a) => a.n === n);
    if (old === undefined) return;
    revokePreview(old);
    const next: ComposerAttachment = { n, path, name: file.name, kind: old.kind };
    const previewUrl = makePreview(file);
    if (previewUrl !== undefined) next.previewUrl = previewUrl;
    attachmentFilesRef.current.set(next, file);
    attachmentsRef.current = attachmentsRef.current.map((a) => (a.n === n ? next : a));
    setAttachments(attachmentsRef.current);
    persistDraft();
  }

  /** The chip's Edit: open the editor on the chip's own bytes, on the tools. A result that is a new
   *  file uploads once and replaces the chip. The same file back means nothing changed. */
  async function editAttachment(attachment: ComposerAttachment) {
    const file = attachmentFilesRef.current.get(attachment);
    if (file === undefined || editSession !== null || lockedRef.current) return;
    if (offlineRef.current) {
      setStatus(translate("composer.send.reconnect"), "error");
      return;
    }
    const epoch = editEpoch.current;
    const edited = await requestEdit(file, true);
    if (edited === "cancel") return;
    try {
      if (!mountedRef.current || epoch !== editEpoch.current) return;
      if (lockedRef.current) {
        sayFileLocked();
        return;
      }
      if (offlineRef.current) {
        setStatus(translate("composer.send.reconnect"), "error");
        return;
      }
      const target = draftPaneRef.current;
      await uploadFile(edited, target.paneId, target.scope, true, attachment.n);
    } finally {
      endUpload();
    }
  }

  /** The chip's x: the chip goes, and so does its marker (with one space beside it). Deleting the
   *  marker by hand instead keeps the chip, which then shows it will go in front (`inFront`), and
   *  Send puts its path there (`composeLine`). */
  function removeAttachment(attachment: ComposerAttachment) {
    revokePreview(attachment);
    attachmentsRef.current = attachmentsRef.current.filter((a) => a.n !== attachment.n);
    setAttachments(attachmentsRef.current);
    syncCaret(null);
    updateInput(removeMarker(inputValueRef.current, markerFor(attachment)));
  }

  function addPasteAttachment(pastedText: string) {
    const n = nextMarkerNumber(inputValueRef.current, nextAttachmentRef.current);
    nextAttachmentRef.current = n + 1;
    const attachment: ComposerAttachment = {
      n,
      path: pastedText,
      name: pastePreviewName(pastedText),
      kind: "paste",
    };
    const field = inputRef.current;
    const start =
      field !== null && document.activeElement === field ? field.selectionStart : caretRef.current;
    const end =
      field !== null && document.activeElement === field ? field.selectionEnd : start;
    const placed = insertMarker(inputValueRef.current, start, markerFor(attachment), end);
    attachmentsRef.current = [...attachmentsRef.current, attachment];
    setAttachments(attachmentsRef.current);
    syncCaret(placed.caret);
    updateInput(placed.text);
    focusInputAt(placed.caret);
  }

  function updatePasteAttachment(n: number, nextContent: string) {
    attachmentsRef.current = attachmentsRef.current.map((a) =>
      a.n === n && a.kind === "paste"
        ? { ...a, path: nextContent, name: pastePreviewName(nextContent) }
        : a,
    );
    setAttachments(attachmentsRef.current);
    persistDraft();
  }

  function expandPasteAttachment(n: number) {
    const target = attachmentsRef.current.find((a) => a.n === n && a.kind === "paste");
    if (target === undefined) return;
    setEditingPaste(null);
    attachmentsRef.current = attachmentsRef.current.filter((a) => a.n !== n);
    setAttachments(attachmentsRef.current);
    const expanded = expandAttachmentInText(inputValueRef.current, target);
    syncCaret(expanded.length);
    setDrillingToken(null);
    updateInput(expanded);
    focusInputEnd();
  }

  /** After a verified send: the text, the chips and their previews all go, and numbering restarts. */
  function clearComposedDraft() {
    for (const attachment of attachmentsRef.current) revokePreview(attachment);
    attachmentsRef.current = [];
    setAttachments([]);
    syncCaret(null);
    updateInput("");
  }

  /**
   * THE BELT'S X (M40 spec 04, issue #291): the text, the chips and the stored draft go, and nothing
   * is sent to the pane. It is the phone's own draft and only that; the agent's input box keeps its
   * own ways (the Keys tray, and the bridge's Replace offer on a send).
   *
   * What went is held for Undo, previews and all, which is the one difference from
   * `clearComposedDraft`: those previews are released when the window ends without an Undo, not
   * here. Armed send confirms go too, because the draft they were about is gone.
   */
  function clearByHand() {
    if (sending) return;
    const field = inputRef.current;
    const held: ClearedDraft = {
      text: inputValueRef.current,
      attachments: attachmentsRef.current,
      next: nextAttachmentRef.current,
      caret: field !== null && document.activeElement === field ? field.selectionStart : caretRef.current,
    };
    endUndoWindow();
    sendConfirm.reset();
    attachmentsRef.current = [];
    setAttachments([]);
    syncCaret(null);
    // Through the write-through, so the stored entry goes in the same tick (lib/drafts.ts drops the
    // key for an empty draft), and it restarts the chip numbering as a send does.
    updateInput("");
    clearedDraftRef.current = held;
    setClearedDraft(held);
  }

  /**
   * "It arrived" on the "cannot tell" card (M102 spec 04): the person's word goes to the bridge, and only when it was
   * recorded does anything here change. The kept draft then goes through the belt's own clear (`clearByHand`, so
   * "Undo clear" is one tap away), and only while the field still holds what it held at the send: words typed since
   * are the next message. A sign-in code keeps no draft, so only the question ends. Any answer but `recorded` leaves
   * everything as it was: `failed` may be tapped again, and a 409 (`settled`) or a 404 (`unknownHere`) is final, for the
   * card to say so and offer Close (the M102 review, K).
   */
  async function markUnknownArrived(): Promise<ArrivedAnswer> {
    const answer = unknownAnswer;
    const pending = pendingUnknown;
    if (answer === null) return "failed";
    try {
      await api.postArrived(paneId, answer.requestId, scope);
    } catch (e) {
      if (api.isApiErrorStatus(e, 409)) return "settled";
      if (api.isApiErrorStatus(e, 404)) return "unknownHere";
      return "failed";
    }
    // A new send ended this question while the request ran: the word is on the old receipt, and the new one is untouched.
    if (unknownAnswerRef.current?.requestId !== answer.requestId) return "recorded";
    if (
      pending !== null &&
      pending.isDraft &&
      inputValueRef.current === pending.draftText &&
      composeLine(inputValueRef.current, attachmentsRef.current, isShell) === pending.sentText
    ) {
      clearByHand();
    }
    if (pending !== null) forgetUnknownSend(scope, paneId, pending.sentText, isShell);
    setPendingUnknown(null);
    setUnknownAnswer(null);
    setProtocolOffer(null);
    setSendRefusal(null);
    return "recorded";
  }

  /** Close on the "cannot tell" card after a final answer: the question and its notice end. The draft stays as it is. */
  function endCannotTell(): void {
    if (pendingUnknown !== null) forgetUnknownSend(scope, paneId, pendingUnknown.sentText, isShell);
    setPendingUnknown(null);
    setUnknownAnswer(null);
    setSendRefusal(null);
  }

  /**
   * The card's second button (M102 spec 04). A sign-in code has no text to send again: the frame opens empty and takes
   * the focus, and nothing is restored. Any other send goes again by the person's tap, as a new request.
   */
  function answerCannotTellAgain(): void {
    const answer = unknownAnswer;
    if (answer === null) return;
    if (!answer.secret) {
      sendAgainNow();
      return;
    }
    setPendingUnknown(null);
    setUnknownAnswer(null);
    enterSecretAgain();
  }

  /** Undo: the text, the chips with their previews, the chip numbering and the stored draft come
   *  back as they were, through the same write-through as a keystroke. Under a recognised password
   *  prompt that write-through stores nothing (ADR 0017), so Undo stores nothing either. */
  function undoClear() {
    const held = clearedDraftRef.current;
    if (held === null) return;
    clearedDraftRef.current = null;
    setClearedDraft(null);
    attachmentsRef.current = held.attachments;
    setAttachments(held.attachments);
    nextAttachmentRef.current = held.next;
    syncCaret(held.caret);
    setDrillingToken(null);
    updateInput(held.text);
    // The caret goes back where it stood, but only into a field that still has focus: focusing it
    // here would raise a keyboard the operator had put away. Deferred, as every caret move in this
    // component is, so React has swapped the value first.
    const caret = held.caret ?? held.text.length;
    setTimeout(() => {
      const el = inputRef.current;
      if (el !== null && document.activeElement === el) el.setSelectionRange(caret, caret);
    }, 0);
  }

  /** End the Undo window, if one is open: the slot shows the X again when the box holds a draft and
   *  empties when it does not, and the held chips' previews are released. */
  function endUndoWindow() {
    const held = clearedDraftRef.current;
    if (held === null) return;
    clearedDraftRef.current = null;
    setClearedDraft(null);
    for (const attachment of held.attachments) revokePreview(attachment);
  }

  // The pane-change effect ends the window on its way out and must not name a per-render function
  // as a dependency, so it calls the current one through this ref (the noticeNoEchoRef pattern).
  const endUndoWindowRef = useRef(endUndoWindow);
  endUndoWindowRef.current = endUndoWindow;

  /** What the belt's clear slot shows: Undo while a window is open, the X while the box holds a
   *  draft, nothing otherwise. The X is inert, never withdrawn, while a send is in flight (its Undo
   *  could put back a message that is on its way) and while Type is armed (the field is a live
   *  keyboard then, not a draft). Not gated on `locked`: the draft is this phone's own, so a
   *  read-only device or a gone pane may still empty its box, as Display is not gated either. */
  function clearSlot() {
    if (clearedDraft !== null) {
      return {
        mode: "undo" as const,
        label: translate("composer.controls.undoClear"),
        onClick: undoClear,
        onOtherPress: endUndoWindow,
      };
    }
    if (!hasDraft) return undefined;
    return {
      mode: "clear" as const,
      label: translate("composer.controls.clear"),
      onClick: clearByHand,
      inert: sending || direct.active,
      // The inert X says why (M102 spec 11): the spinner or the Type strip alone is no word for the tap.
      onInert: () => setStatus(translate(sending ? "composer.tap.clearBusy" : "composer.tap.clearType"), "info"),
    };
  }

  function focusInputAt(caret: number) {
    setTimeout(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(caret, caret);
    }, 0);
  }

  /** Remember the caret whenever the field reports one, so a marker can land there later. */
  function rememberCaret(e: { currentTarget: HTMLTextAreaElement }) {
    const start = e.currentTarget.selectionStart;
    syncCaret(start, start === e.currentTarget.selectionEnd ? start : null);
  }

  // Images wait for the sheet: a preview with Attach (the original bytes) and Edit. Anything else keeps the old path: refuse locally, then upload.
  // `announceBadType` is false for a paste, which has always swallowed a file it cannot take so the
  // textarea can still receive a plain-text paste on the same clipboard.
  async function presentFiles(files: File[], announceBadType: boolean) {
    const epoch = editEpoch.current;
    for (const file of files) {
      if (!mountedRef.current || epoch !== editEpoch.current) return;
      if (lockedRef.current) {
        sayFileLocked();
        return;
      }
      const refusal = rejectAttachment(file, limits);
      if (refusal === "tooLarge") {
        setStatus(translate("composer.upload.tooLarge", { max: limitMb(limits) }), "error");
        continue;
      }
      if (refusal === "badType") {
        if (announceBadType) setStatus(translate("composer.upload.badType", { name: file.name }), "error");
        continue;
      }
      if (isEditableImage(file, limits)) {
        if (offlineRef.current) {
          setStatus(translate("composer.send.reconnect"), "error");
          return;
        }
        if (!canvasAvailable()) {
          // No canvas, no editor: the picture goes up as it is, the way it did before the editor.
          const target = draftPaneRef.current;
          await uploadFile(file, target.paneId, target.scope);
          continue;
        }
        const edited = await requestEdit(file);
        if (edited === "cancel") continue;
        try {
          if (!mountedRef.current || epoch !== editEpoch.current) return;
          if (lockedRef.current) {
            sayFileLocked();
            return;
          }
          if (offlineRef.current) {
            setStatus(translate("composer.send.reconnect"), "error");
            return;
          }
          const target = draftPaneRef.current;
          await uploadFile(edited, target.paneId, target.scope, true);
        } finally {
          endUpload();
        }
        continue;
      }
      const target = draftPaneRef.current;
      await uploadFile(file, target.paneId, target.scope);
    }
  }

  async function onPickFile(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // allow re-picking the same file(s)
    await presentFiles(files, true);
  }

  // Paste a file straight from the clipboard (e.g. a screenshot) the same way the picker does.
  //
  // A PLAIN TEXT PASTE STILL FALLS THROUGH UNTOUCHED, and that stays true now that text files are
  // attachable: the branch turns on `item.kind === "file"`, so pasted PROSE is prose and only a
  // pasted FILE becomes an upload. Copying a `.md` in a file manager produces the second; selecting
  // its contents in an editor produces the first, and neither has become the other.
  function onPasteFile(e: ClipboardEvent<HTMLTextAreaElement>) {
    // Held for a start: a paste, of text or of a file, reaches neither the draft nor an upload.
    if (startHeld) {
      e.preventDefault();
      return;
    }
    if (locked || direct.active) return;
    const items = e.clipboardData?.items ?? [];
    let refusedFile = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (!file) continue;
      if (rejectAttachment(file, limits) === "badType") {
        refusedFile = true;
        continue;
      }
      e.preventDefault();
      void presentFiles([file], false);
      return;
    }
    const pastedText = e.clipboardData?.getData?.("text/plain") ?? "";
    // A file the box refuses and no text beside it: the paste would be lost with no word (M102 spec 11).
    // With text on the clipboard the text paste still goes through, as it always did.
    if (refusedFile && pastedText === "") {
      setStatus(translate("composer.tap.fileType"), "warn");
      return;
    }
    if (!isCollapsiblePaste(pastedText)) return;
    e.preventDefault();
    addPasteAttachment(pastedText);
  }

  const activePaste =
    editingPaste !== null && editingPaste.paneId === paneId && editingPaste.scopeId === scopeId
      ? attachments.find((a) => a.n === editingPaste.n && a.kind === "paste")
      : undefined;

  // Collie's own pills, as the belt below draws them, kept so that a large screen's belt tap in another
  // column can run one by id once this composer mounts for that pane (ADR 0120, lib/belt-intent.ts).
  const beltPills = useRef<readonly GeneralAction[]>([]);
  const keepBelt = (pills: GeneralAction[]): GeneralAction[] => {
    beltPills.current = pills;
    return pills;
  };
  const beltTap = useRef({ locked, lockWords, send, stop: stopOffered ? stopTurn : null, changesPill, agents: subagentList.length > 0, jobs: jobList.length > 0, pins: pinCount > 0 });
  beltTap.current = { locked, lockWords, send, stop: stopOffered ? stopTurn : null, changesPill, agents: subagentList.length > 0, jobs: jobList.length > 0, pins: pinCount > 0 };
  // The tap moved the focus here and left its act, which runs once, through the same handler and gates
  // as a tap on this belt. A pill this belt does not draw, or draws disabled, does nothing.
  useEffect(() => {
    const intent = takeBeltIntent(paneScopeKey(scope, paneId));
    if (intent === null) return;
    const tap = beltTap.current;
    // An act the pane cannot take now says so (M102 spec 11): the tap already moved the focus here, so a
    // silent drop would look like a belt that did nothing. The lock's own words where the lock is the reason.
    const dropped = (): void => {
      setStatus(tap.locked && tap.lockWords !== null ? tap.lockWords : translate("composer.tap.beltOff"), "info");
    };
    switch (intent.kind) {
      case "action": {
        const pill = beltPills.current.find((a) => a.id === intent.id);
        if (pill === undefined || pill.disabled === true) {
          dropped();
          return;
        }
        pill.onSelect();
        return;
      }
      case "run":
        if (tap.locked) {
          dropped();
          return;
        }
        void tap.send(intent.text, false);
        return;
      case "changes":
        if (tap.changesPill === undefined) {
          dropped();
          return;
        }
        tap.changesPill.onClick();
        return;
      case "agents":
        if (!tap.agents) {
          dropped();
          return;
        }
        setAgentsOpen(true);
        return;
      case "jobs":
        if (!tap.jobs) {
          dropped();
          return;
        }
        setJobsOpen(true);
        return;
      case "pins":
        if (!tap.pins) {
          dropped();
          return;
        }
        setPinsOpen(true);
        return;
      case "stop":
        if (tap.stop === null) {
          dropped();
          return;
        }
        void tap.stop();
        return;
    }
  }, [scope, paneId]);

  // ── THE BOX LAYOUT (`layout="box"`): TWO SHAPES OF ONE ELEMENT TREE ─────────────────────────────
  // The same children in the same DOM order as the field layout, so the textarea is never remounted
  // and keeps its caret and its draft when the box opens and closes. Only the grid cells they stand in
  // change. AT REST the box is one row: Attach, the field's single line, the primary action. OPEN it is
  // three rows on the same grid: the chips (when there are any), the field across the full width, and
  // a row of buttons that never shares a line with the text. The box grows upward because the
  // composer is anchored to the bottom edge.
  //
  // OPEN is: something sits in it (a draft, a chip, Type mode, which shows the line in the field).
  // FOCUS ALONE DOES NOT OPEN IT: a focused empty box is a caret in one line, and three lines of
  // empty space under a blinking caret is room taken from the mirror for nothing (Altan, 2026-11-05).
  // It opens on the first character and closes when the draft is empty again, caret still in it. The
  // change between the two shapes is played by `useFlip` below. A recording or a transcribing clip does NOT open it: the voice takeover
  // covers this block and relies on the block keeping exactly the height it had (the note at the
  // block's `invisible` below, and components/voice-takeover.tsx), so the shape is held for as long as
  // the takeover stands, even if `inert` takes the focus away from the field underneath.
  const box = layout === "box";
  const boxOpenNow = input !== "" || attachments.length > 0 || direct.active;
  const boxWasOpen = useRef(boxOpenNow);
  if (!takeoverOpen) boxWasOpen.current = boxOpenNow;
  const boxOpen = box && boxWasOpen.current;
  const mirrored = hand === "left";
  // Box layout only: a tap on the box's own padding, or on a gap between its controls, lands in the
  // field. Plain listeners on the element rather than JSX handlers: the box is a layout surface, not a
  // control, and the field is the control. The press is held back from the browser's focus move so a
  // field that already has focus keeps it (a blur here would close an empty box for one frame).
  const boxRef = useRef<HTMLDivElement>(null);
  // When the cap shrinks under a caret at the end of the draft (the keyboard came up over a long
  // draft), the field scrolls to keep that caret in view. A caret the person put elsewhere is left
  // where they put it; the browser keeps a typing caret in view by itself.
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (field === null || document.activeElement !== field) return;
    if (field.selectionEnd !== field.value.length) return;
    field.scrollTop = field.scrollHeight;
  }, [draftCap]);

  // ── THE FULLSCREEN EDITOR (components/composer-expanded.tsx) ─────────────────────────────────────
  // One draft: the layer's field is bound to `input` through `onDraftChange`, as the box's field is.
  // The focus and the caret cross from one field to the other inside the tap that opens or closes it
  // (`flushSync` mounts or unmounts the layer first), so the soft keyboard never drops. It closes on
  // Collapse, Send, Escape, a pane switch and a pane nobody may write to any more; never on Back
  // (ADR 0067: a layer with a history entry would be a level).
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef<HTMLTextAreaElement>(null);
  // EXPAND SHOWS ONLY PAST THE CAP (Altan, 2026-11-08: "only when we've passed the point where the
  // input box stops growing"). The draft's content height is read after every change against the cap,
  // with one row of hysteresis (lib/draft-cap.ts, `pastDraftCap`), so a draft on the boundary cannot
  // make it blink. It leaves the way it came, sideways (`slideOut`), and stays drawn until that ends.
  const [pastCap, setPastCap] = useState(false);
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (field === null) return;
    setPastCap((was) => pastDraftCap({ was, contentPx: field.scrollHeight, capPx: draftCap, rowPx: draftFontPx * DRAFT_LINE_HEIGHT }));
  }, [input, draftCap, draftFontPx, boxOpen]);
  const expandWanted = box && boxOpen && pastCap && !direct.active && !locked && expandArea !== undefined && expandArea !== null;
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const [expandShown, setExpandShown] = useState(expandWanted);
  if (expandWanted && !expandShown) setExpandShown(true);
  useEffect(() => {
    if (expandWanted || !expandShown) return;
    const button = expandButtonRef.current;
    const container = boxRef.current;
    if (button === null || container === null) {
      setExpandShown(false);
      return;
    }
    const leaving = slideOut(button, container);
    if (leaving === null) {
      setExpandShown(false);
      return;
    }
    leaving.onfinish = () => setExpandShown(false);
    return () => {
      leaving.onfinish = null;
      leaving.cancel();
    };
  }, [expandWanted, expandShown]);
  const expandedOpen = expanded && !direct.active && !locked && expandArea !== undefined && expandArea !== null;
  const atCaret = atCaretState.paneKey === reportKey ? atCaretState.caret : null;
  // ADR 0203: only a pane whose harness form of a file reference the bridge named; absent offers nothing.
  const canSuggestFiles =
    mention !== undefined && boxFocused && !isShell && !locked && !startHeld && !secretField && !confirmingSend && !direct.active && !dialogCard && !expandedOpen;
  const activeAt = useMemo(
    () => (canSuggestFiles ? findAtToken(input, atCaret) : null),
    [canSuggestFiles, input, atCaret],
  );
  const fileSuggest = useFileSuggestions({ activeAt, paneId, scope, cwd, filesDir, mention });
  const holdFileStripOpen =
    drillingToken?.paneKey === reportKey &&
    activeAt !== null &&
    drillingToken.start === activeAt.start &&
    fileSuggest.loading;
  // The strip over the box shows a typed token's chips: the same rule the branches below draw it by (ADR 0203).
  const fileStripOpen = activeAt !== null && (fileSuggest.suggestions.length > 0 || holdFileStripOpen);
  const tokenStripOpen = !isShell && (activeAt !== null ? fileStripOpen : commandSuggestions.length > 0);
  const onTokenStripRef = useRef(onTokenStrip);
  onTokenStripRef.current = onTokenStrip;
  useEffect(() => {
    onTokenStripRef.current?.(tokenStripOpen);
  }, [tokenStripOpen]);
  useEffect(() => () => onTokenStripRef.current?.(false), []);
  function selectFileSuggestion(file: FileSuggestion) {
    if (activeAt === null || startHeld) return;
    direct.deactivateSilently();
    const placed = applyFileSuggestion(inputValueRef.current, activeAt, file);
    // Return focus before React re-renders so a keyboard-focused chip unmounting during an uncached
    // folder drill never drops focus to `document.body`.
    inputRef.current?.focus();
    syncCaret(placed.caret);
    setDrillingToken(file.isDir ? { paneKey: reportKey, start: activeAt.start } : null);
    updateInput(placed.text);
    focusInputAt(placed.caret);
  }
  function onSuggestionStripBlur(e: FocusEvent<HTMLButtonElement>) {
    const next = e.relatedTarget;
    if (
      next instanceof Node &&
      (next === inputRef.current || suggestionStripRef.current?.contains(next) === true)
    ) {
      return;
    }
    setBoxFocused(false);
  }
  useEffect(() => {
    setExpanded(false);
  }, [paneId]);
  function openExpanded() {
    const caret = inputRef.current;
    flushSync(() => setExpanded(true));
    moveCaret(caret, expandedRef.current);
  }
  function closeExpanded() {
    const caret = expandedRef.current;
    flushSync(() => setExpanded(false));
    moveCaret(caret, inputRef.current);
    const field = inputRef.current;
    if (field !== null) {
      syncCaret(
        field.selectionStart,
        field.selectionStart === field.selectionEnd ? field.selectionStart : null,
      );
    }
  }
  function sendExpanded() {
    closeExpanded();
    // A dialog that owns the agent's keys is answered first: `send` refuses with the Send slot's own
    // notice, the one the box's Send shows, and nothing is typed from here (M102 spec 11).
    if (askOwnsKeys) {
      void send(composeLine(input, attachments, isShell), true);
      return;
    }
    onSendClick();
  }

  // The newest text waiting on Put back for this pane (M104; the M102 review 3), and how many wait.
  const heldBackHere = putBackList[putBackList.length - 1] ?? null;

  // The change of shape is played (hooks/use-flip.ts): the box's height, with every row held still,
  // and a button that appears slides in sideways from its own edge, never from above (Altan,
  // 2026-11-07). The key changes with the shape and with the set of buttons, never per keystroke. The
  // field layout has one shape, so there only the entrances play: Send taking the microphone's place
  // and the small microphone beside it.
  const flipKey = `${boxOpen ? "open" : "rest"}:${micIsPrimary ? "mic" : "send"}:${draftMicShown ? "draft-mic" : ""}:${expandShown ? "expand" : ""}`;
  // A box that let go of a sent text at the tap takes its closed shape at once (M104): `instant` plays nothing for it.
  useFlip(boxRef, flipKey, { enabled: true, grows: box, instant: flipInstantRef });

  // Attach's tap and its picker's two rows, drawn by the box and by the fullscreen editor's row alike:
  // one behaviour in two places, never two.
  const onAttachClick = () => {
    echoAttachPress();
    if (asksWhich) setPicking(true);
    else photoRef.current?.click();
  };
  const attachRows = (
    <>
      <ActionRow
        icon={<Icon name="image" aria-hidden="true" className="size-4 shrink-0" />}
        label={translate("composer.attach.photos")}
        onClick={() => {
          setPicking(false);
          photoRef.current?.click();
        }}
      />
      <ActionRow
        icon={<Icon name="file-text" aria-hidden="true" className="size-4 shrink-0" />}
        label={translate("composer.attach.files")}
        onClick={() => {
          setPicking(false);
          fileRef.current?.click();
        }}
      />
    </>
  );
  // The fullscreen editor's row (Altan, 2026-11-08: "we're not showing the attach + microphone icon,
  // kinda looks like a wasted opportunity"): the box's own Attach, its picker opening above the row,
  // and the small mic, with the same handlers. Send is the layer's.
  const expandedLeading = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          TOOLBAR_TAP_TARGET,
          "size-9 shrink-0 rounded-full bg-secondary text-foreground",
          (pressed || picking) && "scale-95 bg-primary text-primary-foreground duration-0",
        )}
        disabled={uploading || locked || startHeld || direct.active}
        onPointerDown={(e) => e.preventDefault()}
        onClick={onAttachClick}
        aria-label={translate("composer.attach.aria")}
        aria-haspopup="dialog"
        aria-expanded={asksWhich ? picking : undefined}
      >
        {uploading ? <Icon name="busy" className="size-4 animate-spin" /> : <Icon name="attach-open" className="size-4" />}
      </Button>
      <AnchoredMenu
        open={picking}
        onClose={() => setPicking(false)}
        label={translate("composer.attach.title")}
        // Attach is the row's first button, at the left; the left hand puts it at the right.
        className={mirrored ? undefined : "right-auto left-0"}
      >
        {attachRows}
      </AnchoredMenu>
    </>
  );
  const expandedTrailing = micShown && !direct.active && !askOwnsKeys && (
    <Button
      data-slot="composer-mic-expanded"
      type="button"
      variant="ghost"
      size="icon"
      className={cn(TOOLBAR_TAP_TARGET, "size-9 shrink-0 rounded-full bg-secondary text-foreground", micInert && "opacity-50")}
      disabled={micBusy}
      aria-disabled={micInert ? true : undefined}
      aria-pressed={recorder.busy}
      aria-label={micAriaLabel}
      title={micAvailable ? undefined : stt?.reason}
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => onMicClick(e, "draft")}
    >
      {micIcon}
    </Button>
  );
  useEffect(() => {
    const el = boxRef.current;
    if (!box || el === null) return;
    const hold = (e: Event) => {
      if (e.target === el) e.preventDefault();
    };
    const focusField = (e: Event) => {
      if (e.target === el) inputRef.current?.focus();
    };
    el.addEventListener("pointerdown", hold);
    el.addEventListener("click", focusField);
    return () => {
      el.removeEventListener("pointerdown", hold);
      el.removeEventListener("click", focusField);
    };
  }, [box]);

  return (
    <>
      <div
        ref={blockRef}
        className={cn(
          // `relative` anchors the floating draft notice when no slot was handed in (ADR 0061).
          "relative bg-chrome px-3",
          blockPad,
          // THE COMPOSER, KEPT LAID OUT UNDER THE VOICE TAKEOVER. `invisible` hides the real controls
          // and `inert` takes them out of focus, taps and the screen-reader tree, and both leave the
          // box in flow, so the block keeps exactly the height it had. The takeover is drawn over it
          // as a sibling, `absolute inset-0` in the chrome block that holds both
          // (components/voice-takeover.tsx). That is the whole of the zero-shift argument.
          takeoverOpen && "invisible",
        )}
        inert={takeoverOpen}
      >
        {/* Pending-send preview: "You sent: …", for a send the mirror has not echoed back `SEND_SLOW_MS` after the
            tap (up to 6s). It floats (`SendToast`, in the floating column above) and is not a row of this
            footer: as a row it moved the belt, the box and the mirror each time a send went out (DESIGN.md §2:
            a notice that will not outlive the next interaction floats). A send the pane echoes at once shows
            nothing. It is not a pill either: the "sent" ping already IS one (`composer.status.sent`, beside the
            session's name), and this holds the words on screen so the operator can check what landed instead of
            tapping Send a second time. */}

        {/* File input stays mounted here (not inside the keyboard-only key row) so the picker
            callback survives the keyboard collapsing. Attach fires it from the reply-input row
            below (always visible, not gated behind the keyboard-open quick keys); structural commands
            (New tab/space, Kill) and Stop (Esc, in the Keys dock) live elsewhere. */}
        {/* TWO inputs, because a phone's picker cannot be asked both questions at once. The
            camera roll is offered only when EVERY entry in `accept` maps to a gallery, so the
            extension list that makes a `.md` pickable is the very thing that hid the gallery on
            both Android and iOS — the attach button opened the file browser and nothing else.
            `PHOTO_ACCEPT` is the first input's whole answer; the second keeps the full list. Which
            one fires is the sheet's question, and both land in the same `onPickFile`. */}
        <input ref={photoRef} data-testid="attach-photos" type="file" accept={PHOTO_ACCEPT} multiple hidden onChange={onPickFile} />
        <input ref={fileRef} data-testid="attach-files" type="file" accept={accept} hidden onChange={onPickFile} />

        {/* Keys / Quick / Display dock — a single in-flow site ABOVE the Controls row (so the toggle
            you tapped stays put and the panel grows over the mirror, not the input). Whichever of the
            mutually exclusive drawers is active renders here via the shared ComposerDock chrome. Keys
            mounts the NavTray (unmounts on close, so tab/queue reset each open); Quick mounts the two
            one-tap reply grids; Display mounts the labelled mirror prefs. Agent stays a covering
            BottomSheet below (it's a palette, not a pad). */}
        {drawer === "keys" && (
          <ComposerDock
            title={translate("composer.controls.keys")}
            onEdit={() => setKeysEditorOpen(true)}
            onClose={closeDrawer}
          >
            <NavTray
              // The chords THIS multiplexer refuses (M10/06). A key is not a capability: the Keys
              // door is `sendKeys` (the lock above), and this is the list of holes behind it, so a
              // refused chord greys its own button instead of being discovered by a failed send.
              unsupportedKeys={unsupportedKeys}
              // A dock key moves or ends the pane's line behind Type mode's field (use-direct-typing.ts,
              // the line-end rule). In Type mode it queues behind the field's unsent text on the hook's
              // own sender, so it can never overtake it; outside Type mode it goes out through pressKeys.
              onSend={(keys) => direct.sendPaneKeys(keys)}
              presets={keyPresets}
              board={keyBoard}
              // `unavailable` is the word a tap on a greyed Clear answers with (M102 spec 11): a dialog, else no draft.
              {...(emptyOnly ? {} : { clearBox: { available: clearOffered, unavailable: shownSurface.modal === "none" || shownSurface.modal === "unknown" ? "empty" : "dialog", onClear: clearBox } })}
              onQueueChange={setQueuedKeys}
              // While the card of a screen Collie cannot read is open, Enter asks a second tap (M102 spec 03).
              confirmEnter={unreadState !== null}
              disabled={!way.keysSendable}
            />
          </ComposerDock>
        )}
        <KeyBoardEditor open={keysEditorOpen} onClose={() => setKeysEditorOpen(false)} unsupportedKeys={unsupportedKeys} />
        {drawer === "quick" && (
          <ComposerDock title={translate("composer.controls.quick")} onClose={closeDrawer}>
            <QuickActionsContent
              onSend={(t) => send(t, false)}
              onClose={closeDrawer}
              agent={agent}
              isShell={isShell}
              disabled={locked || offline || sending}
            />
          </ComposerDock>
        )}
        {drawer === "todos" && todoList.length > 0 && (
          <ComposerDock title={todoLabel} onClose={closeDrawer}>
            <ul className="mt-2 divide-y divide-border border-t border-border">
              {todoList.map((item) => {
                const dotStatus =
                  item.status === "completed" ? "done" : item.status === "in_progress" ? "working" : "idle";
                return (
                  <li
                    key={item.id}
                    className={cn(
                      "flex items-start gap-2.5 px-3 py-2 text-sm leading-snug",
                      item.status === "in_progress" && "bg-status-working/8",
                      item.status === "completed" && "text-muted-foreground",
                    )}
                  >
                    <StatusDot
                      status={dotStatus}
                      surface={item.status === "in_progress" ? "bg-status-working/8" : "bg-background"}
                      className="mt-1"
                    />
                    <span className="min-w-0 flex-1 break-words">{item.text}</span>
                  </li>
                );
              })}
            </ul>
          </ComposerDock>
        )}
        {/* The one action row: Keys · Quick · Agent · ⚙ (Agent only when the pane's agent has
            commands). Display prefs used to sit on a second, permanent icon-only "View" row above
            this one; folding them behind the ⚙ gives the mirror that row back. The gear is icon-only
            and NOT flex-1 — it's a settings affordance, not a peer of the three action toggles, and
            keeping it to one square (44px, its tap target and nothing more) leaves the labelled
            buttons the rest of a 390px phone. */}
        {/* THE STATUS BAND IS GONE, AND THIS IS WHERE IT STOOD.

            It was 14px, roomy-only, bounded by a hairline on both edges, and it read as one
            sentence: the machine every button below writes to, then what that machine's pane was
            doing. Altan, on the phone, after the belt landed: "we should address the small status
            line with the server and status, the server is still necessary somewhere, but the status
            is unnecessary at this place."

            SO THE TWO RUNS WENT DIFFERENT WAYS. The machine moved ONE row down, onto the actions
            belt — and then UP, into the pane header, under the cache reading, once the belt's right
            end was needed for the Switch pill (agent-chat.tsx draws it, actions-row.tsx says why).
            It is a `variant="tag"` either way: the 10px uppercase caption was sized for this band
            and reads as a word that fell off something anywhere else.

            THE STATUS WORD WAS DELETED, NOT MOVED, AND THAT NEEDED ONE CHECK FIRST. The word was
            here because a 10px dot encodes this range in HUE ALONE and the range does not survive
            it: on the app's own `--status-*` tokens a deuteranope reads blocked / working / done as
            one colour in light theme, and "needs you" against "done" collapses in both
            (status-badge.tsx holds the measurement). Deleting a coloured word is therefore only
            safe while the state is still readable without colour SOMEWHERE. It is: the pane
            header's agent tile badges a StatusDot that is NAMED — `label={statusLabel(...)}`, the
            one named dot in the app — so a screen reader still gets "needs you" from the header,
            and a shell pane's tile carries an `sr-only` "shell" for the same reason
            (agent-chat.tsx says both at the line). The dashboard states it in words as well. No
            visible word was added anywhere to pay for this one; that was the point of removing it.

            WHAT THE REMOVAL BOUGHT, MEASURED AT 390px: 22px off the stack — the band's own 14px
            (1 + 12 + 1) plus the 8px `mt-2` that separated it from the buttons. The belt's top
            margin absorbed that decision: see `mt-1.5` on the roomy ActionsRow below, which is the
            air between the dock/handle above and the belt now that there is nothing between them.

            The dock still takes NO top padding: its top rule and fill live on the chrome block in
            `agent-chat.tsx`, because the swipe handle stands on that same ground and the boundary
            against the terminal is drawn once, above everything the thumb operates. */}
        {/* ── THE ACTIONS ROW ──────────────────────────────────────────────────────────────────
            One row, two segments: Collie's own controls, then the running harness's own commands in
            the harness's own colour. It replaced the Controls row and the separate harness bar,
            which were two rows of a phone's glass answering one question. The row itself is
            actions-row.tsx; everything below is only what each action DOES.
  */}
        {aboveBelt}
        <ActionsRow
          general={keepBelt([
              // Keys and Quick are TOGGLES for the in-flow dock above (not overlays): tap to
              // open, tap again to close. `expanded` ties each to the dock; the "on" tint marks
              // it pressed while open. Both share the single-valued `drawer`, so opening one
              // closes the other.
              {
                id: "keys",
                icon: "keys-drawer",
                label: translate("composer.controls.keys"),
                on: drawer === "keys",
                expanded: drawer === "keys",
                disabled: !way.keysOpen,
                onSelect: () => requestDrawer(drawer === "keys" ? null : "keys"),
              },
              // THE SCREEN, ONE TAP AWAY IN EVERY STATE (M56 spec 07): the terminal's own rows with no
              // cards over them. It is not gated on the box, the turn or the link: reading the rows is
              // how a person decides what to do about a dialog Collie could not read. It does not close
              // the Keys dock, so the rows and the pad can be open together.
              ...(screen === undefined || gone
                ? []
                : [
                    {
                      id: "screen",
                      icon: "screen",
                      label: translate("composer.controls.screenAria"),
                      word: translate("composer.controls.screen"),
                      on: screen.on,
                      pressed: screen.on,
                      onSelect: screen.onToggle,
                    },
                  ] satisfies GeneralAction[]),
              // "Type into terminal" lives HERE, beside Keys, rather than on the Send button.
              // It is the same problem split in half: Keys exists because the phone keyboard
              // cannot send Esc/Tab/arrows/chords, this exists because it cannot send bare
              // printable letters — so someone who wants to press `b` looks in this row first.
              // It is also used in bursts (a picker, a y/n prompt) and then not for days, which
              // is the wrong shape for a permanent fixture on the app's most-used control: a
              // split Send button cost a third of the primary action's width every day to serve
              // a mode used on a few of them.
              // Unlike its neighbours this toggles state instead of opening a dock — the armed
              // strip above the input is what makes that visible. Arming is still an explicit
              // NAMED choice, which is what keeps an accidental touch from quietly wiring the
              // keyboard to a live terminal; see use-direct-typing.ts for the rest.
              {
                id: "type",
                icon: "type-into-terminal",
                // Announced in full, drawn short: the pill has one word of room beside its glyph,
                // and "Type into terminal" is the name a reader must still hear.
                label: translate("composer.controls.typeAria"),
                word: translate("composer.controls.type"),
                on: direct.active,
                pressed: direct.active,
                disabled: locked,
                // A running send dims the pill and keeps the tap: arming says why it cannot (M102 spec 11).
                inert: sending,
                onSelect: () => {
                  if (direct.active) {
                    direct.deactivate();
                    return;
                  }
                  // A refused arming has said why, and leaves the dock where it is.
                  if (!direct.activate()) return;
                  // Close whatever dock is open: the mode needs the phone keyboard, and a dock holding
                  // half the viewport is the thing in its way. Routed through requestDrawer so a staged
                  // key queue still gets its discard confirm (ADR 0005).
                  requestDrawer(null);
                },
              },
              {
                id: "quick",
                icon: "quick-actions",
                label: translate("composer.controls.quick"),
                on: drawer === "quick",
                expanded: drawer === "quick",
                disabled: locked,
                onSelect: () => requestDrawer(drawer === "quick" ? null : "quick"),
              },
              // Sent (M61): the shell lines sent through Collie, on a shell pane only. The bridge's own
              // `kind` decides that (`isShell`); no list of harness names lives in the web.
              ...(isShell
                ? [
                    {
                      id: "sent",
                      icon: "sent-history",
                      label: translate("sent.button"),
                      disabled: locked,
                      onSelect: () => setSentOpen(true),
                    },
                  ] satisfies GeneralAction[]
                : []),
              // Withdrawn rather than greyed when this pane has no commands at all: there is no
              // palette to open, which is a different thing from one this device may not use.
              ...(commands.length > 0
                ? [
                    {
                      id: "agent",
                      icon: "agent-commands",
                      label: translate("composer.controls.agent"),
                      disabled: locked,
                      onSelect: () => requestDrawer("cmd"),
                    },
                  ] satisfies GeneralAction[]
                : []),
              ...(todoList.length > 0
                ? [
                    {
                      id: "todos",
                      icon: "todos",
                      label: todoLabel,
                      on: drawer === "todos",
                      expanded: drawer === "todos",
                      onSelect: () => requestDrawer(drawer === "todos" ? null : "todos"),
                    },
                  ] satisfies GeneralAction[]
                : []),
              // Display prefs. Not gated on `locked`: wrap/font/raw-terminal are local view
              // state, so a read-only device or a gone pane can still make its mirror readable.
              {
                id: "display",
                icon: "display-settings",
                label: translate("composer.controls.displayAria"),
                word: translate("composer.controls.display"),
                on: display.open,
                expanded: display.open,
                // Close whatever dock is open first. The sheet covers the composer, so leaving a
                // Keys tray open under it would only be discovered on dismissal.
                onSelect: () => {
                  requestDrawer(null);
                  display.onToggle();
                },
              },
          ])}
          agent={agent}
          mine={operatorCommands}
          onRun={(command) => send(command, false)}
          disabled={locked}
          // Stop, for a pane the bridge has a key for (M68 spec 02): live while the turn runs, dimmed in
          // place otherwise; a link that is down greys it.
          stop={stopOffered ? { onStop: stopTurn, paneId, running: surface.turn === "running" } : undefined}
          // The pane switcher: a Switch pill pinned at this belt's right end, above Send, and the
          // belt itself as the drag surface behind it. The pane decides whether there is one
          // (agent-chat.tsx); this row draws the pill, wires the drag, and costs no height.
          handle={pullHandle}
          changes={changesPill}
          // The running subagents: a small mark with their count in the pinned block, right of the X
          // and left of Files, only while the count is above zero. A tap opens the Agents sheet.
          agents={
            subagentList.length > 0
              ? {
                  count: subagentList.length,
                  label: agentsLabel,
                  expanded: agentsOpen,
                  onClick: () => setAgentsOpen(true),
                }
              : undefined
          }
          // The background jobs: the mark right of the agents mark, while any job is listed. Its badge
          // counts the running ones. A tap opens the Jobs sheet.
          jobs={
            jobList.length > 0
              ? {
                  count: runningJobs,
                  label: jobsLabel,
                  expanded: jobsOpen,
                  onClick: () => setJobsOpen(true),
                }
              : undefined
          }
          // The pinned messages: the mark right of the jobs mark, while the session holds any. Its badge is the
          // count. A tap opens the Pins sheet.
          pins={
            pinCount > 0
              ? {
                  count: pinCount,
                  label: pinsLabel,
                  expanded: pinsOpen,
                  onClick: () => setPinsOpen(true),
                }
              : undefined
          }
          // The output, zoomed: a pill directly left of the Switch mark (actions-row.tsx's `zoom`).
          zoom={zoomPill}
          hand={hand}
          // The X on the pinned block while the box holds a draft, then Undo in its place until
          // the next act (M40 spec 04). See `clearSlot` for when it shows.
          clear={clearSlot()}
          marks={beltMarks}
        />
        {/* ── THE FOOTER'S NOTICE STRIPS, SORTED BY KIND (DESIGN.md §1, §2) ─────────────────────
            Every strip below arrives and leaves through `Collapse`, which is the only sanctioned way
            an in-flow surface appears at all. Before this they were bare conditionals, so each one
            TELEPORTED the composer up by its own height the moment its condition flipped — reported
            from the outside as "a notification in the footer pushed content up".
            WHAT BELONGS HERE AND WHAT BELONGS IN THE TOP PILLS. An EVENT — a transient confirmation
            with no controls — belongs in the pills (lib/status, `setStatus`), where it costs the
            layout nothing and dismisses itself. A CONDITION belongs here, at the surface it is about,
            for as long as it is true. Sorted that way, every strip in this footer is a condition and
            each one carries its own controls: the password notice (Use Type / ✕), the two armed-mode strips (Stop / ✕), and the draft-too-long line, which
            lasts as long as the text does and would re-fire on every keystroke as a pill. The one
            genuine event in this region — "sent" — is ALREADY a pill (`composer.status.sent`); what
            stays here under that name is the verification half, and the strip itself says why. */}
        {/* The terminal-draft notice is NOT one of these strips any more (ADR 0061). It floats over
            the mirror's bottom edge, out of this flow, so a draft stranding or clearing on the host
            never moves the belt or the field. The offline draft note left this flow for the same
            reason and shares that place, one notice at a time, and so does the held-send card
            (amended 2026-10-18), above the notice. See `floating` above; it renders here. */}
        {draftNoticeSlot ? createPortal(floating, draftNoticeSlot) : floating}
        {/* A launch this phone started, before the bridge has read its first screen: Send stays inert
            (`starting`). The reason is not said here: the header's title and mark say it (agent-chat's
            `HeaderStatus` condition and `RouteHeader`'s `starting`), where it costs this footer no row. */}
        {/* The Send Protocol's offers (M56 spec 05), at the thumb: Add / Replace / Cancel on a draft,
            Submit / Discard on text that was typed and not sent, and the second tap on a screen
            Collie cannot read. Each is a new request; the ✕ drops the strip and sends nothing. */}
        <Collapse open={protocolOffer !== null && !draftModalOpen}>
          {protocolOffer !== null && !draftModalOpen && (
            <SendOfferStrip
              offers={protocolOffer.offers}
              disabled={starting || sending || locked}
              onOffer={onProtocolOffer}
              // The ✕ drops the strip and hides the notice over it: a notice that still says "tap Send
              // anyway" with no Send anyway to tap is a sentence about a button that is gone.
              onDismiss={dismissOffers}
              capConfirm={protocolOffer.capAck}
            />
          )}
        </Collapse>
        {draftModalOpen && (
          <SendOfferModal
            offers={protocolOffer.offers}
            draft={protocolOffer.draft}
            disabled={starting || sending || locked}
            onOffer={onProtocolOffer}
            onDismiss={dismissOffers}
            sentence={sendRefusal?.sentence ?? null}
          />
        )}
        {/* The password-prompt notice (#103). Sits here, in the same in-flow slot as the other
            strips, because that is where the eye already is when a send is refused — and it is a
            NOTICE beside the unchanged two-tap Send ("Send anyway"), never a replacement for it. */}
        <Collapse open={noEcho !== null && !direct.active}>
          {noEcho !== null && !direct.active && (
            <NoEchoNotice
              prompt={noEcho.prompt}
              typed={noEcho.typed}
              // Withdrawn, not disabled, when the mode can't be armed at all: a gone pane, a
              // read-only device, the idle pause. Offering a control that would refuse is worse
              // than offering none.
              onUseType={
                locked
                  ? null
                  : () => {
                      // The draft is a password we know the pane never accepted, and its stored copy was
                      // dropped when this notice rose. `activate` takes it away once the mode has armed,
                      // and keeps it when the arming refuses (and says why), so a refused tap costs the
                      // person no text (M102 spec 11).
                      setHandoffMask(true);
                      if (!direct.activate({ discardDraft: clearComposedDraft })) {
                        setHandoffMask(false);
                        return;
                      }
                      requestDrawer(null);
                    }
              }
              onDismiss={() => noticeNoEcho(null)}
            />
          )}
        </Collapse>
        {/* THE ARMED-MODE SLOT — "Type into terminal" is a mode this composer holds open, said in
            words where the eye already looks. It is a CONDITION with its own control (Stop), so it
            belongs here and not in the top pills, which carry no controls at all. It shared this
            slot with the microphone's strip until the voice takeover replaced that strip; the
            microphone's armed state is the takeover now, drawn over the block and not in this flow. */}
        <Collapse open={direct.active}>
          {/* Armed indicator for direct typing, deliberately NOT only on the button and textarea —
              see the component. */}
          {direct.active && <DirectTypingStrip onStop={() => direct.deactivate()} />}
        </Collapse>
        {/* WHERE A MESSAGE IS GOING AND WHAT BECAME OF THE LAST ONE (M62). The aim stands while a reply is
            in the box; the note stands until it is dismissed. Both are conditions with a control. */}
        <Collapse open={walky.aim !== null}>
          {walky.aim !== null && <WalkyAimStrip aim={walky.aim} onCancel={walky.clearAim} />}
        </Collapse>
        <Collapse open={walky.note !== null}>
          {walky.note !== null && <WalkyNoteStrip note={walky.note} onDismiss={walky.dismissNote} onCancel={walky.cancelFollowed === null ? null : () => void walky.cancelFollowed?.()} />}
        </Collapse>
        {/* MESSAGES HELD FOR THIS PANE (M62 spec 03): a draft in the box holds a message up to an hour, and
            the owner of the box should know. One line, a tap opens the Messages sheet with its Drop. */}
        <Collapse open={walky.mark !== null && onOpenMessages !== undefined}>
          {walky.mark !== null && onOpenMessages !== undefined && (
            <WalkyHeldStrip
              count={walky.mark.count}
              kind={walky.mark.kind}
              onOpen={onOpenMessages}
              linked={walkyLinked}
              deliverId={walky.mark.deliverId}
              onDeliverNow={deliverNow}
            />
          )}
        </Collapse>
        {/* A draft too large for the disk tier (lib/drafts.ts). It survives a pane switch — the
            memory tier holds it whole — but not the app closing, and that difference is invisible
            without saying so: the old behaviour silently restored an OLDER, SHORTER draft instead.
            Derived at render rather than pushed through setStatus, because this is a CONDITION that
            lasts as long as the text does, and a status auto-clears in 2.5s and would re-fire on
            every keystroke. Self-clearing: trim the draft or send it and the row is simply gone. */}
        <Collapse open={!direct.active && !fitsDraftStore(input, attachments)}>
          <p className="px-1 pb-1 text-xs leading-snug text-muted-foreground">
            {translate("composer.draft.tooLong")}
          </p>
        </Collapse>
        {/* WHAT BECAME OF THE SEND, AT THE THUMB (DESIGN.md §11, a contextual notice; M56 specs 06 and
            07). The bridge's verdict and what it saw on the screen, with the bridge's own words under
            it when it gave any. It is the ONLY place the outcome of a send is told: the header holds
            "Sent" and nothing a person must act on, because a phone has scrolled the header off or put
            it under the keyboard by the time Send is tapped (the m51-10 field case). The way on is a
            button beside the words, each only where it can do something: to the card when an ask or an
            overlay Collie cannot read is on the screen, to the raw rows when the next move is reading
            them, and to the Keys dock in every outcome, so no refusal leaves a session that only the
            desk can free. */}
        <Collapse open={refusalShown}>
          {sendRefusal !== null && (
            <SendRefusalNotice
              refusal={sendRefusal}
              onDismiss={hideRefusal}
              action={
                refusalSecret || (stepButton && stepWord !== null) || refusalCard || refusalScreen || refusalKeys ? (
                  <RefusalActions
                    step={
                      refusalSecret
                        ? {
                            word: translate("composer.secret.reopen"),
                            disabled: false,
                            onPress: () => {
                              setSecretClosed(false);
                              setSendRefusal(null);
                            },
                          }
                        : stepButton && stepWord !== null
                          ? { word: stepWord, disabled: sending || stepWaiting, onPress: onRefusalStep }
                          : null
                    }
                    wait={!refusalSecret && stepButton && refusalStep === "sendAgain" ? (awaitingWord ? "awaiting" : sendRefusal.waits === true ? (otherSendWaiting ? "waits" : "ready") : null) : null}
                    onCard={refusalCard ? answerDialog : null}
                    onScreen={refusalScreen && !refusalCard && refusalStep !== "screen" ? () => screen?.onToggle() : null}
                    onKeys={refusalKeys ? () => requestDrawer("keys") : null}
                  />
                ) : undefined
              }
            />
          )}
        </Collapse>
        {/* A SENT TEXT THAT COULD NOT GO BACK INTO THE BOX (M104): the send did not land and the person had typed a new
            text meanwhile. The text waits here, never merged into the new one; Put back writes it into the box once
            that box is empty, and says so when it is not. Under the notice that says what became of the send. */}
        <Collapse open={heldBackHere !== null}>
          {heldBackHere !== null && (
            <Notice
              tone="neutral"
              variant="box"
              className="mb-2"
              icon={<Icon name="undo" />}
              action={
                <Button type="button" variant="outline" size="sm" data-slot="composer-put-back" className="h-6" onClick={putBack}>
                  {translate("composer.heldBack.putBack")}
                </Button>
              }
            >
              <span data-slot="composer-held-back" className="line-clamp-2 whitespace-pre-wrap break-words">
                {translate("composer.heldBack.kept", { text: heldBackHere.draft })}
              </span>
              {putBackList.length > 1 && (
                <span data-slot="composer-held-back-count" className="text-muted-foreground">
                  {translate("composer.heldBack.count", { count: putBackList.length })}
                </span>
              )}
              {heldBackFull && (
                <span data-slot="composer-held-back-full" role="status" className="text-muted-foreground">
                  {translate("composer.heldBack.boxFull")}
                </span>
              )}
            </Notice>
          )}
        </Collapse>
        {/* Why a destructive line waits for a second tap: said here, beside the "Really send?" word, and
            only while that word is armed. It was a header line, and the header holds nothing a person must
            act on (M56 spec 07). */}
        <Collapse open={confirmingDestructive && destructiveNote !== null && !direct.active}>
          {destructiveNote !== null && (
            <Notice tone="danger" variant="box" className="mb-2" icon={<Icon name="error" />}>
              <span data-slot="composer-destructive">{destructiveNote}</span>
            </Notice>
          )}
        </Collapse>
        {/* A draft that holds the bridge's mask. The operator copied a masked line off the mirror and
            pasted it here, and the pane would receive the dots, not the secret. A CONDITION for as
            long as the text stays, like the line above, so it is derived at render and clears when
            the dots are deleted or the draft is sent. A caution and never a block: a `••••` can be
            meant (a password placeholder in a README), and lib/draft-match.ts accepts it as a mask
            slot on purpose when it reads the pane back. */}
        <Collapse
          open={
            !direct.active &&
            (holdsMask(input) || attachments.some((a) => a.kind === "paste" && holdsMask(a.path)))
          }
        >
          <p className="px-1 pb-1 text-xs leading-snug text-muted-foreground">
            {translate("composer.draft.holdsMask")}
          </p>
        </Collapse>
        {/* THE ONE-TIME OFFER OF "ENTER SENDS" (ADR 0157). A bare Enter that looks like a real keyboard's, with
            nothing chosen yet, still adds its new line and brings this one line straight above the box. Turn on
            stores the choice "on", the x stores "off"; either way it never shows again on this device. It
            comes and goes through Collapse like the notices above it, so it moves the box by its own height. */}
        <Collapse open={enterOfferShown}>
          {enterOfferShown && (
            <Notice
              tone="neutral"
              variant="box"
              className="mb-2"
              onDismiss={() => setEnterSends(false)}
              dismissLabel={translate("composer.enterOffer.dismissAria")}
              action={
                <Button type="button" variant="outline" size="sm" data-slot="composer-enter-offer-on" className={NOTICE_ACTION} onClick={() => setEnterSends(true)}>
                  {translate("composer.enterOffer.turnOn")}
                </Button>
              }
            >
              <span data-slot="composer-enter-offer">{translate("composer.enterOffer.text")}</span>
            </Notice>
          )}
        </Collapse>
        {/* ── ONE BOX, ONE ROW: THE FIELD, ATTACH, THE PRIMARY ACTION ──────────────────────
            The field, the attach control and Send used to be three shapes on one line: a
            bordered field with a button tucked into its bottom-right corner, and a round primary
            action floating beside it. They are one bordered container now, ported by hand from the
            prompt-input pattern (ADR 0057). For one round the box also carried a toolbar row under
            the field; on a phone that was a second row of height on an EMPTY composer, so the two
            buttons came back inline (ADR 0057, amended 2026-09-22).

            ATTACH STANDS AT THE RIGHT, NEXT TO THE PRIMARY ACTION, AS IT DID BEFORE THIS FILE
            MADE IT ONE BOX. It sat at the box's left edge for one round; Altan asked for it back
            beside Send, so the row reads field, attach, primary action (ADR 0057, amended again
            2026-09-22).

            THE ROW. `flex items-end gap-1 p-1`: the field (`flex-1 min-w-0`), attach, the primary
            action. `items-end` pins both buttons to the bottom edge while a long draft grows the
            field upward to its cap, which is where a thumb already is. `p-1` is 4px, exactly the
            reach of `TOOLBAR_TAP_TARGET`, so an empty box is 36 + 8 = 44px inside its border.

            THE FRAME IS HERE AND NOWHERE ELSE, AND THERE IS ONE. The border is unconditional and
            only its colour moves on focus, so the box never resizes under the caret (DESIGN.md §2),
            and `focus-within:ring-1` doubles it to a 2px line as a box-shadow, which costs no
            layout. It WAS an outline two pixels outside the border as well, and a ring-coloured
            border plus an offset outline drew two frames around one field. Do not bring an
            `outline-offset-*` back: one frame is the focus mark, and it is still a visible one.

            No wrapper padding above the box any more. It was `pt-1`, there only to keep the old
            outline's 4px reach off the belt; the ring reaches 1px, and the belt's own `mb-1`
            clears that.

            `relative` is the anchor `AnchoredMenu` positions against, so the attach picker opens
            above the whole box, right-aligned against it — which now sits close to the attach
            button itself, one button-width and a gap in from the box's own right edge
            (ui/anchored-menu.tsx carries that measurement). The menu is still a child of the box
            rather than of the button: it is absolutely positioned, so it takes no place in the row,
            and anchoring it to the box is what keeps it lined up above the box's own right edge
            regardless of which control stands nearest that edge.

            THE BELT IS NOT PART OF THIS BOX. Keys / Type / Quick / Agent / Display stay above it
            (actions-row.tsx). They open docks that fill half the viewport; the box holds the two
            controls that act on the draft in front of you, and nothing else moves in.

            The machine this write lands on is NOT in here, and must not move in. It was, for one
            round, docked at the field's right edge, and it cost 60px of typing width on a crew,
            out of the widest part of the composer. It answers the same question from the belt
            above, which is equally at the write surface and costs the draft nothing. */}
        {/* THE SUGGESTION STRIP, directly above the box: one row, one look, one active source at a time.
            A shell pane offers lines sent before (M61), only while the box has focus and the Settings
            switch is on; not with "Type into terminal" armed (the box is not where the words go), a
            dialog card up, a locked composer or a chip in the box. An agent pane offers folders and
            files from the pane's folder for an active `@` token (#757, ADR 0150), else its own
            commands for a typed `/` or `$` token (#475), whatever that switch says; a tap fills and
            never sends. */}
        {isShell ? (
          suggestionsOn && (
            <SuggestionStrip
              open={boxFocused && !direct.active && !dialogCard && !locked && attachments.length === 0}
              typed={input}
              containerRef={suggestionStripRef}
              onBlur={onSuggestionStripBlur}
              source={{ kind: "sent", lines: suggestions.lines, onPick: pickSent, onAll: () => setSentOpen(true) }}
            />
          )
        ) : activeAt !== null ? (
          <SuggestionStrip
            open={fileStripOpen}
            typed={input}
            containerRef={suggestionStripRef}
            onBlur={onSuggestionStripBlur}
            source={{
              kind: "files",
              files: fileSuggest.suggestions,
              holdOpen: holdFileStripOpen,
              onPick: selectFileSuggestion,
            }}
          />
        ) : (
          <SuggestionStrip
            open={commandSuggestions.length > 0}
            typed={input}
            containerRef={suggestionStripRef}
            onBlur={onSuggestionStripBlur}
            source={{ kind: "commands", commands: commandSuggestions, onPick: selectSuggestion }}
          />
        )}
        {secretOpen ? (
          <SecretField
            key={secretFresh}
            focusOnMount={secretFresh > 0}
            disabled={starting || sending || locked}
            sending={sending}
            reason={secretReason()}
            // A locked field says why in the composer's own words (the gone, read-only and out-of-reach
            // placeholders): the frame's own "Not saved" line would leave a dead Send with no reason.
            lockedWhy={locked ? placeholderWords : undefined}
            onSend={sendSecret}
            // The field's text changed, or the frame went: a code's lost request is not this text's any more.
            onTextChange={() => {
              secretIntentRef.current = null;
            }}
            onClose={() => {
              setSecretClosed(true);
              setSendRefusal(phoneRefusal(translate("composer.secret.closed")));
            }}
          />
        ) : (
        <div
          data-slot="composer-box"
          data-layout={box ? "box" : undefined}
          data-box={box ? (boxOpen ? "open" : "rest") : undefined}
          ref={boxRef}
          className={cn(
            box
              ? // A grid, because the same children change cells between the two shapes. `p-1.5` and
                // `gap-x-1.5` are 6px of air between the circles and the border and between each
                // other (the drawn circle stays 36px; its hit area reaches 4px, inside both). There
                // is no row gap: the field's own padding takes the reach of the row under it. The
                // frame is the theme's own: the component edge (`--border`), the card fill and the
                // house corner. Focus no longer turns that edge bright (Altan, 2026-11-08, "Soft ring
                // on focus"): the edge keeps its colour and a 1px ring of the primary at 30% stands
                // outside it, a soft 2px line in all. It is a box-shadow, so no state moves the box
                // (DESIGN.md §2), and armed Type mode keeps its own primary frame without it, below.
                "relative grid items-center gap-x-1.5 rounded-xl border border-border bg-card p-1.5"
              : "relative flex items-end gap-1 rounded-xl border border-input bg-background p-1 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring",
            // Rest: [Attach][field][main]. Open, bottom row: [Attach][grow space][mic][Send]. Mirrored
            // for `hand="left"`: [main][field][Attach], and open [Send][mic][grow space][Attach].
            // Attach keeps its edge in both shapes, so it never moves when the box opens (Altan,
            // 2026-11-07: the + belongs at the left, as first built).
            box && !direct.active && "focus-within:shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_30%,transparent)]",
            box && !boxOpen && "grid-cols-[auto_1fr_auto]",
            // Open, Expand stands between the space and the small mic: [Attach][space][Expand][mic][Send],
            // mirrored [Send][mic][Expand][space][Attach]. A column with no button in it (no Expand in a
            // composer mounted alone, no mic without speech) takes no width; the space gives way.
            box && boxOpen && !mirrored && "grid-cols-[auto_1fr_auto_auto_auto]",
            box && boxOpen && mirrored && "grid-cols-[auto_auto_auto_1fr_auto]",
            // `hand="left"`: the whole row runs mirrored, so Send stands on the box's left edge, then
            // Attach, then the field. The DOM order is untouched, so the tab and reading order are
            // too. With chips, `flex-wrap` still stacks the chip strip ABOVE the row.
            !box && hand === "left" && "flex-row-reverse",
            // Chips take a line of their own ABOVE the row (ADR 0060). `flex-wrap` plus a
            // full-basis strip does that without re-parenting the field, so the textarea is never
            // remounted (and never loses its caret) when the first chip arrives. With no chips the
            // class is absent and the box is exactly the one row it was.
            !box && attachments.length > 0 && "flex-wrap",
            // A composer nobody may write to says so as a surface, not just as a placeholder:
            // the fill recedes and both buttons in the box are disabled anyway.
            (locked || startHeld) && "bg-muted/40",
            // Armed "Type into terminal". The tint was on the field while the field wore the
            // frame; it follows the frame.
            direct.active && (box ? "border-primary focus-within:border-primary" : "border-primary focus-within:border-primary focus-within:ring-primary"),
          )}
        >
          {attachments.length > 0 && (
            // The strip scrolls sideways when the chips outrun the box; `pt-1 px-1` is room for
            // the corner badge and the x, which stand 4px outside each chip.
            <ul
              aria-label={translate("composer.attach.listAria")}
              className={cn(
                "flex w-full basis-full gap-2 overflow-x-auto px-1 pt-1 pb-0.5",
                // Box layout: the strip is the first row of the open grid, across every column.
                box && "col-span-full col-start-1 row-start-1",
              )}
            >
              {attachments.map((attachment) => (
                <AttachmentChip
                  key={attachment.n}
                  attachment={attachment}
                  onRemove={() => removeAttachment(attachment)}
                  onEdit={
                    attachment.kind === "image" &&
                    !locked &&
                    canvasAvailable() &&
                    attachmentFilesRef.current.has(attachment)
                      ? () => void editAttachment(attachment)
                      : undefined
                  }
                  onSelect={
                    attachment.kind === "paste"
                      ? () => setEditingPaste({ paneId, scopeId, n: attachment.n })
                      : undefined
                  }
                  disabled={sending}
                  inFront={markerMissing(input, attachment)}
                />
              ))}
            </ul>
          )}
          <ChatInput
            ref={inputRef}
            {...shortcutTarget("focus_composer")}
            value={direct.active ? direct.value : input}
            // The start hold is `readOnly`, not `disabled`: a disabled field drops focus, so the soft keyboard closed
            // under a person who was typing and never came back. While held, no input reaches the draft: the
            // browser's own readOnly stops keys, and these guards stop what some browsers let through (paste,
            // cut, drop, IME composition), so the change handler never writes while held.
            onChange={direct.active ? direct.onChange : startHeld ? undefined : onDraftChange}
            onCut={startHeld ? (e) => e.preventDefault() : undefined}
            onDrop={startHeld ? (e) => e.preventDefault() : undefined}
            onSelect={direct.active ? undefined : rememberCaret}
            onFocus={(e) => {
              setBoxFocused(true);
              if (!direct.active) rememberCaret(e);
            }}
            onBlur={(e) => {
              if (!direct.active) rememberCaret(e);
              const next = e.relatedTarget;
              if (next instanceof Node && suggestionStripRef.current?.contains(next) === true) return;
              setBoxFocused(false);
            }}
            onCompositionStart={direct.active ? direct.onCompositionStart : undefined}
            onCompositionEnd={direct.active ? direct.onCompositionEnd : undefined}
            onKeyDown={
              direct.active
                ? direct.onKeyDown
                : (e) => {
                    // Held: Enter, with or without a modifier, changes nothing and sends nothing.
                    if (startHeld && e.key === "Enter") {
                      e.preventDefault();
                      return;
                    }
                    // Ctrl/Cmd+Enter always sends. A bare Enter sends only from a hardware key with the
                    // device's setting on; the rule is lib/enter-key.ts (ADR 0157), and every other press
                    // is left to the browser, a new line. The menus around the box take no keys, so
                    // none of them has an Enter to lose, and the sign-in field is its own component.
                    const answer = enterKeyAnswer(
                      {
                        key: e.key,
                        code: e.code,
                        shiftKey: e.shiftKey,
                        altKey: e.altKey,
                        ctrlKey: e.ctrlKey,
                        metaKey: e.metaKey,
                        isComposing: e.nativeEvent.isComposing,
                        keyCode: e.keyCode,
                        repeat: e.repeat,
                      },
                      softKeyboard,
                      enterChoice,
                    );
                    // "hint": the Enter still adds its new line; the offer appears above the box.
                    if (answer === "hint") setEnterOffer(true);
                    if (answer === "default" || answer === "hint") return;
                    e.preventDefault();
                    if (answer === "send") onSendClick();
                    // "swallow": a held Enter. The first press sent; a repeat adds no new line.
                  }
            }
            onPaste={onPasteFile}
            placeholder={placeholderWords}
            // A shell line is a command, not prose, so a shell pane (and direct typing, which sends
            // keys to any pane) turns the keyboard's correction off. Android keyboards
            // (Gboard, SwiftKey, Samsung) otherwise capitalize the first letter despite the field's
            // `autoCapitalize="none"` (issue 465). An agent pane keeps the keyboard's defaults.
            // The browser spellchecker is off on every pane: on Android Chrome a tap on a marked
            // word opens the browser's suggestion menu, which takes the focus and hides the keyboard.
            // A sign-in code (a sign-in field, `secretField`) is case sensitive: no correction touches it either.
            autoCorrect={direct.active || isShell || secretField ? "off" : undefined}
            spellCheck={false}
            className={cn(
              // `flex-1 min-w-0`: the field takes whatever width the two buttons beside it leave,
              // and `min-w-0` is what lets it go NARROWER than its content asks. A flex item's
              // automatic minimum width is its min-content width, and `field-sizing-content` turns
              // that into a laid-out one, so without it a long host path (typed or pasted; an upload
              // puts only its short marker here since ADR 0060) would widen the field and push the
              // primary action off the right edge (`wrap-anywhere` in chat-input.tsx
              // stops the same thing at the source; the two are independent and both stay).
              //
              // `py-1.5 min-h-9 pl-2` centre ONE line of the draft against the 36px buttons on the
              // same row, and claim no more: an empty composer is one button row tall. `min-h-9` is
              // that one row, not a second one (the field is `box-border`, so the padding is inside
              // it), and it keeps a smaller draft size from leaving the text a few pixels low.
              //
              // `pl-2`, AND ONLY ON THE LEFT. The field is the box's first child now, sitting
              // directly against the box's own `p-1`, so without an inset of its own the text would
              // start 4px from the border — the box's padding alone, with nothing of the field's to
              // add to it. Attach used to stand there and supplied that room as its own width; now
              // that it has moved beside Send, the field pays for the left margin itself instead.
              //
              // NO `pr-*`, AND NOTHING MAY ADD ONE. It was `pr-11`, the 44px strip the attach button
              // needed while it was tucked into the field's corner. The buttons are siblings of the
              // field now, so nothing inside the field needs a strip kept clear for either of them —
              // the field's right side takes no padding of its own, and the box's `gap-1` to attach
              // is what keeps the text off it.
              box
                ? boxOpen
                  ? // OPEN: the full width and the height of its own text, no minimum (one line to
                    // start), growing to the base cap and then scrolling. `pb-1` takes the 4px the
                    // buttons' hit area reaches up into this field.
                    "col-span-full col-start-1 row-start-2 min-w-0 px-2 pt-1.5 pb-1"
                  : // AT REST: the one slim line between Attach and the primary action.
                    "col-start-2 row-start-1 min-w-0 min-h-9 pl-2 pr-1 py-1.5"
                : "min-w-0 flex-1 min-h-9 pl-2 py-1.5",
              // The Steer hint is longer than the reply words, so it is drawn smaller. The FIELD'S HEIGHT
              // does not change with it: `text-base` gives the field a unitless line-height, so the
              // placeholder's line box can only shrink (12px x 1.33 against 14-16px x 1.5), and the empty
              // field is already held at `min-h-9` above (at most 16px x 1.5 + 12px of padding = 36px).
              //
              // THE HINT SITS IN THE MIDDLE OF THE FIELD'S LINE, NOT AT ITS TOP (#758). `text-xs` sets the
              // placeholder's own line-height too (12px x 1.33 = 16px), and Chromium lays a placeholder out
              // from the top of the field's line, so a 16px line in a 21px one (the 14px draft size)
              // left the words 3.5px above the centre of the box, level with neither the attach button
              // nor Send. The hint takes the field's own line box instead: the field's line-height as a
              // LENGTH (`leading-[1.5em]`, the same 1.5 x the draft size `text-base` gives it, so the field
              // itself does not change), which `placeholder:leading-[inherit]` hands to the placeholder,
              // where a unitless number would be multiplied by the placeholder's 12px again. The draft
              // size is a setting, so no pixel is named here. The ordinary placeholder is at the
              // field's own size and never needed it.
              (staleWords || steerWords) && "leading-[1.5em] placeholder:text-xs placeholder:leading-[inherit]",
              // The hold wears the look a disabled field has (`disabled:` in ui/chat/chat-input.tsx), since it is not disabled.
              startHeld && "cursor-not-allowed opacity-50",
              // Mirrored, the field's right side stands against the box's border, so it takes the
              // inset the left used to take from Attach.
              !box && hand === "left" && "pr-2",
              // Dots only for the handoff from a password prompt. Type mode keeps the line in the
              // field until Enter (issue 534), so there the field would hold the secret in clear.
              // A Type mode the operator armed by hand shows clear text, as every release before
              // did, so a command can be read back while it is typed.
              direct.active && handoffMask && "[-webkit-text-security:disc]",
              // The draft is terminal-bound text, so the field wears the TERMINAL face — the same
              // family the mirror above it renders in, not the app's chrome face. `font-mono` is
              // the mirror's own default; the style below follows the operator's mirror-family
              // choice (Settings → Terminal font), exactly as the mirror itself does.
              //
              // THE SIZE IS ITS OWN SETTING (Settings → Terminal font → Draft text), and it is not
              // the mirror's number: the mirror is output you scan, the draft is a sentence you are
              // writing. It used to be pinned to the primitive's 16px — not as a choice, but because
              // a sub-16px focused input makes iOS Safari zoom the whole page and never zoom back.
              // That fact is now handled where it belongs, as a floor inside `applyDraftFontSize`,
              // so every other browser gets the smaller default the operator asked for.
              "font-mono",
              // The cap (lib/draft-cap.ts, `--draft-cap` in `draftStyle`), in both layouts. It
              // replaces the primitive's `min(10rem,30dvh)`, which left the reader six lines of chat
              // on a phone with the keyboard up (Altan, 2026-11-07).
              "max-h-[var(--draft-cap)]",
            )}
            // Built above, where the two halves and their reasons sit together.
            style={draftStyle}
            disabled={locked}
            readOnly={startHeld}
            aria-disabled={startHeld ? true : undefined}
            rows={1}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              TOOLBAR_TAP_TARGET,
              "size-9 rounded-full text-muted-foreground",
              // Box layout: a filled circle, so the icon stands on something (Altan, 2026-11-05).
              box && "bg-secondary text-foreground",
              box && (boxOpen ? "row-start-3" : "row-start-1"),
              // Attach stands at the box's outer edge: the left, or the right under `hand="left"`.
              box && (mirrored ? (boxOpen ? "col-start-5" : "col-start-3") : "col-start-1"),
              // The press echo, in the tone this app already uses for "your press landed" —
              // `variant="default"`, which is what a tapped quick reply and a busy dialog option
              // both flip to. It was `bg-accent` first, and that was a token chosen by name
              // rather than by looking: in the dark theme `accent` resolves to oklch(0.269),
              // which is the SAME value as `muted` and sits 0.06 of lightness above the card it
              // is drawn on. Measured through a real tap, it faded in over 180ms, held for 40,
              // and faded out — a flash nobody could see on a phone. `primary` is oklch(0.922).
              //
              // `duration-0` on the way IN, and the base duration on the way out. A press has to
              // answer immediately or it is not answering the press; the release is the part that
              // wants easing. Removing both classes in one commit is what lets the exit animate.
              // Lit for the press, and then for as long as the menu it opened is standing: the
              // menu is anchored above rather than over the button precisely so this can be seen,
              // and a trigger that went dark under its own open menu would waste that.
              (pressed || picking) && "scale-95 bg-primary text-primary-foreground duration-0",
            )}
            disabled={uploading || locked || startHeld || direct.active}
            onPointerDown={(e) => e.preventDefault()}
            onClick={onAttachClick}
            aria-label={translate("composer.attach.aria")}
            aria-haspopup="dialog"
            aria-expanded={asksWhich ? picking : undefined}
          >
            {uploading ? (
              <Icon name="busy" className="size-4 animate-spin" />
            ) : (
              box ? <Icon name="attach-open" className="size-4" /> : <Icon name="attach" className="size-4" />
            )}
          </Button>
          {expandShown && (
            // EXPAND (Altan, 2026-11-08): the same draft in a fullscreen editor over the pane view, for a
            // long reply (components/composer-expanded.tsx). Only in the open row, between the space and
            // the small mic, and only where there is a pane view to cover.
            <Button
              ref={expandButtonRef}
              data-slot="composer-expand"
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                TOOLBAR_TAP_TARGET,
                "size-9 rounded-full bg-secondary text-foreground",
                "col-start-3 row-start-3",
              )}
              disabled={locked || startHeld}
              onPointerDown={(e) => e.preventDefault()}
              onClick={openExpanded}
              aria-label={translate("composer.expand")}
            >
              <Icon name="editor-open" className="size-4" />
            </Button>
          )}
          {expandedOpen && expandArea && boxRef.current && (
            <ExpandedEditor
              area={expandArea}
              box={boxRef.current}
              fieldRef={expandedRef}
              value={input}
              onChange={onDraftChange}
              onSelect={rememberCaret}
              placeholder={placeholderWords}
              fieldStyle={{ fontSize: draftStyle.fontSize, fontFamily: draftStyle.fontFamily }}
              hand={hand}
              collapseLabel={translate("composer.collapse")}
              sendLabel={offline ? translate("composer.send.reconnect") : translate("composer.send.sendAria")}
              sendInert={sendInert || !hasDraft}
              onCollapse={closeExpanded}
              onSend={sendExpanded}
              onInertSend={onInertSendTap}
              leading={expandedLeading}
              trailing={expandedTrailing}
              hidden={takeoverOpen}
            />
          )}
          {draftMicShown && (
            // The second microphone (issue 573), beside Attach and so mirrored with it under
            // `hand="left"`. It opens the same takeover, and the transcript lands at the caret
            // through `insertTranscript`; a draft is never sent by voice (`acceptTranscript`).
            <Button
              data-slot="composer-mic-draft"
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                TOOLBAR_TAP_TARGET,
                "size-9 rounded-full text-muted-foreground",
                box && "bg-secondary text-foreground",
                // Box layout: the small mic stands in the open shape's button row, beside Send.
                box && (mirrored ? "col-start-2 row-start-3" : "col-start-4 row-start-3"),
                micInert && "opacity-50",
              )}
              disabled={micBusy}
              aria-disabled={micInert ? true : undefined}
              aria-pressed={recorder.busy}
              aria-label={micAriaLabel}
              title={micAvailable ? undefined : stt?.reason}
              onPointerDown={(e) => e.preventDefault()}
              onClick={(e) => onMicClick(e, "draft")}
            >
              {micIcon}
            </Button>
          )}
          {/* The picker, anchored to the BOX so it opens above the whole shape rather than over
              the button that opened it (ui/anchored-menu.tsx carries the measurement, and the
              box's own `relative` is the anchor). It is not anchored to the attach button itself
              even now that attach stands near the box's own right edge: the panel is `right-0
              min-w-44` against its anchor, and the gap between attach and that edge is NOT fixed —
              the primary action beside it is a size-9 icon square most of the time but widens into
              a text button ("Answer the dialog" / "Really send?") when its slot holds a word, which
              would slide the menu sideways if it followed the button instead of the box. Anchoring
              to the box keeps the picker's own right edge pinned to the box's right edge no matter
              which shape the primary action is wearing.
              Two rows, no confirm, each one opens a native picker, which is its own decision
              point. The menu closes BEFORE the click so it is not left standing behind the
              system UI, and the click still counts as the user gesture the browser requires
              because both happen in this one handler. */}
          <AnchoredMenu
            // Under the fullscreen editor the picker opens from the editor's own row instead.
            open={picking && !expandedOpen}
            onClose={() => setPicking(false)}
            label={translate("composer.attach.title")}
            // Attach stands near the box's LEFT edge under `hand="left"`; the panel follows it. In the
            // box layout Attach is the LEFT button and the mirrored hand puts it at the right.
            className={mirrored !== box ? "right-auto left-0" : undefined}
          >
            {attachRows}
          </AnchoredMenu>
          {/* The Send button's long-press menu, anchored the same way as the attach picker (see above).
              One row, a named choice: the text goes to this pane as a walky talky message from the
              operator through the bridge's own route, which logs it, types it when the screen allows
              and answers a receipt. The menu closes before the send, so the outcome strip is what shows. */}
          <AnchoredMenu
            open={sendMenu}
            onClose={() => setSendMenu(false)}
            label={translate("walky.composer.menu")}
            className={hand === "left" ? "right-auto left-0" : undefined}
          >
            {steerRow && (
              <ActionRow
                icon={<Icon name="steer" aria-hidden="true" className="size-4 shrink-0" />}
                label={translate("composer.steer.row")}
                onClick={() => {
                  setSendMenu(false);
                  onSendClick("steer");
                }}
              />
            )}
            <ActionRow
              icon={<WalkyIcon aria-hidden="true" className="size-4 shrink-0" />}
              label={translate("walky.composer.sendAsMessage")}
              onClick={() => {
                setSendMenu(false);
                void walky.sendMessage(composeLine(input, attachments));
              }}
            />
          </AnchoredMenu>
          {askOwnsKeys && hasDraft ? (
            // A modal ask owns the agent's keyboard, so the refusal is shown HERE, in the Send slot,
            // and never in the header: on a phone that line is scrolled off or under
            // the keyboard when Send is tapped (field case 2026-10-15, ADR 0009). The word replaces
            // Send only once there is a draft to refuse; an empty box keeps its microphone. The tap is a way TO the card (scroll, focus its first
            // button), never a send. Same shape as the two confirm words below but a muted variant,
            // because this is a state to read, not a deliberate override to arm.
            <Button
              variant="secondary"
              className={cn(
                TOOLBAR_TAP_TARGET,
                "h-9 shrink-0 rounded-md px-3 text-sm font-semibold",
                box && (mirrored ? "col-start-1" : boxOpen ? "col-start-5" : "col-start-3"),
                box && (boxOpen ? "row-start-3" : "row-start-1"),
              )}
              onClick={answerDialog}
              aria-label={translate("composer.send.dialogFirst")}
            >
              {translate("composer.send.dialogFirst")}
            </Button>
          ) : !direct.active && confirmingSend ? (
            // ARMING MOVES NOTHING (Altan, 2026-11-13: "I don't like layout shifts close to buttons that are being used").
            // The slot keeps exactly the footprint of the round Send button it stands in for: the wrapper is `size-9`
            // and takes the Send button's grid cell, so the field's width, its wrapping and its height are the same
            // before the tap, while the word shows, and after. The word button is drawn over the field, anchored to
            // the slot's outer edge (the end edge, the start edge under `hand="left"`), at the Send button's height,
            // above the field. It covers the last characters of the draft for the 3 seconds it stays armed, so it
            // has a solid fill and a shadow. Anchored at the edge and wider than the circle, it always contains the
            // point where Send was: the second tap lands without the thumb moving.
            //
            // THE COVER. A button-high word over a field of two lines always cuts one line in half. So, while the word is
            // armed, one more element is drawn inside the box (this element's positioned parent is the box's own
            // `relative` frame, in both layouts): the full inner height, on the Send side, solid in the box's fill under
            // the word and fading to nothing over the last 24px toward the text, so whole line ends go clean. It is
            // absolute and `aria-hidden`: nothing in flow moves. It takes pointer events and has no handler, so it absorbs
            // a tap: what it hides (Attach, the small mic, Expand) cannot be hit for the 3 seconds. The word is above it. It is above the
            // field and the small buttons it covers (z-5) and below the word (z-10), and it takes the box's corners.
            <>
              <div
                aria-hidden="true"
                data-slot="composer-confirm-cover"
                className={cn(
                  "absolute inset-y-0 z-[5] w-40",
                  mirrored ? "left-0 rounded-l-xl" : "right-0 rounded-r-xl",
                  // The box's own fill: `bg-card` in the box layout, `bg-background` in the field one.
                  box
                    ? mirrored
                      ? "bg-[linear-gradient(to_right,var(--color-card)_calc(100%-24px),transparent)]"
                      : "bg-[linear-gradient(to_left,var(--color-card)_calc(100%-24px),transparent)]"
                    : mirrored
                      ? "bg-[linear-gradient(to_right,var(--color-background)_calc(100%-24px),transparent)]"
                      : "bg-[linear-gradient(to_left,var(--color-background)_calc(100%-24px),transparent)]",
                )}
              />
              <div
                data-slot="composer-send-slot"
                className={cn(
                  "relative size-9 shrink-0",
                  box && (mirrored ? "col-start-1" : boxOpen ? "col-start-5" : "col-start-3"),
                  box && (boxOpen ? "row-start-3" : "row-start-1"),
                )}
              >
                <Button
                  variant="destructive"
                  className={cn(
                    // `absolute`, not TOOLBAR_TAP_TARGET's `relative`: the same 4px reach around the button, kept as the pseudo-element.
                    "absolute top-0 z-10 h-9 shrink-0 rounded-md px-3 text-sm font-semibold shadow-md before:absolute before:-inset-1 before:content-['']",
                    // While "Send it again?" cannot confirm yet (its first 700 ms) it is drawn dimmed: no layout, no text, no movement.
                    confirmingAgain && sendAgainWaiting && "opacity-60 motion-reduce:transition-none",
                    mirrored ? "left-0" : "right-0",
                  )}
                  onClick={() => onSendClick(armedWhen.current)}
                  disabled={starting || locked || offline || !hasDraft || sending}
                  title={offline ? translate("composer.send.reconnect") : undefined}
                  aria-label={offline ? translate("composer.send.reconnect") : confirmWord}
                >
                  {confirmWord}
                </Button>
              </div>
            </>
          ) : micIsPrimary ? (
            // THE MICROPHONE IS THE PRIMARY ACTION WHILE THE BOX IS EMPTY, and becomes Send the
            // moment there is anything to send. It used to be a second, permanent control tucked
            // inside the field beside the attach button — deliberately, to avoid a split primary
            // action. The v1 beta said that reads the workflow wrong: you either dictate a message
            // or you type one. So the field paid 36px of its width, on every render, for a control
            // that is mostly wanted on an empty box. An empty box has no Send either (`send` refuses
            // a blank value), so this branch takes over a button that could do nothing anyway. It
            // replaces no capability. A box that already holds a draft gets the small mic beside
            // Attach instead (issue 573), because a second clip is how a person adds to it.
            <Button
              data-slot="composer-primary"
              size="icon"
              variant={recorder.busy ? "destructive" : "default"}
              className={cn(
                TOOLBAR_TAP_TARGET,
                "size-9 shrink-0 rounded-full",
                box && (mirrored ? "col-start-1" : boxOpen ? "col-start-5" : "col-start-3"),
                box && (boxOpen ? "row-start-3" : "row-start-1"),
                micInert && "opacity-50",
              )}
              disabled={micBusy}
              aria-disabled={micInert ? true : undefined}
              aria-pressed={recorder.busy}
              // The bridge's own words when it cannot serve — the operator's next move is on the
              // host, so the button says what is wrong rather than just refusing.
              aria-label={micAriaLabel}
              title={micAvailable ? undefined : stt?.reason}
              onPointerDown={(e) => e.preventDefault()}
              onClick={(e) => onMicClick(e, "primary")}
            >
              {micIcon}
            </Button>
          ) : (
            <Button
              data-slot="composer-primary"
              size="icon"
              {...sendHold}
              // Mouse down, not pointer down: cancelling `pointerdown` makes iPhone WebKit drop the click that
              // follows (see the belt's clear control in actions-row.tsx), and the press must not move focus
              // off the field or the first tap only lowers the keyboard.
              onMouseDown={(e) => e.preventDefault()}
              className={cn(
                TOOLBAR_TAP_TARGET,
                "size-9 shrink-0 select-none rounded-full [-webkit-touch-callout:none]",
                sendInert && "opacity-50",
                box && (mirrored ? "col-start-1" : boxOpen ? "col-start-5" : "col-start-3"),
                box && (boxOpen ? "row-start-3" : "row-start-1"),
              )}
              // INERT, NOT `disabled`. A disabled button has `pointer-events: none` (ui/button.tsx), so a tap on
              // a busy Send fell through to the box and blurred the field. `aria-disabled` keeps the button under
              // the finger, and the click is dropped here. `canMessage` (above) already holds the hold handlers
              // off in every inert state, so a long press cannot open the menu either.
              aria-disabled={sendInert ? true : undefined}
              onClick={
                sendInert
                  ? onInertSendTap
                  : direct.active
                    ? () => direct.deactivate()
                    : () => onSendClick()
              }
              title={offline && !direct.active ? translate("composer.send.reconnect") : undefined}
              aria-label={
                direct.active
                  ? translate("composer.send.stopTypingAria")
                  : offline
                    ? translate("composer.send.reconnect")
                    : translate("composer.send.sendAria")
              }
              aria-pressed={direct.active}
            >
              {direct.active ? (
                <Icon name="direct-typing" className="size-4" />
              ) : sending ? (
                <Icon name="busy" className="size-4 animate-spin" />
              ) : justSent ? (
                <Icon name="sent-ok" className="size-4" />
              ) : box ? (
                <Icon name="send-ready" className="size-4" />
              ) : (
                <Icon name="send" className="size-4" />
              )}
            </Button>
          )}
        </div>
        )}
      </div>

      {/* THE VOICE TAKEOVER (design 3.3): over the whole chrome block, in its own box, from the mic's
          tap until the transcript lands or the clip is thrown away. A sibling of the composer above,
          positioned against the `relative` chrome block that holds both (agent-chat.tsx).
          See components/voice-takeover.tsx. */}
      {recorder.phase !== "idle" && (
        <VoiceTakeover
          phase={recorder.phase}
          elapsed={recorder.elapsedLabel}
          source={recorder.meter}
          hand={hand}
          layout={layout}
          padClassName={blockPad}
          keyboardOpened={openedByKeyboard.current}
          sends={!starting && handsFree && !hasDraft && noEcho === null}
          engine={recorder.engine}
          failure={recorder.failure}
          onSendToHost={recorder.canSendToHost ? recorder.sendToHost : null}
          onStop={recorder.stopAndSend}
          onDiscard={recorder.discard}
        />
      )}

      {/* The running subagents, over the page: the agents mark opens it, and nothing in flow moves. */}
      <AgentsSheet
        open={agentsOpen && subagentList.length > 0}
        onClose={closeAgents}
        title={agentsLabel}
        subagents={subagentList}
        onOpen={openSubagent}
      />

      {/* The background jobs, over the page: the jobs mark opens it, and nothing in flow moves. */}
      <JobsSheet open={jobsOpen && jobList.length > 0} onClose={() => setJobsOpen(false)} title={jobsLabel} jobs={jobList} />

      {/* The pinned messages, over the page: the pins mark opens it, and nothing in flow moves. */}
      {pins !== undefined && (
        <PinsSheet
          open={pinsOpen && pinCount > 0}
          onClose={() => setPinsOpen(false)}
          scope={scope}
          paneId={paneId}
          rows={pins.rows}
          onUnpin={pins.onUnpin}
          onOpened={pins.onOpened}
          onShow={pins.onShow}
        />
      )}

      {isShell && <SentSheet open={sentOpen} onClose={() => setSentOpen(false)} cwd={cwd} scope={scope} onPick={pickSent} />}

      {/* Slash-command palette */}
      <CommandPalette
        open={drawer === "cmd"}
        onClose={closeDrawer}
        agent={agent}
        paneId={paneId}
        scope={scope}
        mine={operatorCommands}
        found={claudeCommands}
        onInsert={insertCommand}
        onSubmit={(t) => send(t, false)}
      />
      {activePaste !== undefined && (
        <BottomSheet
          open
          onClose={() => setEditingPaste(null)}
          title={translate("composer.paste.sheetTitle", { n: activePaste.n })}
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {translatePlural("composer.paste.chipStats", pasteLineCount(activePaste.path), {
                  chars: activePaste.path.length,
                })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => expandPasteAttachment(activePaste.n)}
              >
                {translate("composer.paste.expandToInput")}
              </Button>
            </div>
            <textarea
              aria-label={translate("composer.paste.editAria", { n: activePaste.n })}
              value={activePaste.path}
              onChange={(e) => updatePasteAttachment(activePaste.n, e.target.value)}
              rows={10}
              className="max-h-[45dvh] w-full resize-y rounded-md border border-input bg-background p-2.5 font-mono text-base leading-relaxed text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            />
          </div>
        </BottomSheet>
      )}
      {editSession !== null && (
        <ImageEditor
          key={editSession.id}
          file={editSession.file}
          startInEdit={editSession.startInEdit}
          onConfirm={confirmEdit}
          onCancel={() => finishEdit("cancel")}
          onFail={(reason) => {
            setStatus(
              translate(reason === "unavailable" ? "composer.imageEdit.unavailable" : "composer.imageEdit.failed"),
              "error",
            );
            finishEdit("cancel");
          }}
          onReject={() => setStatus(translate("composer.imageEdit.failed"), "error")}
        />
      )}
    </>
  );
});
