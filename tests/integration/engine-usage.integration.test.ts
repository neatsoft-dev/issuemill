import { expect } from "@std/expect"
import { QuotaSource } from "@server/engine-runs/quota-history.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 1 })
const first = new Date("2026-12-28T10:00Z")
const later = new Date("2026-12-28T10:15Z")
const future = new Date("2027-01-01T00:00Z")
const session = { percent: 30, resetsAt: future }
const weekly = { percent: 50, resetsAt: future }

// #2713: a session report advances read_at even when the weekly window is missing.
const sessionOnly = { session, weekly: null }
const noReset = { percent: 60, resetsAt: null }
const full = { session, weekly }
for (
  const [name, previous, reading, percent, reset, weeklyRead, read = later] of [
    ["first session only", null, sessionOnly, 0, null, null],
    ["session only 15 minutes later", weekly, sessionOnly, 50, future, first],
    ["session after reset", { ...weekly, resetsAt: first }, sessionOnly, 0, null, null],
    ["session at reset", { ...weekly, resetsAt: later }, sessionOnly, 0, null, null],
    ["session with unknown prior reset", { ...weekly, resetsAt: null }, sessionOnly, 0, null, null],
    ["full report at zero", null, { session, weekly: { ...weekly, percent: 0 } }, 0, future, later],
    ["weekly only", null, { session: null, weekly }, 50, future, later],
    ["without reset", weekly, { session, weekly: noReset }, 60, future, later],
    ["equal refresh", weekly, full, 50, future, later],
    ["older report rejected", { ...weekly, percent: 60 }, full, 60, future, first, first],
    ["new window", { percent: 80, resetsAt: later }, full, 50, future, later],
  ] as const
) {
  Deno.test(`weekly usage dates the accepted reading: ${name}`, async () => {
    await withSchema(async (sql) => {
      if (previous) {
        await saveUsage(
          sql,
          "personal",
          { session: null, weekly: previous },
          first,
          QuotaSource.Ping,
        )
      }
      await saveUsage(sql, "personal", reading, later, QuotaSource.Ping)
      const [row] = await sql`
        SELECT weekly, weekly_resets_at, weekly_read_at, read_at FROM engine_usage
        WHERE account = 'personal'`
      expect(row).toEqual({
        weekly: percent,
        weekly_resets_at: reset,
        weekly_read_at: weeklyRead,
        read_at: read,
      })
    })
  })
}
