import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type postgres from "postgres"
import type { EmailMessage } from "@spy4x/email/message"
import type { EmailSender, SendResult } from "@spy4x/email/sender"
import type { OutboxEvent } from "@spy4x/server/outbox"
import {
  CONTACT_MAIL_JOB,
  CONTACT_PUSH_JOB,
  type ContactJobDeps,
  contactMailJob,
  contactPushJob,
  readContactSetup,
} from "./contact-message.ts"

const ID = `01936f6e-0000-7000-8000-000000000001`

const ROW = {
  name: `Ada Lovelace`,
  email: `ada@example.com`,
  service: `setup`,
  message: `We want our invoices sorted automatically.`,
  language: `en`,
  createdAt: new Date(`2026-12-02T10:00:00Z`),
}

function event(kind: string): OutboxEvent {
  return {
    id: `01936f6e-0000-7000-8000-0000000000ff`,
    eventKind: kind,
    aggregateType: `job`,
    aggregateId: ID,
    aggregateVersion: `0`,
    attemptCount: 1,
  }
}

/** A database whose every query answers `rows`. */
function fakeSql(rows: unknown[]): postgres.Sql {
  const sql = () => Promise.resolve(rows)
  return sql as unknown as postgres.Sql
}

function fakeSender(result: SendResult = okSend): EmailSender & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = []
  return {
    sent,
    send: (message) => {
      sent.push(message)
      return Promise.resolve(result)
    },
  }
}

const okSend: SendResult = { ok: true, accepted: [`owner@example.com`], duplicates: [] }

function deps(overrides: Partial<ContactJobDeps> = {}): ContactJobDeps & { lines: string[] } {
  const lines: string[] = []
  return {
    sql: fakeSql([ROW]),
    sender: fakeSender(),
    brand: { webAppUrl: `https://app.example.com` },
    setup: {
      ownerEmail: `owner@example.com`,
      ntfy: { baseUrl: `https://ntfy.example.com`, topic: `alerts` },
    },
    fetch: () => Promise.resolve(new Response(`{}`)),
    sleep: () => Promise.resolve(),
    log: (line) => lines.push(line),
    lines,
    ...overrides,
  }
}

describe(`the contact message mail`, () => {
  it(`goes to the owner with the sender as Reply-To and the service in the subject`, async () => {
    const sender = fakeSender()
    await contactMailJob(deps({ sender }))(event(CONTACT_MAIL_JOB))
    expect(sender.sent).toHaveLength(1)
    expect(sender.sent[0].to).toBe(`owner@example.com`)
    expect(sender.sent[0].replyTo).toBe(`ada@example.com`)
    expect(sender.sent[0].subject).toBe(`Website: Setup on your servers from Ada Lovelace`)
    expect(sender.sent[0].text).toContain(ROW.message)
  })

  it(`keeps a name or address with line breaks from adding mail headers`, async () => {
    const sender = fakeSender()
    const row = {
      ...ROW,
      name: `Ada\r\nBcc: evil@example.com`,
      email: `ada@example.com\r\nBcc: evil@example.com`,
    }
    await contactMailJob(deps({ sender, sql: fakeSql([row]) }))(event(CONTACT_MAIL_JOB))
    expect(sender.sent).toHaveLength(1)
    const { subject, replyTo } = sender.sent[0]
    expect(subject).not.toMatch(/[\r\n]/)
    expect(subject).toBe(`Website: Setup on your servers from Ada Bcc: evil@example.com`)
    expect(replyTo ?? ``).not.toMatch(/[\r\n]/)
  })

  it(`throws when the send fails, so the worker retries it`, async () => {
    const failed: SendResult = {
      ok: false,
      error: `refused`,
      accepted: [],
      rejected: [`owner@example.com`],
      duplicates: [],
    }
    const d = deps({ sender: fakeSender(failed) })
    await expect(contactMailJob(d)(event(CONTACT_MAIL_JOB))).rejects.toThrow()
    expect(d.lines.join(`\n`)).toContain(`will be retried`)
  })

  it(`logs and sends nothing without CONTACT_EMAIL or with mail off`, async () => {
    const sender = fakeSender()
    const noAddress = deps({ sender, setup: { ownerEmail: null, ntfy: null } })
    await contactMailJob(noAddress)(event(CONTACT_MAIL_JOB))
    expect(noAddress.lines.join(`\n`)).toContain(`CONTACT_EMAIL is not set`)
    const mailOff = deps({ sender: null })
    await contactMailJob(mailOff)(event(CONTACT_MAIL_JOB))
    expect(mailOff.lines.join(`\n`)).toContain(`mail is off`)
    expect(sender.sent).toHaveLength(0)
  })

  it(`logs no name, address or text of the message`, async () => {
    const d = deps({ sender: null })
    await contactMailJob(d)(event(CONTACT_MAIL_JOB))
    const logged = d.lines.join(`\n`)
    expect(logged).not.toContain(ROW.name)
    expect(logged).not.toContain(ROW.email)
  })
})

describe(`the contact message push`, () => {
  it(`posts the subject and the message to the configured ntfy topic`, async () => {
    const requests: Request[] = []
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return Promise.resolve(new Response(`{}`))
    }
    await contactPushJob(deps({ fetch }))(event(CONTACT_PUSH_JOB))
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(`https://ntfy.example.com/alerts`)
    expect(requests[0].headers.get(`title`)).toBe(
      `Website: Setup on your servers from Ada Lovelace`,
    )
    expect(await requests[0].text()).toBe(ROW.message)
  })

  it(`still succeeds when ntfy fails, and logs it`, async () => {
    const d = deps({ fetch: () => Promise.resolve(new Response(`down`, { status: 500 })) })
    await contactPushJob(d)(event(CONTACT_PUSH_JOB))
    expect(d.lines.join(`\n`)).toContain(`push failed`)
  })

  it(`still succeeds when the network throws`, async () => {
    const d = deps({ fetch: () => Promise.reject(new TypeError(`offline`)) })
    await contactPushJob(d)(event(CONTACT_PUSH_JOB))
    expect(d.lines.join(`\n`)).toContain(`push failed`)
  })

  it(`sends nothing when ntfy is not configured`, async () => {
    let called = false
    const fetch = () => {
      called = true
      return Promise.resolve(new Response(`{}`))
    }
    await contactPushJob(deps({ fetch, setup: { ownerEmail: null, ntfy: null } }))(
      event(CONTACT_PUSH_JOB),
    )
    expect(called).toBe(false)
  })
})

describe(`the contact setup`, () => {
  it(`reads CONTACT_EMAIL and the CONTACT_NTFY_* settings, never the alerts' own names`, () => {
    const env = new Map([
      [`CONTACT_EMAIL`, ` owner@example.com `],
      [`CONTACT_NTFY_URL`, `https://ntfy.example.com`],
      [`CONTACT_NTFY_TOPIC`, `alerts`],
      [`CONTACT_NTFY_TOKEN`, `tk_test`],
      [`ALERT_NTFY_URL`, `https://elsewhere.example.com`],
    ])
    expect(readContactSetup(env)).toEqual({
      ownerEmail: `owner@example.com`,
      ntfy: { baseUrl: `https://ntfy.example.com`, topic: `alerts`, token: `tk_test` },
    })
  })

  it(`is empty when nothing is set`, () => {
    expect(readContactSetup(new Map())).toEqual({ ownerEmail: null, ntfy: null })
  })
})
