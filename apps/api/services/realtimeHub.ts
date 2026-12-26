import { type Actor, GuestReminderKind } from "@domain/identity"
import { RealtimeRequestError } from "@spy4x/realtime"
import { guestRefusal } from "../middlewares/guest-limits.ts"
import { createOperationRateLimits } from "../middlewares/operation-rate-limits.ts"
import { createRedisRateLimitStore } from "@spy4x/server/kv"
import type { Operations } from "@spy4x/realtime/operations"
import { groupOperationsOnBuses } from "../features/groups/operations.ts"
import { engineOperationsOnBuses } from "../features/engine/operations.ts"
import { onboardingOperationsOnBuses } from "../features/onboarding/operations.ts"
import { preferencesOperationsOnBuses } from "../features/preferences/operations.ts"
import { profileOperationsOnBuses } from "../features/profile/operations.ts"
import { pushOperationsOnBuses } from "../features/push/operations.ts"
import { pictureOperationsOnBuses } from "../features/profile/picture.ts"
import { createNotesOperations } from "../features/notes/switch.ts"
import { signIn } from "./auth.ts"
import { kv } from "./cache.ts"
import { commandBus } from "./commandBus.ts"
import { config } from "./config.ts"
import { db } from "./db.ts"
import { keptPages } from "./engine-pages.ts"
import { groupListCursor } from "./group-list-cursor.ts"
import { log } from "./log.ts"
import { noteListCursor } from "./note-list-cursor.ts"
import { queryBus } from "./queryBus.ts"
import { Realtime } from "./realtime.ts"

/** The per-person budget both adapters spend from; they `identify` each call's caller. */
export const operationRateLimits = createOperationRateLimits({
  budget: config.operationBudget,
  store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
  onStoreError: (error) => log("error: operation rate limit store failed and was let pass", error),
})

/** What every feature's operations dispatch through. */
const buses = { commandBus, queryBus }

/**
 * Everything the API can be asked to do by name (`note.create`). Each aggregate lists its own
 * operations once, and two adapters serve this one table: the socket ({@link realtime}) and
 * `POST /api/call/<name>` (`routes/call.ts`). Every call spends the caller's operation budget.
 */
export const operations: Operations<Actor> = operationRateLimits.limit({
  ...groupOperationsOnBuses({ ...buses, cursor: groupListCursor }),
  ...profileOperationsOnBuses(buses),
  ...onboardingOperationsOnBuses(buses),
  ...engineOperationsOnBuses({ commandBus, keptPages }),
  ...preferencesOperationsOnBuses(buses),
  ...pushOperationsOnBuses({
    ...buses,
    // A guest needs a sign-in method first, on the socket as over REST.
    beforeRegister: async (userId) => {
      if (await db.guests.isGuest(userId)) {
        const { error } = guestRefusal("push")
        throw new RealtimeRequestError(error.code, error.message, error.details, error)
      }
    },
  }),
  // Off with NOTES=false: none, so their names are refused as unknown operations.
  ...createNotesOperations(config.notes, {
    ...buses,
    cursor: noteListCursor,
    // A guest's first note gets the reminder to keep it; sent once, and only to guests.
    noteCreated: (userId) => signIn.guests.remind(userId, GuestReminderKind.FirstNote),
  }),
  ...pictureOperationsOnBuses(buses),
})

/** The API's one realtime socket service; see {@link Realtime}. */
export const realtime = new Realtime({
  entitledSession: (sessionId) => signIn.entitledSession(sessionId),
  memberUserIds: (groupId) => db.group.listMemberUserIds(groupId),
  operations,
  identify: operationRateLimits.identify,
  log,
})
