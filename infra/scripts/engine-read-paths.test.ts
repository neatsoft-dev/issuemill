/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { readPaths } from "./engine-read-paths.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })

Deno.test(`a set accounts file is appended to the read permission, trimmed`, () => {
  expect(readPaths(env({ ENGINE_ACCOUNTS_FILE: ` /srv/issuemill/.env.accounts ` }))).toEqual({
    paths: `,/srv/issuemill/.env.accounts`,
    error: null,
  })
})

Deno.test(`an unset or blank accounts file adds nothing`, () => {
  expect(readPaths(env({}))).toEqual({ paths: ``, error: null })
  expect(readPaths(env({ ENGINE_ACCOUNTS_FILE: `   ` }))).toEqual({ paths: ``, error: null })
})

Deno.test(`an accounts file with a comma or a space adds nothing and says why`, () => {
  for (const file of [`/srv/a,/etc`, `/srv/my accounts`, `/srv/a\tb`, `/srv/a\nb`]) {
    const { paths, error } = readPaths(env({ ENGINE_ACCOUNTS_FILE: file }))
    expect(paths).toBe(``)
    expect(error).toContain(`ENGINE_ACCOUNTS_FILE`)
    expect(error).not.toContain(file)
  }
})
