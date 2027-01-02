import { useEffect, useLayoutEffect, useMemo } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { UnsavedGuard } from "@spy4x/preact-ui/unsaved-guard"
import { projectOf } from "@domain/engine"
import { savedWeight } from "@ui/priorities-draft.ts"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { PrioritiesScreen } from "@ui/priorities-screen.tsx"
import { useAppText } from "@ui/shell/i18n.ts"
import { SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineProjectsStore as projectsStore } from "../state/engine-projects.ts"
import { createPrioritiesPage, PRIORITIES_TOAST } from "../state/priorities-actions.ts"
import { dashboardScope } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { isSpaPath } from "./spa-paths.ts"

const network = createOnlineStatus()

/** A new Priorities page, wired to the app's toasts; Undo focuses the first weight. */
const openPrioritiesPage = () =>
  createPrioritiesPage({
    toast: (toast) => toasts.success(toast),
    focusList: () =>
      document.querySelector<HTMLElement>(`[data-e2e="priorities-list"] [role="spinbutton"]`)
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
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  useLayoutEffect(() => operator ? projectsStore.open() : undefined, [operator])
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
  // The server compares the complete membership-wide draft. Narrow only what is displayed.
  const visible = new Set(projectsStore.projects.value?.map((row) => row.name))
  const included = (name: string) => visible.has(name)
  const draft = page.draft.value
  const saved = page.saved.value
  const order = draft?.order.filter(included)
  const hiddenChanges = !!(saved && draft &&
    draft.order.some((name) => !included(name) && savedWeight(saved, draft, name) !== null))
  // As in issueScope, accept a different spelling only if every possible project is visible.
  // A renamed project's plans may be recorded under its current name.
  const unambiguous = new Set(
    projectsStore.projects.value?.flatMap((row) => [row.name, row.displayName ?? row.name])
      .map((name) => name.toLowerCase()),
  )
  for (const name of read?.order ?? []) {
    if (!included(name)) unambiguous.delete(name.toLowerCase())
  }
  const seesIssue = (ref: string) => {
    const name = projectOf(ref, ``, ``)
    return included(name) || unambiguous.has(name.toLowerCase())
  }
  return (
    <>
      <PrioritiesScreen
        scope={dashboardScope.value}
        saved={read && saved ? { ...saved, order: saved.order.filter(included) } : null}
        draft={read && draft && order ? { ...draft, order } : null}
        hiddenChanges={hiddenChanges}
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
        canEdit={canSteerEngine(role)}
        onWeight={page.setWeight}
        onWait={page.setWait}
        onDiscard={page.discard}
        onSave={() => void page.save()}
        displayNames={new Map(
          projectsStore.projects.value?.map((row) => [row.name, row.displayName ?? row.name]),
        )}
        plans={engine?.plans?.filter((plan) => seesIssue(`${plan.repo}#0`)).map((plan) => ({
          ...plan,
          order: plan.order.filter(seesIssue),
        }))}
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
