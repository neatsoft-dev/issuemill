import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import { fromFileUrl, relative } from "@std/path"
import { LEAD_BRIEF_FILE, PLAN_BRIEF_FILE } from "../../libs/server/engine-queue/+lib.ts"
import { PERMISSIONS } from "./engine-tick.ts"
import {
  INSTALL_DIR,
  INSTALL_PLACE,
  MEMORY_PLACE,
  OWNER_PLACE,
  WOODPECKER_PLACE,
} from "../../libs/server/engine-runs/+lib.ts"
import {
  BEAT_COMMAND,
  loopDeps,
  readLeadBrief,
  runDispatcher,
  tickCommands,
  watchdogBeat,
} from "./engine-dispatch.ts"
import { KILL_AFTER_S, PUSH_MS } from "../../libs/server/engine-queue/scratch-tree.ts"

const UNIT = `infra/systemd/issuemill-engine-dispatcher.service`

Deno.test(`the default CPU runner reads settings on its dedicated pool`, async () => {
  const reads: string[] = []
  const pool = (name: string) =>
    Object.assign(() => {
      reads.push(name)
      // Stop the controller before it can inspect the host.
      throw new Error(`settings unavailable`)
    }, { end: () => Promise.resolve() } as postgres.Sql)

  await runDispatcher(
    new AbortController().signal,
    { sql: pool(`sql`), locks: pool(`locks`), mergeLocks: pool(`merge`), cpuSql: pool(`cpu`) },
    () => Promise.resolve(() => Promise.resolve()),
  )
  expect(reads).toEqual([`cpu`])
})

for (const outcome of [`returns`, `throws`, `setup fails`]) {
  Deno.test(`CPU control and pool shutdown when dispatch ${outcome}`, async () => {
    using time = new FakeTime()
    const stop = new AbortController()
    const update = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const events: string[] = []
    const closed: string[] = []
    const pool = (name: string) =>
      ({
        end() {
          closed.push(name)
          return Promise.resolve()
        },
      }) as postgres.Sql
    const error = new Error(outcome)
    const result = runDispatcher(
      stop.signal,
      { sql: pool(`sql`), locks: pool(`locks`), mergeLocks: pool(`merge`), cpuSql: pool(`cpu`) },
      async (updates) => {
        if (outcome === `setup fails`) throw error
        return async (signal) => {
          events.push(`dispatch`)
          updates.set(`branch`, update.promise)
          stop.abort()
          expect(signal.aborted).toBe(true)
          if (outcome === `throws`) throw error
        }
      },
      (_, signal) => {
        events.push(`start`)
        signal.addEventListener(`abort`, () => events.push(`stop`))
        return finish.promise
      },
    ).catch((cause) => cause)

    if (outcome !== `setup fails`) {
      await time.tickAsync(0)
      expect(events).toEqual([`start`, `dispatch`])
      update.resolve()
      await time.tickAsync(0)
      expect(events).toEqual([`start`, `dispatch`, `stop`])
      expect(closed).toEqual([])
    }
    finish.resolve()
    expect(await result).toBe(outcome === `returns` ? 0 : error)
    if (outcome === `setup fails`) expect(events).toEqual([])
    expect(closed.sort()).toEqual([`cpu`, `locks`, `merge`, `sql`])
  })
}

/** The values of `key` in a unit file, in order. */
function values(unit: string, key: string): string[] {
  return [...unit.matchAll(new RegExp(`^${key}=(.*)$`, `gm`))].map((match) => match[1])
}

/** `deno task <name> --urgent`, as a unit's command line names it, or null. */
function urgentTask(line: string): string | null {
  return line.match(/deno task (?:--\S+ )*([\w:-]+) --urgent /)?.[1] ?? null
}

async function taskNames(): Promise<string[]> {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  return Object.keys(config.tasks)
}

Deno.test(`a dispatcher that crash-loops stops restarting and starts its failed unit, whose one urgent push names the unit's result`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(values(unit, `Restart`)).toEqual([`on-failure`])
  // Without a limit that restarts 30s apart can reach, systemd restarts a crash loop forever.
  expect(values(unit, `RestartSec`)).toEqual([`30s`])
  expect(values(unit, `StartLimitIntervalSec`)).toEqual([`10min`])
  expect(values(unit, `StartLimitBurst`)).toEqual([`5`])
  // An auto-restart through the failed state would push on every single crash.
  expect(values(unit, `RestartMode`)).toEqual([`direct`])
  const [failed] = values(unit, `OnFailure`)
  const handler = await Deno.readTextFile(`infra/systemd/${failed}`)
  const [start] = values(handler, `ExecStart`)
  // `-`: a push that cannot go out never fails the handler. No engine-db-env.sh in front: it
  // stops on a malformed env file without running the handler, and the push would be lost.
  expect(start).toBe(`-/bin/sh %Y/../scripts/engine-dispatcher-failed.sh`)
})

Deno.test(`a dispatcher whose poll stops pinging is killed by its watchdog and sends one urgent push`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(values(unit, `WatchdogSec`)).toEqual([`30min`])
  // The ping comes from a child of the task, not the unit's main process.
  expect(values(unit, `NotifyAccess`)).toEqual([`all`])
  const [post] = values(unit, `ExecStopPost`)
  expect(post.startsWith(`-`)).toBe(true)
  expect(post).toContain(`test "$$SERVICE_RESULT" = watchdog || exit 0;`)
  expect(await taskNames()).toContain(urgentTask(post))
})

Deno.test(`a stop waits longer than a push and its kill may take`, async () => {
  const [stop] = values(await Deno.readTextFile(UNIT), `TimeoutStopSec`)
  const minutes = Number(stop.match(/^(\d+)min$/)?.[1])
  expect(minutes * 60).toBeGreaterThan(PUSH_MS / 1000 + KILL_AFTER_S)
})

Deno.test(`a stop or restart sends SIGTERM to the task's main process alone, and a SIGTERM exit stays a failure`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  // `deno task` forwards SIGTERM to the dispatcher, whose listener stops after the first signal:
  // the default control-group mode also signals it directly, and the second one kills it (143).
  expect(values(unit, `KillMode`)).toEqual([`mixed`])
  // A SIGTERM exit stays a failure, so a dispatcher killed some other way still pushes.
  expect(values(unit, `SuccessExitStatus`)).toEqual([])
})

Deno.test(`the dispatcher's tick gives gh only its login and kept environment, without inheritance`, async () => {
  const env = new Map([[`GH_TOKEN`, `login`], [`DB_HOST`, `private`], [`DB_PASS`, `private`]])
  const seen: unknown[] = []
  const { github } = tickCommands(env, (command, options) => ({
    output() {
      seen.push([command, options.clearEnv, options.env])
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new TextEncoder().encode(`main`),
        stderr: new Uint8Array(),
      })
    },
  }))
  await github.commentIssue(`acme/shop#3`, `text`)
  env.delete(`GH_TOKEN`)
  await github.commentIssue(`acme/shop#3`, `text`)
  const locale = { LANG: `en_US.UTF-8`, LC_ALL: `en_US.UTF-8` }
  expect(seen).toEqual([[`gh`, true, { ...locale, GH_TOKEN: `login` }], [`gh`, true, locale]])
})

Deno.test(`#3356 the dispatcher reads GitHub over HTTP with a login, and through gh without one`, async () => {
  const read = async (env: Map<string, string>) => {
    const seen: string[] = []
    const { github } = tickCommands(env, (command) => ({
      output() {
        seen.push(command)
        const stdout = new TextEncoder().encode(`main`)
        return Promise.resolve({ success: true, code: 0, stdout, stderr: new Uint8Array() })
      },
    }), (url) => {
      seen.push(String(url))
      return Promise.resolve(Response.json({ default_branch: `main` }))
    })
    expect(await github.defaultBranch(`acme/shop`)).toBe(`main`)
    return seen
  }
  expect(await read(new Map([[`GH_TOKEN`, `login`]])))
    .toEqual([`https://api.github.com/repos/acme/shop`])
  expect(await read(new Map())).toEqual([`gh`])
  expect(await read(new Map([[`GH_TOKEN`, ``]]))).toEqual([`gh`])
})

Deno.test(`the dispatcher's overlap check asks git in the checkout, not gh`, async () => {
  const seen: string[] = []
  const { github } = tickCommands(new Map(), (command, options) => ({
    output() {
      const args = options.args ?? []
      seen.push(command)
      const answer = args.includes(`rev-parse`)
        ? `false`
        : args.includes(`merge-base`)
        ? `a`.repeat(40)
        : ``
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new TextEncoder().encode(answer),
        stderr: new Uint8Array(),
      })
    },
  }))
  expect(await github.overlaps(`acme/shop`, `b`.repeat(40), `c`.repeat(40))).toBe(false)
  expect(seen).toEqual([`git`, `git`, `git`])
})

Deno.test(`the dispatcher reports the end of a GraphQL pause in milliseconds`, async () => {
  using _ = new FakeTime(1_799_999_999_000)
  const encoder = new TextEncoder()
  const { github, graphqlReset } = tickCommands(new Map(), () => ({
    output: () =>
      Promise.resolve({
        success: false,
        code: 1,
        stdout: encoder.encode(`[]`),
        stderr: encoder.encode(`GraphQL: API rate limit exceeded`),
      }),
  }))
  expect(graphqlReset()).toBe(0)
  await github.pendingChecks(`acme/shop#7`)
  expect(graphqlReset()).toBe(1_800_000_059_000)
})

Deno.test(`few GraphQL points hold back the spare work, while a merge read still goes out`, async () => {
  using _ = new FakeTime(1_799_999_999_000)
  let asked = 0
  let remaining = 1000
  const answer = () => {
    asked++
    const headers = {
      "x-ratelimit-remaining": `${remaining}`,
      "x-ratelimit-reset": `1800000000`,
      "x-ratelimit-resource": `graphql`,
    }
    return Promise.resolve(new Response(`{"data":{}}`, { headers }))
  }
  const env = new Map([[`GH_TOKEN`, `sample-login`]])
  const { github, shortage } = tickCommands(env, undefined, answer)
  const read = () => github.mergeView(`acme/shop#7`).catch(() => {})
  await read()
  expect(shortage()).toBeNull()
  remaining = 999
  await read()
  expect(shortage()).toEqual({ reset: 1_800_000_000_000, usedUp: false })
  await read()
  expect(asked).toBe(3)
  // Used-up points hold the same work, and are still not announced as used-up requests.
  remaining = 0
  await read()
  expect(shortage()).toEqual({ reset: 1_800_000_000_000, usedUp: false })
})

Deno.test(`#3528 the dispatcher's client pauses REST at the reset in an HTTP answer's headers`, async () => {
  using _ = new FakeTime(1_799_999_999_000)
  let asked = 0
  const refuse = () => {
    asked++
    const headers = { "x-ratelimit-remaining": `0`, "x-ratelimit-reset": `1800000000` }
    return Promise.resolve(
      new Response(`{"message":"API rate limit exceeded"}`, { status: 403, headers }),
    )
  }
  const env = new Map([[`GH_TOKEN`, `sample-login`]])
  const programs: string[] = []
  const { github, rest } = tickCommands(env, (command) => ({
    output() {
      programs.push(command)
      const none = new Uint8Array()
      return Promise.resolve({ success: false, code: 1, stdout: none, stderr: none })
    },
  }), refuse)
  for (let i = 0; i < 2; i++) await github.defaultBranch(`acme/shop`).catch(() => {})
  expect(asked).toBe(1)
  expect(rest.retryAt()).toBe(1_800_000_000_000)
  expect(rest.shortage()?.usedUp).toBe(true)
  // The merge checks in the local checkout read main's tip from GitHub first.
  const head = `b`.repeat(40)
  await expect(github.migrationsGained(`acme/shop`, `main`, head)).rejects.toThrow(`HTTP 403`)
  await expect(github.workflowsGained(`acme/shop`, `main`, head)).rejects.toThrow(`HTTP 403`)
  expect([asked, programs]).toEqual([1, []])
})

Deno.test(`the watchdog ping runs only under a watchdog, and a failed ping throws`, async () => {
  const ran: string[][] = []
  const run = (success: boolean) => (argv: string[]) => {
    ran.push(argv)
    return Promise.resolve({ success })
  }
  expect(watchdogBeat({ get: () => undefined }, run(true))).toBeUndefined()
  const env = { get: (name: string) => (name === `WATCHDOG_USEC` ? `1800000000` : undefined) }
  await watchdogBeat(env, run(true))!()
  expect(ran).toEqual([BEAT_COMMAND])
  await expect(watchdogBeat(env, run(false))!()).rejects.toThrow(`systemd-notify failed`)
})

Deno.test(`the dispatcher's loop beats the watchdog only under one, and its pass timer stops`, async () => {
  const ran: string[][] = []
  const run = (argv: string[]) => {
    ran.push(argv)
    return Promise.resolve({ success: true })
  }
  const signal = new AbortController().signal
  expect(loopDeps({ get: () => undefined }, run, signal).beat).toBeUndefined()
  const env = { get: (name: string) => (name === `WATCHDOG_USEC` ? `1800000000` : undefined) }
  const deps = loopDeps(env, run, signal)
  await deps.beat!()
  expect(ran).toEqual([BEAT_COMMAND])
  using time = new FakeTime()
  let fired = 0
  const stop = deps.every!(60_000, () => fired++)
  time.tick(120_000)
  expect(fired).toBe(2)
  stop()
  time.tick(120_000)
  expect(fired).toBe(2)
})

/**
 * The command that appends the hosts of the ntfy server (`ENGINE_NTFY_URL`, or the account tokens
 * file's `NTFY_URL`) and of `ENGINE_WOODPECKER_URL` to the engine tasks' network permission
 * (`engine-net-hosts.ts`), with the env file the task itself reads.
 */
const NET_HOSTS =
  `$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`

/**
 * The command that appends `ENGINE_ACCOUNTS_FILE` to the engine tasks' read permission
 * (`engine-read-paths.ts`), with the env file the task itself reads, so a hand run reads the file
 * that `infra/envs/.env` names.
 */
const READ_PATHS =
  `$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`

/** `flag` with {@link NET_HOSTS} and {@link READ_PATHS} shortened. */
const shorten = (flag: string) =>
  flag.replace(NET_HOSTS, `<net-hosts>`)
    .replace(
      NET_HOSTS.replace(` -R`, `,SLACK_TOKEN_KEY -R`).replace(`.ts)`, `.ts --dispatch)`),
      `<dispatch-hosts>`,
    )
    .replace(READ_PATHS, `<read-paths>`)

/** The permission flags of `task`, without the env file's flag, {@link shorten}ed. */
async function flagsOf(task: string): Promise<{ flags: string[]; script: string | undefined }> {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  // A `$(…)` inside a flag holds spaces, so a word runs on until the substitution closes.
  const words = shorten(config.tasks[task].command)
    .replace(/--env-file=\$\(.*?\) /, ``).match(/(?:\$\([^)]*\)|\S)+/g) ?? []
  return {
    flags: words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`)),
    script: words.at(-1),
  }
}

Deno.test(`the engine:dispatch task may start runs, read usage, the account token files and the deploy marker, push rescued work and pin bumps, send urgent pushes to the ntfy server the installation names, reach the host of ENGINE_WOODPECKER_URL, ping its watchdog, remove a dead run's containers, and reach nothing else`, async () => {
  const { flags, script } = await flagsOf(`engine:dispatch`)
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT,jsr.io,api.github.com:443<dispatch-hosts>`,
    `-R=./infra/envs/.env.accounts<read-paths>,$HOME/.config,$HOME/.codex/sessions,$HOME/.gemini/antigravity-cli/settings.json,$HOME/.gemini/config/hooks.json,./libs/server/engine-queue/lead-brief.md,./libs/server/engine-queue/plan-brief.md,$HOME/.local/state/issuemill/runs,$HOME/.local/state/issuemill/pins,$HOME/.local/state/issuemill/deploying,$HOME/.local/state/issuemill/deploy-held`,
    `-W=$HOME/.local/state/issuemill/runs,$HOME/.local/state/issuemill/pins`,
    `--allow-run=gh,git,deno,timeout,/usr/bin/cat,/usr/bin/which,systemctl,systemd-run,systemd-notify,loginctl,claude,claude-as,agy,gitleaks,docker`,
  ])
  expect(script).toBe(`./infra/scripts/engine-dispatch.ts`)
})

Deno.test(`the engine:dispatch task may read every brief the starter reads`, async () => {
  const { flags } = await flagsOf(`engine:dispatch`)
  const reads = flags.find((flag) => flag.startsWith(`-R=`))!.slice(3).split(`,`)
  for (const file of [LEAD_BRIEF_FILE, PLAN_BRIEF_FILE]) {
    expect(reads).toContain(`./${relative(Deno.cwd(), fromFileUrl(file))}`)
  }
})

Deno.test(`the lead brief a run gets names this installation, with no placeholder left`, async () => {
  const brief = await readLeadBrief()
  // The placeholders left, never the whole brief, so a failure stays readable.
  const places = [INSTALL_PLACE, OWNER_PLACE, MEMORY_PLACE, WOODPECKER_PLACE]
  expect(places.filter((place) => brief.includes(place))).toEqual([])
  expect(brief.includes(INSTALL_DIR)).toBe(true)
})

Deno.test(`the engine:tick task may run gh, /usr/bin/cat and gitleaks, read the accounts files the env file names, write only the runs folder, and run no other program`, async () => {
  const { flags, script } = await flagsOf(`engine:tick`)
  expect(flags).toEqual(PERMISSIONS.map(shorten))
  expect(flags.filter((flag) => flag.startsWith(`-R`))).toEqual([
    `-R=./infra/envs/.env.accounts<read-paths>`,
  ])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,/usr/bin/cat,gitleaks`,
  ])
  expect(flags.filter((flag) => flag.startsWith(`-N`))).toEqual([
    `-N=$DB_HOST:$DB_PORT,jsr.io<net-hosts>`,
  ])
  expect(flags.filter((flag) => flag.startsWith(`-W`))).toEqual([
    `-W=$HOME/.local/state/issuemill/runs`,
  ])
  expect(script).toBe(`./infra/scripts/engine-tick.ts`)
})
