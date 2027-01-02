import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { Push, PushOutcome } from "@server/engine-pushes/+lib.ts"
import { weeklyCli, type WeeklyCliDeps } from "./cli.ts"

const NOW = new Date(`2027-01-04T09:00:00Z`)

function makeDeps(overrides: Partial<WeeklyCliDeps> = {}) {
  const storedCalls: number[] = []
  const pushed: Push[] = []
  const marked: { id: string; at: Date }[] = []
  let pushOutcome: PushOutcome = { sent: true, detail: `sent to ENGINE_NTFY_TOPIC` }
  let existingPushedAt: Date | null = null

  const deps: WeeklyCliDeps = {
    now: () => NOW,
    ownerLogin: () => `acme`,
    env: { get: (name) => name === `DOMAIN` ? `app.example.com` : undefined },
    timeZone: `UTC`,
    readShipped: () =>
      Promise.resolve([
        {
          project: `alpha`,
          features: [
            {
              issue: `acme/alpha#1`,
              title: `Add weekly view`,
              url: `https://github.com/acme/alpha/issues/1`,
            },
          ],
          otherCount: 1,
        },
      ]),
    readCandidates: () =>
      Promise.resolve([
        {
          issue: `acme/alpha#10`,
          project: `alpha`,
          number: 10,
          title: `Idea ten`,
          body: `Helpful improvement.`,
          author: `acme`,
          labels: [`enhancement`, `p4-low`],
          milestone: null,
          createdAt: `2026-12-20T00:00:00Z`,
          url: `https://github.com/acme/alpha/issues/10`,
        },
      ]),
    readHistory: () => Promise.resolve(new Map()),
    readCheckTimes: () => Promise.resolve([]),
    store: (input) => {
      storedCalls.push(1)
      return Promise.resolve({
        id: `01950000-0000-7000-8000-000000000001`,
        created: storedCalls.length === 1,
        pushedAt: existingPushedAt,
        shipped: input.shipped,
        checkTimes: input.checkTimes ?? [],
        ideaCount: input.ideas.length,
      })
    },
    markPushed: (id, at) => {
      marked.push({ id, at })
      existingPushedAt = at
      return Promise.resolve()
    },
    push: (push) => {
      pushed.push(push)
      return Promise.resolve(pushOutcome)
    },
    ...overrides,
  }

  return {
    deps,
    storedCalls,
    pushed,
    marked,
    setPushOutcome: (next: PushOutcome) => {
      pushOutcome = next
    },
  }
}

describe(`weeklyCli`, () => {
  it(`stores, pushes, and marks pushed on a normal run, and skips push on a second run`, async () => {
    const { deps, storedCalls, pushed, marked } = makeDeps()

    const first = await weeklyCli([], deps)
    expect(first.code).toBe(0)
    expect(storedCalls).toHaveLength(1)
    expect(pushed).toHaveLength(1)
    expect(pushed[0].title).toBe(`This week: 2 shipped, 1 idea to approve`)
    expect(marked).toHaveLength(1)
    expect(first.text).toContain(`Push sent:`)

    const second = await weeklyCli([], deps)
    expect(second.code).toBe(0)
    expect(storedCalls).toHaveLength(2)
    expect(pushed).toHaveLength(1)
    expect(marked).toHaveLength(1)
    expect(second.text).toContain(`Push already sent`)
  })

  it(`does not store or push with --dry-run`, async () => {
    const { deps, storedCalls, pushed, marked } = makeDeps()
    const outcome = await weeklyCli([`--dry-run`], deps)
    expect(outcome.code).toBe(0)
    expect(storedCalls).toHaveLength(0)
    expect(pushed).toHaveLength(0)
    expect(marked).toHaveLength(0)
    expect(outcome.text).toContain(`Dry run: nothing stored or pushed.`)
  })

  it(`stores without pushing with --no-push`, async () => {
    const { deps, storedCalls, pushed, marked } = makeDeps()
    const outcome = await weeklyCli([`--no-push`], deps)
    expect(outcome.code).toBe(0)
    expect(storedCalls).toHaveLength(1)
    expect(pushed).toHaveLength(0)
    expect(marked).toHaveLength(0)
    expect(outcome.text).toContain(`Push skipped (--no-push).`)
  })

  it(`does not mark pushed_at when the push fails`, async () => {
    const { deps, pushed, marked, setPushOutcome } = makeDeps()
    setPushOutcome({ sent: false, detail: `ntfy unreachable` })
    const outcome = await weeklyCli([], deps)
    expect(outcome.code).toBe(0)
    expect(pushed).toHaveLength(1)
    expect(marked).toHaveLength(0)
    expect(outcome.text).toContain(`Push not sent: ntfy unreachable`)
  })

  it(`uses stored shipped and ideaCount when retrying an existing unpushed message`, async () => {
    const storedShipped = [
      {
        project: `beta`,
        features: [
          {
            issue: `acme/beta#2`,
            title: `Shipped earlier`,
            url: `https://github.com/acme/beta/issues/2`,
          },
          {
            issue: `acme/beta#3`,
            title: `Another earlier feature`,
            url: `https://github.com/acme/beta/issues/3`,
          },
        ],
        otherCount: 3,
      },
    ]
    const { deps, pushed, marked } = makeDeps({
      store: () =>
        Promise.resolve({
          id: `01950000-0000-7000-8000-000000000009`,
          created: false,
          pushedAt: null,
          shipped: storedShipped,
          checkTimes: [],
          ideaCount: 4,
        }),
    })

    const outcome = await weeklyCli([], deps)
    expect(outcome.code).toBe(0)
    expect(outcome.text).toContain(`5 shipped across 1 projects, 4 ideas selected.`)
    expect(outcome.text).toContain(`shipped beta: 2 features, 3 other`)
    expect(outcome.text).not.toContain(`shipped alpha:`)
    expect(pushed).toHaveLength(1)
    expect(pushed[0].title).toBe(`This week: 5 shipped, 4 ideas to approve`)
    expect(marked).toHaveLength(1)
  })

  it(`summarizes check times on dry run and includes slower projects in the push`, async () => {
    const { deps, pushed } = makeDeps({
      readCheckTimes: () =>
        Promise.resolve([
          {
            project: `alpha`,
            status: `ok`,
            runCount: 5,
            medianMs: 600_000,
            p90Ms: 720_000,
            waitMs: 18_000,
            baselineMedianMs: 420_000,
            deltaMs: 180_000,
            deltaPct: 43,
            slower: true,
            grewMost: { job: `test`, deltaMs: 90_000 },
          },
          {
            project: `beta`,
            status: `not_measured`,
            runCount: 0,
            medianMs: null,
            p90Ms: null,
            waitMs: null,
            baselineMedianMs: null,
            deltaMs: null,
            deltaPct: null,
            slower: false,
            grewMost: null,
            error: `HTTP 502`,
          },
        ]),
    })
    const dry = await weeklyCli([`--dry-run`], deps)
    expect(dry.text).toContain(`Check times:`)
    expect(dry.text).toContain(
      `check alpha: median 10.0 min, p90 12.0 min, wait 0.3 min, vs 4-wk low +3.0 min (+43%) [slower], grew most: test +1.5 min`,
    )
    expect(dry.text).toContain(`check beta: not measured (HTTP 502)`)

    const live = await weeklyCli([], deps)
    expect(live.code).toBe(0)
    expect(pushed[0].body).toContain(`Slower checks: alpha +3.0 min (+43%).`)
  })

  it(`exits with code 2 on an unknown flag`, async () => {
    const { deps } = makeDeps()
    const outcome = await weeklyCli([`--bogus`], deps)
    expect(outcome.code).toBe(2)
    expect(outcome.text).toContain(`Unknown flag: --bogus`)
  })
})
