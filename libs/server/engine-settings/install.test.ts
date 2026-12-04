import { TEST_INSTALL } from "./testing.ts"
import { expect } from "@std/expect"
import {
  checkoutOf,
  engineTimeZone,
  isOwnRef,
  ownerRepo,
  readInstall,
  readTimeZone,
} from "./install.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })
const BASE = { ENGINE_OWNER: `acme`, ENGINE_CODE_ROOT: `/home/u/sync/code` }

Deno.test(`reads the owner, the tooling repositories and the folders`, () => {
  expect(readInstall(env({
    ENGINE_OWNER: ` acme `,
    ENGINE_TOOLING_REPOS: `acme/dotfiles, acme/ringmaster,,acme/dotfiles`,
    ENGINE_CODE_ROOT: `/home/u/sync/code/`,
    ENGINE_MEMORY_DIR: `/srv/notes/`,
    ENGINE_TIME_ZONE: ` Europe/Berlin `,
  }))).toEqual({
    owner: `acme`,
    toolingRepos: [`acme/dotfiles`, `acme/ringmaster`],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/srv/notes`,
    timeZone: `Europe/Berlin`,
  })
})

Deno.test(`no tooling repositories, the memory checkout in the code root and UTC days by default`, () => {
  expect(readInstall(env(BASE))).toEqual({
    owner: `acme`,
    toolingRepos: [],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/home/u/sync/code/memory`,
    timeZone: `UTC`,
  })
  expect(readTimeZone(env({ ENGINE_TIME_ZONE: `  ` }))).toBe(`UTC`)
})

Deno.test(`a time zone the runtime does not know stops the read, naming the variable`, () => {
  for (const zone of [`Mars/Base`, `+07:00`, `UTC+7`, `Europe/Berlin\nX`]) {
    expect(() => readInstall(env({ ...BASE, ENGINE_TIME_ZONE: zone }))).toThrow(`ENGINE_TIME_ZONE`)
  }
})

Deno.test(`the engine's zone is the installation's, as the tests set it`, () => {
  expect(engineTimeZone()).toBe(TEST_INSTALL.timeZone)
})

Deno.test(`a missing or malformed setting stops the read, naming the variable`, () => {
  expect(() => readInstall(env({ ENGINE_CODE_ROOT: `/home/u/sync/code` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ...BASE, ENGINE_OWNER: `ac me` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ...BASE, ENGINE_OWNER: `-acme` }))).toThrow(`ENGINE_OWNER`)
  expect(() => readInstall(env({ ENGINE_OWNER: `acme` }))).toThrow(`ENGINE_CODE_ROOT`)
  expect(() => readInstall(env({ ...BASE, ENGINE_CODE_ROOT: `code` }))).toThrow(`ENGINE_CODE_ROOT`)
  expect(() => readInstall(env({ ...BASE, ENGINE_CODE_ROOT: `/srv/../etc` }))).toThrow(
    `ENGINE_CODE_ROOT`,
  )
  expect(() => readInstall(env({ ...BASE, ENGINE_TOOLING_REPOS: `dotfiles` }))).toThrow(
    `ENGINE_TOOLING_REPOS`,
  )
  expect(() => readInstall(env({ ...BASE, ENGINE_MEMORY_DIR: `memory` }))).toThrow(
    `ENGINE_MEMORY_DIR`,
  )
})

Deno.test(`only the owner's references are its own, whatever a look-alike login`, () => {
  expect(TEST_INSTALL.owner).toBe(`acme`)
  expect(isOwnRef(`acme/shop#12`)).toBe(true)
  expect(isOwnRef(`acme/shop`)).toBe(true)
  expect(isOwnRef(`acme/shop@v1.2.0`)).toBe(true)
  expect(isOwnRef(`acme-bot/shop#12`)).toBe(false)
  expect(isOwnRef(`xacme/shop#12`)).toBe(false)
  expect(isOwnRef(`other/acme#12`)).toBe(false)
  expect(ownerRepo(`shop`)).toBe(`acme/shop`)
  expect(checkoutOf(`acme/shop`)).toBe(`/home/u/sync/code/shop`)
  expect(checkoutOf(`shop`)).toBe(`/home/u/sync/code/shop`)
})
