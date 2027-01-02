/**
 * The screen walk (`deno task screens`): one route of the SPA or the admin app saved as the
 * screenshots {@link walkShots} lists, so looking at a screen needs no spec of its own.
 * `infra/scripts/screen-walk.ts` parses the arguments with {@link parseWalkArgs} and hands the
 * result to `e2e/screen-walk.e2e.ts` in {@link WALK_ENV}.
 */

/** Who looks at the route: nobody signed in, a new account, operator or administrator. */
export type WalkRole = `guest` | `user` | `operator` | `admin`

/** Which app serves the route. */
export type WalkApp = `spa` | `admin`

/** One screen walk. */
export interface Walk {
  /** The path to open, such as `/notes` or `/users?page=2`; empty when `setup` returns it. */
  route: string
  /** A key of {@link SETUPS}: seeds the data the route needs and returns the route to open. */
  setup?: keyof typeof SETUPS
  app: WalkApp
  role: WalkRole
  /** Save one phone screenshot instead of all of them (`--once`), for a busy machine. */
  once?: boolean
  /** An app spec to run on the walk's stack (`--with`), such as `e2e/notes.e2e.ts:42`. */
  spec?: string
  /** The absolute folder the screenshots go to. */
  out: string
}

/** The variable that carries a {@link Walk} as JSON from the task to the spec. */
export const WALK_ENV = `SCREEN_WALK`

export const LANGUAGES = [`en`, `ar`] as const
export const THEMES = [`light`, `dark`] as const
/** Two phone widths and a desktop width. */
export const WIDTHS = [390, 360, 1440] as const

/**
 * The setups of `--setup <name>` and the role each needs. Their functions are in
 * `screen-walk-setups.ts`, which needs Playwright; this file stays plain data for the Deno task.
 */
export const SETUPS = {
  "chat-failed": { role: `admin` },
  "now-standstill": { role: `admin` },
  "projects-long-name": { role: `admin` },
  "slack-connected": { role: `user` },
  "slack-not-connected": { role: `user` },
} as const

export const WALK_USAGE =
  `Usage: deno task screens <route> [--admin] [--as guest|user|operator|admin] [--once] [--with <spec>]
       deno task screens --setup chat-failed [--as admin] [--once] [--with <spec>]
  <route>   the path to open, such as /notes
  --admin   open it in the admin app; the default role is then operator
  --as      who is signed in: guest (nobody), user (the SPA's default), operator or admin
            (an administrator, who sees /chat's question form)
  --setup   instead of a route: seeds data first and opens the route it returns; one of
            ${Object.keys(SETUPS).join(`, `)}. Its role is the default for --as
  --once    save one screenshot (English, light, 390 px) instead of twelve
  --with    also run one app spec on the same stack, such as e2e/notes.e2e.ts or
            e2e/notes.e2e.ts:42`

const ROLES: WalkRole[] = [`guest`, `user`, `operator`, `admin`]

/**
 * Reads the task's arguments into a walk whose screenshots go to a new folder under `root`, named
 * after the app, the route and `now`. Throws with {@link WALK_USAGE} on anything it does not know,
 * and when the admin app is asked for without an operator, since only an operator gets past its
 * sign-in.
 */
export function parseWalkArgs(args: string[], root: string, now: Date): Walk {
  let route = ``
  let app: WalkApp = `spa`
  let role: WalkRole | undefined
  let setup: keyof typeof SETUPS | undefined
  let once: true | undefined
  let spec: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--admin`) app = `admin`
    else if (arg === `--once`) once = true
    else if (arg === `--with`) {
      const value = args[++i] ?? ``
      if (spec || !/^e2e\/[\w-]+\.e2e\.ts(:\d+)?$/.test(value)) {
        fail(`--with takes one app spec, such as e2e/notes.e2e.ts`)
      }
      spec = value
    } else if (arg === `--as`) {
      const value = args[++i]
      if (!ROLES.includes(value as WalkRole)) fail(`--as takes guest, user, operator or admin`)
      role = value as WalkRole
    } else if (arg === `--setup`) {
      const value = args[++i]
      if (!Object.hasOwn(SETUPS, value ?? ``)) {
        fail(`--setup takes one of ${Object.keys(SETUPS).join(`, `)}`)
      }
      setup = value as keyof typeof SETUPS
    } else if (arg.startsWith(`/`) && !route) route = arg
    else fail(`unknown argument "${arg}"`)
  }
  if (route && setup) fail(`give a route or --setup, not both`)
  if (!route && !setup) fail(`a route that starts with / is required, or --setup`)
  if (setup) {
    const needed = SETUPS[setup].role
    if (role && ROLES.indexOf(role) < ROLES.indexOf(needed)) {
      fail(`--setup ${setup} needs --as ${needed}`)
    }
    role ??= needed
  }
  role ??= app === `admin` ? `operator` : `user`
  if (app === `admin` && role === `user`) fail(`the admin app lets only an operator in`)
  return { route, setup, app, role, once, spec, out: walkFolder(root, app, route || setup!, now) }
}

/** The languages, themes and widths a walk saves: all of them, or one phone screenshot. */
export function walkShots(walk: Walk) {
  return walk.once
    ? { languages: LANGUAGES.slice(0, 1), themes: THEMES.slice(0, 1), widths: WIDTHS.slice(0, 1) }
    : { languages: LANGUAGES, themes: THEMES, widths: WIDTHS }
}

/** `<root>/<app>-<route as a slug>-<UTC time>`: `spa-notes-20261201T101500Z`. */
export function walkFolder(root: string, app: WalkApp, route: string, now: Date): string {
  const slug = route.replace(/[^a-zA-Z0-9]+/g, `-`).replace(/^-|-$/g, ``) || `root`
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, ``)
  return `${root.replace(/\/$/, ``)}/${app}-${slug}-${stamp}`
}

/** One screenshot's file: `<out>/ar-dark-390.png`. */
export function shotPath(
  out: string,
  language: (typeof LANGUAGES)[number],
  theme: (typeof THEMES)[number],
  width: number,
): string {
  return `${out}/${language}-${theme}-${width}.png`
}

function fail(reason: string): never {
  throw new Error(`${reason}\n${WALK_USAGE}`)
}
