/**
 * The check the engine runs before a `deno` or `bun` command in a scratch worktree
 * (`scratch-tree.ts`), so no link or `lock` setting of the repository leads a write outside it.
 * The pin bump (`pin-bump.ts`) and the merge of main (`merge-main.ts`) both run
 * {@link refuseEscapes}; it lives apart from both because `merge-main.ts` imports `pin-bump.ts`.
 *
 * @module
 */
import { parse as parseJsonc } from "@std/jsonc"
import { globToRegExp, join } from "@std/path"
import { type } from "arktype"
import { quote } from "./ci-flake.ts"
import {
  BUN_LOCK,
  LOCK,
  REGULAR_MODES,
  type ScratchPorts,
  type Steps,
  StepStop,
  type Tree,
} from "./scratch-tree.ts"

/** The file names that hold an app's pins. */
export const MANIFESTS = [`deno.json`, `deno.jsonc`]
/** The config file names that can redirect or alter how `bun install` runs. */
export const BUN_CONFIGS = [`bunfig.toml`, `.npmrc`]
/** The most file names an answer lists. */
const NAMES_MAX = 10
/** The longest file name an answer quotes. */
const NAME_CHARS = 120

/** A character that can end a line, or hide, for one JSONC parser and not another. */
const UNSAFE_CHAR = /[^\P{C}\t\n]|[\u2028\u2029]/u

/** Each string of a JSONC text, or each comment, so a quote inside a comment starts no string. */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[^]*?\*\//g

/** Every string of the JSONC `text` as written, keys included, a line each. */
export const stringsIn = (text: string): string =>
  (text.match(STRING_OR_COMMENT) ?? []).filter((one) => one.startsWith(`"`)).join(`\n`)

/**
 * The object the manifest `text` holds, or null when it does not parse to one or `deno` could read
 * it differently.
 */
export function parseManifest(text: string): { [key: string]: unknown } | null {
  if (UNSAFE_CHAR.test(text)) return null
  try {
    const manifest = parseJsonc(text)
    return typeof manifest === `object` && !Array.isArray(manifest) ? manifest : null
  } catch {
    return null
  }
}

/** The names in `-z` output of git, JSON-quoted and cut, at most {@link NAMES_MAX} of them. */
export function namesOf(names: readonly string[]): string {
  const more = names.length > NAMES_MAX ? ` and ${names.length - NAMES_MAX} more` : ``
  return names.slice(0, NAMES_MAX).map((name) => quote(name, NAME_CHARS)).join(`, `) + more
}

/** The entries of git's `-z` output. */
export const entriesOf = (out: string) => out.split(`\0`).filter(Boolean)

/** Stops when `path`, whose git mode is `mode`, is a symlink or a submodule. */
export function refuseLink(mode: string, path: string): void {
  if (REGULAR_MODES.includes(mode)) return
  throw new StepStop(`${namesOf([path])} is no regular file`)
}

/** A root manifest whose `lock` setting names no path, so `deno` writes {@link LOCK} beside it. */
const LockInPlace = type({ "lock?": type(`boolean`).or({ "path?": `never` }) })

/** Dependency fields in `package.json` that may contain `file:`, `link:`, or `portal:` targets. */
const DEP_FIELDS = [
  `dependencies`,
  `devDependencies`,
  `optionalDependencies`,
  `peerDependencies`,
  `overrides`,
  `resolutions`,
  `catalog`,
  `catalogs`,
]

/** Matches local dependency specifiers that reference the filesystem. */
const LOCAL_DEP = /^(?:file|link|portal):/i

/** A non-regular git index entry (symlink or submodule). */
interface IndexLink {
  mode: string
  path: string
}

/** Parses `text` as a plain JSON object with no unsafe characters or rewritten strings. */
function safeJsonObject(path: string, text: string): Record<string, unknown> {
  if (UNSAFE_CHAR.test(text)) {
    throw new StepStop(`${namesOf([path])} cannot be read safely`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new StepStop(`${namesOf([path])} cannot be read safely`)
  }
  if (typeof raw !== `object` || raw === null || Array.isArray(raw)) {
    throw new StepStop(`${namesOf([path])} cannot be read safely`)
  }
  if (stringsIn(text) !== stringsIn(JSON.stringify(raw))) {
    throw new StepStop(`${namesOf([path])} cannot be read safely`)
  }
  return raw as Record<string, unknown>
}

/** Whether a workspace glob pattern stays inside the repository. */
function safeWorkspace(pattern: unknown): pattern is string {
  if (typeof pattern !== `string` || !pattern.length || UNSAFE_CHAR.test(pattern)) return false
  if (pattern.includes(`\\`)) return false
  const clean = pattern.replace(/^!+/, ``)
  if (!clean.length || clean.startsWith(`/`) || clean.startsWith(`~`)) return false
  return !clean.split(`/`).includes(`..`)
}

/** Stops when `package.json` names a workspace outside the repo; returns positive patterns. */
function refuseWorkspaces(raw: Record<string, unknown>): string[] {
  const { workspaces } = raw
  if (workspaces === undefined) return []
  let patterns: unknown[]
  if (Array.isArray(workspaces)) {
    patterns = workspaces
  } else if (typeof workspaces === `object` && workspaces !== null) {
    const { packages } = workspaces as Record<string, unknown>
    if (packages === undefined) return []
    if (!Array.isArray(packages)) {
      throw new StepStop(`"package.json" has a workspace outside the repository`)
    }
    patterns = packages
  } else {
    throw new StepStop(`"package.json" has a workspace outside the repository`)
  }
  const positive: string[] = []
  for (const pattern of patterns) {
    if (!safeWorkspace(pattern)) {
      throw new StepStop(`"package.json" has a workspace outside the repository`)
    }
    if (!pattern.startsWith(`!`)) {
      positive.push(pattern.replace(/^(?:\.\/)+/, ``).replace(/\/+$/, ``))
    }
  }
  return positive
}

/** Tests `pattern` against `path` with globstar matching; unbalanced braces return true. */
function matchesGlob(pattern: string, path: string): boolean {
  let depth = 0
  for (const ch of pattern) {
    if (ch === `{`) depth++
    else if (ch === `}`) depth--
    if (depth < 0) return true
  }
  if (depth !== 0) return true
  try {
    return globToRegExp(pattern, { extended: true, globstar: true }).test(path)
  } catch {
    return true
  }
}

/** Whether a non-regular index entry at `linkPath` can be reached through workspace `norm`. */
function workspaceHitsLink(norm: string, linkPath: string): boolean {
  if (!norm.length || norm === `.`) return true
  if (matchesGlob(norm, linkPath)) return true
  const pSegs = norm.split(`/`)
  const lSegs = linkPath.split(`/`)
  if (lSegs.length < pSegs.length) {
    if (matchesGlob(pSegs.slice(0, lSegs.length).join(`/`), linkPath)) return true
  }
  const globstar = pSegs.indexOf(`**`)
  if (globstar !== -1 && globstar < lSegs.length) {
    if (matchesGlob(pSegs.slice(0, globstar + 1).join(`/`), linkPath)) return true
  }
  if (lSegs.length > pSegs.length) {
    if (matchesGlob(norm, lSegs.slice(0, pSegs.length).join(`/`))) return true
  }
  return false
}

/** Walks every string value inside `value`. */
function walkStrings(value: unknown, visit: (spec: string) => void): void {
  if (typeof value === `string`) {
    visit(value)
  } else if (Array.isArray(value)) {
    for (const item of value) walkStrings(item, visit)
  } else if (typeof value === `object` && value !== null) {
    for (const item of Object.values(value)) walkStrings(item, visit)
  }
}

/** Stops when a `file:`, `link:`, or `portal:` dependency leaves the repo or crosses a link. */
function refuseLocalDeps(
  pkgPath: string,
  raw: Record<string, unknown>,
  links: readonly IndexLink[],
): void {
  const baseDir = pkgPath.includes(`/`) ? pkgPath.slice(0, pkgPath.lastIndexOf(`/`)) : ``
  const baseSegs = baseDir ? baseDir.split(`/`) : []
  for (const field of DEP_FIELDS) {
    walkStrings(raw[field], (spec) => {
      if (!LOCAL_DEP.test(spec)) return
      const target = spec.slice(spec.indexOf(`:`) + 1)
      if (
        !target.length ||
        UNSAFE_CHAR.test(target) ||
        target.includes(`\\`) ||
        target.startsWith(`/`) ||
        target.startsWith(`~`) ||
        target.startsWith(`//`)
      ) {
        throw new StepStop(`${namesOf([pkgPath])} has a local dependency outside the repository`)
      }
      const resolvedSegs = [...baseSegs]
      for (const seg of target.split(`/`)) {
        if (seg === `` || seg === `.`) continue
        if (seg === `..`) {
          if (resolvedSegs.length === 0) {
            throw new StepStop(
              `${namesOf([pkgPath])} has a local dependency outside the repository`,
            )
          }
          resolvedSegs.pop()
        } else {
          resolvedSegs.push(seg)
        }
      }
      const resolved = resolvedSegs.join(`/`)
      if (resolved.length > 0) {
        for (const { mode, path: linkPath } of links) {
          if (
            resolved === linkPath ||
            resolved.startsWith(`${linkPath}/`) ||
            linkPath.startsWith(`${resolved}/`)
          ) {
            refuseLink(mode, linkPath)
          }
        }
      }
    })
  }
}

/**
 * Stops when a `deno` or `bun` command run on the tree `staged` could write outside the worktree:
 * - through a symlink or submodule the PR added or changed, wherever it is, since installs also
 *   write to folders such as `node_modules`;
 * - through a `bunfig.toml` or `.npmrc` the PR added, changed or deleted, anywhere in the tree;
 * - through a link or submodule the base at `baseRef` holds itself, when it is one of `written`,
 *   the files and folders the commands write, or lies above or under one. The base's other links
 *   are trusted;
 * - to a lock that a root manifest puts elsewhere, or a `package.json` workspace outside the repo.
 */
export async function refuseEscapes(
  ports: ScratchPorts,
  steps: Steps,
  { dir, git }: Tree,
  baseRef: string,
  staged: string,
  written: readonly string[],
): Promise<void> {
  // Without `--ignore-submodules=none` the PR's `.gitmodules` could hide a submodule.
  // Without `--diff-filter=d` deleted `bunfig.toml` / `.npmrc` files are caught too.
  const compare = [`diff-tree`, `-r`, `-z`, `--raw`, `--ignore-submodules=none`]
  const changed = await steps.step(`comparing with the base`, git(...compare, baseRef, staged))
  const fields = entriesOf(changed)
  // Two entries a change: `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  for (let i = 0; i < fields.length; i += 2) {
    const parts = fields[i].split(` `)
    const path = fields[i + 1]
    if (parts[4] !== `D`) refuseLink(parts[1], path)
    if (BUN_CONFIGS.includes(path.slice(path.lastIndexOf(`/`) + 1))) {
      throw new StepStop(`${namesOf([path])} may change how bun installs`)
    }
  }
  const roots = written.map((path) => path.endsWith(`/`) ? path : `${path}/`)
  const checkNodeModules = written.includes(`node_modules`)
  const checkBun = written.includes(BUN_LOCK)
  const links: IndexLink[] = []
  const pkgPaths: string[] = []
  const index = await steps.step(`reading the index`, git(`ls-files`, `-s`, `-z`))
  for (const entry of entriesOf(index)) {
    const mode = entry.slice(0, entry.indexOf(` `))
    const path = entry.slice(entry.indexOf(`\t`) + 1)
    const segs = path.split(`/`)
    const inNodeModules = segs.includes(`node_modules`)
    if (
      (checkNodeModules && inNodeModules) ||
      roots.some((root) => root.startsWith(`${path}/`) || `${path}/`.startsWith(root))
    ) {
      refuseLink(mode, path)
    }
    if (checkBun) {
      if (!REGULAR_MODES.includes(mode)) links.push({ mode, path })
      if (!inNodeModules && (path === `package.json` || path.endsWith(`/package.json`))) {
        pkgPaths.push(path)
      }
    }
  }
  for (const name of MANIFESTS) {
    const text = await ports.files.readText(join(dir, name))
    if (text !== null && !LockInPlace.allows(parseManifest(text))) {
      throw new StepStop(`${namesOf([name])} may keep its lock outside ${LOCK}`)
    }
  }
  if (checkBun) {
    if (!pkgPaths.includes(`package.json`)) pkgPaths.unshift(`package.json`)
    for (const pkgPath of pkgPaths) {
      const text = await ports.files.readText(join(dir, pkgPath))
      if (text === null) continue
      const raw = safeJsonObject(pkgPath, text)
      if (pkgPath === `package.json`) {
        for (const norm of refuseWorkspaces(raw)) {
          for (const { mode, path: linkPath } of links) {
            if (workspaceHitsLink(norm, linkPath)) refuseLink(mode, linkPath)
          }
        }
      }
      refuseLocalDeps(pkgPath, raw, links)
    }
  }
}
