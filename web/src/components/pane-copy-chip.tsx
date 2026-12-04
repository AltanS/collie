import { useState } from "react";

import { Icon } from "@/components/icons/icon";
import { Button, FOCUS_RING } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { BottomSheet } from "@/components/ui/sheet";
import { useCopyFeedback } from "@/hooks/use-copy-feedback";
import { useLocale } from "@/hooks/use-locale";
import { readPaneClipboard } from "@/lib/api";
import { copyText, copyTextLater } from "@/lib/clipboard";
import { formatBytes } from "@/lib/files-view";
import { t, tn } from "@/lib/i18n";
import type { Scope } from "@/lib/scope";
import type { ShownCopy } from "@/lib/pane-signals";
import { setStatus } from "@/lib/status";
import { cn } from "@/lib/utils";

// THE TEXT A PROGRAM COPIED (ADR 0206): the copy icon, the words "Copied text" with the copy's size, and a button
// "Copy". The tap is informed:
//  - One line of text, nothing hidden: the tap fetches the text and writes it to this device's clipboard at once
//    (`copyTextLater`: the write starts inside the tap, so WebKit keeps its permission).
//  - More than one line, or a text where the bridge hid a secret: the tap fetches, and the clipboard gets NOTHING.
//    A sheet shows the text, and its button "Copy all" writes it. Text with line breaks, pasted into a shell, runs
//    line by line, so the person sees it first. The fetch's function keeps the answer aside and REJECTS, so the
//    write the tap started ends with nothing written, and the sheet opens with the answer in hand.
// The text lives in the sheet's own state and is dropped when the sheet closes: it is never put in a store, a log,
// `localStorage` or a saved copy, and never in a message. A failure says only that the copy failed.

/** How long the button reads "Copied". */
export const COPIED_MS = 2000;

/** What the chip shows. `copied` is the 2 seconds after a good copy; `too-large` has no button. */
export type CopiedTextState = "idle" | "copied" | "too-large";

/**
 * The chip as a picture of its state, with the tap handed in: the part the design reference draws, and the part the
 * controller below stands on. It knows nothing of the bridge.
 */
export function CopiedTextView({ state, onCopy, bytes }: { state: CopiedTextState; onCopy: () => void; bytes?: number }) {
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
      <span>{bytes === undefined ? t("pane.signals.copy.label") : t("pane.signals.copy.sized", { size: formatBytes(bytes) })}</span>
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

/** The text of a copy that needs the sheet first, held by the sheet's owner for as long as the sheet is open. */
export interface HeldCopy {
  text: string;
  lines: number;
  masked: boolean;
}

/** The error the fetch's function rejects with to end the tap's clipboard write with nothing written. Its message names no text. */
class NeedsSheet extends Error {
  constructor() {
    super("the copy is shown first");
  }
}

/** The sheet's block of text: 8 lines of 1.25rem high at most (and its padding and border), scrolls inside itself, a long line scrolls sideways. Not `select-none`: a part may be selected. */
const TEXT_BLOCK =
  "max-h-[calc(8*1.25rem+1rem+2px)] overflow-auto whitespace-pre rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs leading-5 text-foreground";

/**
 * The sheet that shows a copy before it goes to the clipboard: the title, the line count and size, the notice when
 * values were hidden, the text, and "Copy all". Closing it any other way copies nothing. It draws the text it is
 * given and keeps none: the owner holds the text and drops it on close.
 */
export function CopiedTextSheet({
  held,
  onCopyAll,
  onClose,
}: {
  held: HeldCopy;
  onCopyAll: () => void;
  onClose: () => void;
}) {
  useLocale();
  const size = formatBytes(new TextEncoder().encode(held.text).length);
  return (
    <BottomSheet open onClose={onClose} title={t("pane.signals.copy.label")}>
      <div data-slot="copy-sheet" className="flex min-w-0 flex-col gap-3">
        <p className="text-sm text-muted-foreground">{tn("pane.signals.copy.sheet.count", held.lines, { size })}</p>
        {held.masked && (
          <Notice tone="neutral" variant="box">
            {t("pane.signals.copy.sheet.masked")}
          </Notice>
        )}
        <pre
          data-slot="copy-sheet-text"
          aria-label={t("pane.signals.copy.label")}
          className={TEXT_BLOCK}
        >
          {held.text}
        </pre>
        <Button type="button" size="lg" data-slot="copy-sheet-copy-all" className="w-full" onClick={onCopyAll}>
          {t("pane.signals.copy.sheet.copyAll")}
        </Button>
      </div>
    </BottomSheet>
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
  // The copy in the open sheet. This is the ONLY place the text is kept, and `close` empties it.
  const [held, setHeld] = useState<HeldCopy | null>(null);
  const take = () => {
    let gone = false;
    const aside: HeldCopy[] = [];
    copyTextLater(async () => {
      const answer = await readPaneClipboard(paneId, copy.id, scope);
      if (answer.kind !== "text") {
        gone = true;
        throw new Error("the copy is gone");
      }
      if (!(answer.lines > 1) && !answer.masked) return answer.text;
      aside.push({ text: answer.text, lines: answer.lines, masked: answer.masked });
      throw new NeedsSheet();
    }).then(
      () => show("done"),
      () => {
        // The write ended with nothing written: open the sheet with the answer kept aside. Read `aside`, not the
        // error: a browser may hand the write's refusal back in place of the function's own error.
        const shown = aside.pop();
        if (shown !== undefined) {
          setHeld(shown);
          return;
        }
        if (!gone) {
          setStatus(t("copyable.failed"), "error");
          return;
        }
        setStatus(t("pane.signals.copy.gone"));
        onGone();
      },
    );
  };
  const close = () => setHeld(null);
  // Inside the tap, with the text in hand: `copyText` starts its write before its first await. A refusal leaves the
  // sheet open, so the text can still be selected.
  const copyAll = async () => {
    if (held === null) return;
    try {
      await copyText(held.text);
    } catch {
      setStatus(t("copyable.failed"), "error");
      return;
    }
    close();
    show("done");
  };
  return (
    <>
      <CopiedTextView
        state={copy.tooLarge ? "too-large" : state === "done" ? "copied" : "idle"}
        onCopy={take}
        {...(copy.bytes === undefined ? {} : { bytes: copy.bytes })}
      />
      {held !== null && <CopiedTextSheet held={held} onCopyAll={() => void copyAll()} onClose={close} />}
    </>
  );
}
