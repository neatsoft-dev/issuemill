/**
 * The form a person writes one text in and sends it: Chat's question and a run's message
 * (spy4x/ringmaster#512). A labelled text area that grows with the text, its hint and a count near
 * the limit, the `Kbd` hint for Ctrl+Enter on a fine pointer, and the submit button; an empty send
 * shows the field's error, and the API's refusal shows under the form and takes focus.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { useFormat } from "@spy4x/preact-ui/format"
import { Textarea } from "@spy4x/preact-ui/input"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { useAppText } from "./shell/i18n.ts"
import { ScreenForm } from "./shell/progressive.tsx"

/** The `data-e2e` hooks of a {@link TextComposer}'s parts. */
export interface TextComposerHooks {
  form: string
  input: string
  submit: string
  error: string
}

export interface TextComposerProps {
  /** The text area's `id`. */
  id: string
  label: string
  hint: string
  /** The Ctrl+Enter line, shown on a fine pointer only. */
  keys: ComponentChildren
  /** The submit button's words, and its words while the text is on its way. */
  submit: string
  submitting: string
  /** The field's error for a send with nothing written. */
  empty: string
  /**
   * The most characters the text takes, counted after the trim. From 90 % of it the count shows,
   * and at it the live region says "Limit reached." once. The text area's native limit counts the
   * raw text, so the browser never takes a text the server refuses; at the limit it refuses extra
   * whitespace around the text, which the server would trim.
   */
  max: number
  /** What the polite live region says now, such as "Message sent."; left out, nothing. */
  announce?: string
  /** The text written so far: the view keeps it, so a re-render or a failure never loses it. */
  draft: string
  onDraft: (text: string) => void
  /** Sends the trimmed text; never called with an empty one. */
  onSend: (text: string) => void
  /** The text on its way: the form is disabled and refuses a second submit. */
  pending: boolean
  /** Keeps editing available while a draft is being dictated. */
  sendDisabled?: boolean
  /** Why the last send failed, shown under the form, or `null`. */
  error: string | null
  /** What a person can do about the error, such as Copy, drawn right under it while it shows. */
  errorAction?: ComponentChildren
  autofocus?: boolean
  /** What the text carries, such as a picture, drawn between the field and the footer. */
  attachment?: ComponentChildren
  /** A control at the footer's start, sharing a phone's row with the submit button. */
  footerStart?: ComponentChildren
  onPaste?: (event: JSX.TargetedClipboardEvent<HTMLTextAreaElement>) => void
  /** The text area, for a screen that moves focus into it. */
  fieldRef?: { current: HTMLTextAreaElement | null }
  dataE2E: TextComposerHooks
}

/** One text, its hint and count, and its submit button, as Chat and a run's page draw them. */
export function TextComposer(props: TextComposerProps): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const own = useRef<HTMLTextAreaElement>(null)
  const field = props.fieldRef ?? own
  const [empty, setEmpty] = useState(false)
  // The disabled form drops focus while the text is on its way, so a send that ends without an
  // error gives it back to the cleared field, ready for the next text.
  const wasPending = useRef(props.pending)
  useEffect(() => {
    if (wasPending.current && !props.pending && props.error === null) field.current?.focus()
    wasPending.current = props.pending
  }, [props.pending, props.error])
  const length = props.draft.trim().length
  const send = (data: FormData) => {
    if (props.sendDisabled) return
    const text = String(data.get(`text`) ?? ``).trim()
    setEmpty(text === ``)
    if (text === ``) {
      field.current?.focus()
      return
    }
    props.onSend(text)
  }
  const spoken = length >= props.max ? t.t(`TextComposer.limit`) : props.announce
  const count = (value: number, max: number) =>
    t.t(`TextComposer.count`, { count: format.number(value), max: format.number(max) })
  const footer = (
    <div
      class={`flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end${
        props.footerStart ? ` grow` : ``
      }`}
    >
      <p class="hidden text-xs leading-6 text-muted pointer-fine:block">{props.keys}</p>
      <Button
        type="submit"
        disabled={props.sendDisabled}
        class={`w-full sm:w-auto ${TOUCH_HEIGHT}`}
        data-e2e={props.dataE2E.submit}
      >
        {props.pending ? props.submitting : props.submit}
      </Button>
    </div>
  )
  return (
    <ScreenForm pending={props.pending} onSubmit={send}>
      <div class="flex min-w-0 flex-col gap-3" data-e2e={props.dataE2E.form}>
        <Field
          id={props.id}
          label={props.label}
          error={empty && props.draft.trim() === `` ? props.empty : null}
          hint={props.hint}
          count={{ value: length, max: props.max, text: count }}
        >
          <Textarea
            ref={field}
            name="text"
            rows={3}
            dir="auto"
            autofocus={props.autofocus}
            class="min-h-24 max-h-72 field-sizing-content"
            maxLength={props.max}
            value={props.draft}
            data-e2e={props.dataE2E.input}
            onInput={(event) => props.onDraft(event.currentTarget.value)}
            onPaste={props.onPaste}
            onKeyDown={(event) => {
              if (event.key === `Enter` && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                if (!props.sendDisabled) event.currentTarget.form?.requestSubmit()
              }
            }}
          />
        </Field>
        {props.attachment}
        {props.footerStart
          ? (
            <div class="flex flex-wrap items-start gap-3 sm:items-center">
              {props.footerStart}
              {footer}
            </div>
          )
          : footer}
        <p class="sr-only" aria-live="polite">{spoken ?? ``}</p>
      </div>
      {props.error
        ? (
          <div class="mt-3 flex flex-col items-center gap-3">
            <ErrorState
              class="w-full"
              focusOnAppear
              message={props.error}
              dataE2E={props.dataE2E.error}
            />
            {props.errorAction}
          </div>
        )
        : null}
    </ScreenForm>
  )
}
