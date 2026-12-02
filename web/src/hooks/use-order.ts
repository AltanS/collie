import { useEffect, useSyncExternalStore } from "react";

import { useCrew } from "@/components/crew-provider";
import { getOrder, loadHostMuxConfig, loadOperatorCommands, subscribeOperatorConfig } from "@/lib/operator-config";

/**
 * The version of the order route (`order` of `/api/config`, ADR 0202) the machine of a row reads, or `undefined`
 * while it has not said (an older bridge or member, or a read in flight). Read like `usePaneSeen`: a row on the lead
 * or a solo install asks the front machine, a row on a member asks that member's answer as the lead publishes it.
 * Move entries and the drag that moves a row stay out until this is at least 1.
 */
export function useOrder(host: string | undefined): number | undefined {
  const { lead } = useCrew();
  const member = host === undefined || host === lead ? undefined : host;
  useEffect(() => {
    void loadOperatorCommands();
    if (member !== undefined) void loadHostMuxConfig(member);
  }, [member]);
  return useSyncExternalStore(
    subscribeOperatorConfig,
    () => getOrder(member),
    () => getOrder(member),
  );
}
