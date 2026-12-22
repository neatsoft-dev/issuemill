import { walk } from "@std/fs/walk"
import { fromFileUrl } from "@std/path"

/**
 * The paths of every `.ts` and `.tsx` file under `root`'s `folder`; `root` ends in a slash.
 * The skip pattern is anchored on the root, so only folders below it are left out: a worktree
 * whose own path holds `/build/` (a `build/<slug>` branch) is still walked.
 */
export async function sourceFiles(root: URL, folder: string): Promise<string[]> {
  const belowRoot = `^${RegExp.escape(fromFileUrl(root))}(.*/)?`
  const files: string[] = []
  for await (
    const entry of walk(new URL(folder, root), {
      exts: [`.ts`, `.tsx`],
      includeDirs: false,
      skip: [new RegExp(`${belowRoot}(node_modules|dist|build|\\.vite)/`)],
    })
  ) files.push(entry.path)
  return files
}
