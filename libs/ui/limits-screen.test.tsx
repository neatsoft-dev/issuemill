/**
 * The Limits page, `LimitsScreen`, in a happy-dom page: a group's daily limit field (typing, Enter,
 * Escape, a refused text, a conflict), each project's stepper, `j` and `k`, and the loading, error, empty
 * and offline states, and the line under each setting that says who changed it last.
 */
import { ProjectsScreen, type ProjectsScreenProps } from "./projects-screen.tsx"
import { leadLimitId, LIMITS_COPY_ID, LIMITS_OFFLINE_ID, liveId } from "./limits-parts.tsx"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
// The development checks the SPA loads (`apps/spa/src/main.tsx`), such as a key used twice.
import "preact/debug"
import { act } from "preact/test-utils"
import {
  type EnginePushState,
  type LoadLimits,
  type ProjectListRow,
  Provider,
  type SettingChanges,
  type TestPushRequest,
} from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH } from "./shell/i18n-testing.ts"
import {
  CEILING_ID,
  groupLimitEdit,
  LimitsScreen,
  type LimitsScreenProps,
  LOAD_BUTTON,
  LOAD_FIELD_ID,
  type LoadLimitsRefusal,
  PAUSE_BUTTON,
  pauseEndAt,
} from "./limits-screen.tsx"
import { type LimitsPushes, PUSH_TEST_BUTTON } from "./limits-pushes.tsx"
import { BUDGET_TEXT } from "./budget-field.tsx"
import { LIMITS_TEXT } from "./limits-text.ts"
import { LOADING_DELAY_MS as SKELETON_DELAY_MS } from "./notes/notes-screen.tsx"

const row = (over: Partial<ProjectListRow> = {}): ProjectListRow => ({
  name: `shop`,
  running: 2,
  leadLimit: 3,
  queued: 0,
  needsYou: 0,
  spend7Micros: 0,
  live: false,
  account: `personal`,
  group: null,
  ...over,
})

const PROJECTS = [row(), row({ name: `seed`, running: 0, leadLimit: 0 })]

/** The one group the page shows by default, at $300 a day with $42 spent today. */
const GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d00`
const PERSONAL = { id: GROUP, name: `Personal`, limitUsd: 300, todayMicros: 42_000_000 }

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  Event: globalThis.Event,
  FormData: globalThis.FormData,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    // EnhancedForm reads a form with `new FormData(form)`, which only the DOM's own can do.
    FormData: window.FormData,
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

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })
/** When the device's copy shown in the copy states was taken. */
const COPY_AT = `2026-11-29T07:00:00.000Z`

interface Calls {
  saved: number[]
  limits: [string, number][]
  retried: { projects: number }
  pauses: (string | null)[]
  /** The end each pause call carried, in the same order as `pauses`. */
  ends: (string | null | undefined)[]
  ceilings: number[]
  lives: [string, boolean][]
  loads: LoadLimits[]
}

const newCalls = (): Calls => ({
  saved: [],
  limits: [],
  retried: { projects: 0 },
  pauses: [],
  ends: [],
  ceilings: [],
  lives: [],
  loads: [],
})

async function mountProjects(props: Partial<ProjectsScreenProps> = {}): Promise<Calls> {
  const calls = newCalls()
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={ENGLISH}>
        <FormatContext.Provider value={formats}>
          <ProjectsScreen
            projects={PROJECTS}
            failure={null}
            onRetry={() => {}}
            online
            canEdit
            leadLimitOf={() => ({ value: null, message: null })}
            onLeadLimit={(name, next) => calls.limits.push([name, next])}
            liveMessageOf={() => null}
            onLive={(name, live) => {
              calls.lives.push([name, live])
              return Promise.resolve()
            }}
            projectHref={(name) => `/projects/${name}`}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

/** Renders the page with `props` over the defaults; a second call re-renders the same root. */
async function mount(
  props: Partial<LimitsScreenProps> = {},
  calls: Calls = newCalls(),
  translator = ENGLISH,
): Promise<Calls> {
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <LimitsScreen
            canEditPriorities
            groupLimits={[PERSONAL]}
            onGroupLimit={(_group, next) => {
              calls.saved.push(next)
              return Promise.resolve(null)
            }}
            projects={PROJECTS}
            projectsFailure={null}
            onRetryProjects={() => calls.retried.projects++}
            engine={{ pause: null, ceiling: 4 }}
            pauseMessage={null}
            onPause={(reason, until) => {
              calls.pauses.push(reason)
              calls.ends.push(until)
              return Promise.resolve()
            }}
            ceilingState={{ value: null, message: null }}
            onCeiling={(next) => calls.ceilings.push(next)}
            onLoadLimits={(next) => {
              calls.loads.push(next)
              return Promise.resolve(null)
            }}
            online
            navigate={() => {}}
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
const text = (e2e: string) => (one(e2e)?.textContent ?? ``).replace(/\s+/g, ` `).trim()
const GROUP_EDIT = groupLimitEdit(GROUP)
const editButton = () =>
  document.querySelector<HTMLButtonElement>(`[data-e2e="${GROUP_EDIT}"] button`)
const field = () => document.querySelector<HTMLInputElement>(`[data-e2e="${GROUP_EDIT}"] input`)
const stepper = (name: string) => document.getElementById(leadLimitId(name))
const pauseButton = () => document.querySelector<HTMLButtonElement>(`[data-e2e="${PAUSE_BUTTON}"]`)
const ceiling = () => document.getElementById(CEILING_ID)
const liveSwitch = (name: string) => document.getElementById(liveId(name))
const dialog = (e2e: string) =>
  document.querySelector<HTMLDialogElement>(`dialog[data-e2e="${e2e}"]`)
const confirm = () => document.querySelector(`[data-e2e="limits-dialog-confirm"]`)
const cancel = () => document.querySelector(`[data-e2e="limits-dialog-cancel"]`)
const reason = () => document.querySelector<HTMLInputElement>(`[data-e2e="limits-pause-reason"]`)
/**
 * An element's name, so a focus check compares short strings: comparing happy-dom elements makes
 * a failing assertion print the whole DOM, which runs for minutes.
 */
const nameOf = (element: Element | null | undefined) =>
  element ? element.getAttribute(`aria-label`) ?? `${element.tagName}#${element.id}` : `nothing`
const focused = () => nameOf(document.activeElement)

async function click(element: Element | null) {
  if (!element) throw new Error(`nothing to click`)
  await act(() => {
    element.dispatchEvent(
      new window.MouseEvent(`click`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  })
}

/** Presses `key` on `target`, or on the page. */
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

/**
 * Presses Enter in a form's `field`: the browser then clicks the form's submit button, which
 * happy-dom does not do by itself.
 */
async function enterInForm(field: HTMLInputElement | null) {
  await click(field?.form?.querySelector(`button[type="submit"]`) ?? null)
}

/** Opens the default group's limit field and types `typed` over the number in it. */
async function type(typed: string) {
  await click(editButton())
  const input = field()
  if (!input) throw new Error(`the group limit field did not open`)
  await act(() => {
    input.value = typed
    input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

/** Lets a save's promise settle and the field render what came of it. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

describe(`The Limits page`, () => {
  it(`gives today's spend its own direction, so a right-to-left page reads it in order`, async () => {
    await mount()
    expect(one(`limits-group-spent`)?.getAttribute(`dir`)).toBe(`auto`)
  })

  it(`titles the page and shows a group's limit, its spend today and a link to Projects`, async () => {
    await mount()
    expect(text(`page-title`)).toBe(`Limits`)
    expect(document.body.textContent).toContain(`What the lead may spend and run`)
    expect(text(`limits-group-spent`)).toBe(`$42.00 of $300 spent today`)
    expect(editButton()?.getAttribute(`aria-label`)).toBe(`Change Personal's daily limit, now $300`)
    expect(editButton()?.textContent).toBe(`$300`)
    expect(one(`limits-projects`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/projects`)
    expect(all(`limits-row`)).toHaveLength(0)
  })

  it(`shows the controls beside each project's activity in the API's order`, async () => {
    await mountProjects()
    const rows = all(`projects-row`)
    expect(all(`projects-row-link`).map((link) => link.textContent)).toEqual([`shop`, `seed`])
    expect(rows[0].textContent).toContain(`2 of 3 running`)
    expect(stepper(`shop`)?.textContent).toBe(`3`)
    expect(stepper(`shop`)?.getAttribute(`aria-label`)).toBe(`Lead limit of shop`)
    expect(stepper(`seed`)?.getAttribute(`aria-valuetext`)).toBe(`Unlimited`)
  })

  it(`links to priorities by permission and explains zero beside project controls`, async () => {
    for (const canEdit of [true, false]) {
      await mountProjects({ canEdit })
      const link = root?.querySelector(`a[href="/priorities"]`)
      expect(link?.textContent).toBe(canEdit ? `Edit priorities` : `View priorities`)
      expect(root?.textContent).toContain(
        `Runs that unblock issues and some merge follow-ups can exceed this limit.`,
      )
      expect(root?.textContent).toContain(`0 means Unlimited. Shared limits still apply.`)
      expect(root?.querySelector(`a[href="/limits"]`)?.textContent).toBe(`Limits`)
    }
  })

  it(`keeps controls read-only on a saved copy, offline, or without permission`, async () => {
    for (const props of [{ readAt: COPY_AT }, { online: false }, { canEdit: false }]) {
      const calls = await mountProjects(props)
      expect(stepper(`shop`)?.getAttribute(`aria-disabled`)).toBe(`true`)
      expect((liveSwitch(`shop`) as HTMLButtonElement).disabled).toBe(true)
      await press(`ArrowUp`, stepper(`shop`))
      expect(calls.limits).toEqual([])
    }
  })

  it(`ends with a row that links to Priorities in a finger-sized target`, async () => {
    await mount()
    expect(text(`limits-priorities`)).toContain(`How projects share run time`)
    const link = one(`limits-priorities`)?.querySelector(`a`)
    expect(link?.getAttribute(`href`)).toBe(`/priorities`)
    expect(link?.textContent).toBe(`Edit priorities`)
    expect(link?.className.split(` `)).toEqual(expect.arrayContaining([`min-h-11`, `sm:min-h-9`]))
  })

  it(`links to All groups in a finger-sized target, in the row before Priorities`, async () => {
    await mount()
    expect(text(`limits-all-groups`)).toContain(`Runs, spend and holds of every group`)
    const link = one(`limits-all-groups`)?.querySelector(`a`)
    expect(link?.getAttribute(`href`)).toBe(`/limits/groups`)
    expect(link?.textContent).toBe(`View all groups`)
    expect(link?.className.split(` `)).toEqual(expect.arrayContaining([`min-h-11`, `sm:min-h-9`]))
    expect(one(`limits-all-groups`)?.nextElementSibling?.getAttribute(`data-e2e`)).toBe(
      `limits-priorities`,
    )
  })
})

describe(`The accounts`, () => {
  const READ_AT = `2026-11-12T09:58:00.000Z`
  it(`shows each account's usage as information, with no warning at 99%, and flags one without a sign-in`, async () => {
    await mount({
      accounts: [
        {
          name: `neatsoft`,
          signedIn: true,
          group: null,
          projects: [`ringmaster-next`],
          usage: { session: 99, weekly: 99, readAt: READ_AT },
          hold: null,
        },
        {
          name: `client`,
          signedIn: true,
          group: null,
          projects: [`shop`, `seed`],
          usage: null,
          hold: null,
        },
        {
          name: `other`,
          signedIn: false,
          group: null,
          projects: [],
          usage: { session: 1, weekly: 2, readAt: READ_AT },
          hold: null,
        },
      ],
    })
    const rows = [...document.querySelectorAll(`[data-e2e="limits-account-row"]`)]
    const texts = rows.map((row) => (row.textContent ?? ``).replace(/\s+/g, ` `))
    expect(texts[0]).toContain(`Session 99% · week 99%`)
    expect(rows[0].querySelector(`[data-e2e="limits-account-warning"]`)?.textContent ?? null)
      .toBeNull()
    expect(texts[0]).not.toContain(`start nothing`)
    expect(texts[0]).toContain(`Projects: ringmaster-next`)
    expect(texts[1]).toContain(
      `No recent run reported its usage.`,
    )
    expect(texts[1]).toContain(`Projects: shop, seed`)
    expect(texts[1]).not.toContain(`start nothing`)
    expect(texts[2]).toContain(`No sign-in on this machine: its projects start nothing.`)
    // Usage a past run reported is still a fact, so it stays beside the missing sign-in.
    expect(texts[2]).toContain(`Session 1% · week 2%`)
    expect(texts[2]).toContain(`No project runs on it.`)
  })

  it(`names each signed-in account's agent, and none for an account with no sign-in`, async () => {
    const account = {
      signedIn: true,
      group: null,
      projects: [],
      usage: null,
      hold: null,
    }
    await mount({
      accounts: [
        { ...account, name: `personal`, provider: Provider.Claude },
        { ...account, name: `chatgpt`, provider: Provider.Codex },
        { ...account, name: `google`, provider: Provider.Antigravity },
        { ...account, name: `gone`, signedIn: false },
      ],
    })
    const agents = [...document.querySelectorAll(`[data-e2e="limits-account-row"]`)].map((row) =>
      row.querySelector(`[data-e2e="limits-account-agent"]`)?.textContent ?? null
    )
    expect(agents).toEqual([`Agent: Claude Code`, `Agent: Codex`, `Agent: Antigravity`, null])
    expect(document.body.textContent).toContain(`Accounts`)
    expect(document.body.textContent).not.toContain(`Claude accounts`)
  })

  it(`says an account's projects wait when the account hits its usage limit`, async () => {
    await mount({
      accounts: [{
        name: `personal`,
        signedIn: true,
        group: null,
        projects: [],
        usage: null,
        hold: null,
      }],
    })
    const body = document.body.textContent ?? ``
    expect(body).toContain(`When an account hits its usage limit, its projects start nothing new`)
    expect(body).not.toContain(`When an agent refuses an account`)
  })

  it(`says only that an account with no sign-in and no usage read starts nothing`, async () => {
    await mount({
      accounts: [{
        name: `other`,
        signedIn: false,
        group: null,
        projects: [`seed`],
        usage: null,
        hold: null,
      }],
    })
    expect(text(`limits-account-warning`)).toBe(
      `No sign-in on this machine: its projects start nothing.`,
    )
    expect(one(`limits-account-warning`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(one(`limits-account-not-read`)?.textContent ?? null).toBeNull()
    expect(text(`limits-account-row`)).not.toContain(`No recent run reported its usage.`)
  })

  it(`draws each project name whole in its own block, so a long list wraps only between names`, async () => {
    const projects = [`ringmaster-next`, `shop`, `a-very-long-project-name-for-the-row`]
    await mount({
      accounts: [{
        name: `neatsoft`,
        signedIn: true,
        group: null,
        projects,
        usage: null,
        hold: null,
      }],
    })
    const names = all(`limits-account-project`)
    expect(names.map((name) => name.textContent)).toEqual([
      `ringmaster-next,`,
      `shop,`,
      `a-very-long-project-name-for-the-row`,
    ])
    for (const name of names) expect(name.className).toContain(`inline-block`)
    // The list itself never breaks inside a word; only one name too wide for the row may.
    expect(one(`limits-account-projects`)?.className).not.toContain(`wrap-anywhere`)
    expect(text(`limits-account-projects`)).toBe(
      `Projects: ringmaster-next, shop, a-very-long-project-name-for-the-row`,
    )
  })

  it(`draws a project name listed twice twice, with no duplicate key`, async () => {
    const row = (projects: string[]) => ({
      accounts: [{
        name: `neatsoft`,
        signedIn: true,
        group: null,
        projects,
        usage: null,
        hold: null,
      }],
    })
    const errors: unknown[][] = []
    const error = console.error
    console.error = (...args: unknown[]) => void errors.push(args)
    try {
      await mount(row([`seed`, `seed`, `shop`]))
      await mount(row([`shop`, `seed`, `seed`]))
    } finally {
      console.error = error
    }
    expect(all(`limits-account-project`).map((name) => name.textContent)).toEqual([
      `shop,`,
      `seed,`,
      `seed`,
    ])
    // preact/debug, which the SPA loads in development, says so for a key used twice.
    expect(errors.filter((args) => String(args[0]).includes(`same key`))).toEqual([])
  })

  it(`names each account's group, and offers an unassigned one its groups on a line of their own on a phone`, async () => {
    const assigned: [string, string][] = []
    const groups = [
      { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` },
      { id: `01900000-0000-7000-8000-0000000000a2`, name: `Client` },
    ]
    const base = { signedIn: true, projects: [], usage: null, hold: null }
    await mount({
      accounts: [
        { ...base, name: `neatsoft`, group: groups[0] },
        { ...base, name: `fresh`, group: null },
      ],
      groups,
      onAssignAccount: (account, group) => assigned.push([account, group]),
    })
    expect(text(`limits-account-group`)).toBe(`Group: Personal`)
    expect(text(`limits-account-no-group`)).toBe(
      `No group: it is offered to no project until you assign it.`,
    )
    expect(one(`limits-account-no-group`)?.getAttribute(`dir`)).toBe(`auto`)
    // Only the unassigned account gets the menu, named for it.
    expect(one(`limits-account-assign-neatsoft`)).toBeNull()
    const trigger = one(`limits-account-assign-fresh`)
    expect(trigger?.getAttribute(`aria-label`)).toBe(`Assign to group: fresh`)
    // On a phone the menu sits on its own line under the account, not beside its stats lines.
    const action = trigger?.closest(`dd`)?.className.split(` `) ?? []
    expect(action).toContain(`col-start-1`)
    expect(action).toContain(`sm:col-start-2`)
    await click(trigger)
    const items = all(`limits-account-assign-group`)
    expect(items.map((item) => item.textContent)).toEqual([`Personal`, `Client`])
    await click(items[1])
    expect(assigned).toEqual([[`fresh`, groups[1].id]])
  })

  it(`moves focus to the account's new group line once its assign menu is gone`, async () => {
    const group = { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` }
    const base = { name: `fresh`, signedIn: true, projects: [], usage: null, hold: null }
    const onAssignAccount = () => {}
    await mount({ accounts: [{ ...base, group: null }], groups: [group], onAssignAccount })
    await click(one(`limits-account-assign-fresh`))
    await click(all(`limits-account-assign-group`)[0])
    await mount({ accounts: [{ ...base, group }], groups: [group], onAssignAccount })
    expect(one(`limits-account-assign-fresh`)).toBeNull()
    // Compared as strings: a failing diff of two DOM nodes runs out of memory.
    expect(document.activeElement?.getAttribute(`data-e2e`)).toBe(`limits-account-group`)
    expect(one(`limits-account-group`)?.getAttribute(`tabindex`)).toBe(`-1`)
  })

  it(`says so when an unassigned account has no group to go to`, async () => {
    await mount({
      accounts: [{
        name: `fresh`,
        signedIn: true,
        group: null,
        projects: [],
        usage: null,
        hold: null,
      }],
      groups: [],
      onAssignAccount: () => {},
    })
    expect(one(`limits-account-assign-fresh`)).toBeNull()
    expect(text(`limits-account-row`)).toContain(`You belong to no group to assign it to.`)
    expect(one(`limits-assign-no-groups`)?.getAttribute(`dir`)).toBe(`auto`)
  })

  it(`shows a hold after a refusal at the usage limit with the time it ends, and no other warning`, async () => {
    const until = `2026-11-13T03:00:00.000Z`
    await mount({
      accounts: [{
        name: `personal`,
        signedIn: true,
        group: null,
        projects: [`seed`],
        usage: { session: 100, weekly: 60, readAt: READ_AT },
        hold: {
          until,
          reason: `A run of personal hit its usage limit`,
          failures: false,
          signIn: false,
        },
      }],
    })
    expect(text(`limits-account-hold`)).toBe(
      `Refused at its usage limit. Its projects wait until ${formats.dateTime(until)}.`,
    )
    expect(one(`limits-account-hold`)?.getAttribute(`dir`)).toBe(`auto`)
    // The date keeps its own direction, so an Arabic date format reads whole inside the English.
    expect(one(`limits-account-hold`)?.querySelector(`time`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(one(`limits-account-hold`)?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(until)
    // An expected wait, not a fault: the warning tone, never the danger red of a missing sign-in.
    expect(one(`limits-account-hold`)?.className).toContain(`text-warning`)
    expect(one(`limits-account-warning`)?.textContent ?? null).toBeNull()
  })

  // spy4x/issuemill#937: failed leads hold only their own account.
  it(`says a hold after two failed lead runs is one, with the time it ends`, async () => {
    const until = `2026-11-13T03:00:00.000Z`
    await mount({
      accounts: [{
        name: `chatgpt`,
        signedIn: true,
        group: null,
        projects: [`seed`],
        usage: null,
        hold: {
          until,
          reason: `two lead runs of chatgpt failed in a row`,
          failures: true,
          signIn: false,
        },
      }],
    })
    expect(text(`limits-account-hold`)).toBe(
      `Two lead runs failed in a row. Its projects wait until ${formats.dateTime(until)}.`,
    )
    expect(one(`limits-account-hold`)?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(until)
  })

  it(`says a hold after a refused sign-in is one, not a usage limit`, async () => {
    const until = `2026-11-13T03:00:00.000Z`
    await mount({
      accounts: [{
        name: `personal`,
        signedIn: true,
        group: null,
        projects: [`seed`],
        usage: null,
        hold: { until, reason: `personal needs a sign-in`, failures: false, signIn: true },
      }],
    })
    expect(text(`limits-account-hold`)).toBe(
      `Its provider refused the sign-in. Sign in again; its projects wait until ${
        formats.dateTime(until)
      }.`,
    )
  })

  it(`gives personal no warning when its usage is unknown`, async () => {
    await mount({
      accounts: [{
        name: `personal`,
        signedIn: true,
        group: null,
        projects: [`seed`],
        usage: null,
        hold: null,
      }],
    })
    const row = document.querySelector(`[data-e2e="limits-account-row"]`)
    const text = (row?.textContent ?? ``).replace(/\s+/g, ` `)
    expect(row?.querySelector(`[data-e2e="limits-account-warning"]`)?.textContent ?? null)
      .toBeNull()
    expect(text).toContain(`No recent run reported its usage.`)
    // Its own direction, so a right-to-left page keeps the full stop at the end of the English.
    expect(one(`limits-account-not-read`)?.getAttribute(`dir`)).toBe(`auto`)
  })

  describe(`each account's numbers`, () => {
    const GROUP = { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` }
    const account = {
      name: `neatsoft`,
      signedIn: true,
      group: GROUP,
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
    }
    const lines = () =>
      [...document.querySelectorAll(`[data-e2e="limits-account-stats"]`)].map((line) =>
        line.textContent
      )

    it(`shows today's and 7 days' runs, merged PRs and spend, against the group's limit, each line in its own direction`, async () => {
      await mount({
        accounts: [account],
        groupLimits: [{ ...GROUP, limitUsd: 50, todayMicros: 9_000_000 }],
      })
      expect(lines()).toEqual([
        `Today: 3 runs · 1 merged PR · $4.20 of the group's $50`,
        `7 days: 12 runs · 5 merged PRs · $31.00`,
      ])
      // Each line keeps its own direction, so an Arabic page does not move "7" to the far end.
      expect(
        [...document.querySelectorAll(`[data-e2e="limits-account-stats"]`)].map((line) =>
          line.getAttribute(`dir`)
        ),
      ).toEqual([`auto`, `auto`])
    })

    it(`says "1 run" and "1 merged PR", and no group's limit when its group has none`, async () => {
      const stats = { ...account.stats, runsToday: 1, runs7: 1, mergedToday: 0, merged7: 1 }
      await mount({ accounts: [{ ...account, stats }] })
      expect(lines()).toEqual([
        `Today: 1 run · 0 merged PRs · $4.20`,
        `7 days: 1 run · 1 merged PR · $31.00`,
      ])
    })

    it(`draws no numbers line from a read without them`, async () => {
      const { stats: _, ...older } = account
      await mount({ accounts: [older] })
      expect(lines()).toEqual([])
      expect(document.querySelector(`[data-e2e="limits-account-row"]`)).not.toBeNull()
    })
  })

  describe(`each account's weekly pace`, () => {
    const NOW = Date.parse(`2026-11-30T06:00:00.000Z`)
    const HOUR = 3600_000
    const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString()
    const account = {
      name: `neatsoft`,
      signedIn: true,
      group: null,
      projects: [],
      usage: { session: 40, weekly: 38, readAt: at(-0.05) },
      hold: null,
    }
    const pace = () => document.querySelector<HTMLElement>(`[data-e2e="limits-account-pace"]`)
    // The line as it reads, without the reset's tooltip, which shows only on hover or focus.
    const text = () => {
      const line = pace()?.cloneNode(true) as HTMLElement | undefined
      line?.querySelector(`[role="tooltip"]`)?.remove()
      return (line?.textContent ?? ``).replace(/\s+/g, ` `)
    }

    it(`says how much of the week is left and when it resets while the account is behind pace`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(30), left: 62, pace: 2 } }] })
      expect(pace()?.getAttribute(`data-state`)).toBe(`behind`)
      expect(text()).toBe(`Behind pace: 62% of the week left · resets in 30 hours`)
      expect(pace()?.querySelector(`.font-medium`)?.textContent).toBe(
        `Behind pace: 62% of the week left`,
      )
      const time = pace()?.querySelector(`time`)
      expect(time?.getAttribute(`dateTime`)).toBe(at(30))
      expect(time?.hasAttribute(`title`)).toBe(false)
    })

    it(`puts the reset time in a button whose tooltip, on keyboard focus, gives the exact reset`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(30), left: 62, pace: 2 } }] })
      const button = pace()?.querySelector(`time`)?.closest(`button`)
      expect(button?.getAttribute(`aria-label`)).toBe(`in 30 hours`)
      await act(() => (button as HTMLElement | null | undefined)?.focus())
      expect(document.activeElement === button).toBe(true)
      const tip = document.getElementById(button?.getAttribute(`aria-describedby`) ?? ``)
      expect(tip?.getAttribute(`role`)).toBe(`tooltip`)
      expect(tip?.hidden).toBe(false)
      expect(tip?.textContent).toBe(formats.exact(at(30)))
    })

    it(`says the account is on pace and when its week resets, with nothing standing out`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(72), left: 62, pace: 0 } }] })
      expect(pace()?.getAttribute(`data-state`)).toBe(`on`)
      expect(text()).toBe(`On pace · week resets in 3 days`)
      expect(pace()?.querySelector(`.font-medium`)).toBeNull()
      expect(pace()?.className).not.toMatch(/warning|danger/)
    })

    it(`says the week reset with no run reading it since once the reset has passed`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(-3), left: 62, pace: 0 } }] })
      expect(pace()?.getAttribute(`data-state`)).toBe(`reset`)
      expect(text()).toBe(`Week reset 3 hours ago · no run has read it since`)
    })

    it(`says the week reset, not behind pace, once the reset has passed on an account behind pace`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(-3), left: 62, pace: 2 } }] })
      expect(pace()?.getAttribute(`data-state`)).toBe(`reset`)
      expect(text()).toBe(`Week reset 3 hours ago · no run has read it since`)
    })

    it(`counts a reset more than two days past in days`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: { resetsAt: at(-50), left: 62, pace: 0 } }] })
      expect(pace()?.getAttribute(`data-state`)).toBe(`reset`)
      expect(text()).toBe(`Week reset 2 days ago · no run has read it since`)
    })

    it(`draws no pace line while the reset is unknown, or from an older server's read`, async () => {
      using _time = new FakeTime(NOW)
      await mount({ accounts: [{ ...account, week: null }] })
      expect(pace()).toBeNull()
      await mount({ accounts: [account] })
      expect(pace()).toBeNull()
    })

    it(`keeps the pace line under "No recent run reported its usage." when the reading is old`, async () => {
      using _time = new FakeTime(NOW)
      await mount({
        accounts: [{ ...account, usage: null, week: { resetsAt: at(72), left: 62, pace: 0 } }],
      })
      const row = document.querySelector(`[data-e2e="limits-account-row"]`)!
      const lines = [...row.querySelectorAll(`[data-e2e]`)].map((el) => el.getAttribute(`data-e2e`))
      expect(lines.indexOf(`limits-account-not-read`)).toBeGreaterThan(-1)
      expect(lines.indexOf(`limits-account-pace`)).toBe(
        lines.indexOf(`limits-account-not-read`) + 1,
      )
      expect(text()).toBe(`On pace · week resets in 3 days`)
    })

    it(`marks the reset time to stay on one line and lets the browser set the direction on a right-to-left page`, async () => {
      using _time = new FakeTime(NOW)
      document.documentElement.dir = `rtl`
      try {
        await mount({ accounts: [{ ...account, week: { resetsAt: at(30), left: 62, pace: 2 } }] })
        expect(pace()?.getAttribute(`dir`)).toBe(`auto`)
        expect(pace()?.className).toContain(`text-start`)
        expect(pace()?.className).not.toMatch(/wrap-anywhere|text-left|text-right/)
        const time = pace()?.querySelector(`time`)
        expect(time?.getAttribute(`dir`)).toBe(`auto`)
        // "resets" and the time stay together; the tooltip after them shows only on hover or focus.
        expect(time?.closest(`.whitespace-nowrap`)?.textContent).toMatch(/^resets in 30 hours/)
      } finally {
        document.documentElement.dir = ``
      }
    })
  })

  it(`draws no accounts group before a read carries them`, async () => {
    await mount()
    expect(document.querySelector(`[data-e2e="limits-accounts"]`)).toBeNull()
  })
})

describe(`A group's daily limit field`, () => {
  it(`opens with the number selected, saves the typed number once on Enter and gives focus back`, async () => {
    const calls = await mount()
    await click(editButton())
    expect(field()?.value).toBe(`$300`)
    expect(field()?.getAttribute(`aria-label`)).toBe(`Personal's daily limit in dollars`)
    expect(focused()).toBe(nameOf(field()))
    await press(`Escape`, field())
    expect(focused()).toBe(nameOf(editButton()))
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([150])
    expect(field()).toBeNull()
    expect(focused()).toBe(nameOf(editButton()))
  })

  it(`saves nothing on Escape and gives focus back to its edit button, nor saves the number it has`, async () => {
    const calls = await mount()
    await type(`150`)
    await press(`Escape`, field())
    expect(field()).toBeNull()
    expect(focused()).toBe(nameOf(editButton()))
    await type(`$300`)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([])
  })

  it(`sends nothing for the limit it has, however it is written`, async () => {
    const calls = await mount()
    for (const typed of [`300`, `300.00`, `$ 300`]) {
      await type(typed)
      await press(`Enter`, field())
      await settle()
      expect(field()).toBeNull()
    }
    expect(calls.saved).toEqual([])
  })

  it(`sends nothing on blur for the opening limit even after a newer read`, async () => {
    const calls = await mount()
    for (const typed of [`$300`, `300.00`]) {
      await mount({}, calls)
      await type(typed)
      await mount({ groupLimits: [{ ...PERSONAL, limitUsd: 200 }] }, calls)
      await act(() => field()!.blur())
      await settle()
      expect(field()).toBeNull()
      expect(calls.saved).toEqual([])
    }
  })

  for (const typed of [`abc`, `150.5`, `-1`, `1e3`, `2147483648`]) {
    it(`refuses "${typed}" without sending it and keeps the field open with how to fix it`, async () => {
      const calls = await mount()
      await type(typed)
      await press(`Enter`, field())
      await settle()
      expect(calls.saved).toEqual([])
      expect(field()?.value).toBe(typed)
      const said = document.getElementById(field()!.getAttribute(`aria-describedby`)!)
      expect(said?.textContent).toBe(BUDGET_TEXT.budgetInvalid)
      expect(said?.textContent).toBe(
        `Choose a whole number of dollars, 0 or more. Nothing was saved.`,
      )
    })
  }

  it(`accepts 0, 3000 and the largest whole number the database holds, with no business maximum`, async () => {
    const calls = await mount()
    await type(`0`)
    await press(`Enter`, field())
    await settle()
    await type(`3,000`)
    await press(`Enter`, field())
    await settle()
    await type(`2147483647`)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([0, 3000, 2147483647])
  })

  it(`after a conflict shows the limit now in the open field once the read has it, and Enter keeps it`, async () => {
    const message =
      `Personal's daily limit changed since you opened this page. It's now $200. Nothing was saved.`
    const calls = await mount({
      onGroupLimit: (_group, next) => {
        calls.saved.push(next)
        return Promise.resolve(message)
      },
    })
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([150])
    expect(field()?.value).toBe(`150`)
    // The page's read now holds 200: the field shows it, and Enter keeps it and sends nothing more.
    await mount({ groupLimits: [{ ...PERSONAL, limitUsd: 200 }] }, calls)
    expect(field()?.value).toBe(`$200`)
    expect(focused()).toBe(nameOf(field()))
    const said = document.getElementById(field()!.getAttribute(`aria-describedby`)!)
    expect(said?.textContent).toBe(message)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([150])
    expect(field()).toBeNull()
  })

  it(`after a conflict whose read arrived before the answer shows the limit now at once`, async () => {
    const message = `Personal's daily limit changed since you opened this page.`
    const calls: Calls = newCalls()
    const onGroupLimit = async (_group: string, next: number) => {
      calls.saved.push(next)
      await mount({ groupLimits: [{ ...PERSONAL, limitUsd: 200 }], onGroupLimit }, calls)
      return message
    }
    await mount({ onGroupLimit }, calls)
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(field()?.value).toBe(`$200`)
    expect(text(GROUP_EDIT)).toContain(message)
  })

  it(`shows a newer read on refusal and ignores it once the field reopens`, async () => {
    const calls = await mount()
    await type(`150`)
    await mount({
      groupLimits: [{ ...PERSONAL, limitUsd: 200 }],
      onGroupLimit: () => Promise.resolve(`Changed elsewhere`),
    }, calls)
    await press(`Enter`, field())
    await settle()
    expect(field()?.value).toBe(`$200`)
    await press(`Escape`, field())
    await mount({}, calls)
    await type(`200`)
    await press(`Enter`, field())
    await settle()
    expect(calls.saved).toEqual([200])
  })

  it(`uses the limit shown after a refusal for the next edit despite another read`, async () => {
    const sent: number[][] = []
    const onGroupLimit: LimitsScreenProps[`onGroupLimit`] = (_group, next, opened) => {
      sent.push([next, opened])
      return Promise.resolve(`Changed elsewhere`)
    }
    await mount({ onGroupLimit })
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    await mount({ groupLimits: [{ ...PERSONAL, limitUsd: 200 }], onGroupLimit })
    expect(field()?.value).toBe(`$200`)
    await mount({ groupLimits: [{ ...PERSONAL, limitUsd: 100 }], onGroupLimit })
    field()!.value = `75`
    await press(`Enter`, field())
    await settle()
    expect(sent).toEqual([[150, 300], [75, 200]])
    expect(field()?.value).toBe(`$100`)
  })

  it(`keeps the typed number after a refusal while the limit stays the same`, async () => {
    await mount({ onGroupLimit: () => Promise.resolve(BUDGET_TEXT.budgetFailed) })
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(field()?.value).toBe(`150`)
    expect(focused()).toBe(nameOf(field()))
    expect(text(GROUP_EDIT)).toContain(BUDGET_TEXT.budgetFailed)
  })
})

describe(`The group limits`, () => {
  const OWN = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
  const NEW = `01a1cc62-8ac8-75b4-ba95-0229c4530d02`
  const LIMITS = [
    { id: OWN, name: `Clients`, limitUsd: 50, todayMicros: 12_500_000 },
    { id: NEW, name: `Fresh`, limitUsd: 0, todayMicros: 0 },
  ]
  const groupButton = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-e2e="${groupLimitEdit(id)}"] button`)
  const groupField = (id: string) =>
    document.querySelector<HTMLInputElement>(`[data-e2e="${groupLimitEdit(id)}"] input`)

  /** Mounts the page with {@link LIMITS} and a saver that records and answers `answer`. */
  function mountGroups(answer: string | null = null) {
    const saved: [string, number][] = []
    const mounted = mount({
      groupLimits: LIMITS,
      onGroupLimit: (group, next) => {
        saved.push([group, next])
        return Promise.resolve(answer)
      },
    })
    return { saved, mounted }
  }

  it(`shows each group's spend today against its limit, and says a group with none set starts nothing`, async () => {
    await mountGroups().mounted
    const rows = all(`limits-group-row`)
    expect(rows.map((row) => row.textContent?.replace(/\s+/g, ` `).trim())).toEqual([
      `Clients$12.50 of $50 spent today$50`,
      `Fresh$0.00 spent today${LIMITS_TEXT.groupLimitUnset}$0`,
    ])
    expect(groupButton(OWN)?.getAttribute(`aria-label`)).toBe(
      `Change Clients's daily limit, now $50`,
    )
    // The field gives its button the 44 px phone target (`TOUCH_HEIGHT`).
    expect(one(groupLimitEdit(OWN))?.className).toContain(`[&>button]:min-h-11`)
  })

  /** Mounts one Clients group with `limitUsd` and today's spend in micros. */
  const mountClients = (limitUsd: number, todayMicros: number) =>
    mount({
      groupLimits: [{ id: OWN, name: `Clients`, limitUsd, todayMicros }],
      onGroupLimit: () => Promise.resolve(null),
    })

  it(`says a group whose spend reached its limit starts nothing new today, without the near line`, async () => {
    await mountClients(10, 10_000_000)
    expect(text(`limits-group-spent`)).toBe(`$10.00 of $10 spent today`)
    expect(text(`limits-group-warning`)).toBe(LIMITS_TEXT.groupLimitAt)
    expect(one(`limits-group-warning`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(one(`limits-group-near`)).toBeNull()
  })

  it(`shows no near line for a group below 80% of its limit`, async () => {
    await mountClients(50, 12_500_000)
    expect(text(`limits-group-spent`)).toBe(`$12.50 of $50 spent today`)
    expect(one(`limits-group-near`)).toBeNull()
    expect(one(`limits-group-warning`)).toBeNull()
  })

  it(`shows the near line once a group's spend is exactly 80% of its limit`, async () => {
    await mountClients(50, 40_000_000)
    expect(text(`limits-group-spent`)).toBe(`$40.00 of $50 spent today`)
    expect(text(`limits-group-near`)).toBe(LIMITS_TEXT.groupLimitNear(`$10.00`))
  })

  it(`writes a group's spend in cents and says calmly what is left close to its limit`, async () => {
    await mountClients(20, 19_600_000)
    expect(text(`limits-group-spent`)).toBe(`$19.60 of $20 spent today`)
    expect(text(`limits-group-near`)).toBe(`Close to its limit: $0.40 left today.`)
    expect(one(`limits-group-near`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(one(`limits-group-near`)?.classList.contains(`text-danger`)).toBe(false)
    expect(one(`limits-group-near`)?.classList.contains(`text-muted`)).toBe(true)
    expect(one(`limits-group-warning`)).toBeNull()
  })

  it(`shows no near line for a group with no limit set`, async () => {
    await mountClients(0, 0)
    expect(text(`limits-group-spent`)).toBe(`$0.00 spent today`)
    expect(text(`limits-group-warning`)).toBe(LIMITS_TEXT.groupLimitUnset)
    expect(one(`limits-group-near`)).toBeNull()
  })

  it(`saves the typed limit for that group once on Enter and gives focus back`, async () => {
    const { saved, mounted } = mountGroups()
    await mounted
    await click(groupButton(NEW))
    const input = groupField(NEW)!
    expect(input.getAttribute(`aria-label`)).toBe(`Fresh's daily limit in dollars`)
    await act(() => {
      input.value = `40`
      input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    await press(`Enter`, input)
    await settle()
    expect(saved).toEqual([[NEW, 40]])
    expect(groupField(NEW)).toBeNull()
    expect(focused()).toBe(nameOf(groupButton(NEW)))
  })

  it(`keeps the field open with the API's words after a refusal`, async () => {
    const { saved, mounted } = mountGroups(`Nothing was saved.`)
    await mounted
    await click(groupButton(OWN))
    await act(() => {
      groupField(OWN)!.value = `60`
      groupField(OWN)!.dispatchEvent(
        new window.Event(`input`, { bubbles: true }) as unknown as Event,
      )
    })
    await press(`Enter`, groupField(OWN))
    await settle()
    expect(saved).toEqual([[OWN, 60]])
    expect(text(groupLimitEdit(OWN))).toContain(`Nothing was saved.`)
  })

  it(`closes a group's field opened by a click on Escape, saves nothing and gives focus back`, async () => {
    const { saved, mounted } = mountGroups()
    await mounted
    await click(groupButton(NEW))
    const input = groupField(NEW)!
    await act(() => {
      input.value = `40`
      input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    await press(`Escape`, input)
    await settle()
    expect(groupField(NEW)).toBeNull()
    expect(saved).toEqual([])
    expect(focused()).toBe(nameOf(groupButton(NEW)))
  })

  it(`draws no group limits before a read carries them`, async () => {
    await mount({ groupLimits: undefined })
    expect(one(`limits-groups`)).toBeNull()
  })
})

describe(`The lead limits`, () => {
  it(`report each step of one row at once, from the buttons, the arrows, a digit, Home and End`, async () => {
    const calls = await mountProjects()
    await click(stepper(`shop`)!.parentElement!.querySelector(`button[aria-label="Increase"]`))
    await press(`ArrowDown`, stepper(`shop`))
    await press(`0`, stepper(`shop`))
    await press(`End`, stepper(`seed`))
    await press(`Home`, stepper(`shop`))
    expect(calls.limits).toEqual([
      [`shop`, 4],
      [`shop`, 2],
      [`shop`, 0],
      [`seed`, 10],
      [`shop`, 0],
    ])
  })

  it(`show the value being saved over the one read`, async () => {
    await mountProjects({
      leadLimitOf: (name) => ({ value: name === `seed` ? 5 : null, message: null }),
    })
    expect(stepper(`seed`)?.textContent).toBe(`5`)
    expect(stepper(`shop`)?.textContent).toBe(`3`)
  })

  it(`show why a change was refused under that row only, tied to its stepper`, async () => {
    const message =
      `The lead limit changed since you opened this page. It's now 4. Nothing was saved.`
    await mountProjects({
      leadLimitOf: (name) => ({ value: null, message: name === `seed` ? message : null }),
    })
    expect(all(`limits-lead-message`).map((e) => e.textContent)).toEqual([message])
    expect(stepper(`seed`)?.getAttribute(`aria-describedby`)).toBe(`${leadLimitId(`seed`)}-message`)
    expect(stepper(`shop`)?.hasAttribute(`aria-describedby`)).toBe(false)
    // A row with no message keeps no empty line under its link.
    expect(document.getElementById(`${leadLimitId(`shop`)}-message`)).toBeNull()
  })
})

/** Types `typed` into the open pause dialog's reason field. */
async function typeReason(typed: string) {
  const input = reason()
  if (!input) throw new Error(`the pause dialog is not open`)
  await act(() => {
    input.value = typed
    input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

describe(`The engine group`, () => {
  it(`comes first, with the pause running, a quiet Pause… button and the ceiling's stepper`, async () => {
    await mount()
    const groups = all(`limits-engine`).concat(all(`limits-groups`))
    expect(groups.map((group) => group.querySelector(`h2, h3`)?.textContent)).toEqual([
      `Engine`,
      `Group limits`,
    ])
    expect(text(`limits-engine`)).toContain(
      `Pause stops new runs; runs already going finish. The ceiling caps lead runs across every project.`,
    )
    expect(text(`limits-pause-status`)).toBe(`Running`)
    expect(pauseButton()?.textContent).toBe(`Pause…`)
    // Secondary, never the page's primary action, and finger-sized.
    expect(pauseButton()?.className.split(` `)).toEqual(
      expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
    )
    expect(pauseButton()?.className).not.toContain(`bg-primary`)
    expect(ceiling()?.getAttribute(`aria-label`)).toBe(`Lead ceiling`)
    expect(ceiling()?.textContent).toBe(`4`)
    expect(text(`limits-ceiling-row`)).toContain(
      `Maximum simultaneous lead runs across all projects. Off removes this ceiling. Project limits still apply.`,
    )
    expect(one(`limits-ceiling-help`)?.getAttribute(`dir`)).toBe(`auto`)
    // On a phone the stepper goes under the help text; from `sm` it sits beside it. The pause
    // button is narrow, so its row keeps it beside the status.
    expect(one(`limits-ceiling-row`)?.className.split(` `)).toEqual(
      expect.arrayContaining([`grid-cols-1`, `sm:grid-cols-[minmax(0,1fr)_auto]`]),
    )
    expect(one(`limits-pause-row`)?.className.split(` `)).not.toContain(`grid-cols-1`)
    await mount({ engine: { pause: null, ceiling: 0 } })
    expect(ceiling()?.getAttribute(`aria-valuetext`)).toBe(`Off`)
  })

  it(`pauses only after the dialog has a reason of 1 to 300 characters, sent trimmed`, async () => {
    const calls = await mount()
    await click(pauseButton())
    expect(dialog(`limits-pause-dialog`)?.open).toBe(true)
    expect(text(`limits-pause-dialog`)).toContain(`Pause the engine?`)
    expect(text(`limits-pause-dialog`)).toContain(
      `No new run starts while the engine is paused. Runs already going finish.`,
    )
    expect(one(`limits-pause-body`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(document.querySelector(`label[for="${reason()?.id}"]`)?.textContent).toContain(`Reason`)
    expect(confirm()?.textContent).toBe(`Pause`)
    for (const typed of [``, `   `, `x`.repeat(301)]) {
      await typeReason(typed)
      await click(confirm())
      await settle()
      expect(calls.pauses).toEqual([])
      expect(focused()).toBe(nameOf(reason()))
      const said = document.getElementById(reason()!.getAttribute(`aria-describedby`)!)
      expect(said?.textContent).toBe(
        typed.length > 300 ? `Keep the reason to 300 characters.` : `Say why you pause the engine.`,
      )
    }
    await typeReason(`  ${`x`.repeat(299)}  `)
    await click(confirm())
    await settle()
    expect(calls.pauses).toEqual([`x`.repeat(299)])
    expect(dialog(`limits-pause-dialog`)).toBeNull()
  })

  it(`keeps the pause dialog open and busy until the API answered`, async () => {
    let answer = () => {}
    let count = 0
    await mount({
      onPause: () =>
        new Promise<void>((resolve) => {
          count++
          answer = resolve
        }),
    })
    await click(pauseButton())
    await typeReason(`deploy freeze`)
    await click(confirm())
    expect(dialog(`limits-pause-dialog`)?.open).toBe(true)
    expect(confirm()?.getAttribute(`aria-busy`)).toBe(`true`)
    await click(confirm())
    expect(count).toBe(1)
    answer()
    await settle()
    expect(dialog(`limits-pause-dialog`)).toBeNull()
  })

  it(`sends nothing when the pause dialog is cancelled, and gives focus back to its button`, async () => {
    const calls = await mount()
    pauseButton()!.focus()
    await click(pauseButton())
    await typeReason(`deploy freeze`)
    await click(cancel())
    expect(dialog(`limits-pause-dialog`)).toBeNull()
    expect(calls.pauses).toEqual([])
    expect(focused()).toBe(nameOf(pauseButton()))
  })

  it(`shows the reason while paused and resumes only after its own dialog confirmed`, async () => {
    const calls = await mount({ engine: { pause: `deploy freeze`, ceiling: 4 } })
    expect(text(`limits-pause-status`)).toBe(`Paused: deploy freeze`)
    expect(pauseButton()?.textContent).toBe(`Resume`)
    await click(pauseButton())
    expect(text(`limits-resume-dialog`)).toContain(`Resume the engine?`)
    expect(text(`limits-resume-dialog`)).toContain(`New runs start again.`)
    expect(reason()).toBeNull()
    await click(cancel())
    expect(calls.pauses).toEqual([])
    await click(pauseButton())
    expect(confirm()?.textContent).toBe(`Resume`)
    await click(confirm())
    await settle()
    expect(calls.pauses).toEqual([null])
    expect(dialog(`limits-resume-dialog`)).toBeNull()
  })

  it(`shows why a pause was refused under its row, tied to its button`, async () => {
    const message = `The pause changed since you opened this page.`
    await mount({ pauseMessage: message })
    expect(text(`limits-pause-message`)).toBe(message)
    expect(pauseButton()?.getAttribute(`aria-describedby`)).toBe(`${PAUSE_BUTTON}-message`)
  })

  /** The pause dialog's end chip `value` (its radio). */
  const endChip = (value: string) =>
    document.querySelector<HTMLInputElement>(`[data-e2e="limits-pause-end-${value}"]`)
  const CLOCK = new Date(`2026-11-30T10:00:00.000Z`)

  /** Opens the pause dialog at `CLOCK`, types a reason, picks `choice` (none: the default), confirms. */
  async function pauseWith(choice: string | null, now: Date = CLOCK): Promise<Calls> {
    const calls = await mount({ now: () => now })
    await click(pauseButton())
    await typeReason(`until night`)
    if (choice !== null) await click(endChip(choice))
    await click(confirm())
    await settle()
    return calls
  }

  for (
    const [choice, minutes] of [[`30`, 30], [`60`, 60], [`120`, 120], [`240`, 240], [
      `480`,
      480,
    ]] as const
  ) {
    it(`pauses until ${minutes} minutes after the clock at confirm with preset ${choice}`, async () => {
      const calls = await pauseWith(choice)
      expect(calls.pauses).toEqual([`until night`])
      expect(calls.ends).toEqual([new Date(CLOCK.getTime() + minutes * 60_000).toISOString()])
    })
  }

  it(`offers nine end choices as one radio group named Resume, In 1 hour checked`, async () => {
    await mount()
    await click(pauseButton())
    const radios = [
      ...document.querySelectorAll<HTMLInputElement>(`input[name="limits-pause-end"]`),
    ]
    expect(radios.map((radio) => radio.closest(`label`)?.textContent)).toEqual([
      `In 30 min`,
      `In 1 hour`,
      `In 2 hours`,
      `In 4 hours`,
      `In 8 hours`,
      `Tomorrow 09:00`,
      `In hours and minutes`,
      `At a date and time`,
      `Until I resume`,
    ])
    expect(radios.every((radio) => radio.type === `radio`)).toBe(true)
    expect(radios.filter((radio) => radio.checked).map((radio) => radio.value)).toEqual([`60`])
    expect(radios[0].closest(`fieldset`)?.querySelector(`legend`)?.textContent).toBe(`Resume`)
  })

  const custom = (name: string) => document.querySelector<HTMLInputElement>(`#limits-pause-${name}`)
  const preview = () => one(`limits-pause-preview`)?.querySelector(`time`)?.getAttribute(`datetime`)
  async function edit(name: string, value: string) {
    const input = custom(name)!
    await act(() => {
      input.value = value
      input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
  }

  it(`keeps both drafts through chip changes and discards them on close`, async () => {
    await mount({ now: () => new Date(2026, 10, 30, 18) })
    await click(pauseButton())
    await click(endChip(`duration`))
    expect(custom(`date`)).toBeNull()
    expect(custom(`hours`)?.value).toBe(`1`)
    await edit(`minutes`, `45`)
    await click(endChip(`date`))
    expect(custom(`hours`)).toBeNull()
    expect(custom(`date`)?.value).toBe(`2026-12-01T09:00`)
    await edit(`date`, `2026-12-02T10:00`)
    await click(endChip(`duration`))
    expect(custom(`minutes`)?.value).toBe(`45`)
    await click(endChip(`date`))
    expect(custom(`date`)?.value).toBe(`2026-12-02T10:00`)
    await click(cancel())
    await click(pauseButton())
    await click(endChip(`duration`))
    expect(custom(`minutes`)?.value).toBe(`0`)
    await click(endChip(`date`))
    expect(custom(`date`)?.value).toBe(`2026-12-01T09:00`)
  })

  it(`refreshes the preview for every preset and counts a duration from confirm`, async () => {
    using clock = new FakeTime(CLOCK)
    const calls = await mount()
    await click(pauseButton())
    await typeReason(`work`)
    for (const choice of [`30`, `60`, `120`, `240`, `480`, `tomorrow`]) {
      await click(endChip(choice))
      expect(preview()).toBe(pauseEndAt(choice, CLOCK))
    }
    await click(endChip(`never`))
    expect(text(`limits-pause-preview`)).toBe(`Stays paused until you resume it.`)
    await click(endChip(`duration`))
    await edit(`minutes`, `45`)
    expect(preview()).toBe(`2026-11-30T11:45:00.000Z`)
    await act(() => {
      clock.tick(60_000)
    })
    expect(preview()).toBe(`2026-11-30T11:46:00.000Z`)
    clock.tick(500)
    await click(confirm())
    expect(calls.ends).toEqual([`2026-11-30T11:46:00.500Z`])
  })

  for (
    const [hours, minutes, total] of [[``, `90`, 90], [`0`, `90`, 90], [
      `8784`,
      ``,
      527040,
    ]] as const
  ) {
    it(`accepts ${hours || "blank"} hours and ${minutes || "blank"} minutes`, async () => {
      const calls = await mount({ now: () => CLOCK })
      await click(pauseButton())
      await typeReason(`work`)
      await click(endChip(`duration`))
      await edit(`hours`, hours)
      await edit(`minutes`, minutes)
      await click(confirm())
      expect(calls.ends).toEqual([new Date(+CLOCK + total * 60_000).toISOString()])
    })
  }

  it(`checks the reason first then focuses each invalid duration without sending`, async () => {
    const calls = await mount()
    await click(pauseButton())
    await click(endChip(`duration`))
    await edit(`hours`, `-1`)
    await click(confirm())
    expect(document.activeElement).toBe(reason())
    await typeReason(`work`)
    for (
      const [hours, minutes, target, message] of [
        [`-1`, `0`, `hours`, `Use whole numbers, 0 or more.`],
        [`1`, `0.5`, `minutes`, `Use whole numbers, 0 or more.`],
        [``, ``, `hours`, `Enter at least 1 minute.`],
        [`0`, `0`, `hours`, `Enter at least 1 minute.`],
        [`8784`, `1`, `hours`, `A pause can last 366 days at most.`],
      ]
    ) {
      await edit(`hours`, hours)
      await edit(`minutes`, minutes)
      await click(confirm())
      expect(text(`limits-pause-dialog`)).toContain(message)
      expect(document.activeElement).toBe(custom(target))
      expect(one(`limits-pause-preview`)).toBeNull()
      expect(calls.ends).toEqual([])
    }
  })

  it(`rechecks a device date at confirm and accepts exactly 366 days`, async () => {
    const chosen = new Date(2027, 0, 2, 12, 34)
    let now = new Date(+chosen - 366 * 86_400_000 - 1)
    const calls = await mount({ now: () => now })
    await click(pauseButton())
    await typeReason(`work`)
    await click(endChip(`date`))
    for (
      const [value, message] of [
        [`0002-01-01T12:34`, `Pick a date and time.`],
        [``, `Pick a date and time.`],
        [`2027-01-02T12:34`, `Pick a time within 366 days.`],
        [`2027-01-02T12:33`, `That time has passed. Pick a later one.`],
      ]
    ) {
      await edit(`date`, value)
      if (value.endsWith(`33`)) {
        expect(preview()).toBe(new Date(+chosen - 60_000).toISOString())
        now = chosen
      }
      await click(confirm())
      expect(text(`limits-pause-dialog`)).toContain(message)
      expect(document.activeElement).toBe(custom(`date`))
      expect(one(`limits-pause-preview`)).toBeNull()
      expect(calls.ends).toEqual([])
    }
    now = new Date(+chosen - 366 * 86_400_000)
    await edit(`date`, `2027-01-02T12:34`)
    await click(confirm())
    expect(calls.ends).toEqual([chosen.toISOString()])
  })

  it(`pauses for 1 hour when no end was chosen`, async () => {
    const calls = await pauseWith(null)
    expect(calls.ends).toEqual([new Date(CLOCK.getTime() + 60 * 60_000).toISOString()])
  })

  it(`pauses until 09:00 local the next day when Tomorrow 09:00 is chosen late in the evening`, async () => {
    const calls = await pauseWith(`tomorrow`, new Date(2026, 10, 30, 22, 0))
    expect(calls.ends).toEqual([new Date(2026, 11, 1, 9, 0).toISOString()])
  })

  it(`pauses until 09:00 of the next calendar day, never today, when Tomorrow 09:00 is chosen after midnight`, () => {
    expect(pauseEndAt(`tomorrow`, new Date(2026, 10, 30, 1, 0)))
      .toBe(new Date(2026, 11, 1, 9, 0).toISOString())
  })

  it(`pauses with no end when Until I resume is chosen`, async () => {
    const calls = await pauseWith(`never`)
    expect(calls.pauses).toEqual([`until night`])
    expect(calls.ends).toEqual([null])
  })

  it(`sends nothing for an empty reason with a preset chosen, and focuses the reason`, async () => {
    const calls = await mount({ now: () => CLOCK })
    await click(pauseButton())
    await click(endChip(`30`))
    await click(confirm())
    await settle()
    expect(calls.pauses).toEqual([])
    expect(focused()).toBe(nameOf(reason()))
    expect(endChip(`30`)?.checked).toBe(true)
  })

  it(`shows the end's time alone when the pause ends today`, async () => {
    await mount({
      engine: { pause: `until night`, pauseUntil: `2026-11-30T18:30:00.000Z`, ceiling: 4 },
      now: () => CLOCK,
    })
    expect(text(`limits-pause-status`)).toBe(`Paused until 18:30: until night`)
    expect(one(`limits-pause-status`)?.querySelector(`time`)?.getAttribute(`datetime`))
      .toBe(`2026-11-30T18:30:00.000Z`)
  })

  it(`shows the end's date and time when the pause ends on another day`, async () => {
    await mount({
      engine: { pause: `until night`, pauseUntil: `2026-12-01T09:00:00.000Z`, ceiling: 4 },
      now: () => CLOCK,
    })
    expect(text(`limits-pause-status`)).toBe(
      `Paused until ${formats.dateTime(`2026-12-01T09:00:00.000Z`)}: until night`,
    )
  })

  it(`reports each ceiling step at once and shows the value being saved and a refusal`, async () => {
    const calls = await mount()
    await click(ceiling()!.parentElement!.querySelector(`button[aria-label="Increase"]`))
    await press(`End`, ceiling())
    await press(`Home`, ceiling())
    expect(calls.ceilings).toEqual([5, 99, 0])
    const message = `The lead ceiling changed since you opened this page. It's now 6.`
    await mount({ ceilingState: { value: 7, message } }, calls)
    expect(ceiling()?.textContent).toBe(`7`)
    expect(text(`limits-ceiling-message`)).toBe(message)
    expect(ceiling()?.getAttribute(`aria-describedby`)).toBe(`${CEILING_ID}-message`)
  })
})

describe(`The live switches`, () => {
  it(`show Automation and its state with a stable name and explain both effects`, async () => {
    await mountProjects({ projects: [row(), row({ name: `seed`, live: true })] })
    for (const [name, live] of [[`shop`, `false`], [`seed`, `true`]]) {
      expect(liveSwitch(name)?.getAttribute(`role`)).toBe(`switch`)
      expect(liveSwitch(name)?.getAttribute(`aria-label`)).toBe(`Automation: ${name}`)
      expect(liveSwitch(name)?.getAttribute(`aria-checked`)).toBe(live)
      // The word is part of the same label, a finger-sized target that presses the switch.
      const label = liveSwitch(name)!.closest(`label`)
      expect(label?.textContent).toBe(`Automation${live === `true` ? `On` : `Off`}`)
      const help = document.getElementById(liveSwitch(name)!.getAttribute(`aria-describedby`)!)
      expect(help?.textContent).toContain(`new runs and automatic merges`)
      expect(help?.textContent).toContain(`Existing runs can finish`)
      expect(label?.className.split(` `)).toEqual(
        expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
      )
    }
  })

  it(`set a project live only after its dialog confirmed, and leave it as it was on Cancel`, async () => {
    const calls = await mountProjects()
    await click(liveSwitch(`shop`))
    expect(text(`limits-live-dialog`)).toContain(`Turn on Automation for shop?`)
    expect(text(`limits-live-dialog`)).toContain(
      `Issuemill can start runs and merge pull requests as your settings allow.`,
    )
    await click(cancel())
    expect(dialog(`limits-live-dialog`)).toBeNull()
    expect(calls.lives).toEqual([])
    expect(liveSwitch(`shop`)?.getAttribute(`aria-checked`)).toBe(`false`)
    await click(liveSwitch(`shop`))
    expect(confirm()?.textContent).toBe(`Turn on Automation`)
    await click(confirm())
    await settle()
    expect(calls.lives).toEqual([[`shop`, true]])
    expect(dialog(`limits-live-dialog`)).toBeNull()
  })

  it(`turn off Automation only after confirmation`, async () => {
    const calls = await mountProjects({ projects: [row({ live: true })] })
    await click(liveSwitch(`shop`))
    expect(text(`limits-live-dialog`)).toContain(`Turn off Automation for shop?`)
    expect(text(`limits-live-dialog`)).toContain(
      `Issuemill won’t start new runs or merge pull requests. Existing runs can finish.`,
    )
    expect(confirm()?.textContent).toBe(`Turn off Automation`)
    await click(confirm())
    await settle()
    expect(calls.lives).toEqual([[`shop`, false]])
  })

  it(`show why a switch was refused under that row only, tied to its switch`, async () => {
    const message = `Only an admin changes the engine.`
    await mountProjects({ liveMessageOf: (name) => name === `seed` ? message : null })
    expect(all(`limits-live-message`).map((e) => e.textContent)).toEqual([message])
    expect(liveSwitch(`seed`)?.getAttribute(`aria-describedby`)).toBe(
      `automation-help ${liveId(`seed`)}-message`,
    )
    expect(liveSwitch(`shop`)?.getAttribute(`aria-describedby`)).toBe(`automation-help`)
  })
})

describe(`j and k`, () => {
  it(`move focus from the pause button, the ceiling and a group's limit and back, stopping at the ends`, async () => {
    await mount()
    await press(`j`)
    expect(focused()).toBe(nameOf(pauseButton()))
    await press(`j`)
    expect(focused()).toBe(nameOf(ceiling()))
    await press(`j`)
    expect(focused()).toBe(nameOf(editButton()))
    await press(`j`)
    expect(focused()).toBe(nameOf(editButton()))
    await press(`k`)
    await press(`k`)
    expect(focused()).toBe(nameOf(pauseButton()))
    await press(`k`)
    expect(focused()).toBe(nameOf(pauseButton()))
  })

  it(`start from the last limit on k, and do nothing while a limit field is open or single keys are off`, async () => {
    await mount()
    await press(`k`)
    expect(focused()).toBe(nameOf(editButton()))
    await click(editButton())
    await press(`j`, field())
    expect(focused()).toBe(nameOf(field()))
    await press(`Escape`, field())
    ;(document.activeElement as HTMLElement).blur()
    await mount({ singleKeys: false })
    await press(`j`)
    expect(focused()).not.toBe(nameOf(editButton()))
  })
})

describe(`The Limits page's other states`, () => {
  it(`shows a group's limit as text offline, disables each stepper, and says why once`, async () => {
    const calls = await mount({ online: false })
    expect(text(`limits-offline`)).toBe(`You're offline. Connect to change limits.`)
    expect(one(`limits-offline`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(editButton()).toBeNull()
    expect(text(`${GROUP_EDIT}-text`)).toBe(`$300`)
    expect(pauseButton()?.disabled).toBe(true)
    expect(pauseButton()?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
    expect(ceiling()?.getAttribute(`aria-disabled`)).toBe(`true`)
    await press(`ArrowUp`, ceiling())
    expect(calls.ceilings).toEqual([])
    expect(dialog(`limits-live-dialog`)).toBeNull()
    expect(all(`limits-offline`).length).toBe(1)
    await mount({ online: true })
    expect(one(`limits-offline`)).toBeNull()
    expect(editButton()).not.toBeNull()
  })

  it(`shows nothing for 300 ms, then four skeleton rows in one status named Loading limits`, async () => {
    using time = new FakeTime()
    await mount({ groupLimits: undefined, projects: null, engine: null })
    const loading = all(`limits-loading`)
    expect(loading.length).toBe(1)
    expect(loading[0].getAttribute(`role`)).toBe(`status`)
    expect(loading[0].getAttribute(`aria-label`)).toBe(`Loading limits`)
    expect(loading[0].children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS - 1))
    expect(loading[0].children.length).toBe(0)
    await act(() => time.tick(1))
    expect(loading[0].children.length).toBe(1)
    expect(all(`limits-groups`).length).toBe(0)
  })

  it(`gives each group its own error and Try again when its read failed`, async () => {
    const calls = await mount({
      groupLimits: undefined,
      projects: null,
      engine: null,
      projectsFailure: `unreachable`,
    })
    // The engine and load hold groups come from the projects read, so they show its error too.
    for (const group of [`limits-engine`, `limits-load`]) {
      expect(text(group)).toContain(
        `Couldn't load projects. Check your connection, then try again.`,
      )
    }
    const [engine, load] = all(`limits-error`).map((e) => e.querySelector(`button`)!)
    await click(engine)
    await click(load)
    expect(calls.retried).toEqual({ projects: 2 })
    // Each error spans the column, like the cards, rather than a narrower centred box.
    for (const error of all(`limits-error`)) {
      expect(error.querySelector(`[role=alert]`)?.className.split(` `)).toEqual(
        expect.arrayContaining([`mx-0`, `max-w-none`, `self-stretch`, `text-start`]),
      )
    }
  })

  it(`says in each group the server refused, never to check the connection`, async () => {
    await mount({
      groupLimits: undefined,
      projects: null,
      engine: null,
      projectsFailure: `refused`,
    })
    for (const group of [`limits-engine`, `limits-load`]) {
      expect(text(group)).toContain(LIMITS_TEXT.projectsRefused)
    }
    expect(document.body.textContent).not.toContain(`Check your connection`)
  })

  it(`says the server refused over the limits shown`, async () => {
    await mount({ projectsFailure: `refused` })
    expect(text(`limits-error`)).toContain(LIMITS_TEXT.projectsRefused)
    expect(document.body.textContent).not.toContain(`Check your connection`)
    expect(one(`limits-copy`)).toBeNull()
  })

  it(`says the connection failed over the limits shown`, async () => {
    await mount({ projectsFailure: `unreachable` })
    expect(text(`limits-error`)).toContain(LIMITS_TEXT.projectsError)
  })

  it(`shows the server's answer with no notice and no error`, async () => {
    await mount()
    expect(one(`limits-copy`)).toBeNull()
    expect(one(`limits-error`)).toBeNull()
  })

  it(`says online that it shows the device's copy of this page, with the time it was taken`, async () => {
    using _time = new FakeTime(COPY_AT)
    await mount({ readAt: COPY_AT })
    expect(text(`limits-copy`)).toBe(
      `Not live: showing this page as of ${
        formats.time(COPY_AT)
      }. Live updates resume once the server answers.`,
    )
    expect(ceiling()?.textContent).toBe(`4`)
  })

  it(`says offline too that it shows the device's copy`, async () => {
    await mount({ readAt: COPY_AT, online: false })
    expect(one(`limits-copy`)).not.toBeNull()
  })

  it(`shows the copy's notice, not the failure, when the server is down and a copy is shown`, async () => {
    await mount({ readAt: COPY_AT, projectsFailure: `unreachable` })
    expect(one(`limits-copy`)).not.toBeNull()
    expect(one(`limits-error`)).toBeNull()
  })

  it(`says in Arabic that it shows the device's copy, with the time in the sentence`, async () => {
    using _time = new FakeTime(COPY_AT)
    await mount({ readAt: COPY_AT }, newCalls(), ARABIC)
    expect(text(`limits-copy`)).toBe(
      ARABIC.t(`OfflineCopy.page`, { time: formats.time(COPY_AT) }),
    )
  })
})

describe(`The setting controls over a saved copy`, () => {
  const ENGINE = {
    pause: null,
    ceiling: 4,
    loadLimits: { pressure: 40 },
  }
  const change = () => document.querySelector<HTMLButtonElement>(`[data-e2e="${LOAD_BUTTON}"]`)
  /** Each setting control on the page, named for a failing assertion. */
  const controls = (): [string, Element | null][] => [
    [`pause`, pauseButton()],
    [`ceiling`, ceiling()],
    [`change`, change()],
  ]
  const disabled = (element: Element | null) =>
    element?.getAttribute(`aria-disabled`) === `true` || (element as HTMLButtonElement).disabled ===
      true
  const states = () =>
    controls().map(([name, element]) => [
      name,
      disabled(element),
      element?.getAttribute(`aria-describedby`) ?? null,
    ])

  it(`are live and described by nothing but their own message on the server's answer`, async () => {
    await mount({ engine: ENGINE })
    expect(states()).toEqual(controls().map(([name]) => [name, false, null]))
    expect(editButton()).not.toBeNull()
  })

  it(`are disabled online over a copy and point at the copy's notice`, async () => {
    const calls = await mount({ engine: ENGINE, readAt: COPY_AT })
    expect(states()).toEqual(controls().map(([name]) => [name, true, LIMITS_COPY_ID]))
    expect(document.getElementById(LIMITS_COPY_ID)?.textContent).toContain(`Not live`)
    expect(editButton()).toBeNull()
    await press(`ArrowUp`, ceiling())
    expect(calls.ceilings).toEqual([])
  })

  it(`are disabled offline over a copy and point at the offline line`, async () => {
    await mount({ engine: ENGINE, readAt: COPY_AT, online: false })
    expect(states()).toEqual(controls().map(([name]) => [name, true, LIMITS_OFFLINE_ID]))
  })

  it(`are disabled offline with no copy and point at the offline line`, async () => {
    await mount({ engine: ENGINE, online: false })
    expect(states()).toEqual(controls().map(([name]) => [name, true, LIMITS_OFFLINE_ID]))
  })

  it(`disable an account's Assign to group the same way, so no menu opens empty`, async () => {
    const group = { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` }
    const account = {
      name: `fresh`,
      signedIn: true,
      projects: [],
      usage: null,
      hold: null,
      group: null,
    }
    const assigned: string[] = []
    const props = {
      engine: ENGINE,
      accounts: [account],
      groups: [group],
      onAssignAccount: (name: string) => assigned.push(name),
    }
    const assign = () => one(`limits-account-assign-fresh`)
    const state = () => [disabled(assign()), assign()?.getAttribute(`aria-describedby`) ?? null]
    for (
      const [extra, expected] of [
        [{}, [false, null]],
        [{ readAt: COPY_AT }, [true, LIMITS_COPY_ID]],
        [{ readAt: COPY_AT, online: false }, [true, LIMITS_OFFLINE_ID]],
        [{ online: false }, [true, LIMITS_OFFLINE_ID]],
      ] as const
    ) {
      await mount({ ...props, ...extra })
      expect(state(), JSON.stringify(extra)).toEqual(expected)
    }
    await click(assign())
    expect(all(`limits-account-assign-group`)).toEqual([])
    expect(assigned).toEqual([])
  })

  it(`let an open CPU limit dialog save nothing once a copy is shown, and say why`, async () => {
    const calls = await mount({ engine: ENGINE })
    await click(change())
    await mount({ engine: ENGINE, readAt: COPY_AT }, calls)
    expect(text(`limits-load-offline`)).toBe(LIMITS_TEXT.loadCopy)
    await click(confirm())
    await settle()
    await enterInForm(document.querySelector(`[data-e2e="${LOAD_FIELD_ID}"]`))
    await settle()
    expect(calls.loads).toEqual([])
    expect(text(`limits-load-offline`)).toBe(LIMITS_TEXT.loadCopy)
  })
})

describe(`Who changed each setting last`, () => {
  const NOW = Date.parse(`2026-11-15T10:00:00.000Z`)
  const AT = `2026-11-12T10:00:00.000Z`
  const person = (by: string) => ({ at: AT, by, engine: false })
  const NONE: SettingChanges = {
    pause: null,
    ceiling: null,
    loadLimits: null,
    leadLimit: {},
    live: {},
  }

  it(`shows no line for a setting never changed here, nor from an older server`, async () => {
    await mount({ changes: NONE })
    expect(document.body.textContent).not.toContain(`changed by`)
    expect(document.body.textContent).not.toContain(`Changed by`)
    await mount({ changes: undefined })
    expect(document.body.textContent).not.toContain(`Changed by`)
  })

  it(`names the person under each engine setting, with when in a time`, async () => {
    using _time = new FakeTime(NOW)
    await mount({
      changes: {
        ...NONE,
        pause: person(`Ada Lovelace`),
        ceiling: person(`owner@example.com`),
      },
    })
    expect(text(`limits-pause-changed`)).toBe(`Changed by Ada Lovelace, 3 days ago`)
    expect(text(`limits-ceiling-changed`)).toBe(`Changed by owner@example.com, 3 days ago`)
    expect(one(`limits-pause-changed`)?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(AT)
    // A long name wraps rather than scrolls. Its `translate="no"` is checked in Chromium
    // (e2e/limits.e2e.ts): happy-dom has no `translate` property, so Preact drops a `false` one.
    expect(one(`limits-pause-changed`)?.querySelector(`bdi`)?.textContent).toBe(`Ada Lovelace`)
    expect(one(`limits-pause-changed`)?.className).toContain(`wrap-anywhere`)
  })

  it(`reads the engine's own change as the engine`, async () => {
    await mount({ changes: { ...NONE, pause: { at: AT, by: null, engine: true } } })
    expect(text(`limits-pause-changed`)).toMatch(/^Changed by the engine, /)
  })

  const unknown = { at: AT, by: null, engine: false }

  it(`shows when a limit changed even if its source is unknown`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ changes: { ...NONE, ceiling: unknown } })
    expect(text(`limits-ceiling-changed`)).toBe(`Changed 3 days ago · Source unknown`)
  })

  it(`keeps Automation on when the source of a project's changes is unknown`, async () => {
    using _time = new FakeTime(NOW)
    await mountProjects({
      projects: [row({ live: true })],
      changes: { ...NONE, live: { shop: unknown }, leadLimit: { shop: unknown } },
    })
    expect(liveSwitch(`shop`)?.getAttribute(`aria-checked`)).toBe(`true`)
    expect(liveSwitch(`shop`)?.closest(`label`)?.textContent).toBe(`AutomationOn`)
    expect(text(`limits-live-changed`)).toBe(`Automation changed 3 days ago · Source unknown`)
    expect(text(`limits-lead-changed`)).toBe(`Lead limit changed 3 days ago · Source unknown`)
  })

  it(`puts a project's line on that project's row only, each setting named`, async () => {
    await mountProjects({
      changes: {
        ...NONE,
        leadLimit: { shop: person(`Ada Lovelace`) },
        live: { shop: person(`Grace Hopper`) },
      },
    })
    const [shop, seed] = all(`projects-row`)
    const line = (row: Element, e2e: string) =>
      (row.querySelector(`[data-e2e="${e2e}"]`)?.textContent ?? ``).replace(/\s+/g, ` `)
    expect(line(shop, `limits-lead-changed`)).toMatch(/^Lead limit changed by Ada Lovelace, /)
    expect(line(shop, `limits-live-changed`)).toMatch(/^Automation changed by Grace Hopper, /)
    // Counted, not compared with null: a failing match would print a whole happy-dom element.
    expect(seed.querySelectorAll(`[data-e2e="limits-lead-changed"]`).length).toBe(0)
    expect(seed.querySelectorAll(`[data-e2e="limits-live-changed"]`).length).toBe(0)
  })
})

describe(`The CPU limit`, () => {
  const LOAD: LoadLimits = { pressure: 40 }
  const ENGINE = { pause: null, ceiling: 4, loadLimits: LOAD }
  const change = () => document.querySelector<HTMLButtonElement>(`[data-e2e="${LOAD_BUTTON}"]`)
  const input = () => document.querySelector<HTMLInputElement>(`[data-e2e="${LOAD_FIELD_ID}"]`)
  /** Types `typed` into the open dialog's field. */
  async function typeLimit(typed: string) {
    const field = input()
    if (!field) throw new Error(`the CPU limit dialog is not open`)
    await act(() => {
      field.value = typed
      field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
  }
  const describedText = (element: Element | null) =>
    (element?.getAttribute(`aria-describedby`) ?? ``).split(` `)
      .map((id) => document.getElementById(id)?.textContent ?? ``).join(` `)

  it(`comes second, after Engine, with the limit as text and a quiet Change… button`, async () => {
    await mount({ engine: ENGINE })
    const groups = all(`limits-engine`).concat(all(`limits-load`), all(`limits-groups`))
    expect(groups.map((group) => group.querySelector(`h2, h3`)?.textContent)).toEqual([
      `Engine`,
      `CPU limit`,
      `Group limits`,
    ])
    expect(text(`limits-load`)).toContain(
      `New work waits while the machine is busy. Repairs and runs that finish earlier work still start.`,
    )
    expect(text(`limits-load-all`)).toBe(`New work waits above 40%`)
    // Its own direction, so a right-to-left page reads it whole and in order.
    expect(one(`limits-load-all`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(change()?.textContent).toBe(`Change…`)
    expect(change()?.getAttribute(`aria-label`)).toBe(`Change the CPU limit`)
    expect(change()?.className.split(` `)).toEqual(
      expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
    )
    expect(change()?.className).not.toContain(`bg-primary`)
    await mount({ engine: { ...ENGINE, loadLimits: { pressure: 0 } } })
    expect(text(`limits-load-all`)).toBe(`Off: new work never waits`)
  })

  it(`draws no CPU limit for an older server's read, which carries none`, async () => {
    await mount()
    expect(one(`limits-load`)).toBeNull()
  })

  it(`opens on its one field and saves once on Enter`, async () => {
    const calls = await mount({ engine: ENGINE })
    change()!.focus()
    await click(change())
    expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    expect(text(`limits-load-dialog`)).toContain(`Change the CPU limit`)
    expect(all(LOAD_FIELD_ID).length).toBe(1)
    expect(focused()).toBe(nameOf(input()))
    expect(document.querySelector(`label[for="${input()?.id}"]`)?.textContent).toBe(
      `CPU pressure above`,
    )
    expect(describedText(input())).toBe(`0 to 100 %. 0: off. Default 40.`)
    expect(input()?.value).toBe(`40`)
    await typeLimit(`100`)
    await enterInForm(input())
    await settle()
    expect(calls.loads).toEqual([{ pressure: 100 }])
    expect(dialog(`limits-load-dialog`)).toBeNull()
    expect(focused()).toBe(nameOf(change()))
  })

  it(`refuses a bad value on Enter as on Save, and saves once it is corrected`, async () => {
    const calls = await mount({ engine: ENGINE })
    await click(change())
    await typeLimit(`101`)
    await enterInForm(input())
    await settle()
    expect(calls.loads).toEqual([])
    expect(focused()).toBe(nameOf(input()))
    expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    await typeLimit(`60`)
    await enterInForm(input())
    await settle()
    expect(calls.loads).toEqual([{ pressure: 60 }])
    expect(dialog(`limits-load-dialog`)).toBeNull()
  })

  it(`saves once when submitted again, by the form or by Save, while the save is on its way`, async () => {
    const sent: LoadLimits[] = []
    let answer = (_: LoadLimitsRefusal | null) => {}
    const onLoadLimits = (next: LoadLimits) => {
      sent.push(next)
      return new Promise<LoadLimitsRefusal | null>((resolve) => answer = resolve)
    }
    await mount({ engine: ENGINE, onLoadLimits })
    await click(change())
    const form = input()!.form!
    await enterInForm(input())
    await settle()
    // The event itself, past the disabled submit button: the pending form has to refuse it.
    await act(() => {
      form.dispatchEvent(
        new window.Event(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
      )
    })
    await settle()
    await click(confirm())
    await settle()
    expect(sent.length).toBe(1)
    await click(cancel())
    expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    answer(null)
    await settle()
    expect(dialog(`limits-load-dialog`)).toBeNull()
  })

  for (const typed of [`40.5`, `1e2`, `-1`, ``, `101`]) {
    it(`refuses "${typed}" before any request, with how to fix it and focus on the field`, async () => {
      const calls = await mount({ engine: ENGINE })
      await click(change())
      await typeLimit(typed)
      await click(confirm())
      await settle()
      expect(calls.loads).toEqual([])
      expect(focused()).toBe(nameOf(input()))
      expect(input()?.getAttribute(`aria-invalid`)).toBe(`true`)
      expect(describedText(input())).toContain(`Enter a whole number from 0 to 100.`)
      expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    })
  }

  it(`keeps the dialog open, busy and its field disabled until the API answered`, async () => {
    let answer = (_: LoadLimitsRefusal | null) => {}
    await mount({ engine: ENGINE, onLoadLimits: () => new Promise((resolve) => answer = resolve) })
    await click(change())
    await typeLimit(`60`)
    await click(confirm())
    expect(confirm()?.getAttribute(`aria-busy`)).toBe(`true`)
    expect(confirm()?.textContent).toContain(`Saving…`)
    // Inside a disabled fieldset, so it takes no input.
    expect(
      [...document.querySelectorAll(`[data-e2e="limits-load-dialog"] input`)].map((field) =>
        field.closest(`fieldset[disabled]`) !== null
      ),
    ).toEqual([true])
    answer(null)
    await settle()
    expect(dialog(`limits-load-dialog`)).toBeNull()
  })

  it(`after a 409 stays open with the limit now, the API's words above the buttons, and focus on the field`, async () => {
    const message = `The CPU limit changed since you opened this page. Nothing was saved.`
    const now = { pressure: 50 }
    await mount({ engine: ENGINE, onLoadLimits: () => Promise.resolve({ message, current: now }) })
    await click(change())
    await typeLimit(`60`)
    await click(confirm())
    await settle()
    expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    expect(input()?.value).toBe(`50`)
    expect(text(`limits-load-dialog-message`)).toBe(message)
    expect(one(`limits-load-dialog-message`)?.getAttribute(`role`)).toBe(`alert`)
    expect(focused()).toBe(nameOf(input()))
  })

  it(`sends the limit it opened with as the base, not a newer read, and after a 409 the limit now`, async () => {
    const bases: LoadLimits[] = []
    const now = { pressure: 50 }
    const answers: (LoadLimitsRefusal | null)[] = [{ message: `changed`, current: now }, null]
    const onLoadLimits = (_: LoadLimits, base: LoadLimits) => {
      bases.push(base)
      return Promise.resolve(answers.shift() ?? null)
    }
    await mount({ engine: ENGINE, onLoadLimits })
    await click(change())
    // A change made elsewhere arrives while the dialog is open: its field and base stay put.
    await mount({ engine: { ...ENGINE, loadLimits: { pressure: 70 } }, onLoadLimits })
    expect(input()?.value).toBe(`40`)
    await typeLimit(`60`)
    await click(confirm())
    await settle()
    await click(confirm())
    await settle()
    expect(bases).toEqual([LOAD, now])
  })

  it(`after any other refusal stays open with the typed limit and the API's words`, async () => {
    const message = `Only an admin changes the engine.`
    let answer = (_: LoadLimitsRefusal | null) => {}
    // Answered inside `act`, so the effect that moves focus has run once it resolves.
    const answerWith = (refusal: LoadLimitsRefusal | null) =>
      act(() =>
        new Promise<void>((resolve) => {
          answer(refusal)
          setTimeout(resolve, 0)
        })
      )
    await mount({ engine: ENGINE, onLoadLimits: () => new Promise((resolve) => answer = resolve) })
    await click(change())
    await typeLimit(`60`)
    await enterInForm(input())
    await settle()
    await answerWith({ message })
    expect(dialog(`limits-load-dialog`)?.open).toBe(true)
    expect(input()?.value).toBe(`60`)
    expect(text(`limits-load-dialog-message`)).toBe(message)
    expect(focused()).toBe(nameOf(input()))
    expect(input()?.closest(`fieldset[disabled]`) === null).toBe(true)
    await enterInForm(input())
    await settle()
    await answerWith(null)
    expect(dialog(`limits-load-dialog`)).toBeNull()
  })

  it(`sends nothing on Cancel and gives focus back to Change…`, async () => {
    const calls = await mount({ engine: ENGINE })
    change()!.focus()
    await click(change())
    await typeLimit(`60`)
    await click(cancel())
    expect(dialog(`limits-load-dialog`)).toBeNull()
    expect(calls.loads).toEqual([])
    expect(focused()).toBe(nameOf(change()))
  })

  it(`offline disables Change…, says why, and an open dialog saves nothing`, async () => {
    const calls = await mount({ engine: ENGINE })
    await click(change())
    await mount({ engine: ENGINE, online: false }, calls)
    expect(text(`limits-load-offline`)).toBe(`You're offline. Connect to save.`)
    expect(one(`limits-load-offline`)?.getAttribute(`dir`)).toBe(`auto`)
    await click(confirm())
    await settle()
    expect(calls.loads).toEqual([])
    await click(cancel())
    expect(change()?.disabled).toBe(true)
    expect(change()?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
  })

  it(`shows who changed the limit last, and why an Undo was refused, tied to Change…`, async () => {
    using _time = new FakeTime(Date.parse(`2026-11-15T10:00:00.000Z`))
    const changes: SettingChanges = {
      pause: null,
      ceiling: null,
      loadLimits: { at: `2026-11-12T10:00:00.000Z`, by: `Ada Lovelace`, engine: false },
      leadLimit: {},
      live: {},
    }
    await mount({ engine: ENGINE, changes, loadLimitsMessage: `Only an admin changes the engine.` })
    expect(text(`limits-load-changed`)).toBe(`Changed by Ada Lovelace, 3 days ago`)
    expect(describedText(change())).toBe(`Only an admin changes the engine.`)
  })

  it(`is one j and k stop, after the ceiling and before the group limits`, async () => {
    await mount({ engine: ENGINE })
    await press(`j`)
    await press(`j`)
    expect(focused()).toBe(nameOf(ceiling()))
    await press(`j`)
    expect(focused()).toBe(nameOf(change()))
    await press(`j`)
    expect(focused()).toBe(nameOf(editButton()))
    await press(`k`)
    expect(focused()).toBe(nameOf(change()))
  })
})

describe(`The Pushes group`, () => {
  const ON: EnginePushState = {
    on: true,
    host: `ntfy.example.com`,
    topic: `owner-alerts`,
    live: true,
    reason: null,
    recordedAt: `2026-12-15T10:00:00.000Z`,
  }
  const OFF: EnginePushState = {
    on: false,
    host: null,
    topic: null,
    live: false,
    reason: `ENGINE_NTFY_TOPIC is not set`,
    recordedAt: `2026-12-15T10:00:00.000Z`,
  }
  const REQUEST: TestPushRequest = {
    id: `01a1cd00-0000-7000-8000-000000000001`,
    requestedAt: `2026-12-15T10:01:00.000Z`,
    doneAt: null,
    sent: null,
    detail: null,
  }

  interface PushCalls {
    retried: number
    tests: number
  }

  /** Renders the page with a Pushes group of `pushes` over a pushes-on default. */
  async function mountPushes(
    pushes: Partial<LimitsPushes> = {},
    props: Partial<LimitsScreenProps> = {},
  ): Promise<PushCalls> {
    const calls = { retried: 0, tests: 0 }
    await mount({
      pushes: {
        status: { state: ON, test: null },
        failure: null,
        onRetry: () => calls.retried++,
        onTest: () => calls.tests++,
        testPending: false,
        testMessage: null,
        ...pushes,
      },
      ...props,
    })
    return calls
  }

  const testButton = () =>
    document.querySelector<HTMLButtonElement>(`[data-e2e="${PUSH_TEST_BUTTON}"]`)
  const outcome = () => one(`limits-pushes-outcome`)

  it(`is not drawn without its props, as for an operator`, async () => {
    await mount()
    expect(one(`limits-pushes`)).toBeNull()
    expect(testButton()).toBeNull()
  })

  it(`comes right after the engine group`, async () => {
    await mountPushes()
    const groups = [...document.querySelectorAll(`section[data-e2e]`)].map((section) =>
      section.getAttribute(`data-e2e`)
    )
    expect(groups.indexOf(`limits-pushes`)).toBe(groups.indexOf(`limits-engine`) + 1)
    expect(text(`limits-pushes`)).toContain(`Pushes`)
  })

  it(`shows the skeleton while the read is on its way`, async () => {
    await mountPushes({ status: null })
    expect(document.querySelector(`[data-e2e="limits-pushes"] [data-e2e="limits-loading"]`))
      .not.toBeNull()
    expect(testButton()).toBeNull()
  })

  it(`says the read failed with Try again, and the refusal in its own words`, async () => {
    const calls = await mountPushes({ status: null, failure: `unreachable` })
    expect(text(`limits-pushes`)).toContain(`Couldn't read whether pushes are on.`)
    await click(
      document.querySelector(`[data-e2e="limits-pushes"] [data-e2e="limits-error"] button`),
    )
    expect(calls.retried).toBe(1)
    await mountPushes({ status: null, failure: `refused` })
    expect(text(`limits-pushes`)).toContain(`Only an administrator can see pushes.`)
  })

  it(`says the engine has not checked pushes yet, with no test button`, async () => {
    await mountPushes({ status: { state: null, test: null } })
    expect(text(`limits-pushes-status`)).toBe(`The engine has not checked pushes yet.`)
    expect(testButton()).toBeNull()
  })

  it(`says why pushes are off and how to set them up, with no test button`, async () => {
    await mountPushes({ status: { state: OFF, test: null } })
    expect(text(`limits-pushes-status`)).toBe(
      `Pushes are off: ENGINE_NTFY_TOPIC is not set Set ENGINE_NTFY_URL and ENGINE_NTFY_TOPIC in infra/envs/.env.`,
    )
    expect(testButton()).toBeNull()
  })

  it(`names the host and topic left to right when on, with a quiet, finger-sized test button`, async () => {
    const calls = await mountPushes()
    expect(text(`limits-pushes-status`)).toBe(`Pushes go to ntfy.example.com/owner-alerts`)
    const target = one(`limits-pushes-target`)
    expect(target?.getAttribute(`dir`)).toBe(`ltr`)
    expect(target?.className.split(` `)).toContain(`wrap-anywhere`)
    expect(one(`limits-pushes-test-topic`)).toBeNull()
    const button = testButton()
    expect(button?.textContent).toBe(`Send a test push`)
    expect(button?.className.split(` `)).toEqual(
      expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
    )
    expect(button?.disabled).toBe(false)
    await click(button)
    expect(calls.tests).toBe(1)
  })

  it(`says a topic that is not the live one is the test topic`, async () => {
    await mountPushes({ status: { state: { ...ON, live: false }, test: null } })
    expect(text(`limits-pushes-test-topic`)).toBe(`This is a test topic, not the live one.`)
    expect(testButton()).not.toBeNull()
  })

  it(`wraps a long host and a 63-character topic in their own line`, async () => {
    const topic = `t`.repeat(63)
    const host = `${`very-long-subdomain-`.repeat(5)}ntfy.example.com:8443`
    await mountPushes({ status: { state: { ...ON, host, topic }, test: null } })
    expect(text(`limits-pushes-target`)).toBe(`${host}/${topic}`)
    expect(one(`limits-pushes-target`)?.className.split(` `)).toContain(`wrap-anywhere`)
  })

  it(`shows no outcome before any test push, in a polite live region`, async () => {
    await mountPushes()
    expect(outcome()?.getAttribute(`aria-live`)).toBe(`polite`)
    expect(text(`limits-pushes-outcome`)).toBe(``)
  })

  it(`says it waits for the engine while the request waits, and the button stays usable`, async () => {
    const calls = await mountPushes({ status: { state: ON, test: REQUEST } })
    expect(text(`limits-pushes-outcome`)).toBe(`Waiting for the engine to send it…`)
    expect(outcome()?.getAttribute(`aria-live`)).toBe(`polite`)
    await click(testButton())
    expect(calls.tests).toBe(1)
  })

  it(`says the engine took it but recorded no outcome`, async () => {
    const test = { ...REQUEST, doneAt: `2026-12-15T10:01:15.000Z` }
    await mountPushes({ status: { state: ON, test } })
    expect(text(`limits-pushes-outcome`)).toBe(`The engine took it but recorded no outcome.`)
  })

  it(`says when a test push was sent`, async () => {
    const doneAt = `2026-12-15T10:01:15.000Z`
    const test = { ...REQUEST, doneAt, sent: true, detail: `sent to ENGINE_NTFY_TOPIC` }
    await mountPushes({ status: { state: ON, test } })
    expect(text(`limits-pushes-outcome`)).toMatch(/^Sent \S/)
    expect(outcome()?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(doneAt)
  })

  it(`says why a test push was not sent`, async () => {
    const test = {
      ...REQUEST,
      doneAt: `2026-12-15T10:01:15.000Z`,
      sent: false,
      detail: `ENGINE_NTFY_TOPIC is not set`,
    }
    await mountPushes({ status: { state: OFF, test } })
    expect(text(`limits-pushes-outcome`)).toBe(`Not sent: ENGINE_NTFY_TOPIC is not set`)
  })

  it(`shows the button busy while the ask is on its way`, async () => {
    const calls = await mountPushes({ testPending: true })
    const button = testButton()
    expect(button?.getAttribute(`aria-busy`)).toBe(`true`)
    await click(button)
    expect(calls.tests).toBe(0)
  })

  it(`shows why the ask was refused under the button, tied to it`, async () => {
    const message = `Only an administrator can steer the engine.`
    await mountPushes({ testMessage: message })
    expect(text(`limits-pushes-message`)).toBe(message)
    expect(testButton()?.getAttribute(`aria-describedby`)).toBe(`${PUSH_TEST_BUTTON}-message`)
  })

  it(`disables the button offline or over a saved copy, pointing at the line that says why`, async () => {
    for (
      const [props, lock] of [
        [{ online: false }, LIMITS_OFFLINE_ID],
        [{ readAt: COPY_AT }, LIMITS_COPY_ID],
      ] as const
    ) {
      const calls = await mountPushes({}, props)
      expect(testButton()?.disabled).toBe(true)
      expect(testButton()?.getAttribute(`aria-describedby`)).toBe(lock)
      await click(testButton())
      expect(calls.tests).toBe(0)
    }
  })

  it(`is one j and k stop, after the ceiling`, async () => {
    await mountPushes()
    await press(`j`)
    await press(`j`)
    expect(focused()).toBe(nameOf(ceiling()))
    await press(`j`)
    expect(focused()).toBe(nameOf(testButton()))
    await press(`k`)
    expect(focused()).toBe(nameOf(ceiling()))
  })
})

describe(`Pausing an account`, () => {
  const NOW = new Date(`2026-11-29T10:00:00.000Z`)
  const RESET = `2026-11-30T08:00:00.000Z`
  const PAST_RESET = `2026-11-29T09:00:00.000Z`
  const baseAccount = (over: Record<string, unknown> = {}) => ({
    name: `personal`,
    signedIn: true,
    group: { id: `01a1cc62-8ac8-75b4-ba95-0229c4530d01`, name: `Personal` },
    projects: [],
    usage: null,
    hold: null,
    pause: null,
    week: null,
    ...over,
  })

  const fillReason = async (value: string) => {
    const input = reason()
    if (!input) throw new Error(`pause reason input missing`)
    await act(() => {
      input.value = value
      input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
  }

  it(`pauses with the weekly reset chip when in the future, and omits it when absent or past`, async () => {
    const calls: { account: string; reason: string | null; until?: string | null }[] = []
    await mount({
      now: () => NOW,
      accounts: [baseAccount({ week: { resetsAt: RESET, left: 20, pace: -1 } })],
      onAccountPause: (account, reasonText, until) => {
        calls.push({ account, reason: reasonText, until })
        return Promise.resolve()
      },
    })
    const btn = document.querySelector<HTMLButtonElement>(
      `[data-e2e="limits-account-pause-personal"]`,
    )
    expect(btn?.textContent?.trim()).toBe(`Pause…`)
    await click(btn)
    const resetChip = document.querySelector<HTMLInputElement>(
      `[data-e2e="limits-pause-end-reset"]`,
    )
    expect(resetChip).not.toBeNull()
    expect(
      [...document.querySelectorAll<HTMLInputElement>(`input[name="limits-pause-end"]`)]
        .slice(-4).map((radio) => radio.value),
    ).toEqual([`reset`, `duration`, `date`, `never`])
    await fillReason(`Manual work`)
    await click(resetChip)
    expect(one(`limits-pause-preview`)?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(RESET)
    await click(document.querySelector<HTMLButtonElement>(`[data-e2e="limits-dialog-confirm"]`))
    expect(calls).toEqual([{ account: `personal`, reason: `Manual work`, until: RESET }])

    await mount({
      now: () => NOW,
      accounts: [baseAccount({ week: { resetsAt: PAST_RESET, left: 0, pace: 0 } })],
      onAccountPause: () => Promise.resolve(),
    })
    await click(
      document.querySelector<HTMLButtonElement>(`[data-e2e="limits-account-pause-personal"]`),
    )
    expect(document.querySelector(`[data-e2e="limits-pause-end-reset"]`)).toBeNull()
  })

  it(`shows an error and stays open if the chosen weekly reset passed before confirm`, async () => {
    let clock = NOW
    const calls: unknown[] = []
    await mount({
      now: () => clock,
      accounts: [baseAccount({ week: { resetsAt: RESET, left: 20, pace: -1 } })],
      onAccountPause: (account, reasonText, until) => {
        calls.push({ account, reason: reasonText, until })
        return Promise.resolve()
      },
    })
    await click(
      document.querySelector<HTMLButtonElement>(`[data-e2e="limits-account-pause-personal"]`),
    )
    await fillReason(`Manual work`)
    await click(document.querySelector<HTMLInputElement>(`[data-e2e="limits-pause-end-reset"]`))
    clock = new Date(RESET)
    await click(document.querySelector<HTMLButtonElement>(`[data-e2e="limits-dialog-confirm"]`))
    expect(text(`limits-pause-end-error`)).toBe(
      `That weekly reset already passed. Pick another resume time.`,
    )
    expect(calls).toEqual([])
  })

  it(`shows the pause line replacing any usage hold, keeps no-sign-in warning, and resumes on confirm`, async () => {
    const calls: { account: string; reason: string | null; until?: string | null }[] = []
    await mount({
      now: () => NOW,
      accounts: [
        baseAccount({
          signedIn: false,
          hold: { until: RESET, reason: `usage limit`, failures: false, signIn: false },
          pause: { reason: `Manual work`, until: RESET },
        }),
      ],
      onAccountPause: (account, reasonText, until) => {
        calls.push({ account, reason: reasonText, until })
        return Promise.resolve()
      },
    })
    expect(text(`limits-account-pause`)).toContain(`Paused until`)
    expect(text(`limits-account-pause`)).toContain(`Manual work`)
    expect(document.querySelector(`[data-e2e="limits-account-hold"]`)).toBeNull()
    expect(document.querySelector(`[data-e2e="limits-account-warning"]`)).not.toBeNull()

    const btn = document.querySelector<HTMLButtonElement>(
      `[data-e2e="limits-account-pause-personal"]`,
    )
    expect(btn?.textContent?.trim()).toBe(`Resume`)
    await click(btn)
    expect(document.querySelector(`[data-e2e="limits-account-resume-dialog"]`)).not.toBeNull()
    await click(document.querySelector<HTMLButtonElement>(`[data-e2e="limits-dialog-confirm"]`))
    expect(calls).toEqual([{ account: `personal`, reason: null, until: undefined }])
  })

  it(`wires per-row error with aria-describedby, disables offline/over copy, and steps with j/k`, async () => {
    await mount({
      now: () => NOW,
      accounts: [baseAccount()],
      onAccountPause: () => Promise.resolve(),
      accountPauseMessageOf: (name) => name === `personal` ? `Changed elsewhere.` : null,
    })
    const btn = document.querySelector<HTMLButtonElement>(
      `[data-e2e="limits-account-pause-personal"]`,
    )
    expect(text(`limits-account-pause-message`)).toBe(`Changed elsewhere.`)
    expect(btn?.getAttribute(`aria-describedby`)).toBe(`limits-account-pause-personal-message`)

    // Engine pause -> lead ceiling -> account pause button (skipping the per-row error alert).
    await press(`j`)
    await press(`j`)
    await press(`j`)
    expect(focused()).toBe(nameOf(btn))
    await press(`k`)
    expect(focused()).toBe(`Lead ceiling`)

    await mount({
      now: () => NOW,
      online: false,
      accounts: [baseAccount()],
      onAccountPause: () => Promise.resolve(),
    })
    const offBtn = document.querySelector<HTMLButtonElement>(
      `[data-e2e="limits-account-pause-personal"]`,
    )
    expect(offBtn?.disabled).toBe(true)
    expect(offBtn?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
  })

  const UNTIL = `2026-11-30T18:30:00.000Z`
  const LATER = `2026-11-30T19:30:00.000Z`

  /** Opens the dialog of `button` with `opened` live, draws `changed`, confirms; what was seen. */
  async function seenAfterChange(
    button: string,
    opened: Partial<LimitsScreenProps>,
    changed: Partial<LimitsScreenProps>,
  ) {
    const seen: unknown[] = []
    const ports: Partial<LimitsScreenProps> = {
      now: () => NOW,
      onPause: (_reason, _until, pause) => {
        seen.push(pause)
        return Promise.resolve()
      },
      onAccountPause: (_account, _reason, _until, pause) => {
        seen.push(pause)
        return Promise.resolve()
      },
    }
    await mount({ ...ports, ...opened })
    await click(one(button))
    await mount({ ...ports, ...changed })
    if (reason()) await fillReason(`Manual work`)
    await click(confirm())
    return seen
  }

  const engineAt = (pause: string | null, pauseUntil: string | null) => ({
    engine: { pause, pauseUntil, ceiling: 4 },
  })
  const accountAt = (pause: { reason: string; until: string | null } | null) => ({
    accounts: [baseAccount({ pause })],
  })
  const ACCOUNT_BUTTON = `limits-account-pause-personal`
  const HELD = { reason: `a`, until: UNTIL }

  it(`hands on no pause as seen when the engine was paused elsewhere after Pause… opened`, async () => {
    const seen = await seenAfterChange(PAUSE_BUTTON, engineAt(null, null), engineAt(`b`, UNTIL))
    expect(seen).toEqual([null])
  })

  it(`hands on the engine pause Resume opened on when its reason or only its end changed`, async () => {
    for (const changed of [engineAt(`b`, UNTIL), engineAt(`a`, LATER)]) {
      const seen = await seenAfterChange(PAUSE_BUTTON, engineAt(`a`, UNTIL), changed)
      expect(seen).toEqual([HELD])
    }
  })

  it(`hands on no pause as seen when the account was paused elsewhere after Pause… opened`, async () => {
    const seen = await seenAfterChange(ACCOUNT_BUTTON, accountAt(null), accountAt(HELD))
    expect(seen).toEqual([null])
  })

  it(`hands on the account pause Resume opened on when its reason or only its end changed`, async () => {
    for (const changed of [{ reason: `b`, until: UNTIL }, { reason: `a`, until: LATER }]) {
      const seen = await seenAfterChange(ACCOUNT_BUTTON, accountAt(HELD), accountAt(changed))
      expect(seen).toEqual([HELD])
    }
  })
})
