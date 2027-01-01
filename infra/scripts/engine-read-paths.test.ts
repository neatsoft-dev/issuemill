import { expect } from "@std/expect"
import { keyPaths, readPaths, worktreePaths } from "./engine-read-paths.ts"
import { AGE_KEY, CHECKOUT_DIR } from "../../libs/domain/engine/machine-names.ts"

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

Deno.test(`a set code root appends the main checkout's age key to the read permission`, () => {
  expect(keyPaths(env({ ENGINE_CODE_ROOT: `/srv/code` }))).toEqual({
    paths: `,/srv/code/issuemill/.age/key.txt`,
    error: null,
  })
})

Deno.test(`an unset or blank code root adds no key`, () => {
  expect(keyPaths(env({}))).toEqual({ paths: ``, error: null })
  expect(keyPaths(env({ ENGINE_CODE_ROOT: `   ` }))).toEqual({ paths: ``, error: null })
})

Deno.test(`a code root with a comma or white space adds no key and says why`, () => {
  for (const root of [`/srv/a,/etc`, `/srv/my code`, ` /srv/code`, `/srv/a\nb`]) {
    const { paths, error } = keyPaths(env({ ENGINE_CODE_ROOT: root }))
    expect(paths).toBe(``)
    expect(error).toContain(`ENGINE_CODE_ROOT`)
    expect(error).not.toContain(root)
  }
})

Deno.test(`the docs job may write the worktrees folder of the code root, and nothing when unset`, () => {
  expect(worktreePaths(env({ ENGINE_CODE_ROOT: `/srv/code` }))).toEqual({
    paths: `,/srv/code/worktrees`,
    error: null,
  })
  expect(worktreePaths(env({}))).toEqual({ paths: ``, error: null })
  expect(worktreePaths(env({ ENGINE_CODE_ROOT: `   ` }))).toEqual({ paths: ``, error: null })
})

Deno.test(`a code root with a comma or white space adds no worktrees folder and says why`, () => {
  for (const root of [`/srv/a,/etc`, `/srv/my code`, ` /srv/code`, `/srv/a\nb`]) {
    const { paths, error } = worktreePaths(env({ ENGINE_CODE_ROOT: root }))
    expect(paths).toBe(``)
    expect(error).toContain(`ENGINE_CODE_ROOT`)
    expect(error).not.toContain(root)
  }
})

/** Runs the script as the `engine:update` and `engine:tick` tasks do, with both variables set. */
async function runScript(...args: string[]): Promise<string> {
  const { code, stdout } = await new Deno.Command(Deno.execPath(), {
    args: [
      `run`,
      `--no-prompt`,
      `-E=ENGINE_CODE_ROOT,ENGINE_ACCOUNTS_FILE`,
      new URL(`./engine-read-paths.ts`, import.meta.url).pathname,
      ...args,
    ],
    env: { ENGINE_CODE_ROOT: `/srv/code`, ENGINE_ACCOUNTS_FILE: `/srv/accounts` },
  }).output()
  expect(code).toBe(0)
  return new TextDecoder().decode(stdout)
}

Deno.test(`the script prints the age key with the argument key, else the accounts file`, async () => {
  expect(await runScript(`key`)).toBe(`,/srv/code/${CHECKOUT_DIR}/${AGE_KEY}\n`)
  expect(await runScript(`worktrees`)).toBe(`,/srv/code/worktrees\n`)
  expect(await runScript()).toBe(`,/srv/accounts\n`)
})
