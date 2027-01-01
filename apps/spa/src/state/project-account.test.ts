/** A project's account on its page, against fake API answers. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { ProjectAccountChange } from "@domain/engine"
import { createProjectAccount, type ProjectAccountDependencies } from "./project-account.ts"

type Put = { value: string; expected: string }

const SERVER_FAILED = `The server couldn't save this change. Try again in a minute.`

/** A fake API that keeps every call and answers each from `answer`, and records what was applied. */
function fake(answer: (put: Put) => Promise<ProjectAccountChange>) {
  const puts: Put[] = []
  const applied: string[] = []
  const dependencies: ProjectAccountDependencies = {
    setAccount: (_project, body) => {
      puts.push(body)
      return answer(body)
    },
    setGroup: () => Promise.reject(new Error(`not called here`)),
    applied: (_project, account) => applied.push(account),
  }
  return { puts, applied, account: createProjectAccount(`shop`, dependencies, `failed`) }
}

const landed = (put: Put): ProjectAccountChange => ({
  name: `shop`,
  account: put.value,
  previous: put.expected,
})

describe(`The project's account`, () => {
  it(`saves a pick with the account it replaces and reports what landed`, async () => {
    const { puts, applied, account } = fake((put) => Promise.resolve(landed(put)))
    const outcome = await account.set(`neatsoft`, `personal`)
    expect(puts).toEqual([{ value: `neatsoft`, expected: `personal` }])
    expect(applied).toEqual([`neatsoft`])
    expect(outcome).toEqual({ from: `personal`, to: `neatsoft`, already: false })
    expect(account.value.value).toBeNull()
  })

  it(`sends nothing for the account it has`, async () => {
    const { puts, account } = fake((put) => Promise.resolve(landed(put)))
    expect(await account.set(`personal`, `personal`)).toBeNull()
    expect(puts).toEqual([])
  })

  it(`refuses a second pick while the first is saved`, async () => {
    let answer!: (change: ProjectAccountChange) => void
    const { puts, account } = fake(() => new Promise((done) => (answer = done)))
    const first = account.set(`neatsoft`, `personal`)
    expect(account.value.value).toBe(`neatsoft`)
    expect(await account.set(`client`, `personal`)).toBeNull()
    answer(landed({ value: `neatsoft`, expected: `personal` }))
    await first
    expect(puts).toEqual([{ value: `neatsoft`, expected: `personal` }])
  })

  it(`says it was set elsewhere already when the API changed nothing`, async () => {
    const { account } = fake(() =>
      Promise.resolve({ name: `shop`, account: `neatsoft`, previous: `neatsoft` })
    )
    expect(await account.set(`neatsoft`, `personal`)).toEqual({
      from: `personal`,
      to: `neatsoft`,
      already: true,
    })
  })

  it(`shows the account now and the API's words on a conflict`, async () => {
    const words =
      `The account changed since you opened this page. It's now client. Nothing was saved.`
    const { applied, account } = fake(() =>
      Promise.reject(
        new RealtimeRequestError(`conflict`, words, { current: `client` }, {
          reason: `ACCOUNT_CHANGED`,
        }),
      )
    )
    expect(await account.set(`neatsoft`, `personal`)).toBeNull()
    expect(applied).toEqual([`client`])
    expect(account.message.value).toBe(words)
    expect(account.value.value).toBeNull()
  })

  it(`falls back to its own words when the request never answered`, async () => {
    const { applied, account } = fake(() => Promise.reject(new Error(`network`)))
    expect(await account.set(`neatsoft`, `personal`)).toBeNull()
    expect(applied).toEqual([])
    expect(account.message.value).toBe(`failed`)
  })

  it(`words a server fault on a pick as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const { account } = fake(() =>
        Promise.reject(new RealtimeRequestError(code, `internal error`))
      )
      expect(await account.set(`neatsoft`, `personal`)).toBeNull()
      expect(account.message.value).toBe(SERVER_FAILED)
    }
  })

  it(`words a server fault on joining a group as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const account = createProjectAccount(`shop`, {
        setAccount: () => Promise.reject(new Error(`not called here`)),
        setGroup: () => Promise.reject(new RealtimeRequestError(code, `internal error`)),
        applied: () => {},
      }, `failed`)
      expect(await account.assign(`01a1cc62-8ac8-75b4-ba95-0229c4530fa1`, `work`)).toBeNull()
      expect(account.message.value).toBe(SERVER_FAILED)
    }
  })

  it(`reports nothing once the page closed`, async () => {
    let answer!: (change: ProjectAccountChange) => void
    const { account } = fake(() => new Promise((done) => (answer = done)))
    const saving = account.set(`neatsoft`, `personal`)
    account.dispose()
    answer(landed({ value: `neatsoft`, expected: `personal` }))
    expect(await saving).toBeNull()
  })
})
