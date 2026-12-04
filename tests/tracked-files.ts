/// <reference lib="deno.ns" />
/**
 * The files git tracks, for the tests that read the whole repository. Build output, dependencies
 * and other ignored folders are never listed.
 */

/** Every file git tracks under `root`, staged ones included, as its path from that root. */
export async function trackedFiles(root: string): Promise<string[]> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args: ["ls-files", "-z"],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
  }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(`git ls-files failed: ${decoder.decode(stderr)}`)
  return decoder.decode(stdout).split("\0").filter(Boolean)
}

/**
 * Every tracked text file under `root`, as its path and its text. A file with a zero byte is an
 * image or another binary and is left out, and so is a tracked file deleted and not yet staged.
 */
export async function trackedTextFiles(root: string): Promise<[path: string, text: string][]> {
  const files: [string, string][] = []
  for (const path of await trackedFiles(root)) {
    const bytes = await Deno.readFile(`${root}${path}`).catch((error) => {
      if (error instanceof Deno.errors.NotFound) return undefined
      throw error
    })
    if (bytes && !bytes.includes(0)) files.push([path, new TextDecoder().decode(bytes)])
  }
  return files
}
