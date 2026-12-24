import { expect } from "@std/expect"
import { it } from "@std/testing/bdd"
import type postgres from "postgres"
import { NotifyStatus } from "@spy4x/realtime"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { GROUP_CHANGE_CHANNEL } from "@server/groups/group-change-notify.ts"
import { listenForGroupNews } from "./group-news.ts"

it(`drops the kept overviews and project pages before it hints at a group change`, async () => {
  const listeners = new Map<string, (payload: string) => void>()
  const sql = {
    listen(channel: string, notify: (payload: string) => void) {
      listeners.set(channel, notify)
      return Promise.resolve({ unlisten: () => Promise.resolve() })
    },
  } as unknown as postgres.Sql
  const calls: string[] = []
  const stop = await listenForGroupNews(
    sql,
    {
      notifyGroupChange: () => {
        calls.push(`hint`)
        return Promise.resolve(NotifyStatus.NoRecipients)
      },
      notifyAccessLoss: () => 0,
    },
    () => {},
    {
      overview: { invalidate: () => calls.push(`overview`) },
      projects: { invalidate: () => calls.push(`projects`) },
    },
  )
  listeners.get(GROUP_CHANGE_CHANNEL)!(JSON.stringify({ groupId: uuidV7(), sequence: 1 }))
  await stop()
  expect(calls).toEqual([`overview`, `projects`, `hint`])
})
