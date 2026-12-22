import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { fromFileUrl } from "@std/path"
import { type LighthouseConfig, PERFORMANCE } from "./quick.ts"
import { metricLine, remeasureConfig } from "./remeasure.ts"

const config = JSON.parse(
  await Deno.readTextFile(fromFileUrl(new URL(`./lighthouserc.json`, import.meta.url))),
) as LighthouseConfig
const [home, german, arabic, pricing, how] = config.ci.collect.url

/** An entry of assertion-results.json, a failed error-level performance score unless changed. */
const failed = (url: string, changes: Record<string, unknown> = {}) => ({
  name: `minScore`,
  auditId: `categories`,
  auditProperty: `performance`,
  level: `error`,
  passed: false,
  url,
  ...changes,
})

/** The pages to measure again for these results, or `undefined` for none. */
const again = (...results: unknown[]) =>
  remeasureConfig(config, JSON.stringify(results))?.ci.collect.url

describe(`which pages are measured again`, () => {
  it(`none when nothing failed`, () => {
    expect(again()).toBeUndefined()
    expect(again(failed(home, { passed: true }))).toBeUndefined()
  })

  it(`the one slow page`, () => {
    expect(again(failed(pricing), failed(home, { passed: true }))).toEqual([pricing])
  })

  it(`up to four slow pages`, () => {
    const four = [home, german, arabic, pricing]
    expect(again(...four.map((url) => failed(url)))).toEqual(four)
  })

  it(`none when five pages are slow`, () => {
    const five = [home, german, arabic, pricing, how]
    expect(again(...five.map((url) => failed(url)))).toBeUndefined()
  })

  it(`none when another score failed, on the same page or another`, () => {
    const accessibility = (url: string) => failed(url, { auditProperty: `accessibility` })
    expect(again(failed(home), accessibility(home))).toBeUndefined()
    expect(again(failed(home), accessibility(pricing))).toBeUndefined()
  })

  it(`none for a performance warning`, () => {
    expect(again(failed(home, { level: `warn` }))).toBeUndefined()
  })

  it(`only the failed page when another only warns`, () => {
    expect(again(failed(home, { level: `warn` }), failed(pricing))).toEqual([pricing])
  })

  it(`counts a result without a level as an error`, () => {
    expect(again(failed(home, { level: undefined }))).toEqual([home])
    const unlevelled = failed(pricing, { level: undefined, auditProperty: `seo` })
    expect(again(failed(home), unlevelled)).toBeUndefined()
  })

  it(`a page once however often it is listed`, () => {
    expect(again(failed(home), failed(home))).toEqual([home])
  })

  it(`none for an address the run did not measure, as after a redirect`, () => {
    expect(again(failed(home), failed(`${home}elsewhere`))).toBeUndefined()
  })

  it(`none without assertion results`, () => {
    expect(remeasureConfig(config, undefined)).toBeUndefined()
  })

  it(`none for results that are not a list, and an error for results that are not JSON`, () => {
    expect(remeasureConfig(config, `{}`)).toBeUndefined()
    expect(() => remeasureConfig(config, `[{`)).toThrow(SyntaxError)
  })

  it(`keeps the run count, the settings and the assertions`, () => {
    const next = remeasureConfig(config, JSON.stringify([failed(pricing)]))
    expect(next).toEqual({
      ci: { ...config.ci, collect: { ...config.ci.collect, url: [pricing] } },
    })
    expect(next?.ci.collect.numberOfRuns).toBe(3)
    expect(next?.ci.assert.assertions[PERFORMANCE]).toEqual([
      `error`,
      { minScore: 0.95, aggregationMethod: `median` },
    ])
  })
})

describe(`the metric line of a Lighthouse run`, () => {
  const lhr = {
    requestedUrl: `http://127.0.0.1:4000/docs/settings`,
    environment: { benchmarkIndex: 1520.5 },
    categories: { performance: { score: 0.9 } },
    audits: {
      "first-contentful-paint": { numericValue: 1204.4 },
      "largest-contentful-paint": { numericValue: 2100.6 },
      "total-blocking-time": { numericValue: 0 },
      "speed-index": { numericValue: 1800 },
    },
  }

  it(`names the page, the score, the four timings and the CPU speed`, () => {
    expect(metricLine(lhr)).toBe(
      `/docs/settings score 0.90 FCP 1204 ms LCP 2101 ms TBT 0 ms SI 1800 ms benchmarkIndex 1520.5`,
    )
  })

  it(`prints a dash for each value a page that failed to load lacks`, () => {
    expect(metricLine({
      requestedUrl: lhr.requestedUrl,
      categories: { performance: { score: null } },
      audits: { "first-contentful-paint": {} },
    })).toBe(`/docs/settings score - FCP - LCP - TBT - SI - benchmarkIndex -`)
  })
})
