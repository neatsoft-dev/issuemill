/**
 * Project weights and the global wait share a draft. Only saved weights determine display order.
 * The newest planning results follow the form.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { IconChevronDown } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import { DashboardGroups, type DashboardScope } from "./dashboard-groups.tsx"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { SettingGroup, SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  issueUrl,
  MAX_WAIT_HOURS,
  MAX_WEIGHT,
  type PlanOrder,
  type Priorities,
  projectLabel,
} from "@domain/engine"
import { LINK, OfflineCopy, OfflinePage, ReadFailure, useWhen } from "./engine-parts.tsx"
import { useAppText } from "./shell/i18n.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type PrioritiesDraft, savedWeight, weightOf } from "./priorities-draft.ts"
import { type Navigate, PROJECT_NEW_PATH, runPath, ScreenForm } from "./shell/progressive.tsx"

/** The id of the offline line, shown instead of Save while offline. */
const PRIORITIES_OFFLINE_ID = `priorities-offline`

/** The id of a project's weight stepper. */
export const weightId = (name: string): string => `priorities-weight-${encodeURIComponent(name)}`

/** The ids of the longest wait's stepper and of its hint. */
export const WAIT_ID = `priorities-wait`
const WAIT_HINT_ID = `priorities-wait-hint`

export interface PrioritiesScreenProps {
  scope?: DashboardScope
  /** A changed weight is outside the list. Show the whole draft before saving it. */
  hiddenChanges?: boolean
  /** The priorities the page holds as saved, or `null` until the first read arrives. */
  saved: Priorities | null
  /** The draft over `saved`, or `null` until the first read arrives. */
  draft: PrioritiesDraft | null
  /** How many changes the draft holds over `saved`; 0 hides the footer. */
  unsaved: number
  /** Whether a save is on its way: the form is disabled and refuses a second submit. */
  pending: boolean
  /** Whether the last save met a change made elsewhere: the notice shows while the draft differs. */
  conflict: boolean
  /** Why the last save failed, other than a 409, or `null`. */
  message: string | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /** The read came from an older server, which carries no priorities: the page cannot edit them. */
  unsupported?: boolean
  /**
   * When the device's copy shown was taken (ISO): the page says it is a copy, online or not.
   * `null` or left out: what it shows is the server's answer, or nothing.
   */
  readAt?: string | null
  onRetry: () => void
  /** Whether the browser has a network; offline the page can still edit but not save. */
  online: boolean
  /** Only administrators may change weights or the global wait. */
  canEdit: boolean
  /** Sets `name`'s weight in the draft. */
  onWeight: (name: string, weight: number) => void
  /** Sets the longest wait in the draft, in hours, 0 for off. */
  onWait: (hours: number) => void
  onDiscard: () => void
  onSave: () => void
  /** Each repository's newest planning order; left out (an older server) shows no section. */
  plans?: PlanOrder[]
  navigate?: Navigate
}

/** The Priorities page; see the module's comment. */
export function PrioritiesScreen(props: PrioritiesScreenProps): JSX.Element {
  const { saved, draft, failure, unsaved, online, readAt = null } = props
  const t = useAppText()
  // A refusal is the server's no; an older server's read is no connection fault either, but
  // keeps the words it always had.
  const error = failure === `refused`
    ? t.t(`Priorities.readRefused`)
    : failure !== null || props.unsupported
    ? t.t(`Priorities.readError`)
    : null
  return (
    <Stack gap="lg">
      <PageHeader
        title={t.t(`Priorities.title`)}
        subtitle={<span class="block text-balance">{t.t(`Priorities.help`)}</span>}
        titleDataE2E="page-title"
      />
      <DashboardGroups {...props.scope} />
      {online
        ? null
        : (
          <p id={PRIORITIES_OFFLINE_ID} class="text-sm text-muted" data-e2e="priorities-offline">
            {props.canEdit ? t.t(`Priorities.offline`) : t.t(`GroupEditor.offline`)}
          </p>
        )}
      {readAt === null
        ? null
        : <OfflineCopy page={OfflinePage.Page} at={readAt} dataE2E="priorities-copy" />}
      {props.conflict && unsaved > 0
        ? (
          <Notice tone="warning" data-e2e="priorities-conflict">
            {t.t(`Priorities.conflict`)}
          </Notice>
        )
        : null}
      {saved === null || draft === null
        ? (error !== null ? <ReadError message={error} onRetry={props.onRetry} /> : <Loading />)
        : props.hiddenChanges
        ? (
          <Notice tone="warning" data-e2e="priorities-hidden">
            <div class="flex flex-wrap items-center gap-2">
              {t.t(`Priorities.unsaved`, { count: unsaved })}
              {props.scope?.allGroups && !props.scope.allGroups.pressed &&
                (
                  <Button
                    variant="secondary"
                    class={TOUCH_HEIGHT}
                    onClick={props.scope.allGroups.onToggle}
                  >
                    {t.t(`Now.allGroups`)}
                  </Button>
                )}
              <Button
                variant="secondary"
                class={TOUCH_HEIGHT}
                onClick={props.onDiscard}
                disabled={props.pending}
              >
                {t.t(`Priorities.discard`)}
              </Button>
            </div>
          </Notice>
        )
        : (
          <>
            {/* Over a list already shown, as Limits does: a copy's notice or offline says why. */}
            {error !== null && readAt === null && online
              ? <ReadError message={error} onRetry={props.onRetry} />
              : null}
            {draft.order.length === 0
              ? <Empty navigate={props.navigate} canEdit={props.canEdit} />
              : (
                <>
                  <PrioritiesForm {...props} saved={saved} draft={draft} />
                  {props.plans === undefined
                    ? null
                    : <Plans plans={props.plans} navigate={props.navigate} />}
                </>
              )}
          </>
        )}
    </Stack>
  )
}

/** The list and, while the draft differs, the footer with Discard and Save. */
function PrioritiesForm(
  props: PrioritiesScreenProps & { saved: Priorities; draft: PrioritiesDraft },
): JSX.Element {
  const { saved, draft, unsaved, pending, online, canEdit } = props
  const t = useAppText()
  const items = draft.order.toSorted((a, b) =>
    weightOf(saved.weights, b) - weightOf(saved.weights, a)
  )
  const root = useRef<HTMLDivElement>(null)
  const lastEdit = useRef<string | null>(null)
  // Save and Discard remove the focused button. Follow the edited field to its new row.
  useLayoutEffect(() => {
    if (unsaved === 0 && lastEdit.current) {
      root.current?.querySelector<HTMLElement>(`[id="${lastEdit.current}"]`)?.focus()
      lastEdit.current = null
    }
  }, [unsaved])
  return (
    <div ref={root}>
      <ScreenForm pending={pending} onSubmit={props.onSave}>
        <Stack gap="md">
          <Card class="overflow-hidden" data-e2e="priorities-list">
            <ul class="divide-y divide-subtle">
              {items.map((name) => {
                const label = projectLabel(name)
                const was = savedWeight(saved, draft, name)
                const weight = weightOf(draft.weights, name)
                const spareId = weight === 0 ? `spare-${weightId(name)}` : undefined
                return (
                  <li
                    key={name}
                    class="flex min-h-14 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-6"
                    data-e2e="priorities-row"
                  >
                    <span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span class="wrap-anywhere font-medium" data-e2e="priorities-name">
                        <bdi translate={false}>{label}</bdi>
                      </span>
                      {spareId && (
                        <span class="text-sm text-muted" id={spareId}>
                          {t.t(`Priorities.spare`)}
                        </span>
                      )}
                      {was === null
                        ? null
                        : (
                          <span class="text-xs text-muted" data-e2e="priorities-was">
                            {t.t(`Priorities.weightWas`, { weight: was })}
                          </span>
                        )}
                    </span>
                    <div class="flex shrink-0 items-center justify-between gap-3">
                      <span class="text-sm text-muted" aria-hidden={canEdit}>
                        {t.t(`Priorities.weight`)}
                      </span>
                      {canEdit
                        ? (
                          <NumberStepper
                            id={weightId(name)}
                            value={weight}
                            onChange={(next) => {
                              lastEdit.current = weightId(name)
                              props.onWeight(name, next)
                            }}
                            max={MAX_WEIGHT}
                            aria-describedby={spareId}
                            disabled={pending}
                            label={t.t(`Priorities.weightLabel`, { name: label })}
                          />
                        )
                        : <span class="tabular-nums">{weight}</span>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </Card>
          <Sharing
            draft={draft}
            pending={pending}
            canEdit={canEdit}
            onWait={(hours) => {
              lastEdit.current = WAIT_ID
              props.onWait(hours)
            }}
          />
          {!canEdit || unsaved === 0 ? null : (
            <div
              class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end"
              data-e2e="priorities-footer"
            >
              <p
                class="text-sm text-muted sm:me-auto"
                aria-live="polite"
                data-e2e="priorities-unsaved"
              >
                {t.t(`Priorities.unsaved`, { count: unsaved })}
              </p>
              <Button
                type="button"
                variant="secondary"
                class={`${TOUCH_HEIGHT} w-full sm:w-auto`}
                onClick={props.onDiscard}
                data-e2e="priorities-discard"
              >
                {t.t(`Priorities.discard`)}
              </Button>
              {online
                ? (
                  <Button
                    type="submit"
                    class={`${TOUCH_HEIGHT} w-full sm:w-auto`}
                    data-e2e="priorities-save"
                  >
                    {pending ? t.t(`Priorities.saving`) : t.t(`Priorities.save`)}
                  </Button>
                )
                : null}
            </div>
          )}
          {props.message === null
            ? null
            : (
              <p role="alert" class="text-sm text-danger" data-e2e="priorities-error">
                {props.message}
              </p>
            )}
        </Stack>
      </ScreenForm>
    </div>
  )
}

/**
 * The longest wait, a group of its own after the projects' card, with a hint that says what the
 * value chosen does. A pending save disables the stepper itself: it is a `div`, which the form's
 * disabled fieldset does not reach.
 */
function Sharing(
  { draft, pending, canEdit, onWait }: {
    canEdit: boolean
    draft: PrioritiesDraft
    pending: boolean
    onWait: (hours: number) => void
  },
): JSX.Element {
  const t = useAppText()
  return (
    <SettingGroup title={t.t(`Priorities.sharing`)} dataE2E="priorities-sharing">
      <SettingList>
        <SettingRow
          stack
          label={t.t(`Priorities.wait`)}
          value={
            <span class="block text-pretty" id={WAIT_HINT_ID} data-e2e="priorities-wait-hint">
              {draft.waitHours === 0
                ? t.t(`Priorities.waitOffHint`)
                : t.t(`Priorities.waitHint`, { count: draft.waitHours })}
            </span>
          }
          action={canEdit
            ? (
              <NumberStepper
                id={WAIT_ID}
                value={draft.waitHours}
                onChange={onWait}
                max={MAX_WAIT_HOURS}
                largeStep={6}
                zeroLabel={t.t(`Priorities.waitOff`)}
                disabled={pending}
                label={t.t(`Priorities.wait`)}
                aria-describedby={WAIT_HINT_ID}
              />
            )
            : undefined}
          dataE2E="priorities-wait-row"
        />
      </SettingList>
    </SettingGroup>
  )
}

/**
 * Each repository's newest planning order, one closed disclosure per repository: its name, issue
 * count and end in the summary; inside, a link to the run and its issues in order, each linked to
 * GitHub. With none, one line says so.
 */
function Plans({ plans, navigate }: { plans: PlanOrder[]; navigate?: Navigate }): JSX.Element {
  const when = useWhen()
  const t = useAppText()
  return (
    <Section
      title={t.t(`Priorities.plansTitle`)}
      description={t.t(`Priorities.plansHelp`)}
      data-e2e="priorities-plans"
    >
      {plans.length === 0
        ? <p class="text-sm text-muted">{t.t(`Priorities.plansNone`)}</p>
        : (
          <Card class="divide-y divide-subtle overflow-hidden">
            {plans.map((plan) => (
              <details key={plan.runId} class="group/plan" data-e2e="priorities-plan">
                {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
                <summary
                  class={`${TOUCH_HEIGHT} flex cursor-pointer items-center gap-2 px-4 py-3 sm:px-6 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus`}
                >
                  <span class="min-w-0 flex-1 wrap-anywhere">
                    <bdi class="font-medium" translate={false}>{plan.repo}</bdi>
                    {` · ${t.t(`Priorities.planIssues`, { count: plan.order.length })} · `}
                    <time class="whitespace-nowrap text-muted" dateTime={plan.endedAt}>
                      {when(plan.endedAt)}
                    </time>
                  </span>
                  <IconChevronDown
                    aria-hidden="true"
                    class="size-4 shrink-0 transition-transform group-open/plan:rotate-180"
                  />
                </summary>
                <div class="flex flex-col gap-2 px-4 pb-4 sm:px-6">
                  <Link
                    class={`${LINK} ${TOUCH_HEIGHT} inline-flex w-fit items-center`}
                    href={runPath(plan.runId)}
                    navigate={navigate}
                  >
                    {t.t(`Priorities.openRun`)}
                  </Link>
                  <ol class="list-decimal ps-6 text-sm leading-6 marker:text-muted">
                    {plan.order.map((ref) => (
                      <li key={ref}>
                        <a
                          class={`${LINK} ${TOUCH_HEIGHT} inline-flex max-w-full items-center wrap-anywhere`}
                          href={issueUrl(ref) ?? undefined}
                          translate={false}
                        >
                          {ref}
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              </details>
            ))}
          </Card>
        )}
    </Section>
  )
}

/** No project registered yet: how to add the first one. */
function Empty({ navigate, canEdit }: { navigate?: Navigate; canEdit: boolean }): JSX.Element {
  const t = useAppText()
  return (
    <Card data-e2e="priorities-empty">
      <EmptyState
        inset
        title={t.t(`Priorities.emptyTitle`)}
        description={canEdit ? t.t(`Priorities.emptyBody`) : undefined}
        headingLevel={2}
        action={canEdit
          ? (
            <Link
              class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
              href={PROJECT_NEW_PATH}
              navigate={navigate}
            >
              {t.t(`Now.addProject`)}
            </Link>
          )
          : undefined}
      />
    </Card>
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeleton rows. */
function Loading(): JSX.Element {
  const t = useAppText()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={t.t(`Priorities.loading`)} data-e2e="priorities-loading">
      {shown ? <LoadingSkeleton rows={4} /> : null}
    </div>
  )
}

/** The read failed: why, and Try again, as Limits shows it. */
function ReadError(
  { message, onRetry }: { message: string; onRetry: () => void },
): JSX.Element {
  const t = useAppText()
  return (
    <ReadFailure
      message={message}
      onRetry={onRetry}
      retryLabel={t.t(`Now.retry`)}
      dataE2E="priorities-read-error"
    />
  )
}
