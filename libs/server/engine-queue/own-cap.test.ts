import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import {
  isOwnCapExempt,
  isOwnRun,
  OWN_CAP_DIVISOR,
  ownCapExceeded,
  ownCapReason,
} from "./own-cap.ts"

Deno.test(`quarter cap is strictly above one in four after one more start`, () => {
  expect(OWN_CAP_DIVISOR).toBe(4)
  expect(ownCapExceeded(7, 32)).toBe(false)
  expect(ownCapExceeded(8, 32)).toBe(true)
  expect(ownCapExceeded(9, 32)).toBe(true)
  expect(ownCapExceeded(0, 0)).toBe(true)
  expect(ownCapExceeded(0, 3)).toBe(false)
  expect(ownCapExceeded(1, 3)).toBe(true)
})

Deno.test(`quarter cap reason includes both counts and distinguishes at vs over`, () => {
  expect(ownCapReason(9, 32)).toBe(
    `Issuemill has had 9 of the last 32 starts, over a quarter; other projects go first`,
  )
  expect(ownCapReason(8, 32)).toBe(
    `Issuemill has had 8 of the last 32 starts, at the quarter cap; other projects go first`,
  )
})

Deno.test(`own run matches by issue repo first, including old name and mixed case`, () => {
  expect(isOwnRun(`spy4x/issuemill#1`, `seed`)).toBe(true)
  expect(isOwnRun(`spy4x/ringmaster#1`, `seed`)).toBe(true)
  expect(isOwnRun(`Spy4x/IssueMill#42`, `other`)).toBe(true)
  expect(isOwnRun(`spy4x/seed#1`, `issuemill`)).toBe(false)
  expect(isOwnRun(`spy4x/seed#1`, `ringmaster`)).toBe(false)
})

Deno.test(`the active repository's issues are own and held by the cap`, () => {
  setInstall({ ...TEST_INSTALL, issuemillRepo: `neatsoft-dev/issuemill`, issuemillRepoSet: true })
  try {
    expect(isOwnRun(`neatsoft-dev/issuemill#1`, `seed`)).toBe(true)
    expect(
      isOwnCapExempt({ issue: `neatsoft-dev/issuemill#1`, source: `backlog` }, {
        finishing: false,
        redFix: false,
        standstill: false,
      }),
    ).toBe(false)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`own run with no issue matches planning runs by project name`, () => {
  expect(isOwnRun(null, `issuemill`)).toBe(true)
  expect(isOwnRun(null, `ringmaster`)).toBe(true)
  expect(isOwnRun(null, `IssueMill`)).toBe(true)
  expect(isOwnRun(null, `seed`)).toBe(false)
})

Deno.test(`own cap exempts non-own repos, finishing, red-fix, and p1-critical`, () => {
  const base = { finishing: false, redFix: false, standstill: false }
  expect(isOwnCapExempt({ issue: `spy4x/seed#1`, source: `backlog` }, base)).toBe(true)
  expect(isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `backlog` }, base)).toBe(false)
  expect(isOwnCapExempt({ issue: `spy4x/ringmaster#1`, source: `backlog` }, base)).toBe(false)
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `backlog` }, {
      ...base,
      finishing: true,
    }),
  ).toBe(true)
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `backlog` }, { ...base, redFix: true }),
  ).toBe(true)
  expect(isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `p1` }, base)).toBe(true)
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `unblock:spy4x/seed#9` }, {
      ...base,
      p1Critical: true,
    }),
  ).toBe(true)
})

Deno.test(`own cap exempts p1-tooling only while an open standstill has lasted 3 hours`, () => {
  const noStandstill = { finishing: false, redFix: false, standstill: false }
  const withStandstill = { finishing: false, redFix: false, standstill: true }
  expect(isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `p1-tooling` }, noStandstill)).toBe(
    false,
  )
  expect(isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `p1-tooling` }, withStandstill)).toBe(
    true,
  )
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `milestone:M1` }, {
      ...noStandstill,
      p1Tooling: true,
    }),
  ).toBe(false)
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `milestone:M1` }, {
      ...withStandstill,
      p1Tooling: true,
    }),
  ).toBe(true)
  expect(
    isOwnCapExempt({ issue: `spy4x/issuemill#1`, source: `backlog` }, withStandstill),
  ).toBe(false)
})
