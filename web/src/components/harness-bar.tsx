import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/icons/icon";
import type { IconKey } from "@/components/icons/keys";

import { AgentIcon } from "@/components/agent-icon";
import { AGENT_BRANDS } from "@/components/agent-icon-data";
import { Button } from "@/components/ui/button";
import { BELT_ICON, BELT_SECTION, STRIP_ROW_PILL } from "@/components/ui/labelled-strip";
import type { Hand } from "@/hooks/use-display-prefs";
import { useActionEcho } from "@/hooks/use-action-echo";
import { useLocale } from "@/hooks/use-locale";
import { usePendingConfirm } from "@/hooks/use-pending-confirm";
import { useArm, useOnChange } from "@/hooks/use-arm";
import { useLongPress } from "@/hooks/use-long-press";
import { STOP_HINT_MS, STOP_HOLD_MS } from "@/lib/arm";
import { t as translate, type MessageKey } from "@/lib/i18n";
import { barFor, PROGRAM_MARK, durableBarFor, type DurableBarItem, type HarnessBarItem } from "@/lib/harness-bar";
import { useBoundedHold } from "@/hooks/use-bounded-hold";
import { useHarnessBarEnabled } from "@/lib/harness-bar-pref";
import { useRememberedAnswer } from "@/lib/remembered-shape";
import { useOperatorConfigRead } from "@/lib/stt";
import { useMuxDeclared } from "@/lib/mux-capability";
import { canonicalAgent } from "@/lib/operator-scope";
import type { Scope } from "@/lib/scope";
import { setStatus } from "@/lib/status";
import { PANE_ACTION_ICONS, type OperatorCommand, type PaneAction, type PaneActionIcon } from "@/lib/types";
import { cn } from "@/lib/utils";

// The harness section of the actions belt: the running agent's own slash commands, sitting inside
// the one scrolling row above the input (components/actions-row.tsx). Model, Effort, Compact and
// Resume on a Claude Code pane; Codex, pi and omp get their own. The table is lib/harness-bar.ts —
// nothing here decides what the buttons are.
//
// It exists because Altan drives Claude Code from the phone and wants those four under the thumb
// rather than three taps down inside the Agent palette.
//
// IT IS THE ONE DRAWN SECTION OF THE BELT. These buttons do not do what their neighbours do: a
// general action opens one of Collie's own docks, and one of these types into somebody else's
// program. So this run sits in a SECTION of the band (BELT_SECTION) — square corners, spanning the
// belt's full inner height, tinted with the harness's brand and drawing its icons in that colour.
// Collie's own controls stand on the belt's bare ground beside it, so the tint boundary alone is
// what tells the two apart. No divider, and never a thick left border.
//
// THE BLACK-BRANDED FALLBACK IS THE ONE CASE THAT NEEDS A HAIRLINE, AND IT IS MEASURED. A brand
// with no legible accent (Codex, pi — both officially black) falls back to the app's muted ground;
// see `accent` in agent-icon-data.ts for why absent is a real answer there. On the belt's own
// ground that fallback stops separating in dark: `--muted` is rgb 38 there and the belt is rgb 37,
// which is 1.02:1 — the section would simply vanish. (Light is 1.13:1, which reads.) So the muted
// section, and only it, colours BELT_SECTION's reserved left edge with `border-l-border`. The
// tinted sections take no border at all: Claude's 14% wash measures 1.12:1 light and 1.22:1 dark
// against the belt, which is the boundary doing its own job.
//
// IT OPENS WITH THE HARNESS'S OWN MARK. The first thing inside the section is the agent's icon, and
// it is decoration: no hit box, no name in the accessibility tree, which already names the group.
// The tint alone said "not Collie's"; the mark says WHOSE, at a glance and before a word is read.
// Altan asked for exactly that after the two rows were merged into one — the row he tested "lacks
// some structure", five identical glyphs and then a coloured blob with no owner on it.
//
// IT ADDS NO REFUSAL OF ITS OWN. `disabled` (the composer's `locked`) greys every button in place,
// the way the key rail greys a key the multiplexer refuses rather than removing it. Everything else
// is refused inside `send()`: a dialog on screen is refused there with the existing status line, and
// a WORKING pane is not refused at all, because the Agent palette does not refuse one either. One
// gate, one place. The checkmark is the honest signal — it appears only when `send()` resolved true,
// so a tap that was refused shows nothing and the label stays put.
//
// A DURABLE PANE HAS ITS OWN SECTION OF THE SAME BELT (`DurableBar`, below; M51 spec 08). Its
// program has no screen and no slash commands, but it has two actions that type into somebody else's
// program: Steer and Stop. They used to share a row above the composer that opened and closed with
// the pane's state, and the composer jumped with it. Now they are the program's section, drawn from
// the caps the program declares, and they never leave: a button that cannot act is dimmed in place.
//
// It does not collapse or animate. A section that appeared and disappeared would move the input
// under the thumb, and DESIGN.md §2 says reserve, never reflow — so its presence is decided by the
// pane's agent, which does not change while the pane is on screen.

/**
 * A bar label is either an i18n key or literal text, and the prefix is the discriminator:
 * `harnessBar.…` is translated, anything else is printed as it stands. That covers the one thing we
 * must not reword, an operator's own `bar_label`, without the table having to carry a second flag.
 */
function labelText(label: string): string {
  if (!label.startsWith("harnessBar.")) return label;
  // SAFETY: every `harnessBar.` label in lib/harness-bar.ts is a key present in messages/en.ts, and
  // the i18n parity test holds the other six catalogs to the same set. A label that is not a key
  // would not start with this prefix.
  return translate(label as MessageKey);
}

/**
 * One glyph per bar ID, so the same idea wears the same icon on every harness: Compact is the same
 * button on Claude Code and on omp, and the thumb learns it once.
 *
 * Keyed on the ID rather than declared in the table, because lib/harness-bar.ts is pure by design —
 * no React import, no `t()`, no DOM — and a lucide component is all three.
 *
 * A Map, not an object literal, for the reason the table itself gives: an operator row's id is
 * `op:/whatever`, which an object lookup would answer for inherited names.
 */
const ICONS = new Map<string, IconKey>([
  ["model", "harness-model"], // which brain is answering
  ["effort", "harness-effort"], // how hard it is told to think
  ["compact", "harness-compact"], // fold the context up
  ["resume", "harness-resume"], // go back to an earlier session
  ["tree", "harness-tree"], // the session tree
  ["plan", "harness-plan"], // plan mode on, off or read
  ["history", "harness-history"], // branch from an earlier prompt
]);

/** An operator's own row gets the slash — it is their command, and we know nothing else about it. */
function iconFor(id: string): IconKey {
  return ICONS.get(id) ?? "slash-command";
}

export interface HarnessBarProps {
  /** The focused pane's agent — the same value the composer threads into the command palettes. */
  agent: string | undefined | null;
  /** The snapshot's `operatorCommands`; the `bar = true` ones replace the shipped bar (ADR 0043). */
  mine?: readonly OperatorCommand[];
  /** Bound to `(t) => send(t, false)`. Resolving true drives the checkmark. */
  onRun: (text: string) => Promise<boolean>;
  /** Bound to the composer's `locked`. Greys every button in place. */
  disabled?: boolean;
  /**
   * Which thumb the belt is laid out for (components/actions-row.tsx, `Hand`). `"left"` runs the
   * section right to left: the mark stands at its RIGHT edge with Model, Effort and the rest to its
   * left, each pill still reading icon then word, and the muted section's hairline moves to the
   * edge the mark is on. Default `"right"`, the shipped layout, untouched.
   */
  hand?: Hand;
}

/**
 * The segment's items, or none — the Settings switch and the table, asked as one question.
 *
 * Exported because the ACTIONS ROW has to know whether this segment will draw anything before it
 * decides to draw itself at all (a row with no general actions and no harness must cost no
 * height). One gate, one place: the row asks this, it does not re-read the switch.
 */
export function useHarnessBarItems(
  agent: string | undefined | null,
  mine?: readonly OperatorCommand[],
): readonly HarnessBarItem[] {
  const shown = useHarnessBarEnabled();
  // CALM LOAD. The operator's `bar = true` rows come with the config read, after the first paint, and
  // they REPLACE the shipped bar: an operator who has them saw the shipped bar for a frame, then their own,
  // with a different width and different pills. The rows are text and are never kept, but whether there
  // were any is a flag the device may remember (lib/remembered-shape.ts). An operator who had them waits
  // for the read, at most `CALM_HOLD_MS`, and the section is drawn once, right; past the bound it draws the
  // shipped bar. Everyone else, and a first visit, draws the shipped bar at once, as before.
  const read = useOperatorConfigRead();
  const hadRows = useRememberedAnswer("belt-operator-bar", read ? (mine ?? []).some((row) => row.bar === true) : undefined);
  const waiting = useBoundedHold(hadRows === true && !read);
  return shown && !waiting ? barFor(agent, mine) : [];
}

export function HarnessBar({ agent, mine, onRun, disabled, hand = "right" }: HarnessBarProps) {
  useLocale();
  const echo = useActionEcho();
  const { pending, confirm, reset } = usePendingConfirm();
  const items = useHarnessBarItems(agent, mine);

  // Off, or no items for this agent, and it renders nothing and costs no width.
  if (items.length === 0) return null;

  const accent = accentFor(agent);
  const left = hand === "left";

  function fire(item: HarnessBarItem) {
    if (item.confirm === true && !confirm(item.id)) return; // first tap arms the confirm
    reset();
    void echo.run(item.id, () => onRun(item.command));
  }

  return (
    <HarnessSection agent={agent} accent={accent} left={left} slot="harness-bar">
      {items.map((item) => {
        const phase = echo.phaseOf(item.id);
        const armed = pending === item.id;
        const iconKey = iconFor(item.id);
        return (
          <Button
            key={item.id}
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => fire(item)}
            aria-label={
              armed
                ? translate("harnessBar.confirmAria", { command: item.command })
                : labelText(item.label)
            }
            className={cn(
              `${STRIP_ROW_PILL} gap-1.5`,
              armed && "border border-destructive/40 bg-destructive/10 text-destructive",
              !armed &&
                phase !== "idle" &&
                (accent === undefined
                  ? "bg-background border-foreground text-foreground"
                  : "bg-white"),
              !armed && phase === "idle" && "text-foreground",
              left && "[direction:ltr]",
            )}
            style={
              !armed && phase !== "idle" && accent !== undefined
                ? { borderColor: accent, color: accent }
                : undefined
            }
          >
            {/* "Done" is the white chip with the harness colour on its border and its word, and a
                check where its mark was. The resting chip is a ghost in the app's own text colour
                and the armed one is red, so neither shows that pairing. The accent word on white
                is a 700ms echo, not a resting label — that is why the icon's 3:1/4.5:1 contrast
                note below does not gate it (the operator chose this on 2026-09-21). */}
            {phase === "done" ? (
              <Icon name="confirm" className={BELT_ICON} />
            ) : (
              /* The icon takes the brand colour and the word does not. An icon is held to 3:1
                 (non-text contrast) and clears it on both themes; a 12px word in #D97757 would
                 not, so the label keeps the app's own text colour and stays readable. */
              <Icon name={iconKey} className={BELT_ICON} style={accent ? { color: accent } : undefined} />
            )}
            {labelText(item.label)}
          </Button>
        );
      })}
    </HarnessSection>
  );
}

interface HarnessSectionProps {
  agent: string | undefined | null;
  accent: string | undefined;
  left: boolean;
  /** The section's `data-slot`. */
  slot: string;
  children: ReactNode;
}

/**
 * The tinted section of the belt and its mark: the one box the harness bar and the durable bar share,
 * so the two cannot drift apart in geometry, tint or the muted section's hairline.
 */
function HarnessSection({ agent, accent, left, slot, children }: HarnessSectionProps) {
  return (
    <div
      data-slot={slot}
      role="group"
      aria-label={translate("harnessBar.label")}
      // A tinted section of the belt. The geometry is BELT_SECTION's and nothing here changes it;
      // this adds the paint alone. The `border-l-border` rides with `bg-muted` and only with it —
      // see the measurement above — and it colours the width BELT_SECTION already reserved, so the
      // tinted and the muted section are the same box to the pixel (DESIGN.md §2).
      //
      // `h-10 -my-1` is the ONE override past BELT_SECTION's own box, and it exists only because the
      // scroller around this section stands at `py-1` now (actions-row.tsx), not the `py-0` BELT_SECTION's
      // own comment was written against. BELT_SECTION's `h-8` is a FIXED border-box height — padding
      // added beside it (`py-*`) cannot grow it, that is the whole point of the fixed-box recipe — so
      // this overrides the height itself, to `h-10` (40px, the scroller's new total), rather than
      // reach for padding that would do nothing. `-my-1` then pulls the box's FLOW contribution back
      // down by 4px on each side (40px border box, 32px margin box) so it still centres and gaps like
      // every other 32px pill on the belt; the border box itself does not shrink, so the visible paint
      // stays 40px tall and lands exactly on the scroller's own `py-1` padding box, top rule to bottom
      // rule, with no untinted band. This is the pre-"Option 6" recipe BELT_SECTION's own comment
      // describes (`-my-1.5` paired with a padding-grown box, landing on the scroller's old `py-1.5`)
      // brought back at the belt's new numbers, and it is safe for the same reason that one was: the
      // scroller has real padding to land on again, so nothing overflows `clientHeight`.
      // SCALED since 2026-09-23: the 40px and the 4px are the belt's `--belt-band` and `--belt-pad`
      // now (index.css, from the one `--belt-scale`), 45px and 4px at the default scale, so the
      // section still spans the band top rule to bottom rule at every size the Settings row offers.
      className={cn(
        BELT_SECTION,
        "h-(--belt-band) -my-(--belt-pad)",
        accent === undefined && (left ? "border-r-border bg-muted" : "border-l-border bg-muted"),
        left && "[direction:rtl]",
      )}
      style={
        accent === undefined
          ? undefined
          : // 14% of the brand on whatever ground is behind it, so the one value reads in both
            // themes instead of one tint fighting the dark one.
            { backgroundColor: `color-mix(in srgb, ${accent} 14%, transparent)` }
      }
    >
      {/* The mark, not a button: `aria-hidden` on the wrapper drops AgentIcon's own `role="img"`
          and its label out of the tree, so a reader hears the group's name once and not a logo
          before every command. It carries no tap area either — it is the section's tag.
          No `pl-0.5` any more: the capsule's own padding was 4px and the mark needed the extra 2px
          to clear the rounded end. BELT_SECTION is square and pads 6px, so the mark already sits on
          the belt's own pill gap and a nudge would only push it off it. */}
      <span aria-hidden="true" className="flex shrink-0 items-center">
        <AgentIcon agent={agent} className={BELT_ICON} />
      </span>
      {children}
    </div>
  );
}

/** The pane's brand accent, through the catalog's own agent ladder so `claude-code` finds Claude. */
export function accentFor(agent: string | undefined | null): string | undefined {
  if (!agent) return undefined;
  return AGENT_BRANDS.get(canonicalAgent(agent.toLowerCase().trim()))?.accent;
}

/** What the durable section needs from the composer: the state of its two buttons, and what a tap does. */
export interface DurableBarState {
  /** Steer is a switch. `offered` is false while no turn runs, and then it reads as off and is dimmed. */
  steer: { pressed: boolean; offered: boolean; onPressedChange: (pressed: boolean) => void };
  /** Stop. `offered` is false when there is nothing to stop; `busy` swaps the glyph for a spinner. */
  stop: { offered: boolean; busy: boolean; onStop: () => void };
  /**
   * The program's own buttons (M53 spec 07). `running` is the id of the one whose tap is in flight, so a
   * second tap on it waits; `onRun` posts it. Absent: the section draws no program button.
   */
  action?: { running: string | null; onRun: (action: PaneAction) => void };
}

/** The glyph a program's icon name draws. A name outside the fixed set draws none (the label stands alone). */
const ACTION_GLYPHS = {
  play: "action-play",
  pause: "action-pause",
  check: "action-check",
  x: "action-x",
  refresh: "action-refresh",
  archive: "action-archive",
  flag: "action-flag",
  star: "action-star",
  send: "action-send",
  note: "action-note",
  search: "action-search",
  more: "action-more",
} satisfies Record<PaneActionIcon, IconKey>;

/** The glyph for a name the program sent, or undefined. A Map-free lookup that cannot answer for `constructor`. */
function glyphFor(icon: string | undefined): IconKey | undefined {
  if (icon === undefined) return undefined;
  for (const name of PANE_ACTION_ICONS) if (name === icon) return ACTION_GLYPHS[name];
  return undefined;
}

/** The pressed look of a belt switch: the row's own "on" fill (components/actions-row.tsx `ON`). */
const BELT_PRESSED = "bg-control-on text-control-on-foreground hover:bg-control-on";

/**
 * The durable section's items, or none: the caps the program declared, asked as one question.
 *
 * Exported for the reason {@link useHarnessBarItems} is: the actions row asks it, it does not re-read
 * the caps. A capability nobody answered reads ABSENT (`useMuxDeclared`), so a program that declared
 * neither Steer nor Stop, and a bridge too old to say, draw no section at all.
 */
export function useDurableBarItems(scope?: Scope, actions: readonly PaneAction[] = [], canSend = true): readonly DurableBarItem[] {
  // Steer is text for the running turn: a program that takes no text from here has nothing to steer with.
  const steer = useMuxDeclared("steerTurn", scope) && canSend;
  const abort = useMuxDeclared("abortTurn", scope);
  const program = useMuxDeclared("programActions", scope);
  return durableBarFor((cap) => (cap === "steerTurn" ? steer : cap === "abortTurn" ? abort : cap === "programActions" ? program : false), actions);
}

export interface DurableBarProps {
  items: readonly DurableBarItem[];
  state: DurableBarState;
  /** Bound to the composer's `locked` or `offline`. Greys every button in place. */
  disabled?: boolean;
  hand?: Hand;
}

/**
 * THE DURABLE PROGRAM'S SECTION OF THE BELT (M51 spec 08): Steer, then Stop, then the program's own buttons
 * (M53 spec 07), after the program's mark.
 *
 * Both buttons stay drawn for as long as the program declares their cap. A button that cannot act
 * now (Stop with nothing running, Steer with no turn to steer) is dimmed in place and refuses the
 * tap, so the belt and the composer under it are the same height in every state (DESIGN.md §2:
 * reserve, never reflow). Nothing here decides what Steer or Stop DO: the composer owns the requests.
 */
export function DurableBar({ items, state, disabled, hand = "right" }: DurableBarProps) {
  useLocale();
  if (items.length === 0) return null;
  const left = hand === "left";
  const base = `${STRIP_ROW_PILL} gap-1.5`;
  return (
    <HarnessSection agent={PROGRAM_MARK} accent={accentFor(PROGRAM_MARK)} left={left} slot="durable-bar">
      {items.map((item) => {
        if (item.id === "steer") {
          const pressed = state.steer.pressed && state.steer.offered;
          return (
            <Button
              key={item.id}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={pressed}
              disabled={disabled === true || !state.steer.offered}
              aria-label={translate("durable.composer.steerAria")}
              onClick={() => state.steer.onPressedChange(!pressed)}
              className={cn(base, pressed ? BELT_PRESSED : "text-foreground", left && "[direction:ltr]")}
            >
              <Icon name="steer" className={BELT_ICON} />
              {translate("durable.composer.steer")}
            </Button>
          );
        }
        if (item.id === "action") {
          // One of the program's own buttons. The label is the program's (cleaned and cut to 16 characters by the
          // bridge), the glyph one of twelve names or none. Dimmed in place when the program says it is
          // unavailable or busy, or while this tap is in flight; a busy one swaps its glyph for a spinner.
          const { action } = item;
          const glyph = glyphFor(action.icon);
          const waiting = action.busy === true || state.action?.running === action.id;
          return (
            <Button
              key={`action:${action.id}`}
              type="button"
              variant="ghost"
              size="sm"
              aria-busy={waiting}
              disabled={disabled === true || action.disabled === true || waiting || state.action === undefined}
              onClick={() => state.action?.onRun(action)}
              className={cn(base, "text-foreground", left && "[direction:ltr]")}
            >
              {waiting ? <Icon name="busy" className={cn(BELT_ICON, "animate-spin")} /> : glyph === undefined ? null : <Icon name={glyph} className={BELT_ICON} />}
              {action.label}
            </Button>
          );
        }
        return (
          <Button
            key={item.id}
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled === true || state.stop.busy || !state.stop.offered}
            aria-label={translate("durable.composer.stopAria")}
            onClick={state.stop.onStop}
            className={cn(base, "text-foreground", left && "[direction:ltr]")}
          >
            {state.stop.busy ? <Icon name="busy" className={cn(BELT_ICON, "animate-spin")} /> : <Icon name="stop" className={BELT_ICON} />}
            {translate("durable.composer.stop")}
          </Button>
        );
      })}
    </HarnessSection>
  );
}

export interface ScreenStopProps {
  /** Runs the Stop: the composer posts the abort and shows the receipt under the box. Resolves when the receipt is in. */
  onStop: () => Promise<void>;
  /** The pane the button stops. An arm never carries over to another pane. */
  paneId: string;
  /** Whether the turn reads running now. Idle draws the button dimmed and takes no tap; an arm ends
   *  when the turn leaves running. */
  running: boolean;
  /** Bound to the composer's `locked` or `offline`. Greys the button in place. */
  disabled?: boolean;
  hand?: Hand;
}

/**
 * STOP FOR A PANE WITH A SCREEN (M68 spec 02): one button on the belt's bare ground, drawn ALWAYS when the
 * bridge says a key exists (`stopFor`, lib/harness-bar.ts; the caller decides). Collie's
 * own control, so it stands at the belt's START, before Collie's other controls and the harness section, and not
 * inside the section. The belt scrolls sideways and the first child is in view at rest, so a running turn is
 * stopped without a scroll (under `hand="left"` the start is the belt's right end, mirrored like every control).
 *
 * IDLE IS DIM, NOT ABSENT. A button that came and went would shift every other button under the thumb at
 * the belt's first position each time a turn started or ended (DESIGN.md §2, reserve and never reflow). While
 * the turn does not read running the button keeps its place and its width, drawn at half strength with
 * `aria-disabled="true"`. It is not the `disabled` attribute, so it stays in the focus order and a reader still
 * finds it; the tap is refused in `tap` before any arm or request.
 *
 * HOLD TO STOP (2026-11-16). A touch or a mouse holds the button for STOP_HOLD_MS: from a quarter second
 * after the finger lands the button fills, start to end, and at the end of the fill it runs `onStop`,
 * with the finger still down. Lifting earlier, a move past a thumb's jitter (a sideways scroll of the belt)
 * or a cancel stops nothing. A tap that was lifted too early changes the word to "Hold" for STOP_HINT_MS
 * (never the size), so the button says what it wants. The two-tap arm before it read as a dead button:
 * "Stop?" did not say "tap me again".
 *
 * A KEY OR A SCREEN READER CANNOT HOLD, so a click that no pointer made (Enter, Space, an assistive
 * double tap) keeps the arm: the first one changes the word to "Stop?" and the arm lapses after ARM_MS,
 * the second runs `onStop`, and counts only ARM_DWELL_MS or more after the first.
 *
 * An arm, a hint and a hold end when the pane changes or the turn leaves running, and the button goes
 * dim. While the Stop is in flight the button shows a spinner, is dimmed and takes no press, so a second
 * hold cannot press a second Stop. A durable program keeps its own Stop in `DurableBar`; the two never
 * draw together, because a program pane never carries `canStop`.
 */
export function ScreenStop({ onStop, paneId, running, disabled, hand = "right" }: ScreenStopProps) {
  useLocale();
  const { armed: armedKey, tap: arm, disarm } = useArm<"stop">();
  const armed = armedKey === "stop";
  const [busy, setBusy] = useState(false);
  const flying = useRef(false);
  // "Hold": the word a too-short tap leaves on the button for a moment.
  const [hinted, setHinted] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Whether the click that is about to arrive was made by a pointer (a touch, a mouse). The hold
  // already judged that press, so its click must not arm.
  const pointerMade = useRef(false);

  const unhint = useCallback(() => {
    clearTimeout(hintTimer.current);
    setHinted(false);
  }, []);
  useEffect(() => () => clearTimeout(hintTimer.current), []);

  // A button that stops being pressable also stops being armed or hinted, and so does one on another
  // pane or over a turn that no longer runs: the arm was for that turn.
  useEffect(() => {
    if (disabled !== true && running) return;
    disarm();
    unhint();
  }, [disabled, running, disarm, unhint]);
  // Not on mount: see useOnChange.
  useOnChange(paneId, () => {
    disarm();
    unhint();
  });

  const pressable = disabled !== true && running && !busy;
  // A hold belongs to the turn, the pane and the button state it began in. The hook's timer keeps the
  // callback it was armed with, so the stop would still go out after the turn ended by itself mid-hold
  // (or for a NEW turn). Every change of these bumps the epoch; a hold whose stamp is older goes nowhere.
  const epoch = useRef(0);
  const pressStamp = useRef(0);
  // A hold the epoch dropped ends in sight: the fill clears AT the change, not at the end of the two seconds,
  // and the word goes back to rest. It starts true (no press yet) and a fresh press sets it false.
  const [dropped, setDropped] = useState(true);
  useEffect(() => {
    epoch.current += 1;
    setDropped(true);
  }, [pressable, paneId]);

  // The hold's end. A stamp older than the epoch means the turn, the pane or the button changed under the finger.
  function stopHeld() {
    if (pressStamp.current !== epoch.current) return;
    void run();
  }

  async function run() {
    if (flying.current) return;
    flying.current = true;
    disarm();
    unhint();
    setBusy(true);
    try {
      await onStop();
    } finally {
      flying.current = false;
      setBusy(false);
    }
  }

  // The hold: the timer fires with the finger still down. An idle, greyed or flying button takes none.
  const hold = useLongPress(pressable ? stopHeld : undefined, {
    delayMs: STOP_HOLD_MS,
    // Lifted too early: say what the button wants.
    onTap: () => {
      disarm();
      setHinted(true);
      clearTimeout(hintTimer.current);
      hintTimer.current = setTimeout(() => setHinted(false), STOP_HINT_MS);
    },
  });
  // The fill stops with the turn: a finger still down on a button that no longer presses shows no clock.
  const holding = pressable && !dropped && hold["data-holding"] !== undefined;

  function click(detail: number) {
    const byPointer = pointerMade.current && detail !== 0;
    pointerMade.current = false;
    // No running turn: no hold, no arm, no request (the bridge would only answer `turn_idle`). The tap, by a
    // pointer or a key, says so and names Esc on the Keys pad for a turn Collie does not see (M102 spec 11).
    if (!running && disabled !== true) {
      setStatus(translate("belt.stop.notRunning"), "info");
      return;
    }
    // A pointer's press was a hold or a too-short tap, and the hold judged it already.
    if (byPointer) return;
    // An idle turn has nothing to stop: no arm, no request. The bridge would only answer `turn_idle`.
    if (!pressable || flying.current) return;
    // A key or a reader: the first one arms; one inside the dwell is the same press landing twice (lib/arm.ts).
    if (arm("stop") !== "fire") return;
    void run();
  }

  const word: MessageKey = armed ? "belt.stopArmed" : hinted || holding ? "belt.stopHold" : "belt.stop";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-slot="belt-stop"
      aria-busy={busy}
      aria-disabled={running ? undefined : true}
      disabled={disabled === true || busy}
      aria-label={translate(armed ? "belt.stopArmedAria" : "belt.stopAria")}
      {...hold}
      data-holding={holding ? "" : undefined}
      onPointerDown={(e) => {
        pointerMade.current = true;
        pressStamp.current = epoch.current;
        setDropped(false);
        hold.onPointerDown(e);
      }}
      // A phone's long-press raises `contextmenu` half a second in. Here it is no shortcut to the Stop
      // (the hold's own two seconds count), only a menu to keep away.
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => click(e.detail)}
      className={cn(
        `${STRIP_ROW_PILL} gap-1.5 [-webkit-touch-callout:none]`,
        // The dim look of `disabled:opacity-50`, without the attribute. No press feedback on a button that does nothing.
        !running && "opacity-50 active:scale-100",
        armed || hinted || holding ? "border border-destructive/40 bg-destructive/10 text-destructive" : "text-foreground",
        hand === "left" && "[direction:ltr]",
      )}
    >
      {/* The fill of a hold: a clock the thumb reads, start to end over the time left to the Stop. */}
      {holding && <span aria-hidden data-slot="belt-stop-fill" style={hold.style} className="hold-fill-layer pointer-events-none absolute inset-0 rounded-[inherit] bg-destructive/25" />}
      {busy ? <Icon name="busy" className={cn(BELT_ICON, "animate-spin")} /> : <Icon name="stop" className={BELT_ICON} />}
      {/* The label is as wide as the wider of "Stop" and "Hold": a zero-height copy of the other word (a pseudo
          element, so it is no text) holds the width, and the belt does not move when the word changes. */}
      <span
        data-sizer={translate(word === "belt.stopHold" ? "belt.stop" : "belt.stopHold")}
        className="inline-block text-center after:invisible after:block after:h-0 after:overflow-hidden after:content-[attr(data-sizer)]"
      >
        {translate(word)}
      </span>
    </Button>
  );
}
