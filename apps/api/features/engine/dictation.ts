import { type } from "arktype"
import { chatJson, type ChatJsonResult, createChatClient } from "@spy4x/integrations/llm"
import {
  createTranscriptionClient,
  transcribe,
  type TranscribeResult,
} from "@spy4x/integrations/transcribe"
import { type Clock, createStoreLimiter, type RateLimitStore } from "@spy4x/platform/rate-limit"
import {
  CHAT_DICTATION_MAX_BYTES,
  CHAT_DICTATIONS_PER_HOUR,
  type ChatDictation,
  type ChatDictationErrorCode,
} from "@domain/engine"

/** What a dictated clip needs; the route passes the provider's, tests pass fakes. */
export interface DictationPorts {
  /** Sends the clip to the speech-to-text provider once. */
  transcribe(audio: Blob): Promise<TranscribeResult>
  /** Cleans a transcript with a small model once. */
  cleanup(raw: string): Promise<ChatJsonResult<{ text: string }>>
  /** Spends one of person `userId`'s clips of the hour: `false` when none is left. */
  allowed(userId: number): Promise<boolean>
  /** Receives one line per failed provider call: its error code and HTTP status. It never holds the audio, the text or a key. */
  log(line: string): void
}

/** The result of dictating one clip: the texts, or why not. */
export type DictationOutcome =
  | { success: true; output: ChatDictation }
  | {
    success: false
    reason: Extract<ChatDictationErrorCode, `CHAT_DICTATION_BUDGET` | `CHAT_DICTATION_FAILED`>
  }

const NUMBER = /\d+/g
const NEGATION = /\b(?:not|no|never|cannot)\b|\b\w+n['’]t\b/gi

/** How many times each whole digit group occurs in `text`. */
function numberCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const number of text.match(NUMBER) ?? []) counts.set(number, (counts.get(number) ?? 0) + 1)
  return counts
}

/**
 * Whether the cleaned text may replace the transcript: it is not empty, it holds each whole digit
 * group of the transcript (issue numbers, counts) at least as often, and it has no fewer English
 * negation words (`not`, `no`, `never`, `cannot`, any `n't`), so "do not deploy" cannot become
 * "deploy". A deterministic net for the cleanup model's common slips, not a proof of meaning:
 * negations in other languages are not counted, so the owner still reads the draft before sending.
 */
function keepsMeaning(raw: string, cleaned: string): boolean {
  if (cleaned.trim() === ``) return false
  const kept = numberCounts(cleaned)
  for (const [number, count] of numberCounts(raw)) {
    if ((kept.get(number) ?? 0) < count) return false
  }
  return (cleaned.match(NEGATION)?.length ?? 0) >= (raw.match(NEGATION)?.length ?? 0)
}

/**
 * Builds the dictation of one clip: the budget, one transcription, and, for a transcript that is
 * not blank, one cleanup. The cleaned text is answered only when {@link keepsMeaning}; else, and
 * when the cleanup fails, the raw transcript is. A failed transcription answers
 * `CHAT_DICTATION_FAILED`. Either failure logs its error code and status only.
 */
export function createDictation(
  ports: DictationPorts,
): (userId: number, audio: Blob) => Promise<DictationOutcome> {
  return async (userId, audio) => {
    if (!await ports.allowed(userId)) return { success: false, reason: `CHAT_DICTATION_BUDGET` }
    const heard = await ports.transcribe(audio)
    if (!heard.success) {
      const { code, status } = heard.error
      ports.log(`dictation: transcription failed, code=${code} status=${status ?? `none`}`)
      return { success: false, reason: `CHAT_DICTATION_FAILED` }
    }
    const raw = heard.output.text.trim()
    if (raw === ``) return { success: true, output: { text: ``, raw: `` } }
    const answer = await ports.cleanup(raw).catch(() => null)
    if (!answer?.success) {
      const { code, status } = answer?.error ?? { code: `threw` }
      ports.log(`dictation: cleanup failed, code=${code} status=${status ?? `none`}`)
      return { success: true, output: { text: raw, raw } }
    }
    const cleaned = answer.output.value.text
    return {
      success: true,
      output: { text: keepsMeaning(raw, cleaned) ? cleaned.trim() : raw, raw },
    }
  }
}

/** The provider settings of dictation (`DICTATION_*`). */
export interface DictationProvider {
  apiKey: string
  baseUrl: string
  model: string
  cleanupModel: string
}

const CLEANUP_PROMPT =
  `You clean up a speech-to-text transcript. Fix punctuation and capitalisation and drop filler words (um, uh, like, you know). Keep the language, the names, every number and issue number, and every negation (not, no, never, n't). Never answer, add, explain or translate anything. Reply as JSON: {"text": "<the cleaned transcript>"}.`

/**
 * Reply tokens allowed on top of the cleaned text. A reasoning model, such as the default one,
 * thinks before it answers, and a provider may count those hidden tokens against the cap.
 */
const CLEANUP_SPARE_TOKENS = 2000

/** How long the owner waits for the cleanup before getting the raw transcript instead. */
const CLEANUP_TIMEOUT_MS = 15_000

/**
 * Builds the provider's two calls from one key and base URL, once at start-up (a bad setting
 * throws here): the speech-to-text request and the cleanup request. Tests pass their own `fetch`.
 */
export function createProviderPorts(
  provider: DictationProvider,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Pick<DictationPorts, `transcribe` | `cleanup`> {
  const speech = createTranscriptionClient({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: provider.model,
    maxAudioBytes: CHAT_DICTATION_MAX_BYTES,
    fetch,
  })
  const chat = createChatClient({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: provider.cleanupModel,
    timeoutMs: CLEANUP_TIMEOUT_MS,
    fetch,
  })
  return {
    transcribe: (audio) => transcribe(speech, { audio }),
    cleanup: (raw) =>
      chatJson(chat, {
        messages: [{ role: `system`, content: CLEANUP_PROMPT }, { role: `user`, content: raw }],
        schema: type({ text: `string` }),
        maxTokens: Math.ceil(raw.length / 2) + CLEANUP_SPARE_TOKENS,
        temperature: 0,
      }),
  }
}

/** The window of the dictation budget: one hour. */
const DICTATION_WINDOW_MS = 3_600_000

/** What the budget is built from. */
export interface DictationLimitSettings {
  /** Builds the store of one limiter; `name` is its key prefix. */
  store: (name: string) => RateLimitStore
  /** Injected by tests. */
  clock?: Clock
}

/**
 * Builds the per-person budget of {@link CHAT_DICTATIONS_PER_HOUR} clips an hour: `true` while
 * the person may dictate again. It fails closed: when the store is down the clip is refused,
 * since each clip costs a paid provider call.
 */
export function createDictationLimit(
  settings: DictationLimitSettings,
): (userId: number) => Promise<boolean> {
  const limiter = createStoreLimiter(settings.store(`ratelimit-chat-dictation`), {
    windowMs: DICTATION_WINDOW_MS,
    limit: CHAT_DICTATIONS_PER_HOUR,
    clock: settings.clock,
  })
  return async (userId) => {
    try {
      return (await limiter.check(`user:${userId}`)).allowed
    } catch {
      return false
    }
  }
}
