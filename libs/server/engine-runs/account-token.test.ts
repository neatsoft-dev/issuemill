import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { noSignIn } from "@domain/engine"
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

/** The refusal `start` answers for `account` on `port`, or `null` when it has a sign-in. */
async function refusal(port: AccountFilesPort, account: string): Promise<string | null> {
  const reading = await readClaudeSignIn(port, HOME, account)
  return reading.signIn === null ? noSignIn(account, reading.cause) : null
}

Deno.test(`an account's token is read from its own profile's file, trimmed`, async () => {
  const { port, reads } = host({
    [`${HOME}/.config/claude-neatsoft/token`]: `fake-neat\n`,
    [`${HOME}/.config/claude-personal/token`]: `fake-personal`,
  })
  expect(await readClaudeSignIn(port, HOME, `neatsoft`)).toEqual({ signIn: `fake-neat` })
  expect(reads).toEqual([
    { path: `${HOME}/.config/claude-neatsoft/token`, length: 4097 },
    { path: `${HOME}/.config/claude-neatsoft/api-key`, length: 4097 },
  ])
})

Deno.test(`a missing, blank or oversized sign-in file is refused as holding neither`, async () => {
  const { port } = host({
    [`${HOME}/.config/claude-blank/token`]: ` \n`,
    [`${HOME}/.config/claude-blank/api-key`]: `\n`,
    [`${HOME}/.config/claude-huge/token`]: `x`.repeat(4097),
  })
  for (const name of [`missing`, `blank`, `huge`]) {
    expect(await refusal(port, name)).toBe(
      `No sign-in for account ${name}: neither token nor api-key in ~/.config/claude-${name}/ holds one`,
    )
  }
})

Deno.test(`a name that is no account name reads no file and is refused without a cause`, async () => {
  const { port, reads } = host({ [`${HOME}/.config/claude-../token`]: `fake` })
  for (const name of [`..`, `../personal`, `Personal`, ``, `-x`]) {
    expect(await readClaudeSignIn(port, HOME, name)).toEqual({ signIn: null })
    expect(await refusal(port, name)).toBe(`No sign-in for account ${name}`)
  }
  expect(reads).toEqual([])
})

Deno.test(`an account holding only an API key signs in with that key, trimmed`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/api-key`]: `${KEY}\n` })
  expect(await readClaudeSignIn(port, HOME, `team`)).toEqual({ signIn: KEY })
})

Deno.test(`an API key pasted into the token file is refused, saying to move it`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/token`]: KEY })
  expect(await refusal(port, `team`)).toBe(
    `No sign-in for account team: token holds an Anthropic API key, so move it to api-key`,
  )
})

Deno.test(`an account holding both a token and an API key is refused, saying to remove one`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/token`]: `fake-token`,
    [`${HOME}/.config/claude-team/api-key`]: KEY,
  })
  expect(await refusal(port, `team`)).toBe(
    `No sign-in for account team: it has both token and api-key, so remove one`,
  )
})

Deno.test(`an api-key file that holds no API key is refused, naming the key's start`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/api-key`]: `fake-token` })
  expect(await refusal(port, `team`)).toBe(
    `No sign-in for account team: api-key holds no Anthropic API key (one starts with sk-ant-api)`,
  )
})

Deno.test(`an account holding only a token signs in with that token`, async () => {
  const { port } = accountHost({ [`${HOME}/.config/claude-team/token`]: `fake-token\n` })
  expect(await readClaudeSignIn(port, HOME, `team`)).toEqual({ signIn: `fake-token` })
})

Deno.test(`a blank api-key file beside a token leaves the token as the sign-in`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/token`]: `fake-token`,
    [`${HOME}/.config/claude-team/api-key`]: ` \n`,
  })
  expect(await readClaudeSignIn(port, HOME, `team`)).toEqual({ signIn: `fake-token` })
})

Deno.test(`an api-key file over 4096 bytes is refused as holding neither`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/claude-team/api-key`]: `${KEY}${`x`.repeat(4096)}`,
  })
  expect(await refusal(port, `team`)).toBe(
    `No sign-in for account team: neither token nor api-key in ~/.config/claude-team/ holds one`,
  )
})

Deno.test(`no refusal carries any part of the file it read`, async () => {
  const secret = `fake-secret-7d1e`
  const refusals = [
    { token: `${KEY}-${secret}` },
    { token: `fake-token-${secret}`, "api-key": `${KEY}-${secret}` },
    { "api-key": `fake-token-${secret}` },
  ]
  for (const files of refusals) {
    const { port } = accountHost(
      Object.fromEntries(
        Object.entries(files).map(([file, text]) => [`${HOME}/.config/claude-team/${file}`, text]),
      ),
    )
    const reason = await refusal(port, `team`)
    expect(reason).toContain(`: `)
    expect(reason).not.toContain(secret)
    expect(reason).not.toContain(`fake-token`)
    expect(reason).not.toContain(`sk-ant-api03`)
  }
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
