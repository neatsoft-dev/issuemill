import { expect } from "@std/expect"
import { Provider, runPlacement } from "./provider.ts"
import { RunMode } from "./run-mode.ts"

Deno.test(`a read or planning run on a Codex account needs a group Claude account`, () => {
  for (const mode of [RunMode.Read, RunMode.Plan]) {
    expect(runPlacement(mode, `work`, Provider.Codex))
      .toBeNull()
    expect(runPlacement(mode, `work`, Provider.Claude))
      .toEqual({ account: `work`, provider: Provider.Claude })
  }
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

Deno.test(`Read and Plan rank only Claude accounts by starts per weight`, () => {
  const available = [
    { ...codex, weight: 1, starts: 0 },
    { ...agy, weight: 1, starts: 0 },
  ]
  for (const mode of [RunMode.Read, RunMode.Plan]) {
    expect(runPlacement(mode, primary.account, primary.provider, { available })).toBeNull()
    const pool = {
      available: [
        ...available,
        { ...primary, weight: 1, starts: 2 },
        { ...other, weight: 2, starts: 3 },
      ],
    }
    expect(runPlacement(mode, primary.account, primary.provider, pool)).toEqual(other)
  }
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
