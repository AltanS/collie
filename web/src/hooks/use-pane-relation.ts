import { useEffect, useSyncExternalStore } from "react";

import { useCrew } from "@/components/crew-provider";
import { getPaneRelation, loadHostMuxConfig, loadOperatorCommands, subscribeOperatorConfig } from "@/lib/operator-config";

/**
 * The version of the relation contract (`paneRelation` of `/api/config`, ADR 0205) the machine of a pane reads, or
 * `undefined` while it has not said (an older bridge or member, or a read still in flight). Read like `useOrder`: a
 * row on the lead or a solo install asks the front machine, a row on a member asks that member's own answer as the
 * lead publishes it. A person puts a session under another one, or out, only where this is at least 2.
 */
export function usePaneRelation(host: string | undefined): number | undefined {
  const { lead } = useCrew();
  const member = host === undefined || host === lead ? undefined : host;
  useEffect(() => {
    void loadOperatorCommands();
    if (member !== undefined) void loadHostMuxConfig(member);
  }, [member]);
  return useSyncExternalStore(
    subscribeOperatorConfig,
    () => getPaneRelation(member),
    () => getPaneRelation(member),
  );
}

/**
 * The same read for a list that holds rows of several machines: one reader, asked per row with the row's own `host`.
 * Every machine named is read once; the list draws again when an answer lands.
 */
export function usePaneRelations(hosts: readonly (string | undefined)[]): (host: string | undefined) => number | undefined {
  const { lead } = useCrew();
  const members = [...new Set(hosts.filter((h): h is string => h !== undefined && h !== lead))].toSorted();
  const named = members.join("\u0000");
  useEffect(() => {
    void loadOperatorCommands();
    for (const member of named === "" ? [] : named.split("\u0000")) void loadHostMuxConfig(member);
  }, [named]);
  // The snapshot is the answers themselves, so the list draws again exactly when one of them changes.
  const snapshot = () => [undefined, ...members].map((m) => String(getPaneRelation(m))).join(",");
  const answers = useSyncExternalStore(subscribeOperatorConfig, snapshot, snapshot);
  const byHost = new Map<string | undefined, number | undefined>();
  [undefined, ...members].forEach((m, i) => {
    const said = Number(answers.split(",")[i]);
    byHost.set(m, Number.isNaN(said) ? undefined : said);
  });
  return (host) => byHost.get(host === undefined || host === lead ? undefined : host);
}
