import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOST } from "../bridge/host.ts";
import { loadContext, type Environment } from "./context.ts";
import { bridgeProcessEnvironment, execBridgeEnvironment } from "./lifecycle.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// Round 9 point 3: the `_exec-bridge` environment step. The bridge runs in the `_exec-bridge` process,
// so the process environment it and its children inherit is `bridgeProcessEnvironment(process.env,
// execBridgeEnvironment(ctx))`, and its COLLIE_INSTANCE is the context's, or none. Each layout is set
// up twice, as written and as a correct file writes it, and the step must give the same values.

const iso = isolateTestProcess("collie-exec-env-");
const folder = (name: string): string => join(iso.home(), ".config", "herdr", "plugins", "config", `herdr.${name}`);

function write(name: string, dotenv: string): void {
  mkdirSync(folder(name), { recursive: true });
  writeFileSync(join(folder(name), ".env"), dotenv, { mode: 0o600 });
}

/** What the bridge process holds after the step, for a run started with `ambient` (the unit's environment). */
function stepped(ambient: Environment): Environment {
  const env: Environment = { HOME: iso.home(), XDG_CONFIG_HOME: join(iso.home(), ".config"), XDG_RUNTIME_DIR: join(iso.home(), "run"), COLLIE_MUX: "herdr", PATH: "" };
  const full: Environment = Object.assign(env, ambient);
  const ctx = loadContext(() => {}, { ambient: full, followSlip: true });
  return bridgeProcessEnvironment(full, execBridgeEnvironment(ctx, "", HOST));
}

/** The two values the bridge reads its own name from. */
const nameKeys = (env: Environment): readonly [string | undefined, string | undefined] => [env.COLLIE_INSTANCE, env.HERDR_PLUGIN_CONFIG_DIR];

describe("bridgeProcessEnvironment (pure)", () => {
  test("the handed values win, everything else stays, and no COLLIE_INSTANCE is left when none is handed", () => {
    expect(bridgeProcessEnvironment({ A: "1", COLLIE_INSTANCE: "collie", COLLIE_PORT: "1" }, { COLLIE_PORT: "8787" })).toEqual({ A: "1", COLLIE_PORT: "8787" });
    expect(bridgeProcessEnvironment({ COLLIE_INSTANCE: "collie-next" }, { COLLIE_INSTANCE: "next" })).toEqual({ COLLIE_INSTANCE: "next" });
  });
});

describe("the step over real contexts: the values a correct file gives", () => {
  test("the first instance with a stray value in the environment: no COLLIE_INSTANCE", () => {
    write("collie", "COLLIE_PORT=18981\n");
    const correct = stepped({});
    const stray = stepped({ COLLIE_INSTANCE: "collie" });
    expect(nameKeys(correct)).toEqual([undefined, folder("collie")]);
    expect(nameKeys(stray)).toEqual(nameKeys(correct));
  });

  test("a named instance: its short word", () => {
    write("collie-next", "COLLIE_PORT=18982\nCOLLIE_INSTANCE=next\n");
    expect(nameKeys(stepped({ COLLIE_INSTANCE: "next" }))).toEqual(["next", folder("collie-next")]);
  });

  test("the `crew add --instance` layout (herdr.collie with COLLIE_INSTANCE=hc): hc", () => {
    write("collie", "COLLIE_PORT=18983\nCOLLIE_INSTANCE=hc\n");
    expect(nameKeys(stepped({}))).toEqual(["hc", folder("collie")]);
  });

  test("the slip in the file: the short word, as the corrected file gives", () => {
    write("collie-next", "COLLIE_PORT=18982\nCOLLIE_INSTANCE=next\n");
    const correct = nameKeys(stepped({ COLLIE_INSTANCE: "next" }));
    write("collie-next", "COLLIE_PORT=18982\nCOLLIE_INSTANCE=collie-next\n");
    expect(nameKeys(stepped({ COLLIE_INSTANCE: "next" }))).toEqual(correct);
    expect(correct).toEqual(["next", folder("collie-next")]);
  });

  test("the slip in the environment only: the short word, as the corrected value gives", () => {
    write("collie-next", "COLLIE_PORT=18982\n");
    const correct = nameKeys(stepped({ COLLIE_INSTANCE: "next" }));
    expect(nameKeys(stepped({ COLLIE_INSTANCE: "collie-next" }))).toEqual(correct);
    expect(correct).toEqual(["next", folder("collie-next")]);
  });
});
