/**
 * Reads Woodpecker's `CI_PIPELINE_FILES`, the JSON list of the files a pull request changed.
 * Returns `undefined` when it cannot tell: the variable is missing, is not a list of strings, or
 * is empty, which Woodpecker sends when the forge lists no file or too many.
 */
export function changedFiles(value: string | undefined): string[] | undefined {
  if (!value) return undefined
  try {
    const files = JSON.parse(value)
    const valid = Array.isArray(files) && files.length > 0 &&
      files.every((file) => typeof file === `string`)
    return valid ? files : undefined
  } catch {
    return undefined
  }
}

const CLIENT_SOURCE = /^apps\/(spa|admin)\/src\/([\w-]+\/)*[\w.-]+\.(tsx?|css)$/

/**
 * Whether a pull request changed only sources of the SPA and the admin app, so CI may skip the
 * runtime smoke. False whenever that is unclear: another event, no readable file list, another
 * path, or a path `isFile` rejects or throws on, such as a deleted file.
 */
export function onlyClientSources(
  event: string | undefined,
  value: string | undefined,
  isFile: (path: string) => boolean,
): boolean {
  if (event !== `pull_request` && event !== `pull_request_metadata`) return false
  const files = changedFiles(value)
  if (!files?.every((path) => CLIENT_SOURCE.test(path))) return false
  try {
    return files.every(isFile)
  } catch {
    return false
  }
}
