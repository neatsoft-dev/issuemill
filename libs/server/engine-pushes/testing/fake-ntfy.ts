/**
 * A fake ntfy server for the push tests: a `fetch` that records every request and answers with a
 * set status, so no test reaches a network.
 *
 * Tests outside the module import this file directly, so the module boundary must allow it:
 * `+lib.ts` is the production surface and never exports a test helper.
 *
 * @module
 */

/** One request the fake took. */
export interface Taken {
  url: string
  title: string | null
  priority: string | null
  body: string
}

/** The fake `fetch`, every request it took, and the status it answers. */
export interface FakeNtfy {
  fetch: typeof fetch
  taken: Taken[]
  status: number
}

/** A fake ntfy that answers 200 until `status` changes. */
export function fakeNtfy(): FakeNtfy {
  const fake: FakeNtfy = {
    taken: [],
    status: 200,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      fake.taken.push({
        url: request.url,
        title: request.headers.get(`Title`),
        priority: request.headers.get(`Priority`),
        body: await request.text(),
      })
      return new Response(null, { status: fake.status })
    },
  }
  return fake
}

/** An account tokens file with the owner's real topic `real-topic`. */
export const ACCOUNTS = [
  `GITHUB_TOKEN=not-read`,
  `NTFY_URL=https://ntfy.example.com`,
  `NTFY_TOPIC=real-topic`,
  `NTFY_TOKEN=tk_sample`,
].join(`\n`)

/** An environment reader over `values`. */
export const envOf = (values: Record<string, string | undefined>) => ({
  get: (name: string) => values[name],
})
