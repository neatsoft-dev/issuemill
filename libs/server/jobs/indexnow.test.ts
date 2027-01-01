import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { pingIndexNow, readIndexNowSetup } from "./indexnow.ts"

const SITE = `https://www.example.com`

describe(`pingIndexNow`, () => {
  it(`logs a redirect as one warning, without following it or throwing`, async () => {
    const key = `0123abcd`
    const location = `https://moved.example.com/indexnow`
    const lines: string[] = []
    const requested: string[] = []
    // As a real fetch: a redirect is followed, to a 200, unless the caller asks for it itself.
    const redirecting: typeof fetch = (input, init) => {
      requested.push(String(input))
      return Promise.resolve(
        init?.redirect === `manual`
          ? new Response(null, { status: 308, headers: { location } })
          : new Response(null, { status: 200 }),
      )
    }

    await pingIndexNow({ key, siteUrl: SITE }, [`${SITE}/blog`], `blog post 1`, {
      log: (line) => lines.push(line),
      fetch: redirecting,
    })

    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`warning: IndexNow was not told about blog post 1: `)
    expect(lines[0]).not.toContain(key)
    expect(lines[0]).not.toContain(location)
    expect(requested).toEqual([`https://api.indexnow.org/indexnow`])
  })
})

describe(`readIndexNowSetup`, () => {
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

  it(`is on with a key and the website's host, over https outside development`, () => {
    expect(
      readIndexNowSetup(env({ INDEXNOW_KEY: `0123abcd`, MPA_DOMAIN: `www.example.com` }), `prod`),
    )
      .toEqual({ key: `0123abcd`, siteUrl: SITE })
  })

  it(`is off without the key or without the website's host`, () => {
    expect(readIndexNowSetup(env({ MPA_DOMAIN: `www.example.com` }), `prod`)).toBeNull()
    expect(readIndexNowSetup(env({ INDEXNOW_KEY: `0123abcd` }), `prod`)).toBeNull()
  })
})
