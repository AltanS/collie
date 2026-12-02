import { realpathSync } from "node:fs";
import { delimiter, join } from "node:path";

import { instanceSuffixOf, PLUGIN_ID } from "./front-door.ts";
import { collieBinary, type Host } from "./host.ts";

// THE ONE PLACE THAT SPELLS A COMMAND FOR ONE INSTANCE. Every line this install prints for a person to
// type at ONE instance (the restart line of `collie status`, the lines an update ends on, the way back
// of a failed update, the restart command of the app's restart banner) is built here, so that:
//
//  - the binary is THIS install's own. A bare `collie` runs whatever PATH finds first, and a verb such
//    as `restart` rewrites the unit to the checkout of the binary that ran it (CLAUDE.md, the
//    `crew rename` trap): a bare `collie` from another install would move this instance onto it;
//  - the folder reaches THIS instance, on the next run as on this one;
//  - a path with a space, a quote, `$` or a backslash survives the shell.

/** The instance a line is for, and the facts that decide how it is spelled. */
export interface CommandLane {
  /** The resolved instance name (`COLLIE_INSTANCE`), or null for the unsuffixed first instance. */
  readonly instance: string | null;
  /** The folder this instance read its config from. */
  readonly configDir: string;
  readonly home: string;
  /** This install's own binary, absolute (`collieBinary(root)`). */
  readonly binary: string;
  /** Whether the `collie` on PATH is that binary ({@link pathCollieIs}). */
  readonly onPath: boolean;
  /** `win32` spells the line for PowerShell; every other platform for a POSIX shell. */
  readonly platform: string;
}

/** A POSIX shell word: unquoted when it holds only safe characters, else single-quoted. */
export function posixWord(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** A PowerShell single-quoted string (a quote inside is doubled). */
const psString = (word: string): string => `'${word.replaceAll("'", "''")}'`;

/**
 * The variable that picks the instance, or null when a plain run reaches it.
 *
 * TODAY'S TYPED FORM IS A VARIABLE PREFIX (`COLLIE_INSTANCE=<name>`, `HERDR_PLUGIN_CONFIG_DIR=<folder>`).
 * Another branch moves it to `--instance <full name>`; that change belongs here and nowhere else.
 *
 *  - a named instance in its own `herdr.collie-<name>`: `COLLIE_INSTANCE=<name>`;
 *  - the first instance in Herdr's conventional `herdr.collie`: nothing;
 *  - the legacy `~/.config/collie`, when no `herdr.collie` folder exists to out-rank it: nothing;
 *  - anything else, where a plain run cannot be PROVEN to land here (the legacy folder beside a
 *    `herdr.collie` folder; the member `crew add --instance hc` made, which keeps `herdr.collie` and
 *    says `COLLIE_INSTANCE=hc` in its `.env`, where `COLLIE_INSTANCE=hc` would look for
 *    `herdr.collie-hc`): `HERDR_PLUGIN_CONFIG_DIR=<folder>`.
 */
export function instanceSelector(lane: CommandLane, exists: (path: string) => boolean): { readonly name: string; readonly value: string } | null {
  const root = join(lane.home, ".config", "herdr", "plugins", "config");
  const conventional = join(root, `${PLUGIN_ID}${instanceSuffixOf(lane.instance)}`);
  if (lane.configDir === conventional) return lane.instance === null ? null : { name: "COLLIE_INSTANCE", value: lane.instance };
  const legacy = join(lane.home, ".config", "collie");
  if (lane.instance === null && lane.configDir === legacy && !exists(join(root, PLUGIN_ID))) return null;
  return { name: "HERDR_PLUGIN_CONFIG_DIR", value: lane.configDir };
}

/**
 * The line a person types to run `collie <verb>` at ONE instance of this install. `verb` is
 * everything after the binary, already shell-safe (`restart`, `update --to-tag v1.31.0 --downgrade`).
 *
 * POSIX: `COLLIE_INSTANCE=next collie restart`, or `HERDR_PLUGIN_CONFIG_DIR='/a b' /opt/collie/bin/collie restart`
 * when PATH's `collie` is another file. PowerShell: `$env:COLLIE_INSTANCE='next'; & 'C:\…\collie.exe' restart`.
 */
export function instanceCommand(lane: CommandLane, exists: (path: string) => boolean, verb: string): string {
  const selector = instanceSelector(lane, exists);
  if (lane.platform === "win32") {
    const run = lane.onPath ? `collie ${verb}` : `& ${psString(lane.binary)} ${verb}`;
    return selector === null ? run : `$env:${selector.name}=${psString(selector.value)}; ${run}`;
  }
  const run = `${lane.onPath ? "collie" : posixWord(lane.binary)} ${verb}`;
  return selector === null ? run : `${selector.name}=${posixWord(selector.value)} ${run}`;
}

/**
 * This install's own binary, at the path that stays valid across an update: a process that runs from
 * `<install>/versions/<v>` (a staged checkout, a binary install) names `<install>/current/bin/collie`,
 * because the version folder is replaced by the next update and a `restart` from it would write that
 * folder into the unit. Any other root names its own `bin/collie`.
 */
export function stableBinaryOf(root: string, host: Host): string {
  const parent = host.path.dirname(root);
  if (host.path.basename(parent) === "versions") return collieBinary(host.path.join(host.path.dirname(parent), "current"), host);
  return collieBinary(root, host);
}

/**
 * Whether the first `collie` on `PATH` is `binary` itself, compared by real path. A miss, an error or
 * another file is `false`, and the line then names the binary by its path.
 */
export function pathCollieIs(
  binary: string,
  a: { readonly path: string | undefined; readonly platform: string; readonly realpath?: (path: string) => string },
): boolean {
  const realpath = a.realpath ?? ((p: string) => realpathSync(p));
  const real = (p: string): string | null => {
    try {
      return realpath(p);
    } catch {
      return null;
    }
  };
  const own = real(binary);
  if (own === null) return false;
  const names = a.platform === "win32" ? ["collie.exe", "collie.cmd", "collie"] : ["collie"];
  const sep = a.platform === "win32" ? ";" : delimiter;
  for (const dir of (a.path ?? "").split(sep)) {
    if (dir === "") continue;
    for (const name of names) {
      const found = real(join(dir, name));
      if (found !== null) return found === own;
    }
  }
  return false;
}
