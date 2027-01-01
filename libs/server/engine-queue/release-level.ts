import type { GitHub } from "./github.ts"
import type { Recipe } from "./recipe.ts"

/** The version and level a bump can satisfy, shared by bump selection and settlement. */
export const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/

export type Level = `patch` | `minor` | `major`

/** The levels, lowest first. */
export const LEVELS: readonly Level[] = [`patch`, `minor`, `major`]
export const rank = (level: Level) => LEVELS.indexOf(level)

/** The level the version `version` (`x.y.z`) stands for: `x.0.0` major, `x.y.0` minor. */
export const levelOf = (version: string): Level =>
  version.endsWith(`.0.0`) ? `major` : version.endsWith(`.0`) ? `minor` : `patch`

/**
 * The last release's tag: the highest version, below `version` when given, among the tags
 * `git ls-remote --tags` printed in `listed` that fit the recipe's `tag` template, or `null` when
 * there is none.
 */
export function baseTagOf(listed: string, template: string, version?: string): string | null {
  const [prefix, suffix] = template.split(`{version}`)
  const own = `refs/tags/${prefix}`
  const best = listed.split(`\n`).map((line) => line.split(`\t`)[1] ?? ``)
    .filter((ref) => ref.startsWith(own) && ref.endsWith(suffix))
    .map((ref) => ref.slice(own.length, ref.length - suffix.length))
    .filter((found) => VERSION.test(found) && (version === undefined || order(found, version) < 0))
    .sort(order).at(-1)
  return best ? template.replace(`{version}`, best) : null
}

/** Compares two versions `x.y.z`, for a sort. */
export function order(a: string, b: string) {
  const [x, y] = [a.split(`.`).map(Number), b.split(`.`).map(Number)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/**
 * Whether the version `version` already holds `r`'s fix: whether GitHub's tag of `version`
 * (the recipe's `tag`) contains the merge commit of `r.source`. A source with no merge commit or a
 * tag GitHub does not have answers `false`, since neither changes on a later pass; a read that
 * fails answers why, for a wait, since the next pass may read it.
 */
export async function shippedIn(
  github: Pick<GitHub, `bumpView` | `tagContains`>,
  r: { source: string; repo: string; recipe: Pick<Recipe, `tag`> },
  version: string,
): Promise<boolean | string> {
  let commit
  try {
    commit = (await github.bumpView(r.source)).mergeCommit?.oid
  } catch {
    return `could not read the merge commit of ${r.source}`
  }
  if (!commit) return false
  const tag = r.recipe.tag.replaceAll(`{version}`, version)
  try {
    return await github.tagContains(r.repo, tag, commit) === true
  } catch {
    return `could not compare ${tag} with the merge commit of ${r.source}`
  }
}
