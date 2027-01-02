import { useEffect, useRef, useState } from "preact/hooks"
import { useSearch } from "wouter-preact"
import { useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { clip, waitingKey, type WaitingRow } from "@domain/engine"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { toasts } from "../state/toasts.ts"
import { singleKeys } from "@platform/shortcuts.ts"
import { NeedsYouScreen, type NeedsYouUndoState } from "@ui/needs-you-screen.tsx"
import type { NowAnswer } from "@ui/now-answer-panel.tsx"
import { runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { useAppText } from "@ui/shell/i18n.ts"
import { engineAnswers } from "../state/engine-answers.ts"
import { needsYouStore as store } from "../state/engine-overview.ts"
import { dashboardScope } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/**
 * Wires `/needs-you` to `needsYouStore` and `engineAnswers`. Operators only; anyone below
 * operator is sent home.
 */
export function NeedsYouView() {
  const [, navigate] = useLocation()
  const search = useSearch()
  const t = useAppText()
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const initialItemKey = new URLSearchParams(search).get(`item`)
  const [undoStates, setUndoStates] = useState<ReadonlyMap<string, NeedsYouUndoState>>(
    () => new Map(),
  )
  const [announcement, setAnnouncement] = useState<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!operator) {
      navigate(SCREEN_PATHS.home, { replace: true })
      return
    }
    return store.open(null)
  }, [operator, navigate])

  useEffect(() => network.watch(), [])
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  const rows = store.overview.value?.waiting.rows
  useEffect(() => {
    if (rows) engineAnswers.notes.clearAnswered(rows)
  }, [rows])

  if (!operator) return null

  const updateUndo = (id: string, state: NeedsYouUndoState | null) => {
    if (!mounted.current) return
    setUndoStates((prev) => {
      const next = new Map(prev)
      if (state) next.set(id, state)
      else next.delete(id)
      return next
    })
  }

  const handleAnswer = async (row: WaitingRow, input: NowAnswer) => {
    const key = waitingKey(row)
    const outcome = await engineAnswers.answer(row, input)
    if (outcome.kind === `failed`) {
      const error = engineAnswers.answering.peek().get(key)?.error
      if (error) {
        toasts.error({ title: clip(row.title, 48), body: error })
      }
    }
  }

  const handleUndo = async (answerId: string) => {
    updateUndo(answerId, { id: answerId, error: null, retry: true, busy: true })
    const outcome = await engineAnswers.undo(answerId)
    if (outcome.kind === `undone`) {
      updateUndo(answerId, null)
      if (mounted.current) setAnnouncement(t.t(`NeedsYou.undone`))
      return
    }
    if (outcome.kind === `failed`) {
      updateUndo(answerId, {
        id: answerId,
        error: outcome.message,
        retry: outcome.retry,
        busy: false,
      })
      if (mounted.current) setAnnouncement(outcome.message)
      return
    }
    updateUndo(answerId, null)
  }

  const handleUndoLatest = async () => {
    const current = engineAnswers.offer.peek()
    if (!current) return
    await handleUndo(current.id)
  }

  return (
    <NeedsYouScreen
      {...dashboardScope.value}
      overview={store.overview.value}
      failure={store.failure.value}
      onRetry={() => void store.refresh()}
      online={online}
      answering={engineAnswers.answering.value}
      notes={engineAnswers.notes}
      answeredHere={engineAnswers.answeredHere.value}
      undoStates={undoStates}
      onAnswer={handleAnswer}
      onUndo={handleUndo}
      onUndoLatest={handleUndoLatest}
      initialItemKey={initialItemKey}
      singleKeys={singleKeys.on.value}
      runHref={runPath}
      navigate={navigate}
      announcement={announcement}
    />
  )
}
