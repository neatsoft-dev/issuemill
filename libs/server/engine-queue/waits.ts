/**
 * What a waiting issue waits for: the one rule that says whether a blocker still holds it. A
 * blocker holds while something moves it: it is queued, a run works on it, it is on the owner's
 * "Waiting on you" list, or it waits itself on something that moves. One that is none of these
 * holds nothing, since nobody would ever close it. Every pass asks the rule twice: of each waiting
 * row ({@link releaseWaiting}) and of what blocks an item before it starts (`checkBeforeStart`,
 * `tick.ts`).
 *
 * @module
 */
import { pooledMap } from "@std/async"
import type postgres from "postgres"
import { stringList } from "@server/engine-overview/json.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { ownerRepo } from "@server/engine-settings/install.ts"
import { asIs, type Canon } from "./aliases.ts"
import {
  type BlockerStates,
  queueable,
  readStates,
  type ReplacementCache,
  resolveReplacements,
  type Rows,
  waitingByRank,
} from "./build.ts"
import { type BlockerState, type GitHub, READ_POOL } from "./github.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { isUnblock, type QueueItem, QueueStatus, UNBLOCK } from "./queue.ts"
import { type Comment, ISSUE_REF, repoOf, textBlockers, waitRefs } from "./refs.ts"
import { staleClaims } from "./stale.ts"
import { liveProjects, readItems, registeredProjects } from "./store.ts"

/** Why a blocker holds, in the words the waiting row shows. */
export enum Hold {
  /** A start date, a JSR version or a pipeline: `wakes.ts` ends it. */
  Condition = `not met yet`,
  Queued = `queued`,
  /** Queued, and the owner stopped its project: resuming it is theirs. */
  Stopped = `queued in a stopped project`,
  Running = `running`,
  Owner = `on your list`,
  Waiting = `waiting`,
  /** An open pull request that moved lately, or whose issue moves. */
  PullRequest = `an open pull request`,
  Unread = `GitHub did not answer`,
}

/** How long an open pull request nobody works on holds after its last update, as a claim does. */
export const PULL_FRESH_MS = 24 * 60 * 60 * 1000

/** What moves an issue or a pull request, as one pass read it. Every ref in a set is lower-case, under its registered name. */
export interface Moving {
  items: ReadonlyMap<string, QueueItem>
  /** The refs on the owner's "Waiting on you" list. */
  owner: ReadonlySet<string>
  /** The issues a run works on now. */
  running: ReadonlySet<string>
  /** The registered projects. */
  registered: ReadonlySet<string>
  /** Those whose runs really start: a pass only writes down what it would start for the others. */
  live: ReadonlySet<string>
  /** The projects the owner stopped. */
  stopped: ReadonlySet<string>
  /** The repositories (`owner/repo`) this pass works on: only their rows are released. */
  focus: readonly string[]
  /** Their stale `in-progress` claims, and those {@link addStates} found in other repositories. */
  stale: ReadonlySet<string>
  /** The issues, as the queue names them, with a pipeline watch: it holds them until it settles. */
  watched: ReadonlySet<string>
  /** The blockers whose read failed when this pass asked whether they may be queued. */
  unread: ReadonlySet<string>
  /** Canonical lower-case refs of `needs-consumer` proposals, which do not promote blockers alone. */
  needsConsumer?: ReadonlySet<string>
  /**
   * The repositories whose name is known to be the registered one when a lookup of names failed,
   * else `null`. An open blocker of any other then holds: it may be a running issue's old name.
   */
  identified: ReadonlySet<string> | null
  now: Date
  canon: Canon
}

/** For each open pull request, lower-case, the issues whose runs named it. */
export type Workers = ReadonlyMap<string, readonly string[]>

/** What GitHub and the runs say of the blockers asked about. */
export interface Blockers {
  /** `null` when GitHub answered nothing, so every blocker holds. */
  states: BlockerStates | null
  workers: Workers
  /**
   * Why an issue keeps waiting although no blocker it names moves, by that issue: what blocks it
   * could not be read, or the next pass queues a blocker just found.
   */
  failed: ReadonlyMap<string, string>
}

/**
 * Whether the repository of `ref` is that of one of `projects`, whatever the case either is written
 * in. Another owner's repository of the same name is not.
 */
const holdsProject = (projects: ReadonlySet<string>, ref: string) => {
  const repo = repoOf(ref).toLowerCase()
  return [...projects].some((name) => ownerRepo(name).toLowerCase() === repo)
}

/**
 * Whether being queued moves `ref` for `issue`: its project is registered, and no live issue waits
 * on a project that starts nothing.
 */
export const queueMoves = ({ registered, live }: Moving, ref: string, issue: string) =>
  holdsProject(registered, ref) && (holdsProject(live, ref) || !holdsProject(live, issue))

/** The rule, over one state of the queue. */
export interface Judge {
  /** Whether this blocker is the issue's own pull request to continue. */
  resumes(ref: string, issue: string): boolean
  /** Why `ref` holds `issue`, or `null` when it holds nothing. */
  hold(ref: string, issue: string): Hold | null
  /** Whether anything still holds the waiting `item`. */
  waits(item: QueueItem): boolean
  /** Whether the owner still has to answer the waiting `item` itself. */
  asked(item: QueueItem): boolean
  /** Why this pass could not read what blocks the waiting `item`, if so. */
  failed(item: QueueItem): string | undefined
}

/**
 * The rule over `moving` and `blockers`. A waiting row moves when one of its own blockers does, so
 * a circle of issues that wait only on each other moves nothing and holds nothing. `except`, the
 * item a start asks for, counts as not moving: a blocker that waits only on it does not hold it.
 */
export function judgeWaits(moving: Moving, blockers: Blockers, except?: string): Judge {
  const { canon, now } = moving
  const key = (ref: string) => canon(ref).toLowerCase()
  const rows = new Map([...moving.items.values()].map((item) => [key(item.issue), item]))
  const live = new Set<string>()
  const gone = except && key(except)

  /** Why the issue `ref` moves by what the engine itself knows of it. */
  const moves = (ref: string): Hold | null => {
    if (moving.owner.has(ref)) return Hold.Owner
    if (moving.running.has(ref)) return Hold.Running
    const row = ref === gone ? undefined : rows.get(ref)
    if (row?.status === QueueStatus.Claimed) return Hold.Running
    if (row?.status === QueueStatus.Blocked) return Hold.Owner
    if (row?.status === QueueStatus.Queued) {
      return holdsProject(moving.stopped, ref) ? Hold.Stopped : Hold.Queued
    }
    return live.has(ref) ? Hold.Waiting : null
  }

  /** Why `ref` moves as far as `issue` may wait for it: a queue that starts nothing moves nothing. */
  const movesFor = (ref: string, issue: string): Hold | null => {
    const why = moves(ref)
    const byQueue = why === Hold.Queued || why === Hold.Stopped || why === Hold.Waiting
    return byQueue && !queueMoves(moving, ref, key(issue)) ? null : why
  }

  const resumes = (named: string, issue: string) => {
    if (!ISSUE_REF.test(named)) return false
    const ref = key(named)
    const mine = key(issue)
    const state = blockers.states?.get(named.toLowerCase()) ?? blockers.states?.get(ref)
    return !!state?.open && !!state.updatedAt && !!state.closes && key(state.closes) === mine &&
      repoOf(ref) === repoOf(mine) && !moving.running.has(mine) &&
      rows.get(mine)?.status !== QueueStatus.Claimed &&
      blockers.workers.get(ref)?.some((worker) => key(worker) === mine) === true
  }
  const hold = (named: string, issue: string): Hold | null => {
    if (!ISSUE_REF.test(named)) return Hold.Condition
    const ref = key(named)
    if (ref === gone) return null
    const own = ref === key(issue)
    const state = blockers.states?.get(named.toLowerCase()) ?? blockers.states?.get(ref)
    if (state?.open === false) return null
    const why = own ? null : movesFor(ref, issue)
    if (why) return why
    const unnamed = moving.identified?.has(repoOf(ref)) === false
    if (!state || unnamed || moving.unread.has(ref)) return own ? null : Hold.Unread
    if (state.updatedAt !== undefined) {
      const works = blockers.workers.get(ref) ?? []
      if (works.some((worker) => key(worker) !== key(issue) && movesFor(key(worker), issue))) {
        return Hold.PullRequest
      }
      if (resumes(named, issue)) return null
      return now.getTime() - Date.parse(state.updatedAt) < PULL_FRESH_MS ? Hold.PullRequest : null
    }
    if (state.labels?.some((label) => OWNER_LABELS.includes(label))) return Hold.Owner
    const claimed = !own && state.labels?.includes(`in-progress`) && !moving.stale.has(ref) &&
      holdsProject(moving.registered, ref)
    return claimed ? Hold.Running : null
  }
  // A question of an issue whose blockers all closed does not stop it: its run goes on from there.
  const asked = (item: QueueItem) =>
    moving.owner.has(key(item.issue)) &&
    (item.waitsOn.length === 0 ||
      item.waitsOn.some((ref) => blockers.states?.get(ref.toLowerCase())?.open !== false))
  const failed = (item: QueueItem) => blockers.failed.get(item.issue)
  const waits = (item: QueueItem) =>
    moving.watched.has(item.issue) || asked(item) || failed(item) !== undefined ||
    item.waitsOn.some((ref) => hold(ref, item.issue) !== null)

  const waiting = [...rows].filter(([, item]) => item.status === QueueStatus.Waiting)
    .filter(([ref]) => ref !== gone)
  // A row that moves makes the rows that wait on it move, so go round until nothing is added.
  for (let size = -1; size !== live.size;) {
    size = live.size
    for (const [ref, item] of waiting) if (!live.has(ref) && waits(item)) live.add(ref)
  }
  return { hold, waits, asked, failed, resumes }
}

/** The last two ended runs of an issue, which both ended waiting on the same refs. */
export interface Repeat {
  /** Those refs, as {@link waitKey} writes them. */
  key: string
  /** When the first of the two started. */
  since: Date
}

/**
 * What the waiting `item` still waits on after two runs that both ended so (`repeat`), or `null`
 * when a run can go on: a ref is still open, or both runs named it although it was closed already.
 */
function stuckOn(
  item: QueueItem,
  states: BlockerStates | null,
  repeat: Repeat | undefined,
  canon: Canon,
): string[] | null {
  if (repeat?.key !== waitKey(item.waitsOn, canon)) return null
  const left = item.waitsOn.filter((ref) => {
    const state = states?.get(ref.toLowerCase())
    if (state?.open !== false) return true
    return state.closedAt !== undefined && Date.parse(state.closedAt) < repeat.since.getTime()
  })
  return left.length > 0 || item.waitsOn.length === 0 ? left : null
}

/**
 * Moves on every waiting row nothing holds any more, so that the check before a start would hold
 * every row left waiting and none of the others. A released row holds the rows that wait on it, so
 * the free rows are queued one after another, then those the check would hold now wait again, the
 * last in the queue first, until a round takes none back. A queued row its last two runs could not
 * get past (`repeats`, {@link stuckOn}) then goes to the owner: another run would only say so again.
 * The owner's row holds more than a queued one, so the rounds start again; each row goes to the
 * owner once at most, so they end. What blocks a row that would leave ({@link readNamed}) is then
 * read, once per row, and all of it is settled again, until no such row is unread. It changes only
 * `rows`, which the pass saves in one transaction with its decisions. Answers one line per row, by
 * rank, and `facts` with what it read.
 */
export async function releaseWaiting(
  github: GitHub,
  rows: Rows,
  facts: WaitFacts,
  repeats: ReadonlyMap<string, Repeat> = new Map(),
): Promise<{ lines: string[]; facts: WaitFacts }> {
  const cache: ReplacementCache = new Map()
  const focus = new Set(facts.moving.focus.map((repo) => repo.toLowerCase()))
  const focusWaiting = waitingByRank(rows)
    .filter((item) => focus.has(repoOf(item.issue).toLowerCase()))
  const extraStates = new Map<string, BlockerState>()
  const failed = new Map(facts.blockers.failed)
  const addedByItem: { item: QueueItem; added: string[] }[] = []
  for (const item of focusWaiting) {
    const resolved = await resolveReplacements(
      github,
      item.issue,
      item.waitsOn,
      facts.blockers.states,
      facts.moving.canon,
      cache,
    )
    for (const [key, state] of resolved.states) extraStates.set(key, state)
    if (resolved.changed) {
      item.waitsOn = resolved.refs
      rows.changed.add(item.issue)
    }
    if (resolved.unread) failed.set(item.issue, `gh could not read ${resolved.unread}`)
    if (resolved.added.length > 0) addedByItem.push({ item, added: resolved.added })
  }
  facts = extraStates.size > 0 ? await addStates(github, facts, extraStates) : facts
  if (addedByItem.length > 0) {
    const checks = pooledMap(READ_POOL, addedByItem, async ({ item, added }) => {
      for (const ref of added) {
        const state = facts.blockers.states?.get(ref.toLowerCase())
        if (!state || !state.open || state.updatedAt !== undefined) continue
        const next = await queuedNext(github, facts.moving, ref, state, item.issue)
        if (next === undefined) failed.set(item.issue, `gh could not read ${ref}`)
        else if (next) failed.set(item.issue, `the next pass queues ${ref}`)
      }
    })
    await Array.fromAsync(checks)
  }
  facts = { ...facts, blockers: { ...facts.blockers, failed } }
  const { moving, blockers: { states } } = facts
  const initial = repeats.size ? judgeWaits(moving, facts.blockers) : null
  const waiting = focusWaiting
    .map((item) => ({
      item,
      stuck: initial && item.waitsOn.some((ref) => initial.resumes(ref, item.issue))
        ? null
        : stuckOn(item, states, repeats.get(item.issue), moving.canon),
    }))
  const waits = (item: QueueItem) => item.status === QueueStatus.Waiting
  // A finished row moves nothing, and leaving those out makes asking about every row quick.
  const items = new Map(
    [...rows.items].filter(([, { status }]) =>
      status !== QueueStatus.Done && status !== QueueStatus.Dropped
    ),
  )
  // What the check before its start says of it.
  const held = (item: QueueItem) =>
    judgeWaits({ ...facts.moving, items }, facts.blockers, item.issue).waits(item)
  /** Moves each of `list` that `when` picks to `status`, one after another: whether any moved. */
  const move = (list: typeof waiting, status: QueueStatus, when: (item: QueueItem) => boolean) => {
    let any = false
    for (const { item } of list) {
      if (!when(item)) continue
      item.status = status
      any = true
    }
    return any
  }
  const lastFirst = waiting.toReversed()
  const settle = () => {
    const stuck = new Set(waiting.filter((row) => row.stuck).map(({ item }) => item))
    // Every mix tested settles in a few turns; the limit only keeps a pass from hanging on one.
    let turns = waiting.length + 1
    do {
      do {
        while (move(lastFirst, QueueStatus.Waiting, (item) => !waits(item) && held(item)));
      } while (
        turns-- > 0 && move(waiting, QueueStatus.Queued, (item) => waits(item) && !held(item))
      )
    } while (move(waiting, QueueStatus.Blocked, (item) => !waits(item) && stuck.delete(item)))
  }
  const lines: string[] = []
  const read = new Set<QueueItem>()
  for (;;) {
    settle()
    const next = waiting.map(({ item }) => item).filter((item) => !waits(item) && !read.has(item))
    if (next.length === 0) break
    move(waiting, QueueStatus.Waiting, () => true)
    for (const item of next) read.add(item)
    const named = await readNamed(github, rows, facts, next, cache)
    facts = named.facts
    lines.push(...named.lines)
  }
  const judge = judgeWaits({ ...facts.moving, items }, facts.blockers)
  for (const { item } of waiting) {
    const own = new Set(
      item.waitsOn.filter((ref) => judge.resumes(ref, item.issue) && !judge.hold(ref, item.issue)),
    )
    const [resume] = own
    if (!resume) continue
    // Keep the branch in the start brief across other waits, without turning new work into a
    // handoff that skips the owner and claim checks.
    item.reason = `Continue on the branch of ${resume} if still open.`
    if (waits(item)) item.waitsOn = item.waitsOn.filter((ref) => !own.has(ref))
    rows.changed.add(item.issue)
  }
  const moved = waiting.filter(({ item }) => !waits(item)).map(
    ({ item, stuck }) => {
      const { issue, waitsOn } = item
      const open = waitsOn.filter((ref) =>
        facts.blockers.states?.get(ref.toLowerCase())?.open !== false
      )
      item.waitsOn = []
      rows.changed.add(issue)
      if (stuck && item.status === QueueStatus.Blocked) {
        const named = stuck.join(`, `) || `nothing it could name`
        item.reason =
          `its last two runs ended waiting on ${named}, and waiting longer will not help. ` +
          `How should it go on?`
        return `blocked ${issue}: its last two runs waited on ${named}`
      }
      const resume = continuationRef(item.reason)
      if (!resume || !judge.resumes(facts.moving.canon(resume), issue)) item.reason = null
      const why = waitsOn.length === 0
        ? `it names nothing it waits on`
        : open.length > 0
        ? `nothing moves ${open.join(`, `)}`
        : `every issue it waits on is closed`
      return `queued ${issue} again: ${why}`
    },
  )
  return { lines: [...lines, ...moved], facts }
}

/** The most "Needs first" issues checked on GitHub for one item. */
const NEEDS_MAX = 50

/** A stored branch instruction names a PR to check again, never proof of ownership. */
export function continuationRef(reason: string | null): string | undefined {
  const ref = reason?.match(/^Continue on the branch of (\S+) if still open\.$/)?.[1]
  return ref && ISSUE_REF.test(ref) ? ref : undefined
}

/**
 * GitHub blockers, a stored continuation and what the issue text needs first, sorted and under
 * their registered names, or why that could not be read. A release and a start both ask this.
 */
export async function blockersOf(
  github: GitHub,
  { issue, reason }: Pick<QueueItem, `issue` | `reason`>,
  view: { body: string; comments: readonly Comment[] },
  canon: Canon,
): Promise<{ refs: string[] } | { failed: string }> {
  const links = await github.openBlockedBy(issue).catch(() => null)
  if (!links) return { failed: `gh could not read what blocks it` }
  const refs = new Set(links.map(canon))
  const resume = continuationRef(reason)
  if (resume) refs.add(canon(resume))
  // A ref under the repository's new name is the item itself or one of its own repository.
  const needs = [...new Set(textBlockers(view.body, view.comments, issue).map(canon))]
    .filter((need) => need !== issue)
  if (needs.length > NEEDS_MAX) {
    return { failed: `it names ${needs.length} issues it needs first, over ${NEEDS_MAX}` }
  }
  if (needs.length > 0) {
    // The parent epic closes only after its children, so naming it never blocks.
    const parent = await github.parent(issue).then((ref) => ref && canon(ref), () => undefined)
    if (parent === undefined) return { failed: `gh could not read its parent` }
    for (const need of needs) if (need !== parent) refs.add(need)
  }
  return { refs: [...refs].sort() }
}

/**
 * Whether nothing moves the blocker `ref` yet but the next pass queues it for `issue`
 * ({@link queueable}); `state` is what GitHub says of it. `undefined` when GitHub does not answer.
 */
async function queuedNext(
  github: GitHub,
  moving: Moving,
  ref: string,
  state: BlockerState,
  issue: string,
): Promise<boolean | undefined> {
  const key = (each: string) => moving.canon(each).toLowerCase()
  const self = [...moving.items.values()].find((row) => key(row.issue) === key(issue))
  const wantedByReal = self !== undefined && isUnblock(self.source) &&
    !moving.needsConsumer?.has(key(self.source.slice(UNBLOCK.length)))
  if (moving.needsConsumer?.has(key(issue)) && !wantedByReal) return false
  if (!state.open || state.updatedAt) return false
  const rows = [...moving.items.values()].filter((row) => key(row.issue) === key(ref))
  if (rows.some((row) => row.status !== QueueStatus.Dropped)) return false
  if (!queueMoves(moving, key(ref), key(issue))) return false
  return await queueable(github, ref, moving.now).then((found) => found !== null, () => undefined)
}

/**
 * Adds to the `waitsOn` of each of `items` what {@link blockersOf} says blocks it, and to `facts`
 * what GitHub says of those blockers. An item whose new blocker the next pass queues keeps waiting,
 * and so does one with a blocker GitHub cannot read: that one is not stored, so the next pass reads
 * the item again. Two or three calls per item, one per 100 new blockers, and one or more for each
 * new blocker that is open and that nothing moves.
 */
async function readNamed(
  github: GitHub,
  rows: Rows,
  facts: WaitFacts,
  items: readonly QueueItem[],
  cache: ReplacementCache,
): Promise<{ facts: WaitFacts; lines: string[] }> {
  const { canon } = facts.moving
  const failed = new Map(facts.blockers.failed)
  const found: { item: QueueItem; more: string[] }[] = []
  const reads = pooledMap(READ_POOL, items, async (item) => {
    const view = await github.viewIssue(item.issue).catch(() => null)
    const named = view
      ? await blockersOf(github, item, view, canon)
      : { failed: `gh could not read it` }
    return { item, named }
  })
  for await (const { item, named } of reads) {
    if (`failed` in named) {
      failed.set(item.issue, named.failed)
      continue
    }
    const stored = new Set(item.waitsOn.map((ref) => canon(ref).toLowerCase()))
    const more = named.refs.filter((ref) => !stored.has(ref.toLowerCase()))
    if (more.length > 0) found.push({ item, more })
  }
  const { states, lines } = await readStates(
    [...new Set(found.flatMap(({ more }) => more))].filter((ref) =>
      !facts.blockers.states?.has(ref.toLowerCase())
    ),
    github,
  )
  let known = await addStates(github, facts, states ?? new Map())
  const extraStates = new Map<string, BlockerState>()
  const resolvedFound: { item: QueueItem; more: string[] }[] = []
  for (const { item, more } of found) {
    const resolved = await resolveReplacements(
      github,
      item.issue,
      more,
      known.blockers.states,
      canon,
      cache,
    )
    for (const [key, state] of resolved.states) extraStates.set(key, state)
    if (resolved.unread) failed.set(item.issue, `gh could not read ${resolved.unread}`)
    const stored = new Set(item.waitsOn.map((ref) => canon(ref).toLowerCase()))
    resolvedFound.push({
      item,
      more: resolved.refs.filter((ref) => !stored.has(ref.toLowerCase())),
    })
  }
  if (extraStates.size > 0) known = await addStates(github, known, extraStates)
  const checks = pooledMap(READ_POOL, resolvedFound, async ({ item, more }) => {
    for (const ref of more) {
      const state = known.blockers.states?.get(ref.toLowerCase())
      const next = state && await queuedNext(github, known.moving, ref, state, item.issue)
      if (next === undefined) {
        failed.set(item.issue, `gh could not read ${ref}`)
        continue
      }
      if (next) failed.set(item.issue, `the next pass queues ${ref}`)
      item.waitsOn = [...item.waitsOn, ref]
      rows.changed.add(item.issue)
    }
  })
  await Array.fromAsync(checks)
  return { facts: { ...known, blockers: { ...known.blockers, failed } }, lines }
}

/**
 * `facts` with `read`, what GitHub just said of some blockers. The pass reads stale claims for its
 * focus repositories only, so a claimed blocker of another registered one is asked about here, once
 * per pass; a claim that cannot be read holds.
 */
export async function addStates(
  github: GitHub,
  { moving, blockers, workers }: WaitFacts,
  read: BlockerStates,
): Promise<WaitFacts> {
  const focus = new Set(moving.focus.map((repo) => repo.toLowerCase()))
  const claimed = [...read].filter(([ref, state]) =>
    state.open && state.labels?.includes(`in-progress`) && !blockers.states?.has(ref)
  ).map(([ref]) => moving.canon(ref).toLowerCase()).filter((ref) =>
    !focus.has(repoOf(ref)) && !moving.running.has(ref) && holdsProject(moving.registered, ref)
  )
  const stale = await Array.fromAsync(pooledMap(READ_POOL, claimed, async (ref) => {
    const issue = await github.viewIssue(ref).catch(() => null)
    return issue ? await staleClaims(github, repoOf(ref), [issue], moving.now) : []
  }))
  return {
    moving: { ...moving, stale: new Set([...moving.stale, ...stale.flat()]) },
    blockers: {
      ...blockers,
      states: new Map([...blockers.states ?? [], ...read]),
      workers: new Map([...blockers.workers, ...await workers(read)]),
    },
    workers,
  }
}

/**
 * What the waiting `item` waits for and since when, for its `skip_reason`: each blocker that still
 * holds with why. The date is a day, so the text stays the same from pass to pass.
 */
export function waitsFor(item: QueueItem, judge: Judge, now: Date): string {
  const since = (item.waitingSince ?? now).toISOString().slice(0, 10)
  const held = item.waitsOn.flatMap((ref) => {
    const why = judge.hold(ref, item.issue)
    return why ? [`${ref} (${why})`] : []
  })
  if (judge.asked(item)) held.push(`your answer`)
  const failed = judge.failed(item)
  if (failed) held.push(`what blocks it (${failed})`)
  return held.length > 0
    ? `it has waited since ${since} for ${held.join(`, `)}`
    : `it has waited since ${since}, and its project gets no new work now`
}

/** `owner/repo#n` of a GitHub issue or pull request URL, or `null`. */
export function urlRef(url: string): string | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/.exec(url)
  return match && `${match[1]}#${match[2]}`
}

/** The refs on the owner's list, lower-case under their registered names: GitHub's and the asks. */
export async function readOwnerList(sql: postgres.Sql, canon: Canon = asIs): Promise<Set<string>> {
  const rows = await sql<{ url: string | null; issue: string | null }[]>`
    SELECT url, NULL AS issue FROM waiting
    UNION ALL SELECT NULL, issue FROM asks
      WHERE issue IS NOT NULL AND closed_at IS NULL AND answered_at IS NULL`
  const refs = rows.flatMap(({ url, issue }) => issue ?? (url && urlRef(url)) ?? [])
  return new Set(refs.map((ref) => canon(ref).toLowerCase()))
}

/**
 * {@link Workers} of the open pull requests in `states`, from the results of the runs. A run keeps
 * the name its repository had then, so the numbers are asked for and `canon` matches the names.
 */
export async function readWorkers(
  sql: postgres.Sql,
  states: BlockerStates | null,
  canon: Canon = asIs,
): Promise<Workers> {
  const key = (ref: string) => canon(ref).toLowerCase()
  const pulls = new Set(
    [...states ?? []].filter(([, state]) => state.open && state.updatedAt).map(([ref]) => key(ref)),
  )
  if (pulls.size === 0) return new Map()
  const numbers = [...pulls].map((ref) => ref.slice(ref.indexOf(`#`) + 1))
  const rows = await sql<{ url: string; issues: string[] }[]>`
    SELECT lower(pr) AS url, array_agg(DISTINCT issue) AS issues
    FROM runs, jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(result -> 'prs') = 'array' THEN result -> 'prs' ELSE '[]' END) AS pr
    WHERE issue IS NOT NULL AND substring(pr from '/pull/([0-9]+)') = ANY(${numbers}::text[])
    GROUP BY 1`
  const workers = new Map<string, string[]>()
  for (const { url, issues } of rows) {
    const pull = urlRef(url)
    if (!pull || !pulls.has(key(pull))) continue
    workers.set(key(pull), [...workers.get(key(pull)) ?? [], ...issues])
  }
  return workers
}

/** What a row or a run waits on, as one string two of them can be compared by. */
const waitKey = (refs: readonly string[], canon: Canon) =>
  [...new Set(refs.map((ref) => canon(ref).toLowerCase()))].sort().join(`, `)

/**
 * The {@link Repeat} of each of `issues` whose newest two ended runs both ended waiting on the same
 * refs, or both on nothing they could name (an empty key). `canon` finds the runs stored under
 * another name of the repository.
 */
export async function repeatedWaits(
  sql: postgres.Sql,
  issues: readonly string[],
  canon: Canon = asIs,
): Promise<Map<string, Repeat>> {
  if (issues.length === 0) return new Map()
  const numbers = issues.map((ref) => ref.slice(ref.indexOf(`#`) + 1))
  const rows = await sql<{ issue: string; status: RunStatus; waitsOn: unknown; since: Date }[]>`
    SELECT issue, status, waits_on AS "waitsOn", started_at AS since FROM (
      SELECT issue, status, started_at, result -> 'waits_on' AS waits_on,
        row_number() OVER (PARTITION BY issue ORDER BY started_at DESC, id DESC) AS nth
      FROM runs WHERE split_part(issue, '#', 2) = ANY(${numbers}::text[])
        AND status <> ${RunStatus.Running}
    ) r WHERE nth <= 2 ORDER BY started_at DESC, nth`
  const key = (ref: string) => canon(ref).toLowerCase()
  const ends = Map.groupBy(rows, (row) => key(row.issue))
  return new Map(issues.flatMap((issue) => {
    const [last, before] = (ends.get(key(issue)) ?? []).map(({ status, waitsOn, since }) => ({
      refs: status === RunStatus.Waiting
        ? waitKey(waitRefs(stringList(waitsOn), issue), canon)
        : null,
      since,
    }))
    const refs = last?.refs ?? null
    return refs !== null && refs === before?.refs
      ? [[issue, { key: refs, since: before.since }]]
      : []
  }))
}

/** What `checkBeforeStart` (`tick.ts`) judges an item's blockers by. */
export interface WaitFacts {
  moving: Moving
  /** What this pass read of the blockers of the waiting rows. */
  blockers: Blockers
  /** Reads the {@link Workers} of the pull requests in `states`. */
  workers(states: BlockerStates): Promise<Workers>
}

/**
 * {@link WaitFacts} outside a pass. It reads no watches or stops and works on no repository, so
 * {@link addStates} asks about each claim.
 */
export async function readWaitFacts(
  sql: postgres.Sql,
  canon: Canon,
  identified: ReadonlySet<string> | null,
  now: Date,
): Promise<WaitFacts> {
  const runs = await sql<{ issue: string }[]>`
    SELECT issue FROM runs WHERE status = ${RunStatus.Running} AND issue IS NOT NULL`
  return {
    moving: {
      items: new Map((await readItems(sql, now)).map((item) => [item.issue, item])),
      owner: await readOwnerList(sql, canon),
      running: new Set(runs.map((run) => canon(run.issue).toLowerCase())),
      registered: await registeredProjects(sql),
      live: await liveProjects(sql),
      stopped: new Set(),
      focus: [],
      stale: new Set(),
      watched: new Set(),
      unread: new Set(),
      identified,
      now,
      canon,
    },
    blockers: { states: null, workers: new Map(), failed: new Map() },
    workers: (states) => readWorkers(sql, states, canon),
  }
}

/**
 * Which of `refs` hold `issue`, which is about to start, or the first one GitHub could not read. A
 * blocker nothing moves yet holds too when the next pass queues it ({@link queueable}).
 */
export async function holdsStart(
  github: GitHub,
  issue: string,
  refs: readonly string[],
  facts: WaitFacts,
): Promise<{ held: string[]; resume?: string } | { unread: string }> {
  if (refs.length === 0) return { held: [] }
  const read = await github.blockerStates(refs).catch(() => null)
  if (!read) return { unread: refs[0] }
  const resolved = await resolveReplacements(
    github,
    issue,
    refs,
    read,
    facts.moving.canon,
    new Map(),
  )
  if (resolved.unread) return { unread: resolved.unread }
  const allStates = resolved.states.size > 0 ? new Map([...read, ...resolved.states]) : read
  const { moving, blockers } = await addStates(github, facts, allStates)
  const judge = judgeWaits(moving, blockers, issue)
  const held: string[] = []
  let resume: string | undefined
  for (const ref of resolved.refs) {
    const state = allStates.get(ref.toLowerCase())
    if (!state) return { unread: ref }
    if (judge.hold(ref, issue)) {
      held.push(ref)
      continue
    }
    if (judge.resumes(ref, issue)) resume = ref
    const next = await queuedNext(github, moving, ref, state, issue)
    if (next === undefined) return { unread: ref }
    if (next) held.push(ref)
  }
  return resume ? { held, resume } : { held }
}
