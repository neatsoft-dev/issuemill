import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type StepRecord, toSlowStep } from "./slow-steps.ts"

const record: StepRecord = {
  tool: `Bash`,
  project: `-home-u-sync-code-worktrees-caldav-mcp-feat-x`,
  runId: `01900000-0000-7000-8000-00000000abcd`,
  runIssue: `acme/caldav-mcp#12`,
  sec: 600,
  isError: 0,
}

describe(`toSlowStep`, () => {
  it(`names the step's project from its slug with the known names, and its run by issue`, () => {
    expect(toSlowStep(record, [`caldav-mcp`])).toEqual({
      tool: `Bash`,
      project: `caldav-mcp`,
      run: `run #12`,
      sec: 600,
      failed: false,
    })
  })

  it(`names a run without an issue by the end of its id, and a step outside a run as its own`, () => {
    expect(toSlowStep({ ...record, runIssue: null }, []).run).toBe(`run 00abcd`)
    expect(toSlowStep({ ...record, runId: null, runIssue: null }, []).run).toBe(`own session`)
  })

  it(`marks a step that ended in an error as failed`, () => {
    expect(toSlowStep({ ...record, isError: 1 }, []).failed).toBe(true)
  })
})
