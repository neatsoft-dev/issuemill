import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { IssueView } from "./github.ts"
import {
  confirmPublish,
  type PublishingRelease,
  type PublishPorts,
  type PublishStage,
  watchTagBuild,
} from "./release-publish.ts"
import { PUBLISH_MS, QUEUE_MS, WATCH_MS } from "./release-stop.ts"

/**
 * The build and publish of a release (`release-publish.ts`) against faked Woodpecker, JSR and
 * GitHub reads and faked saves: one test per row of the state table in docs/queue-releases.md, "The
 * release's build and publish".
 */

const COMMIT = `a`.repeat(40)
const REPO = `spy4x/preact-components`
const ISSUE = `acme/ringmaster-next#9`
const PIPELINE = `https://ci.example.com/repos/15/pipeline/51`
const BODY = `<!-- agent -->\nReleased ${REPO} 1.4.3 in code: ` +
  `https://github.com/${REPO}/pull/7, tag v1.4.3.`
/** The time of every pass; a release entered its stage then, unless a test says otherwise. */
const NOW = new Date(`2026-11-29T10:00:00Z`)
/** A time `ms` before {@link NOW}. */
const before = (ms: number) => new Date(NOW.getTime() - ms)

/** A release of {@link REPO} 1.4.3, tagged `v1.4.3`, of two JSR packages. */
const release = (over: Partial<PublishingRelease> = {}): PublishingRelease => ({
  id: `0193a1b2-0000-7000-8000-000000000001`,
  repo: REPO,
  issue: ISSUE,
  recipe: {
    bump: [`deno`, `task`, `release:bump`, `{version}`],
    checks: [[`deno`, `task`, `check`]],
    tag: `v{version}`,
    jsr: [`@spy4x/preact-ui`, `@spy4x/preact-system`],
  },
  version: `1.4.3`,
  pr: `${REPO}#7`,
  tag: `v1.4.3`,
  mergeCommit: COMMIT,
  pipeline: null,
  error: null,
  attempts: 0,
  since: NOW,
  ...over,
})

interface Setup {
  /** What the tag lookup finds. */
  found?: string | null
  /** The pipeline's status. */
  status?: string | null
  /** The JSR refs that are published. */
  published?: string[]
  /** The issue's comments; `null` makes its read fail. */
  comments?: string[] | null
  /** Makes the comment fail. */
  commentFails?: boolean
  /** What every save answers. */
  stays?: boolean
}

/** Ports that record every read, write and save. */
function portsOf(setup: Setup = {}) {
  const saves: unknown[][] = []
  const comments: string[] = []
  const reads: string[] = []
  const stays = setup.stays ?? true
  const save = (...args: unknown[]) => {
    saves.push(args)
    return Promise.resolve(stays)
  }
  const ports: PublishPorts = {
    reads: {
      tagPipeline: (repo, tag, commit, saved) => {
        reads.push(`verify ${repo} ${tag} ${commit} ${saved}`)
        const url = saved ?? (setup.found === undefined ? PIPELINE : setup.found)
        const status = setup.status === undefined ? `success` : setup.status
        return Promise.resolve(url ? { url, status } : null)
      },
      jsrPublished: (ref) => {
        reads.push(ref)
        return Promise.resolve((setup.published ?? []).includes(ref))
      },
    },
    github: {
      viewIssue: () =>
        setup.comments === null ? Promise.reject(new Error(`gh: not found`)) : Promise.resolve(
          {
            comments: (setup.comments ?? []).map((body) => ({ author: null, body })),
          } as unknown as IssueView,
        ),
      commentIssue: (_ref, body) => {
        if (setup.commentFails) return Promise.reject(new Error(`GitHub refused the comment`))
        comments.push(body)
        return Promise.resolve()
      },
    },
    saves: {
      pipeline: (id, url) => save(`pipeline`, id, url),
      built: (id) => save(`built`, id),
      published: (id) => save(`published`, id),
      error: (id, stage: PublishStage, error) => save(`error`, id, stage, error),
      retry: (id, stage, error, attempts) => save(`retry`, id, stage, error, attempts),
      fail: (id, stage, error) => save(`fail`, id, stage, error),
      clock: (id, stage) => save(`clock`, id, stage),
    },
    now: () => NOW,
  }
  return { ports, saves, comments, reads }
}

const ID = release().id
const BOTH = [`jsr:@spy4x/preact-ui@1.4.3`, `jsr:@spy4x/preact-system@1.4.3`]

for (const pipeline of [null, PIPELINE]) {
  Deno.test(`a ${pipeline ? "saved" : "new"} pipeline waits for a valid release identity`, async () => {
    for (const over of [{ mergeCommit: null }, { mergeCommit: `abc` }, { tag: null }]) {
      const { ports, saves, reads } = portsOf()
      const lines = await watchTagBuild(ports, release({ ...over, pipeline }))
      expect(saves).toEqual([])
      expect(reads).toEqual([])
      expect(lines[0]).toContain(`tag or merge commit`)
    }
  })
}

Deno.test(`a tag-build release with no pipeline saves the listed one and judges it in the same pass`, async () => {
  const { ports, saves, reads } = portsOf()
  const lines = await watchTagBuild(ports, release())
  expect(reads).toEqual([`verify ${REPO} v1.4.3 ${COMMIT} null`])
  expect(saves).toEqual([[`pipeline`, ID, PIPELINE], [`built`, ID]])
  expect(lines).toEqual([`release of ${REPO} 1.4.3: the tag build ${PIPELINE} passed`])
})

Deno.test(`a tag Woodpecker does not list, or cannot read, is a line and leaves the release untouched`, async () => {
  const { ports, saves, reads } = portsOf({ found: null })
  const lines = await watchTagBuild(ports, release())
  expect(saves).toEqual([])
  expect(reads).toEqual([`verify ${REPO} v1.4.3 ${COMMIT} null`])
  expect(lines).toEqual([
    `release of ${REPO} 1.4.3: could not verify a Woodpecker pipeline for v1.4.3 at ${COMMIT}`,
  ])
})

Deno.test(`a saved pipeline that passed moves the release to publish, with no second lookup`, async () => {
  const { ports, saves, reads } = portsOf()
  await watchTagBuild(ports, release({ pipeline: PIPELINE, error: `an earlier stop` }))
  expect(reads).toEqual([`verify ${REPO} v1.4.3 ${COMMIT} ${PIPELINE}`])
  expect(saves).toEqual([[`built`, ID]])
})

Deno.test(`a created, pending or running pipeline leaves the release untouched with no line`, async () => {
  for (const status of [`created`, `pending`, `running`]) {
    const { ports, saves } = portsOf({ status })
    expect(await watchTagBuild(ports, release({ pipeline: PIPELINE }))).toEqual([])
    expect(saves).toEqual([])
  }
})

Deno.test(`an unreadable pipeline is a line and leaves the release untouched`, async () => {
  const { ports, saves } = portsOf({ status: null })
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE })))
    .toEqual([`release of ${REPO} 1.4.3: could not verify ${PIPELINE} for v1.4.3 at ${COMMIT}`])
  expect(saves).toEqual([])
})

Deno.test(`a tag build that failed, was killed or errored fails the release at once, naming its status`, async () => {
  for (const status of [`failure`, `killed`, `error`]) {
    const { ports, saves } = portsOf({ status })
    const lines = await watchTagBuild(ports, release({ pipeline: PIPELINE }))
    const error = `the tag-build step stopped: ${PIPELINE} ended ${status}`
    expect(saves).toEqual([[`fail`, ID, `tag-build`, error]])
    expect(lines).toEqual([
      `release of ${REPO} failed at tag-build: ${PIPELINE} ended ${status}`,
    ])
  }
})

Deno.test(`a blocked or declined tag build saves once that approving it is the owner's action, and waits`, async () => {
  for (const status of [`blocked`, `declined`]) {
    const { ports, saves } = portsOf({ status })
    const error = `the tag-build step stopped: ${PIPELINE} is ${status}: approving the pipeline ` +
      `is the owner's action`
    expect(await watchTagBuild(ports, release({ pipeline: PIPELINE }))).toHaveLength(1)
    expect(saves).toEqual([[`error`, ID, `tag-build`, error]])
    expect(await watchTagBuild(ports, release({ pipeline: PIPELINE, error }))).toEqual([])
    expect(saves).toHaveLength(1)
  }
})

/** A wait of a tag build: what Woodpecker answers, the saved row, why it waits. */
type WaitCase = [Setup, Partial<PublishingRelease>, string]

/** Checks each case waits just under `limit` since it entered tag-build and fails at `limit`. */
async function failsAt(cases: WaitCase[], limit: number, words: string) {
  for (const [setup, over, why] of cases) {
    const early = portsOf(setup)
    await watchTagBuild(early.ports, release({ ...over, since: before(limit - 1) }))
    expect(early.saves.filter((save) => save[0] === `fail`)).toEqual([])
    const { ports, saves } = portsOf(setup)
    const lines = await watchTagBuild(ports, release({ ...over, since: before(limit) }))
    expect(lines).toEqual([`release of ${REPO} failed at tag-build: ${why} after ${words}`])
    expect(saves).toEqual([
      [`fail`, ID, `tag-build`, `the tag-build step stopped: ${why} after ${words}`],
    ])
  }
}

Deno.test(`a tag build not listed or blocked fails the release 3 hours after it entered tag-build`, async () => {
  await failsAt(
    [
      [{ found: null }, {}, `could not verify a Woodpecker pipeline for v1.4.3 at ${COMMIT}`],
      [
        { status: `blocked` },
        { pipeline: PIPELINE },
        `${PIPELINE} is blocked: approving the pipeline is the owner's action`,
      ],
    ],
    WATCH_MS,
    `3 hours`,
  )
})

Deno.test(`a found tag build created, pending, running or unreadable fails the release only 24 hours after it entered tag-build`, async () => {
  await failsAt(
    [
      [{ status: `created` }, { pipeline: PIPELINE }, `${PIPELINE} is created`],
      [{ status: `pending` }, { pipeline: PIPELINE }, `${PIPELINE} is pending`],
      [{ status: `running` }, { pipeline: PIPELINE }, `${PIPELINE} is running`],
      [
        { status: null },
        { pipeline: PIPELINE },
        `could not verify ${PIPELINE} for v1.4.3 at ${COMMIT}`,
      ],
    ],
    QUEUE_MS,
    `24 hours`,
  )
})

Deno.test(`a tag build found in the same pass but unreadable waits past 3 hours`, async () => {
  const { ports, saves } = portsOf({ status: null })
  expect(await watchTagBuild(ports, release({ since: before(WATCH_MS) })))
    .toEqual([`release of ${REPO} 1.4.3: could not verify ${PIPELINE} for v1.4.3 at ${COMMIT}`])
  expect(saves).toEqual([[`pipeline`, ID, PIPELINE]])
})

Deno.test(`a tag-build release with no clock yet starts it on its first wait`, async () => {
  const { ports, saves } = portsOf({ status: `running` })
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE, since: null }))).toEqual([])
  expect(saves).toEqual([[`clock`, ID, `tag-build`]])
})

Deno.test(`a release that left tag-build meanwhile says so`, async () => {
  const { ports } = portsOf({ stays: false })
  expect(await watchTagBuild(ports, release()))
    .toEqual([`release of ${REPO} 1.4.3 left tag-build meanwhile`])
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE })))
    .toEqual([`release of ${REPO} 1.4.3 left tag-build meanwhile`])
})

Deno.test(`a saved pipeline on another host or a malformed tag fails the release and reads nothing`, async () => {
  for (const over of [{ pipeline: `https://ci.example.org/repos/1/pipeline/2` }, { tag: `-x y` }]) {
    const { ports, saves, reads } = portsOf()
    await watchTagBuild(ports, release(over))
    expect(reads).toEqual([])
    expect(saves.map((save) => save[0])).toEqual([`fail`])
  }
})

Deno.test(`a publish release whose every package JSR shows comments once and ends done`, async () => {
  const { ports, saves, comments, reads } = portsOf({ published: BOTH })
  const lines = await confirmPublish(ports, release())
  expect(reads).toEqual(BOTH)
  expect(comments).toEqual([BODY])
  expect(saves).toEqual([[`published`, ID]])
  expect(lines).toEqual([
    `released ${REPO} 1.4.3 in code`,
    `commented on ${ISSUE} that ${REPO} 1.4.3 is out`,
  ])
})

Deno.test(`a package JSR does not show yet is a line naming it, with no comment and no save`, async () => {
  const { ports, saves, comments } = portsOf({ published: [BOTH[0]] })
  const lines = await confirmPublish(ports, release())
  expect([saves, comments]).toEqual([[], []])
  expect(lines).toEqual([
    `release of ${REPO} 1.4.3: JSR does not show @spy4x/preact-system at 1.4.3 yet`,
  ])
})

Deno.test(`a package JSR does not show 30 minutes after the build passed fails the release`, async () => {
  const early = portsOf({ published: [BOTH[0]] })
  await confirmPublish(early.ports, release({ since: before(PUBLISH_MS - 1) }))
  expect(early.saves).toEqual([])
  const { ports, saves, comments } = portsOf({ published: [BOTH[0]] })
  const why = `JSR does not show @spy4x/preact-system at 1.4.3 yet after 30 minutes`
  expect(await confirmPublish(ports, release({ since: before(PUBLISH_MS) }))).toEqual([
    `release of ${REPO} failed at publish: ${why}`,
  ])
  expect([saves, comments]).toEqual([
    [[`fail`, ID, `publish`, `the publish step stopped: ${why}`]],
    [],
  ])
})

Deno.test(`a comment already on the issue is not posted again, and the release ends done`, async () => {
  const { ports, saves, comments } = portsOf({ published: BOTH, comments: [`other`, `${BODY}\n`] })
  expect(await confirmPublish(ports, release())).toEqual([`released ${REPO} 1.4.3 in code`])
  expect(comments).toEqual([])
  expect(saves).toEqual([[`published`, ID]])
})

Deno.test(`a comment GitHub refuses is a line, and the release still ends done`, async () => {
  const { ports, saves } = portsOf({ published: BOTH, commentFails: true })
  const lines = await confirmPublish(ports, release())
  expect(saves).toEqual([[`published`, ID]])
  expect(lines).toEqual([
    `released ${REPO} 1.4.3 in code`,
    `could not comment on ${ISSUE}: GitHub refused the comment`,
  ])
})

Deno.test(`an issue that cannot be read gets no comment, and the release still ends done`, async () => {
  const { ports, saves, comments } = portsOf({ published: BOTH, comments: null })
  const lines = await confirmPublish(ports, release())
  expect([saves, comments]).toEqual([[[`published`, ID]], []])
  expect(lines[1]).toBe(`could not read ${ISSUE}, so no comment says ${REPO} 1.4.3 is out`)
})

Deno.test(`a release that left publish meanwhile says so after its comment`, async () => {
  const { ports } = portsOf({ published: BOTH, stays: false })
  expect((await confirmPublish(ports, release())).at(-1))
    .toBe(`release of ${REPO} 1.4.3 left publish meanwhile`)
})

Deno.test(`a malformed saved version fails the release and asks JSR nothing`, async () => {
  const { ports, saves, reads } = portsOf({ published: BOTH })
  await confirmPublish(ports, release({ version: `1.4` }))
  expect(reads).toEqual([])
  expect(saves).toEqual([[
    `fail`,
    ID,
    `publish`,
    `the publish step stopped: the saved version is no x.y.z`,
  ]])
})
