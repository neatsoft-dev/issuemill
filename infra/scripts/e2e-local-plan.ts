/**
 * Decides which Playwright passes one `deno task e2e:local` makes, and against what: the offline
 * specs ({@link OFFLINE_SPECS}) run against the built SPA, every other spec against the dev
 * server (docs/offline-app-shell.md). `e2e-local.sh` runs this file with the value of
 * `E2E_SPA` (or an empty string) and its own arguments, and reads the plan from standard output.
 */

/**
 * What serves the SPA during a pass. `site` is no SPA server: the pass runs the website's specs
 * (`e2e/mpa/*.mpa.ts`) through `e2e/mpa/run.sh`, which starts a stack of its own.
 */
export type Server = `dev` | `built` | `site`

/** Which spec files a pass may see: all of them, the offline ones, or all but the offline ones. */
export type Specs = `all` | `offline` | `other`

/** One run of Playwright. */
export interface Pass {
  server: Server
  specs: Specs
  /** The arguments for `playwright test`, spec paths already as Playwright must get them. */
  args: string[]
}

/**
 * The specs that need the built SPA: for its service worker, most of them to load with no network,
 * or because they drop the connection of an open page. On the dev server Vite reloads the page
 * when its own socket drops, which leaves an offline page blank.
 */
export const OFFLINE_SPECS = [
  `offline.e2e.ts`,
  `local-data.e2e.ts`,
  `search-offline.e2e.ts`,
  `tags-offline.e2e.ts`,
  `notes-restore-offline.e2e.ts`,
  `engine-copies.e2e.ts`,
  `connect-app.e2e.ts`,
  `groups-socket.e2e.ts`,
  `realtime-resume.e2e.ts`,
  `push-sign-out.e2e.ts`,
]

/**
 * The smoke set: the specs CI runs on every pull request (`.woodpecker/ci-browser.yml`, step `e2e-smoke`),
 * and `deno task e2e:local --smoke` here. The whole suite runs nightly on `main`. A spec
 * joins the set with one line here; before you add one, run it ten times in a row
 * (`E2E_LOCAL_TIMEOUT=3600 deno task e2e:local e2e/<spec> --repeat-each=10 --workers=1`): a spec
 * that fails once on a healthy branch blocks every pull request. Ten runs take ten times one run,
 * past the pass's default 1500 s deadline for a long spec on a busy machine, hence the 3600.
 */
export const SMOKE_SPECS = [
  `auth-profile-ws-push.e2e.ts`, // sign-up over the API, sign-in, the profile, sign-out
  `sign-in-next.e2e.ts`, // sign-in from a link, with and without a one-time code
  `profile-two-tabs.e2e.ts`, // the profile saved in one tab shows in another
  `groups-pages.e2e.ts`, // a group created, renamed, deleted and restored
  `url-filters.e2e.ts`, // the address filters of the pinned library follow back and forward
  `engine-run-answer.e2e.ts`, // a run's question answered from the run's page
  `engine-run-stop.e2e.ts`, // a run asked to wrap up, then stopped
  `project.e2e.ts`, // a project's lead limit changed, all its runs stopped
]

/** The argument that stands for the specs of {@link SMOKE_SPECS}. */
export const SMOKE_FLAG = `--smoke`

const baseName = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1)

/**
 * The Playwright filter that matches spec file `name` and no other. Playwright reads a file
 * argument as a regular expression and looks for it anywhere in the path, so a plain
 * `limits.e2e.ts` would also run `plan-limits.e2e.ts`. A filter between slashes is used as it is,
 * so this one must end the path, right after a `/`.
 */
export const exactSpec = (name: string): string =>
  `/\\/${name.replace(/[.*+?^${}()|[\]\\/]/g, `\\$&`)}$/`

/**
 * The passes of one run, in the order they are made.
 *
 * `--smoke` stands for the specs of {@link SMOKE_SPECS}, as if each were named.
 * An argument is a spec when the part before its first colon ends in `.e2e.ts` and `isSpecFile`
 * finds that file; `e2e/notes.e2e.ts:42` becomes `/\/notes\.e2e\.ts$/:42` ({@link exactSpec}),
 * because Playwright matches it against the path of the harness's copy. Every other argument goes
 * to every pass as it is.
 *
 * - A website spec named (`.mpa.ts`, an existing file): one `site` pass with every argument as
 *   it is, since `e2e/mpa/run.sh` runs Playwright from `apps/mpa` and the path from the
 *   repository root still matches. It throws when an SPA spec, `--smoke` or `forced` comes with
 *   it: one Playwright run cannot serve both stacks.
 * - `forced` set: one pass on that server with every argument, in the order given.
 * - No spec named: every other spec on the dev server, then the offline specs on the built SPA.
 * - Specs named: a pass on the dev server when a spec that is not offline is named, then a pass
 *   on the built SPA when an offline one is, each with its own specs.
 */
export function planPasses(
  args: string[],
  forced: Server | undefined,
  isSpecFile: (path: string) => boolean,
): Pass[] {
  const other: string[] = []
  const offline: string[] = []
  const shared: string[] = []
  const all: string[] = []
  const isSpec = (arg: string, suffix: string): boolean => {
    const file = arg.split(`:`)[0]
    return file.endsWith(suffix) && isSpecFile(file)
  }
  if (args.some((arg) => isSpec(arg, `.mpa.ts`))) {
    if (args.some((arg) => isSpec(arg, `.e2e.ts`) || arg === SMOKE_FLAG)) {
      throw new Error(`website specs (.mpa.ts) and app specs (.e2e.ts) run in separate calls`)
    }
    if (forced) throw new Error(`E2E_SPA and E2E_COMMAND do not apply to website specs`)
    return [{ server: `site`, specs: `all`, args }]
  }
  const named = args.flatMap((arg) =>
    arg === SMOKE_FLAG ? SMOKE_SPECS.map((name) => `e2e/${name}`) : [arg]
  )
  for (const arg of named) {
    const file = arg.split(`:`)[0]
    if (!file.endsWith(`.e2e.ts`) || !isSpecFile(file)) {
      shared.push(arg)
      all.push(arg)
      continue
    }
    const name = baseName(file)
    const forPlaywright = exactSpec(name) + arg.slice(file.length)
    if (OFFLINE_SPECS.includes(name)) offline.push(forPlaywright)
    else other.push(forPlaywright)
    all.push(forPlaywright)
  }
  if (forced) return [{ server: forced, specs: `all`, args: all }]
  const noneNamed = other.length + offline.length === 0
  const passes: Pass[] = []
  if (noneNamed || other.length > 0) {
    passes.push({ server: `dev`, specs: `other`, args: [...other, ...shared] })
  }
  if (noneNamed || offline.length > 0) {
    passes.push({ server: `built`, specs: `offline`, args: [...offline, ...shared] })
  }
  return passes
}

/**
 * The plan as `e2e-local.sh` reads it: a `pass <server> <specs>` line for each pass, followed by
 * one `arg <argument>` line for each of its arguments.
 */
export function planLines(passes: Pass[]): string[] {
  return passes.flatMap((pass) => [
    `pass ${pass.server} ${pass.specs}`,
    ...pass.args.map((arg) => `arg ${arg}`),
  ])
}

if (import.meta.main) {
  const [forced, ...args] = Deno.args
  if (forced !== `` && forced !== `dev` && forced !== `built`) {
    console.error(`E2E_SPA is "${forced}"; it must be dev or built`)
    Deno.exit(1)
  }
  if (args.some((arg) => /[\r\n]/.test(arg))) {
    console.error(`an argument holds a line break`)
    Deno.exit(1)
  }
  const isSpecFile = (path: string): boolean => {
    try {
      return Deno.statSync(path).isFile
    } catch {
      return false
    }
  }
  let passes: Pass[]
  try {
    passes = planPasses(args, forced || undefined, isSpecFile)
  } catch (error) {
    console.error((error as Error).message)
    Deno.exit(1)
  }
  for (const line of planLines(passes)) console.log(line)
}
