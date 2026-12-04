import { useState } from "react";

import { CopiedTextChip } from "@/components/pane-copy-chip";
import { PortChip } from "@/components/pane-ports";
import { useLocale } from "@/hooks/use-locale";
import { t } from "@/lib/i18n";
import { paneSignalCopy, paneSignalPorts } from "@/lib/pane-signals";
import type { Scope } from "@/lib/scope";
import type { AgentView } from "@/lib/types";

// THE SIGNALS STRIP (ADR 0206): one line directly under the pane's header, there ONLY while the pane has a port or
// a copy to take. 44px (43 and its rule), tall enough that every control keeps a 40px hit area, one row that scrolls sideways, the port chips first in port order,
// then the copy chip. It is in flow, so when it comes or goes the view below it moves by its height once and
// nothing animates; it covers no part of the pane and the composer's place is the view's own bottom, which it
// does not touch. The progress is not here: that is the 2px bar on the header's lower edge.
//
// A device that may not write to the pane (`canCopy` false) never sees the copy chip, and a pane whose only signal
// is a copy draws no strip there.

export function PaneSignalsStrip({
  pane,
  scope,
  canCopy,
}: {
  pane: Pick<AgentView, "paneId" | "ports" | "clipboard">;
  scope: Scope | undefined;
  /** This device may write to the pane (it is paired and not read only). */
  canCopy: boolean;
}) {
  useLocale();
  // A copy the bridge answered "gone" for leaves at once, before the next poll takes the mark away.
  const [goneId, setGoneId] = useState<string | null>(null);
  const ports = paneSignalPorts(pane);
  const mark = canCopy ? paneSignalCopy(pane) : null;
  const copy = mark !== null && mark.id !== goneId ? mark : null;
  if (ports.length === 0 && copy === null) return null;
  return (
    <div data-slot="pane-signals" role="group" aria-label={t("pane.signals.aria")} className="h-11 shrink-0 border-b border-rule">
      <div className="flex h-full items-center gap-2 overflow-x-auto px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {ports.map((port) => (
          <PortChip key={port.port} port={port} />
        ))}
        {copy !== null && <CopiedTextChip paneId={pane.paneId} copy={copy} scope={scope} onGone={() => setGoneId(copy.id)} />}
      </div>
    </div>
  );
}
