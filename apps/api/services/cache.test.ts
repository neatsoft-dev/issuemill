import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"

/** A local port nothing listens on: a connect to it is refused at once. */
function closedPort(): number {
  const listener = Deno.listen({ hostname: `127.0.0.1`, port: 0 })
  const { port } = listener.addr as Deno.NetAddr
  listener.close()
  return port
}

describe(`API start-up KV connection`, () => {
  it(`names the call and the address when the connect fails, without the password`, async () => {
    const port = closedPort()
    const output = await new Deno.Command(Deno.execPath(), {
      args: [`run`, `--allow-all`, new URL(`./cache.ts`, import.meta.url).pathname],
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
        KV_PASSWORD: `throwaway-kv-password`,
      },
      stdout: `piped`,
      stderr: `piped`,
    }).output()
    const stderr = new TextDecoder().decode(output.stderr)
    expect(output.success).toBe(false)
    expect(stderr).toContain(`KV connect to 127.0.0.1:${port} failed`)
    expect(stderr).not.toContain(`throwaway-kv-password`)
  })
})
