/**
 * All groups (spy4x/ringmaster#442): one glance across every group the person sees, read only. The
 * subtitle says how many accounts are held, or that nothing is. Then one section per group in
 * the API's order: its spend today against its daily limit and any group hold, once, then one row
 * per account by name with any account hold and its today and 7-day lines. An administrator also
 * gets "No group" last. A whole row is one link that opens Limits with that group chosen; `j` and
 * `k` move through every row and Enter opens the highlighted one.
 *
 * @module
 */
import type { JSX } from "preact"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { SettingGroup } from "@spy4x/preact-ui/setting-row"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { type AccountUsage, type GroupLimit, type GroupRef, reachedLimit } from "@domain/engine"
import { ALL_GROUPS_TEXT as T } from "./all-groups-text.ts"
import { INLINE_ROW_LINK, OfflineCopy, OfflinePage, SpentToday } from "./engine-parts.tsx"
import { CursorRowBox, ROW } from "./engine-rows.tsx"
import { AccountStatsLines, Loading, ReadError } from "./limits-screen.tsx"
import { LIMITS_TEXT as L } from "./limits-text.ts"
import { dayAwareTime } from "./now-text.ts"
import { RINGMASTER_PATHS } from "./shell/progressive.tsx"

/** What the page shows, from one unscoped read of the projects list. */
export interface AllGroupsRead {
  /** Every group in the person's scope, by name, with an account or not. */
  groups: readonly GroupRef[]
  /** The daily limit and spend today of each group that owns an account. */
  groupLimits: readonly GroupLimit[]
  /** Every account in scope; those of no group only for an administrator. */
  accounts: readonly AccountUsage[]
}

export interface AllGroupsScreenProps {
  /** The last read, or `null` while none has arrived. */
  read: AllGroupsRead | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  onRetry: () => void
  /** Whether the browser has a network; offline with nothing read, the page says so. */
  online: boolean
  /**
   * When the device's copy shown was taken (ISO): the page says it is a copy, online or not, and
   * gives no verdict. `null`: the read shown is the server's answer, or none.
   */
  readAt: string | null
  /** Opens Limits with `group` chosen (`null`: an account of no group, Limits as it is). */
  onOpen: (group: string | null) => void
  /** The clock used for relative pause end times. Default: the device's. */
  now?: () => Date
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** Why group `limit` starts nothing now: its limit is unset or reached; `null` when it runs. */
function groupHold(limit: GroupLimit | undefined): string | null {
  if (limit === undefined) return null
  if (limit.limitUsd === 0) return L.groupLimitUnset
  return reachedLimit(limit.todayMicros, limit.limitUsd) ? L.groupLimitAt : null
}

/**
 * How many accounts of `read` are held, and of how many: an account is held when it has no
 * sign-in, an owner pause or a usage refusal holds it, or its group is at its limit or has none
 * set.
 */
export function heldAccounts(read: AllGroupsRead): { held: number; total: number } {
  const held =
    read.accounts.filter((account) =>
      !account.signedIn || account.pause != null || account.hold !== null ||
      (account.group !== null &&
        groupHold(read.groupLimits.find((limit) => limit.id === account.group?.id)) !== null)
    ).length
  return { held, total: read.accounts.length }
}

/** One section of the page: a group, or `null` for the accounts of no group, with its accounts. */
interface Section {
  group: GroupRef | null
  accounts: AccountUsage[]
}

const byName = (a: AccountUsage, b: AccountUsage) => a.name.localeCompare(b.name)

/** Every group in the API's order with its accounts by name, then "No group" when it has any. */
export function sections(read: AllGroupsRead): Section[] {
  const list: Section[] = read.groups.map((group) => ({
    group,
    accounts: read.accounts.filter((account) => account.group?.id === group.id).sort(byName),
  }))
  const none = read.accounts.filter((account) => account.group === null).sort(byName)
  return none.length > 0 ? [...list, { group: null, accounts: none }] : list
}

/** The All groups page; see the module's comment. */
export function AllGroupsScreen(props: AllGroupsScreenProps): JSX.Element {
  const { read, failure, online, readAt, onOpen, singleKeys = true } = props
  const list = read ? sections(read) : []
  const rows = list.flatMap((section) => section.accounts)
  const cursor = useRowCursor({
    count: rows.length,
    rowKeys: rows.map((account) => account.name),
    onOpen: (index) => onOpen(rows[index].group?.id ?? null),
    enabled: singleKeys,
  })
  // The verdict only over the server's whole answer: never while loading, after a failure,
  // offline, or over the device's copy, whose numbers may be old.
  const live = failure === null && readAt === null && online
  const verdict = read !== null && live && read.accounts.length > 0 ? heldAccounts(read) : null
  const readError = failure === null ? null : (
    <ReadError message={failure === `refused` ? T.refused : T.error} onRetry={props.onRetry} />
  )
  // Over a read shown: the notice that it is the device's copy, else the last read's failure.
  const problem = readAt !== null
    ? <OfflineCopy page={OfflinePage.Groups} at={readAt} dataE2E="all-groups-offline" />
    : readError
  let body: JSX.Element
  if (read === null) {
    body = !online
      ? <p class="text-sm text-muted" data-e2e="all-groups-offline-empty">{T.offlineEmpty}</p>
      : readError ?? <Loading rows={4} label={T.loading} />
  } else if (list.length === 0) {
    body = (
      <>
        {problem}
        <div data-e2e="all-groups-no-group">
          <EmptyState title={T.inNoGroupTitle} headingLevel={2} description={T.inNoGroupBody} />
        </div>
      </>
    )
  } else {
    // Each section's first row in the cursor's order: the rows of every section before it.
    let first = 0
    const firsts = list.map((section) =>
      (first += section.accounts.length) - section.accounts.length
    )
    body = (
      <>
        {problem}
        {list.map((section, i) => (
          <GroupSection
            key={section.group?.id ?? `none`}
            section={section}
            limits={read.groupLimits}
            first={firsts[i]}
            cursor={cursor}
            now={props.now ?? (() => new Date())}
            onOpen={onOpen}
          />
        ))}
      </>
    )
  }
  return (
    <Stack gap="lg">
      <PageHeader
        title={T.title}
        subtitle={verdict ? T.held(verdict.held, verdict.total) : undefined}
        titleDataE2E="page-title"
        subtitleDataE2E="all-groups-verdict"
      />
      {body}
    </Stack>
  )
}

/** One group's section: its spend and hold, then its accounts or how to add the first one. */
function GroupSection(
  { section, limits, first, cursor, now, onOpen }: {
    section: Section
    limits: readonly GroupLimit[]
    first: number
    cursor: ReturnType<typeof useRowCursor>
    now: () => Date
    onOpen: (group: string | null) => void
  },
): JSX.Element {
  const { group, accounts } = section
  const limit = group ? limits.find((item) => item.id === group.id) : undefined
  const hold = groupHold(limit)
  return (
    <SettingGroup title={group?.name ?? T.noGroup} dataE2E="all-groups-group">
      {limit && limit.limitUsd > 0
        ? (
          <SpentToday
            usedMicros={limit.todayMicros}
            limitsUsd={limit.limitUsd}
            heldGroups={hold === null ? 0 : 1}
          />
        )
        : null}
      {hold === null
        ? null
        : <p dir="auto" class="text-sm text-danger" data-e2e="all-groups-group-hold">{hold}</p>}
      {accounts.length === 0
        ? (
          <p
            dir="auto"
            class="flex flex-col items-start text-sm text-muted"
            data-e2e="all-groups-empty"
          >
            {T.emptyGroup}
            <Link
              class={`${INLINE_ROW_LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
              href={RINGMASTER_PATHS.limits}
              navigate={() => onOpen(group?.id ?? null)}
            >
              {T.emptyGroupLink}
            </Link>
          </p>
        )
        : (
          <Card class="divide-y divide-subtle overflow-hidden">
            {accounts.map((account, i) => (
              <AccountRow
                key={account.name}
                account={account}
                limits={limits}
                cursor={cursor.rowProps(first + i)}
                now={now}
                onOpen={() => onOpen(group?.id ?? null)}
              />
            ))}
          </Card>
        )}
    </SettingGroup>
  )
}

/**
 * One account as a whole-row link to Limits: its name, any hold (no sign-in, a usage refusal with
 * its end) and its today and 7-day lines; no group's rows also say it is offered to no project.
 * The link is named by where it leads; the hold and the lines describe it.
 */
function AccountRow(
  { account, limits, cursor, now, onOpen }: {
    account: AccountUsage
    limits: readonly GroupLimit[]
    cursor: ReturnType<ReturnType<typeof useRowCursor>[`rowProps`]>
    now: () => Date
    onOpen: () => void
  },
): JSX.Element {
  const format = useFormat()
  const id = `all-groups-${account.group?.id ?? `none`}-${encodeURIComponent(account.name)}`
  const paused = account.pause ?? null
  const described = [
    account.signedIn ? null : `${id}-sign-in`,
    paused !== null ? `${id}-pause` : account.hold === null ? null : `${id}-hold`,
    account.group === null ? `${id}-no-group` : null,
    account.stats ? `${id}-stats` : null,
  ].filter(Boolean).join(` `)
  return (
    <CursorRowBox cursor={cursor} e2e="all-groups-row">
      <Link
        href={RINGMASTER_PATHS.limits}
        navigate={onOpen}
        class={`${ROW} sm:py-3`}
        aria-label={account.group
          ? T.rowLabel(account.name, account.group.name)
          : T.rowLabelNoGroup(account.name)}
        aria-describedby={described || undefined}
      >
        <span class="font-medium wrap-anywhere" dir="auto">{account.name}</span>
        {account.signedIn ? null : (
          <span
            id={`${id}-sign-in`}
            dir="auto"
            class="text-sm text-danger"
            data-e2e="all-groups-sign-in"
          >
            {L.accountNoSignIn}
          </span>
        )}
        {paused !== null
          ? (
            <span
              id={`${id}-pause`}
              dir="auto"
              class="text-sm text-warning wrap-anywhere"
              data-e2e="all-groups-pause"
            >
              {paused.until
                ? (
                  <>
                    {`${L.pausedUntil} `}
                    <time dir="auto" dateTime={paused.until}>
                      {dayAwareTime(format, paused.until, now())}
                    </time>
                    {`: `}
                    <bdi>{paused.reason}</bdi>
                  </>
                )
                : (
                  <>
                    {`${L.pausedPrefix} `}
                    <bdi>{paused.reason}</bdi>
                  </>
                )}
            </span>
          )
          : account.hold === null
          ? null
          : (
            <span
              id={`${id}-hold`}
              dir="auto"
              class="text-sm text-warning"
              data-e2e="all-groups-hold"
            >
              {`${
                account.hold.signIn
                  ? L.accountSignInHeld
                  : account.hold.failures
                  ? L.accountFailHeld
                  : L.accountHeld
              } `}
              <time dateTime={account.hold.until}>{format.dateTime(account.hold.until)}</time>.
            </span>
          )}
        {account.group === null
          ? (
            <span
              id={`${id}-no-group`}
              dir="auto"
              class="text-sm text-muted"
              data-e2e="all-groups-no-group-line"
            >
              {T.noGroupLine}
            </span>
          )
          : null}
        {account.stats
          ? (
            <span
              id={`${id}-stats`}
              dir="auto"
              class="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-x-4"
            >
              <AccountStatsLines account={account} groupLimits={limits} />
            </span>
          )
          : null}
      </Link>
    </CursorRowBox>
  )
}
