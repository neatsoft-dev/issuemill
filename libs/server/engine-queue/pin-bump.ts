/**
 * The pin bump before a release wake (docs/queue-waits.md, "Pin bump"), ported from the old
 * engine's `src/pin-bump.ts`: when an item wakes because the `jsr:` version it waits for is
 * published, the tick moves the exact pins of that package on the issue's open pull request branch
 * and pushes one commit, so the woken lead finds the app on the new version. The result, pushed,
 * nothing to move or stopped at a step, becomes the woken item's reason ({@link PinBump}).
 *
 * Every command runs through the injected {@link PinBumpPorts.run}, in the scratch worktree of
 * `scratch-tree.ts`. The head and base branch names come from GitHub and are untrusted: both are
 * checked by {@link safeBranch} before any git command sees them, and the versions come only from
 * refs that match {@link JSR_REF}.
 *
 * @module
 */
import { join } from "@std/path"
import { type } from "arktype"
import { install } from "@server/engine-settings/install.ts"
import { MANIFESTS, parseManifest, refuseEscapes } from "./escapes.ts"
import { ISSUE_REF, JSR_REF } from "./refs.ts"
import {
  inScratchTree,
  LOCK,
  type PrPushPorts,
  pushPrHead,
  REGULAR_MODES,
  runtimeScratchFiles,
  safeBranch,
  type ScratchFiles,
  type ScratchRun,
  settleLock,
  type Steps,
  stepsOf,
  StepStop,
  TAIL_CHARS,
  type Tree,
} from "./scratch-tree.ts"

export { INSTALL_MS, LOCK_ROUNDS, PUSH_MS, safeBranch, STEP_MS } from "./scratch-tree.ts"

/** An exact version in a manifest; a range such as `^1.2.0` does not match. */
const EXACT_VERSION = String.raw`\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?`
/** The fields of `gh pr list` that pick the branch. */
const PR_FIELDS = `number,headRefName,baseRefName,author,isCrossRepository,closingIssuesReferences`

/** The open pull requests of a repository, as `gh pr list --json <PR_FIELDS>` gives them. */
const OpenPulls = type({
  number: `number.integer > 0`,
  headRefName: `string`,
  baseRefName: `string`,
  author: type({ login: `string` }).or(`null`),
  isCrossRepository: `boolean`,
  closingIssuesReferences: type({
    number: `number.integer`,
    repository: { name: `string`, owner: { login: `string` } },
  }).array().or(`null`),
}).array()

/** Runs one command; `runCommand` from `@spy4x/platform/server/run-command` is one. */
export type PinRun = ScratchRun

/** The files a bump reads and writes, as `runtimeFileSystem` gives them. */
export type PinFiles = ScratchFiles

/** {@link PinFiles} over the runtime's file system. */
export const runtimePinFiles: PinFiles = runtimeScratchFiles

/** What a bump needs from the host. */
export type PinBumpPorts = PrPushPorts

/**
 * Bumps the pins of the item `issue` to the published versions `refs` and answers what happened, in
 * words, for its reason. Never throws.
 */
export type PinBump = (issue: string, refs: readonly string[]) => Promise<string>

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
    // Exact: an identifier may hold more digits than a `number` does.
    if (np && nq) return Math.sign(Number(BigInt(p) - BigInt(q)))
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

/** What stands before the version in a `jsr:` or `npm:` specifier. */
const BEFORE_VERSION = String.raw`(?:jsr|npm):/?(?:@[\w.-]+/)?[\w.-]+@=?`

/** The exact version of each `jsr:` or `npm:` specifier that is a quoted string of a text. */
const ANY_PIN = new RegExp(
  `(?<="${BEFORE_VERSION})${EXACT_VERSION}(?=(?:/[^"\\n]*)?")`,
  `g`,
)

/** The exact version of a string that is a whole `jsr:` or `npm:` specifier. */
const VALUE_PIN = new RegExp(`(?<=^${BEFORE_VERSION})${EXACT_VERSION}(?=/|$)`)

/** The version of every {@link ANY_PIN} in `text`, in order. */
const versionsIn = (text: string): string[] => text.match(ANY_PIN) ?? []

/**
 * The lines that settle one conflict block, or null when the sides differ in more than exact pins,
 * hold none, or one of them lowers a pin below the base's, which is a deliberate revert.
 */
function higherPins(ours: string, base: string, theirs: string): string | null {
  const shape = (text: string) => text.replace(ANY_PIN, `\0`)
  if (shape(ours) !== shape(base) || shape(theirs) !== shape(base)) return null
  const [a, was, b] = [ours, base, theirs].map(versionsIn)
  if (was.length === 0) return null
  const lowered = was.some((old, i) =>
    compareVersions(a[i], old) < 0 || compareVersions(b[i], old) < 0
  )
  if (lowered) return null
  let index = 0
  return ours.replace(ANY_PIN, (version) => {
    const other = b[index++]
    return compareVersions(version, other) >= 0 ? version : other
  })
}

/** Each string of a JSONC text, or each comment, so a quote inside a comment starts no string. */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[^]*?\*\//g

/** Every string of the JSONC `text` as written, keys included, a line each. */
const stringsIn = (text: string): string =>
  (text.match(STRING_OR_COMMENT) ?? []).filter((one) => one.startsWith(`"`)).join(`\n`)

/**
 * The manifest `text` as JSON, with the exact version of each pin blanked where it is a value in
 * `imports` or `scopes`: two texts with one skeleton differ in those versions alone. Null when the
 * text does not parse, when parsing changes its strings (a repeated key or an escape), or when a
 * comment holds a pin: each could change unseen.
 */
function skeletonOf(text: string): string | null {
  const manifest = parseManifest(text)
  if (!manifest) return null
  const parsed = JSON.stringify(manifest)
  if (stringsIn(text) !== stringsIn(parsed)) return null
  if (versionsIn(text).length !== versionsIn(parsed).length) return null
  const { imports, scopes, ...rest } = manifest
  // The function sees each value and never a key's text, so a changed key stays a difference.
  return JSON.stringify(rest) + JSON.stringify(
    [imports, scopes],
    (_key, value) => typeof value === `string` ? value.replace(VALUE_PIN, `\0`) : value,
  )
}

/**
 * The manifest text `git checkout --conflict=diff3` wrote, with every conflict block settled by
 * the higher version of each pin, or null when any block is another kind of conflict, a marker is
 * out of place, there is no block, one ends the file, or the sides' {@link skeletonOf} differ. Lines outside the
 * blocks stay as git merged them.
 */
export function resolvePinConflict(text: string): string | null {
  const out: string[] = []
  // The whole manifest as ours, the base and theirs have it.
  const whole: string[][] = [[], [], []]
  // The sides of the open block, in `diff3`'s order: ours, base, theirs.
  let sides: string[][] | null = null
  let blocks = 0
  for (const line of text.split(`\n`)) {
    const marker = /^(<{7} |\|{7} |={7}$|>{7} )/.exec(line)?.[1][0]
    if (!marker) {
      if (sides) sides[sides.length - 1].push(line)
      else for (const lines of [out, ...whole]) lines.push(line)
    } else if (marker === `<` && !sides) {
      sides = [[]]
    } else if (marker === `|` && sides?.length === 1) {
      sides.push([])
    } else if (marker === `=` && sides?.length === 2) {
      sides.push([])
    } else if (marker === `>` && sides?.length === 3) {
      const [ours, base, theirs] = sides.map((side) => side.map((one) => `${one}\n`).join(``))
      const settled = higherPins(ours, base, theirs)
      if (settled === null) return null
      out.push(...settled.split(`\n`).slice(0, -1))
      sides.forEach((side, i) => whole[i].push(...side))
      sides = null
      blocks++
    } else return null
  }
  if (sides || blocks === 0) return null
  // git ends a block with a newline, which hides whether each side ends the file with one.
  if (/\n>{7} .*\n?$/.test(text)) return null
  const [ours, base, theirs] = whole.map((lines) => skeletonOf(lines.join(`\n`)))
  return ours !== null && ours === base && theirs === base ? out.join(`\n`) : null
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
    if (!match) throw new StepStop(`${ref.slice(0, 120)} is no exact jsr: version`)
    const [, scope, base, version] = match
    const name = `@${scope}/${base}`
    const other = wanted.get(name)
    if (other && other.version !== version) {
      throw new StepStop(`it waits on two versions of ${name}: ${other.version} and ${version}`)
    }
    wanted.set(name, { name, version, pattern: pinPattern(scope, base) })
  }
  return [...wanted.values()]
}

/** The versions of the exact pins of `want` in the manifest text `text`. */
const pinsIn = (text: string, want: Wanted) => [...text.matchAll(want.pattern)].map((m) => m[3])

/** The bump's commit subject, under 72 characters however long the names are. */
function subjectOf(moving: readonly Wanted[]): string {
  const versions = new Set(moving.map((want) => want.version))
  const to = versions.size === 1 ? ` to ${[...versions][0]}` : ``
  const count = `${moving.length} package${moving.length === 1 ? `` : `s`}`
  return [`${moving.map((want) => want.name).join(`, `)}${to}`, `${count}${to}`, count]
    .map((what) => `chore(deps): bump ${what}`).find((subject) => subject.length < 72)!
}

/** The outcome of {@link bumpPinsInTree}. */
export interface PinBumpInTreeResult {
  /** The SHA of the commit made, or `null` when no pin needed to move. */
  commit: string | null
  /** Human-readable summary of moved, above and missing pins. */
  moving: string[]
  above: string[]
  noPin: string[]
}

/**
 * Rewrites exact pins of `refs` in the scratch worktree `tree` (checking escapes against
 * `baseRef`), settles `deno.lock`, ensures no older pin survives, stages tracked files and commits.
 * Does not push.
 */
export async function bumpPinsInTree(
  ports: PrPushPorts,
  steps: Steps,
  tree: Tree,
  baseRef: string,
  refs: readonly string[],
): Promise<PinBumpInTreeResult> {
  const { files } = ports
  const { dir, git } = tree
  const step = steps.step
  const wanted = wantedOf(refs)
  const paths = manifestsIn(await step(`listing the manifests`, git(`ls-files`, `--stage`, `-z`)))
  const read = async (path: string) => {
    const text = await files.readText(join(dir, path))
    if (text === null) throw new StepStop(`the tracked manifest ${path} cannot be read`)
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
  const specs = (list: Wanted[]) => list.map((want) => `${want.name}@${want.version}`)
  if (moving.length === 0) {
    return {
      commit: null,
      moving: [],
      above: specs(above),
      noPin: specs(noPin),
    }
  }
  // Before any write: `deno install` writes the lock, and `node_modules` and `vendor` beside
  // a manifest, so not even the base's own link may stand there.
  const written = paths.flatMap((path) => {
    const folder = path.slice(0, path.lastIndexOf(`/`) + 1)
    return [`${folder}node_modules`, `${folder}vendor`]
  })
  await refuseEscapes(ports, steps, tree, baseRef, `HEAD`, [LOCK, ...written])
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
  await settleLock(ports, steps, dir)
  const left = (await Promise.all(paths.map(read))).flatMap((text, index) =>
    moving.flatMap((want) =>
      pinsIn(text, want).filter((pin) => compareVersions(pin, want.version) < 0)
        .map((pin) => `${want.name}@${pin} in ${paths[index]}`)
    )
  )
  if (left.length > 0) {
    throw new StepStop(`older pins remain, so nothing was committed: ${left.join(`, `)}`)
  }
  // Tracked files only: `deno install` can leave a `node_modules` the repository does not ignore.
  await step(`staging the bump`, git(`add`, `-u`))
  await step(`committing the bump`, git(`commit`, `-m`, subjectOf(moving)))
  const commit = (await step(`reading the commit`, git(`rev-parse`, `HEAD`))).trim()
  return {
    commit,
    moving: specs(moving),
    above: specs(above),
    noPin: specs(noPin),
  }
}

/**
 * The one bump {@link pinBumper} makes, in steps; a failed step throws a {@link StepStop} naming
 * it. Answers what it did.
 */
async function bump(ports: PinBumpPorts, issue: string, refs: readonly string[]): Promise<string> {
  const steps = stepsOf(ports.run)
  const step = steps.step
  const [, repo, number] = ISSUE_REF.exec(issue) ?? []
  if (!repo || repo.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new StepStop(`${issue.slice(0, 120)} is no owner/repo#n`)
  }
  wantedOf(refs)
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
    throw new StepStop(`gh pr list printed no JSON`)
  }
  const pulls = OpenPulls(raw)
  if (pulls instanceof type.errors) {
    throw new StepStop(`gh pr list answered an unexpected shape: ${pulls.summary.slice(0, 200)}`)
  }
  const closesIt = (pull: (typeof pulls)[number]) =>
    (pull.closingIssuesReferences ?? []).some((ref) =>
      ref.number === Number(number) &&
      `${ref.repository.owner.login}/${ref.repository.name}`.toLowerCase() === repo.toLowerCase()
    )
  const own = pulls.filter((pull) =>
    pull.author?.login === install().owner && !pull.isCrossRepository && closesIt(pull)
  )
  if (own.length === 0) {
    return `No open pull request of ${install().owner} closes it, so no pin moved.`
  }
  const numbers = own.map((pull) => `#${pull.number}`).join(`, `)
  if (own.length > 1) throw new StepStop(`more than one open pull request closes it: ${numbers}`)
  const branch = own[0].headRefName
  steps.hide(branch)
  // The name itself stays out of the reason: it would reach the lead's brief.
  if (!safeBranch(branch) || [`main`, `master`].includes(branch)) {
    throw new StepStop(`pull request ${numbers} has a head branch the tick does not push to`)
  }
  const base = own[0].baseRefName
  if (!safeBranch(base) || base === branch) {
    throw new StepStop(`pull request ${numbers} has a base branch the tick does not compare with`)
  }
  // A default name carries no text of anyone's, and hiding it would garble words that hold it.
  if (![`main`, `master`].includes(base)) steps.hide(base)
  // Refs of its own: a fetch into FETCH_HEAD could race another fetch in the shared checkout.
  const ref = `refs/ringmaster-next/pin/${number}`
  const baseRef = `refs/ringmaster-next/pin-base/${number}`
  const spec = {
    repo,
    fetch: [`+refs/heads/${branch}:${ref}`, `+refs/heads/${base}:${baseRef}`],
    refs: [ref, baseRef],
    at: ref,
    fetchStep: `fetching the branch`,
  }
  return await inScratchTree(ports, steps, spec, async (tree) => {
    const bumped = await bumpPinsInTree(ports, steps, tree, baseRef, refs)
    const stays = [
      bumped.above.length
        ? ` The branch pins ${bumped.above.join(`, `)} above that version, so they stay.`
        : ``,
      bumped.noPin.length
        ? ` It has no exact pin of ${bumped.noPin.join(`, `)}, so the lead must check them.`
        : ``,
    ].join(``)
    if (bumped.commit === null) return `No pin to move on the branch of ${numbers}.${stays}`
    await pushPrHead(ports, steps, tree, repo, branch, `pushing the bump`)
    return `The tick bumped ${bumped.moving.join(`, `)} on the branch of ${numbers} and pushed ` +
      `commit ${bumped.commit}.${stays}`
  })
}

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
  if (odd) throw new StepStop(`a tracked manifest or lock is no regular file (mode ${odd.mode})`)
  return named.map(({ path }) => path).filter((path) => !path.endsWith(LOCK))
}

/**
 * This host's pin bump, through `ports`. Only exact pins below the version that met the wait move,
 * so a range stays as written, and a package the branch pins above that version anywhere is left
 * out, so no pin is ever lowered. {@link refuseEscapes} first stops a bump whose `deno install`
 * could write outside the worktree. The lock is refreshed with `deno install` until it settles, at
 * most {@link LOCK_ROUNDS} times, then `deno install --frozen` must pass, as the apps' images
 * install. Nothing is committed while an older pin of a moved package survives. The push is never
 * forced, and runs the pre-push hook only where {@link pushPrHead} keeps it. A stop at any step
 * answers that step and what is left.
 */
export function pinBumper(ports: PinBumpPorts): PinBump {
  return async (issue, refs) => {
    try {
      return await bump(ports, issue, refs)
    } catch (error) {
      const why = error instanceof StepStop ? error.message : String(error).slice(-TAIL_CHARS)
      return `The pin bump to ${refs.join(`, `)} stopped: ${why}. The lead must bump them itself.`
    }
  }
}
