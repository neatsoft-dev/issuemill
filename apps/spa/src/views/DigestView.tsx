import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { DigestScreen } from "@ui/digests-screen.tsx"
import { digestPath, RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { digestStore as store } from "../state/engine-digests.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/digests/:id` to the digest page store: the digest is read when its page opens. A person
 * below operator goes to the app's home.
 */
export function DigestView({ id }: { id: string }) {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => {
    if (!operator) return
    void store.open(id)
    return store.reset
  }, [operator, id])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <DigestScreen
      digest={store.digest.value?.id === id ? store.digest.value : null}
      readAt={store.readAt.value}
      error={store.error.value}
      missing={store.missing.value === id ? id : null}
      onRetry={() => void store.refresh()}
      listHref={RINGMASTER_PATHS.digests}
      digestHref={digestPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
