import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"

/** Loads `config.ts` in a process of its own, since it reads the environment on load. */
async function contactLimit(value?: string): Promise<string> {
  const module = new URL(`./config.ts`, import.meta.url).href
  const output = await new Deno.Command(Deno.execPath(), {
    args: [
      `eval`,
      `const { config } = await import(${JSON.stringify(module)})
      console.log(config.contactMessagesPerHour)`,
    ],
    env: {
      AUTH_COOKIE_SECRET: `a`.repeat(64),
      AUTH_PEPPER: `b`.repeat(64),
      S3_SECRET_ACCESS_KEY: `c`.repeat(64),
      S3_ENDPOINT: `http://127.0.0.1:9`,
      S3_PUBLIC_ENDPOINT: `http://127.0.0.1:9`,
      S3_REGION: `garage`,
      S3_BUCKET: `config-test`,
      S3_ACCESS_KEY_ID: `GK000000000000000000000000`,
      ENV: `dev`,
      DOMAIN: `127.0.0.1:8080`,
      DEV_EMAIL: `dev@example.com`,
      TIMEZONE: `Etc/UTC`,
      RATE_LIMITER_WINDOW_MS: `60000`,
      RATE_LIMITER_STRICT_LIMIT: `1000`,
      RATE_LIMITER_LIMIT: `5000`,
      RATE_LIMITER_OTP_WINDOW_MS: `900000`,
      RATE_LIMITER_OTP_LIMIT: `1000`,
      KV_HOSTNAME: `127.0.0.1`,
      KV_PORT: `6379`,
      KV_PASSWORD: `throwaway-kv-password`,
      ...(value === undefined ? {} : { CONTACT_MESSAGES_PER_HOUR: value }),
    },
    signal: AbortSignal.timeout(60_000),
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  // Not an empty stderr: Deno also writes there while it waits for a file lock on a busy machine.
  expect(output.success, new TextDecoder().decode(output.stderr)).toBe(true)
  return new TextDecoder().decode(output.stdout).trim()
}

describe(`CONTACT_MESSAGES_PER_HOUR`, () => {
  it(`is 5 when unset or empty`, async () => {
    expect(await contactLimit()).toBe(`5`)
    expect(await contactLimit(``)).toBe(`5`)
  })

  it(`is the number set`, async () => {
    expect(await contactLimit(`60`)).toBe(`60`)
  })
})
