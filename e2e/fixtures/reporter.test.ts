import { expect } from "@std/expect"
import RelativePathReporter, { normalizeLocationFile, normalizeStack } from "./reporter.ts"

Deno.test(`normalizeLocationFile strips a prefixed file:/ path`, () => {
  expect(normalizeLocationFile(`/repo/e2e/results/tmp/file:/repo/e2e/results/tmp/notes.e2e.ts`))
    .toBe(`/repo/e2e/results/tmp/notes.e2e.ts`)
})

Deno.test(`normalizeLocationFile strips a file:/// URL`, () => {
  expect(normalizeLocationFile(`file:///home/repo/e2e/notes.e2e.ts`)).toBe(
    `/home/repo/e2e/notes.e2e.ts`,
  )
})

Deno.test(`normalizeLocationFile decodes percent-encoded paths`, () => {
  expect(normalizeLocationFile(`file:///home/my%20repo/e2e/notes.e2e.ts`)).toBe(
    `/home/my repo/e2e/notes.e2e.ts`,
  )
})

Deno.test(`normalizeLocationFile tolerates malformed percent escapes`, () => {
  expect(normalizeLocationFile(`file:///home/100%/notes.e2e.ts`)).toBe(
    `/home/100%/notes.e2e.ts`,
  )
})

Deno.test(`normalizeLocationFile leaves plain paths unchanged`, () => {
  expect(normalizeLocationFile(`/home/repo/e2e/notes.e2e.ts`)).toBe(
    `/home/repo/e2e/notes.e2e.ts`,
  )
})

Deno.test(`normalizeLocationFile remaps fromDir to toDir on a directory boundary`, () => {
  expect(normalizeLocationFile(`/repo/e2e/results/.local-1/notes.e2e.ts`, {
    fromDir: `/repo/e2e/results/.local-1`,
    toDir: `/repo/e2e`,
  })).toBe(`/repo/e2e/notes.e2e.ts`)

  expect(normalizeLocationFile(`/repo/e2e/results/.local-1/notes.e2e.ts`, {
    fromDir: `/repo/e2e/results/.local-1/`,
    toDir: `/repo/e2e/`,
  })).toBe(`/repo/e2e/notes.e2e.ts`)

  expect(normalizeLocationFile(`/repo/e2e/results/.local-1-other/notes.e2e.ts`, {
    fromDir: `/repo/e2e/results/.local-1`,
    toDir: `/repo/e2e`,
  })).toBe(`/repo/e2e/results/.local-1-other/notes.e2e.ts`)
})

Deno.test(`normalizeStack rewrites file:/ frames and remaps copy dirs`, () => {
  const stack = [
    `Error: boom`,
    `    at /repo/e2e/results/local-1/file:/repo/e2e/results/local-1/notes.e2e.ts:12:5`,
    `    at fn (/repo/e2e/mpa/file:/repo/e2e/mpa/site.mpa.ts:9:26)`,
  ].join(`\n`)

  expect(normalizeStack(stack, {
    fromDir: `/repo/e2e/results/local-1`,
    toDir: `/repo/e2e`,
  })).toBe(
    [
      `Error: boom`,
      `    at /repo/e2e/notes.e2e.ts:12:5`,
      `    at fn (/repo/e2e/mpa/site.mpa.ts:9:26)`,
    ].join(`\n`),
  )
})

Deno.test(`RelativePathReporter normalizes suites, tests, and errors without writing stdio`, () => {
  const reporter = new RelativePathReporter({
    fromDir: `/repo/e2e/results/.local-1`,
    toDir: `/repo/e2e`,
  })

  expect(reporter.version()).toBe(`v2`)
  expect(reporter.printsToStdio()).toBe(false)

  const test = {
    location: {
      file: `/repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts`,
    },
  }
  const nestedSuite = {
    location: {
      file: `/repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts`,
    },
    suites: [],
  }
  const rootSuite = {
    location: {
      file: `file:///repo/e2e/results/.local-1/root.e2e.ts`,
    },
    suites: [nestedSuite],
    allTests: () => [test],
  }

  reporter.onConfigure({})
  reporter.onBegin(rootSuite)
  expect(rootSuite.location.file).toBe(`/repo/e2e/root.e2e.ts`)
  expect(nestedSuite.location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(test.location.file).toBe(`/repo/e2e/notes.e2e.ts`)

  const result = {
    error: {
      location: { file: `file:///repo/e2e/results/.local-1/notes.e2e.ts` },
      stack:
        `Error: nope\n    at fn (/repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts:4:2)`,
    },
    errors: [
      {
        location: {
          file: `/repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts`,
        },
        stack:
          `Error: again\n    at /repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts:8:1`,
      },
    ],
  }

  reporter.onTestEnd(test, result)
  expect(result.error.location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(result.error.stack).toBe(`Error: nope\n    at fn (/repo/e2e/notes.e2e.ts:4:2)`)
  expect(result.errors[0].location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(result.errors[0].stack).toBe(`Error: again\n    at /repo/e2e/notes.e2e.ts:8:1`)
})

Deno.test(`RelativePathReporter aligns config.rootDir and normalizes steps and top-level errors`, () => {
  const reporter = new RelativePathReporter({
    fromDir: `/repo/e2e/results/.local-1`,
    toDir: `/repo/e2e`,
  })

  const config = { rootDir: `/repo/e2e/results/.local-1` }
  reporter.onConfigure(config)
  expect(config.rootDir).toBe(`/repo/e2e/results/.local-1`)

  const fatal = {
    location: { file: `file:///repo/e2e/results/.local-1/notes.e2e.ts` },
    stack:
      `Error: fatal\n    at /repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts:1:1`,
  }
  reporter.onError(fatal)
  expect(fatal.location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(fatal.stack).toBe(`Error: fatal\n    at /repo/e2e/notes.e2e.ts:1:1`)

  reporter.onBegin({ suites: [], allTests: () => [] })
  expect(config.rootDir).toBe(`/repo/e2e`)

  const step = {
    location: { file: `file:///repo/e2e/results/.local-1/notes.e2e.ts` },
    error: {
      location: { file: `/repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts` },
      stack:
        `Error: step\n    at /repo/e2e/results/.local-1/file:/repo/e2e/results/.local-1/notes.e2e.ts:9:3`,
    },
  }
  reporter.onStepEnd({}, {}, step)
  expect(step.location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(step.error.location.file).toBe(`/repo/e2e/notes.e2e.ts`)
  expect(step.error.stack).toBe(`Error: step\n    at /repo/e2e/notes.e2e.ts:9:3`)
})
