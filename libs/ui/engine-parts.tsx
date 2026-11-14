/**
 * The small pieces the dashboard and a run's page share: links to GitHub, a status mark and the
 * run's own text. Every text a run wrote renders through {@link AgentText}; only an issue
 * reference and the owner's PR addresses become links.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { issueUrl, prLink } from "@domain/engine"
import { issueNumber, type StatusLabel } from "./engine-overview-text.ts"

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
