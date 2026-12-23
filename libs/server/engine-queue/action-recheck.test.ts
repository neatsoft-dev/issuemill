import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { WaitingRow } from "@domain/engine"
import {
  forwardedPr,
  outsideHandoff,
  pointedIssue,
  type RecheckContext,
  recheckRow,
} from "./action-recheck.ts"
import type { PrState } from "./github.ts"

const REPO = `acme/shop`
const SHA = `b7c3${`e5`.repeat(18)}`

const A = `Send PR #44 to Sam in chat for him to merge.`
const B = `Send PR #46 to Sam in #releases (Slack).`
const C = `PR #47 is ready for Sam to merge. Send him the link in chat: ` +
  `https://github.com/acme/shop/pull/47`
const D = `#606 cannot move until acme/pay#267 is done, and that needs the owner's live Stripe ` +
  `secret key.`
const E = `To collect VAT for real, the seller must register for the EU OSS scheme and UK VAT, ` +
  `add those registrations in Stripe Tax, and set BILLING_TAX=true. This is already tracked in ` +
  `acme/oldname#116.`
const F = `Post a short summary in chat for an Acme maintainer (Sam) to ` +
  `approve and merge https://github.com/o/r/pull/31 (head ${SHA}). Suggested message: ` +
  `"Fixed two broken links in the guide: https://github.com/o/r/pull/31." After it merges, ` +
  `remove the \`manual\` label from https://github.com/o/r/issues/30 so the next step can start.`
const G = `Ask an Acme maintainer in chat to apply the small \`docs/guide.md\` diff posted on ` +
  `o/r#32 (or let an agent push edits to \`docs/guide.md\`). The page title must stay unchanged ` +
  `because other pages link to it.`
const H = `Post a short summary with https://github.com/o/r/pull/33 in chat to request ` +
  `workflow-owner approval for commit ${SHA}, which adds a spelling check for the docs.`
const I = `Ask an Acme maintainer in chat to approve o/r#34 at head ${SHA}. Suggested text: ` +
  `"A new link check runs on each PR: https://github.com/o/r/pull/34". #33 (a version bump) ` +
  `needs the same. Once they approve, the next run merges #34 when its CI is green. ` +
  `If #33 lands first, the next run merges origin/main into #34 first.`
const OWNER_WORK = [
  `Install the debug APK from PR o/r#1162 on an Android phone. Check that sign-in works.`,
  `After #2054 merges, upload docs/screenshots/social-preview.png in the GitHub repository ` +
  `settings.`,
  `Dictation answers 503 "not set up" until a Groq API key is put in the server env as ` +
  `DICTATION_API_KEY.`,
  `Russian check for o/r#1625: read the new strings.`,
]

Deno.test(`a request that only forwards one PR names it`, () => {
  expect(forwardedPr(A, REPO)).toBe(`acme/shop#44`)
  expect(forwardedPr(B, REPO)).toBe(`acme/shop#46`)
  expect(forwardedPr(C, REPO)).toBe(`acme/shop#47`)
  expect(forwardedPr(`Forward acme/shop#5 to Sam Lee via Slack.`, REPO)).toBe(`acme/shop#5`)
})

Deno.test(`a forwarding request with anything more stays`, () => {
  const texts = [
    ...[A, B, C].map((text) => `${text.replace(/\.$/, ``)} and deploy it.`),
    ...[A, B, C].map((text) => `${text.replace(/\.$/, ``)}. Then rotate the key.`),
    `${A}\nDeploy it`,
    `Send PR #44 to Sam, then deploy.`,
    `Send PR #44 to Sam; deploy.`,
    `Send PR #44 to Sam. PR #45 is ready for Sam to merge.`,
    `Send PR #44 and PR #45 to Sam.`,
    `Send PR other/repo#44 to Sam.`,
    `Send PR https://github.com/other/repo/pull/44 to Sam.`,
    `Send PR #44 to Sam. Send him the link: https://github.com/other/repo/pull/44`,
    `Send PR § to Sam. PR #44 is ready for Sam to merge.`,
    `Review PR #44.`,
    `Share PR #44 to LinkedIn.`,
    D,
    E,
    F,
    ...OWNER_WORK,
  ]
  for (const text of texts) expect([text, forwardedPr(text, REPO)]).toEqual([text, null])
})

Deno.test(`over-long text is not read, and no rule matches repeated hostile text`, () => {
  const long = `${A} `.repeat(50)
  expect(long.length).toBeGreaterThan(2_000)
  expect(forwardedPr(long, REPO)).toBe(null)
  expect(pointedIssue(`${`x `.repeat(1_000)}This is tracked in #5.`, REPO)).toBe(null)
  expect(outsideHandoff(`Ask the customer in chat to approve. ${`The end. `.repeat(250)}`)).toBe(
    false,
  )
  // Catastrophic backtracking would stall this loop past the runner's deadline.
  for (const unit of [`a`, `a/`, `a.`, `#1`, `§`, `"`, `Send `, `. `, `-`]) {
    const text = unit.repeat(2_000).slice(0, 2_000)
    expect([forwardedPr(text, REPO), pointedIssue(text, REPO), outsideHandoff(text)])
      .toEqual([null, null, false])
  }
})

Deno.test(`a pointer names the issue it waits on`, () => {
  expect(pointedIssue(D, REPO)).toBe(`acme/pay#267`)
  expect(pointedIssue(E, REPO)).toBe(`acme/oldname#116`)
  expect(pointedIssue(`#6 cannot move until #7 is done.`, REPO)).toBe(`acme/shop#7`)
  expect(pointedIssue(`Tracked in #7.`, REPO)).toBe(`acme/shop#7`)
})

Deno.test(`a pointer with a step of its own stays`, () => {
  const texts = [
    `${D} Buy the domain.`,
    `${E} Email the accountant.`,
    `${E.replace(`To collect`, `Separately, to collect`)}`,
    `Also rotate it. This is tracked in #5.`,
    `#6 cannot move until #7 is done, and that needs a key and then a deploy.`,
    `#6 cannot move until #7 is done, so deploy by hand.`,
    `The bug is tracked in #5.`,
    ...OWNER_WORK,
  ]
  for (const text of texts) expect([text, pointedIssue(text, REPO)]).toEqual([text, null])
})

Deno.test(`a handoff to a customer is recognised`, () => {
  for (const text of [F, G, H, I]) expect([text, outsideHandoff(text)]).toEqual([text, true])
})

Deno.test(`a request for the owner's own approval is no outside handoff`, () => {
  const texts = [
    `Ask the owner to approve the customer release.`,
    `Ask the customer release owner to approve it.`,
    `Request owner approval for the API customer upgrade in #12.`,
    `Request your approval to merge the customer PR #12.`,
    `Send the customer build to TestFlight and approve the release.`,
    `Post the customer changelog and merge PR #12.`,
    `Post a summary in chat for the customer and approve the release.`,
    `Ask the customer in chat to approve it. The owner must approve the DNS change.`,
    `Ask the customer in chat to approve it. The release needs owner approval.`,
    `Ask the customer in chat to approve access and send you the Stripe key.`,
  ]
  for (const text of texts) expect([text, outsideHandoff(text)]).toEqual([text, false])
})

Deno.test(`a handoff with the owner's own work stays`, () => {
  const texts = [
    `${G} Rotate the deploy token.`,
    `${G} The owner's password is needed.`,
    `Ask the customer in chat to approve it with your API_KEY.`,
    `Ask the customer in chat to approve it. Deploy it afterwards.`,
    `Ask the customer in chat to approve it. Suggested message: "Done." Deploy it.`,
    `Ask the customer in chat to approve it; buy a domain.`,
    `Ask the customer in chat to approve it\nDeploy it`,
    `Ask the customer in chat to approve it. Suggested message: "unclosed`,
    `Ask Sam to approve it.`,
    `Ask the customer in chat about it.`,
    `Deploy, then ask the customer in chat to approve it.`,
    ...OWNER_WORK,
  ]
  for (const text of texts) expect([text, outsideHandoff(text)]).toEqual([text, false])
})

Deno.test(`the widest wording each rule accepts`, () => {
  // Any capitalised word passes for a name: the PR is merged, so sending it on is moot.
  expect(forwardedPr(`Send PR #44 to Production.`, REPO)).toBe(`acme/shop#44`)
  // A step joined to the first sentence, or one after "After", is deferred until the resume.
  expect(outsideHandoff(`Ask the customer in chat to approve it and deploy by hand.`)).toBe(true)
  expect(outsideHandoff(`Ask the customer in chat to approve it. After that, deploy.`)).toBe(true)
  // A step before "Tracked in" is hidden while that manual row is listed.
  expect(pointedIssue(`Buy the domain. Tracked in #7.`, REPO)).toBe(`acme/shop#7`)
})

const row = (over: Partial<WaitingRow>): WaitingRow => ({
  project: `shop`,
  kind: `action`,
  title: A,
  url: null,
  issue: `acme/shop#1`,
  runId: `run-1`,
  reason: ``,
  options: [],
  context: ``,
  since: `2026-01-01T00:00:00.000Z`,
  ask: true,
  pushedAt: null,
  askId: `ask-1`,
  answer: null,
  ...over,
})

const manual = (issue: string, project = `pay`): WaitingRow =>
  row({
    project,
    kind: `manual`,
    title: `Register`,
    issue,
    url: `https://github.com/${issue.replace(`#`, `/issues/`)}`,
  })

const context = (over: Partial<RecheckContext> = {}): RecheckContext => ({
  repoOf: (project) => `acme/${project}`,
  stopped: new Set(),
  blockedRuns: new Set(),
  manual: [],
  states: new Map(),
  ...over,
})

const state = (value: PrState | Error) => new Map([[`acme/shop#44`, value]])

Deno.test(`only a merged PR completes a forwarding request`, () => {
  expect(recheckRow(row({}), context({ states: state(`merged`) }))).toEqual({
    disposition: `completed`,
    reason: `acme/shop#44 merged`,
    whileStopped: false,
    prerequisite: null,
  })
  for (const value of [`open`, `closed`, new Error(`no`)] as const) {
    expect(recheckRow(row({}), context({ states: state(value) }))).toBe(null)
  }
  expect(recheckRow(row({}), context())).toBe(null)
})

Deno.test(`a merged PR leaves other kinds, answered rows and fuller requests alone`, () => {
  const merged = context({ states: state(`merged`) })
  const kinds = [
    `decision`,
    `question`,
    `manual`,
    `outside`,
    `injection`,
    `gate-failed`,
    `no-green-check`,
  ]
  for (const kind of kinds) {
    expect(recheckRow(row({ kind: kind as WaitingRow[`kind`] }), merged)).toBe(null)
  }
  expect(recheckRow(row({ kind: `blocked`, title: `T`, reason: A }), merged)).toBe(null)
  expect(recheckRow(row({ context: `Then deploy` }), merged)).toBe(null)
  expect(recheckRow(row({ reason: `Then deploy` }), merged)).toBe(null)
  const answer = { id: `a`, kind: `done` as const, option: null, note: null, at: `` }
  expect(recheckRow(row({ answer }), merged)).toBe(null)
  expect(recheckRow(row({}), { ...merged, blockedRuns: new Set([`run-1`]) })).toBe(null)
})

Deno.test(`a handoff is deferred only while its project is stopped`, () => {
  const stopped = context({ stopped: new Set([`shop`]) })
  expect(recheckRow(row({ title: H }), stopped)).toMatchObject({
    disposition: `deferred`,
    whileStopped: true,
  })
  expect(recheckRow(row({ kind: `blocked`, title: `T`, reason: F }), stopped)?.disposition)
    .toBe(`deferred`)
  expect(recheckRow(row({ title: H }), context())).toBe(null)
})

Deno.test(`a pointer is repeated only while its manual row is listed`, () => {
  const pointer = row({ title: D })
  const listed = context({ manual: [manual(`acme/pay#267`)] })
  expect(recheckRow(pointer, listed)).toEqual({
    disposition: `repeated`,
    reason: `covered by the manual issue acme/pay#267`,
    whileStopped: false,
    prerequisite: `https://github.com/acme/pay/issues/267`,
  })
  expect(recheckRow(pointer, context())).toBe(null)
  const noUrl = { ...manual(`acme/pay#267`), url: null }
  expect(recheckRow(pointer, context({ manual: [noUrl] }))).toBe(null)
  expect(recheckRow(pointer, context({ manual: [manual(`acme/pay#268`)] }))).toBe(null)
  // The text names the project's registered repository, the manual row GitHub's new name.
  const renamed = context({ manual: [manual(`acme/newname#116`, `oldname`)] })
  expect(recheckRow(row({ title: E }), renamed)?.prerequisite).toContain(`acme/newname/issues/116`)
  expect(recheckRow(row({ title: E }), context({ manual: [manual(`acme/newname#116`)] })))
    .toBe(null)
})
