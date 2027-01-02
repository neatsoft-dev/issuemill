import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { AGENT_REMOVED, AGENT_WINDOW_MS, openAsk, ownerHold } from "./owner-held.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const ISSUE = `acme/ledger#410`
const REMOVED_AT = `2026-12-01T10:00:00Z`

/** The time `minutes` after the label's removal, as GitHub writes it. */
const after = (minutes: number) => new Date(Date.parse(REMOVED_AT) + minutes * 60_000).toISOString()

/** A label-removal node, as the label history query answers it. */
const unlabeled = (label: string, at = REMOVED_AT) => ({
  __typename: `UnlabeledEvent`,
  createdAt: at,
  label: { name: label },
})

/** A comment node by `login`, as the label history query answers it. */
const comment = (at: string, body: string, login: string | null = `acme`) => ({
  __typename: `IssueComment`,
  createdAt: at,
  body,
  author: login === null ? null : { login },
})

const agentNote = `<!-- agent -->\nRelabelled to p4-low: waits on the owner.`

function setup(nodes: unknown[]) {
  const fake = fakeGh()
  fake.history.set(ISSUE, nodes)
  return { fake, github: ghCli(fake.exec) }
}

Deno.test(`an agent's removal of manual holds the issue`, async () => {
  const { fake, github } = setup([
    comment(after(-60), `Waits on my call.`),
    unlabeled(`manual`),
    comment(after(1), agentNote),
  ])
  const { reason, line } = await ownerHold(github, ISSUE)
  expect(reason).toBe(
    `${AGENT_REMOVED} \`manual\` on ${REMOVED_AT}; held until the owner comments`,
  )
  expect(line).toBeNull()
  const query = fake.calls[0].find((arg) => arg.startsWith(`query=`))
  expect(query).toContain(`UNLABELED_EVENT`)
  expect(fake.calls[0]).toContain(`number=410`)
})

Deno.test(`an agent's removal of needs-decision holds the issue too`, async () => {
  const { github } = setup([comment(after(-2), agentNote), unlabeled(`needs-decision`)])
  expect((await ownerHold(github, ISSUE)).reason).toContain(`\`needs-decision\``)
})

Deno.test(`an owner comment after an agent's removal frees the issue`, async () => {
  const { github } = setup([
    unlabeled(`manual`),
    comment(after(1), agentNote),
    comment(after(600), `Go ahead with option A.`),
  ])
  expect(await ownerHold(github, ISSUE)).toEqual({ reason: null, line: null })
})

Deno.test(`the owner's removal with no agent comment near it frees the issue at once`, async () => {
  const { github } = setup([
    comment(after(-AGENT_WINDOW_MS / 60_000 - 1), agentNote),
    unlabeled(`manual`),
    comment(after(AGENT_WINDOW_MS / 60_000 + 1), agentNote),
  ])
  expect(await ownerHold(github, ISSUE)).toEqual({ reason: null, line: null })
})

Deno.test(`a marked comment by another account does not count as an agent's`, async () => {
  const { github } = setup([unlabeled(`manual`), comment(after(1), agentNote, `stranger`)])
  expect((await ownerHold(github, ISSUE)).reason).toBeNull()
})

Deno.test(`a removal of another label holds nothing`, async () => {
  const { github } = setup([unlabeled(`p2-high`), comment(after(1), agentNote)])
  expect((await ownerHold(github, ISSUE)).reason).toBeNull()
})

Deno.test(`a failed read fails open and logs a line`, async () => {
  const { fake, github } = setup([])
  fake.failing.add(ISSUE)
  expect(await ownerHold(github, ISSUE)).toEqual({
    reason: null,
    line: `label history of ${ISSUE} not read: gh api graphql failed: HTTP 502`,
  })
})

Deno.test(`an answer of another shape fails open too`, async () => {
  const { github } = setup([{ __typename: `UnlabeledEvent`, label: `manual` }])
  const found = await ownerHold(github, ISSUE)
  expect(found.reason).toBeNull()
  expect(found.line).toContain(`unexpected shape`)
})

Deno.test(`an answer the owner gave on the panel frees the issue its removal follows`, async () => {
  const { github } = setup([
    comment(after(-0.05), `<!-- agent -->\n> Which one?\n\nThe first.\n\n<!-- owner-answer 1 -->`),
    unlabeled(`needs-decision`),
  ])
  expect((await ownerHold(github, ISSUE)).reason).toBe(null)
})

Deno.test(`the newest removal decides, so an owner's later removal frees the issue`, async () => {
  const { github } = setup([
    unlabeled(`manual`, after(-60)),
    comment(after(-59), agentNote),
    unlabeled(`manual`),
  ])
  expect((await ownerHold(github, ISSUE)).reason).toBe(null)
})

Deno.test(`the owner's panel answer frees the issue next to an agent's question`, async () => {
  const { github } = setup([
    comment(after(-2), agentNote),
    comment(after(-0.05), `<!-- agent -->\nThe first.\n\n<!-- owner-answer 2 -->`),
    unlabeled(`needs-decision`),
  ])
  expect((await ownerHold(github, ISSUE)).reason).toBe(null)
})

Deno.test(`openAsk returns null without querying when refs is empty`, async () => {
  let queried = false
  const sql = (() => {
    queried = true
    throw new Error(`unexpected query`)
  }) as never
  expect(await openAsk(sql, [])).toBeNull()
  expect(queried).toBe(false)
})
