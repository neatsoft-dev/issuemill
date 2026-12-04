import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type AccountFilesPort, readClaudeSignIn, signedInAccounts } from "./account-token.ts"
import { accountHost } from "./testing/account-host.ts"

const HOME = `/home/owner`
/** A fake Anthropic API key, never a real one. */
const KEY = `sk-ant-api03-fake-key`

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
  expect(await readClaudeSignIn(port, HOME, `neatsoft`)).toBe(`fake-neat`)
  expect(reads).toEqual([
    { path: `${HOME}/.config/claude-neatsoft/token`, length: 4097 },
    { path: `${HOME}/.config/claude-neatsoft/api-key`, length: 4097 },
  ])
})

Deno.test(`a missing, blank or oversized token file is no sign-in`, async () => {
  const { port } = host({
    [`${HOME}/.config/claude-blank/token`]: ` \n`,
    [`${HOME}/.config/claude-huge/token`]: `x`.repeat(4097),
  })
  expect(await readClaudeSignIn(port, HOME, `missing`)).toBeNull()
  expect(await readClaudeSignIn(port, HOME, `blank`)).toBeNull()
  expect(await readClaudeSignIn(port, HOME, `huge`)).toBeNull()
})

Deno.test(`a name that is no account name reads no file at all`, async () => {
  const { port, reads } = host({ [`${HOME}/.config/claude-../token`]: `fake` })
  for (const name of [`..`, `../personal`, `Personal`, ``, `-x`]) {
    expect(await readClaudeSignIn(port, HOME, name)).toBeNull()
  }
  expect(reads).toEqual([])
})

Deno.test(`an account holding only an API key signs in with that key, trimmed`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/api-key`]: `${KEY}\n` })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBe(KEY)
})

Deno.test(`an API key pasted into the token file is no sign-in`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/token`]: KEY })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBeNull()
})

Deno.test(`an account holding both a token and an API key has no sign-in`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/token`]: `fake-token`,
    [`${HOME}/.config/claude-team/api-key`]: KEY,
  })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBeNull()
})

Deno.test(`an api-key file that holds no API key is no sign-in`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/api-key`]: `fake-token` })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBeNull()
})

Deno.test(`a blank api-key file beside a token leaves the token as the sign-in`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/token`]: `fake-token`,
    [`${HOME}/.config/claude-team/api-key`]: ` \n`,
  })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBe(`fake-token`)
})

Deno.test(`an api-key file over 4096 bytes is no sign-in`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/api-key`]: `${KEY}${`x`.repeat(4096)}`,
  })
  expect(await readClaudeSignIn(port, HOME, `team`)).toBeNull()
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

Deno.test(`the signed-in accounts list an API-key account and leave out one holding both`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-personal/token`]: `fake-personal`,
    [`${HOME}/.config/claude-team/api-key`]: KEY,
    [`${HOME}/.config/claude-both/token`]: `fake-both`,
    [`${HOME}/.config/claude-both/api-key`]: KEY,
  })
  expect(await signedInAccounts(port, HOME)).toEqual([`personal`, `team`])
})
