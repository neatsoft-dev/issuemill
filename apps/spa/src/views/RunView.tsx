import { signal } from "@preact/signals"
import { useEffect, useMemo, useRef } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { Redirect, useLocation } from "wouter-preact"
import { useFormat } from "@spy4x/preact-ui/format"
import { copyToClipboard } from "@spy4x/platform/browser/clipboard"
import type { EngineRunPage } from "@domain/engine"
import { canOpenAdmin, canSteerEngine, type UserRole } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { useWhen } from "@ui/engine-parts.tsx"
import { EngineRunScreen, focusMessageField } from "@ui/engine-run-screen.tsx"
import {
  messageOffered,
  runIssueHref,
  runPrHref,
  runTitle,
  stopAsked,
  stopOffered,
  wrappingUp,
} from "@ui/engine-run-text.ts"
import { useAppText } from "@ui/shell/i18n.ts"
import { chatAboutPath, RINGMASTER_PATHS, runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineAnswers } from "../state/engine-answers.ts"
import { engineRunStore } from "../state/engine-run.ts"
import { MessageFailure, requestMessage } from "../state/run-message.ts"
import { closeEmptyForm, runForm } from "../state/run-forms.ts"
import { requestStop } from "../state/run-stop.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { answer } from "./answer-undo.ts"

/**
 * A run's page's palette commands while it is open: open its pull request or its issue, follow or
 * pause its timeline while it runs, open the message form or the Stop dialog while it can take
 * them, and open the previous or next run while there is one. `null` on every other page and until
 * the run loads.
 */
export const runPageActions = signal<
  {
    message: boolean
    openMessage(): void
    pr: string | null
    issue: string | null
    live: boolean
    toggleFollowing(): void
    stop: boolean
    openStop(): void
    previous: boolean
    next: boolean
    openPrevious(): void
    openNext(): void
    ask: boolean
    openAsk(): void
  } | null
>(null)

/**
 * Whether a person with `role` is offered Stop run on `run`: an administrator, since the API
 * refuses anyone else, on a run that goes and was not asked to stop yet.
 */
export const stopFor = (role: UserRole | undefined, run: EngineRunPage): boolean =>
  canSteerEngine(role) && stopOffered(run)

/**
 * Whether a person with `role` may message `run` (spy4x/ringmaster#512): an administrator, since
 * the API refuses anyone else, on a run of the new engine that is running.
 */
export const messageFor = (role: UserRole | undefined, run: EngineRunPage): boolean =>
  canSteerEngine(role) && messageOffered(run)

/** The `i18n/app` key that says why a message did not go. */
export const MESSAGE_FAILURE_TEXT: Record<MessageFailure | `offline`, string> = {
  [MessageFailure.Ended]: `RunMessage.ended`,
  [MessageFailure.Invalid]: `RunMessage.invalid`,
  [MessageFailure.Failed]: `RunMessage.sendFailed`,
  offline: `RunMessage.offline`,
}

/** Whether the device is online: offline, the page says what it shows is the device's copy. */
const network = createOnlineStatus()

/** Whether the open run's live timeline follows new entries; the page and `.` both change it. */
const following = signal(true)

/** What {@link sendMessage} calls: the API and the run's read, swapped in tests. */
export interface SendMessageDependencies {
  request: typeof requestMessage
  refresh: () => unknown
}

export const messageCalls: SendMessageDependencies = {
  request: (id, text) => requestMessage(id, text),
  refresh: () => engineRunStore.refresh(),
}

/**
 * Sends the trimmed `text` to run `id`. Offline, it does not try and says so; sent, the draft
 * clears and the run reads again so the message shows in the timeline; failed, the draft stays,
 * and a refusal because the run ended reads the run again so the page shows it ended. All of it
 * is written to run `id`'s own form, whatever page is open by then. The draft stays through a
 * failure, going offline and the run ending.
 */
export async function sendMessage(
  id: string,
  text: string,
  online: boolean,
  dependencies: SendMessageDependencies = messageCalls,
) {
  const { messaging, messageError, messageDraft } = runForm(id)
  if (messaging.peek()) return
  if (!online) {
    messageError.value = `offline`
    return
  }
  messaging.value = true
  messageError.value = null
  try {
    const outcome = await dependencies.request(id, text)
    if (outcome.kind === `failed`) {
      messageError.value = outcome.failure
      // The run ended: read it again, so the page shows it ended without a reload.
      if (outcome.failure === MessageFailure.Ended) void dependencies.refresh()
      return
    }
    messageDraft.value = ``
    void dependencies.refresh()
  } finally {
    messaging.value = false
  }
}

/** What the page's stop calls, swapped in tests. */
export const stopCalls: { request: typeof requestStop } = {
  request: (id, now) => requestStop(id, now),
}

/** The present for the countdown while the run wraps up; it moves once a second only then. */
const clock = signal(Date.now())

/**
 * Asks `run` to stop, wrap up or `now`, and says how that went: a stop that landed shows on the
 * page at once and in a toast, a run that had ended closes the dialog with its refusal's text, and a
 * failure stays under the dialog's text, or in a toast when that dialog is not open: it came from
 * the countdown's Stop now, or the person left the page. Only `run`'s own dialog is touched.
 */
async function stop(
  run: EngineRunPage,
  now: boolean,
  title: string,
  time: (at: string) => string,
  t: Translator<string>,
) {
  const { stopDialog, stopping, stopError } = runForm(run.id)
  if (stopping.peek() !== null) return
  stopping.value = now ? `now` : `wrap`
  stopError.value = null
  // The toast may show on another page, so it names its run as the run's page is headed, and no
  // other run's replaces it. A toast's title is a plain string, so the run's own words are isolated
  // for their direction. The app's words may hold isolated parts already, and a second pair of
  // marks around those would hide their direction.
  const toast = {
    id: `run-stop-${run.id}`,
    title: title.includes(`\u2068`) ? title : `\u2068${title}\u2069`,
    dataE2E: `engine-run-stop-toast`,
  }
  try {
    const outcome = await stopCalls.request(run.id, now)
    if (outcome.kind === `failed`) {
      const body = outcome.message ?? t.t(`RunStop.failed`)
      if (stopDialog.peek()) stopError.value = body
      else toasts.error({ ...toast, body })
      return
    }
    stopDialog.value = false
    if (outcome.kind === `ended`) {
      toasts.info({ ...toast, body: outcome.message ?? t.t(`RunStop.ended`) })
    } else {
      engineRunStore.applyStop(run.id, outcome.stop)
      const body = outcome.stop.deadline === null
        ? t.t(`RunStop.stopped`)
        : stopAsked(run, time(outcome.stop.deadline), t)
      toasts.success({ ...toast, body })
    }
    void engineRunStore.refresh()
  } finally {
    stopping.value = null
  }
}

/**
 * Wires `/runs/:id`, one run, to the run store. The store reads while this page is open, and again
 * on every hint that a run's tables changed, so the status, the activity line, the cost and the
 * timeline follow the run. A run of the new engine that goes can be stopped from here, and the
 * run's "Needs you" rows are answered here through the shared answer and Undo, whose offer is a
 * toast; Ctrl+Z is bound by the decision dock's view, mounted on every page. A person
 * below operator goes to the app's home.
 */
export function RunView({ id }: { id: string }) {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  const format = useFormat()
  const when = useWhen()
  const t = useAppText()
  useEffect(() => operator ? engineRunStore.open(id) : undefined, [operator, id])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || engineRunStore.refresh()), [online])
  useMemo(() => closeEmptyForm(id), [id])
  const form = runForm(id)
  // A run's page starts by following its timeline, with no Stop dialog open. Closing the dialog as
  // the page is left also sends a late failure to a toast. A message form with a draft stays open.
  useEffect(() => {
    following.value = true
    return () => {
      form.stopDialog.value = false
      form.stopError.value = null
    }
  }, [id])
  const run = engineRunStore.run.value
  const readAt = engineRunStore.readAt.value
  // The previous visit's answer may already have been undone while this page was closed.
  const previousRows = useRef(run?.needsYou)
  useEffect(() => {
    if (previousRows.current === run?.needsYou) return
    previousRows.current = run?.needsYou
    if (run?.id === id && readAt === null) engineAnswers.notes.clearAnswered(run.needsYou)
  }, [run, id, readAt])
  const pr = run ? runPrHref(run) : null
  const issue = run ? runIssueHref(run) : null
  const live = run?.status === `running`
  // Only an administrator may stop a run (the API refuses anyone else), so only one is offered it.
  const steer = canSteerEngine(sessionState.value.user?.role)
  const canStop = run !== null && stopFor(sessionState.value.user?.role, run)
  const canMessage = run !== null && messageFor(sessionState.value.user?.role, run)
  const wrapping = run !== null && wrappingUp(run) !== null
  const previousId = run?.previousId ?? null
  const nextId = run?.nextId ?? null
  useEffect(() => {
    runPageActions.value = run
      ? {
        message: canMessage,
        openMessage: () => {
          if (!canMessage) return
          if (!form.messageOpen.peek()) form.messageOpen.value = true
          else requestAnimationFrame(() => focusMessageField(document))
        },
        pr,
        issue,
        live,
        toggleFollowing: () => following.value = !following.peek(),
        stop: canStop,
        openStop: () => form.stopDialog.value = canStop,
        previous: previousId !== null,
        next: nextId !== null,
        openPrevious: () => previousId && navigate(runPath(previousId)),
        openNext: () => nextId && navigate(runPath(nextId)),
        ask: steer,
        openAsk: () => steer && navigate(chatAboutPath(id)),
      }
      : null
  }, [run !== null, canMessage, pr, issue, live, canStop, previousId, nextId, steer, id])
  useEffect(() => () => runPageActions.value = null, [])
  useEffect(() => {
    if (!wrapping) return
    clock.value = Date.now()
    const timer = setInterval(() => clock.value = Date.now(), 1000)
    return () => clearInterval(timer)
  }, [wrapping])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <EngineRunScreen
      run={run}
      failure={engineRunStore.failure.value}
      readAt={readAt}
      missing={engineRunStore.missing.value}
      online={online}
      onRetry={() => void engineRunStore.refresh()}
      overviewHref={RINGMASTER_PATHS.now}
      runHref={runPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      following={following.value}
      onFollowingChange={(next) => following.value = next}
      // Only an administrator may message a run (the API refuses anyone else).
      onMessage={steer ? (text) => void sendMessage(id, text, network.online.peek()) : undefined}
      messageOpen={form.messageOpen.value}
      onMessageOpen={(open) => form.messageOpen.value = open}
      messageDraft={form.messageDraft.value}
      onMessageDraft={(text) => {
        form.messageDraft.value = text
        if (form.messageError.peek() === MessageFailure.Invalid) form.messageError.value = null
      }}
      messaging={form.messaging.value}
      messageError={form.messageError.value === null
        ? null
        : t.t(MESSAGE_FAILURE_TEXT[form.messageError.value])}
      messageEnded={form.messageError.value === MessageFailure.Ended}
      onCopyDraft={async (text) => {
        if (await copyToClipboard(text)) toasts.success({ body: t.t(`RunMessage.copied`) })
      }}
      onStop={steer
        ? (now) => run && void stop(run, now, runTitle(run, when(run.startedAt), t), format.time, t)
        : undefined}
      stopDialog={form.stopDialog.value}
      onStopDialog={(open) => {
        form.stopDialog.value = open
        form.stopError.value = null
      }}
      stopping={form.stopping.value}
      stopError={form.stopError.value}
      // Read every tick; the first render after a stop lands runs before the timer starts.
      now={wrapping ? Math.max(clock.value, Date.now()) : undefined}
      onAnswer={(row, input) => void answer(row, input, { toast: true })}
      answering={engineAnswers.answering.value}
      notes={engineAnswers.notes}
      // Only an administrator may ask (the API refuses anyone else), so only one is offered it.
      askHref={steer ? chatAboutPath(id) : undefined}
    />
  )
}
