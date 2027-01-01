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
