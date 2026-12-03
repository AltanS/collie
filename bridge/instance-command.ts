import { posix, win32 } from "node:path";

import { instanceSuffixOf, PLUGIN_ID } from "./front-door.ts";
import { collieBinary, type Host } from "./host.ts";
import { DEFAULT_INSTANCE } from "./instance-name.ts";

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
 * How a line picks the instance, or null when a plain run reaches it.
 *
 * THE ONE PLACE THAT DECIDES HOW AN INSTANCE IS NAMED ON A COMMAND LINE. The typed form is the flag
 * with the full name (ADR 0194, `docs/commands.md`): `<binary> <verb> --instance collie-<name>`, the
 * flag after the verb and its own arguments. The folder (`HERDR_PLUGIN_CONFIG_DIR=<folder>`) is printed
 * only where the flag cannot be PROVEN to reach this instance.
 *
 *  - a named instance in its own `herdr.collie-<name>`: the flag, `--instance collie-<name>`;
 *  - the first instance in Herdr's conventional `herdr.collie`: nothing;
 *  - the legacy `~/.config/collie`, when no `herdr.collie` folder exists to out-rank it and Herdr's
 *    answer (as the context resolved it) names no third folder: nothing;
 *  - anything else (the legacy folder beside a `herdr.collie` folder; the member `crew add --instance`
 *    made, which keeps `herdr.collie` and says `COLLIE_INSTANCE=hc` in its `.env`; a folder Herdr
 *    answered that is neither conventional nor legacy): the folder.
 */
export type InstanceSelector = { readonly kind: "flag"; readonly name: string } | { readonly kind: "folder"; readonly value: string };

export function instanceSelector(lane: CommandLane, exists: (path: string) => boolean): InstanceSelector | null {
  // The lane's own platform spells the folders it compares, so a lane is read the same on any host.
  const { join } = lane.platform === "win32" ? win32 : posix;
  const root = join(lane.home, ".config", "herdr", "plugins", "config");
  const conventional = join(root, `${PLUGIN_ID}${instanceSuffixOf(lane.instance)}`);
  if (lane.configDir === conventional) return lane.instance === DEFAULT_INSTANCE ? null : { kind: "flag", name: lane.instance };
  const legacy = join(lane.home, ".config", "collie");
  const herdr = lane.herdrFolder;
  const herdrCannotOutrank = herdr !== undefined && (herdr === null || herdr === legacy || herdr === conventional);
  if (lane.instance === DEFAULT_INSTANCE && lane.configDir === legacy && herdrCannotOutrank && !exists(join(root, PLUGIN_ID))) return null;
  return { kind: "folder", value: lane.configDir };
}

/**
 * The line a person types to run `collie <verb>` at ONE instance of this install. `verb` is
 * everything after the binary, already shell-safe (`restart`, `update --to-tag v1.31.0 --downgrade`).
 *
 * POSIX: `collie restart --instance collie-next`, or `HERDR_PLUGIN_CONFIG_DIR='/a b' /opt/collie/bin/collie restart`
 * when only the folder reaches it and PATH's `collie` is another file. PowerShell:
 * `& 'C:\…\collie.exe' restart --instance collie-next`, and `$env:HERDR_PLUGIN_CONFIG_DIR='…'; & '…' restart`
 * for the folder.
 */
export function instanceCommand(lane: CommandLane, exists: (path: string) => boolean, verb: string): string {
  const selector = instanceSelector(lane, exists);
  const bare = lane.onPath || lane.packaged === true;
  const words = selector?.kind === "flag" ? `${verb} --instance ${selector.name}` : verb;
  if (lane.platform === "win32") {
    const run = bare ? `collie ${words}` : `& ${psString(lane.binary)} ${words}`;
    return selector?.kind === "folder" ? `$env:HERDR_PLUGIN_CONFIG_DIR=${psString(selector.value)}; ${run}` : run;
  }
  const run = `${bare ? "collie" : posixWord(lane.binary)} ${words}`;
  return selector?.kind === "folder" ? `HERDR_PLUGIN_CONFIG_DIR=${posixWord(selector.value)} ${run}` : run;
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
