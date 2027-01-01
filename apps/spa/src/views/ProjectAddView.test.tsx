/**
 * What "Add project" does with the add's answer (spy4x/issuemill#2301): a lost answer, and one that
 * arrives after the person left, on the page in a happy-dom page. Reads come from a stubbed `fetch`.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { RealtimeRequestError } from "@spy4x/realtime"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { engineProjectsStore } from "../state/engine-projects.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { addProjectCalls, ProjectAddView } from "./ProjectAddView.tsx"

const window = new Window({ url: `http://app.localhost/projects/new` })
const NAMES = [
  `document`,
  `location`,
  `history`,
  `getComputedStyle`,
  `requestAnimationFrame`,
  `cancelAnimationFrame`,
  `HTMLElement`,
  `Element`,
  `fetch`,
  `CSS`,
  `FormData`,
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const signedOut = sessionState.value
const realAdd = addProjectCalls.request

/** The names whose check was asked, and what the check answers. */
let checks: string[] = []
let checkAnswer: () => Promise<Response>

const checkSays = (state: string) => () => Promise.resolve(Response.json({ name: `shop`, state }))

beforeAll(() => {
  const answer = (input: unknown) => {
    const path = new URL(String(input), `http://app.localhost`).pathname
    const check = path.match(/\/projects\/([^/]+)\/check$/)
    if (check) {
      checks.push(check[1])
      return checkAnswer()
    }
    return Promise.resolve(Response.json({
      projects: [],
      groups: [{ id: `01a1cd00-0000-7000-8000-000000000001`, name: `g`, accounts: [`neat`] }],
    }))
  }
  Object.assign(
    globalThis,
    Object.fromEntries(NAMES.map((name) => {
      if (name === `fetch`) return [name, answer]
      const value = (window as unknown as Record<string, unknown>)[name]
      return [
        name,
        typeof value === `function` && !/^[A-Z]/.test(name) ? value.bind(window) : value,
      ]
    })),
  )
  sessionState.value = {
    ...signedOut,
    isReady: true,
    user: {
      id: 1,
      firstName: `Ada`,
      lastName: `Lovelace`,
      mfa: UserMFAStatus.NOT_CONFIGURED,
      role: UserRole.ADMIN,
      createdAt: new Date(`2026-10-01T00:00:00Z`),
      updatedAt: new Date(`2026-10-01T00:00:00Z`),
      deletedAt: null,
      lastLoginAt: new Date(`2026-10-01T00:00:00Z`),
    },
  }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  addProjectCalls.request = realAdd
  sessionState.value = signedOut
  await window.happyDOM.close()
})

let root: HTMLElement
let visited: string[]

beforeEach(() => {
  selectionStore.known.value = true
  checks = []
  checkAnswer = checkSays(`free`)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  engineProjectsStore.reset()
  selectionStore.reset()
  for (const toast of [...toasts.list.value]) toasts.remove(toast.id)
})

const settle = () => act(() => new Promise((done) => setTimeout(done, 0)))

const find = <T extends Element = HTMLElement>(selector: string): T | null =>
  root.querySelector(selector) as T | null

/** Opens the page and types `shop`; the add it sends later waits for the test's answer. */
async function typeShop() {
  const held = {} as { succeed: () => void; fail: (cause: unknown) => void }
  addProjectCalls.request = () =>
    new Promise((resolve, reject) => {
      held.succeed = () => resolve(undefined)
      held.fail = reject
    })
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook, history } = memoryLocation({ path: `/projects/new`, record: true })
  visited = history
  await act(() =>
    render(
      <Router hook={hook}>
        <ProjectAddView />
      </Router>,
      root,
    )
  )
  await settle()
  const input = find<HTMLInputElement>(`[data-e2e=project-add-name]`)!
  await act(() => {
    input.value = `shop`
    input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
  return held
}

/** {@link typeShop}, then "Add project" pressed. */
async function add() {
  const held = await typeShop()
  await submit()
  return held
}

const submit = () =>
  act(() => {
    find(`form`)!.dispatchEvent(
      new window.Event(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  })

const leave = () => act(() => render(null, root))

const lost = () => new TypeError(`Failed to fetch`)
const refused = () =>
  new RealtimeRequestError(`conflict`, `Exists`, undefined, { reason: `PROJECT_EXISTS` })

const toastsShown = () => toasts.list.value.map((toast) => [toast.type, toast.body, toast.dataE2E])

const ADDED = `The server's answer didn't arrive, but shop is a project now.`
const UNKNOWN =
  `The server's answer didn't arrive, so shop may have been added. Check Projects before you try again.`
const SUCCESS = `Added shop. Turn on Automation to allow new runs and automatic merges.`

describe(`"Add project" and the add's answer`, () => {
  // spy4x/issuemill#3000
  it(`waits for the selected group before offering accounts that could lose focus`, async () => {
    selectionStore.known.value = false
    await typeShop()
    const choice = `[data-e2e=project-add-account-neat]`
    expect(find(choice) !== null).toBe(false)
    await act(() => {
      selectionStore.groupId.value = `01a1cd00-0000-7000-8000-000000000001`
      selectionStore.known.value = true
    })
    await settle()
    expect(find(choice) !== null).toBe(true)
  })

  it(`says it added the project and lands on its page`, async () => {
    const held = await add()
    await act(() => held.succeed())
    await settle()
    expect(toastsShown()).toEqual([[`success`, SUCCESS, `project-added`]])
    expect(visited.at(-1)).toBe(`/projects/shop`)
  })

  it(`says it added the project but moves nobody who left the page`, async () => {
    const held = await add()
    await leave()
    await act(() => held.succeed())
    await settle()
    expect(toastsShown()).toEqual([[`success`, SUCCESS, `project-added`]])
    expect(visited).toEqual([`/projects/new`])
  })

  it(`says the project is there, with a link, when the answer was lost and the check finds it`, async () => {
    let answerCheck!: (response: Response) => void
    checkAnswer = () => new Promise((resolve) => answerCheck = resolve)
    const held = await add()
    await act(() => held.fail(lost()))
    await settle()
    const submitButton = find(`[data-e2e=project-add-submit]`)!
    expect(submitButton.textContent).toContain(`Adding…`)
    expect(find<HTMLFieldSetElement>(`fieldset`)!.disabled).toBe(true)
    await act(() => answerCheck(Response.json({ name: `shop`, state: `exists` })))
    await settle()
    expect(checks).toEqual([`shop`])
    expect(find(`[data-e2e=project-add-error]`)?.textContent).toBe(ADDED)
    const link = find(`[data-e2e=project-add-error-link]`)!
    expect([link.textContent, link.getAttribute(`href`)]).toEqual([`Open shop`, `/projects/shop`])
    expect(window.document.activeElement as unknown).toBe(find(`[data-e2e=project-add-error]`))
    expect(find<HTMLFieldSetElement>(`fieldset`)!.disabled).toBe(false)
    expect(toastsShown()).toEqual([])
    expect(visited).toEqual([`/projects/new`])
  })

  const UNPROVEN: { name: string; answer: () => Promise<Response> }[] = [
    { name: `finds the name free`, answer: checkSays(`free`) },
    {
      name: `is refused`,
      answer: () =>
        Promise.resolve(Response.json({ error: { code: `NO`, message: `No` } }, { status: 503 })),
    },
    { name: `gets no answer`, answer: () => Promise.reject(lost()) },
  ]
  for (const { name, answer } of UNPROVEN) {
    it(`says the project may have been added when the answer was lost and the check ${name}`, async () => {
      checkAnswer = answer
      const held = await add()
      await act(() => held.fail(lost()))
      await settle()
      expect(find(`[data-e2e=project-add-error]`)?.textContent).toBe(UNKNOWN)
      const link = find(`[data-e2e=project-add-error-link]`)!
      expect([link.textContent, link.getAttribute(`href`)]).toEqual([`Open Projects`, `/projects`])
      expect(find(`[data-e2e=project-add-name]`)!.getAttribute(`aria-invalid`)).toBeNull()
      expect(find<HTMLFieldSetElement>(`fieldset`)!.disabled).toBe(false)
    })
  }

  const LEFT: { name: string; cause: () => Error; state: string; toast: unknown[] }[] = [
    {
      name: `lost and the project is there`,
      cause: lost,
      state: `exists`,
      toast: [`success`, ADDED, `project-add-toast`],
    },
    {
      name: `lost and unproven`,
      cause: lost,
      state: `free`,
      toast: [`error`, UNKNOWN, `project-add-toast`],
    },
    {
      name: `a refusal`,
      cause: refused,
      state: `free`,
      toast: [`error`, `shop is already a project. Nothing changed.`, `project-add-toast`],
    },
  ]
  for (const { name, cause, state, toast } of LEFT) {
    it(`says it in a toast when the person left and the answer is ${name}`, async () => {
      checkAnswer = checkSays(state)
      const held = await add()
      await leave()
      await act(() => held.fail(cause()))
      await settle()
      expect(toastsShown()).toEqual([toast])
      expect(visited).toEqual([`/projects/new`])
    })
  }

  it(`puts a refusal on the field without asking the check`, async () => {
    const held = await add()
    await act(() => held.fail(refused()))
    await settle()
    expect(find(`[data-e2e=project-add-name]`)!.getAttribute(`aria-invalid`)).toBe(`true`)
    expect(root.textContent).toContain(`shop is already a project. Nothing changed.`)
    expect(checks).toEqual([])
    expect(toastsShown()).toEqual([])
  })

  it(`drops a check of the typed name that answers after the add was sent`, async () => {
    let answerTyped: ((response: Response) => void) | undefined
    checkAnswer = () => new Promise((resolve) => answerTyped = resolve)
    const held = await typeShop()
    // The typing pause passes, so the check of the name is on its way when the add is sent.
    for (let tries = 0; !answerTyped && tries < 100; tries++) {
      await act(() => new Promise((done) => setTimeout(done, 20)))
    }
    await submit()
    checkAnswer = checkSays(`free`)
    await act(() => held.fail(lost()))
    await settle()
    await act(() => answerTyped!(Response.json({ name: `shop`, state: `exists` })))
    await settle()
    expect(find(`[data-e2e=project-add-error]`)?.textContent).toBe(UNKNOWN)
    expect(root.textContent).not.toContain(`Nothing changed.`)
  })
})
