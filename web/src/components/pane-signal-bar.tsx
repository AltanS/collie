import { Progress } from "@/components/ui/progress";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import type { SignalProgress } from "@/lib/pane-signals";

// A PROGRAM'S OWN PROGRESS, AS ONE BAR 2px HIGH (ADR 0206). The same bar on the lower edge of a pane's row and of
// the pane view's header; the caller places it (`absolute`, no height of its own) and this says how it looks:
//  - `set` with a number: the primary fill, to the number. Without a number it says only that the program works,
//    as `indeterminate` does: a segment that travels.
//  - `pause`: the muted ink, no motion. `error`: the blocked status colour (`--status-blocked`, DESIGN.md section 4). Each fills to its number, or the whole bar
//    when the program gave none.
// The words are the catalog's one "Progress" (`chat.progress.aria`); the bar is a `progressbar` with its values.

export function PaneSignalBar({ progress, className }: { progress: SignalProgress; className?: string }) {
  useLocale();
  const { state, value } = progress;
  const stated = state === "pause" || state === "error";
  return (
    <Progress
      value={value}
      label={t("chat.progress.aria")}
      size="edge"
      tone={state === "pause" ? "muted" : state === "error" ? "danger" : "primary"}
      moving={!stated && value === null}
      full={stated && value === null}
      className={className}
    />
  );
}
