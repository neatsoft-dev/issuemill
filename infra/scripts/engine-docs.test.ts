import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-docs.ts"

const ENV_FILE =
  `--env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod)`
/** The substitution that appends the ntfy server's host, as `engine:tick` has it. */
const NET_HOSTS =
  `$(deno run --no-prompt ${ENV_FILE} -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`
/** The substitution that appends the folder of the worktrees. */
const WORKTREES =
  `$(deno run --no-prompt ${ENV_FILE} -E=ENGINE_CODE_ROOT ./infra/scripts/engine-read-paths.ts worktrees)`

const short = (text: string) =>
  text.replace(NET_HOSTS, `<net-hosts>`).replace(WORKTREES, `<worktrees>`)

Deno.test(`the engine:docs task reaches only the database and the hosts engine-net-hosts.ts names, and writes only the runs, the pins and the worktrees`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  // The substitutions hold spaces, so they are shortened before the command is split on them.
  const words = short(config.tasks[`engine:docs`].command).replace(`${ENV_FILE} `, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`))
  expect(flags).toEqual(PERMISSIONS.map(short))
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT<net-hosts>`,
    `-R`,
    `-W=$HOME/.local/state/issuemill/runs,$HOME/.local/state/issuemill/pins<worktrees>`,
    `--allow-run=gh,git,timeout,systemctl,systemd-run,claude,claude-as,gitleaks`,
  ])
})

Deno.test(`the docs unit signs gh in from the token file, with claude and deno on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-docs.service`)
  expect(unit).toMatch(/^TimeoutStartSec=55min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:%h\/\.deno\/bin:/m)
  expect(unit).toMatch(/^EnvironmentFile=-%h\/\.config\/issuemill\/github\.env$/m)
  expect(unit).toMatch(
    /^ExecStart=\/bin\/sh %Y\/\.\.\/scripts\/engine-db-env\.sh %h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:docs$/m,
  )
})

Deno.test(`the docs timer runs a pass every ten minutes at night`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-docs.timer`)
  expect(timer).toMatch(/^OnCalendar=\*-\*-\* 02\.\.08:00\/10$/m)
  expect(timer).toMatch(/^WantedBy=timers\.target$/m)
})
