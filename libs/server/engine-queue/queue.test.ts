import { expect } from "@std/expect"
import { isWaitInQueue, WAITS_IN_QUEUE, waitsInQueue } from "./queue.ts"

Deno.test(`a waiting item that names nothing it waits on waits until its issue changes`, () => {
  expect(waitsInQueue([])).toBe(
    `it waits in the new queue until its issue changes: it names nothing it waits on`,
  )
})

Deno.test(`a waiting item names the one thing it waits on`, () => {
  expect(waitsInQueue([`acme/seed#4`])).toBe(`it waits in the new queue on acme/seed#4`)
})

Deno.test(`a waiting item names every wait in stored order, JSR versions included`, () => {
  expect(waitsInQueue([`jsr:@spy4x/ui@1.2.3`, `acme/seed#4`])).toBe(
    `it waits in the new queue on jsr:@spy4x/ui@1.2.3, acme/seed#4`,
  )
})

Deno.test(`a wait in the queue is the bare reason or one that names the wait, nothing else`, () => {
  expect(isWaitInQueue(WAITS_IN_QUEUE)).toBe(true)
  expect(isWaitInQueue(waitsInQueue([`acme/seed#4`]))).toBe(true)
  expect(isWaitInQueue(waitsInQueue([]))).toBe(true)
  expect(isWaitInQueue(`${WAITS_IN_QUEUE}x`)).toBe(false)
  expect(isWaitInQueue(`no queued item`)).toBe(false)
})
