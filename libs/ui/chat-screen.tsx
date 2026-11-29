/**
 * Chat (spy4x/ringmaster#513): the owner asks about one run, or about all runs, and a read-only
 * run answers. {@link NewChatScreen} asks the first question and lists the chats asked in last;
 * {@link ChatScreen} shows one chat, each answer with its cost and its run, and asks follow-ups.
 * Every text a run wrote, and every question, is untrusted and renders through `AgentText`.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { IconChevronDown, IconPlus } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Field } from "@spy4x/preact-ui/field"
import { useFormat } from "@spy4x/preact-ui/format"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Textarea } from "@spy4x/preact-ui/input"
import { Kbd } from "@spy4x/preact-ui/kbd"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import {
  CHAT_TEXT_MAX,
  type ChatAnswer,
  type ChatListRow,
  type ChatTurn,
  type EngineChat,
} from "@domain/engine"
import { AgentText, LINK } from "./engine-parts.tsx"
import { duration, runStatus, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./i18n.ts"
import { type Navigate, ScreenForm } from "./progressive.tsx"

/** The ask form's state and callbacks, the same on both screens. */
export interface ChatAskProps {
  /** Whether this person may ask: an administrator. Left false, the form is not drawn. */
  canAsk: boolean
  /** The question typed so far. */
  draft: string
  onDraft: (text: string) => void
  /** Asks the trimmed `text`; never called with an empty one. */
  onAsk: (text: string) => void
  /** A question on its way: the form is disabled and refuses a second submit. */
  pending: boolean
  /** Why the last question was not recorded: the API's words, or `null` words for none. */
  sendError: { message: string | null } | null
  /** Follows a link without a page load: the app's router. Left out, links load the page. */
  navigate?: Navigate
}

export interface NewChatScreenProps extends ChatAskProps {
  /**
   * The run the new chat asks about: its page's address and, once read, its title; `null` for a
   * chat about all runs.
   */
  about: { href: string; title: string | null } | null
  /** The chats asked in last (about `about`'s run only, when given); `null` until they load. */
  chats: ChatListRow[] | null
  /** Why the chats could not be read, or `null`. */
  error: string | null
  onRetry: () => void
  chatHref: (id: string) => string
}

export interface ChatScreenProps extends ChatAskProps {
  /** The chat, or `null` while it loads, when it could not be read, or when there is none. */
  chat: EngineChat | null
  error: string | null
  /** The id asked for when there is no such chat, else `null`. */
  missing: string | null
  onRetry: () => void
  /** The chats page: the way back, and New chat. */
  chatsHref: string
  runHref: (id: string) => string
  /** The turn this page just asked: focus moves to its answer once it shows. */
  asked: string | null
}

/** A row's whole area is its link, through a stretched `::after`, as on Runs. */
const ROW_LINK =
  `font-medium line-clamp-2 wrap-anywhere after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus`

/** Whether `chat` waits on an answer: its last question has no run yet, or its run still runs. */
export const chatBusy = (chat: EngineChat): boolean => {
  const last = chat.turns.at(-1)
  return last !== undefined && (last.answer === null || last.answer.status === `running`)
}

/** The first question, then a new chat's page: what to ask, about what, and the chats so far. */
export function NewChatScreen(props: NewChatScreenProps): JSX.Element {
  const t = useAppText()
  const { about, chats, navigate } = props
  return (
    <Stack gap="lg">
      <PageHeader
        title={t.t(`Chat.title`)}
        back={about ? { href: about.href, label: t.t(`Chat.backToRun`) } : undefined}
        navigate={navigate}
        subtitle={<About about={about} navigate={navigate} />}
        titleDataE2E="chat-title"
      />
      {props.canAsk
        ? <AskForm {...props} label={t.t(`Chat.question`)} autofocus />
        : <p class="text-sm text-muted" data-e2e="chat-read-only">{t.t(`Chat.readOnly`)}</p>}
      <Section title={about ? t.t(`Chat.recentAbout`) : t.t(`Chat.recent`)}>
        {chats === null && props.error
          ? (
            <div class="flex flex-col items-start gap-3">
              <ErrorState message={t.t(`Chat.listError`)} dataE2E="chat-list-error" />
              <Button variant="secondary" class="min-h-11 sm:min-h-9" onClick={props.onRetry}>
                {t.t(`Chat.retry`)}
              </Button>
            </div>
          )
          : chats === null
          ? (
            <div role="status" aria-label={t.t(`Chat.loadingList`)}>
              <LoadingSkeleton rows={3} />
            </div>
          )
          : chats.length === 0
          ? (
            // The list's card with the empty state in its body's place: no dashed box.
            <Card data-e2e="chat-list-empty">
              <EmptyState
                inset
                title={t.t(`Chat.noChats`)}
                description={t.t(about ? `Chat.noChatsAboutLead` : `Chat.noChatsLead`)}
              />
            </Card>
          )
          : (
            <ul
              class="divide-y divide-subtle rounded-lg border border-subtle bg-surface"
              data-e2e="chat-list"
            >
              {chats.map((row) => (
                <ChatRow key={row.id} row={row} href={props.chatHref(row.id)} navigate={navigate} />
              ))}
            </ul>
          )}
      </Section>
    </Stack>
  )
}

function ChatRow(
  { row, href, navigate }: { row: ChatListRow; href: string; navigate?: Navigate },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const meta = [
    t.t(`Chat.turns`, { count: row.turns }),
    row.costMicros === null ? null : usdMicros(row.costMicros),
  ].filter((part) => part !== null)
  return (
    <li class="relative flex min-h-14 flex-col gap-1 px-4 py-3 sm:px-6" data-e2e="chat-row">
      <Link href={href} navigate={navigate} class={ROW_LINK}>
        <span dir="auto">{row.firstQuestion}</span>
      </Link>
      {/* Each part keeps its own direction: an English time or a dollar sum reads the same in Arabic. */}
      <p class="flex flex-wrap gap-x-2 text-sm text-muted">
        <time dir="auto" dateTime={row.lastAskedAt}>{format.relative(row.lastAskedAt)}</time>
        {meta.map((part) => [
          <span key={`${part}-dot`} aria-hidden="true">·</span>,
          <span key={part} dir="auto" class="tabular-nums">{part}</span>,
        ])}
      </p>
    </li>
  )
}

/** What a chat asks about: a link to its run, or all runs. */
function About(
  { about, navigate }: {
    about: { href: string; title: string | null } | null
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  if (about === null) return <span data-e2e="chat-about">{t.t(`Chat.aboutAll`)}</span>
  return (
    <span data-e2e="chat-about">
      <Rich
        parts={t.parts(`Chat.aboutRun`, { title: about.title ?? t.t(`Chat.thisRun`) })}
        tags={{
          run: (words) => (
            <Link href={about.href} navigate={navigate} class={LINK}>
              <bdi>{words}</bdi>
            </Link>
          ),
        }}
      />
    </span>
  )
}

/** One chat: its questions and answers, oldest first, then the follow-up form. */
export function ChatScreen(props: ChatScreenProps): JSX.Element {
  const t = useAppText()
  const { chat, navigate } = props
  const header = (title: string) => (
    <PageHeader
      title={title}
      heading={
        <span dir="auto" class="block truncate sm:whitespace-normal sm:wrap-anywhere">{title}</span>
      }
      back={{ href: props.chatsHref, label: t.t(`Chat.backToChats`) }}
      navigate={navigate}
      subtitle={chat
        ? (
          <About
            about={chat.about
              ? { href: props.runHref(chat.about.id), title: chat.about.title ?? chat.about.name }
              : null}
            navigate={navigate}
          />
        )
        : undefined}
      action={props.canAsk
        ? (
          <PageAction
            label={t.t(`Chat.newChat`)}
            Icon={IconPlus}
            href={props.chatsHref}
            navigate={navigate}
            variant="secondary"
            dataE2E="chat-new"
          />
        )
        : undefined}
      titleDataE2E="chat-title"
    />
  )
  if (!chat) {
    return (
      <Stack gap="lg">
        {header(props.missing === null ? t.t(`Chat.title`) : t.t(`Chat.missingTitle`))}
        {props.missing !== null
          ? (
            <p class="wrap-anywhere text-muted" data-e2e="chat-missing">
              {t.t(`Chat.missing`, { id: props.missing })}
            </p>
          )
          : props.error
          ? (
            <div class="flex flex-col items-start gap-3">
              <ErrorState message={t.t(`Chat.error`)} dataE2E="chat-error" />
              <Button variant="secondary" class="min-h-11 sm:min-h-9" onClick={props.onRetry}>
                {t.t(`Chat.retry`)}
              </Button>
            </div>
          )
          : (
            <div role="status" aria-label={t.t(`Chat.loading`)} data-e2e="chat-loading">
              <LoadingSkeleton rows={6} />
            </div>
          )}
      </Stack>
    )
  }
  const busy = chatBusy(chat)
  return (
    <Stack gap="lg">
      {header(chat.turns[0]?.text ?? t.t(`Chat.title`))}
      <Turns chat={chat} runHref={props.runHref} navigate={navigate} asked={props.asked} />
      {!props.canAsk
        ? <p class="text-sm text-muted" data-e2e="chat-read-only">{t.t(`Chat.readOnly`)}</p>
        : busy
        ? <p class="text-sm text-muted" data-e2e="chat-busy">{t.t(`Chat.busy`)}</p>
        : <AskForm {...props} label={t.t(`Chat.followUp`)} />}
    </Stack>
  )
}

function Turns(
  { chat, runHref, navigate, asked }: {
    chat: EngineChat
    runHref: (id: string) => string
    navigate?: Navigate
    asked: string | null
  },
): JSX.Element {
  const t = useAppText()
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<string | null>(null)
  // The question just asked: focus moves to its answer once, so a screen reader hears its state.
  useEffect(() => {
    if (asked === null || focused.current === asked) return
    const answer = list.current?.querySelector<HTMLElement>(`[data-turn="${asked}"] [data-answer]`)
    if (!answer) return
    focused.current = asked
    answer.focus()
  }, [asked, chat.turns.length])
  return (
    // The log role announces an answer as it arrives; on the list itself it would hide the list.
    <div ref={list} role="log" aria-label={t.t(`Chat.log`)} data-e2e="chat-turns">
      <ol class="flex flex-col gap-8">
        {chat.turns.map((turn) => (
          <Turn key={turn.id} turn={turn} runHref={runHref} navigate={navigate} />
        ))}
      </ol>
    </div>
  )
}

function Turn(
  { turn, runHref, navigate }: {
    turn: ChatTurn
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  return (
    <li class="flex flex-col gap-3" data-turn={turn.id} data-e2e="chat-turn">
      <div class="flex flex-col items-end gap-1">
        <div class="max-w-[85%] rounded-lg bg-selected-soft px-4 py-3" data-e2e="chat-question">
          <span class="sr-only">{t.t(`Chat.youAsked`)}</span>
          <AgentText text={turn.text} />
        </div>
        <time dir="auto" class="text-xs text-muted" dateTime={turn.askedAt}>
          {format.time(turn.askedAt)}
        </time>
      </div>
      <div
        tabIndex={-1}
        data-answer
        class="flex flex-col gap-2 rounded-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        data-e2e="chat-answer"
      >
        <span class="sr-only">{t.t(`Chat.answer`)}</span>
        {turn.answer === null
          ? <StatusMark status="waiting" label={t.t(`Chat.waiting`)} />
          : <Answer answer={turn.answer} runHref={runHref} navigate={navigate} />}
      </div>
    </li>
  )
}

function Answer(
  { answer, runHref, navigate }: {
    answer: ChatAnswer
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  const running = answer.status === `running`
  const status = runStatus(answer.status)
  const seconds = answer.endedAt === null
    ? null
    : (Date.parse(answer.endedAt) - Date.parse(answer.startedAt)) / 1000
  return (
    <>
      {running
        ? <StatusMark status="running" label={t.t(`Chat.answering`)} />
        : answer.text
        ? (
          <div data-e2e="chat-answer-text">
            <AgentText text={answer.text} />
          </div>
        )
        : answer.error || status.status === `failed`
        ? (
          <p class="text-danger wrap-anywhere" data-e2e="chat-answer-failed">
            {answer.error
              ? t.t(`Chat.failed`, { error: answer.error })
              : t.t(`Chat.failedNoReason`)}
          </p>
        )
        : <p class="text-muted">{t.t(`Chat.noAnswer`)}</p>}
      {answer.tools.length > 0
        ? (
          <details class="group/tools text-sm" data-e2e="chat-tools">
            {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
            <summary class="flex min-h-11 w-fit cursor-pointer items-center gap-1 sm:min-h-9 rounded-xs text-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus">
              {t.t(`Chat.tools`, { count: answer.tools.length })}
              <IconChevronDown
                aria-hidden="true"
                class="size-4 shrink-0 transition-transform group-open/tools:rotate-180"
              />
            </summary>
            <ol class="mt-2 flex flex-col gap-1 border-s border-subtle ps-3">
              {answer.tools.map((tool, index) => (
                <li key={`${tool.at}-${index}`} class="text-muted">
                  <AgentText as="span" text={tool.detail} />
                </li>
              ))}
            </ol>
          </details>
        )
        : null}
      <p class="flex flex-wrap items-center gap-x-2 text-sm text-muted" data-e2e="chat-answer-meta">
        {answer.costMicros === null
          ? null
          : (
            <span dir="auto" class="tabular-nums" data-e2e="chat-answer-cost">
              {usdMicros(answer.costMicros)}
            </span>
          )}
        {seconds === null ? null : <span dir="auto" class="tabular-nums">{duration(seconds)}</span>}
        <Link
          href={runHref(answer.runId)}
          navigate={navigate}
          class={`${LINK} inline-flex min-h-11 items-center text-accent sm:min-h-9`}
          data-e2e="chat-answer-run"
        >
          {t.t(`Chat.openRun`)}
        </Link>
      </p>
    </>
  )
}

/**
 * The question's form: a labelled text area, its hint, and Ask. An empty question focuses the
 * field with its error; Ctrl+Enter (⌘+Enter on a Mac) asks from inside the field. The API's
 * refusal shows under the form and takes focus.
 */
function AskForm(props: ChatAskProps & { label: string; autofocus?: boolean }): JSX.Element {
  const t = useAppText()
  const field = useRef<HTMLTextAreaElement>(null)
  const [empty, setEmpty] = useState(false)
  const ask = (data: FormData) => {
    const text = String(data.get(`text`) ?? ``).trim()
    setEmpty(text === ``)
    if (text === ``) {
      field.current?.focus()
      return
    }
    props.onAsk(text)
  }
  return (
    <ScreenForm pending={props.pending} onSubmit={ask}>
      <div class="flex min-w-0 flex-col gap-3" data-e2e="chat-form">
        <Field
          id="chat-question"
          label={props.label}
          error={empty && props.draft.trim() === `` ? t.t(`Chat.empty`) : null}
          hint={t.t(`Chat.hint`)}
        >
          <Textarea
            ref={field}
            name="text"
            rows={3}
            dir="auto"
            autofocus={props.autofocus}
            class="min-h-24 field-sizing-content"
            maxLength={CHAT_TEXT_MAX}
            value={props.draft}
            data-e2e="chat-input"
            onInput={(event) => props.onDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === `Enter` && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
        </Field>
        <div class="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
          <p class="hidden text-xs leading-6 text-muted pointer-fine:block">
            <Rich parts={t.parts(`Chat.keys`)} tags={{ send: () => <Kbd keys="mod+enter" /> }} />
          </p>
          <Button
            type="submit"
            class="w-full min-h-11 sm:w-auto sm:min-h-9"
            data-e2e="chat-ask"
          >
            {props.pending ? t.t(`Chat.asking`) : t.t(`Chat.ask`)}
          </Button>
        </div>
      </div>
      {props.sendError
        ? (
          <ErrorState
            class="mt-3"
            focusOnAppear
            message={props.sendError.message ?? t.t(`Chat.sendFailed`)}
            dataE2E="chat-send-error"
          />
        )
        : null}
    </ScreenForm>
  )
}
