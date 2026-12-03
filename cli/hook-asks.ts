import { type BeaconAsksDeps, socketAsk } from "./beacon-asks.ts";
import { loadContext } from "./context.ts";
import { HOOK_CONTEXT } from "./hook-verbs.ts";
import { resolveHookCommand } from "./hooks.ts";
import { realLinkFs } from "./link.ts";
import { realFiles } from "./sys.ts";

/** `beacon asks` (.adr/0178): like the hold, no `Io`; it prints only the one line a bridge's list makes. */
export function asksDeps(): BeaconAsksDeps {
  const ctx = loadContext(() => {}, HOOK_CONTEXT);
  return {
    ctx,
    files: realFiles,
    readStdin: () => Bun.stdin.text(),
    uid: process.getuid?.(),
    ask: socketAsk,
    print: async (text) => {
      await Bun.write(Bun.stdout, `${text}\n`);
    },
    // The binary the skill names for this install, so the commands in the text are the ones it already knows.
    binary: () => {
      try {
        return resolveHookCommand(ctx, realLinkFs).binary;
      } catch {
        return "collie";
      }
    },
  };
}
