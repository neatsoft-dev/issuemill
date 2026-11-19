/**
 * The pin bump before a release wake (docs/engine-queue.md, "Pin bump"), ported from the old
 * engine's `src/pin-bump.ts`: when an item wakes because the `jsr:` version it waits for is
 * published, the tick moves the exact pins of that package on the issue's open pull request branch
 * and pushes one commit, so the woken lead finds the app on the new version. The result, pushed,
 * nothing to move or stopped at a step, becomes the woken item's reason ({@link PinBump}).
 *
 * Every command runs through the injected {@link PinBumpPorts.run}, each argument its own array
 * element, never through a shell. The branch name comes from GitHub and is untrusted: it is checked
 * by {@link safeBranch} before any git command sees it, and the versions come only from refs that
 * match {@link JSR_REF}. The work happens in a detached worktree of the project's main checkout in
 * a fresh temporary folder, removed on every path.
 *
 * @module
 */
import { join } from "@std/path"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { type } from "arktype"
import { OWNER } from "@server/engine-waiting/classify.ts"
import { ISSUE_REF, JSR_REF } from "./refs.ts"
import { beforeDeadline } from "./rescue.ts"

/** How long one `gh` read or `git` step other than the push may take. */
export const STEP_MS = 120_000
/** How long one `deno install` may take. */
export const INSTALL_MS = 600_000
/** How long the push may take: it runs the repository's pre-push hook. */
export const PUSH_MS = 900_000
/** How long `timeout` waits after its SIGTERM before it kills the push's process group. */
const KILL_AFTER_S = 5
/** The time past a step's deadline its call still waits for, before it answers without it. */
const GRACE_MS = 10_000
/** The most `deno install` runs one bump spends on getting {@link LOCK} to settle. */
export const LOCK_ROUNDS = 6
/** The longest output tail a stopped step names. */
const TAIL_CHARS = 300
/** The file names that hold an app's pins. */
const MANIFESTS = [`deno.json`, `deno.jsonc`]
/** The file `deno install` rewrites. */
const LOCK = `deno.lock`
/** The `git` modes of a regular file: any other entry, a symlink above all, may lead outside. */
const REGULAR_MODES = [`100644`, `100755`]
/** An exact version in a manifest; a range such as `^1.2.0` does not match. */
const EXACT_VERSION = String.raw`\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?`
/** The fields of `gh pr list` that pick the branch. */
const PR_FIELDS = `number,headRefName,author,isCrossRepository,closingIssuesReferences`

/** The open pull requests of a repository, as `gh pr list --json <PR_FIELDS>` gives them. */
const OpenPulls = type({
  number: `number.integer > 0`,
  headRefName: `string`,
  author: type({ login: `string` }).or(`null`),
  isCrossRepository: `boolean`,
  closingIssuesReferences: type({
    number: `number.integer`,
    repository: { name: `string`, owner: { login: `string` } },
  }).array().or(`null`),
}).array()

/** Runs one command; `runCommand` from `@spy4x/platform/server/run-command` is one. */
export type PinRun = (
  argv: string[],
  options: { signal: AbortSignal; cwd?: string },
) => Promise<RunCommandResult>

/** The files a bump reads and writes, as `runtimeFileSystem` gives them. */
export interface PinFiles {
  readText(path: string): Promise<string | null>
  writeText(path: string, text: string): Promise<void>
  mkdirp(path: string): Promise<void>
  makeTempDir(parent: string): Promise<string>
  removeTree(path: string): Promise<void>
}

/** {@link PinFiles} over the runtime's file system. */
export const runtimePinFiles: PinFiles = {
  readText: (path) => runtimeFileSystem.readText(path),
  writeText: (path, text) => runtimeFileSystem.writeText(path, text),
  mkdirp: (path) => runtimeFileSystem.mkdirp(path),
  makeTempDir: (parent) => runtimeFileSystem.makeTempDir!(parent),
  removeTree: (path) => runtimeFileSystem.removeTree!(path),
}

/** What a bump needs from the host. */
export interface PinBumpPorts {
  run: PinRun
  files: PinFiles
  /** The home folder: main checkouts are `<home>/sync/code/<name>`. */
  home: string
  /** How long the push may take; {@link PUSH_MS} unless a test shortens it. */
  pushMs?: number
}

/**
 * Bumps the pins of the item `issue` to the published versions `refs` and answers what happened, in
 * words, for its reason. Never throws.
 */
export type PinBump = (issue: string, refs: readonly string[]) => Promise<string>

/** A step that stopped the bump: what the reason names. */
class BumpStop extends Error {}

/**
 * Whether GitHub's head branch name `name` is safe in `refs/heads/<name>`: the rules of
 * `git check-ref-format` over an allowlist of characters, so no option, space or control character
 * ever reaches a command.
 */
export function safeBranch(name: string): boolean {
  return name.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9_./+=#-]*$/.test(name) &&
    !/\.\.|\/\/|\/\.|@\{|\.lock(\/|$)|[/.]$/.test(name)
}

/** The parts of an exact version: its three numbers and its pre-release identifiers. */
function partsOf(version: string): { core: number[]; pre: string[] } {
  const dash = version.indexOf(`-`)
  const core = (dash < 0 ? version : version.slice(0, dash)).split(`.`).map(Number)
  return { core, pre: dash < 0 ? [] : version.slice(dash + 1).split(`.`) }
}

/** Semver precedence of the exact versions `a` and `b`: negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const x = partsOf(a)
  const y = partsOf(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  // A version without a pre-release is above one with it.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const [np, nq] = [/^\d+$/.test(p), /^\d+$/.test(q)]
    if (np && nq) return Number(p) - Number(q)
    if (np !== nq) return np ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

/**
 * Matches each exact pin of package `@scope/base` inside a quoted manifest string:
 * `jsr:<name>@<v>`, the prefix form `jsr:/<name>@<v>/` and the npm copy
 * `npm:@jsr/<scope>__<base>@<v>`, each with or without a `/subpath`. The `@` right after the name
 * keeps a longer name with the same prefix out. Groups: the specifier, an optional `=`, the
 * version. Scope and base are {@link JSR_REF}'s, so they hold no character a regular expression
 * reads as special.
 */
function pinPattern(scope: string, base: string): RegExp {
  const specifier = `jsr:/?@${scope}/${base}|npm:@jsr/${scope}__${base}`
  return new RegExp(`(?<=")(${specifier})@(=?)(${EXACT_VERSION})(?=["/])`, `g`)
}

/** One package to move: its name, the version and the pattern of its pins. */
interface Wanted {
  name: string
  version: string
  pattern: RegExp
}

/** The packages `refs` ask for; two versions of one package stop the bump. */
function wantedOf(refs: readonly string[]): Wanted[] {
  const wanted = new Map<string, Wanted>()
  for (const ref of refs) {
    const match = JSR_REF.exec(ref)
    if (!match) throw new BumpStop(`${ref.slice(0, 120)} is no exact jsr: version`)
    const [, scope, base, version] = match
    const name = `@${scope}/${base}`
    const other = wanted.get(name)
    if (other && other.version !== version) {
      throw new BumpStop(`it waits on two versions of ${name}: ${other.version} and ${version}`)
    }
    wanted.set(name, { name, version, pattern: pinPattern(scope, base) })
  }
  return [...wanted.values()]
}

/** The versions of the exact pins of `want` in the manifest text `text`. */
const pinsIn = (text: string, want: Wanted) => [...text.matchAll(want.pattern)].map((m) => m[3])

/** The end of a failed command's output, on one line, with no backtick. */
function tailOf(result: RunCommandResult): string {
  const text = (result.stderr || result.stdout).replace(/\s+/g, ` `).replaceAll(`\``, `'`).trim()
  return text.slice(-TAIL_CHARS) || `it exited with code ${result.code}`
}

/** The bump's commit subject, under 72 characters however long the names are. */
function subjectOf(moving: readonly Wanted[]): string {
  const versions = new Set(moving.map((want) => want.version))
  const to = versions.size === 1 ? ` to ${[...versions][0]}` : ``
  const count = `${moving.length} package${moving.length === 1 ? `` : `s`}`
  return [`${moving.map((want) => want.name).join(`, `)}${to}`, `${count}${to}`, count]
    .map((what) => `chore(deps): bump ${what}`).find((subject) => subject.length < 72)!
}

/**
 * The one bump {@link pinBumper} makes, in steps; a failed step throws a {@link BumpStop} naming
 * it. Answers what it did.
 */
async function bump(ports: PinBumpPorts, issue: string, refs: readonly string[]): Promise<string> {
  const { run, files } = ports
  // Set once the head branch is known: git's errors quote it, and it must not reach the reason.
  let branch = ``
  const step = async (name: string, argv: string[], ms = STEP_MS, cwd?: string) => {
    const signal = AbortSignal.timeout(ms)
    let out: RunCommandResult | null
    try {
      out = await beforeDeadline(signal, () => run(argv, { signal, ...(cwd ? { cwd } : {}) }))
    } catch (error) {
      out = { success: false, code: -1, stdout: ``, stderr: String(error) }
    }
    // `timeout` exits 124 when its deadline killed the command, and 137 when SIGKILL was needed.
    const killed = argv[0] === `timeout` && [124, 137].includes(out?.code ?? 0)
    if (!out || killed) throw new BumpStop(`${name} did not finish by its deadline`)
    if (!out.success) {
      const tail = tailOf(out)
      throw new BumpStop(`${name} failed: ${branch ? tail.replaceAll(branch, `<branch>`) : tail}`)
    }
    return out.stdout
  }
  const [, repo, number] = ISSUE_REF.exec(issue) ?? []
  if (!repo || repo.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new BumpStop(`${issue.slice(0, 120)} is no owner/repo#n`)
  }
  const wanted = wantedOf(refs)
  const listed = await step(`reading the open pull requests`, [
    `gh`,
    `pr`,
    `list`,
    `-R`,
    repo,
    `--state`,
    `open`,
    `--limit`,
    `100`,
    `--json`,
    PR_FIELDS,
  ])
  let raw: unknown
  try {
    raw = JSON.parse(listed)
  } catch {
    throw new BumpStop(`gh pr list printed no JSON`)
  }
  const pulls = OpenPulls(raw)
  if (pulls instanceof type.errors) {
    throw new BumpStop(`gh pr list answered an unexpected shape: ${pulls.summary.slice(0, 200)}`)
  }
  const closesIt = (pull: (typeof pulls)[number]) =>
    (pull.closingIssuesReferences ?? []).some((ref) =>
      ref.number === Number(number) &&
      `${ref.repository.owner.login}/${ref.repository.name}`.toLowerCase() === repo.toLowerCase()
    )
  const own = pulls.filter((pull) =>
    pull.author?.login === OWNER && !pull.isCrossRepository && closesIt(pull)
  )
  if (own.length === 0) return `No open pull request of ${OWNER} closes it, so no pin moved.`
  const numbers = own.map((pull) => `#${pull.number}`).join(`, `)
  if (own.length > 1) throw new BumpStop(`more than one open pull request closes it: ${numbers}`)
  branch = own[0].headRefName
  // The name itself stays out of the reason: it would reach the lead's brief.
  if (!safeBranch(branch) || [`main`, `master`].includes(branch)) {
    throw new BumpStop(`pull request ${numbers} has a head branch the tick does not push to`)
  }
  const main = join(ports.home, `sync`, `code`, repo.split(`/`)[1])
  const parent = join(ports.home, `.local`, `state`, `ringmaster-next`, `pins`)
  await files.mkdirp(parent)
  const temp = await files.makeTempDir(parent)
  const dir = join(temp, `tree`)
  // A ref of its own: a fetch into FETCH_HEAD could race another fetch in the shared checkout.
  const ref = `refs/ringmaster-next/pin/${number}`
  const inMain = (...args: string[]) => [`git`, `-C`, main, ...args]
  const git = (...args: string[]) => [`git`, `-C`, dir, ...args]
  let added = false
  try {
    await step(`fetching the branch`, inMain(`fetch`, `origin`, `+refs/heads/${branch}:${ref}`))
    await step(`adding the worktree`, inMain(`worktree`, `add`, `--detach`, dir, ref))
    added = true
    const paths = manifestsIn(await step(`listing the manifests`, git(`ls-files`, `--stage`, `-z`)))
    const read = async (path: string) => {
      const text = await files.readText(join(dir, path))
      if (text === null) throw new BumpStop(`the tracked manifest ${path} cannot be read`)
      return text
    }
    const texts = await Promise.all(paths.map(read))
    const pins = (want: Wanted) => texts.flatMap((text) => pinsIn(text, want))
    const above = wanted.filter((want) =>
      pins(want).some((pin) => compareVersions(pin, want.version) > 0)
    )
    const moving = wanted.filter((want) =>
      !above.includes(want) && pins(want).some((pin) => compareVersions(pin, want.version) < 0)
    )
    const noPin = wanted.filter((want) => pins(want).length === 0)
    const specs = (list: Wanted[]) => list.map((want) => `${want.name}@${want.version}`).join(`, `)
    const stays = [
      above.length ? ` The branch pins ${specs(above)} above that version, so they stay.` : ``,
      noPin.length ? ` It has no exact pin of ${specs(noPin)}, so the lead must check them.` : ``,
    ].join(``)
    if (moving.length === 0) return `No pin to move on the branch of ${numbers}.${stays}`
    for (const [index, path] of paths.entries()) {
      let text = texts[index]
      for (const want of moving) {
        text = text.replace(
          want.pattern,
          (pin, specifier, equals, old) =>
            compareVersions(old, want.version) < 0 ? `${specifier}@${equals}${want.version}` : pin,
        )
      }
      if (text !== texts[index]) await files.writeText(join(dir, path), text)
    }
    let before = await files.readText(join(dir, LOCK))
    let settled = false
    for (let round = 0; round < LOCK_ROUNDS && !settled; round++) {
      await step(`refreshing the lock`, [`deno`, `install`], INSTALL_MS, dir)
      const after = await files.readText(join(dir, LOCK))
      settled = after === before
      before = after
    }
    if (!settled) {
      throw new BumpStop(`the lock did not settle after ${LOCK_ROUNDS} runs of deno install`)
    }
    await step(`checking the lock`, [`deno`, `install`, `--frozen`], INSTALL_MS, dir)
    const left = (await Promise.all(paths.map(read))).flatMap((text, index) =>
      moving.flatMap((want) =>
        pinsIn(text, want).filter((pin) => compareVersions(pin, want.version) < 0)
          .map((pin) => `${want.name}@${pin} in ${paths[index]}`)
      )
    )
    if (left.length > 0) {
      throw new BumpStop(`older pins remain, so nothing was committed: ${left.join(`, `)}`)
    }
    // Tracked files only: `deno install` can leave a `node_modules` the repository does not ignore.
    await step(`staging the bump`, git(`add`, `-u`))
    await step(`committing the bump`, git(`commit`, `-m`, subjectOf(moving)))
    const commit = (await step(`reading the commit`, git(`rev-parse`, `HEAD`))).trim()
    // Fully qualified and never forced, so a name like `+main` cannot turn into a force push.
    // `timeout` signals its whole process group, so the pre-push hook and its children die with
    // git; killing git alone leaves the hook holding the output pipe the call waits on.
    const pushMs = ports.pushMs ?? PUSH_MS
    const bounded = [`timeout`, `--kill-after=${KILL_AFTER_S}s`, `${pushMs / 1000}s`]
    const push = git(`push`, `origin`, `HEAD:refs/heads/${branch}`)
    await step(`pushing the bump`, [...bounded, ...push], pushMs + GRACE_MS)
    return `The tick bumped ${specs(moving)} on the branch of ${numbers} and pushed commit ` +
      `${commit}.${stays}`
  } finally {
    if (added) {
      await run(inMain(`worktree`, `remove`, `--force`, dir), { signal: timeout() })
        .catch(() => null)
    }
    await run(inMain(`update-ref`, `-d`, ref), { signal: timeout() }).catch(() => null)
    await files.removeTree(temp).catch(() => null)
    await run(inMain(`worktree`, `prune`), { signal: timeout() }).catch(() => null)
  }
}

/** A fresh {@link STEP_MS} deadline. */
const timeout = () => AbortSignal.timeout(STEP_MS)

/**
 * The tracked manifests in the output of `git ls-files --stage -z`. A manifest or lock that is no
 * regular file stops the bump: writing through a symlink would change a file outside the worktree.
 */
function manifestsIn(listing: string): string[] {
  const entries = listing.split(`\0`).filter(Boolean).map((entry) => ({
    mode: entry.slice(0, entry.indexOf(` `)),
    path: entry.slice(entry.indexOf(`\t`) + 1),
  }))
  const named = entries.filter(({ path }) =>
    [...MANIFESTS, LOCK].includes(path.slice(path.lastIndexOf(`/`) + 1))
  )
  const odd = named.find(({ mode }) => !REGULAR_MODES.includes(mode))
  if (odd) throw new BumpStop(`a tracked manifest or lock is no regular file (mode ${odd.mode})`)
  return named.map(({ path }) => path).filter((path) => !path.endsWith(LOCK))
}

/**
 * This host's pin bump, through `ports`. Only exact pins below the awaited version move, so a range
 * stays as written, and a package the branch pins above that version anywhere is left out, so no
 * pin is ever lowered. The lock is refreshed with `deno install` until it settles, at most
 * {@link LOCK_ROUNDS} times, then `deno install --frozen` must pass, as the apps' images install.
 * Nothing is committed while an older pin of a moved package survives. The push is never forced
 * and keeps the repository's hooks. A stop at any step answers that step and what is left.
 */
export function pinBumper(ports: PinBumpPorts): PinBump {
  return async (issue, refs) => {
    try {
      return await bump(ports, issue, refs)
    } catch (error) {
      const why = error instanceof BumpStop ? error.message : String(error).slice(-TAIL_CHARS)
      return `The pin bump to ${refs.join(`, `)} stopped: ${why}. The lead must bump them itself.`
    }
  }
}
