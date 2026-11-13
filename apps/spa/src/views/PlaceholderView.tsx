import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { type PlaceholderPage, PlaceholderScreen } from "@ui/ringmaster-placeholder.tsx"
import { SCREEN_PATHS } from "@ui/progressive.tsx"
import { sessionState } from "../state/session.ts"

/**
 * Projects, Runs or Spend before its step builds it: the page's title and an honest empty state.
 * Operator only, like every engine page; anyone else goes to the app's home.
 */
export function PlaceholderView({ page }: { page: PlaceholderPage }) {
  const [, navigate] = useLocation()
  if (!canOpenAdmin(sessionState.value.user?.role)) {
    return <Redirect to={SCREEN_PATHS.home} replace />
  }
  return <PlaceholderScreen page={page} navigate={navigate} />
}
