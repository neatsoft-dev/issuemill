import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import { readAgyQuota } from "./agy-quota.ts"

const gemini = {
  id: `gemini-weekly`,
  window: `weekly`,
  remaining_fraction: 0.9495292901992798,
  reset_time: `2027-01-04T03:39:59Z`,
}
const third = { ...gemini, id: `3p-weekly`, remaining_fraction: 1, reset_time: null }
const unused = { percent: 0, resetsAt: null }
const usage = (...groups: unknown[][]) => ({
  status: `SUCCESS`,
  num_turns: 0,
  command: { name: `usage`, data: { groups: groups.map((buckets) => ({ buckets })) } },
})
const ran = (stdout: string, code = 0, error?: string) =>
  Promise.resolve({ success: code === 0, code, stdout, error })
const ok = (stdout: string) => ran(stdout)
const failed = (error: string) => ({ success: false, error })

Deno.test(`reads weekly pools separately with one usage command and no turn`, async () => {
  using _time = new FakeTime(new Date(`2027-01-01T00:00:00Z`))
  const calls: string[][] = []
  const response = usage(
    [gemini, { ...gemini, id: `gemini-5h`, window: `5h` }],
    [third, { ...third, id: `3p-5h`, window: `5h` }],
  )
  const result = await readAgyQuota((argv) => {
    calls.push(argv)
    return ok(JSON.stringify(response).padEnd(65_536))
  })
  expect(calls).toEqual([[`agy`, `usage`, `--json`]])
  expect(result).toEqual({
    success: true,
    output: { gemini: { percent: 5.05, resetsAt: new Date(gemini.reset_time) }, "3p": unused },
  })
})

Deno.test(`missing, invalid or ambiguous weekly values leave their sibling intact`, async () => {
  using _time = new FakeTime(new Date(`2027-01-01T00:00:00Z`))
  for (
    const buckets of [
      [],
      [null],
      [{ ...gemini, id: `other-weekly` }],
      [{ ...gemini, window: `5h` }],
      [gemini, gemini],
      [gemini, { ...gemini, remaining_fraction: 0 }],
      ...[undefined, null, -0.1, 1.1, `0.1`].map((
        remaining_fraction,
      ) => [{ ...gemini, remaining_fraction }]),
      ...[undefined, `bad`, `2027-02-30T00:00:00Z`, `2026-12-31T23:59:59Z`, `2027-01-01T00:00:00Z`]
        .map((reset_time) => [{ ...gemini, reset_time }]),
    ]
  ) {
    expect(await readAgyQuota(() => ok(JSON.stringify(usage([third], buckets))))).toEqual({
      success: true,
      output: { gemini: null, "3p": unused },
    })
  }
})

Deno.test(`an oversized, malformed or non-usage reply is unexpected, without its text`, async () => {
  const response = usage([third])
  for (
    const output of [
      ``,
      `private`,
      JSON.stringify(response).padEnd(65_537),
      JSON.stringify({ ...response, status: `FAILED` }),
      JSON.stringify({ ...response, num_turns: 1 }),
      JSON.stringify({ ...response, command: { ...response.command, name: `other` } }),
      JSON.stringify({ ...response, command: { name: `usage`, data: {} } }),
    ]
  ) expect(await readAgyQuota(() => ok(output))).toEqual(failed(`agy printed an unexpected reply`))
})

Deno.test(`a valid reply with neither weekly pool is no weekly usage`, async () => {
  expect(await readAgyQuota(() => ok(JSON.stringify(usage([]))))).toEqual(
    failed(`agy printed no weekly usage`),
  )
})

Deno.test(`a program that could not start is told from a failed exit, with no error text`, async () => {
  const output = JSON.stringify(usage([third]))
  expect(await readAgyQuota(() => ran(output, -1, `private`))).toEqual(
    failed(`agy could not start`),
  )
  expect(await readAgyQuota(() => ran(output, 2))).toEqual(failed(`agy failed with exit code 2`))
})

Deno.test(`a thrown error is passed to the caller to word, never made a reason`, async () => {
  const error = new Error(`private`)
  await expect(readAgyQuota(() => Promise.reject(error))).rejects.toBe(error)
})

Deno.test(`times out at fifteen seconds even when the command later succeeds`, async () => {
  using time = new FakeTime()
  const late = Promise.withResolvers<Awaited<ReturnType<typeof ran>>>()
  let aborted = false
  const result = readAgyQuota((_, signal) => {
    signal.addEventListener(`abort`, () => aborted = true)
    return late.promise
  })
  await time.tickAsync(15_000)
  expect(aborted).toBe(true)
  expect(await result).toEqual(failed(`agy timed out after 15 s`))
  late.resolve(await ok(JSON.stringify(usage([third]))))
})
