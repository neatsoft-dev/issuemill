/**
 * One run's page (docs/engine-run-page.md): its status and figures, its report, its timeline and
 * its facts, read from the old engine's mirror. A section or a fact with nothing to show is left
 * out. Every text the run wrote is untrusted and renders through `AgentText`, formatted when it is
 * prose and verbatim when it is a name, a command or quoted hostile text; only issue references and
 * GitHub PR addresses become links.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import {
  IconBell,
  IconChatBubble,
  IconExternalLink,
  IconPencilSquare,
  IconStopCircle,
} from "@spy4x/preact-icons"
import { Badge } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import { DropdownItem } from "@spy4x/preact-ui/dropdown"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { type Fact, FactList } from "@spy4x/preact-ui/fact-list"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { Timeline, type TimelineItem } from "@spy4x/preact-ui/timeline"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Kbd } from "@spy4x/preact-ui/kbd"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import type { Translator } from "@spy4x/platform/universal/i18n"
import {
  type EngineRunPage,
  projectLabel,
  RUN_MESSAGE_MAX,
  type RunEvent,
  type RunLink,
  type RunMessage,
  RunMode,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import {
  AgentText,
  IssueLink,
  LINK,
  OfflineCopy,
  OfflinePage,
  PrLink,
  ReadFailure,
  useWhen,
} from "./engine-parts.tsx"
import { duration, runLabel, runNameAt, usdMicros, waitingBadge } from "./engine-overview-text.ts"
import {
  endedLine,
  eventTitle,
  messageOffered,
  RELATION_KINDS,
  runPrHref,
  runTitle,
  statusLine,
  stopOffered,
  stopTitle,
  wrappingUp,
} from "./engine-run-text.ts"
import { useAppText } from "./shell/i18n.ts"
import type { Navigate } from "./shell/progressive.tsx"
import { AnswerBody, type AnswerNotes, type NowAnswer } from "./now-answer-panel.tsx"
import type { AnswerState } from "./now-screen.tsx"
import { answeredLine, dayAwareTime } from "./now-text.ts"
import { TextComposer } from "./text-composer.tsx"

export interface EngineRunScreenProps {
  /** The run, or `null` while it loads, when it could not be read, or when there is none. */
  run: EngineRunPage | null
  /** Why the run could not be read: the server refused, or it could not be reached; else `null`. */
  failure: `refused` | `unreachable` | null
  /** The id asked for when the mirror holds no such run, else `null`. */
  missing: string | null
  /** Reads the run again. */
  onRetry: () => void
  /** The overview's title, for the link back to it. */
  overviewTitle?: string
  /** The overview's address. */
  overviewHref: string
  /** The address of a run's page, for the run this one picks up from. */
  runHref: (id: string) => string
  /** Follows a link without a page load: the app's router. Left out, links load the page. */
  navigate?: Navigate
  /**
   * Whether the device is online. Offline, the run shown is the device's copy: the page says so,
   * and its duration and status stop passing for live. Left out: online.
   */
  online?: boolean
  /**
   * When the device's copy shown was taken (ISO), online too, as when the server did not answer:
   * the page says so and stops passing for live, as offline. `null` or left out: a fresh answer.
   */
  readAt?: string | null
  /** Whether single-key shortcuts (`p`, `i`, `.`) are on. Off by default: the admin has none. */
  singleKeys?: boolean
  /** Whether a running run's timeline follows new entries. Left out, the screen keeps its own. */
  following?: boolean
  /** Called with the new state when Pause, Follow or `.` is pressed. */
  onFollowingChange?: (following: boolean) => void
  /**
   * Asks the run to stop: wrap up and stop (`now` false) or stop now. Left out, the page offers no
   * stop, as in the admin panel.
   */
  onStop?: (now: boolean) => void
  /** Whether the Stop dialog is open. */
  stopDialog?: boolean
  /** Opens or closes the Stop dialog. */
  onStopDialog?: (open: boolean) => void
  /** The stop on its way, `wrap` or `now`, or `null`; its buttons wait while it is. */
  stopping?: StopKind | null
  /** Why the last stop asked in the dialog failed, shown under its text, or `null`. */
  stopError?: string | null
  /** The present in epoch milliseconds, for the time left while the run wraps up. */
  now?: number
  /**
   * Answers one of the run's "Needs you" rows in place. Left out, the page shows no "Needs you",
   * as in the admin panel.
   */
  onAnswer?: (row: WaitingRow, answer: NowAnswer) => void
  /** Each answer being saved and each one that failed, by its row's {@link waitingKey}. */
  answering?: ReadonlyMap<string, AnswerState>
  notes?: AnswerNotes
  /**
   * The address of a new chat about this run: "Ask about this run", the last of the page's
   * actions. Left out, the page offers no chat, as for a person who may not ask.
   */
  askHref?: string
  /**
   * Sends the running run the owner's trimmed message (spy4x/ringmaster#512). Left out, the page
   * offers no message and draws no form, as in the admin panel; messages already sent still show.
   */
  onMessage?: (text: string) => void
  /** Whether the message form under the timeline is open. */
  messageOpen?: boolean
  /** Opens or closes the message form. */
  onMessageOpen?: (open: boolean) => void
  /** The message written so far, kept by the view so a failure or a re-render never loses it. */
  messageDraft?: string
  onMessageDraft?: (text: string) => void
  /** The message on its way: the form is disabled and refuses a second send. */
  messaging?: boolean
  /** Why the last send failed, shown under the form, or `null`. */
  messageError?: string | null
  /**
   * Whether the last send was refused because the run had ended: its error then offers Copy at
   * once, before the page learns the run ended (spy4x/ringmaster#558).
   */
  messageEnded?: boolean
  /**
   * Copies the draft a run that ended never got. Left out, neither the notice nor the refused
   * send's error has a Copy button.
   */
  onCopyDraft?: (text: string) => void
}

/** The message form's text area. */
const MESSAGE_FIELD = `run-message`

/** Which stop is on its way: wrap up and stop, or stop now. */
export type StopKind = `wrap` | `now`

/** One of the header's actions: the primary one, or an item of "More actions". */
interface HeaderAction {
  label: string
  Icon: typeof IconStopCircle
  danger?: boolean
  href?: string
  onClick?: () => void
  hotkey?: string
  dataE2E: string
}

/** Whether a decision of the run waits unanswered, which makes Answer the page's action. */
export const waitsOnDecision = (run: Pick<EngineRunPage, `needsYou`>): boolean =>
  run.needsYou.some((row) => row.kind === `decision` && row.answer === null)

/** The question of the first row that waits in "Needs you", which Answer moves focus to. */
const ASK_HEADING = `[data-e2e="engine-run-ask"] h3`

/** A waiting row in "Needs you". */
const ASK_ROW = `[data-e2e="engine-run-ask"]`

/** A press a row's `DecisionCard` binds: `1`–`9`, `e` and `n` alone, or Send's Ctrl/⌘+Enter. */
const rowKey = (event: KeyboardEvent): boolean =>
  event.ctrlKey || event.metaKey
    ? event.key === `Enter`
    : !event.altKey && /^[1-9en]$/i.test(event.key)

/**
 * Keeps the rows' keys to the row the press lands in. Every row binds its keys page-wide, and a
 * `Button`'s key never clicks it inside an `inert` element, so for each press of a row's key the
 * other rows are `inert` while the press goes through the page: a press outside every row reaches
 * none. Only these keys, never Tab or Enter, so no focus move ever lands on an inert row.
 */
function useRowKeys(box: { current: HTMLElement | null }): void {
  useEffect(() => {
    const doc = box.current?.ownerDocument
    const win = doc?.defaultView
    if (!doc || !win) return
    const rows = () => [...(box.current?.querySelectorAll<HTMLElement>(ASK_ROW) ?? [])]
    const release = () => rows().forEach((row) => row.removeAttribute(`inert`))
    const scope = (event: KeyboardEvent) => {
      if (!rowKey(event)) return
      const target = event.target as Node | null
      for (const row of rows()) row.toggleAttribute(`inert`, !row.contains(target))
      // The rows' listeners sit on `document`, so the press has passed them once it reaches
      // `window`; the timer releases the rows when a handler stopped it on its way.
      win.setTimeout(release)
    }
    doc.addEventListener(`keydown`, scope, true)
    win.addEventListener(`keydown`, release)
    return () => {
      doc.removeEventListener(`keydown`, scope, true)
      win.removeEventListener(`keydown`, release)
      release()
    }
  }, [])
}

/** Moves focus to the first waiting row's question in `page`. */
function focusFirstAsk(page: HTMLElement | null): void {
  page?.querySelector<HTMLElement>(ASK_HEADING)?.focus()
}

/** A run's page, with its loading, error and not-found states. Read-only. */
export function EngineRunScreen(props: EngineRunScreenProps): JSX.Element {
  const t = useAppText()
  const { run, failure, missing, onRetry, overviewHref, navigate } = props
  const overviewTitle = props.overviewTitle ?? t.t(`Now.title`)
  const when = useWhen()
  const root = useRef<HTMLDivElement>(null)
  const retried = useRef(false)
  // Once a retry brings the run, focus goes to its title: the Try again button is gone.
  useEffect(() => {
    if (!run || !retried.current) return
    retried.current = false
    const title = root.current?.querySelector<HTMLElement>(`h1`)
    if (!title) return
    title.tabIndex = -1
    title.focus()
  }, [run !== null])
  useFocusAfterStop(root, run)
  const back = { href: overviewHref, label: t.t(`RunPage.backTo`, { title: overviewTitle }) }
  const pr = run ? runPrHref(run) : null
  const offerMessage = run !== null && props.onMessage !== undefined && messageOffered(run)
  useFocusAfterComposer(root, offerMessage && props.messageOpen === true)
  const offerStop = run !== null && props.onStop !== undefined && stopOffered(run)
  const offerAnswer = run !== null && props.onAnswer !== undefined && waitsOnDecision(run)
  // The first that applies is the primary action; the others go to "More actions", keys and all.
  // Steering is the everyday action, so Give instructions comes first and the red Stop run sits in the menu.
  const [primary, ...more] = [
    offerMessage && {
      label: t.t(`RunMessage.action`),
      Icon: IconPencilSquare,
      onClick: () =>
        props.messageOpen ? focusMessageField(root.current) : props.onMessageOpen?.(true),
      hotkey: `m`,
      dataE2E: `engine-run-message`,
    },
    offerStop && {
      label: t.t(`RunStop.stop`),
      Icon: IconStopCircle,
      danger: true,
      onClick: () => props.onStopDialog?.(true),
      hotkey: `s`,
      dataE2E: `engine-run-stop`,
    },
    offerAnswer && {
      label: t.t(`RunPage.answer`),
      Icon: IconBell,
      onClick: () => focusFirstAsk(root.current),
      dataE2E: `engine-run-answer`,
    },
    pr && {
      label: t.t(`RunPage.openPr`),
      Icon: IconExternalLink,
      href: pr,
      hotkey: `p`,
      dataE2E: `engine-run-open-pr`,
    },
    run !== null && props.askHref !== undefined && {
      label: t.t(`Chat.askRun`),
      Icon: IconChatBubble,
      href: props.askHref,
      dataE2E: `engine-run-chat`,
    },
  ].filter((action) => action !== false && action !== null) as HeaderAction[]
  const hotkey = (action: HeaderAction) => props.singleKeys ? action.hotkey : undefined
  const header = (title: string) => (
    <PageHeader
      title={title}
      // One line on a phone (the Facts list shows the issue's full title); it wraps from `sm` up.
      heading={
        <span
          dir="auto"
          class={run?.issue === null
            ? `block wrap-anywhere`
            : `block truncate sm:whitespace-normal sm:wrap-anywhere`}
        >
          {title}
        </span>
      }
      back={back}
      navigate={navigate}
      action={primary
        ? (
          <PageAction
            label={primary.label}
            Icon={primary.Icon}
            variant={primary.danger ? `danger` : undefined}
            href={primary.href}
            onClick={primary.onClick}
            hotkey={hotkey(primary)}
            dataE2E={primary.dataE2E}
          />
        )
        : undefined}
      menu={more.length > 0
        ? more.map((action) => (
          <DropdownItem
            key={action.dataE2E}
            href={action.href}
            onClick={action.onClick}
            hotkey={hotkey(action)}
            danger={action.danger}
            dataE2E={action.dataE2E}
          >
            {action.label}
          </DropdownItem>
        ))
        : undefined}
      menuDataE2E="engine-run-menu"
      titleDataE2E="engine-run-title"
    />
  )
  // One wrapper in every state: the focus after a retry looks for the title inside it.
  return (
    <div ref={root}>
      <Stack gap="lg">
        {run
          ? header(runTitle(run, when(run.startedAt), t))
          : header(t.t(missing === null ? `RunPage.heading` : `RunPage.missingTitle`))}
        {run
          ? <RunBody {...props} run={run} />
          : missing !== null
          ? (
            <p class="wrap-anywhere text-muted" data-e2e="engine-run-missing">
              {t.t(`RunPage.missing`, { id: missing })}
            </p>
          )
          : failure
          ? (
            <ReadFailure
              message={t.t(failure === `refused` ? `RunPage.refused` : `RunPage.error`)}
              onRetry={() => {
                retried.current = true
                onRetry()
              }}
              retryLabel={t.t(`RunPage.retry`)}
              boxDataE2E="engine-run-error"
            />
          )
          : (
            <div role="status" aria-label={t.t(`RunPage.loading`)} data-e2e="engine-run-loading">
              <LoadingSkeleton rows={8} />
            </div>
          )}
      </Stack>
      {run && run.stoppable && props.onStop && props.stopDialog
        ? <StopDialog {...props} run={run} onStop={props.onStop} />
        : null}
    </div>
  )
}

/**
 * Where focus goes once a stop lands: the Stop run button that opened the dialog is gone, and the
 * dialog gave focus back to nothing. It goes to the countdown's Stop now while the run wraps up,
 * else to the page's title. Focus a person put anywhere else stays.
 */
function useFocusAfterStop(
  root: { current: HTMLDivElement | null },
  run: EngineRunPage | null,
): void {
  const state = run?.stop ? (run.stop.now ? `now` : `wrap`) : `none`
  const last = useRef(state)
  useEffect(() => {
    if (last.current === state) return
    last.current = state
    const page = root.current
    const active = page?.ownerDocument.activeElement
    if (!page || state === `none` || (active && active !== page.ownerDocument.body)) return
    const target = page.querySelector<HTMLElement>(`[data-e2e="engine-run-stop-now"]`) ??
      page.querySelector<HTMLElement>(`h1`)
    if (!target) return
    if (target.tagName === `H1`) target.tabIndex = -1
    target.focus()
  }, [state])
}

/**
 * Moves focus to the message form's field in the document of `page` and scrolls the whole form,
 * hint and Send included, into view: its bottom edge lines up with the window's, above a phone's
 * tab bar, which the app shell keeps out of the way with the root's `scroll-padding-bottom`.
 */
export function focusMessageField(page: Node | null): void {
  const doc = page?.ownerDocument ?? (page as Document | null)
  const field = doc?.getElementById(MESSAGE_FIELD) as HTMLTextAreaElement | null | undefined
  if (!field) return
  ;(field.form ?? field).scrollIntoView?.({ block: `end` })
  field.focus({ preventScroll: true })
}

/**
 * Where focus goes once the run ends under an open message form: the form is gone, and focus with
 * it. It goes to the notice that holds an unsent draft, else to the page's title. Focus a person
 * put anywhere else stays.
 */
function useFocusAfterComposer(root: { current: HTMLDivElement | null }, shown: boolean): void {
  const last = useRef(shown)
  useEffect(() => {
    if (last.current === shown) return
    last.current = shown
    const page = root.current
    const active = page?.ownerDocument.activeElement
    if (!page || shown || (active && active !== page.ownerDocument.body)) return
    const target = page.querySelector<HTMLElement>(`[data-e2e="engine-run-message-ended"]`) ??
      page.querySelector<HTMLElement>(`h1`)
    if (!target) return
    target.tabIndex = -1
    target.focus()
  }, [shown])
}

/**
 * Stop the run: Wrap up and stop (the primary answer), Stop now (danger) or Keep running, which
 * Escape answers too. While a stop is on its way its button waits and the others are disabled; a
 * failure shows under the text and the dialog stays open.
 */
function StopDialog(
  props: EngineRunScreenProps & { run: EngineRunPage; onStop: (now: boolean) => void },
): JSX.Element {
  const { run, stopping = null, onStop } = props
  const t = useAppText()
  return (
    <ConfirmDialog
      title={<span dir="auto">{stopTitle(run, t)}</span>}
      confirmLabel={t.t(`RunStop.wrapUp`)}
      cancelLabel={t.t(`RunStop.keep`)}
      busy={stopping !== null}
      busyAction={stopping === `now` ? `secondary` : `confirm`}
      busyLabel={t.t(stopping === `now` ? `RunStop.stopping` : `RunStop.asking`)}
      secondaryAction={{
        label: t.t(`RunStop.now`),
        variant: `danger`,
        onClick: () => onStop(true),
        dataE2E: `engine-run-stop-dialog-now`,
      }}
      onConfirm={() => onStop(false)}
      onCancel={() => props.onStopDialog?.(false)}
      dataE2E="engine-run-stop-dialog"
      confirmDataE2E="engine-run-stop-dialog-wrap"
      cancelDataE2E="engine-run-stop-dialog-keep"
    >
      <Stack>
        <p>{t.t(`RunStop.body`)}</p>
        <ErrorState message={props.stopError} dataE2E="engine-run-stop-error" focusOnAppear />
      </Stack>
    </ConfirmDialog>
  )
}

/**
 * The run wraps up: when it was asked, when it stops by itself, the time left and Stop now. The
 * notice is no live region, so a screen reader never reads the ticking time out; the result of a
 * stop is said in the app's toast.
 */
function WrappingUp(
  props: { stop: { askedAt: string; deadline: string }; now: number; pending: boolean } & {
    onStopNow: () => void
  },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const { stop } = props
  return (
    <Notice
      tone="warning"
      live={false}
      title={t.t(`RunStop.wrapping`, {
        at: format.time(stop.askedAt),
        by: format.time(stop.deadline),
      })}
      action={
        <Button
          variant="danger"
          busy={props.pending}
          busyLabel={t.t(`RunStop.stopping`)}
          onClick={props.onStopNow}
          class={TOUCH_HEIGHT}
          data-e2e="engine-run-stop-now"
        >
          {t.t(`RunStop.now`)}
        </Button>
      }
      data-e2e="engine-run-wrapping-up"
    >
      {t.t(`RunStop.timeLeft`)}
      {` `}
      <Elapsed start={props.now} end={stop.deadline} />
    </Notice>
  )
}

/** The page under its header: the status, the report's sections, the timeline, the facts. */
function RunBody(props: EngineRunScreenProps & { run: EngineRunPage }): JSX.Element {
  const { run, runHref, navigate, singleKeys = false } = props
  const when = useWhen()
  const running = run.status === `running`
  const [ownFollowing, setOwnFollowing] = useState(true)
  const following = props.following ?? ownFollowing
  const setFollowing = (next: boolean) => {
    if (props.following === undefined) setOwnFollowing(next)
    props.onFollowingChange?.(next)
  }
  const body = useRef<HTMLDivElement>(null)
  useHotkeys([
    {
      keys: `i`,
      handler: () =>
        body.current?.querySelector<HTMLElement>(`[data-e2e="engine-run-issue"] a`)
          ?.click(),
    },
    { keys: `.`, handler: () => running && setFollowing(!following) },
    // The run that started just before or just after, in the Runs page's order; none at its ends.
    { keys: `[`, handler: () => run.previousId && navigate?.(runHref(run.previousId)) },
    { keys: `]`, handler: () => run.nextId && navigate?.(runHref(run.nextId)) },
  ], { enabled: singleKeys })
  const t = useAppText()
  const shownFacts = facts(run, when, runHref, t, navigate)
  const wrapping = props.onStop ? wrappingUp(run) : null
  const onAnswer = props.onAnswer
  // Live only online and on the server's answer: the device's copy never passes for live.
  const copyAt = props.readAt ?? null
  const live = props.online !== false && copyAt === null
  const shownAt = copyAt ?? run.now
  const format = useFormat()
  const offerMessage = props.onMessage !== undefined && messageOffered(run)
  const composer = offerMessage && props.messageOpen === true
  const draft = props.messageDraft ?? ``
  // A run that ended under a draft gives it back to copy, never drops it.
  const endedDraft = props.onMessage !== undefined && !offerMessage && draft.trim() !== ``
  return (
    <div ref={body} class="flex flex-col gap-8">
      {live ? null : (
        <OfflineCopy
          page={OfflinePage.Run}
          at={shownAt}
          dataE2E="engine-run-offline"
        />
      )}
      <Status run={run} live={live} at={shownAt} />
      {wrapping
        ? (
          <WrappingUp
            stop={wrapping}
            now={props.now ?? Date.parse(run.now)}
            pending={props.stopping === `now`}
            onStopNow={() => props.onStop?.(true)}
          />
        )
        : null}
      {onAnswer && run.needsYou.length > 0
        ? (
          <NeedsYou
            run={run}
            answering={props.answering}
            notes={props.notes}
            singleKeys={singleKeys}
            navigate={navigate}
            onAnswer={onAnswer}
          />
        )
        : null}
      <Report run={run} />
      {run.events.length || run.messages.length || composer || endedDraft
        ? (
          <Section title={t.t(`RunPage.notes`)} data-e2e="engine-run-notes">
            <Stack gap="lg">
              {run.events.length || run.messages.length
                ? (
                  <Timeline
                    label={t.t(
                      run.messages.length || offerMessage
                        ? `RunMessage.timelineLabel`
                        : `RunPage.notesLabel`,
                    )}
                    items={timelineItems(run, when, format.time, t)}
                    live={running && live}
                    following={running ? following : undefined}
                    onFollowingChange={running ? setFollowing : undefined}
                  />
                )
                : null}
              {composer && props.onMessage
                ? (
                  <MessageComposer
                    run={run}
                    draft={draft}
                    onDraft={(text) => props.onMessageDraft?.(text)}
                    onSend={props.onMessage}
                    pending={props.messaging === true}
                    error={props.messageError ?? null}
                    onCopy={props.messageEnded ? props.onCopyDraft : undefined}
                  />
                )
                : null}
              {endedDraft ? <EndedDraft draft={draft} onCopy={props.onCopyDraft} /> : null}
            </Stack>
          </Section>
        )
        : null}
      {shownFacts.length
        ? (
          <Section title={t.t(`RunPage.facts`)} data-e2e="engine-run-facts">
            <FactList facts={shownFacts} />
          </Section>
        )
        : null}
    </div>
  )
}

/**
 * The run's rows of Now's "Needs you", answered in place: a waiting row as the dock's answer body
 * ({@link AnswerBody}), an answered one as a line that says with what and when, waiting rows
 * first, as on Now. A row's own keys (`1`–`9`, `e`, `n`) work only while focus is in that row, so
 * they never reach another row or the page ({@link useRowKeys}); its buttons' `hotkey` never
 * changes with focus, since a `Button` whose `hotkey` turns on is remounted and loses focus. Once the row that had focus is answered, focus goes to
 * the next waiting row's question, else to the section's heading.
 */
function NeedsYou(
  { run, answering, notes, singleKeys, navigate, onAnswer }: {
    run: EngineRunPage
    answering?: ReadonlyMap<string, AnswerState>
    notes?: AnswerNotes
    singleKeys: boolean
    navigate?: Navigate
    onAnswer: (row: WaitingRow, answer: NowAnswer) => void
  },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const box = useRef<HTMLDivElement>(null)
  // The last row focus was in.
  const last = useRef<string | null>(null)
  useRowKeys(box)
  const rows = [
    ...run.needsYou.filter((row) => row.answer === null),
    ...run.needsYou.filter((row) => row.answer !== null),
  ]
  const waiting = rows.filter((row) => row.answer === null).map(waitingKey)
  useEffect(() => {
    if (last.current === null || waiting.includes(last.current)) return
    last.current = null
    const doc = box.current?.ownerDocument
    if (doc && doc.activeElement && doc.activeElement !== doc.body) return
    const target = box.current?.querySelector<HTMLElement>(ASK_HEADING) ??
      box.current?.querySelector<HTMLElement>(`h2`)
    if (!target) return
    target.tabIndex = -1
    target.focus()
  }, [waiting.join(` `)])
  const now = Date.parse(run.now)
  return (
    <div ref={box}>
      <Section title={t.t(`RunPage.needsYou`)} data-e2e="engine-run-needs-you">
        <div class="flex flex-col gap-6">
          {rows.map((row) => {
            const key = waitingKey(row)
            if (row.answer !== null) {
              const badge = waitingBadge(row.kind, t)
              return (
                <p
                  key={key}
                  class="flex flex-wrap items-center gap-x-2 gap-y-1"
                  data-e2e="engine-run-answered"
                >
                  <Badge text={badge.text} color={badge.color} type="outline" />
                  <span class="min-w-0 wrap-anywhere" dir="auto">{row.title}</span>
                  <span class="text-sm text-muted wrap-anywhere" dir="auto">
                    {answeredLine(
                      row.kind,
                      row.answer,
                      dayAwareTime(format, row.answer.at, new Date()),
                      t,
                    )}
                  </span>
                </p>
              )
            }
            const mine = answering?.get(key)
            return (
              <div
                key={key}
                class="flex flex-col gap-3"
                data-e2e="engine-run-ask"
                onFocusIn={() => last.current = key}
              >
                <AnswerBody
                  notes={notes}
                  row={row}
                  now={now}
                  pending={mine?.pending ?? false}
                  error={mine?.error ?? null}
                  singleKeys={singleKeys}
                  navigate={navigate}
                  onAnswer={(answer) => onAnswer(row, answer)}
                  headingLevel={3}
                />
              </div>
            )
          })}
        </div>
      </Section>
    </div>
  )
}

/**
 * The status badge with its meaning as text, the "Now:" line while the run goes, and one muted
 * line of figures: project · model · started · duration · cost, each left out without a value. Not
 * `live`, a running run shows no meaning or "Now:" line, and its duration stops `at` (ISO).
 */
function Status(
  { run, live, at }: { run: EngineRunPage; live: boolean; at: string },
): JSX.Element {
  const when = useWhen()
  const t = useAppText()
  const running = run.status === `running`
  const label = runLabel(run, t)
  // On a copy, a running run's "Working now" would claim what the copy cannot know.
  const meaning = running && !live ? null : statusLine(run, t)
  const showCost = run.costMicros !== null && !(running && run.costMicros === 0)
  const figures: ComponentChildren[] = [
    projectLabel(run.project),
    run.model ? <AgentText key="model" as="span" verbatim text={run.model} /> : null,
    <span key="started">
      <Rich
        parts={t.parts(`RunPage.started`, { when: when(run.startedAt) })}
        tags={{ at: (text) => <time dateTime={run.startedAt}>{text}</time> }}
      />
    </span>,
    // Its own direction keeps an Arabic "49 ث" whole beside the English time before it.
    <span key="duration" dir="auto" data-e2e="engine-run-elapsed">
      <Elapsed
        start={run.startedAt}
        end={run.endedAt ?? (live ? undefined : at)}
        labels={{ duration: (ms) => duration(ms / 1000, t.language) }}
      />
    </span>,
    showCost
      ? (
        <span key="cost" class="tabular-nums">
          {running
            ? t.t(`RunPage.costSoFar`, { cost: usdMicros(run.costMicros ?? 0) })
            : usdMicros(run.costMicros ?? 0)}
        </span>
      )
      : null,
  ].filter((part) => part !== null)
  return (
    <div class="flex flex-col items-start gap-2" data-e2e="engine-run-status">
      <p class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusMark status={label.status} label={label.text} />
        {meaning
          ? <span class="wrap-anywhere" data-e2e="engine-run-meaning">{meaning}</span>
          : null}
      </p>
      {running && live && run.activity
        ? (
          <p data-e2e="engine-run-activity">
            <span class="font-medium">{t.t(`RunPage.now`)}</span>
            {` `}
            <AgentText as="span" verbatim text={run.activity} />
          </p>
        )
        : null}
      <p class="text-sm text-muted wrap-anywhere" data-e2e="engine-run-figures">
        {figures.map((part, i) => (
          <span key={i}>
            {i > 0 ? ` · ` : null}
            {part}
          </span>
        ))}
      </p>
    </div>
  )
}

/** A report section, drawn only by a caller that has something to put in it. */
function Part(
  { title, lead, children }: { title: string; lead?: string; children: ComponentChildren },
): JSX.Element {
  return <Section title={title} description={lead}>{children}</Section>
}

/** A list of the run's own lines, each formatted inline. */
function TextList({ items }: { items: string[] }): JSX.Element {
  return (
    <ul class="flex list-disc flex-col gap-1 ps-6">
      {items.map((item, i) => (
        <li key={i}>
          <AgentText as="span" text={item} />
        </li>
      ))}
    </ul>
  )
}

/**
 * The report's sections, each only when it has content: what happened, the pull requests and the
 * handoff first, then the rest. While the run goes, "What happened" says the report comes later.
 */
function Report({ run }: { run: EngineRunPage }): JSX.Element {
  const r = run.report
  const running = run.status === `running`
  const t = useAppText()
  return (
    <>
      {r?.injection
        ? (
          <Notice tone="danger" title={t.t(`RunPage.injectionTitle`)}>
            <p class="mb-1 text-sm">{t.t(`RunPage.injectionLead`)}</p>
            <AgentText verbatim text={r.injection} />
          </Notice>
        )
        : null}
      {r?.summary
        ? (
          <Part title={t.t(`RunPage.whatHappened`)}>
            <AgentText text={r.summary} />
          </Part>
        )
        : running
        ? (
          <Part title={t.t(`RunPage.whatHappened`)}>
            <p class="text-sm text-muted">{t.t(`RunPage.reportLater`)}</p>
          </Part>
        )
        : null}
      {r?.prs.length
        ? (
          <Part title={t.t(`RunPage.prs`)}>
            <ul class="flex flex-col gap-1">
              {r.prs.map((url, i) => (
                <li key={i}>
                  <PrLink url={url} />
                </li>
              ))}
            </ul>
          </Part>
        )
        : null}
      {r?.handoff
        ? (
          <Part title={t.t(`RunPage.handoff`)}>
            <AgentText text={r.handoff} />
          </Part>
        )
        : null}
      {r?.needsOwner
        ? (
          <Part title={t.t(`RunPage.askedFor`)}>
            <AgentText text={r.needsOwner} />
          </Part>
        )
        : null}
      {r?.waitsOn.length
        ? (
          <Part title={t.t(`RunPage.waitsOn`)} lead={t.t(`RunPage.waitsOnLead`)}>
            <ul class="flex flex-wrap gap-x-4 gap-y-1">
              {r.waitsOn.map((issue, i) => (
                <li key={i}>
                  <IssueLink issue={issue} />
                </li>
              ))}
            </ul>
          </Part>
        )
        : null}
      {r?.alert
        ? (
          <Part title={t.t(`RunPage.alert`)}>
            <AgentText text={r.alert} />
          </Part>
        )
        : null}
      {r?.goodNews
        ? (
          <Part title={t.t(`RunPage.goodNews`)}>
            <AgentText text={r.goodNews} />
          </Part>
        )
        : null}
      {run.mode === RunMode.Plan ? <PlanParts run={run} /> : null}
      {run.issue && run.links.length
        ? (
          <Part title={t.t(`RunPage.relations`)}>
            <Relations links={run.links} issue={run.issue} />
          </Part>
        )
        : null}
      {r?.noticed.length
        ? (
          <Part title={t.t(`RunPage.noticed`)}>
            <TextList items={r.noticed} />
          </Part>
        )
        : null}
      {run.lessons.length
        ? (
          <Part title={t.t(`RunPage.lessons`)}>
            <ul class="flex flex-col gap-6">
              {run.lessons.map((lesson, i) => (
                <li key={i} class="flex flex-col gap-1">
                  <AgentText
                    as="span"
                    verbatim
                    class="text-xs text-muted"
                    text={[
                      lesson.kind,
                      lesson.minutes ? duration(lesson.minutes * 60, t.language) : null,
                    ]
                      .filter(Boolean).join(` · `)}
                  />
                  <AgentText text={lesson.detail} />
                </li>
              ))}
            </ul>
          </Part>
        )
        : null}
    </>
  )
}

/** A planning run's order and the relations it proposed, each with its reason, when it has them. */
function PlanParts({ run }: { run: EngineRunPage }): JSX.Element {
  const r = run.report
  const t = useAppText()
  // An issue of another repository than the planned one is named with its repository.
  const own = `${run.repo}#0`
  return (
    <>
      {r?.order.length
        ? (
          <Part title={t.t(`RunPage.queueOrder`)} lead={t.t(`RunPage.queueOrderLead`)}>
            <ol class="flex list-decimal flex-col gap-1 ps-6">
              {r.order.map((issue, i) => (
                <li key={i}>
                  <IssueLink issue={issue} from={own} />
                </li>
              ))}
            </ol>
          </Part>
        )
        : null}
      {r?.relations.length
        ? (
          <Part title={t.t(`RunPage.proposed`)}>
            <ul class="flex flex-col gap-1">
              {r.relations.map((relation, i) => (
                <li key={i} class="wrap-anywhere">
                  <Rich
                    parts={t.parts(
                      relation.kind === `blocked_by` ? `RunPage.blockedBy` : `RunPage.relatedTo`,
                      { from: relation.from, to: relation.to },
                    )}
                    tags={{
                      from: () => <IssueLink issue={relation.from} from={own} />,
                      to: () => <IssueLink issue={relation.to} from={own} />,
                    }}
                  />
                  {relation.reason ? `: ` : null}
                  {relation.reason ? <AgentText as="span" text={relation.reason} /> : null}
                </li>
              ))}
            </ul>
          </Part>
        )
        : null}
    </>
  )
}

/** The issue's relations by kind, each a link to GitHub; a blocker also shows open or closed. */
function Relations({ links, issue }: { links: RunLink[]; issue: string }): JSX.Element {
  const t = useAppText()
  return (
    <dl class="flex flex-col gap-1">
      {RELATION_KINDS.map(([kind, key]) => {
        const label = t.t(key)
        const mine = links.filter((link) => link.kind === kind)
        return mine.length
          ? (
            <div key={kind} class="flex flex-wrap gap-x-2">
              <dt class="text-muted">{label}</dt>
              <dd>
                <ul class="flex flex-wrap gap-x-4 gap-y-1">
                  {mine.map((link) => (
                    <li key={link.issue}>
                      <IssueLink issue={link.issue} from={issue} />
                      {kind === `blocked_by` && link.open !== null
                        ? (
                          <span class="text-muted">
                            {` `}
                            {t.t(link.open ? `RunPage.open` : `RunPage.closed`)}
                          </span>
                        )
                        : null}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )
          : null
      })}
    </dl>
  )
}

/**
 * The facts the header's line does not carry, each only with a value: the issue with its full
 * title, turns, review rounds, CI wait and the run it picks up from.
 */
function facts(
  run: EngineRunPage,
  when: (at: string) => string,
  runHref: (id: string) => string,
  t: Translator<string>,
  navigate?: Navigate,
): Fact[] {
  const all: (Fact | null)[] = [
    run.issue
      ? {
        label: t.t(`RunPage.issue`),
        value: (
          <span class="wrap-anywhere" data-e2e="engine-run-issue">
            <IssueLink issue={run.issue} />
            {run.title ? ` ` : null}
            {run.title ? <AgentText as="span" verbatim text={run.title} /> : null}
          </span>
        ),
      }
      : null,
    run.turns === null ? null : { label: t.t(`RunPage.turns`), value: run.turns },
    run.reviewRounds === null
      ? null
      : { label: t.t(`RunPage.reviewRounds`), value: run.reviewRounds },
    run.ciWaitSec === null
      ? null
      : { label: t.t(`RunPage.ciWait`), value: duration(run.ciWaitSec, t.language) },
    run.parent
      ? {
        label: t.t(`RunPage.picksUpFrom`),
        value: (
          <Link
            class={LINK}
            href={runHref(run.parent.id)}
            navigate={navigate}
            data-e2e="engine-run-parent"
          >
            {runNameAt(
              { issue: run.parent.issue, mode: run.parent.mode ?? undefined },
              when(run.parent.startedAt),
              t,
            )}
          </Link>
        ),
      }
      : null,
  ]
  return all.filter((fact): fact is Fact => fact !== null)
}

/**
 * The message form under the timeline (spy4x/ringmaster#512): it takes focus when it opens, and
 * its live region says "Instructions sent." once a send lands and "The agent read them." once a
 * message sent while this page was open has been shown to the agent.
 */
function MessageComposer(
  props: {
    run: EngineRunPage
    draft: string
    onDraft: (text: string) => void
    onSend: (text: string) => void
    pending: boolean
    error: string | null
    /** Copies the draft from next to the error, for a send refused because the run had ended. */
    onCopy?: (text: string) => void
  },
): JSX.Element {
  const t = useAppText()
  const field = useRef<HTMLTextAreaElement>(null)
  const onCopy = props.onCopy
  const announce = useMessageAnnouncement(props.run.messages, props.pending, props.error)
  useEffect(() => focusMessageField(field.current), [])
  return (
    <TextComposer
      id={MESSAGE_FIELD}
      label={t.t(`RunMessage.label`)}
      hint={t.t(`RunMessage.hint`)}
      keys={
        <Rich parts={t.parts(`RunMessage.keys`)} tags={{ send: () => <Kbd keys="mod+enter" /> }} />
      }
      submit={t.t(`RunMessage.send`)}
      submitting={t.t(`RunMessage.sending`)}
      empty={t.t(`RunMessage.empty`)}
      max={RUN_MESSAGE_MAX}
      announce={announce}
      draft={props.draft}
      onDraft={props.onDraft}
      onSend={props.onSend}
      pending={props.pending}
      error={props.error}
      errorAction={onCopy && props.draft.trim() !== ``
        ? (
          <Button
            variant="secondary"
            class={TOUCH_HEIGHT}
            onClick={() => onCopy(props.draft.trim())}
            data-e2e="engine-run-message-error-copy"
          >
            {t.t(`RunMessage.copy`)}
          </Button>
        )
        : undefined}
      fieldRef={field}
      dataE2E={{
        form: `engine-run-message-form`,
        input: `engine-run-message-input`,
        submit: `engine-run-message-send`,
        error: `engine-run-message-error`,
      }}
    />
  )
}

/**
 * What the message form's live region says: "Instructions sent." once a send on its way ends
 * without an error, then "The agent read them." once a message that was not on the page when it
 * opened gets the time it was read. A new send clears it, so the same words are said again.
 */
function useMessageAnnouncement(
  messages: RunMessage[],
  pending: boolean,
  error: string | null,
): string {
  const t = useAppText()
  const [said, setSaid] = useState(``)
  const known = useRef<Set<string> | null>(null)
  known.current ??= new Set(messages.map((message) => message.id))
  const delivered = useRef(new Set<string>())
  const wasPending = useRef(pending)
  useEffect(() => {
    if (pending && !wasPending.current) setSaid(``)
    if (!pending && wasPending.current && error === null) setSaid(t.t(`RunMessage.sent`))
    wasPending.current = pending
  }, [pending, error])
  useEffect(() => {
    for (const message of messages) {
      if (known.current?.has(message.id) || message.deliveredAt === null) continue
      if (delivered.current.has(message.id)) continue
      delivered.current.add(message.id)
      setSaid(t.t(`RunMessage.delivered`))
    }
  }, [messages])
  return said
}

/** A run that ended under an unsent draft: the draft, read-only, and Copy. */
function EndedDraft(props: { draft: string; onCopy?: (text: string) => void }): JSX.Element {
  const t = useAppText()
  return (
    <Notice
      tone="info"
      live={false}
      title={t.t(`RunMessage.endedDraft`)}
      action={props.onCopy
        ? (
          <Button
            variant="secondary"
            class={TOUCH_HEIGHT}
            onClick={() => props.onCopy?.(props.draft.trim())}
            data-e2e="engine-run-message-copy"
          >
            {t.t(`RunMessage.copy`)}
          </Button>
        )
        : undefined}
      data-e2e="engine-run-message-ended"
    >
      <AgentText verbatim text={props.draft.trim()} />
    </Notice>
  )
}

/**
 * The timeline's entries, oldest first: the run's events and the owner's messages, merged by
 * time, an event before a message of the same moment. An event's id is its time and kind, with a
 * count for entries that share both, so it stays the same when the API drops the oldest of a long
 * run's events and a live timeline counts only the entries that are really new; a message's is
 * its own id.
 */
function timelineItems(
  run: Pick<EngineRunPage, `events` | `messages` | `status`>,
  when: (at: string) => string,
  time: (at: string) => string,
  t: Translator<string>,
): TimelineItem[] {
  const seen = new Map<string, number>()
  const events = run.events.map((event) => {
    const key = `${event.at} ${event.kind}`
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    return timelineItem(event, `${key} ${n}`, when, t)
  })
  const messages = run.messages.map((message) =>
    messageItem(message, run.status === `running`, when, time, t)
  )
  // `sort` is stable, so entries of one moment keep their order: the events, then the messages.
  return [...events, ...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/**
 * A message's entry: "You", the text as untrusted text, and whether the agent read it. One not
 * read while the run goes waits for the lead's next tool call; once the run ended, it never will
 * be.
 */
function messageItem(
  message: RunMessage,
  running: boolean,
  when: (at: string) => string,
  time: (at: string) => string,
  t: Translator<string>,
): TimelineItem {
  const lost = message.deliveredAt === null && !running
  const status = message.deliveredAt !== null
    ? t.t(`RunMessage.deliveredAt`, { time: time(message.deliveredAt) })
    : t.t(lost ? `RunMessage.notDelivered` : `RunMessage.waiting`)
  return {
    id: `message ${message.id}`,
    title: t.t(`RunMessage.you`),
    at: message.sentAt,
    when: when(message.sentAt),
    description: (
      <>
        <AgentText as="span" verbatim class="block" text={message.text} />
        <span class="block text-muted" data-e2e="engine-run-message-status">{status}</span>
      </>
    ),
    tone: lost ? `warning` : `neutral`,
    dataE2E: `engine-run-message-entry`,
  }
}

/** A timeline entry: a note is the run's own text, the rest is the old engine's record. */
function timelineItem(
  event: RunEvent,
  id: string,
  when: (at: string) => string,
  t: Translator<string>,
): TimelineItem {
  const note = event.kind === `note`
  return {
    id,
    title: note
      ? <AgentText as="span" class="font-normal" text={event.detail} />
      : eventTitle(event.kind, t),
    at: event.at,
    when: when(event.at),
    description: note || event.kind === `stop` ? null : (
      <AgentText
        as="span"
        verbatim
        text={event.kind === `end` ? endedLine(event.detail, t) : event.detail}
      />
    ),
    tone: event.kind === `over100` ? `warning` : `neutral`,
  }
}
