/**
 * Sample GitHub issues for the queue's tests.
 *
 * @module
 */
import type { Issue } from "../github.ts"

/** An open issue by `spy4x` numbered `number`, made on day `number` of November 2026. */
export function issue(number: number, labels: string[] = [], milestone?: string): Issue {
  const at = `2026-11-${String(number % 28 + 1).padStart(2, `0`)}T00:00:${
    String(Math.floor(number / 28) % 60).padStart(2, `0`)
  }Z`
  return {
    number,
    title: `Issue ${number}`,
    labels: labels.map((name) => ({ name })),
    author: { login: `spy4x` },
    milestone: milestone ? { title: milestone } : null,
    createdAt: at,
    updatedAt: at,
  }
}
