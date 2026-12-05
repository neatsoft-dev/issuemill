/**
 * The push state and the test pushes (docs/engine-pushes.md, "Push state and test pushes"). Only
 * the engine on the host can tell whether a push can go out, since the API's container has no
 * account tokens file. So the dispatcher records the state on each poll ({@link pushStatePoll}),
 * and sends each test push the API recorded ({@link requestTestPush}) through `sendPush`. Neither
 * the state, a detail, a log line nor an answer ever holds the token or the server's full URL.
 *
 * @module
 */
import type postgres from "postgres"
import type { EnginePushStatus, TestPushRequest } from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { EnvReader } from "@spy4x/platform/server/process"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { type Push, PushKind, type PushOutcome } from "./push.ts"
import { pushTarget } from "./settings.ts"

/** The state as one poll sees it: on with the host and topic, or off with the guard's reason. */
export interface PushStateNow {
  on: boolean
  host: string | null
  topic: string | null
  live: boolean
  reason: string | null
}

/** The push a test request sends: not good news, so the daily cap never holds it back. */
export const TEST_PUSH: Push = {
  kind: PushKind.Test,
  title: `Issuemill test push`,
  body: `You asked for this test push. Pushes about trouble will reach you here.`,
}

/** The longest detail kept, as the column allows. */
const DETAIL_MAX = 500

/**
 * Whether a push can go out with `env` and the account tokens file's text (`null`: unreadable), by
 * the same guard `sendPush` runs. On, it names the server's host only, never the URL, which can
 * carry `user:pass@`, nor the token.
 */
export function pushState(env: EnvReader, accounts: string | null): PushStateNow {
  const result = pushTarget(env, accounts)
  if (!result.ok) return off(result.reason)
  let host: string
  try {
    host = new URL(result.target.baseUrl).host
  } catch {
    return off(`the ntfy server's URL cannot be read`)
  }
  const { topic, live } = result.target
  return { on: true, host, topic, live, reason: null }
}

const off = (reason: string): PushStateNow => ({
  on: false,
  host: null,
  topic: null,
  live: false,
  reason,
})

/**
 * `detail` fit to be stored and shown: a URL's `user:pass@` dropped, each of `secrets` replaced,
 * cut to {@link DETAIL_MAX} characters.
 */
export function safeDetail(detail: string, secrets: readonly string[]): string {
  let text = detail.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]*@/gi, `$1`)
  for (const secret of secrets) {
    if (secret) text = text.replaceAll(secret, `<REDACTED:TOKEN>`)
  }
  return text.slice(0, DETAIL_MAX)
}

/** Where a poll writes: the state row and the test requests. */
export interface PushStateStore {
  /** Writes the state seen at `at`. */
  record(state: PushStateNow, at: Date): Promise<void>
  /** Takes every waiting request at `at` and answers their ids; each id is answered once only. */
  claim(at: Date): Promise<string[]>
  /** Records what came of request `id`. */
  finish(id: string, outcome: PushOutcome, at: Date): Promise<void>
}

/** What a poll needs. */
export interface PushStatePollDeps {
  env: EnvReader
  /** The account tokens file's text; throws when it cannot be read. */
  readAccounts(): Promise<string>
  store: PushStateStore
  /** Sends a push through `sendPush`, which never throws. */
  send(push: Push): Promise<PushOutcome>
  now(): Date
  log(text: string): void
}

/**
 * One poll's push work, beside the pass: records the state, then claims each waiting test request
 * and sends it, recording its outcome. Fails open: a failed write or read is logged and never
 * thrown, so it never fails the poll or the dispatcher.
 */
export async function pushStatePoll(deps: PushStatePollDeps): Promise<void> {
  const accounts = await deps.readAccounts().catch(() => null)
  const state = pushState(deps.env, accounts)
  await deps.store.record(state, deps.now()).catch((error) =>
    deps.log(`dispatcher: push state not recorded: ${message(error)}`)
  )
  let ids: string[]
  try {
    ids = await deps.store.claim(deps.now())
  } catch (error) {
    deps.log(`dispatcher: test pushes not read: ${message(error)}`)
    return
  }
  const secrets = tokens(deps.env, accounts)
  for (const id of ids) {
    const outcome = await deps.send(TEST_PUSH)
    const kept = { sent: outcome.sent, detail: safeDetail(outcome.detail, secrets) }
    await deps.store.finish(id, kept, deps.now()).catch((error) =>
      deps.log(`dispatcher: test push ${id} outcome not recorded: ${message(error)}`)
    )
  }
}

/** The tokens a detail must never show: the one a push would carry. */
function tokens(env: EnvReader, accounts: string | null): string[] {
  const result = pushTarget(env, accounts)
  return result.ok && result.target.token ? [result.target.token] : []
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * The poll's {@link PushStateStore} on Postgres. A state write or an outcome that changes what the
 * API answers sends an engine change hint, so an open page reads it again.
 */
export function pushStateStore(sql: postgres.Sql): PushStateStore {
  return {
    async record(state, at) {
      const [row] = await sql<{ changed: boolean }[]>`
        WITH old AS (SELECT enabled, host, topic, live, reason FROM engine_push_state)
        INSERT INTO engine_push_state (enabled, host, topic, live, reason, recorded_at)
        VALUES (${state.on}, ${state.host}, ${state.topic}, ${state.live}, ${state.reason}, ${at})
        ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, host = EXCLUDED.host,
          topic = EXCLUDED.topic, live = EXCLUDED.live, reason = EXCLUDED.reason,
          recorded_at = EXCLUDED.recorded_at
        RETURNING NOT EXISTS (
          SELECT 1 FROM old WHERE (old.enabled, old.host, old.topic, old.live, old.reason)
            IS NOT DISTINCT FROM (${state.on}, ${state.host}, ${state.topic}, ${state.live},
              ${state.reason})
        ) AS changed`
      if (row.changed) await announceEngineChange(sql, 1)
    },
    async claim(at) {
      // `done_at IS NULL` in the same statement as the write: of two passes or two dispatchers,
      // only one gets each row back.
      const rows = await sql<{ id: string }[]>`
        UPDATE engine_push_tests SET done_at = ${at} WHERE done_at IS NULL RETURNING id`
      return rows.map((row) => row.id)
    },
    async finish(id, outcome, at) {
      await sql`UPDATE engine_push_tests
        SET sent = ${outcome.sent}, detail = ${outcome.detail.slice(0, DETAIL_MAX)},
          done_at = ${at}
        WHERE id = ${id}`
      await announceEngineChange(sql, 1)
    },
  }
}

/** Who asks for a test push: the signed-in person and the call's request id. */
export interface TestPushActor {
  userId: number | null
  requestId: string | null
}

/**
 * Records a test push request by `actor` at `at` and answers it, or answers the one that waits
 * already and adds none: one partial unique index lets one wait at a time, so even two asks at once
 * add one row.
 */
export async function requestTestPush(
  sql: postgres.Sql,
  actor: TestPushActor,
  at: Date,
): Promise<TestPushRequest> {
  // A row taken between the insert and the read leaves none waiting, so the next try adds one.
  for (let attempt = 0; attempt < 3; attempt++) {
    const [added] = await sql<TestPushRow[]>`
      INSERT INTO engine_push_tests (id, requested_at, requested_by)
      VALUES (${uuidV7()}, ${at}, ${actor.userId})
      ON CONFLICT DO NOTHING
      RETURNING ${testColumns(sql)}`
    if (added) {
      await announceEngineChange(sql, 1)
      return testRequest(added)
    }
    const [waiting] = await sql<TestPushRow[]>`
      SELECT ${testColumns(sql)} FROM engine_push_tests WHERE done_at IS NULL`
    if (waiting) return testRequest(waiting)
  }
  throw new Error(`the test push request was taken three times while it was recorded`)
}

/** The recorded state, `null` before the first poll, and the latest test request. */
export async function readPushStatus(sql: postgres.Sql): Promise<EnginePushStatus> {
  const [state] = await sql<StateRow[]>`
    SELECT enabled, host, topic, live, reason, recorded_at AS "recordedAt" FROM engine_push_state`
  const [test] = await sql<TestPushRow[]>`
    SELECT ${testColumns(sql)} FROM engine_push_tests ORDER BY requested_at DESC, id DESC LIMIT 1`
  return {
    state: state
      ? {
        on: state.enabled,
        host: state.host,
        topic: state.topic,
        live: state.live,
        reason: state.reason,
        recordedAt: state.recordedAt.toISOString(),
      }
      : null,
    test: test ? testRequest(test) : null,
  }
}

/**
 * A test request's columns, aliased so the row reads the same on the API's camel-case client and
 * the dispatcher's plain one.
 */
const testColumns = (sql: postgres.Sql) =>
  sql`id, requested_at AS "requestedAt", done_at AS "doneAt", sent, detail`

interface StateRow {
  enabled: boolean
  host: string | null
  topic: string | null
  live: boolean
  reason: string | null
  recordedAt: Date
}

interface TestPushRow {
  id: string
  requestedAt: Date
  doneAt: Date | null
  sent: boolean | null
  detail: string | null
}

const testRequest = (row: TestPushRow): TestPushRequest => ({
  id: row.id,
  requestedAt: row.requestedAt.toISOString(),
  doneAt: row.doneAt?.toISOString() ?? null,
  sent: row.sent,
  detail: row.detail,
})
