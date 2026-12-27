import { expect } from "@std/expect"
import type postgres from "postgres"
import { CryptoService } from "@spy4x/server/crypto"
import { createSlackInstalls, type SlackInstallInput } from "../../apps/api/services/slack.ts"
import { insertUser, withSchema } from "./group-team.ts"

/**
 * The Slack installs store against a real Postgres built from schema.sql: a workspace has
 * one row, its bot token sealed so that only its own row opens it, and every way out of an install
 * deletes the row. Needs "DB_HOST", "DB_USER", "DB_PASS" and "DB_NAME" (recipe in
 * docs/handoff.md); it fails when they are missing.
 */

const cipher = CryptoService.fromHexKey(`cd`.repeat(32))

function install(userId: number, over: Partial<SlackInstallInput> = {}): SlackInstallInput {
  return {
    userId,
    teamId: `T1`,
    teamName: `Acme`,
    appId: `A1`,
    botUserId: `B1`,
    scopes: `chat:write,channels:read`,
    token: `xoxb-first`,
    ...over,
  }
}

async function rows(sql: postgres.Sql) {
  return await sql<
    { id: string; userId: number; teamId: string; botUserId: string; sealed: string }[]
  >`
    SELECT id, user_id, team_id, bot_user_id, bot_token_encrypted AS sealed
    FROM slack_installs ORDER BY team_id
  `
}

Deno.test(`slack installs: the token is sealed at rest and opens back only for its own row`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const owner = await insertUser(sql)
    const stranger = await insertUser(sql)

    await installs.save(install(owner))
    await installs.save(install(owner, { teamId: `T2`, token: `xoxb-second` }))
    const [first, second] = await rows(sql)

    expect(first.sealed).not.toContain(`xoxb-first`)
    expect(await (await installs.readToken(owner, first.id))!.open()).toBe(`xoxb-first`)
    expect(await installs.readToken(stranger, first.id)).toBeNull()
    // A ciphertext copied onto another workspace's row does not open there.
    await sql`UPDATE slack_installs SET bot_token_encrypted = ${first.sealed} WHERE id = ${second.id}`
    await expect((await installs.readToken(owner, second.id))!.open()).rejects.toThrow()
  })
})

Deno.test(`slack installs: a reinstall of the same workspace replaces its row and token`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const first = await insertUser(sql)
    const second = await insertUser(sql)

    await installs.save(install(first))
    const [before] = await rows(sql)
    expect(await installs.holdsToken(`T1`, `xoxb-first`)).toBe(true)
    expect(await installs.holdsToken(`T1`, `xoxb-new`)).toBe(false)
    expect(await installs.holdsToken(`T2`, `xoxb-first`)).toBe(false)
    await installs.save(install(second, { token: `xoxb-new`, botUserId: `B2` }))
    const after = await rows(sql)

    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id: before.id, userId: second, botUserId: `B2` })
    expect(await (await installs.readToken(second, before.id))!.open()).toBe(`xoxb-new`)
  })
})

Deno.test(`slack installs: a person lists only their own, oldest first, and never a token`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const owner = await insertUser(sql)
    const stranger = await insertUser(sql)
    await installs.save(install(owner, { teamId: `T2`, teamName: null }))
    await installs.save(install(owner))
    await installs.save(install(stranger, { teamId: `T3` }))
    const idOf = async (teamId: string) => (await rows(sql)).find((r) => r.teamId === teamId)!.id

    expect([...await installs.list(owner)]).toEqual([
      { id: await idOf(`T2`), teamName: null, channelId: null },
      { id: await idOf(`T1`), teamName: `Acme`, channelId: null },
    ])
  })
})

Deno.test(`slack installs: only the owner sets the channel, and a reinstall keeps it`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const owner = await insertUser(sql)
    const stranger = await insertUser(sql)
    await installs.save(install(owner))
    await installs.save(install(owner, { teamId: `T2` }))
    const [{ id }] = await rows(sql)
    const channels = async () => (await installs.list(owner)).map((row) => row.channelId)

    expect(await installs.setChannel(owner, id, `C1`)).toBe(true)
    expect(await installs.setChannel(stranger, id, `C2`)).toBe(false)
    expect(await channels()).toEqual([`C1`, null])

    await installs.save(install(owner, { token: `xoxb-new` }))
    expect(await channels()).toEqual([`C1`, null])
  })
})

Deno.test(`slack installs: another person's install of the workspace starts without a channel`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const first = await insertUser(sql)
    const second = await insertUser(sql)
    await installs.save(install(first))
    await installs.setChannel(first, (await rows(sql))[0].id, `C1`)

    await installs.save(install(second))

    expect((await installs.list(second)).map((row) => row.channelId)).toEqual([null])
    expect(await installs.list(first)).toEqual([])
  })
})

Deno.test(`slack installs: disconnect keeps a reinstall made during revocation`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const owner = await insertUser(sql)
    await installs.save(install(owner))
    const [{ id }] = await rows(sql)
    const stored = (await installs.readToken(owner, id))!
    expect(await stored.open()).toBe(`xoxb-first`)

    await installs.save(install(owner, { token: `xoxb-new` }))
    expect(await installs.remove(owner, id, stored.sealed)).toBe(false)
    expect(await (await installs.readToken(owner, id))!.open()).toBe(`xoxb-new`)
  })
})

for (const event of [`app_uninstalled`, `tokens_revoked`]) {
  Deno.test(`slack installs: a delayed ${event} cannot delete a reinstall`, async () => {
    await withSchema(async (sql) => {
      const installs = createSlackInstalls({ sql, cipher })
      const owner = await insertUser(sql)
      await installs.save(install(owner))
      await sql`UPDATE slack_installs SET updated_at = to_timestamp(100.75)`
      await installs.save(install(owner, { token: `xoxb-new` }))
      const removed = event === `app_uninstalled`
        ? await installs.removeByTeam(`T1`, 101)
        : await installs.removeByBot(`T1`, [`B1`], 101)
      expect(removed).toBe(false)
      const [{ id }] = await rows(sql)
      expect(await (await installs.readToken(owner, id))!.open()).toBe(`xoxb-new`)
    })
  })

  Deno.test(`slack installs: ${event} uses the install second even after a channel edit`, async () => {
    await withSchema(async (sql) => {
      const installs = createSlackInstalls({ sql, cipher })
      const owner = await insertUser(sql)
      const remove = (time?: number) =>
        event === `app_uninstalled`
          ? installs.removeByTeam(`T1`, time)
          : installs.removeByBot(`T1`, [`B9`, `B1`], time)

      for (const time of [100, 101, undefined]) {
        await installs.save(install(owner))
        await sql`UPDATE slack_installs SET updated_at = to_timestamp(100.75)`
        expect(await installs.setChannel(owner, (await rows(sql))[0].id, `C1`)).toBe(true)
        expect(await remove(0)).toBe(false)
        expect(await remove(99)).toBe(false)
        expect(await remove(time)).toBe(true)
        expect(await remove(time)).toBe(false)
        expect(await rows(sql)).toEqual([])
      }
    })
  })
}

Deno.test(`slack installs: each way out deletes only its own rows, and a person's go with them`, async () => {
  await withSchema(async (sql) => {
    const installs = createSlackInstalls({ sql, cipher })
    const owner = await insertUser(sql)
    const stranger = await insertUser(sql)
    for (const teamId of [`T1`, `T2`, `T3`, `T4`]) await installs.save(install(owner, { teamId }))
    const teamOf = async () => (await rows(sql)).map((row) => row.teamId)
    const idOf = async (teamId: string) => (await rows(sql)).find((r) => r.teamId === teamId)!.id

    const id = await idOf(`T1`)
    const { sealed } = (await installs.readToken(owner, id))!
    expect(await installs.remove(stranger, id, sealed)).toBe(false)
    expect(await installs.remove(owner, id, sealed)).toBe(true)
    expect(await teamOf()).toEqual([`T2`, `T3`, `T4`])

    expect(await installs.removeByTeam(`T2`)).toBe(true)
    expect(await installs.removeByTeam(`T2`)).toBe(false)
    expect(await teamOf()).toEqual([`T3`, `T4`])

    expect(await installs.removeByBot(`T3`, [`B9`, `U1`])).toBe(false)
    expect(await installs.removeByBot(`T3`, [])).toBe(false)
    expect(await installs.removeByBot(`T4`, [`B1`])).toBe(true)
    expect(await teamOf()).toEqual([`T3`])

    await sql`DELETE FROM users WHERE id = ${owner}`
    expect(await teamOf()).toEqual([])
  })
})
