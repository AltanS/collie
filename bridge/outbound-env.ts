// What a child process and a GitHub request carry, and nothing else. These were in `bridge/update.ts`; they
// moved here, bodies unchanged, so that `cli/sys.ts` (every verb's file system and process seam, the hook
// verbs' included) no longer loads the 1,800 lines of the updater. `bridge/update.ts` re-exports every
// name, so no importer changed.

/**
 * The variable that hands a process its config folder. Herdr injects it into a plugin action, the
 * launcher writes it into the unit, and `_exec-bridge` sets it in the bridge's own environment.
 */
export const CONFIG_DIR_ENV = "HERDR_PLUGIN_CONFIG_DIR";

/**
 * The environment every child of a CLI run starts with: `env`, and when it hands `COLLIE_INSTANCE` on,
 * the config folder this run RESOLVED as {@link CONFIG_DIR_ENV} too, as {@link runnerEnvVars} does for
 * the detached runner. A child of Collie's own binary (`_apply-update`, `restart` through `current`)
 * resolves its instance again from its environment, and a name alone may point at another folder than
 * the one this run read: the member that `crew add --instance hc` made lives in `herdr.collie`, so its
 * `_apply-update` child refused `herdr.collie-hc` after the checkout had moved (the VM lab, 2026-12-02,
 * U3). One rule for every child: `realExec` of a context is built from this (`contextExec`).
 * A folder the env already names is kept, and so is an env with no instance: that child resolves by
 * the same convention this run did.
 */
export function childEnvOf<E extends Readonly<Record<string, string | undefined>>>(env: E, configDir: string | null): E {
  const named = (env.COLLIE_INSTANCE ?? "").trim() !== "";
  const injected = (env[CONFIG_DIR_ENV] ?? "").trim() !== "";
  const dir = configDir?.trim() ?? "";
  if (!named || injected || dir === "") return env;
  return { ...env, [CONFIG_DIR_ENV]: dir };
}

/** The names read for a GitHub token, in the order they win. `GH_TOKEN` and `GITHUB_TOKEN` are the
 *  two the `gh` CLI and Actions already set; the first is Collie's own, for a service's `.env`. */
export const GITHUB_TOKEN_ENVS = ["COLLIE_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/** A token and the NAME it was read from. A message names the variable and never the value. */
export interface GithubCredential {
  token: string;
  source: (typeof GITHUB_TOKEN_ENVS)[number];
}

/** Whether `url` is one the credential may go to: GitHub's API host, by exact host match. */
export function isGithubApiUrl(url: string): boolean {
  try {
    return new URL(url).host === "api.github.com";
  } catch {
    return false;
  }
}

/** `base`, plus the bearer header when there is a credential AND `url` is the API. */
export function githubHeaders(
  url: string,
  credential: GithubCredential | null,
  base: Record<string, string>,
) {
  if (credential === null || !isGithubApiUrl(url)) return base;
  return { ...base, authorization: `Bearer ${credential.token}` };
}
