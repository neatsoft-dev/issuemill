import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { asIs } from "./aliases.ts"
import { ghCli } from "./github.ts"
import { MANUAL_CHILDREN, manualChildren, manualWake, taskListRefs } from "./manual-children.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REPO = `acme/shop`
const UMBRELLA = `${REPO}#1`

/** A sub-issue of the umbrella as GitHub's REST API lists it. */
const sub = (n: number, state: string, labels: string[] = []) => ({
  number: n,
  state,
  repository_url: `https://api.github.com/repos/${REPO}`,
  labels: labels.map((name) => ({ name })),
})

/** A fake `gh` whose umbrella has `body`, with the issues `n` open or closed and labelled. */
function setup(body = ``) {
  const fake = fakeGh()
  fake.views.set(UMBRELLA, { ...fake.view(issue(1), REPO), body })
  const child = (n: number, labels: string[], state = `OPEN`) =>
    fake.views.set(`${REPO}#${n}`, { ...fake.view(issue(n, labels), REPO), state })
  return { fake, github: ghCli(fake.exec), child }
}

const graphqlCalls = (calls: string[][]) => calls.filter((call) => call.includes(`graphql`))

Deno.test(`an umbrella with no children at all is not held and asks no states`, async () => {
  const { fake, github } = setup(`Plain text, no task list.`)
  expect(await manualChildren(github, UMBRELLA, `Plain text, no task list.`, asIs)).toBe(null)
  expect(graphqlCalls(fake.calls)).toEqual([])
})

Deno.test(`an umbrella whose children are all closed is not held`, async () => {
  const body = `- [x] #60 Home`
  const { fake, github, child } = setup(body)
  fake.subIssues.set(UMBRELLA, [sub(61, `closed`, [`manual`])])
  child(60, [`manual`], `CLOSED`)
  expect(await manualChildren(github, UMBRELLA, body, asIs)).toBe(null)
})

Deno.test(`an umbrella whose two open children are both manual waits on both`, async () => {
  const body = `- [ ] #60 Home (screen demo)`
  const { fake, github, child } = setup(body)
  fake.subIssues.set(UMBRELLA, [sub(61, `open`, [`manual`])])
  child(60, [`manual`])
  expect(await manualChildren(github, UMBRELLA, body, asIs)).toEqual({
    reason: `${MANUAL_CHILDREN}${REPO}#60, ${REPO}#61`,
    waitsOn: [`${REPO}#60`, `${REPO}#61`],
  })
})

Deno.test(`an umbrella with an open child without manual is not held`, async () => {
  const body = `- [ ] #60 Home\n* [ ] #62 Away`
  const { github, child } = setup(body)
  child(60, [`manual`])
  child(62, [`p1-critical`])
  expect(await manualChildren(github, UMBRELLA, body, asIs)).toBe(null)
})

Deno.test(`a closed child without manual does not keep an open manual one from holding`, async () => {
  const { fake, github } = setup()
  fake.subIssues.set(UMBRELLA, [sub(61, `open`, [`manual`]), sub(62, `closed`)])
  expect(await manualChildren(github, UMBRELLA, ``, asIs)).toEqual({
    reason: `${MANUAL_CHILDREN}${REPO}#61`,
    waitsOn: [`${REPO}#61`],
  })
})

Deno.test(`a failed sub-issue read leaves the umbrella free to start`, async () => {
  const { fake, github } = setup()
  fake.failing.add(UMBRELLA)
  expect(await manualChildren(github, UMBRELLA, ``, asIs)).toBe(null)
})

Deno.test(`a failed read of the task list's states leaves the umbrella free to start`, async () => {
  const body = `- [ ] #60 Home`
  const { fake, github, child } = setup(body)
  child(60, [`manual`])
  fake.failing.add(`${REPO}#60`)
  expect(await manualChildren(github, UMBRELLA, body, asIs)).toBe(null)
})

Deno.test(`a failed parent read leaves the umbrella free to start`, async () => {
  const body = `- [ ] #60 Home`
  const { fake, github, child } = setup(body)
  child(60, [`manual`])
  // Only the parent read fails: the sub-issues and the task list's states still answer.
  fake.raw.set(`api repos/${REPO}/issues/1/parent`, `oops`)
  expect(await manualChildren(github, UMBRELLA, body, asIs)).toBe(null)
})

Deno.test(`a task list ref that is also a sub-issue is not asked again`, async () => {
  const body = `- [ ] #61 Home`
  const { fake, github, child } = setup(body)
  fake.subIssues.set(UMBRELLA, [sub(61, `open`, [`manual`])])
  child(61, [`manual`])
  expect((await manualChildren(github, UMBRELLA, body, asIs))?.waitsOn).toEqual([`${REPO}#61`])
  expect(graphqlCalls(fake.calls)).toEqual([])
})

Deno.test(`the item itself and its parent are no children`, async () => {
  const body = `- [ ] #1 Self\n- [ ] #50 Epic\n- [ ] #60 Home`
  const { fake, github, child } = setup(body)
  fake.parents.set(UMBRELLA, sub(50, `open`))
  child(50, [`epic`])
  child(60, [`manual`])
  expect((await manualChildren(github, UMBRELLA, body, asIs))?.waitsOn).toEqual([`${REPO}#60`])
})

Deno.test(`only a task list line that starts with a ref names a child`, () => {
  const body = [
    `- [ ] #60 Home (screen demo)`,
    `* [x] acme/seed#7 Library`,
    `  - [ ] #61 Nested`,
    `- [ ] The demo works, as #70 asked`,
    `- #71 not a task`,
    "```",
    `- [ ] #72 in code`,
    "```",
  ].join(`\n`)
  expect(taskListRefs(body, UMBRELLA)).toEqual([`${REPO}#60`, `acme/seed#7`, `${REPO}#61`])
})

/** This tick's state of a child. */
const state = (open: boolean, labels?: string[]) => ({ open, title: `t`, labels })

Deno.test(`a held umbrella wakes once a child is closed`, async () => {
  const states = new Map([[`acme/shop#60`, state(false, [`manual`])]])
  expect(await manualWake(states)([`acme/shop#60`])).toBe(`acme/shop#60 is closed`)
})

Deno.test(`a held umbrella wakes once a child lost manual`, async () => {
  const states = new Map([
    [`acme/shop#60`, state(true, [`manual`])],
    [`acme/shop#61`, state(true, [])],
  ])
  expect(await manualWake(states)([`acme/shop#60`, `acme/shop#61`])).toBe(
    `acme/shop#61 is no longer manual`,
  )
})

Deno.test(`a held umbrella stays while its children are open and manual or unread`, async () => {
  const states = new Map([[`acme/shop#60`, state(true, [`manual`])]])
  expect(await manualWake(states)([`acme/shop#60`, `acme/shop#61`])).toBe(null)
  expect(await manualWake(null)([`acme/shop#60`])).toBe(null)
})
