/**
 * The daily digests' pages, `DigestsScreen` and `DigestScreen`, in a happy-dom page: the rows and
 * their window and merged count, the empty, loading, error and not-found states, "Show more" and
 * where it leaves the focus, the keys `j`, `k`, Enter, `[` and `]`, and which addresses in a
 * digest's text become links.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { DigestPage, DigestRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  DIGESTS_TEXT,
  DigestScreen,
  type DigestScreenProps,
  digestSegments,
  DigestsScreen,
  type DigestsScreenProps,
} from "./digests-screen.tsx"

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, `0`)}`
const day = (n: number) => new Date(Date.UTC(2026, 10, 20 - n, 3)).toISOString()
const row = (n: number, done: number | null = 2): DigestRow => ({
  id: id(n),
  at: day(n),
  since: new Date(Date.parse(day(n)) - 6 * 3_600_000).toISOString(),
  done,
})
const page = (n: number, over: Partial<DigestPage> = {}): DigestPage => ({
  ...row(n),
  text: `Done:\n- spy4x/seed#1`,
  summary: null,
  previousId: id(n + 1),
  previousAt: day(n + 1),
  nextId: id(n - 1),
  nextAt: day(n - 1),
  ...over,
})

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

async function draw(screen: preact.JSX.Element): Promise<void> {
  root ??= document.body.appendChild(document.createElement(`div`))
  await act(() =>
    render(<FormatContext.Provider value={formats}>{screen}</FormatContext.Provider>, root!)
  )
}

const listProps = (over: Partial<DigestsScreenProps> = {}, navigated: string[] = []) => ({
  digests: [row(1, 3), row(2, 1), row(3, 0), row(4, null)],
  next: null,
  error: null,
  onRetry: () => {},
  more: `idle` as const,
  onMore: () => {},
  digestHref: (digest: string) => `/digests/${digest}`,
  navigate: (href: string) => void navigated.push(href),
  ...over,
})

const pageProps = (over: Partial<DigestScreenProps> = {}, navigated: string[] = []) => ({
  digest: page(2),
  error: null,
  missing: null,
  onRetry: () => {},
  listHref: `/digests`,
  digestHref: (digest: string) => `/digests/${digest}`,
  navigate: (href: string) => void navigated.push(href),
  ...over,
})

const all = (e2e: string) => [...document.querySelectorAll(`[data-e2e="${e2e}"]`)]
const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const text = (e2e: string) => all(e2e).map((node) => node.textContent)
// Strings, never nodes: a failed match on a happy-dom node prints the whole page.
const focused = () => document.activeElement?.getAttribute(`data-e2e`) ?? null

async function press(key: string, code: string) {
  await act(() => {
    document.body.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

it(`dates saved lists, empty lists and digests only while showing a copy`, async () => {
  const readAt = day(1)
  for (const digests of [[], [row(1)]]) {
    await draw(<DigestsScreen {...listProps({ digests, readAt })} />)
    expect(one(`digests-copy`)?.textContent).toContain(formats.time(readAt))
  }
  await draw(<DigestsScreen {...listProps()} />)
  expect(text(`digests-copy`)).toEqual([])
  await draw(<DigestScreen {...pageProps({ readAt })} />)
  expect(one(`digest-copy`)?.textContent).toContain(formats.time(readAt))
  await draw(<DigestScreen {...pageProps()} />)
  expect(text(`digest-copy`)).toEqual([])
})

describe(`the digest list`, () => {
  it(`shows each digest's date, its window and the merged count in the given order`, async () => {
    await draw(<DigestsScreen {...listProps()} />)
    expect(one(`page-title`)?.textContent).toBe(DIGESTS_TEXT.title)
    expect(document.body.textContent).toContain(DIGESTS_TEXT.subtitle)
    expect(text(`digests-row-link`)).toEqual([
      `19 Nov 2026`,
      `18 Nov 2026`,
      `17 Nov 2026`,
      `16 Nov 2026`,
    ])
    expect(text(`digests-row-meta`)).toEqual([
      `18 Nov 21:00 – 19 Nov 03:00 · 3 merged`,
      `17 Nov 21:00 – 18 Nov 03:00 · 1 merged`,
      `16 Nov 21:00 – 17 Nov 03:00 · Nothing merged`,
      `15 Nov 21:00 – 16 Nov 03:00`,
    ])
    const times = [...document.querySelectorAll(`[data-e2e="digests-row-meta"] time`)]
    expect(times[0].getAttribute(`datetime`)).toBe(row(1).since)
    expect(all(`digests-row-link`)[0].getAttribute(`href`)).toBe(`/digests/${id(1)}`)
  })

  it(`says no digest exists yet when the list is empty`, async () => {
    await draw(<DigestsScreen {...listProps({ digests: [] })} />)
    expect(one(`digests-empty`)?.querySelector(`h2`)?.textContent).toBe(DIGESTS_TEXT.emptyTitle)
    expect(one(`digests-empty`)?.textContent).toContain(DIGESTS_TEXT.emptyBody)
    expect(all(`digests-row`)).toHaveLength(0)
  })

  it(`shows a status while loading, and the error with Try again when the first read failed`, async () => {
    await draw(<DigestsScreen {...listProps({ digests: null })} />)
    expect(document.querySelector(`[role=status]`)?.getAttribute(`aria-label`)).toBe(
      DIGESTS_TEXT.loading,
    )
    let retried = 0
    await draw(
      <DigestsScreen
        {...listProps({ digests: null, error: `offline`, onRetry: () => retried++ })}
      />,
    )
    expect(one(`digests-error`)?.textContent).toContain(DIGESTS_TEXT.error)
    await act(() => (one(`digests-error`)?.querySelector(`button`) as HTMLElement).click())
    expect(retried).toBe(1)
  })

  it(`offers Show more only while there is a next page`, async () => {
    await draw(<DigestsScreen {...listProps()} />)
    expect(one(`digests-more`)).toBeNull()
    await draw(<DigestsScreen {...listProps({ next: id(4) })} />)
    expect(one(`digests-more`)?.textContent).toBe(DIGESTS_TEXT.more)
  })

  it(`moves the focus to the first new row once Show more brings it`, async () => {
    let asked = 0
    const first = listProps({ next: id(4), onMore: () => asked++ })
    await draw(<DigestsScreen {...first} />)
    await act(() => (one(`digests-more`) as HTMLElement).click())
    expect(asked).toBe(1)
    await draw(<DigestsScreen {...first} more="loading" />)
    await draw(<DigestsScreen {...first} digests={[...first.digests!, row(5)]} next={null} />)
    expect(focused()).toBe(`digests-row-link`)
    expect(document.activeElement?.getAttribute(`href`)).toBe(`/digests/${id(5)}`)
  })

  it(`says a failed Show more read and offers Try again in its place`, async () => {
    await draw(<DigestsScreen {...listProps({ next: id(4), more: `failed` })} />)
    expect(one(`digests-more-error`)?.textContent).toContain(DIGESTS_TEXT.moreError)
    expect(one(`digests-more`)?.textContent).toBe(DIGESTS_TEXT.retry)
  })

  it(`moves through the rows with j and k and opens one with Enter`, async () => {
    const navigated: string[] = []
    await draw(<DigestsScreen {...listProps({}, navigated)} />)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`k`, `KeyK`)
    expect(all(`digests-row`).map((node) => node.getAttribute(`aria-current`))).toEqual([
      `true`,
      null,
      null,
      null,
    ])
    await press(`Enter`, `Enter`)
    expect(navigated).toEqual([`/digests/${id(1)}`])
  })

  it(`follows a reordered digest and forgets it when the list empties`, async () => {
    const navigated: string[] = []
    const digests = [row(1, 3), row(2, 1)]
    const props = listProps({ digests }, navigated)
    await draw(<DigestsScreen {...props} />)
    await press(`j`, `KeyJ`)
    await draw(<DigestsScreen {...props} digests={digests.toReversed()} />)
    await press(`Enter`, `Enter`)
    await draw(<DigestsScreen {...props} digests={[]} />)
    await draw(<DigestsScreen {...props} />)
    await press(`Enter`, `Enter`)
    expect(navigated).toEqual([`/digests/${id(1)}`])
  })

  it(`ignores j and Enter while the single-key shortcuts are off`, async () => {
    const navigated: string[] = []
    await draw(<DigestsScreen {...listProps({ singleKeys: false }, navigated)} />)
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    expect(all(`digests-row`).some((node) => node.getAttribute(`aria-current`))).toBe(false)
    expect(navigated).toEqual([])
  })
})

describe(`a digest's page`, () => {
  it(`titles the page with the date, gives the window, and focuses the title`, async () => {
    await draw(<DigestScreen {...pageProps()} />)
    expect(one(`digest-title`)?.textContent).toBe(`Digest, 18 Nov 2026`)
    expect(document.body.textContent).toContain(`17 Nov 21:00 – 18 Nov 03:00 · 2 merged`)
    expect(document.activeElement?.tagName).toBe(`H1`)
    expect(document.activeElement?.getAttribute(`tabindex`)).toBe(`-1`)
    expect(one(`digest-text`)?.textContent).toBe(`Done:\n- spy4x/seed#1`)
    expect(one(`digest-text`)?.getAttribute(`dir`)).toBe(`auto`)
    const names = [...document.querySelectorAll(`button`)].map((b) => b.getAttribute(`aria-label`))
    expect(names).toContain(DIGESTS_TEXT.copy)
    // The phone's icon-only copy button is a 44 px square, not only 44 px tall (ui-layout rule 8).
    const phoneCopy = [...document.querySelectorAll(`button`)].find((b) =>
      b.getAttribute(`aria-label`) === DIGESTS_TEXT.copy && b.className.includes(`sm:hidden`)
    )
    expect(phoneCopy?.className.split(/\s+/)).toContain(`min-w-11`)
  })

  it(`shows the summary first, its lines and tags as text, and nothing when there is none`, async () => {
    const summary = `Merged 2 issues.\n<b>spy4x/seed#1</b> needs you.`
    await draw(<DigestScreen {...pageProps({ digest: page(2, { summary }) })} />)
    const shown = one(`digest-summary`)
    expect(shown?.textContent).toBe(`Merged 2 issues.<b>spy4x/seed#1</b> needs you.`)
    expect(shown?.querySelectorAll(`br`).length).toBe(1)
    expect(shown?.querySelector(`b, a`)).toBeNull()
    // The line beside the summary follows the text's direction, not the page's.
    expect(shown?.querySelector(`.border-s-2`)?.getAttribute(`dir`)).toBe(`auto`)
    const first = [
      ...document.querySelectorAll(`[data-e2e=digest-summary], [data-e2e=digest-text]`),
    ]
    expect(first.map((el) => el.getAttribute(`data-e2e`))).toEqual([
      `digest-summary`,
      `digest-text`,
    ])

    await draw(<DigestScreen {...pageProps()} />)
    expect(one(`digest-summary`)).toBeNull()
    expect(one(`digest-text`)).not.toBeNull()
  })

  it(`links the older and newer digests by name and opens them with [ and ]`, async () => {
    const navigated: string[] = []
    await draw(<DigestScreen {...pageProps({}, navigated)} />)
    expect(one(`digest-older`)?.getAttribute(`aria-label`)).toBe(`Older digest, 17 Nov 2026`)
    expect(one(`digest-newer`)?.getAttribute(`aria-label`)).toBe(`Newer digest, 19 Nov 2026`)
    expect(one(`digest-older`)?.getAttribute(`href`)).toBe(`/digests/${id(3)}`)
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    expect(navigated).toEqual([`/digests/${id(3)}`, `/digests/${id(1)}`])
  })

  it(`hides the link to a neighbour that does not exist, and its key does nothing`, async () => {
    const navigated: string[] = []
    await draw(
      <DigestScreen
        {...pageProps({ digest: page(1, { nextId: null, nextAt: null }) }, navigated)}
      />,
    )
    expect(one(`digest-newer`)).toBeNull()
    expect(one(`digest-older`)).not.toBeNull()
    await press(`]`, `BracketRight`)
    expect(navigated).toEqual([])
  })

  it(`says no digest has the id, keeps Back, and focuses the title`, async () => {
    await draw(<DigestScreen {...pageProps({ digest: null, missing: `nope` })} />)
    expect(one(`digest-title`)?.textContent).toBe(DIGESTS_TEXT.missingTitle)
    expect(one(`digest-missing`)?.textContent).toBe(
      `No digest has the id "nope". It may be mistyped.`,
    )
    expect(one(`page-back`)?.getAttribute(`aria-label`)).toBe(DIGESTS_TEXT.back)
    expect(one(`page-back`)?.getAttribute(`href`)).toBe(`/digests`)
    expect(document.activeElement?.tagName).toBe(`H1`)
  })

  it(`shows a status while loading and the error with Try again when the read failed`, async () => {
    await draw(<DigestScreen {...pageProps({ digest: null })} />)
    expect(one(`digest-title`)?.textContent).toBe(DIGESTS_TEXT.heading)
    expect(document.querySelector(`[role=status]`)?.getAttribute(`aria-label`)).toBe(
      DIGESTS_TEXT.loadingOne,
    )
    await draw(<DigestScreen {...pageProps({ digest: null, error: `offline` })} />)
    expect(one(`digests-error`)?.textContent).toContain(DIGESTS_TEXT.errorOne)
  })

  it(`renders markup and a non-GitHub address in the text as text, never as a link`, async () => {
    const text = `<script>alert(1)</script> see https://evil.example/pull/1 and <a href="x">y</a>`
    await draw(<DigestScreen {...pageProps({ digest: page(2, { text }) })} />)
    expect(one(`digest-text`)?.textContent).toBe(text)
    expect(one(`digest-text`)?.querySelectorAll(`a, script`)).toHaveLength(0)
  })

  it(`links an owner's pull request address once, with the address as its text`, async () => {
    const text = `Merged https://github.com/acme/x/pull/1.`
    await draw(<DigestScreen {...pageProps({ digest: page(2, { text }) })} />)
    const links = [...one(`digest-text`)!.querySelectorAll(`a`)]
    expect(links.map((a) => [a.getAttribute(`href`), a.textContent])).toEqual([
      [`https://github.com/acme/x/pull/1`, `https://github.com/acme/x/pull/1`],
    ])
    expect(one(`digest-text`)?.textContent).toBe(text)
  })
})

describe(`digestSegments`, () => {
  it(`links GitHub issues and pull requests only, keeping every other character as text`, () => {
    expect(
      digestSegments(
        `a https://github.com/other/repo/issues/7 b https://github.com/other/repo/pull/8 ` +
          `c https://github.com/acme/seed/pull/9/files d https://github.com.evil/acme/x/pull/1`,
      ),
    ).toEqual([
      `a `,
      { href: `https://github.com/other/repo/issues/7` },
      ` b `,
      { href: `https://github.com/other/repo/pull/8` },
      ` c https://github.com/acme/seed/pull/9/files d https://github.com.evil/acme/x/pull/1`,
    ])
  })

  it(`reads a megabyte of near-misses in linear time`, () => {
    const text = `https://github.com/a/b/pull/`.repeat(40_000)
    const started = performance.now()
    expect(digestSegments(text)).toEqual([text])
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
