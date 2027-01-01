import { useEffect, useRef, useState } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { debounce } from "@spy4x/platform/universal/async"
import { type ProjectCheck, RepositoryName } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import { projectPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { ProjectAddScreen } from "@ui/project-add-screen.tsx"
import {
  projectAddedMessage,
  type ProjectAddError,
  projectAddMessage,
} from "@ui/project-add-text.ts"
import { RealtimeRequestError } from "@spy4x/realtime"
import { isUnknownOutcome } from "@spy4x/realtime/calls"
import { callCommand } from "../modules.ts"
import { apiFetch } from "../state/api.ts"
import { ENGINE_PROJECTS_PATH, engineProjectsStore } from "../state/engine-projects.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"

const network = createOnlineStatus()

/** The as-you-type check of one name (`apps/api/routes/engine.ts`); the add is a command. */
const checkPath = (name: string) => `${ENGINE_PROJECTS_PATH}/${encodeURIComponent(name)}/check`

/** What the API's refusals of an add mean on the page. */
const REFUSALS: Record<string, ProjectAddError[`kind`]> = {
  PROJECT_NAME_INVALID: `invalid`,
  PROJECT_EXISTS: `exists`,
  PROJECT_NO_CHECKOUT: `no_checkout`,
  ACCOUNT_INVALID: `no_account`,
  ACCOUNT_NOT_SIGNED_IN: `not_signed_in`,
  ACCOUNT_NO_GROUP: `no_group`,
}

/** What "Add project" calls, swapped in tests. */
export const addProjectCalls = {
  request: (name: string, account: string) => callCommand(`engine.project.add`, { name, account }),
}

/**
 * Wires `/projects/new`, operator only like every engine page. A name that is not a repository
 * name is refused at once as it is typed; a valid one is checked with the API once typing pauses,
 * which says when it is a project already. A missing checkout is said only on submit. After an add
 * a toast says the lead starts nothing there yet, and a person still on this page lands on the
 * project's page, whose heading the route announcer focuses. When the add's answer doesn't arrive,
 * the check says whether the name is a project now. A person who left before an add failed reads why
 * in a toast. The accounts on offer are the signed-in ones of the
 * person's groups, from the Projects read; the owner picks one, unless there is only one. Open dashboards refresh through the engine change hint
 * the add sends.
 */
export function ProjectAddView() {
  const [, navigate] = useLocation()
  const [value, setValue] = useState(``)
  const [error, setError] = useState<ProjectAddError | null>(null)
  const [refusals, setRefusals] = useState(0)
  const [pending, setPending] = useState(false)
  const [picked, setPicked] = useState(``)
  useEffect(() => network.watch(), [])
  // A first read for all groups would drop the focused radio when the selected group arrives.
  const selectionKnown = selectionStore.known.value
  useEffect(() => selectionKnown ? engineProjectsStore.open() : undefined, [selectionKnown])
  // The name typed now: an answer to the check of an older one is dropped.
  const current = useRef(``)
  const [check] = useState(() =>
    debounce(async (name: string) => {
      const result = await apiFetch<{ name: string; state: ProjectCheck }>(checkPath(name))
      if (current.current !== name) return
      if (result.ok && result.data.state === `exists`) setError({ kind: `exists`, name })
    })
  )
  // Whether this view is still shown when an add's answer arrives.
  const mounted = useRef(true)
  useEffect(() => () => {
    mounted.current = false
    check.cancel()
  }, [])

  if (!canOpenAdmin(sessionState.value.user?.role)) {
    return <Redirect to={SCREEN_PATHS.home} replace />
  }
  const offline = !network.online.value
  const read = engineProjectsStore.projects.value !== null
  // The signed-in accounts of the person's groups: a project runs only on its own group's.
  const groups = engineProjectsStore.groups.value
  const groupOf = Object.fromEntries(
    groups.flatMap((group) => group.accounts.map((name) => [name, group.name])),
  )
  const agents = Object.fromEntries(groups.flatMap((group) => Object.entries(group.agents ?? {})))
  const accounts = read ? Object.keys(groupOf).sort() : null
  const account = picked || (accounts?.length === 1 ? accounts[0] : ``)

  const refuse = (refusal: ProjectAddError) => {
    setError(refusal)
    setRefusals((count) => count + 1)
  }

  const change = (typed: string) => {
    setValue(typed)
    const name = typed.trim()
    current.current = name
    check.cancel()
    if (name === ``) return setError(null)
    if (typeof RepositoryName(name) !== `string`) return setError({ kind: `invalid`, name })
    setError(null)
    if (!offline) check(name)
  }

  const add = async () => {
    const name = value.trim()
    check.cancel()
    if (typeof RepositoryName(name) !== `string`) return refuse({ kind: `invalid`, name })
    if (offline) return refuse({ kind: `offline`, name })
    if (account === ``) return refuse({ kind: `no_account`, name })
    // A check of the typed name still on its way is older than the add's answer: drop it.
    current.current = ``
    setPending(true)
    let failure: ProjectAddError[`kind`] | null = null
    try {
      await addProjectCalls.request(name, account)
    } catch (cause) {
      if (isUnknownOutcome(cause)) {
        // `free` proves nothing, as the add may still be running. The read has its own timeout.
        const result = await apiFetch<{ state: ProjectCheck }>(checkPath(name)).catch(() => null)
        failure = result?.ok && result.data?.state === `exists` ? `added` : `unknown`
      } else {
        const reason = cause instanceof RealtimeRequestError ? cause.reason : undefined
        failure = REFUSALS[reason ?? ``] ?? `failed`
      }
    }
    setPending(false)
    if (failure === null) {
      toasts.success({ body: projectAddedMessage(name), dataE2E: `project-added` })
      if (mounted.current) navigate(projectPath(name))
    } else if (mounted.current) {
      refuse({ kind: failure, name })
    } else {
      const body = projectAddMessage({ kind: failure, name })
      toasts[failure === `added` ? `success` : `error`]({ body, dataE2E: `project-add-toast` })
    }
  }

  return (
    <ProjectAddScreen
      value={value}
      onValueChange={change}
      accounts={accounts}
      groupOf={groupOf}
      agents={agents}
      accountsFailure={read ? null : engineProjectsStore.failure.value}
      onAccountsRetry={() => void engineProjectsStore.refresh()}
      account={account}
      onAccountChange={setPicked}
      error={error}
      refusals={refusals}
      pending={pending}
      offline={offline}
      onAdd={() => void add()}
      navigate={navigate}
    />
  )
}
