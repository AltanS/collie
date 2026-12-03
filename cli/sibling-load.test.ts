import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { collieBinary, HOST } from "../bridge/host.ts";
import { posixWord, psString } from "../bridge/instance-command.ts";
import { pluginRoot } from "../bridge/root.ts";
import { updateDeps } from "./deps.ts";
import { capture } from "./fakes.ts";
import { isolateTestProcess } from "./test-isolation.ts";

// THE SIBLING READER'S REAL LOADER (the merge onto the instance full name, decision 5). Each sibling is
// resolved the way a plain run for it resolves on this build: `loadContext` over `instanceAmbient` with
// its folder's lane, not the `--instance` road. On a scratch HOME, with no Herdr on PATH; each
// sibling's port is a scratch one where nothing answers, so its snapshot is silent and no line is
// printed, but the reader's names and commands are the real ones.

const iso = isolateTestProcess("collie-sibling-load-");

function write(rel: string, text: string): string {
  const path = join(iso.home(), rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

const CFG = ".config/herdr/plugins/config";
// The supervisor is pinned to systemd below, so the units name this host's own binary (`collie.exe` on Windows).
const BIN = collieBinary(pluginRoot(), HOST);
const unit = (marker: string | null): string => `[Service]\nExecStart=${BIN} _exec-bridge${marker === null ? "" : ` --instance ${marker}`}\n`;
/** A restart line as this host's shell reads it, quoted with the product's own quoting. */
const restartLine = (a: { readonly folder?: string; readonly flag?: string }): string => {
  const verb = a.flag === undefined ? "restart" : `restart --instance ${a.flag}`;
  if (HOST.platform === "win32") return `${a.folder === undefined ? "" : `$env:HERDR_PLUGIN_CONFIG_DIR=${psString(a.folder)}; `}& ${psString(BIN)} ${verb}`;
  return `${a.folder === undefined ? "" : `HERDR_PLUGIN_CONFIG_DIR=${posixWord(a.folder)} `}${posixWord(BIN)} ${verb}`;
};

describe("findSiblingBridges through the real loader", () => {
  test("a named sibling and the `crew add --instance` member are read as plain runs for them resolve, by their full names", async () => {
    // This run is collie-next; the first folder is a member `crew add --instance collie-hc` made.
    write(`${CFG}/herdr.collie/.env`, "COLLIE_PORT=18931\nCOLLIE_INSTANCE=hc\n");
    write(`${CFG}/herdr.collie-next/.env`, `COLLIE_INSTANCE=next\nCOLLIE_PORT=18932\nCOLLIE_STATE_DIR=${join(iso.home(), "state-next")}\n`);
    write(`${CFG}/herdr.collie-tree/.env`, `COLLIE_INSTANCE=tree\nCOLLIE_PORT=18933\nCOLLIE_STATE_DIR=${join(iso.home(), "state-tree")}\n`);
    write(".config/systemd/user/collie-hc.service", unit("hc"));
    write(".config/systemd/user/collie-next.service", unit("next"));
    write(".config/systemd/user/collie-tree.service", unit("tree"));
    process.env.COLLIE_SUPERVISOR = "systemd";
    process.env.COLLIE_INSTANCE = "next";
    const deps = updateDeps(capture());
    expect(deps.ctx.instance).toBe("collie-next");
    const found = await deps.siblings?.(pluginRoot(), { audience: { terminal: false }, installed: "1.0.0" });
    expect(found).toEqual([
      { name: "collie-hc", running: null, restartNeeded: false, restart: restartLine({ folder: join(iso.home(), CFG, "herdr.collie") }) },
      { name: "collie-tree", running: null, restartNeeded: false, restart: restartLine({ flag: "collie-tree" }) },
    ]);
  });
});
