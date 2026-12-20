/**
 * The engine's machine names in one place: the repository, the folders under `HOME` and the
 * systemd units. The permission flags and unit names are fixed at launch across separate
 * processes, so they change together, here. The `OLD_` names are the ones before the cutover to
 * Issuemill (`infra/scripts/engine-cutover.ts`), which moves a live engine from them and back.
 * It has no imports, so `libs/ui/brand.ts` stays loadable by the Vite config and Playwright.
 *
 * @module
 */

/** This repository's slug on GitHub. */
export const REPO = `spy4x/issuemill`

/** The slug before the rename to Issuemill; GitHub redirects it to {@link REPO}. */
export const OLD_REPO = `spy4x/ringmaster`

/** Whether `slug` names this repository under either name, in any case, as GitHub matches it. */
export function isRepo(slug: string): boolean {
  const lower = slug.toLowerCase()
  return lower === REPO || lower === OLD_REPO
}

/** What `git remote get-url origin` may print for this repository, over SSH or HTTPS. */
const ORIGIN_URL =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)(?:spy4x\/ringmaster|spy4x\/issuemill)(?:\.git)?$/

/** Whether `url`, as `git remote get-url origin` prints it, is this repository under either name. */
export function isRepoOrigin(url: string): boolean {
  return ORIGIN_URL.test(url)
}

/** The deployed engine's folder in `~/apps`. */
export const APP_DIR = `issuemill`

/** The deployed engine's folder before the cutover, and its state, data and config folders' name. */
export const OLD_APP_DIR = `ringmaster-next`

/** The engine's state folder, relative to `HOME`: runs, pins, the deploy marker. */
export const STATE_DIR = `.local/state/${APP_DIR}`

/** The engine's data folder, relative to `HOME`: the engine update's own clone. */
export const SHARE_DIR = `.local/share/${APP_DIR}`

/** Where run folders go by default, relative to `HOME`. */
export const RUNS_DIR = `${STATE_DIR}/runs`

/**
 * The main checkout's folder in `ENGINE_CODE_ROOT`, where sessions work: the repository's new name.
 * The project registry's row still names `spy4x/ringmaster` (spy4x/issuemill#1143 maps the old
 * slug, no table-wide rename), so the checkout and the project name differ.
 */
export const CHECKOUT_DIR = `issuemill`

/** The main checkout's folder before the move to {@link CHECKOUT_DIR}. */
export const OLD_CHECKOUT_DIR = `ringmaster`

/** Where `env:decrypt` (`@spy4x/server/env-age64`) reads the age key, inside a checkout. */
export const AGE_KEY = `.age/key.txt`

/** The prefix of every systemd user unit of the engine. */
export const UNIT_PREFIX = `issuemill`

/** The prefix of every systemd user unit of the engine before the cutover. */
export const OLD_UNIT_PREFIX = `ringmaster-next`

/** The transient unit of run `id`. */
export const runUnit = (id: string) => `${UNIT_PREFIX}-run-${id}.service`

/** An engine service unit: `dispatcher`, `chat`, `update` and the others. */
export const engineUnit = (name: string) => `${UNIT_PREFIX}-engine-${name}.service`
