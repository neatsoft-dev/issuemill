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
