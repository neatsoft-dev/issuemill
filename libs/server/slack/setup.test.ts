import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createEnvReader } from "@spy4x/server/config"
import { readSlackSetup, SLACK_SCOPES, slackOffNote } from "./setup.ts"

const KEY = `ab`.repeat(32)
const WEB = `https://app.example.com`
const ALL = {
  SLACK_CLIENT_ID: `2141029472.691202649728`,
  SLACK_CLIENT_SECRET: `client-secret`,
  SLACK_SIGNING_SECRET: `signing-secret`,
  SLACK_TOKEN_KEY: KEY,
}

describe(`readSlackSetup`, () => {
  it(`turns the app off when every variable is unset or blank`, () => {
    expect(readSlackSetup(createEnvReader({}), WEB)).toBeNull()
    expect(
      readSlackSetup(createEnvReader({ SLACK_CLIENT_ID: ` `, SLACK_TOKEN_KEY: `` }), WEB),
    ).toBeNull()
    expect(slackOffNote(null)).toContain(`SLACK_CLIENT_ID`)
  })

  it(`reads the app with a cipher that opens what it seals, and asks only for its scopes`, async () => {
    const setup = readSlackSetup(createEnvReader(ALL), WEB)

    expect(setup).toMatchObject({
      clientId: ALL.SLACK_CLIENT_ID,
      clientSecret: ALL.SLACK_CLIENT_SECRET,
      signingSecret: ALL.SLACK_SIGNING_SECRET,
    })
    expect(SLACK_SCOPES).toEqual([`chat:write`, `channels:read`])
    expect(slackOffNote(setup)).toBeNull()
    const sealed = await setup!.cipher.encrypt(`xoxb-1`, `ctx`)
    expect(await setup!.cipher.decrypt(sealed, `ctx`)).toBe(`xoxb-1`)
  })

  it(`stops the start, naming the variable, when one of the four is missing`, () => {
    for (const name of Object.keys(ALL)) {
      const env = createEnvReader({ ...ALL, [name]: `` })
      expect(() => readSlackSetup(env, WEB)).toThrow(name)
    }
  })

  it(`stops the start when the token key is not 64 hex characters`, () => {
    for (const key of [KEY.slice(1), `zz${KEY.slice(2)}`]) {
      expect(() => readSlackSetup(createEnvReader({ ...ALL, SLACK_TOKEN_KEY: key }), WEB))
        .toThrow(`SLACK_TOKEN_KEY`)
    }
  })

  it(`stops the start, naming ENV, when the web app is on http`, () => {
    expect(() => readSlackSetup(createEnvReader(ALL), `http://localhost`)).toThrow(`ENV=dev`)
  })

  it(`stays off on http without its variables, as in development`, () => {
    expect(readSlackSetup(createEnvReader({}), `http://localhost`)).toBeNull()
  })
})
