/**
 * The logic of `infra/bin/docker`, the `docker` every run finds first on its `PATH`: it labels the
 * containers a run starts with `agent-run=<id>`, so `finish` can remove them when the run ends; a
 * Compose project's override also records what `finish` must keep (`leftovers.ts`). The
 * shim finds the real docker and execs it with the arguments `infra/scripts/docker-label.ts`
 * prints through {@link shellQuote}; any failure here leaves the original arguments. Ported from
 * the old engine's `src/docker-label.ts` (docs/engine-runs.md, "Inside a run").
 *
 * @module
 */
import { dirname, join, resolve } from "@std/path"
import type { FileSystemPort, RunCommandResult } from "@spy4x/platform/server"

/** Docker's global options that take a value (also given as `--opt=value`). */
const DOCKER_VALUE = [
  `-H`,
  `--host`,
  `-c`,
  `--context`,
  `--config`,
  `-l`,
  `--log-level`,
  `--tlscacert`,
  `--tlscert`,
  `--tlskey`,
]
const DOCKER_FLAGS = [`-D`, `--debug`, `--tls`, `--tlsverify`]
/** Compose's own options before its command that take a value; `-f` among them. */
const COMPOSE_VALUE = [
  `-f`,
  `--file`,
  `-p`,
  `--project-name`,
  `--project-directory`,
  `--profile`,
  `--env-file`,
  `--ansi`,
  `--progress`,
  `--parallel`,
]
const COMPOSE_FLAGS = [`--all-resources`, `--compatibility`, `--dry-run`]
/** A plain Compose project name, safe as a file name; `leftovers.ts` reads the files by it. */
export const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]*$/
/** What default discovery looks for, in order, and each one's override file. */
const COMPOSE_NAMES: [string, string[]][] = [
  [`compose.yaml`, [`compose.override.yaml`, `compose.override.yml`]],
  [`compose.yml`, [`compose.override.yml`, `compose.override.yaml`]],
  [`docker-compose.yml`, [`docker-compose.override.yml`, `docker-compose.override.yaml`]],
  [`docker-compose.yaml`, [`docker-compose.override.yaml`, `docker-compose.override.yml`]],
]

/** One option parsed off the front of `args`. */
interface Option {
  name: string
  value?: string
  /** The words it took: `-f x` is two, `--file=x` one. */
  words: string[]
}

/**
 * Split `args` into the leading options (by the given value and flag lists) and the rest, which
 * starts at the command. `null` on an option neither list knows, so the caller passes through.
 */
export function splitOptions(
  args: string[],
  valued: string[],
  flags: string[],
): { options: Option[]; rest: string[] } | null {
  const options: Option[] = []
  let i = 0
  while (i < args.length && args[i].startsWith(`-`)) {
    const word = args[i]
    const eq = word.indexOf(`=`)
    const name = eq > 0 ? word.slice(0, eq) : word
    if (flags.includes(name) && eq < 0) {
      options.push({ name, words: [word] })
      i++
    } else if (valued.includes(name) && eq > 0) {
      options.push({ name, value: word.slice(eq + 1), words: [word] })
      i++
    } else if (valued.includes(name) && i + 1 < args.length) {
      options.push({ name, value: args[i + 1], words: [word, args[i + 1]] })
      i += 2
    } else return null
  }
  return { options, rest: args.slice(i) }
}

/** What to do with one docker command line. */
export type Plan =
  | { kind: `as-is` }
  | { kind: `label`; args: string[] }
  | { kind: `compose`; docker: string[]; compose: Option[]; rest: string[] }

/**
 * How `args` (the words after `docker`) get labelled for run `id`: `run`, `create` and
 * `container run|create` take `--label agent-run=<id>` after the command; `compose … up|create|run`
 * needs an override file; anything else, or anything unparsable, goes as it is.
 */
export function plan(args: string[], id: string): Plan {
  const docker = splitOptions(args, DOCKER_VALUE, DOCKER_FLAGS)
  if (!docker) return { kind: `as-is` }
  const { rest } = docker
  const at = docker.options.flatMap((o) => o.words).length
  const label = [`--label`, `agent-run=${id}`]
  const insert = (n: number) => ({
    kind: `label` as const,
    args: [...args.slice(0, n), ...label, ...args.slice(n)],
  })
  if ([`run`, `create`].includes(rest[0])) return insert(at + 1)
  if (rest[0] === `container` && [`run`, `create`].includes(rest[1])) return insert(at + 2)
  if (rest[0] !== `compose`) return { kind: `as-is` }
  const compose = splitOptions(rest.slice(1), COMPOSE_VALUE, COMPOSE_FLAGS)
  if (!compose || ![`up`, `create`, `run`].includes(compose.rest[0])) return { kind: `as-is` }
  // `-f -` reads stdin, which the checks below would use up.
  if (compose.options.some((o) => isFile(o) && o.value === `-`)) return { kind: `as-is` }
  return {
    kind: `compose`,
    docker: args.slice(0, at),
    compose: compose.options,
    rest: compose.rest,
  }
}

function isFile(option: Option): boolean {
  return option.name === `-f` || option.name === `--file`
}

/** What {@link labelled} needs from the machine. */
export interface LabelDeps {
  /** The real docker binary. */
  docker: string
  run(command: string[]): Promise<RunCommandResult>
  fs: Pick<FileSystemPort, `exists` | `readText` | `writeText` | `mkdirp`>
  env(name: string): string | undefined
  cwd: string
  /** The run's own folder (`<runs folder>/<id>`); the override files go under it. */
  runDir: string
}

/**
 * The Compose files `docker compose` would read: the `-f` options; else `COMPOSE_FILE`; else the
 * first default name in the project folder or a parent, with its override file beside it.
 */
export async function composeFiles(
  compose: Option[],
  deps: Pick<LabelDeps, `fs` | `env` | `cwd`>,
): Promise<string[] | null> {
  const given = compose.filter(isFile).map((o) => o.value!)
  if (given.length) return given
  const fromEnv = deps.env(`COMPOSE_FILE`)
  if (fromEnv) return fromEnv.split(deps.env(`COMPOSE_PATH_SEPARATOR`) || `:`).filter(Boolean)
  const project = compose.findLast((o) => o.name === `--project-directory`)?.value
  for (let dir = resolve(deps.cwd, project ?? `.`);; dir = dirname(dir)) {
    for (const [name, overrides] of COMPOSE_NAMES) {
      if (!await deps.fs.exists(join(dir, name))) continue
      const override = []
      for (const o of overrides) {
        if (await deps.fs.exists(join(dir, o))) {
          override.push(join(dir, o))
          break
        }
      }
      return [join(dir, name), ...override]
    }
    if (dir === dirname(dir)) return null
  }
}

/**
 * Whether `dir` sits inside a main git checkout: the nearest `.git` upward is a folder (it holds
 * `HEAD`). A worktree's `.git` is a file, and a folder outside git has none. The owner's live
 * Compose projects live in main checkouts, so they are never labelled, even right after a `down`.
 */
export async function inMainCheckout(dir: string, deps: Pick<LabelDeps, `fs`>): Promise<boolean> {
  for (;; dir = dirname(dir)) {
    if (await deps.fs.exists(join(dir, `.git`))) {
      return await deps.fs.exists(join(dir, `.git`, `HEAD`)).catch(() => false)
    }
    if (dir === dirname(dir)) return false
  }
}

/**
 * The volumes and networks of the project that are somebody else's: those that carried its label
 * before the run's first labelled command, as the override at `path` records them for `finish` to
 * keep. A later command copies the first record. `undefined`, which keeps everything, when that is
 * not known: the command talks to a daemon other than the default one, a list fails, or the old
 * override cannot be read or has no record.
 */
async function keptBefore(
  docker: string[],
  filter: string,
  path: string,
  deps: LabelDeps,
): Promise<unknown> {
  // A `DOCKER_CONFIG` can name another current context.
  const elsewhere = [`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`].some((v) => deps.env(v))
  if (docker.length || elsewhere) return undefined
  try {
    const old = await deps.fs.readText(path)
    if (old !== null) return JSON.parse(old)[`x-kept`]
    const names = async (kind: `volume` | `network`) => {
      const format = [`--filter`, filter, `--format`, `{{.Name}}`]
      const list = await deps.run([deps.docker, kind, `ls`, ...format])
      if (!list.success) throw new Error(`${kind} ls failed`)
      return list.stdout.split(`\n`).filter(Boolean)
    }
    return { volumes: await names(`volume`), networks: await names(`network`) }
  } catch {
    return undefined
  }
}

/**
 * The full argument list for a `compose` plan, or `null` to pass the command through: the Compose
 * project must parse, sit outside a main git checkout ({@link inMainCheckout}), and every container
 * it already has must carry this run's label, so a live project a run redeploys is never labelled
 * (and never removed). The override that labels every service is written to
 * `<run folder>/compose/<project>.json`, one per project, so reruns overwrite it.
 */
export async function labelled(
  p: Extract<Plan, { kind: `compose` }>,
  id: string,
  deps: LabelDeps,
): Promise<string[] | null> {
  const files = await composeFiles(p.compose, deps)
  if (!files) return null
  const project = p.compose.findLast((o) => o.name === `--project-directory`)?.value
  if (await inMainCheckout(resolve(deps.cwd, project ?? dirname(files[0])), deps)) return null
  const fileArgs = files.flatMap((f) => [`-f`, f])
  const others = p.compose.filter((o) => !isFile(o)).flatMap((o) => o.words)
  const base = [deps.docker, ...p.docker, `compose`, ...others, ...fileArgs]
  const config = await deps.run([...base, `--profile`, `*`, `config`, `--format`, `json`])
  if (!config.success) return null
  const { name, services } = JSON.parse(config.stdout) as {
    name: string
    services?: Record<string, unknown>
  }
  if (!PROJECT_NAME.test(name)) return null
  const filter = `label=com.docker.compose.project=${name}`
  const ps = await deps.run([deps.docker, ...p.docker, `ps`, `-a`, `-q`, `--filter`, filter])
  if (!ps.success) return null
  const ids = ps.stdout.split(/\s+/).filter(Boolean)
  if (ids.length) {
    const format = `{{index .Config.Labels "agent-run"}}`
    const inspect = await deps.run([deps.docker, ...p.docker, `inspect`, `-f`, format, ...ids])
    if (!inspect.success) return null
    // One line per container, empty for a container without the label.
    const labels = inspect.stdout.split(`\n`).slice(0, ids.length)
    if (labels.length < ids.length || labels.some((label) => label.trim() !== id)) return null
  }
  const labels = { labels: { "agent-run": id } }
  const dir = join(deps.runDir, `compose`)
  await deps.fs.mkdirp(dir)
  const path = join(dir, `${name}.json`)
  const override = {
    services: Object.fromEntries(Object.keys(services ?? {}).map((s) => [s, labels])),
    // Left out of the JSON when undefined: `finish` then removes none of the project's.
    "x-kept": await keptBefore(p.docker, filter, path, deps),
  }
  await deps.fs.writeText(path, JSON.stringify(override, null, 2) + `\n`)
  return [...p.docker, `compose`, ...others, ...fileArgs, `-f`, path, ...p.rest]
}

/** The arguments to exec the real docker with: labelled when the command starts containers. */
export async function rewrite(args: string[], deps: LabelDeps): Promise<string[]> {
  const id = deps.env(`AGENT_RUN_ID`)
  if (!id) return args
  const p = plan(args, id)
  if (p.kind === `as-is`) return args
  if (p.kind === `label`) return p.args
  try {
    return await labelled(p, id, deps) ?? args
  } catch {
    return args
  }
}

/**
 * `args` as one line `sh` can `eval` after `set --`: each argument single-quoted, its own single
 * quotes closed, escaped and reopened, so quotes, `$()`, backticks and newlines stay literal words.
 */
export function shellQuote(args: string[]): string {
  return args.map((arg) => `'${arg.replaceAll(`'`, `'\\''`)}'`).join(` `)
}
