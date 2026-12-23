import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { OLD_ENGINE_UNIT } from "@server/engine-queue/starter.ts"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"
import {
  briefsDir,
  DEPLOYED_PLACE,
  main,
  RETRO_ALLOW,
  RETRO_COMMANDS,
  RETRO_TEMPLATE,
  type RetroDeps,
  retroStop,
} from "./retro.ts"
import { KINDS, TEMPLATE } from "./testing/facts.ts"

const ENV: Record<string, string> = { ENGINE_BRIEFS_DIR: `/old/src` }
const RETRO_DATABASE = `deno task engine:retro-sql "<query>"`
const STATE = `/home/owner/.local/state/issuemill/runs`
const CWD = `/home/owner/apps/issuemill`
const NOW = new Date(`2026-11-20T17:05:00.000Z`)
const HOUR = 3_600_000
const TEMPLATE_FILE: Record<string, string> = { [`/old/src/${RETRO_TEMPLATE}`]: TEMPLATE }
const UPDATE_STATE = `/home/owner/.local/state/issuemill/engine-update.json`
const SHA = `0123456789abcdef0123456789abcdef01234567`
/** The engine update's state file, as it writes it, with `deployed`. */
const stateFile = (deployed: string | null) =>
  JSON.stringify({ deployed, tried: null, failures: 0, held: null })
const STARTED: Outcome = { code: 0, body: { success: true, output: { id: `r1`, unit: `u1` } } }

/** What a test sets; every other read answers a day that lets the retro start. */
interface Facts {
  oldState?: string | Error
  deploy?: string | null
  pause?: string | null
  groupHold?: string | null
  lastRetro?: Date | null
  /** When each failed or usage-limited retro started. */
  tries?: Date[]
  now?: Date
  files?: Record<string, string>
  env?: Record<string, string>
  start?: Outcome
  ensure?: Error
  /** Another `engine:retro` is under way. */
  busy?: boolean
}

interface Calls {
  read: string[]
  expired: number
  kinds: number
  starts: StartInput[]
  /** `ensure` and `start`, in the order the retro called them. */
  steps: string[]
}

/** The retro over fakes. */
function deps(facts: Facts = {}): { deps: RetroDeps; calls: Calls } {
  const calls: Calls = { read: [], expired: 0, kinds: 0, starts: [], steps: [] }
  const env = facts.env ?? ENV
  const files = facts.files ?? TEMPLATE_FILE
  const old = facts.oldState ?? `inactive\n`
  return {
    calls,
    deps: {
      env: { get: (name) => env[name] },
      expire: () => {
        calls.expired++
        return Promise.resolve(3)
      },
      oldEngineState: () => old instanceof Error ? Promise.reject(old) : Promise.resolve(old),
      deployRefusal: () => Promise.resolve(facts.deploy ?? null),
      ownPause: () => Promise.resolve(facts.pause ?? null),
      groupHold: () => Promise.resolve(facts.groupHold ?? null),
      lastRetro: () => Promise.resolve(facts.lastRetro ?? null),
      retroTries: (since) =>
        Promise.resolve((facts.tries ?? []).filter((at) => at >= since).length),
      kinds: (): Promise<LessonGroup[]> => {
        calls.kinds++
        return Promise.resolve(KINDS)
      },
      readText: (path) => {
        calls.read.push(path)
        return Promise.resolve(files[path] ?? null)
      },
      ensureRole: () => {
        calls.steps.push(`ensure`)
        return facts.ensure ? Promise.reject(facts.ensure) : Promise.resolve()
      },
      start: (input) => {
        calls.steps.push(`start`)
        calls.starts.push(input)
        return Promise.resolve(facts.start ?? STARTED)
      },
      now: () => facts.now ?? NOW,
      alone: (work) => facts.busy ? Promise.resolve(null) : work(),
      state: STATE,
      updateState: UPDATE_STATE,
      cwd: CWD,
    },
  }
}

/** Runs the retro on `facts` and expects it to stop with `line`, exit 0 and no start. */
async function stopsWith(facts: Facts, line: string) {
  const { deps: d, calls } = deps(facts)
  expect(await main([], d)).toEqual({ code: 0, text: `Expired 3 lessons.\nretro: ${line}` })
  expect(calls.expired).toBe(1)
  expect(calls.starts).toEqual([])
}

/** Runs the retro on `facts` and expects one start and exit 0. */
async function starts(facts: Facts): Promise<StartInput> {
  const { deps: d, calls } = deps(facts)
  const outcome = await main([], d)
  expect(outcome).toEqual({
    code: 0,
    text: `Expired 3 lessons.\nretro: started {"id":"r1","unit":"u1"}`,
  })
  expect(calls.starts.length).toBe(1)
  return calls.starts[0]
}

Deno.test(`a started retro is one read-only opus run at effort high, an hour, $10 and 150 turns, in the deployed checkout`, async () => {
  const input = await starts({})
  const brief = retroBrief(
    TEMPLATE,
    { database: RETRO_DATABASE, state: STATE, commands: RETRO_COMMANDS },
    KINDS,
  )
  expect(input).toEqual({
    name: `retro`,
    mode: RunMode.Read,
    model: `opus`,
    effort: `high`,
    cwd: CWD,
    deadlineSec: 3_600,
    budgetMicros: 10_000_000,
    maxTurns: 150,
    allow: [...RETRO_ALLOW],
    brief,
  })
  expect(input.brief).toContain(`Database: ${RETRO_DATABASE}.`)
  expect(input.brief).toContain(`- sixth:`)
})

Deno.test(`the retro reads the database only through engine:retro-sql, never psql or docker exec`, async () => {
  const input = await starts({})
  expect(input.brief).toContain(RETRO_DATABASE)
  expect(input.allow).toContain(`Bash(deno task engine:retro-sql:*)`)
  expect(input.allow?.filter((tool) => /psql|docker/.test(tool))).toEqual([])
})

Deno.test(`the retro sets up its read-only database role once, after its stops and before the start`, async () => {
  const { deps: d, calls } = deps()
  expect((await main([], d)).code).toBe(0)
  expect(calls.steps).toEqual([`ensure`, `start`])
  const stopped = deps({ pause: `paused by hand` })
  await main([], stopped.deps)
  expect(stopped.calls.steps).toEqual([])
})

Deno.test(`a role that cannot be set up fails the retro with exit 1 and starts nothing`, async () => {
  const { deps: d, calls } = deps({ ensure: new Error(`permission denied to create role`) })
  expect(await main([], d)).toEqual({
    code: 1,
    text: `the retro could not run: permission denied to create role`,
  })
  expect(calls.steps).toEqual([`ensure`])
  expect(calls.starts).toEqual([])
})

Deno.test(`the retro run may scan a body only with the exact gitleaks command`, async () => {
  // A `:*` rule lets any flag through, and `--gitleaks-ignore-path <file>` prints a file's lines.
  expect(RETRO_ALLOW.filter((tool) => tool.includes(`gitleaks`))).toEqual([
    `Bash(gitleaks stdin --redact)`,
  ])
  const brief = await Deno.readTextFile(new URL(`./retro-brief.md`, import.meta.url))
  expect(brief).toContain(`\`gitleaks stdin --redact <<'EOF'\``)
  expect(brief.match(/gitleaks stdin[^`]*/g)).toEqual([`gitleaks stdin --redact <<'EOF'`])
})

Deno.test(`the retro run may list failed units only with the exact read-only form`, async () => {
  // The brief's health check reads every failed user unit at once, so an unknown unit cannot fail
  // unseen. A `:*` rule would also let other `list-units` flags through.
  expect(RETRO_ALLOW.filter((tool) => tool.includes(`list-units`))).toEqual([
    `Bash(systemctl --user list-units --all --no-pager --state=failed)`,
  ])
  const brief = await Deno.readTextFile(new URL(`./retro-brief.md`, import.meta.url))
  expect(brief).toContain(`\`systemctl --user list-units --all --no-pager --state=failed\``)
})

Deno.test(`the retro permits only engine issue writes`, async () => {
  const { allow } = await starts({})
  expect(allow).toContain(`Bash(deno task engine:issue:*)`)
  expect(allow?.filter((tool) => tool.startsWith(`Bash(gh issue`))).toEqual([
    `Bash(gh issue list:*)`,
    `Bash(gh issue view:*)`,
  ])
})

Deno.test(`the retro run may run no git command, since its start folder has no git history`, () => {
  expect(RETRO_ALLOW.filter((tool) => tool.startsWith(`Bash(git `))).toEqual([])
})

Deno.test(`the shipped retro brief names the live commit, asks for no git read and forbids loops`, async () => {
  const shipped = await Deno.readTextFile(new URL(`./${RETRO_TEMPLATE}`, import.meta.url))
  const { brief } = await starts({
    files: { [`/old/src/${RETRO_TEMPLATE}`]: shipped, [UPDATE_STATE]: stateFile(SHA) },
  })
  expect(brief).toContain(`The live engine runs commit ${SHA}`)
  expect(brief).not.toContain(DEPLOYED_PLACE)
  expect(brief).not.toMatch(/`git (log|status|branch)/)
  expect(brief).toContain(`no \`for\` or \`while\` loop`)
})

/** The brief of a retro whose template is only the live commit's place, on `state`. */
async function liveLine(state: string | null | Error): Promise<string> {
  const files: Record<string, string> = { [`/old/src/${RETRO_TEMPLATE}`]: DEPLOYED_PLACE }
  if (typeof state === `string`) files[UPDATE_STATE] = state
  const { deps: d, calls } = deps({ files })
  const read = d.readText
  if (state instanceof Error) {
    d.readText = (path) => path === UPDATE_STATE ? Promise.reject(state) : read(path)
  }
  expect((await main([], d)).code).toBe(0)
  expect(calls.starts.length).toBe(1)
  return calls.starts[0].brief.split(`\n\n`)[0]
}

const UNKNOWN = `The live engine's commit is unknown: the engine update's state file`

Deno.test(`a missing state file leaves the live commit unknown and still starts the retro`, async () => {
  expect(await liveLine(null)).toBe(`${UNKNOWN} is missing.`)
})

Deno.test(`an unreadable state file leaves the live commit unknown and still starts the retro`, async () => {
  expect(await liveLine(new Error(`permission denied`))).toBe(
    `${UNKNOWN} could not be read: permission denied.`,
  )
})

Deno.test(`a state file that is not JSON leaves the live commit unknown`, async () => {
  expect(await liveLine(`{"deployed":`)).toBe(`${UNKNOWN} is not JSON.`)
})

Deno.test(`a state file with nothing deployed yet leaves the live commit unknown`, async () => {
  expect(await liveLine(stateFile(null))).toBe(`${UNKNOWN} records no deploy yet.`)
})

Deno.test(`a state file whose deployed value is no full commit sha leaves the live commit unknown`, async () => {
  expect(await liveLine(stateFile(`main; rm -rf /`))).toBe(`${UNKNOWN} records no commit sha.`)
  expect(await liveLine(stateFile(SHA.slice(0, 7)))).toBe(`${UNKNOWN} records no commit sha.`)
})

Deno.test(`a state file with a deployed sha names that commit as the live one`, async () => {
  expect(await liveLine(stateFile(SHA))).toBe(
    `The live engine runs commit ${SHA}, the one the engine update last deployed ` +
      `(read from its state file, which this run may not read itself).`,
  )
})

Deno.test(`the old engine's unit, active or unreadable, stops the retro`, async () => {
  await stopsWith({ oldState: `active\n` }, `${OLD_ENGINE_UNIT} is "active"`)
  await stopsWith(
    { oldState: new Error(`no bus`) },
    `the state of ${OLD_ENGINE_UNIT} could not be read: no bus`,
  )
  await starts({ oldState: `failed\n` })
})

Deno.test(`a running deploy stops the retro`, async () => {
  await stopsWith({ deploy: `a deploy runs since 01:00` }, `a deploy runs since 01:00`)
})

Deno.test(`the engine's own pause stops the retro`, async () => {
  await stopsWith({ pause: `paused by hand` }, `paused: paused by hand`)
})

Deno.test(`a hand pause worded as the old engine's failure pause stops the retro`, async () => {
  const pause = `two tick runs failed in a row`
  await stopsWith({ pause }, `paused: ${pause}`)
})

Deno.test(`every pause stops the retro, whatever its text; no pause or an empty one does not`, () => {
  expect(retroStop(null)).toBeNull()
  expect(retroStop(``)).toBeNull()
  expect(retroStop(`two tick runs failed in a row`)).toBe(`paused: two tick runs failed in a row`)
  expect(retroStop(`two lead runs failed in a row, the last x`)).toBe(
    `paused: two lead runs failed in a row, the last x`,
  )
})

Deno.test(`its account's group at its daily limit stops the retro`, async () => {
  const held = `group Personal spent $200.00 today, its $200 daily limit`
  await stopsWith({ groupHold: held }, held)
  await starts({ groupHold: null })
})

/** 17:00 on the engine day that began at 2026-11-20T17:00Z (UTC+7). */
const EVENING = new Date(`2026-11-21T10:00:00.000Z`)

/** Expects a stop for the rest of the day: exit 0, nothing expired and nothing started. */
async function doneForToday(facts: Facts, line: string) {
  const { deps: d, calls } = deps(facts)
  expect(await main([], d)).toEqual({ code: 0, text: `retro: ${line}` })
  expect(calls.expired).toBe(0)
  expect(calls.starts).toEqual([])
}

Deno.test(`a retro of the current engine day stops the next one, before the expiry`, async () => {
  const last = new Date(EVENING.getTime() - 10 * HOUR)
  await doneForToday({ now: EVENING, lastRetro: last }, `one already ran at ${last.toISOString()}`)
})

Deno.test(`a retro beside another start expires nothing and starts nothing`, async () => {
  await doneForToday({ busy: true }, `another start is under way`)
})

Deno.test(`a retro of an earlier day started under an hour ago may still run, so it stops`, async () => {
  const last = new Date(NOW.getTime() - HOUR + 1)
  await doneForToday({ lastRetro: last }, `one already ran at ${last.toISOString()}`)
})

Deno.test(`a retro of an earlier day started an hour ago, under 20 hours, does not stop it`, async () => {
  await starts({ lastRetro: new Date(NOW.getTime() - HOUR) })
})

Deno.test(`with no earlier retro it starts`, async () => {
  await starts({ lastRetro: null })
})

/** `count` failed retros, a minute apart from `from`. */
const failedFrom = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 60_000))

Deno.test(`three failed or limited tries in the engine day stop a fourth`, async () => {
  await doneForToday(
    { now: EVENING, tries: failedFrom(`2026-11-20T17:00:00.000Z`, 3) },
    `3 tries today failed or hit the usage limit`,
  )
})

Deno.test(`two failed or limited tries today do not stop a third`, async () => {
  await starts({ now: EVENING, tries: failedFrom(`2026-11-20T17:00:00.000Z`, 2) })
})

Deno.test(`three failed tries of the day before do not stop today's retro`, async () => {
  await starts({ now: EVENING, tries: failedFrom(`2026-11-20T16:00:00.000Z`, 3) })
})

Deno.test(`a missing or relative ENGINE_BRIEFS_DIR fails the retro before any expiry or start`, async () => {
  const envs: Record<string, string>[] = [{}, { ENGINE_BRIEFS_DIR: `  ` }, {
    ENGINE_BRIEFS_DIR: `src`,
  }]
  for (const env of envs) {
    for (const pause of [null, `paused by hand`]) {
      const { deps: d, calls } = deps({ env, pause })
      const outcome = await main([], d)
      expect(outcome.code).toBe(1)
      expect(outcome.text).toContain(`ENGINE_BRIEFS_DIR`)
      expect(calls).toEqual({ read: [], expired: 0, kinds: 0, starts: [], steps: [] })
    }
  }
  expect(() => briefsDir({ get: () => undefined })).toThrow(
    `Missing environment variable: ENGINE_BRIEFS_DIR`,
  )
  expect(briefsDir({ get: () => `/old/src//` })).toBe(`/old/src`)
})

Deno.test(`a missing template or a failed query fails the retro with exit 1 and starts nothing`, async () => {
  const missing = deps({ files: {} })
  expect(await main([], missing.deps)).toEqual({
    code: 1,
    text: `the retro could not run: no retro template at /old/src/${RETRO_TEMPLATE}`,
  })
  expect(missing.calls.starts).toEqual([])
  const { deps: d, calls } = deps()
  const failed = await main([], { ...d, lastRetro: () => Promise.reject(new Error(`db down`)) })
  expect(failed).toEqual({ code: 1, text: `the retro could not run: db down` })
  expect(calls.starts).toEqual([])
})

Deno.test(`a start that answers a failure fails the retro with exit 1`, async () => {
  const { deps: d, calls } = deps({
    start: { code: 1, body: { success: false, error: `the run could not start: no bus` } },
  })
  expect(await main([], d)).toEqual({
    code: 1,
    text: `the retro could not run: the run could not start: no bus`,
  })
  expect(calls.starts.length).toBe(1)
})

Deno.test(`a start refused for an unavailable account is a stop, so a later pass retries`, async () => {
  const error = `A run of personal hit its usage limit`
  const { deps: d, calls } = deps({
    start: { code: 1, accountUnavailable: true, body: { success: false, error } },
  })
  expect(await main([], d)).toEqual({ code: 0, text: `Expired 3 lessons.\nretro: ${error}` })
  expect(calls.starts.length).toBe(1)
})

Deno.test(`the retro takes no arguments and exits 2 on any`, async () => {
  const { deps: d, calls } = deps()
  expect((await main([`--now`], d)).code).toBe(2)
  expect(calls.expired).toBe(0)
  expect(calls.starts).toEqual([])
})
