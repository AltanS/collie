import { AgentTile } from "@/components/agent-tile";
import { Icon } from "@/components/icons/icon";
import { TreeGuides } from "@/components/ui/tree-row";
import { useLocale } from "@/hooks/use-locale";
import { paneRowKey } from "@/lib/hosts";
import { t } from "@/lib/i18n";
import { paneName } from "@/lib/pane-name";
import { useTabNameFirst } from "@/lib/tab-name-first";
import type { PlaceTarget } from "@/lib/pane-tree";
import type { AgentView } from "@/lib/types";

/**
 * THE SECOND VIEW OF THE ROW MENU'S "MOVE UNDER…" (ADR 0205), swapped in for the entries as Rename's is: a Back row, the
 * title, then the sessions of the same space as a list, each child indented under its parent as the tree draws it (the
 * same guides). The session being moved and everything under it are not in `targets`. The row it stands under now is
 * drawn and marked "Current", and is not a choice. A tap on any other row calls `onPick`; the sheet sends the write.
 * Every row is 44 px high at least.
 */
export function MoveUnderView({
  targets,
  onBack,
  onPick,
}: {
  targets: readonly PlaceTarget[];
  onBack: () => void;
  onPick: (parent: AgentView) => void;
}) {
  useLocale();
  useTabNameFirst();
  return (
    <div data-slot="move-under" className="flex flex-col">
      <button
        type="button"
        onClick={onBack}
        className="mb-1 flex items-center gap-1 self-start rounded-md py-1 pr-2 text-xs font-medium text-muted-foreground transition-colors active:bg-muted"
      >
        <Icon name="back" className="size-3.5" />
        {t("actionSheet.back")}
      </button>
      <p className="mb-1 px-3 text-xs font-medium text-muted-foreground">{t("paneActions.moveUnder.title")}</p>
      {targets.map(({ pane, guides, current }) => (
        <button
          key={paneRowKey(pane)}
          type="button"
          disabled={current}
          aria-current={current || undefined}
          data-current={current ? "" : undefined}
          onClick={() => onPick(pane)}
          className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-3 py-1 text-left text-sm font-medium transition-colors hover:bg-accent active:bg-muted disabled:hover:bg-transparent"
        >
          <TreeGuides guides={guides} className="-my-1" />
          {pane.kind === "shell" ? (
            <span className="flex size-4 shrink-0 items-center justify-center rounded-sm border bg-muted">
              <Icon name="shell-pane" className="size-2.5 text-muted-foreground" />
            </span>
          ) : (
            <AgentTile pane={pane} className="size-4" surface="ring-background" />
          )}
          <span className="min-w-0 flex-1 truncate">{paneName(pane)}</span>
          {current && <span className="shrink-0 text-xs font-normal text-muted-foreground">{t("paneActions.moveUnder.current")}</span>}
        </button>
      ))}
    </div>
  );
}
