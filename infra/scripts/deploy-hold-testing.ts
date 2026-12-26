/// <reference lib="deno.ns" />
/** What the deploy's hold tests share: an engine installed from a live folder, and its two files. */
import { join } from "@std/path"
import { engineUnit } from "../../libs/domain/engine/machine-names.ts"

export const DISPATCHER = engineUnit(`dispatcher`)

export const DID_NOT_FINISH = `a database migration did not finish`
export const NOT_COPIED = `the database was migrated, but the new files were not all copied`
export const UPGRADE =
  `the database needs a Postgres upgrade: run deno task db:upgrade, then deploy again`
export const NO_DATABASE =
  `the database was not running, so the start still has to apply the migrations`

/** Links the dispatcher's unit from `live` in `home`, as `systemctl --user link` would. */
export async function linkDispatcher(home: string, live: string): Promise<void> {
  const units = join(home, `.config/systemd/user`)
  await Deno.mkdir(units, { recursive: true })
  await Deno.mkdir(join(live, `infra/systemd`), { recursive: true })
  await Deno.writeTextFile(join(live, `infra/systemd`, DISPATCHER), `[Unit]\n`)
  await new Deno.Command(`sh`, {
    args: [`-c`, `ln -s "$1" "$2"`, `sh`, join(live, `infra/systemd`, DISPATCHER), units],
  }).output()
}

/** Puts a hold with `reason` in `home`. */
export async function hold(home: string, reason: string): Promise<void> {
  await Deno.mkdir(join(home, `.local/state/issuemill`), { recursive: true })
  await Deno.writeTextFile(join(home, `.local/state/issuemill/deploy-held`), `${reason}\n`)
}

/** The deploy marker and the hold's line in `home`; `null` for a file that is not there. */
export async function holdState(
  home: string,
): Promise<{ deploying: string | null; held: string | null }> {
  const read = (name: string) =>
    Deno.readTextFile(join(home, `.local/state/issuemill`, name)).catch(() => null)
  const [deploying, held] = await Promise.all([read(`deploying`), read(`deploy-held`)])
  return { deploying, held: held && held.replace(/\n$/, ``) }
}
