/**
 * The engine mirror public surface. Callers outside this module import from here, except test
 * fixtures in `testing/` which stay out of production imports.
 *
 * @module
 */
export { compareTables, compareViews, ENGINE_VIEWS } from "./compare.ts"
export { MIRROR_LOCK, mirrorEngine, type TableReport } from "./mirror.ts"
export { OLD_ENGINE_TABLES } from "./tables.ts"
