import { expect } from "@std/expect"
import {
  parseDesktops,
  parseOnlineCpus,
  parseSessionIds,
  quotaCpus,
  quotaIs,
  sliceCpu,
  type SliceQuota,
} from "./slice-cpu.ts"
import { type FakeReply, fakeSpawner } from "./testing/fake-spawner.ts"

const GROUP = `/user.slice/user-1000.slice/user@1000.service/app.slice/app-issuemill.slice`

Deno.test(`the online CPU list is counted, and a list the kernel would never write is unknown`, () => {
  const cases: [string, number | null][] = [
    [`0-15\n`, 16],
    [`0\n`, 1],
    [`0-3,5,8-11\n`, 9],
    [``, null],
    [`\n`, null],
    [`3-0`, null],
    [`0-3,3`, null],
    [`0-3,2-5`, null],
    [`1,1`, null],
    [`0-3,`, null],
    [`-1`, null],
    [`0 - 3`, null],
    [`all`, null],
    [`0-1234567`, null],
  ]
  for (const [text, count] of cases) expect([text, parseOnlineCpus(text)]).toEqual([text, count])
})

Deno.test(`a session list gives its ids, and an id that could read as an option is refused`, () => {
  expect(parseSessionIds(``)).toEqual([])
  expect(parseSessionIds(`5\n5`)).toBeNull()
  expect(parseSessionIds(`   1 1000 a -     5035 manager -    no -\n  c2 1000 a\n`))
    .toEqual([`1`, `c2`])
  expect(parseSessionIds(`--all 1000 a\n`)).toBeNull()
  expect(parseSessionIds(`1;rm 1000 a\n`)).toBeNull()
})

const session = (id: string, fields: Record<string, string> = {}) =>
  Object.entries({
    Id: id,
    Remote: `no`,
    Type: `wayland`,
    Class: `user`,
    State: `active`,
    LockedHint: `no`,
    ...fields,
  }).map(([key, value]) => `${key}=${value}`).join(`\n`)

Deno.test(`only a local graphical user session is a desktop, and its lock is read`, () => {
  const cases: [Record<string, string>, string[] | null][] = [
    [{}, [`unlocked`]],
    [{ LockedHint: `yes` }, [`locked`]],
    [{ LockedHint: `` }, [`unknown`]],
    [{ LockedHint: `maybe` }, [`unknown`]],
    [{ Type: `x11`, State: `online` }, [`unlocked`]],
    [{ Type: `mir`, Class: `user-early` }, [`unlocked`]],
    [{ Class: `greeter` }, []],
    [{ Class: `lock-screen` }, []],
    [{ Class: `manager`, Type: `unspecified` }, []],
    [{ Type: `tty` }, []],
    [{ Type: `web` }, []],
    [{ Remote: `yes` }, []],
    [{ State: `closing` }, []],
    [{ Type: `hologram` }, null],
    [{ Remote: `` }, null],
    [{ Id: `9` }, null],
  ]
  for (const [fields, desktops] of cases) {
    expect([fields, parseDesktops(`${session(`5`, fields)}\n`, [`5`])]).toEqual([fields, desktops])
  }
  const two = `${session(`5`, { LockedHint: `yes` })}\n\n${session(`7`)}\n`
  expect(parseDesktops(two, [`5`, `7`])).toEqual([`locked`, `unlocked`])
  expect(parseDesktops(two, [`5`])).toBeNull()
  expect(parseDesktops(session(`5`), [`5`, `7`])).toBeNull()
  expect(parseDesktops(`${session(`5`)}\n\n${session(`5`)}`, [`5`, `7`])).toBeNull()
  expect(parseDesktops(`Id=5\nRemote=no\n`, [`5`])).toBeNull()
})

/** The host reader over scripted answers, by the first word that names the command. */
function host(replies: Record<string, FakeReply>) {
  const fake = fakeSpawner((argv) => {
    const key = Object.keys(replies).find((word) => argv.join(` `).includes(word))
    return key === undefined ? { code: 1, stderr: `unexpected` } : replies[key]
  })
  return { cpu: sliceCpu(fake.spawn), calls: fake.calls }
}

Deno.test(`capacity is read from the kernel's online list`, async () => {
  const { cpu, calls } = host({ online: { stdout: `0-7\n` } })
  expect(await cpu.onlineCpus()).toBe(8)
  expect(calls).toEqual([[`/usr/bin/cat`, `/sys/devices/system/cpu/online`]])
  expect(await host({ online: { code: 1 } }).cpu.onlineCpus()).toBeNull()
})

Deno.test(`desktops are read from every listed session, unless the list is unreadable`, async () => {
  const listed = host({
    [`list-sessions`]: { stdout: `5 1000 a\n` },
    [`show-session`]: { stdout: session(`5`) },
  })
  expect(await listed.cpu.desktops()).toEqual([`unlocked`])
  expect(listed.calls[1]).toEqual(
    `loginctl show-session 5 -p Id -p Remote -p Type -p Class -p State -p LockedHint`.split(` `),
  )
  const empty = host({ [`list-sessions`]: { stdout: `` } })
  expect(await empty.cpu.desktops()).toEqual([])
  expect(empty.calls).toHaveLength(1)
  expect(await host({ [`list-sessions`]: { code: 1 } }).cpu.desktops()).toBeNull()
  expect(await host({ [`list-sessions`]: { stdout: `--all` } }).cpu.desktops()).toBeNull()
})

const failed = { code: 1, stdout: session(`5`) }
const partial = { stdout: session(`5`) }
const locked = session(`5`, { LockedHint: `yes` })
const joined = { stdout: `${locked}\n\n${session(`8`)}` }
const unknown = { stdout: session(`8`, { LockedHint: `?` }) }

for (
  const [name, first, relist, retry, expected] of [
    [`all sessions vanished`, failed, { stdout: `` }, null, []],
    [`a locked session remains`, partial, { stdout: `5` }, { stdout: locked }, [`locked`]],
    [`a new desktop joined`, failed, { stdout: `5\n8` }, joined, [`locked`, `unlocked`]],
    [`the new lock state is unknown`, failed, { stdout: `8` }, unknown, [`unknown`]],
    [`listing failed`, failed, { code: 1 }, null, null],
    [`the new list is invalid`, failed, { stdout: `--all` }, null, null],
    [`the new list repeats an id`, failed, { stdout: `5\n5` }, null, null],
    [`the same sessions remain`, failed, { stdout: `5\n7` }, null, null],
    [`only the order changed`, partial, { stdout: `7\n5` }, null, null],
    [`only an addition occurred`, failed, { stdout: `5\n7\n8` }, null, null],
    [`the retry failed`, failed, { stdout: `5` }, failed, null],
    [`the retry was incomplete`, failed, { stdout: `5\n8` }, partial, null],
  ] as const
) {
  Deno.test(`desktops after a failed or incomplete read when ${name}`, async () => {
    const replies: FakeReply[] = [{ stdout: `5\n7` }, first, relist]
    if (retry) replies.push(retry)
    const fake = fakeSpawner(() => replies.shift() ?? { code: 1 })
    expect(await sliceCpu(fake.spawn).desktops()).toEqual(expected)
    const commands = fake.calls.map((argv) =>
      argv.slice(1, argv.findIndex((arg) => arg.startsWith(`-`)))
    )
    const calls = [[`list-sessions`], [`show-session`, `5`, `7`], [`list-sessions`]]
    if (retry) calls.push([`show-session`, ...relist.stdout.split(`\n`)])
    expect(commands).toEqual(calls)
  })
}

const show = (quota: string, group = ``) => ({
  stdout: `ControlGroup=${group}\nCPUQuotaPerSecUSec=${quota}\n`,
})

Deno.test(`the configured quota is read from every time span systemd prints`, async () => {
  const cases: [string, number | `none` | null][] = [
    [`infinity`, `none`],
    [`10s`, 10],
    [`625.500ms`, 0.6255],
    [`1ms`, 0.001],
    [`100us`, 0.0001],
    [`2.502500s`, 2.5025],
    [`1min 40.125000s`, 100.125],
    [`2h 16min 32s`, 8192],
    [`[not set]`, null],
    [``, null],
    [`10`, null],
    [`1s 2min`, null],
    [`-1s`, null],
  ]
  for (const [text, cpus] of cases) {
    const read = await host({ show: show(text) }).cpu.quota()
    const got = typeof read.configured === `object` ? read.configured?.cpus ?? null : `none`
    expect([text, got, read.live]).toEqual([text, cpus, undefined])
  }
})

Deno.test(`a live slice's quota is read from its cpu.max`, async () => {
  const cases: [string, number | `none` | null][] = [
    [`250250 100000\n`, 2.5025],
    [`max 100000\n`, `none`],
    [`1000 1000000\n`, 0.001],
    [`250250\n`, null],
    [`max\n`, null],
    [`1000 0\n`, null],
  ]
  for (const [text, cpus] of cases) {
    const { cpu, calls } = host({ show: show(`10s`, GROUP), [`cpu.max`]: { stdout: text } })
    const { live } = await cpu.quota()
    const got = typeof live === `object` ? live?.cpus ?? null : live
    expect([text, got]).toEqual([text, cpus])
    expect(calls[1]).toEqual([`/usr/bin/cat`, `/sys/fs/cgroup${GROUP}/cpu.max`])
  }
  expect((await host({ show: show(`10s`, GROUP), [`cpu.max`]: { code: 1 } }).cpu.quota()).live)
    .toBeNull()
  expect(await host({ show: { code: 1 } }).cpu.quota()).toEqual({ configured: null, live: null })
})

Deno.test(`no file is read for a control group that is not the runs slice`, async () => {
  const groups = [
    `/user.slice/other.slice`,
    `/user.slice/x-app-issuemill.slice`,
    `/user.slice/../app-issuemill.slice`,
    `/user.slice/a b/app-issuemill.slice`,
    `relative/app-issuemill.slice`,
  ]
  for (const group of groups) {
    const { cpu, calls } = host({ show: show(`10s`, group) })
    expect([group, (await cpu.quota()).live, calls.length]).toEqual([group, null, 1])
  }
})

Deno.test(`a quota is asked for in hundredths of a percent rounded down, never below a millisecond`, () => {
  expect(quotaCpus(2)).toBe(2)
  expect(quotaCpus(0.98725)).toBe(0.9872)
  expect(quotaCpus(0.29)).toBe(0.29)
  expect(quotaCpus(0.00001)).toBe(0.001)
})

Deno.test(`a quota matches within one microsecond and no further`, () => {
  const property = (cpus: number): SliceQuota => ({ configured: { cpus, step: 1e-6 } })
  expect(quotaIs(property(2.000001), 2)).toBe(true)
  expect(quotaIs(property(2.000002), 2)).toBe(false)
  const live = (quota: number): SliceQuota => ({
    ...property(2),
    live: { cpus: quota / 100_000, step: 1 / 100_000 },
  })
  expect(quotaIs(live(200_001), 2)).toBe(true)
  expect(quotaIs(live(200_002), 2)).toBe(false)
  expect(quotaIs({ configured: `none` }, 2)).toBe(false)
  expect(quotaIs({ ...property(2), live: `none` }, 2)).toBe(false)
  expect(quotaIs({ ...property(2), live: null }, 2)).toBe(false)
})

Deno.test(`setting a quota touches only CPUQuota on the runs slice`, async () => {
  const { cpu, calls } = host({ [`set-property`]: {} })
  expect(await cpu.setQuota(10.00805)).toEqual({ success: true })
  expect(calls).toEqual([
    [`systemctl`, `--user`, `set-property`, `app-issuemill.slice`, `CPUQuota=1000.80%`],
  ])
})

Deno.test(`a refused set reports at most 200 characters of systemctl's words`, async () => {
  const { cpu } = host({ [`set-property`]: { code: 1, stderr: `x`.repeat(500) } })
  expect(await cpu.setQuota(2)).toEqual({
    success: false,
    error: `systemctl refused the CPU quota: ${`x`.repeat(200)}`,
  })
})

Deno.test(`a zero or endless quota is never asked for`, async () => {
  for (const cpus of [0, -1, NaN, Infinity, 2e6]) {
    const { cpu, calls } = host({})
    expect((await cpu.setQuota(cpus)).success).toBe(false)
    expect(calls).toEqual([])
  }
})
