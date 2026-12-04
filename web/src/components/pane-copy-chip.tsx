import { Icon } from "@/components/icons/icon";
import { FOCUS_RING } from "@/components/ui/button";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import { useLocale } from "@/hooks/use-locale";
import { readPaneClipboard } from "@/lib/api";
import { copyTextLater } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import type { Scope } from "@/lib/scope";
import type { ShownCopy } from "@/lib/pane-signals";
import { setStatus } from "@/lib/status";
import { cn } from "@/lib/utils";

// THE TEXT A PROGRAM COPIED (ADR 0206): the copy icon, the words "Copied text" and a button "Copy". A tap fetches the
// text and writes it to this device's clipboard (`copyTextLater`: the write starts inside the tap, so WebKit keeps
// its permission). The text is in that one call and nowhere else: it is never drawn, never put in a store, a log,
// `localStorage` or a saved copy, and never in a message. A failure says only that the copy failed.

/** How long the button reads "Copied". */
export const COPIED_MS = 2000;

/** What the chip shows. `copied` is the 2 seconds after a good copy; `too-large` has no button. */
export type CopiedTextState = "idle" | "copied" | "too-large";

/**
 * The chip as a picture of its state, with the tap handed in: the part the design reference draws, and the part the
 * controller below stands on. It knows nothing of the bridge.
 */
export function CopiedTextView({ state, onCopy }: { state: CopiedTextState; onCopy: () => void }) {
  useLocale();
  const chip = "inline-flex h-7 shrink-0 select-none items-center gap-1.5 whitespace-nowrap rounded-md border border-border text-xs";
  if (state === "too-large") {
    return (
      <div data-slot="copy-chip" data-too-large="" className={cn(chip, "px-2.5 text-muted-foreground")}>
        <Icon name="copy" aria-hidden className="size-3.5 shrink-0" />
        {t("pane.signals.copy.tooLarge")}
      </div>
    );
  }
  return (
    <div data-slot="copy-chip" className={cn(chip, "pl-2.5 pr-0.5")}>
      <Icon name="copy" aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span>{t("pane.signals.copy.label")}</span>
      <button
        type="button"
        data-slot="copy-chip-button"
        onClick={onCopy}
        className={cn(
          // 24px drawn with the house's transparent border; the hit box is 40px high (9px past the button's padding box above and below) and 4px wider each side.
          "relative inline-flex h-6 min-w-11 items-center justify-center rounded-sm border border-transparent bg-muted px-2 font-medium transition-colors hover:bg-muted/70 active:scale-95",
          "before:absolute before:-inset-x-1 before:-inset-y-[9px] before:content-['']",
          FOCUS_RING,
        )}
      >
        {state === "copied" ? t("pane.signals.copy.done") : t("pane.signals.copy.button")}
      </button>
    </div>
  );
}

export function CopiedTextChip({
  paneId,
  copy,
  scope,
  onGone,
}: {
  paneId: string;
  copy: ShownCopy;
  scope: Scope | undefined;
  /** The bridge no longer keeps the text: the chip leaves. */
  onGone: () => void;
}) {
  const [state, show] = useCopyFeedback(COPIED_MS);
  const take = () => {
    let gone = false;
    copyTextLater(async () => {
      const answer = await readPaneClipboard(paneId, copy.id, scope);
      if (answer.kind === "text") return answer.text;
      gone = true;
      throw new Error("the copy is gone");
    }).then(
      () => show("done"),
      () => {
        if (!gone) {
          setStatus(t("copyable.failed"), "error");
          return;
        }
        setStatus(t("pane.signals.copy.gone"));
        onGone();
      },
    );
  };
  return <CopiedTextView state={copy.tooLarge ? "too-large" : state === "done" ? "copied" : "idle"} onCopy={take} />;
}
