import { expect } from "@std/expect"
import postgres from "postgres"
import type { EmailMessage } from "@spy4x/email/message"
import type { EmailSender } from "@spy4x/email/sender"
import { createPostgresSubscriberStore } from "@spy4x/server/subscribers/postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { queueSubscriberIssue, renderSubscriberIssue } from "@server/jobs/subscriber-issue.ts"
import { SUBSCRIBER_SEND_ISSUE_JOB, subscriberSendIssueJob } from "@server/jobs/subscriber-mail.ts"
import { listAdminNewsletterSends } from "@server/subscribers/admin-newsletter.ts"
import { createListCrypto, type SubscribersSetup } from "@server/subscribers/subscribers.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The migration that adds the newsletter's refusals, on a database where an older worker already
 * mailed part of an issue. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (`test:integration:throwaway`); it fails when they are missing rather than skipping.
 */

const FAILURES_MIGRATION = `t_2026_12_27_103000_subscriber_send_failures.sql`
const ISSUE = `2026-12-half`
/** A throwaway secret for this test only. */
const SETUP: SubscribersSetup = {
  secret: `integration-subscribers-secret-0123456789abcdef`,
  previousSecrets: [],
}
const BRAND = { webAppUrl: `https://app.example.com` }

Deno.test(`an issue half sent before the refusals migration mails nobody twice and skips a permanent refusal`, async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `send_failures_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 1,
    transform: postgres.camel,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    const names = migrationNames()
    const at = names.indexOf(FAILURES_MIGRATION)
    expect(at).toBeGreaterThan(0)
    await applyMigrations(sql, names.slice(0, at))

    const crypto = await createListCrypto(SETUP, `news`)
    const store = createPostgresSubscriberStore(sql, { listId: `news` })
    const marks: string[] = []
    for (const name of [`old`, `sent`, `gone`, `full`]) {
      const email = `${name}@seed.test`
      await store.add({
        email,
        key: await crypto.subscriberKey(email),
        mark: await crypto.unsubscribeMark(email),
        issuedAt: Date.now(),
        at: new Date(),
      })
      marks.push(await crypto.sentMark(email, ISSUE))
    }
    // One delivery in the oldest column, one in the table that followed it.
    await sql`
      INSERT INTO subscriber_sends (list_id, issue, subject, started_at, audience, recipients)
      VALUES ('news', ${ISSUE}, 'Half sent', now(), ${marks}, ${[marks[0]]})
    `
    await sql`
      INSERT INTO subscriber_send_recipients (list_id, issue, mark)
      VALUES ('news', ${ISSUE}, ${marks[1]})
    `
    const before = await sql`SELECT * FROM subscriber_sends`

    await applyMigrations(sql, names.slice(at))

    expect(await sql`SELECT * FROM subscriber_sends`).toEqual(before)
    const listed = async () => (await listAdminNewsletterSends(sql, `news`, 10))[0]
    expect(await listed()).toMatchObject({ recipients: 4, sent: 2, failed: null })

    const tried: string[] = []
    const lines: string[] = []
    let full = true
    const sender: EmailSender = {
      send(message: EmailMessage) {
        const to = String(message.to)
        tried.push(to)
        const kind = to.startsWith(`gone`) ? `permanent` : full ? `temporary` : null
        const groups = { accepted: [], rejected: [], duplicates: [] }
        return Promise.resolve(
          kind
            ? { ok: false as const, error: `refused`, kind, ...groups }
            : { ok: true as const, id: `1`, ...groups },
        )
      },
    }
    await queueSubscriberIssue(
      sql,
      `news`,
      renderSubscriberIssue(BRAND, {
        id: ISSUE,
        subject: `Half sent`,
        blocks: [{ paragraph: `The rest.` }],
      }),
    )
    const [job] = await sql<{ id: string; aggregateId: string }[]>`
      SELECT id, aggregate_id FROM outbox_events WHERE event_kind = ${SUBSCRIBER_SEND_ISSUE_JOB}
    `
    const run = () =>
      subscriberSendIssueJob({
        sql,
        sender,
        brand: BRAND,
        setup: SETUP,
        log: (line) => lines.push(line),
      })({
        id: job.id,
        eventKind: SUBSCRIBER_SEND_ISSUE_JOB,
        aggregateType: `subscriber_issue_content`,
        aggregateId: job.aggregateId,
        aggregateVersion: `1`,
        attemptCount: 1,
      })

    // The temporary refusal alone keeps the job for a retry.
    await expect(run()).rejects.toThrow(`1 mail(s) not sent`)
    expect(tried.sort()).toEqual([`full@seed.test`, `gone@seed.test`])
    expect(lines).toContain(`Issue ${ISSUE}: 0 sent, 1 failed, 1 refused, 2 skipped`)
    expect(await listed()).toMatchObject({ recipients: 4, sent: 2, failed: 2 })

    // A retry cut short after the relay refused the same address for good counts it once.
    const setKind = (kind: string) =>
      sql`UPDATE subscriber_send_failures SET kind = ${kind} WHERE mark = ${marks[3]}`
    await setKind(`permanent`)
    expect(await listed()).toMatchObject({ recipients: 4, sent: 2, failed: 2 })
    await setKind(`temporary`)

    tried.length = 0
    full = false
    await run()
    expect(tried).toEqual([`full@seed.test`])
    const [send] = await sql`SELECT sent, failed FROM subscriber_sends`
    expect({ ...send }).toEqual({ sent: 3, failed: 0 })
    // The operator still sees the refused address, which the library's own count leaves out.
    expect(await listed()).toMatchObject({ recipients: 4, sent: 3, failed: 1 })

    await sql`UPDATE subscriber_sends SET audience = NULL WHERE issue = ${ISSUE}`
    expect(await listed()).toMatchObject({ recipients: null, sent: 3, failed: 1 })

    // https://github.com/spy4x/issuemill/issues/2643 — a rebuilt audience can omit past deliveries.
    await sql`UPDATE subscriber_sends SET audience = ${marks.slice(0, 2)} WHERE issue = ${ISSUE}`
    expect(await listed()).toMatchObject({ recipients: 2, sent: 3, failed: 0 })
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
})
