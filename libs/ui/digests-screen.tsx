/**
 * The daily digests (spy4x/ringmaster-next#340): the list of what the lead reported each night,
 * newest first, 30 at a time with "Show more", and one digest's page with its whole text. `j`/`k`
 * and Enter move through the list's rows and open one; on a digest's page `[` opens the older
 * digest and `]` the newer. Both are agent text, never HTML. The summary renders formatted
 * through `AgentText`; the full text stays escaped text on its own lines, and there only an address
 * of a GitHub issue or pull request becomes a link.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { CopyButton } from "@spy4x/preact-ui/copy-button"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { PageHeader, TOUCH_TARGET } from "@spy4x/preact-ui/page-header"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { type DigestPage, type DigestRow, issueUrl, prLink } from "@domain/engine"
import {
  AgentText,
  LINK,
  OfflineCopy,
  OfflinePage,
  ReadFailure,
  ROW_LINK,
} from "./engine-parts.tsx"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import type { Navigate } from "./shell/progressive.tsx"

/** Every fixed string of the two pages, in the spec's words. */
export const DIGESTS_TEXT = {
  title: `Daily digests`,
  subtitle: `What the lead reported each night.`,
  loading: `Loading digests`,
  error: `Couldn't load digests. Check your connection, then try again.`,
  retry: `Try again`,
  emptyTitle: `No digests yet`,
  emptyBody: `The lead writes a digest each night after its report and keeps it here.`,
  more: `Show more`,
  loadingMore: `Loading more digests…`,
  moreError: `Couldn't load more digests. Check your connection, then try again.`,
  merged: (n: number, count: string) => n === 0 ? `Nothing merged` : `${count} merged`,
  back: `Back to Daily digests`,
  heading: `Digest`,
  headingOf: (date: string) => `Digest, ${date}`,
  loadingOne: `Loading digest`,
  errorOne: `Couldn't load this digest. Check your connection, then try again.`,
  missingTitle: `Digest not found`,
  missing: (id: string) => `No digest has the id "${id}". It may be mistyped.`,
  copy: `Copy text`,
  older: `← Older`,
  newer: `Newer →`,
  olderName: (date: string) => `Older digest, ${date}`,
  newerName: (date: string) => `Newer digest, ${date}`,
} as const

/** Where "Show more" stands: nothing asked, reading, or the last one failed. */
export type DigestsMoreState = `idle` | `loading` | `failed`

/** The widths of a digest's skeleton text lines, so they read as a ragged paragraph. */
const LINE_WIDTHS = [`w-3/4`, `w-full`, `w-5/6`, `w-2/3`]

/**
 * Nothing for {@link SKELETON_DELAY_MS}, then `rows` skeleton cards, or `lines` text lines for a
 * digest's body.
 */
function Loading(
  { label, rows, lines }: { label: string; rows?: number; lines?: number },
): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={label} data-e2e="digests-loading">
      {!shown
        ? null
        : lines === undefined
        ? <LoadingSkeleton rows={rows} />
        : (
          <div class="space-y-3" aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => (
              <div
                key={i}
                class={`h-4 animate-pulse rounded bg-track motion-reduce:animate-none ${
                  LINE_WIDTHS[i % LINE_WIDTHS.length]
                }`}
              />
            ))}
          </div>
        )}
    </div>
  )
}

/** A read failed: `message` and Try again. */
function ReadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <ReadFailure
      message={message}
      onRetry={onRetry}
      retryLabel={DIGESTS_TEXT.retry}
      dataE2E="digests-error"
    />
  )
}

/**
 * The window "11 Nov 21:00 – 12 Nov 03:00" and " · 3 merged", each end a `<time>`. The count is
 * left out when the digest's facts hold no list of merged issues.
 */
function Window({ digest }: { digest: DigestRow }): JSX.Element {
  const format = useFormat()
  const at = (iso: string) => (
    <time dateTime={iso}>{`${format.dayMonth(iso)} ${format.time(iso)}`}</time>
  )
  return (
    <>
      {at(digest.since)} – {at(digest.at)}
      {digest.done === null
        ? null
        : ` · ${DIGESTS_TEXT.merged(digest.done, format.number(digest.done))}`}
    </>
  )
}

export interface DigestsScreenProps {
  readAt?: string | null
  /** The digests read so far, newest first; `null` until the first page arrives. */
  digests: DigestRow[] | null
  /** The id the next page starts after; `null` on the last page. */
  next: string | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** Reads the list again. */
  onRetry: () => void
  /** Where "Show more" stands. */
  more: DigestsMoreState
  /** Reads the next page. */
  onMore: () => void
  /** A digest's page. */
  digestHref: (id: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** The list of daily digests; see the module's comment. */
export function DigestsScreen(props: DigestsScreenProps): JSX.Element {
  const { digests, error, onRetry, navigate } = props
  let body: JSX.Element
  if (digests === null) {
    body = error === null
      ? <Loading label={DIGESTS_TEXT.loading} rows={8} />
      : <ReadError message={DIGESTS_TEXT.error} onRetry={onRetry} />
  } else if (digests.length === 0) {
    body = (
      <>
        {error !== null ? <ReadError message={DIGESTS_TEXT.error} onRetry={onRetry} /> : null}
        <div data-e2e="digests-empty">
          <Card>
            <EmptyState
              inset
              headingLevel={2}
              title={DIGESTS_TEXT.emptyTitle}
              description={DIGESTS_TEXT.emptyBody}
            />
          </Card>
        </div>
      </>
    )
  } else body = <DigestList {...props} digests={digests} />
  return (
    <Stack gap="lg">
      <PageHeader
        title={DIGESTS_TEXT.title}
        subtitle={DIGESTS_TEXT.subtitle}
        titleDataE2E="page-title"
        navigate={navigate}
      />
      {props.readAt
        ? <OfflineCopy page={OfflinePage.Page} at={props.readAt} dataE2E="digests-copy" />
        : null}
      {body}
    </Stack>
  )
}

/** The rows of digests that exist, and "Show more" while there are more. */
function DigestList(props: DigestsScreenProps & { digests: DigestRow[] }): JSX.Element {
  const { digests, digestHref, navigate, singleKeys = true } = props
  const format = useFormat()
  const list = useRef<HTMLDivElement>(null)
  const cursor = useRowCursor({
    count: digests.length,
    rowKeys: digests.map((digest) => digest.id),
    onOpen: (index) => navigate?.(digestHref(digests[index].id)),
    enabled: singleKeys,
  })
  // The row count when "Show more" was pressed: the first new row takes the focus once it arrives.
  const focusFrom = useRef<number | null>(null)
  useEffect(() => {
    const from = focusFrom.current
    if (from === null || digests.length <= from) return
    focusFrom.current = null
    list.current?.querySelectorAll<HTMLElement>(`[data-e2e="digests-row-link"]`)[from]?.focus()
  }, [digests.length])
  useEffect(() => {
    if (props.more === `failed`) focusFrom.current = null
  }, [props.more])

  return (
    <>
      {props.error !== null
        ? <ReadError message={DIGESTS_TEXT.error} onRetry={props.onRetry} />
        : null}
      <Card class="overflow-hidden">
        <div ref={list} class="divide-y divide-subtle">
          {digests.map((digest, index) => {
            const row = cursor.rowProps(index)
            return (
              <div
                key={digest.id}
                {...row}
                class={`relative flex min-h-14 flex-col justify-center gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 ${
                  row.class ?? ``
                }`}
                data-e2e="digests-row"
              >
                <Link
                  href={digestHref(digest.id)}
                  navigate={navigate}
                  class={ROW_LINK}
                  data-e2e="digests-row-link"
                >
                  {format.date(digest.at)}
                </Link>
                <span
                  class="text-sm text-muted wrap-anywhere sm:text-end"
                  data-e2e="digests-row-meta"
                >
                  <Window digest={digest} />
                </span>
              </div>
            )
          })}
        </div>
      </Card>
      {props.next !== null
        ? (
          <div class="flex flex-col items-center gap-3" data-e2e="digests-more-area">
            {props.more === `failed`
              ? <ErrorState message={DIGESTS_TEXT.moreError} dataE2E="digests-more-error" />
              : null}
            <Button
              variant="secondary"
              class={`${TOUCH_HEIGHT} min-w-48`}
              busy={props.more === `loading`}
              busyLabel={DIGESTS_TEXT.loadingMore}
              onClick={() => {
                focusFrom.current = digests.length
                props.onMore()
              }}
              data-e2e="digests-more"
            >
              {props.more === `failed` ? DIGESTS_TEXT.retry : DIGESTS_TEXT.more}
            </Button>
          </div>
        )
        : null}
    </>
  )
}

/**
 * A GitHub issue or pull request address as written in a digest: the owner, the repository, the
 * kind and the number, and nothing that carries on the address after it.
 */
const GITHUB_ADDRESS = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)(?![\w/])/g

/**
 * `text` cut into plain text and links: an address becomes a link only when the shared helpers
 * take it, `issueUrl` for an issue and `prLink` for a pull request, and
 * its text is the address as written. Anything else stays text. Linear in the text's length.
 */
export function digestSegments(text: string): (string | { href: string })[] {
  const segments: (string | { href: string })[] = []
  let from = 0
  for (const match of text.matchAll(GITHUB_ADDRESS)) {
    const [address, owner, repo, kind, number] = match
    const linked = kind === `pull`
      ? prLink(address) !== null
      : issueUrl(`${owner}/${repo}#${number}`) === address
    if (!linked) continue
    if (match.index > from) segments.push(text.slice(from, match.index))
    segments.push({ href: address })
    from = match.index + address.length
  }
  if (from < text.length) segments.push(text.slice(from))
  return segments
}

/** A digest's text on its own lines, escaped, with GitHub addresses as links ({@link digestSegments}). */
function DigestText({ text }: { text: string }): JSX.Element {
  return (
    <p class="whitespace-pre-wrap wrap-anywhere" dir="auto" data-e2e="digest-text">
      {digestSegments(text).map((segment, i) =>
        typeof segment === `string`
          ? <Fragment key={i}>{segment}</Fragment>
          : <a key={i} class={LINK} href={segment.href}>{segment.href}</a>
      )}
    </p>
  )
}

export interface DigestScreenProps {
  readAt?: string | null
  /** The digest; `null` while it loads, failed or is missing. */
  digest: DigestPage | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** The id no digest has, or `null`. */
  missing: string | null
  /** Reads the digest again. */
  onRetry: () => void
  /** The list's address, for Back. */
  listHref: string
  /** Another digest's page. */
  digestHref: (id: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`[`, `]`) are on. */
  singleKeys?: boolean
}

/** One digest's page, with its loading, error and not-found states. Read-only. */
export function DigestScreen(props: DigestScreenProps): JSX.Element {
  const { digest, error, missing, onRetry, digestHref, navigate, singleKeys = true } = props
  const format = useFormat()
  const root = useRef<HTMLDivElement>(null)
  // When a digest or the not-found state arrives, focus goes to the title, as on a run's page.
  const shown = digest?.id ?? (missing === null ? null : `missing:${missing}`)
  useEffect(() => {
    if (shown === null) return
    const title = root.current?.querySelector<HTMLElement>(`h1`)
    if (!title) return
    title.tabIndex = -1
    title.focus()
  }, [shown])
  useHotkeys([
    { keys: `[`, handler: () => digest?.previousId && navigate?.(digestHref(digest.previousId)) },
    { keys: `]`, handler: () => digest?.nextId && navigate?.(digestHref(digest.nextId)) },
  ], { enabled: singleKeys })

  const title = digest
    ? DIGESTS_TEXT.headingOf(format.date(digest.at))
    : missing !== null
    ? DIGESTS_TEXT.missingTitle
    : DIGESTS_TEXT.heading
  return (
    <div ref={root}>
      <Stack gap="lg">
        <PageHeader
          title={title}
          // One line on a phone; it wraps from `sm` up.
          heading={<span class="block truncate sm:whitespace-normal">{title}</span>}
          subtitle={digest ? <Window digest={digest} /> : undefined}
          back={{ href: props.listHref, label: DIGESTS_TEXT.back }}
          navigate={navigate}
          action={digest
            ? (
              <>
                <CopyButton
                  textToCopy={digest.text}
                  title={DIGESTS_TEXT.copy}
                  copyLabel={DIGESTS_TEXT.copy}
                  class="max-sm:hidden"
                />
                <CopyButton
                  textToCopy={digest.text}
                  copyLabel={DIGESTS_TEXT.copy}
                  class={`${TOUCH_TARGET} sm:hidden`}
                />
              </>
            )
            : undefined}
          titleDataE2E="digest-title"
        />
        {digest && props.readAt
          ? <OfflineCopy page={OfflinePage.Page} at={props.readAt} dataE2E="digest-copy" />
          : null}
        {digest
          ? <DigestBody digest={digest} digestHref={digestHref} navigate={navigate} />
          : missing !== null
          ? (
            <p class="wrap-anywhere text-muted" data-e2e="digest-missing">
              {DIGESTS_TEXT.missing(missing)}
            </p>
          )
          : error !== null
          ? <ReadError message={DIGESTS_TEXT.errorOne} onRetry={onRetry} />
          : <Loading label={DIGESTS_TEXT.loadingOne} lines={12} />}
      </Stack>
    </div>
  )
}

/** The digest's summary, when it has one, then its text and the links to its neighbours. */
function DigestBody(
  { digest, digestHref, navigate }: {
    digest: DigestPage
    digestHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const format = useFormat()
  const step = `${LINK} ${TOUCH_HEIGHT} inline-flex items-center`
  return (
    <>
      {digest.summary
        ? (
          <div data-e2e="digest-summary">
            {/* Inline: its root takes the text's direction, so the line stays on the text's side. */}
            <AgentText
              as="span"
              class="block border-s-2 border-strong ps-4 font-medium"
              text={digest.summary}
            />
          </div>
        )
        : null}
      <DigestText text={digest.text} />
      {digest.previousId || digest.nextId
        ? (
          <div
            class="flex justify-between gap-4 border-t border-subtle pt-4"
            data-e2e="digest-steps"
          >
            {digest.previousId && digest.previousAt
              ? (
                <Link
                  href={digestHref(digest.previousId)}
                  navigate={navigate}
                  class={step}
                  aria-label={DIGESTS_TEXT.olderName(format.date(digest.previousAt))}
                  data-e2e="digest-older"
                >
                  {DIGESTS_TEXT.older}
                </Link>
              )
              : <span />}
            {digest.nextId && digest.nextAt
              ? (
                <Link
                  href={digestHref(digest.nextId)}
                  navigate={navigate}
                  class={step}
                  aria-label={DIGESTS_TEXT.newerName(format.date(digest.nextAt))}
                  data-e2e="digest-newer"
                >
                  {DIGESTS_TEXT.newer}
                </Link>
              )
              : null}
          </div>
        )
        : null}
    </>
  )
}
