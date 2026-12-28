/**
 * Whether the default branch lets a close-out run, which may deploy it, start
 * (docs/queue-releases.md, "Merges that landed").
 *
 * @module
 */
import { GREEN, type MainCommit, RED_CHECK } from "./github.ts"
import { canceled } from "./merge-green.ts"

/** Whether `context` is a check of pushed code: any but Woodpecker's other events. */
const ofPush = ({ context }: { context: string }) =>
  !context.startsWith(`ci/woodpecker/`) || context.startsWith(`ci/woodpecker/push/`)

/**
 * Why the main of `repo` holds a close-out, naming it, or `null`. `commits` is newest first, and
 * only the newest decides, by its checks of pushed code: a red one, a canceled one, an unfinished
 * one or none yet holds. A history with no such check holds nothing: the repository has no push CI.
 * Pure.
 */
export function closeOutHold(commits: readonly MainCommit[], repo: string): string | null {
  if (!commits.some((commit) => commit.contexts.some(ofPush))) return null
  const newest = { ...commits[0], contexts: commits[0].contexts.filter(ofPush) }
  const at = newest.oid.slice(0, 7)
  const wait = (why: string) => `its steps after the merge wait: ${why} at ${at}`
  const main = `main of ${repo}`
  const states = newest.contexts.map(({ state }) => state)
  if (states.length === 0) return wait(`the push pipeline of ${main} has not reported yet`)
  if (canceled(newest)) return wait(`the pipeline of ${main} was canceled`)
  if (states.some((state) => RED_CHECK.includes(state))) return wait(`${main} is red`)
  if (states.some((state) => !GREEN.includes(state))) return wait(`${main} is still running`)
  return null
}
