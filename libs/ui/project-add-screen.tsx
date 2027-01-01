import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { Input } from "@spy4x/preact-ui/input"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { type Navigate, projectPath, RINGMASTER_PATHS, ScreenForm } from "./shell/progressive.tsx"
import type { Provider } from "@domain/engine"
import { AccountLabel } from "./account-label.tsx"
import { ReadFailure } from "./engine-parts.tsx"
import { FORM_WIDTH } from "./notes/tag-editor-screen.tsx"
import {
  ACCOUNT_ERRORS,
  accountsFailedMessage,
  FIELD_ERRORS,
  PROJECT_ADD_TEXT as TEXT,
  type ProjectAddError,
  projectAddMessage,
} from "./project-add-text.ts"

export interface ProjectAddScreenProps {
  /** The repository name as typed. */
  value: string
  onValueChange: (value: string) => void
  /** The accounts the host has a sign-in for, by name; `null` while they are read. */
  accounts?: readonly string[] | null
  /**
   * Why the accounts were not read, while `accounts` is `null`: the server refused, or it could
   * not be reached; `null` or absent for none. With `offline`, unreachable says the device is.
   */
  accountsFailure?: `refused` | `unreachable` | null
  /** Reads the accounts again, after `accountsFailure`. */
  onAccountsRetry?: () => void
  /** Each offered account's group by name; an account absent shows no group. */
  groupOf?: Readonly<Record<string, string>>
  /** Each offered account's coding agent by name; an account absent shows none. */
  agents?: Readonly<Record<string, Provider>>
  /** The account picked, or `` for none yet. */
  account?: string
  onAccountChange?: (account: string) => void
  /** Why the name was refused, or why the add did not go through; `null` for none. */
  error: ProjectAddError | null
  /**
   * How many submits were refused so far. Each one moves focus to the name field when the field
   * owns the error, so a second refusal of the same name lands there too.
   */
  refusals: number
  /** An add is in flight. */
  pending: boolean
  /** The device has no network: adding needs one, which the page says above the form. */
  offline?: boolean
  onAdd: () => void
  navigate?: Navigate
}

/**
 * `/projects/new`: registers a repository of the owner's as a project, at lead limit 0. One field,
 * the repository name, checked as it is typed; refusals are tied to the field and take focus there.
 * Then the account its runs sign in as, one chip per account the host has a sign-in for;
 * none is picked for the owner unless the host has only one. A refusal for the account shows under
 * the chips until a chip is picked; once the accounts arrive after Try again, focus goes to a chip.
 */
export function ProjectAddScreen(props: ProjectAddScreenProps): JSX.Element {
  const { value, onValueChange, error, refusals, pending, offline = false, onAdd, navigate } = props
  const { accounts = null, accountsFailure = null, account = ``, onAccountChange } = props
  const { groupOf = {}, agents = {} } = props
  const box = useRef<HTMLDivElement>(null)
  const chips = (accounts?.length ?? 0) > 0
  // The refusal a chip was picked after: its account error goes at once, and the next refusal,
  // a new count, shows one again.
  const [pickedAfter, setPickedAfter] = useState(-1)
  const fieldError = error && FIELD_ERRORS.includes(error.kind) ? projectAddMessage(error) : null
  const forChips = error !== null && chips && ACCOUNT_ERRORS.includes(error.kind)
  const accountError = forChips && pickedAfter !== refusals ? projectAddMessage(error) : null
  const formError = error && !fieldError && !forChips ? projectAddMessage(error) : null
  // The last refusal whose focus went to the field or a chip. An account refused before the chips
  // are drawn shows under the form first; once they are drawn, it moves there and so does focus.
  const placed = useRef(0)
  useEffect(() => {
    if (refusals === placed.current) return
    if (fieldError) box.current?.querySelector<HTMLElement>(`input`)?.focus()
    else if (accountError) {
      const picks = box.current?.querySelectorAll<HTMLInputElement>(`input[name=account]`)
      const checked = [...(picks ?? [])].find((pick) => pick.checked)
      ;(checked ?? picks?.[0])?.focus()
    } else return
    placed.current = refusals
  }, [refusals, accountError !== null])
  // Set by Try again: once the accounts arrive, focus goes to the checked chip or the first one,
  // where the button that just left was. The first read moves nothing, nor does a list with no
  // account, whose notice has no control to take focus.
  const retried = useRef(false)
  const read = accounts !== null
  useEffect(() => {
    if (!read || !retried.current) return
    retried.current = false
    if (!chips) return
    const picks = box.current?.querySelectorAll<HTMLInputElement>(`input[name=account]`)
    const checked = [...(picks ?? [])].find((pick) => pick.checked)
    ;(checked ?? picks?.[0])?.focus()
  }, [read])

  return (
    <Stack gap="xl">
      <PageHeader
        title={TEXT.title}
        titleDataE2E="page-title"
        back={{ href: RINGMASTER_PATHS.projects, label: TEXT.back }}
        navigate={navigate}
      />
      {offline && (
        <div data-e2e="project-add-offline" class={FORM_WIDTH}>
          <Notice title={TEXT.offlineTitle}>{TEXT.offline}</Notice>
        </div>
      )}
      <ScreenForm pending={pending} onSubmit={onAdd}>
        <div ref={box} class={FORM_WIDTH}>
          <Stack>
            <Field id="project-add-name" label={TEXT.label} hint={TEXT.hint} error={fieldError}>
              <Input
                data-e2e="project-add-name"
                name="name"
                autocomplete="off"
                autocapitalize="none"
                spellcheck={false}
                placeholder={TEXT.placeholder}
                value={value}
                onInput={(e) => onValueChange(e.currentTarget.value)}
              />
            </Field>
            {accounts === null && accountsFailure !== null
              ? (
                <ReadFailure
                  message={accountsFailedMessage(accountsFailure, offline)}
                  dataE2E="project-add-accounts-error"
                  retryDataE2E="project-add-accounts-retry"
                  onRetry={() => {
                    retried.current = true
                    props.onAccountsRetry?.()
                  }}
                  retryLabel={TEXT.retry}
                />
              )
              : accounts === null
              ? <p class="text-sm text-muted">{TEXT.accountsLoading}</p>
              : accounts.length === 0
              ? <Notice tone="warning" title={TEXT.account}>{TEXT.noAccounts}</Notice>
              : (
                <div class="flex flex-col gap-1" data-e2e="project-add-account">
                  <RadioChips
                    legend={TEXT.account}
                    name="account"
                    value={account}
                    onChange={(next) => {
                      setPickedAfter(refusals)
                      onAccountChange?.(next)
                    }}
                    options={accounts.map((name) => ({
                      value: name,
                      label: (
                        <AccountLabel
                          name={name}
                          agent={agents[name]}
                          group={groupOf[name]}
                        />
                      ),
                      inputAttributes: {
                        "aria-describedby": accountError
                          ? "project-add-account-hint project-add-account-error"
                          : "project-add-account-hint",
                        "data-e2e": `project-add-account-${name}`,
                      },
                    }))}
                  />
                  <p id="project-add-account-hint" class="text-sm text-muted">
                    {Object.keys(groupOf).length > 0
                      ? `${TEXT.accountHint} ${TEXT.groupHint}`
                      : TEXT.accountHint}
                  </p>
                  <div id="project-add-account-error">
                    <ErrorState message={accountError} dataE2E="project-add-error" />
                  </div>
                </div>
              )}
            <ErrorState
              focusOnAppear
              message={formError}
              dataE2E="project-add-error"
              class="wrap-anywhere"
            />
            {(error?.kind === `added` || error?.kind === `unknown`) && (
              <Link
                href={error.kind === `added` ? projectPath(error.name) : RINGMASTER_PATHS.projects}
                navigate={navigate}
                class="pc-link inline-flex min-h-11 items-center self-center text-center font-medium wrap-anywhere sm:min-h-9"
                data-e2e="project-add-error-link"
              >
                {error.kind === `added` ? TEXT.openProject(error.name) : TEXT.openProjects}
              </Link>
            )}
            {
              // On a phone the primary button is on top at full width, Cancel under it; from `sm`
              // up they are a row at the right, the primary button last.
            }
            <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                href={RINGMASTER_PATHS.projects}
                navigate={navigate}
                variant="ghost"
                class={`w-full sm:w-auto ${TOUCH_HEIGHT}`}
                data-e2e="project-add-cancel"
              >
                {TEXT.cancel}
              </Button>
              <Button
                type="submit"
                class={`w-full sm:w-auto ${TOUCH_HEIGHT}`}
                data-e2e="project-add-submit"
                busy={pending}
                busyLabel={TEXT.submitting}
              >
                {TEXT.submit}
              </Button>
            </div>
          </Stack>
        </div>
      </ScreenForm>
    </Stack>
  )
}
