/**
 * Copies the app to a server over SSH and starts it there with Compose.
 *
 * Usage: `deno task deploy [--force] [--allow-dirty] [--allow-missing-migrations] [--since <commit>] [env file]`. Defaults to
 * `infra/envs/.env.prod` and must live under `infra/`. It reads:
 *
 * - `SSH_TO_SERVER` (required): the SSH destination, `user@host` or a `Host` alias from
 *   `~/.ssh/config`.
 * - `PATH_ON_SERVER` (required): the app's directory on the server, absolute or relative to the
 *   SSH user's home directory (a leading `~/` is read as the home directory too).
 * - `DENO_ON_SERVER` (optional, default `deno`): the command that runs Deno on the server. The
 *   remote command puts `~/.deno/bin`, the Deno installer's directory, on `PATH` first.
 *
 * `SSH_TO_SERVER` and `DENO_ON_SERVER` are trusted operator input: the first is passed to ssh and
 * rsync as a destination, the second runs unquoted in the remote shell (so `~/bin/deno` works).
 * `PATH_ON_SERVER` is quoted.
 *
 * Deploys to one server directory wait on local and server locks (deploy-lock.ts). The checks
 * below run again after waiting, before the first copy.
 *
 * Before anything is sent, the deploy stops when the working tree has uncommitted changes,
 * untracked files included, because the copy sends the files as they are on disk and what runs on
 * the server would then match no commit. `--allow-dirty` sends them anyway. It stops when the env
 * file's `.age` file is newer and its values differ or cannot be compared (env-age.ts), with that
 * flag too. It stops when the env file does not set `ENV=prod`. It also stops when a
 * password or secret in the env file equals one that `infra/envs/.env.example` prints, or when one
 * that the example file sets is empty or left out, or when it is a service's built-in password
 * (`GRAFANA_PASS=admin`). The message names each such variable and never prints a value. It stops
 * when `MPA_DOMAIN` is set without the `mpa` profile in `COMPOSE_PROFILES`, or the other way round.
 *
 * The new version is prepared in `<PATH_ON_SERVER>.next`, the staging folder, so a deploy that
 * fails before step 5 leaves the live folder as it was. Each step stops the deploy when it fails:
 *
 * 1. rsync the files that `infra/deploy/include.txt` names to the staging folder, leaving out every
 *    env file (any `.env*` or `*.env`, anywhere, and the chosen env file itself) and the web push
 *    keys, replacing every file that differs from this checkout's, a newer one too (so a deploy
 *    from an older commit is a full rollback), and deleting files under those paths that are gone
 *    here.
 * 2. Copy the chosen env file to `infra/envs/.env` there, readable by its owner only.
 * 3. Build the images there, with `APP_COMMIT` set to this checkout's commit (the SPA's release,
 *    whose source maps the `sourcemaps` service uploads). Then check the migration history with
 *    the new image: it stops the deploy, with nothing stopped or changed, when the database has
 *    run a migration this checkout does not have, unless `--allow-missing-migrations` is given.
 * 4. Apply pending migrations from the new image, with the old API and worker stopped
 *    (deploy-migrate.ts).
 * 5. Switch: rsync the staging folder into the live one with the filters of step 1, then copy the
 *    env file. Excluded files are never deleted, so a file placed by hand under `apps/`, `libs/` or
 *    `infra/` survives only if it is an env file or the web push keys.
 * 6. Create `infra/configs/vapid.json` in the live folder when it is missing (never sent from this
 *    machine, never overwritten, mode 600).
 * 7. Run `deno task compose up -d` there. That task refuses a host port something else holds before
 *    it changes anything, and starts the product before the optional services (compose-checks.ts).
 *
 * After a migration that passed, a failure in step 5, 6 or 7 leaves the old API and worker stopped:
 * the old code never runs on the new schema. The next deploy starts the new ones.
 *
 * Two more steps never stop it. The deploy removes dangling images (`image prune --force`, with the
 * engine `CONTAINER_PROVIDER` names), so old builds do not fill the server's disk; a failed prune
 * only warns. Last, `infra/scripts/deploy-units.sh` links the engine's new unit files, reloads its
 * user units there, restarts a running dispatcher and chat starter, starts either one again when it
 * had failed, and prints a warning for each part that fails.
 *
 * The engine on the server starts nothing while a deploy runs, nor after one that left code and
 * database apart (deploy-hold.sh; docs/homelab-engine-jobs.md, "The engine update"). "Holding the
 * engine" runs between steps 3 and 4. However the deploy ends from there on, a failed step,
 * SIGHUP, SIGTERM and SIGINT included, the script's `end` runs last. SIGKILL cannot be caught: the
 * deploy marker then expires.
 *
 * @module
 */

import { basename, normalize } from "@std/path/posix"
import { encodeHex } from "@std/encoding/hex"
import { type } from "arktype"
import { atomicWriteJson, readJsonFile } from "@spy4x/platform/server/atomic-json"
import { denoFileSystem } from "@spy4x/platform/server/deno-fs"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { error, log, success } from "./+lib.ts"
import { affectedSince, type Target } from "./affected.ts"
import { PRODUCT_SERVICES } from "./compose-checks.ts"
import { gitAt } from "./git-at.ts"
import { createEnvReader, readEnvVar } from "@spy4x/server/config"
import { shellQuote } from "@spy4x/platform/universal/shell"
import {
  deployLockPath,
  type DeployTarget,
  LOCAL_WAIT_MS,
  withDeployLock,
  withServerLock,
} from "./deploy-lock.ts"
import { refuseOutdatedEnv } from "./env-age.ts"
import { describeEnvFileError, readEnvFile } from "./env-file.ts"
import { DATA_DIR, dataDir, OLDER_MAJORS } from "./postgres-data.ts"
import { containerProvider } from "./proxy-network.ts"

/** The env file used when no argument names one. */
export const DEFAULT_ENV_FILE = "infra/envs/.env.prod"

/** Where the API's web push keys live, relative to the app's directory. */
export const VAPID_PATH = "infra/configs/vapid.json"

/** The file whose secret values are public, so none of them may reach a server. */
export const EXAMPLE_ENV_FILE = "infra/envs/.env.example"

/** What the name of a variable that holds a password, secret or key contains. */
const SECRET_NAME = /PASS|SECRET|PEPPER|TOTP|KEY|TOKEN/

/**
 * Secrets only a development machine uses, so a production env file may leave them out or keep the
 * example's value. `SEED_PASSWORD` is the development administrator's password: `db:seed` refuses
 * to run unless `ENV` is `dev` or `DEMO_MODE` is `true`, and `db:reset` unless `ENV` is `dev`. The
 * example's value stays public for every other variable.
 */
const DEVELOPMENT_ONLY: readonly string[] = ["SEED_PASSWORD"]

/**
 * Parts of a name that hold one of the words above without naming a secret: `PASSKEY` (the sign-in
 * method, as in `PASSKEY_RP_ID`), and a name that ends by describing a key instead of holding one
 * (`S3_KEY_PREFIX`, `S3_BUCKET_BACKUPS_ACCESS_KEY_ID`).
 */
const NOT_A_SECRET = /PASSKEY|KEY_(ID|PREFIX)$/g

/**
 * Whether a variable holds a password, secret or key, going by its name. The exemptions are cut
 * out of the name first, so the rest of it still counts: `PASSKEY_SECRET` and `SECRET_KEY_ID` stay
 * secrets.
 */
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name.replace(NOT_A_SECRET, ""))
}

/**
 * Passwords a service ships with, by the variable that sets them: anyone can look them up, so none
 * may reach a server. Compose passes `GRAFANA_PASS` to Grafana as `GF_SECURITY_ADMIN_PASSWORD`.
 */
const BUILT_IN_PASSWORDS: Readonly<Record<string, readonly string[]>> = {
  GRAFANA_PASS: [`admin`],
}

/** One secret a deploy must not go ahead with, and why. */
export interface UnsafeSecret {
  name: string
  /**
   * `example`: its value is one the example file prints. `built-in`: its value is the password its
   * service ships with. `empty`: it has no value.
   */
  reason: "example" | "built-in" | "empty"
}

/**
 * The secrets of `values` that are not safe to deploy, in the example file's order first.
 *
 * A variable is a secret when its name says so ({@link isSecretName}). Every secret the example gives a value is public,
 * so a secret of `values` that equals any of those values is unsafe, whichever variable holds it
 * (`DB_PASS=change-me` too). A secret the example gives a value must also have one here: left empty
 * or out, its service starts with no password or its built-in one. A secret the example leaves
 * empty is optional and may stay empty. The list follows `.env.example` and needs no copy here.
 */
export function unsafeSecretsIn(
  values: Record<string, string>,
  example: Record<string, string>,
): UnsafeSecret[] {
  const required = Object.keys(example).filter((name) => isSecretName(name) && example[name] !== "")
  const published = new Set(required.map((name) => example[name]))
  const names = new Set([...required, ...Object.keys(values).filter(isSecretName)])
  const unsafe: UnsafeSecret[] = []
  for (const name of names) {
    if (DEVELOPMENT_ONLY.includes(name)) continue
    const value = values[name] ?? ""
    if (published.has(value)) unsafe.push({ name, reason: "example" })
    else if (BUILT_IN_PASSWORDS[name]?.includes(value)) unsafe.push({ name, reason: "built-in" })
    else if (value === "" && required.includes(name)) unsafe.push({ name, reason: "empty" })
  }
  return unsafe
}

/**
 * Stops a deploy whose env file holds an example secret or leaves a required one empty.
 *
 * @throws {Error} Naming the env file and each such variable, never a value.
 */
export function refuseExampleSecrets(
  values: Record<string, string>,
  example: Record<string, string>,
  envFilePath: string,
): void {
  const unsafe = unsafeSecretsIn(values, example)
  if (unsafe.length === 0) return
  const named = (reason: UnsafeSecret["reason"]) =>
    unsafe.filter((secret) => secret.reason === reason).map((secret) => secret.name).join(", ")
  const problems = [
    named("example") &&
    `holds a value from ${EXAMPLE_ENV_FILE}, which is public, in ${named("example")}`,
    named("built-in") &&
    `holds its service's built-in password, which anyone can look up, in ${named("built-in")}`,
    named("empty") && `has no value for ${named("empty")}`,
  ].filter(Boolean)
  throw new Error(
    `${envFilePath} ${problems.join(" and ")}. Set a real value for each before deploying.`,
  )
}

/**
 * Stops a deploy whose env file does not set `ENV=prod`. The example file sets `ENV=dev`, and a
 * copy of it that keeps that line would run the development stack on the server: the containers as
 * root, mail written to a log instead of sent, and billing webhooks signed with a public secret.
 *
 * @throws {Error} Naming the env file and the value it sets.
 */
export function refuseNonProductionEnv(values: Record<string, string>, envFilePath: string): void {
  if (values.ENV === `prod`) return
  throw new Error(
    `${envFilePath} sets ENV=${values.ENV ?? ``}, and a server runs ENV=prod only. ` +
      `Set ENV=prod before deploying.`,
  )
}

/**
 * Stops a deploy whose `MPA_DOMAIN` and `mpa` profile disagree. With the domain set and the profile
 * off, the API and the worker mail links to a website that is not running; with the profile on and
 * no domain, the website refuses to start. `COMPOSE_PROFILES` is read as Compose reads it: names
 * split on commas, spaces around them ignored.
 *
 * @throws {Error} Naming the env file and both variables.
 */
export function refuseMpaMismatch(values: Record<string, string>, envFilePath: string): void {
  const profiles = (values.COMPOSE_PROFILES ?? ``).split(`,`).map((profile) => profile.trim())
  const mpaOn = profiles.includes(`mpa`)
  const domainSet = (values.MPA_DOMAIN ?? ``) !== ``
  if (domainSet && !mpaOn) {
    throw new Error(
      `${envFilePath} sets MPA_DOMAIN, but COMPOSE_PROFILES has no mpa, so the links the app ` +
        `mails to the website would lead nowhere. ` +
        `Add mpa to COMPOSE_PROFILES, or empty MPA_DOMAIN.`,
    )
  }
  if (mpaOn && !domainSet) {
    throw new Error(
      `${envFilePath} has mpa in COMPOSE_PROFILES but no MPA_DOMAIN, and the website refuses to ` +
        `start without it. Set MPA_DOMAIN, or take mpa out of COMPOSE_PROFILES.`,
    )
  }
}

/**
 * Reads the env file at `envFilePath`, refuses it when it is not for production, a secret is
 * unsafe or `MPA_DOMAIN` and the `mpa` profile disagree, and plans the deploy. Every deploy goes through here, so no step is planned for a refused file.
 *
 * @param read Reads one env file; replaced in tests.
 * @param commit The commit being deployed, when known.
 * @throws {Error} When the example file is missing, a secret is unsafe,
 *   `MPA_DOMAIN` and the `mpa` profile disagree or a variable is missing.
 */
export async function planFromEnvFile(
  envFilePath: string,
  read: (path: string) => Promise<Record<string, string>> = readEnvFile,
  commit?: string,
  allowMissing = false,
) {
  const values = await read(envFilePath)
  let example: Record<string, string>
  try {
    example = await read(EXAMPLE_ENV_FILE)
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err
    throw new Error(
      `${EXAMPLE_ENV_FILE} is missing. The deploy reads it to refuse the passwords it prints; ` +
        `restore it before deploying.`,
    )
  }
  refuseNonProductionEnv(values, envFilePath)
  refuseExampleSecrets(values, example, envFilePath)
  refuseMpaMismatch(values, envFilePath)
  return { steps: planDeploy(values, envFilePath, commit, allowMissing), commit, values }
}

/** The flag that lets a deploy send a working tree with uncommitted changes. */
export const ALLOW_DIRTY_FLAG = "--allow-dirty"
const ALLOW_MISSING = "--allow-missing-migrations"
const SINCE_FLAG = "--since"

/** What the command line of `deno task deploy` asks for. */
export interface DeployArgs {
  force: boolean
  envFilePath: string
  allowDirty: boolean
  allowMissing: boolean
  since?: string
}

/**
 * Reads the optional force, dirty tree, reviewed rollback and `--since <commit>` flags and an env
 * file, in any order.
 *
 * @throws {Error} On an unknown flag, an invalid or duplicate `--since`, or a second env file, so
 *   a typo never deploys by accident.
 */
export function parseDeployArgs(args: readonly string[]): DeployArgs {
  let allowDirty = false
  let allowMissing = false
  let force = false
  let since: string | undefined
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === ALLOW_DIRTY_FLAG) allowDirty = true
    else if (arg === ALLOW_MISSING) allowMissing = true
    else if (arg === "--force") force = true
    else if (arg === SINCE_FLAG) {
      if (since !== undefined) throw new Error(`${SINCE_FLAG} may be given only once.`)
      const value = args[++i]
      if (!value || value.startsWith("-")) throw new Error(`${SINCE_FLAG} needs a commit id.`)
      since = value
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option ${arg}.`)
    } else {
      rest.push(arg)
    }
  }
  if (rest.length > 1) throw new Error(`Name at most one env file, not ${rest.join(" and ")}.`)
  return {
    envFilePath: rest[0] ?? DEFAULT_ENV_FILE,
    allowDirty,
    allowMissing,
    force,
    ...(since !== undefined ? { since } : {}),
  }
}

/** The four deployable image targets (every target except `engine`, which runs on the host). */
const IMAGE_TARGETS: readonly Target[] = ["api", "spa", "admin", "mpa"]

/** What a deploy builds and restarts. */
export type DeployScope =
  | { kind: "full" }
  | { kind: "host-only" }
  | { kind: "images"; services: string[]; hasApi: boolean }

function parseProfiles(values: Record<string, string>): string[] {
  return (values.COMPOSE_PROFILES ?? "").split(",").map((profile) => profile.trim())
}

/**
 * Maps affected targets from `affected.ts` to the Compose services this env builds.
 * Returns `{ kind: "full" }` when every image target is affected (including unmapped paths,
 * `deno.jsonc`, `Dockerfile.base`, and `infra/compose`). Returns `{ kind: "host-only" }` when no
 * enabled image service is affected.
 */
export function planScopeFromTargets(
  targets: ReadonlySet<Target>,
  values: Record<string, string>,
): DeployScope {
  if (IMAGE_TARGETS.every((target) => targets.has(target))) return { kind: "full" }
  const profiles = parseProfiles(values)
  const services: string[] = []
  let hasApi = false
  if (targets.has("api")) {
    services.push("api", "worker", "migrate")
    hasApi = true
  }
  if (targets.has("spa") && values.SPA !== "false") services.push("spa", "sourcemaps")
  if (targets.has("admin") && profiles.includes("admin")) services.push("admin")
  if (targets.has("mpa") && profiles.includes("mpa")) services.push("mpa")
  if (services.length === 0) return { kind: "host-only" }
  return { kind: "images", services, hasApi }
}

/** Whether `deno task changelog` must run before copying: only when the website image is built. */
export function needsChangelog(values: Record<string, string>, scope: DeployScope): boolean {
  if (!parseProfiles(values).includes("mpa")) return false
  return scope.kind === "full" || (scope.kind === "images" && scope.services.includes("mpa"))
}

/**
 * Stops a deploy from a working tree with uncommitted changes, unless `allowDirty` is set.
 *
 * @param status The output of `git status --porcelain`: one line per changed or untracked file.
 * @throws {Error} Naming the first changed files and {@link ALLOW_DIRTY_FLAG}.
 */
export function refuseDirtyTree(status: string, allowDirty: boolean): void {
  if (allowDirty) return
  const changed = status.split("\n").filter((line) => line.trim() !== "")
  if (changed.length === 0) return
  const shown = changed.slice(0, 5).map((line) => `  ${line.trim()}`)
  if (changed.length > shown.length) shown.push(`  and ${changed.length - shown.length} more`)
  throw new Error(
    [
      `The working tree has uncommitted changes, and the deploy would send them as they are:`,
      ...shown,
      `Commit or stash them first, or run \`deno task deploy ${ALLOW_DIRTY_FLAG}\` ` +
      `to send them anyway.`,
    ].join("\n"),
  )
}

/**
 * Stops a deploy from a working tree with uncommitted changes, untracked files included, unless
 * `allowDirty` is set; the tree is not read then.
 *
 * @param cwd The checkout to read; the current directory by default. A test passes its own.
 * @throws {Error} From {@link refuseDirtyTree} and {@link readWorkingTreeStatus}.
 */
export async function refuseUncommittedChanges(allowDirty: boolean, cwd?: string): Promise<void> {
  refuseDirtyTree(allowDirty ? "" : await readWorkingTreeStatus(cwd), allowDirty)
}

/**
 * Lists this checkout's uncommitted changes, untracked files included, with `git status`.
 *
 * @param cwd The checkout to read; the current directory by default.
 * @throws {Error} When git cannot answer, naming {@link ALLOW_DIRTY_FLAG}: a tree that cannot be
 *   checked is not taken for a clean one.
 */
export async function readWorkingTreeStatus(cwd?: string): Promise<string> {
  let output: Deno.CommandOutput
  try {
    output = await new Deno.Command("git", {
      args: ["status", "--porcelain", "--untracked-files=normal"],
      cwd,
      stdout: "piped",
      stderr: "piped",
    }).output()
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err
    throw new Error(
      `git is not installed, so the deploy cannot check for uncommitted changes. ` +
        `Install it, or pass ${ALLOW_DIRTY_FLAG} to deploy without the check.`,
    )
  }
  const decoder = new TextDecoder()
  if (!output.success) {
    throw new Error(
      `git status failed, so the deploy cannot check for uncommitted changes: ` +
        `${decoder.decode(output.stderr).trim()}. ` +
        `Pass ${ALLOW_DIRTY_FLAG} to deploy without the check.`,
    )
  }
  return decoder.decode(output.stdout)
}

/**
 * Links new engine unit files, reloads the user units and restarts a running dispatcher and chat
 * starter on the server, warning on each failure without failing the deploy.
 */
export const UNITS_SCRIPT = "infra/scripts/deploy-units.sh"

/** Holds the engine on the server; its own comment lists the verbs. */
export const HOLD_SCRIPT = `infra/scripts/deploy-hold.sh`

/** One program to run, with its arguments, and what to call it in the log. */
export interface DeployStep {
  label: string
  command: "rsync" | "ssh"
  args: string[]
  /** Runs after the last step that ran, however the deploy ends once this step began. */
  end?: DeployStep
  /** A failure only warns and the deploy goes on: the step tidies up and the app already runs. */
  optional?: boolean
}

/**
 * The server and app directory the env file's values name, the directory without a leading `~/`, a
 * trailing slash or `.` and `..` inside it.
 *
 * @throws {import("@spy4x/server/config").MissingEnvError} When a required variable is missing.
 * @throws {Error} When the directory is the home or root directory, or one above the home.
 */
export function readDeployTarget(values: Record<string, string>): DeployTarget {
  const env = createEnvReader(values)
  const server = readEnvVar(env, "SSH_TO_SERVER")
  const pathOnServer = readEnvVar(env, "PATH_ON_SERVER")
  const path = normalize(pathOnServer.replace(/^~(\/+|$)/, "")).replace(/\/+$/, "")
  // The staging copy would land beside the home or root directory, and the switch would sync it in.
  if (/^\.?$|^\.\.(\/\.\.)*$/.test(path)) {
    throw new Error(`PATH_ON_SERVER must name the app's own directory, not "${pathOnServer}"`)
  }
  return { server, path }
}

/** A full commit id as `git rev-parse HEAD` prints it: the only form the deploy passes on. */
const COMMIT = /^[0-9a-f]{40}$/

/**
 * The commit this checkout is at, or `undefined` when git cannot say (not installed, no commit
 * yet). The deploy passes it to the server as `APP_COMMIT`, the SPA's release; without it the SPA
 * reports no release and no source map is uploaded, and the deploy goes on.
 *
 * @param cwd The checkout to read; the current directory by default. A test passes its own.
 */
export async function readHeadCommit(cwd?: string): Promise<string | undefined> {
  try {
    const output = await new Deno.Command("git", {
      args: ["rev-parse", "HEAD"],
      cwd,
      stdout: "piped",
      stderr: "null",
    }).output()
    const commit = new TextDecoder().decode(output.stdout).trim()
    return output.success && COMMIT.test(commit) ? commit : undefined
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return undefined
    throw err
  }
}

/**
 * Builds the deploy steps from the env file's values. Runs nothing.
 *
 * @param commit The commit being deployed ({@link readHeadCommit}), for the deploy marker and the SPA's
 *   release (`APP_COMMIT`, only a full commit id); empty when it is unknown.
 * @throws {Error} From {@link readDeployTarget}.
 * @throws {Error} When `CONTAINER_PROVIDER` names neither Docker nor Podman.
 */
export function planDeploy(
  values: Record<string, string>,
  envFilePath: string,
  commit = ``,
  allowMissing = false,
  scope: DeployScope = { kind: "full" },
): DeployStep[] {
  const { server, path } = readDeployTarget(values)
  // Beside the live directory, so the two never mix and the switch is a copy on one disk.
  const staging = `${path}.next`
  const deno = values.DENO_ON_SERVER || "deno"
  const denoPath = `PATH="$HOME/.deno/bin:$PATH" ${deno}`
  const missing = allowMissing ? ` ${ALLOW_MISSING}` : ``
  // Test the live path before cd, since it can be relative to the SSH user's home.
  const data = [DATA_DIR, ...OLDER_MAJORS.map(dataDir)]
    .map((dir) => `[ -e ${shellQuote(`${path}/${dir.slice(2)}`)} ]`).join(` || `)
  const checkCommand = [
    `if ${data}; then set -- --existing-data; else set --; fi`,
    `cd ${shellQuote(staging)}`,
    `${denoPath} task compose${missing} check-migrations "$@"`,
  ].join(` && `)
  // The switch applies them to the staged tree, so its `--delete` removes and keeps the same files
  // as the copy from this checkout. `root` is the folder the two lists are read from.
  const filters = (root: string) => [
    `--exclude-from=${root}infra/deploy/exclude.txt`,
    // Before include.txt, whose apps/***, libs/*** and infra/*** would otherwise send every
    // local env file. A pattern without a slash matches a file name in any directory.
    "--exclude=.env*",
    "--exclude=*.env",
    `--exclude=/${envFilePath.replace(/^\.\//, "")}`,
    // The private key is made on the server and stays there, whatever this machine holds.
    `--exclude=/${VAPID_PATH}`,
    `--include-from=${root}infra/deploy/include.txt`,
    "--exclude=*",
  ]
  // The SPA image bakes the commit in as its release.
  const release = COMMIT.test(commit) ? `APP_COMMIT=${commit} ` : ``
  const inStaging = `cd ${shellQuote(staging)} && ${denoPath} task`
  // From the staging folder, so the script is there before the switch and whatever state the live
  // folder is in.
  const holdScript = `cd ${shellQuote(staging)} && sh ${HOLD_SCRIPT}`
  // `-p` keeps the env file's mode: readable by its owner only.
  const switchCommand = [
    [
      "rsync",
      "-a",
      "--checksum",
      "--delete",
      ...[...filters(`${staging}/`), `${staging}/`, `${path}/`]
        .map(shellQuote),
    ].join(" "),
    `cp -p ${shellQuote(`${staging}/infra/envs/.env`)} ${shellQuote(`${path}/infra/envs/.env`)}`,
    `${holdScript} switched`,
  ].join(" && ")
  // Without --build: the images were built from the staging folder, from these same files.
  // The subshell keeps the hold script's path relative to the SSH user's home, and `&&` passes
  // the start's exit code through.
  const startCommand = `(cd ${shellQuote(path)} && ${denoPath} task compose${missing} up -d) && ` +
    `${holdScript} started`
  // Never fails the deploy: the script warns on each step that fails and exits 0, and a script
  // that cannot run at all prints a warning too.
  const unitsCommand = `cd ${shellQuote(path)} && sh ${UNITS_SCRIPT} || ` +
    `echo "Warning: ${UNITS_SCRIPT} did not run, so the engine units were not reloaded." >&2`
  // An earlier start without the file leaves an empty directory there (Docker creates one for a
  // missing bind-mount source); `rmdir` removes only an empty one. A file that exists is kept.
  const vapidCommand = [
    `cd ${shellQuote(path)}`,
    `if [ -d ${VAPID_PATH} ]; then rmdir ${VAPID_PATH}; fi`,
    `if [ ! -e ${VAPID_PATH} ]; then (umask 077 && ${denoPath} task vapid-key:create); fi`,
    `chmod 600 ${VAPID_PATH}`,
  ].join(" && ")
  const copyFiles: DeployStep = {
    label: "Copying files",
    command: "rsync",
    args: [
      // No `-u`: it keeps every file that is newer on the server, so a rollback, or a deploy
      // after a file was edited there, left a mix of two versions and still reported success.
      "-avhz",
      // Compares contents. By default rsync skips a file whose size and modification time match
      // the server's copy, so a deploy could leave the old version and still report success.
      "--checksum",
      // Removes files deleted here, so a stale module cannot break the build on the server.
      // Excluded paths (the env file, the private key) are never deleted: no --delete-excluded.
      "--delete",
      // A checkout updated under umask 077 has mode 600 on every tracked file, and Garage,
      // which runs as another user, cannot read its config. Set the modes the tree needs;
      // `X` keeps a script executable (`-a` keeps modes, so `--executability` would do nothing).
      "--chmod=Du=rwx,Dgo=rx,Fu=rwX,Fgo=rX",
      "-e",
      "ssh",
      ...filters(""),
      ".",
      `${server}:${staging}`,
    ],
  }
  const copyEnv: DeployStep = {
    label: `Copying ${envFilePath} to infra/envs/.env`,
    command: "rsync",
    args: [
      "-e",
      "ssh",
      "-p",
      // A changed setting can have the same length and modification time in staging.
      "--checksum",
      "--chmod=F600",
      envFilePath,
      `${server}:${staging}/infra/envs/.env`,
    ],
  }
  const holdEngine: DeployStep = {
    label: "Holding the engine",
    command: "ssh",
    args: ["-tt", server, `${holdScript} start ${shellQuote(commit)}`],
    // No `-tt`: a hangup must not cut it short.
    end: { label: "Releasing the engine", command: "ssh", args: [server, `${holdScript} end`] },
  }
  const switchFiles: DeployStep = {
    label: "Switching to the new files",
    command: "ssh",
    args: ["-tt", server, switchCommand],
  }
  // The engine's user units are linked from the live folder (docs/homelab-engine-jobs.md), so the
  // switch above can rewrite them or add new ones: see the script for what it does.
  const reloadUnits: DeployStep = {
    label: "Reloading the engine units",
    command: "ssh",
    args: ["-tt", server, unitsCommand],
  }
  if (scope.kind === "host-only") {
    return [copyFiles, copyEnv, holdEngine, switchFiles, reloadUnits]
  }
  const buildArgs = scope.kind === "images" ? ` ${scope.services.join(" ")}` : ""
  const migrationSteps: DeployStep[] = scope.kind === "images" && !scope.hasApi ? [] : [
    // Before anything stops: the old API and worker run until the migration itself.
    { label: "Checking migrations", command: "ssh", args: ["-tt", server, checkCommand] },
  ]
  const migrateStep: DeployStep[] = scope.kind === "images" && !scope.hasApi ? [] : [
    {
      label: "Migrating the database",
      command: "ssh",
      args: [
        "-tt",
        server,
        `${inStaging} deploy:migrate ${shellQuote(`../${basename(path)}`)}${missing}`,
      ],
    },
  ]
  return [
    copyFiles,
    copyEnv,
    // `-tt` gives each remote command a terminal, so it gets a hangup and dies when this ssh is
    // killed, as the engine update's deadline does; without one it ran on and could overlap the
    // retry. Remote rsync needs none: it dies when its connection closes.
    {
      label: "Building the app",
      command: "ssh",
      args: [
        "-tt",
        server,
        `cd ${shellQuote(staging)} && ${release}${denoPath} task compose build${buildArgs}`,
      ],
    },
    ...migrationSteps,
    holdEngine,
    ...migrateStep,
    switchFiles,
    {
      label: "Creating web push keys if missing",
      command: "ssh",
      args: ["-tt", server, vapidCommand],
    },
    { label: "Starting the app", command: "ssh", args: ["-tt", server, startCommand] },
    // Each build leaves the previous images untagged; without this the server's disk fills over
    // months. Dangling ones only, never `--all`: an off profile's images stay for its next start.
    // Docker also calls an image pulled by digest dangling, so without the filter each deploy
    // deletes the images CI on the same host uses, gigabytes it then pulls again. Compose labels the
    // images it builds: with its project, or, by its classic builder (no buildx), with that builder.
    // Two commands, because an image must match every label filter of one prune. Podman keeps images
    // pulled by digest, and not every compose tool it runs sets these labels.
    {
      label: "Removing unused images",
      command: "ssh",
      args: [
        server,
        containerProvider(values) === "docker"
          ? "docker image prune --force --filter label=com.docker.compose.project && " +
            "docker image prune --force --filter label=com.docker.compose.image.builder=classic"
          : "podman image prune --force",
      ],
      optional: true,
    },
    reloadUnits,
  ]
}

/**
 * Runs one step with the terminal attached. Returns its exit code.
 *
 * @param started Gets the running program, so a signal can stop it.
 */
async function run(
  step: DeployStep,
  started?: (child: Deno.ChildProcess) => void,
): Promise<number> {
  try {
    const child = new Deno.Command(step.command, {
      // Only release runs without a stop callback. A late group signal must spare
      // its SSH connection just as it spares the server lock.
      detached: !started,
      args: step.args,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }).spawn()
    started?.(child)
    return (await child.status).code
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err
    error(`${step.command} is not installed on this machine`)
    return 1
  }
}

/**
 * Everything `deno task deploy` does before its first step runs: reads the command line, refuses
 * uncommitted changes and an outdated env file, reads the commit and plans the steps from the env
 * file.
 *
 * @param read Reads one env file; replaced in tests.
 * @param cwd The checkout to read; the current directory by default. A test passes its own.
 */
export async function prepareDeploy(
  { envFilePath, allowDirty, allowMissing }: DeployArgs,
  read: (path: string) => Promise<Record<string, string>> = readEnvFile,
  cwd?: string,
) {
  await refuseUncommittedChanges(allowDirty, cwd)
  await refuseOutdatedEnv(envFilePath, cwd)
  const commit = await readHeadCommit(cwd)
  if (!commit) log(`No commit found, so the SPA reports no release and no source map is uploaded.`)
  try {
    return await planFromEnvFile(envFilePath, read, commit, allowMissing)
  } catch (err) {
    throw new Error(describeEnvFileError(err, envFilePath), { cause: err })
  }
}

/** Runs the last step a deploy owes its server. A failure only warns. */
async function release(step: DeployStep, runStep: typeof run): Promise<void> {
  try {
    const code = await runStep(step)
    if (code !== 0) error(`Warning: ${step.label} failed (${step.command} exited with ${code})`)
  } catch (err) {
    error(`Warning: ${step.label} failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * Runs the steps in order. Resolves with the exit code of the first that fails, or 0. Once a step
 * with an `end` began, SIGHUP, SIGTERM and SIGINT stop the running step, no further one starts and
 * the `end` still runs. An optional step that fails only warns.
 *
 * @param runStep Runs one step and resolves with its exit code; replaced in tests.
 */
export async function runSteps(
  steps: readonly DeployStep[],
  runStep: typeof run = run,
): Promise<number> {
  const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const
  let running: Deno.ChildProcess | undefined
  let interrupted = false
  const stop = () => {
    interrupted = true
    try {
      running?.kill("SIGTERM")
    } catch {
      // It ended on its own.
    }
  }
  let end: DeployStep | undefined
  let code = 0
  try {
    for (const step of steps) {
      if (interrupted) break
      if (step.end) {
        end = step.end
        for (const signal of signals) Deno.addSignalListener(signal, stop)
      }
      log(`${step.label}...`)
      code = await runStep(step, (child) => running = child)
      if (code !== 0 && step.optional && !interrupted) {
        log(
          `Warning: ${step.label} failed (${step.command} exited with ${code}). The app runs; ` +
            `the deploy goes on.`,
        )
        code = 0
      } else if (code !== 0) {
        error(`${step.label} failed (${step.command} exited with ${code})`)
        break
      }
    }
  } finally {
    if (end) {
      await release(end, runStep)
      for (const signal of signals) Deno.removeSignalListener(signal, stop)
    }
  }
  return code || (interrupted ? 1 : 0)
}

/** The local lock file and server directory the named env file deploys to. */
async function lockPathFor(envFilePath: string) {
  let target: DeployTarget
  try {
    target = readDeployTarget(await readEnvFile(envFilePath))
  } catch (err) {
    throw new Error(describeEnvFileError(err, envFilePath), { cause: err })
  }
  const home = Deno.env.get(`HOME`)
  if (!home) {
    throw new Error(`HOME is not set, so the deploy has no place for its lock file. Set HOME.`)
  }
  return { local: deployLockPath(home, target), target }
}

/** A different commit only supersedes this one if our checkout proves both mainline links. */
async function covers(live: string, commit: string): Promise<boolean> {
  if (live === commit) return true
  for (const [from, to] of [[commit, live], [live, "refs/remotes/origin/main"]]) {
    const result = await new Deno.Command("git", {
      args: ["merge-base", "--is-ancestor", from, to],
      stdout: "null",
      stderr: "null",
    }).output()
    if (!result.success) return false
  }
  return true
}

/** Compare the running containers and live env with the last successful start under the step lock.
 * Only the commit and env digest return over SSH, both captured privately. */
function liveSnapshot(values: Record<string, string>, path: string): string {
  const profiles = (values.COMPOSE_PROFILES ?? "").split(",").map((name) => name.trim())
  const services = PRODUCT_SERVICES.filter((name) => {
    if (name === "spa") return values.SPA !== "false"
    if (name === "garage") return profiles.includes("files")
    if (name === "admin" || name === "mpa") return profiles.includes(name)
    return name !== "migrate"
  })
  const names = services.map((name) => shellQuote(`${values.PROJECT}-${name}`)).join(" ")
  const format = '{{.Id}} {{.State.Status}} {{with index .State "Health"}}{{.Status}}{{end}}'
  return [
    'test ! -e "$HOME/.local/state/issuemill/deploy-held"',
    'test ! -e "$HOME/.local/state/issuemill/deploying"',
    `envsum=$(sha256sum < ${shellQuote(`${path}/infra/envs/.env`)})`,
    `ids=$(timeout 15 ${containerProvider(values)} inspect --format '${format}' -- ${names})`,
    `test "$(printf '%s\\n' "$ids" | grep -Ec '^[0-9a-f]{64} running (healthy)?$')" = ${services.length}`,
    // Only the worker has no health check.
    `test "$(printf '%s\\n' "$ids" | grep -c ' running healthy$')" -ge ${services.length - 1}`,
    `snapshot() { printf '%s\\n' "$commit" "$envsum" "$ids"; }`,
  ].join(" && ")
}

const DeployResults = type({
  id: "string.uuid",
  completedAt: "number.integer >= 0",
  commit: COMMIT,
  digest: /^[a-f0-9]{64}$/,
  code: "0 <= number.integer <= 255",
}).array()

async function main(): Promise<void> {
  let code: number
  try {
    const options = parseDeployArgs(Deno.args)
    const { local, target } = await lockPathFor(options.envFilePath)
    const read = async (file: string) => {
      const values = await readEnvFile(file)
      if (file === options.envFilePath) {
        const current = readDeployTarget(values)
        if (current.path !== target.path || current.server !== target.server) {
          throw new Error("The deploy target changed while waiting. Run the deploy again.")
        }
      }
      return values
    }
    const resultPath = `${local}.json`
    const readResults = async () => {
      const result = await readJsonFile(denoFileSystem, resultPath, { schema: DeployResults })
      if (result.kind === "missing") return []
      return result.kind === "ok" ? result.value : undefined
    }
    const shareable = !options.allowDirty && !options.allowMissing && !options.force
    // Exclude every completion already present, even if a later writer prunes some entries.
    const before = shareable && await readResults()
    const previous = before && new Set(before.map((result) => result.id))
    const identify = async (commit?: string) => {
      if (!shareable || !commit) return
      const bytes = await Deno.readFile(options.envFilePath)
      return { commit, digest: encodeHex(await crypto.subtle.digest("SHA-256", bytes)) }
    }
    code = await withDeployLock(local, async () => {
      // Refuse invalid input before SSH, and recheck after waiting on the server.
      let build = await identify((await prepareDeploy(options, read)).commit)
      const results = shareable ? await readResults() ?? [] : []
      if (build && previous) {
        for (const result of results) {
          if (previous.has(result.id) || result.digest !== build.digest) continue
          if (await covers(result.commit, build.commit)) {
            log(`Queued deploy of ${result.commit} finished with exit code ${result.code}.`)
            return result.code
          }
        }
      }
      const deploy = async (guard: () => string) => {
        build = undefined
        const { steps, commit, values } = await prepareDeploy(options, read)
        build = await identify(commit)
        const receipt = shellQuote(`${target.path}.deploy.live`)
        const remote = (script: string) =>
          new Deno.Command("ssh", {
            args: ["-T", target.server, `${guard()} && sh -c ${shellQuote(script)}`],
            stdin: "null",
            stdout: "piped",
            stderr: "null",
          }).output()
        const clean = commit && !options.allowDirty && !options.allowMissing
        const snapshot = liveSnapshot(values, target.path)
        let probeMatch: RegExpExecArray | null = null
        let probeReason: string | undefined
        if (clean && !options.force) {
          const probe = await remote(
            `if [ -e "$HOME/.local/state/issuemill/deploy-held" ]; then echo "held"; ` +
              `elif [ -e "$HOME/.local/state/issuemill/deploying" ]; then echo "deploying"; ` +
              `elif [ ! -f ${receipt} ]; then echo "missing"; ` +
              `elif commit=$(head -c 40 < ${receipt}) && ${snapshot} && ` +
              `snapshot | cmp -s -- - ${receipt}; then printf '%s %s' "$commit" "$envsum"; ` +
              `else echo "mismatch"; fi`,
          )
          const probeText = probe.success ? new TextDecoder().decode(probe.stdout).trim() : ""
          probeMatch = /^([a-f0-9]{40}) ([a-f0-9]{64}) {2}-$/.exec(probeText)
          if (!probe.success) {
            probeReason = "could not verify the live deploy on the server"
          } else if (probeText === "held") {
            probeReason = "the engine is held by an earlier deploy"
          } else if (probeText === "deploying") {
            probeReason = "an earlier deploy did not finish cleanly"
          } else if (probeText === "missing") {
            probeReason = "no live deploy receipt on the server"
          } else if (!probeMatch) {
            probeReason = "the live receipt does not match the running containers or live .env"
          }
          if (probe.success && probeMatch && await covers(probeMatch[1], commit)) {
            build = await identify(commit)
            if (build?.digest === probeMatch[2]) {
              success(`Commit ${probeMatch[1]} is already live with this environment.`)
              return 0
            }
          }
        }
        let scope: DeployScope = { kind: "full" }
        let selectiveSince: string | undefined
        if (options.since !== undefined) {
          let fallbackReason: string | undefined
          if (options.force) fallbackReason = "--force was given"
          else if (options.allowDirty) fallbackReason = "--allow-dirty was given"
          else if (options.allowMissing) {
            fallbackReason = "--allow-missing-migrations was given"
          } else if (!commit) {
            fallbackReason = "current commit is unknown"
          } else {
            const git = gitAt(Deno.cwd())
            const resolved = await git([
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${options.since}^{commit}`,
            ]).then((out) => out.trim()).catch(() => undefined)
            if (!resolved || !COMMIT.test(resolved)) {
              fallbackReason = `--since commit ${options.since} was not found`
            } else if (probeReason) {
              fallbackReason = probeReason
            } else if (!probeMatch) {
              fallbackReason = "could not verify the live deploy on the server"
            } else if (probeMatch[1] !== resolved) {
              fallbackReason =
                `live receipt commit (${probeMatch[1].slice(0, 7)}) does not match ` +
                `--since (${resolved.slice(0, 7)})`
            } else if (build?.digest !== probeMatch[2]) {
              fallbackReason = ".env changed since the live deploy"
            } else {
              const isAncestor = await git(["merge-base", "--is-ancestor", resolved, commit])
                .then(() => true)
                .catch(() => false)
              if (!isAncestor) {
                fallbackReason = `${resolved.slice(0, 7)} is not an ancestor of ${
                  commit.slice(0, 7)
                }`
              } else {
                const affected = await affectedSince(resolved, git, commit)
                if (affected.reason) {
                  fallbackReason = affected.reason
                } else {
                  const candidate = planScopeFromTargets(affected.targets, values)
                  if (candidate.kind === "full") {
                    fallbackReason = "changes affect all images or an unmapped path"
                  } else {
                    scope = candidate
                    selectiveSince = resolved
                  }
                }
              }
            }
          }
          if (fallbackReason) {
            log(`Deploying everything: ${fallbackReason}.`)
          } else if (scope.kind === "host-only") {
            log(
              `Deploying host files only (no images affected since ${
                selectiveSince!.slice(0, 7)
              }).`,
            )
          } else if (scope.kind === "images") {
            log(
              `Deploying affected images (${scope.services.join(", ")}) since ` +
                `${selectiveSince!.slice(0, 7)}.`,
            )
          }
        }
        if (needsChangelog(values, scope)) {
          log("Writing the changelog...")
          const changelog = await new Deno.Command("deno", {
            args: ["task", "changelog"],
            stdin: "null",
            stdout: "inherit",
            stderr: "inherit",
          }).output()
          if (!changelog.success) {
            error(`Writing the changelog failed (deno exited with ${changelog.code})`)
            return changelog.code || 1
          }
        }
        const plannedSteps = scope.kind === "full"
          ? steps
          : planDeploy(values, options.envFilePath, commit, options.allowMissing, scope)
        // A failed switch can leave the old containers running with new files on disk.
        if (!(await remote(`test ! -e ${receipt} || unlink -- ${receipt}`)).success) {
          throw new Error("Could not clear the previous deploy receipt on the server.")
        }
        const result = await runSteps(plannedSteps, (step, started) => {
          const args = step.command === "ssh"
            ? [...step.args.slice(0, -1), `${guard()} && sh -c ${shellQuote(step.args.at(-1)!)}`]
            : [`--rsync-path=${guard()} && rsync`, ...step.args]
          return run({ ...step, args }, started)
        })
        if (result === 0 && clean) {
          const saved = await remote(
            `commit=${commit} && ${snapshot} && tmp=$(mktemp -- ${receipt}.XXXXXX) && ` +
              `snapshot > "$tmp" && mv -f -- "$tmp" ${receipt}`,
          )
          if (!saved.success) log("Could not record this deploy. The next deploy will rebuild.")
        }
        return result
      }
      // Include failures opening or releasing the server session. The CLI maps throws to 1.
      let exit = 1
      try {
        exit = await withServerLock(target, deploy)
        return exit
      } finally {
        if (build) {
          // An unrelated deploy may acquire the local lock ahead of a compatible waiter.
          const completedAt = Date.now()
          await atomicWriteJson(denoFileSystem, {
            path: resultPath,
            value: [
              ...results.filter((result) => result.completedAt >= completedAt - LOCAL_WAIT_MS),
              { id: uuidV7(), completedAt, ...build, code: exit },
            ],
            pid: Deno.pid,
            sequence: 0,
            write: { mode: 0o600 },
          }).catch(() => log("Could not share the deploy result. Waiters will check the server."))
        }
      }
    })
  } catch (err) {
    error(err instanceof Error ? err.message : String(err))
    Deno.exit(1)
  }
  if (code !== 0) Deno.exit(code)
  success("Deploy completed.")
}

if (import.meta.main) await main()
