import type { ReactNode } from "react";

import { Button, PILL_HOVER } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { DisplayPrefs } from "@/hooks/use-display-prefs";
import { CHAT_FONT_MAX, CHAT_FONT_MIN, FONT_MAX, FONT_MIN } from "@/hooks/use-display-prefs";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import type { PaneView } from "@/lib/pane-view";
import { cn } from "@/lib/utils";
import { Icon } from "@/components/icons/icon";

// The pane body's display prefs, as LABELLED rows in the ⚙ sheet on the belt.
//
// These used to be a permanent icon-only "View" row above the Controls row — five 28px glyphs that
// cost a whole row of a phone viewport for settings you touch once and then never again. Worse, the
// raw-terminal toggle was a bare `>_` icon whose only explanation was a `title` attribute no phone
// ever shows; nobody could tell what it did. Behind the ⚙ each pref gets a real name and, where it
// isn't self-evident, a sentence.
//
// ── AND IT IS A SHEET, WHICH IT DID NOT USED TO BE ──────────────────────────
// It rode the in-flow ComposerDock beside Keys and Quick, on the argument that a control changing
// how the pane LOOKS must leave the pane visible while you flip it. That argument lost to the one
// below it: an in-flow dock takes its height out of the body above, so opening it MOVED the thing
// you were reading, and the two lists here are different lengths, so switching bodies moved it
// again. It is the switcher's own BottomSheet now (operator, 2026-09-30), which covers rather than
// pushes. Nothing above it moves by a pixel.
//
// ── IT ANSWERS FOR THE BODY YOU ARE LOOKING AT (M41) ────────────────────────
// A pane has two bodies now, and five of the six rows below are about the terminal mirror alone: a
// wrap, a raw-terminal escape hatch, an inversion override. Drawn over a Chat stream they were six
// controls of which one did anything, with no way to tell which. So the dock takes the pane's view
// and draws the rows that ANSWER for it, with the switch between the two at the top — the same
// value the pane's ⋮ menu writes, in the place a reader already opens to change how a pane looks.
//
// Text size comes FIRST in both, and it is the one row that exists in both. It was last, under five
// switches, so on a short viewport the one control an operator reaches for by eyesight was the one
// they had to scroll a dock to find.

/**
 * The Chat side of this dock. The pane view always passes it since Chat became the default
 * (1.17.0, ADR 0082); absent means the caller has no body to switch, and the dock then says nothing
 * about Chat: no switch, no rows.
 */
export interface PaneViewControl {
  /** The standing choice this device holds, and what the segmented control writes. */
  chosen: PaneView;
  /** What this pane is actually DRAWING. Differs from {@link chosen} on a pane with no journal. */
  showing: PaneView;
  /** Write the standing choice. The pane's ⋮ menu writes the same value. */
  onChange: (view: PaneView) => void;
  /** Why THIS pane keeps the terminal, when it must. Set means Chat cannot be chosen here. */
  note?: string;
  /**
   * False on a pane with no screen: Chat is its only view, so the View switch is not drawn at all
   * (ADR 0099 point 9). Absent reads as true, a pane with a terminal to switch to.
   */
  terminalOffered?: boolean;
  /** Whether the stream draws the agent's tool calls. Settings → Look and feel writes the same value. */
  showToolCalls: boolean;
  setShowToolCalls: (on: boolean) => void;
  /** Whether the stream keeps the recap Claude writes at a compaction. Settings → Look and feel writes the same value. */
  showCompactions: boolean;
  setShowCompactions: (on: boolean) => void;
  /** The stream's own text size in px, and its stepper. Its own number, never the mirror's. */
  chatFontSize: number;
  stepChatFontSize: (delta: number) => void;
  /**
   * An agent view of the session is on (components/agent-view-screen.tsx): the View row offers it as a
   * third choice, named by its trick's `name` (cut for the row, `label`). `selected` while the view shows;
   * picking Terminal or Chat then calls `onChange` and the view stays on, picking the view calls `onPick`.
   * Absent: the row is the two-way it always was.
   */
  agentView?: { label: string; selected: boolean; onPick: () => void };
}

interface DisplayPrefsContentProps {
  prefs: DisplayPrefs;
  setWrap: (wrap: boolean) => void;
  /** A program draws this pane's whole screen, so Wrap is not applied to it (lib/full-screen.ts). */
  fullScreen?: boolean;
  stepFontSize: (delta: number) => void;
  setRawTerminal: (raw: boolean) => void;
  setTapToFocus: (tapToFocus: boolean) => void;
  /** Effective native rendering for THIS pane: the agent bit from .adr/0047 as overridden by the
   *  operator (lib/mirror-invert.ts). */
  mirrorNative: boolean;
  /** Choose native rendering for this pane. Setting it back to the agent's own answer clears the
   *  override rather than pinning it, so a later change to that answer is still followed. */
  setMirrorNative: (native: boolean) => void;
  setExpandClippedReply: (expandClippedReply: boolean) => void;
  setStretchText: (stretchText: boolean) => void;
  /** The body switch and the Chat rows. Absent while the experiment is off. */
  paneView?: PaneViewControl;
}

// One settings row: name (+ optional explanation) on the left, control on the right. Module-level so
// it isn't a fresh component type each render.
function Row({
  label,
  hint,
  htmlFor,
  control,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  control: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-sm font-medium">
          {label}
        </label>
        {hint && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/** A minus / number / plus stepper. One component, because the mirror and the stream both want one
 *  and they differ only in which number they are stepping and where it stops. */
function TextSizeRow({
  size,
  min,
  max,
  step,
  hint,
}: {
  size: number;
  min: number;
  max: number;
  step: (delta: number) => void;
  hint?: string;
}) {
  return (
    <Row
      label={t("settings.display.textSize.label")}
      hint={hint}
      control={
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="size-9"
            disabled={size <= min}
            onClick={() => step(-1)}
            aria-label={t("settings.display.textSize.decrease")}
          >
            <Icon name="text-smaller" className="size-4" />
          </Button>
          <span className="w-8 text-center text-xs tabular-nums text-muted-foreground">{size}</span>
          <Button
            variant="outline"
            size="icon"
            className="size-9"
            disabled={size >= max}
            onClick={() => step(1)}
            aria-label={t("settings.display.textSize.increase")}
          >
            <Icon name="text-larger" className="size-4" />
          </Button>
        </div>
      }
    />
  );
}

/**
 * Which body this pane draws: the app's segmented three-way in its two-way form (theme-control.tsx,
 * belt-size-control.tsx), so a choice between named alternatives looks the same everywhere.
 *
 * The Chat segment goes DISABLED rather than missing on a pane with no session log, and the reason
 * is spelled out under it. A control that disappears on some panes is how an operator concludes the
 * app is broken.
 */
function ViewRow({ view }: { view: PaneViewControl }) {
  const options: { value: PaneView | "agent-view"; label: string }[] = [
    { value: "terminal", label: t("chat.mode.option.terminal") },
    { value: "chat", label: t("chat.mode.option.chat") },
    ...(view.agentView === undefined ? [] : [{ value: "agent-view" as const, label: view.agentView.label }]),
  ];
  const picked = view.agentView?.selected === true ? "agent-view" : view.chosen;
  const pick = (value: PaneView | "agent-view") => {
    if (value === "agent-view") {
      view.agentView?.onPick();
      return;
    }
    view.onChange(value);
  };
  return (
    <div className="py-1.5">
      <div className="mb-1.5 text-sm font-medium">{t("chat.mode.view.label")}</div>
      <div role="radiogroup" aria-label={t("chat.mode.view.label")} className="flex gap-1">
        {options.map((option) => {
          const selected = option.value === picked;
          const blocked = option.value === "chat" && view.note !== undefined;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={blocked}
              onClick={() => pick(option.value)}
              className={cn(
                "flex min-h-11 flex-1 items-center justify-center rounded-md px-3 py-2 text-sm font-medium transition-colors",
                "disabled:opacity-50",
                selected
                  ? "bg-primary text-primary-foreground"
                  : `text-muted-foreground active:bg-muted ${PILL_HOVER}`,
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {view.note !== undefined && (
        <p className="mt-1 text-xs leading-snug text-muted-foreground">{view.note}</p>
      )}
    </div>
  );
}

export function DisplayPrefsContent({
  prefs,
  setWrap,
  fullScreen = false,
  stepFontSize,
  setRawTerminal,
  setTapToFocus,
  mirrorNative,
  setMirrorNative,
  setExpandClippedReply,
  setStretchText,
  paneView,
}: DisplayPrefsContentProps) {
  useLocale();
  // What is on screen, not what was chosen: a pane with no journal holds `chat` and draws the
  // terminal, and the rows must answer for the terminal it is actually drawing.
  const chat = paneView?.showing === "chat";
  // Both bodies draw agent replies (the Chat stream, and the Full reply card over the mirror), so
  // this one row answers for either.
  const stretchTextRow = (
    <Row
      label={t("settings.display.shortForm.label")}
      hint={t("settings.display.shortForm.hint")}
      htmlFor="pref-stretch-text"
      control={
        <Switch
          id="pref-stretch-text"
          checked={prefs.stretchText}
          onCheckedChange={setStretchText}
          aria-label={t("settings.display.shortForm.label")}
        />
      }
    />
  );
  return (
    <div data-slot="list-group">
      {paneView && paneView.terminalOffered !== false && <ViewRow view={paneView} />}
      {chat && paneView ? (
        <>
          <TextSizeRow
            size={paneView.chatFontSize}
            min={CHAT_FONT_MIN}
            max={CHAT_FONT_MAX}
            step={paneView.stepChatFontSize}
          />
          <Row
            label={t("settings.tools.title")}
            hint={t("settings.tools.description")}
            htmlFor="pref-tool-calls"
            control={
              <Switch
                id="pref-tool-calls"
                checked={paneView.showToolCalls}
                onCheckedChange={paneView.setShowToolCalls}
                aria-label={t("settings.tools.title")}
              />
            }
          />
          <Row
            label={t("settings.compactions.title")}
            hint={t("settings.compactions.description")}
            htmlFor="pref-compactions"
            control={
              <Switch
                id="pref-compactions"
                checked={paneView.showCompactions}
                onCheckedChange={paneView.setShowCompactions}
                aria-label={t("settings.compactions.title")}
              />
            }
          />
          {stretchTextRow}
        </>
      ) : (
        <>
          <TextSizeRow size={prefs.fontSize} min={FONT_MIN} max={FONT_MAX} step={stepFontSize} />
          <Row
            label={t("settings.display.wrap.label")}
            hint={t(fullScreen ? "settings.display.wrap.fullScreen" : "settings.display.wrap.hint")}
            htmlFor="pref-wrap"
            control={
              <Switch
                id="pref-wrap"
                checked={prefs.wrap}
                onCheckedChange={setWrap}
                aria-label={t("settings.display.wrap.label")}
              />
            }
          />
          <Row
            label={t("settings.display.tapToType.label")}
            hint={t("settings.display.tapToType.hint")}
            htmlFor="pref-tap-to-focus"
            control={
              <Switch
                id="pref-tap-to-focus"
                checked={prefs.tapToFocus}
                onCheckedChange={setTapToFocus}
                aria-label={t("settings.display.tapToType.label")}
              />
            }
          />
          <Row
            label={t("settings.display.wholeReply.label")}
            hint={t("settings.display.fullReply.hint")}
            htmlFor="pref-expand-clipped-reply"
            control={
              <Switch
                id="pref-expand-clipped-reply"
                checked={prefs.expandClippedReply}
                onCheckedChange={setExpandClippedReply}
                aria-label={t("settings.display.wholeReply.label")}
              />
            }
          />
          {stretchTextRow}
          <Row
            label={t("settings.display.rawTerminal.label")}
            hint={t("settings.display.rawTerminal.hint")}
            htmlFor="pref-raw"
            control={
              <Switch
                id="pref-raw"
                checked={prefs.rawTerminal}
                onCheckedChange={setRawTerminal}
                aria-label={t("settings.display.rawTerminal.label")}
              />
            }
          />
          <Row
            label={t("settings.display.ownColours.label")}
            hint={t("settings.display.ownColours.hint")}
            htmlFor="pref-no-invert"
            control={
              <Switch
                id="pref-no-invert"
                checked={mirrorNative}
                onCheckedChange={setMirrorNative}
                aria-label={t("settings.display.ownColours.label")}
              />
            }
          />
        </>
      )}
    </div>
  );
}
