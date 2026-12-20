import { expect } from "@std/expect"
import {
  CHECKOUT_DIR,
  engineUnit,
  isRepo,
  isRepoOrigin,
  OLD_APP_DIR,
  OLD_CHECKOUT_DIR,
  OLD_REPO,
  OLD_UNIT_PREFIX,
  REPO,
  RUNS_DIR,
  runUnit,
  SHARE_DIR,
  STATE_DIR,
} from "./machine-names.ts"

Deno.test(`the machine names are Issuemill's, with the checkout and the old names kept`, () => {
  expect([REPO, OLD_REPO]).toEqual([`spy4x/issuemill`, `spy4x/ringmaster`])
  expect([STATE_DIR, SHARE_DIR, RUNS_DIR, CHECKOUT_DIR]).toEqual([
    `.local/state/issuemill`,
    `.local/share/issuemill`,
    `.local/state/issuemill/runs`,
    `issuemill`,
  ])
  expect(OLD_CHECKOUT_DIR).toBe(`ringmaster`)
  expect(runUnit(`r1`)).toBe(`issuemill-run-r1.service`)
  expect(engineUnit(`dispatcher`)).toBe(`issuemill-engine-dispatcher.service`)
  expect([OLD_APP_DIR, OLD_UNIT_PREFIX]).toEqual([`ringmaster-next`, `ringmaster-next`])
})

Deno.test(`isRepo accepts this repository under its old and new name, in any case`, () => {
  for (const slug of [`spy4x/ringmaster`, `spy4x/issuemill`, `Spy4x/IssueMill`]) {
    expect(isRepo(slug)).toBe(true)
  }
})

Deno.test(`isRepo rejects past names, other owners and look-alikes`, () => {
  const others = [
    `spy4x/ringmaster-next`,
    `spy4x/ringmaster-prototype`,
    `evil/ringmaster`,
    `evil/issuemill`,
    `${REPO}2`,
    ``,
  ]
  for (const slug of others) expect(isRepo(slug)).toBe(false)
})

Deno.test(`isRepoOrigin accepts both names over SSH and HTTPS, with or without .git`, () => {
  const accepted = [
    `git@github.com:spy4x/ringmaster.git`,
    `git@github.com:spy4x/issuemill.git`,
    `git@github.com:spy4x/issuemill`,
    `ssh://git@github.com/spy4x/ringmaster.git`,
    `ssh://git@github.com/spy4x/issuemill.git`,
    `https://github.com/spy4x/ringmaster`,
    `https://github.com/spy4x/issuemill.git`,
  ]
  for (const url of accepted) expect(isRepoOrigin(url)).toBe(true)
})

Deno.test(`isRepoOrigin rejects other repositories, hosts and trailing text`, () => {
  const rejected = [
    `git@github.com:spy4x/ringmaster-prototype.git`,
    `git@github.com:${REPO}2.git`,
    `git@github.com:evil/issuemill.git`,
    `https://evil.example/spy4x/issuemill.git`,
    `https://github.com/spy4x/issuemill.git\nx`,
    `git@github.com:spy4x/issuemill.git.git`,
  ]
  for (const url of rejected) expect(isRepoOrigin(url)).toBe(false)
})
