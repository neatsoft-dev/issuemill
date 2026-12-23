/**
 * The umbrella hold of the start check (docs/engine-queue.md, step 7): an issue whose open children
 * all carry `manual` has nothing an agent can do, since only the owner works a `manual` issue, so
 * it waits on those children instead of starting a lead that merges nothing
 * (spy4x/issuemill#1189). Its children are its GitHub sub-issues and the issues its body's task
 * list names. The hold is an optimisation: a failed read lets the item start as before.
 *
 * @module
 */
import type { Canon } from "./aliases.ts"
import type { BlockerStates, IssuesReason } from "./build.ts"
import type { GitHub } from "./github.ts"
import { refsIn, TEXT_MAX, visible } from "./refs.ts"

/** How the reason of an item held on its manual children begins. */
export const MANUAL_CHILDREN = `its open children are all manual: `

/** The label only the owner works. */
const MANUAL = `manual`

/** The most children counted: GitHub's page of sub-issues and the blocker states' cap. */
const CHILDREN_MAX = 100

/** A task list line whose item text starts with `#n` or `owner/repo#n`: group 1 the ref. */
const TASK_LINE = /^[ \t]*[-*][ \t]+\[[ xX]\][ \t]+((?:[\w.-]+\/[\w.-]+)?#\d+)(?!\w)/gm

/**
 * The issues `body`'s task list names, as `owner/repo#n` (a bare `#n` is one of `own`'s
 * repository), in text order and once each. Only a ref that starts an item's text counts, so a
 * done-when line naming an issue mid-sentence names no child; code and HTML comments are skipped.
 */
export function taskListRefs(body: string, own: string): string[] {
  const text = visible(body.slice(0, TEXT_MAX))
  return [...new Set([...text.matchAll(TASK_LINE)].flatMap(([, ref]) => refsIn(ref, own)))]
}

/** A child as the hold counts it. */
interface Child {
  ref: string
  open: boolean
  labels: readonly string[]
}

/**
 * Why `issue` waits on its manual children, with them sorted as `waitsOn`, or `null` when it may
 * start: it has no open child, or one open child lacks `manual`. Its sub-issues are read first;
 * the task list refs of `body` they leave, without `issue` and its parent, are read in one
 * {@link GitHub.blockerStates} call, none when none is left. At most {@link CHILDREN_MAX} children
 * count. A ref GitHub cannot find is no child, and a failed read gives `null`.
 */
export async function manualChildren(
  github: Pick<GitHub, `subIssues` | `blockerStates` | `parent`>,
  issue: string,
  body: string,
  canon: Canon,
): Promise<{ reason: string; waitsOn: string[] } | null> {
  const subs = await github.subIssues(issue).catch(() => null)
  if (!subs) return null
  const own = issue.toLowerCase()
  const children = new Map<string, Child>()
  for (const sub of subs.slice(0, CHILDREN_MAX)) {
    const ref = canon(sub.ref)
    if (ref.toLowerCase() !== own) children.set(ref.toLowerCase(), { ...sub, ref })
  }
  let listed = [...new Set(taskListRefs(body, issue).map(canon))]
    .filter((ref) => ref.toLowerCase() !== own && !children.has(ref.toLowerCase()))
  if (listed.length > 0) {
    const parent = await github.parent(issue)
      .then((ref) => ref && canon(ref).toLowerCase(), () => undefined)
    if (parent === undefined) return null
    listed = listed.filter((ref) => ref.toLowerCase() !== parent)
      .slice(0, CHILDREN_MAX - children.size)
  }
  if (listed.length > 0) {
    const states = await github.blockerStates(listed).catch(() => null)
    if (!states) return null
    for (const ref of listed) {
      const state = states.get(ref.toLowerCase())
      if (state) {
        children.set(ref.toLowerCase(), { ref, open: state.open, labels: state.labels ?? [] })
      }
    }
  }
  const open = [...children.values()].filter((child) => child.open)
  if (open.length === 0 || !open.every((child) => child.labels.includes(MANUAL))) return null
  const waitsOn = open.map((child) => child.ref).sort()
  return { reason: `${MANUAL_CHILDREN}${waitsOn.join(`, `)}`, waitsOn }
}

/**
 * The wake of a row held on its manual children ({@link MANUAL_CHILDREN}): a child closed or no
 * longer `manual` in `states`, this tick's blocker states, frees it, as any one such child may
 * leave agent work. A child `states` lacks, or answers without labels, counts as unchanged, and no
 * `states` (a failed refresh) wakes nothing.
 */
export const manualWake = (states: BlockerStates | null): IssuesReason => (refs) => {
  if (!states) return null
  for (const ref of refs) {
    const state = states.get(ref.toLowerCase())
    if (!state) continue
    if (!state.open) return `${ref} is closed`
    if (state.labels && !state.labels.includes(MANUAL)) return `${ref} is no longer manual`
  }
  return null
}
