/**
 * Messages from the website's contact page (docs/contact.md): storing one, the two jobs that tell
 * the owner about it, and the nightly purge.
 *
 * The API stores the message and queues both jobs in one transaction, so a message is never
 * stored without its mail and push, and a form sent twice (one `id`) is one row and one of each.
 * The mail job throws when the send fails, so the worker retries it (docs/jobs.md, "Failures");
 * the message stays stored whatever the mail does. The push job never throws: a push that fails is
 * logged and dropped, since the mail carries the same news.
 *
 * @module
 */
import type postgres from "postgres"
import type { EmailSender } from "@spy4x/email/sender"
import {
  NotificationSeverity,
  NtfyClient,
  type NtfyClientConfig,
  ntfyConfigFromEnv,
  NtfyPriority,
} from "@spy4x/integrations/ntfy"
import {
  CONTACT_MESSAGE_RETENTION_DAYS,
  CONTACT_SERVICE_LABELS,
  type ContactService,
  isContactService,
} from "@domain/contact-messages"
import { contactMessageMail, type MailBrand, oneLine } from "../mail/mail.ts"
import { enqueueJob, type JobHandler } from "./jobs.ts"

/** Mails the owner one message, with the sender as `Reply-To`. */
export const CONTACT_MAIL_JOB = `contact.owner-mail`

/** Pushes the owner one message through ntfy. */
export const CONTACT_PUSH_JOB = `contact.owner-push`

/** How long one push may take, retries included. */
export const CONTACT_PUSH_BUDGET_MS = 20_000

/** The longest push body: the start of the message, so the phone shows what it is about. */
export const CONTACT_PUSH_MAX_CHARS = 500

/** Where the owner hears about a message, from the worker's environment. */
export interface ContactSetup {
  /** `CONTACT_EMAIL`, or `null` when unset: no mail is sent, the message stays stored. */
  ownerEmail: string | null
  /**
   * The ntfy server, topic and token (`CONTACT_NTFY_*`, which compose fills from the alerts'
   * `ALERT_NTFY_*` unless set), or `null`: no push.
   */
  ntfy: NtfyClientConfig | null
}

/**
 * Reads {@link ContactSetup}. The push reuses the alerts' ntfy settings, so a message reaches the
 * same phone as the alerts with no setting of its own.
 */
export function readContactSetup(env: { get(name: string): string | undefined }): ContactSetup {
  const email = env.get(`CONTACT_EMAIL`)?.trim()
  return {
    ownerEmail: email ? email : null,
    ntfy: ntfyConfigFromEnv((name) => env.get(`CONTACT_${name}`)),
  }
}

/** One message as the visitor sent it, checked by `contactMessageSchema`. */
export interface NewContactMessage {
  id: string
  name: string
  email: string
  service: ContactService
  message: string
  language: string | null
}

/**
 * Stores `message` and queues its mail and push, in one transaction. Answers `false`, writing
 * nothing, when a message with its `id` is stored already: the same form sent again.
 */
export async function storeContactMessage(
  sql: postgres.Sql,
  message: NewContactMessage,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const inserted = await tx`
      INSERT INTO contact_messages (id, name, email, service, message, language)
      VALUES (
        ${message.id}, ${message.name}, ${message.email}, ${message.service}, ${message.message},
        ${message.language}
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `
    if (inserted.length === 0) return false
    await enqueueJob(tx, CONTACT_MAIL_JOB, message.id, { inMs: 0 })
    await enqueueJob(tx, CONTACT_PUSH_JOB, message.id, { inMs: 0 })
    return true
  }) as boolean
}

/** Deletes the messages older than `days` and answers how many. Ages are the database's clock. */
export async function purgeContactMessages(
  sql: postgres.Sql,
  days: number = CONTACT_MESSAGE_RETENTION_DAYS,
): Promise<number> {
  const removed = await sql`
    DELETE FROM contact_messages WHERE created_at < now() - make_interval(days => ${days})
  `
  return removed.count
}

interface MessageRow extends postgres.Row {
  name: string
  email: string
  service: string
  message: string
  language: string | null
  createdAt: Date
}

/** The stored message `id`, or `null` once the purge removed it. */
async function readMessage(sql: postgres.Sql, id: string): Promise<MessageRow | null> {
  const [row] = await sql<MessageRow[]>`
    SELECT name, email, service, message, language, created_at
    FROM contact_messages WHERE id = ${id}
  `
  return row ?? null
}

function serviceLabel(service: string): string {
  return isContactService(service) ? CONTACT_SERVICE_LABELS[service] : service
}

/** What the contact jobs need. */
export interface ContactJobDeps {
  sql: postgres.Sql
  /** `null` when mail is off: the mail job logs and the message stays stored. */
  sender: EmailSender | null
  brand: MailBrand
  setup: ContactSetup | null
  fetch: typeof fetch
  /** Waits between push retries; the client's real sleep when absent. */
  sleep?: (ms: number) => Promise<void>
  /** Told what went wrong. Gets no name, address or text of a message. */
  log: (line: string) => void
}

/**
 * Mails the owner the message the job names. Without an owner address or with mail off it logs and
 * sends nothing. A failed send throws, so the worker retries it.
 */
export function contactMailJob(deps: ContactJobDeps): JobHandler {
  return async (event) => {
    const to = deps.setup?.ownerEmail
    if (!to) {
      deps.log(`contact message ${event.aggregateId}: not mailed, CONTACT_EMAIL is not set`)
      return
    }
    if (!deps.sender) {
      deps.log(`contact message ${event.aggregateId}: not mailed, mail is off`)
      return
    }
    const row = await readMessage(deps.sql, event.aggregateId)
    if (!row) return
    const result = await deps.sender.send(contactMessageMail(deps.brand, {
      to,
      name: row.name,
      email: row.email,
      service: serviceLabel(row.service),
      message: row.message,
      language: row.language,
      receivedAt: row.createdAt,
    }))
    if (!result.ok) {
      deps.log(`error: contact message ${event.aggregateId} was not mailed and will be retried`)
      throw new Error(`${event.eventKind} mail not sent`)
    }
  }
}

/**
 * Pushes the owner the message the job names: its subject as the title and the start of its text.
 * Never throws: a failed push is logged and dropped.
 */
export function contactPushJob(deps: ContactJobDeps): JobHandler {
  return async (event) => {
    const ntfy = deps.setup?.ntfy
    if (!ntfy) return
    const row = await readMessage(deps.sql, event.aggregateId)
    if (!row) return
    try {
      const client = new NtfyClient(ntfy, {
        fetcher: deps.fetch,
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        gate: NotificationSeverity.Info,
        retry: { totalBudgetMs: CONTACT_PUSH_BUDGET_MS },
      })
      const result = await client.push({
        title: oneLine(`Website: ${serviceLabel(row.service)} from ${row.name}`),
        message: [...row.message].slice(0, CONTACT_PUSH_MAX_CHARS).join(``),
        severity: NotificationSeverity.Info,
        priority: NtfyPriority.High,
      })
      if (!result.ok) {
        deps.log(`contact message ${event.aggregateId}: push failed (${result.code})`)
      }
    } catch (error) {
      deps.log(`contact message ${event.aggregateId}: push failed (${(error as Error).name})`)
    }
  }
}
