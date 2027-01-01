/**
 * The All groups page, `AllGroupsScreen`, in a happy-dom page: one section per group with its
 * accounts, the verdict in the subtitle, each row of the spec's decision table, the empty, no-group,
 * loading, error and offline states, `j`, `k` and Enter, and the rows' accessible names.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { type AccountUsage, type GroupLimit, type GroupRef, Provider } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH } from "./shell/i18n-testing.ts"
import {
  type AllGroupsRead,
  AllGroupsScreen,
  type AllGroupsScreenProps,
} from "./all-groups-screen.tsx"
import { ALL_GROUPS_TEXT as T } from "./all-groups-text.ts"
import { LIMITS_TEXT as L } from "./limits-text.ts"
import { LOADING_DELAY_MS as SKELETON_DELAY_MS } from "./notes/notes-screen.tsx"

const CLIENT: GroupRef = { id: `01a1cc62-8ac8-75b4-ba95-0229c4530d01`, name: `Client A` }
const PERSONAL: GroupRef = { id: `01a1cc62-8ac8-75b4-ba95-0229c4530d02`, name: `Personal` }
const SPARE: GroupRef = { id: `01a1cc62-8ac8-75b4-ba95-0229c4530d03`, name: `Spare` }

const limit = (group: GroupRef, limitUsd: number, todayUsd: number): GroupLimit => ({
  ...group,
  limitUsd,
  todayMicros: todayUsd * 1_000_000,
})

const account = (name: string, group: GroupRef | null, over: Partial<AccountUsage> = {}) =>
  ({
    name,
    signedIn: true,
    group,
    projects: [],
    usage: null,
    hold: null,
    stats: {
      runsToday: 3,
      runs7: 12,
      mergedToday: 1,
      merged7: 5,
      spendTodayMicros: 4_200_000,
      spend7Micros: 31_000_000,
    },
    ...over,
  }) satisfies AccountUsage

/** Two groups under their limits, each with one account, and an empty third. */
const READ: AllGroupsRead = {
  pause: null,
  groups: [CLIENT, PERSONAL, SPARE],
  groupLimits: [limit(CLIENT, 50, 10), limit(PERSONAL, 300, 42)],
  accounts: [account(`work`, CLIENT), account(`home`, PERSONAL)],
}

const window = new Window({ url: `http://app.localhost/all-groups` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  Event: globalThis.Event,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    getComputedStyle: window.getComputedStyle.bind(window),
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

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` }, { now: () => Date.now() })
/** When the device's copy shown in the copy states was taken. */
const READ_AT = `2026-11-29T07:00:00.000Z`

/** Renders the page with `props` over a fresh read of {@link READ}; returns what it opened. */
async function mount(props: Partial<AllGroupsScreenProps> = {}, translator = ENGLISH) {
  const calls = { opened: [] as (string | null)[], retried: 0 }
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <AllGroupsScreen
            read={READ}
            failure={null}
            onRetry={() => calls.retried++}
            online
            readAt={null}
            onOpen={(group) => calls.opened.push(group)}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

const all = (e2e: string) => [...document.querySelectorAll(`[data-e2e="${e2e}"]`)]
const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const clean = (element: Element | null | undefined) =>
  (element?.textContent ?? ``).replace(/\s+/g, ` `).trim()
const text = (e2e: string) => clean(one(e2e))
/** The subtitle under the title, or `null` when the page has none. */
const subtitle = () => one(`all-groups-verdict`)?.textContent ?? null
const titles = () => all(`all-groups-group`).map((section) => clean(section.querySelector(`h2`)))
const rowLinks = () => all(`all-groups-row`).map((row) => row.querySelector(`a`)!)
const section = (name: string) =>
  all(`all-groups-group`).find((item) => clean(item.querySelector(`h2`)) === name)

async function press(key: string, target?: Element | null) {
  await act(() => {
    ;(target ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error(`nothing to click`)
  await act(() => {
    element.dispatchEvent(
      new window.MouseEvent(`click`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  })
}

describe(`AllGroupsScreen`, () => {
  it(`lists every group in the API's order, a group with no account too`, async () => {
    await mount()
    expect(titles()).toEqual([`Client A`, `Personal`, `Spare`])
    expect(text(`page-title`)).toBe(T.title)
    const spare = section(`Spare`)!
    expect(clean(spare.querySelector(`[data-e2e="all-groups-empty"]`))).toBe(
      `${T.emptyGroup}${T.emptyGroupLink}`,
    )
    expect(spare.querySelector(`[data-e2e="all-groups-row"]`)).toBeNull()
    // Each group with a limit shows its spend against it; the empty one owns no limit row.
    expect(section(`Client A`)!.querySelector(`[role="progressbar"]`)).not.toBeNull()
    expect(section(`Client A`)!.textContent).toContain(`$10 of $50`)
    expect(spare.querySelector(`[role="progressbar"]`)).toBeNull()
  })

  it(`opens Limits with the empty group chosen from its "Assign one on Limits" link`, async () => {
    const calls = await mount()
    const link = section(`Spare`)!.querySelector(`a`)!
    expect(link.getAttribute(`href`)).toBe(`/limits`)
    await click(link)
    expect(calls.opened).toEqual([SPARE.id])
  })

  it(`orders accounts by name inside their group and puts "No group" last`, async () => {
    await mount({
      read: {
        ...READ,
        accounts: [
          account(`zeta`, CLIENT),
          account(`loose`, null),
          account(`alpha`, CLIENT),
          account(`home`, PERSONAL),
        ],
      },
    })
    expect(titles()).toEqual([`Client A`, `Personal`, `Spare`, T.noGroup])
    expect(rowLinks().map((link) => clean(link.querySelector(`span`)))).toEqual([
      `alpha`,
      `zeta`,
      `home`,
      `loose`,
    ])
  })

  describe(`weekly usage`, () => {
    const reading = (hours: number, weekly = 50) => ({
      usage: {
        session: 2,
        weekly,
        readAt: new Date().toISOString(),
        weeklyReadAt: new Date(Date.now() - 120_000).toISOString(),
      },
      week: { resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString(), left: 50, pace: 0 },
    })
    const read = (data: Partial<AccountUsage>) => ({
      ...READ,
      accounts: [account(`work`, CLIENT, data)],
    })

    it(`compares each subscription once against its own reset and describes the link`, async () => {
      using _time = new FakeTime(READ_AT)
      const behind = reading(42)
      await mount({
        read: {
          ...READ,
          accounts: [
            account(`one`, CLIENT, { ...behind, provider: Provider.Codex, projects: [`a`, `b`] }),
            account(`two`, PERSONAL, reading(84, 49.9)),
            account(`three`, null, reading(126)),
          ],
        },
      })
      const links = rowLinks()
      expect(links).toHaveLength(3)
      expect(clean(links[0])).toContain(`Codex`)
      expect(clean(links[0])).toContain(`Resets ${formats.exact(behind.week.resetsAt)}`)
      expect(clean(links[0])).toContain(`in 2 days`)
      expect(clean(links[0])).toContain(`Updated 2 minutes ago`)
      for (
        const [index, elapsed, pace] of [
          [0, 75, `25 percentage points behind pace`],
          [1, 50, `On pace`],
          [2, 25, `25 percentage points ahead of pace`],
        ] as const
      ) {
        const link = links[index]
        const description = link.getAttribute(`aria-describedby`)!.split(` `).map((id) =>
          clean(document.getElementById(id))
        ).join(` `)
        expect(description).toContain(`50% used`)
        expect(description).toContain(`${elapsed}% of week elapsed`)
        expect(description).toContain(pace)
        expect(link.querySelector(`[role=meter]`)?.getAttribute(`aria-valuenow`)).toBe(`50`)
        expect(link.querySelector(`[data-marker-tick]`)?.getAttribute(`style`)).toContain(
          `${elapsed}%`,
        )
        expect(link.querySelector(`a,button,[tabindex]`)).toBeNull()
      }
    })

    for (const used of [0, 99, 100]) {
      it(`shows ${used}% usage without a limit warning`, async () => {
        using _time = new FakeTime(READ_AT)
        await mount({ read: read(reading(84, used)) })
        const row = clean(rowLinks()[0])
        expect(row).toContain(`${used}% used`)
        expect(row).toContain(`${Math.abs(used - 50)} percentage points`)
        expect(row).not.toMatch(/Close to the limit|Limit reached/)
      })
    }

    it(`keeps fresh usage without inventing a reset`, async () => {
      using _time = new FakeTime(READ_AT)
      await mount({ read: read({ usage: reading(42).usage }) })
      expect(clean(rowLinks()[0])).toContain(`50% used`)
      expect(clean(rowLinks()[0])).toContain(`Reset time unavailable`)
      expect(document.querySelector(`[role=meter]`)).toBeNull()
    })

    for (
      const state of [
        { online: false },
        { readAt: READ_AT },
        { failure: `unreachable` },
        { failure: `refused` },
      ] as const
    ) {
      it(`withholds usage for ${JSON.stringify(state)}`, async () => {
        using _time = new FakeTime(READ_AT)
        await mount({ read: read(reading(42)), ...state })
        expect(clean(rowLinks()[0])).toContain(`No recent usage reported`)
        expect(clean(rowLinks()[0])).not.toContain(`% used`)
      })
    }

    for (const weeklyReadAt of [undefined, null]) {
      it(`withholds a session-only zero with weeklyReadAt ${weeklyReadAt}`, async () => {
        using _time = new FakeTime(READ_AT)
        const { usage, week } = reading(42, 0)
        await mount({ read: read({ usage: { ...usage, weeklyReadAt }, week }) })
        const row = rowLinks()[0]
        expect(clean(row)).toContain(`No recent usage reported`)
        expect(clean(row)).toContain(formats.exact(week.resetsAt))
        expect(clean(row)).not.toMatch(/% used|Updated|pace/)
        expect(row.querySelector(`[role=meter]`)).toBeNull()
      })
    }

    it(`expires weekly usage at 15 minutes on an open page despite a fresh session`, async () => {
      using time = new FakeTime(READ_AT)
      const data = reading(42)
      data.usage.weeklyReadAt = new Date(Date.now() - 14.5 * 60_000).toISOString()
      await mount({ read: read({ week: data.week }) })
      expect(clean(rowLinks()[0])).toContain(`No recent usage reported`)
      expect(clean(rowLinks()[0])).toContain(formats.exact(data.week.resetsAt))
      await mount({ read: read(data) })
      await act(() => time.tick(29_999))
      expect(clean(rowLinks()[0])).toContain(`50% used`)
      await act(() => time.tick(1))
      expect(clean(rowLinks()[0])).toContain(`No recent usage reported`)
      expect(clean(rowLinks()[0])).not.toContain(`% used`)
    })

    it(`keeps an already stale weekly reading hidden after a session update`, async () => {
      using _time = new FakeTime(READ_AT)
      const data = reading(42)
      data.usage.weeklyReadAt = new Date(Date.now() - 15 * 60_000).toISOString()
      await mount({ read: read(data) })
      expect(clean(rowLinks()[0])).toContain(`No recent usage reported`)
      expect(clean(rowLinks()[0])).toContain(formats.exact(data.week.resetsAt))
      expect(clean(rowLinks()[0])).not.toMatch(/% used|Updated|pace/)
      expect(rowLinks()[0].querySelector(`[role=meter]`)).toBeNull()
    })

    it(`waits across reset and a partial report until a measured zero shows its own age`, async () => {
      using time = new FakeTime(READ_AT)
      const data = reading(1 / 120)
      await mount({ read: read(data) })
      expect(clean(rowLinks()[0])).toContain(`50% used`)
      await act(() => time.tick(30_000))
      expect(clean(rowLinks()[0])).toContain(`Waiting for this week’s first reading`)
      expect(clean(rowLinks()[0])).not.toContain(`% used`)
      const usage = { ...reading(42, 0).usage, weeklyReadAt: null }
      await mount({ read: read({ week: data.week, usage }) })
      expect(clean(rowLinks()[0])).toContain(`Waiting for this week’s first reading`)
      await act(() => time.tick(120_000))
      await mount({ read: read(reading(168, 0)) })
      expect(clean(rowLinks()[0])).toContain(`0% used`)
      expect(clean(rowLinks()[0])).toContain(`Updated 2 minutes ago`)
    })
  })

  describe(`the decision table`, () => {
    it(`shows the today and 7-day lines for a signed-in account under its group's limit`, async () => {
      await mount()
      const row = section(`Client A`)!.querySelector(`[data-e2e="all-groups-row"]`)!
      expect([...row.querySelectorAll(`[data-e2e="limits-account-stats"]`)].map(clean)).toEqual([
        `Today: 3 runs · 1 merged PR · $4.20 of the group's $50`,
        `7 days: 12 runs · 5 merged PRs · $31.00`,
      ])
      expect(row.querySelector(`.text-danger, .text-warning`)).toBeNull()
      expect(one(`all-groups-group-hold`)).toBeNull()
      expect(subtitle()).toBe(`Nothing is held`)
    })

    it(`says once under a group at its limit that it starts nothing, and counts its accounts held`, async () => {
      await mount({
        read: {
          ...READ,
          groupLimits: [limit(CLIENT, 50, 50), limit(PERSONAL, 300, 42)],
          accounts: [account(`spare`, CLIENT), account(`work`, CLIENT), account(`home`, PERSONAL)],
        },
      })
      const holds = all(`all-groups-group-hold`)
      expect(holds.map(clean)).toEqual([L.groupLimitAt])
      expect(section(`Client A`)!.contains(holds[0])).toBe(true)
      expect(subtitle()).toBe(`2 of 3 accounts held`)
    })

    it(`says under a group with no limit set that it starts nothing, and counts it held`, async () => {
      await mount({
        read: { ...READ, groupLimits: [limit(CLIENT, 0, 0), limit(PERSONAL, 300, 42)] },
      })
      expect(all(`all-groups-group-hold`).map(clean)).toEqual([L.groupLimitUnset])
      expect(subtitle()).toBe(`1 of 2 accounts held`)
    })

    it(`says an account with no sign-in starts nothing and counts it held`, async () => {
      await mount({
        read: { ...READ, accounts: [account(`work`, CLIENT, { signedIn: false })] },
      })
      expect(text(`all-groups-sign-in`)).toBe(L.accountNoSignIn)
      expect(all(`limits-account-stats`)).toHaveLength(2)
      expect(subtitle()).toBe(`1 of 1 account held`)
    })

    it(`says until when a usage refusal holds an account and counts it held`, async () => {
      const until = `2026-11-29T14:00:00.000Z`
      await mount({
        read: {
          ...READ,
          accounts: [
            account(`work`, CLIENT, {
              hold: { until, reason: `usage limit`, failures: false, signIn: false },
            }),
            account(`home`, PERSONAL),
          ],
        },
      })
      expect(text(`all-groups-hold`)).toBe(`${L.accountHeld} ${formats.dateTime(until)}.`)
      expect(one(`all-groups-hold`)?.querySelector(`time`)?.getAttribute(`dateTime`)).toBe(until)
      expect(subtitle()).toBe(`1 of 2 accounts held`)
    })

    // spy4x/issuemill#937: failed leads hold only their own account.
    it(`says until when two failed lead runs hold an account and counts it held`, async () => {
      const until = `2026-11-29T14:00:00.000Z`
      await mount({
        read: {
          ...READ,
          accounts: [
            account(`work`, CLIENT, {
              hold: { until, reason: `failed`, failures: true, signIn: false },
            }),
            account(`home`, PERSONAL),
          ],
        },
      })
      expect(text(`all-groups-hold`)).toBe(
        `Two lead runs failed in a row. Its projects wait until ${formats.dateTime(until)}.`,
      )
      expect(subtitle()).toBe(`1 of 2 accounts held`)
    })

    it(`shows a paused account's reason and end instead of its usage hold, and counts it held once`, async () => {
      const until = `2026-11-29T14:00:00.000Z`
      await mount({
        now: () => new Date(`2026-11-29T10:00:00.000Z`),
        read: {
          ...READ,
          accounts: [
            account(`work`, CLIENT, {
              pause: { reason: `Manual work`, until },
              hold: { until, reason: `usage limit`, failures: false, signIn: false },
            }),
            account(`home`, PERSONAL, {
              pause: { reason: `Quota check`, until: null },
            }),
          ],
        },
      })
      const pauses = all(`all-groups-pause`).map(clean)
      expect(pauses).toEqual([
        `Paused until 14:00: Manual work`,
        `Paused: Quota check`,
      ])
      expect(all(`all-groups-hold`)).toHaveLength(0)
      const links = [...document.querySelectorAll(`[data-e2e="all-groups-row"] a`)]
      expect(links[0].getAttribute(`aria-describedby`)).toContain(`-pause`)
      expect(links[0].getAttribute(`aria-describedby`)).not.toContain(`-hold`)
      expect(subtitle()).toBe(`2 of 2 accounts held`)
    })

    it(`says a refused sign-in holds an account, not a usage limit`, async () => {
      const until = `2026-11-29T14:00:00.000Z`
      await mount({
        read: {
          ...READ,
          accounts: [
            account(`work`, CLIENT, {
              hold: { until, reason: `sign-in`, failures: false, signIn: true },
            }),
            account(`home`, PERSONAL),
          ],
        },
      })
      expect(text(`all-groups-hold`)).toBe(
        `Its provider refused the sign-in. Sign in again; its projects wait until ${
          formats.dateTime(until)
        }.`,
      )
    })

    it(`lists accounts of no group last, without a group limit, held only by their own hold`, async () => {
      await mount({
        read: {
          ...READ,
          accounts: [account(`loose`, null), account(`gone`, null, { signedIn: false })],
        },
      })
      const none = section(T.noGroup)!
      expect(titles().at(-1)).toBe(T.noGroup)
      expect(
        [...none.querySelectorAll(`[data-e2e="all-groups-no-group-line"]`)].map(clean),
      ).toEqual([T.noGroupLine, T.noGroupLine])
      expect(clean(none.querySelector(`[data-e2e="limits-account-stats"]`))).toBe(
        `Today: 3 runs · 1 merged PR · $4.20`,
      )
      expect(none.querySelector(`[role="meter"], [role="progressbar"]`)).toBeNull()
      expect(subtitle()).toBe(`1 of 2 accounts held`)
    })

    it(`says "You belong to no group yet" to a person in no group`, async () => {
      await mount({ read: { pause: null, groups: [], groupLimits: [], accounts: [] } })
      expect(text(`all-groups-no-group`)).toBe(`${T.inNoGroupTitle}${T.inNoGroupBody}`)
      expect(all(`all-groups-group`)).toEqual([])
      expect(subtitle()).toBeNull()
    })
  })

  describe(`states`, () => {
    const paused = { ...READ, pause: `Scheduled maintenance`, pauseUntil: null }

    it(`replaces the all-clear with the engine pause until it ends`, async () => {
      const now = () => new Date(`2026-11-29T10:00:00.000Z`)
      const pauseUntil = `2026-11-29T14:30:00.000Z`
      await mount({ now, read: { ...paused, pauseUntil } })
      expect(subtitle()).toBe(`Engine paused until 14:30. Scheduled maintenance`)
      expect(one(`all-groups-verdict`)?.querySelector(`bdi`)?.textContent).toBe(paused.pause)
      await mount({ read: READ })
      expect(subtitle()).toBe(`Nothing is held`)
    })

    it(`includes the date when the engine pause ends another day`, async () => {
      const pauseUntil = `2026-11-30T14:30:00.000Z`
      await mount({
        now: () => new Date(`2026-11-29T10:00:00.000Z`),
        read: { ...paused, pauseUntil },
      })
      expect(subtitle()).toBe(
        `Engine paused until ${formats.dateTime(pauseUntil)}. ${paused.pause}`,
      )
    })

    it(`replaces the held count but keeps the account's own hold visible`, async () => {
      const accounts = [account(`work`, CLIENT, { signedIn: false })]
      await mount({ read: { ...paused, accounts } })
      expect(subtitle()).toBe(`Engine paused. Scheduled maintenance`)
      expect(text(`all-groups-sign-in`)).toBe(L.accountNoSignIn)
      await mount({ read: { ...READ, accounts } })
      expect(subtitle()).toBe(`1 of 1 account held`)
    })

    it(`shows the engine pause even without accounts`, async () => {
      await mount({ read: { ...paused, accounts: [] } })
      expect(subtitle()).toBe(`Engine paused. Scheduled maintenance`)
    })

    it(`hides a previous engine pause after a failure, offline or on a saved copy`, async () => {
      await mount({ read: paused, failure: `refused` })
      expect(subtitle()).toBeNull()
      await mount({ read: paused, online: false })
      expect(subtitle()).toBeNull()
      await mount({ read: paused, readAt: READ_AT })
      expect(subtitle()).toBeNull()
    })

    it(`shows the loading skeleton and no verdict before the first read`, async () => {
      using time = new FakeTime()
      await mount({ read: null })
      const status = one(`limits-loading`)
      expect(status?.getAttribute(`role`)).toBe(`status`)
      expect(status?.getAttribute(`aria-label`)).toBe(T.loading)
      await act(() => time.tick(SKELETON_DELAY_MS))
      expect(status?.children.length).toBeGreaterThan(0)
      expect(subtitle()).toBeNull()
    })

    it(`gives the verdict and no notice over the server's answer while online`, async () => {
      await mount()
      expect(subtitle()).toBe(`Nothing is held`)
      expect(one(`all-groups-offline`)).toBeNull()
      expect(one(`limits-error`)).toBeNull()
    })

    it(`says the server could not be reached with Try again, and gives no verdict`, async () => {
      const calls = await mount({ read: null, failure: `unreachable` })
      expect(text(`limits-error`)).toContain(T.error)
      expect(text(`limits-error`)).not.toContain(T.refused)
      await click(one(`limits-error`)?.querySelector(`button`))
      expect(calls.retried).toBe(1)
      expect(subtitle()).toBeNull()
    })

    it(`says the server refused, never to check the connection, and gives no verdict`, async () => {
      await mount({ read: null, failure: `refused` })
      expect(text(`limits-error`)).toContain(T.refused)
      expect(text(`limits-error`)).not.toContain(`Check your connection`)
      expect(subtitle()).toBeNull()
    })

    it(`says the server refused over the groups shown, and gives no verdict`, async () => {
      await mount({ failure: `refused` })
      expect(text(`limits-error`)).toContain(T.refused)
      expect(text(`limits-error`)).not.toContain(`Check your connection`)
      expect(titles()).toEqual([`Client A`, `Personal`, `Spare`])
      expect(subtitle()).toBeNull()
    })

    it(`keeps the groups shown after a failed read, with Try again and no verdict`, async () => {
      await mount({ failure: `unreachable` })
      expect(text(`limits-error`)).toContain(T.error)
      expect(titles()).toEqual([`Client A`, `Personal`, `Spare`])
      expect(subtitle()).toBeNull()
    })

    it(`warns online that the groups are the device's copy of a given time, and gives no verdict`, async () => {
      using _time = new FakeTime(READ_AT)
      await mount({ readAt: READ_AT })
      expect(text(`all-groups-offline`)).toBe(
        `Not live: showing groups as of ${
          formats.time(READ_AT)
        }. Live updates resume once the server answers.`,
      )
      expect(titles()).toHaveLength(3)
      expect(subtitle()).toBeNull()
    })

    it(`warns offline that the groups are a copy, and gives no verdict`, async () => {
      await mount({ online: false, readAt: READ_AT })
      expect(one(`all-groups-offline`)).not.toBeNull()
      expect(subtitle()).toBeNull()
    })

    it(`shows the copy's notice, not the failure, when the server is down and a copy is shown`, async () => {
      await mount({ failure: `unreachable`, readAt: READ_AT })
      expect(one(`all-groups-offline`)).not.toBeNull()
      expect(one(`limits-error`)).toBeNull()
      expect(subtitle()).toBeNull()
    })

    it(`warns over the device's copy even when it holds no group`, async () => {
      const read = { pause: null, groups: [], groupLimits: [], accounts: [] }
      await mount({ read, readAt: READ_AT })
      expect(one(`all-groups-no-group`)).not.toBeNull()
      expect(one(`all-groups-offline`)).not.toBeNull()
    })

    it(`warns offline in Arabic that the groups are a copy, with the time in the sentence`, async () => {
      using _time = new FakeTime(READ_AT)
      await mount({ online: false, readAt: READ_AT }, ARABIC)
      const notice = text(`all-groups-offline`)
      expect(notice).toBe(
        ARABIC.t(`OfflineCopy.groups`, { time: formats.time(`2026-11-29T07:00:00.000Z`) }),
      )
      expect(notice).not.toContain(`Not live`)
    })

    it(`says offline with nothing read that groups show once back online`, async () => {
      await mount({ read: null, online: false, readAt: null })
      expect(text(`all-groups-offline-empty`)).toBe(T.offlineEmpty)
      expect(one(`limits-loading`)).toBeNull()
    })
  })

  describe(`keyboard and links`, () => {
    const read: AllGroupsRead = {
      ...READ,
      accounts: [account(`work`, CLIENT), account(`home`, PERSONAL), account(`loose`, null)],
    }

    it(`moves through every account row with j and k and opens the highlighted one with Enter`, async () => {
      const calls = await mount({ read })
      const current = () =>
        all(`all-groups-row`).findIndex((row) => row.getAttribute(`aria-current`))
      await press(`j`)
      expect(current()).toBe(0)
      await press(`Enter`)
      await press(`j`)
      await press(`j`)
      expect(current()).toBe(2)
      await press(`Enter`)
      await press(`k`)
      expect(current()).toBe(1)
      await press(`Enter`)
      expect(calls.opened).toEqual([CLIENT.id, null, PERSONAL.id])
    })

    it(`keeps the selected account when another joins its group above it`, async () => {
      await mount({ read })
      await press(`j`)
      const accounts = [...read.accounts, account(`early`, CLIENT)]
      const calls = await mount({ read: { ...read, accounts } })
      await press(`Enter`)
      expect(all(`all-groups-row`)[1].getAttribute(`aria-current`)).toBe(`true`)
      expect(calls.opened).toEqual([CLIENT.id])
    })

    it(`ignores j and k while single-key shortcuts are off`, async () => {
      await mount({ read, singleKeys: false })
      await press(`j`)
      expect(all(`all-groups-row`).some((row) => row.getAttribute(`aria-current`))).toBe(false)
    })

    it(`opens Limits with the row's group chosen on a click, and no group for a row of none`, async () => {
      const calls = await mount({ read })
      const links = rowLinks()
      expect(links.map((link) => link.getAttribute(`href`))).toEqual([
        `/limits`,
        `/limits`,
        `/limits`,
      ])
      await click(links[1])
      await click(links[2])
      expect(calls.opened).toEqual([PERSONAL.id, null])
    })

    it(`names each row by where it leads and ties its hold and lines to it`, async () => {
      await mount({
        read: {
          ...read,
          accounts: [
            account(`work`, CLIENT, {
              hold: {
                until: `2026-11-29T14:00:00.000Z`,
                reason: `x`,
                failures: false,
                signIn: false,
              },
            }),
            account(`loose`, null),
          ],
        },
      })
      const [work, loose] = rowLinks()
      expect(work.getAttribute(`aria-label`)).toBe(`work, Client A: open Client A's limits`)
      expect(loose.getAttribute(`aria-label`)).toBe(`loose, no group: open limits`)
      const described = (link: Element) =>
        (link.getAttribute(`aria-describedby`) ?? ``).split(` `).map((id) =>
          clean(document.getElementById(id))
        )
      expect(described(work)[0]).toBe(clean(one(`all-groups-hold`)))
      expect(described(work)[1]).toContain(`Today: 3 runs`)
      expect(described(loose)[0]).toBe(T.noGroupLine)
    })
  })
})
