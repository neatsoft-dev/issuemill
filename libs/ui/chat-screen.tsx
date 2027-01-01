/**
 * Chat (spy4x/ringmaster#513): the owner asks anything, or about one run or the recent runs, and a
 * read-only run answers. {@link NewChatScreen} asks the first question in the context the owner
 * picks; {@link ChatScreen} shows one chat, each answer with its cost and its run, and asks
 * follow-ups. Both open the chats asked in last on demand. Every text a run wrote, and every
 * question, is untrusted and renders through `AgentText`: an answer formatted, a question and a
 * tool call verbatim.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import {
  IconChevronDown,
  IconClock,
  IconImage,
  IconPlus,
  IconSpinner,
  IconXMark,
} from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { FileInput } from "@spy4x/preact-ui/file-input"
import { useFormat } from "@spy4x/preact-ui/format"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Kbd } from "@spy4x/preact-ui/kbd"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { Lightbox } from "@spy4x/preact-ui/lightbox"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Modal } from "@spy4x/preact-ui/modal"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { SegmentedControl } from "@spy4x/preact-ui/segmented-control"
import { StatusMark } from "@spy4x/preact-ui/status-mark"
import { TOUCH_HEIGHT, TOUCH_TARGET } from "@spy4x/preact-ui/touch-target"
import {
  CHAT_IMAGE_TYPES,
  CHAT_TEXT_MAX,
  type ChatAnswer,
  type ChatContextName,
  type ChatListRow,
  type ChatTurn,
  type EngineChat,
} from "@domain/engine"
import {
  AgentText,
  LINK,
  OfflineCopy,
  OfflinePage,
  ReadFailure,
  ROW_LINK,
} from "./engine-parts.tsx"
import { duration, runStatus, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { type Message, messageText } from "./shell/message.ts"
import type { Navigate } from "./shell/progressive.tsx"
import { TextComposer } from "./text-composer.tsx"
import { type DictationProps, useChatDictation } from "./chat-dictation.tsx"

/** The question's image: the stored one's id, if any, and whether another is on its way. */
export interface ChatImageDraft {
  id: string | null
  uploading: boolean
}

/** The ask form's state and callbacks, the same on both screens. */
export interface ChatAskProps extends DictationProps {
  /** Whether this person may ask: an administrator. Left false, the form is not drawn. */
  canAsk: boolean
  /**
   * The question typed so far. The app passes a signal, and only the form reads `.value`, so a key
   * draws the form alone, not the turns.
   */
  draft: { readonly value: string }
  onDraft: (text: string) => void
  /** Asks the trimmed `text`; never called with an empty one. */
  onAsk: (text: string) => void
  /** A question on its way: the form is disabled and refuses a second submit. */
  pending: boolean
  /** Why the last question was not recorded: the API's words, or `null` words for none. */
  sendError: { message: string | null } | null
  /** The image to send with the question, or `null`. */
  image: ChatImageDraft | null
  /** Why an image was not attached or sent: a catalog key, the API's words, or `null`. */
  imageError: Message | null
  /** The address of an uploaded image's bytes. */
  imageSrc: (id: string) => string
  /** A file picked or pasted; the app checks and uploads it. */
  onImage: (file: File) => void
  onRemoveImage: () => void
  /** The owner picked another context; the app opens a new chat in it, never edits this one. */
  onContext: (context: ChatContextName) => void
  /** Follows a link without a page load: the app's router. Left out, links load the page. */
  navigate?: Navigate
}

/** The chats asked in last, which both screens open on demand. */
export interface ChatHistoryProps {
  /** The chats, newest first; `null` until they load. */
  chats: ChatListRow[] | null
  hasMore?: boolean
  listReadAt: string | null
  /** Why the chats (or the open chat) could not be read, or `null`. */
  error: string | null
  onRetry: () => void
  chatHref: (id: string) => string
  /** The history was opened: a chat's page reads its list now. */
  onHistory?: () => void
}

export interface NewChatScreenProps extends ChatAskProps, ChatHistoryProps {
  /** What the answer may read, as the page's address chose it. */
  context: ChatContextName
  /** The run named in the address, even while another context is selected. */
  run: string | null
  /**
   * The run the new chat asks about: its page's address and, once read, its title; `null` unless
   * the context is `run`. The history narrows to that run's chats then.
   */
  about: { href: string; title: string | null } | null
}

export interface ChatScreenProps extends ChatAskProps, ChatHistoryProps {
  /** The chat, or `null` while it loads, when it could not be read, or when there is none. */
  chat: EngineChat | null
  chatReadAt: string | null
  error: string | null
  /** The id asked for when there is no such chat, else `null`. */
  missing: string | null
  onRetry: () => void
  /** The chats page: the way back, and New chat. */
  chatsHref: string
  runHref: (id: string) => string
  /** The turn this page just asked: focus moves to its answer once it shows. */
  asked: string | null
  /** Asks the last turn again, after its run ended without an answer; the app calls `engine.chat.retry`. */
  onRetryTurn: (turnId: string) => void
  /** A retry on its way: Retry is disabled, so a second click asks nothing. */
  retrying: boolean
  /** Why the last retry was refused: the API's words, or `null` words for none. */
  retryError: { message: string | null } | null
}

/** Whether `chat` waits on an answer: its last question has no run yet, or its run still runs. */
export const chatBusy = (chat: EngineChat): boolean => {
  const last = chat.turns.at(-1)
  return last !== undefined && (last.answer === null || last.answer.status === `running`)
}

/** The first question, then a new chat's page: what to ask and what the answer may read. */
export function NewChatScreen(props: NewChatScreenProps): JSX.Element {
  const t = useAppText()
  const { about, navigate } = props
  const history = useHistory(props.onHistory)
  return (
    <Stack gap="lg">
      <PageHeader
        title={t.t(`Chat.title`)}
        back={about ? { href: about.href, label: t.t(`Chat.backToRun`) } : undefined}
        navigate={navigate}
        subtitle={about ? <About about={about} navigate={navigate} /> : undefined}
        action={<HistoryAction onClick={history.show} />}
        titleDataE2E="chat-title"
      />
      {props.canAsk
        ? (
          <>
            <ContextChoice {...props} offerRun={props.run !== null} />
            <AskForm
              {...props}
              dictationTarget={`${props.run}:${props.context}`}
              label={t.t(`Chat.question`)}
              autofocus
            />
          </>
        )
        : <p class="text-sm text-muted" data-e2e="chat-read-only">{t.t(`Chat.readOnly`)}</p>}
      <History {...props} open={history.open} onClose={history.hide} aboutRun={about !== null} />
    </Stack>
  )
}

/** Whether the history dialog is open; opening it tells the app, which reads the list if it must. */
function useHistory(onHistory?: () => void) {
  const [open, setOpen] = useState(false)
  return {
    open,
    show: () => {
      onHistory?.()
      setOpen(true)
    },
    hide: () => setOpen(false),
  }
}

/** The history's opener, beside the title: a quiet button, so Ask stays the screen's one primary. */
function HistoryAction({ onClick }: { onClick: () => void }): JSX.Element {
  const t = useAppText()
  return (
    <PageAction
      label={t.t(`Chat.history`)}
      Icon={IconClock}
      onClick={onClick}
      variant="secondary"
      dataE2E="chat-history-open"
    />
  )
}

/**
 * What the answer may read, as one choice: none, the recent runs, or this run when there is one.
 * A choice other than the current one asks the app to open a new chat; a sending question
 * disables it. `warn` adds the line that says so, for a chat that has turns.
 */
function ContextChoice(
  { context, offerRun, onContext, pending, warn }: Pick<ChatAskProps, `onContext` | `pending`> & {
    context: ChatContextName
    offerRun: boolean
    warn?: boolean
  },
): JSX.Element {
  const t = useAppText()
  const label = t.t(`Chat.context`)
  return (
    <fieldset
      disabled={pending}
      class="flex min-w-0 flex-col gap-1"
      aria-describedby={warn ? `chat-context-note` : undefined}
      data-e2e="chat-context"
    >
      <span class="text-sm text-muted" aria-hidden="true">{label}</span>
      <SegmentedControl<ChatContextName>
        ariaLabel={label}
        value={context}
        onChange={(next) => next !== context && onContext(next)}
        options={[
          { value: `none`, label: t.t(`Chat.contextNone`) },
          { value: `recent`, label: t.t(`Chat.contextRecent`) },
          ...(offerRun ? [{ value: `run` as const, label: t.t(`Chat.contextRun`) }] : []),
        ]}
      />
      {warn
        ? <span id="chat-context-note" class="text-sm text-muted">{t.t(`Chat.contextNote`)}</span>
        : null}
    </fieldset>
  )
}

/** The chats asked in last, in a dialog: the rows link to their chats, and a click closes it. */
function History(
  props: ChatHistoryProps & {
    open: boolean
    onClose: () => void
    /** Whether the chats are those about one run, which the dialog's title and empty text say. */
    aboutRun: boolean
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  const { chats, aboutRun, onClose } = props
  const navigate = props.navigate && ((href: string) => {
    onClose()
    props.navigate?.(href)
  })
  return (
    <Modal
      open={props.open}
      onClose={onClose}
      title={aboutRun ? t.t(`Chat.recentAbout`) : t.t(`Chat.recent`)}
      cancelLabel={t.t(`Chat.close`)}
      dataE2E="chat-history"
    >
      {props.open && chats !== null && props.listReadAt && (
        <OfflineCopy page={OfflinePage.Page} at={props.listReadAt} dataE2E="chat-list-copy" />
      )}
      {!props.open ? null : chats === null && props.error
        ? (
          <ReadFailure
            message={t.t(`Chat.listError`)}
            boxDataE2E="chat-list-error"
            // A chat's page reads its list on demand, so Try again reads that, not the chat.
            onRetry={props.onHistory ?? props.onRetry}
            retryLabel={t.t(`Chat.retry`)}
          />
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
              description={t.t(aboutRun ? `Chat.noChatsAboutLead` : `Chat.noChatsLead`)}
            />
          </Card>
        )
        : (
          <>
            <ul
              class="divide-y divide-subtle rounded-lg border border-subtle bg-surface"
              data-e2e="chat-list"
            >
              {chats.map((row) => (
                <ChatRow key={row.id} row={row} href={props.chatHref(row.id)} navigate={navigate} />
              ))}
            </ul>
            {props.hasMore && (
              <p class="mt-2 text-sm text-muted">
                {t.t(`Chat.historyLimit`, { count: chats.length })}
              </p>
            )}
          </>
        )}
    </Modal>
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

/** What a chat asks about: a link to its run, or the recent runs. */
function About(
  { about, navigate }: {
    about: { href: string; title: string | null } | null
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  if (about === null) return <span data-e2e="chat-about">{t.t(`Chat.aboutRecent`)}</span>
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
  const history = useHistory(props.onHistory)
  const header = (title: string) => (
    <>
      <PageHeader
        title={title}
        heading={
          <span dir="auto" class="block truncate sm:whitespace-normal sm:wrap-anywhere">
            {title}
          </span>
        }
        back={{ href: props.chatsHref, label: t.t(`Chat.backToChats`) }}
        navigate={navigate}
        subtitle={chat?.about
          ? (
            <About
              about={{
                href: props.runHref(chat.about.id),
                title: chat.about.title ?? chat.about.name,
              }}
              navigate={navigate}
            />
          )
          : chat?.context === `recent`
          ? <About about={null} navigate={navigate} />
          : undefined}
        action={
          <>
            {props.canAsk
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
              : null}
            <HistoryAction onClick={history.show} />
          </>
        }
        titleDataE2E="chat-title"
      />
      <History {...props} open={history.open} onClose={history.hide} aboutRun={false} />
    </>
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
            <ReadFailure
              message={t.t(`Chat.error`)}
              boxDataE2E="chat-error"
              onRetry={props.onRetry}
              retryLabel={t.t(`Chat.retry`)}
            />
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
      {props.chatReadAt && (
        <OfflineCopy page={OfflinePage.Page} at={props.chatReadAt} dataE2E="chat-copy" />
      )}
      <Turns
        chat={chat}
        runHref={props.runHref}
        navigate={navigate}
        imageSrc={props.imageSrc}
        asked={props.asked}
        retry={props.canAsk ? props : null}
      />
      {!props.canAsk
        ? <p class="text-sm text-muted" data-e2e="chat-read-only">{t.t(`Chat.readOnly`)}</p>
        : (
          <>
            <ContextChoice
              context={chat.context === `recent` || chat.context === `run` ? chat.context : `none`}
              offerRun={chat.about !== null}
              onContext={props.onContext}
              pending={props.pending}
              warn
            />
            {busy
              ? <p class="text-sm text-muted" data-e2e="chat-busy">{t.t(`Chat.busy`)}</p>
              : <AskForm {...props} label={t.t(`Chat.followUp`)} />}
          </>
        )}
    </Stack>
  )
}

function Turns(
  { chat, runHref, imageSrc, navigate, asked, retry }: {
    chat: EngineChat
    runHref: (id: string) => string
    imageSrc: (id: string) => string
    navigate?: Navigate
    asked: string | null
    /** The retry's state, `null` where this person may not ask. */
    retry: Pick<ChatScreenProps, `onRetryTurn` | `retrying` | `retryError`> | null
  },
): JSX.Element {
  const t = useAppText()
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<string | null>(null)
  // The question just asked or retried: focus moves to its answer once, so a screen reader hears
  // its state. A retry clears the guard, since its Retry button is gone by then.
  useEffect(() => {
    if (asked === null || focused.current === asked) return
    const answer = list.current?.querySelector<HTMLElement>(`[data-turn="${asked}"] [data-answer]`)
    if (!answer) return
    focused.current = asked
    answer.focus()
  }, [asked, chat])
  return (
    // The log role announces an answer as it arrives; on the list itself it would hide the list.
    <div ref={list} role="log" aria-label={t.t(`Chat.log`)} data-e2e="chat-turns">
      <ol class="flex flex-col gap-8">
        {chat.turns.map((turn, index) => (
          <Turn
            key={turn.id}
            turn={turn}
            runHref={runHref}
            imageSrc={imageSrc}
            navigate={navigate}
            retry={retry && index === chat.turns.length - 1 && retryable(turn) ? retry : null}
            onRetry={() => {
              focused.current = null
              retry?.onRetryTurn(turn.id)
            }}
          />
        ))}
      </ol>
    </div>
  )
}

/** Whether the server would retry `turn`: its run ended without `done`. */
const retryable = (turn: ChatTurn): boolean =>
  turn.answer !== null && turn.answer.status !== `running` && turn.answer.status !== `done`

function Turn(
  { turn, runHref, imageSrc, navigate, retry, onRetry }: {
    turn: ChatTurn
    runHref: (id: string) => string
    imageSrc: (id: string) => string
    navigate?: Navigate
    /** Set on the last turn when it may be retried. */
    retry: Pick<ChatScreenProps, `retrying` | `retryError`> | null
    onRetry: () => void
  },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  return (
    <li class="flex flex-col gap-3" data-turn={turn.id} data-e2e="chat-turn">
      <div class="flex flex-col items-end gap-1">
        <div class="max-w-[85%] rounded-lg bg-selected-soft px-4 py-3" data-e2e="chat-question">
          <span class="sr-only">{t.t(`Chat.youAsked`)}</span>
          {turn.image ? <TurnImage src={imageSrc(turn.image.id)} /> : null}
          <AgentText verbatim text={turn.text} />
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
        {retry
          ? (
            <>
              <Button
                variant="secondary"
                onClick={onRetry}
                disabled={retry.retrying}
                class={`w-fit ${TOUCH_HEIGHT}`}
                data-e2e="chat-retry"
              >
                {retry.retrying ? t.t(`Chat.retryingTurn`) : t.t(`Chat.retryTurn`)}
              </Button>
              {retry.retryError
                ? (
                  <p
                    role="alert"
                    class="text-danger wrap-anywhere"
                    data-e2e="chat-retry-error"
                  >
                    {retry.retryError.message ?? t.t(`Chat.retryFailed`)}
                  </p>
                )
                : null}
            </>
          )
          : null}
      </div>
    </li>
  )
}

/** A question's picture, which opens in the viewer. */
function TurnImage({ src }: { src: string }): JSX.Element {
  const t = useAppText()
  const [broken, setBroken] = useState(false)
  const [open, setOpen] = useState(false)
  if (broken) return <p class="mb-2 text-sm text-muted">{t.t(`Chat.imageBroken`)}</p>
  return (
    <>
      <button
        type="button"
        aria-label={t.t(`Chat.viewImage`)}
        onClick={() => setOpen(true)}
        class="mb-2 block max-w-full cursor-pointer overflow-hidden rounded-md border border-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        <img
          src={src}
          alt=""
          loading="lazy"
          class="h-40 min-w-24 max-w-full object-cover"
          onError={() => setBroken(true)}
        />
      </button>
      <Lightbox
        images={[{ src, alt: t.t(`Chat.turnImage`) }]}
        index={0}
        open={open}
        onClose={() => setOpen(false)}
        onIndexChange={() => {}}
        caption={false}
      />
    </>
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
  const status = runStatus(answer.status, t)
  const seconds = answer.endedAt === null
    ? null
    : (Date.parse(answer.endedAt) - Date.parse(answer.startedAt)) / 1000
  return (
    <>
      {running
        ? <StatusMark status="running" label={t.t(`Chat.answering`)} />
        : answer.unavailable
        ? (
          <p class="text-danger wrap-anywhere" data-e2e="chat-answer-unavailable">
            {answer.error
              ? t.t(`Chat.unavailable`, { error: answer.error })
              : t.t(`Chat.unavailableNoReason`)}
          </p>
        )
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
      {answer.tools.length > 0 ? <ToolCalls tools={answer.tools} /> : null}
      <p class="flex flex-wrap items-center gap-x-2 text-sm text-muted" data-e2e="chat-answer-meta">
        {answer.costMicros === null
          ? null
          : (
            <span dir="auto" class="tabular-nums" data-e2e="chat-answer-cost">
              {usdMicros(answer.costMicros)}
            </span>
          )}
        {seconds === null
          ? null
          : (
            <span dir="auto" class="tabular-nums" data-e2e="chat-answer-duration">
              {duration(seconds, t.language)}
            </span>
          )}
        <Link
          href={runHref(answer.runId)}
          navigate={navigate}
          class={`${LINK} inline-flex items-center text-accent ${TOUCH_HEIGHT}`}
          data-e2e="chat-answer-run"
        >
          {t.t(`Chat.openRun`)}
        </Link>
      </p>
    </>
  )
}

/** An answer's tool calls, folded. The list is drawn only once it has been opened. */
function ToolCalls({ tools }: { tools: ChatAnswer[`tools`] }): JSX.Element {
  const t = useAppText()
  const [opened, setOpened] = useState(false)
  return (
    <details
      class="group/tools text-sm"
      data-e2e="chat-tools"
      onToggle={() => setOpened(true)}
    >
      {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
      <summary
        class={`flex w-fit cursor-pointer items-center gap-1 ${TOUCH_HEIGHT} rounded-xs text-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus`}
      >
        {t.t(`Chat.tools`, { count: tools.length })}
        <IconChevronDown
          aria-hidden="true"
          class="size-4 shrink-0 transition-transform group-open/tools:rotate-180"
        />
      </summary>
      {opened
        ? (
          <ol class="mt-2 flex flex-col gap-1 border-s border-subtle ps-3">
            {tools.map((tool, index) => (
              <li key={`${tool.at}-${index}`} class="text-muted">
                <AgentText as="span" verbatim text={tool.detail} />
              </li>
            ))}
          </ol>
        )
        : null}
    </details>
  )
}

const ATTACH_ID = `chat-image`
const ERROR_ID = `chat-image-error`

/** The draft's image: a thumbnail of the stored copy or a spinner, what it is, and Remove. */
function ImageRow(
  { image, imageSrc, onRemove }: {
    image: ChatImageDraft
    imageSrc: (id: string) => string
    onRemove: (from: Element) => void
  },
): JSX.Element {
  const t = useAppText()
  // The thumbnail's address that failed to load, so the next image gets a try of its own.
  const [broken, setBroken] = useState<string | null>(null)
  const src = !image.uploading && image.id !== null ? imageSrc(image.id) : null
  return (
    <div class="flex min-w-0 items-center gap-3" data-e2e="chat-image-row">
      <span class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-subtle text-muted">
        {src === null
          ? <IconSpinner aria-hidden="true" class="size-6" />
          : src === broken
          ? <IconImage aria-hidden="true" class="size-6" />
          : <img src={src} alt="" class="size-full object-cover" onError={() => setBroken(src)} />}
      </span>
      <span class="min-w-0 text-sm">
        {t.t(image.uploading ? `Chat.imageUploading` : `Chat.imageAttached`)}
      </span>
      <Button
        type="button"
        variant="ghost"
        class={`shrink-0 ${TOUCH_TARGET}`}
        aria-label={t.t(`Chat.removeImage`)}
        onClick={(event) => onRemove(event.currentTarget)}
      >
        <IconXMark aria-hidden="true" class="size-5" />
      </Button>
    </div>
  )
}

/**
 * The question's form: a labelled text area, its hint, and Ask. An empty question focuses the
 * field with its error; Ctrl+Enter (⌘+Enter on a Mac) asks from inside the field. The API's
 * refusal shows under the form and takes focus.
 */
function AskForm(
  props: ChatAskProps & { label: string; autofocus?: boolean; dictationTarget?: string },
): JSX.Element {
  const t = useAppText()
  const { image } = props
  const dictation = useChatDictation(props)
  const [removed, setRemoved] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  // A question waits for this upload, so the disabled form cannot offer its own Remove.
  const waiting = props.pending && image?.uploading === true
  const error = messageText(t, props.imageError)
  const attach = (file: File) => {
    setRemoved(false)
    setCancelled(false)
    props.onImage(file)
  }
  const remove = (row: Element) => {
    // Focus leaves the row before it goes; the attach button is in the same form.
    row.closest(`form`)?.querySelector<HTMLElement>(`#${ATTACH_ID}`)?.focus()
    setRemoved(true)
    setCancelled(false)
    props.onRemoveImage()
  }
  const cancelUpload = () => {
    setCancelled(true)
    props.onRemoveImage()
  }
  // A clipboard with text pastes as text: documents and spreadsheets copy a picture beside it.
  const paste = (event: JSX.TargetedClipboardEvent<HTMLTextAreaElement>) => {
    const data = event.clipboardData
    if (!data || data.getData(`text/plain`) !== ``) return
    const files = [...data.files]
    const file = files.find((f) => f.type.startsWith(`image/`)) ?? files[0]
    if (!file) return
    event.preventDefault()
    attach(file)
  }
  const announce = waiting
    ? t.t(`Chat.askWaits`)
    : cancelled
    ? t.t(`Chat.uploadCancelled`)
    : image
    ? t.t(image.uploading ? `Chat.imageUploading` : `Chat.imageAttached`)
    : removed
    ? t.t(`Chat.imageRemoved`)
    : undefined
  return (
    <div class="flex flex-col gap-3">
      <TextComposer
        id="chat-question"
        label={props.label}
        hint={t.t(`Chat.hint`)}
        keys={<Rich parts={t.parts(`Chat.keys`)} tags={{ send: () => <Kbd keys="mod+enter" /> }} />}
        submit={t.t(`Chat.ask`)}
        submitting={t.t(`Chat.asking`)}
        empty={t.t(`Chat.empty`)}
        max={CHAT_TEXT_MAX}
        draft={props.draft.value}
        fieldRef={dictation.field}
        sendDisabled={dictation.busy}
        onDraft={dictation.edit}
        onSend={(question) => {
          setCancelled(false)
          props.onAsk(question)
        }}
        pending={props.pending}
        error={props.sendError ? props.sendError.message ?? t.t(`Chat.sendFailed`) : null}
        autofocus={props.autofocus}
        announce={announce}
        onPaste={paste}
        attachment={image || error
          ? (
            <div class="flex flex-col gap-2">
              {image
                ? <ImageRow image={image} imageSrc={props.imageSrc} onRemove={remove} />
                : null}
              {error
                ? (
                  <p id={ERROR_ID} role="alert" class="text-sm text-danger wrap-anywhere">
                    {error}
                  </p>
                )
                : null}
            </div>
          )
          : null}
        footerStart={
          <>
            <FileInput
              id={ATTACH_ID}
              appearance="button"
              accept={CHAT_IMAGE_TYPES.join(`,`)}
              label={t.t(image ? `Chat.replaceImage` : `Chat.attachImage`)}
              aria-describedby={error ? ERROR_ID : undefined}
              onFiles={([file]) => attach(file)}
              onReject={([refused]) => attach(refused.file)}
            />
            {dictation.controls}
          </>
        }
        dataE2E={{
          form: `chat-form`,
          input: `chat-input`,
          submit: `chat-ask`,
          error: `chat-send-error`,
        }}
      />
      {waiting
        ? (
          <Button
            type="button"
            variant="secondary"
            class={`w-full sm:w-auto sm:self-end ${TOUCH_HEIGHT}`}
            data-e2e="chat-upload-cancel"
            onClick={cancelUpload}
          >
            {t.t(`Chat.cancelUpload`)}
          </Button>
        )
        : null}
    </div>
  )
}
