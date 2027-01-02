/**
 * `deno task screens <route> [--admin] [--as guest|user|operator|admin]` or `--setup <name>` in
 * place of the route, then `[--once] [--with <spec>]`: saves one route of the SPA or the admin app
 * as screenshots in English and Arabic, light and dark, at 390, 360 and 1440 px, into a new folder
 * under `e2e/results/screens/` that it prints. A setup seeds the data its route needs first and
 * picks the route. It runs `e2e/screen-walk.e2e.ts` on the stack of its own that
 * `deno task e2e:local` starts, so a screen needs no spec to be looked at. `--once` saves one phone
 * screenshot, and `--with` runs one app spec on that same stack, so a busy machine starts one stack
 * instead of two.
 */
import { fromFileUrl } from "@std/path"
import { parseWalkArgs, WALK_ENV, WALK_USAGE } from "../../e2e/fixtures/screen-walk.ts"

const ROOT = fromFileUrl(new URL(`../../`, import.meta.url))

let walk
try {
  walk = parseWalkArgs(Deno.args, `${ROOT}e2e/results/screens`, new Date())
  // Playwright would skip a spec that is not there and pass on the walk alone.
  if (walk.spec) Deno.statSync(`${ROOT}${walk.spec.split(`:`)[0]}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : `${error}\n${WALK_USAGE}`)
  Deno.exit(2)
}
console.log(
  `screens: ${walk.app} ${walk.route || `setup ${walk.setup}`} as ${walk.role}, into ${walk.out}`,
)
const { code } = await new Deno.Command(`bash`, {
  args: [`infra/scripts/e2e-local.sh`, `e2e/screen-walk.e2e.ts`, ...(walk.spec ? [walk.spec] : [])],
  cwd: ROOT,
  env: { [WALK_ENV]: JSON.stringify(walk) },
  stdout: `inherit`,
  stderr: `inherit`,
}).spawn().status
let shots = 0
try {
  shots = [...Deno.readDirSync(walk.out)].filter((entry) => entry.name.endsWith(`.png`)).length
} catch {
  // A run that failed before its first screenshot made no folder.
}
console.log(`screens: ${shots} screenshots in ${walk.out}`)
Deno.exit(code)
