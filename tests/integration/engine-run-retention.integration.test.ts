import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { insertRun, RunStatus } from "@server/engine-runs/+lib.ts"
import { expireRunFolders } from "@server/engine-runs/retention.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { migratedSchema } from "./migrated-schema.ts"

const fixture = migratedSchema({ max: 1 })
const now = new Date(`2027-04-01T00:00:00Z`)
const cutoff = new Date(`2027-01-01T00:00:00Z`)
const old = new Date(cutoff.getTime() - 1)

for (
  const [name, status, ended, remove, link] of [
    [`removes a completed folder one millisecond past 90 days`, RunStatus.Done, old, true],
    [`keeps exactly 90 days`, RunStatus.Done, cutoff, false],
    [`keeps newer failures`, RunStatus.Failed, now, false],
    [`keeps running work`, RunStatus.Running, null, false],
    [`keeps parked work`, RunStatus.Parked, old, false],
    [`keeps blocked work`, RunStatus.Blocked, old, false],
    [`keeps waiting work`, RunStatus.Waiting, old, false],
    [`keeps unfinished closing steps`, RunStatus.Done, old, false, `closing`],
    [`keeps an open run ask`, RunStatus.Done, old, false, `run ask`],
    [`keeps an open issue ask across case changes`, RunStatus.Done, old, false, `issue`],
    [`keeps an open source ask`, RunStatus.Done, old, false, `source`],
    [`removes after the ask closes`, RunStatus.Failed, old, true, `ask closes`],
    [`keeps chat context`, RunStatus.Done, old, false, `context`],
    [`keeps a replaced chat attempt after its audit expires`, RunStatus.Failed, old, false, `chat`],
    [`keeps both ends of a resume`, RunStatus.Done, old, false, `resume`],
  ] as const
) {
  Deno.test(`run retention ${name}`, async () => {
    await fixture.withSchema(async (sql) => {
      const id = uuidV7()
      await insertRun(sql, { ...RUN, id, issue: `acme/shop#1` })
      await sql`UPDATE runs SET status = ${status}, ended_at = ${ended}, cost_micros = 100
        WHERE id = ${id}`
      const folders = [id, uuidV7(), `../unknown`]
      if (link === `closing`) {
        await sql`UPDATE runs SET closing_steps = '{1}' WHERE id = ${id}`
      }
      if (link === `run ask` || link === `source` || link === `issue` || link === `ask closes`) {
        await sql`INSERT INTO asks (id, project, run_id, issue, source, kind, question, created_at, closed_at)
          VALUES (${uuidV7()}, 'acme/shop', ${link === `run ask` || remove ? id : null},
            ${link === `issue` ? `Acme/Shop#1` : null},
            ${link === `source` ? `run:${id}` : uuidV7()}, 'decision', '?', ${old},
            ${remove ? now : null})`
      }
      if (link === `context`) {
        await sql`INSERT INTO chats (id, run_id, created_at, context)
          VALUES (${uuidV7()}, ${id}, ${old}, 3)`
      }
      if (link === `chat`) {
        await sql`UPDATE runs SET name = 'chat' WHERE id = ${id}`
      }
      if (link === `resume`) {
        const next = uuidV7()
        await insertRun(sql, { ...RUN, id: next, resumeId: id })
        await sql`UPDATE runs SET status = 2, ended_at = ${old} WHERE id = ${next}`
        folders.push(next)
      }
      const before = await sql`SELECT * FROM runs ORDER BY id`
      const removed: string[] = []
      await expireRunFolders({
        sql,
        runsDir: `/runs`,
        now: () => now,
        log: (message) => {
          throw new Error(message)
        },
        files: {
          list: async () => folders,
          removeDir: async (path) => {
            removed.push(path)
          },
        },
      })
      expect(removed).toEqual(remove ? [`/runs/${id}`] : [])
      expect(await sql`SELECT * FROM runs ORDER BY id`).toEqual(before)
    })
  })
}

Deno.test(`run retention retries failures, skips absent folders and continues after errors`, async () => {
  await fixture.withSchema(async (sql) => {
    const ids = [uuidV7(), uuidV7(), uuidV7()]
    for (const id of ids) {
      await insertRun(sql, { ...RUN, id })
      await sql`UPDATE runs SET status = 2, ended_at = ${old} WHERE id = ${id}`
    }
    const folders = new Set(ids.slice(0, 2))
    const attempts: string[] = []
    const logs: string[] = []
    let listingFailed = false
    const sweep = () =>
      expireRunFolders({
        sql,
        runsDir: `/runs`,
        now: () => now,
        log: (line) => logs.push(line),
        files: {
          async list() {
            if (!listingFailed) {
              listingFailed = true
              throw new Error(`list failed`)
            }
            return [...folders]
          },
          async removeDir(path) {
            attempts.push(path)
            if (attempts.length === 1) throw new Error(`remove failed`)
            folders.delete(path.slice(6))
          },
        },
      })
    await sweep()
    expect(logs[0]).toContain(`list failed`)
    await sweep()
    expect(logs[1]).toContain(`remove failed`)
    expect(attempts).toHaveLength(2)
    await sweep()
    await sweep()
    expect(attempts.slice(2)).toEqual([attempts[0]])
    expect(folders.size).toBe(0)
  })
})
