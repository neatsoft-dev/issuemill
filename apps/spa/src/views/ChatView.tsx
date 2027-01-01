import { useEffect, useLayoutEffect } from "preact/hooks"
import { Redirect, useLocation, useSearch } from "wouter-preact"
import type { ChatContextName } from "@domain/engine"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { ChatScreen, NewChatScreen } from "@ui/chat-screen.tsx"
import { CHAT_PATH, chatPath, newChatPath, runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { recordMicrophone } from "@spy4x/platform/browser"
import { chatImagePath, engineChatStore, transcribeChat } from "../state/engine-chat.ts"
import { engineRunStore } from "../state/engine-run.ts"
import { sessionState } from "../state/session.ts"

/** A run's id from `?run=`: any UUID, as the API takes it; anything else is no run, so the context falls back to None. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Asks `text` through the store; once it is recorded, the draft clears if it still is that text,
 * and a new chat opens if its new chat page still is the one open.
 */
async function ask(text: string, navigate: (to: string) => void, isNew: boolean): Promise<void> {
  const from = engineChatStore.openKey()
  const sent = await engineChatStore.send(text)
  if (!sent) return
  const { draft } = engineChatStore
  if (draft.peek().trim() === text) draft.value = ``
  if (isNew && engineChatStore.openKey() === from) navigate(chatPath(sent.chatId))
}

/**
 * Wires `/chat`, a new chat, to the chat store. The address holds the choice: `?run=<id>` asks
 * about that run, `?context=none|recent` asks in that context instead (the run stays named, so
 * "This run" stays offered). The run's title comes from the run store's read of its page. A person
 * below operator goes to the app's home; only an administrator gets the form, as the API allows.
 */
export function NewChatView() {
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  const [, navigate] = useLocation()
  const search = new URLSearchParams(useSearch())
  const param = search.get(`run`)
  const run = param !== null && UUID.test(param) ? param : null
  const choice = search.get(`context`)
  const context: ChatContextName = choice === `none` || choice === `recent`
    ? choice
    : run === null
    ? `none`
    : `run`
  useLayoutEffect(() => operator ? engineChatStore.open({ run, context }) : undefined, [
    operator,
    run,
    context,
  ])
  useEffect(() => operator && run ? engineRunStore.open(run) : undefined, [operator, run])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  const read = engineRunStore.run.value
  return (
    <NewChatScreen
      record={recordMicrophone}
      transcribe={transcribeChat}
      context={context}
      run={run}
      onContext={(next) => navigate(newChatPath(next, run))}
      about={run === null || context !== `run`
        ? null
        : { href: runPath(run), title: read?.id === run ? (read.title ?? read.name) : null }}
      chats={engineChatStore.list.value?.chats ?? null}
      hasMore={engineChatStore.list.value?.hasMore}
      listReadAt={engineChatStore.listReadAt.value}
      error={engineChatStore.error.value}
      onRetry={() => void engineChatStore.refresh()}
      chatHref={chatPath}
      canAsk={canSteerEngine(role)}
      draft={engineChatStore.draft}
      onDraft={(text) => engineChatStore.draft.value = text}
      onAsk={(text) => void ask(text, navigate, true)}
      pending={engineChatStore.sending.value}
      sendError={engineChatStore.sendError.value}
      image={engineChatStore.image.value}
      imageError={engineChatStore.imageError.value}
      imageSrc={chatImagePath}
      onImage={engineChatStore.attach}
      onRemoveImage={engineChatStore.removeImage}
      navigate={navigate}
    />
  )
}

/**
 * Wires `/chat/:id`, one chat, to the chat store. The store reads while this page is open, and
 * again on every hint that the engine's tables changed, so each answer shows as its run ends.
 */
export function ChatView({ id }: { id: string }) {
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  const [, navigate] = useLocation()
  useLayoutEffect(() => operator ? engineChatStore.open({ chat: id }) : undefined, [operator, id])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <ChatScreen
      key={id}
      record={recordMicrophone}
      transcribe={transcribeChat}
      chat={engineChatStore.chat.value}
      chatReadAt={engineChatStore.chatReadAt.value}
      error={engineChatStore.error.value}
      missing={engineChatStore.missing.value}
      onRetry={() => void engineChatStore.refresh()}
      chatsHref={CHAT_PATH}
      chats={engineChatStore.list.value?.chats ?? null}
      hasMore={engineChatStore.list.value?.hasMore}
      listReadAt={engineChatStore.listReadAt.value}
      chatHref={chatPath}
      onHistory={() => void engineChatStore.readHistory()}
      onContext={(next) =>
        navigate(newChatPath(next, engineChatStore.chat.value?.about?.id ?? null))}
      runHref={runPath}
      asked={engineChatStore.asked.value}
      onRetryTurn={(turnId) => void engineChatStore.retry(turnId)}
      retrying={engineChatStore.retrying.value}
      retryError={engineChatStore.retryError.value}
      canAsk={canSteerEngine(role)}
      draft={engineChatStore.draft}
      onDraft={(text) => engineChatStore.draft.value = text}
      onAsk={(text) => void ask(text, navigate, false)}
      pending={engineChatStore.sending.value}
      sendError={engineChatStore.sendError.value}
      image={engineChatStore.image.value}
      imageError={engineChatStore.imageError.value}
      imageSrc={chatImagePath}
      onImage={engineChatStore.attach}
      onRemoveImage={engineChatStore.removeImage}
      navigate={navigate}
    />
  )
}
