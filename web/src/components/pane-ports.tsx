import { useRef, useState } from "react";

import { Icon } from "@/components/icons/icon";
import { FOCUS_RING } from "@/components/ui/button";
import { BottomSheet } from "@/components/ui/sheet";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import type { ShownPort } from "@/lib/pane-signals";
import { cn } from "@/lib/utils";

// THE PORTS A PROGRAM LISTENS ON (ADR 0206), as chips with the text `:3000` in the mono face, in port order.
// Two faces of one idea:
//  - `PortChip`, in the pane view's signals strip (`pane-signals-strip.tsx`): a LINK when the bridge sent a
//    `url` the phone can reach, else a button that says why there is nothing to open. The `href` is the wire's
//    `url`, character for character; the app builds no address.
//  - `PortMarks`, on a pane's dashboard row: the same text as a picture, at most two and then "+N". A row is a
//    button and cannot hold a link, and a tap on the row opens the pane, where the chips are controls.

/**
 * The chip's box in the strip: 28px drawn, in the strip's 43px of room (44 with its rule). Its hit box reaches 7px
 * past the chip's padding box above and below (28px drawn with its 1px border), so it is 40px high, and it is never narrower than the chip, which is wider than 40px.
 * The strip scrolls sideways, so it clips whatever lies past its own height; 40 fits inside the 43. Re-measure with
 * the strip (`pane-signals-strip.tsx`).
 */
export const STRIP_CHIP_REACH = "relative before:absolute before:inset-x-0 before:-inset-y-[7px] before:content-['']";

const STRIP_CHIP =
  "inline-flex h-7 shrink-0 select-none items-center gap-1 whitespace-nowrap rounded-md border px-2.5 font-mono text-xs transition-colors active:scale-95";

/**
 * The address a port chip may open: the bridge's `url` character for character when it parses and its protocol is
 * `http:`, else undefined (the chip is drawn as a local port). The phone opens a link in a new tab, so nothing but a
 * plain web address may be one.
 */
export function linkOfPort(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url).protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export function PortChip({ port }: { port: ShownPort }) {
  useLocale();
  const href = linkOfPort(port.url);
  if (href !== undefined) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-slot="port-chip"
        data-port={port.port}
        className={cn(STRIP_CHIP, STRIP_CHIP_REACH, FOCUS_RING, "border-border bg-muted text-foreground hover:bg-muted/70")}
      >
        :{port.port}
        <Icon name="open-external" aria-hidden className="size-3 text-muted-foreground" />
      </a>
    );
  }
  return <LocalPortChip port={port.port} />;
}

/** A port only the machine can reach: a muted button, and a tap says so in the sheet the app already uses. */
function LocalPortChip({ port }: { port: number }) {
  const [open, setOpen] = useState(false);
  const self = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={self}
        type="button"
        data-slot="port-chip"
        data-port={port}
        data-local=""
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={cn(STRIP_CHIP, STRIP_CHIP_REACH, FOCUS_RING, "border-dashed border-border bg-transparent text-muted-foreground hover:bg-muted/50")}
      >
        :{port}
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title={t("pane.signals.port.localTitle")} anchor={self}>
        <p className="px-4 pb-4 text-sm">{t("pane.signals.port.local")}</p>
      </BottomSheet>
    </>
  );
}

/** How many port marks a row draws before it says "+N". */
export const ROW_PORT_LIMIT = 2;

/**
 * A row's ports, as a picture: at most {@link ROW_PORT_LIMIT} marks and then "+N" for the rest. They carry no
 * control, on a linked port and a local one alike, and sit at the end of the row's second line, in its 16px box.
 */
export function PortMarks({ ports, className }: { ports: readonly ShownPort[]; className?: string }) {
  useLocale();
  if (ports.length === 0) return null;
  const shown = ports.slice(0, ROW_PORT_LIMIT);
  const more = ports.length - shown.length;
  return (
    <span data-slot="port-marks" className={cn("flex shrink-0 items-center gap-1", className)}>
      {shown.map((port) => (
        <span
          key={port.port}
          data-slot="port-mark"
          className="h-4 rounded-sm border border-border px-1 font-mono text-[11px] leading-3.5 text-muted-foreground"
        >
          :{port.port}
        </span>
      ))}
      {more > 0 && (
        <span data-slot="port-more" className="text-[11px] leading-4 tabular-nums text-muted-foreground">
          {t("pane.signals.ports.more", { count: more })}
        </span>
      )}
    </span>
  );
}
