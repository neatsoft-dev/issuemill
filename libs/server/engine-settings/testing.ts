/**
 * The installation's settings every engine test runs with: importing this module sets them
 * ({@link setInstall}), so a test never reads the process environment for them.
 *
 * @module
 */
import { type Install, setInstall } from "./install.ts"

/** A neutral installation: the login `acme`, its two tooling repositories and `/home/u/sync/code`. */
export const TEST_INSTALL: Install = {
  owner: `acme`,
  toolingRepos: [`acme/dotfiles`, `acme/ringmaster`],
  codeRoot: `/home/u/sync/code`,
  memoryDir: `/home/u/sync/code/memory`,
}

setInstall(TEST_INSTALL)
