import { expect } from "@std/expect"
import { netHosts, readNetHosts, woodpeckerNet } from "./engine-net-hosts.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })

/** An account tokens file whose ntfy server is `url`, among lines the engine never reads. */
const accounts = (url: string) =>
  `GH_TOKEN=secret\nNTFY_URL=${url}\nNTFY_TOPIC=real\nNTFY_TOKEN=tk_secret\n`

/** A read of the account tokens file that fails the test if it is made. */
const unread = () => Promise.reject(new Error(`the account tokens file was read`))

const key = `Ab`.repeat(32)

Deno.test(`--dispatch adds only Slack HTTPS for a valid trimmed key`, async () => {
  expect(await readNetHosts(env({ SLACK_TOKEN_KEY: ` ${key} ` }), unread, [`--dispatch`]))
    .toBe(`,slack.com:443`)
})

Deno.test(`--dispatch keeps one shared account and CI host alongside Slack`, async () => {
  const read = () => Promise.resolve(accounts(`https://example.org/ntfy`))
  const settings = env({ ENGINE_WOODPECKER_URL: `https://example.org`, SLACK_TOKEN_KEY: key })
  expect(await readNetHosts(settings, read, [`--dispatch`])).toBe(`,example.org,slack.com:443`)
})

for (
  const [kind, vars] of [
    [`missing`, {}],
    [`blank`, { SLACK_TOKEN_KEY: ` ` }],
    [`short`, { SLACK_TOKEN_KEY: key.slice(1) }],
    [`non-hex`, { SLACK_TOKEN_KEY: `z${key.slice(1)}` }],
  ] as const
) {
  Deno.test(`--dispatch adds no host for a ${kind} key`, async () => {
    expect(await readNetHosts(env(vars), unread, [`--dispatch`])).toBe(``)
  })
}

Deno.test(`without --dispatch the helper never reads the Slack key`, async () => {
  const reads: string[] = []
  const settings = {
    get(name: string) {
      reads.push(name)
      return name === `SLACK_TOKEN_KEY` ? key : undefined
    },
  }
  expect(await readNetHosts(settings, unread)).toBe(``)
  expect(woodpeckerNet(settings)).toBe(``)
  expect(reads).not.toContain(`SLACK_TOKEN_KEY`)
})

Deno.test(`the ntfy and Woodpecker hosts are appended, each with its port`, () => {
  expect(netHosts(
    env({
      ENGINE_NTFY_URL: `https://ntfy.example.com`,
      ENGINE_WOODPECKER_URL: `https://ci.example.com:8443/`,
    }),
    null,
  )).toBe(`,ntfy.example.com,ci.example.com:8443`)
})

Deno.test(`an unset or invalid address adds no host`, () => {
  expect(netHosts(env({}), null)).toBe(``)
  expect(netHosts(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com` }), null))
    .toBe(`,ci.example.com`)
  expect(netHosts(
    env({ ENGINE_NTFY_URL: `not a url`, ENGINE_WOODPECKER_URL: `http://ci.example.com` }),
    accounts(`https://ntfy.example.org`),
  )).toBe(``)
  expect(netHosts(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com,evil.example` }), null))
    .toBe(``)
})

Deno.test(`one host named by both addresses is appended once`, () => {
  expect(netHosts(
    env({
      ENGINE_NTFY_URL: `https://example.com/ntfy`,
      ENGINE_WOODPECKER_URL: `https://example.com`,
    }),
    null,
  )).toBe(`,example.com`)
  expect(netHosts(
    env({ ENGINE_WOODPECKER_URL: `https://example.com` }),
    accounts(`https://example.com/ntfy`),
  )).toBe(`,example.com`)
})

Deno.test(`with ENGINE_NTFY_URL set, its host is appended and the account tokens file is never read`, async () => {
  let reads = 0
  const read = () => {
    reads++
    return unread()
  }
  expect(await readNetHosts(env({ ENGINE_NTFY_URL: `https://ntfy.example.com` }), read))
    .toBe(`,ntfy.example.com`)
  expect(reads).toBe(0)
})

Deno.test(`without ENGINE_NTFY_URL, the host of the account tokens file's NTFY_URL is appended, where the pushes go`, async () => {
  const read = () => Promise.resolve(accounts(`"https://ntfy.example.org"`))
  expect(await readNetHosts(env({ ENGINE_NTFY_URL: ` ` }), read)).toBe(`,ntfy.example.org`)
})

Deno.test(`without ENGINE_NTFY_URL, an account tokens file that is missing, unreadable, without NTFY_URL or with a bad host adds nothing`, async () => {
  const cases: (() => Promise<string>)[] = [
    () => Promise.reject(new Deno.errors.NotFound(`gone`)),
    () => Promise.reject(new Deno.errors.PermissionDenied(`no`)),
    () => Promise.resolve(`NTFY_TOPIC=real\n`),
    () => Promise.resolve(accounts(`https://a.example.org,b.example.org`)),
    () => Promise.resolve(accounts(`ntfy.example.org`)),
  ]
  for (const read of cases) expect(await readNetHosts(env({}), read)).toBe(``)
})

Deno.test(`--woodpecker grants only a valid ENGINE_WOODPECKER_URL's host, with its port`, () => {
  expect(woodpeckerNet(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com:8443/` })))
    .toBe(`--allow-net=ci.example.com:8443`)
  expect(woodpeckerNet(env({
    ENGINE_NTFY_URL: `https://ntfy.example.com`,
    ENGINE_WOODPECKER_URL: `https://ci.example.com`,
  }))).toBe(`--allow-net=ci.example.com`)
  expect(woodpeckerNet(env({}))).toBe(``)
  expect(woodpeckerNet(env({ ENGINE_NTFY_URL: `https://ntfy.example.com` }))).toBe(``)
  expect(woodpeckerNet(env({ ENGINE_WOODPECKER_URL: `not a url` }))).toBe(``)
  expect(woodpeckerNet(env({ ENGINE_WOODPECKER_URL: `https://ci.example.com,evil.example` })))
    .toBe(``)
})
