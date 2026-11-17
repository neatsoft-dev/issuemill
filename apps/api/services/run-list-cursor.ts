import { createRunListCursor } from "@server/engine-overview/run-list-cursor.ts"
import { config } from "./config.ts"

/** Signs the paging cursors of the Runs page. */
export const runListCursor = await createRunListCursor(config.authCookieSecret)
