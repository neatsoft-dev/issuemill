import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EnvReader } from "@spy4x/platform/server/process"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { formatWeeklyPush, weeklyLink } from "./push.ts"

function fakeEnv(values: Record<string, string>): EnvReader {
  return { get: (name) => values[name] }
}

describe(`weeklyLink`, () => {
  it(`uses https in production`, () => {
    expect(weeklyLink(fakeEnv({ DOMAIN: `app.example.com`, ENV: `prod` }), `id-1`)).toBe(
      `https://app.example.com/weekly/id-1`,
    )
  })

  it(`uses http in dev`, () => {
    expect(weeklyLink(fakeEnv({ DOMAIN: `localhost:8080`, ENV: `dev` }), `id-2`)).toBe(
      `http://localhost:8080/weekly/id-2`,
    )
  })

  it(`falls back when DOMAIN is missing or malformed`, () => {
    expect(weeklyLink(fakeEnv({}), `id-3`)).toBe(`the panel's Weekly page`)
    expect(weeklyLink(fakeEnv({ DOMAIN: `bad domain/path` }), `id-3`)).toBe(
      `the panel's Weekly page`,
    )
  })
})

describe(`formatWeeklyPush`, () => {
  const shipped = [
    {
      project: `alpha`,
      features: [{
        issue: `acme/alpha#1`,
        title: `One`,
        url: `https://github.com/acme/alpha/issues/1`,
      }],
      otherCount: 2,
    },
  ]

  it(`pluralizes zero, one, and multiple ideas`, () => {
    const zero = formatWeeklyPush(shipped, 0, `https://app.example.com/weekly/1`)
    expect(zero.kind).toBe(PushKind.Notice)
    expect(zero.title).toBe(`This week: 3 shipped, no ideas to approve`)
    expect(zero.body).toContain(`https://app.example.com/weekly/1`)

    const one = formatWeeklyPush(shipped, 1, `https://app.example.com/weekly/1`)
    expect(one.title).toBe(`This week: 3 shipped, 1 idea to approve`)

    const many = formatWeeklyPush(shipped, 5, `https://app.example.com/weekly/1`)
    expect(many.title).toBe(`This week: 3 shipped, 5 ideas to approve`)
  })
})
