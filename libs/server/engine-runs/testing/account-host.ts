/**
 * A fake host for the account sign-in readers (`AccountFilesPort`), shared by the agents' tests.
 *
 * @module
 */
import type { AccountFilesPort } from "../account-token.ts"

/** A host of the given files; `reads` records every read. */
export function accountHost(files: Record<string, string>) {
  const reads: string[] = []
  const encode = (text: string) => new TextEncoder().encode(text)
  const port: AccountFilesPort = {
    readFrom(path, offset, length) {
      reads.push(path)
      const text = files[path]
      return Promise.resolve(
        text === undefined ? null : encode(text).slice(offset, offset + length),
      )
    },
    list(path) {
      const prefix = `${path}/`
      const names = Object.keys(files).filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length).split(`/`)[0])
      return Promise.resolve([...new Set(names)])
    },
    size: (path) => Promise.resolve(files[path] === undefined ? null : encode(files[path]).length),
  }
  return { port, reads }
}
