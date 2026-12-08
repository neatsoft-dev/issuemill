/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS, PR_IS_MINE_IN_HOME, prIsMineScript, tmpParent } from "./engine-experiment.ts"

const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })

Deno.test(`the engine:experiment task runs only git, gh, gitleaks and pr-is-mine, reads and writes only the temporary parent and reaches no network itself`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  expect(config.tasks[`engine:experiment`].command.replace(/ --env-file=\$\(.*?\)(?= -)/, ``))
    .toBe(`deno run ${PERMISSIONS.join(` `)} ./infra/scripts/engine-experiment.ts`)
  const tmp = `$(test -n "$TMPDIR" && echo $TMPDIR || echo /tmp)`
  expect([...PERMISSIONS]).toEqual([
    `--no-prompt`,
    `-E`,
    `-R=${tmp}`,
    `-W=${tmp}`,
    `--allow-run=git,gh,gitleaks,$(test -n "$PR_IS_MINE_SH" && echo $PR_IS_MINE_SH || ` +
    `echo $HOME/${PR_IS_MINE_IN_HOME})`,
  ])
})

Deno.test(`the temporary folder goes in TMPDIR or /tmp, never a relative path`, () => {
  expect(tmpParent(env({}))).toBe(`/tmp`)
  expect(tmpParent(env({ TMPDIR: `/run/user/1000/` }))).toBe(`/run/user/1000`)
  expect(() => tmpParent(env({ TMPDIR: `tmp` }))).toThrow(`TMPDIR must be absolute`)
})

Deno.test(`pr-is-mine is PR_IS_MINE_SH, else the dotfiles copy under HOME, else an error`, () => {
  expect(prIsMineScript(env({ PR_IS_MINE_SH: `/opt/pr-is-mine.sh`, HOME: `/home/u` })))
    .toBe(`/opt/pr-is-mine.sh`)
  expect(prIsMineScript(env({ HOME: `/home/u` })))
    .toBe(`/home/u/sync/code/dotfiles/tools/pr-is-mine.sh`)
  expect(() => prIsMineScript(env({}))).toThrow(`set PR_IS_MINE_SH or HOME`)
})
