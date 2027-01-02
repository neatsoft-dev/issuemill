/**
 * The host side of the shared CPU budget (docs/engine-runs.md, "Shared CPU budget"): the quota of
 * the user slice every run's unit joins, and the host facts the budget is computed from. Every
 * command is an argument array with a fixed unit and fixed paths, so no caller can name a unit, a
 * path or any text: a set takes a number of CPUs. A failed command is a value, never a throw, and
 * none waits past {@link TIMEOUT_MS}.
 *
 * @module
 */
import { type } from "arktype"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"

/** The user slice of every run's unit. */
export const RUNS_SLICE = `app-issuemill.slice`

const TIMEOUT_MS = 10_000
/** How much of systemctl's own error text is kept. */
const STDERR_MAX = 200

export type Desktop = `locked` | `unlocked` | `unknown`

/** A quota as read: CPUs and how far one microsecond moves it, no quota, or `null` for unknown. */
export type QuotaRead = { cpus: number; step: number } | `none` | null

export interface SliceQuota {
  /** systemd's property. */
  configured: QuotaRead
  /** The kernel's `cpu.max`; absent while the slice has no control group. */
  live?: QuotaRead
}

export interface SliceCpu {
  /** Logical CPUs online, or `null` when unreadable. */
  onlineCpus(): Promise<number | null>
  /** The lock state of each local graphical session, or `null` when unreadable. */
  desktops(): Promise<Desktop[] | null>
  quota(): Promise<SliceQuota>
  setQuota(cpus: number): Promise<{ success: true } | { success: false; error: string }>
}

/** The CPUs in the kernel's online list such as `0-3,5,8-11`, or `null`. */
export function parseOnlineCpus(text: string): number | null {
  let count = 0
  let last = -1
  for (const range of text.trimEnd().split(`,`)) {
    const match = /^(\d{1,6})(?:-(\d{1,6}))?$/.exec(range)
    if (!match) return null
    const from = Number(match[1])
    const to = Number(match[2] ?? match[1])
    if (from <= last || to < from) return null
    count += to - from + 1
    last = to
  }
  return count
}

/** The session ids of `loginctl list-sessions --no-legend`, or `null`. */
export function parseSessionIds(stdout: string): string[] | null {
  const ids = stdout.split(`\n`).filter((line) => line.trim())
    .map((line) => line.trim().split(/\s+/)[0])
  if (new Set(ids).size !== ids.length) return null
  return ids.every((id) => /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(id)) ? ids : null
}

/** The `Key=value` lines of one block of systemd output. */
function fields(block: string): Record<string, string> {
  return Object.fromEntries(
    block.split(`\n`).filter((line) => line.includes(`=`)).map((line) => {
      const at = line.indexOf(`=`)
      return [line.slice(0, at), line.slice(at + 1)]
    }),
  )
}

const Session = type({
  Id: `string`,
  Remote: `'yes' | 'no'`,
  Type: `'unspecified' | 'tty' | 'x11' | 'wayland' | 'mir' | 'web'`,
  Class: `/^[a-z-]{1,32}$/`,
  State: `/^[a-z]{1,32}$/`,
  LockedHint: `string`,
})

const GRAPHICAL = new Set([`x11`, `wayland`, `mir`])

/**
 * The lock state of each desktop in `loginctl show-session`'s answer for `ids`, or `null` unless it
 * holds exactly those sessions, each readable. A desktop is a local graphical user session that is
 * not closing: a greeter, a user manager, a console or a remote shell is none.
 */
export function parseDesktops(stdout: string, ids: readonly string[]): Desktop[] | null {
  const blocks = stdout.trim().split(/\n\n+/)
  if (blocks.length !== ids.length) return null
  const left = new Set(ids)
  const desktops: Desktop[] = []
  for (const block of blocks) {
    const session = Session(fields(block))
    if (session instanceof type.errors || !left.delete(session.Id)) return null
    const { Remote, Type, Class, State, LockedHint } = session
    if (Remote !== `no` || !GRAPHICAL.has(Type)) continue
    if (!Class.startsWith(`user`) || State === `closing`) continue
    desktops.push(
      LockedHint === `yes` ? `locked` : LockedHint === `no` ? `unlocked` : `unknown`,
    )
  }
  return desktops
}

/** The units of systemd's time spans, largest first, in microseconds. */
const SPAN_UNITS = [
  [`d`, 86_400_000_000],
  [`h`, 3_600_000_000],
  [`min`, 60_000_000],
  [`s`, 1_000_000],
  [`ms`, 1_000],
  [`us`, 1],
] as const

/** `CPUQuotaPerSecUSec` as systemd prints it, such as `infinity` or `1min 40.125000s`. */
function parseSpan(text: string): QuotaRead {
  if (text === `infinity`) return `none`
  let usec = 0
  let next = 0
  for (const word of text.split(` `)) {
    const match = /^(\d{1,9}(?:\.\d{1,6})?)(d|h|min|s|ms|us)$/.exec(word)
    if (!match) return null
    const at = SPAN_UNITS.findIndex(([unit]) => unit === match[2])
    if (at < next) return null
    usec += Number(match[1]) * SPAN_UNITS[at][1]
    next = at + 1
  }
  return { cpus: Math.round(usec) / 1_000_000, step: 1 / 1_000_000 }
}

/** A cgroup's `cpu.max`: `<quota|max> <period>`, in microseconds. */
function parseCpuMax(text: string): QuotaRead {
  const match = /^(max|\d{1,15}) ([1-9]\d{0,9})\n?$/.exec(text)
  if (!match) return null
  if (match[1] === `max`) return `none`
  const period = Number(match[2])
  return { cpus: Number(match[1]) / period, step: 1 / period }
}

/** The slice's own control group: plain segments, none starting with a dot. */
const CONTROL_GROUP = /^(?:\/[A-Za-z0-9_@-][A-Za-z0-9_.@-]*)*\/app-issuemill\.slice$/

/**
 * The quota to ask for: `cpus` in hundredths of a percent of one CPU, which is all systemd takes,
 * rounded down, and never under the kernel's least quota of 1 ms a second.
 */
export function quotaCpus(cpus: number): number {
  return Math.max(Math.floor(cpus * 10_000 + 1e-6), 10) / 10_000
}

/** Whether `read` holds `cpus`, within one microsecond. */
function matches(read: QuotaRead, cpus: number): boolean {
  return read !== null && read !== `none` && Math.abs(read.cpus - cpus) <= read.step + 1e-12
}

/** Whether the quota in force is `cpus`: the property and, while the slice is live, the kernel. */
export function quotaIs({ configured, live }: SliceQuota, cpus: number): boolean {
  return matches(configured, cpus) && (live === undefined || matches(live, cpus))
}

/**
 * Whether a set could bring the quota to `cpus`: the property differs, or the kernel is read and
 * differs. A matching property over an unreadable `cpu.max` is not set again.
 */
export function quotaDiffers({ configured, live }: SliceQuota, cpus: number): boolean {
  return !matches(configured, cpus) || (!!live && !matches(live, cpus))
}

/** The host's budget commands over `spawn`, the real processes by default. */
export function sliceCpu(spawn?: CommandSpawner): SliceCpu {
  const run = (argv: string[]) =>
    runCommand(argv, { spawn, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const cat = (path: string) => run([`/usr/bin/cat`, path])
  return {
    async onlineCpus() {
      const done = await cat(`/sys/devices/system/cpu/online`)
      return done.success ? parseOnlineCpus(done.stdout) : null
    },
    async desktops() {
      const list = async () => {
        const listed = await run([`loginctl`, `list-sessions`, `--no-legend`])
        return listed.success ? parseSessionIds(listed.stdout) : null
      }
      const read = async (ids: string[]) => {
        if (!ids.length) return []
        const properties = [`Id`, `Remote`, `Type`, `Class`, `State`, `LockedHint`]
        const shown = await run([
          `loginctl`,
          `show-session`,
          ...ids,
          ...properties.flatMap((name) => [`-p`, name]),
        ])
        return shown.success ? parseDesktops(shown.stdout, ids) : null
      }

      const ids = await list()
      if (!ids) return null
      const desktops = await read(ids)
      if (desktops) return desktops

      // Retry once, only if a session closed between listing and reading.
      const fresh = await list()
      if (!fresh) return null
      const current = new Set(fresh)
      return ids.some((id) => !current.has(id)) ? read(fresh) : null
    },
    async quota() {
      const shown = await run([
        `systemctl`,
        `--user`,
        `show`,
        RUNS_SLICE,
        `-p`,
        `CPUQuotaPerSecUSec`,
        `-p`,
        `ControlGroup`,
      ])
      if (!shown.success) return { configured: null, live: null }
      const { CPUQuotaPerSecUSec, ControlGroup } = fields(shown.stdout)
      const configured = parseSpan(CPUQuotaPerSecUSec ?? ``)
      if (ControlGroup === ``) return { configured }
      if (!CONTROL_GROUP.test(ControlGroup ?? ``)) return { configured, live: null }
      const max = await cat(`/sys/fs/cgroup${ControlGroup}/cpu.max`)
      return { configured, live: max.success ? parseCpuMax(max.stdout) : null }
    },
    async setQuota(cpus) {
      if (!(cpus > 0 && cpus <= 1_000_000)) {
        return { success: false, error: `the CPU quota to set is out of range` }
      }
      const percent = (quotaCpus(cpus) * 100).toFixed(2)
      // Persistent: a `--runtime` drop-in would lose to an earlier persistent one at a reload.
      const done = await run([
        `systemctl`,
        `--user`,
        `set-property`,
        RUNS_SLICE,
        `CPUQuota=${percent}%`,
      ])
      if (done.success) return { success: true }
      const words = (done.stderr.trim() || `exit ${done.code}`).slice(0, STDERR_MAX)
      return { success: false, error: `systemctl refused the CPU quota: ${words}` }
    },
  }
}
