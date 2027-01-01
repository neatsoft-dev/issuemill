import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { BillingStatus, type Plan, PRO_PLAN_ID, toGroupBilling } from "@domain/billing"
import { GroupRole } from "@domain/groups"
import { type User, UserRole } from "@domain/identity"
import { GROUP_PATHS, NOTE_PATHS, OVERVIEW_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { HomeView, type Landing, landingPath } from "./HomeView.tsx"
import { sessionState } from "../state/session.ts"
import { TEST_PLANS, testLimits } from "../../../../libs/domain/billing/test-plans.ts"

const NOW = new Date("2026-11-04T10:00:00Z")
const [FREE, PRO] = TEST_PLANS

/** A catalog whose free plan allows nothing, as a product paid from sign-up sets it. */
const PAID_FROM_SIGN_UP: Plan[] = [
  {
    ...FREE,
    entitlements: {
      ...FREE.entitlements,
      limits: testLimits(0, { maxMembers: 1 }),
    },
  },
  PRO,
]

const never = toGroupBilling(null, GroupRole.OWNER, true, false, NOW, 7, 1, false, TEST_PLANS)
const paying = toGroupBilling(
  {
    groupId: "g",
    providerSubscriptionId: "sub_1",
    planId: PRO_PLAN_ID,
    status: BillingStatus.Active,
    currentPeriodEnd: new Date("2026-12-04T10:00:00Z"),
    cancelAtPeriodEnd: false,
    pastDueSince: null,
    trialEnd: null,
    quantity: 1,
    period: null,
    everActive: true,
  },
  GroupRole.OWNER,
  true,
  true,
  NOW,
  7,
  1,
  false,
  TEST_PLANS,
)

/** A new owner, signed in, alone in the first group sign-up gave them. */
const owner = (changes: Partial<Landing> = {}): Landing => ({
  signedIn: true,
  role: UserRole.VIEWER,
  guest: false,
  groups: [{ id: "g", role: GroupRole.OWNER }],
  selectedGroupId: "g",
  billing: never,
  plans: PAID_FROM_SIGN_UP,
  ...changes,
})

describe("landingPath", () => {
  it("sends a new owner to the plan when the free plan allows nothing", () => {
    expect(landingPath(owner())).toBe(GROUP_PATHS.billing("g"))
  })

  it("opens the notes at once when the free plan allows something", () => {
    expect(landingPath(owner({ plans: TEST_PLANS, groups: null, billing: undefined })))
      .toBe(NOTE_PATHS.list)
  })

  it("opens the overview instead of the notes with the notes off, the plan still first", () => {
    const off = { notes: false }
    expect(landingPath(owner({ ...off, plans: TEST_PLANS }))).toBe(OVERVIEW_PATHS.root)
    expect(landingPath(owner({ ...off, billing: paying }))).toBe(OVERVIEW_PATHS.root)
    expect(landingPath(owner(off))).toBe(GROUP_PATHS.billing("g"))
  })

  it("never sends a member who joined someone else's group to the plan", () => {
    // Sign-up through an invitation still gives the person an empty first group of their own.
    const invited = owner({
      groups: [{ id: "g", role: GroupRole.OWNER }, { id: "family", role: GroupRole.VIEWER }],
    })
    expect(landingPath(invited)).toBe(NOTE_PATHS.list)
    expect(landingPath({ ...invited, selectedGroupId: "family" })).toBe(NOTE_PATHS.list)
  })

  it("never sends a guest to the plan", () => {
    expect(landingPath(owner({ guest: true }))).toBe(NOTE_PATHS.list)
  })

  it("opens the notes once the group pays, or when its billing cannot be read", () => {
    expect(landingPath(owner({ billing: paying }))).toBe(NOTE_PATHS.list)
    expect(landingPath(owner({ billing: null }))).toBe(NOTE_PATHS.list)
  })

  it("waits for the groups, the selection and the billing", () => {
    expect(landingPath(owner({ groups: null }))).toBeNull()
    expect(landingPath(owner({ selectedGroupId: null }))).toBeNull()
    expect(landingPath(owner({ billing: undefined }))).toBeNull()
  })

  it("sends a signed-out visitor to sign-in, and a person with no group to the notes", () => {
    expect(landingPath(owner({ signedIn: false }))).toBe(SCREEN_PATHS.signIn)
    expect(landingPath(owner({ groups: [], selectedGroupId: null }))).toBe(NOTE_PATHS.list)
  })

  it("sends nobody on while the role is not known, nor an operator, whose home is Now", () => {
    const anyPlan = { plans: TEST_PLANS }
    expect(landingPath(owner({ ...anyPlan, role: undefined }))).toBeNull()
    expect(landingPath(owner({ ...anyPlan, role: UserRole.OPERATOR }))).toBeNull()
    expect(landingPath(owner({ ...anyPlan, role: UserRole.ADMIN }))).toBeNull()
  })
})

describe("HomeView", () => {
  const window = new Window({ url: "http://app.localhost/" })
  const own = { document: globalThis.document, window: globalThis.window }
  let root: HTMLElement | null = null

  beforeAll(() => {
    Object.assign(globalThis, { document: window.document, window })
  })

  afterEach(async () => {
    if (root) await act(() => render(null, root!))
    document.body.innerHTML = ""
    root = null
    sessionState.value = { ...sessionState.value, user: null }
  })

  afterAll(async () => {
    Object.assign(globalThis, own)
    await window.happyDOM.close()
  })

  /** Draws the home at `/` for a person with `role`; answers the addresses it went to. */
  async function open(role: UserRole | undefined): Promise<string[]> {
    sessionState.value = { ...sessionState.value, user: { id: 7, role } as User }
    const location = memoryLocation({ path: SCREEN_PATHS.home, record: true })
    root = document.createElement("div")
    document.body.append(root)
    await act(() =>
      render(
        <Router hook={location.hook}>
          <HomeView />
        </Router>,
        root!,
      )
    )
    return location.history!
  }

  it("stays on / while the session has no role, and when it turns out an operator", async () => {
    const history = await open(undefined)
    expect(history).toEqual([SCREEN_PATHS.home])
    const user = sessionState.value.user!
    await act(() => {
      sessionState.value = { ...sessionState.value, user: { ...user, role: UserRole.OPERATOR } }
    })
    expect(history).toEqual([SCREEN_PATHS.home])
  })

  it("sends a person below operator on to the notes once the role is known", async () => {
    const history = await open(undefined)
    const user = sessionState.value.user!
    await act(() => {
      sessionState.value = { ...sessionState.value, user: { ...user, role: UserRole.VIEWER } }
    })
    expect(history).toEqual([NOTE_PATHS.list])
  })
})
