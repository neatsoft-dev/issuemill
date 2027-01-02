import { RunMode } from "@domain/engine"
import { expect } from "@std/expect"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { RunStatus, type StartInput } from "@server/engine-runs/+lib.ts"
import { install, setInstall } from "@server/engine-settings/+lib.ts"
import "@server/engine-settings/testing.ts"
import {
  docsPass,
  FAULTS_TITLE,
  main,
  MAX_ALIVE,
  MAX_CHECKS,
  MAX_FAILURES,
  MAX_FIXES,
  verdictOf,
} from "./nightly.ts"
import type { DocsDeps } from "./nightly.ts"
import { gatePassedHead } from "@server/engine-queue/gate-sweep.ts"
import { MergeAct, NO_RULE, verdict } from "@server/engine-queue/merge-green.ts"
import { copyDir, DOCS_TITLE, type OpenDocs } from "./publish.ts"
import { FINDINGS_MARKER, type MergedPull } from "./pulls.ts"
import { DocsKind, type DocsRun, DocsState, type EngineRun } from "./store.ts"

/** 03:00 in the engine's zone, whose night began at 17:00 UTC. */
const NOW = new Date(`2026-12-27T20:00:00Z`)
const MIDNIGHT = new Date(`2026-12-27T17:00:00Z`)
const DAY_BEFORE = new Date(`2026-12-26T17:00:00Z`)
const HEAD = `a`.repeat(40)
const NEXT = `b`.repeat(40)

const answer = (over: Record<string, unknown> = {}) => ({
  status: `done`,
  summary: `- \`docs/a.md\`: the port is 8080`,
  prs: [],
  needs_owner: null,
  injection: null,
  noticed: [],
  alert: null,
  good_news: null,
  handoff: null,
  decision: null,
  ...over,
})

const merged = (number: number, at: string): MergedPull => ({
  number,
  title: `t${number}`,
  mergedAt: new Date(at),
})

/** The job on in-memory ports: a store, one repository's GitHub, and git that only answers. */
function rig(over: Partial<DocsDeps> = {}) {
  const rows: (DocsRun & { ended?: boolean })[] = []
  const ended = new Map<string, EngineRun>()
  const calls: string[] = []
  const starts: StartInput[] = []
  const state = {
    projects: [`shop`],
    repos: new Map([`shop`, `a`, `b`, `c`].map((name) => [name, `acme/${name}`])),
    merged: [merged(1, `2026-12-27T10:00:00Z`)] as MergedPull[],
    lines: 3,
    open: null as (OpenDocs & { number: number; title?: string }) | null,
    published: { head: NEXT as string | null, files: [`docs/a.md`], leftOut: [] as string[] },
    publishError: null as string | null,
    copyError: null as string | null,
    issue: null as string | null,
    findings: [] as string[],
    /** The comments on the pull request, oldest first. */
    comments: [] as { author: { login: string }; body: string }[],
    cost: 0,
    now: NOW,
    /** Up to when an earlier night covered every project; null before the first one. */
    covered: DAY_BEFORE as Date | null,
    /** Called at the moment of the push, after the job's last word. */
    atPush: () => {},
    dropError: ``,
  }
  let ids = 0
  /** The repositories the git and GitHub work named, in order. */
  const repos: string[] = []
  const dropped: string[] = []
  const copied = (id: string, repo: string) => {
    repos.push(repo)
    if (state.copyError) throw new Error(state.copyError)
    return Promise.resolve({ dir: copyDir(id, repo), tree: state.open?.head ?? `c`.repeat(40) })
  }
  const deps: DocsDeps = {
    now: () => state.now,
    newId: () => `id-${++ids}`,
    stop: () => Promise.resolve(null),
    alone: (fn) => fn(),
    projects: () => Promise.resolve([...state.projects]),
    repoOf: (project) => Promise.resolve(state.repos.get(project) ?? null),
    groupHold: () => Promise.resolve(null),
    store: {
      runsSince: (project, since) =>
        Promise.resolve(rows.filter((r) => r.project === project && r.createdAt >= since)),
      running: () => Promise.resolve(rows.filter((r) => r.state === DocsState.Running)),
      coveredUntil: (project) => {
        const done = rows.findLast((r) =>
          r.project === project && r.kind === DocsKind.Check && r.state === DocsState.Done
        )
        const mergedUntil = done?.mergedUntil ?? state.covered
        return Promise.resolve(
          mergedUntil ? { mergedUntil, lineOffset: done?.lineOffset ?? 0 } : null,
        )
      },
      verdict: (project, head) =>
        Promise.resolve(
          rows.findLast((r) =>
            r.project === project && r.kind === DocsKind.Review && r.state === DocsState.Done &&
            r.tree === head
          )?.passed ?? null,
        ),
      add: (run) => (rows.push({ ...run, passed: null }), Promise.resolve()),
      forget: (id) => (rows.splice(rows.findIndex((r) => r.id === id), 1), Promise.resolve()),
      end: (id, end) => {
        const row = rows.find((r) => r.id === id && r.state === DocsState.Running)
        if (row) Object.assign(row, end)
        return Promise.resolve()
      },
      engineRun: (id) => Promise.resolve(ended.get(id)),
      costSince: () => Promise.resolve(state.cost),
    },
    pulls: {
      mergedSince: (repo, since) => {
        repos.push(repo)
        calls.push(`merged since ${since.toISOString()}`)
        return Promise.resolve(state.merged.filter((pull) => pull.mergedAt > since))
      },
      files: (_repo, pull) =>
        Promise.resolve([{
          path: `docs/${pull}.md`,
          patch: `@@ -0,0 +1,9 @@\n` +
            Array.from({ length: state.lines }, (_, at) => `+line ${at}`).join(`\n`),
        }]),
      findings: () => Promise.resolve(state.findings),
      comments: () => Promise.resolve([...state.comments]),
    },
    git: {
      copy: (id, repo, open, material) => {
        calls.push(`copy ${open?.branch ?? `main`}`, material)
        return copied(id, repo)
      },
      copyForReview: (id, repo) => (calls.push(`copy for review`), copied(id, repo)),
      publish: async (id, repo, _tree, open, beforePush) => {
        repos.push(repo)
        if (state.publishError) throw new Error(state.publishError)
        const branch = open?.branch ?? `docs/nightly-${id}`
        if (state.published.head !== null) {
          await beforePush?.()
          state.atPush()
          if (open && state.open) state.open.head = state.published.head
        }
        calls.push(`publish ${branch}`)
        return { ...state.published, branch }
      },
      drop: (id, dir) => {
        calls.push(`drop ${id}`)
        dropped.push(dir)
        return state.dropError ? Promise.reject(new Error(state.dropError)) : Promise.resolve()
      },
    },
    github: {
      openPullsTitled: (repo) => (
        repos.push(repo),
          Promise.resolve(
            state.open
              ? [
                { number: 8, title: DOCS_TITLE, headRefName: `fix/other`, headRefOid: NEXT },
                {
                  number: state.open.number,
                  title: state.open.title ?? `[WIP] ${DOCS_TITLE}`,
                  headRefName: state.open.branch,
                  headRefOid: state.open.head,
                },
              ]
              : [],
          )
      ),
      createPull: (repo, base, head, title) => {
        calls.push(`create ${repo} ${base} ${head} ${title}`)
        state.open = { number: 9, branch: head, head: NEXT }
        return Promise.resolve(`${repo}#9`)
      },
      commentPull: (ref, body) => {
        calls.push(`comment ${ref} ${body}`)
        state.comments.push({ author: { login: `acme` }, body })
        return Promise.resolve()
      },
      dropWip: (ref, title) => {
        calls.push(`title ${ref} ${title}`)
        if (state.open) state.open.title = title
        return Promise.resolve()
      },
      openIssueByTitle: () => Promise.resolve(state.issue),
      createIssue: (repo, title, body, labels) => {
        calls.push(`issue ${title} [${labels.join(`,`)}] ${body}`)
        return Promise.resolve(`${repo}#10`)
      },
      commentIssue: (ref, body) => (calls.push(`comment issue ${ref} ${body}`), Promise.resolve()),
    } as DocsDeps[`github`],
    scan: (text) => Promise.resolve(!text.includes(`SECRET`)),
    start: (input) => {
      starts.push(input)
      ended.set(input.id!, { status: RunStatus.Running, result: null, cwd: input.cwd })
      return Promise.resolve({ code: 0, body: { success: true, output: {} } })
    },
    push: (push) => {
      calls.push(`push ${push.kind} ${push.title}\n${push.body}`)
      return Promise.resolve({ sent: true, detail: `` })
    },
    briefs: () => Promise.resolve({ docs: `fix {{repo}}: {{task}}`, review: `see {{head}}` }),
    ...over,
  }
  /** Ends the newest started run with `result`, then runs a pass. */
  const finish = (result: unknown, status = RunStatus.Done) => {
    const { id, cwd } = starts.at(-1)!
    ended.set(id!, { status, result, cwd })
    return docsPass(deps)
  }
  const said = (start: string) => calls.filter((call) => call.startsWith(start))
  return { deps, rows, ended, calls, starts, state, repos, dropped, finish, said }
}

Deno.test(`a project with merged pull requests gets one run that may only edit its own copy`, async () => {
  const { deps, starts, rows } = rig()
  const { faults } = await docsPass(deps)
  expect(faults).toEqual([])
  expect(starts).toHaveLength(1)
  expect(starts[0].cwd).toBe(copyDir(`id-1`, `acme/shop`))
  expect(starts[0].mode).toBe(RunMode.Read)
  expect(starts[0].allow).toEqual([`Read(./**)`, `Grep(./**)`, `Glob(./**)`, `Edit(./**)`])
  expect(starts[0].brief).toContain(`fix acme/shop:`)
  expect(rows[0].mergedUntil).toEqual(MIDNIGHT)
  await docsPass(deps)
  expect(starts).toHaveLength(1)
})

Deno.test(`a project without a merged pull request starts nothing and is covered until midnight`, async () => {
  const made = rig()
  made.state.merged = []
  await docsPass(made.deps)
  await docsPass(made.deps)
  expect(made.starts).toEqual([])
  expect(made.rows.map(({ state, mergedUntil }) => [state, mergedUntil]))
    .toEqual([[DocsState.Done, MIDNIGHT]])
  expect(made.said(`create`)).toEqual([])
})

for (const earlier of [false, true]) {
  Deno.test(`a midnight merge is checked once ${earlier ? `with` : `without`} earlier work`, async () => {
    const made = rig()
    made.state.published.head = null
    if (!earlier) made.state.merged = []
    made.state.merged.push(
      merged(2, MIDNIGHT.toISOString()),
      merged(3, new Date(MIDNIGHT.getTime() + 1).toISOString()),
    )
    await docsPass(made.deps)
    expect(made.said(`##`).map((text) => text.match(/#\d+/g)))
      .toEqual([earlier ? [`#1`, `#2`] : [`#2`]])
    await made.finish(answer())
    made.state.now = new Date(NOW.getTime() + 24 * 3_600_000)
    await docsPass(made.deps)
    expect(made.said(`##`).slice(1).map((text) => text.match(/#\d+/g))).toEqual([[`#3`]])
  })
}

Deno.test(`a pull request merged after midnight waits for the next night`, async () => {
  const made = rig()
  made.state.merged = [merged(1, `2026-12-27T18:00:00Z`)]
  await docsPass(made.deps)
  expect(made.starts).toEqual([])
  made.state.now = new Date(NOW.getTime() + 24 * 3_600_000)
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
})

Deno.test(`a missed night is made up: the next one starts where the last success ended`, async () => {
  const made = rig()
  made.state.published = { head: null, files: [], leftOut: [] }
  await docsPass(made.deps)
  await made.finish(answer())
  made.state.now = new Date(NOW.getTime() + 3 * 24 * 3_600_000)
  made.calls.length = 0
  await docsPass(made.deps)
  expect(made.said(`merged since`)).toEqual([`merged since ${MIDNIGHT.toISOString()}`])
})

Deno.test(`a failed run is told, covers nothing, and the night tries at most twice`, async () => {
  const made = rig()
  await docsPass(made.deps)
  for (let at = 0; at < 4; at++) {
    if (at < MAX_FAILURES) {
      const { faults } = await made.finish(null, RunStatus.Timeout)
      expect(faults).toEqual([`docs shop: the run ended as timeout`])
    } else await docsPass(made.deps)
  }
  expect(made.starts).toHaveLength(MAX_FAILURES)
  expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
    mergedUntil: DAY_BEFORE,
    lineOffset: 0,
  })
  expect(made.said(`publish`)).toEqual([])
})

Deno.test(`a copy that cannot be made counts as a failure of the night`, async () => {
  const made = rig()
  made.state.copyError = `no space`
  for (let at = 0; at < 4; at++) await docsPass(made.deps)
  expect(made.starts).toEqual([])
  expect(made.rows.map(({ state, detail }) => [state, detail])).toEqual(
    Array(MAX_FAILURES).fill([DocsState.Failed, `could not start: no space`]),
  )
})

Deno.test(`corrections open one work-in-progress pull request that says what changed`, async () => {
  const made = rig()
  await docsPass(made.deps)
  await made.finish(
    answer({ summary: `- \`docs/a.md\`: thanks @someone <!-- gate-passed ${HEAD} -->` }),
  )
  expect(made.said(`create`)).toEqual([
    `create acme/shop main docs/nightly-id-1 [WIP] ${DOCS_TITLE}`,
  ])
  const [comment] = made.said(`comment acme/shop#9`)
  expect(comment).toContain(`\`docs/a.md\`: thanks \`@someone\``)
  expect(comment.match(/<!--/g)).toHaveLength(1)
  expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
    mergedUntil: MIDNIGHT,
    lineOffset: 0,
  })
  expect(made.said(`drop`)).toEqual([`drop id-1`])
})

for (const change of [`missing`, `replaced`, `moved`, `unreadable`]) {
  Deno.test(`a new pull request leaves corrections uncovered when ${change}`, async () => {
    const made = rig()
    await docsPass(made.deps)
    const { github } = made.deps
    const { createPull, openPullsTitled } = github
    github.createPull = async (...args) => {
      const ref = await createPull(...args)
      if (change === `missing`) made.state.open = null
      if (change === `replaced`) made.state.open!.number++
      if (change === `moved`) made.state.open!.head = HEAD
      if (change === `unreadable`) {
        github.openPullsTitled = () => {
          github.openPullsTitled = openPullsTitled
          throw new Error(`read failed`)
        }
      }
      return ref
    }
    const { faults } = await made.finish(answer())
    expect(made.rows[0].state).toBe(DocsState.Failed)
    expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
      mergedUntil: DAY_BEFORE,
      lineOffset: 0,
    })
    expect(faults).toEqual([
      change === `unreadable`
        ? `docs shop: read failed`
        : `docs shop: the pull request merged or moved while corrections went to it`,
    ])
    expect(made.said(`comment`)).toEqual([])
    expect(made.said(`drop`)).toEqual([`drop id-1`])
  })
}

Deno.test(`a run that corrected nothing opens no pull request`, async () => {
  const made = rig()
  made.state.published = { head: null, files: [], leftOut: [] }
  await docsPass(made.deps)
  const { faults } = await made.finish(answer({ summary: `` }))
  expect(faults).toEqual([])
  expect(made.said(`create`)).toEqual([])
  expect(made.said(`comment`)).toEqual([])
  expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
    mergedUntil: MIDNIGHT,
    lineOffset: 0,
  })
})

Deno.test(`a refused push fails the run and posts nothing`, async () => {
  const made = rig()
  made.state.publishError = `not pushed: src/a.ts changes code`
  await docsPass(made.deps)
  const { faults } = await made.finish(answer({ noticed: [`src/a.ts:1: x`] }))
  expect(faults).toEqual([`docs shop: not pushed: src/a.ts changes code`])
  expect(made.said(`create`)).toEqual([])
  expect(made.said(`issue`)).toEqual([])
  expect(made.rows[0].state).toBe(DocsState.Failed)
})

Deno.test(`an open documentation pull request is updated, not joined by a second`, async () => {
  const made = rig()
  made.state.open = { number: 7, branch: `docs/nightly-old`, head: HEAD }
  await docsPass(made.deps)
  expect(made.said(`copy docs/nightly-old`)).toHaveLength(1)
  await made.finish(answer())
  expect(made.said(`publish`)).toEqual([`publish docs/nightly-old`])
  expect(made.said(`create`)).toEqual([])
  expect(made.said(`comment acme/shop#7 <!-- agent -->\nCorrected:`)).toHaveLength(1)
  expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
    mergedUntil: MIDNIGHT,
    lineOffset: 0,
  })
})

Deno.test(`a fault in the code goes to the project's one open issue`, async () => {
  const made = rig()
  made.state.published = { head: null, files: [], leftOut: [] }
  await docsPass(made.deps)
  await made.finish(answer({ noticed: [`src/a.ts:4: the docs promise a retry`] }))
  expect(made.said(`issue`)).toHaveLength(1)
  expect(made.said(`issue`)[0]).toContain(
    `${FAULTS_TITLE} [bug,p3-medium,effort-medium,origin-review] <!-- agent -->\n<!-- issue-origin `,
  )
  expect(made.said(`issue`)[0]).toContain(
    `"provider":"anthropic","model":"sonnet","effort":"medium"`,
  )
  expect(made.said(`issue`)[0]).toContain(`"actor":"issuemill","trigger":"daily"`)
  expect(made.said(`issue`)[0]).toContain(`- src/a.ts:4: the docs promise a retry`)
  expect(made.said(`issue`)[0]).toContain(`origin-review`)
  made.state.issue = `acme/shop#10`
  made.state.now = new Date(NOW.getTime() + 24 * 3_600_000)
  made.state.merged = [merged(2, `2026-12-28T10:00:00Z`)]
  await docsPass(made.deps)
  await made.finish(answer({ noticed: [`src/b.ts:1: x`] }))
  expect(made.said(`issue`)).toHaveLength(1)
  expect(made.said(`comment issue acme/shop#10`)).toHaveLength(1)
  expect(made.said(`comment issue acme/shop#10`)[0]).not.toContain(`issue-origin`)
})

Deno.test(`a text with a secret is not posted`, async () => {
  const made = rig()
  await docsPass(made.deps)
  const { faults } = await made.finish(answer({ noticed: [`src/a.ts:4: SECRET`] }))
  expect(faults).toEqual([`docs shop: the secret scan refused a text`])
  expect(made.said(`issue`)).toEqual([])
})

/** A rig whose documentation pull request waits for its review, which runs. */
async function reviewing() {
  const made = rig()
  made.state.merged = []
  made.state.open = { number: 7, branch: `docs/nightly-old`, head: HEAD }
  await docsPass(made.deps)
  await docsPass(made.deps)
  return made
}

Deno.test(`the pull request is reviewed by a run that may only read`, async () => {
  const { starts } = await reviewing()
  expect(starts).toHaveLength(1)
  expect(starts[0].allow).toEqual([`Read(./**)`, `Grep(./**)`, `Glob(./**)`])
  expect(starts[0].model).toBe(`opus`)
  expect(starts[0].brief).toBe(`see ${HEAD}`)
})

Deno.test(`a passed review marks the head and takes [WIP] off, once`, async () => {
  const made = await reviewing()
  await made.finish(answer({ summary: `DOCS PASS ${HEAD}\nfine` }))
  expect(made.said(`comment acme/shop#7`)).toEqual([
    `comment acme/shop#7 <!-- agent -->\nReviewer gate passed on ${HEAD}.\n<!-- gate-passed ${HEAD} -->`,
  ])
  expect(made.said(`title`)).toEqual([`title acme/shop#7 ${DOCS_TITLE}`])
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
})

Deno.test(`a verdict on another head, or none, passes nothing`, async () => {
  for (const summary of [`DOCS PASS ${NEXT}`, `looks good`, `DOCS REJECT ${HEAD}`]) {
    const made = await reviewing()
    const { faults } = await made.finish(answer({ summary }))
    expect(faults).toEqual([`docs shop: the review gave no clear verdict`])
    expect(made.said(`comment`)).toEqual([])
    expect(made.said(`title`)).toEqual([])
  }
})

Deno.test(`a review of a head that moved on says nothing on the pull request`, async () => {
  const made = await reviewing()
  made.state.open!.head = NEXT
  await made.finish(answer({ summary: `DOCS PASS ${HEAD}` }))
  expect(made.said(`comment`)).toEqual([])
  expect(made.said(`title`)).toEqual([])
  expect(made.starts).toHaveLength(2)
})

const rejection = (head: string) =>
  answer({ summary: `DOCS REJECT ${head}`, noticed: [`\`docs/a.md:1\`: the port is 80`] })

Deno.test(`a rejection leaves a moved or closed pull request alone`, async () => {
  for (const moved of [true, false]) {
    const made = await reviewing()
    if (moved) made.state.open!.head = NEXT
    else made.state.open = null
    await made.finish(rejection(HEAD))
    expect(made.said(`comment`)).toEqual([])
    expect(made.said(`title`)).toEqual([])
  }
})

/** Ask the merge step with green checks and the title already cleared of WIP. */
function green({ open, comments }: ReturnType<typeof rig>[`state`]) {
  const { head, branch } = open!
  const pr = `acme/shop#7`
  return verdict({
    pr,
    item: pr,
    head,
    title: DOCS_TITLE,
    passedAt: NOW.toISOString(),
    fixesRedMain: false,
    redFix: null,
    builtFor: null,
    stopped: null,
    checks: { ...NO_RULE, merging: true },
  }, {
    title: DOCS_TITLE,
    author: { login: `acme` },
    state: `OPEN`,
    headRefOid: head,
    headRefName: branch,
    baseRefName: `main`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    isCrossRepository: false,
    closingIssuesReferences: [],
    comments: comments.map((comment) => ({ ...comment, createdAt: NOW.toISOString() })),
    statusCheckRollup: [{ context: `ci`, state: `SUCCESS` }],
  }, { commits: [{ oid: `d`.repeat(40), state: `SUCCESS`, contexts: [] }] })
}

/** Main was merged into a passed branch and the queue carried its approval forward. */
async function transferred() {
  const made = await reviewing()
  await made.finish(answer({ summary: `DOCS PASS ${HEAD}` }))
  made.state.open!.head = NEXT
  made.state.comments.push({
    author: { login: `acme` },
    body: `<!-- agent -->\nReviewer gate passed on ${NEXT}.\n\n<!-- gate-passed ${NEXT} -->`,
  })
  await docsPass(made.deps)
  made.calls.length = 0
  return made
}

Deno.test(`a rejection blocks a transferred approval until the corrected head passes`, async () => {
  const made = await transferred()
  expect(green(made.state)).toEqual({ act: MergeAct.Merge })
  await made.finish(rejection(NEXT))
  expect(green(made.state)).toEqual({ act: MergeAct.Hold, why: `its head has no passed gate` })
  const corrected = `c`.repeat(40)
  made.state.published.head = corrected
  await made.finish(answer())
  await made.finish(answer({ summary: `DOCS PASS ${corrected}` }))
  expect(made.state.open!.title).toBe(DOCS_TITLE)
  expect(green(made.state)).toEqual({ act: MergeAct.Merge })
})

Deno.test(`a rejection stays held when the title or findings fail and the review retries`, async () => {
  for (const title of [true, false]) {
    const made = await transferred()
    const { dropWip, commentPull } = made.deps.github
    if (title) made.deps.github.dropWip = () => Promise.reject(new Error(`title failed`))
    else {
      made.deps.github.commentPull = (ref, body) =>
        body.includes(FINDINGS_MARKER)
          ? Promise.reject(new Error(`findings failed`))
          : commentPull(ref, body)
    }
    const { faults } = await made.finish(rejection(NEXT))
    expect(green(made.state).act).toBe(MergeAct.Hold)
    expect(faults).toEqual([title ? `docs shop: title failed` : `docs shop: findings failed`])
    expect(made.rows.at(-1)?.kind).toBe(DocsKind.Review)
    made.deps.github.dropWip = dropWip
    made.deps.github.commentPull = commentPull
    await made.finish(rejection(NEXT))
    expect(green(made.state).act).toBe(MergeAct.Hold)
    expect(made.rows.at(-1)?.kind).toBe(DocsKind.Fix)
  }
})

Deno.test(`a refused pull request gets its findings and a run that corrects them`, async () => {
  const made = await reviewing()
  made.state.findings = [`- \`docs/a.md:1\`: the port is 80`]
  await made.finish(rejection(HEAD))
  expect(made.said(`comment acme/shop#7`)).toEqual([
    expect.stringContaining(`a review of ${HEAD} no longer counts (needs-fix)`),
    `comment acme/shop#7 <!-- agent -->\n${FINDINGS_MARKER}\n### Wording to correct\n\n` +
    `- \`docs/a.md:1\`: the port is 80`,
  ])
  expect(made.rows.at(-1)?.kind).toBe(DocsKind.Fix)
  expect(made.calls).toContain(`- \`docs/a.md:1\`: the port is 80`)
  expect(made.said(`title`)).toEqual([`title acme/shop#7 [WIP] ${DOCS_TITLE}`])
})

Deno.test(`one night corrects a refused pull request at most twice`, async () => {
  const made = await reviewing()
  for (let at = 0; at < 8; at++) {
    const kind = made.rows.at(-1)!.kind
    if (made.rows.at(-1)!.state !== DocsState.Running) break
    if (kind === DocsKind.Fix) made.state.open!.head = `${at}`.repeat(40)
    const head = made.state.open!.head
    await made.finish(
      kind === DocsKind.Fix
        ? answer()
        : answer({ summary: `DOCS REJECT ${head}`, noticed: [`a.md:1: x`] }),
    )
  }
  expect(made.rows.filter(({ kind }) => kind === DocsKind.Fix)).toHaveLength(MAX_FIXES)
})

/** A rig whose passed pull request gets more corrections the night after, from a run that works. */
async function correctingPassed() {
  const made = await reviewing()
  await made.finish(answer({ summary: `DOCS PASS ${HEAD}` }))
  made.state.now = new Date(NOW.getTime() + 24 * 3_600_000)
  made.state.merged = [merged(2, `2026-12-28T10:00:00Z`)]
  await docsPass(made.deps)
  made.calls.length = 0
  return made
}

/** The bodies of the rig's comments on the pull request, as the merge step reads them. */
const comments = (made: ReturnType<typeof rig>) =>
  made.said(`comment acme/shop#7 `).map((call) => ({
    author: { login: `acme` },
    body: call.slice(`comment acme/shop#7 `.length),
  }))

Deno.test(`a passed pull request cannot merge while new corrections go to it`, async () => {
  const made = await correctingPassed()
  const passed = { author: { login: `acme` }, body: `<!-- agent -->\n<!-- gate-passed ${HEAD} -->` }
  expect(gatePassedHead([passed])).toBe(HEAD)
  let atPush: string | null | undefined
  made.state.atPush = () => void (atPush = gatePassedHead([passed, ...comments(made)]))
  const { faults } = await made.finish(answer())
  expect(faults).toEqual([])
  expect(atPush).toBeNull()
  const order = made.calls.filter((call) => /^(title|publish)/.test(call))
  expect(order).toEqual([
    `title acme/shop#7 [WIP] ${DOCS_TITLE}`,
    `publish docs/nightly-old`,
  ])
  expect(made.starts.at(-1)!.brief).toBe(`see ${NEXT}`)
})

Deno.test(`corrections to a pull request that merged or moved meanwhile are checked again`, async () => {
  for (const change of [null, { head: `d`.repeat(40) }, { number: 9 }]) {
    const made = await correctingPassed()
    const { dropWip } = made.deps.github
    made.deps.github.dropWip = async (ref, title) => {
      await dropWip(ref, title)
      if (change) Object.assign(made.state.open!, change)
      else made.state.open = null
    }
    const { faults } = await made.finish(answer())
    expect(faults).toEqual([
      `docs shop: the pull request merged or moved while corrections went to it`,
    ])
    expect(made.said(`publish`)).toEqual([])
    expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
      mergedUntil: MIDNIGHT,
      lineOffset: 0,
    })
    expect(made.rows.filter(({ kind }) => kind === DocsKind.Check).at(-1)!.mergedUntil)
      .toEqual(new Date(MIDNIGHT.getTime() + 24 * 3_600_000))
  }
})

Deno.test(`corrections count only while the same pull request holds the pushed commit`, async () => {
  for (const change of [null, { number: 9 }, { head: HEAD }]) {
    const made = await correctingPassed()
    const { publish } = made.deps.git
    made.deps.git.publish = async (...args) => {
      const done = await publish(...args)
      if (change) Object.assign(made.state.open!, change)
      else made.state.open = null
      return done
    }
    const { faults } = await made.finish(answer())
    expect(faults).toEqual([
      `docs shop: the pull request merged or moved while corrections went to it`,
    ])
    expect(await made.deps.store.coveredUntil(`shop`)).toEqual({
      mergedUntil: MIDNIGHT,
      lineOffset: 0,
    })
  }
})

Deno.test(`a passed pull request whose corrections were not pushed may merge again`, async () => {
  const made = await correctingPassed()
  made.state.atPush = () => {
    throw new Error(`the push failed`)
  }
  await made.finish(answer())
  expect(made.state.open!.title).toBe(`[WIP] ${DOCS_TITLE}`)
  expect(gatePassedHead(comments(made))).toBeNull()
  made.state.atPush = () => {}
  made.state.published = { head: null, files: [], leftOut: [] }
  await made.finish(answer({ summary: `` }))
  expect(made.state.open!.title).toBe(DOCS_TITLE)
  expect(gatePassedHead(comments(made))).toBe(HEAD)
  const said = made.calls.length
  await docsPass(made.deps)
  expect(made.said(`title`)).toHaveLength(2)
  expect(made.calls.slice(said).filter((call) => call.startsWith(`comment`))).toEqual([])
})

Deno.test(`a review that failed after the job held the pull request stays failed`, async () => {
  const agent = (body: string) => ({ author: { login: `acme` }, body: `<!-- agent -->\n${body}` })
  const failed = agent(`Reviewer gate: needs-fix.`)
  const hold = `More corrections follow, so a review of ${HEAD} no longer counts (needs-fix).`
  for (
    const [later, title] of [
      [[failed], `[WIP] ${DOCS_TITLE}`],
      [[agent(`The review of this head failed.`)], `[WIP] ${DOCS_TITLE}`],
      [[agent(`Reviewer gate: needs-fix.\n\n> ${hold}`)], `[WIP] ${DOCS_TITLE}`],
      [[agent(`Checks are green.`)], DOCS_TITLE],
      [[{ author: { login: `stranger` }, body: failed.body }], DOCS_TITLE],
    ] as const
  ) {
    const made = await correctingPassed()
    made.state.atPush = () => {
      throw new Error(`the push failed`)
    }
    await made.finish(answer())
    made.state.comments.push(...later)
    made.state.atPush = () => {}
    made.state.published = { head: null, files: [], leftOut: [] }
    await made.finish(answer({ summary: `` }))
    expect([later[0].body, made.state.open!.title]).toEqual([later[0].body, title])
  }
})

Deno.test(`a [WIP] the job did not set stays, also on a pull request whose review passed`, async () => {
  const made = await reviewing()
  await made.finish(answer({ summary: `DOCS PASS ${HEAD}` }))
  made.state.open!.title = `[WIP] ${DOCS_TITLE}`
  await docsPass(made.deps)
  expect(made.state.open!.title).toBe(`[WIP] ${DOCS_TITLE}`)
})

Deno.test(`a project's first night fixes where it starts, also when no run starts for it yet`, async () => {
  const made = rig()
  made.state.covered = null
  made.state.projects = [`a`, `b`, `c`]
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(MAX_ALIVE)
  made.state.now = new Date(NOW.getTime() + 5 * 24 * 3_600_000)
  made.calls.length = 0
  for (const id of made.starts.map(({ id }) => id!)) {
    made.ended.set(id, { status: RunStatus.Timeout, result: null, cwd: copyDir(id, `acme/shop`) })
  }
  await docsPass(made.deps)
  expect(await made.deps.store.coveredUntil(`c`)).toEqual({
    mergedUntil: DAY_BEFORE,
    lineOffset: 0,
  })
  expect(made.said(`merged since`)).toContain(`merged since ${DAY_BEFORE.toISOString()}`)
  expect(made.said(`merged since`)).toHaveLength(MAX_ALIVE)
})

Deno.test(`the first night still has all its checks`, async () => {
  const made = rig()
  made.state.published = { head: null, files: [], leftOut: [] }
  made.state.covered = null
  made.state.lines = 1_500
  made.state.merged = Array.from(
    { length: 6 },
    (_, at) => merged(at + 1, `2026-12-27T1${at}:00:00Z`),
  )
  await docsPass(made.deps)
  for (let at = 0; at < 6; at++) await made.finish(answer())
  expect(made.starts).toHaveLength(MAX_CHECKS)
})

Deno.test(`an oversized check resumes through its last line before covering midnight`, async () => {
  const made = rig()
  made.state.lines = 3_701
  made.state.published.head = null
  await docsPass(made.deps)
  await made.finish(answer())
  await made.finish(answer())
  await made.finish(answer())
  const batches = made.said(`##`).map((text) => text.match(/^docs\/.*$/gm)!)
  expect(batches.map((lines) => lines.length)).toEqual([1_800, 1_800, 101])
  expect(batches.flat()).toEqual(
    Array.from({ length: 3_701 }, (_, i) => `docs/1.md:${i + 1}: line ${i}`),
  )
  expect(made.rows.at(-1)!.mergedUntil).toEqual(MIDNIGHT)
})

Deno.test(`checks resume inside a tied merge before reading later pulls beyond prefetch`, async () => {
  const made = rig()
  made.state.lines = 1_000
  made.state.published.head = null
  made.state.merged.push(merged(2, `2026-12-27T10:00:00Z`), merged(3, `2026-12-27T11:00:00Z`))
  await docsPass(made.deps)
  await made.finish(answer())
  expect(made.said(`##`).join(`\n`).match(/^docs\/.*$/gm)).toEqual(
    [1, 2, 3].flatMap((n) =>
      Array.from({ length: 1_000 }, (_, i) => `docs/${n}.md:${i + 1}: line ${i}`)
    ),
  )
})

Deno.test(`retries after restart keep the last successful line as the budget shrinks`, async () => {
  const made = rig()
  made.state.lines = 4_000
  made.state.published.head = null
  await docsPass(made.deps)
  await made.finish(answer())
  for (let i = 1; i <= 4; i++) {
    await made.finish(null, RunStatus.Budget)
    if (i % 2 === 0) {
      made.state.now = new Date(made.state.now.getTime() + 24 * 3_600_000)
      await docsPass({ ...made.deps })
    }
  }
  const retries = made.said(`##`).slice(1).map((text) => text.match(/^docs\/.*$/gm)!)
  expect(retries.map((lines) => lines.length)).toEqual([1_800, 900, 450, 225, 200])
  for (const lines of retries) expect(lines[0]).toBe(`docs/1.md:1801: line 1800`)
})

Deno.test(`a busy day is split over runs, and at most four start a night`, async () => {
  const made = rig()
  made.state.published = { head: null, files: [], leftOut: [] }
  made.state.lines = 1_500
  made.state.merged = Array.from(
    { length: 8 },
    (_, at) => merged(at + 1, `2026-12-27T1${at}:00:00Z`),
  ).filter(({ mergedAt }) => mergedAt < MIDNIGHT)
  await docsPass(made.deps)
  expect(made.rows[0].mergedUntil).toEqual(made.state.merged[0].mergedAt)
  expect(made.rows[0].rest).toBe(6)
  for (let at = 0; at < 6; at++) await made.finish(answer())
  expect(made.starts).toHaveLength(MAX_CHECKS)
})

Deno.test(`a batch that failed comes back smaller the next night`, async () => {
  const made = rig()
  made.state.lines = 800
  made.state.merged = [merged(1, `2026-12-27T10:00:00Z`), merged(2, `2026-12-27T11:00:00Z`)]
  await docsPass(made.deps)
  expect(made.rows[0].rest).toBe(0)
  await made.finish(null, RunStatus.Budget)
  expect(made.rows[1].rest).toBe(1)
})

Deno.test(`only so many runs live at once, and the project behind the longest goes first`, async () => {
  const made = rig()
  made.state.projects = [`a`, `b`, `c`]
  made.state.covered = new Date(`2026-12-25T17:00:00Z`)
  const row = { kind: DocsKind.Check, state: DocsState.Done, tree: null, rest: 0, pull: null }
  await made.deps.store.add({
    ...row,
    lineOffset: 0,
    id: `old`,
    project: `a`,
    detail: ``,
    mergedUntil: new Date(`2026-12-26T17:00:00Z`),
    createdAt: new Date(`2026-12-26T20:00:00Z`),
  })
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(MAX_ALIVE)
  expect(made.rows.slice(1).map(({ project }) => project)).toEqual([`b`, `c`])
})

Deno.test(`a renamed repository is worked on under its new name, once, and another owner's is left out`, async () => {
  const made = rig()
  made.state.projects = [`old`, `foreign`, `store`]
  made.state.repos = new Map([[`old`, `acme/store`], [`store`, `acme/store`]])
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
  await made.finish(answer())
  expect([...new Set(made.repos)]).toEqual([`acme/store`])
  expect(made.dropped).toEqual([copyDir(`id-1`, `acme/store`)])
  expect(made.said(`create`)).toEqual([expect.stringMatching(/^create acme\/store main /)])
})

Deno.test(`a run whose project now names another repository touches neither and loses its copy`, async () => {
  for (const now of [`acme/store`, `other/shop`, null]) {
    const made = rig()
    await docsPass(made.deps)
    made.repos.length = 0
    made.state.projects = []
    if (now) made.state.repos.set(`shop`, now)
    else made.state.repos.delete(`shop`)
    const { faults } = await made.finish(answer())
    expect(faults).toEqual([
      `docs shop: its checkout no longer names the repository the run was started for`,
    ])
    expect([now, made.repos, made.said(`create`)]).toEqual([now, [], []])
    expect(made.dropped).toEqual([copyDir(`id-1`, `acme/shop`)])
  }
})

Deno.test(`two projects of one repository share its one live run, whatever the case of the name`, async () => {
  const made = rig()
  made.state.projects = [`shop`, `b`]
  made.state.repos = new Map([[`shop`, `acme/shop`], [`b`, `acme/Shop`], [`a`, `acme/shop`]])
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
  made.state.projects = [`a`, `shop`]
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
})

Deno.test(`a configured checkout folder is found whatever the case of the name`, async () => {
  const before = install()
  const folders = { repo: `acme/shop`, folder: `local` }
  setInstall({ ...before, checkouts: new Map([[`shop`, folders]]) })
  try {
    const made = rig()
    made.state.projects = [`shop`, `b`]
    made.state.repos = new Map([[`shop`, `acme/Shop`], [`b`, `acme/shop`]])
    await docsPass(made.deps)
    expect(made.starts.map(({ cwd }) => cwd)).toEqual([copyDir(`id-1`, `acme/shop`)])
  } finally {
    setInstall(before)
  }
})

Deno.test(`a live run keeps its repository when its project's checkout changes`, async () => {
  const made = rig()
  await docsPass(made.deps)
  made.state.projects = [`a`, `shop`]
  made.state.repos = new Map([[`a`, `acme/Shop`], [`shop`, `acme/store`]])
  await docsPass(made.deps)
  expect(made.starts).toHaveLength(1)
})

Deno.test(`a checkout with an impossible name fails its own run and no other project`, async () => {
  const made = rig()
  await docsPass(made.deps)
  made.state.projects = [`shop`, `b`]
  made.state.repos = new Map([[`shop`, `acme/.github`], [`b`, `acme/b`]])
  const { faults, lines } = await made.finish(answer())
  expect(faults).toEqual([`docs shop: No checkout for acme/.github`])
  expect(lines).toContain(`docs shop: No checkout for acme/.github`)
  expect(made.dropped).toEqual([copyDir(`id-1`, `acme/shop`)])
  expect(made.starts.map(({ cwd }) => cwd).at(-1)).toContain(`/worktrees/b/`)
})

Deno.test(`a copy that cannot be removed is told and stops nothing`, async () => {
  const made = rig()
  made.state.projects = [`b`, `shop`]
  made.state.repos.set(`b`, `acme/b`)
  await docsPass(made.deps)
  made.state.dropError = `not a copy`
  const { faults } = await made.finish(answer())
  expect(faults).toEqual([`docs shop: its copy stays: not a copy`])
  expect(made.said(`create`)).toHaveLength(1)
})

Deno.test(`the day's budget stops new runs`, async () => {
  const made = rig()
  made.state.cost = 18_000_000
  await docsPass(made.deps)
  expect(made.starts).toEqual([])
})

Deno.test(`a held account group starts nothing, and a start put off leaves no trace`, async () => {
  const held = rig({ groupHold: () => Promise.resolve(`held`) })
  await docsPass(held.deps)
  expect(held.starts).toEqual([])
  const later = rig({
    start: () =>
      Promise.resolve({
        code: 1,
        accountUnavailable: true,
        body: { success: false, error: `paused` },
      }),
  })
  expect((await docsPass(later.deps)).faults).toEqual([])
  expect(later.rows).toEqual([])
  expect(later.said(`drop`)).toEqual([`drop id-1`])
})

Deno.test(`a repository of another owner is never touched`, async () => {
  const made = rig()
  made.state.repos.set(`shop`, `other/shop`)
  await docsPass(made.deps)
  expect(made.starts).toEqual([])
  expect(made.calls).toEqual([])
})

Deno.test(`the job does nothing while the engine is stopped or another pass runs`, async () => {
  const stopped = rig({ stop: () => Promise.resolve(`paused by the owner`) })
  expect(await main([], stopped.deps)).toEqual({ code: 0, text: `docs: paused by the owner` })
  const second = rig({ alone: () => Promise.resolve(null) })
  expect(await main([], second.deps)).toEqual({ code: 0, text: `docs: another pass runs` })
  expect([...stopped.calls, ...second.calls]).toEqual([])
  expect((await main([`now`], stopped.deps)).code).toBe(2)
})

Deno.test(`the owner hears once per pass what failed`, async () => {
  const made = rig()
  made.state.copyError = `no space`
  expect((await main([], made.deps)).code).toBe(1)
  expect(made.said(`push`)).toEqual([
    `push ${PushKind.Notice} Nightly docs check failed\ndocs shop: could not start: no space`,
  ])
})

Deno.test(`a project whose GitHub keeps failing is tried and told of twice a night, no more`, async () => {
  const made = rig()
  made.deps.pulls.mergedSince = () => Promise.reject(new Error(`HTTP 502`))
  const codes: number[] = []
  for (let pass = 0; pass < 4; pass++) codes.push((await main([], made.deps)).code)
  expect(codes).toEqual([1, 1, 0, 0])
  expect(made.said(`push`)).toHaveLength(2)
  expect(made.rows.map(({ state, detail }) => [state, detail])).toEqual([
    [DocsState.Failed, `HTTP 502`],
    [DocsState.Failed, `HTTP 502`],
  ])
})

Deno.test(`a verdict counts only at the start and for the asked head`, () => {
  expect(verdictOf(`DOCS PASS ${HEAD}`, HEAD)).toBe(true)
  expect(verdictOf(`DOCS REJECT ${HEAD}\nx`, HEAD)).toBe(false)
  expect(verdictOf(`I say DOCS PASS ${HEAD}`, HEAD)).toBeNull()
  expect(verdictOf(`DOCS PASS ${NEXT}`, HEAD)).toBeNull()
})
