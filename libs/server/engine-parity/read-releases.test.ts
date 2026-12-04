/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { readReleases } from "./read-releases.ts"

/** A database whose one query answers `rows`. */
const answering = (rows: unknown[]) =>
  ({
    begin: (_mode: string, body: (tx: () => Promise<unknown[]>) => Promise<unknown>) =>
      body(() => Promise.resolve(rows)),
  }) as unknown as postgres.Sql

const row = (after: string | null) => ({
  issue: `acme/shop#70`,
  stage: `done`,
  created_at: new Date(`2026-11-12T04:00:00.000Z`),
  updated_at: new Date(`2026-11-12T05:02:00.000Z`),
  failed_seen_at: null,
  done_seen_at: null,
  after,
})

Deno.test(`an empty after counts as no after-steps`, async () => {
  const read = await readReleases(answering([row(``), row(null), row(`announce it`)]))
  expect(read.map((release) => release.hasAfterSteps)).toEqual([false, false, true])
})

Deno.test(`the text of after stays out of the releases read`, async () => {
  const [release] = await readReleases(answering([row(`announce it`)]))
  expect(JSON.stringify(release)).not.toContain(`announce it`)
})
