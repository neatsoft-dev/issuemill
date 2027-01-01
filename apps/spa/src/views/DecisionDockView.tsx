import { signal } from "@preact/signals"
import { useEffect, useLayoutEffect, useRef } from "preact/hooks"
import { useLocation, useRoute } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { clip } from "@domain/engine"
import { singleKeys } from "@platform/shortcuts.ts"
import { DecisionDock, dockRows, dockVisible, type FocusRequest } from "@ui/decision-dock.tsx"
import { useAppText } from "@ui/shell/i18n.ts"
import { RUN_PATH, runPath } from "@ui/shell/progressive.tsx"
import { dockSetting } from "../state/decision-dock.ts"
import { engineAnswers as answers } from "../state/engine-answers.ts"
import { needsYouStore } from "../state/engine-overview.ts"
import { toasts } from "../state/toasts.ts"
import {
  answer,
  lineChanged,
  lineSaving,
  lineStatus,
  noteOnLine,
  offerInToast,
  undo,
} from "./answer-undo.ts"
import { UNDO_KEYS } from "./use-undo-toast.ts"

const network = createOnlineStatus()

/**
 * The most of a question that a failed answer's toast quotes. A question holds up to 500 characters,
 * and on a phone the toast sits above the open dock, where a long one runs off the screen.
 */
const FAILED_TITLE_CHARS = 80

/** Raised by Answer next (`a`) or a link to one row: the dock expands or blinks, and focuses it. */
const focusRequest = signal<FocusRequest | null>(null)

/** What Answer next and a link to a row (by its `waitingKey`) do; `null` while the dock holds none. */
export const dockActions = signal<{ answerNext(): void; openRow(key: string): void } | null>(null)

/**
 * Wires the decision dock to the read of Now's groups it shares with Now and the rail
 * (`needsYouStore`, which the socket's hints refresh), the shared answer and Undo controller and
 * this device's dock setting. `AppShell` mounts it for the operator on every page. On a run's page
 * it leaves out that run's rows, which the page answers in place. While Undo is offered, Ctrl+Z
 * (⌘Z on a Mac) takes the answer back.
 */
export function DecisionDockView() {
  const [location, navigate] = useLocation()
  const [onRun, params] = useRoute(RUN_PATH)
  const t = useAppText()
  useEffect(() => network.watch(), [])
  const overview = needsYouStore.overview.value
  const readAt = needsYouStore.readAt.value
  useEffect(() => {
    if (overview && readAt === null) answers.notes.clearAnswered(overview.waiting.rows)
  }, [overview, readAt])
  // The dock gets every run's rows and the run to skip, so a row this page hides is not news.
  const rows = overview ? dockRows(overview.waiting.rows) : null
  const skipRun = onRun ? params.id : null
  const shown = rows && dockRows(rows, skipRun)
  const open = dockSetting.open.value
  const status = lineStatus()
  const saving = lineSaving()
  const lineOpen = open && dockVisible(shown, open, status, saving)

  // The expanded dock's line holds the Undo offer; collapsing or leaving moves it to the toast.
  const lineWas = useRef(false)
  useEffect(() => {
    if (lineWas.current === lineOpen) return
    lineWas.current = lineOpen
    lineChanged(lineOpen)
  }, [lineOpen])
  useEffect(() => () => {
    if (lineWas.current) lineChanged(false)
  }, [])
  const page = useRef(location)
  useEffect(() => {
    if (page.current === location) return
    page.current = location
    offerInToast()
  }, [location])

  useHotkeys([{ keys: UNDO_KEYS, inDialogs: true, handler: () => void undo() }], {
    enabled: answers.offer.value !== null,
  })
  const holds = (shown?.length ?? 0) > 0
  // The shell must bind Answer next before the first paint that shows a question.
  useLayoutEffect(() => {
    if (!holds) return
    dockActions.value = {
      answerNext: () => focusRequest.value = { key: null },
      openRow: (key) => focusRequest.value = { key },
    }
    return () => dockActions.value = null
  }, [holds])

  return (
    <DecisionDock
      rows={rows}
      skipRun={skipRun}
      open={open}
      onOpenChange={dockSetting.set}
      now={Date.now()}
      online={network.online.value}
      answering={answers.answering.value}
      notes={answers.notes}
      status={status}
      saving={saving}
      answeredHere={answers.answeredHere.value}
      onAnswer={(row, input) => void answer(row, input)}
      onUndo={() => void undo()}
      onAnswerFailed={(row, error) =>
        toasts.error({ title: clip(row.title, FAILED_TITLE_CHARS), body: error })}
      onAnsweredElsewhere={() => noteOnLine(t.t(`DecisionDock.answeredElsewhere`))}
      singleKeys={singleKeys.on.value}
      focusRequest={focusRequest.value}
      runHref={runPath}
      navigate={navigate}
    />
  )
}
