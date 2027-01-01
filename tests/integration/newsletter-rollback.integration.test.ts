import { expect } from "@std/expect"
import { createPostgresAuthStore } from "@spy4x/server/auth/postgres"
import { createPostgresSubscriberStore } from "@spy4x/server/subscribers/postgres"
import { createOutboxProcessor } from "@server/jobs/wiring.ts"
import { queueSubscriberIssue, renderSubscriberIssue } from "@server/jobs/subscriber-issue.ts"
import { createListCrypto } from "@server/subscribers/subscribers.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 5, camel: true })

/** Capture SQL and deploy requests without reaching a host. psql ignores SQL errors by default. */
async function rollback(status: number, project = `test`) {
  const result = await new Deno.Command(`sh`, {
    args: [
      `-c`,
      `ssh() {
         cat
         case "$*" in *ON_ERROR_STOP=1*) return ${status} ;; esac
       }
       deno() { echo "$@" >&2; }
       . ./infra/scripts/rollback-newsletter.sh`,
    ],
    env: { SSH_TO_SERVER: `example.com`, PROJECT: project },
  }).output()
  const decode = new TextDecoder()
  return {
    code: result.code,
    transfer: decode.decode(result.stdout),
    deploy: decode.decode(result.stderr),
  }
}

Deno.test(`rollback to an array-only worker mails only the remaining subscriber (#2533)`, async () => {
  await withSchema(async (sql) => {
    const setup = { secret: `integration-subscribers-secret-0123456789abcdef`, previousSecrets: [] }
    const crypto = await createListCrypto(setup, `news`)
    const store = createPostgresSubscriberStore(sql, { listId: `news` })
    const audience: string[] = []
    for (const email of [`old@seed.test`, `new@seed.test`, `left@seed.test`]) {
      await store.add({
        email,
        key: await crypto.subscriberKey(email),
        mark: await crypto.unsubscribeMark(email),
        issuedAt: Date.now(),
        at: new Date(),
      })
      audience.push(await crypto.sentMark(email, `first`))
    }
    await sql`
      INSERT INTO subscriber_sends (list_id, issue, subject, started_at, audience, recipients)
      VALUES ('news', 'first', 'First', now(), ${audience}, ${[audience[0]]})
    `
    await sql`
      INSERT INTO subscriber_send_recipients (list_id, issue, mark)
      VALUES ('news', 'first', ${audience[1]})
    `
    const { code, deploy, transfer } = await rollback(0)
    expect(code).toBe(0)
    expect(deploy).toBe(`task deploy\n`)
    await sql.unsafe(transfer)
    // Simulate the old reader by making only the array visible to the worker.
    await sql`DELETE FROM subscriber_send_recipients`
    const brand = { webAppUrl: `https://app.example.com` }
    const sent: string[] = []
    const processor = createOutboxProcessor(
      sql,
      {
        store: createPostgresAuthStore(sql),
        brand,
        log: () => {},
        sender: {
          send(message) {
            sent.push(String(message.to))
            return Promise.resolve({ ok: true, id: `1`, accepted: [], duplicates: [] })
          },
        },
      },
      null,
      setup,
    )
    await queueSubscriberIssue(
      sql,
      `news`,
      renderSubscriberIssue(brand, {
        id: `first`,
        subject: `First`,
        blocks: [{ paragraph: `Hello` }],
      }),
    )
    await processor.drainOnce()
    expect(sent).toEqual([`left@seed.test`])
  })
})

Deno.test(`repeated rollback preserves table marks and merges each list and issue once`, async () => {
  await withSchema(async (sql) => {
    await sql`
      INSERT INTO subscriber_sends (list_id, issue, subject, started_at, recipients)
      VALUES ('news', 'first', 'First', now(), '{old,both}'),
             ('news', 'other', 'Other', now(), '{}'),
             ('other', 'first', 'Other', now(), NULL),
             ('news', 'legacy', 'Legacy', now(), '{old}'),
             ('news', 'empty', 'Empty', now(), NULL)
    `
    await sql`
      INSERT INTO subscriber_send_recipients (list_id, issue, mark)
      VALUES ('news', 'first', 'new'), ('news', 'first', 'both'),
             ('news', 'other', 'second'), ('other', 'first', 'different')
    `
    const marks = () => sql`SELECT * FROM subscriber_send_recipients ORDER BY list_id, issue, mark`
    const before = await marks()
    const { transfer } = await rollback(0)
    await sql.unsafe(transfer)
    await sql.unsafe(transfer)
    const rows = await sql`SELECT recipients FROM subscriber_sends ORDER BY list_id, issue`
    expect(rows.map(({ recipients }) => recipients === null ? null : recipients.sort())).toEqual([
      null,
      [`both`, `new`, `old`],
      [`old`],
      [`second`],
      [`different`],
    ])
    expect(await marks()).toEqual(before)
  })
})

Deno.test(`a failed delivery transfer stops the rollback before deploy`, async () => {
  const result = await rollback(3)
  expect(result.deploy).toBe(``)
  expect(result.code).toBe(3)
})

Deno.test(`an invalid project stops rollback before contacting the server`, async () => {
  const result = await rollback(0, `two words`)
  expect(result.code).toBe(1)
  expect(result.transfer).toBe(``)
  expect(result.deploy).toBe(`Invalid PROJECT\n`)
})
