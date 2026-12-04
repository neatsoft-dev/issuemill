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
    ENGINE_WOODPECKER_URL: ` https://ci.example.com `,
  }))).toEqual({
    owner: `acme`,
    toolingRepos: [`acme/dotfiles`, `acme/ringmaster`],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/srv/notes`,
    timeZone: `Europe/Berlin`,
    woodpeckerUrl: `https://ci.example.com`,
  })
})

const woodpecker = (value: string) =>
  readInstall(env({ ...BASE, ENGINE_WOODPECKER_URL: value })).woodpeckerUrl

Deno.test(`an unset or blank Woodpecker address turns Woodpecker off`, () => {
  expect(readInstall(env(BASE)).woodpeckerUrl).toBe(null)
  expect(woodpecker(``)).toBe(null)
  expect(woodpecker(`   `)).toBe(null)
})

Deno.test(`a Woodpecker address loses its trailing slashes`, () => {
  expect(woodpecker(`https://ci.example.com/`)).toBe(`https://ci.example.com`)
  expect(woodpecker(`https://ci.example.com//`)).toBe(`https://ci.example.com`)
})

Deno.test(`a Woodpecker address keeps its port`, () => {
  expect(woodpecker(`https://ci.example.com:8443`)).toBe(`https://ci.example.com:8443`)
})

Deno.test(`a Woodpecker address that is no https origin stops the read, naming the variable`, () => {
  for (
    const value of [
      `http://ci.example.com`,
      `https://ci.example.com/woodpecker`,
      `https://ci.example.com?x=1`,
      `https://ci.example.com#top`,
      `https://user:secret@ci.example.com`,
      `https://user@ci.example.com`,
      `https://ci"x.example.com`,
      `ci.example.com`,
      `not a url`,
    ]
  ) {
    expect(() => woodpecker(value)).toThrow(`ENGINE_WOODPECKER_URL`)
  }
})

Deno.test(`no tooling repositories, the memory checkout in the code root and UTC days by default`, () => {
  expect(readInstall(env(BASE))).toEqual({
    owner: `acme`,
    toolingRepos: [],
    codeRoot: `/home/u/sync/code`,
    memoryDir: `/home/u/sync/code/memory`,
    timeZone: `UTC`,
    woodpeckerUrl: null,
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
