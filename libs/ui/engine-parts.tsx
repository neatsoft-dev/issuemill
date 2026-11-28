/**
 * The small pieces the dashboard and a run's page share: links to GitHub, a status mark and the
 * run's own text. Every text a run wrote renders through {@link AgentText}; only an issue
 * reference and the owner's PR addresses become links.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { Badge } from "@spy4x/preact-ui/badge"
import { useFormat } from "@spy4x/preact-ui/format"
import { Notice } from "@spy4x/preact-ui/notice"
import { isolate } from "@spy4x/preact-ui/bdi"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import { issueUrl, prLink, usdToMicros } from "@domain/engine"
import {
  issueNumber,
  offlineAsOf,
  queueStatus,
  type StatusLabel,
  usdMicros,
  waitingBadge,
} from "./engine-overview-text.ts"
import { BUDGET_WARN_PERCENT } from "./now-text.ts"

/**
 * The warning an engine page shows offline over the copy it shows: what it shows, and the time
 * `at` (ISO) the server sent it, so the page never passes for live.
 */
export function OfflineCopy(
  { what, at, dataE2E }: { what: string; at: string; dataE2E: string },
): JSX.Element {
  const format = useFormat()
  return <Notice tone="warning" data-e2e={dataE2E}>{offlineAsOf(what, format.time(at))}</Notice>
}

/** The house focus ring for inline links. */
export const LINK =
  `rounded-xs underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

/**
 * The issue as "#12", or "seed#12" when its repository is not `from`'s, linked to GitHub when it
 * is an `owner/repo#n`; anything else shows as it is.
 */
export function IssueLink(
  { issue, from, class: extra = `` }: { issue: string; from?: string; class?: string },
): JSX.Element {
  const href = issueUrl(issue)
  const repo = issue.split(`#`)[0]
  const label = from && repo !== from.split(`#`)[0]
    ? `${repo.split(`/`).pop()}${issueNumber(issue)}`
    : issueNumber(issue)
  return href ? <a class={`${LINK} ${extra}`.trim()} href={href}>{label}</a> : <span>{issue}</span>
}

/** A status as preact-ui's `StatusMark`, its shape and tone, with its explanation as the tooltip. */
export function EngineStatus({ label }: { label: StatusLabel }): JSX.Element {
  return (
    <span title={label.title}>
      <StatusMark status={label.status} label={label.text} />
    </span>
  )
}

/**
 * A "Needs you" row's kind as an outlined badge, except "Blocked": that is a queue item's status,
 * so it is the same status mark the queue and the run list draw, and looks the same on every page.
 */
export function WaitingKind({ kind }: { kind: string }): JSX.Element {
  if (kind === `blocked`) return <EngineStatus label={queueStatus(`blocked`, null)} />
  const badge = waitingBadge(kind)
  return <Badge text={badge.text} color={badge.color} type="outline" />
}

/**
 * "Spent today: $42 of $300" as Now and Spend draw it, against the sum of the groups' daily limits,
 * in Limits' money format ({@link usdMicros}).
 * The bar shows the share, so the text gives no percentage; the spoken value says what is left.
 */
export function SpentToday({ usedMicros, limitsUsd }: { usedMicros: number; limitsUsd: number }) {
  return (
    <UsageMeter
      label={SPENT_TODAY.label}
      used={usedMicros}
      limit={usdToMicros(limitsUsd)}
      format={usdMicros}
      warnAt={BUDGET_WARN_PERCENT}
      labels={SPENT_TODAY.meter}
    />
  )
}

/** The words of {@link SpentToday}. */
export const SPENT_TODAY = {
  label: `Spent today`,
  meter: {
    // Isolated, so an Arabic page still reads "$2.50 of $300" whole and in order.
    value: (used: string, limit: string) => isolate(`${used} of ${limit}`),
    valueOver: (used: string, limit: string) => isolate(`${used} of ${limit}`),
    valueText: (used: string, limit: string, _percent: string, left: string) =>
      `${used} of ${limit}, ${left} left`,
    valueTextNear: (used: string, limit: string, _percent: string, left: string) =>
      `${used} of ${limit}, close to the limit, ${left} left`,
    valueTextReached: (used: string, limit: string) => `${used} of ${limit}, limit reached`,
    valueTextOver: (used: string, limit: string, over: string) =>
      `${used} of ${limit}, ${over} over`,
  },
}

/** Links after a label, comma-separated: "PRs seed#160, seed#161". */
export function InlineLinks(
  { label, links }: { label: string; links: JSX.Element[] },
): JSX.Element {
  return (
    <>
      {label}
      {` `}
      {links.map((link, i) => (
        <Fragment key={i}>
          {i > 0 ? `, ` : null}
          {link}
        </Fragment>
      ))}
    </>
  )
}

/**
 * Text a run wrote (its report, notes, lessons): escaped like any text, kept on its own lines and
 * broken anywhere, so a long address never widens the page. It never becomes markup or a link.
 */
export function AgentText(
  { text, as: Tag = `p`, class: className = `` }: {
    text: string
    as?: `p` | `span`
    class?: string
  },
): JSX.Element {
  return (
    <Tag class={`whitespace-pre-wrap wrap-anywhere ${className}`.trim()} dir="auto">{text}</Tag>
  )
}

/** A pull request: a link when it is one of the owner's PRs, else its address as plain text. */
export function PrLink({ url }: { url: string }): JSX.Element {
  const link = prLink(url)
  return link
    ? <a class={LINK} href={link.href}>{link.label}</a>
    : <AgentText as="span" text={url} />
}
