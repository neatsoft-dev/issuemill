import { expect } from "@std/expect"
import {
  CURRENT_MAJOR,
  DATA_DIR,
  dataDir,
  type ListNames,
  OLDER_MAJORS,
  POSTGRES_UPGRADE_NEEDED,
  postgresUpgradeNeedsMove,
  postgresUpgradeRefusal,
  readPostgresDataFacts,
  type StatModified,
  upgradeMarker,
} from "./postgres-data.ts"

const V16 = dataDir(16)
const V18 = dataDir(18)
/** Where Postgres 18 writes: Compose mounts {@link V18} at /var/lib/postgresql, its PGDATA is below. */
const W18 = `${V18}/18/docker`
const marker = (from: number) => `${DATA_DIR}/${upgradeMarker(from)}`

/**
 * A disk that holds `times` (path to seconds); `unreadable` paths answer "permission denied". A
 * directory lists what the paths below it name.
 */
function disk(times: Record<string, number>, unreadable: string[] = []): [StatModified, ListNames] {
  const stat: StatModified = (path) => {
    if (unreadable.includes(path)) return Promise.reject(new Deno.errors.PermissionDenied(path))
    if (!(path in times)) return Promise.reject(new Deno.errors.NotFound(path))
    return Promise.resolve({ mtime: new Date(times[path] * 1000) })
  }
  const list: ListNames = (dir) => {
    if (unreadable.includes(dir)) return Promise.reject(new Deno.errors.PermissionDenied(dir))
    const names = Object.keys(times).filter((path) => path.startsWith(`${dir}/`))
      .map((path) => path.slice(dir.length + 1).split(`/`)[0])
    if (names.length === 0 && !(dir in times)) {
      return Promise.reject(new Deno.errors.NotFound(dir))
    }
    return Promise.resolve([...new Set(names)])
  }
  return [stat, list]
}

/** What `deno task compose <args>` answers on that disk. */
async function refusalOn(on: ReturnType<typeof disk>, args = [`up`, `-d`, `--build`]) {
  return postgresUpgradeRefusal(args, await readPostgresDataFacts(...on))
}

Deno.test("the directories and the marker are named after the versions, 16 without one", () => {
  expect(CURRENT_MAJOR).toBe(19)
  expect([V16, V18, DATA_DIR]).toEqual([
    `./.volumes/postgres`,
    `./.volumes/postgres18`,
    `./.volumes/postgres19`,
  ])
  expect(upgradeMarker(18)).toBe(`upgraded-from-18`)
  expect(OLDER_MAJORS).toEqual([18, 17, 16])
})

Deno.test("a fresh machine with no older directory starts", async () => {
  expect(await refusalOn(disk({}))).toBeUndefined()
  expect(await refusalOn(disk({ [DATA_DIR]: 100 }))).toBeUndefined()
})

Deno.test("Postgres 18 data with no marker refuses every starting command and names db:upgrade", async () => {
  const unmoved = disk({ [V18]: 100 })
  for (
    const args of [
      [`up`, `-d`, `--build`],
      [`start`],
      [`restart`, `db`],
      [`run`, `migrate`],
      [`create`],
      [`scale`, `db=1`],
      [`watch`],
    ]
  ) {
    const refusal = await refusalOn(unmoved, args)
    expect({ args, refusal }).toEqual({
      args,
      refusal: expect.stringContaining(`Refusing to start`),
    })
    expect(refusal).toContain(`deno task db:upgrade (`)
    expect(refusal).toContain(`${V18} holds a Postgres 18 database`)
  }
})

Deno.test("a failed upgrade's half-filled directory does not lift the refusal", async () => {
  expect(await refusalOn(disk({ [V18]: 100, [DATA_DIR]: 110 }))).toContain(`Refusing to start`)
})

Deno.test("Postgres 18 data marked as upgraded from 18, unchanged since, starts", async () => {
  expect(await refusalOn(disk({ [V18]: 100, [W18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 })))
    .toBeUndefined()
})

Deno.test("Postgres 18 writing below its mount after the marker is a rollback and refused", async () => {
  // The mount directory itself never moves once Postgres 18 created its subdirectories.
  const stat = disk({ [V18]: 100, [W18]: 131, [DATA_DIR]: 110, [marker(18)]: 130 })
  const refusal = await refusalOn(stat)
  expect(refusal).toContain(`Refusing to start`)
  expect(refusal).toContain(`Postgres 18 may have run again`)
  expect(refusal).toContain(`${W18} changed after the marker`)
  expect(await refusalOn(stat, [`ps`])).toBeUndefined()
})

Deno.test("Postgres 18's mount directory newer than the marker starts when below it is older", async () => {
  const stat = disk({ [V18]: 131, [W18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 })
  expect(await refusalOn(stat)).toBeUndefined()
})

Deno.test("Postgres 18's data directory that cannot be read cannot prove no rollback, so it is refused", async () => {
  const dirs = { [V18]: 100, [W18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 }
  expect(await refusalOn(disk(dirs, [W18]))).toContain(`Postgres 18 may have run again`)
})

Deno.test("Postgres 18's data directory missing below its mount cannot prove no rollback, so it is refused", async () => {
  const refusal = await refusalOn(disk({ [V18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 }))
  expect(refusal).toContain(`Postgres 18 may have run again`)
})

Deno.test("Postgres 16 data changed after the marker was written is a rollback and refused", async () => {
  // Compose mounted 16's directory as its data directory, so the directory itself moves.
  const refusal = await refusalOn(disk({ [V16]: 131, [DATA_DIR]: 110, [marker(16)]: 130 }))
  expect(refusal).toContain(`Postgres 16 may have run again`)
  expect(refusal).toContain(`${V16} changed after the marker`)
})

Deno.test("Postgres 16 data alone, with no marker, is refused and names db:upgrade", async () => {
  const refusal = await refusalOn(disk({ [V16]: 100 }))
  expect(refusal).toContain(`${V16} holds a Postgres 16 database`)
  expect(refusal).toContain(`deno task db:upgrade (`)
})

Deno.test("Postgres 16 data alone, marked as upgraded from 16, starts", async () => {
  expect(await refusalOn(disk({ [V16]: 100, [DATA_DIR]: 110, [marker(16)]: 130 })))
    .toBeUndefined()
})

Deno.test("Postgres 16 and 18 data with no marker in the new directory is refused for 18", async () => {
  const stat = disk({ [V16]: 50, [V18]: 100, [`${V18}/upgraded-from-16`]: 60 })
  expect(await refusalOn(stat)).toContain(`${V18} holds a Postgres 18 database`)
})

Deno.test("a stale Postgres 16 directory never counts once 18 was the source", async () => {
  // Older than the marker, and newer: only the directory the marker names is compared.
  for (const v16 of [50, 200]) {
    const stat = disk({ [V16]: v16, [V18]: 100, [W18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 })
    expect({ v16, refusal: await refusalOn(stat) }).toEqual({ v16, refusal: undefined })
  }
})

Deno.test("a marker from 16 does not count while an 18 directory holds data it never read", async () => {
  const stat = disk({ [V16]: 50, [V18]: 100, [DATA_DIR]: 110, [marker(16)]: 130 })
  expect(await refusalOn(stat)).toContain(`${V18} holds a Postgres 18 database`)
})

Deno.test("a server whose owner removed the source after the upgrade starts beside an older stale directory", async () => {
  expect(await refusalOn(disk({ [V16]: 200, [DATA_DIR]: 110, [marker(18)]: 130 })))
    .toBeUndefined()
})

Deno.test("commands that start nothing run beside unmoved data", async () => {
  for (const args of [[`ps`], [`logs`, `db`], [`stop`], [`down`], [`build`]]) {
    expect({ args, refusal: await refusalOn(disk({ [V18]: 100 }), args) }).toEqual({
      args,
      refusal: undefined,
    })
  }
})

Deno.test("a marker that cannot be read counts as missing, so the start is refused", async () => {
  const dirs = { [V18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 }
  const facts = await readPostgresDataFacts(...disk(dirs, [marker(18)]))
  expect(facts).toEqual({
    source: 18,
    dataExists: true,
    markedFrom: undefined,
    markedSourceChanged: false,
  })
  expect(postgresUpgradeRefusal([`up`], facts)).toContain(`Refusing to start`)
})

Deno.test("an error other than missing or unreadable is not swallowed", async () => {
  const broken = () => Promise.reject(new Error(`disk on fire`))
  await expect(readPostgresDataFacts(broken)).rejects.toThrow(`disk on fire`)
  const [stat] = disk({})
  await expect(readPostgresDataFacts(stat, broken)).rejects.toThrow(`disk on fire`)
  const insideNewer = (path: string) =>
    path === `./.volumes` ? Promise.resolve([`postgres20`]) : broken()
  await expect(readPostgresDataFacts(stat, insideNewer)).rejects.toThrow(`disk on fire`)
})

const V20 = dataDir(20)
/** A server whose upgrade to Postgres 20 finished, running this version's older commit. */
const upgradedTo20 = { [V18]: 100, [W18]: 100, [`${V20}/upgraded-from-19`]: 140 }

Deno.test("a newer Postgres with a finished upgrade refuses every starting command", async () => {
  // With no older directory, with unmoved older data, and after this version's own upgrade.
  for (
    const times of [
      { [`${V20}/upgraded-from-19`]: 140 },
      upgradedTo20,
      { ...upgradedTo20, [DATA_DIR]: 110, [marker(18)]: 130 },
    ]
  ) {
    for (const command of [`up`, `start`, `restart`, `run`, `create`, `scale`, `watch`]) {
      const refusal = await refusalOn(disk(times), [command])
      expect(refusal).toContain(`Refusing to start: Postgres 20's upgrade finished here`)
      expect(refusal).toContain(`this version runs Postgres 19`)
      expect(refusal).toContain(`the data from before the upgrade`)
      expect(refusal).toContain(`Nothing was changed`)
      expect(refusal).toContain(`move ${V20} away`)
      expect(refusal).toContain(`docs/postgres-upgrade.md, "Rolling back"`)
    }
  }
})

Deno.test("the newest of several finished upgrades is the one named", async () => {
  const times = { [`${V20}/upgraded-from-19`]: 1, [`${dataDir(21)}/upgraded-from-20`]: 2 }
  expect(await refusalOn(disk(times))).toContain(`Postgres 21's upgrade finished here`)
})

Deno.test("commands that start nothing run beside a newer finished upgrade", async () => {
  for (const args of [[`ps`], [`logs`, `db`], [`stop`], [`down`], [`build`]]) {
    expect({ args, refusal: await refusalOn(disk(upgradedTo20), args) }).toEqual({
      args,
      refusal: undefined,
    })
  }
})

Deno.test("a newer directory with no marker is a failed upgrade, which may be rolled back", async () => {
  const times = { [V20]: 140, [`${V20}/20/docker`]: 140, [DATA_DIR]: 110 }
  expect(await refusalOn(disk(times))).toBeUndefined()
})

Deno.test("set-aside directories and older versions never count as a newer upgrade", async () => {
  const times = {
    [`${V20}-rolled-back-2026-12-24/upgraded-from-19`]: 1,
    [`${V20}-failed-2026-12-24/upgraded-from-19`]: 1,
    [`${DATA_DIR}/upgraded-from-18`]: 130,
  }
  expect(await refusalOn(disk(times))).toBeUndefined()
})

Deno.test("a newer directory that cannot be read cannot prove no upgrade, so it is refused", async () => {
  const refusal = await refusalOn(disk({ [V20]: 140 }, [V20]))
  expect(refusal).toContain(`Postgres 20's upgrade finished here`)
  expect(refusal).toContain(`cannot be read`)
})

Deno.test("a machine with no .volumes directory has no newer upgrade", async () => {
  const [stat, list] = disk({})
  await expect(list(`./.volumes`)).rejects.toThrow(Deno.errors.NotFound)
  expect((await readPostgresDataFacts(stat, list)).newer).toBeUndefined()
})

Deno.test("postgresUpgradeNeedsMove is true only for unmoved older data with no newer upgrade and no new directory", async () => {
  expect(POSTGRES_UPGRADE_NEEDED).toBe(42)
  const facts = async (times: Record<string, number>, unreadable: string[] = []) =>
    await readPostgresDataFacts(...disk(times, unreadable))
  // Unmoved older major (18 or 16) with no current directory.
  expect(postgresUpgradeNeedsMove(await facts({ [V18]: 100 }))).toBe(true)
  expect(postgresUpgradeNeedsMove(await facts({ [V16]: 100 }))).toBe(true)
  // Fresh install or already upgraded.
  expect(postgresUpgradeNeedsMove(await facts({}))).toBe(false)
  expect(
    postgresUpgradeNeedsMove(
      await facts({ [V18]: 100, [W18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 }),
    ),
  ).toBe(false)
  // Incomplete upgrade (half-filled new directory, or unreadable marker).
  expect(postgresUpgradeNeedsMove(await facts({ [V18]: 100, [DATA_DIR]: 110 }))).toBe(false)
  expect(
    postgresUpgradeNeedsMove(
      await facts({ [V18]: 100, [DATA_DIR]: 110, [marker(18)]: 130 }, [marker(18)]),
    ),
  ).toBe(false)
  // Rollback (source changed after marker).
  expect(
    postgresUpgradeNeedsMove(
      await facts({ [V18]: 100, [W18]: 131, [DATA_DIR]: 110, [marker(18)]: 130 }),
    ),
  ).toBe(false)
  // Newer version's finished upgrade.
  expect(postgresUpgradeNeedsMove(await facts(upgradedTo20))).toBe(false)
  expect(postgresUpgradeNeedsMove(await facts({ [`${V20}/upgraded-from-19`]: 140 }))).toBe(false)
})
