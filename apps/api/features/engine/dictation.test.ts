import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createKvStore, type RateLimitStore } from "@spy4x/platform/rate-limit"
import type { TranscribeResult } from "@spy4x/integrations/transcribe"
import { CHAT_DICTATIONS_PER_HOUR } from "@domain/engine"
import {
  createDictation,
  createDictationLimit,
  createProviderPorts,
  type DictationPorts,
} from "./dictation.ts"

const AUDIO = new Blob([new Uint8Array([1, 2, 3])], { type: `audio/webm` })
const RAW = `um so do not deploy issue #1404 to 42 servers`
const CLEAN = `So, do not deploy issue #1404 to 42 servers.`

const USAGE = { promptTokens: 1, completionTokens: 1, cacheHitTokens: 0, cacheMissTokens: 1 }

const heard = (text: string): TranscribeResult => ({
  success: true,
  output: { text },
  error: null,
})
const failed: TranscribeResult = {
  success: false,
  output: null,
  error: { code: `provider`, message: `boom`, status: 500 },
}

/** The ports with every call counted; `cleanup` answers `cleaned`, a failure for `null`, a throw for an `Error`. */
function build(
  settings: {
    transcript?: TranscribeResult
    cleaned?: string | null | Error
    allowed?: boolean
  } = {},
) {
  const calls: string[] = []
  const logs: string[] = []
  const ports: DictationPorts = {
    allowed: () => {
      calls.push(`allowed`)
      return Promise.resolve(settings.allowed ?? true)
    },
    transcribe: () => {
      calls.push(`transcribe`)
      return Promise.resolve(settings.transcript ?? heard(RAW))
    },
    cleanup: () => {
      calls.push(`cleanup`)
      const cleaned = settings.cleaned === undefined ? CLEAN : settings.cleaned
      if (cleaned instanceof Error) return Promise.reject(cleaned)
      return Promise.resolve(
        cleaned === null
          ? {
            success: false,
            output: null,
            error: { code: `http-error`, message: `no such model`, status: 404 },
          }
          : { success: true, output: { value: { text: cleaned }, usage: USAGE }, error: null },
      )
    },
    log: (line) => logs.push(line),
  }
  return { dictate: createDictation(ports), calls, logs }
}

/** A new in-process store, standing in for Valkey. */
function memoryStore(): RateLimitStore {
  const entries = new Map<string, unknown>()
  return createKvStore({
    backend: {
      get: (key) => Promise.resolve(entries.get(key)),
      set: (key, value) => Promise.resolve(void entries.set(key, value)),
      delete: (key) => Promise.resolve(void entries.delete(key)),
    },
  })
}

describe(`dictation`, () => {
  it(`makes one transcription and one cleanup request for a recording and answers both texts`, async () => {
    const { dictate, calls } = build()

    expect(await dictate(1, AUDIO)).toEqual({ success: true, output: { text: CLEAN, raw: RAW } })
    expect(calls).toEqual([`allowed`, `transcribe`, `cleanup`])
  })

  it(`answers CHAT_DICTATION_BUDGET without a transcription or cleanup when the budget refuses`, async () => {
    const { dictate, calls } = build({ allowed: false })

    expect(await dictate(1, AUDIO)).toEqual({ success: false, reason: `CHAT_DICTATION_BUDGET` })
    expect(calls).toEqual([`allowed`])
  })

  it(`answers CHAT_DICTATION_FAILED without a cleanup when transcription fails`, async () => {
    const { dictate, calls } = build({ transcript: failed })

    expect(await dictate(1, AUDIO)).toEqual({ success: false, reason: `CHAT_DICTATION_FAILED` })
    expect(calls).toEqual([`allowed`, `transcribe`])
  })

  it(`answers empty texts without a cleanup when the transcript is blank`, async () => {
    const { dictate, calls } = build({ transcript: heard(`  \n `) })

    expect(await dictate(1, AUDIO)).toEqual({ success: true, output: { text: ``, raw: `` } })
    expect(calls).toEqual([`allowed`, `transcribe`])
  })

  it(`answers the cleaned text when it keeps the issue number and "do not deploy"`, async () => {
    const { dictate } = build()

    const answer = await dictate(1, AUDIO)

    expect(answer.success && answer.output.text).toBe(CLEAN)
  })

  it(`answers the raw transcript when the cleaned text drops the issue number`, async () => {
    const { dictate } = build({ cleaned: `So, do not deploy to 42 servers.` })

    const answer = await dictate(1, AUDIO)

    expect(answer.success && answer.output.text).toBe(RAW)
  })

  it(`answers the raw transcript when the cleaned text drops a number another one contains`, async () => {
    const raw = `restart 4 servers then close 1404`
    const { dictate } = build({
      transcript: heard(raw),
      cleaned: `Restart servers, then close 1404.`,
    })

    const answer = await dictate(1, AUDIO)

    expect(answer.success && answer.output.text).toBe(raw)
  })

  it(`answers the raw transcript when the cleaned text drops one of two equal numbers`, async () => {
    const raw = `move 2 runs to project 2`
    const { dictate } = build({ transcript: heard(raw), cleaned: `Move runs to project 2.` })

    const answer = await dictate(1, AUDIO)

    expect(answer.success && answer.output.text).toBe(raw)
  })

  it(`answers the raw transcript when the cleaned text turns "do not deploy" into "deploy"`, async () => {
    const { dictate } = build({ cleaned: `So, deploy issue #1404 to 42 servers.` })

    const answer = await dictate(1, AUDIO)

    expect(answer.success && answer.output.text).toBe(RAW)
  })

  it(`counts "don't", "can't" and "never" as negations the cleaned text must keep`, async () => {
    for (
      const [raw, cleaned] of [[`don't push`, `Push.`], [`we can’t ship`, `We ship.`], [
        `never merge`,
        `Merge.`,
      ]]
    ) {
      const { dictate } = build({ transcript: heard(raw), cleaned })

      const answer = await dictate(1, AUDIO)

      expect(answer.success && answer.output.text, raw).toBe(raw)
    }
  })

  it(`answers the raw transcript when the cleanup fails, throws or answers nothing`, async () => {
    for (const cleaned of [null, new Error(`down`), ``, `   `]) {
      const { dictate } = build({ cleaned })

      const answer = await dictate(1, AUDIO)

      expect(answer.success && answer.output, String(cleaned)).toEqual({ text: RAW, raw: RAW })
    }
  })

  it(`logs only the error code and status of a failed transcription, never the audio or the text`, async () => {
    const MARK = `SECRET-MARKER-9f3`
    const audio = new Blob([MARK], { type: `audio/webm` })
    const { dictate, logs } = build({
      transcript: {
        success: false,
        output: null,
        error: { code: `provider`, message: `heard ${MARK}`, status: 502 },
      },
    })

    await dictate(1, audio)

    expect(logs).toEqual([`dictation: transcription failed, code=provider status=502`])
    expect(logs.join(`\n`)).not.toContain(MARK)
  })

  it(`logs the error code and status of a failed cleanup`, async () => {
    for (
      const [cleaned, line] of [
        [null, `dictation: cleanup failed, code=http-error status=404`],
        [new Error(`down`), `dictation: cleanup failed, code=threw status=none`],
      ] as const
    ) {
      const { dictate, logs } = build({ cleaned })

      await dictate(1, AUDIO)

      expect(logs).toEqual([line])
    }
  })

  it(`logs nothing of the transcript when the cleanup fails`, async () => {
    const { dictate, logs } = build({ transcript: heard(`SECRET-MARKER-9f3`), cleaned: null })

    await dictate(1, AUDIO)

    expect(logs.join(`\n`)).not.toContain(`SECRET-MARKER-9f3`)
  })
})

describe(`dictation provider`, () => {
  const provider = {
    apiKey: `test-key`,
    baseUrl: `https://provider.example/v1`,
    model: `speech`,
    cleanupModel: `cleaner`,
  }

  it(`asks the cleanup model once, with room for a reasoning model's hidden tokens`, async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = []
    const { cleanup } = createProviderPorts(provider, (input, init) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) })
      return Promise.resolve(Response.json({
        choices: [{ finish_reason: `stop`, message: { content: JSON.stringify({ text: CLEAN }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }))
    })

    const answer = await cleanup(RAW)

    expect(answer.success && answer.output.value.text).toBe(CLEAN)
    expect(sent.length).toBe(1)
    expect(sent[0].url).toBe(`https://provider.example/v1/chat/completions`)
    expect(sent[0].body.model).toBe(`cleaner`)
    expect(sent[0].body.max_tokens).toBeGreaterThanOrEqual(2000 + RAW.length / 2)
  })

  it(`answers the raw transcript and logs the status when the cleanup model is gone`, async () => {
    const logs: string[] = []
    const dictate = createDictation({
      ...createProviderPorts(provider, (input) =>
        Promise.resolve(
          String(input).endsWith(`/audio/transcriptions`)
            ? Response.json({ text: RAW })
            : new Response(`model_decommissioned`, { status: 404 }),
        )),
      allowed: () => Promise.resolve(true),
      log: (line) => logs.push(line),
    })

    expect(await dictate(1, AUDIO)).toEqual({ success: true, output: { text: RAW, raw: RAW } })
    expect(logs).toEqual([`dictation: cleanup failed, code=http-error status=404`])
  })
})

describe(`dictation budget`, () => {
  it(`counts every request, repeats included, and refuses the one past the budget`, async () => {
    const allowed = createDictationLimit({ store: () => memoryStore() })

    for (let i = 0; i < CHAT_DICTATIONS_PER_HOUR; i++) expect(await allowed(1)).toBe(true)

    expect(await allowed(1)).toBe(false)
    expect(await allowed(2)).toBe(true)
  })

  it(`refuses the clip while the store is down`, async () => {
    const down = () => Promise.reject(new Error(`valkey is down`))
    const allowed = createDictationLimit({
      store: () => ({ read: down, write: down, delete: down, consume: down, release: down }),
    })

    expect(await allowed(1)).toBe(false)
  })
})
