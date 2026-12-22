import { expect } from "@std/expect"
import { Provider, runPlacement } from "./provider.ts"
import { RunMode } from "./run-mode.ts"

Deno.test(`only a batch read can use Codex after a Claude quota hold`, () => {
  const codex = { account: `work`, provider: Provider.Codex }
  const claude = { account: `reviewer`, provider: Provider.Claude }
  const agy = { account: `other`, provider: Provider.Antigravity }
  const pool = { claude: claude.account, available: [agy, codex], claudeQuota: true }
  const place = (mode: RunMode, options = pool, batch = true) =>
    runPlacement(mode, codex.account, codex.provider, options, batch)
  expect(place(RunMode.Read)).toEqual(codex)
  expect(place(RunMode.Read, { ...pool, available: [codex, claude] })).toEqual(claude)
  expect(place(RunMode.Read, { ...pool, available: [agy] })).toBeNull()
  expect(place(RunMode.Read, { ...pool, claudeQuota: false })).toBeNull()
  expect(place(RunMode.Read, pool, false)).toBeNull()
  expect(place(RunMode.Plan)).toBeNull()
})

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

Deno.test(`group pool chooses only eligible providers, never personal by default`, () => {
  const pool = {
    claude: `work`,
    available: [
      { account: `agy`, provider: Provider.Antigravity },
      { account: `work`, provider: Provider.Claude },
    ],
  }
  const place = (mode: RunMode, options = pool) =>
    runPlacement(mode, `codex`, Provider.Codex, options)
  for (const mode of [RunMode.Read, RunMode.Plan]) {
    expect(place(mode)).toEqual(pool.available[1])
    expect(place(mode, { ...pool, claude: `agy` })).toBeNull()
  }
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    expect(place(mode)).toEqual(pool.available[0])
    expect(place(mode, { ...pool, available: [] })).toBeNull()
  }
})
