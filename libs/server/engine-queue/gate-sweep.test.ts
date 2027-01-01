import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import {
  findGatePassed,
  gatePassedAt,
  gatePassedHead,
  isMergeTrain,
  itemOf,
  requiresMergeCommit,
  TRAIN_MARKER,
} from "./gate-sweep.ts"
import { canonOf } from "./aliases.ts"
import { ghCli } from "./github.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { TEXT_MAX } from "./refs.ts"
import { byOwner } from "./stale.ts"

const HEAD = `a`.repeat(40)
const OLD = `b`.repeat(40)
const PR = `acme/rostok#5`
const AGENT = `<!-- agent -->`

/** When a fixture's comment was written, unless it says otherwise. */
const WRITTEN = `2026-12-01T00:00:00Z`
const owner = (body: string, createdAt = WRITTEN) => ({
  author: { login: `acme` },
  body,
  createdAt,
})
const passed = (head = HEAD) => owner(`${AGENT}\nGate passed.\n<!-- gate-passed ${head} -->`)

/** The gate view of `pr` in `acme/rostok`: by the owner, its head {@link HEAD}, gate passed. */
function view(over: Record<string, unknown> = {}) {
  return {
    title: `feat: thing`,
    url: `https://github.com/acme/rostok/pull/5`,
    author: { login: `acme` },
    headRefOid: HEAD,
    comments: [passed()],
    closingIssuesReferences: [],
    ...over,
  }
}

const closes = (owner: string, name: string, number: number) => ({
  number,
  repository: { name, owner: { login: owner } },
})

/** A fake `gh` whose search lists `refs` and whose gate views are `views` by ref. */
function github(views: Record<string, unknown>, refs = Object.keys(views)): FakeGh {
  const fake = fakeGh()
  fake.search = refs.map((ref) => {
    const [repo, n] = ref.split(`#`)
    return { number: Number(n), repository: { nameWithOwner: repo }, url: `x` }
  })
  for (const [ref, each] of Object.entries(views)) fake.gateViews.set(ref, each)
  return fake
}

const find = (fake: FakeGh) => findGatePassed(ghCli(fake.exec))

const COMBINED = `acme/rostok#8`
const SOURCES = `${AGENT}\nIndependent review passed on ${OLD}..${HEAD}.\n\n` +
  `- #5 at ${OLD}\n- #6 at ${HEAD}\n- #5 at ${OLD}`

/** The combined PR comes last, after both sources and an unrelated PR. */
function retired(labels: string[], over: Record<string, unknown> = {}) {
  const pull = {
    title: `renamed`,
    headRefName: `batch/${HEAD}`,
    state: `OPEN`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    baseRefName: `main`,
    isCrossRepository: false,
    statusCheckRollup: [],
    body: SOURCES,
    labels: labels.map((name) => ({ name })),
    ...over,
  }
  const fake = github({
    [PR]: view(),
    [`acme/rostok#6`]: view(),
    [`acme/rostok#7`]: view(),
    [COMBINED]: view(pull),
  })
  fake.mergeViews.set(COMBINED, view(pull))
  return fake
}

for (const labels of [[`manual`], [`needs-decision`], [`manual`, `needs-decision`]]) {
  Deno.test(`#2772 ${labels.join(` and `)} holds only the combined PR's sources across pushes`, async () => {
    const result = await findGatePassed(ghCli(retired(labels).exec), [], [`acme/rostok`])
    expect(result.lines).toEqual([])
    expect(result.found.map(({ pr }) => pr)).toEqual([`acme/rostok#7`])
  })
}

for (const state of [`CLOSED`, `MERGED`, `OPEN`]) {
  Deno.test(`#2772 ${state} without an active hold leaves each source independent`, async () => {
    const fake = retired(state === `OPEN` ? [] : [`manual`], { state })
    expect((await find(fake)).found.map(({ pr }) => pr)).toEqual([
      PR,
      `acme/rostok#6`,
      `acme/rostok#7`,
    ])
  })
}

Deno.test(`#2772 a missing, unreadable or malformed combined hold defers only that repository`, async () => {
  for (
    const over of [{ labels: undefined }, { body: `See #7` }, { body: SOURCES + `\n- #ab` }, null]
  ) {
    const fake = retired([`manual`], over ?? {})
    if (!over) fake.mergeViews.delete(COMBINED)
    fake.search!.push({ number: 5, repository: { nameWithOwner: `acme/shop` }, url: `x` })
    fake.gateViews.set(`acme/shop#5`, view())
    const result = await find(fake)
    expect(result.found.map(({ pr }) => pr)).toEqual([`acme/shop#5`])
    expect(result.lines).toHaveLength(1)
  }
})

Deno.test(`#2772 an unread gate can hide a hold, so check the PR before merging its siblings`, async () => {
  const fake = retired([`manual`])
  fake.gateViews.delete(COMBINED)
  expect((await find(fake)).found.map(({ pr }) => pr)).toEqual([`acme/rostok#7`])
  fake.mergeViews.delete(COMBINED)
  expect((await find(fake)).found).toEqual([])
})

Deno.test(`reviewed batches stay open but never enter the squash queue`, async () => {
  for (const title of [`[Batch] two fixes`, `[WIP] [Batch] two fixes`]) {
    const result = await find(github({ [PR]: view({ title }) }))
    expect(result.open).toEqual([PR])
    expect(result.found).toEqual([])
  }
})

Deno.test(`isMergeTrain and requiresMergeCommit recognize train titles, branches and markers`, () => {
  expect(isMergeTrain(`[Train] Merge 2 reviewed PRs`, `feat/x`)).toBe(true)
  expect(isMergeTrain(`renamed`, `train/abc1234-1`)).toBe(true)
  expect(isMergeTrain(`renamed`, `feat/x`, `<!-- agent -->\n${TRAIN_MARKER}`)).toBe(true)
  expect(isMergeTrain(`feat: normal`, `feat/normal`, `<!-- agent -->`)).toBe(false)
  expect(requiresMergeCommit(`[Train] Merge 2 reviewed PRs`, `feat/x`)).toBe(true)
  expect(requiresMergeCommit(`renamed`, `train/abc1234-1`)).toBe(true)
})

Deno.test(`open train PRs never enter the squash queue and do not trigger retired batch holds`, async () => {
  const train = {
    title: `[Train] Merge 2 reviewed PRs`,
    headRefName: `train/abc1234-1`,
    state: `OPEN`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    baseRefName: `main`,
    isCrossRepository: false,
    statusCheckRollup: [],
    body: `${AGENT}\n${TRAIN_MARKER}\n\nIncluded PRs:\n- #5 at ${HEAD}`,
    labels: [{ name: `manual` }],
  }
  const fake = github({ [PR]: view(), [COMBINED]: view(train) })
  fake.mergeViews.set(COMBINED, view(train))
  const result = await find(fake)
  expect(result.lines).toEqual([])
  expect(result.found.map(({ pr }) => pr)).toEqual([PR])
})

Deno.test(`the gate searches mapped repositories and trusts only the operator's PRs and claims`, async () => {
  const vars: Record<string, string> = {
    ENGINE_OWNER: `acme`,
    ENGINE_CODE_ROOT: `/code`,
    ENGINE_CHECKOUTS: `team/ShopApp=shop-app`,
  }
  setInstall(readInstall({ get: (key) => vars[key] }))
  try {
    const pr = `team/ShopApp#1`
    const fake = github({
      [pr]: view(),
      [`team/ShopApp#2`]: view({ author: { login: `team` } }),
      [`team/other#3`]: view(),
      [`acme/ShopApp#4`]: view(),
    })
    expect((await findGatePassed(ghCli(fake.exec), [`ShopApp`])).found.map((hit) => hit.pr))
      .toEqual([pr])
    expect(fake.calls[0]).toContain(`--author`)
    expect(fake.calls[0]).not.toContain(`--owner`)
    expect(byOwner(`team`)).toBe(false)
    expect(byOwner(`acme`)).toBe(true)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`gatePassedHead takes the newest marker in the owner's agent comments`, () => {
  expect(gatePassedHead([passed(OLD), passed(HEAD)])).toBe(HEAD)
  expect(gatePassedHead([passed(HEAD), passed(OLD)])).toBe(OLD)
  expect(gatePassedHead([])).toBeNull()
})

Deno.test(`gatePassedHead reads only the first TEXT_MAX characters of a comment`, () => {
  const late = owner(`${AGENT}${` `.repeat(TEXT_MAX)}<!-- gate-passed ${HEAD} -->`)
  expect(gatePassedHead([late])).toBeNull()
})

Deno.test(`a PR by the owner whose gate passed on its head is found under its own ref`, async () => {
  const result = await find(github({ [PR]: view() }))
  expect(result).toEqual({
    found: [{ pr: PR, head: HEAD, item: PR, title: `feat: thing`, passedAt: WRITTEN }],
    open: [PR],
    lines: [],
  })
})

Deno.test(`a refusal after a passed gate revokes that head even in a heading or review note`, () => {
  for (
    const verdict of [
      `## Verdict: NEEDS-FIX`,
      `Reviewer verdict: needs-fix`,
      `Re-review: needs-fix`,
      `Security review of this head failed.`,
      `Remaining findings\nDesign review: needs-fix`,
    ]
  ) {
    expect(gatePassedHead([passed(), owner(`${AGENT}\n${verdict}`)])).toBeNull()
  }
})

Deno.test(`a newer agent comment saying the gate failed leaves the PR`, async () => {
  const failed = owner(`${AGENT}\nThe reviewer gate failed: two findings.`)
  const result = await find(github({ [PR]: view({ comments: [passed(), failed] }) }))
  expect(result).toEqual({ found: [], lines: [], open: [PR] })
})

Deno.test(`a marker another account, the owner's bot or a deleted account wrote leaves the PR`, async () => {
  const stranger = { ...passed(), author: { login: `stranger` } }
  const bot = { ...passed(), author: { login: `acme-bot` } }
  for (const comments of [[stranger], [bot], [{ ...passed(), author: null }]]) {
    expect(await find(github({ [PR]: view({ comments }) })))
      .toEqual({ found: [], lines: [], open: [PR] })
  }
})

Deno.test(`a marker in an owner comment without the agent lead leaves the PR`, async () => {
  const unmarked = owner(`Gate passed.\n<!-- gate-passed ${HEAD} -->`)
  const result = await find(github({ [PR]: view({ comments: [unmarked] }) }))
  expect(result).toEqual({ found: [], lines: [], open: [PR] })
})

Deno.test(`a marker naming an older commit than the head leaves the PR`, async () => {
  const result = await find(github({ [PR]: view({ comments: [passed(OLD)] }) }))
  expect(result).toEqual({ found: [], lines: [], open: [PR] })
})

/** A gate marker for `head` written on December `day`. */
const passedOn = (head: string, day: number) =>
  owner(passed(head).body, `2026-12-0${day}T00:00:00Z`)

/** When each found PR of {@link PR} and `acme/rostok#6` passed, read alone and then in a page. */
async function passedAt(comments: unknown[]) {
  const alone = await find(github({ [PR]: view({ comments }) }))
  const paged = await find(github({ [PR]: view({ comments }), [`acme/rostok#6`]: view() }))
  return [alone.found[0]?.passedAt, paged.found[0]?.passedAt]
}

Deno.test(`#1901 a PR passed when its first marker was written, whatever commit that named`, async () => {
  const comments = [passedOn(OLD, 2), passedOn(HEAD, 3)]
  expect(await passedAt(comments)).toEqual([`2026-12-02T00:00:00Z`, `2026-12-02T00:00:00Z`])
})

Deno.test(`#1901 a marker that does not count does not date the PR`, async () => {
  const stranger = { ...passedOn(HEAD, 2), author: { login: `stranger` } }
  const unmarked = owner(`<!-- gate-passed ${HEAD} -->`, `2026-12-03T00:00:00Z`)
  const late = owner(`${AGENT}${` `.repeat(TEXT_MAX)}<!-- gate-passed ${HEAD} -->`)
  const comments = [late, stranger, unmarked, owner(`${AGENT}\nWorking.`), passedOn(HEAD, 4)]
  expect(await passedAt(comments)).toEqual([`2026-12-04T00:00:00Z`, `2026-12-04T00:00:00Z`])
})

Deno.test(`#1901 a thread too long for one page is still dated by its first marker`, async () => {
  const more = Array.from({ length: 100 }, () => owner(`unrelated`))
  const comments = [passedOn(OLD, 2), ...more, passedOn(HEAD, 3)]
  const fake = github({ [PR]: view({ comments }), [`acme/rostok#6`]: view() })
  expect((await find(fake)).found[0].passedAt).toBe(`2026-12-02T00:00:00Z`)
  expect(fake.calls.map((argv) => argv[2])).toEqual([`prs`, `graphql`, `view`])
})

Deno.test(`a PR another account opened is left`, async () => {
  const result = await find(github({ [PR]: view({ author: { login: `stranger` } }) }))
  expect(result).toEqual({ found: [], lines: [], open: [PR] })
})

Deno.test(`a PR outside the owner's repositories is never read`, async () => {
  const fake = github({ [PR]: view(), [`evil/rostok#5`]: view() })
  expect((await find(fake)).found.map((found) => found.pr)).toEqual([PR])
  // The PR outside the owner's repositories is never read.
  expect(fake.calls.filter((argv) => argv[2] === `view`).map((argv) => argv[5])).toEqual([
    `acme/rostok`,
  ])
})

for (const batch of [false, true]) {
  Deno.test(`#2292 Refs without a closing issue hold the PR without changing its item, batch: ${batch}`, async () => {
    const fake = github({
      [PR]: view({ body: `Refs #3\nRefs #3\nSee #7` }),
      ...batch && { [`acme/rostok#6`]: view() },
    })
    const [pr] = (await find(fake)).found
    const request = fake.calls[1].at(-1)!
    if (batch) expect(request).toMatch(/pullRequest\([^)]*\)\s*\{[^{}]*\bbody\b/)
    else expect(request.split(`,`)).toContain(`body`)
    expect(pr).toMatchObject({ item: PR, refs: [`acme/rostok#3`] })
  })
}

/** The item of {@link PR} closing `closing`. */
async function itemClosing(closing: unknown[]) {
  const result = await find(github({ [PR]: view({ closingIssuesReferences: closing }) }))
  return result.found.map((found) => found.item)
}

Deno.test(`the item is the PR's one closing issue; two make the PR its own item`, async () => {
  expect(await itemClosing([closes(`acme`, `rostok`, 3)])).toEqual([`acme/rostok#3`])
  expect(await itemClosing([closes(`acme`, `rostok`, 3), closes(`acme`, `rostok`, 4)]))
    .toEqual([PR])
})

Deno.test(`a PR closing several issues of its repository lists them all, else none`, async () => {
  const three = closes(`acme`, `rostok`, 3)
  const four = closes(`acme`, `rostok`, 4)
  const listed = async (closing: unknown[]) => {
    const [found] = (await find(github({ [PR]: view({ closingIssuesReferences: closing }) }))).found
    return [found.item, `closes` in found ? found.closes : `absent`]
  }
  expect(await listed([three, four])).toEqual([PR, [`acme/rostok#3`, `acme/rostok#4`]])
  expect(await listed([four, three])).toEqual([PR, [`acme/rostok#4`, `acme/rostok#3`]])
  expect(await listed([three])).toEqual([`acme/rostok#3`, `absent`])
  expect(await listed([])).toEqual([PR, `absent`])
  expect(await listed([three, closes(`acme`, `seed`, 4)])).toEqual([`acme/rostok#3`, `absent`])
})

Deno.test(`a renamed repository's closing issues are listed under the registered name`, async () => {
  const fake = renamed([closes(`acme`, `abacus`, 481), closes(`acme`, `abacus`, 482)])
  const [found] = (await findGatePassed(ghCli(fake.exec), [`tally`])).found
  expect(found.closes).toEqual([`acme/tally#481`, `acme/tally#482`])
})

Deno.test(`a closing issue in another repository is never the item`, async () => {
  const cases: [unknown[], string][] = [
    [[closes(`acme`, `seed`, 3)], PR],
    [[closes(`acme`, `rostok`, 3), closes(`acme`, `seed`, 4)], `acme/rostok#3`],
  ]
  for (const [closing, item] of cases) expect(await itemClosing(closing)).toEqual([item])
})

Deno.test(`one PR that cannot be read is a line, and the other PRs are still decided`, async () => {
  const fake = github({ [`acme/seed#9`]: view() }, [`acme/rostok#4`, `acme/seed#9`])
  const result = await find(fake)
  expect(result.found.map((found) => found.pr)).toEqual([`acme/seed#9`])
  expect(result.lines).toEqual([
    `gate-sweep could not read acme/rostok#4: gh api graphql could not read acme/rostok#4`,
  ])
})

Deno.test(`a PR view of the wrong shape is a line, never a found PR`, async () => {
  const result = await find(github({ [PR]: view({ headRefOid: 5 }) }))
  expect(result.found).toEqual([])
  expect(result.lines[0]).toMatch(/^gate-sweep could not read acme\/rostok#5: .*unexpected shape/)
})

/** The repository lookups `fake` was asked for, by repository. */
const lookups = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[1] === `api` && argv[3] === `--jq`).map((argv) => argv[2])

/** A fake whose search lists `acme/abacus#485`, closing `closing`, and `acme/tally` renamed. */
function renamed(closing: unknown[] = [closes(`acme`, `abacus`, 481)], more = {}) {
  const fake = github({
    [`acme/abacus#485`]: view({ closingIssuesReferences: closing }),
    ...more,
  })
  fake.renames.set(`acme/tally`, `acme/abacus`)
  return fake
}

Deno.test(`when every listed repository is registered, PRs keep their names and nothing is looked up`, async () => {
  const fake = github({ [PR]: view() })
  const result = await findGatePassed(ghCli(fake.exec), [`rostok`, `seed`])
  expect(result.found.map(({ pr, item }) => [pr, item])).toEqual([[PR, PR]])
  expect(lookups(fake)).toEqual([])
})

Deno.test(`a PR listed under its repository's new name is found under the name the engine registers, carrying the new one`, async () => {
  const result = await findGatePassed(ghCli(renamed().exec), [`tally`])
  expect(result).toEqual({
    found: [{
      pr: `acme/tally#485`,
      head: HEAD,
      item: `acme/tally#481`,
      title: `feat: thing`,
      passedAt: WRITTEN,
      listedAs: `acme/abacus`,
    }],
    open: [`acme/tally#485`],
    lines: [],
  })
})

Deno.test(`a renamed repository's PR with no closing issue is its own item under the old name`, async () => {
  const result = await findGatePassed(ghCli(renamed([]).exec), [`tally`])
  expect(result.found.map(({ pr, item }) => [pr, item])).toEqual([
    [`acme/tally#485`, `acme/tally#485`],
  ])
})

Deno.test(`a PR of an unregistered repository no project was renamed to keeps its name`, async () => {
  const fake = github({ [`acme/other#5`]: view() })
  fake.renames.set(`acme/tally`, `acme/abacus`)
  const result = await findGatePassed(ghCli(fake.exec), [`tally`])
  expect(result.found.map(({ pr, item }) => [pr, item])).toEqual([[`acme/other#5`, `acme/other#5`]])
})

Deno.test(`a lookup answering another registered repository moves none of its PRs`, async () => {
  const fake = github({ [PR]: view(), [`acme/other#2`]: view() })
  fake.renames.set(`acme/tally`, `acme/rostok`)
  const result = await findGatePassed(ghCli(fake.exec), [`rostok`, `tally`])
  expect(result.found.map(({ pr }) => pr)).toEqual([PR, `acme/other#2`])
  expect(lookups(fake)).toEqual([`repos/acme/tally`])
})

Deno.test(`only registered projects listed under no hit are looked up, once each`, async () => {
  const fake = renamed(undefined, { [PR]: view() })
  const result = await findGatePassed(ghCli(fake.exec), [`rostok`, `tally`])
  expect(result.found.map(({ pr }) => pr)).toEqual([`acme/tally#485`, PR])
  expect(lookups(fake)).toEqual([`repos/acme/tally`])
})

Deno.test(`two registered projects renamed to one repository: the one registered first names its PRs`, async () => {
  const cases = [
    { registered: [`tally`, `tally-next`], pr: `acme/tally#485` },
    { registered: [`tally-next`, `tally`], pr: `acme/tally-next#485` },
  ]
  for (const { registered, pr } of cases) {
    const fake = renamed()
    fake.renames.set(`acme/tally-next`, `acme/abacus`)
    const result = await findGatePassed(ghCli(fake.exec), registered)
    expect(result.found.map((found) => found.pr)).toEqual([pr])
  }
})

Deno.test(`a failed repository lookup is a line, and every PR is still found under its listed name`, async () => {
  const fake = renamed(undefined, { [PR]: view() })
  fake.failing.add(`acme/tally`)
  const result = await findGatePassed(ghCli(fake.exec), [`tally`])
  expect(result.open).toBeUndefined()
  expect(result.found.map(({ pr, item }) => [pr, item])).toEqual([
    [`acme/abacus#485`, `acme/abacus#481`],
    [PR, PR],
  ])
  expect(result.lines).toEqual([
    `gate-sweep could not look up acme/tally: gh api failed: HTTP 502: Bad Gateway`,
  ])
})

Deno.test(`after a failed lookup, a project registered later names no PR of the repository`, async () => {
  const fake = renamed(undefined, { [PR]: view() })
  fake.renames.set(`acme/tally-next`, `acme/abacus`)
  fake.failing.add(`acme/tally`)
  const result = await findGatePassed(ghCli(fake.exec), [`tally`, `tally-next`])
  expect(result.found.map(({ pr, item }) => [pr, item])).toEqual([
    [`acme/abacus#485`, `acme/abacus#481`],
    [PR, PR],
  ])
  expect(result.lines).toEqual([
    `gate-sweep could not look up acme/tally: gh api failed: HTTP 502: Bad Gateway`,
  ])
})

Deno.test(`a failed lookup of a later project keeps the name the first one claimed`, async () => {
  const fake = renamed(undefined, { [PR]: view() })
  fake.failing.add(`acme/tally-next`)
  const result = await findGatePassed(ghCli(fake.exec), [`tally`, `tally-next`])
  expect(result.found.map(({ pr }) => pr)).toEqual([`acme/tally#485`, PR])
  expect(result.lines).toEqual([
    `gate-sweep could not look up acme/tally-next: gh api failed: HTTP 502: Bad Gateway`,
  ])
})

Deno.test(`a batched gate rejects a bot sharing the owner's login and a partial field error`, async () => {
  const bot = { login: `acme`, __typename: `Bot` }
  const fake = github({
    [PR]: view({ author: bot }),
    [`acme/rostok#6`]: view({ comments: [{ ...passed(), author: bot }] }),
    [`acme/rostok#7`]: view(),
    [`acme/rostok#8`]: view(),
  })
  fake.failing.add(`graphql acme/rostok#7`)
  const ordinary = retired([], { headRefName: `fix/thing` })
  fake.mergeViews.set(`acme/rostok#7`, ordinary.mergeViews.get(COMBINED))
  const result = await find(fake)
  expect(result.found.map(({ pr }) => pr)).toEqual([`acme/rostok#8`])
  expect(result.lines).toHaveLength(1)
  expect(result.lines[0]).toContain(`acme/rostok#7`)
})

Deno.test(`a truncated gate batch reads the full thread before choosing a marker`, async () => {
  const more = Array.from({ length: 100 }, () => owner(`unrelated`))
  const fake = github({ [PR]: view({ comments: [passed(), ...more] }), [`acme/rostok#6`]: view() })
  expect((await find(fake)).found.map(({ pr }) => pr)).toEqual([PR, `acme/rostok#6`])
  expect(fake.calls.map((argv) => argv[2])).toEqual([`prs`, `graphql`, `view`])
})

Deno.test(`a gate-passed PR past the first 100 open PRs is found`, async () => {
  const others = Array.from({ length: 150 }, (_, i) => `acme/rostok#${1000 + i}`)
  const fake = github({ [PR]: view() }, [...others, PR])
  for (const ref of others) fake.gateViews.set(ref, view({ comments: [] }))
  expect((await find(fake)).found.map(({ pr }) => pr)).toEqual([PR])
  // #1566: the search and eight queries of at most 20 PRs, including the last 11.
  expect(fake.calls).toHaveLength(9)
  expect(fake.calls.slice(1).map((args) => args.join(` `).match(/pullRequest\(/g)?.length))
    .toEqual([20, 20, 20, 20, 20, 20, 20, 11])
})

Deno.test(`a search at GitHub's limit gives no open list for pruning`, async () => {
  const refs = Array.from({ length: 1000 }, (_, i) => `acme/rostok#${i + 1}`)
  const fake = github({}, refs)
  for (const ref of refs) fake.gateViews.set(ref, view({ comments: [] }))
  expect((await find(fake)).open).toBeUndefined()
})

Deno.test(`a failed search is a line and reads no PR`, async () => {
  const fake = github({ [PR]: view() })
  fake.search = null
  expect(await find(fake)).toEqual({
    failed: true,
    found: [],
    lines: [`gate-sweep could not list the open PRs: gh search prs failed: HTTP 502`],
  })
  expect(fake.calls.length).toBe(1)
})

Deno.test(`a sweep for one repository reads only its PRs and lists no open ones`, async () => {
  const other = `acme/seed#9`
  const fake = github({ [PR]: view(), [other]: view() })
  const result = await findGatePassed(ghCli(fake.exec), [`rostok`, `seed`], [`acme/rostok`])
  expect(result).toEqual({ found: [expect.objectContaining({ pr: PR })], lines: [] })
  expect(fake.calls.filter((argv) => argv.join(` `).includes(`seed`))).toEqual([])
})

Deno.test(`a sweep for a renamed repository takes the name the engine registers`, async () => {
  const fake = renamed()
  const result = await findGatePassed(ghCli(fake.exec), [`tally`], [`acme/tally`])
  expect(result.found.map(({ pr }) => pr)).toEqual([`acme/tally#485`])
})

Deno.test(`gatePassedAt gives when the gate first passed on the named head`, () => {
  const at = (head: string, createdAt: string) => ({ ...passed(head), createdAt })
  const comments = [at(OLD, `2026-12-01T01:00:00Z`), at(HEAD, `2026-12-01T02:00:00Z`)]
  expect(gatePassedAt([...comments, at(HEAD, `2026-12-01T03:00:00Z`)], HEAD))
    .toBe(`2026-12-01T02:00:00Z`)
  expect(gatePassedAt(comments, `c`.repeat(40))).toBeNull()
})

Deno.test(`itemOf resolves a closing issue under a renamed repository's current name`, () => {
  const canon = canonOf(new Map([[`acme/store`, `acme/shop`]]))
  expect(itemOf(`acme/shop#9`, { closingIssuesReferences: [closes(`acme`, `store`, 1)] }, canon))
    .toBe(`acme/shop#1`)
  expect(
    itemOf(`acme/store#9`, { closingIssuesReferences: [closes(`acme`, `store`, 1)] }, canon),
  ).toBe(`acme/shop#1`)
  // Duplicate under both old and new name collapses to one registered issue.
  expect(
    itemOf(`acme/shop#9`, {
      closingIssuesReferences: [closes(`acme`, `shop`, 1), closes(`acme`, `store`, 1)],
    }, canon),
  ).toBe(`acme/shop#1`)
})

Deno.test(`itemOf falls back to canonical PR for unrelated repo or multiple distinct issues`, () => {
  const canon = canonOf(new Map([[`acme/store`, `acme/shop`]]))
  expect(itemOf(`acme/store#9`, { closingIssuesReferences: [closes(`acme`, `other`, 1)] }, canon))
    .toBe(`acme/shop#9`)
  expect(
    itemOf(`acme/shop#9`, {
      closingIssuesReferences: [closes(`acme`, `store`, 1), closes(`acme`, `shop`, 2)],
    }, canon),
  ).toBe(`acme/shop#9`)
})
