/**
 * The installation's settings every engine test runs with: importing this module sets them
 * ({@link setInstall}), so a test never reads the process environment for them.
 *
 * @module
 */
import { type Install, setInstall } from "./install.ts"

/**
 * A neutral installation: the login `acme`, its two tooling repositories, `/home/u/sync/code`
 * and a Woodpecker at `https://ci.example.com`.
 * Its days are in UTC+7 with no daylight saving, so a test sees an engine day differ from UTC's.
 */
export const TEST_INSTALL: Install = {
  owner: `acme`,
  checkouts: new Map(),
  projects: new Map(),
  toolingRepos: [`acme/dotfiles`, `acme/ringmaster`],
  codeRoot: `/home/u/sync/code`,
  memoryDir: `/home/u/sync/code/memory`,
  timeZone: `Asia/Ho_Chi_Minh`,
  ciPendingRepoLimit: 6,
  woodpeckerUrl: `https://ci.example.com`,
  issuemillRepo: `spy4x/issuemill`,
  issuemillRepoSet: false,
}

setInstall(TEST_INSTALL)
