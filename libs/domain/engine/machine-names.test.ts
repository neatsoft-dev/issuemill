import { expect } from "@std/expect"
import {
  CHECKOUT_DIR,
  engineUnit,
  isRepo,
  isRepoOrigin,
  OLD_REPO,
  PUBLIC_REPO,
  REPO,
  RUNS_DIR,
  runUnit,
  SHARE_DIR,
  STATE_DIR,
} from "./machine-names.ts"

Deno.test(`the machine names are Issuemill's, with the checkout and the old slug kept`, () => {
  expect([REPO, OLD_REPO, PUBLIC_REPO]).toEqual([
    `spy4x/issuemill`,
    `spy4x/ringmaster`,
    `neatsoft-dev/issuemill`,
  ])
  expect([STATE_DIR, SHARE_DIR, RUNS_DIR, CHECKOUT_DIR]).toEqual([
    `.local/state/issuemill`,
    `.local/share/issuemill`,
    `.local/state/issuemill/runs`,
    `issuemill`,
  ])
  expect(runUnit(`r1`)).toBe(`issuemill-run-r1.service`)
  expect(engineUnit(`dispatcher`)).toBe(`issuemill-engine-dispatcher.service`)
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

Deno.test(`isRepo and isRepoOrigin accept PUBLIC_REPO only when passed as the active repo`, () => {
  expect(isRepo(PUBLIC_REPO)).toBe(false)
  expect(isRepo(PUBLIC_REPO, PUBLIC_REPO)).toBe(true)
  expect(isRepo(`NeatSoft-Dev/IssueMill`, PUBLIC_REPO)).toBe(true)
  expect(isRepo(REPO, PUBLIC_REPO)).toBe(true)
  expect(isRepo(OLD_REPO, PUBLIC_REPO)).toBe(true)
  expect(isRepo(`evil/issuemill`, PUBLIC_REPO)).toBe(false)

  const publicUrls = [
    `git@github.com:neatsoft-dev/issuemill.git`,
    `git@github.com:neatsoft-dev/issuemill`,
    `ssh://git@github.com/neatsoft-dev/issuemill.git`,
    `https://github.com/neatsoft-dev/issuemill`,
    `https://github.com/neatsoft-dev/issuemill.git`,
  ]
  for (const url of publicUrls) {
    expect(isRepoOrigin(url)).toBe(false)
    expect(isRepoOrigin(url, PUBLIC_REPO)).toBe(true)
  }
})
