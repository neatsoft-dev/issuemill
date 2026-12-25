/**
 * The message form and the Stop dialog of each run's page. Each run keeps its own, so a request
 * that answers after the person moved to another run writes on the run it was sent for
 * (spy4x/issuemill#2224).
 *
 * @module
 */
import { type Signal, signal } from "@preact/signals"
import type { StopKind } from "@ui/engine-run-screen.tsx"
import type { MessageFailure } from "./run-message.ts"

export interface RunForm {
  /** The message form: whether it is open, the text written so far, and whether it is on its way. */
  messageOpen: Signal<boolean>
  messageDraft: Signal<string>
  messaging: Signal<boolean>
  /** Why the last send failed. */
  messageError: Signal<MessageFailure | `offline` | null>
  /** Whether the Stop dialog is open, the stop on its way, and why the dialog's last one failed. */
  stopDialog: Signal<boolean>
  stopping: Signal<StopKind | null>
  stopError: Signal<string | null>
}

const forms = new Map<string, RunForm>()

/** Run `id`'s form, made empty the first time it is asked for. */
export function runForm(id: string): RunForm {
  let form = forms.get(id)
  if (!form) {
    form = {
      messageOpen: signal(false),
      messageDraft: signal(``),
      messaging: signal(false),
      messageError: signal(null),
      stopDialog: signal(false),
      stopping: signal(null),
      stopError: signal(null),
    }
    forms.set(id, form)
  }
  return form
}

/**
 * Closes run `id`'s message form when nothing is written in it. A page calls it before it first
 * renders, because an open form takes focus and scrolls the page down to it.
 */
export function closeEmptyForm(id: string): void {
  const { messageOpen, messageDraft, messageError } = runForm(id)
  if (messageDraft.peek().trim()) return
  messageOpen.value = false
  messageError.value = null
}

/** Forgets every run's form, on sign-out. A request still on its way writes to a forgotten one. */
export function resetRunForms(): void {
  forms.clear()
}
