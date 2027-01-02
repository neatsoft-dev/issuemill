import { expect } from "@std/expect"
import { parseWalkArgs, shotPath, walkFolder, walkShots } from "./screen-walk.ts"

const ROOT = `/repo/e2e/results/screens`
const NOW = new Date(`2026-12-01T10:15:00.123Z`)

Deno.test("a bare route walks the SPA as a new user", () => {
  expect(parseWalkArgs([`/notes`], ROOT, NOW)).toEqual({
    route: `/notes`,
    app: `spa`,
    role: `user`,
    out: `${ROOT}/spa-notes-20261201T101500Z`,
  })
})

Deno.test("--admin walks the admin app as an operator", () => {
  const walk = parseWalkArgs([`--admin`, `/users`], ROOT, NOW)
  expect([walk.app, walk.role, walk.out]).toEqual([
    `admin`,
    `operator`,
    `${ROOT}/admin-users-20261201T101500Z`,
  ])
})

Deno.test("--as picks who is signed in", () => {
  expect(parseWalkArgs([`/sign-in`, `--as`, `guest`], ROOT, NOW).role).toBe(`guest`)
  expect(parseWalkArgs([`/notes`, `--as`, `operator`], ROOT, NOW).role).toBe(`operator`)
  expect(parseWalkArgs([`/chat`, `--as`, `admin`], ROOT, NOW).role).toBe(`admin`)
})

Deno.test("--admin accepts --as admin", () => {
  const walk = parseWalkArgs([`--admin`, `/users`, `--as`, `admin`], ROOT, NOW)
  expect([walk.app, walk.role]).toEqual([`admin`, `admin`])
})

Deno.test("refuses a missing route, an unknown role or argument, and a user in the admin app", () => {
  expect(() => parseWalkArgs([], ROOT, NOW)).toThrow(`a route that starts with / is required`)
  expect(() => parseWalkArgs([`/notes`, `--as`, `root`], ROOT, NOW)).toThrow(`--as takes`)
  expect(() => parseWalkArgs([`/notes`, `--as`], ROOT, NOW)).toThrow(`--as takes`)
  expect(() => parseWalkArgs([`notes`], ROOT, NOW)).toThrow(`unknown argument "notes"`)
  expect(() => parseWalkArgs([`/a`, `/b`], ROOT, NOW)).toThrow(`unknown argument "/b"`)
  expect(() => parseWalkArgs([`--admin`, `/users`, `--as`, `user`], ROOT, NOW))
    .toThrow(`only an operator`)
})

Deno.test("--setup with no route takes the setup's role and names the folder after it", () => {
  expect(parseWalkArgs([`--setup`, `chat-failed`], ROOT, NOW)).toEqual({
    route: ``,
    setup: `chat-failed`,
    app: `spa`,
    role: `admin`,
    out: `${ROOT}/spa-chat-failed-20261201T101500Z`,
  })
  expect(parseWalkArgs([`--setup`, `now-standstill`], ROOT, NOW))
    .toMatchObject({ setup: `now-standstill`, app: `spa`, role: `admin` })
})

Deno.test("--setup refuses an unknown name, no name, a role too low and a route as well", () => {
  expect(() => parseWalkArgs([`--setup`, `nope`], ROOT, NOW)).toThrow(`one of chat-failed`)
  expect(() => parseWalkArgs([`--setup`, `toString`], ROOT, NOW)).toThrow(`one of chat-failed`)
  expect(() => parseWalkArgs([`--setup`], ROOT, NOW)).toThrow(`one of chat-failed`)
  expect(() => parseWalkArgs([`--setup`, ``], ROOT, NOW)).toThrow(`one of chat-failed`)
  expect(() => parseWalkArgs([`--setup`, `chat-failed`, `--as`, `user`], ROOT, NOW))
    .toThrow(`needs --as admin`)
  expect(() => parseWalkArgs([`/chat`, `--setup`, `chat-failed`], ROOT, NOW))
    .toThrow(`give a route or --setup, not both`)
})

Deno.test("a walk saves every language, theme and width, and --once one phone screenshot", () => {
  const names = (args: string[]) => {
    const { languages, themes, widths } = walkShots(parseWalkArgs(args, ROOT, NOW))
    return languages.flatMap((language) =>
      themes.flatMap((theme) => widths.map((width) => `${language}-${theme}-${width}`))
    )
  }
  expect(names([`/notes`])).toHaveLength(12)
  expect(names([`/notes`, `--once`])).toEqual([`en-light-390`])
})

Deno.test("--with names the one spec that shares the walk's stack", () => {
  const spec = (...args: string[]) => parseWalkArgs([`/notes`, ...args], ROOT, NOW).spec
  expect(spec()).toBeUndefined()
  expect(spec(`--with`, `e2e/notes.e2e.ts`)).toBe(`e2e/notes.e2e.ts`)
  expect(spec(`--with`, `e2e/notes.e2e.ts:42`)).toBe(`e2e/notes.e2e.ts:42`)
})

Deno.test("--with refuses no spec, a website spec, another argument and a second spec", () => {
  for (const value of [[], [``], [`e2e/mpa/site.mpa.ts`], [`--once`], [`notes`]]) {
    expect(() => parseWalkArgs([`/notes`, `--with`, ...value], ROOT, NOW))
      .toThrow(`--with takes one app spec`)
  }
  const twice = [`--with`, `e2e/notes.e2e.ts`, `--with`, `e2e/tags.e2e.ts`]
  expect(() => parseWalkArgs([`/notes`, ...twice], ROOT, NOW)).toThrow(`--with takes one app spec`)
})

Deno.test("the folder names the app, the route as a slug and the UTC time", () => {
  expect(walkFolder(`${ROOT}/`, `spa`, `/groups/1/members?tab=a`, NOW))
    .toBe(`${ROOT}/spa-groups-1-members-tab-a-20261201T101500Z`)
  expect(walkFolder(ROOT, `spa`, `/`, NOW)).toBe(`${ROOT}/spa-root-20261201T101500Z`)
})

Deno.test("each shot is named by language, theme and width", () => {
  expect(shotPath(`/out`, `ar`, `dark`, 390)).toBe(`/out/ar-dark-390.png`)
})
