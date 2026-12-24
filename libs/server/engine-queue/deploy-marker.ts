/**
 * The deploy marker (docs/homelab-engine-jobs.md, "The engine update"): a small JSON file the
 * engine update writes right before it deploys and removes however the deploy ends. While it is
 * fresh, the dispatcher's start guard (`guard`, `starter.ts`) starts and merges nothing, because a
 * run unit started during the deploy could load a half-written `~/apps/issuemill`. A marker
 * older than {@link DEPLOY_MARKER_MAX_MS} is ignored, so one left behind never stops the engine for
 * good.
 *
 * @module
 */
import { type } from "arktype"
import {
  atomicWriteJson,
  readJsonFile,
  type ReadJsonResult,
} from "@spy4x/platform/server/atomic-json"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { STATE_DIR } from "@domain/engine"

/**
 * How long a marker counts: the update unit's `TimeoutStartSec=135min`, after which systemd has
 * killed the pass that wrote it (deploy, optional Postgres upgrade, second deploy, slack). The
 * test next to this file holds the two equal.
 */
export const DEPLOY_MARKER_MAX_MS = 135 * 60_000

/** What the marker holds: the commit being deployed and since when, in epoch milliseconds. */
export const DeployMarker = type({
  commit: /^[0-9a-f]{40}$/,
  since: `number.integer >= 0`,
})
export type DeployMarker = typeof DeployMarker.infer

/** Where the marker lives on a host whose home folder is `home`. */
export const deployMarkerPath = (home: string) => `${home}/${STATE_DIR}/deploying`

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
 * marker allows them: only {@link writeDeployMarker} writes the file, so an invalid one is a hand
 * edit, which the caller logs. A marker from the future still counts as fresh. A failed read
 * throws so the guard refuses without reporting a live deploy to the dispatcher.
 */
export function deployRefusal(read: MarkerRead, now: number): string | null {
  if (read.kind === `missing` || read.kind === `invalid`) return null
  if (read.kind === `error`) throw new Error(read.reason)
  const { commit, since } = read.value
  if (now - since >= DEPLOY_MARKER_MAX_MS) return null
  return `a deploy of ${commit.slice(0, 7)} runs since ${new Date(since).toISOString()}`
}

/** Reads the marker at `path` and answers {@link deployRefusal}; logs an invalid marker. */
export async function deployRefusalAt(
  fs: FileSystemPort,
  path: string,
  now: number,
  log: (line: string) => void,
): Promise<string | null> {
  const read = await readDeployMarker(fs, path)
  if (read.kind === `invalid`) log(`deploy marker ${path} ignored: ${read.reason}`)
  return deployRefusal(read, now)
}

/** Writes `marker` to `path` atomically, so a reader never sees half of it. */
export async function writeDeployMarker(
  fs: FileSystemPort,
  path: string,
  marker: DeployMarker,
  pid: number,
): Promise<void> {
  await atomicWriteJson(fs, path, marker, { pid, sequence: 0 })
}

/** Removes the marker at `path`; a missing one is not an error. */
export function removeDeployMarker(fs: FileSystemPort, path: string): Promise<void> {
  return fs.remove(path)
}
