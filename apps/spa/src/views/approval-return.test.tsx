/**
 * The way back to an app's approval page (`/authorize?…`) through each view that signs a person in,
 * in a browser DOM (happy-dom) over a fake API: the address comes out as it went in, as a page load
 * and never an in-app route, and a person the app already takes for signed in is sent on once.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render, type VNode } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import appEn from "@i18n/app/en.ts"
import { memoryStorage } from "@spy4x/platform/browser/storage"
import { withNext } from "@ui/progressive.tsx"
import { sessionState, type SessionUser } from "../state/session.ts"
import { forgetSentCode } from "../state/sign-in-code.ts"
import { forgetApprovalSignIn } from "../state/approval-return.ts"
import { AuthView } from "./AuthView.tsx"
import { SignInCodeView } from "./SignInCodeView.tsx"

/** An app's request with everything a careless hop would change: `%26`, `%2F`, `+`, a long state. */
const APPROVAL = `/authorize?client_id=https%3A%2F%2Fapp.example%2Fclient.json` +
  `&redirect_uri=https%3A%2F%2Fapp.example%2Fcb%3Fa%3D1%26b%3D2&scope=read+offline_access` +
  `&state=${`aB3-_%2F%2B%3D`.repeat(180)}`

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  getComputedStyle: globalThis.getComputedStyle,
  HTMLElement: globalThis.HTMLElement,
  fetch: globalThis.fetch,
  location: Object.getOwnPropertyDescriptor(globalThis, `location`),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, `sessionStorage`),
}
const signedOut = sessionState.value
let tabKept: ReturnType<typeof memoryStorage> | null = memoryStorage()
/** Every page load the views asked for, in order. */
let loads: string[] = []
const page = {
  hostname: `app.localhost`,
  protocol: `http:`,
  origin: `http://app.localhost`,
  get href() {
    return `http://app.localhost/`
  },
  set href(to: string) {
    loads.push(to)
  },
  replace: (to: string) => void loads.push(to),
}
/** The body of each `POST`, by path. */
let posted: Record<string, unknown> = {}
let root: HTMLElement

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    FormData: window.FormData,
    getComputedStyle: window.getComputedStyle.bind(window),
    HTMLElement: window.HTMLElement,
  })
  Object.defineProperty(globalThis, `location`, { configurable: true, get: () => page })
  Object.defineProperty(globalThis, `sessionStorage`, {
    configurable: true,
    get: () => {
      if (tabKept === null) throw new DOMException(`blocked`, `SecurityError`)
      return tabKept
    },
  })
})

afterAll(async () => {
  const { location, sessionStorage, ...rest } = own
  Object.assign(globalThis, rest)
  for (const [name, descriptor] of Object.entries({ location, sessionStorage })) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as Record<string, unknown>)[name]
  }
  await window.happyDOM.close()
})

beforeEach(() => {
  sessionState.value = { ...signedOut, isReady: true, user: null, isMfaRequired: false }
  tabKept = memoryStorage()
  loads = []
  posted = {}
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  sessionState.value = signedOut
  globalThis.fetch = own.fetch
  forgetApprovalSignIn()
  forgetSentCode()
})

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const ACCOUNT = { id: 1, email: `ada@example.com`, guestSince: null } as unknown as SessionUser

function signedInAs(user: SessionUser): void {
  sessionState.value = { ...sessionState.value, user }
}

/** Opens `view` at `path` over an API that answers `answers` by `<method> <path>`, else `{}`. */
async function open(
  view: VNode,
  path: string,
  answers: Record<string, () => Response> = {},
): Promise<string[]> {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const at = new URL(input, `http://app.localhost`).pathname
    const method = init?.method ?? `GET`
    if (method === `POST`) posted[at] = init?.body ? JSON.parse(String(init.body)) : null
    return Promise.resolve(answers[`${method} ${at}`]?.() ?? Response.json({}))
  }) as typeof fetch
  const { hook, history } = memoryLocation({ path, record: true })
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() => render(<Router hook={hook}>{view}</Router>, root))
  await act(settle)
  return history
}

const find = (selector: string) => {
  const found = root.querySelector<HTMLElement>(selector)
  if (!found) throw new Error(`no ${selector} in ${root.textContent}`)
  return found
}

async function type(selector: string, value: string): Promise<void> {
  const field = find(selector) as HTMLInputElement
  field.value = value
  await act(async () => {
    field.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    await settle()
  })
  await act(settle)
}

async function submit(selector: string): Promise<void> {
  const form = find(selector).closest(`form`)!
  await act(async () => {
    form.dispatchEvent(
      new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
    await settle()
  })
  await act(settle)
}

const links = () =>
  [...root.querySelectorAll<HTMLAnchorElement>(`a[href]`)].map((link) => link.getAttribute(`href`))

describe(`signing in on the way to an app's approval`, () => {
  it(`loads the approval, unchanged, after a password`, async () => {
    const history = await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL), {
      "POST /api/auth/password/check": () => Response.json(ACCOUNT),
    })
    await type(`input[name=login]`, `ada@example.com`)
    await type(`input[name=password]`, `Passw0rd!`)
    await submit(`input[name=login]`)

    expect(loads).toEqual([APPROVAL])
    expect(history).toHaveLength(1)
  })

  it(`carries the approval through a second factor and loads it after the code`, async () => {
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL), {
      "POST /api/auth/password/check": () =>
        Response.json({ secondFactor: `Pending` }, { status: 202 }),
    })
    await type(`input[name=login]`, `ada@example.com`)
    await type(`input[name=password]`, `Passw0rd!`)
    await submit(`input[name=login]`)
    const [codePage] = loads
    expect(new URL(codePage, `http://app.localhost`).pathname).toBe(`/totp`)

    await act(() => render(null, root))
    root.remove()
    loads = []
    sessionState.value = { ...sessionState.value, isMfaRequired: true }
    await open(<AuthView screen="one-time-code" />, codePage, {
      "POST /api/auth/totp/check": () => Response.json(ACCOUNT),
    })
    await type(`input[name=otp]`, `123456`)
    if (loads.length === 0) await submit(`input[name=otp]`)

    expect(loads).toEqual([APPROVAL])
  })

  it(`loads the approval after a passkey, and the code page first when a second factor is owed`, async () => {
    const credentials = Object.getOwnPropertyDescriptor(navigator, `credentials`)
    const picked = { id: `cred-1`, toJSON: () => ({ id: `cred-1` }) }
    Object.assign(globalThis, {
      PublicKeyCredential: Object.assign(() => {}, {
        parseCreationOptionsFromJSON: (options: unknown) => options,
        parseRequestOptionsFromJSON: (options: unknown) => options,
      }),
    })
    Object.defineProperty(navigator, `credentials`, {
      configurable: true,
      value: { get: () => Promise.resolve(picked), create: () => Promise.resolve(picked) },
    })
    try {
      const answers = [
        [() => Response.json(ACCOUNT), APPROVAL],
        [
          () => Response.json({ secondFactor: `Pending` }, { status: 202 }),
          withNext(`/totp`, APPROVAL),
        ],
      ] as const
      for (const [answer, lands] of answers) {
        loads = []
        await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL), {
          "POST /api/auth/passkeys/sign-in/options": () => Response.json({ challenge: `c` }),
          "POST /api/auth/passkeys/sign-in": answer,
        })
        const button = [...root.querySelectorAll(`button`)]
          .find((one) => one.textContent === `Sign in with a passkey`)!
        await act(async () => {
          button.click()
          await settle()
        })
        await act(settle)
        expect(loads).toEqual([lands])
        await act(() => render(null, root))
        root.remove()
        sessionState.value = { ...signedOut, isReady: true, user: null, isMfaRequired: false }
      }
    } finally {
      delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential
      if (credentials) Object.defineProperty(navigator, `credentials`, credentials)
      else delete (navigator as { credentials?: unknown }).credentials
    }
  })

  it(`starts each provider with the approval as the page to return to`, async () => {
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL), {
      "GET /api/auth/providers": () => Response.json({ providers: [`google`, `github`] }),
    })
    for (const provider of [`google`, `github`]) {
      const href = find(`[data-e2e=provider-${provider}]`).getAttribute(`href`)!
      expect(new URL(href, `http://app.localhost`).searchParams.get(`next`)).toBe(APPROVAL)
    }
  })

  it(`loads the page's own approval after a mailed code, and leaves no copy with the code`, async () => {
    let mailed = false
    await open(<SignInCodeView />, withNext(`/sign-in/code`, APPROVAL), {
      "GET /api/auth/code": () => Response.json({ email: mailed ? `ada@example.com` : null }),
      "POST /api/auth/code": () => {
        mailed = true
        return Response.json({ ok: true })
      },
      "POST /api/auth/code/verify": () =>
        Response.json({
          email: `ada@example.com`,
          next: null,
          created: false,
          secondFactorPending: false,
        }),
    })
    await type(`[data-e2e=sign-in-code-email]`, `ada@example.com`)
    await submit(`[data-e2e=sign-in-code-email]`)
    expect(Object.keys(posted[`/api/auth/code`] as object)).not.toContain(`next`)
    await type(`[data-e2e=mailed-code-step-code]`, `Ab3_-x9Z`)

    expect(loads).toEqual([APPROVAL])
  })

  it(`refuses an address on another site and an API path on every page that reads one`, async () => {
    for (const next of [`https://evil.example/authorize`, `//evil.example/authorize`, `/api/x`]) {
      loads = []
      signedInAs(ACCOUNT)
      await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, next))
      expect(loads).toEqual([])
      expect(links()).toEqual([`/profile`])
      await act(() => render(null, root))
      root.remove()
    }
  })
})

describe(`opening a sign-in page for an approval while signed in`, () => {
  const views: [string, () => VNode][] = [
    [`/sign-in`, () => <AuthView screen="sign-in" />],
    [`/sign-up`, () => <AuthView screen="sign-up" />],
    [`/sign-in/code`, () => <SignInCodeView />],
  ]
  for (const [path, view] of views) {
    it(`goes on to the approval from ${path}, with a link should the load be slow`, async () => {
      signedInAs(ACCOUNT)
      const history = await open(view(), withNext(path, APPROVAL), {})
      expect(loads).toEqual([APPROVAL])
      expect(history).toHaveLength(1)
      expect(links()).toEqual([APPROVAL])
      // A click the page takes over would go to the app's router, which has no such page.
      const click = new window.MouseEvent(`click`, { bubbles: true, cancelable: true })
      find(`a[href]`).dispatchEvent(click as unknown as Event)
      expect(click.defaultPrevented).toBe(false)
      expect(history).toHaveLength(1)
    })
  }

  it(`shows the form, once, when the approval sent the person back, instead of going round`, async () => {
    signedInAs(ACCOUNT)
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    expect(loads).toEqual([APPROVAL])
    await act(() => render(null, root))
    root.remove()

    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL), {
      "POST /api/auth/password/check": () => Response.json(ACCOUNT),
    })
    expect(loads).toEqual([APPROVAL])
    expect(root.textContent).toContain(appEn["AuthScreen.connectAgain"])
    await type(`input[name=login]`, `ada@example.com`)
    await type(`input[name=password]`, `Passw0rd!`)
    await submit(`input[name=login]`)
    expect(loads).toEqual([APPROVAL, APPROVAL])
  })

  it(`leaves the way on to the form when the app mounts the page again after signing in`, async () => {
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    await act(() => render(null, root))
    root.remove()
    signedInAs(ACCOUNT)
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    expect(loads).toEqual([])
    expect(links()).toEqual([APPROVAL])
  })

  it(`goes on to another app's approval in the same tab`, async () => {
    signedInAs(ACCOUNT)
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    await act(() => render(null, root))
    root.remove()
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, `/authorize?state=2`))
    expect(loads).toEqual([APPROVAL, `/authorize?state=2`])
  })

  it(`shows the form when the tab's storage is blocked, since a loop could not be noticed`, async () => {
    tabKept = null
    signedInAs(ACCOUNT)
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    expect(loads).toEqual([])
    find(`input[name=password]`)
  })

  it(`still says "You're signed in" for any other page, and never goes on by itself`, async () => {
    signedInAs(ACCOUNT)
    for (const next of [null, `/notes/abc`, `/invite/abc`, `/authorizeX?a=1`, `/authorize/x`]) {
      await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, next))
      expect(links()).toEqual([`/profile`])
      await act(() => render(null, root))
      root.remove()
    }
    expect(loads).toEqual([])
  })

  it(`never takes a later sign-in without the address to the approval`, async () => {
    signedInAs(ACCOUNT)
    await open(<AuthView screen="sign-in" />, withNext(`/sign-in`, APPROVAL))
    await act(() => render(null, root))
    root.remove()
    loads = []
    sessionState.value = { ...sessionState.value, user: null }
    await open(<AuthView screen="sign-in" />, `/sign-in`, {
      "POST /api/auth/password/check": () => Response.json(ACCOUNT),
    })
    await type(`input[name=login]`, `ada@example.com`)
    await type(`input[name=password]`, `Passw0rd!`)
    await submit(`input[name=login]`)
    expect(loads).toEqual([`/`])
  })
})
