import { Icon } from "@/components/icons/icon";

import type { SendRefusal } from "@/components/send-notice";
import { Button } from "@/components/ui/button";
import { NOTICE_ACTION } from "@/components/ui/notice";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";

interface TerminalDraftPreviewProps {
  /** The live host/terminal draft text — the caller feeds it the RAW per-poll line, so host typing
   * streams in here. Display-only: this component never writes back into the composer. */
  text: string;
  /** Deliberate takeover — copy the current draft into the phone-owned composer and hide the preview.
   * `null` withdraws the affordance: the line holds the harness's OWN opaque token rather than the
   * user's words (Claude collapses a long paste into `[Pasted text #N +M lines]`), and copying that
   * into the composer would make the literal string the message. The preview still shows it. */
  onTakeOver: (() => void) | null;
  /** The x: hide the notice until this draft is gone (ADR 0061). The composer owns the lifetime. */
  onDismiss: () => void;
}

/**
 * The 44px floor for the x, bought back as hit area (DESIGN.md §6): the face is `size-6`, 24px, and
 * `-inset-2.5` reaches 10px out on every side, so 24 + 20 = 44 in both axes.
 */
export const DISMISS_TAP_TARGET = "relative before:absolute before:-inset-2.5 before:content-['']";

/**
 * The card the floating notices stand on: it covers terminal text and moves nothing. Solid, with no
 * `backdrop-blur`: the chat under it animates while an agent works, and a blur over an animation
 * redraws every frame (issue 748).
 */
export const FLOATING_CARD =
  "pointer-events-auto flex items-start gap-1.5 rounded-lg border border-foreground/20 bg-card py-1.5 pr-1.5 pl-2.5 text-xs text-muted-foreground shadow-md";

// A read-only notice for a draft stranded on the terminal's "❯" line (a message queued then recalled
// on the HOST, which stripChrome hides from the mirror). The composer input is exclusively
// phone-owned — a host draft is NEVER written into it implicitly. Instead we surface it here and let
// the user deliberately Take over (copy it into the composer) so the two live input surfaces never
// fight. Its TEXT tracks the live line, so watching the host type streams straight into this block;
// that can't glitch the phone's field because nothing here feeds back into it.
//
// IT FLOATS (ADR 0061). It used to be an in-flow strip under the belt, so every host keystroke that
// stranded or cleared a draft grew and shrank the footer and moved the belt, the field and the
// mirror's tail. Now the composer draws it over the bottom edge of the mirror, out of the layout: a
// translucent card that covers terminal text and moves nothing. The x hides it until this draft is
// gone; Take over is withdrawn (absent, not greyed) when the line is only the harness's own paste
// placeholder — see `onTakeOver`.
export function TerminalDraftPreview({ text, onTakeOver, onDismiss }: TerminalDraftPreviewProps) {
  useLocale();
  return (
    <div className={FLOATING_CARD}>
      <Icon name="terminal-draft" className="mt-0.5 size-3 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{t("composer.draftPreview.title")}</div>
        <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-muted-foreground/90">
          {text}
        </div>
      </div>
      {onTakeOver !== null && (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 self-center px-2 text-xs font-medium"
          onClick={onTakeOver}
        >
          {t("composer.draftPreview.takeOver")}
        </Button>
      )}
      <DismissButton onDismiss={onDismiss} label={t("composer.draftPreview.dismissAria")} />
    </div>
  );
}

export function TerminalOnlyDraft({ onOpen }: { onOpen?: (() => void) | undefined }) {
  useLocale();
  return (
    <div className={FLOATING_CARD}>
      <Icon name="terminal-draft" className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 flex-1 self-center">{t("composer.draftPreview.title")}</span>
      {onOpen !== undefined && (
        <Button type="button" variant="ghost" size="sm" className={NOTICE_ACTION} onClick={onOpen}>
          {t("chat.mode.terminal")}
        </Button>
      )}
    </div>
  );
}

/**
 * The offline draft note, in the same floating slot and the same card as the terminal-draft notice
 * (ADR 0061): while Send is off for want of a live read, what happens to the words already typed.
 * It used to be an in-flow line under the field, so it moved the composer when it came and could
 * not be put away. Now it covers the mirror's last rows, moves nothing, and the x spends it for
 * this pane view. The composer owns when it shows (only after a keystroke made while offline, so an
 * idle screen stays clear), and gives the slot to the terminal-draft notice when both are due.
 */
export function OfflineDraftNote({ onDismiss }: { onDismiss: () => void }) {
  useLocale();
  return (
    <div className={FLOATING_CARD}>
      <Icon name="phone-draft" className="mt-0.5 size-3 shrink-0" />
      <div className="min-w-0 flex-1 self-center leading-snug">{t("composer.offline.draftNote")}</div>
      <DismissButton onDismiss={onDismiss} label={t("composer.offline.draftNote.dismissAria")} />
    </div>
  );
}

/**
 * What a Clear answered (ADR 0116, the Clear paragraph), in the same floating slot and card as the
 * terminal-draft notice (ADR 0061), so the notice moves neither the composer nor the belt when it comes
 * or goes. After `cleared` with the cleared text kept, Restore types that text back into the box
 * (`onRestore`); the composer decides how long it is offered and withdraws it (null) otherwise. The x
 * hides the notice.
 */
export function ClearNotice({ refusal, onRestore, restoring, onDismiss }: { refusal: SendRefusal; onRestore: (() => void) | null; restoring: boolean; onDismiss: () => void }) {
  useLocale();
  const icon = refusal.tone === "caution" ? "warning" : "ok";
  return (
    <div data-slot="clear-notice" className={FLOATING_CARD}>
      <Icon name={icon} className="mt-0.5 size-3 shrink-0" />
      <div data-slot="clear-notice-sentence" className="min-w-0 flex-1 self-center leading-snug">
        {refusal.sentence}
      </div>
      {onRestore !== null && (
        <Button
          variant="ghost"
          size="sm"
          data-slot="clear-restore"
          className={`${NOTICE_ACTION} shrink-0 self-center font-medium`}
          aria-label={t("keys.clear.restoreAria")}
          disabled={restoring}
          onClick={onRestore}
        >
          {t("keys.clear.restore")}
        </Button>
      )}
      <DismissButton onDismiss={onDismiss} label={t("keys.clear.dismissAria")} />
    </div>
  );
}

export function DismissButton({ onDismiss, label }: { onDismiss: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onDismiss}
      aria-label={label}
      className={`${DISMISS_TAP_TARGET} grid size-6 shrink-0 self-center place-items-center rounded-full text-muted-foreground transition-colors active:bg-muted/60`}
    >
      <Icon name="dismiss" className="size-3.5" />
    </button>
  );
}
