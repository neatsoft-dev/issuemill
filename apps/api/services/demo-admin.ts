import { AuthAuditEventType, UserRole } from "@domain/identity"
import { PUBLIC_DEMO_ADMIN } from "@server/auth/demo-accounts.ts"
import { PASSWORD_METHOD } from "@spy4x/server/auth/password"
import type { Sql } from "@spy4x/server/db"
import type { AppDbBase } from "./db-base.ts"

/**
 * On the public demo: whether `userId` gets the limits of {@link PUBLIC_DEMO_ADMIN}. A user who no
 * longer exists gets them too: the nightly wipe can remove the shared account between a request's
 * sign-in check and this one, and that request must not go on as an unlimited administrator's.
 */
export async function isRestrictedInDemo(sql: Sql, userId: number): Promise<boolean> {
  const [row] = await sql<{ restricted: boolean }[]>`
    SELECT NOT EXISTS (SELECT 1 FROM users WHERE id = ${userId}) OR EXISTS (
      SELECT 1 FROM auth_keys
      WHERE user_id = ${userId} AND method = ${PASSWORD_METHOD}
        AND subject = ${PUBLIC_DEMO_ADMIN.email}
    ) AS "restricted"
  `
  return row.restricted
}

/**
 * Takes the public demo's administrator ({@link PUBLIC_DEMO_ADMIN}) out of use on a database whose
 * demo is off: its password is published, so it must not stay an account that works. It loses its
 * role, is blocked, and every session and push device of it ends. The API runs this at every
 * start with the demo off; a missing or already retired account changes nothing.
 */
export async function retirePublicDemoAdmin(db: AppDbBase): Promise<void> {
  const key = await db.authStore.findKey(PASSWORD_METHOD, PUBLIC_DEMO_ADMIN.email)
  if (!key) return
  const { userId } = key
  await db.begin(async (tx) => {
    // Locked, so of two API processes starting at once the second finds it retired.
    const account = await tx.admin.lockTarget(userId)
    if (!account || (account.blocked && account.role === UserRole.VIEWER)) return
    await tx.admin.setRole(userId, UserRole.VIEWER)
    await tx.admin.setBlocked(userId, new Date())
    await tx.sessionStore.signOutUser(userId, null)
    await tx.pushTokens.removeAllOf(userId)
    await tx.authAudit.insert({
      userId,
      eventType: AuthAuditEventType.USER_BLOCKED,
      identifier: `demo-mode-off`,
      ip: null,
      userAgent: null,
    })
  })
}
