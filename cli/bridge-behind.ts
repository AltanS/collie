import type { Host } from "../bridge/host.ts";
import { compareSemver } from "../bridge/update.ts";
import { collieVersionBare, versionCore } from "../bridge/version.ts";
import type { LinkReader } from "./link.ts";
import type { Files } from "./sys.ts";

// ONE VERDICT: "this bridge runs behind the files". The `bridge` row of `collie status`, the sibling
// lines of an update and the "nothing to take" heal all ask this module, and nothing else decides it
// (round 6 of the update scope fix, R3: the row asked the bridge's own signal alone, and a bridge on an
// old version folder says no restart is due while `current` names a newer one).

/**
 * Does a bridge that answers `running` run a build older than the files, which name `installed`
 * (`collieVersionBare` of the same files)?
 *  - the cores compare as releases (`versionCore`: the `+<sha>` stamp and the `-dev`/`-dirty` marks
 *    go): a lower core is behind, a higher one is not;
 *  - equal cores are behind only when BOTH carry a build stamp and the stamps differ (a rebuild of the
 *    same version: `1.33.0-dev+aaa` under files of `1.33.0-dev+bbb`).
 * So a release build never reads as behind itself: `1.33.0+abc` against `1.33.0+abc`, or either side
 * without a stamp (`1.33.0` against `1.33.0+abc`), is not behind. Unknown on either side: not behind.
 */
export function runsBehind(running: string, installed: string): boolean {
  const run = versionCore(running);
  const files = versionCore(installed);
  if (run === "" || files === "" || run === "unknown" || files === "unknown") return false;
  const order = compareSemver(run, files);
  if (order !== 0) return order < 0;
  return buildStamp(running) !== "" && buildStamp(installed) !== "" && buildStamp(running) !== buildStamp(installed);
}

/** The build stamp of a version (`1.33.0+abc` gives `abc`), or "" for none. */
function buildStamp(v: string): string {
  return v.trim().split(/\s+/)[0]?.split("+")[1] ?? "";
}

/**
 * THE verdict. Behind when the bridge's own signal says a restart is due (`restartNeeded`, read off its
 * snapshot; absent for a bridge whose snapshot this run cannot read), or when what it runs
 * (`running`: its `/api/health`, else its runtime marker, `runningVersionOf`) is behind what the
 * install's files name now (`files`, {@link installedFilesVersion}).
 */
export function bridgeRunsBehind(a: { readonly running: string | null; readonly files: string | null; readonly restartNeeded?: boolean | null }): boolean {
  if (a.restartNeeded === true) return true;
  return a.running !== null && a.files !== null && runsBehind(a.running, a.files);
}

/**
 * What the install's files name now (`collieVersionBare`, stamp included): through `current` for a
 * staged or binary install (a junction reads as a link), else the root itself. Null when they name
 * nothing readable. Never the files of the version folder a stale bridge runs from.
 */
export function installedFilesVersion(
  deps: { readonly files: Pick<Files, "read">; readonly link: LinkReader; readonly host: Host },
  installRoot: string,
): string | null {
  const probe = deps.link.probe(deps.host.path.join(installRoot, "current"));
  const root = probe.kind === "symlink" ? deps.host.path.resolve(installRoot, probe.target) : installRoot;
  const version = collieVersionBare(root, (p) => deps.files.read(p));
  return version === "unknown" ? null : version;
}
