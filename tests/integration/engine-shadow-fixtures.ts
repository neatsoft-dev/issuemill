/**
 * A schema of its own with every migration, for the engine overview's bounded-read integration
 * tests. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails
 * when they are missing rather than skipping.
 *
 * @module
 */
import { migratedSchema } from "./migrated-schema.ts"

export const { withSchema: withEngineSchema } = migratedSchema({ max: 2 })
