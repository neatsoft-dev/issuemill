import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import { UserRole } from "@domain/identity"
import { pushAsk, pushDueAsks, recordAsk } from "@server/engine-asks/+lib.ts"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { ACCOUNTS, envOf, fakeNtfy } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { hostPusher } from "../../infra/scripts/engine-run.ts"
import type postgres from "postgres"
import { CryptoService } from "@spy4x/server/crypto"
import { createSlackInstalls, type SlackInstallInput } from "../../apps/api/services/slack.ts"
import { accountInGroup, joinEngineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { insertUser, operatorUser, withSchema } from "./group-team.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The Slack installs store against a real Postgres built from the migrations: a workspace has
 * one row, its bot token sealed so that only its own row opens it, and every way out of an install
 * deletes the row. Needs "DB_HOST", "DB_USER", "DB_PASS" and "DB_NAME" (recipe in
 * docs/handoff.md); it fails when they are missing.
 */

const key = `cd`.repeat(32)
const cipher = CryptoService.fromHexKey(key)

function install(userId: number, over: Partial<SlackInstallInput> = {}): SlackInstallInput {
  return {
    userId,
    teamId: `T1`,
    teamName: `Acme`,
    appId: `A1`,
    botUserId: `B1`,
    installerSlackId: `U1`,
    scopes: `chat:write,channels:read`,
    token: `xoxb-first`,
    ...over,
  }
}

async function rows(sql: postgres.Sql) {
  return await sql<
    {
      id: string
      userId: number
      teamId: string
      botUserId: string
      installerSlackId: string | null
      channelId: string | null
      sealed: string
    }[]
  >`
    SELECT id, user_id, team_id, bot_user_id, installer_slack_id, channel_id,
      bot_token_encrypted AS sealed
    FROM slack_installs ORDER BY team_id
  `
}

const single = migratedSchema({ max: 1, camel: true })

/** A live host with local HTTP and a passing scan. */
async function host(sql: postgres.Sql, engine = sql) {
  const installs = createSlackInstalls({ sql, cipher })
  const owner = await operatorUser(sql, UserRole.ADMIN)
  await installs.save(install(owner))
  const [first] = await rows(sql)
  await installs.setChannel(owner, first.id, `C1`)
  const env = {
    ENGINE_NTFY_TOPIC: `real-topic`,
    ENGINE_PUSHES_LIVE: `true`,
    SLACK_TOKEN_KEY: ` ${key} `,
  }
  const ntfy = fakeNtfy()
  const messages: unknown[][] = []
  const posts: { channel: string; blocks?: { elements?: { value: string }[] }[] }[] = []
  const send = hostPusher(engine, envOf(env), {
    readAccounts: () => Promise.resolve(ACCOUNTS),
    scan: () => Promise.resolve(true),
    fetch: async (input, init) => {
      const request = new Request(input, init)
      if (request.url !== `https://slack.com/api/chat.postMessage`) return ntfy.fetch(input, init)
      const post = await request.json()
      posts.push(post)
      const { channel, text } = post
      messages.push([channel, text, request.headers.get(`authorization`)])
      if (channel === `Cbad`) throw new Error(`private response`)
      return Response.json({ ok: true, channel, ts: `1.0` })
    },
  })
  const push = (kind = PushKind.Ask, title = `Question`) => send({ kind, title, body: `A&B` }, null)
  return { push, installs, first, owner, ntfy, messages, env, send, posts }
}

const decisions = migratedSchema({ max: 1, appMax: 1 })

Deno.test(`host Slack: initial and due questions follow each installer's dashboard access`, async () => {
  await decisions.withSchema(async (sql, app) => {
    const { send, posts, installs, owner, env, messages } = await host(app, sql)
    const second = await operatorUser(app, UserRole.ADMIN)
    await installs.save(install(second, { teamId: `T2`, installerSlackId: `U2` }))
    await installs.setChannel(second, (await rows(app))[1].id, `C2`)
    await installs.save(install(owner, { teamId: `T3`, installerSlackId: null }))
    await installs.setChannel(owner, (await rows(app))[2].id, `C3`)
    await onAccount(sql, `shop`, `own`)
    await joinEngineGroup(sql, owner)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `client`, client)
    await onAccount(sql, `site`, `client`)
    await joinEngineGroup(sql, second, client)
    const ask = { project: `shop`, question: `acme/site#7 or acme/shop#8?` }
    const labels = [`Wait for acme/site#7`, `Wait for acme/site#6`]
    const id = (await recordAsk(sql, new Date(`2026-10-01T00:00:00Z`), {
      ...ask,
      source: `ask:session`,
      kind: `decision`,
      issue: null,
      runId: null,
      options: labels.map((label) => ({ label, detail: `` })),
      context: ``,
    }))!
    const push = () => pushAsk(sql, send, { ...ask, id }, `https://example.org/`, null)
    const blocks = (channel: string) => posts.find((post) => post.channel === channel)!.blocks
    await push()
    const check = () => {
      expect(posts.map((p) => p.channel).sort()).toEqual([`C1`, `C3`])
      expect(blocks(`C3`)).toBeUndefined()
      const shown = `another group's issue or acme/shop#8?`
      for (const [, text] of messages) expect(text).toContain(shown)
      expect(JSON.stringify(blocks(`C1`))).toContain(shown)
      expect(JSON.stringify(posts)).not.toContain(`site#`)
      posts.length = messages.length = 0
    }
    check()
    await installs.save(install(second, { teamId: `T2`, installerSlackId: null }))
    const at = new Date(`2026-10-02T00:00:00Z`)
    await sql`UPDATE asks SET push_due_at = ${at}`
    await pushDueAsks({
      sql,
      push: send,
      env: envOf(env),
      now: () => at,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      log: (line) => {
        throw new Error(line)
      },
    })
    check()
    await installs.save(install(second, { teamId: `T2`, installerSlackId: `U2` }))
    await joinEngineGroup(sql, second)
    await push()
    expect(blocks(`C1`)!.at(-1)!.elements).toMatchObject([
      { value: `Wait for another group's issue (2)` },
      { value: `Wait for another group's issue (1)` },
    ])
    expect(JSON.stringify(blocks(`C1`))).not.toContain(`site#`)
    expect(messages.find(([channel]) => channel === `C2`)![1]).toContain(ask.question)
    expect(blocks(`C2`)!.at(-1)!.elements).toMatchObject(labels.map((value) => ({ value })))
    const optionLabel = blocks(`C1`)!.at(-1)!.elements![0].value
    expect(
      await installs.answer({
        teamId: `T1`,
        appId: `A1`,
        channelId: `C1`,
        userId: `U1`,
        messageTs: `4102444800`,
        input: { askId: id, option: 0, optionLabel },
        requestId: null,
      }),
    ).toBe(true)
  })
})

Deno.test(`host Slack: immediate and due decisions offer only current pending choices`, async () => {
  await decisions.withSchema(async (sql, app) => {
    const { send, posts, installs, owner, env } = await host(app)
    const at = new Date(`2026-10-01T00:00:00Z`)
    const ask = { project: `seed`, question: `Ship?` }
    const id = (await recordAsk(sql, at, {
      ...ask,
      source: `ask:session`,
      kind: `decision`,
      issue: null,
      runId: null,
      options: [{ label: `Ship`, detail: `private` }],
      context: ``,
    }))!
    const immediate = () => pushAsk(sql, send, { ...ask, id }, `https://example.org/`, null)
    await immediate()
    expect(posts.shift()!.blocks).toMatchObject([
      { text: { text: `seed: decision needed\nShip?\nAnswer: https://example.org/` } },
      { elements: [{ action_id: `answer:${id}:0`, value: `Ship` }] },
    ])
    await sql`UPDATE asks SET push_due_at = ${at}, options = '[{"label":"Wait","detail":""}]'`
    const logs: string[] = []
    await pushDueAsks({
      sql,
      push: send,
      env: envOf(env),
      now: () => at,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      log: (line) => logs.push(line),
    })
    expect(logs).toEqual([])
    expect(posts.shift()!.blocks?.[1].elements).toMatchObject([
      { action_id: `answer:${id}:0`, value: `Wait` },
    ])
    for (const field of [`closed_at`, `answered_at`]) {
      await sql`UPDATE asks SET ${sql(field)} = ${at}`
      await immediate()
      expect(posts.shift()!.blocks).toBeUndefined()
      await sql`UPDATE asks SET ${sql(field)} = NULL`
    }
    await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by) VALUES (${id}, ${id}, 'done', ${owner})`
    await immediate()
    expect(posts.shift()!.blocks).toBeUndefined()
    await sql`UPDATE ask_answers SET undone_at = now()`
    await immediate()
    expect(posts.shift()!.blocks?.[1].elements?.[0].value).toBe(`Wait`)
    await installs.save(install(owner, { installerSlackId: null }))
    await immediate()
    expect(posts.shift()!.blocks).toBeUndefined()
  })
})

Deno.test(`host Slack: missing decisions and failed group reads leave only ntfy`, async () => {
  await decisions.withFreshSchema(async (sql, app) => {
    const { send, posts, ntfy } = await host(app, sql)
    const ask = { project: `shop`, question: `Ship?` }
    const id = (await recordAsk(sql, new Date(`2026-10-01T00:00:00Z`), {
      ...ask,
      source: `ask:session`,
      kind: `decision`,
      issue: null,
      runId: null,
      options: [{ label: `Yes`, detail: `` }],
      context: ``,
    }))!
    const push = () => pushAsk(sql, send, { ...ask, id }, `link`, null)
    await push()
    expect(posts.shift()!.blocks).toBeDefined()
    using log = stub(console, `error`, () => {})
    await sql`UPDATE asks SET options = '[]'`
    await push()
    expect(posts.shift()!.blocks).toBeUndefined()
    await sql`ALTER TABLE group_members RENAME TO unavailable`
    await push()
    expect(posts).toEqual([])
    expect(log.calls.map((call) => call.args)).toEqual([[`Slack lookup failed`]])
    await sql`DELETE FROM asks WHERE id = ${id}`
    await push()
    expect(posts).toEqual([])
    expect(ntfy.taken).toHaveLength(4)
  })
})

Deno.test(`host Slack: questions, failed gates, merges and supplied digests mirror ntfy`, async () => {
  await single.withSchema(async (sql) => {
    const { push, installs, first, owner, ntfy, messages } = await host(sql)
    for (
      const [kind, title] of [
        [PushKind.Ask, `Question`],
        [PushKind.Urgent, `Gate failed`],
        [PushKind.Good, `Merged`],
        [PushKind.Digest, `Digest`],
        [PushKind.Notice, `Decision`],
      ] as const
    ) {
      const channel = `C${kind}`
      await installs.setChannel(owner, first.id, channel)
      expect((await push(kind, title)).sent).toBe(true)
      expect(ntfy.taken.shift()).toMatchObject({ title, body: `A&B` })
      expect(messages.splice(0)).toEqual([[channel, `${title}\nA&amp;B`, `Bearer xoxb-first`]])
    }
  })
})

Deno.test(`host Slack: only live non-test pushes with a key and a selected active admin install`, async () => {
  await single.withSchema(async (sql) => {
    const { push, installs, first, owner, messages, env, ntfy } = await host(sql)
    await push(PushKind.Test)
    env.ENGINE_PUSHES_LIVE = `false`
    expect((await push()).sent).toBe(false)
    env.ENGINE_NTFY_TOPIC = `test`
    await push()
    env.ENGINE_PUSHES_LIVE = `true`
    env.SLACK_TOKEN_KEY = ``
    await push()
    env.SLACK_TOKEN_KEY = key
    await sql`UPDATE users SET role = ${UserRole.SUPERVISOR} WHERE id = ${owner}`
    await push()
    await sql`UPDATE users SET role = ${UserRole.ADMIN} WHERE id = ${owner}`
    for (const field of [`blocked_at`, `deleted_at`, `guest_since`]) {
      await sql`UPDATE users SET ${sql(field)} = now() WHERE id = ${owner}`
      await push()
      await sql`UPDATE users SET ${sql(field)} = NULL WHERE id = ${owner}`
    }
    await installs.remove(owner, first.id, first.sealed)
    await push()
    await installs.save(install(owner))
    await push()
    await installs.setChannel(owner, (await rows(sql))[0].id, `C1`)
    await installs.removeByBot(`T1`, [`B1`])
    await push()
    await installs.save(install(owner))
    await installs.setChannel(owner, (await rows(sql))[0].id, `C1`)
    await installs.removeByTeam(`T1`)
    await push()
    expect(ntfy.taken).toHaveLength(11)
    expect(messages).toEqual([])
    await installs.save(install(owner))
    await installs.setChannel(owner, (await rows(sql))[0].id, `C1`)
    await push()
    expect(messages).toHaveLength(1)
  })
})

Deno.test(`host Slack: failures log only fixed reasons and preserve healthy deliveries and accounting`, async () => {
  await single.withFreshSchema(async (sql) => {
    const { push, installs, first, owner, messages, env, ntfy } = await host(sql)
    using log = stub(console, `error`, () => {})
    env.SLACK_TOKEN_KEY = `invalid`
    await push()
    env.SLACK_TOKEN_KEY = `ab`.repeat(32)
    await push()
    env.SLACK_TOKEN_KEY = key
    await installs.save(install(owner, { teamId: `T2` }))
    await installs.setChannel(owner, (await rows(sql))[1].id, `Cbad`)
    await push()
    await sql`UPDATE slack_installs SET bot_token_encrypted = ${first.sealed} WHERE team_id = 'T2'`
    await push()
    await sql`UPDATE slack_installs SET bot_token_encrypted = 'broken' WHERE team_id = 'T2'`
    await push()
    await sql`ALTER TABLE slack_installs RENAME TO unavailable`
    await push(PushKind.Notice)
    expect(log.calls.map((call) => call.args)).toEqual([
      [`Slack lookup failed`],
      [`Slack lookup failed`],
      [`Slack push failed`],
      [`Slack lookup failed`],
      [`Slack lookup failed`],
      [`Slack lookup failed`],
    ])
    expect(messages.filter(([channel]) => channel === `C1`)).toHaveLength(3)
    expect(messages).toHaveLength(4)
    expect(ntfy.taken).toHaveLength(6)
    expect(await sql`SELECT id FROM pushes`).toHaveLength(6)
  })
})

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
    expect(before).toMatchObject({ installerSlackId: `U1` })
    await installs.setChannel(first, before.id, `C1`)
    await installs.save(install(first, { installerSlackId: null }))
    expect(await rows(sql)).toMatchObject([{ installerSlackId: null, channelId: `C1` }])
    await installs.save(install(first, { installerSlackId: `U2` }))
    expect(await rows(sql)).toMatchObject([{ installerSlackId: `U2`, channelId: `C1` }])
    expect(await installs.holdsToken(`T1`, `xoxb-first`)).toBe(true)
    expect(await installs.holdsToken(`T1`, `xoxb-new`)).toBe(false)
    expect(await installs.holdsToken(`T2`, `xoxb-first`)).toBe(false)
    await installs.save(install(second, {
      token: `xoxb-new`,
      botUserId: `B2`,
      installerSlackId: null,
    }))
    const after = await rows(sql)

    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ installerSlackId: null, channelId: null })
    expect(after[0]).toMatchObject({ id: before.id, userId: second, botUserId: `B2` })
    expect(await (await installs.readToken(second, before.id))!.open()).toBe(`xoxb-new`)
    await installs.save(install(second))
    const [linked] = await rows(sql)
    await installs.remove(second, linked.id, linked.sealed)
    expect(await rows(sql)).toEqual([])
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
