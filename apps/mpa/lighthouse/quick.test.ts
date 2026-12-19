import { changedFiles } from "../../../infra/scripts/ci-files.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { fromFileUrl } from "@std/path"
import {
  feedsPages,
  type LighthouseConfig,
  PERFORMANCE,
  PLACEHOLDER_ORIGIN,
  QUICK_PATHS,
  quickConfig,
  withOrigin,
} from "./quick.ts"

const full = async () =>
  JSON.parse(
    await Deno.readTextFile(fromFileUrl(new URL(`./lighthouserc.json`, import.meta.url))),
  ) as LighthouseConfig

describe(`the pull request's Lighthouse run`, () => {
  it(`measures each quick page three times and asserts on the median, as the full run does`, async () => {
    const config = await full()
    const quick = quickConfig(config)
    expect(quick.ci.collect.url.map((url) => new URL(url).pathname)).toEqual(QUICK_PATHS)
    expect(quick.ci.collect.numberOfRuns).toBe(3)
    for (const [, options] of Object.values(quick.ci.assert.assertions)) {
      expect(options).toMatchObject({ aggregationMethod: `median` })
    }
    expect(quick.ci.assert).toEqual(config.ci.assert)
    expect(quick.ci.collect.settings).toEqual(config.ci.collect.settings)
    expect(quick.ci.upload).toEqual(config.ci.upload)
  })

  it(`leaves the full run at three runs`, async () => {
    const config = await full()
    expect(config.ci.collect.numberOfRuns).toBe(3)
  })

  it(`refuses a quick page the full list does not measure`, async () => {
    const config = await full()
    config.ci.collect.url = config.ci.collect.url.filter((url) => new URL(url).pathname !== `/ar`)
    expect(() => quickConfig(config)).toThrow(`/ar is in QUICK_PATHS`)
  })

  it(`only warns on performance when no changed file feeds a page, and still fails the rest`, async () => {
    const config = await full()
    const quick = quickConfig(config, [`libs/domain/engine/result.ts`, `libs/ui/notes.test.tsx`])
    const { [PERFORMANCE]: performance, ...rest } = quick.ci.assert.assertions
    const { [PERFORMANCE]: fullPerformance, ...fullRest } = config.ci.assert.assertions
    expect(performance).toEqual([`warn`, fullPerformance[1]])
    expect(rest).toEqual(fullRest)
    expect(Object.values(rest).every(([level]) => level === `error`)).toBe(true)
    expect(config.ci.assert.assertions[PERFORMANCE][0]).toBe(`error`)
  })

  it(`fails on performance when a changed file feeds a page`, async () => {
    const config = await full()
    const quick = quickConfig(config, [`docs/handoff.md`, `libs/ui/brand.css`])
    expect(quick.ci.assert).toEqual(config.ci.assert)
  })

  it(`fails on performance when the changed files are unknown`, async () => {
    const config = await full()
    expect(quickConfig(config, undefined).ci.assert).toEqual(config.ci.assert)
  })
})

describe(`feedsPages`, () => {
  it(`counts the MPA, libs/ui, the dependencies and the Lighthouse step`, () => {
    for (
      const path of [
        `apps/mpa/styles.css`,
        `apps/mpa/islands/pricing.tsx`,
        `apps/mpa/lighthouse/lighthouserc.json`,
        `libs/ui/sources.css`,
        `deno.json`,
        `deno.jsonc`,
        `deno.lock`,
        `package.json`,
        `.woodpecker/ci-browser.yml`,
      ]
    ) expect(feedsPages(path)).toBe(true)
  })

  it(`ignores tests, the server, the catalogs and the guides`, () => {
    for (
      const path of [
        `apps/mpa/site.test.ts`,
        `libs/ui/notes.test.tsx`,
        `libs/domain/engine/result.ts`,
        `libs/server/blog/posts.ts`,
        `apps/api/routes/blog.ts`,
        `i18n/en.json`,
        `docs/settings.md`,
        `.woodpecker/ci.yml`,
      ]
    ) expect(feedsPages(path)).toBe(false)
  })
})

describe(`withOrigin`, () => {
  it(`points every page at the run's origin and keeps its path`, async () => {
    const config = await full()
    const moved = withOrigin(config, `http://127.0.0.1:50123`)
    expect(moved.ci.collect.url).toEqual(
      config.ci.collect.url.map((url) => `http://127.0.0.1:50123${new URL(url).pathname}`),
    )
    expect(moved.ci.collect.url).toContain(`http://127.0.0.1:50123/blog`)
    expect({ ...moved.ci, collect: undefined }).toEqual({ ...config.ci, collect: undefined })
    expect(moved.ci.collect.numberOfRuns).toBe(config.ci.collect.numberOfRuns)
  })

  it(`leaves the committed list on the placeholder origin, so no port is fixed`, async () => {
    const config = await full()
    for (const url of config.ci.collect.url) expect(new URL(url).origin).toBe(PLACEHOLDER_ORIGIN)
  })

  it(`refuses an origin that is not one`, async () => {
    const config = await full()
    for (const origin of [``, `127.0.0.1:50123`, `http://127.0.0.1:50123/path`]) {
      expect(() => withOrigin(config, origin)).toThrow(`origin`)
    }
  })
})

describe(`changedFiles`, () => {
  it(`reads Woodpecker's JSON list`, () => {
    expect(changedFiles(`["apps/mpa/site.tsx","deno.lock"]`)).toEqual([
      `apps/mpa/site.tsx`,
      `deno.lock`,
    ])
  })

  it(`cannot tell from a missing, empty or broken list`, () => {
    for (const value of [undefined, ``, `[]`, `not json`, `{"a":1}`, `[1]`]) {
      expect(changedFiles(value)).toBeUndefined()
    }
  })
})
