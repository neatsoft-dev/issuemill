/**
 * Clears the scratch folders (`scratch-tree.ts`) a killed dispatcher left, and the worktree records
 * git keeps for them. A folder is one of these only by its name and contents, and its lock says
 * whether a live process still works in it.
 *
 * @module
 */
import { join } from "@std/path"
import { type ScratchPorts, scratchRoot, stepsOf, StepStop } from "./scratch-tree.ts"

/**
 * The names `makeTempDir` gives: up to 16 lowercase hex digits on Deno, which drops leading
 * zeros, or `tmp-` and 6 characters on Node.
 */
const NAME = /^(?:[0-9a-f]{1,16}|tmp-[A-Za-z0-9]{6})$/
/** A worktree's `.git` file, naming its record in the main checkout's git folder. */
const GITDIR = /^gitdir: (\/.+)\/worktrees\/[^/\n]+\n?$/

/**
 * Removes every scratch folder no live process uses, each with its worktree record, and answers
 * the lines to log. Never throws: a folder that cannot be removed is a line and stays for the next
 * call. An aborted `signal` stops before the next folder.
 */
export async function clearScratchTrees(
  ports: ScratchPorts,
  signal?: AbortSignal,
): Promise<string[]> {
  const { files } = ports
  const root = scratchRoot(ports.home)
  const lines: string[] = []
  let entries
  try {
    entries = await files.readDir(root)
  } catch (error) {
    return [`could not read the scratch folder ${root}: ${error}`]
  }
  for (const entry of entries) {
    if (signal?.aborted) break
    if (!entry.isDirectory || !NAME.test(entry.name)) continue
    const folder = join(root, entry.name)
    try {
      const line = await clearFolder(ports, folder)
      if (line) lines.push(line)
    } catch (error) {
      const why = error instanceof StepStop ? error.message : String(error)
      lines.push(`kept the scratch folder ${folder}: ${why}`)
    }
  }
  return lines
}

/** Removes one scratch folder and answers its line, or null when it holds what is not ours. */
async function clearFolder(ports: ScratchPorts, folder: string): Promise<string | null> {
  const { files } = ports
  const held = await files.readDir(folder)
  const ours = held.every((e) =>
    (e.name === `tree` && e.isDirectory) || (e.name === `lock` && e.isFile)
  )
  if (!ours) return null
  const lock = await files.lock(join(folder, `lock`))
  if (!lock) return `kept the scratch folder ${folder}: a live process uses it`
  try {
    if (held.some((e) => e.name === `tree`)) {
      const tree = join(folder, `tree`)
      const common = (await files.readText(join(tree, `.git`)))?.match(GITDIR)?.[1]
      // Forced twice: a kill during `git worktree add` leaves the record locked. `--git-dir`,
      // never `-C tree`, so git cannot walk up to a parent repository.
      if (common) {
        const remove = [`worktree`, `remove`, `--force`, `--force`, tree]
        await stepsOf(ports.run).step(`removing the worktree`, [
          `git`,
          `--git-dir=${common}`,
          ...remove,
        ])
      }
    }
    await files.removeTree(folder)
    return `cleared the leftover scratch folder ${folder}`
  } finally {
    await lock.release()
  }
}
