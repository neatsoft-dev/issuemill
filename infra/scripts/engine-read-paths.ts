/**
 * Prints `,<file>` for `ENGINE_ACCOUNTS_FILE` (docs/engine-pushes.md) when it is set, or nothing.
 * The `engine:tick` and `engine:dispatch` tasks append it to their read permission, which a
 * `deno task` command cannot read from `infra/envs/.env` itself. A value already in the shell wins,
 * since `--env-file` never overrides a set variable. With the argument `key` it prints the main
 * checkout's age key under `ENGINE_CODE_ROOT` instead ({@link keyPaths}), for `engine:update`, and
 * with `worktrees` the folder of the worktrees there ({@link worktreePaths}), for the write
 * permission of `engine:docs`.
 *
 * @module
 */
import { type EnvReader, processArgs, processEnv } from "@spy4x/platform/server/process"
import { AGE_KEY, CHECKOUT_DIR } from "../../libs/domain/engine/machine-names.ts"

/**
 * `,<file>`, or `` when `file` holds a comma or white space, which would split or end the
 * permission flag; `error` then names the variable `name` it came from, without the value.
 */
function permission(name: string, file: string): { paths: string; error: string | null } {
  if (/[,\s]/.test(file)) {
    return {
      paths: ``,
      error: `${name} holds a comma or white space, so the engine may not read it`,
    }
  }
  return { paths: `,${file}`, error: null }
}

/**
 * `,<file>` for the trimmed `ENGINE_ACCOUNTS_FILE` in `env`, `` when it is unset or blank. A file
 * with a comma or white space would split or end the permission flag, so it adds nothing and
 * `error` says why, without the value.
 */
export function readPaths(env: EnvReader): { paths: string; error: string | null } {
  const file = env.get(`ENGINE_ACCOUNTS_FILE`)?.trim() ?? ``
  if (file === ``) return { paths: ``, error: null }
  return permission(`ENGINE_ACCOUNTS_FILE`, file)
}

/**
 * `,<key>` for the age key the engine update copies from the main checkout in `ENGINE_CODE_ROOT`
 * (`updatePaths` in `engine-update.ts`), `` when it is unset or blank. Untrimmed, as the pass
 * reads it, so a root with white space or a comma adds nothing and `error` says why.
 */
export function keyPaths(env: EnvReader): { paths: string; error: string | null } {
  const root = env.get(`ENGINE_CODE_ROOT`) ?? ``
  if (root.trim() === ``) return { paths: ``, error: null }
  return permission(`ENGINE_CODE_ROOT`, `${root}/${CHECKOUT_DIR}/${AGE_KEY}`)
}

/** `,<folder>` for the worktrees folder in `ENGINE_CODE_ROOT`, with {@link keyPaths}' refusals. */
export function worktreePaths(env: EnvReader): { paths: string; error: string | null } {
  const root = env.get(`ENGINE_CODE_ROOT`) ?? ``
  if (root.trim() === ``) return { paths: ``, error: null }
  return permission(`ENGINE_CODE_ROOT`, `${root}/worktrees`)
}

if (import.meta.main) {
  const [kind] = processArgs()
  const read = kind === `key` ? keyPaths : kind === `worktrees` ? worktreePaths : readPaths
  const { paths, error } = read(processEnv)
  if (error) console.error(error)
  if (paths) console.log(paths)
}
