import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { type DryRunDeps, dryRunEnv, PERMISSIONS, reviewEnv, siteHost } from "./engine-review.ts"
import { pushCommand, signalsArgv } from "../../libs/server/engine-review/+lib.ts"
import type { RunAccount } from "../../libs/server/engine-settings/+lib.ts"
import type { SignInReading } from "../../libs/server/engine-runs/+lib.ts"
import { Provider } from "../../libs/domain/engine/provider.ts"

/** The substitution that appends the ntfy server's host, as `engine:tick` has it. */
const NET_HOSTS =
  `$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`

Deno.test(`the engine:review task reaches only the database and the hosts engine-net-hosts.ts names, writes only the runs folder and runs only systemctl, systemd-run, deno, bun, gh, the two Claude launchers and gitleaks`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  // The substitution holds spaces, so it is shortened before the command is split on them.
  const words = config.tasks[`engine:review`].command
    .replace(NET_HOSTS, `<net-hosts>`).replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual(PERMISSIONS.map((flag) => flag.replace(NET_HOSTS, `<net-hosts>`)))
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT<net-hosts>`,
    `-R`,
    `-W=$HOME/.local/state/issuemill/runs`,
    `--allow-run=systemctl,systemd-run,deno,bun,gh,claude,claude-as,gitleaks`,
  ])
})

Deno.test(`the review unit only starts the runs, with claude and deno on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-review.service`)
  expect(unit).toMatch(/^TimeoutStartSec=165min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:%h\/\.deno\/bin:/m)
  expect(unit).toMatch(
    /^ExecStart=\/bin\/sh %Y\/\.\.\/scripts\/engine-db-env\.sh %h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:review$/m,
  )
})

Deno.test(`the review timer runs at 07:00 and catches up a missed day`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-review.timer`)
  expect(timer).toMatch(/^OnCalendar=\*-\*-\* 07:00$/m)
  expect(timer).toMatch(/^Persistent=true$/m)
})

Deno.test(`the push a review run is told to use is a task this repository defines`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  const task = pushCommand().match(/ (engine:[\w-]+) push$/)?.[1]
  expect(task).toBe(`engine:agent-run`)
  expect(task! in config.tasks).toBe(true)
})

Deno.test(`a review's commands get HOME and PATH only, never another setting`, () => {
  const env = new Map([
    [`HOME`, `/home/owner`],
    [`PATH`, `/usr/bin`],
    [`DB_PASSWORD`, `secret`],
    [`GH_TOKEN`, `token`],
  ])
  expect(reviewEnv((name) => env.get(name))).toEqual({ HOME: `/home/owner`, PATH: `/usr/bin` })
})

Deno.test(`the site host is read from the checkout's signals env file, that key only, or null`, async () => {
  const paths: string[] = []
  const file = `UMAMI_TOKEN=hunter2\nSIGNALS_SITE_HOST="example.com" # the site\n`
  const read = (text: string | null) => (path: string) => {
    paths.push(path)
    return Promise.resolve(text)
  }
  expect(await siteHost(`/c/seed`, read(file))).toBe(`example.com`)
  expect(paths).toEqual([`/c/seed/infra/envs/.env.signals`])
  expect(await siteHost(`/c/seed`, read(null))).toBe(null)
  expect(await siteHost(`/c/seed`, read(`UMAMI_TOKEN=hunter2\n`))).toBe(null)
})

Deno.test(`a signals env file that does not parse fails naming the file, never a value from it`, async () => {
  for (
    const text of [
      `UMAMI_TOKEN="hunter2\n`,
      `hunter2\n`,
      `hunter2 x=1\n`,
      `A=hunter2\r\n`,
      `A=hunter2\rB=1\n`,
    ]
  ) {
    const error = await siteHost(`/c/seed`, () => Promise.resolve(text)).then(
      () => null,
      (error: Error) => error,
    )
    expect(error?.message).toContain(`/c/seed/infra/envs/.env.signals`)
    expect(error?.message).not.toContain(`hunter2`)
  }
})

const CWD = `/home/owner/code/widgets`
const SETUP_TOKEN = `sk-ant-oat01-fake`
const API_KEY = `sk-ant-api03-fake`
/** The gh shim first, or the `harness-rules` mod rewrites each command and no allow rule matches. */
const DRY_PATH = `/home/owner/.claude/mods/harness-rules/bin:/usr/bin`

/** Ports for {@link dryRunEnv}: `account` as the checkout's run account, `reading` as its sign-in. */
function dryDeps(
  account: RunAccount,
  reading: SignInReading,
  provider = Provider.Claude,
  env = new Map([[`HOME`, `/home/owner`], [`PATH`, `/usr/bin`]]),
) {
  const calls = { runAccount: [] as string[], signIn: [] as string[] }
  const deps: DryRunDeps = {
    runAccount: (cwd) => {
      calls.runAccount.push(cwd)
      return Promise.resolve(account)
    },
    signIn: (name) => {
      calls.signIn.push(name)
      return Promise.resolve(reading)
    },
    provider: () => Promise.resolve(provider),
    get: (name) => env.get(name),
  }
  return { deps, calls }
}

Deno.test(`a dry run with a setup token uses its named launcher with HOME and PATH only`, async () => {
  const { deps, calls } = dryDeps({ account: `neatsoft`, problem: null }, { signIn: SETUP_TOKEN })
  expect(await dryRunEnv(deps, CWD)).toEqual({
    command: [`claude-as`, `neatsoft`],
    env: { HOME: `/home/owner`, PATH: DRY_PATH },
  })
  expect(calls).toEqual({ runAccount: [CWD], signIn: [`neatsoft`] })
})

Deno.test(`a dry run of a project without an eligible Claude account reads no sign-in`, async () => {
  for (const provider of [Provider.Codex, Provider.Antigravity]) {
    const { deps, calls } = dryDeps(
      { account: `openai`, problem: null },
      { signIn: SETUP_TOKEN },
      provider,
    )
    expect(await dryRunEnv(deps, CWD)).toHaveProperty(`refused`)
    expect(calls.signIn).toEqual([])
  }
})

Deno.test(`a dry run with an API key gets HOME, PATH and ANTHROPIC_API_KEY only`, async () => {
  const { deps } = dryDeps({ account: `neatsoft`, problem: null }, { signIn: API_KEY })
  expect(await dryRunEnv(deps, CWD)).toEqual({
    command: [`claude`],
    env: { HOME: `/home/owner`, PATH: DRY_PATH, ANTHROPIC_API_KEY: API_KEY },
  })
})

Deno.test(`a dry run of a project in no group or a deleted one is refused with the problem`, async () => {
  for (const problem of [`Project widgets belongs to no group`, `Group a was deleted`]) {
    const { deps, calls } = dryDeps({ account: null, problem }, { signIn: SETUP_TOKEN })
    expect(await dryRunEnv(deps, CWD)).toEqual({
      refused: `the dry run cannot sign in: ${problem}`,
    })
    expect(calls.signIn).toEqual([])
  }
})

Deno.test(`a dry run whose account has an unusable sign-in is refused with the cause and no token text`, async () => {
  const cause = `token holds an Anthropic API key, so move it to api-key`
  const { deps } = dryDeps({ account: `neatsoft`, problem: null }, { signIn: null, cause })
  const answer = await dryRunEnv(deps, CWD)
  expect(answer).toEqual({
    refused: `the dry run cannot sign in as neatsoft: No sign-in for account neatsoft: ${cause}`,
  })
  expect(JSON.stringify(answer)).not.toContain(`sk-ant`)
})

Deno.test(`a dry run whose account has no sign-in is refused, naming the account`, async () => {
  const { deps } = dryDeps({ account: `neatsoft`, problem: null }, { signIn: null })
  expect(await dryRunEnv(deps, CWD)).toEqual({
    refused: `the dry run cannot sign in as neatsoft: No sign-in for account neatsoft`,
  })
})

Deno.test(`a dry run's claude receives no credentials`, async () => {
  const engine = new Map([
    [`HOME`, `/home/owner`],
    [`PATH`, `/usr/bin`],
    [`DB_PASSWORD`, `engine-db-secret`],
    [`GH_TOKEN`, `engine-gh-secret`],
    [`CLAUDE_CODE_OAUTH_TOKEN`, `engine-own-token`],
  ])
  const { deps } = dryDeps(
    { account: `neatsoft`, problem: null },
    { signIn: SETUP_TOKEN },
    Provider.Claude,
    engine,
  )
  const answer = await dryRunEnv(deps, CWD)
  expect(answer).toEqual({
    command: [`claude-as`, `neatsoft`],
    env: { HOME: `/home/owner`, PATH: DRY_PATH },
  })
  for (const secret of [`engine-db-secret`, `engine-gh-secret`, `engine-own-token`]) {
    expect(JSON.stringify(answer)).not.toContain(secret)
  }
})

Deno.test(`a group's dry run signs in as the Claude account a read would start on`, async () => {
  const entry = { weight: 1, starts: 0 }
  const codex = { account: `openai`, provider: Provider.Codex, ...entry }
  const claude = { account: `work`, provider: Provider.Claude, ...entry }
  const pool = { group: `g`, members: new Map(), reason: null, available: [codex, claude] }
  const run = { account: null, problem: null, pool }
  const { deps, calls } = dryDeps(run, { signIn: SETUP_TOKEN }, Provider.Codex)
  await dryRunEnv(deps, CWD)
  expect(calls.signIn).toEqual([`work`])

  const none = { ...run, pool: { ...pool, available: [codex] } }
  const refused = dryDeps(none, { signIn: SETUP_TOKEN }, Provider.Codex)
  expect(await dryRunEnv(refused.deps, CWD)).toEqual({
    refused: `the dry run cannot sign in: no eligible Claude account in its group`,
  })
  expect(refused.calls.signIn).toEqual([])

  const reason = `Group Clients has no account`
  const empty = dryDeps({ ...run, pool: { ...pool, reason, available: [] } }, {
    signIn: SETUP_TOKEN,
  })
  expect(await dryRunEnv(empty.deps, CWD)).toEqual({
    refused: `the dry run cannot sign in: ${reason}`,
  })
})

Deno.test(`signalsArgv builds exact argv for bun and deno runners`, () => {
  expect(signalsArgv(`bun`, `.signals/2027-01-02`)).toEqual([
    `bun`,
    `run`,
    `signals`,
    `--days`,
    `1`,
    `--out`,
    `.signals/2027-01-02`,
  ])
  expect(signalsArgv(`deno`, `.signals/2027-01-02`)).toEqual([
    `deno`,
    `task`,
    `signals`,
    `--days`,
    `1`,
    `--out`,
    `.signals/2027-01-02`,
  ])
})
