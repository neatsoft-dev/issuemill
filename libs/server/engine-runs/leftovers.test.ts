import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { RunCommandResult } from "@spy4x/platform/server"
import { removeLeftovers } from "./leftovers.ts"
import { LEFTOVERS_MS, runFiles } from "./run.ts"
import { fakeFiles } from "./testing/fake-files.ts"

const ID = `0190a000-0000-7000-8000-000000000001`
const COMPOSE = `${runFiles(`/runs`, ID).dir}/compose`
/** An override as the shim writes it for a project that had nothing before the run. */
const NEW = JSON.stringify({ "x-kept": { volumes: [], networks: [] } })

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })
const failed = (stderr: string): RunCommandResult => ({
  success: false,
  code: 1,
  stdout: ``,
  stderr,
})

/** The docker calls of one project, as `removeLeftovers` makes them. */
const ps = (p: string) => [`ps`, `-aq`, `--filter`, `label=com.docker.compose.project=${p}`]
const ls = (kind: string, p: string) => [
  kind,
  `ls`,
  `--filter`,
  `label=com.docker.compose.project=${p}`,
  `--format`,
  `{{.Name}}`,
]
const calls = (p: string) => [
  ps(p),
  ls(`network`, p),
  [`network`, `rm`, `${p}_default`],
  ls(`volume`, p),
  [`volume`, `rm`, `${p}_data`],
]

/**
 * A run folder holding `overrides` (file name → text) and a docker where every project has a
 * network `<p>_default`, a volume `<p>_data` and no container.
 */
function world(overrides: Record<string, string>) {
  const files = fakeFiles()
  for (const [name, text] of Object.entries(overrides)) {
    files.writePrivate(`${COMPOSE}/${name}`, text)
  }
  const made: string[][] = []
  const clock = { at: 0 }
  const answers = (args: string[]): RunCommandResult => {
    const project = args.join(` `).match(/compose\.project=(\S+)/)?.[1]
    if (args[0] === `network` && args[1] === `ls`) return ok(`${project}_default\n`)
    if (args[0] === `volume` && args[1] === `ls`) return ok(`${project}_data\n`)
    return ok()
  }
  const docker = { answer: answers, default: answers }
  const deps = {
    files,
    runsDir: `/runs`,
    now: () => new Date(clock.at),
    docker(args: string[]) {
      made.push(args)
      return Promise.resolve(docker.answer(args))
    },
  }
  return { deps, files, docker, clock, made }
}

Deno.test(`the networks and volumes of each project the run started are removed`, async () => {
  const w = world({ "p.json": NEW, "q_2-b.json": NEW })
  expect(await removeLeftovers(w.deps, ID)).toBeUndefined()
  expect(w.made).toEqual([...calls(`p`), ...calls(`q_2-b`)])
})

Deno.test(`a run with no compose folder makes no docker call, one with a project does`, async () => {
  const none = world({})
  expect(await removeLeftovers(none.deps, ID)).toBeUndefined()
  expect(none.made).toEqual([])
  const one = world({ "p.json": NEW })
  await removeLeftovers(one.deps, ID)
  expect(one.made).toEqual(calls(`p`))
})

Deno.test(`what was there before the run is kept, and nothing left means no rm call`, async () => {
  const w = world({
    "p.json": JSON.stringify({ "x-kept": { volumes: [`p_data`], networks: [`p_default`] } }),
    "q.json": JSON.stringify({ "x-kept": { volumes: [`q_old`], networks: [] } }),
  })
  w.docker.answer = (args) =>
    args[0] === `volume` && args[1] === `ls` && args.join().includes(`project=q`)
      ? ok(`q_old\nq_new\n`)
      : w.docker.default(args)
  expect(await removeLeftovers(w.deps, ID)).toBeUndefined()
  expect(w.made).toEqual([
    ps(`p`),
    ls(`network`, `p`),
    ls(`volume`, `p`),
    ps(`q`),
    ls(`network`, `q`),
    [`network`, `rm`, `q_default`],
    ls(`volume`, `q`),
    [`volume`, `rm`, `q_new`],
  ])
})

Deno.test(`a name with a space is removed as one name, never as two`, async () => {
  const w = world({ "p.json": NEW })
  w.docker.answer = (args) =>
    args[0] === `network` && args[1] === `ls` ? ok(`a prod_default\n`) : w.docker.default(args)
  await removeLeftovers(w.deps, ID)
  expect(w.made).toContainEqual([`network`, `rm`, `a prod_default`])
})

Deno.test(`a file without a valid x-kept or with an odd name is skipped, the rest go on`, async () => {
  const w = world({
    "a-none.json": `{"services":{}}`,
    "b-text.json": `not json`,
    "c-null.json": `null`,
    "d-half.json": `{"x-kept":{"volumes":[]}}`,
    "e-types.json": `{"x-kept":{"volumes":[1],"networks":[]}}`,
    "f-huge.json": `{"pad":"${`x`.repeat(1024 * 1024)}",${NEW.slice(1)}`,
    "-x.json": NEW,
    "a.b.json": NEW,
    "x.txt": NEW,
    "p.json": NEW,
  })
  expect(await removeLeftovers(w.deps, ID)).toBeUndefined()
  expect(w.made).toEqual(calls(`p`))
  expect(w.files.reads.every((read) => read.length === 1024 * 1024)).toBe(true)
})

Deno.test(`a project that still has a container is left alone, without an error`, async () => {
  const w = world({ "p.json": NEW, "q.json": NEW })
  w.docker.answer = (args) =>
    args[0] === `ps` && args.join().includes(`project=p`) ? ok(`c9\n`) : w.docker.default(args)
  expect(await removeLeftovers(w.deps, ID)).toBeUndefined()
  expect(w.made).toEqual([ps(`p`), ...calls(`q`)])
})

Deno.test(`each failing docker call is reported once and the rest are still tried`, async () => {
  const all = [...calls(`p`), ...calls(`q`)]
  for (const [at, call] of calls(`p`).entries()) {
    const w = world({ "p.json": NEW, "q.json": NEW })
    w.docker.answer = (args) =>
      args.join() === call.join() ? failed(`boom ${at}\nmore`) : w.docker.default(args)
    expect(await removeLeftovers(w.deps, ID)).toBe(
      `removing networks and volumes failed: boom ${at}`,
    )
    // A failed ps skips its project; a failed list leaves nothing of its kind to remove.
    const skipped = at === 0 ? [1, 2, 3, 4] : at === 1 ? [2] : at === 3 ? [4] : []
    expect(w.made).toEqual(all.filter((_, i) => !skipped.includes(i)))
  }
})

Deno.test(`of several failures the first is reported, cut to 300 characters`, async () => {
  const w = world({ "p.json": NEW })
  w.docker.answer = (args) =>
    args[1] === `rm` ? failed(`${args[0]} ${`x`.repeat(400)}`) : w.docker.default(args)
  const text = await removeLeftovers(w.deps, ID)
  expect(text?.startsWith(`removing networks and volumes failed: network x`)).toBe(true)
  expect(text?.length).toBe(300)
})

Deno.test(`a thrown docker call or file read is reported and the next project still goes`, async () => {
  const w = world({ "p.json": NEW, "q.json": NEW })
  w.docker.answer = (args) => {
    if (args[1] === `rm` && args[2] === `p_default`) throw new Error(`docker threw`)
    return w.docker.default(args)
  }
  expect(await removeLeftovers(w.deps, ID)).toBe(
    `removing networks and volumes failed: docker threw`,
  )
  expect(w.made).toEqual([...calls(`p`), ...calls(`q`)])

  const read = world({ "p.json": NEW, "q.json": NEW })
  const readFrom = read.files.readFrom
  read.files.readFrom = (path, offset, length) =>
    path.endsWith(`p.json`) ? Promise.reject(new Error(`EACCES`)) : readFrom(path, offset, length)
  expect(await removeLeftovers(read.deps, ID)).toBe(`removing networks and volumes failed: EACCES`)
  expect(read.made).toEqual(calls(`q`))

  const list = world({ "p.json": NEW })
  list.files.list = () => Promise.reject(new Error(`EIO`))
  expect(await removeLeftovers(list.deps, ID)).toBe(`removing networks and volumes failed: EIO`)
})

Deno.test(`no docker call starts once the step has run for LEFTOVERS_MS`, async () => {
  const w = world({ "p.json": NEW, "q.json": NEW })
  w.docker.answer = (args) => {
    // Three calls fit: the third starts exactly at the limit.
    w.clock.at += LEFTOVERS_MS / 2
    return w.docker.default(args)
  }
  expect(await removeLeftovers(w.deps, ID)).toBe(
    `removing networks and volumes failed: not finished within 60 seconds`,
  )
  expect(w.made).toEqual(calls(`p`).slice(0, 3))
})
