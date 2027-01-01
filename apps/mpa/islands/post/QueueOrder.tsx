import type { JSX } from "preact"
import { useMemo, useState } from "preact/hooks"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { Badge, type BadgeTone } from "@spy4x/preact-ui/badge"
import { Checkbox } from "@spy4x/preact-ui/checkbox"
import { Select } from "@spy4x/preact-ui/input"
import { type FigureFrame, figureTranslator, PostFigure } from "../../components/post-figure.tsx"

/**
 * `<QueueOrder />`: five sample issues of one repository and the order the queue gives them. It
 * takes no props. An arktype definition, not a type: the server compiles it, so arktype stays out
 * of the island.
 */
export const props = { "+": `reject` }

/** The priority labels the figure offers; `""` is an issue with none. */
export const LABELS = [``, `p1-critical`, `p1-tooling`, `p2-high`, `p3-medium`, `p4-low`] as const
export type Label = (typeof LABELS)[number]

/** One sample issue: its number (a lower one is older), its label, its milestone and its blocker. */
export interface ToyIssue {
  number: number
  label: Label
  milestone: boolean
  blockedBy: number | null
}

/** Why an issue sits where it does: the plan's group, or the reason it is outside the plan. */
export type Group = `critical` | `tooling` | `milestone` | `backlog` | `later` | `low`
/** What the queue does with it now. */
export type State = `next` | `queued` | `waits` | `out`

/** One row of the result. */
export interface Place {
  number: number
  group: Group
  state: State
  blockedBy: number | null
}

/** The case the post describes: an urgent bug, a tooling fix, a milestone with a blocker, a backlog. */
export const START: readonly ToyIssue[] = [
  { number: 101, label: `p3-medium`, milestone: false, blockedBy: null },
  { number: 102, label: `p1-tooling`, milestone: false, blockedBy: null },
  { number: 103, label: ``, milestone: true, blockedBy: 104 },
  { number: 104, label: ``, milestone: true, blockedBy: null },
  { number: 105, label: `p1-critical`, milestone: false, blockedBy: null },
]

/**
 * The queue's rule for one repository with one milestone, where every issue is open: the plan of
 * `buildPlan` and `ordered` (`libs/server/engine-queue/plan.ts`), then the tick's order
 * (`milestone-first.ts`). Oldest first in each group: `p1-critical`; the milestone, its
 * `p1-tooling` issues first; then `p1-tooling` outside it, which goes ahead of the milestone when
 * the milestone needs it first. Once the milestone has no issue a run could take, `p1-tooling` in
 * and outside it goes ahead of it, and the backlog follows (no milestone, `p2-high`, `p3-medium`
 * or no label). `p4-low` outside the milestone waits for the owner and is never planned. A
 * planned issue blocked by an open one waits; the first one that does not wait starts next.
 */
export function queueOrder(issues: readonly ToyIssue[]): Place[] {
  const byAge = [...issues].sort((a, b) => a.number - b.number)
  const waits = (issue: ToyIssue) => issue.blockedBy !== null
  const isTooling = (issue: ToyIssue) => issue.label === `p1-tooling`
  const critical = byAge.filter((issue) => issue.label === `p1-critical`)
  // A `p1-critical` issue in the milestone is planned first and is not the milestone's open work.
  const milestone = byAge.filter((issue) => issue.milestone && issue.label !== `p1-critical`)
  const milestoneOpen = milestone.some((issue) => !waits(issue))
  const tooling = byAge.filter((issue) => isTooling(issue) && !(issue.milestone && milestoneOpen))
  const work = milestoneOpen
    ? milestone.toSorted((a, b) => Number(isTooling(b)) - Number(isTooling(a)))
    : milestone.filter((issue) => !isTooling(issue))
  const rest = byAge.filter((issue) =>
    !issue.milestone && issue.label !== `p1-critical` && !isTooling(issue)
  )
  const low = rest.filter((issue) => issue.label === `p4-low`)
  const backlog = rest.filter((issue) => issue.label !== `p4-low`)

  // What the milestone needs first, through any chain of blockers, stays ahead of it.
  const needed = new Set<number>()
  const chain = milestone.map((issue) => issue.blockedBy).filter((n) => n !== null)
  while (chain.length > 0) {
    const number = chain.pop()!
    if (needed.has(number)) continue
    needed.add(number)
    const blocker = byAge.find((issue) => issue.number === number)!
    // The queue has no row for an issue outside its plan, so the chain ends there.
    if (!rest.includes(blocker) && blocker.blockedBy !== null) chain.push(blocker.blockedBy)
  }
  const ahead = (issue: ToyIssue) => !milestoneOpen || needed.has(issue.number)

  const group = (list: ToyIssue[], name: Group) =>
    list.map((issue): [ToyIssue, Group] => [issue, name])
  const planned = [
    ...group(critical, `critical`),
    ...group(tooling.filter(ahead), `tooling`),
    ...group(work, `milestone`),
    ...group(tooling.filter((issue) => !ahead(issue)), `tooling`),
    ...(milestoneOpen ? [] : group(backlog, `backlog`)),
  ]
  let started = false
  const places = planned.map(([issue, group]): Place => {
    let state: State = `queued`
    if (waits(issue)) state = `waits`
    else if (!started) {
      state = `next`
      started = true
    }
    return { number: issue.number, group, state, blockedBy: issue.blockedBy }
  })
  const outside = (list: ToyIssue[], group: Group) =>
    list.map((issue): Place => ({ number: issue.number, group, state: `out`, blockedBy: null }))
  return [
    ...places,
    ...(milestoneOpen ? outside(backlog, `later`) : []),
    ...outside(low, `low`),
  ]
}

/** The RSS feed's sentence: the order of the post's case. */
export function fallback(_props: Record<string, never>, t: Translator<string>): string {
  return t.t(`PostFigure.QueueOrder.fallback`)
}

const TONE: Record<State, BadgeTone> = {
  next: `success`,
  queued: `neutral`,
  waits: `warning`,
  out: `neutral`,
}

// Each key is written out in full, so the check that every English key is used can find it.
const STATE_KEY: Record<Exclude<State, `waits`>, string> = {
  next: `PostFigure.QueueOrder.next`,
  queued: `PostFigure.QueueOrder.queued`,
  out: `PostFigure.QueueOrder.out`,
}
const GROUP_KEY: Record<Group, string> = {
  critical: `PostFigure.QueueOrder.why.critical`,
  tooling: `PostFigure.QueueOrder.why.tooling`,
  milestone: `PostFigure.QueueOrder.why.milestone`,
  backlog: `PostFigure.QueueOrder.why.backlog`,
  later: `PostFigure.QueueOrder.why.later`,
  low: `PostFigure.QueueOrder.why.low`,
}
const ISSUE_KEY: Record<number, string> = {
  101: `PostFigure.QueueOrder.issue101`,
  102: `PostFigure.QueueOrder.issue102`,
  103: `PostFigure.QueueOrder.issue103`,
  104: `PostFigure.QueueOrder.issue104`,
  105: `PostFigure.QueueOrder.issue105`,
}

/**
 * A toy queue: five issues, each with a label, a milestone box and a blocker, and the order the
 * queue's rule gives them. Drawn by the server in the post's case; the controls work once the page
 * has hydrated. Nothing the reader sets leaves the page.
 */
export default function QueueOrder({ figure }: { figure: FigureFrame }): JSX.Element {
  const t = useMemo(() => figureTranslator(figure), [figure])
  const [issues, setIssues] = useState<readonly ToyIssue[]>(START)
  const places = queueOrder(issues)
  const next = places.find((place) => place.state === `next`)
  // Numbers alone have no direction: without the right-to-left mark, the translator's isolate
  // lays the list out left to right, backwards for an Arabic reader.
  const order = (t.dir === `rtl` ? `\u200f` : ``) +
    places.filter((place) => place.state !== `out`).map((place) => `#${place.number}`).join(`, `)
  const title = (number: number) => `#${number} ${t.t(ISSUE_KEY[number])}`
  const change = (number: number, patch: Partial<ToyIssue>) =>
    setIssues((current) =>
      current.map((issue) => issue.number === number ? { ...issue, ...patch } : issue)
    )
  const badge = (place: Place) =>
    place.state === `waits`
      ? t.t(`PostFigure.QueueOrder.waits`, { issue: String(place.blockedBy) })
      : t.t(STATE_KEY[place.state])

  return (
    <PostFigure
      frame={figure}
      t={t}
      title={t.t(`PostFigure.QueueOrder.title`)}
      lead={t.t(`PostFigure.QueueOrder.lead`)}
      caption={t.t(`PostFigure.QueueOrder.caption`)}
      controls={
        <>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {issues.map((issue) => (
              <div
                key={issue.number}
                role="group"
                aria-labelledby={`${figure.id}-${issue.number}`}
                class="flex flex-col gap-2 rounded-card border border-subtle p-3"
              >
                <p
                  id={`${figure.id}-${issue.number}`}
                  class="text-sm font-semibold text-foreground"
                >
                  {title(issue.number)}
                </p>
                <div class="grid grid-cols-2 gap-2">
                  <label class="flex min-w-0 flex-col gap-1 text-sm text-muted">
                    {t.t(`PostFigure.QueueOrder.label`)}
                    <Select
                      value={issue.label}
                      options={LABELS.map((label) => ({
                        value: label,
                        label: label === `` ? t.t(`PostFigure.QueueOrder.noLabel`) : label,
                      }))}
                      onChange={(event) =>
                        change(issue.number, { label: event.currentTarget.value as Label })}
                    />
                  </label>
                  <label class="flex min-w-0 flex-col gap-1 text-sm text-muted">
                    {t.t(`PostFigure.QueueOrder.blockedBy`)}
                    <Select
                      value={issue.blockedBy === null ? `` : String(issue.blockedBy)}
                      options={[
                        { value: ``, label: t.t(`PostFigure.QueueOrder.nothing`) },
                        ...issues.filter((other) => other.number !== issue.number).map((other) => ({
                          value: String(other.number),
                          label: `#${other.number}`,
                        })),
                      ]}
                      onChange={(event) => {
                        const value = event.currentTarget.value
                        change(issue.number, { blockedBy: value === `` ? null : Number(value) })
                      }}
                    />
                  </label>
                </div>
                <Checkbox
                  checked={issue.milestone}
                  onChange={(event) =>
                    change(issue.number, { milestone: event.currentTarget.checked })}
                >
                  {t.t(`PostFigure.QueueOrder.milestone`)}
                </Checkbox>
              </div>
            ))}
          </div>
          {/* On a phone the result list is off screen above the controls, so this line stays */}
          {/* pinned to the bottom of the screen while any control shows, and says what changed. */}
          <p
            role="status"
            data-pinned-result
            class="sticky bottom-0 -mx-4 border-t border-subtle bg-surface px-4 py-3 text-sm font-medium text-foreground sm:-mx-6 sm:px-6"
          >
            {next === undefined
              ? t.t(`PostFigure.QueueOrder.none`, { order })
              : t.t(`PostFigure.QueueOrder.status`, { issue: String(next.number), order })}
          </p>
        </>
      }
    >
      <ol aria-label={t.t(`PostFigure.QueueOrder.order`)} class="flex flex-col gap-2">
        {places.map((place, index) => (
          <li
            key={place.number}
            class="flex items-start gap-3 rounded-card border border-subtle px-3 py-2"
          >
            <span aria-hidden="true" class="w-4 pt-1 text-sm tabular-nums text-muted">
              {place.state === `out` ? `` : index + 1}
            </span>
            {/* On a phone the badge goes under the title, so the title keeps the row's width. */}
            <div class="flex min-w-0 flex-1 flex-col items-start gap-2 sm:flex-row sm:gap-3">
              <div class="flex min-w-0 flex-col gap-1 sm:flex-1">
                <span class="text-foreground">{title(place.number)}</span>
                <span class="text-sm text-muted">{t.t(GROUP_KEY[place.group])}</span>
              </div>
              <Badge
                tone={TONE[place.state]}
                variant="outline"
                text={badge(place)}
                class="shrink-0"
              />
            </div>
          </li>
        ))}
      </ol>
    </PostFigure>
  )
}
