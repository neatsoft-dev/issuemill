/**
 * What the Priorities page changes (spy4x/ringmaster#338 and #407): the order of projects, each
 * one's "Focus today" and weight, the share mode and the longest wait, edited as a draft and saved
 * once through `engine.priorities.set`, with Undo.
 *
 * `expected` is always the priorities the page holds as saved: the ones it opened with, the ones a
 * 409 named (`details.current`), or the ones the last save answered. Never the live read at submit
 * time: a change made elsewhere while the owner edits must come back as a 409, never be silently
 * overwritten. A live read replaces the saved priorities only while the draft is clean.
 *
 * @module
 */
import { computed, signal } from "@preact/signals"
import { type } from "arktype"
import {
  type Priorities,
  type PrioritiesChange,
  projectLabel,
  type ShareMode,
} from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import {
  draftOf,
  draftValue,
  focusDraft,
  moveDraft,
  type PrioritiesDraft,
  rebaseDraft,
  samePriorities,
  unsavedChanges,
  weightDraft,
} from "@ui/priorities-draft.ts"
import { appText } from "../i18n.ts"
import { callCommand } from "../modules.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import type { LimitsToast } from "./limits-actions.ts"

/** The write of the Priorities page, and where what landed goes. */
export interface PrioritiesDependencies {
  /** The command `engine.priorities.set`; a refusal rejects with `RealtimeRequestError`. */
  setPriorities: (body: { value: Priorities; expected: Priorities }) => Promise<PrioritiesChange>
  /** Priorities the API confirmed or a 409 named, for the projects read to show. */
  applied: (priorities: Priorities) => void
}

/** Puts `priorities` into the projects read, if it holds one. */
function applyPriorities(priorities: Priorities): void {
  engineProjectsStore.saved()
  const engine = engineProjectsStore.engine.peek()
  if (engine) engineProjectsStore.engine.value = { ...engine, priorities }
}

/** The Priorities page's write over the API, with what landed put into the projects read. */
export const prioritiesHttp: PrioritiesDependencies = {
  setPriorities: (body) => callCommand(`engine.priorities.set`, body),
  applied: applyPriorities,
}

/** The toast after a save or its Undo; a later one replaces it. */
export const PRIORITIES_TOAST = `priorities`

/** Priorities as a 409 names them. */
const PrioritiesNow = type({
  order: `string[]`,
  weights: `Record<string, number>`,
  focus: `string[]`,
  mode: `'share' | 'strict'`,
  waitHours: `number`,
})

/** The priorities a `PRIORITIES_CHANGED` refusal names (`details.current`), else `undefined`. */
function prioritiesNow(cause: unknown): Priorities | undefined {
  if (!(cause instanceof RealtimeRequestError) || cause.code !== `conflict`) return undefined
  const current = PrioritiesNow((cause.details as { current?: unknown } | undefined)?.current)
  return current instanceof type.errors ? undefined : current
}

/** What one Priorities page reaches outside its state. Injected so tests need no page. */
export interface PrioritiesPagePorts {
  engine?: PrioritiesDependencies
  /** Raises a success toast; a toast with the same `id` replaces the one shown. */
  toast: (toast: LimitsToast) => void
  /** Focuses the list after an Undo, whose toast button took focus. */
  focusList?: () => void
}

/**
 * One open Priorities page: the saved priorities, the draft over them, whether a save is on its way,
 * whether a 409 showed someone else's change, and why the last save failed. Every edit
 * changes only the draft; {@link save} sends it once. Everything is refused while a save is on its
 * way, and nothing reports after {@link dispose}.
 */
export function createPrioritiesPage(ports: PrioritiesPagePorts) {
  const engine = ports.engine ?? prioritiesHttp
  /** The priorities the page holds as saved: what the draft is compared with and `expected`. */
  const saved = signal<Priorities | null>(null)
  const draft = signal<PrioritiesDraft | null>(null)
  const pending = signal(false)
  /** Whether the last save met a change made elsewhere (a 409), until a save lands or a discard. */
  const conflict = signal(false)
  /** Why the last save failed, other than a 409; `null` after any other outcome. */
  const message = signal<string | null>(null)
  const unsaved = computed(() =>
    saved.value && draft.value ? unsavedChanges(saved.value, draft.value) : 0
  )
  let disposed = false

  /** Takes `next`, the latest read, as saved: always the first time, later only with a clean draft. */
  function read(next: Priorities | undefined): void {
    if (!next || pending.peek()) return
    if (saved.peek() !== null && unsaved.peek() > 0) return
    saved.value = next
    draft.value = draftOf(next)
  }

  /** Moves the project at `from` to `to` in the draft. */
  function move(from: number, to: number): void {
    const now = draft.peek()
    if (now && !pending.peek()) draft.value = moveDraft(now, from, to)
  }

  /** Turns `name`'s "Focus today" on or off in the draft. */
  function setFocus(name: string, on: boolean): void {
    const now = draft.peek()
    if (now && !pending.peek()) draft.value = focusDraft(now, name, on)
  }

  /** Sets `name`'s weight in the draft. */
  function setWeight(name: string, weight: number): void {
    const now = draft.peek()
    if (now && !pending.peek()) draft.value = weightDraft(now, name, weight)
  }

  /** Sets the share mode in the draft. */
  function setMode(mode: ShareMode): void {
    const now = draft.peek()
    if (now && !pending.peek()) draft.value = { ...now, mode }
  }

  /** Sets the longest wait in the draft, in hours, 0 for off. */
  function setWait(waitHours: number): void {
    const now = draft.peek()
    if (now && !pending.peek()) draft.value = { ...now, waitHours }
  }

  /** Drops the draft and the notice: the page shows the saved priorities again. */
  function discard(): void {
    const known = saved.peek()
    if (!known || pending.peek()) return
    draft.value = draftOf(known)
    conflict.value = false
    message.value = null
  }

  /**
   * Sends `value` over `expected`. Landed: put into the read and taken as saved; the draft becomes
   * them when `follow` (a save), else its edits are carried onto them (an Undo). A 409: the
   * priorities now taken as saved and the draft carried onto them, with the notice. Any other
   * refusal: its words, the draft kept.
   * Resolves with the change, or `null` when refused or disposed.
   */
  async function send(
    value: Priorities,
    expected: Priorities,
    follow: boolean,
  ): Promise<PrioritiesChange | null> {
    pending.value = true
    message.value = null
    try {
      const change = await engine.setPriorities({ value, expected })
      engine.applied(change.priorities)
      if (disposed) return null
      const old = saved.peek()!
      saved.value = change.priorities
      draft.value = follow
        ? draftOf(change.priorities)
        : rebaseDraft(draft.peek()!, old, change.priorities)
      conflict.value = false
      return change
    } catch (cause) {
      const current = prioritiesNow(cause)
      if (current) engine.applied(current)
      if (disposed) return null
      if (current) {
        const old = saved.peek() ?? current
        saved.value = current
        draft.value = rebaseDraft(draft.peek() ?? draftOf(current), old, current)
        conflict.value = true
      } else {
        message.value = cause instanceof RealtimeRequestError && cause.message
          ? cause.message
          : appText(`Priorities.saveFailed`)
      }
      return null
    } finally {
      pending.value = false
    }
  }

  /** Raises the toast for `change`: saved with Undo, or already set without one. */
  function announce(change: PrioritiesChange): void {
    if (samePriorities(change.previous, change.priorities)) {
      ports.toast({
        id: PRIORITIES_TOAST,
        title: appText(`Priorities.already`),
        body: appText(`Priorities.alreadyBody`),
        dataE2E: `priorities-toast`,
      })
      return
    }
    const { previous, priorities } = change
    ports.toast({
      id: PRIORITIES_TOAST,
      title: appText(`Priorities.saved`),
      body: priorities.order.length > 0
        ? appText(`Priorities.savedBody`, { name: projectLabel(priorities.order[0]) })
        : ``,
      dataE2E: `priorities-toast`,
      action: {
        label: appText(`UndoToast.undo`),
        dataE2E: `priorities-undo`,
        onAction: () => void undo(previous, priorities),
      },
    })
  }

  /**
   * Saves the draft once: its order, focus, weights, mode and wait, over the saved priorities as
   * `expected`. A clean draft or a save on its way sends nothing.
   */
  async function save(): Promise<void> {
    const known = saved.peek()
    const edited = draft.peek()
    if (!known || !edited || pending.peek() || unsaved.peek() === 0) return
    const change = await send(draftValue(edited), known, true)
    if (change) announce(change)
  }

  /** Puts `previous` back over `landed`, the priorities the save answered, from the toast's Undo. */
  async function undo(previous: Priorities, landed: Priorities): Promise<void> {
    if (pending.peek() || disposed) return
    ports.focusList?.()
    const change = await send(previous, landed, false)
    if (change) announce(change)
  }

  /** Closes the page: a save still on its way reports nothing. */
  function dispose(): void {
    disposed = true
  }

  return {
    saved,
    draft,
    pending,
    conflict,
    message,
    unsaved,
    read,
    move,
    setFocus,
    setWeight,
    setMode,
    setWait,
    discard,
    save,
    undo,
    dispose,
  }
}

export type PrioritiesPage = ReturnType<typeof createPrioritiesPage>
