import { useEffect, useMemo } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { UnsavedGuard } from "@spy4x/preact-ui/unsaved-guard"
import { canOpenAdmin } from "@domain/identity"
import { PrioritiesScreen } from "@ui/priorities-screen.tsx"
import { useAppText } from "@ui/i18n.ts"
import { SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineProjectsStore as projectsStore } from "../state/engine-projects.ts"
import { createPrioritiesPage, PRIORITIES_TOAST } from "../state/priorities-actions.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { isSpaPath } from "./spa-paths.ts"

const network = createOnlineStatus()

/** A new Priorities page, wired to the app's toasts; Undo focuses the first row's handle. */
const openPrioritiesPage = () =>
  createPrioritiesPage({
    toast: (toast) => toasts.success(toast),
    focusList: () =>
      document.querySelector<HTMLElement>(`[data-e2e="priorities-list"] [data-sortable-handle]`)
        ?.focus(),
  })

/**
 * Wires `/priorities` to the projects read (the store Limits and Projects share), read while the
 * page is open and again on every hint that the engine changed. Each read reaches the page's
 * state, which takes it only while the draft is clean ({@link createPrioritiesPage}). The page's
 * state is its own, made when it opens and disposed when it closes. `UnsavedGuard` asks before a
 * link leaves a draft behind. A person below operator goes to the app's home.
 */
export function PrioritiesView() {
  const [, navigate] = useLocation()
  const t = useAppText()
  const operator = canOpenAdmin(sessionState.value.user?.role)
  useEffect(() => operator ? projectsStore.open() : undefined, [operator])
  useEffect(() => network.watch(), [])
  const page = useMemo(openPrioritiesPage, [])
  useEffect(() => () => {
    page.dispose()
    toasts.remove(PRIORITIES_TOAST)
  }, [page])
  const engine = projectsStore.engine.value
  const read = engine?.priorities
  useEffect(() => page.read(read), [page, read])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <>
      <PrioritiesScreen
        saved={page.saved.value}
        draft={page.draft.value}
        unsaved={page.unsaved.value}
        pending={page.pending.value}
        conflict={page.conflict.value}
        message={page.message.value}
        failure={projectsStore.failure.value}
        // A read from an older server carries no priorities: the page cannot edit what it cannot read.
        unsupported={engine !== null && read === undefined}
        readAt={projectsStore.readAt.value}
        onRetry={() => void projectsStore.refresh()}
        online={network.online.value}
        onMove={page.move}
        onFocus={page.setFocus}
        onWeight={page.setWeight}
        onMode={page.setMode}
        onWait={page.setWait}
        onDiscard={page.discard}
        onSave={() => void page.save()}
        plans={engine?.plans}
        navigate={navigate}
      />
      <UnsavedGuard
        when={page.unsaved.value > 0}
        owns={(url) => isSpaPath(url.pathname)}
        navigate={navigate}
        labels={{ message: t.t(`Priorities.leaveMessage`) }}
        onDiscard={page.discard}
      />
    </>
  )
}
