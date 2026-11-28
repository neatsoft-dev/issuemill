/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { IssueView } from "./github.ts"
import {
  confirmPublish,
  type PublishingRelease,
  type PublishPorts,
  type PublishStage,
  watchTagBuild,
} from "./release-publish.ts"

/**
 * The build and publish of a release (`release-publish.ts`) against faked Woodpecker, JSR and
 * GitHub reads and faked saves: one test per row of the state table in docs/engine-queue.md, "The
 * release's build and publish".
 */

const REPO = `spy4x/preact-components`
const ISSUE = `spy4x/ringmaster-next#9`
const PIPELINE = `https://ci.antonshubin.com/repos/15/pipeline/51`
const BODY = `<!-- agent -->\nReleased ${REPO} 1.4.3 in code: ` +
  `https://github.com/${REPO}/pull/7, tag v1.4.3.`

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
  pipeline: null,
  error: null,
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
      tagPipeline: (repo, tag) => {
        reads.push(`lookup ${repo} ${tag}`)
        return Promise.resolve(setup.found === undefined ? PIPELINE : setup.found)
      },
      pipelineStatus: (url) => {
        reads.push(`status ${url}`)
        return Promise.resolve(setup.status === undefined ? `success` : setup.status)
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
    },
  }
  return { ports, saves, comments, reads }
}

const ID = release().id
const BOTH = [`jsr:@spy4x/preact-ui@1.4.3`, `jsr:@spy4x/preact-system@1.4.3`]

Deno.test(`a tag-build release with no pipeline saves the listed one and judges it in the same pass`, async () => {
  const { ports, saves, reads } = portsOf()
  const lines = await watchTagBuild(ports, release())
  expect(reads).toEqual([`lookup ${REPO} v1.4.3`, `status ${PIPELINE}`])
  expect(saves).toEqual([[`pipeline`, ID, PIPELINE], [`built`, ID]])
  expect(lines).toEqual([`release of ${REPO} 1.4.3: the tag build ${PIPELINE} passed`])
})

Deno.test(`a tag Woodpecker does not list, or cannot read, is a line and leaves the release untouched`, async () => {
  const { ports, saves, reads } = portsOf({ found: null })
  const lines = await watchTagBuild(ports, release())
  expect(saves).toEqual([])
  expect(reads).toEqual([`lookup ${REPO} v1.4.3`])
  expect(lines).toEqual([`release of ${REPO} 1.4.3: Woodpecker lists no pipeline of v1.4.3 yet`])
})

Deno.test(`a saved pipeline that passed moves the release to publish, with no second lookup`, async () => {
  const { ports, saves, reads } = portsOf()
  await watchTagBuild(ports, release({ pipeline: PIPELINE, error: `an earlier stop` }))
  expect(reads).toEqual([`status ${PIPELINE}`])
  expect(saves).toEqual([[`built`, ID]])
})

Deno.test(`a pending or running pipeline leaves the release untouched with no line`, async () => {
  for (const status of [`pending`, `running`]) {
    const { ports, saves } = portsOf({ status })
    expect(await watchTagBuild(ports, release({ pipeline: PIPELINE }))).toEqual([])
    expect(saves).toEqual([])
  }
})

Deno.test(`an unreadable pipeline is a line and leaves the release untouched`, async () => {
  const { ports, saves } = portsOf({ status: null })
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE })))
    .toEqual([`release of ${REPO} 1.4.3: could not read ${PIPELINE}`])
  expect(saves).toEqual([])
})

Deno.test(`a tag build that failed, was killed or errored saves the error naming its status and keeps tag-build`, async () => {
  for (const status of [`failure`, `killed`, `error`]) {
    const { ports, saves } = portsOf({ status })
    const lines = await watchTagBuild(ports, release({ pipeline: PIPELINE }))
    const error = `the tag-build step stopped: ${PIPELINE} ended ${status}`
    expect(saves).toEqual([[`error`, ID, `tag-build`, error]])
    expect(lines).toEqual([
      `release of ${REPO} stopped at tag-build: ${PIPELINE} ended ${status}`,
    ])
  }
})

Deno.test(`a blocked or declined tag build saves that approving it is the owner's action`, async () => {
  for (const status of [`blocked`, `declined`]) {
    const { ports, saves } = portsOf({ status })
    await watchTagBuild(ports, release({ pipeline: PIPELINE }))
    expect(saves).toEqual([[
      `error`,
      ID,
      `tag-build`,
      `the tag-build step stopped: ${PIPELINE} is ${status}: approving the pipeline is the ` +
      `owner's action`,
    ]])
  }
})

Deno.test(`a failed tag build already saved is not saved or said again`, async () => {
  const { ports, saves } = portsOf({ status: `failure` })
  const error = `the tag-build step stopped: ${PIPELINE} ended failure`
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE, error }))).toEqual([])
  expect(saves).toEqual([])
})

Deno.test(`a release that left tag-build meanwhile says so`, async () => {
  const { ports } = portsOf({ stays: false })
  expect(await watchTagBuild(ports, release()))
    .toEqual([`release of ${REPO} 1.4.3 left tag-build meanwhile`])
  expect(await watchTagBuild(ports, release({ pipeline: PIPELINE })))
    .toEqual([`release of ${REPO} 1.4.3 left tag-build meanwhile`])
})

Deno.test(`a saved pipeline on another host or a malformed tag saves the error and reads nothing`, async () => {
  for (const over of [{ pipeline: `https://ci.example.com/repos/1/pipeline/2` }, { tag: `-x y` }]) {
    const { ports, saves, reads } = portsOf()
    await watchTagBuild(ports, release(over))
    expect(reads).toEqual([])
    expect(saves.map((save) => save[0])).toEqual([`error`])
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

Deno.test(`a malformed saved version saves the error and asks JSR nothing`, async () => {
  const { ports, saves, reads } = portsOf({ published: BOTH })
  await confirmPublish(ports, release({ version: `1.4` }))
  expect(reads).toEqual([])
  expect(saves).toEqual([[
    `error`,
    ID,
    `publish`,
    `the publish step stopped: the saved version is no x.y.z`,
  ]])
})
