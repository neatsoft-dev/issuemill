import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeValkey } from "../_testing/fake-valkey.ts"

const KV_PASSWORD = `throwaway-kv-password`

/** Loads `cache.ts` in a process of its own, as the API does at start-up: it connects on load. */
async function startCache(port: number) {
  const module = new URL(`./cache.ts`, import.meta.url).href
  const output = await new Deno.Command(Deno.execPath(), {
    args: [
      `eval`,
      `const { kv, isCacheConnected } = await import(${JSON.stringify(module)})
      console.log("answers:", await isCacheConnected())
      kv.close()`,
    ],
    env: {
      AUTH_COOKIE_SECRET: `a`.repeat(64),
      AUTH_PEPPER: `b`.repeat(64),
      S3_SECRET_ACCESS_KEY: `c`.repeat(64),
      S3_ENDPOINT: `http://127.0.0.1:9`,
      S3_PUBLIC_ENDPOINT: `http://127.0.0.1:9`,
      S3_REGION: `garage`,
      S3_BUCKET: `cache-test`,
      S3_ACCESS_KEY_ID: `GK000000000000000000000000`,
      ENV: `dev`,
      DOMAIN: `127.0.0.1:8080`,
      MPA_DOMAIN: `127.0.0.1:8081`,
      DEV_EMAIL: `dev@example.com`,
      TIMEZONE: `Etc/UTC`,
      RATE_LIMITER_WINDOW_MS: `60000`,
      RATE_LIMITER_STRICT_LIMIT: `1000`,
      RATE_LIMITER_LIMIT: `5000`,
      RATE_LIMITER_OTP_WINDOW_MS: `900000`,
      RATE_LIMITER_OTP_LIMIT: `1000`,
      KV_HOSTNAME: `127.0.0.1`,
      KV_PORT: String(port),
      KV_PASSWORD: KV_PASSWORD,
    },
    // Allow time for four connections, their authentication checks and the retry delays.
    signal: AbortSignal.timeout(60_000),
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  return {
    success: output.success,
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
  }
}

describe(`API start-up KV connection`, () => {
  it(`starts in the same process when the first connection gets no answer`, async () => {
    const valkey = FakeValkey.start(KV_PASSWORD)
    valkey.unanswered = 1
    try {
      const run = await startCache(valkey.port)

      expect(run.stdout).toContain(`answers: true`)
      expect(run.success).toBe(true)
      expect(valkey.accepted).toBe(2)
    } finally {
      valkey.stop()
    }
  })

  it(`stops after four unanswered attempts, naming the address and never the password`, async () => {
    const valkey = FakeValkey.start(KV_PASSWORD)
    valkey.unanswered = Infinity
    try {
      const run = await startCache(valkey.port)

      expect(run.success).toBe(false)
      expect(run.stderr).toContain(`KV connect to 127.0.0.1:${valkey.port} failed`)
      expect(run.stdout + run.stderr).not.toContain(KV_PASSWORD)
      expect(valkey.accepted).toBe(4)
    } finally {
      valkey.stop()
    }
  })
})
