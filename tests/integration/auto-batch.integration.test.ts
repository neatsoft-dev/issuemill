import { expect } from "@std/expect"
import { batchStore } from "@server/engine-queue/auto-batch.ts"
import { liveShop, NOW, ownPause, SHOP, withSchema } from "./engine-queue-fixture.ts"

Deno.test(`only one dispatcher writes each repository and a fresh session resumes its plan`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`UPDATE queue_projects SET merge_on_green = TRUE, required_checks = ARRAY['ci']`
    const a = await sql.reserve()
    const b = await sql.reserve()
    try {
      const first = batchStore(a, () => NOW)
      const next = batchStore(b, () => NOW)
      const state = {
        plan: { repo: SHOP, base: `base`, head: `head`, branch: `batch/head`, included: [] },
        sources: [],
        required: [`ci`],
        review: `run`,
        pr: 3,
        started: NOW.getTime(),
        failures: 0,
      }
      let seen = false
      await first.locked(SHOP, async (previous, save) => {
        expect(previous).toBeNull()
        await save(state)
        await next.locked(SHOP, async () => {
          throw Error(`two writers`)
        })
        await next.locked(`acme/seed`, async () => {
          seen = true
        })
      })
      expect(seen).toBe(true)
      expect(await next.pending()).toEqual([SHOP])
      const enabled = () => next.enabled(`shop`, [`ci`], [`${SHOP}#1`])
      expect(await enabled()).toBe(true)
      expect(await next.enabled(`shop`, [`other`], [])).toBe(false)
      await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop','held',1)`
      expect(await enabled()).toBe(false)
      expect(await next.pending()).toEqual([])
      await sql`DELETE FROM project_stops`
      await ownPause(sql)
      expect(await enabled()).toBe(false)
      expect(await next.pending()).toEqual([])
      await next.locked(SHOP, async (previous, save) => {
        expect(previous).toEqual(state)
        await save(null)
      })
      expect(await sql`SELECT repo FROM queue_batches`).toHaveLength(0)
    } finally {
      a.release()
      b.release()
    }
  })
})
