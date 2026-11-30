import { BUILD, isStaleBuild } from "@/lib/build";
import { getServerBuild } from "@/lib/server-build";

/**
 * The build id the bridge serves when it is NOT this bundle's: the newer build a visible page may be
 * waiting to update to. `undefined` when none is known or the page is current. The reload consent
 * (lib/reload-guard.ts) is made for this id, so a tap for one build never licenses another.
 *
 * A module of its own because `lib/server-build.ts` is also imported by the Playwright specs, which
 * run in Node where the bundle's build stamp (`BUILD`, a Vite `define`) does not exist.
 */
export function getNewerBuild(): string | undefined {
  const server = getServerBuild();
  return isStaleBuild(BUILD.id, server) ? server : undefined;
}
