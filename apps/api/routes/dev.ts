import { Hono } from "hono"
import type { Context } from "hono"
import { APIContext } from "../_types.ts"
import { validate } from "@spy4x/validation"
import { UUID_PATTERN } from "@spy4x/platform/universal/uuid"
import { PASSWORD_METHOD } from "@spy4x/server/auth/password"
import { normalizeEmail } from "@spy4x/server/auth"
import { authEmailSchema, authLoginSchema, UserRole } from "@domain/identity"
import { GroupRole } from "@domain/groups"
import { AccountName, ProjectName, RepositoryName, RunMode } from "@domain/engine"
import { recordAccessChange } from "@server/groups/group-change-log.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { causeKey } from "@server/engine-queue/+lib.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/+lib.ts"
import { install } from "@server/engine-settings/+lib.ts"
import { storeWeeklyMessage } from "@server/engine-weekly/+lib.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type } from "arktype"
import type { Sql, Transaction } from "@spy4x/server/db"
import type { AppDbBase } from "@api/services/db-base.ts"
import { readApiJson } from "@api/services/json-body.ts"
import { normalizeUsername } from "@api/services/sign-in.ts"
import { signUpClient } from "../middlewares/auth-rate-limits.ts"
import { errorResponse, validationResponse } from "../services/error-response.ts"

/** What the development-only routes need. */
export interface DevRouteDeps {
  /** Refuses every request with 403 when false, in case the route is ever mounted outside dev. */
  isDev: boolean
  /** Finds the user behind a sign-in name. */
  db: Pick<AppDbBase, "authStore">
  /** The client the cleanup's transaction runs on. */
  sql: Sql
  /** Closes every open socket of a user like a dropped connection; returns how many it closed. */
  closeSockets(userId: number): number
  /**
   * Gives a normalised address back its hourly code mails: its own, its sign-up total and the
   * sign-up share of `client` (what `signUpClient` answers for the caller), so a spec that signs a
   * fixed address up again and again is not refused with 429 on a dev stack that outlives one run.
   */
  forgetCodeBudget(email: string, client: string): Promise<void>
  /** A billing provider is configured. */
  billingOn: boolean
  /** The catalog's answer alone (`freePlanAllowsNothing`), whether or not billing is on. */
  freePlanAllowsNothing: boolean
}

/**
 * Routes that exist only in development, for the e2e specs and local scripts.
 *
 * Each route that names a user takes `{ login }`: what the user signs in with, an e-mail address or
 * an older account's username.
 *
 * `POST /cleanup-user` with `{ login }` deletes that user and everything that would stop the
 * delete: the groups they own or created (with their memberships, audit and outbox events), the
 * audit and outbox events they are the actor of, the notes they wrote, and the memberships they
 * granted in other groups.
 * It answers 200 when the login has no user, so a spec can call it before its own sign-up. For an
 * address it also forgets the code mails the address was sent this hour, which every sign-up
 * spends, so the caller's next sign-up of the address gets its code. A sign-up is counted
 * per address and client together, and the caller's client share is the one forgotten: the
 * e2e specs call this route through the same proxy as the browser they sign up with.
 *
 * `POST /add-member` with `{ login, groupId, role }` makes that user a member of a shared group
 * with the role (1 viewer, 2 editor, 3 admin), or changes the role of one who is. The product has
 * no way to add a member yet, and the notes e2e spec needs a second member of one group. It
 * answers 404 when the user or the shared group does not exist, and 409 for the group's owner,
 * whose role it never changes: a group has exactly one owner.
 *
 * `POST /close-sockets` with `{ login }` closes that user's WebSockets the way a dropped network
 * would, so an e2e spec can check that the app catches up after a reconnect. It answers with how
 * many sockets it closed.
 *
 * `POST /set-role` with `{ login, role }` gives that user the role (1 viewer, 2 operator,
 * 3 supervisor, 4 administrator), so the operator area's e2e spec has an operator. Production sets
 * a role with `deno task user:role` instead. It answers 404 when the user does not exist.
 *
 * `POST /last-mail` with `{ email }` answers the newest mail the worker sent to that address in
 * development (`dev_mail`): `{ subject, text }`, or 404 when there is none. The e2e specs read
 * sign-in, sign-up and password-reset codes this way.
 *
 * `POST /starter-data` with `{ login }` answers `{ done }`: whether the worker has handled every
 * starter data request of that user, with the notes on or off, or 404 when the user does not
 * exist. The e2e sign-up fixture waits for it before it pays for a new group, so the welcome note
 * never depends on which of the two came first.
 *
 * `POST /engine-run` with `{ name }` adds a finished lead run of that name, started now and costing
 * $1.25, to the mirrored engine tables, and announces the change in the same transaction the way a
 * mirror pass does. The dashboard's e2e spec sees it arrive without a reload. It answers `{ id }`.
 * With an `activity` line the run is still going. The website's screenshots (`apps/mpa/screenshots`)
 * vary the rest: `project` (its folder in the code root, `seed` by default), `issue` and its queue
 * `title`, `status`, `model`, `costMicros`, `startedMinutesAgo`, `minutes` (how long it ran), and
 * its report's `summary` and `prs`. With `blocked` (and an `issue` and `title`) its queue item is
 * blocked, a "Needs you" row on Now; with `blockedBy` (`{ issue, title? }`, at most 5, and an
 * `issue`) its issue is blocked by those open issues. `POST /engine-run/notes` with `{ id, notes }` adds those
 * progress notes to the run's timeline, oldest first (a finished run's spread over its run), and
 * announces the change, so a run's page
 * shows them arrive live. `POST /engine-run/finish` with `{ id, status }` ends a running run with
 * that status, its report's `summary` and `prs` when given, marks its queue item done and announces
 * the change, so Now shows a run leave "Running" live (the website's loops,
 * `apps/mpa/screenshots/loops.ts`); it answers 404 for a run that is not running.
 * `POST /engine-new-run` with `{ name }` adds a run of the new engine
 * (the `runs` table) that is still going, so a run's page offers Stop; it runs in `project`'s
 * folder of the code root, `seed` by default; it answers `{ id }`.
 * `POST /engine-new-run/end` with `{ id }` ends that run as done and announces the change, so an
 * open page learns it ended, and a send or a stop is refused with `RUN_ENDED`; it answers 404 for
 * a run that is not running. With `stopped: true` it ends the run as stopped by hand, as the
 * engine does once it carries out a Stop (the `/security` video, `media/security/recipe/`).
 * `POST /engine-new-run/deliver` with `{ id }` delivers every message to that run not delivered
 * yet, as the run's supervisor records it once the run's hook has shown it, with no message file,
 * and announces the change, so an open page shows it read live; it answers
 * `{ delivered }`, how many it delivered, 0 for a second call or a run with no message waiting.
 *
 * `POST /engine-ask` with `{ kind, question }` opens an ask on Now's "Needs you", as a mirror pass
 * records one, and announces the change. A decision needs `options` (`{ label, detail }`); `context`,
 * `project` (`seed` by default), `issue`, `runId` and `minutesAgo` are optional. It answers `{ id }`.
 * `POST /engine-ask/close` with `{ id }` closes it again, so a spec leaves no row behind.
 * `POST /engine-standstill` with `{ group, hoursAgo, cause }` opens a stretch in which that group
 * has started nothing for `hoursAgo` hours, as the dispatcher's standstill step records one, ending
 * the one it had open, and announces the change. It answers `{ id }`, or 404 for no such group.
 * `POST /engine-standstill/end` with `{ id }` ends it and announces the change.
 * `POST /engine-chat/answer` with `{ turnId, summary, costMicros }` answers a chat question that
 * no run answers yet, as the chat starter and a finished read-only run would: a done run with the
 * turn's id, that `summary` as its answer and one `tool` call when given, linked to the turn, and
 * announces the change. It answers 404 when the turn does not exist or already has a run.
 * `POST /engine-queue/unblock` with `{ issues }` marks those blocked queue items done and drops
 * their "blocked by" links, so a spec's blocked runs leave Now's "Needs you" and never push another
 * spec's rows past its first ten.
 * `POST /engine-queue` with `{ issue, title, source, rank }` queues that item, or queues it again
 * with those values, as the planner writes one, and announces the change, so a project's page shows
 * each queued item's reason line (the queue video, `media/queue/recipe/`).
 *
 * `POST /engine-digest` with `{ text }` stores a daily digest made now, its window the day before;
 * `hoursAgo` moves it back, `at` (an ISO 8601 date-time, which wins over `hoursAgo`) sets it to
 * that instant with its window the 24 hours before, `done` gives its facts that many merged items
 * and `summary` stores its summary. It answers `{ id }`.
 * `POST /engine-digests/clear` deletes every digest, so the digest e2e spec can show the empty list.
 * `POST /engine-digests/join-groups` with `{ login }` makes that person a viewer of every live group
 * they are not in, since only a person who sees every group reads digests and weekly messages.
 * `POST /engine-weekly` with `{ weekStart }` (a Monday, `YYYY-MM-DD`) stores that week's message as
 * the weekly pass does: `ideas` ideas, and one project with `features` named features and `others`
 * other merged issues. It answers `{ id }`. `POST /engine-weekly/clear` deletes every message.
 *
 * `POST /engine-checkout` with `{ name }` records a checkout of `<owner>/<name>` on the host, as a
 * mirror pass does, so the "Add project" e2e spec can add a project. With `account`, it also records
 * a sign-in for that account in `engine_accounts`, as the dispatcher does when it finds the
 * account's token file, and announces the change. With `login` too, an account in no group yet
 * goes to that user's oldest group they own, as an administrator assigns it on Limits. It answers
 * `{ success }`.
 * `POST /engine-usage` with `{ account, session, weekly, weeklyResetsInHours }` stores that
 * account's usage reading, in percent, taken now, as a run's rate-limit reading does, and announces
 * the change, so Limits shows the account's weekly pace. It answers `{ success }`.
 *
 * `GET /free-plan` answers `{ allowsNothing }`: whether billing is on and the free plan allows
 * nothing. The e2e sign-up fixture then puts each new group on the paid plan, so the specs run on
 * any product's catalog.
 */
export function createDevRoute(deps: DevRouteDeps) {
  return new Hono<APIContext>()
    .post("/cleanup-user", async (c) => {
      const user = await readLogin(c, deps)
      if (user instanceof Response) return user
      if (user.userId !== null) {
        await deleteUser(deps.sql, user.userId)
      }
      if (user.email !== null) await deps.forgetCodeBudget(user.email, signUpClient(c))
      return c.json({ success: true })
    })
    .post("/add-member", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(addMemberSchema, body)
      if (validation.error) {
        return validationResponse(c, validation.error.details)
      }
      const { login, groupId, role } = validation.data
      const key = await findPasswordKey(deps, login)
      if (!key) return errorResponse(c, `not_found`, { message: "No such user" })
      // Through `recordAccessChange`, as every member change goes: the group's revision rises
      // and its open pages hear of the change.
      const added = await deps.sql.begin(async (tx: Transaction) => {
        const rows = await tx`
          INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
          SELECT groups.id, ${key.userId}, ${role}, groups.owner_user_id
          FROM groups
          WHERE groups.id = ${groupId} AND groups.deleted_at IS NULL
          ON CONFLICT (group_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = NOW()
            WHERE group_members.role <> ${GroupRole.OWNER}
          RETURNING user_id
        `
        if (rows.length > 0) {
          const [{ ownerUserId }] = await tx<{ ownerUserId: number }[]>`
            SELECT owner_user_id FROM groups WHERE id = ${groupId}
          `
          await recordAccessChange(tx, groupId, ownerUserId, "group.member_added", [])
        }
        return rows
      })
      if (added.length === 0) {
        const owner = await deps.sql`
          SELECT 1 FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${key.userId} AND role = ${GroupRole.OWNER}
        `
        if (owner.length > 0) {
          return errorResponse(c, `conflict`, { message: "The owner's role is not changed here" })
        }
        return errorResponse(c, `not_found`, { message: "No such group" })
      }
      return c.json({ success: true })
    })
    .post("/set-role", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(setRoleSchema, body)
      if (validation.error) {
        return validationResponse(c, validation.error.details)
      }
      const key = await findPasswordKey(deps, validation.data.login)
      if (!key) return errorResponse(c, `not_found`, { message: "No such user" })
      await deps.sql`
        UPDATE users SET role = ${validation.data.role}, updated_at = NOW() WHERE id = ${key.userId}
      `
      return c.json({ success: true })
    })
    .post("/engine-run", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineRunSchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      const run = validation.data
      const id = uuidV7()
      // With an activity line and no status the run is still going, as a run's page shows it.
      const activity = run.activity ?? null
      const status = run.status ?? (activity === null ? `done` : `running`)
      const ago = run.startedMinutesAgo ?? 0
      // A run ends `minutes` after it started, and never later than now.
      const endedAgo = Math.max(ago - (run.minutes ?? 0), 0)
      // The run's final answer, in the keys the old engine wrote (`parseReport`).
      const result = run.summary || run.prs
        ? { summary: run.summary ?? null, prs: run.prs ?? [] }
        : null
      await deps.sql.begin(async (tx) => {
        await tx`
          INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
            budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, activity,
            result)
          VALUES (${id}, ${run.name}, 3, ${run.model ?? `opus`}, 'medium',
            ${`${install().codeRoot}/${run.project ?? `seed`}`}, ${run.issue ?? null}, 600, 5000000,
            50, '[]', NOW() - make_interval(mins => ${ago}),
            ${status === `running` ? null : tx`NOW() - make_interval(mins => ${endedAgo})`},
            ${status}, ${run.costMicros ?? 1250000}, ${activity},
            ${result === null ? null : tx.json(result)})`
        if (run.issue && run.title) {
          // The queue item gives the run its heading, "#12 Its title", as the mirror's does.
          await tx`
            INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
              updated_at)
            VALUES (${run.issue}, ${run.title}, 'github', 0,
              ${
            run.blocked ? `blocked` : status === `running` ? `claimed` : `done`
          }, ${id}, NOW(), NOW())
            ON CONFLICT (issue) DO UPDATE SET title = EXCLUDED.title, status = EXCLUDED.status,
              run_id = EXCLUDED.run_id, updated_at = NOW()`
        }
        // Each open "blocked by" link of its issue, as the mirror copies the old engine's.
        for (const blocker of run.blockedBy ?? []) {
          await tx`
            INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at, title)
            VALUES (${run.issue!}, ${blocker.issue}, 'blocked_by', TRUE, NOW(),
              ${blocker.title ?? null})
            ON CONFLICT (from_issue, to_issue, kind) DO UPDATE SET open = TRUE,
              title = EXCLUDED.title, seen_at = NOW()`
        }
        await announceEngineChange(tx, 1)
      })
      return c.json({ id })
    })
    // A run of the new engine that goes, as the engine's `insertRun` writes one: stoppable.
    .post("/engine-new-run", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineNewRunSchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      const id = uuidV7()
      await deps.sql.begin(async (tx) => {
        await tx`
          INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
            max_turns, allow, started_at, status)
          VALUES (${id}, ${validation.data.name}, ${RunMode.Write}, 'opus', 'medium',
            ${`${install().codeRoot}/${validation.data.project ?? `seed`}`}, 3600, 5000000, 50,
            ARRAY[]::text[], NOW(), ${RunStatus.Running})`
      })
      return c.json({ id })
    })
    // What the engine does when a run of its own ends (`closeRun`): done or stopped now, and a hint.
    .post("/engine-new-run/end", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineNewRunEndSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const status = validation.data.stopped ? RunStatus.Stopped : RunStatus.Done
      const changed = await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE runs SET status = ${status}, ended_at = NOW()
          WHERE id = ${validation.data.id} AND status = ${RunStatus.Running} RETURNING id`
        await announceEngineChange(tx, rows.length)
        return rows.length
      })
      if (changed === 0) return errorResponse(c, `not_found`, { message: "No such running run" })
      return c.json({ success: true })
    })
    // What the run's supervisor records (`deliverMessages`), with no file: every message to the run
    // not delivered yet is delivered now, and a hint.
    .post("/engine-new-run/deliver", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineNewRunDeliverSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { id } = validation.data
      const delivered = await deps.sql.begin(async (tx) => {
        const pending = await tx<{ id: string }[]>`
          SELECT m.id FROM run_events m
          WHERE m.run_id = ${id} AND m.kind = ${RunEventKind.MessageRequest}
            AND NOT EXISTS (
              SELECT 1 FROM run_events d WHERE d.run_id = ${id}
                AND d.kind = ${RunEventKind.MessageDelivered} AND d.detail = m.id::text)
          ORDER BY m.id`
        for (const message of pending) {
          await tx`INSERT INTO run_events (id, run_id, at, kind, detail)
            VALUES (${uuidV7()}, ${id}, NOW(), ${RunEventKind.MessageDelivered}, ${message.id})`
        }
        await announceEngineChange(tx, pending.length)
        return pending.length
      })
      return c.json({ delivered })
    })
    // What a mirror pass does when a running run's last words change: rewrite the row and hint.
    .post("/engine-run/activity", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineActivitySchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      const changed = await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE engine_runs SET activity = ${validation.data.activity}
          WHERE id = ${validation.data.id} RETURNING id`
        await announceEngineChange(tx, rows.length)
        return rows.length
      })
      if (changed === 0) return errorResponse(c, `not_found`, { message: "No such run" })
      return c.json({ success: true })
    })
    // What a mirror pass does when a run writes progress notes: add them to its timeline and hint.
    .post("/engine-run/notes", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineNotesSchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      const { id, notes } = validation.data
      await deps.sql.begin(async (tx) => {
        // A mirrored row keeps the old engine's rowid; a random one far above them never clashes.
        // A running run's notes arrive now, a millisecond apart, in the order given. A finished
        // run's notes are spread evenly over its run, the last one at its end, as it wrote them.
        await tx`
          INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
          SELECT 1000000000000 + floor(random() * 1000000000000)::int8 + n, r.id,
            CASE WHEN r.ended_at IS NULL THEN NOW() + n * interval '1 millisecond'
            ELSE r.started_at + (r.ended_at - r.started_at) * (n::float8 / count(*) OVER ())
            END, 'note', detail
          FROM unnest(${notes}::text[]) WITH ORDINALITY AS t(detail, n)
          JOIN engine_runs r ON r.id = ${id}`
        await announceEngineChange(tx, notes.length)
      })
      return c.json({ success: true })
    })
    // What a mirror pass does when a run ends: its status, end and report, its queue item, a hint.
    .post("/engine-run/finish", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineFinishSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { id, status, summary, prs } = validation.data
      const result = summary || prs ? { summary: summary ?? null, prs: prs ?? [] } : null
      const changed = await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE engine_runs SET status = ${status}, ended_at = NOW(), activity = NULL,
            result = ${result === null ? null : tx.json(result)}
          WHERE id = ${id} AND status = 'running' RETURNING id`
        if (rows.length > 0) {
          await tx`UPDATE engine_queue SET status = 'done', updated_at = NOW() WHERE run_id = ${id}`
        }
        await announceEngineChange(tx, rows.length)
        return rows.length
      })
      if (changed === 0) return errorResponse(c, `not_found`, { message: "No such running run" })
      return c.json({ success: true })
    })
    // What a mirror pass records when the engine asks the owner something (docs/engine-asks.md).
    .post("/engine-ask", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineAskSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const ask = validation.data
      const id = uuidV7()
      await deps.sql.begin(async (tx) => {
        await tx`
          INSERT INTO engine_asks (id, project, issue, run_id, source, kind, question, options,
            context, created_at)
          VALUES (${id}, ${ask.project ?? `seed`}, ${ask.issue ?? null}, ${ask.runId ?? null},
            ${`e2e:${id}`},
            ${ask.kind}, ${ask.question}, ${tx.json(ask.options ?? [])}, ${ask.context ?? ``},
            NOW() - make_interval(mins => ${ask.minutesAgo ?? 0}))`
        await announceEngineChange(tx, 1)
      })
      return c.json({ id })
    })
    .post("/engine-ask/close", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineAskCloseSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE engine_asks SET closed_at = NOW()
          WHERE id = ${validation.data.id} AND source LIKE 'e2e:%' AND closed_at IS NULL
          RETURNING id`
        await announceEngineChange(tx, rows.length)
      })
      return c.json({ success: true })
    })
    // What the dispatcher's standstill step records (docs/queue-pushes.md, "Standstill pushes").
    .post("/engine-standstill", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineStandstillSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { group, hoursAgo, cause } = validation.data
      const id = uuidV7()
      const opened = await deps.sql.begin(async (tx) => {
        // A group has at most one open stretch, so one a stopped spec left behind makes room.
        await tx`
          UPDATE engine_standstills SET ended_at = NOW()
          WHERE group_id = ${group} AND ended_at IS NULL`
        const rows = await tx`
          INSERT INTO engine_standstills (id, group_id, started_at)
          SELECT ${id}, id, NOW() - make_interval(hours => ${hoursAgo})
          FROM groups WHERE id = ${group} AND deleted_at IS NULL RETURNING id`
        if (rows.length === 0) return false
        await tx`
          INSERT INTO engine_standstill_causes (id, standstill_id, key, text, began_at)
          VALUES (${uuidV7()}, ${id}, ${causeKey(cause)}, ${cause},
            NOW() - make_interval(hours => ${hoursAgo}))`
        await announceEngineChange(tx, 1)
        return true
      })
      if (!opened) return errorResponse(c, `not_found`, { message: "No such group" })
      return c.json({ id })
    })
    .post("/engine-standstill/end", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineStandstillEndSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE engine_standstills SET ended_at = NOW()
          WHERE id = ${validation.data.id} AND ended_at IS NULL RETURNING id`
        await announceEngineChange(tx, rows.length)
      })
      return c.json({ success: true })
    })
    // What the chat starter and a finished read-only run leave behind (docs/engine-runs.md). With
    // `failed` the run ended `failed` with that error and no answer; `launched` adds the start event
    // a run that began has, which a run no provider could take lacks (the chat read's `unavailable`).
    .post("/engine-chat/answer", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineChatAnswerSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { turnId, summary, costMicros, tool, failed } = validation.data
      const linked = await deps.sql.begin(async (tx) => {
        // The answering run takes the turn's id, or its retry's, as the chat starter gives it.
        const added = await tx`
          INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
            max_turns, allow, started_at, ended_at, status, cost_micros, result)
          SELECT coalesce(t.retry_id, t.id), ${`chat-${turnId.slice(-8)}`}, ${RunMode.Read}, 'opus',
            'medium', ${install().codeRoot}, 600, 1000000, 20, ARRAY[]::text[],
            NOW() - interval '2 minutes', NOW(), ${failed ? RunStatus.Failed : RunStatus.Done},
            ${costMicros}, ${failed ? null : tx.json({ summary: summary! })}
          FROM chat_turns t WHERE t.id = ${turnId} AND t.run_id IS NULL
          ON CONFLICT (id) DO NOTHING`
        if (added.count === 0) return 0
        const event = (at: string, kind: RunEventKind, detail: string) =>
          tx`INSERT INTO run_events (id, run_id, at, kind, detail)
            SELECT ${uuidV7()}, coalesce(t.retry_id, t.id), NOW() - ${at}::interval, ${kind},
              ${detail}
            FROM chat_turns t WHERE t.id = ${turnId}`
        if (failed?.launched) await event(`90 seconds`, RunEventKind.Start, `started`)
        if (tool) await event(`1 minute`, RunEventKind.Tool, tool)
        if (failed) await event(`0 seconds`, RunEventKind.Error, failed.error)
        const rows = await tx`UPDATE chat_turns SET run_id = coalesce(retry_id, id)
          WHERE id = ${turnId}`
        await announceEngineChange(tx, rows.count)
        return rows.count
      })
      if (linked === 0) return errorResponse(c, `not_found`, { message: "No such open turn" })
      return c.json({ success: true })
    })
    .post("/engine-queue/unblock", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineUnblockSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      await deps.sql.begin(async (tx) => {
        const rows = await tx`
          UPDATE engine_queue SET status = 'done', updated_at = NOW()
          WHERE issue = ANY(${validation.data.issues}::text[]) AND status = 'blocked'
          RETURNING issue`
        const links = await tx`
          DELETE FROM engine_issue_links WHERE from_issue = ANY(${validation.data.issues}::text[])
          RETURNING from_issue`
        await announceEngineChange(tx, rows.length + links.length)
      })
      return c.json({ success: true })
    })
    // A queued item as the planner writes one: its reason in `source`, its place in `rank`.
    .post("/engine-queue", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineQueueSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const item = validation.data
      await deps.sql.begin(async (tx) => {
        await tx`
          INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
          VALUES (${item.issue}, ${item.title}, ${item.source}, ${item.rank}, 'queued', NOW(), NOW())
          ON CONFLICT (issue) DO UPDATE SET title = EXCLUDED.title, source = EXCLUDED.source,
            rank = EXCLUDED.rank, status = 'queued', updated_at = NOW()`
        await announceEngineChange(tx, 1)
      })
      return c.json({ success: true })
    })
    // What a mirror pass records when it sees a checkout on the host (docs/engine-mirror.md).
    .post("/engine-checkout", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineCheckoutSchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      await deps.sql`
        INSERT INTO engine_checkouts (name, seen_at) VALUES (${validation.data.name}, NOW())
        ON CONFLICT (name) DO UPDATE SET seen_at = EXCLUDED.seen_at`
      const { account, login } = validation.data
      const key = login === undefined ? null : await findPasswordKey(deps, login)
      if (login !== undefined && !key) {
        return errorResponse(c, `not_found`, { message: "No such user" })
      }
      if (account) {
        await deps.sql.begin(async (tx) => {
          await tx`
            INSERT INTO engine_accounts (account, seen_at) VALUES (${account}, NOW())
            ON CONFLICT (account) DO NOTHING`
          if (key) {
            await tx`
              INSERT INTO account_groups (account, group_id, updated_by)
              SELECT ${account}, id, ${key.userId} FROM groups
               WHERE owner_user_id = ${key.userId} AND deleted_at IS NULL
               ORDER BY created_at, id LIMIT 1
              ON CONFLICT (account) DO NOTHING`
          }
          await announceEngineChange(tx, 1)
        })
      }
      return c.json({ success: true })
    })
    // What a run's rate-limit reading stores (`saveUsage`): one account's usage, read now.
    .post("/engine-usage", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineUsageSchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { account, session, weekly, weeklyResetsInHours } = validation.data
      await deps.sql.begin(async (tx) => {
        await tx`
          INSERT INTO engine_usage
            (account, session, weekly, session_resets_at, weekly_resets_at, read_at, weekly_read_at)
          VALUES (${account}, ${session}, ${weekly}, NOW() + interval '2 hours',
            NOW() + make_interval(hours => ${weeklyResetsInHours}), NOW(), NOW())
          ON CONFLICT (account) DO UPDATE SET session = EXCLUDED.session,
            weekly = EXCLUDED.weekly, session_resets_at = EXCLUDED.session_resets_at,
            weekly_resets_at = EXCLUDED.weekly_resets_at, read_at = EXCLUDED.read_at,
            weekly_read_at = EXCLUDED.weekly_read_at`
        await announceEngineChange(tx, 1)
      })
      return c.json({ success: true })
    })
    .post("/engine-digest", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(engineDigestSchema, body)
      if (validation.error) return validationResponse(c, validation.error.details)
      const { text, hoursAgo = 0, done, summary = null } = validation.data
      const id = uuidV7()
      const facts = done === undefined ? {} : { done: Array.from({ length: done }, () => ({})) }
      // A given `at` wins over `hoursAgo`; the window is the day before it either way.
      const at = validation.data.at === undefined ? null : new Date(validation.data.at)
      const since = at && new Date(at.getTime() - 24 * 60 * 60 * 1000)
      await deps.sql`
        INSERT INTO digests (id, at, since, text, facts, summary)
        VALUES (${id}, COALESCE(${at}::timestamptz, NOW() - make_interval(hours => ${hoursAgo})),
          COALESCE(${since}::timestamptz, NOW() - make_interval(hours => ${hoursAgo + 24})),
          ${text}, ${deps.sql.json(facts)}, ${summary})`
      return c.json({ id })
    })
    .post("/engine-digests/clear", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const deleted = await deps.sql`DELETE FROM digests`
      return c.json({ deleted: deleted.count })
    })
    .post("/engine-digests/join-groups", async (c) => {
      const user = await readLogin(c, deps)
      if (user instanceof Response) return user
      if (user.userId === null) return errorResponse(c, `not_found`, { message: "No such user" })
      const joined = await deps.sql`
        INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
        SELECT id, ${user.userId}, ${GroupRole.VIEWER}, owner_user_id FROM groups
        WHERE deleted_at IS NULL
        ON CONFLICT (group_id, user_id) DO NOTHING`
      return c.json({ joined: joined.count })
    })
    .post("/engine-weekly", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const validation = validate(engineWeeklySchema, await readApiJson(c).catch(() => null))
      if (validation.error) return validationResponse(c, validation.error.details)
      const { weekStart, ideas = 0, features = 0, others = 0, checkTimes = [] } = validation.data
      const since = new Date(`${weekStart}T00:00:00.000Z`)
      const until = new Date(since.getTime() + 7 * 24 * 60 * 60 * 1000)
      const issue = (number: number) => ({
        issue: `spy4x/seed#${number}`,
        url: `https://github.com/spy4x/seed/issues/${number}`,
      })
      const stored = await storeWeeklyMessage(deps.sql, {
        bounds: {
          weekStart,
          weekEnd: new Date(until.getTime() - 1).toISOString().slice(0, 10),
          since,
          until,
        },
        shipped: features + others === 0 ? [] : [{
          project: `seed`,
          features: Array.from({ length: features }, (_, i) => ({
            ...issue(100 + i),
            title: `Shipped feature ${i + 1}`,
          })),
          otherCount: others,
        }],
        checkTimes,
        ideas: Array.from({ length: ideas }, (_, position) => ({
          ...issue(200 + position),
          position,
          project: `seed`,
          title: `Idea ${position + 1} <script>alert(1)</script>`,
          excerpt: `Why idea ${
            position + 1
          } is worth building, in a sentence or two of plain text.`,
          priority: `p4-low` as const,
        })),
        now: until,
      })
      return c.json({ id: stored.id })
    })
    .post("/engine-weekly/clear", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      const deleted = await deps.sql`DELETE FROM weekly_messages`
      return c.json({ deleted: deleted.count })
    })
    .post("/starter-data", async (c) => {
      const user = await readLogin(c, deps)
      if (user instanceof Response) return user
      if (user.userId === null) return errorResponse(c, `not_found`, { message: "No such user" })
      const [pending] = await deps.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM starter_data_requests
        WHERE user_id = ${user.userId} AND done_at IS NULL
      `
      return c.json({ done: pending.count === 0 })
    })
    .post("/close-sockets", async (c) => {
      const user = await readLogin(c, deps)
      if (user instanceof Response) return user
      const closed = user.userId === null ? 0 : deps.closeSockets(user.userId)
      return c.json({ success: true, closed })
    })
    .get("/free-plan", (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      return c.json({ allowsNothing: deps.billingOn && deps.freePlanAllowsNothing })
    })
    .post("/last-mail", async (c) => {
      if (!deps.isDev) return errorResponse(c, `forbidden`, { message: "Not allowed" })
      let body: unknown = null
      try {
        body = await readApiJson(c)
      } catch (_error) {
        body = null
      }
      const validation = validate(authEmailSchema, body)
      if (validation.error) {
        return validationResponse(c, validation.error.details)
      }
      const email = normalizeEmail(validation.data.email) ?? validation.data.email
      const [mail] = await deps.sql<{ subject: string; textBody: string }[]>`
        SELECT subject, text_body FROM dev_mail WHERE to_address = ${email}
        ORDER BY id DESC LIMIT 1
      `
      if (!mail) return errorResponse(c, `not_found`, { message: "No mail for this address" })
      return c.json({ subject: mail.subject, text: mail.textBody })
    })
}

/** The password key of `login`, an address or an older account's username, normalised first. */
function findPasswordKey(deps: DevRouteDeps, login: string) {
  const subject = normalizeEmail(login) ?? normalizeUsername(login)
  return subject === null ? null : deps.db.authStore.findKey(PASSWORD_METHOD, subject)
}

/** The body of `POST /add-member`. Owner is left out: a group has one, and it is not moved here. */
const addMemberSchema = authLoginSchema.and({
  groupId: UUID_PATTERN,
  role: type.enumerated(GroupRole.VIEWER, GroupRole.EDITOR, GroupRole.ADMIN),
})

/** The statuses a run can end with, and `running`, as the mirror writes them. */
const RUN_STATUSES = [
  `running`,
  `done`,
  `parked`,
  `blocked`,
  `waiting`,
  `failed`,
  `timeout`,
  `budget`,
  `turns`,
  `stopped`,
  `limited`,
] as const

/** The body of `POST /engine-run`; every bound keeps a run the mirror could have written. */
const engineRunSchema = type({
  name: "0 < string <= 100",
  "activity?": "0 < string <= 300",
  "project?": ProjectName,
  "issue?": /^[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6}$/,
  "title?": "0 < string <= 200",
  "status?": type.enumerated(...RUN_STATUSES),
  "model?": "0 < string <= 40",
  // At most $100, in millionths of a dollar as the column holds it.
  "costMicros?": "0 <= number.integer <= 100000000",
  // At most 30 days back, and a run of at most 10 hours.
  "startedMinutesAgo?": "0 <= number.integer <= 43200",
  "minutes?": "0 <= number.integer <= 600",
  // The report: what the run says it did and the pull requests it opened.
  "summary?": "0 < string <= 2000",
  "prs?": type("0 < string <= 200").array().atMostLength(5),
  // Its queue item is blocked, so it shows under "Needs you" on Now.
  "blocked?": "boolean",
  // Open issues its issue is blocked by, for the project page's Relations section.
  "blockedBy?": type({
    issue: /^[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6}$/,
    "title?": "0 < string <= 200",
  }).array().atMostLength(5),
}).narrow((run, ctx) => !run.title || !!run.issue || ctx.mustBe(`a run with an issue for a title`))
  .narrow((run, ctx) =>
    !run.blockedBy?.length || !!run.issue || ctx.mustBe(`a run with an issue for its blockers`)
  )

/** The body of `POST /engine-new-run`. */
const engineNewRunSchema = type({ name: "0 < string <= 100", "project?": ProjectName })

/** The body of `POST /engine-new-run/end`. */
const engineNewRunEndSchema = type({ id: "string.uuid", "stopped?": "boolean" })

/** The body of `POST /engine-new-run/deliver`. */
const engineNewRunDeliverSchema = type({ id: "string.uuid" })

/** The body of `POST /engine-run/activity`. */
const engineActivitySchema = type({ id: "string.uuid", activity: "0 < string <= 300" })

/** The body of `POST /engine-run/notes`: at most 50 notes, each as long as an activity line. */
const engineNotesSchema = type({
  id: "string.uuid",
  notes: type("0 < string <= 300").array().moreThanLength(0).atMostLength(50),
})

/** The body of `POST /engine-ask`: an ask the engine could have written; a decision has options. */
const engineAskSchema = type({
  kind: /^[a-z][a-z-]{0,39}$/,
  question: "0 < string <= 300",
  "options?": type({ label: "0 < string <= 100", detail: "string <= 300" }).array()
    .atMostLength(9),
  "context?": "string <= 2000",
  "project?": ProjectName,
  "issue?": /^[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6}$/,
  // The run that asked. `readWaiting` hides a decision without one: its source test is NULL then.
  "runId?": "string.uuid",
  // At most 30 days back.
  "minutesAgo?": "0 <= number.integer <= 43200",
}).narrow((ask, ctx) =>
  ask.kind !== `decision` || (ask.options?.length ?? 0) > 0 || ctx.mustBe(`a decision with options`)
)

/** The body of `POST /engine-ask/close`. */
const engineAskCloseSchema = type({ id: "string.uuid" })

/** The body of `POST /engine-standstill`: at most 30 days back, a cause as long as the step's. */
const engineStandstillSchema = type({
  group: "string.uuid",
  hoursAgo: "0 <= number.integer <= 720",
  cause: "0 < string <= 500",
})

/** The body of `POST /engine-standstill/end`. */
const engineStandstillEndSchema = type({ id: "string.uuid" })

/**
 * The body of `POST /engine-chat/answer`: the turn, its answer (required unless `failed`), its cost
 * and one tool call; `failed` makes the run fail with that error, after a start event when
 * `launched`.
 */
const engineChatAnswerSchema = type({
  turnId: "string.uuid",
  "summary?": "0 < string <= 2000",
  // At most $100, in millionths of a dollar as the column holds it.
  costMicros: "0 <= number.integer <= 100000000",
  "tool?": "0 < string <= 300",
  "failed?": { error: "0 < string <= 500", "launched?": "boolean" },
}).narrow((body, ctx) =>
  body.failed !== undefined || body.summary !== undefined || ctx.mustBe(`an answer or a failure`)
)

/** The body of `POST /engine-queue/unblock`: the issues of the queue items to mark done. */
const engineUnblockSchema = type({
  issues: type(/^[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6}$/).array().moreThanLength(0)
    .atMostLength(100),
})

/**
 * The body of `POST /engine-queue`: an item with a source the planner writes (`plan.ts`, read by
 * `queueSource` in `libs/ui/engine-overview-text.ts`) and a rank of at most 1000.
 */
const engineQueueSchema = type({
  issue: /^[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6}$/,
  title: "0 < string <= 200",
  source:
    /^(p1|p1-tooling|tooling|backlog|milestone:\S[^\n]{0,99}|unblock:[\w.-]{1,64}\/[\w.-]{1,64}#[1-9]\d{0,6})$/,
  rank: "0 <= number.integer <= 1000",
})

/** The body of `POST /engine-run/finish`: an ending status and the report, as `/engine-run` takes it. */
const engineFinishSchema = type({
  id: "string.uuid",
  status: type.enumerated(...RUN_STATUSES.filter((status) => status !== `running`)),
  "summary?": "0 < string <= 2000",
  "prs?": type("0 < string <= 200").array().atMostLength(5),
})

/** The body of `POST /engine-usage`: percents of the session and weekly windows, the week's reset. */
const engineUsageSchema = type({
  account: AccountName,
  session: "0 <= number.integer <= 100",
  weekly: "0 <= number.integer <= 100",
  weeklyResetsInHours: "1 <= number.integer <= 168",
})

/** The body of `POST /engine-checkout`. */
const engineCheckoutSchema = type({
  name: RepositoryName,
  "account?": AccountName,
  "login?": authLoginSchema.get(`login`),
})

/**
 * The body of `POST /engine-digest`: the text, when it was made (an ISO 8601 `at`, or `hoursAgo`),
 * its merged count.
 */
const engineDigestSchema = type({
  text: "0 < string <= 20000",
  "hoursAgo?": "0 <= number.integer <= 10000",
  "at?": "string.date.iso",
  "done?": "0 <= number.integer <= 100",
  "summary?": "0 < string <= 1200",
})

/** The body of `POST /engine-weekly`: the week's Monday, and how much its message holds. */
const engineWeeklyCheckTimeSchema = type({
  project: "string",
  status: type.enumerated(`ok`, `no_runs`, `not_measured`),
  runCount: "number.integer >= 0",
  medianMs: "number | null",
  p90Ms: "number | null",
  waitMs: "number | null",
  baselineMedianMs: "number | null",
  deltaMs: "number | null",
  deltaPct: "number | null",
  slower: "boolean",
  grewMost: type({ job: "string", deltaMs: "number" }).or("null"),
  "error?": "string | null",
})

const engineWeeklySchema = type({
  weekStart: "string.date.iso & /^\\d{4}-\\d{2}-\\d{2}$/",
  "ideas?": "0 <= number.integer <= 10",
  "features?": "0 <= number.integer <= 100",
  "others?": "0 <= number.integer <= 100",
  "checkTimes?": engineWeeklyCheckTimeSchema.array().atMostLength(50),
})

/** The body of `POST /set-role`. */
const setRoleSchema = authLoginSchema.and({
  role: type.enumerated(UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR, UserRole.ADMIN),
})

/**
 * Reads `{ login }` from the body and finds the user behind it (`null` when there is none), or
 * answers with the refusal: 403 outside development, 400 for a body that names no login.
 */
async function readLogin(
  c: Context<APIContext>,
  deps: DevRouteDeps,
): Promise<{ userId: number | null; email: string | null } | Response> {
  if (!deps.isDev) {
    return errorResponse(c, `forbidden`, { message: "Not allowed" })
  }
  let body: unknown = null
  try {
    body = await readApiJson(c)
  } catch (_error) {
    body = null
  }
  const validation = validate(authLoginSchema, body)
  if (validation.error) {
    return validationResponse(c, validation.error.details)
  }
  const key = await findPasswordKey(deps, validation.data.login)
  const email = normalizeEmail(validation.data.login)
  // An account a sign-in code made has no password key: its proven address finds it.
  const userId = key?.userId ??
    (email === null ? null : await deps.db.authStore.findUserIdByProvenEmail(email))
  return { userId, email }
}

/**
 * Deletes the user `userId` and every row that references them or a group they own. A deadlock
 * reruns the transaction, at most `reruns` times.
 */
async function deleteUser(sql: Sql, userId: number, reruns = 3): Promise<void> {
  await sql.begin(async (tx: Transaction) => {
    // A fresh fragment per statement: postgres.js runs a query object once.
    const owned = () =>
      tx`SELECT id FROM groups WHERE owner_user_id = ${userId} OR created_by_user_id = ${userId}`
    await tx`
      DELETE FROM notes
      WHERE created_by_user_id = ${userId} OR updated_by_user_id = ${userId}
        OR group_id IN (${owned()})
    `
    // Tags of the user's groups go with the groups (ON DELETE CASCADE), and with them their links;
    // tags the user wrote in other people's groups keep a null author. Nothing to delete by hand.
    await tx`DELETE FROM audit_events WHERE actor_user_id = ${userId} OR group_id IN (${owned()})`
    await tx`DELETE FROM outbox_events WHERE actor_user_id = ${userId} OR group_id IN (${owned()})`
    await tx`
      DELETE FROM group_members WHERE added_by_user_id = ${userId} OR group_id IN (${owned()})
    `
    await tx`DELETE FROM groups WHERE id IN (${owned()})`
    await tx`DELETE FROM auth_audits WHERE user_id = ${userId}`
    await tx`DELETE FROM user_push_tokens WHERE user_id = ${userId}`
    // Deleting the auth user also deletes its keys, sessions, profile row and TOTP enrolment.
    await tx`DELETE FROM auth_users WHERE id = ${userId}`
  }).catch((error: unknown) => {
    // A write still running for the same user can meet the delete. Postgres has rolled the whole
    // transaction back, and the delete is safe to repeat.
    if ((error as { code?: string }).code !== `40P01` || reruns === 0) throw error
    return deleteUser(sql, userId, reruns - 1)
  })
}
