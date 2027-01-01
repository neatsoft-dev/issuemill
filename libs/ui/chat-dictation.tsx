import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import type { recordMicrophone } from "@spy4x/platform/browser"
import { IconMicrophone } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { TOUCH_HEIGHT, TOUCH_TARGET } from "@spy4x/preact-ui/touch-target"
import { CHAT_DICTATION_MAX_SECONDS, CHAT_TEXT_MAX, type ChatDictation } from "@domain/engine"
import { useAppText } from "./shell/i18n.ts"

export interface DictationProps {
  record: typeof recordMicrophone
  transcribe: (
    clip: Blob,
    signal: AbortSignal,
  ) => Promise<ChatDictation | `off` | `budget` | `failed`>
}

interface Insertion extends ChatDictation {
  start: number
}

/** The clock is outside the live region so only the start and end are spoken. */
function RecordingTime() {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = setInterval(
      () => setElapsed(Math.floor((performance.now() - start) / 1000)),
      1000,
    )
    return () => clearInterval(timer)
  }, [])
  const digits = (n: number) => String(n).padStart(2, `0`)
  return (
    <span dir="ltr" class="tabular-nums" data-e2e="chat-timer">
      {digits(Math.floor(elapsed / 60))}:{digits(elapsed % 60)}
    </span>
  )
}

/** One attempt belongs to this form. Only its live controller may edit the shared draft. */
export function useChatDictation(
  { draft, onDraft, record, transcribe, dictationTarget }: DictationProps & {
    dictationTarget?: string
    draft: { readonly value: string }
    onDraft: (text: string) => void
  },
) {
  const t = useAppText()
  const field = useRef<HTMLTextAreaElement>(null)
  const mic = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const active = useRef<AbortController | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const [phase, setPhase] = useState<`permission` | `recording` | `transcribing` | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [original, setOriginal] = useState<Insertion | null>(null)
  const busy = phase !== null
  const cancellable = phase === `permission` || phase === `recording`
  useLayoutEffect(() => {
    const page = mic.current?.ownerDocument
    if (cancellable) cancel.current?.focus()
    else if (error && page && page.activeElement === page.body) mic.current?.focus()
  }, [cancellable, error])
  useEffect(() => {
    if (!draft.value) setOriginal(null)
  }, [draft.value])

  const finish = (message: string | null) => {
    active.current = null
    stop.current = null
    setError(message)
    setPhase(null)
  }
  useLayoutEffect(() => {
    finish(null)
    setOriginal(null)
    return () => active.current?.abort()
  }, [dictationTarget])
  const start = async () => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setError(null)
    setPhase(`permission`)
    const started = await record({ signal, maxMs: CHAT_DICTATION_MAX_SECONDS * 1000 })
    if (signal.aborted) return
    if (!started.ok) {
      finish(t.t(started.error === `denied` ? `Chat.micDenied` : `Chat.micUnavailable`))
      return
    }
    stop.current = started.value.stop
    setPhase(`recording`)
    const clip = await started.value.done
    if (signal.aborted) return
    if (!clip.ok) {
      finish(t.t(`Chat.micUnavailable`))
      return
    }
    stop.current = null
    setPhase(`transcribing`)
    const result = await transcribe(clip.value, signal)
    if (signal.aborted) return
    if (typeof result === `string`) {
      if (result === `off`) return finish(t.t(`Chat.dictationOff`))
      finish(t.t(result === `budget` ? `Chat.dictationBudget` : `Chat.dictationFailed`))
      return
    }
    const prefix = draft.value.replace(/(\S)$/, `$1 `)
    if (prefix.length + result.text.length > CHAT_TEXT_MAX) {
      finish(t.t(`Chat.dictationLong`))
      return
    }
    setOriginal(result.raw === result.text ? null : { ...result, start: prefix.length })
    onDraft(prefix + result.text)
    finish(null)
    field.current?.focus()
  }

  // Move the range with edits before it. Editing the transcript itself retires Restore.
  const edit = (text: string) => {
    if (original) {
      const { start, text: inserted } = original
      const end = start + inserted.length
      if (!text.startsWith(draft.value.slice(0, end))) {
        setOriginal(
          text.endsWith(draft.value.slice(start))
            ? { ...original, start: start + text.length - draft.value.length }
            : null,
        )
      }
    }
    onDraft(text)
  }
  const restore = (part: Insertion) => {
    const { start, text, raw } = part
    const next = draft.value.slice(0, start) + raw + draft.value.slice(start + text.length)
    if (next.length > CHAT_TEXT_MAX) {
      setError(t.t(`Chat.dictationLong`))
      return
    }
    onDraft(next)
    setOriginal(null)
    setError(null)
    field.current?.focus()
  }
  const controls = (
    <>
      <Button
        ref={mic}
        type="button"
        variant="secondary"
        class={TOUCH_TARGET}
        aria-label={t.t(`Chat.dictate`)}
        aria-describedby={error ? `chat-mic-error` : undefined}
        data-e2e="chat-mic"
        disabled={busy}
        onClick={() => void start()}
      >
        <IconMicrophone aria-hidden="true" />
      </Button>
      <div class={busy ? `flex flex-wrap items-center gap-2 text-sm` : `sr-only`}>
        <span role="status" data-e2e="chat-dictation-status">
          {phase === `recording`
            ? t.t(`Chat.recording`)
            : phase === `transcribing`
            ? t.t(`Chat.transcribing`)
            : phase === `permission`
            ? t.t(`Chat.micPermission`)
            : null}
        </span>
        {phase === `recording` && <RecordingTime />}
        {cancellable && (
          <Button
            ref={cancel}
            type="button"
            variant="secondary"
            class={TOUCH_HEIGHT}
            data-e2e="chat-cancel-recording"
            onClick={() => {
              active.current?.abort()
              finish(null)
              queueMicrotask(() => mic.current?.focus())
            }}
          >
            {t.t(`Chat.cancelRecording`)}
          </Button>
        )}
        {phase === `recording` && (
          <Button
            type="button"
            variant="secondary"
            class={TOUCH_HEIGHT}
            data-e2e="chat-stop"
            onClick={() => {
              stop.current?.()
              stop.current = null
            }}
          >
            {t.t(`Chat.stopRecording`)}
          </Button>
        )}
      </div>
      {original && !busy && (
        <Button
          type="button"
          variant="secondary"
          class={TOUCH_HEIGHT}
          data-e2e="chat-restore"
          onClick={() => restore(original)}
        >
          {t.t(`Chat.restoreTranscript`)}
        </Button>
      )}
      {error && (
        <p
          role="alert"
          id="chat-mic-error"
          data-e2e="chat-dictation-error"
          class="text-sm text-danger wrap-anywhere"
        >
          {error}
        </p>
      )}
    </>
  )
  return { field, busy, edit, controls }
}
