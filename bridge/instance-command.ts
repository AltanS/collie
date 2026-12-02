import { join } from "node:path";

import { instanceSuffixOf, PLUGIN_ID } from "./front-door.ts";
import { collieBinary, type Host } from "./host.ts";
import { DEFAULT_INSTANCE, storedInstanceValue } from "./instance-name.ts";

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
  /** The resolved instance's full name (ADR 0194): `collie` for the first instance, `collie-<name>` otherwise. */
  readonly instance: string;
  /** The folder this instance read its config from. */
  readonly configDir: string;
  readonly home: string;
  /** This install's own binary, absolute (`collieBinary(root)`). */
  readonly binary: string;
  /**
   * Whether the bare `collie` reaches that binary. True only for a line printed to the terminal that
   * ran the command, when the `collie` on that process's PATH is it ({@link pathCollieIs}). The bridge
   * and a run with `--run-id` print for a person whose shell PATH they cannot see: false there.
   */
  readonly onPath: boolean;
  /**
   * A packaged install: the package owns PATH and its versioned folder goes with the next upgrade, so
   * the line says `collie`, never a path under the package root.
   */
  readonly packaged?: boolean;
  /**
   * What Herdr answered when the context resolved its folder (`askHerdr`): its folder, or null for no
   * answer. Absent when Herdr was not asked (the bridge, a context with the folder injected): then
   * nothing proves what a plain run would resolve, and the line names the folder.
   */
  readonly herdrFolder?: string | null | undefined;
  /** `win32` spells the line for PowerShell; every other platform for a POSIX shell. */
  readonly platform: string;
}

/** A POSIX shell word: unquoted when it holds only safe characters, else single-quoted. */
export function posixWord(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * A PowerShell single-quoted string. Every character PowerShell reads as a single quote (the ASCII one
 * and the typographic U+2018, U+2019, U+201A and U+201B) is doubled, which is how it escapes one.
 */
export const psString = (word: string): string => `'${word.replaceAll(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;

/**
 * The variable that picks the instance, or null when a plain run reaches it.
 *
 * TODAY'S TYPED FORM IS A VARIABLE PREFIX (`COLLIE_INSTANCE=<name>`, `HERDR_PLUGIN_CONFIG_DIR=<folder>`).
 * Another branch moves it to `--instance <full name>`; that change belongs here and nowhere else.
 *
 *  - a named instance in its own `herdr.collie-<name>`: `COLLIE_INSTANCE=<name>`;
 *  - the first instance in Herdr's conventional `herdr.collie`: nothing;
 *  - the legacy `~/.config/collie`, when no `herdr.collie` folder exists to out-rank it and Herdr's
 *    answer (as the context resolved it) names no third folder: nothing;
 *  - anything else, where a plain run cannot be PROVEN to land here (the legacy folder beside a
 *    `herdr.collie` folder; the member `crew add --instance hc` made, which keeps `herdr.collie` and
 *    says `COLLIE_INSTANCE=hc` in its `.env`, where `COLLIE_INSTANCE=hc` would look for
 *    `herdr.collie-hc`): `HERDR_PLUGIN_CONFIG_DIR=<folder>`.
 */
export function instanceSelector(lane: CommandLane, exists: (path: string) => boolean): { readonly name: string; readonly value: string } | null {
  const root = join(lane.home, ".config", "herdr", "plugins", "config");
  const conventional = join(root, `${PLUGIN_ID}${instanceSuffixOf(lane.instance)}`);
  if (lane.configDir === conventional) {
    const short = storedInstanceValue(lane.instance);
    return short === null ? null : { name: "COLLIE_INSTANCE", value: short };
  }
  const legacy = join(lane.home, ".config", "collie");
  const herdr = lane.herdrFolder;
  const herdrCannotOutrank = herdr !== undefined && (herdr === null || herdr === legacy || herdr === conventional);
  if (lane.instance === DEFAULT_INSTANCE && lane.configDir === legacy && herdrCannotOutrank && !exists(join(root, PLUGIN_ID))) return null;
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
  const bare = lane.onPath || lane.packaged === true;
  if (lane.platform === "win32") {
    const run = bare ? `collie ${verb}` : `& ${psString(lane.binary)} ${verb}`;
    return selector === null ? run : `$env:${selector.name}=${psString(selector.value)}; ${run}`;
  }
  const run = `${bare ? "collie" : posixWord(lane.binary)} ${verb}`;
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
 * Whether the first `collie` on `PATH` is `binary` itself, compared by real path. Only ABSOLUTE entries
 * count: a relative or an empty entry depends on the folder a shell stands in, so it is "not this
 * install". A miss, an unreadable path or another file is `false`, and the line then names the binary
 * by its path.
 */
export function pathCollieIs(
  binary: string,
  a: { readonly path: string | undefined; readonly platform: string; readonly realpath: (path: string) => string | null },
): boolean {
  const own = a.realpath(binary);
  if (own === null) return false;
  const win = a.platform === "win32";
  const names = win ? ["collie.exe", "collie.cmd", "collie"] : ["collie"];
  // A drive letter or a UNC share on Windows, a leading slash elsewhere.
  const absolute = win ? /^(?:[A-Za-z]:[\\/]|\\\\)/ : /^\//;
  for (const dir of (a.path ?? "").split(win ? ";" : ":")) {
    if (!absolute.test(dir)) continue;
    for (const name of names) {
      const found = a.realpath(win ? `${dir.replace(/[\\/]+$/, "")}\\${name}` : `${dir.replace(/\/+$/, "")}/${name}`);
      if (found !== null) return found === own;
    }
  }
  return false;
}
