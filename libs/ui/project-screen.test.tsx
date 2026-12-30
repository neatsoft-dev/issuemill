/**
 * A project's page, `ProjectScreen`, in a happy-dom page: the header and its menu, the lead limit
 * stepper and the `l` key, the queue's order and meanings, Recent runs, "Stop all runs" behind its
 * confirmation, and the not-found, empty, loading, error and offline states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type {
  EngineOverview,
  EngineQueueItem,
  EngineRun,
  ProjectAccount,
  RunningRun,
  WaitingRow,
} from "@domain/engine"
import { Provider } from "@domain/engine"
import { isolate } from "@spy4x/preact-ui/bdi"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH, englishLeft, PSEUDO } from "./shell/i18n-testing.ts"
import {
  ACCOUNT_ID,
  LEAD_LIMIT_ID,
  ProjectScreen,
  type ProjectScreenProps,
} from "./project-screen.tsx"
import { LOADING_DELAY_MS as SKELETON_DELAY_MS } from "./notes/notes-screen.tsx"

const NOW = `2026-11-12T10:00:00.000Z`
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()
const RUN_ID = `01900000-0000-7000-8000-000000000001`
const OLD_RUN = `01900000-0000-7000-8000-000000000002`

const running = (over: Partial<RunningRun> = {}): RunningRun => ({
  id: RUN_ID,
  name: `lead`,
  project: `shop`,
  mode: 3,
  title: `Crypto accounts valued at today's coin price`,
  parent: null,
  parentIssue: null,
  issue: `acme/shop#104`,
  status: `running`,
  startedAt: ago(27),
  endedAt: null,
  costMicros: 4_000_000,
  reviewRounds: null,
  ciWaitSec: null,
  note: `running tests`,
  ...over,
})

const ended = (over: Partial<EngineRun> = {}): EngineRun => ({
  id: OLD_RUN,
  name: `lead`,
  project: `shop`,
  mode: 3,
  title: `Import bank statements`,
  parent: null,
  parentIssue: null,
  issue: `acme/shop#90`,
  status: `merged`,
  startedAt: ago(180),
  endedAt: ago(120),
  costMicros: 6_000_000,
  reviewRounds: 1,
  ciWaitSec: 30,
  ...over,
})

const item = (over: Partial<EngineQueueItem> = {}): EngineQueueItem => ({
  issue: `acme/shop#110`,
  title: `Budgets per category`,
  status: `queued`,
  source: ``,
  reason: null,
  skipped: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers: [],
  ...over,
})

const waitingRow = (over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `shop`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `acme/shop#120`,
  runId: OLD_RUN,
  reason: ``,
  options: [],
  context: ``,
  since: ago(120),
  ask: true,
  pushedAt: null,
  askId: null,
  answer: null,
  ...over,
})

function overview(over: Partial<EngineOverview> = {}): EngineOverview {
  return {
    now: NOW,
    project: `shop`,
    repo: `acme/shop`,
    projects: [`shop`, `ringmaster`],
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 42_000_000,
      limitsUsd: 200,
      held: [],
    },
    runs: [ended()],
    kpis: null,
    running: [running(), running({ id: `01900000-0000-7000-8000-000000000003` })],
    anyLeadLimit: true,
    leadLimit: 3,
    spend7Micros: 146_000_000,
    account: {
      name: `personal`,
      signedIn: true,
      offered: [`neatsoft`, `personal`],
      group: GROUP,
      deletedGroup: null,
      problem: null,
      groups: [],
    },
    review: false,
    waiting: { rows: [], checkedAt: ago(3), failures: [] },
    queue: { counts: { queued: 7 }, open: [item()] },
    ...over,
  }
}

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  FormData: globalThis.FormData,
  HTMLElement: globalThis.HTMLElement,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  // EnhancedForm reads its form with `new FormData(form)`: only the DOM's FormData can do that.
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    FormData: window.FormData,
    HTMLElement: window.HTMLElement,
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
  limits: number[]
  accounts: string[]
  confirm: boolean[]
  stops: number
  opened: string[]
  retried: number
}

/**
 * Renders the page with `props` over the defaults, in English or the language of `translator`; a
 * second call re-renders the same root.
 */
async function mount(
  props: Partial<ProjectScreenProps> = {},
  translator = ENGLISH,
): Promise<Calls> {
  const calls: Calls = { limits: [], accounts: [], confirm: [], stops: 0, opened: [], retried: 0 }
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <ProjectScreen
            project="shop"
            canEdit
            overview={overview()}
            failure={null}
            notFound={false}
            onRetry={() => calls.retried++}
            online
            leadLimit={{ value: null, message: null }}
            onLeadLimit={(next) => calls.limits.push(next)}
            account={{ value: null, message: null }}
            onAccount={(next) => calls.accounts.push(next)}
            stopConfirm={false}
            onStopConfirm={(open) => calls.confirm.push(open)}
            stopping={false}
            onStopAll={() => calls.stops++}
            runHref={(id) => `/runs/${id}`}
            onOpenUrl={(url) => calls.opened.push(url)}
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
const spinbutton = () => document.getElementById(LEAD_LIMIT_ID)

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
  const event = new window.KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true })
  await act(() => {
    ;(target ?? document.body).dispatchEvent(event as unknown as Event)
  })
  return event.defaultPrevented
}

const openMenu = () => click(document.querySelector(`button[aria-label="More actions"]`))

/** The group of the project and its accounts. */
const GROUP = { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` }

describe(`A project's header`, () => {
  it(`shows readers saved settings and GitHub without controls or a stale confirmation`, async () => {
    const calls = await mount({
      canEdit: false,
      stopConfirm: true,
      leadLimit: { value: 5, message: `Failed` },
      account: { value: `neatsoft`, message: `Failed` },
      review: { pending: false, message: `Failed` },
    })
    expect(await press(`l`)).toBe(false)
    expect(spinbutton()).toBeNull()
    expect(text(`project-lead-limit`)).toBe(`Lead limit3`)
    expect(text(`project-account`)).toContain(`personal`)
    expect(text(`project-account`)).toContain(`Personal`)
    expect(text(`project-account`)).not.toContain(`neatsoft`)
    expect(text(`project-review`)).toBe(`Daily reviewOff`)
    expect(document.querySelector(`input, form`)).toBeNull()
    expect(document.body.textContent).not.toContain(`Failed`)
    expect(one(`project-stop-confirm`)).toBeNull()
    await openMenu()
    expect(one(`project-stop-all`)).toBeNull()
    await click(one(`project-github`))
    expect(calls.opened).toEqual([`https://github.com/acme/shop`])
  })

  it(`shows readers Unlimited offline and omits unavailable settings`, async () => {
    await mount({
      canEdit: false,
      online: false,
      readAt: NOW,
      overview: overview({ leadLimit: 0, account: null, review: null }),
    })
    expect(text(`project-lead-limit`)).toBe(`Lead limitUnlimited`)
    expect(one(`project-copy`)).not.toBeNull()
    expect(one(`project-account`)).toBeNull()
    expect(one(`project-review`)).toBeNull()
  })

  it(`shows readers a missing sign-in or account problem without editing advice`, async () => {
    const account = overview().account!
    await mount({
      canEdit: false,
      overview: overview({ account: { ...account, signedIn: false }, review: true }),
    })
    expect(text(`project-no-sign-in`)).toBe(`No sign-in for account personal`)
    expect(text(`project-review`)).toBe(`Daily reviewOn`)
    await mount({
      canEdit: false,
      overview: overview({ account: { ...account, problem: `Wrong group` } }),
    })
    expect(text(`project-account-problem`)).toContain(`Wrong group`)
  })

  it(`titles the page with the project and says how loaded it is and what its sessions cost, with a link back`, async () => {
    await mount()
    expect(text(`project-title`)).toBe(`shop`)
    expect(document.querySelectorAll(`h1`).length).toBe(1)
    expect(text(`project-load`)).toBe(`2 of 3 running · 7 queued · US$146.00 7d`)
    const back = document.querySelector(`a[href="/projects"]`)
    expect(back?.getAttribute(`aria-label`)).toBe(`Projects`)
  })

  it(`writes money in the person's region format, not the language's`, async () => {
    // The formatter is en-GB, the words English: en-US would write `$146.00`.
    await mount()
    expect(text(`project-load`)).toContain(`US$146.00 7d`)
    expect(one(`project-recent`)?.textContent).toContain(`US$`)
  })

  it(`leaves out the parts with nothing to say`, async () => {
    await mount({
      overview: overview({
        running: [],
        leadLimit: 0,
        queue: { counts: {}, open: [] },
        spend7Micros: 0,
      }),
    })
    expect(text(`project-load`)).toBe(`Lead limit Unlimited`)
  })

  it(`offers Stop all runs and Open on GitHub in More actions`, async () => {
    const calls = await mount()
    await openMenu()
    await click(one(`project-github`))
    expect(calls.opened).toEqual([`https://github.com/acme/shop`])
    await openMenu()
    await click(one(`project-stop-all`))
    expect(calls.confirm).toEqual([true])
  })

  it(`hides Stop all runs when nothing runs, and while offline`, async () => {
    await mount({ overview: overview({ running: [] }) })
    await openMenu()
    expect(all(`project-github`).length).toBe(1)
    expect(all(`project-stop-all`).length).toBe(0)
    await mount({ online: false })
    await openMenu()
    expect(all(`project-stop-all`).length).toBe(0)
  })
})

describe(`Stop all runs`, () => {
  it(`asks first, names how many runs stop, and stops only once confirmed`, async () => {
    const calls = await mount({ stopConfirm: true })
    expect(text(`project-stop-dialog`)).toContain(`Stop all runs in shop?`)
    expect(text(`project-stop-dialog`)).toContain(`The 2 runs going now push their work`)
    expect(calls.stops).toBe(0)
    await click(document.querySelector(`[data-e2e="project-stop-confirm"]`))
    expect(calls.stops).toBe(1)
  })

  it(`speaks of one run in the singular and of two in the plural`, async () => {
    await mount({ stopConfirm: true, overview: overview({ running: [running()] }) })
    expect(text(`project-stop-dialog`)).toContain(`The run going now pushes its work`)
    await mount({ stopConfirm: true })
    expect(text(`project-stop-dialog`)).toContain(`The 2 runs going now push their work`)
  })

  it(`closes without stopping on Cancel`, async () => {
    const calls = await mount({ stopConfirm: true })
    await click(document.querySelector(`[data-e2e="confirm-dialog-cancel"]`))
    expect(calls.confirm).toEqual([false])
    expect(calls.stops).toBe(0)
  })

  it(`draws no confirmation once nothing runs any more`, async () => {
    await mount({ stopConfirm: true, overview: overview({ running: [] }) })
    expect(all(`project-stop-dialog`).length).toBe(0)
  })
})

describe(`The lead limit`, () => {
  it(`shows the limit with its help and reads 0 as Unlimited`, async () => {
    await mount()
    expect(spinbutton()?.textContent).toBe(`3`)
    expect(text(`project-lead-limit`)).toContain(
      `Maximum regular runs at once in shop. Runs that unblock issues and some merge follow-ups can exceed this limit. 0 means Unlimited. Shared limits still apply.`,
    )
    await mount({ overview: overview({ leadLimit: 0 }) })
    expect(spinbutton()?.getAttribute(`aria-valuetext`)).toBe(`Unlimited`)
  })

  it(`reports each step at once, from the buttons, the arrows and a digit`, async () => {
    const calls = await mount()
    await click(
      document.querySelector(`[data-e2e="project-lead-limit"] button[aria-label="Increase"]`),
    )
    await press(`ArrowDown`, spinbutton())
    await press(`0`, spinbutton())
    expect(calls.limits).toEqual([4, 2, 0])
  })

  it(`shows the value being saved over the one read`, async () => {
    await mount({ leadLimit: { value: 5, message: null } })
    expect(spinbutton()?.textContent).toBe(`5`)
  })

  it(`shows why a change was refused under the stepper`, async () => {
    const message = `The lead limit changed to 4 elsewhere. Check it, then set it again.`
    await mount({ leadLimit: { value: null, message } })
    expect(text(`lead-limit-message`)).toBe(message)
    expect(spinbutton()?.getAttribute(`aria-describedby`)).toContain(`${LEAD_LIMIT_ID}-message`)
  })

  it(`is inert offline and says how to change it`, async () => {
    const calls = await mount({ online: false })
    expect(spinbutton()?.getAttribute(`aria-disabled`)).toBe(`true`)
    expect(text(`lead-limit-offline`)).toBe(`Connect to change the lead limit.`)
    await press(`ArrowUp`, spinbutton())
    expect(calls.limits).toEqual([])
  })

  it(`takes focus on l, unless single keys are off`, async () => {
    await mount()
    await press(`l`)
    expect(document.activeElement?.id).toBe(LEAD_LIMIT_ID)
    ;(document.activeElement as HTMLElement).blur()
    await mount({ singleKeys: false })
    await press(`l`)
    expect(document.activeElement?.id).not.toBe(LEAD_LIMIT_ID)
  })
})

const radio = (name: string) =>
  document.querySelector<HTMLInputElement>(`[data-e2e="project-account-${name}"]`)

describe(`The account`, () => {
  it(`shows the project's account checked among the host's sign-ins, with its help`, async () => {
    await mount()
    expect(radio(`personal`)?.checked).toBe(true)
    expect(radio(`neatsoft`)?.checked).toBe(false)
    expect(text(`project-account`)).toContain(
      `Runs in shop sign in as this account, and count against its session and weekly limits.`,
    )
    expect(one(`project-no-sign-in`)).toBeNull()
  })

  it(`lays the account control out like the lead limit, its group named Account`, async () => {
    const leadRow = () =>
      one(`project-lead-limit`)?.querySelector(`#${LEAD_LIMIT_ID}-label`)?.parentElement
    for (const overview of [undefined, ungrouped()]) {
      await mount(overview ? { overview } : {})
      const fieldset = one(`project-account`)?.querySelector(`fieldset`)
      const row = fieldset?.parentElement
      expect(row?.className).toBe(leadRow()?.className)
      const label = row?.firstElementChild
      expect(label?.textContent).toBe(`Account`)
      expect(label?.className).toBe(`font-medium`)
      expect(label?.getAttribute(`aria-hidden`)).toBe(`true`)
      const legend = fieldset?.querySelector(`legend`)
      expect(legend?.textContent).toBe(`Account`)
      expect(legend?.className).toBe(`sr-only`)
    }
  })

  it(`names each account's agent after its name, and the name alone when the agent is unknown`, async () => {
    await mount({
      overview: overview({
        account: {
          name: `client`,
          signedIn: true,
          offered: [`chatgpt`, `google`, `personal`],
          agents: {
            chatgpt: Provider.Codex,
            google: Provider.Antigravity,
            personal: Provider.Claude,
          },
          group: GROUP,
          deletedGroup: null,
          problem: null,
          groups: [],
        },
      }),
    })
    const label = (name: string) =>
      radio(name)?.closest(`label`)?.textContent?.replace(/\s+/g, ` `).trim()
    expect([`chatgpt`, `google`, `personal`, `client`].map(label)).toEqual([
      `chatgpt · Codex`,
      `google · Antigravity`,
      `personal · Claude Code`,
      `client`,
    ])
    // Each part sits in its own isolate, so an Arabic page keeps the dot between the two.
    const parts = [...radio(`chatgpt`)!.closest(`label`)!.querySelectorAll(`bdi`)]
    expect(parts.map((part) => part.textContent)).toEqual([`chatgpt`, `Codex`])
  })

  it(`reports a pick at once`, async () => {
    const calls = await mount()
    await click(radio(`neatsoft`))
    expect(calls.accounts).toEqual([`neatsoft`])
  })

  it(`names the project's group under the chips`, async () => {
    await mount()
    expect(text(`project-account`)).toContain(`In group Personal. Only its accounts are offered.`)
  })

  it(`says no run starts when the project's account is outside its group, in the API's words`, async () => {
    const problem = `Account neatsoft does not belong to the project's group`
    await mount({
      overview: overview({
        account: {
          name: `neatsoft`,
          signedIn: true,
          offered: [`personal`],
          group: GROUP,
          deletedGroup: null,
          problem,
          groups: [],
        },
      }),
    })
    expect(text(`project-account-problem`)).toBe(`No run of this project starts${problem}`)
  })

  const OTHER = { id: `01900000-0000-7000-8000-0000000000a2`, name: `Client` }
  /** A project of no group, offered `personal` of Personal and `client` of Client. */
  const ungrouped = (over: Partial<ProjectAccount> = {}) =>
    overview({
      account: {
        name: null,
        signedIn: false,
        offered: [],
        group: null,
        deletedGroup: null,
        problem: `Project shop belongs to no group and has no account`,
        groups: [{ ...GROUP, accounts: [`personal`] }, { ...OTHER, accounts: [`client`] }],
        ...over,
      },
    })
  /** A project whose group, named with a long right-to-left name, was deleted. */
  const DELETED = `فريق التصميم والتطوير للمشاريع الطويلة جدا`
  const orphaned = (over: Partial<ProjectAccount> = {}) =>
    ungrouped({
      name: `old`,
      deletedGroup: DELETED,
      problem: `Group ${DELETED} was deleted`,
      ...over,
    })
  /** The name as the title holds it: a title takes text only, so isolates stand in for `<bdi>`. */
  const isolated = isolate(DELETED)

  it(`names the deleted group of a project and still offers to move it to a live one`, async () => {
    const groups: { group?: string; account?: string }[] = []
    await mount({
      overview: orphaned(),
      onGroup: (group, account) => groups.push({ group, account }),
    })
    expect(one(`project-no-group`)?.querySelector(`p`)?.textContent).toBe(
      `Group ${isolated} was deleted`,
    )
    expect(text(`project-no-group`)).toContain(
      `No run of this project starts until you move it to a group below, or restore ${DELETED}.`,
    )
    expect(one(`project-no-group`)?.querySelector(`bdi`)?.textContent).toBe(DELETED)
    // A group name of one long word wraps inside the notice instead of scrolling the page.
    expect(one(`project-no-group`)?.classList.contains(`wrap-anywhere`)).toBe(true)
    expect(text(`project-no-group`)).not.toContain(`This project belongs to no group`)
    expect(document.getElementById(`${ACCOUNT_ID}-help`)?.textContent).not.toContain(
      `No group you belong to`,
    )
    await click(chip(`client`))
    await click(apply())
    expect(groups).toEqual([{ group: OTHER.id, account: `client` }])
  })

  it(`names the deleted group and says how to get an account when no group can take the project`, async () => {
    await mount({ overview: orphaned({ groups: [] }) })
    expect(text(`project-no-group`)).toContain(`Group ${isolated} was deleted`)
    expect(document.getElementById(`${ACCOUNT_ID}-help`)?.textContent).toBe(
      `No group you belong to has an account with a sign-in. Assign one on Limits first.`,
    )
    expect(apply()).toBeNull()
  })

  it(`names each no-group chip's agent between its account and its group, when known`, async () => {
    await mount({
      overview: ungrouped({
        groups: [
          { ...GROUP, accounts: [`personal`], agents: { personal: Provider.Codex } },
          { ...OTHER, accounts: [`client`] },
        ],
      }),
    })
    const label = (name: string) => chip(name)?.closest(`label`)?.textContent?.trim()
    expect([label(`personal`), label(`client`)]).toEqual([
      `personal · Codex · Personal`,
      `client · Client`,
    ])
  })

  it(`keeps the no-group words for a project that never had a group`, async () => {
    await mount({ overview: ungrouped() })
    expect(text(`project-no-group`)).toBe(
      `This project belongs to no groupNo run of it starts until it has an account. Pick one, then confirm: the project joins that account's group.`,
    )
  })
  it(`keeps the group warning without offering readers a new account`, async () => {
    await mount({ canEdit: false, overview: ungrouped() })
    expect(text(`project-no-group`)).toBe(`This project belongs to no group`)
    expect(document.querySelector(`input`)).toBeNull()
    expect(one(`project-group-apply`)).toBeNull()
    await mount({ canEdit: false, overview: orphaned() })
    expect(text(`project-no-group`)).toContain(DELETED)
    expect(text(`project-account`)).toContain(`old`)
  })
  const chip = (name: string) =>
    document.querySelector<HTMLInputElement>(`[data-e2e="project-group-${name}"]`)
  const apply = () => document.querySelector<HTMLButtonElement>(`[data-e2e="project-group-apply"]`)

  it(`offers a project of no group every account of the person's groups, and applies the pick only from its button`, async () => {
    const groups: { group?: string; account?: string }[] = []
    await mount({
      overview: ungrouped(),
      onGroup: (group, account) => groups.push({ group, account }),
    })
    expect(text(`project-no-group`)).toContain(`This project belongs to no group`)
    expect(chip(`client`)?.closest(`label`)?.textContent).toContain(`client · Client`)
    expect(apply()?.disabled).toBe(true)
    expect(apply()?.textContent).toBe(`Pick an account first`)
    await click(chip(`client`))
    expect(groups).toEqual([])
    expect(apply()?.textContent).toBe(`Put in Client`)
    await click(apply())
    expect(groups).toEqual([{ group: OTHER.id, account: `client` }])
  })

  it(`an arrow key in the no-group chips applies nothing until the button`, async () => {
    const groups: { group?: string; account?: string }[] = []
    await mount({
      overview: ungrouped(),
      onGroup: (group, account) => groups.push({ group, account }),
    })
    chip(`personal`)!.focus()
    // A browser's ArrowRight checks the next radio and fires its change, as a click does here.
    await press(`ArrowRight`, chip(`personal`))
    await click(chip(`client`))
    await press(`ArrowLeft`, chip(`client`))
    await click(chip(`personal`))
    expect(groups).toEqual([])
    expect(chip(`personal`)?.checked).toBe(true)
    expect(apply()?.textContent).toBe(`Put in Personal`)
  })

  it(`moves focus to the now-checked chip once the first account is applied`, async () => {
    const onGroup = () => {}
    await mount({ overview: ungrouped(), onGroup })
    await click(chip(`client`))
    await click(apply())
    await mount({
      overview: ungrouped(),
      onGroup,
      account: { value: `${OTHER.id} client`, message: null },
    })
    expect(apply()?.disabled).toBe(true)
    await mount({
      onGroup,
      overview: overview({
        account: {
          name: `client`,
          signedIn: true,
          offered: [`client`],
          group: OTHER,
          deletedGroup: null,
          problem: null,
          groups: [],
        },
      }),
    })
    // Compared as strings: a failing diff of two DOM nodes runs out of memory.
    expect(document.activeElement?.getAttribute(`data-e2e`)).toBe(`project-account-client`)
    expect(radio(`client`)?.checked).toBe(true)
  })

  it(`says no run starts when the project's account has no sign-in, and still lists it`, async () => {
    await mount({
      overview: overview({
        account: {
          name: `client`,
          signedIn: false,
          offered: [`neatsoft`, `personal`],
          group: GROUP,
          deletedGroup: null,
          problem: null,
          groups: [],
        },
      }),
    })
    expect(text(`project-no-sign-in`)).toContain(`No sign-in for account client`)
    expect(text(`project-no-sign-in`)).toContain(`claude-as client --setup`)
    expect(radio(`client`)?.checked).toBe(true)
  })

  it(`leaves as much space under the no-sign-in notice as above it`, async () => {
    await mount({
      overview: overview({
        account: {
          name: `client`,
          signedIn: false,
          offered: [`neatsoft`, `personal`],
          group: GROUP,
          deletedGroup: null,
          problem: null,
          groups: [],
        },
      }),
    })
    // Above: the lead limit ends in its message slot, empty here, which adds its block's 8 px gap
    // to the page's 24 px. Below: the account block's 8 px gap plus the notice's own 24 px.
    const limit = one(`project-lead-limit`)
    expect(limit?.lastElementChild?.id).toMatch(/-message$/)
    expect(limit?.lastElementChild?.textContent).toBe(``)
    expect(one(`project-no-sign-in`)?.className.split(` `)).toContain(`mb-6`)
  })

  it(`shows the account being saved, and why a change was refused`, async () => {
    const message =
      `The account changed since you opened this page. It's now neatsoft. Nothing was saved.`
    await mount({ account: { value: `neatsoft`, message: null } })
    expect(radio(`neatsoft`)?.checked).toBe(true)
    await mount({ account: { value: null, message } })
    expect(text(`account-message`)).toBe(message)
    expect(radio(`personal`)?.getAttribute(`aria-describedby`)).toContain(`project-account-message`)
  })

  // A browser moves focus off an input that turns disabled; happy-dom does not, so the enabled
  // check is what guards the focus here.
  it(`keeps the chips enabled while a change and its Undo save, so focus stays on them`, async () => {
    await mount()
    radio(`neatsoft`)?.focus()
    await click(radio(`neatsoft`))
    await mount({ account: { value: `neatsoft`, message: null } })
    expect(document.activeElement).toBe(radio(`neatsoft`))
    expect([radio(`neatsoft`)?.disabled, radio(`personal`)?.disabled]).toEqual([false, false])
    const undone = overview({
      account: {
        name: `neatsoft`,
        signedIn: true,
        offered: [`neatsoft`, `personal`],
        group: GROUP,
        deletedGroup: null,
        problem: null,
        groups: [],
      },
    })
    await mount({ overview: undone, account: { value: `personal`, message: null } })
    expect(radio(`personal`)?.checked).toBe(true)
    expect(document.activeElement).toBe(radio(`neatsoft`))
    expect([radio(`neatsoft`)?.disabled, radio(`personal`)?.disabled]).toEqual([false, false])
  })

  describe(`once a save settles (spy4x/issuemill#1045)`, () => {
    /** The page once `neatsoft` is the project's account. */
    const saved = () =>
      overview({
        account: {
          name: `neatsoft`,
          signedIn: true,
          offered: [`neatsoft`, `personal`],
          group: GROUP,
          deletedGroup: null,
          problem: null,
          groups: [],
        },
      })
    const focusedHook = () => document.activeElement?.getAttribute(`data-e2e`)

    it(`moves focus from an unchecked chip to the checked one`, async () => {
      await mount({ account: { value: `neatsoft`, message: null } })
      radio(`personal`)?.focus()
      await mount({ overview: saved(), account: { value: null, message: null } })
      expect(radio(`neatsoft`)?.checked).toBe(true)
      expect(focusedHook()).toBe(`project-account-neatsoft`)
    })

    it(`keeps focus on the checked chip`, async () => {
      await mount({ account: { value: `neatsoft`, message: null } })
      radio(`neatsoft`)?.focus()
      await mount({ overview: saved(), account: { value: null, message: null } })
      expect(focusedHook()).toBe(`project-account-neatsoft`)
    })

    it(`leaves focus on a control outside the chips`, async () => {
      await mount({ account: { value: `neatsoft`, message: null } })
      spinbutton()?.focus()
      await mount({ overview: saved(), account: { value: null, message: null } })
      expect(document.activeElement?.id).toBe(LEAD_LIMIT_ID)
    })

    it(`moves nothing while the save is still on its way`, async () => {
      // The pending value changes but stays set: no save settled, so focus stays off the checked chip.
      await mount({ account: { value: `personal`, message: null } })
      radio(`personal`)?.focus()
      await mount({ account: { value: `neatsoft`, message: null } })
      expect(radio(`neatsoft`)?.checked).toBe(true)
      expect(focusedHook()).toBe(`project-account-personal`)
    })

    it(`moves focus back to the old account's chip when the save was refused`, async () => {
      await mount({ account: { value: `neatsoft`, message: null } })
      radio(`neatsoft`)?.focus()
      await mount({ account: { value: null, message: `Nothing was saved.` } })
      expect(radio(`personal`)?.checked).toBe(true)
      expect(focusedHook()).toBe(`project-account-personal`)
    })
  })

  it(`is inert offline and says how to change it`, async () => {
    await mount({ online: false })
    expect(radio(`neatsoft`)?.disabled).toBe(true)
    expect(text(`account-offline`)).toBe(`Connect to change the account.`)
  })
})

/**
 * Submits the daily review's form from its button, as a browser does on a press, and lets
 * EnhancedForm's callback run. Returns whether the native post was cancelled.
 */
async function submitReview(): Promise<boolean> {
  const button = one(`project-review-toggle`) as HTMLButtonElement | null
  const form = button?.closest(`form`)
  if (!button || !form) throw new Error(`no daily review form`)
  button.focus()
  const event = new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true })
  await act(async () => {
    form.dispatchEvent(event as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return event.defaultPrevented
}

describe(`The daily review`, () => {
  it(`says it is off, what it does and what it needs, and turns it on through the callback`, async () => {
    const sent: boolean[] = []
    await mount({ review: { pending: false, message: null }, onReview: (on) => sent.push(on) })
    expect(text(`project-review-state`)).toBe(`Off`)
    expect(text(`project-review-toggle`)).toBe(`Turn on`)
    expect(text(`project-review`)).toContain(
      `Each morning an agent reads shop's numbers and files at most three issues.`,
    )
    expect(text(`project-review`)).toContain(`needs Seed's self-improving feature`)
    expect(await submitReview()).toBe(true)
    expect(sent).toEqual([true])
    expect(document.activeElement?.getAttribute(`data-e2e`)).toBe(`project-review-toggle`)
  })

  it(`turns an active review off through the callback, without asking first`, async () => {
    const sent: boolean[] = []
    await mount({
      overview: overview({ review: true }),
      review: { pending: false, message: null },
      onReview: (on) => sent.push(on),
    })
    expect(text(`project-review-state`)).toBe(`On`)
    expect(text(`project-review-toggle`)).toBe(`Turn off`)
    await submitReview()
    expect(sent).toEqual([false])
    expect(document.querySelector(`[role="dialog"], [role="alertdialog"]`)).toBeNull()
  })

  it(`is busy while a change is on its way and refuses a second press`, async () => {
    const sent: boolean[] = []
    await mount({ review: { pending: true, message: null }, onReview: (on) => sent.push(on) })
    expect(one(`project-review-toggle`)?.getAttribute(`aria-busy`)).toBe(`true`)
    await submitReview()
    expect(sent).toEqual([])
  })

  it(`shows why a change was refused under the button, tied to it`, async () => {
    const message = `Turn the daily review on or off. Nothing was saved.`
    await mount({ review: { pending: false, message }, onReview: () => {} })
    expect(text(`review-message`)).toBe(message)
    expect(one(`project-review-toggle`)?.getAttribute(`aria-describedby`))
      .toContain(`project-review-message`)
  })

  it(`is inert offline and says how to change it`, async () => {
    await mount({ online: false, review: { pending: false, message: null }, onReview: () => {} })
    expect((one(`project-review-toggle`) as HTMLButtonElement | null)?.disabled).toBe(true)
    expect(text(`review-offline`)).toBe(`Connect to change the daily review.`)
  })

  it(`is left out on a read with no review state`, async () => {
    await mount({ overview: overview({ review: null }) })
    expect(one(`project-review`)).toBeNull()
  })

  it(`is left out on a read from an older engine that sends no review field`, async () => {
    const read = overview({ review: true }) as Partial<EngineOverview>
    delete read.review
    await mount({ overview: read as EngineOverview })
    expect(one(`project-review`)).toBeNull()
  })

  it(`names its button with what it turns on, not only "Turn on"`, async () => {
    await mount({ review: { pending: false, message: null }, onReview: () => {} })
    const button = one(`project-review-toggle`)
    const name = (button?.getAttribute(`aria-labelledby`) ?? ``).split(` `)
      .map((id) => document.getElementById(id)?.textContent?.trim()).join(` `)
    expect(name).toBe(`Daily review Turn on`)
    expect(button?.getAttribute(`aria-describedby`)).not.toContain(`project-review-label`)
  })

  it(`moves focus to the refusal under the button once a change is refused`, async () => {
    await mount({ review: { pending: false, message: null }, onReview: () => {} })
    ;(one(`project-review-toggle`) as HTMLButtonElement | null)?.focus()
    expect(document.activeElement).toBe(one(`project-review-toggle`))
    await mount({
      review: { pending: false, message: `Nothing was saved.` },
      onReview: () => {},
    })
    expect(document.activeElement).toBe(one(`review-message`))
  })
})

describe(`A project's sections`, () => {
  it(`keeps Enter and o on the project question when a run starts`, async () => {
    const waiting = { ...overview().waiting, rows: [waitingRow()] }
    await mount({ overview: overview({ running: [], waiting }) })
    await press(`j`)
    const calls = await mount({
      overview: overview({ running: [running()], waiting }),
      navigate: undefined,
    })
    await press(`Enter`)
    await press(`o`)
    expect(one(`now-needs-row`)?.getAttribute(`aria-current`)).toBe(`true`)
    expect(calls.opened).toEqual([`/runs/${OLD_RUN}`, `https://github.com/acme/shop/issues/120`])
  })

  it(`clears Enter and o when the project question disappears until another pick`, async () => {
    const waiting = { ...overview().waiting, rows: [waitingRow()] }
    await mount({ overview: overview({ running: [], waiting }) })
    await press(`j`)
    const calls = await mount({ overview: overview({ running: [] }), navigate: undefined })
    await press(`Enter`)
    await press(`o`)
    expect(one(`project-queue-row`)?.getAttribute(`aria-current`)).toBeNull()
    expect(calls.opened).toEqual([])
    await press(`j`)
    await press(`Enter`)
    expect(calls.opened).toHaveLength(1)
  })

  it(`keeps a recent run selected when the same run appears in Running`, async () => {
    const runs = [running()]
    const queue = { counts: {}, open: [] }
    await mount({ overview: overview({ running: [], runs, queue }) })
    await press(`j`)
    await mount({ overview: overview({ running: runs, runs, queue }) })
    expect(one(`project-recent-row`)?.getAttribute(`aria-current`)).toBe(`true`)
  })

  it(`lists blocked items first, each with what its status means`, async () => {
    await mount({
      overview: overview({
        queue: {
          counts: {},
          open: [
            item(),
            item({
              issue: `acme/shop#111`,
              status: `waiting`,
              waitsOn: [`acme/shop#99`],
            }),
            item({ issue: `acme/shop#112`, status: `blocked`, reason: `CI failed twice` }),
          ],
        },
      }),
    })
    expect(text(`project-queue`)).toContain(`Queue · 3`)
    const rows = all(`project-queue-row`).map((row) => row.textContent ?? ``)
    expect(rows.map((row) => row.match(/#\d+/)?.[0])).toEqual([`#112`, `#110`, `#111`])
    const meanings = all(`project-queue-meaning`).map((m) => m.textContent)
    expect(meanings).toEqual([
      `Failed twice. Needs you to look before it runs again.`,
      `Waits for a free lead slot.`,
      `Waits on other work. Back in the queue once that closes or the issue changes.`,
    ])
    expect(rows[0]).toContain(`CI failed twice`)
    expect(text(`project-queue-waits`)).toBe(`Waits on #99`)
  })

  it(`counts all open issues and only reports a partial queue when rows are missing`, async () => {
    const open = Array.from({ length: 200 }, (_, i) => item({ issue: `acme/shop#${i + 1}` }))
    const counts = { queued: 198, blocked: 1, waiting: 1, claimed: 1, done: 5 }
    await mount({ overview: overview({ queue: { counts, open } }) })
    expect(all(`project-queue-row`).length).toBe(200)
    expect(text(`project-queue`).startsWith(`Queue · 201`)).toBe(true)
    expect(text(`project-queue`)).toContain(`Showing 200 of 201 open issues.`)

    await mount({ overview: overview({ queue: { counts: { ...counts, queued: 197 }, open } }) })
    expect(text(`project-queue`).startsWith(`Queue · 200`)).toBe(true)
    expect(text(`project-queue`)).not.toContain(`Showing`)
  })

  it(`says why the tick skipped a queued or waiting item, and says nothing for an item not skipped`, async () => {
    const reason = `shop waits for 3 running leads to finish, held: CI backlog 6 pending over 4`
    await mount({
      overview: overview({
        queue: {
          counts: {},
          open: [
            item({ issue: `acme/shop#110`, skipped: reason }),
            item({ issue: `acme/shop#111`, status: `waiting`, skipped: `held: busy` }),
            item({ issue: `acme/shop#112` }),
            item({ issue: `acme/shop#113`, status: `claimed`, skipped: `stale` }),
          ],
        },
      }),
    })
    expect(all(`project-queue-skipped`).map((line) => line.textContent)).toEqual([
      `Skipped: ${reason}`,
      `Skipped: held: busy`,
    ])
  })

  it(`says why each queued or claimed item is queued, from its source`, async () => {
    const cases: [string, string, string][] = [
      [`queued`, `p1`, `Labelled critical, so it goes first.`],
      [`queued`, `p1-tooling`, `An obstacle in the agents' tools, so it goes early.`],
      [`queued`, `tooling`, `A high-priority fix to the agents' tools.`],
      [`queued`, `milestone:Beta 2`, `Part of the milestone ${isolate(`Beta 2`)}.`],
      [`queued`, `backlog`, `From the backlog.`],
      [`queued`, `backlog:p4-low`, `From the backlog, low priority.`],
      [`queued`, `backlog:p5-someday`, `From the backlog, someday.`],
      [`queued`, `unblock:acme/shop#99`, `Goes first: ${isolate(`acme/shop#99`)} waits on it.`],
      [`claimed`, `p1`, `Labelled critical, so it goes first.`],
    ]
    for (const [status, source, line] of cases) {
      await mount({
        overview: overview({ queue: { counts: {}, open: [item({ status, source })] } }),
      })
      const shown = all(`project-queue-source`)
      expect({ source, status, lines: shown.map((s) => s.textContent) })
        .toEqual({ source, status, lines: [line] })
      expect(shown[0].getAttribute(`dir`)).toBe(`auto`)
      expect(shown[0].className.split(` `)).toEqual(
        expect.arrayContaining([`text-sm`, `text-muted`, `wrap-anywhere`]),
      )
    }
  })

  it(`says nothing of an empty, unknown or half-written source, nor on a blocked or waiting row`, async () => {
    const cases: [string, string][] = [
      [`queued`, ``],
      [`queued`, `github`],
      [`queued`, `milestone:`],
      [`blocked`, `p1`],
      [`waiting`, `p1`],
    ]
    for (const [status, source] of cases) {
      await mount({
        overview: overview({ queue: { counts: {}, open: [item({ status, source })] } }),
      })
      expect({ source, status, lines: all(`project-queue-source`).length })
        .toEqual({ source, status, lines: 0 })
      expect(all(`project-queue-row`).length).toBe(1)
    }
  })

  it(`makes a whole queue row its issue's link, and what it waits on a finger-sized link`, async () => {
    await mount({
      overview: overview({
        queue: {
          counts: {},
          open: [item({ status: `waiting`, waitsOn: [`acme/shop#99`] })],
        },
      }),
    })
    const [row] = all(`project-queue-row`)
    const [own, waits] = [...row.querySelectorAll(`a`)]
    // The issue's link stretches over the row, which it is positioned in.
    expect(own.getAttribute(`href`)).toBe(`https://github.com/acme/shop/issues/110`)
    expect(own.className.split(` `)).toEqual(
      expect.arrayContaining([`after:absolute`, `after:inset-0`]),
    )
    expect(own.closest(`.relative`)?.contains(own)).toBe(true)
    // The issue it waits on sits above that link, at least 44 px each way on a phone.
    expect(waits.getAttribute(`href`)).toBe(`https://github.com/acme/shop/issues/99`)
    expect(waits.className.split(` `)).toEqual(
      expect.arrayContaining([`relative`, `min-h-11`, `min-w-11`]),
    )
  })

  it(`says the queue is empty and hides the other empty sections`, async () => {
    await mount({
      overview: overview({ running: [], runs: [], queue: { counts: {}, open: [] } }),
    })
    expect(text(`project-queue-empty`)).toBe(
      `The queue is empty. Open issues join it at the lead's next check.`,
    )
    expect(one(`project-queue-empty`)?.getAttribute(`dir`)).toBe(`auto`)
    expect(all(`project-running`).length).toBe(0)
    expect(all(`project-needs-you`).length).toBe(0)
    expect(all(`project-recent`).length).toBe(0)
  })

  it(`shows the runs going now and what needs you with Now's rows`, async () => {
    await mount({
      overview: overview({ waiting: { rows: [waitingRow()], checkedAt: ago(3), failures: [] } }),
    })
    expect(text(`project-running`)).toContain(`Running now`)
    expect(all(`now-running-row`).length).toBe(2)
    expect(all(`now-needs-row`).length).toBe(1)
    // No answer form here: the row opens its run.
    expect(one(`now-needs-row`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/runs/${OLD_RUN}`)
  })

  it(`draws Blocked in Needs you exactly as the queue draws it`, async () => {
    await mount({
      overview: overview({
        waiting: {
          rows: [waitingRow({ kind: `blocked` }), waitingRow({ kind: `decision` })],
          checkedAt: ago(3),
          failures: [],
        },
        queue: { counts: {}, open: [item({ status: `blocked` })] },
      }),
    })
    const queued = all(`project-queue-row`)[0].querySelector(`[title]`)
    const [blocked, decision] = all(`now-needs-row`).map((row) => row.querySelector(`[title]`))
    expect(queued?.textContent).toBe(`Blocked`)
    expect(blocked?.outerHTML).toBe(queued?.outerHTML)
    // Any other kind keeps its badge, which has no status tooltip.
    expect(decision).toBeNull()
  })

  it(`titles a Recent run with no issue by its kind alone, its start only in the line under it`, async () => {
    await mount({ overview: overview({ runs: [ended({ issue: null, title: null })] }) })
    const [row] = all(`project-recent-row`)
    expect(text(`project-recent-title`)).toBe(`Lead run`)
    expect(row.textContent).toContain(`12 Nov 07:00`)
  })

  it(`shows a Recent run's kind, status and meaning in Arabic`, async () => {
    await mount(
      { overview: overview({ runs: [ended({ issue: null, title: null, status: `parked` })] }) },
      ARABIC,
    )
    const [row] = all(`project-recent-row`)
    expect(text(`project-recent-title`)).toBe(ARABIC.t(`RunName.lead`))
    expect(row.textContent).toContain(ARABIC.t(`RunStatus.parked`))
    expect(row.textContent).not.toContain(`Parked`)
    expect(row.querySelector(`[title]`)?.getAttribute(`title`)).toBe(
      ARABIC.t(`RunStatus.parkedLine`),
    )
  })

  it(`links Recent runs to each run and to the Runs page for this project`, async () => {
    await mount()
    expect(all(`project-recent-row`)[0].querySelector(`a`)?.getAttribute(`href`)).toBe(
      `/runs/${OLD_RUN}`,
    )
    expect(one(`project-view-all`)?.getAttribute(`href`)).toBe(`/runs?project=shop`)
  })
})

describe(`The Relations section`, () => {
  const blocked = () =>
    overview({
      queue: {
        counts: {},
        open: [
          item({
            issue: `acme/shop#110`,
            blockers: [{ issue: `acme/shop#7`, title: null }],
          }),
          item({
            issue: `acme/shop#111`,
            title: `Reports`,
            blockers: [{ issue: `acme/seed#5`, title: `Charts` }, {
              issue: `acme/shop#7`,
              title: `Login`,
            }],
          }),
        ],
      },
    })

  it(`is hidden while no queue item has an open blocker`, async () => {
    await mount()
    expect(all(`project-relations`).length).toBe(0)
  })

  it(`sits between the queue and Recent runs and says which blocker to finish first`, async () => {
    await mount({ overview: blocked() })
    const order = [...document.querySelectorAll(`[data-e2e^="project-"]`)]
      .map((element) => element.getAttribute(`data-e2e`))
      .filter((e2e) => [`project-queue`, `project-relations`, `project-recent`].includes(e2e!))
    expect(order).toEqual([`project-queue`, `project-relations`, `project-recent`])
    expect(text(`project-relations-first`)).toBe(`Finish #7 first: it holds up 2 issues.`)
    expect(one(`project-relations-first`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(
      `https://github.com/acme/shop/issues/7`,
    )
  })

  it(`says a blocker holds up 1 issue in the singular and 2 in the plural`, async () => {
    const single = overview({
      queue: {
        counts: {},
        open: [item({ issue: `acme/shop#110`, blockers: [{ issue: `acme/shop#7`, title: null }] })],
      },
    })
    await mount({ overview: single })
    expect(text(`project-relations-first`)).toBe(`Finish #7 first: it holds up 1 issue.`)
    await mount({ overview: blocked() })
    expect(text(`project-relations-first`)).toBe(`Finish #7 first: it holds up 2 issues.`)
  })

  it(`draws each issue as a link to GitHub inside a named graph`, async () => {
    await mount({ overview: blocked() })
    const graph = one(`project-relations`)?.querySelector(`[role="group"]`)
    expect(graph?.getAttribute(`aria-label`)).toBe(`Which issues block which`)
    expect([...graph!.querySelectorAll(`a`)].map((a) => a.getAttribute(`href`)).sort()).toEqual([
      `https://github.com/acme/seed/issues/5`,
      `https://github.com/acme/shop/issues/110`,
      `https://github.com/acme/shop/issues/111`,
      `https://github.com/acme/shop/issues/7`,
    ])
  })

  it(`lists the same arrows behind a finger-sized "Show as a list"`, async () => {
    await mount({ overview: blocked() })
    const summary = one(`project-relations-list`)?.querySelector(`summary`)
    expect(summary?.textContent).toBe(`Show as a list`)
    expect(summary?.className.split(` `)).toEqual(expect.arrayContaining([`min-h-11`]))
    expect(all(`project-relations-row`).map((row) => row.textContent)).toEqual([
      `#110 Budgets per category — waits on #7`,
      `#111 Reports — waits on seed#5, #7`,
    ])
  })
})

describe(`A project's other states`, () => {
  it(`names a project that does not exist and links to Add project`, async () => {
    await mount({ notFound: true, overview: null, project: `nope` })
    expect(text(`project-title`)).toBe(`Project not found`)
    expect(text(`project-missing`)).toContain(
      `No project is called "nope". Check the name, or add it as a project.`,
    )
    expect(one(`project-missing`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/projects/new`)
    expect(all(`project-lead-limit`).length).toBe(0)
  })

  it(`shows nothing for 300 ms, then skeletons`, async () => {
    using time = new FakeTime()
    await mount({ overview: null })
    expect(one(`project-loading`)?.children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS - 1))
    expect(one(`project-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`project-loading`)?.children.length).toBe(1)
  })

  it(`gives each section its own error with Try again when the server could not be reached`, async () => {
    const calls = await mount({ overview: null, failure: `unreachable` })
    const errors = all(`project-error`)
    expect(errors.map((e) => e.querySelector(`[role="alert"]`)?.textContent)).toEqual([
      `Couldn't load the lead limit. Check your connection, then try again.`,
      `Couldn't load the runs going now. Check your connection, then try again.`,
      `Couldn't load the queue. Check your connection, then try again.`,
      `Couldn't load the recent runs. Check your connection, then try again.`,
    ])
    for (const e of errors) expect(e.querySelector(`button`)?.className).toContain(`min-h-11`)
    await click(errors[2].querySelector(`button`))
    expect(calls.retried).toBe(1)
  })

  it(`says it shows once back online when offline with nothing read`, async () => {
    await mount({ overview: null, online: false })
    expect(document.body.textContent).toContain(
      `You're offline. This project shows here once you're back online.`,
    )
    expect(all(`project-error`).length).toBe(0)
  })

  it(`says in each section the server refused, never to check the connection`, async () => {
    await mount({ overview: null, failure: `refused` })
    const errors = all(`project-error`).map((e) => e.querySelector(`[role="alert"]`)?.textContent)
    expect(errors).toEqual([
      `The server refused to show the lead limit. Sign in again, or try again later.`,
      `The server refused to show the runs going now. Sign in again, or try again later.`,
      `The server refused to show the queue. Sign in again, or try again later.`,
      `The server refused to show the recent runs. Sign in again, or try again later.`,
    ])
    expect(document.body.textContent).not.toContain(`Check your connection`)
  })

  it(`says the server refused over the project shown`, async () => {
    await mount({ failure: `refused` })
    expect(text(`project-error`)).toContain(
      `The server refused to show shop. Sign in again, or try again later.`,
    )
    expect(document.body.textContent).not.toContain(`Check your connection`)
    expect(one(`project-copy`)).toBeNull()
  })

  it(`says the connection failed over the project shown`, async () => {
    await mount({ failure: `unreachable` })
    expect(text(`project-error`)).toContain(
      `Couldn't load shop. Check your connection, then try again.`,
    )
  })

  it(`shows the server's answer with no notice and no error`, async () => {
    await mount()
    expect(one(`project-copy`)).toBeNull()
    expect(one(`project-error`)).toBeNull()
    expect(one(`project-lead-limit`)).not.toBeNull()
  })

  it(`says online that it shows the device's copy, with the time it was taken`, async () => {
    using _time = new FakeTime(COPY_AT)
    await mount({ readAt: COPY_AT })
    expect(text(`project-copy`)).toBe(
      `Not live: showing this page as of ${
        formats.time(COPY_AT)
      }. Live updates resume once the server answers.`,
    )
    expect(one(`project-lead-limit`)).not.toBeNull()
  })

  it(`says offline too that it shows the device's copy`, async () => {
    await mount({ readAt: COPY_AT, online: false })
    expect(one(`project-copy`)).not.toBeNull()
  })

  it(`shows the copy's notice, not the failure, when the server is down and a copy is shown`, async () => {
    await mount({ readAt: COPY_AT, failure: `unreachable` })
    expect(one(`project-copy`)).not.toBeNull()
    expect(one(`project-error`)).toBeNull()
  })

  it(`says in Arabic that it shows the device's copy, with the time in the sentence`, async () => {
    using _time = new FakeTime(COPY_AT)
    await mount({ readAt: COPY_AT }, ARABIC)
    expect(text(`project-copy`)).toBe(
      ARABIC.t(`OfflineCopy.page`, { time: formats.time(COPY_AT) }),
    )
  })
})

describe(`A project's page in the pseudo-language`, () => {
  /**
   * What the page shows as it is, longest first: the API's words, titles, names, issue numbers,
   * money, and the fixture's `merged`, a status the page does not know and shows as the API sent it.
   */
  const DATA = [
    `Account neatsoft does not belong to the project's group`,
    `Project shop belongs to no group and has no account`,
    `Group Old Team was deleted`,
    `Limit too high`,
    `Crypto accounts valued at today's coin price`,
    `Budgets per category`,
    `merged`,
    /\bshop\b/g,
    /\bnope\b/g,
    /acme\/\w+#\d+/g,
    /#\d+/g,
    /US\$[\d.,]+/g,
    `Import bank statements`,
    `Reports`,
    `Charts`,
    `Login`,
    `personal`,
    `neatsoft`,
    `Personal`,
    `Client`,
    `client`,
    `Old Team`,
  ]
  const GROUPS = [
    { ...GROUP, accounts: [`personal`] },
    { id: `01900000-0000-7000-8000-0000000000a2`, name: `Client`, accounts: [`client`] },
  ]
  const account = (over: Partial<ProjectAccount>): ProjectAccount => ({
    name: `personal`,
    signedIn: true,
    offered: [`neatsoft`, `personal`],
    group: GROUP,
    deletedGroup: null,
    problem: null,
    groups: [],
    ...over,
  })
  const REVIEW: Partial<ProjectScreenProps> = {
    review: { pending: false, message: null },
    onReview: () => {},
  }
  const STATES: [string, Partial<ProjectScreenProps>][] = [
    [`loaded, with the stop dialog open`, { stopConfirm: true, ...REVIEW }],
    [`with one run, its dialog open`, {
      stopConfirm: true,
      overview: overview({ running: [running()], review: true }),
      ...REVIEW,
    }],
    [`with an empty queue and nothing else`, {
      overview: overview({ running: [], runs: [], queue: { counts: {}, open: [] }, leadLimit: 0 }),
    }],
    [`with relations`, {
      overview: overview({
        queue: {
          counts: { queued: 1, blocked: 1 },
          open: [
            item({ blockers: [{ issue: `acme/shop#7`, title: `Login` }] }),
            item({ issue: `acme/shop#111`, title: `Reports`, status: `waiting` }),
          ],
        },
      }),
    }],
    [`with an account outside its group`, {
      overview: overview({
        account: account({
          name: `neatsoft`,
          offered: [`personal`],
          problem: `Account neatsoft does not belong to the project's group`,
        }),
      }),
    }],
    [`with an account with no sign-in`, {
      overview: overview({ account: account({ name: `client`, signedIn: false }) }),
    }],
    [`with no group`, {
      overview: overview({
        account: account({
          name: null,
          signedIn: false,
          offered: [],
          group: null,
          problem: `Project shop belongs to no group and has no account`,
          groups: GROUPS,
        }),
      }),
    }],
    [`with a deleted group and no group to move to`, {
      overview: overview({
        account: account({
          name: `old`,
          signedIn: false,
          offered: [],
          group: null,
          deletedGroup: `Old Team`,
          problem: `Group Old Team was deleted`,
        }),
      }),
    }],
    [`with refusals under its controls`, {
      leadLimit: { value: null, message: `Limit too high` },
      account: { value: null, message: `Limit too high` },
      review: { pending: false, message: `Limit too high` },
      onReview: () => {},
    }],
    [`offline, its review switch inert`, { online: false, ...REVIEW }],
    [`offline`, { online: false }],
    [`offline with nothing read`, { overview: null, online: false }],
    [`unreachable`, { overview: null, failure: `unreachable` }],
    [`refused`, { overview: null, failure: `refused` }],
    [`refused over the project shown`, { failure: `refused` }],
    [`unreachable over the project shown`, { failure: `unreachable` }],
    [`not found`, { notFound: true, overview: null, project: `nope` }],
  ]

  for (const [state, props] of STATES) {
    it(`shows no English word outside the catalog ${state}`, async () => {
      await mount(props, PSEUDO)
      expect(englishLeft(document.body, DATA)).toEqual([])
    })
  }

  it(`shows no English word outside the catalog while loading`, async () => {
    using time = new FakeTime()
    await mount({ overview: null }, PSEUDO)
    await act(() => time.tick(SKELETON_DELAY_MS))
    expect(englishLeft(document.body, DATA)).toEqual([])
  })
})
