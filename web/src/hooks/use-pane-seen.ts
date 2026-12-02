import { useEffect, useSyncExternalStore } from "react";

import { useCrew } from "@/components/crew-provider";
import { getPaneSeen, loadHostMuxConfig, loadOperatorCommands, subscribeOperatorConfig } from "@/lib/operator-config";

/**
 * The version of the seen route (`paneSeen` of `/api/config`, ADR 0201) the machine of a pane reads, or
 * `undefined` while it has not said (an older bridge or member, or a read still in flight). A pane on the lead,
 * or on a solo install, asks the front machine; a pane on a member asks that member's own answer, as the lead
 * publishes it on `/api/config?host=`. The row that needs it stays out of a menu until this is at least 1.
 */
export function usePaneSeen(host: string | undefined): number | undefined {
  const { lead } = useCrew();
  const member = host === undefined || host === lead ? undefined : host;
  useEffect(() => {
    void loadOperatorCommands();
    if (member !== undefined) void loadHostMuxConfig(member);
  }, [member]);
  return useSyncExternalStore(
    subscribeOperatorConfig,
    () => getPaneSeen(member),
    () => getPaneSeen(member),
  );
}
