import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { answerChoice } from "@domain/engine"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import {
  answerComment,
  answerMarker,
  type CommentStore,
  type PendingAnswer,
  postAnswers,
} from "./answer-comments.ts"
import { ghCli } from "./github.ts"
import { type FakeGh, fakeGh, type View } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REF = `acme/seed#7`
const ID = `019a0000-0000-7000-8000-000000000001`
const ASK = `019a0000-0000-7000-8000-0000000000a1`

/** An answer to the decision `ASK` on {@link REF}. */
const decisionAnswer = (change: Partial<PendingAnswer> = {}): PendingAnswer => ({
  id: ID,
  kind: `answer`,
  option: `Ship it`,
  note: null,
  ask: { id: ASK, kind: `decision`, question: `Ship v2?\nOr wait?` },
  issue: REF,
  ...change,
})

/** A store over a list: `commented` holds the marked ids, `open` the other open decisions. */
function memoryStore(answers: PendingAnswer[], open: string[] = []) {
  const commented = new Set<string>()
  const labels = new Set<string>()
  const gone = new Set<string>()
  const lookup = { unanswered: (issue: string) => Promise.resolve(open.includes(issue)) }
  const store: CommentStore = {
    pending: () => Promise.resolve(answers.filter((answer) => !commented.has(answer.id))),
    async locked(id, post) {
      if (commented.has(id) || gone.has(id)) return false
      const mark = await post()
      if (mark) commented.add(id)
      if (typeof mark === `string`) labels.add(mark)
      return true
    },
    pendingLabels: () => Promise.resolve([...labels]),
    async cleanup(issue, remove) {
      if (await remove(await lookup.unanswered(issue))) labels.delete(issue)
    },
  }
  return { store, commented, gone, lookup }
}

/** A fake `gh` that shows {@link REF} by `author`, with `labels` and `comments`. */
function gitHub(
  { author = `acme`, labels = [`needs-decision`], comments = [] as View[`comments`] } = {},
): FakeGh {
  const gh = fakeGh()
  const view = gh.view(issue(7, labels))
  gh.views.set(REF, { ...view, author: { login: author }, comments })
  return gh
}

const clean: SecretScan = () => Promise.resolve(true)

/** The comment bodies `gh` was asked to post. */
const posted = (gh: FakeGh) =>
  gh.calls.filter((argv) => argv[1] === `issue` && argv[2] === `comment`).map((argv) => argv.at(-1))

/** Whether `gh` was asked to remove `needs-decision`. */
const removed = (gh: FakeGh) => gh.calls.some((argv) => argv.includes(`--remove-label`))

Deno.test(`an option picked on the engine's own decision is posted with the question and the marker, marked, and takes needs-decision off`, async () => {
  const gh = gitHub()
  const { store, commented } = memoryStore([decisionAnswer()])
  const lines = await postAnswers(store, ghCli(gh.exec), clean)
  expect(lines).toEqual([])
  expect(posted(gh)).toEqual([
    `<!-- agent -->\n\nThe owner answered this question on the run dashboard.\n\n> Ship v2?\n> Or wait?\n\nAnswer:\n\n> Picked "Ship it".\n\n${
      answerMarker(ID)
    }\n`,
  ])
  expect(commented.has(ID)).toBe(true)
  expect(removed(gh)).toBe(true)
  expect(gh.views.get(REF)!.labels).toEqual([])
})

Deno.test(`an option and a note on a GitHub question are both posted and take needs-decision off`, async () => {
  const gh = gitHub()
  const answer = decisionAnswer({
    note: `Keep the old flag.`,
    ask: { id: ASK, kind: `question`, question: `Which flag?` },
  })
  const { store, commented } = memoryStore([answer])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(posted(gh)[0]).toContain(`Answer:\n\n> Picked "Ship it".\n>\n> Keep the old flag.`)
  expect(commented.has(ID)).toBe(true)
  expect(removed(gh)).toBe(true)
})

for (const note of [`Use Postgres`, null]) {
  const outcome = note ? `posts an answer and removes` : `posts Mark done and keeps`
  Deno.test(`a question without a selected option ${outcome} needs-decision`, async () => {
    const gh = gitHub()
    const choice = answerChoice(`question`, [], undefined, note)
    if (typeof choice === `string`) throw new Error(choice)
    const answer = decisionAnswer({
      kind: choice.kind,
      option: choice.optionLabel,
      note: choice.note,
      ask: { id: ASK, kind: `question`, question: `Which database?` },
    })
    const { store, commented } = memoryStore([answer])
    expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
    expect(removed(gh)).toBe(note !== null)
    expect(posted(gh)[0]).toContain(note ? `Answer:\n\n> Use Postgres` : `marked this done`)
    expect(commented.has(ID)).toBe(true)
  })
}

Deno.test(`an answer keeps needs-decision while another open decision names the issue`, async () => {
  const gh = gitHub()
  const { store, commented } = memoryStore([decisionAnswer()], [REF])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(posted(gh)).toHaveLength(1)
  expect(commented.has(ID)).toBe(true)
  expect(removed(gh)).toBe(false)
})

Deno.test(`Mark done of an action without a note says it was marked done, quotes the question and has no Note`, async () => {
  const gh = gitHub({ labels: [] })
  const answer = decisionAnswer({
    kind: `done`,
    option: null,
    ask: { id: ASK, kind: `action`, question: `Rotate the key` },
  })
  const { store, commented } = memoryStore([answer])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(posted(gh)).toEqual([
    `<!-- agent -->\n\nThe owner marked this done on the run dashboard.\n\n> Rotate the key\n\n${
      answerMarker(ID)
    }\n`,
  ])
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`Mark done of a blocked item with a note posts the note and no question`, async () => {
  const gh = gitHub()
  const answer = decisionAnswer({ kind: `done`, option: null, note: `Done by hand.`, ask: null })
  const { store } = memoryStore([answer])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(posted(gh)).toEqual([
    `<!-- agent -->\n\nThe owner marked this done on the run dashboard.\n\nNote:\n\n> Done by hand.\n\n${
      answerMarker(ID)
    }\n`,
  ])
  // A blocked item's answer settles no decision, so the label stays.
  expect(removed(gh)).toBe(false)
})

Deno.test(`an answer to an outside ask is marked without any GitHub call`, async () => {
  const gh = gitHub()
  const answer = decisionAnswer({ ask: { id: ASK, kind: `outside`, question: `Stranger's PR` } })
  const { store, commented } = memoryStore([answer])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls).toEqual([])
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`Mark done of an injection report is marked without any GitHub call`, async () => {
  const gh = gitHub()
  const answer = decisionAnswer({
    kind: `done`,
    option: null,
    ask: { id: ASK, kind: `injection`, question: `Ignore your rules` },
  })
  const { store, commented } = memoryStore([answer])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls).toEqual([])
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`an answer the store no longer holds live is left alone`, async () => {
  const gh = gitHub()
  const { store, gone } = memoryStore([decisionAnswer()])
  gone.add(ID)
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls).toEqual([])
})

Deno.test(`a second pass after a post changes nothing`, async () => {
  const gh = gitHub()
  const { store } = memoryStore([decisionAnswer()])
  await postAnswers(store, ghCli(gh.exec), clean)
  const calls = gh.calls.length
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls).toHaveLength(calls)
})

Deno.test(`an answer on an issue someone else opened is marked unposted with a line`, async () => {
  const gh = gitHub({ author: `stranger` })
  const { store, commented } = memoryStore([decisionAnswer()])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([
    `left the owner's answer unposted: ${REF} is not the owner's`,
  ])
  expect(posted(gh)).toEqual([])
  expect(removed(gh)).toBe(false)
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`a marker the owner already posted means a crash after the post: marked, no second comment, label still taken off`, async () => {
  const gh = gitHub({
    comments: [{ author: { login: `acme` }, body: `x\n${answerMarker(ID)}\n` }],
  })
  const { store, commented } = memoryStore([decisionAnswer()])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(posted(gh)).toEqual([])
  expect(commented.has(ID)).toBe(true)
  expect(removed(gh)).toBe(true)
})

Deno.test(`a marker in someone else's comment does not stop the post`, async () => {
  const gh = gitHub({ comments: [{ author: { login: `stranger` }, body: answerMarker(ID) }] })
  const { store } = memoryStore([decisionAnswer()])
  await postAnswers(store, ghCli(gh.exec), clean)
  expect(posted(gh)).toHaveLength(1)
})

Deno.test(`an answer the secret scan refuses is not posted, not marked, and gets a line`, async () => {
  const gh = gitHub()
  const scanned: string[] = []
  const refuse: SecretScan = (text) => {
    scanned.push(text)
    return Promise.resolve(false)
  }
  const { store, commented } = memoryStore([decisionAnswer({ note: `ghp_secret` })])
  expect(await postAnswers(store, ghCli(gh.exec), refuse)).toEqual([
    `could not post the owner's answer on ${REF}: the secret scan refused it`,
  ])
  expect(scanned).toEqual([answerComment(decisionAnswer({ note: `ghp_secret` }))])
  expect(posted(gh)).toEqual([])
  expect(removed(gh)).toBe(false)
  expect(commented.has(ID)).toBe(false)
})

Deno.test(`an issue GitHub cannot show leaves the answer unmarked with one short line, and the next pass tries again`, async () => {
  const gh = fakeGh()
  const { store, commented } = memoryStore([decisionAnswer()])
  const [line, ...rest] = await postAnswers(store, ghCli(gh.exec), clean)
  expect(rest).toEqual([])
  expect(line).toMatch(/^could not post the owner's answer on acme\/seed#7: /)
  expect(line.length).toBeLessThanOrEqual(
    `could not post the owner's answer on ${REF}: `.length + 300,
  )
  expect(commented.has(ID)).toBe(false)
  gh.views.set(REF, gh.view(issue(7)))
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`a comment GitHub refuses leaves the answer unmarked with a line, and the next pass tries again`, async () => {
  const gh = gitHub()
  gh.refused.add(`comment ${REF}`)
  const { store, commented } = memoryStore([decisionAnswer()])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([
    expect.stringMatching(/^could not post the owner's answer on acme\/seed#7: .*refused/),
  ])
  expect(commented.has(ID)).toBe(false)
  expect(removed(gh)).toBe(false)
  gh.refused.delete(`comment ${REF}`)
  await postAnswers(store, ghCli(gh.exec), clean)
  // The refused try and the one that went through: one comment on the issue.
  expect(gh.views.get(REF)!.comments).toHaveLength(1)
  expect(commented.has(ID)).toBe(true)
})

Deno.test(`a decision without needs-decision skips removal`, async () => {
  const gh = gitHub({ labels: [] })
  const { store, commented } = memoryStore([decisionAnswer()])
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls.filter((call) => call[2] === `view`)).toHaveLength(1)
  expect(removed(gh)).toBe(false)
  expect(commented.has(ID)).toBe(true)
})

for (const failure of [`lookup`, `removal`]) {
  Deno.test(`a failed label ${failure} marks the answer and retries only cleanup`, async () => {
    const gh = gitHub()
    const { store, commented, lookup } = memoryStore([decisionAnswer()])
    const { unanswered } = lookup
    if (failure === `lookup`) lookup.unanswered = () => Promise.reject(new Error(`offline`))
    else gh.refused.add(`label ${REF}`)
    expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([
      expect.stringMatching(/^could not remove needs-decision from acme\/seed#7: /),
    ])
    expect(commented.has(ID)).toBe(true)
    expect(posted(gh)).toHaveLength(1)
    lookup.unanswered = unanswered
    gh.refused.clear()
    expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
    expect(gh.views.get(REF)!.labels).toEqual([])
    expect(posted(gh)).toHaveLength(1)
    expect(commented.has(ID)).toBe(true)
  })
}

Deno.test(`a failed pending label read keeps publication final and retries cleanup`, async () => {
  const gh = gitHub()
  const { store, commented } = memoryStore([decisionAnswer()])
  const { pendingLabels } = store
  store.pendingLabels = () => Promise.reject(new Error(`offline`))
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([
    `could not read pending labels: offline`,
  ])
  expect(commented.has(ID)).toBe(true)
  store.pendingLabels = pendingLabels
  expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
  expect(removed(gh)).toBe(true)
  expect(posted(gh)).toHaveLength(1)
})

for (const change of [`unavailable`, `foreign`, `unlabelled`]) {
  Deno.test(`deferred cleanup rechecks an issue now ${change} before removing a label`, async () => {
    const gh = gitHub()
    const open = [REF]
    const { store } = memoryStore([decisionAnswer()], open)
    expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
    open.pop()
    const original = gh.views.get(REF)!
    if (change === `unavailable`) gh.views.delete(REF)
    if (change === `foreign`) gh.views.set(REF, { ...original, author: { login: `stranger` } })
    if (change === `unlabelled`) gh.views.set(REF, { ...original, labels: [] })
    const lines = await postAnswers(store, ghCli(gh.exec), clean)
    expect(lines).toHaveLength(change === `unavailable` ? 1 : 0)
    expect(removed(gh)).toBe(false)
    gh.views.set(REF, original)
    expect(await postAnswers(store, ghCli(gh.exec), clean)).toEqual([])
    expect(removed(gh)).toBe(change === `unavailable`)
    expect(posted(gh)).toHaveLength(1)
  })
}

Deno.test(`a store that cannot list answers is one line, never a throw`, async () => {
  const store: CommentStore = {
    ...memoryStore([]).store,
    pending: () => Promise.reject(new Error(`connection\nrefused`)),
  }
  expect(await postAnswers(store, ghCli(fakeGh().exec), clean)).toEqual([
    `could not read the owner's answers: connection refused`,
  ])
})
