/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { DEFAULT_ACCOUNT } from "./account.ts"
import { Provider, runPlacement } from "./provider.ts"
import { RunMode } from "./run-mode.ts"

Deno.test(`a read or planning run on a Codex account runs Claude Code as the default account`, () => {
  for (const mode of [RunMode.Read, RunMode.Plan]) {
    expect(runPlacement(mode, `work`, Provider.Codex))
      .toEqual({ account: DEFAULT_ACCOUNT, provider: Provider.Claude })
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
