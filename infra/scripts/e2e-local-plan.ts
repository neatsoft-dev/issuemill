/**
 * Decides which Playwright passes one `deno task e2e:local` makes, and against what: the offline
 * specs ({@link OFFLINE_SPECS}) run against the built SPA, every other spec against the dev
 * server (docs/offline-app-shell.md). `e2e-local.sh` runs this file with the value of
 * `E2E_SPA` (or an empty string) and its own arguments, and reads the plan from standard output.
 */

/**
 * What serves the SPA during a pass. `site` is no SPA server: the pass runs the website's specs
 * (`e2e/mpa/*.mpa.ts`) through `e2e/mpa/run.sh`, which starts a stack of its own. `empty` is no
 * run at all: the shard of `--tier`'s specs got none, and the pass's one argument names it.
 */
export type Server = `dev` | `built` | `site` | `empty`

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
 * The smoke set: the specs CI runs on tags (`e2e-smoke`),
 * and `deno task e2e:local --smoke` here. The whole suite runs hourly and nightly on `main`. A spec
 * joins the set with one line here; before you add one, run it ten times in a row
 * (`E2E_LOCAL_TIMEOUT=3600 deno task e2e:local e2e/<spec> --repeat-each=10 --workers=1`): a spec
 * that fails once on a healthy branch holds deployment. Ten runs take ten times one run,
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

/**
 * The tiers of the SPA's specs, which `--tier=<name>,<name>` picks. Every `e2e/*.e2e.ts` is in
 * exactly one, or `tests/ci-browser-tests.test.ts` fails.
 *
 * - `issuemill`: the pages Issuemill shows.
 * - `core`: what every page relies on, such as sign-in, sessions, the shell, groups, offline and
 *   realtime. A spec of a page nobody placed goes here too: one wrongly in `seed-hidden` could
 *   miss a break. `dashboard` opens Now and is here all the same.
 * - `seed-hidden`: Seed's pages the SPA links from nowhere, such as notes, tags, blog, billing,
 *   invitations and the newsletter, and the admin pages without an engine part.
 */
export const TIERS: Record<string, string[]> = {
  issuemill: [
    `admin-engine.e2e.ts`,
    `all-groups.e2e.ts`,
    `chat.e2e.ts`,
    `decision-dock.e2e.ts`,
    `digests.e2e.ts`,
    `engine-copies.e2e.ts`,
    `engine-run.e2e.ts`,
    `engine-run-answer.e2e.ts`,
    `engine-run-message.e2e.ts`,
    `engine-run-stop.e2e.ts`,
    `limits.e2e.ts`,
    `now-answer.e2e.ts`,
    `overview.e2e.ts`,
    `priorities.e2e.ts`,
    `project.e2e.ts`,
    `project-account.e2e.ts`,
    `project-add.e2e.ts`,
    `projects.e2e.ts`,
    `runs.e2e.ts`,
    `spend.e2e.ts`,
    `weekly.e2e.ts`,
  ],
  core: [
    `account-delete.e2e.ts`,
    `app-shell-parity.e2e.ts`,
    `approval-layout.e2e.ts`,
    `auth-profile-ws-push.e2e.ts`,
    `connect-app.e2e.ts`,
    `dashboard.e2e.ts`,
    `data-export.e2e.ts`,
    `email-verification.e2e.ts`,
    `group-export-import.e2e.ts`,
    `group-picker.e2e.ts`,
    `groups-activity.e2e.ts`,
    `groups-details.e2e.ts`,
    `groups-layout.e2e.ts`,
    `groups-members.e2e.ts`,
    `groups-move-all.e2e.ts`,
    `groups-pages.e2e.ts`,
    `groups-socket.e2e.ts`,
    `groups-transfer.e2e.ts`,
    `i18n.e2e.ts`,
    `invite-only-sign-up.e2e.ts`,
    `keyboard-shortcuts.e2e.ts`,
    `layout-auth-inbox.e2e.ts`,
    `local-data.e2e.ts`,
    `mail-language.e2e.ts`,
    `not-found.e2e.ts`,
    `notifications.e2e.ts`,
    `offline.e2e.ts`,
    `onboarding.e2e.ts`,
    `passkeys.e2e.ts`,
    `password-reset.e2e.ts`,
    `preferences.e2e.ts`,
    `profile-picture.e2e.ts`,
    `profile-two-tabs.e2e.ts`,
    `push-sign-out.e2e.ts`,
    `pwa.e2e.ts`,
    `realtime-off.e2e.ts`,
    `realtime-resume.e2e.ts`,
    `right-to-left.e2e.ts`,
    `screen-walk.e2e.ts`,
    `sessions.e2e.ts`,
    `sign-in-code.e2e.ts`,
    `sign-in-next.e2e.ts`,
    `sign-in-review.e2e.ts`,
    `sign-up-code.e2e.ts`,
    `slack.e2e.ts`,
    `two-factor-sign-in.e2e.ts`,
    `url-filters.e2e.ts`,
    `weekly-digest.e2e.ts`,
  ],
  "seed-hidden": [
    `admin.e2e.ts`,
    `admin-api-tokens.e2e.ts`,
    `admin-audit.e2e.ts`,
    `admin-billing.e2e.ts`,
    `admin-blog.e2e.ts`,
    `admin-blog-comments.e2e.ts`,
    `admin-blog-upload-tokens.e2e.ts`,
    `admin-blog-video.e2e.ts`,
    `admin-catalog.e2e.ts`,
    `admin-feedback.e2e.ts`,
    `admin-groups.e2e.ts`,
    `admin-jobs.e2e.ts`,
    `admin-newsletter.e2e.ts`,
    `admin-operator-tokens.e2e.ts`,
    `admin-system.e2e.ts`,
    `admin-users.e2e.ts`,
    `benchmark.e2e.ts`,
    `billing.e2e.ts`,
    `blog-comment-write.e2e.ts`,
    `groups-invitations.e2e.ts`,
    `guest.e2e.ts`,
    `imports.e2e.ts`,
    `note-title.e2e.ts`,
    `notes.e2e.ts`,
    `notes-move.e2e.ts`,
    `notes-off.e2e.ts`,
    `notes-restore.e2e.ts`,
    `notes-restore-offline.e2e.ts`,
    `notes-upload-cancel.e2e.ts`,
    `notes-window.e2e.ts`,
    `plan-limits.e2e.ts`,
    `referrals.e2e.ts`,
    `subscribers.e2e.ts`,
    `tags.e2e.ts`,
    `tags-offline.e2e.ts`,
    `tags-realtime-off.e2e.ts`,
  ],
}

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
 * `args` with `--tier=<name>,<name>` replaced by the paths of the tiers' specs, and with
 * `--shard` taken out: of those specs, shard i of n keeps every n-th, from the i-th on.
 * `emptyShard` names a shard that gets none. Without `--tier`, `args` as they are.
 */
function expandTiers(args: string[]): { args: string[]; emptyShard?: string } {
  if (!args.some((arg) => /^--tier(=|$)/.test(arg))) return { args }
  const known = `the tiers are ${Object.keys(TIERS).join(`, `)}`
  const picked = new Set<string>()
  const rest: string[] = []
  let shard: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const [, flag, value] = /^--(tier|shard)(?:=(.*))?$/.exec(arg) ?? []
    const file = arg.split(`:`)[0]
    if (flag === `tier`) {
      if (!value) throw new Error(`--tier needs a name, as in --tier=core; ${known}`)
      for (const name of value.split(`,`)) {
        if (!Object.hasOwn(TIERS, name)) throw new Error(`unknown tier "${name}"; ${known}`)
        picked.add(name)
      }
    } else if (flag === `shard`) {
      shard = value ?? args[++i] ?? ``
    } else if (arg === SMOKE_FLAG || file.endsWith(`.e2e.ts`) || file.endsWith(`.mpa.ts`)) {
      throw new Error(`--tier takes no spec and no --smoke beside it: "${arg}"`)
    } else {
      rest.push(arg)
    }
  }
  let specs = Object.keys(TIERS).filter((name) => picked.has(name)).flatMap((name) => TIERS[name])
  if (shard !== undefined) {
    const [, index, total] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard) ?? []
    if (!index || Number(index) > Number(total)) {
      throw new Error(`--shard is "${shard}"; it must be <i>/<n>, with i from 1 to n`)
    }
    specs = specs.filter((_, at) => at % Number(total) === Number(index) - 1)
    if (specs.length === 0) return { args: [], emptyShard: shard }
  }
  return { args: [...specs.map((name) => `e2e/${name}`), ...rest] }
}

/**
 * The passes of one run, in the order they are made.
 *
 * `--smoke` stands for the specs of {@link SMOKE_SPECS}, as if each were named. `--tier` stands
 * for the specs of those {@link TIERS} the same way ({@link expandTiers}); a shard of them with no
 * spec is one `empty` pass.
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
  const { args: asked, emptyShard } = expandTiers(args)
  if (emptyShard) return [{ server: `empty`, specs: `all`, args: [emptyShard] }]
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
  const named = asked.flatMap((arg) =>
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
 * one `arg <argument>` line for each of its arguments. An `empty` pass is one `empty <shard>` line.
 */
export function planLines(passes: Pass[]): string[] {
  return passes.flatMap((pass) =>
    pass.server === `empty`
      ? [`empty ${pass.args[0]}`]
      : [`pass ${pass.server} ${pass.specs}`, ...pass.args.map((arg) => `arg ${arg}`)]
  )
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
