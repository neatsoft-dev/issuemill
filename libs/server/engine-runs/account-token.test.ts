import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type AccountFilesPort, readAccountToken, signedInAccounts } from "./account-token.ts"

const HOME = `/home/owner`

/** An in-memory host: each file's text, and every read asked of it. */
function host(files: Record<string, string>) {
  const reads: { path: string; length: number }[] = []
  const port: AccountFilesPort = {
    readFrom(path, offset, length) {
      reads.push({ path, length })
      const text = files[path]
      if (text === undefined) return Promise.resolve(null)
      return Promise.resolve(new TextEncoder().encode(text).slice(offset, offset + length))
    },
    list(path) {
      const prefix = `${path}/`
      const names = Object.keys(files)
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length).split(`/`)[0])
      return Promise.resolve([...new Set(names)])
    },
    size: (path) =>
      Promise.resolve(
        files[path] === undefined ? null : new TextEncoder().encode(files[path]).length,
      ),
  }
  return { port, reads }
}

Deno.test(`an account's token is read from its own profile's file, trimmed`, async () => {
  const { port, reads } = host({
    [`${HOME}/.config/claude-neatsoft/token`]: `fake-neat\n`,
    [`${HOME}/.config/claude-personal/token`]: `fake-personal`,
  })
  expect(await readAccountToken(port, HOME, `neatsoft`)).toBe(`fake-neat`)
  expect(reads).toEqual([{ path: `${HOME}/.config/claude-neatsoft/token`, length: 4097 }])
})

Deno.test(`a missing, blank or oversized token file is no sign-in`, async () => {
  const { port } = host({
    [`${HOME}/.config/claude-blank/token`]: ` \n`,
    [`${HOME}/.config/claude-huge/token`]: `x`.repeat(4097),
  })
  expect(await readAccountToken(port, HOME, `missing`)).toBeNull()
  expect(await readAccountToken(port, HOME, `blank`)).toBeNull()
  expect(await readAccountToken(port, HOME, `huge`)).toBeNull()
})

Deno.test(`a name that is no account name reads no file at all`, async () => {
  const { port, reads } = host({ [`${HOME}/.config/claude-../token`]: `fake` })
  for (const name of [`..`, `../personal`, `Personal`, ``, `-x`]) {
    expect(await readAccountToken(port, HOME, name)).toBeNull()
  }
  expect(reads).toEqual([])
})

Deno.test(`the signed-in accounts are the profiles whose token reads, by name`, async () => {
  const { port } = host({
    [`${HOME}/.config/claude-personal/token`]: `fake-personal`,
    [`${HOME}/.config/claude-neatsoft/token`]: `fake-neat`,
    [`${HOME}/.config/claude-empty/token`]: ``,
    [`${HOME}/.config/claude-Bad/token`]: `fake`,
    [`${HOME}/.config/other/token`]: `fake`,
  })
  expect(await signedInAccounts(port, HOME)).toEqual([`neatsoft`, `personal`])
  expect(await signedInAccounts(host({}).port, HOME)).toEqual([])
})
