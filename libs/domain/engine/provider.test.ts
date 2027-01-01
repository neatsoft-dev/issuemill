import { expect } from "@std/expect"
import { placeRun, Provider, type ProviderPool, runPlacement } from "./provider.ts"
import { RunMode } from "./run-mode.ts"

Deno.test(`without a pool a read run starts on a Claude account only`, () => {
  expect(runPlacement(RunMode.Read, `work`, Provider.Claude))
    .toEqual({ account: `work`, provider: Provider.Claude })
  expect(runPlacement(RunMode.Read, `work`, Provider.Antigravity)).toBeNull()
  expect(runPlacement(RunMode.Read, `work`, Provider.Codex)).toBeNull()
})

Deno.test(`without a pool a planning run starts on a Claude or Antigravity account, never on Codex`, () => {
  for (const provider of [Provider.Claude, Provider.Antigravity]) {
    expect(runPlacement(RunMode.Plan, `work`, provider)).toEqual({ account: `work`, provider })
  }
  expect(runPlacement(RunMode.Plan, `work`, Provider.Codex)).toBeNull()
})

Deno.test(`a write or lead run runs on its project's account, whatever its agent`, () => {
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    expect(runPlacement(mode, `work`, Provider.Codex))
      .toEqual({ account: `work`, provider: Provider.Codex })
    expect(runPlacement(mode, `work`, Provider.Claude))
      .toEqual({ account: `work`, provider: Provider.Claude })
  }
})

const primary = { account: `primary`, provider: Provider.Claude }
const other = { account: `other`, provider: Provider.Claude }
const codex = { account: `codex`, provider: Provider.Codex }
const agy = { account: `agy`, provider: Provider.Antigravity }

Deno.test(`empty weighted groups never fall back to the primary`, () => {
  for (const mode of [RunMode.Read, RunMode.Plan, RunMode.Write, RunMode.Lead]) {
    expect(runPlacement(mode, primary.account, primary.provider, { available: [] })).toBeNull()
  }
})

Deno.test(`Read ranks only Claude accounts by starts per weight`, () => {
  const available = [
    { ...codex, weight: 1, starts: 0 },
    { ...agy, weight: 1, starts: 0 },
  ]
  const placed = (pool: ProviderPool) =>
    runPlacement(RunMode.Read, primary.account, primary.provider, pool)
  expect(placed({ available })).toBeNull()
  expect(placed({
    available: [
      ...available,
      { ...primary, weight: 1, starts: 2 },
      { ...other, weight: 2, starts: 3 },
    ],
  })).toEqual(other)
})

Deno.test(`Plan ranks Claude and Antigravity accounts by starts per weight and skips Codex`, () => {
  const placed = (agyStarts: number) =>
    runPlacement(RunMode.Plan, primary.account, primary.provider, {
      available: [
        { ...codex, weight: 1, starts: 0 },
        { ...primary, weight: 1, starts: 2 },
        { ...agy, weight: 2, starts: agyStarts },
      ],
    })
  expect(placed(3)).toEqual(agy)
  expect(placed(5)).toEqual(primary)
  const available = [{ ...codex, weight: 1, starts: 0 }]
  expect(runPlacement(RunMode.Plan, primary.account, primary.provider, { available })).toBeNull()
})

Deno.test(`Write and Lead break equal ratios by higher weight then pool order`, () => {
  const pool = {
    available: [
      { ...primary, weight: 1, starts: 1 },
      { ...agy, weight: 2, starts: 2 },
      { ...codex, weight: 2, starts: 2 },
    ],
  }
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    expect(runPlacement(mode, primary.account, primary.provider, pool)).toEqual(agy)
  }
})

Deno.test(`zero weights wait for all positives then rotate by starts in pool order`, () => {
  const available = [
    { ...primary, weight: 0, starts: 1 },
    { ...other, weight: 0, starts: 0 },
    { ...agy, weight: 0, starts: 0 },
  ]
  const pool = { available: [...available, { ...codex, weight: 1, starts: 99 }] }
  expect(runPlacement(RunMode.Write, primary.account, primary.provider, pool)).toEqual(codex)
  expect(runPlacement(RunMode.Write, primary.account, primary.provider, { available }))
    .toEqual(other)
})

for (
  const [weights, expected, total] of [
    [[1, 1, 1], [20, 20, 20], 60],
    [[3, 2, 1], [30, 20, 10], 60],
    [[3, 1], [6, 2], 8],
  ] as const
) {
  Deno.test(`weights ${weights.join(`:`)} split ${total} starts into ${expected.join(`, `)}`, () => {
    const accounts = [primary, codex, agy]
    const available = weights.map((weight, i) => ({ ...accounts[i], weight, starts: 0 }))
    for (let i = 0; i < total; i++) {
      const pick = runPlacement(RunMode.Lead, primary.account, primary.provider, { available })
      const chosen = available.find((entry) => entry.account === pick?.account)
      if (!chosen) throw new Error(`Expected a group account`)
      chosen.starts++
    }
    expect(available.map((entry) => entry.starts)).toEqual(expected)
  })
}

Deno.test(`equal weights prefer higher remaining pace per hour`, () => {
  const pool: ProviderPool = {
    available: [
      { ...primary, weight: 1, starts: 0, pace: 98 / 134 },
      { ...codex, weight: 1, starts: 0, pace: 62 / 6 },
      { ...agy, weight: 1, starts: 0, pace: 30 / 154 },
    ],
  }
  const placed = placeRun(RunMode.Write, primary.account, primary.provider, pool)
  expect(placed).toEqual({
    ...codex,
    reason: `behind weekly pace (10.33%/h, weight 1)`,
  })
})

Deno.test(`session-limited accounts yield to eligible non-limited accounts and stay eligible if all are full`, () => {
  const limited = { ...primary, weight: 1, starts: 0, pace: 10, sessionLimited: true }
  const open = { ...codex, weight: 1, starts: 5, pace: 0, sessionLimited: false }
  expect(placeRun(RunMode.Write, primary.account, primary.provider, { available: [limited, open] }))
    .toEqual({
      ...codex,
      reason: `weighted rotation (5 starts, weight 1)`,
    })
  expect(placeRun(RunMode.Write, primary.account, primary.provider, { available: [limited] }))
    .toEqual({
      ...primary,
      reason: `weighted rotation (0 starts, weight 1, session full)`,
    })
})

Deno.test(`assigned runs divide urgency score so simultaneous starts spread out`, () => {
  const first = { ...primary, weight: 1, starts: 0, pace: 6, assigned: 1 }
  const second = { ...codex, weight: 1, starts: 0, pace: 4, assigned: 0 }
  expect(placeRun(RunMode.Write, primary.account, primary.provider, { available: [first, second] }))
    .toEqual({
      ...codex,
      reason: `behind weekly pace (4.00%/h, weight 1)`,
    })
  const busy = { ...second, assigned: 1 }
  expect(placeRun(RunMode.Write, primary.account, primary.provider, { available: [first, busy] }))
    .toEqual({
      ...primary,
      reason: `behind weekly pace (6.00%/h, weight 1, 1 active)`,
    })
})

Deno.test(`weighted urgency ties fall back to starts per weight then higher weight then pool order`, () => {
  const pool: ProviderPool = {
    available: [
      { ...primary, weight: 1, starts: 1, pace: 6 },
      { ...agy, weight: 2, starts: 2, pace: 3 },
      { ...codex, weight: 2, starts: 2, pace: 3 },
    ],
  }
  expect(runPlacement(RunMode.Write, primary.account, primary.provider, pool)).toEqual(agy)
  const startsTie: ProviderPool = {
    available: [
      { ...primary, weight: 1, starts: 2, pace: 6 },
      { ...codex, weight: 2, starts: 2, pace: 3 },
    ],
  }
  expect(runPlacement(RunMode.Write, primary.account, primary.provider, startsTie)).toEqual(codex)
})

Deno.test(`zero-weight accounts stay reserves even with high pace and all-zero prefers non-session-limited`, () => {
  const reserve = { ...primary, weight: 0, starts: 0, pace: 100 }
  const active = { ...codex, weight: 1, starts: 50, sessionLimited: true }
  expect(
    placeRun(RunMode.Write, primary.account, primary.provider, { available: [reserve, active] }),
  )
    .toEqual({
      ...codex,
      reason: `weighted rotation (50 starts, weight 1, session full)`,
    })
  const reserveFull = { ...primary, weight: 0, starts: 0, sessionLimited: true }
  const reserveOpen = { ...other, weight: 0, starts: 3 }
  expect(
    placeRun(RunMode.Write, primary.account, primary.provider, {
      available: [reserveFull, reserveOpen],
    }),
  ).toEqual({
    ...other,
    reason: `zero-weight reserve (3 starts)`,
  })
})

Deno.test(`placeRun gives a reason without a pool`, () => {
  expect(placeRun(RunMode.Write, primary.account, primary.provider)).toEqual({
    ...primary,
    reason: `project account`,
  })
})
