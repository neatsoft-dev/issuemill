import { expect } from "@std/expect"
import { parseWalkArgs, shotPath, walkFolder } from "./screen-walk.ts"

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

Deno.test("the folder names the app, the route as a slug and the UTC time", () => {
  expect(walkFolder(`${ROOT}/`, `spa`, `/groups/1/members?tab=a`, NOW))
    .toBe(`${ROOT}/spa-groups-1-members-tab-a-20261201T101500Z`)
  expect(walkFolder(ROOT, `spa`, `/`, NOW)).toBe(`${ROOT}/spa-root-20261201T101500Z`)
})

Deno.test("each shot is named by language, theme and width", () => {
  expect(shotPath(`/out`, `ar`, `dark`, 390)).toBe(`/out/ar-dark-390.png`)
})
