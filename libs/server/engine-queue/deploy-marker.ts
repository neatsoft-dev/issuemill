/**
 * The deploy's two files (docs/homelab-engine-jobs.md, "The engine update"), which every
 * `deno task deploy` writes on the server (infra/scripts/deploy-hold.sh). The marker is a small
 * JSON file written before the migration and removed however the deploy ends. The hold is one line
 * of text saying why a deploy left code and database apart. While the marker is fresh, or the hold
 * is there, the engine starts and merges nothing, because a run unit could load a half-written
 * `~/apps/issuemill` or miss tables. A marker older than {@link DEPLOY_MARKER_MAX_MS} is ignored,
 * so one left behind never stops the engine for good. The hold never expires: a deploy that
 * succeeds removes it.
 *
 * @module
 */
import { type } from "arktype"
import { readJsonFile, type ReadJsonResult } from "@spy4x/platform/server/atomic-json"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { STATE_DIR } from "@domain/engine"

/**
 * How long a marker counts: the update unit's `TimeoutStartSec=135min`, after which systemd has
 * killed the pass whose deploy wrote it (deploy, optional Postgres upgrade, second deploy, slack). The
 * test next to this file holds the two equal.
 */
export const DEPLOY_MARKER_MAX_MS = 135 * 60_000

/** What the marker holds: the commit being deployed and since when, in epoch milliseconds. */
export const DeployMarker = type({
  "commit?": /^[0-9a-f]{40}$/,
  since: `number.integer >= 0`,
})
export type DeployMarker = typeof DeployMarker.infer

/** Where the marker lives on a host whose home folder is `home`. */
export const deployMarkerPath = (home: string) => `${home}/${STATE_DIR}/deploying`

const HOLD_NAME = `deploy-held`

/** Where the hold lives, beside the marker. */
export const deployHoldPath = (home: string) => `${home}/${STATE_DIR}/${HOLD_NAME}`

/** What reading the marker found; `error` is a read that failed for another reason than absence. */
export type MarkerRead = ReadJsonResult<DeployMarker> | { kind: `error`; reason: string }

/** The marker at `path`. Never throws: a failed read is `{ kind: "error" }`. */
export async function readDeployMarker(fs: FileSystemPort, path: string): Promise<MarkerRead> {
  try {
    return await readJsonFile(fs, path, { schema: DeployMarker })
  } catch (error) {
    return { kind: `error`, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Why `read` refuses starts at `now`, or `null` when they may go. Pure. A missing, stale or invalid
 * marker allows them: only deploy-hold.sh writes the file, so an invalid one is a hand edit, which
 * the caller logs. A marker from the future still counts as fresh. A failed read throws so the
 * guard refuses without reporting a live deploy to the dispatcher.
 */
export function deployRefusal(read: MarkerRead, now: number): string | null {
  if (read.kind === `missing` || read.kind === `invalid`) return null
  if (read.kind === `error`) throw new Error(read.reason)
  const { commit, since } = read.value
  if (now - since >= DEPLOY_MARKER_MAX_MS) return null
  const what = commit ? `a deploy of ${commit.slice(0, 7)}` : `a deploy`
  return `${what} runs since ${new Date(since).toISOString()}`
}

/**
 * Why the deploy's files refuse starts at `now`: {@link deployRefusal} of the marker at `path`, else
 * the hold beside it. Logs an invalid marker.
 *
 * @throws {Error} When either file cannot be read.
 */
export async function deployRefusalAt(
  fs: FileSystemPort,
  path: string,
  now: number,
  log: (line: string) => void,
): Promise<string | null> {
  const read = await readDeployMarker(fs, path)
  if (read.kind === `invalid`) log(`deploy marker ${path} ignored: ${read.reason}`)
  const running = deployRefusal(read, now)
  if (running) return running
  const held = await fs.readText(`${path.slice(0, path.lastIndexOf(`/`))}/${HOLD_NAME}`)
  if (held === null) return null
  return `the engine is held until a deploy succeeds: ${held.trim() || `no reason was written`}`
}

/** Removes the marker at `path`; a missing one is not an error. */
export function removeDeployMarker(fs: FileSystemPort, path: string): Promise<void> {
  return fs.remove(path)
}
