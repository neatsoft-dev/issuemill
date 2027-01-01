/**
 * A run's page, `EngineRunScreen`: what it renders from a run (server-rendered and read as text),
 * and, in a happy-dom page, that its links go through the app's router and Try again reads again.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { render } from "preact"
import { act } from "preact/test-utils"
import { renderToString } from "preact-render-to-string"
import { Window } from "happy-dom"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  type EngineRunPage,
  MODE_NAMES,
  RUN_MESSAGE_MAX,
  RUN_STATUSES,
  type RunMessage,
  RunMode,
  type RunReport,
  runStatusWords,
  type WaitingRow,
} from "@domain/engine"
import { EngineRunScreen, type EngineRunScreenProps } from "./engine-run-screen.tsx"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import app from "@i18n/app/en.ts"
import appAr from "@i18n/app/ar.ts"
import {
  endedLine,
  eventTitle,
  runTitle,
  statusLine,
  stopAsked,
  stopTitle,
} from "./engine-run-text.ts"
import { modeName, queueStatus, runNameAt, runStatus } from "./engine-overview-text.ts"
import { ARABIC, ENGLISH, englishLeft, PSEUDO } from "./shell/i18n-testing.ts"

/** The `app` catalog's English, which the screens fall back to without a provider. */
const EN = createTranslator({ language: `en`, catalogs: [{ source: app }] })
import type { NowAnswer } from "./now-answer-panel.tsx"

const NOW = `2026-11-11T22:00:00.000Z`

const REPORT: RunReport = {
  summary: null,
  prs: [],
  needsOwner: null,
  injection: null,
  noticed: [],
  alert: null,
  goodNews: null,
  handoff: null,
  waitsOn: [],
  order: [],
  relations: [],
}

function page(over: Partial<EngineRunPage> = {}): EngineRunPage {
  return {
    now: NOW,
    id: `01a1cd00-0000-7000-8000-000000000001`,
    name: `tick`,
    mode: 3,
    model: `opus`,
    issue: `spy4x/seed#2`,
    title: `Fix the sync`,
    project: `seed`,
    repo: `spy4x/seed`,
    status: `running`,
    activity: `Claiming #2.`,
    startedAt: `2026-11-11T21:00:00.000Z`,
    endedAt: null,
    costMicros: 1_250_000,
    turns: 12,
    report: null,
    parent: null,
    reviewRounds: null,
    ciWaitSec: null,
    events: [],
    lessons: [],
    links: [],
    stop: null,
    stoppable: false,
    needsYou: [],
    previousId: null,
    nextId: null,
    messages: [],
    ...over,
  }
}

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

const PROPS: EngineRunScreenProps = {
  run: null,
  failure: null,
  missing: null,
  onRetry: () => {},
  overviewHref: `/`,
  runHref: (id) => `/runs/${id}`,
}

function html(props: Partial<EngineRunScreenProps>): string {
  return renderToString(
    <FormatContext.Provider value={formats}>
      <EngineRunScreen {...PROPS} {...props} />
    </FormatContext.Provider>,
  )
}

/** The text of the HTML, tags dropped and spaces collapsed. */
const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, ` `).replaceAll(`&quot;`, `"`).replace(/\s+/g, ` `)

/** Every `href` in the markup. */
const hrefs = (markup: string) => [...markup.matchAll(/href="([^"]*)"/g)].map((m) => m[1])

/** The text of every heading, in page order: the page's title, then each section's. */
const headings = (markup: string) =>
  [...markup.matchAll(/<h[1-6][^>]*>([^]*?)<\/h[1-6]>/g)].map((m) => text(m[1]).trim())

describe(`EngineRunScreen`, () => {
  it(`starts with the page header and a link back to Now, and shows loading first`, () => {
    const markup = html({})
    expect(markup).toContain(`data-e2e="engine-run-title"`)
    expect(markup).toContain(`data-e2e="engine-run-loading"`)
    expect(hrefs(markup)).toContain(`/`)
    expect(markup).toContain(`aria-label="Back to Now"`)
  })

  it(`says the run is not found, naming the id, when the mirror holds none`, () => {
    const markup = html({ missing: `01a1cd00-0000-7000-8000-0000000000ee` })
    expect(text(markup)).toContain(`Run not found`)
    expect(text(markup)).toContain(
      `No run has the id "01a1cd00-0000-7000-8000-0000000000ee". It may be mistyped`,
    )
  })

  it(`heads the page "Run" while it loads and on error, and "Run not found" when missing`, () => {
    const heading = (props: Partial<EngineRunScreenProps>) =>
      text(html(props).match(/<h1[^]*?<\/h1>/)?.[0] ?? ``).trim()
    expect(heading({})).toBe(`Run`)
    expect(heading({ failure: `unreachable` })).toBe(`Run`)
    expect(heading({ missing: `x` })).toBe(`Run not found`)
    expect(heading({ run: page() })).toBe(`#2 Fix the sync`)
  })

  it(`keeps the title on one line below sm, wrapping from sm up, with the full title in Facts`, () => {
    const long = `A very long issue title that a phone could never fit on a single line`
    const markup = html({ run: page({ title: long }) })
    const title = markup.match(/<h1[^]*?<\/h1>/)?.[0] ?? ``
    expect(title).toMatch(/class="[^"]*\btruncate\b[^"]*\bsm:whitespace-normal\b/)
    expect(title).toContain(`dir="auto"`)
    const issue = markup.match(/data-e2e="engine-run-issue"[^]*?<\/span>\s*<\/span>/)?.[0] ?? ``
    expect(text(issue)).toContain(`#2 ${long}`)
  })

  it(`titles a run by its issue and title, and a run with no issue by its kind and start`, () => {
    expect(text(html({ run: page() }))).toContain(`#2 Fix the sync`)
    const lead = text(html({ run: page({ issue: null, title: null }) }))
    expect(lead).toContain(`Lead run, 11 Nov 21:00`)
  })

  it(`shows a running run's status, its activity line and its cost so far`, () => {
    const markup = html({ run: page() })
    expect(markup).toContain(`data-e2e="engine-run-activity"`)
    expect(text(markup)).toContain(`Now: Claiming #2.`)
    expect(text(markup)).toContain(`$1.25 so far`)
  })

  it(`says offline that a running run is a copy: no "Working now", no live timeline, a stopped clock`, () => {
    using _time = new FakeTime(NOW)
    const events = [{ at: NOW, kind: `note`, detail: `Read the issue.` }]
    const offline = html({ run: page({ events }), online: false })
    expect(text(offline)).toContain(
      `Not live: showing this run as of 22:00. Live updates resume once the server answers.`,
    )
    expect(offline).not.toContain(`data-e2e="engine-run-meaning"`)
    // The duration ends at the moment of the read (21:00 to 22:00), not at the browser's clock.
    expect(text(offline)).toContain(`· 1 h ·`)
    expect(offline).not.toContain(`data-timeline-state`)
    const online = html({ run: page({ events }) })
    expect(online).not.toContain(`engine-run-offline`)
    expect(online).toContain(`data-e2e="engine-run-meaning"`)
  })

  it(`says online too that the run is a copy when it shows one: no "Now:" line, no live meaning`, () => {
    using _time = new FakeTime(NOW)
    const copy = html({ run: page(), readAt: `2026-11-11T21:30:00.000Z` })
    expect(text(copy)).toContain(`showing this run as of 21:30.`)
    expect(copy).toContain(`data-e2e="engine-run-offline"`)
    expect(copy).not.toContain(`data-e2e="engine-run-activity"`)
    expect(copy).not.toContain(`data-e2e="engine-run-meaning"`)
    // The duration ends at the copy's time (21:00 to 21:30), not at the browser's clock.
    expect(text(copy)).toContain(`· 30 min ·`)
  })

  it(`shows the status's meaning as visible text under the badge, not only as a tooltip`, () => {
    const markup = html({ run: page({ status: `failed`, endedAt: NOW }) })
    const meaning = markup.match(/data-e2e="engine-run-meaning"[^>]*>([^<]*)</)?.[1]
    expect(meaning).toBe(`Couldn't finish the issue. 2 failed attempts block the issue.`)
    expect(markup).not.toContain(`title="Couldn't finish`)
  })

  it(`names a failed weekly job without inferring a cause from a missing report (#1779)`, () => {
    const job = page({
      issue: null,
      title: null,
      name: `weekly-content-2026-W52`,
      status: `failed`,
    })
    const markup = html({ run: job })
    expect(markup.match(/<h1[^]*?<\/h1>/)?.[0]).toContain(job.name)
    expect(text(markup)).toContain(`The job failed. No cause was recorded. No retry scheduled.`)
    expect(text(markup)).not.toMatch(/attempt|finish the issue|sign-in/i)
  })

  it(`distinguishes a recorded sign-in failure from a provider refusal`, () => {
    const run = page({ issue: null, status: `limited` })
    expect(text(html({ run }))).toContain(`The provider refused the job.`)
    const auth = { ...run, signInAccount: `Work` }
    expect(text(html({ run: auth }))).toContain(`Sign-in failed for ⁨Work⁩. No retry scheduled.`)
    expect(text(html({ run: auth }))).not.toMatch(/usage limit|attempt/i)
  })

  it(`writes one line of figures: project, model, start, duration and cost`, () => {
    const figures = (run: EngineRunPage) =>
      text(html({ run }).match(/data-e2e="engine-run-figures"[^]*?<\/p>/)?.[0] ?? ``)
        .replace(/^[^>]*>/, ``).trim()
    const ended = { status: `done`, endedAt: NOW }
    expect(figures(page(ended))).toBe(`seed · opus · started 11 Nov 21:00 · 1 h · $1.25`)
    // A part with no value is left out with its separator, never drawn as a dash.
    expect(figures(page({ ...ended, model: null, costMicros: null })))
      .toBe(`seed · started 11 Nov 21:00 · 1 h`)
    // A running run's cost of $0 is no cost yet.
    expect(figures(page({ costMicros: 0 }))).not.toContain(`$`)
  })

  it(`hides the activity line once the run has ended`, () => {
    const markup = html({ run: page({ status: `done`, endedAt: NOW }) })
    expect(markup).not.toContain(`data-e2e="engine-run-activity"`)
  })

  it(`links only GitHub pull requests, any owner's, and shows any other address as text`, () => {
    const others = [
      `javascript:alert(1)`,
      `https://github.com/spy4x/seed/issues/9`,
      `https://evil.test/spy4x/seed/pull/9`,
    ]
    const prs = [`https://github.com/spy4x/seed/pull/3`, `https://github.com/acme/shop/pull/4`]
    const markup = html({
      run: page({ status: `done`, endedAt: NOW, report: { ...REPORT, prs: [...prs, ...others] } }),
    })
    for (const pr of prs) expect(hrefs(markup)).toContain(pr)
    for (const other of others) {
      expect(hrefs(markup).some((href) => href.includes(other))).toBe(false)
      expect(text(markup)).toContain(other)
    }
  })

  it(`renders the run's own words as text, never as markup`, () => {
    const markup = html({
      run: page({ report: { ...REPORT, injection: `<b>now</b>`, summary: `<img src=x>` } }),
    })
    expect(markup).not.toContain(`<b>now</b>`)
    expect(markup).not.toContain(`<img src=x>`)
    expect(markup).toContain(`&lt;b>now&lt;/b>`)
    expect(text(markup)).toContain(`The run reported an injection attempt`)
  })

  it(`links the run it picks up from to that run's page`, () => {
    const markup = html({
      run: page({
        parent: { id: `p-1`, issue: `acme/ringmaster#49`, startedAt: NOW, mode: 3 },
      }),
    })
    expect(hrefs(markup)).toContain(`/runs/p-1`)
    expect(text(markup)).toContain(`Run on #49, 11 Nov 22:00`)
  })

  it(`shows the project as text, with no link`, () => {
    const markup = html({ run: page({ project: `seed` }) })
    expect(hrefs(markup).some((href) => href.includes(`project`))).toBe(false)
    expect(text(markup)).toContain(` seed · opus · `)
  })

  it(`leaves out every empty section and every fact with no value`, () => {
    const markup = html({
      run: page({
        status: `done`,
        endedAt: NOW,
        issue: null,
        title: null,
        turns: null,
        report: { ...REPORT },
      }),
    })
    expect(headings(markup)).toEqual([`Lead run, 11 Nov 21:00`])
    expect(markup).not.toContain(`–`)
    expect(markup).not.toContain(`data-e2e="engine-run-facts"`)
    expect(markup).not.toContain(`data-e2e="engine-run-notes"`)
  })

  it(`says the report comes when the run ends while it runs, and nothing once it ended`, () => {
    const later = `The report appears when the run ends.`
    expect(text(html({ run: page() }))).toContain(`What happened ${later}`)
    const ended = text(html({ run: page({ status: `done`, endedAt: NOW }) }))
    expect(ended).not.toContain(`What happened`)
    expect(ended).not.toContain(later)
  })

  it(`orders what happened, pull requests and handoff, then the rest, the timeline, the facts`, () => {
    const markup = html({
      run: page({
        status: `parked`,
        endedAt: NOW,
        report: {
          ...REPORT,
          summary: `Did it.`,
          prs: [`https://github.com/spy4x/seed/pull/3`],
          handoff: `Next: CI.`,
          needsOwner: `Look at CI.`,
          noticed: [`A flaky test.`],
        },
        lessons: [{ at: NOW, kind: `ci`, detail: `Slow.`, minutes: null }],
        events: [{ at: NOW, kind: `note`, detail: `Started.` }],
      }),
    })
    expect(headings(markup).slice(1)).toEqual([
      `What happened`,
      `Pull requests`,
      `Handoff for the next run`,
      `What the run asked for`,
      `Noticed outside the issue`,
      `Lessons recorded`,
      `Progress notes`,
      `Facts`,
    ])
  })

  it(`offers Open pull request only once the run ended with a GitHub PR, the first of them`, () => {
    const prs = [
      `javascript:alert(1)`,
      `https://github.com/acme/seed/pull/3`,
      `https://github.com/acme/seed/pull/4`,
    ]
    const action = (over: Partial<EngineRunPage>) =>
      html({ run: page(over) }).match(/<a[^>]*data-e2e="engine-run-open-pr"[^>]*>/)?.[0] ?? null
    const ended = { status: `done`, endedAt: NOW }
    expect(action({ ...ended, report: { ...REPORT, prs } }))
      .toContain(`href="https://github.com/acme/seed/pull/3"`)
    expect(action({ report: { ...REPORT, prs } })).toBeNull()
    expect(action({ ...ended, report: { ...REPORT } })).toBeNull()
    expect(action({ ...ended, report: { ...REPORT, prs: [`https://gitlab.com/x/y/pull/1`] } }))
      .toBeNull()
  })

  it(`lists the issue's relations by kind, a blocker with whether it is open`, () => {
    const markup = text(html({
      run: page({
        links: [
          { kind: `blocked_by`, issue: `spy4x/seed#3`, open: true },
          { kind: `step_of`, issue: `acme/ringmaster#21`, open: false },
        ],
      }),
    }))
    expect(markup).toContain(`Blocked by #3 (open)`)
    expect(markup).toContain(`Step of ringmaster#21`)
    expect(markup).not.toContain(`(closed)`)
  })

  it(`shows a planning run's queue order and the relations it proposed, its own repo's by number`, () => {
    const markup = text(html({
      run: page({
        mode: 4,
        issue: null,
        repo: `acme/seed`,
        status: `done`,
        endedAt: NOW,
        report: {
          ...REPORT,
          order: [`acme/seed#7`, `acme/ts-libs#4`],
          relations: [{
            from: `acme/seed#7`,
            to: `acme/seed#2`,
            kind: `blocked_by`,
            reason: `x`,
          }],
        },
      }),
    }))
    expect(markup).toContain(`Queue order`)
    expect(markup).toContain(`#7 ts-libs#4`)
    expect(markup).toContain(`#7 blocked by #2 : x`)
    expect(markup).toContain(`Finished its work. It had no issue of its own.`)
  })

  it(`shows the timeline oldest first, with the old engine's words for its own events`, () => {
    const markup = text(html({
      run: page({
        events: [
          { at: `2026-11-11T21:10:00.000Z`, kind: `note`, detail: `Claimed #2.` },
          { at: `2026-11-11T21:20:00.000Z`, kind: `over100`, detail: `$101.20` },
          { at: `2026-11-11T21:30:00.000Z`, kind: `end`, detail: `parked (success)` },
        ],
      }),
    }))
    expect(markup.indexOf(`Claimed #2.`)).toBeLessThan(markup.indexOf(`Cost passed $100`))
    expect(markup).toContain(`Final status: Parked. Its service exited normally.`)
  })

  it(`draws the page's own words in the person's language, none of them left in English`, () => {
    const ar = createTranslator({ language: `ar`, catalogs: [{ source: app, translation: appAr }] })
    const run = page({
      stoppable: true,
      turns: 12,
      reviewRounds: 2,
      ciWaitSec: 90,
      events: [{ at: `2026-11-11T21:30:00.000Z`, kind: `over100`, detail: `$101.20` }],
      report: { ...REPORT, summary: `Fixed.`, handoff: `Next.`, prs: [] },
    })
    const markup = text(renderToString(
      <I18nContext.Provider value={ar}>
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} run={run} onStop={() => {}} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
    ))
    for (
      const key of [
        `RunPage.facts`,
        `RunPage.notes`,
        `RunPage.whatHappened`,
        `RunPage.handoff`,
        `RunPage.turns`,
        `RunPage.reviewRounds`,
        `RunPage.ciWait`,
        `RunEvent.over100`,
        `RunStop.stop`,
      ]
    ) {
      expect(markup).not.toContain(EN.t(key))
      expect(markup).toContain(ar.t(key))
    }
  })

  it(`writes the CI wait in the interface language`, () => {
    const ar = createTranslator({ language: `ar`, catalogs: [{ source: app, translation: appAr }] })
    const run = page({ ciWaitSec: 90 })
    expect(text(html({ run }))).toContain(`2 min`)
    const markup = text(renderToString(
      <I18nContext.Provider value={ar}>
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} run={run} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
    ))
    expect(markup).toContain(`2 د`)
    expect(markup).not.toContain(`2 min`)
  })

  it(`isolates the elapsed time, so an Arabic one reads whole beside an English date`, () => {
    expect(html({ run: page() })).toMatch(/<span dir="auto" data-e2e="engine-run-elapsed">/)
  })

  it(`draws a running run's timeline live, and an ended run's as a plain list`, () => {
    const events = [{ at: NOW, kind: `note`, detail: `Claimed #2.` }]
    expect(html({ run: page({ events }) })).toContain(`data-timeline-state="following"`)
    const ended = html({ run: page({ events, status: `done`, endedAt: NOW }) })
    expect(ended).not.toContain(`data-timeline-state`)
    expect(ended).toContain(`aria-label="Progress notes, oldest first"`)
  })
})

describe(`run page text`, () => {
  it(`reads an Ended detail in the page's words, and any other shape as it is`, () => {
    expect(endedLine(`failed (exit-code)`, EN)).toBe(
      `Final status: Failed. Its service exited with an error.`,
    )
    expect(endedLine(`done (unit failed without finish)`, EN)).toBe(
      `Final status: Done. Its service stopped before the run could record its result.`,
    )
    expect(endedLine(`done (?)`, EN)).toBe(`Final status: Done.`)
    expect(endedLine(`done (odd)`, EN)).toBe(`Final status: Done. Service result: odd.`)
    expect(endedLine(`free text`, EN)).toBe(`free text`)
  })

  it(`names a known event and shows an unknown kind as it is`, () => {
    expect(eventTitle(`stop-request`, EN)).toBe(`Asked to wrap up and park`)
    expect(eventTitle(`handoff-nudge`, EN)).toBe(`Asked to hand off`)
    expect(eventTitle(`push-request`, EN)).toBe(`Push requested`)
    expect(eventTitle(`push-sent`, EN)).toBe(`Push result`)
    expect(eventTitle(`toString`, EN)).toBe(`toString`)
  })

  it(`says what a status means, and nothing for an unknown one`, () => {
    expect(statusLine({ status: `done`, issue: `spy4x/seed#2` }, EN)).toBe(
      `Finished. Its pull request merged.`,
    )
    expect(statusLine({ status: `done`, issue: null }, EN)).toBe(
      `Finished its work. It had no issue of its own.`,
    )
    expect(statusLine({ status: `constructor`, issue: null }, EN)).toBe(``)
  })

  it(`marks each status with preact-ui's StatusMark, in the spec's words`, () => {
    expect(
      [`budget`, `turns`, `timeout`, `running`].map((status) => {
        const { text, status: mark } = runStatus(status, EN)
        return { text, status: mark }
      }),
    )
      .toEqual([
        { text: `Out of budget`, status: `out-of-budget` },
        { text: `Out of turns`, status: `out-of-turns` },
        { text: `Out of time`, status: `out-of-time` },
        { text: `Running`, status: `running` },
      ])
    expect(runStatus(`crashed`, EN)).toEqual({ text: `crashed`, status: `stopped` })
    expect(queueStatus(`blocked`, null, EN).status).toBe(`blocked`)
    expect(queueStatus(`queued`, `parked: slow CI`, EN).status).toBe(`parked`)
    const markup = html({ run: page({ status: `budget`, endedAt: NOW }) })
    expect(markup).toMatch(/<span aria-hidden="true" class="[^"]*text-danger[^"]*"><svg/)
    expect(text(markup)).toContain(`Out of budget`)
    expect(markup).not.toContain(`Budget cap`)
  })

  it(`falls back to the run's name when its issue has no title`, () => {
    expect(runTitle({ issue: `spy4x/seed#2`, title: null, mode: 2 }, `x`, EN)).toBe(`Run on #2`)
    expect(runTitle({ issue: null, title: null, mode: 4 }, `x`, EN)).toBe(`Planning run, x`)
  })
})

describe(`a run's formatted texts`, () => {
  const window = new Window()
  afterAll(() => window.happyDOM.close())

  /** The page's markup as elements, so a test reads tags and their text. */
  const dom = (run: Partial<EngineRunPage>) => {
    const element = window.document.createElement(`div`)
    element.innerHTML = html({ run: page(run) })
    return element
  }
  const texts = (element: ReturnType<typeof dom>, selector: string) =>
    [...element.querySelectorAll(selector)].map((found) => found.textContent)

  /** `name` in bold, the mark each text below is looked up by. */
  const bold = (name: string) => `**${name}**`
  const BLOCKS = [`summary`, `handoff`, `needsOwner`, `alert`, `goodNews`] as const

  it(`formats bold, a list and inline code in a run's summary`, () => {
    const summary = `**Fixed** it:\n\n- the \`sync\`\n- the test`
    const shown = dom({ report: { ...REPORT, summary } })
    expect(texts(shown, `strong`)).toContain(`Fixed`)
    expect(texts(shown, `li`)).toEqual(expect.arrayContaining([`the sync`, `the test`]))
    expect(texts(shown, `code`)).toEqual([`sync`])
  })

  it(`formats each report text in paragraphs, and each one-line text inline`, () => {
    const shown = dom({
      mode: RunMode.Plan,
      report: {
        ...REPORT,
        ...Object.fromEntries(BLOCKS.map((field) => [field, bold(field)])),
        noticed: [bold(`noticed`)],
        relations: [
          { from: `a/b#1`, to: `a/b#2`, kind: `blocked_by`, reason: bold(`reason`) },
        ],
      },
      lessons: [{ at: NOW, kind: `ci`, detail: bold(`lesson`), minutes: null }],
      events: [{ at: NOW, kind: `note`, detail: bold(`note`) }],
    })
    expect(texts(shown, `p > strong`).sort()).toEqual([...BLOCKS, `lesson`].sort())
    expect(texts(shown, `span > strong`).sort()).toEqual([`note`, `noticed`, `reason`])
  })

  it(`keeps every mark of the injection, the run's names and the owner's own words`, () => {
    const marked = (name: string) => `**${name}** _x_ \`y\``
    const words = [`injection`, `model`, `title`, `activity`, `kind`, `message`, `event`]
    const shown = dom({
      model: marked(`model`),
      title: marked(`title`),
      activity: marked(`activity`),
      report: { ...REPORT, injection: marked(`injection`) },
      lessons: [{ at: NOW, kind: marked(`kind`), detail: `Slow.`, minutes: null }],
      events: [{ at: NOW, kind: `odd`, detail: marked(`event`) }],
      messages: [{ ...MESSAGE, text: marked(`message`) }],
    })
    for (const word of words) expect(shown.textContent).toContain(marked(word))
    expect(shown.querySelectorAll(`strong`).length).toBe(0)
  })

  it(`shows markup and a javascript: address in a report as plain text, with no link`, () => {
    const hostile =
      `<a href="javascript:alert(1)">click</a> <img src=x onerror=alert(1)> javascript:alert(2) ` +
      `[x](javascript:alert(1))`
    const shown = dom({ report: { ...REPORT, summary: hostile, noticed: [hostile] } })
    expect(texts(shown, `p`)).toContain(hostile)
    expect(texts(shown, `li`)).toContain(hostile)
    expect(shown.querySelector(`img, a[href^="javascript"]`)).toBeNull()
    expect(texts(shown, `a`).filter((label) => label === `click` || label === `x`)).toEqual([])
  })
})

describe(`EngineRunScreen in a browser`, () => {
  const window = new Window({ url: `http://app.localhost/` })
  const own = {
    document: globalThis.document,
    FormData: globalThis.FormData,
    location: globalThis.location,
    IntersectionObserver: globalThis.IntersectionObserver,
    matchMedia: globalThis.matchMedia,
    ResizeObserver: globalThis.ResizeObserver,
    getComputedStyle: globalThis.getComputedStyle,
  }
  beforeAll(() => {
    // Preact draws into `document`; a link is routed only when it points at the page's own origin.
    // A running run's live timeline watches its end with an observer and reads reduced motion.
    // The Stop dialog locks the page's scroll, which reads the page's computed style.
    // A decision card measures its options to lay them out.
    // The message form is read with `new FormData(form)`, which only the DOM's own FormData can do.
    Object.assign(globalThis, {
      document: window.document,
      FormData: window.FormData,
      location: window.location,
      IntersectionObserver: window.IntersectionObserver,
      matchMedia: window.matchMedia.bind(window),
      ResizeObserver: window.ResizeObserver,
      getComputedStyle: window.getComputedStyle.bind(window),
    })
  })
  afterAll(async () => {
    Object.assign(globalThis, own)
    await window.happyDOM.close()
  })

  /** A plain left click, as a person makes it. */
  const click = (element: Element) =>
    element.dispatchEvent(
      new window.MouseEvent(`click`, { bubbles: true, cancelable: true }) as unknown as Event,
    )

  /** Every root a test mounted, unmounted after it whether it passed or not. */
  const mounted: Element[] = []
  afterEach(async () => {
    for (const root of mounted.splice(0)) {
      await act(() => render(null, root))
      root.remove()
    }
  })

  async function mount(props: Partial<EngineRunScreenProps>) {
    const root = document.createElement(`div`)
    document.body.append(root)
    mounted.push(root)
    await act(() =>
      render(
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} {...props} />
        </FormatContext.Provider>,
        root,
      )
    )
    return root
  }

  it(`shows the connection's error, with no raw error text, and reads again on Try again`, async () => {
    let retries = 0
    const root = await mount({ failure: `unreachable`, onRetry: () => retries++ })
    expect(root.querySelector(`[data-e2e="engine-run-error"]`)?.textContent).toBe(
      `Couldn't load this run. Check your connection, then try again.`,
    )
    const button = [...root.querySelectorAll(`button`)].find((b) => b.textContent === `Try again`)
    if (!button) throw new Error(`no Try again button`)
    expect(button.className).toContain(`min-h-11`)
    button.focus()
    expect(document.activeElement).toBe(button)
    await act(() => button.click())
    expect(retries).toBe(1)
  })

  it(`says the server refused the run, not the connection, when the read was refused`, async () => {
    const root = await mount({ failure: `refused` })
    expect(root.querySelector(`[data-e2e="engine-run-error"]`)?.textContent).toBe(
      `The server refused to show this run. Sign in again, or try again later.`,
    )
  })

  it(`stops a running run's duration at the copy's time, so it does not tick`, async () => {
    // An hour after the copy was taken: live, the run that started at 21:00 would show 2 h.
    using time = new FakeTime(Date.parse(NOW) + 3_600_000)
    const root = await mount({ run: page(), readAt: NOW })
    const figures = () => root.querySelector(`[data-e2e="engine-run-figures"]`)?.textContent ?? ``
    expect(figures()).toContain(`· 1 h ·`)
    await act(() => time.tick(120_000))
    expect(figures()).toContain(`· 1 h ·`)
    expect(figures()).not.toContain(`2 h`)
    // Unmounted under the fake clock that set its timers, before `using` restores the real one.
    await act(() => render(null, root))
  })

  /** Draws the screen again in `root` with new props, as the app does when its store changes. */
  const rerender = (root: Element, props: Partial<EngineRunScreenProps>) =>
    act(() =>
      render(
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} {...props} />
        </FormatContext.Provider>,
        root,
      )
    )

  it(`moves focus to the run's title once Try again brings the run`, async () => {
    const root = await mount({ failure: `unreachable` })
    const button = [...root.querySelectorAll(`button`)].find((b) => b.textContent === `Try again`)
    if (!button) throw new Error(`no Try again button`)
    button.focus()
    await act(() => button.click())
    await rerender(root, {})
    await rerender(root, { run: page() })
    const title = root.querySelector(`[data-e2e="engine-run-title"]`)
    expect(title?.tagName).toBe(`H1`)
    // Compared as a boolean: a failing diff of two happy-dom elements runs out of memory.
    expect(document.activeElement === title).toBe(true)
  })

  it(`leaves focus alone when the run arrives on first load`, async () => {
    const root = await mount({})
    await rerender(root, { run: page() })
    expect(document.activeElement?.tagName).toBe(`BODY`)
    expect(root.querySelector(`[data-e2e="engine-run-title"]`)?.hasAttribute(`tabindex`)).toBe(
      false,
    )
  })

  it(`follows the parent run's link and the way back through the app's router`, async () => {
    const went: string[] = []
    const root = await mount({
      run: page({ parent: { id: `p-1`, issue: null, startedAt: NOW, mode: 3 } }),
      navigate: (href) => went.push(href),
    })
    const parent = root.querySelector<HTMLAnchorElement>(`[data-e2e="engine-run-parent"]`)
    if (!parent) throw new Error(`no parent link`)
    await act(() => void click(parent))
    const back = root.querySelector<HTMLAnchorElement>(`a[href="/"]`)
    if (!back) throw new Error(`no link back`)
    await act(() => void click(back))
    expect(went).toEqual([`/runs/p-1`, `/`])
  })

  /** Presses a key as a keyboard with `code` under it would, on the focused element. */
  const press = (key: string, code: string) =>
    act(() =>
      void (document.activeElement ?? document.body).dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key,
          code,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      )
    )

  /** Records the address of every link clicked in `root`, and keeps the page where it is. */
  function clicks(root: Element): string[] {
    const went: string[] = []
    root.addEventListener(`click`, (event) => {
      const link = (event.target as Element).closest(`a`)
      if (!link) return
      event.preventDefault()
      went.push(link.getAttribute(`href`) ?? ``)
    })
    return went
  }

  const ENDED_WITH_PR = page({
    status: `done`,
    endedAt: NOW,
    report: { ...REPORT, prs: [`https://github.com/spy4x/seed/pull/3`] },
  })

  it(`opens the pull request on p and the issue on i while single keys are on`, async () => {
    const root = await mount({ run: ENDED_WITH_PR, singleKeys: true })
    const went = clicks(root)
    await press(`p`, `KeyP`)
    await press(`ш`, `KeyI`)
    expect(went).toEqual([
      `https://github.com/spy4x/seed/pull/3`,
      `https://github.com/spy4x/seed/issues/2`,
    ])
  })

  it(`binds no key while single keys are off`, async () => {
    const events = [{ at: NOW, kind: `note`, detail: `Claimed #2.` }]
    const root = await mount({ run: ENDED_WITH_PR })
    const went = clicks(root)
    await press(`p`, `KeyP`)
    await press(`i`, `KeyI`)
    expect(went).toEqual([])
    await rerender(root, { run: page({ events }) })
    await press(`.`, `Period`)
    expect(root.querySelector(`[data-timeline-state]`)?.getAttribute(`data-timeline-state`))
      .toBe(`following`)
  })

  it(`pauses and resumes following a running run's timeline on .`, async () => {
    const changes: boolean[] = []
    const root = await mount({
      run: page({ events: [{ at: NOW, kind: `note`, detail: `Claimed #2.` }] }),
      singleKeys: true,
      onFollowingChange: (following) => changes.push(following),
    })
    const state = () =>
      root.querySelector(`[data-timeline-state]`)?.getAttribute(`data-timeline-state`)
    expect(state()).toBe(`following`)
    await press(`.`, `Period`)
    expect(state()).toBe(`paused`)
    await press(`.`, `Period`)
    expect(state()).toBe(`following`)
    expect(changes).toEqual([false, true])
  })

  /** What the Stop props were called with. */
  function stopCalls() {
    const calls = { stops: [] as boolean[], dialog: [] as boolean[] }
    return {
      calls,
      props: {
        onStop: (now: boolean) => calls.stops.push(now),
        onStopDialog: (open: boolean) => calls.dialog.push(open),
      },
    }
  }

  const button = (selector: string) => {
    const found = document.querySelector<HTMLButtonElement>(`[data-e2e="${selector}"]`)
    if (!found) throw new Error(`no ${selector}`)
    return found
  }

  it(`opens the Stop dialog from Stop run, and on s only while single keys are on`, async () => {
    const { calls, props } = stopCalls()
    const root = await mount({ run: STOPPABLE, ...props })
    await act(() => void click(button(`engine-run-stop`)))
    await press(`s`, `KeyS`)
    expect(calls.dialog).toEqual([true])
    await rerender(root, { run: STOPPABLE, ...props, singleKeys: true })
    await press(`ы`, `KeyS`)
    expect(calls.dialog).toEqual([true, true])
  })

  it(`asks to wrap up, to stop now, or keeps the run going, from the dialog`, async () => {
    const { calls, props } = stopCalls()
    await mount({ run: STOPPABLE, ...props, stopDialog: true })
    const dialog = button(`engine-run-stop-dialog`)
    expect(dialog.textContent).toContain(`Stop the run on #2?`)
    expect(dialog.textContent).toContain(EN.t(`RunStop.body`))
    await act(() => void click(button(`engine-run-stop-dialog-wrap`)))
    await act(() => void click(button(`engine-run-stop-dialog-now`)))
    await act(() => void click(button(`engine-run-stop-dialog-keep`)))
    expect(button(`engine-run-stop-dialog-wrap`).textContent).toBe(`Wrap up and stop`)
    expect(button(`engine-run-stop-dialog-now`).textContent).toBe(`Stop now`)
    expect(button(`engine-run-stop-dialog-keep`).textContent).toBe(`Keep running`)
    expect(calls).toEqual({ stops: [false, true], dialog: [false] })
  })

  it(`disables the dialog's other buttons while a stop is on its way`, async () => {
    const { calls, props } = stopCalls()
    await mount({ run: STOPPABLE, ...props, stopDialog: true, stopping: `now` })
    expect(button(`engine-run-stop-dialog-now`).getAttribute(`aria-busy`)).toBe(`true`)
    expect(button(`engine-run-stop-dialog-now`).textContent).toContain(`Stopping…`)
    expect(button(`engine-run-stop-dialog-wrap`).disabled).toBe(true)
    expect(button(`engine-run-stop-dialog-keep`).disabled).toBe(true)
    await act(() => void click(button(`engine-run-stop-dialog-wrap`)))
    await act(() => void click(button(`engine-run-stop-dialog-now`)))
    expect(calls.stops).toEqual([])
  })

  it(`shows why a stop failed under the dialog's text, and keeps the dialog open`, async () => {
    const { props } = stopCalls()
    const message = `This stop can't be read. Choose to wrap up and stop, or to stop now.`
    await mount({ run: STOPPABLE, ...props, stopDialog: true, stopError: message })
    expect(button(`engine-run-stop-dialog`).contains(button(`engine-run-stop-error`))).toBe(true)
    expect(button(`engine-run-stop-error`).textContent).toContain(message)
  })

  it(`stops now from the countdown while the run wraps up`, async () => {
    const { calls, props } = stopCalls()
    const root = await mount({ run: WRAPPING, ...props, now: Date.parse(NOW) })
    await act(() => void click(button(`engine-run-stop-now`)))
    expect(calls.stops).toEqual([true])
    await rerender(root, { run: WRAPPING, ...props, now: Date.parse(NOW), stopping: `now` })
    expect(button(`engine-run-stop-now`).getAttribute(`aria-busy`)).toBe(`true`)
  })

  it(`moves focus to the countdown's Stop now once the asked stop lands, and to the title after`, async () => {
    const { props } = stopCalls()
    const root = await mount({ run: STOPPABLE, ...props })
    ;(document.activeElement as HTMLElement | null)?.blur()
    await rerender(root, { run: WRAPPING, ...props })
    expect(document.activeElement?.getAttribute(`data-e2e`)).toBe(`engine-run-stop-now`)
    const now = { askedAt: NOW, deadline: null, now: true }
    ;(document.activeElement as HTMLElement | null)?.blur()
    await rerender(root, { run: page({ stoppable: true, stop: now }), ...props })
    expect(document.activeElement?.tagName).toBe(`H1`)
  })

  it(`answers a decision in place, through the answer callback, with no panel`, async () => {
    const answers: [string, NowAnswer][] = []
    const root = await mount({
      run: page({ needsYou: [DECISION] }),
      onAnswer: (row, answer) => answers.push([row.title, answer]),
    })
    const section = root.querySelector(`[data-e2e="engine-run-needs-you"]`)!
    expect(section.querySelector(`h3`)?.textContent).toBe(`Ship v2?`)
    expect(root.querySelector(`dialog`)).toBeNull()
    const option = [...section.querySelectorAll(`button`)]
      .find((button) => button.textContent?.includes(`Wait a week`))!
    await act(() => void click(option))
    expect(answers).toEqual([[`Ship v2?`, { option: 1 }]])
  })

  it(`shows two rows' answers pending at once, each in its own card`, async () => {
    const pending = (row: WaitingRow) => ({ row, pending: true, error: null })
    const root = await mount({
      run: page({ needsYou: [DECISION, SECOND] }),
      onAnswer: () => {},
      answering: new Map([[DECISION.askId!, pending(DECISION)], [SECOND.askId!, pending(SECOND)]]),
    })
    const cards = [...root.querySelectorAll(`[data-e2e="engine-run-ask"]`)]
    expect(cards.length).toBe(2)
    for (const card of cards) {
      expect(card.querySelector(`[aria-busy="true"], button[disabled]`)).not.toBeNull()
    }
  })

  it(`shows the failed answer's reason in its row`, async () => {
    const key = DECISION.askId!
    const root = await mount({
      run: page({ needsYou: [DECISION] }),
      onAnswer: () => {},
      answering: new Map([[key, {
        row: DECISION,
        pending: false,
        error: `Couldn't save the answer.`,
      }]]),
    })
    expect(root.querySelector(`[data-e2e="now-answer-error"]`)?.textContent)
      .toBe(`Couldn't save the answer.`)
    await rerender(root, {
      run: page({ needsYou: [DECISION] }),
      onAnswer: () => {},
      answering: new Map([[key, { row: DECISION, pending: true, error: null }]]),
    })
    expect(root.querySelector(`[data-e2e="now-answer-error"]`)).toBeNull()
    expect(
      root.querySelector(
        `[data-e2e="engine-run-ask"] [aria-busy="true"], [data-e2e="engine-run-ask"] button[disabled]`,
      ),
    ).not.toBeNull()
  })

  it(`takes a row's number keys only while focus is in that row`, async () => {
    const answers: [string, NowAnswer][] = []
    const root = await mount({
      run: page({ needsYou: [DECISION, SECOND] }),
      singleKeys: true,
      onAnswer: (row, answer) => answers.push([row.title, answer]),
    })
    await press(`1`, `Digit1`)
    expect(answers).toEqual([])
    const headings = root.querySelectorAll<HTMLElement>(`[data-e2e="engine-run-ask"] h3`)
    await act(() => headings[1].focus())
    await press(`2`, `Digit2`)
    expect(answers).toEqual([[`Go left?`, { option: 1 }]])
    await act(() => headings[0].focus())
    await press(`1`, `Digit1`)
    expect(answers).toEqual([[`Go left?`, { option: 1 }], [`Ship v2?`, { option: 0 }]])
  })

  /** The button in `root` whose text holds `text`. */
  const buttonWith = (root: Element, text: string) => {
    const found = [...root.querySelectorAll(`button`)].find((b) => b.textContent?.includes(text))
    if (!found) throw new Error(`no button "${text}"`)
    return found
  }

  it(`keeps each button of a row mounted and focused once focus lands on it`, async () => {
    const root = await mount({
      run: page({ needsYou: [DECISION, ACTION] }),
      singleKeys: true,
      onAnswer: () => {},
    })
    for (const text of [`Ship today`, `Wait a week`, `Add a note`, `Mark done`]) {
      const target = buttonWith(root, text)
      await act(() => target.focus())
      // Compared as booleans: a failing diff of two happy-dom elements runs out of memory.
      expect(target.isConnected).toBe(true)
      expect(document.activeElement === target).toBe(true)
    }
  })

  it(`answers on a first click of an option, on a page just opened`, async () => {
    const answers: NowAnswer[] = []
    const root = await mount({
      run: page({ needsYou: [DECISION] }),
      singleKeys: true,
      onAnswer: (_row, answer) => answers.push(answer),
    })
    const option = buttonWith(root, `Wait a week`)
    // A mouse press focuses the button before its click lands.
    await act(() => option.focus())
    expect(option.isConnected).toBe(true)
    await act(() => void click(option))
    expect(answers).toEqual([{ option: 1 }])
  })

  it(`marks done on a first click of Mark done, on a page just opened`, async () => {
    const answers: NowAnswer[] = []
    const root = await mount({
      run: page({ needsYou: [ACTION] }),
      singleKeys: true,
      onAnswer: (_row, answer) => answers.push(answer),
    })
    const done = buttonWith(root, `Mark done`)
    await act(() => done.focus())
    expect(done.isConnected).toBe(true)
    await act(() => void click(done))
    expect(answers).toEqual([{}])
  })

  it(`moves focus to the first waiting question from Answer in the header`, async () => {
    await mount({ run: page({ needsYou: [DECISION] }), onAnswer: () => {} })
    await act(() => void click(button(`engine-run-answer`)))
    expect(document.activeElement?.textContent).toBe(`Ship v2?`)
    expect(document.activeElement?.closest(`[data-e2e="engine-run-ask"]`)).not.toBeNull()
  })

  it(`moves focus to the section's heading once the focused row is answered`, async () => {
    const root = await mount({ run: page({ needsYou: [DECISION] }), onAnswer: () => {} })
    await act(() => root.querySelector<HTMLElement>(`[data-e2e="engine-run-ask"] h3`)!.focus())
    await rerender(root, {
      run: page({ needsYou: [{ ...DECISION, answer: ANSWER }] }),
      onAnswer: () => {},
    })
    expect(document.activeElement?.tagName).toBe(`H2`)
    expect(document.activeElement?.textContent).toBe(`Needs you`)
  })

  it(`opens the previous run on [ and the next on ]`, async () => {
    const went: string[] = []
    const props = { singleKeys: true, navigate: (href: string) => went.push(href) }
    await mount({ run: page({ previousId: `older`, nextId: `newer` }), ...props })
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(went).toEqual([`/runs/older`, `/runs/newer`])
  })

  it(`does nothing on [ or ] at either end of the runs`, async () => {
    const went: string[] = []
    const props = { singleKeys: true, navigate: (href: string) => went.push(href) }
    const root = await mount({ run: page(), ...props })
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(went).toEqual([])
    // Nor while single-key shortcuts are off.
    await rerender(root, {
      run: page({ previousId: `older`, nextId: `newer` }),
      navigate: props.navigate,
    })
    await press(`[`, `BracketLeft`)
    expect(went).toEqual([])
  })

  it(`makes Stop run, then Answer, then Open pull request the primary action, the rest in More actions`, async () => {
    /** The header's primary action sits in its action slot, beside the More actions menu. */
    const primary = async (over: Partial<EngineRunPage>) => {
      const root = await mount({ run: page(over), onAnswer: () => {}, onStop: () => {} })
      const slot = root.querySelector(`[data-e2e="page-header"] > div:last-child`)
      const found = [...slot?.children ?? []].map((el) => el.getAttribute(`data-e2e`))
        .filter((id) => id?.startsWith(`engine-run-`) && id !== `engine-run-menu`)
      const trigger = root.querySelector<HTMLElement>(`button[aria-label="More actions"]`)
      if (trigger) await act(() => void click(trigger))
      const items = [`engine-run-stop`, `engine-run-answer`, `engine-run-open-pr`]
        .filter((id) => !found.includes(id) && root.querySelector(`[data-e2e="${id}"]`) !== null)
      await act(() => render(null, root))
      return { found, items }
    }
    const prs = [`https://github.com/spy4x/seed/pull/3`]
    const ended = { status: `done`, endedAt: NOW, report: { ...REPORT, prs } }
    // A running run has no pull request to open yet, so Stop run only ever outranks Answer.
    expect(await primary({ stoppable: true, needsYou: [DECISION] }))
      .toEqual({ found: [`engine-run-stop`], items: [`engine-run-answer`] })
    expect(await primary({ ...ended, needsYou: [DECISION] }))
      .toEqual({ found: [`engine-run-answer`], items: [`engine-run-open-pr`] })
    expect(await primary(ended)).toEqual({ found: [`engine-run-open-pr`], items: [] })
    // A row that is no decision, or a decision already answered, makes no Answer.
    expect((await primary({ ...ended, needsYou: [ACTION, { ...DECISION, answer: ANSWER }] })).found)
      .toEqual([`engine-run-open-pr`])
  })

  it(`draws Give instructions, Answer and Ask about this run with an icon each, not one shared`, () => {
    const ended = { status: `done`, endedAt: NOW }
    /** The icon of the header's primary action `id`, from the first `<svg` after its hook. */
    const icon = (id: string, props: Partial<EngineRunScreenProps>) =>
      html(props).split(`data-e2e="${id}"`)[1]?.match(/<svg.*?<\/svg>/s)?.[0]
    const icons = [
      icon(`engine-run-message`, { run: STOPPABLE, onMessage: () => {}, onMessageOpen: () => {} }),
      icon(`engine-run-answer`, {
        run: page({ ...ended, needsYou: [DECISION] }),
        onAnswer: () => {},
      }),
      icon(`engine-run-chat`, { run: page(ended), askHref: `/chat` }),
    ]
    expect(icons.every((svg) => svg !== undefined)).toBe(true)
    expect(new Set(icons).size).toBe(3)
  })

  /** The message props, recording every call, with the form open or closed. */
  function messageCalls(over: Partial<EngineRunScreenProps> = {}) {
    const calls = { sent: [] as string[], open: [] as boolean[], drafts: [] as string[] }
    const props: Partial<EngineRunScreenProps> = {
      onMessage: (text) => calls.sent.push(text),
      onMessageOpen: (open) => calls.open.push(open),
      onMessageDraft: (text) => calls.drafts.push(text),
      ...over,
    }
    return { calls, props }
  }

  const field = () => document.getElementById(`run-message`) as HTMLTextAreaElement | null

  it(`makes the message the primary action and puts Stop run in More actions, still on s`, async () => {
    const stops = stopCalls()
    const { calls, props } = messageCalls()
    const root = await mount({ run: STOPPABLE, ...stops.props, ...props, singleKeys: true })
    const slot = root.querySelector(`[data-e2e="page-header"] > div:last-child`)!
    expect(slot.querySelector(`[data-e2e="engine-run-message"]`)?.textContent).toContain(
      `Give instructions`,
    )
    expect(slot.querySelector(`:scope > [data-e2e="engine-run-stop"]`)).toBeNull()
    await press(`s`, `KeyS`)
    expect(stops.calls.dialog).toEqual([true])
    await press(`m`, `KeyM`)
    expect(calls.open).toEqual([true])
  })

  it(`opens the message form with focus in it, and the button focuses it again once open`, async () => {
    const { props } = messageCalls({ messageOpen: true })
    await mount({ run: STOPPABLE, ...props })
    expect(document.activeElement === field()).toBe(true)
    field()!.blur()
    await act(() => void click(button(`engine-run-message`)))
    expect(document.activeElement === field()).toBe(true)
  })

  it(`sends the trimmed text, and refuses an empty one with the field's error`, async () => {
    const { calls, props } = messageCalls({ messageOpen: true })
    const root = await mount({ run: STOPPABLE, ...props, messageDraft: `   ` })
    const submit = () =>
      act(async () => {
        field()!.closest(`form`)!.dispatchEvent(
          new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
        )
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    await submit()
    expect(calls.sent).toEqual([])
    expect(root.textContent).toContain(`Write your instructions first.`)
    expect(document.activeElement === field()).toBe(true)
    await rerender(root, { run: STOPPABLE, ...props, messageDraft: `  Skip the docs step  ` })
    await submit()
    expect(calls.sent).toEqual([`Skip the docs step`])
  })

  it(`keeps m, s and . to the text while focus is in the message`, async () => {
    const stops = stopCalls()
    const changes: boolean[] = []
    const { calls, props } = messageCalls({ messageOpen: true })
    await mount({
      run: page({ stoppable: true, events: [{ at: NOW, kind: `note`, detail: `Claimed #2.` }] }),
      ...stops.props,
      ...props,
      singleKeys: true,
      onFollowingChange: (following) => changes.push(following),
    })
    expect(document.activeElement === field()).toBe(true)
    await press(`m`, `KeyM`)
    await press(`s`, `KeyS`)
    await press(`.`, `Period`)
    expect([calls.open, stops.calls.dialog, changes]).toEqual([[], [], []])
  })

  it(`says Sending… and refuses a second send while the message is on its way`, async () => {
    const { calls, props } = messageCalls({ messageOpen: true, messaging: true })
    await mount({ run: STOPPABLE, ...props, messageDraft: `Hold on` })
    expect(button(`engine-run-message-send`).textContent).toBe(`Sending…`)
    expect(button(`engine-run-message-send`).closest(`fieldset`)?.disabled).toBe(true)
    await act(() => void field()!.closest(`form`)!.requestSubmit())
    expect(calls.sent).toEqual([])
  })

  it(`gives focus back to the cleared field once a send lands`, async () => {
    const { props } = messageCalls({ messageOpen: true, messaging: true })
    const root = await mount({ run: STOPPABLE, ...props, messageDraft: `Hold on` })
    // The disabled form lost focus while the text was on its way.
    field()!.blur()
    expect(document.activeElement === field()).toBe(false)
    await rerender(root, { run: STOPPABLE, ...props, messaging: false, messageDraft: `` })
    expect(field()!.value).toBe(``)
    expect(document.activeElement === field()).toBe(true)
  })

  it(`shows why the send failed under the form, takes focus there, and keeps the draft`, async () => {
    const { props } = messageCalls({ messageOpen: true, messageDraft: `Hold on` })
    const root = await mount({ run: STOPPABLE, ...props })
    await rerender(root, { run: STOPPABLE, ...props, messageError: `The run ended.` })
    const error = button(`engine-run-message-error`)
    expect(error.textContent).toContain(`The run ended.`)
    expect(error.contains(document.activeElement)).toBe(true)
    expect(field()!.value).toBe(`Hold on`)
  })

  it(`offers Copy next to the error of a send refused because the run ended, and only then`, async () => {
    const copied: string[] = []
    const { props } = messageCalls({ messageOpen: true, messageDraft: ` Hold on ` })
    const ended = {
      run: STOPPABLE,
      ...props,
      messageError: EN.t(`RunMessage.ended`),
      onCopyDraft: (t: string) => copied.push(t),
    }
    const root = await mount({ ...ended, messageEnded: false })
    expect(document.querySelector(`[data-e2e="engine-run-message-error-copy"]`)).toBe(null)
    await rerender(root, { ...ended, messageEnded: true })
    const copy = button(`engine-run-message-error-copy`)
    // The error and its Copy sit together under the form, and the draft stays in the field.
    expect(copy.parentElement?.contains(button(`engine-run-message-error`))).toBe(true)
    expect(copy.textContent).toBe(`Copy instructions`)
    expect(field()!.value).toBe(` Hold on `)
    await act(() => void click(copy))
    expect(copied).toEqual([`Hold on`])
  })

  it(`scrolls the whole message form, Send included, into view when it opens and on m`, async () => {
    const scrolled: { tag: string; block?: string }[] = []
    const proto = window.HTMLElement.prototype as unknown as {
      scrollIntoView: (options?: { block?: string }) => void
    }
    const original = proto.scrollIntoView
    proto.scrollIntoView = function (this: Element, options?: { block?: string }) {
      scrolled.push({ tag: this.tagName, block: options?.block })
    }
    try {
      const { props } = messageCalls({ messageOpen: true })
      await mount({ run: STOPPABLE, ...props })
      await act(() => void click(button(`engine-run-message`)))
      expect(scrolled).toEqual([{ tag: `FORM`, block: `end` }, { tag: `FORM`, block: `end` }])
      expect(field()!.form?.contains(button(`engine-run-message-send`))).toBe(true)
    } finally {
      proto.scrollIntoView = original
    }
  })

  it(`gives the draft back to copy once the run ends under the form, with focus on it`, async () => {
    const copied: string[] = []
    const { props } = messageCalls({ messageOpen: true, messageDraft: ` Hold **on** ` })
    const root = await mount({ run: STOPPABLE, ...props, onCopyDraft: (t) => copied.push(t) })
    field()!.blur()
    await rerender(root, {
      run: { ...STOPPABLE, status: `done`, stoppable: false, endedAt: NOW },
      ...props,
      onCopyDraft: (t) => copied.push(t),
    })
    expect(field() === null).toBe(true)
    const notice = button(`engine-run-message-ended`)
    expect(document.activeElement === notice).toBe(true)
    expect(notice.textContent).toContain(`The run ended before you sent this.`)
    expect(notice.textContent).toContain(`Hold **on**`)
    await act(() => void click(button(`engine-run-message-copy`)))
    expect(copied).toEqual([`Hold **on**`])
  })

  it(`says the message was sent, then delivered, in the form's live region`, async () => {
    const { props } = messageCalls({ messageOpen: true })
    const live = () =>
      document.querySelector(`[data-e2e="engine-run-message-form"] p.sr-only[aria-live]`)
    const root = await mount({ run: STOPPABLE, ...props, messaging: true })
    await rerender(root, { run: STOPPABLE, ...props, messaging: false })
    expect(live()?.textContent).toBe(`Instructions sent.`)
    const sent: RunMessage = { ...MESSAGE, deliveredAt: null }
    await rerender(root, { run: { ...STOPPABLE, messages: [sent] }, ...props })
    expect(live()?.textContent).toBe(`Instructions sent.`)
    await rerender(root, { run: { ...STOPPABLE, messages: [MESSAGE] }, ...props })
    expect(live()?.textContent).toBe(`The agent read them.`)
  })

  it(`never says "Instructions sent." in the form's live region after a failed send`, async () => {
    const { props } = messageCalls({ messageOpen: true, messageDraft: `Hold on` })
    const live = () =>
      document.querySelector(`[data-e2e="engine-run-message-form"] p.sr-only[aria-live]`)
    const root = await mount({ run: STOPPABLE, ...props, messaging: true })
    await rerender(root, {
      run: STOPPABLE,
      ...props,
      messaging: false,
      messageError: `The run ended.`,
    })
    expect(live()?.textContent).toBe(``)
  })

  it(`leaves focus on the error, not the field, when a send ends with an error`, async () => {
    const { props } = messageCalls({ messageOpen: true, messageDraft: `Hold on` })
    const root = await mount({ run: STOPPABLE, ...props, messaging: true })
    // The disabled form lost focus while the text was on its way.
    field()!.blur()
    await rerender(root, {
      run: STOPPABLE,
      ...props,
      messaging: false,
      messageError: `The run ended.`,
    })
    expect(document.activeElement === field()).toBe(false)
    expect(button(`engine-run-message-error`).contains(document.activeElement)).toBe(true)
  })

  it(`gives the field the message limit as its native maxlength`, async () => {
    const { props } = messageCalls({ messageOpen: true, messageDraft: `Hold on` })
    await mount({ run: STOPPABLE, ...props })
    expect(field()!.maxLength).toBe(RUN_MESSAGE_MAX)
  })

  it(`keeps the native limit at the message limit when whitespace surrounds the text`, async () => {
    // A limit grown by the whitespace would let text typed after it pass the server's limit.
    const { props } = messageCalls({ messageOpen: true, messageDraft: `  Hold on \n` })
    await mount({ run: STOPPABLE, ...props })
    expect(field()!.maxLength).toBe(RUN_MESSAGE_MAX)
  })
})

/** A message the owner sent the run, delivered a minute later. */
const MESSAGE: RunMessage = {
  id: `01a1cd00-0000-7000-8000-0000000000f1`,
  text: `Skip the docs step`,
  sentAt: `2026-11-11T21:30:00.000Z`,
  deliveredAt: `2026-11-11T21:31:00.000Z`,
}

describe(`messaging a run`, () => {
  const message = { onMessage: () => {}, onMessageOpen: () => {} }

  it(`offers the message action only on a running new-engine run, and never without onMessage`, () => {
    expect(html({ run: STOPPABLE, ...message })).toContain(`data-e2e="engine-run-message"`)
    // Asked to wrap up, the run still reads its messages until it parks.
    expect(html({ run: WRAPPING, ...message })).toContain(`data-e2e="engine-run-message"`)
    const ended = page({ stoppable: true, status: `done`, endedAt: NOW })
    expect(html({ run: ended, ...message })).not.toContain(`engine-run-message`)
    // A mirror run of the old engine is never stoppable, and takes no message either.
    expect(html({ run: page(), ...message })).not.toContain(`engine-run-message`)
    // The admin panel's page, and a person below administrator, take no onMessage.
    expect(html({ run: STOPPABLE, messageOpen: true })).not.toContain(`engine-run-message`)
  })

  it(`names the action "Give instructions" for a lead and for any other run`, () => {
    expect(text(html({ run: STOPPABLE, ...message }))).toContain(`Give instructions`)
    const worker = page({ stoppable: true, mode: 2 })
    expect(text(html({ run: worker, ...message }))).toContain(`Give instructions`)
  })

  it(`draws the form only once it is opened, inside Progress notes`, () => {
    expect(html({ run: STOPPABLE, ...message })).not.toContain(`engine-run-message-form`)
    const markup = html({ run: STOPPABLE, ...message, messageOpen: true })
    const notes = markup.match(/data-e2e="engine-run-notes"[^]*?data-e2e="engine-run-facts"/)?.[0]
    expect(notes).toContain(`data-e2e="engine-run-message-form"`)
    expect(text(markup)).toContain(`The agent reads them after its next tool call.`)
  })

  it(`merges the messages into the timeline by time, each saying whether it reached the run`, () => {
    const waiting = { ...MESSAGE, id: `01a1cd00-0000-7000-8000-0000000000f2`, deliveredAt: null }
    const events = [
      { at: `2026-11-11T21:10:00.000Z`, kind: `note`, detail: `Claimed #2.` },
      { at: `2026-11-11T21:40:00.000Z`, kind: `note`, detail: `Opened the PR.` },
    ]
    const run = page({ stoppable: true, events, messages: [MESSAGE, waiting] })
    const markup = html({ run, ...message })
    expect(markup).toContain(`aria-label="Progress notes and your instructions, oldest first"`)
    const notes = text(markup)
    const order = [`Claimed #2.`, `Skip the docs step`, `Opened the PR.`].map((s) =>
      notes.indexOf(s)
    )
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(notes).toContain(`Read by the agent 21:31`)
    expect(notes).toContain(`Waiting for the agent to read them`)
    const ended = page({ status: `done`, endedAt: NOW, messages: [waiting] })
    expect(text(html({ run: ended }))).toContain(`Not read: the run ended first`)
  })

  it(`renders a message's text as text, never as markup`, () => {
    const hostile = { ...MESSAGE, text: `<img src=x onerror=alert(1)> **bold**` }
    const markup = html({ run: page({ messages: [hostile] }) })
    expect(markup).not.toContain(`<img src=x`)
    expect(markup).toContain(`&lt;img src=x onerror=alert(1)>`)
  })
})

/** A decision of the run that waits on the owner. */
const DECISION: WaitingRow = {
  project: `seed`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `spy4x/seed#2`,
  runId: `01a1cd00-0000-7000-8000-000000000001`,
  reason: ``,
  options: [{ label: `Ship today`, detail: `CI is green` }, { label: `Wait a week`, detail: `` }],
  context: `One flaky test`,
  since: `2026-11-11T21:30:00.000Z`,
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-0000000000d1`,
  answer: null,
}

/** A second decision of the run, waiting next to {@link DECISION}. */
const SECOND: WaitingRow = {
  ...DECISION,
  title: `Go left?`,
  options: [{ label: `Left`, detail: `` }, { label: `Right`, detail: `` }],
  askId: `01900000-0000-7000-8000-0000000000d3`,
}

/** An action of the run, which Mark done answers. */
const ACTION: WaitingRow = {
  ...DECISION,
  kind: `action`,
  title: `Rotate the key`,
  reason: `Needs your hand.`,
  options: [],
  context: ``,
  askId: `01900000-0000-7000-8000-0000000000d2`,
}

const ANSWER = {
  id: `01900000-0000-7000-8000-0000000000e1`,
  kind: `answer` as const,
  option: `Ship today`,
  note: null,
  at: `2026-11-11T21:45:00.000Z`,
}

describe(`a run's "Needs you"`, () => {
  const answer = { onAnswer: () => {} }

  it(`shows only when the run has rows`, () => {
    expect(html({ run: page(), ...answer })).not.toContain(`engine-run-needs-you`)
    expect(html({ run: page({ needsYou: [ACTION] }), ...answer })).toContain(`engine-run-needs-you`)
  })

  it(`never shows on a page that cannot answer, as the admin panel's`, () => {
    // The admin panel's page takes no onAnswer.
    expect(html({ run: page({ needsYou: [ACTION] }) })).not.toContain(`engine-run-needs-you`)
  })

  it(`sits after the status and before what happened`, () => {
    const report = { ...REPORT, summary: `Fixed it.` }
    const markup = html({ run: page({ needsYou: [ACTION], report }), ...answer })
    const status = markup.indexOf(`data-e2e="engine-run-status"`)
    const needs = markup.indexOf(`data-e2e="engine-run-needs-you"`)
    expect(status).toBeGreaterThan(-1)
    expect(needs).toBeGreaterThan(status)
    expect(text(markup).indexOf(`What happened`)).toBeGreaterThan(
      text(markup).indexOf(`Rotate the key`),
    )
  })

  it(`offers Mark done on a row that is no decision`, () => {
    const markup = html({ run: page({ needsYou: [ACTION, DECISION] }), ...answer })
    expect(text(markup)).toContain(`Mark done`)
    expect(markup).not.toContain(`aria-pressed="true"`)
    expect(markup).not.toContain(`aria-checked="true"`)
  })

  it(`names the date of an answer given on another day`, () => {
    using _time = new FakeTime(`2026-11-12T08:00:00.000Z`)
    const markup = html({
      run: page({ needsYou: [{ ...DECISION, answer: ANSWER }] }),
      ...answer,
    })
    expect(text(markup)).toContain(`Answered: Ship today · 11 Nov 2026, 21:45`)
  })

  it(`reads an answered row as "Answered: {option} · time"`, () => {
    using _time = new FakeTime(NOW)
    const markup = html({
      run: page({ needsYou: [{ ...DECISION, answer: ANSWER }, ACTION] }),
      ...answer,
    })
    const line = markup.match(/<p[^>]*data-e2e="engine-run-answered"[^]*?<\/p>/)?.[0] ?? ``
    expect(text(line)).toContain(`Ship v2?`)
    expect(text(line)).toContain(`Answered: Ship today · 21:45`)
    expect(markup.indexOf(`engine-run-answered`)).toBeGreaterThan(markup.indexOf(`Rotate the key`))
  })
})

const WRAPPING_STOP = {
  askedAt: `2026-11-11T21:58:00.000Z`,
  deadline: `2026-11-11T22:08:00.000Z`,
  now: false,
}
const STOPPABLE = page({ stoppable: true })
const WRAPPING = page({ stoppable: true, stop: WRAPPING_STOP })

describe(`stopping a run`, () => {
  const stop = { onStop: () => {}, onStopDialog: () => {} }

  it(`offers Stop run as the page's action only while the run goes and no stop was asked`, () => {
    expect(html({ run: STOPPABLE, ...stop })).toContain(`data-e2e="engine-run-stop"`)
    expect(html({ run: page({ stoppable: false }), ...stop })).not.toContain(`engine-run-stop`)
    expect(html({ run: WRAPPING, ...stop })).not.toContain(`data-e2e="engine-run-stop"`)
    const now = page({ stoppable: true, stop: { askedAt: NOW, deadline: null, now: true } })
    expect(html({ run: now, ...stop })).not.toContain(`engine-run-stop`)
    // The admin panel's page takes no onStop and offers no stop.
    expect(html({ run: STOPPABLE })).not.toContain(`engine-run-stop`)
  })

  it(`shows when the wrap-up was asked, when it ends by itself, and the time left`, () => {
    const markup = text(html({ run: WRAPPING, ...stop, now: Date.parse(NOW) }))
    expect(markup).toContain(`Asked to wrap up at 21:58. It stops by itself by 22:08.`)
    expect(markup).toContain(`Time left: 08:00`)
  })

  it(`counts down to 00:00 at the deadline and stays there past it, never below`, () => {
    const at = (iso: string) => text(html({ run: WRAPPING, ...stop, now: Date.parse(iso) }))
    expect(at(`2026-11-11T22:07:59.000Z`)).toContain(`Time left: 00:01`)
    expect(at(WRAPPING_STOP.deadline)).toContain(`Time left: 00:00`)
    expect(at(`2026-11-11T22:30:00.000Z`)).toContain(`Time left: 00:00`)
  })

  it(`keeps the ticking time out of any live region`, () => {
    const markup = html({ run: WRAPPING, ...stop, now: Date.parse(NOW) })
    const notice = /<div[^>]*data-e2e="engine-run-wrapping-up"[^>]*>/.exec(markup)?.[0] ?? ``
    expect(notice).not.toBe(``)
    expect(notice).not.toMatch(/aria-live|role="(status|alert)"/)
  })

  it(`shows no countdown once the run ended, whatever stop it had`, () => {
    const ended = page({ status: `stopped`, stoppable: false, stop: WRAPPING_STOP })
    expect(html({ run: ended, ...stop })).not.toContain(`engine-run-wrapping-up`)
  })

  it(`names the run by its issue, or "this run" when it has none`, () => {
    expect(stopTitle({ issue: `spy4x/seed#312` }, EN)).toBe(`Stop the run on #312?`)
    expect(stopTitle({ issue: null }, EN)).toBe(`Stop this run?`)
    expect(stopAsked({ issue: `spy4x/seed#312` }, `14:42`, EN)).toBe(
      `Asked to wrap up. The run on #312 pushes its work and parks by 14:42.`,
    )
    expect(stopAsked({ issue: null }, `14:42`, EN)).toBe(
      `Asked to wrap up. This run pushes its work and parks by 14:42.`,
    )
  })
})

describe(`run status and mode words in the person's language`, () => {
  /** The run page in Arabic, with the catalogs the SPA loads: preact-ui's and the app's. */
  const arabic = (run: EngineRunPage, online = true) =>
    text(renderToString(
      <I18nContext.Provider value={ARABIC}>
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} run={run} online={online} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
    ))
  const events = [{ at: NOW, kind: `note`, detail: `Claimed #2.` }]

  it(`says offline in Arabic that the run shown is a copy, with the time in the sentence`, () => {
    using _time = new FakeTime(NOW)
    const markup = arabic(page({ events }), false)
    // The translator isolates the time in a right-to-left sentence, so build the sentence with it.
    expect(markup).toContain(ARABIC.t(`OfflineCopy.run`, { time: `22:00` }))
    expect(markup).not.toContain(`Not live`)
  })

  it(`shows a running Write run's status, line, name and live timeline in Arabic`, () => {
    const markup = arabic(page({ mode: RunMode.Write, issue: null, title: null, events }))
    for (
      const key of [
        `RunStatus.running`,
        `RunStatus.runningLine`,
        `RunName.write`,
        `Timeline.following`,
        `Timeline.pause`,
      ]
    ) {
      expect(markup).not.toContain(ENGLISH.t(key))
      expect(markup).toContain(ARABIC.t(key))
    }
    // The translator isolates each value in a right-to-left sentence, so build the line with it.
    expect(markup).toContain(
      ARABIC.t(`RunName.at`, { name: ARABIC.t(`RunName.write`), when: `11 Nov 21:00` }),
    )
  })

  it(`keeps the English words on the English page`, () => {
    const markup = text(
      html({ run: page({ mode: RunMode.Write, issue: null, title: null, events }) }),
    )
    expect(markup).toContain(`Write run, 11 Nov 21:00`)
    expect(markup).toContain(`Running Working now. New notes appear as they come in.`)
    expect(markup).toContain(`Following`)
    expect(markup).toContain(`Pause`)
  })

  it(`gives a done run with no issue its own line, in Arabic too`, () => {
    expect(statusLine({ status: `done`, issue: null }, ARABIC)).toBe(
      ARABIC.t(`RunStatus.doneNoIssueLine`),
    )
    expect(statusLine({ status: `done`, issue: `spy4x/seed#2` }, ARABIC)).toBe(
      ARABIC.t(`RunStatus.doneLine`),
    )
  })

  it(`shows an unknown status as its own word, with no line, in any language`, () => {
    expect(runStatus(`crashed`, ARABIC)).toEqual({ text: `crashed`, status: `stopped` })
    expect(runStatus(`constructor`, ARABIC).text).toBe(`constructor`)
  })

  it(`names a run by its issue or by its mode and start, and an unknown mode "Agent run"`, () => {
    expect(runTitle({ issue: `spy4x/seed#2`, title: null, mode: 2 }, `x`, EN)).toBe(`Run on #2`)
    expect(runTitle({ issue: `spy4x/seed#2`, title: `Fix`, mode: 2 }, `x`, EN)).toBe(`#2 Fix`)
    expect(runTitle({ issue: null, title: null, mode: 4 }, `x`, EN)).toBe(`Planning run, x`)
    expect(runNameAt({ issue: `spy4x/seed#2` }, `x`, EN)).toBe(`Run on #2, x`)
    expect(runNameAt({ issue: null }, `x`, EN)).toBe(`Lead run, x`)
    expect(modeName(99 as RunMode, EN)).toBe(`Agent run`)
    expect(runNameAt({ issue: `spy4x/seed#2` }, `x`, ARABIC)).toBe(
      ARABIC.t(`RunName.at`, { name: ARABIC.t(`RunName.onIssue`, { issue: `#2` }), when: `x` }),
    )
    expect(modeName(RunMode.Plan, ARABIC)).toBe(ARABIC.t(`RunName.plan`))
  })

  /** The run page's "Needs you" card in `translator`, as an element `englishLeft` can walk. */
  const needsYou = (translator: typeof ARABIC, rows: WaitingRow[]) => {
    const { document } = new Window()
    document.body.innerHTML = renderToString(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <EngineRunScreen {...PROPS} run={page({ needsYou: rows })} onAnswer={() => {}} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
    )
    return document.querySelector(`[data-e2e="engine-run-needs-you"]`) as unknown as Element
  }

  it(`leaves no English word in the "Needs you" card in en-XA but the rows' data`, () => {
    const card = needsYou(PSEUDO, [{ ...DECISION, answer: ANSWER }, ACTION, SECOND])
    expect(
      englishLeft(
        card,
        [
          ...[DECISION, ACTION, SECOND].flatMap((row) => [row.title, row.context, row.reason]),
          ...[DECISION, SECOND].flatMap((row) => row.options.flatMap((o) => [o.label, o.detail])),
          `seed`,
          `#2`,
          `21:45`,
          // Durations stay English until spy4x/ringmaster#539.
          /\b\d+ (min|h|d)\b/g,
        ].filter((value) => value !== ``),
      ),
    ).toEqual([])
  })

  it(`reads an answered row and an ask's badge in Arabic`, () => {
    using _time = new FakeTime(NOW)
    const card = needsYou(ARABIC, [{ ...DECISION, answer: ANSWER }, ACTION])
    const answered = card.querySelector(`[data-e2e="engine-run-answered"]`)?.textContent ?? ``
    expect(answered).toContain(
      ARABIC.t(`AnswerPanel.answered`, { answer: `Ship today`, time: `21:45` }),
    )
    expect(answered).toContain(ARABIC.t(`WaitingKind.decision`))
    expect(card.textContent).toContain(ARABIC.t(`WaitingKind.action`))
    expect(card.textContent).not.toContain(`Answered`)
  })

  it(`shows in English the same words the server's search matches`, () => {
    for (const status of RUN_STATUSES) {
      expect(runStatus(status, ENGLISH).text).toBe(runStatusWords(status))
    }
    for (const mode of [RunMode.Read, RunMode.Write, RunMode.Lead, RunMode.Plan]) {
      expect(modeName(mode, ENGLISH)).toBe(MODE_NAMES[mode])
    }
  })
})
