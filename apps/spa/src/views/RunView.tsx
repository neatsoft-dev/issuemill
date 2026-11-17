import { signal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { EngineRunScreen } from "@ui/engine-run-screen.tsx"
import { runIssueHref, runPrHref } from "@ui/engine-run-text.ts"
import { RINGMASTER_PATHS, runPath, SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineRunStore } from "../state/engine-run.ts"
import { sessionState } from "../state/session.ts"

/**
 * A run's page's palette commands while it is open: open its pull request or its issue, and
 * follow or pause its timeline while it runs. `null` on every other page and until the run loads.
 */
export const runPageActions = signal<
  {
    pr: string | null
    issue: string | null
    live: boolean
    toggleFollowing(): void
  } | null
>(null)

/** Whether the open run's live timeline follows new entries; the page and `.` both change it. */
const following = signal(true)

/**
 * Wires `/runs/:id`, one run of the old engine, to the run store. The store reads while this page
 * is open, and again on every hint that the mirror changed the old engine's tables, so the status,
 * the activity line, the cost and the timeline follow the run. A person below operator goes to the
 * app's home.
 */
export function RunView({ id }: { id: string }) {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => operator ? engineRunStore.open(id) : undefined, [operator, id])
  // Another run's page starts by following its timeline.
  useEffect(() => void (following.value = true), [id])
  const run = engineRunStore.run.value
  const pr = run ? runPrHref(run) : null
  const issue = run ? runIssueHref(run) : null
  const live = run?.status === `running`
  useEffect(() => {
    runPageActions.value = run
      ? { pr, issue, live, toggleFollowing: () => following.value = !following.peek() }
      : null
  }, [run !== null, pr, issue, live])
  useEffect(() => () => runPageActions.value = null, [])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <EngineRunScreen
      run={run}
      error={engineRunStore.error.value}
      missing={engineRunStore.missing.value}
      onRetry={() => void engineRunStore.refresh()}
      overviewHref={RINGMASTER_PATHS.now}
      runHref={runPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      following={following.value}
      onFollowingChange={(next) => following.value = next}
    />
  )
}
