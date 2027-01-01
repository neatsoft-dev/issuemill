/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-direction-review.ts"

/** The substitution that appends the ntfy server's host, as `engine:tick` has it. */
const NET_HOSTS =
  `$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`

Deno.test(`the engine:direction-review task reaches only the database and the hosts engine-net-hosts.ts names, writes only the runs folder and runs only systemctl, systemd-run, git, gh, the two Claude launchers and gitleaks`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  // The substitution holds spaces, so it is shortened before the command is split on them.
  const words = config.tasks[`engine:direction-review`].command
    .replace(NET_HOSTS, `<net-hosts>`).replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual(PERMISSIONS.map((flag) => flag.replace(NET_HOSTS, `<net-hosts>`)))
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT<net-hosts>`,
    `-R`,
    `-W=$HOME/.local/state/issuemill/runs`,
    `--allow-run=systemctl,systemd-run,git,gh,claude,claude-as,gitleaks`,
  ])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-direction-review.ts`)
})

Deno.test(`the direction review unit only starts the runs, with claude and git on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-direction-review.service`)
  expect(unit).toMatch(/^Type=oneshot$/m)
  expect(unit).toMatch(/^TimeoutStartSec=150min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:%h\/\.deno\/bin:/m)
  expect(unit).toMatch(
    /^ExecStart=\/bin\/sh %Y\/\.\.\/scripts\/engine-db-env\.sh %h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:direction-review$/m,
  )
})

Deno.test(`the direction review timer runs on Monday at 06:00 and catches up a missed week`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-direction-review.timer`)
  expect(timer).toMatch(/^OnCalendar=Mon \*-\*-\* 06:00$/m)
  expect(timer).toMatch(/^Persistent=true$/m)
  expect(timer).toMatch(/^WantedBy=timers\.target$/m)
})
