import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type postgres from "postgres"
import { listenForEngineNews } from "./engine-news.ts"

describe(`engine news`, () => {
  it(`outdates the kept answers before it asks who to tell`, async () => {
    const order: string[] = []
    const listenSql = {
      listen: (_channel: string, _onNotify: unknown, onListen?: () => void) => {
        onListen?.()
        return Promise.resolve({ unlisten: () => Promise.resolve() })
      },
    } as unknown as postgres.Sql
    await listenForEngineNews(
      listenSql,
      () => {
        order.push(`readers`)
        return Promise.resolve([1])
      },
      { notifyEngineChange: () => order.push(`hint`) } as never,
      () => {},
      () => order.push(`outdated`),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(order).toEqual([`outdated`, `readers`, `hint`])
  })
})
