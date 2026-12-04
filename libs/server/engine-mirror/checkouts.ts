/**
 * The checkouts on the host, recorded by the mirror for "Add project" (docs/engine-mirror.md,
 * "Checkouts"): the API runs in a container that cannot see the host's code folder, so the host's
 * mirror pass lists it and the API reads the list. The rules are the old engine's `isCheckout`
 * and `hasRemote` (spy4x/ringmaster-prototype `src/projects.ts`), kept one by one.
 *
 * @module
 */
import type postgres from "postgres"
import type { FileSystemPort } from "@spy4x/platform/server"
import { RepositoryName } from "@domain/engine"
import { install } from "@server/engine-settings/install.ts"

/** What the scan reads: one folder level, and a file's text (`null` when it is absent). */
export type CheckoutFiles = Pick<FileSystemPort, `exists` | `readDir` | `readText`>

/** A remote's address naming `<owner>/<name>`, over SSH or HTTPS, with or without `.git`. */
const remote = (): RegExp =>
  new RegExp(
    `^(?:git@github\\.com:|https://github\\.com/)${
      install().owner.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)
    }/([\\w.-]+?)(?:\\.git)?$`,
  )

/**
 * Whether the git config text `config` has a `url = ` in a `[remote "…"]` section naming
 * `<owner>/<name>` (`ENGINE_OWNER`): `git@github.com:<owner>/<name>` or
 * `https://github.com/<owner>/<name>`, with or
 * without `.git`. The name matches exactly, case included, so the registered name is the folder's.
 */
export function hasRemote(config: string, name: string): boolean {
  const REMOTE = remote()
  let inRemote = false
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith(`[`)) {
      inRemote = /^\[remote\s+"[^"]*"\]$/.test(line)
      continue
    }
    const url = inRemote ? /^url\s*=\s*(\S+)$/.exec(line)?.[1] : undefined
    if (url && REMOTE.exec(url)?.[1] === name) return true
  }
  return false
}

/**
 * The names of the main checkouts of `<owner>/<name>` directly under `root`, sorted. An entry counts
 * only when it is a folder (a symbolic link or a file is refused), its name is a
 * {@link RepositoryName} (never `.`, `..` or a leading dash), and its `.git/config` names the
 * remote ({@link hasRemote}). Only that file is read, so the scan starts no process and asks
 * GitHub nothing. A worktree, whose `.git` is a file, has no such config; a missing or unreadable
 * config is a refusal too. A `root` that does not exist throws, so a wrong path never empties the
 * recorded list.
 */
export async function scanCheckouts(files: CheckoutFiles, root: string): Promise<string[]> {
  const base = root.replace(/\/+$/, ``)
  if (!(await files.exists(base))) throw new Error(`ENGINE_CODE_ROOT ${base} does not exist`)
  const names: string[] = []
  for (const entry of await files.readDir(base)) {
    if (!entry.isDirectory || typeof RepositoryName(entry.name) !== `string`) continue
    const config = await files.readText(`${base}/${entry.name}/.git/config`).catch(() => null)
    if (config !== null && hasRemote(config, entry.name)) names.push(entry.name)
  }
  return names.sort()
}

/** What one recording pass changed. */
export interface CheckoutCounts {
  /** Checkouts recorded after the pass. */
  checkouts: number
  inserted: number
  deleted: number
}

/**
 * Replaces the recorded checkouts with `names`, in one transaction: names gone are deleted, new
 * ones inserted with `now`, and a name seen again keeps its row but gets `now`. A second pass with
 * the same names inserts and deletes nothing.
 */
export async function recordCheckouts(
  sql: postgres.Sql,
  names: readonly string[],
  now: Date,
): Promise<CheckoutCounts> {
  return await sql.begin(async (tx) => {
    const deleted = await tx`
      DELETE FROM engine_checkouts WHERE NOT (name = ANY(${tx.array([...names])}::text[]))`
    const inserted = await tx`
      INSERT INTO engine_checkouts (name, seen_at)
      SELECT unnest(${tx.array([...names])}::text[]), ${now}
      ON CONFLICT (name) DO UPDATE SET seen_at = EXCLUDED.seen_at
      RETURNING (xmax = 0) AS inserted`
    return {
      checkouts: names.length,
      inserted: inserted.filter((row) => row.inserted).length,
      deleted: deleted.count,
    }
  }) as CheckoutCounts
}
