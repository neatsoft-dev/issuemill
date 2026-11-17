/// <reference lib="deno.ns" />
/**
 * Holds that no Woodpecker step fetches from GitHub. The repository is private, and Woodpecker
 * hands its GitHub login only to the trusted clone image (`docker.io/woodpeckerci/plugin-git`) in
 * a plugin step, so a `git fetch` in any other step stops with "could not read Username". That
 * hid test selection (#125), broke the secret scan (#124) and would have stopped the first release
 * (#152). What a step needs from the remote, the top-level `clone:` block fetches instead: the
 * whole history, and on a release also `main` for `guard`.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"

const DIR = new URL("../.woodpecker/", import.meta.url)
const read = (name: string) => Deno.readTextFile(fromFileUrl(new URL(name, DIR)))

/** A `git` command, with any global options (`-C dir`, `-c key=value`, `--flag`), that fetches. */
const GIT_FETCH = /\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+fetch\b/

/** Whether a shell command runs `git fetch`. */
export const fetches = (command: string): boolean => GIT_FETCH.test(command)

/** Every string under a `commands` key anywhere in `node`, aliases already resolved. */
function commandsIn(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(commandsIn)
  if (node === null || typeof node !== `object`) return []
  return Object.entries(node).flatMap(([key, value]) =>
    key === `commands` ? [value].flat().map(String) : commandsIn(value)
  )
}

/** The workflow files, the switched-off deploy example among them. */
async function workflows(): Promise<string[]> {
  const names: string[] = []
  for await (const entry of Deno.readDir(DIR)) {
    if (/\.yml(\.example)?$/.test(entry.name)) names.push(entry.name)
  }
  return names.sort()
}

Deno.test(`a git fetch counts with or without global options, and other git or fetch commands do not`, () => {
  expect([
    `git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main`,
    `cd x && git -C sub fetch origin`,
    `git -c http.extraHeader=x --no-pager fetch`,
  ].map(fetches)).toEqual([true, true, true])
  expect([`git merge-base --is-ancestor a b`, `deno task fetch`, `git log fetch.ts`].map(fetches))
    .toEqual([false, false, false])
})

Deno.test(`no step in any workflow runs git fetch, since only the clone holds the GitHub login`, async () => {
  const names = await workflows()
  // A renamed folder or file must fail here, not leave nothing to check.
  expect(names).toEqual(expect.arrayContaining([`ci.yml`, `release.yml`, `deploy.yml.example`]))
  const found: { file: string; command: string }[] = []
  for (const file of names) {
    const { clone: _clone, ...rest } = parse(await read(file)) as Record<string, unknown>
    const commands = commandsIn(rest)
    expect({ file, commands: commands.length > 0 }).toEqual({ file, commands: true })
    for (const command of commands.filter(fetches)) found.push({ file, command })
  }
  expect(found).toEqual([])
})

Deno.test(`a release clones main and then the tagged commit, whole and with the trusted clone image, for guard`, async () => {
  const { clone } = parse(await read(`release.yml`)) as { clone?: Record<string, unknown> }
  // A digest makes Woodpecker distrust the image, and `commands` or `environment` turn the entry
  // into a non-plugin: either way it gets no login. `depth: 0` and `partial: false` keep the
  // whole history, so `changelog` need not deepen it. `main` fills refs/remotes/origin/main;
  // `git`, which has no `ref`, comes last and leaves the tagged commit checked out.
  const image = expect.stringMatching(/^docker\.io\/woodpeckerci\/plugin-git:[\d.]+$/)
  expect(clone).toEqual({
    main: { image, settings: { ref: `refs/heads/main`, depth: 0, partial: false } },
    git: { image, settings: { depth: 0, partial: false } },
  })
  expect(Object.keys(clone ?? {})).toEqual([`main`, `git`])
})
