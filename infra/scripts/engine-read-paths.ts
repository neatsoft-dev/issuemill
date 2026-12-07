/**
 * Prints `,<file>` for `ENGINE_ACCOUNTS_FILE` (docs/engine-pushes.md) when it is set, or nothing.
 * The `engine:tick` and `engine:dispatch` tasks append it to their read permission, which a
 * `deno task` command cannot read from `infra/envs/.env` itself. A value already in the shell wins,
 * since `--env-file` never overrides a set variable.
 *
 * @module
 */
import { type EnvReader, processEnv } from "@spy4x/platform/server/process"

/**
 * `,<file>` for the trimmed `ENGINE_ACCOUNTS_FILE` in `env`, `` when it is unset or blank. A file
 * with a comma or white space would split or end the permission flag, so it adds nothing and
 * `error` says why, without the value.
 */
export function readPaths(env: EnvReader): { paths: string; error: string | null } {
  const file = env.get(`ENGINE_ACCOUNTS_FILE`)?.trim() ?? ``
  if (file === ``) return { paths: ``, error: null }
  if (/[,\s]/.test(file)) {
    return {
      paths: ``,
      error: `ENGINE_ACCOUNTS_FILE holds a comma or white space, so the engine may not read it`,
    }
  }
  return { paths: `,${file}`, error: null }
}

if (import.meta.main) {
  const { paths, error } = readPaths(processEnv)
  if (error) console.error(error)
  if (paths) console.log(paths)
}
