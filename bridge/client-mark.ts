// WHO A CLIENT TOKEN'S REQUEST IS, FOR ATTRIBUTION (M109 spec 01).
//
// `apiFrontGate` admits a client token by the rights table (bridge/api/http-routes.ts); the fetch handler
// then runs the routes inside {@link runAsClient}, so every audit line written while the request runs
// names the client (`via: "token"`, `client: {name, id, claims?}`) with no new parameter in the shared
// route code, as the local door's mark does (bridge/door/mark.ts). The context only attributes; it never
// admits anything. `claims` is the caller's own `Collie-Caller` word, cleaned: "claims to be", never a
// right.

import { AsyncLocalStorage } from "node:async_hooks";

/** What an audit line keeps of a client: never the token or its hash. */
export interface ClientRecord {
  /** `owner` for the owner's own client (M109 spec 04a); absent for every other client token. */
  readonly kind?: "owner";
  readonly name: string;
  readonly id: string;
  /** The caller's own label, cleaned by `doorLabel`; absent when it sent none. */
  readonly claims?: string;
  /**
   * `lead` on a crew member, for a client its lead named on the client path (M109 spec 04b): the lead checked
   * the token and vouches for this label; this machine never saw the token. Absent on the machine that did.
   */
  readonly namedBy?: "lead";
}

const CONTEXT = new AsyncLocalStorage<ClientRecord>();

/** Run `work` with `client` as the client of its async context. */
export function runAsClient<T>(client: ClientRecord, work: () => T): T {
  return CONTEXT.run(client, work);
}

/** The client of the running async context, or null outside a client token's request. */
export function clientNow(): ClientRecord | null {
  return CONTEXT.getStore() ?? null;
}
