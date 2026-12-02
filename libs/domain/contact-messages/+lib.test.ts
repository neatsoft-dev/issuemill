import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import { contactMessageSchema, isContactService } from "./+lib.ts"

const VALID = {
  id: `0193a5e0-0000-7000-8000-000000000001`,
  name: ` Ann Lee `,
  email: ` ann@example.com `,
  service: `setup`,
  message: `  We want our reports automated.  `,
  language: `de`,
}

/** The fields `input` is refused on, with arktype's code, or `null` when it is accepted. */
function refused(input: Record<string, unknown>): Record<string, string> | null {
  const out = contactMessageSchema(input)
  if (!(out instanceof type.errors)) return null
  return Object.fromEntries(out.map((error) => [error.propString, error.code]))
}

describe(`contactMessageSchema`, () => {
  it(`accepts a full message and trims what the visitor typed`, () => {
    expect(contactMessageSchema(VALID)).toEqual({
      ...VALID,
      name: `Ann Lee`,
      email: `ann@example.com`,
      message: `We want our reports automated.`,
    })
  })

  it(`refuses a blank name, a bad address, an unknown service and a too short message`, () => {
    expect(refused({ ...VALID, name: `   `, email: `ann`, service: `gold`, message: `hi` }))
      .toEqual({ name: `minLength`, email: `pattern`, service: `predicate`, message: `minLength` })
  })

  it(`refuses a name over 100 characters and a message over 5000`, () => {
    expect(refused({ ...VALID, name: `a`.repeat(101), message: `a`.repeat(5001) }))
      .toEqual({ name: `maxLength`, message: `maxLength` })
    expect(refused({ ...VALID, name: `a`.repeat(100), message: `a`.repeat(5000) })).toBeNull()
  })

  it(`refuses text Postgres cannot store`, () => {
    expect(refused({ ...VALID, message: `ten chars\u0000 and more` })).toEqual({
      message: `predicate`,
    })
  })

  it(`refuses an id that is not a UUID and an unknown language`, () => {
    expect(refused({ ...VALID, id: `1`, language: `xx` })).toEqual({
      id: `pattern`,
      language: `predicate`,
    })
  })
})

describe(`isContactService`, () => {
  it(`knows the four services the service pages link with, and nothing else`, () => {
    expect([`question`, `setup`, `managed`, `team-workflow`].every(isContactService)).toBe(true)
    expect(isContactService(`team`)).toBe(false)
    expect(isContactService(undefined)).toBe(false)
  })
})
