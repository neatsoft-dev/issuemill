import { TEST_INSTALL } from "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { setInstall } from "../../libs/server/engine-settings/install.ts"
import { candidates } from "./scan-projects.ts"

Deno.test(`pause, shadow, project, account and group stops veto even a registered project`, () => {
  const projects = [`shadow`, `stopped`, `held`, `group`, `free`, `cap`].map((name, i) => ({
    name,
    repo: `acme/${name}`,
    leads: i === 4 ? 0 : 1,
  }))
  projects.push({ name: `outside`, repo: `other/outside`, leads: 1 })
  projects.push({ name: `broken`, repo: `acme/renamed`, leads: 1 })
  // Every project but `noclaude` has an account its review can sign in as.
  const accounts = new Map(projects.map(({ name }) => [name, name]))
  projects.push({ name: `noclaude`, repo: `acme/noclaude`, leads: 1 })
  const live = new Set(projects.slice(1).map((p) => p.name))
  const inputs = {
    paused: null,
    stops: new Map([[`stopped`, `stop`]]),
    accountHolds: new Map([[`held`, `hold`]]),
    groupHolds: new Map([[`group`, `hold`]]),
  }
  expect(candidates(projects, live, { ...inputs, paused: `pause` }, accounts)).toEqual([])
  expect(candidates([], live, inputs, accounts)).toEqual([])
  setInstall({
    ...TEST_INSTALL,
    checkouts: new Map([[`free`, { repo: `acme/free`, folder: `mapped` }]]),
  })
  try {
    expect(candidates(projects, live, inputs, accounts)).toEqual([
      { repo: `acme/free`, account: `free`, folder: `mapped` },
      { repo: `acme/cap`, account: `cap`, folder: `cap` },
      { repo: `acme/renamed`, account: `broken`, folder: null },
    ])
  } finally {
    setInstall(TEST_INSTALL)
  }
})
