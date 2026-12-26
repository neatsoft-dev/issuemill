import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { guard } from "./starter.ts"
import {
  DEPLOY_MARKER_MAX_MS,
  deployMarkerPath,
  deployRefusal,
  deployRefusalAt,
  type MarkerRead,
  readDeployMarker,
  removeDeployMarker,
} from "./deploy-marker.ts"

const COMMIT = `a`.repeat(40)
/** 2026-11-28 12:00 UTC. */
const NOW = Date.UTC(2026, 10, 28, 12)
const PATH = deployMarkerPath(`/home/someone`)
const MIN = 60_000

const ok = (since: number): MarkerRead => ({ kind: `ok`, value: { commit: COMMIT, since } })

/**
 * A file system over a map, with the methods the marker uses. A path in `failing` throws on read,
 * as a file the process may not read does.
 */
function memoryFs(files = new Map<string, string>(), failing = new Set<string>()): FileSystemPort {
  const fs: Partial<FileSystemPort> = {
    readText(path) {
      if (failing.has(path)) return Promise.reject(new Error(`Permission denied: ${path}`))
      return Promise.resolve(files.get(path) ?? null)
    },
    writeText(path, content) {
      files.set(path, content)
      return Promise.resolve()
    },
    rename(from, to) {
      files.set(to, files.get(from)!)
      files.delete(from)
      return Promise.resolve()
    },
    mkdirp: () => Promise.resolve(),
    remove(path) {
      files.delete(path)
      return Promise.resolve()
    },
  }
  return fs as FileSystemPort
}

Deno.test(`the marker lives in the engine's state folder`, () => {
  expect(PATH).toBe(`/home/someone/.local/state/issuemill/deploying`)
})

Deno.test(`a missing marker allows starts`, async () => {
  const read = await readDeployMarker(memoryFs(), PATH)
  expect(read).toEqual({ kind: `missing` })
  expect(deployRefusal(read, NOW)).toBeNull()
})

Deno.test(`a fresh marker refuses starts, naming the short commit and since when`, () => {
  expect(deployRefusal(ok(NOW - 10 * MIN), NOW)).toBe(
    `a deploy of aaaaaaa runs since 2026-11-28T11:50:00.000Z`,
  )
  expect(deployRefusal(ok(NOW - DEPLOY_MARKER_MAX_MS + 1), NOW)).not.toBeNull()
})

Deno.test(`a marker from the future still counts as fresh`, () => {
  expect(deployRefusal(ok(NOW + 5 * MIN), NOW)).toBe(
    `a deploy of aaaaaaa runs since 2026-11-28T12:05:00.000Z`,
  )
})

Deno.test(`a marker 135 minutes old or older is ignored, so a left-behind one never stops the engine`, () => {
  expect(DEPLOY_MARKER_MAX_MS).toBe(135 * MIN)
  expect(deployRefusal(ok(NOW - DEPLOY_MARKER_MAX_MS), NOW)).toBeNull()
  expect(deployRefusal(ok(NOW - 3 * 60 * MIN), NOW)).toBeNull()
})

Deno.test(`an invalid marker allows starts and is logged`, async () => {
  const bodies = [`not json`, `{"commit":"abc","since":1}`, `{"commit":"${COMMIT}"}`, `[]`]
  for (const body of bodies) {
    const lines: string[] = []
    const fs = memoryFs(new Map([[PATH, body]]))
    expect({ body, refused: await deployRefusalAt(fs, PATH, NOW, (l) => lines.push(l)) })
      .toEqual({ body, refused: null })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`deploy marker ${PATH} ignored: `)
  }
})

Deno.test(`a marker that cannot be read refuses starts, as the old-engine guard does`, async () => {
  const lines: string[] = []
  const fs = memoryFs(new Map(), new Set([PATH]))
  const read = () => deployRefusalAt(fs, PATH, NOW, (l) => lines.push(l))
  await expect(read()).rejects.toThrow(`Permission denied: ${PATH}`)
  const oldEngineState = () => Promise.resolve(`inactive`)
  const refused = await guard({ oldEngineState, deployRefusal: read })
  expect(refused).toBe(`the deploy marker could not be read: Permission denied: ${PATH}`)
  expect(lines).toEqual([])
})

Deno.test(`a marker on disk reads back as fresh, and a removed one as missing`, async () => {
  const fs = memoryFs(new Map([[PATH, `{"commit":"${COMMIT}","since":${NOW}}\n`]]))
  expect(await readDeployMarker(fs, PATH)).toEqual(ok(NOW))
  expect(await deployRefusalAt(fs, PATH, NOW + MIN, () => {})).toContain(`aaaaaaa`)
  await removeDeployMarker(fs, PATH)
  await removeDeployMarker(fs, PATH)
  expect(await readDeployMarker(fs, PATH)).toEqual({ kind: `missing` })
})

/** Where the hold lives beside the marker. */
const HOLD = `/home/someone/.local/state/issuemill/deploy-held`
const refusalOf = (files: Record<string, string>, failing = new Set<string>()) =>
  deployRefusalAt(memoryFs(new Map(Object.entries(files)), failing), PATH, NOW, () => {})

Deno.test(`a hold refuses starts with its reason, however old, and a fresh marker speaks first`, async () => {
  const held = { [HOLD]: `a database migration did not finish\n` }
  const reason = `the engine is held until a deploy succeeds: a database migration did not finish`
  expect(await refusalOf(held)).toBe(reason)
  expect(await refusalOf({ ...held, [PATH]: `{"since":0}` })).toBe(reason)
  expect(await refusalOf({ ...held, [PATH]: `not json` })).toBe(reason)
  expect(await refusalOf({ ...held, [PATH]: `{"commit":"${COMMIT}","since":${NOW}}` }))
    .toContain(`a deploy of aaaaaaa runs since`)
})

Deno.test(`an empty hold file still refuses starts`, async () => {
  expect(await refusalOf({ [HOLD]: `` }))
    .toBe(`the engine is held until a deploy succeeds: no reason was written`)
})

Deno.test(`a hold that cannot be read refuses starts`, async () => {
  await expect(refusalOf({}, new Set([HOLD]))).rejects.toThrow(`Permission denied: ${HOLD}`)
})

Deno.test(`a marker without a commit, from a deploy without git, still refuses starts`, async () => {
  expect(await refusalOf({ [PATH]: `{"since":${NOW}}` }))
    .toBe(`a deploy runs since 2026-11-28T12:00:00.000Z`)
})
