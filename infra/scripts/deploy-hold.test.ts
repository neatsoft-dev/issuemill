/// <reference lib="deno.ns" />
/** Runs deploy-hold.sh under sh in a staging folder beside a live one, in a temporary home. */
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { deployMarkerPath, deployRefusalAt } from "../../libs/server/engine-queue/deploy-marker.ts"
import { expect } from "@std/expect"
import { fromFileUrl, join } from "@std/path"
import {
  DID_NOT_FINISH,
  hold,
  holdState,
  linkDispatcher,
  NO_DATABASE,
  NOT_COPIED,
  UPGRADE,
} from "./deploy-hold-testing.ts"

const SCRIPT = fromFileUrl(new URL(`./deploy-hold.sh`, import.meta.url))
const COMMIT = `a`.repeat(40)

interface Server {
  home: string
  live: string
  /** Runs one verb in the staging folder. */
  verb(...args: string[]): Promise<{ code: number; out: string }>
  state(): ReturnType<typeof holdState>
}

/** A temporary server, its engine linked from the live folder unless `linked` is false. */
async function withServer(
  body: (server: Server) => Promise<void>,
  { linked = true, symlinked = false } = {},
): Promise<void> {
  const dir = await Deno.realPath(await Deno.makeTempDir())
  try {
    const home = join(dir, `home`)
    const real = join(dir, `the app's folder`)
    const live = symlinked ? join(dir, `app link`) : real
    await Deno.mkdir(real)
    if (symlinked) await Deno.symlink(real, live)
    await Deno.mkdir(join(`${live}.next`, `infra/scripts`), { recursive: true })
    await Deno.mkdir(home)
    if (linked) await linkDispatcher(home, live)
    await body({
      home,
      live,
      async verb(...args) {
        const output = await new Deno.Command(`sh`, {
          args: [SCRIPT, ...args],
          cwd: `${live}.next`,
          clearEnv: true,
          env: { HOME: home, PATH: `/usr/bin:/bin` },
          stdout: `piped`,
          stderr: `piped`,
        }).output()
        const decoder = new TextDecoder()
        return {
          code: output.code,
          out: decoder.decode(output.stdout) + decoder.decode(output.stderr),
        }
      },
      state: () => holdState(home),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`start writes the deploy marker with the commit and the server's time, and end removes it`, async () => {
  await withServer(async ({ verb, state }) => {
    const before = Date.now()
    expect((await verb(`start`, COMMIT)).code).toBe(0)
    const marker = JSON.parse((await state()).deploying!)
    expect(marker.commit).toBe(COMMIT)
    expect(marker.since).toBeGreaterThan(before - 1000)
    expect(marker.since).toBeLessThanOrEqual(Date.now())
    const end = await verb(`end`)
    expect({ code: end.code, out: end.out, state: await state() })
      .toEqual({ code: 0, out: ``, state: { deploying: null, held: null } })
  })
})

Deno.test(`start without a commit writes a marker that has none`, async () => {
  await withServer(async ({ verb, state }) => {
    expect((await verb(`start`, ``)).code).toBe(0)
    expect(Object.keys(JSON.parse((await state()).deploying!))).toEqual([`since`])
  })
})

for (
  const [verbName, reason] of [
    [`migrating`, DID_NOT_FINISH],
    [`migrated`, NOT_COPIED],
    [`upgrade`, UPGRADE],
    [`no-database`, NO_DATABASE],
  ]
) {
  Deno.test(`${verbName} holds the engine with its reason, and end keeps the hold and says it`, async () => {
    await withServer(async ({ verb, state }) => {
      await verb(`start`, COMMIT)
      expect((await verb(verbName)).code).toBe(0)
      const end = await verb(`end`)
      expect(end.out).toBe(`The engine starts nothing until a deploy succeeds: ${reason}\n`)
      expect(await state()).toEqual({ deploying: null, held: reason })
    })
  })
}

Deno.test(`unchanged restores the hold there was before the migration, with its own reason`, async () => {
  await withServer(async ({ home, verb, state }) => {
    await hold(home, `an older reason`)
    await verb(`migrating`)
    expect((await state()).held).toBe(DID_NOT_FINISH)
    await verb(`unchanged`)
    expect((await state()).held).toBe(`an older reason`)
  })
})

Deno.test(`unchanged removes the hold when there was none, whatever an earlier deploy left behind`, async () => {
  await withServer(async ({ home, verb, state }) => {
    await hold(home, `an older reason`)
    await verb(`migrating`)
    await verb(`started`)
    await verb(`migrating`)
    await verb(`unchanged`)
    expect((await state()).held).toBeNull()
  })
})

Deno.test(`switched clears only the migration hold and still refuses work until the deploy ends`, async () => {
  await withServer(async ({ home, verb, state }) => {
    const refusal = () =>
      deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), () => {})
    await verb(`start`, COMMIT)
    await verb(`migrated`)
    await verb(`switched`)
    expect((await state()).held).toBeNull()
    expect(await refusal()).toContain(`a deploy of aaaaaaa runs since`)
    await verb(`started`)
    await verb(`end`)
    expect(await refusal()).toBeNull()
    for (const other of [`upgrade`, `no-database`, `migrating`]) {
      await verb(other)
      const before = (await state()).held
      expect((await verb(`switched`)).code).toBe(0)
      expect({ other, held: (await state()).held }).toEqual({ other, held: before })
    }
  })
})

Deno.test(`started removes any hold`, async () => {
  await withServer(async ({ home, verb, state }) => {
    await hold(home, `an older reason`)
    expect((await verb(`started`)).code).toBe(0)
    expect((await state()).held).toBeNull()
  })
})

Deno.test(`a server whose dispatcher is not linked from the live folder gets no file from any verb`, async () => {
  await withServer(async ({ home, verb, state }) => {
    // The dispatcher of another folder on the same host.
    await linkDispatcher(home, join(home, `other`))
    for (
      const name of [
        `start`,
        `migrating`,
        `unchanged`,
        `migrated`,
        `upgrade`,
        `no-database`,
        `switched`,
        `started`,
        `end`,
      ]
    ) {
      expect({ name, code: (await verb(name)).code }).toEqual({ name, code: 0 })
    }
    expect(await state()).toEqual({ deploying: null, held: null })
    await expect(Deno.stat(join(home, `.local/state/issuemill`))).rejects.toThrow()
  }, { linked: false })
})

Deno.test(`a live folder that is a symlink still holds`, async () => {
  await withServer(async ({ verb, state }) => {
    await verb(`migrated`)
    expect((await state()).held).toBe(NOT_COPIED)
  }, { symlinked: true })
})

Deno.test(`a state folder that cannot be written fails every write`, async () => {
  await withServer(async ({ home, verb }) => {
    await Deno.mkdir(join(home, `.local/state`), { recursive: true })
    await Deno.writeTextFile(join(home, `.local/state/issuemill`), ``)
    for (const name of [`start`, `migrating`, `migrated`, `upgrade`, `no-database`]) {
      expect({ name, failed: (await verb(name)).code !== 0 }).toEqual({ name, failed: true })
    }
  })
})

Deno.test(`an unknown verb fails`, async () => {
  await withServer(async ({ verb }) => {
    expect((await verb(`migrate`)).code).not.toBe(0)
  })
})
