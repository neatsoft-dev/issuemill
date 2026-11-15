/**
 * A run's page, `EngineRunScreen`: what it renders from a run (server-rendered and read as text),
 * and, in a happy-dom page, that its links go through the app's router and Try again reads again.
 */
import { expect } from "@std/expect"
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd"
import { render } from "preact"
import { act } from "preact/test-utils"
import { renderToString } from "preact-render-to-string"
import { Window } from "happy-dom"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import type { EngineRunPage, RunReport } from "@domain/engine"
import { EngineRunScreen, type EngineRunScreenProps } from "./engine-run-screen.tsx"
import { endedLine, eventTitle, runHeading, statusLine } from "./engine-run-text.ts"
import { queueStatus, runStatus } from "./engine-overview-text.ts"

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
    status: `running`,
    activity: `Claiming #2.`,
    startedAt: `2026-11-11T21:00:00.000Z`,
    endedAt: null,
    costUsd: 1.25,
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
    ...over,
  }
}

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

const PROPS: EngineRunScreenProps = {
  run: null,
  error: null,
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
    expect(heading({ error: `HTTP 500` })).toBe(`Run`)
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
    expect(text(markup)).toContain(`New notes appear here as the mirror copies them.`)
    expect(text(markup)).toContain(`$1.25`)
    expect(text(markup)).toContain(`1 hr so far`)
  })

  it(`hides the activity line once the run has ended`, () => {
    const markup = html({ run: page({ status: `done`, endedAt: NOW }) })
    expect(markup).not.toContain(`data-e2e="engine-run-activity"`)
  })

  it(`links only the owner's GitHub pull requests and shows any other address as text`, () => {
    const markup = html({
      run: page({
        status: `done`,
        endedAt: NOW,
        report: { ...REPORT, prs: [`https://github.com/spy4x/seed/pull/3`, `javascript:alert(1)`] },
      }),
    })
    expect(hrefs(markup)).toContain(`https://github.com/spy4x/seed/pull/3`)
    expect(hrefs(markup).some((href) => href.startsWith(`javascript`))).toBe(false)
    expect(text(markup)).toContain(`javascript:alert(1)`)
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
        parent: { id: `p-1`, issue: `spy4x/ringmaster#49`, startedAt: NOW, mode: 3 },
      }),
    })
    expect(hrefs(markup)).toContain(`/runs/p-1`)
    expect(text(markup)).toContain(`Run on #49, 11 Nov 22:00`)
  })

  it(`shows the project as text, with no link`, () => {
    const markup = html({ run: page({ project: `seed` }) })
    expect(hrefs(markup).some((href) => href.includes(`project`))).toBe(false)
    expect(text(markup)).toContain(`#2 Fix the sync seed`)
  })

  it(`lists the issue's relations by kind, a blocker with whether it is open`, () => {
    const markup = text(html({
      run: page({
        links: [
          { kind: `blocked_by`, issue: `spy4x/seed#3`, open: true },
          { kind: `step_of`, issue: `spy4x/ringmaster#21`, open: false },
        ],
      }),
    }))
    expect(markup).toContain(`Blocked by #3 (open)`)
    expect(markup).toContain(`Step of ringmaster#21`)
    expect(markup).not.toContain(`(closed)`)
  })

  it(`shows a planning run's queue order and the relations it proposed`, () => {
    const markup = text(html({
      run: page({
        mode: 4,
        issue: null,
        status: `done`,
        endedAt: NOW,
        report: {
          ...REPORT,
          order: [`spy4x/seed#7`, `spy4x/ts-libs#4`],
          relations: [{
            from: `spy4x/seed#7`,
            to: `spy4x/seed#2`,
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

  it(`says the run left no notes when its timeline is empty`, () => {
    expect(text(html({ run: page() }))).toContain(`The run left no progress notes.`)
  })
})

describe(`run page text`, () => {
  it(`reads an Ended detail in the page's words, and any other shape as it is`, () => {
    expect(endedLine(`failed (exit-code)`)).toBe(
      `Final status: Failed. Its service exited with an error.`,
    )
    expect(endedLine(`done (unit failed without finish)`)).toBe(
      `Final status: Done. Its service stopped before the run could record its result.`,
    )
    expect(endedLine(`done (?)`)).toBe(`Final status: Done.`)
    expect(endedLine(`done (odd)`)).toBe(`Final status: Done. Service result: odd.`)
    expect(endedLine(`free text`)).toBe(`free text`)
  })

  it(`names a known event and shows an unknown kind as it is`, () => {
    expect(eventTitle(`stop-request`)).toBe(`Asked to wrap up and park`)
    expect(eventTitle(`toString`)).toBe(`toString`)
  })

  it(`says what a status means, and nothing for an unknown one`, () => {
    expect(statusLine({ status: `done`, issue: `spy4x/seed#2` })).toBe(
      `The issue's pull request merged and was applied.`,
    )
    expect(statusLine({ status: `done`, issue: null })).toBe(
      `Finished its work. It had no issue of its own.`,
    )
    expect(statusLine({ status: `constructor`, issue: null })).toBe(``)
  })

  it(`marks each status with preact-ui's StatusMark, in the spec's words`, () => {
    expect(
      [`budget`, `turns`, `timeout`, `running`].map((status) => {
        const { text, status: mark } = runStatus(status)
        return { text, status: mark }
      }),
    )
      .toEqual([
        { text: `Out of budget`, status: `out-of-budget` },
        { text: `Out of turns`, status: `out-of-turns` },
        { text: `Out of time`, status: `out-of-time` },
        { text: `Running`, status: `running` },
      ])
    expect(runStatus(`crashed`)).toEqual({ text: `crashed`, status: `stopped` })
    expect(queueStatus(`blocked`, null).status).toBe(`blocked`)
    expect(queueStatus(`queued`, `parked: slow CI`).status).toBe(`parked`)
    const markup = html({ run: page({ status: `budget`, endedAt: NOW }) })
    expect(markup).toMatch(/<span aria-hidden="true" class="[^"]*text-danger[^"]*"><svg/)
    expect(text(markup)).toContain(`Out of budget`)
    expect(markup).not.toContain(`Budget cap`)
  })

  it(`falls back to the run's name when its issue has no title`, () => {
    expect(runHeading({ issue: `spy4x/seed#2`, title: null, mode: 2 }, `x`)).toBe(`Run on #2`)
    expect(runHeading({ issue: null, title: null, mode: 4 }, `x`)).toBe(`Planning run, x`)
  })
})

describe(`EngineRunScreen in a browser`, () => {
  const window = new Window({ url: `http://app.localhost/` })
  const own = { document: globalThis.document, location: globalThis.location }
  beforeAll(() => {
    // Preact draws into `document`; a link is routed only when it points at the page's own origin.
    Object.assign(globalThis, { document: window.document, location: window.location })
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

  async function mount(props: Partial<EngineRunScreenProps>) {
    const root = document.createElement(`div`)
    document.body.append(root)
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

  it(`shows the error and reads again when the person presses Try again`, async () => {
    let retries = 0
    const root = await mount({ error: `HTTP 500`, onRetry: () => retries++ })
    expect(root.querySelector(`[data-e2e="engine-run-error"]`)?.textContent).toContain(
      `Couldn't load this run. Check your connection, then try again.`,
    )
    const button = [...root.querySelectorAll(`button`)].find((b) => b.textContent === `Try again`)
    if (!button) throw new Error(`no Try again button`)
    button.focus()
    expect(document.activeElement).toBe(button)
    await act(() => button.click())
    expect(retries).toBe(1)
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
    const root = await mount({ error: `HTTP 500` })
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
    await act(() => render(null, root))
  })

  it(`leaves focus alone when the run arrives on first load`, async () => {
    const root = await mount({})
    await rerender(root, { run: page() })
    expect(document.activeElement?.tagName).toBe(`BODY`)
    expect(root.querySelector(`[data-e2e="engine-run-title"]`)?.hasAttribute(`tabindex`)).toBe(
      false,
    )
    await act(() => render(null, root))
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
    await act(() => render(null, root))
  })
})
