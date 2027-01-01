import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { closeNarrowed, closingComment } from "./narrowed.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REPO = `acme/shop`
const ISSUE = `acme/shop#5`
const PR = `acme/shop#40`
const LIBRARY_PR = `acme/ts-libs#12`

/** The later step of {@link ISSUE}, by `login`, with `body`. */
const step = (body = `Step of #5\n\nThe rest of the work.`, login = `acme`) => ({
  number: 6,
  body,
  author: { login },
})

/** A fake `gh` where {@link ISSUE} is open and narrowed to its first step. */
function narrowedFake(setup: (fake: FakeGh) => void = () => {}): FakeGh {
  const fake = fakeGh()
  fake.views.set(ISSUE, fake.view(issue(5), REPO))
  fake.stepHits.set(REPO, [step()])
  setup(fake)
  return fake
}

const writes = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[2] === `close` || argv[2] === `comment`)
const post = [`gh`, `issue`, `comment`, `5`, `--repo`, REPO, `--body`, closingComment(PR)]
const close = [`gh`, `issue`, `close`, `5`, `-R`, REPO, `--reason`, `completed`]
const owner = { login: `acme` }

for (const lost of [`comment`, `close`]) {
  Deno.test(`a lost ${lost} response never repeats the narrowed comment or close`, async () => {
    const fake = narrowedFake()
    const github = ghCli(fake.exec)
    const first = ghCli(async (...args) => {
      const result = await fake.exec(...args)
      if (fake.calls.at(-1)?.[2] === lost) throw new Error(`lost response`)
      return result
    })
    const [line] = await closeNarrowed(first, PR, ISSUE, `Narrows #5.`)
    expect(line).toContain(`lost response`)
    expect(writes(fake)).toEqual(lost === `comment` ? [post] : [post, close])
    const lines = await closeNarrowed(github, PR, ISSUE, `Narrows #5.`)
    expect(lines).toEqual(
      lost === `comment` ? [`closed ${ISSUE}: ${PR} finished its narrowed scope`] : [],
    )
    expect(writes(fake)).toEqual([post, close])
  })
}

Deno.test(`only the owner's exact narrowed comment for this PR counts, including CRLF`, async () => {
  const fake = narrowedFake()
  const body = closingComment(PR)
  expect(body).toContain(`https://github.com/acme/shop/pull/40`)
  fake.views.get(ISSUE)!.comments.push(
    { author: null, body },
    { author: { login: `someone` }, body },
    { author: owner, body: closingComment(`acme/shop#41`) },
    { author: owner, body: body + ` extra` },
  )
  const github = ghCli(fake.exec)
  await closeNarrowed(github, PR, ISSUE, `Narrows #5.`)
  expect(writes(fake)).toEqual([post, close])
  const view = fake.views.get(ISSUE)!
  view.state = `OPEN`
  view.comments.at(-1)!.body = body.replaceAll(`\n`, `\r\n`)
  await closeNarrowed(github, PR, ISSUE, `Narrows #5.`)
  expect(writes(fake)).toEqual([post, close, close])
})

Deno.test(`a refused narrowed comment leaves the issue open`, async () => {
  const fake = narrowedFake((fake) => fake.refused.add(`comment ${ISSUE}`))
  const [line] = await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
  expect(line).toContain(`gh issue comment failed`)
  expect(writes(fake)).toEqual([post])
})

Deno.test(`a pull request or an issue without a verified owner gets neither write`, async () => {
  for (
    const change of [
      { url: `https://github.com/acme/shop/pull/5` },
      { author: { login: `other` } },
      { author: null },
    ]
  ) {
    const fake = narrowedFake()
    Object.assign(fake.views.get(ISSUE)!, change)
    await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
    expect(writes(fake)).toEqual([])
  }
})

Deno.test(`the PR itself and a body naming a different issue get neither write`, async () => {
  const fake = narrowedFake()
  const github = ghCli(fake.exec)
  await closeNarrowed(github, ISSUE, ISSUE, `Narrows #5.`)
  expect(fake.calls).toEqual([])
  await closeNarrowed(github, PR, ISSUE, `Narrows #9.`)
  expect(writes(fake)).toEqual([])
})

Deno.test(`a library PR built for an app's narrowed issue never closes it`, async () => {
  const fake = narrowedFake()
  const body = `For acme/shop#5: the helper it needs.`
  expect(await closeNarrowed(ghCli(fake.exec), LIBRARY_PR, ISSUE, body)).toEqual([])
  expect(fake.calls).toEqual([])
})

for (
  const line of [
    `Part of #5`,
    `Refs #5`,
    `Partly does #5`,
    `This does not close #5`,
    `Won't close acme/shop#5 yet`,
  ]
) {
  Deno.test(`a PR line "${line}" keeps the narrowed issue open`, async () => {
    const fake = narrowedFake()
    const body = `Narrows #5 to its first step.\n${line}`
    expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, body)).toEqual([])
    expect(writes(fake)).toEqual([])
  })
}

Deno.test(`work-left wording on a line that names another issue keeps nothing open`, async () => {
  const fake = narrowedFake()
  const body = `Narrows #5 to its first step.\nPart of #9`
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, body)).toHaveLength(1)
})

Deno.test(`a numbered "Step 2 of" line narrows the issue too`, async () => {
  const fake = narrowedFake((fake) => fake.stepHits.set(REPO, [step(`Step 2 of #5`)]))
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toHaveLength(1)
})

Deno.test(`an issue with no later step, or a step line by someone else, stays open`, async () => {
  for (const hits of [[], [step(`Mentions #5 in passing.`)], [step(`Step of #5`, `stranger`)]]) {
    const fake = narrowedFake((fake) => fake.stepHits.set(REPO, hits))
    expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toEqual([])
    expect(writes(fake)).toEqual([])
  }
})

Deno.test(`a closed issue is not searched for or closed again`, async () => {
  const fake = narrowedFake((fake) =>
    fake.views.set(ISSUE, { ...fake.views.get(ISSUE)!, state: `CLOSED` })
  )
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toEqual([])
  expect(fake.calls.some((argv) => argv.includes(`--search`))).toBe(false)
  expect(writes(fake)).toEqual([])
})

Deno.test(`an unreadable issue stays open with a line and is never searched for`, async () => {
  const fake = narrowedFake((fake) => fake.views.delete(ISSUE))
  const [line] = await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
  expect(line).toMatch(/^acme\/shop#5 stays open: gh issue view failed/)
  expect(fake.calls.some((argv) => argv.includes(`--search`))).toBe(false)
  expect(writes(fake)).toEqual([])
})

Deno.test(`a failed search keeps the issue open with a line`, async () => {
  const fake = narrowedFake((fake) => fake.stepHits.delete(REPO))
  const [line] = await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
  expect(line).toMatch(/^acme\/shop#5 stays open: gh issue list failed/)
  expect(writes(fake).length).toBe(0)
})

/**
 * {@link narrowedFake} with the repository renamed to `acme/store` and a later step with `body`.
 * As on GitHub, a search under the old name finds nothing and gives no error.
 */
function renamedFake(body?: string): FakeGh {
  return narrowedFake((fake) => {
    fake.renames.set(REPO, `acme/store`)
    fake.stepHits.set(REPO, [])
    fake.stepHits.set(`acme/store`, [step(body)])
  })
}

for (const line of [`Step of acme/store#5`, `Step of acme/shop#5`, `Step of #5`]) {
  Deno.test(`a renamed repository's narrowed issue with a "${line}" step is closed`, async () => {
    const fake = renamedFake(line)
    expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toHaveLength(1)
    expect(writes(fake)).toEqual([post, close])
  })
}

Deno.test(`a step of another repository's issue leaves a renamed repository's issue open`, async () => {
  const fake = renamedFake(`Step of acme/other#5`)
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toEqual([])
  expect(writes(fake)).toEqual([])
})

Deno.test(`a PR that names a renamed repository's issue only by its current name closes it`, async () => {
  const fake = renamedFake()
  const body = `Narrows acme/store#5 to its first step.`
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, body)).toHaveLength(1)
  expect(writes(fake)).toEqual([post, close])
})

for (const ref of [`acme/store#5`, `Acme/Store#5`, `Acme/Shop#5`]) {
  Deno.test(`a "Refs ${ref}" line keeps a renamed repository's issue open`, async () => {
    const fake = renamedFake()
    const body = `Narrows #5.\nRefs ${ref}`
    expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, body)).toEqual([])
    expect(writes(fake)).toEqual([])
  })
}

Deno.test(`a renamed repository's issue that names itself as a step stays open`, async () => {
  const fake = renamedFake()
  fake.stepHits.set(`acme/store`, [{ ...step(`Step of acme/store#5`), number: 5 }])
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toEqual([])
  expect(writes(fake)).toEqual([])
})

Deno.test(`an unreadable current name keeps the narrowed issue open with a line`, async () => {
  const fake = renamedFake()
  fake.failing.add(REPO)
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)).toEqual([
    `${ISSUE} stays open: gh api failed: HTTP 502: Bad Gateway`,
  ])
  expect(writes(fake)).toEqual([])
})

Deno.test(`a refused close reports the failure and retries only the close`, async () => {
  const fake = narrowedFake((fake) => fake.refused.add(`close ${ISSUE}`))
  const [line] = await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
  expect(line).toMatch(/^acme\/shop#5 stays open: gh issue close failed/)
  fake.refused.clear()
  await closeNarrowed(ghCli(fake.exec), PR, ISSUE, `Narrows #5.`)
  expect(writes(fake)).toEqual([post, close, close])
})

Deno.test(`a PR with no body reads nothing`, async () => {
  const fake = narrowedFake()
  expect(await closeNarrowed(ghCli(fake.exec), PR, ISSUE, null)).toEqual([])
  expect(fake.calls).toEqual([])
})

for (
  const body of [
    `Closes #7.\n\nUnblocks #5.`,
    `Closes #7. Follow-up to #5, whose first step is still open.`,
    `Closes #7.\n\nBlocked by #5 before; it builds on the same module.`,
  ]
) {
  Deno.test(`a merged PR mentioning another narrowed issue leaves it open: ${JSON.stringify(body)}`, async () => {
    const fake = narrowedFake((fake) => fake.views.set(`acme/shop#7`, fake.view(issue(7), REPO)))
    expect(await closeNarrowed(ghCli(fake.exec), PR, `acme/shop#7`, body)).toEqual([])
    expect(writes(fake)).toEqual([])
  })
}

Deno.test(`a PR no queue item was built for closes nothing and reads nothing`, async () => {
  const fake = narrowedFake()
  expect(await closeNarrowed(ghCli(fake.exec), PR, null, `Narrows #5.`)).toEqual([])
  expect(fake.calls).toEqual([])
})
