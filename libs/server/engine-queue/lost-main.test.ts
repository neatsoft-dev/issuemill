import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli, type MainCommit } from "./github.ts"
import { LOST_MAIN_AFTER_MS, recoverLostMain } from "./lost-main.ts"
import { fakeCi, fakeRedHeads, ROOM_NOW } from "./testing/fake-ci.ts"
import { type FakeDelivery, fakeGh } from "./testing/fake-gh.ts"

const REPO = `acme/rostok`
const TIP = `a`.repeat(40)
/** Past 2^53, as GitHub's ids are: read as a number, it would name another delivery. */
const LOST = `12345678901234567891`
const HOOK = `https://ci.example.com/api/hook?access_token=x`

const built = (oid: string, context = `ci/woodpecker/push/ci`): MainCommit => ({
  oid,
  state: `SUCCESS`,
  contexts: [{ context, state: `SUCCESS`, targetUrl: null }],
})
/** Main's newest commit, `ms` old, with no check. */
const tip = (ms = LOST_MAIN_AFTER_MS): MainCommit => ({
  oid: TIP,
  committedAt: new Date(ROOM_NOW.getTime() - ms).toISOString(),
  state: null,
  contexts: [],
})
const push = (over: Partial<FakeDelivery> = {}): FakeDelivery => ({
  id: LOST,
  event: `push`,
  action: ``,
  status_code: 502,
  number: 0,
  sha: TIP,
  branch: `main`,
  ...over,
})

/** A repository whose webhook has `deliveries`, and passes over it that share one memory. */
function setup(deliveries: FakeDelivery[] = [push()], url = HOOK) {
  const gh = fakeGh()
  gh.hooks.set(REPO, [{ id: 9, url, deliveries }])
  const ci = fakeCi()
  const redHeads = fakeRedHeads()
  const log: string[] = []
  const pass = (commits: MainCommit[] = [tip(), built(`b`.repeat(40))]) =>
    recoverLostMain(REPO, commits, {
      github: ghCli(gh.exec),
      ci,
      redHeads,
      now: () => ROOM_NOW.getTime(),
      log: (line) => log.push(line),
    })
  return { gh, ci, redHeads, log, pass }
}

Deno.test(`#2646 a main commit without a build for 15 minutes gets its push sent again, once`, async () => {
  const { gh, log, pass } = setup()
  await pass()
  await pass()
  expect(gh.redelivered).toEqual([LOST])
  expect(log).toEqual([
    `main of ${REPO} has no build at aaaaaaa: its lost push was sent again (delivery ${LOST})`,
  ])
})

for (
  const [name, commits] of [
    [`younger than 15 minutes`, [tip(LOST_MAIN_AFTER_MS - 1), built(`b`)]],
    [`with a push check`, [{ ...tip(), ...built(TIP) }, built(`b`)]],
    [`of a repository without push builds`, [tip(), built(`b`, `ci/woodpecker/pr/ci`)]],
    [`of unknown age`, [{ ...tip(), committedAt: undefined }, built(`b`)]],
    [`with an unreadable date`, [{ ...tip(), committedAt: `soon` }, built(`b`)]],
  ] as const
) {
  Deno.test(`#2646 no push is sent again for a main commit ${name}`, async () => {
    const { gh, pass } = setup()
    await pass([...commits])
    expect(gh.calls).toEqual([])
  })
}

Deno.test(`#2646 a pull request's check on main's commit is no build of main`, async () => {
  const { gh, pass } = setup()
  await pass([{ ...tip(), contexts: built(TIP, `ci/woodpecker/pr/ci`).contexts }, built(`b`)])
  expect(gh.redelivered).toEqual([LOST])
})

for (const [name, answer] of [[`has the build`, true], [`does not answer`, null]] as const) {
  Deno.test(`#2646 nothing is sent while Woodpecker ${name}, and a later pass looks again`, async () => {
    const { ci, gh, pass } = setup()
    ci.hasPush = () => Promise.resolve(answer)
    await pass()
    expect(gh.calls).toEqual([])
    ci.hasPush = () => Promise.resolve(false)
    await pass()
    expect(gh.redelivered).toEqual([LOST])
  })
}

for (
  const [name, over] of [
    [`arrived`, { status_code: 200 }],
    [`names another branch`, { branch: `feat/x` }],
    [`names another commit`, { sha: `c`.repeat(40) }],
    [`is of a pull request`, { event: `pull_request`, action: `opened` }],
  ] as const
) {
  Deno.test(`#2646 a delivery that ${name} is not sent again, and the hooks are read once`, async () => {
    const { gh, log, pass } = setup([push(over)])
    await pass()
    const { length } = gh.calls
    await pass()
    expect(gh.redelivered).toEqual([])
    expect(gh.calls).toHaveLength(length)
    expect(log).toEqual([
      `main of ${REPO} has no build at aaaaaaa: ` +
      `no failed delivery of a Woodpecker webhook names it`,
    ])
  })
}

Deno.test(`#2646 another service's webhook is not sent again`, async () => {
  const { gh, pass } = setup([push()], `https://example.com/hook`)
  await pass()
  expect(gh.redelivered).toEqual([])
})

Deno.test(`#2646 a resend GitHub refuses is tried again on a later pass`, async () => {
  const { gh, log, pass } = setup()
  gh.refused.add(`redeliver ${LOST}`)
  await pass()
  expect(log).toEqual([
    `main of ${REPO} has no build at aaaaaaa: GitHub refused to redeliver ${LOST}`,
  ])
  gh.refused.clear()
  await pass()
  expect(gh.redelivered).toEqual([LOST])
})

Deno.test(`#2646 an engine stopped before GitHub answered looks again after its restart`, async () => {
  const { gh, redHeads, pass } = setup()
  const exec = gh.exec
  // The process ends here: nothing after the unanswered call runs, a clean-up included.
  let asked = () => {}
  const stopped = new Promise<void>((done) => asked = done)
  gh.exec = () => (asked(), new Promise(() => {}))
  void pass()
  await stopped
  expect(redHeads.rows.size).toBe(0)
  gh.exec = exec
  await pass()
  expect(gh.redelivered).toEqual([LOST])
})

Deno.test(`#2646 an engine stopped right after GitHub sent the push leaves the build it started`, async () => {
  const { ci, gh, redHeads, pass } = setup()
  const claim = redHeads.claim
  redHeads.claim = () => Promise.reject(new Error(`stopped`))
  await expect(pass()).rejects.toThrow(`stopped`)
  redHeads.claim = claim
  ci.hasPush = () => Promise.resolve(true)
  await pass()
  expect(gh.redelivered).toEqual([LOST])
})

for (const [name, path] of [[`the hooks`, `/hooks`], [`a delivery`, `/deliveries/`]] as const) {
  Deno.test(`#2646 when GitHub does not show ${name}, a later pass looks again`, async () => {
    const { gh, pass } = setup()
    const exec = gh.exec
    let down = true
    gh.exec = (argv, options) =>
      down && argv.some((arg) => arg.includes(path))
        ? Promise.resolve({ success: false, output: ``, stdout: ``, stderr: `HTTP 502` } as never)
        : exec(argv, options)
    await expect(pass()).rejects.toThrow()
    down = false
    await pass()
    expect(gh.redelivered).toEqual([LOST])
  })
}

Deno.test(`#2646 nothing is sent while a newer failed delivery cannot be read`, async () => {
  const { gh, pass } = setup([push(), push({ id: `8` })])
  const exec = gh.exec
  gh.exec = (argv, options) =>
    argv.some((arg) => arg.endsWith(`/deliveries/${LOST}`))
      ? Promise.resolve({ success: false, output: ``, stdout: ``, stderr: `HTTP 502` } as never)
      : exec(argv, options)
  await expect(pass()).rejects.toThrow()
  expect(gh.redelivered).toEqual([])
})

Deno.test(`#2646 a delivery without its commit is read again on a later pass`, async () => {
  const lost = push({ sha: `null` })
  const { gh, pass } = setup([lost])
  await pass().catch(() => {})
  lost.sha = TIP
  await pass()
  expect(gh.redelivered).toEqual([LOST])
})
