/**
 * The small pieces the dashboard and a run's page share: links to GitHub, a status mark and the
 * run's own text. Every text a run wrote renders through {@link AgentText}, formatted or verbatim,
 * never as HTML; only an issue reference and GitHub PR addresses become links.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { Badge } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Notice } from "@spy4x/preact-ui/notice"
import { isolate } from "@spy4x/preact-ui/bdi"
import { MarkdownText } from "@spy4x/preact-ui/markdown-text"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { Progress } from "@spy4x/preact-ui/progress"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { issueUrl, prLink, usdToMicros } from "@domain/engine"
import {
  issueNumber,
  queueStatus,
  type StatusLabel,
  usd,
  usdMicros,
  waitingBadge,
} from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { dayAwareTime } from "./now-text.ts"

/** The engine page whose saved copy {@link OfflineCopy} warns about. */
export enum OfflinePage {
  Runs = 1,
  Projects,
  Spend,
  Groups,
  Run,
  /** A page that is neither a list nor a run, such as a project, Limits or Priorities. */
  Page,
}

/**
 * Each page's whole sentence, since a noun dropped into one shared sentence breaks the grammar of
 * many languages.
 */
const OFFLINE_KEYS: Record<OfflinePage, string> = {
  [OfflinePage.Runs]: `OfflineCopy.runs`,
  [OfflinePage.Projects]: `OfflineCopy.projects`,
  [OfflinePage.Spend]: `OfflineCopy.spend`,
  [OfflinePage.Groups]: `OfflineCopy.groups`,
  [OfflinePage.Run]: `OfflineCopy.run`,
  [OfflinePage.Page]: `OfflineCopy.page`,
}

/**
 * The warning an engine page shows over its saved copy, taken at `at` (ISO): offline, or online
 * when the server did not answer, so the page never passes for live and never says "offline"
 * while the device is online. `id` lets a control it disables point at it.
 */
export function OfflineCopy(
  { page, at, dataE2E, id }: { page: OfflinePage; at: string; dataE2E: string; id?: string },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  return (
    <Notice tone="warning" id={id} data-e2e={dataE2E}>
      {t.t(OFFLINE_KEYS[page], { time: unbroken(dayAwareTime(format, at, new Date())) })}
    </Notice>
  )
}

/**
 * A formatted clock time that never breaks across lines: each space in it, such as the one before
 * "AM", becomes a {@link NO_BREAK_SPACE}, so a narrow screen never shows "1:37" then "AM".
 */
export const unbroken = (time: string): string => time.replace(/\s/gu, NO_BREAK_SPACE)

/** A past time, such as a run's start, as "11 Nov 20:52", the way the dashboard names it. */
export function useWhen(): (at: string) => string {
  const format = useFormat()
  return (at) => `${format.dayMonth(at)} ${format.time(at)}`
}

/** U+00A0, named: the character itself is invisible in source. */
export const NO_BREAK_SPACE = String.fromCodePoint(0xa0)

/**
 * A page's read that failed: its words in a box as wide as the column, its text at the start edge,
 * and Try again under the box's start edge, not under a centred narrower box. `dataE2E` hooks the
 * whole area; `boxDataE2E` the box alone, for a page whose hook names only the message;
 * `retryDataE2E` the Try again button.
 */
export function ReadFailure(
  { message, onRetry, retryLabel, dataE2E, boxDataE2E, retryDataE2E }: {
    message: string
    onRetry: () => void
    retryLabel: string
    dataE2E?: string
    boxDataE2E?: string
    retryDataE2E?: string
  },
): JSX.Element {
  return (
    <div class="flex flex-col items-start gap-3" data-e2e={dataE2E}>
      <ErrorState
        message={message}
        dataE2E={boxDataE2E}
        class="mx-0 max-w-none self-stretch text-start"
      />
      <Button variant="secondary" onClick={onRetry} class={TOUCH_HEIGHT} data-e2e={retryDataE2E}>
        {retryLabel}
      </Button>
    </div>
  )
}

/** The house focus ring for inline links. */
export const LINK =
  `rounded-xs underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

/** What the two row links below share: the stretched `::after` and its focus ring. */
const ROW_LINK_BASE =
  `font-medium after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus`

/**
 * A row's title link that makes the whole row its target, through a stretched `::after`: the row
 * must be positioned (`relative`). Runs' table, the digest list and the chat list draw their rows
 * with it.
 */
export const ROW_LINK = `${ROW_LINK_BASE} line-clamp-2 wrap-anywhere`

/** {@link ROW_LINK} for a name cut to one line, as in the Projects table. */
export const ROW_LINK_ONE_LINE = `${ROW_LINK_BASE} truncate`

/**
 * A link inside a row: accent, underlined on hover (ui-layout "Links inside rows"). The accent text
 * utility is `text-primary`: the theme has no `text-accent`.
 */
export const INLINE_ROW_LINK =
  `rounded-xs text-primary underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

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
  const t = useAppText()
  if (kind === `blocked`) return <EngineStatus label={queueStatus(`blocked`, null, t)} />
  const badge = waitingBadge(kind, t)
  return <Badge text={badge.text} color={badge.color} type="outline" />
}

/** The bar's tone: danger while a group is held by its daily limit, else neutral, at any share. */
export const spendTone = (heldGroups: number): `primary` | `danger` =>
  heldGroups > 0 ? `danger` : `primary`

/**
 * "Spent today, $42 of $300" as Now and Spend draw it, against the sum of the groups' daily
 * limits, in Limits' money format ({@link usdMicros}), with "Group limits $300" under it to name
 * that sum. Nothing stops at the sum, so the bar is neutral past it and red only while a group is
 * held ({@link spendTone}); the text says neither "over" nor "left". With no group limit the sum
 * is 0, so it shows only "Spent today $20": "of $0", a bar and "Group limits $0" would read as a
 * blown budget.
 */
export function SpentToday(
  { usedMicros, limitsUsd, heldGroups, dataE2E, locale }: {
    usedMicros: number
    limitsUsd: number
    /** The region format of the sums, such as `de`; `en-US` without one. */
    locale?: string
    /** How many groups are held by their daily limit now. */
    heldGroups: number
    /** The hook of the "Group limits" line; absent for one group's own limit, which has no sum line. */
    dataE2E?: string
  },
): JSX.Element {
  const t = useAppText()
  const used = usdMicros(usedMicros, locale)
  const limits = usd(limitsUsd, locale)
  if (limitsUsd <= 0) {
    return (
      // The amount right after its label: alone at the far edge it reads as loosely tied.
      <p class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
        <span class="font-medium">{t.t(`SpentToday.label`)}</span>
        <span class="tabular-nums">{isolate(used)}</span>
      </p>
    )
  }
  // The translator isolates each sum in a right-to-left language, so "$2.50" and "$300" read whole.
  const sums = { used, limit: limits }
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <p class="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        <span class="font-medium">{t.t(`SpentToday.label`)}</span>
        <span class="tabular-nums">{t.t(`SpentToday.value`, sums)}</span>
      </p>
      {/* The bar's name carries the whole figure: its own value is in micros, read as a share. */}
      <Progress
        ariaLabel={t.t(`SpentToday.barLabel`, sums)}
        value={Math.min(usedMicros, usdToMicros(limitsUsd))}
        max={usdToMicros(limitsUsd)}
        showValue={false}
        tone={spendTone(heldGroups)}
      />
      {dataE2E === undefined ? null : (
        <p class="text-sm text-muted" data-e2e={dataE2E}>
          {t.t(`SpentToday.limits`, { amount: limits })}
        </p>
      )}
    </div>
  )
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
 * A GitHub pull request address inside a sentence: it starts the text or follows whitespace, a
 * bracket or a quote, and ends after its number, so an address that carries one, or goes on past
 * it, is not taken. The group keeps each address in `split`'s result.
 */
const PR_IN_TEXT =
  /(?<=^|[\s([<"'])(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)(?![\w/?#%&=:@-]|\.\w)/g

/** `text` with each pull request address in it as a {@link PrLink}. */
const linkPrs = (text: string) =>
  text.split(PR_IN_TEXT).map((part, i) => i % 2 ? <PrLink key={i} url={part} /> : part)

/**
 * Text a run wrote, never HTML. By default it is formatted ({@link MarkdownText}: bold, lists,
 * code), in blocks, or inline with `as="span"`, and a pull request address becomes a link.
 * `verbatim` is for text that is not markdown (commands, names, the owner's words, quoted hostile
 * text): every character shows as written, on its own lines, with no link. Both break anywhere, so
 * a long address never widens the page.
 */
export function AgentText(
  { text, as: Tag = `div`, verbatim = false, class: className = `` }: {
    text: string
    as?: `div` | `span`
    verbatim?: boolean
    class?: string
  },
): JSX.Element {
  if (!verbatim) {
    return (
      <MarkdownText text={text} inline={Tag === `span`} renderText={linkPrs} class={className} />
    )
  }
  return (
    <Tag class={`whitespace-pre-wrap wrap-anywhere ${className}`.trim()} dir="auto">{text}</Tag>
  )
}

/** A pull request: a link when it is a GitHub PR address, else its address as plain text. */
export function PrLink({ url }: { url: string }): JSX.Element {
  const link = prLink(url)
  return link
    ? <a class={LINK} href={link.href}>{link.label}</a>
    : <AgentText as="span" verbatim text={url} />
}
