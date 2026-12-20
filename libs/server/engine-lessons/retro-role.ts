/**
 * The retro run's database role (docs/engine-lessons.md, "engine:retro"): `engine:retro` sets it
 * up before each retro, and `engine:retro-sql` connects as it.
 *
 * @module
 */
import type postgres from "postgres"

/** The role the retro run reads the database as: it may read every table in `public` and write none. */
export const RETRO_ROLE = `engine_retro`

/**
 * The errors of a `CREATE ROLE` that lost to the same role: `duplicate_object`, or
 * `unique_violation` when another start created it at the same moment.
 */
const CREATED = [`42710`, `23505`]

/**
 * Sets up {@link RETRO_ROLE} in one transaction on the engine's `sql`: creates it when missing,
 * takes back every attribute a role made by hand may have (superuser, password and the rest),
 * every setting saved for it and every role granted to it, grants it SELECT on every table and
 * view in `public` (rerun daily, so a new table is covered), revokes PUBLIC's EXECUTE on the
 * functions that create a large object in this database and PUBLIC's CONNECT on every other
 * database the role could still connect to. Not a
 * migration, since a role belongs to the whole server. Throws when another database still lets
 * the role connect, so the retro fails closed. Needs a superuser, as the engine's `DB_USER` is.
 */
export async function ensureRetroRole(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    const role = tx(RETRO_ROLE)
    const [found] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${RETRO_ROLE}`
    if (!found) {
      await tx.savepoint((point) => point`CREATE ROLE ${role} LOGIN`).catch((error) => {
        if (!CREATED.includes(error.code)) throw error
      })
    }
    await tx`ALTER ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
      NOBYPASSRLS NOINHERIT PASSWORD NULL`
    await tx`ALTER ROLE ${role} RESET ALL`
    const saved = await tx<{ name: string }[]>`
      SELECT d.datname AS name FROM pg_db_role_setting s
      JOIN pg_database d ON d.oid = s.setdatabase
      WHERE s.setrole = (SELECT oid FROM pg_roles WHERE rolname = ${RETRO_ROLE})`
    for (const { name } of saved) await tx`ALTER ROLE ${role} IN DATABASE ${tx(name)} RESET ALL`
    const memberships = await tx<{ granted: string; grantor: string }[]>`
      SELECT r.rolname AS granted, g.rolname AS grantor FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles g ON g.oid = m.grantor
      WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = ${RETRO_ROLE})`
    for (const { granted, grantor } of memberships) {
      await tx`REVOKE ${tx(granted)} FROM ${role} GRANTED BY ${tx(grantor)}`
    }
    await tx`GRANT USAGE ON SCHEMA public TO ${role}`
    await tx`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`
    // A large object is data no table grant covers: without these, the role could create one.
    // Writing to one it does not own needs a grant the role never gets.
    await tx`REVOKE EXECUTE ON FUNCTION lo_create(oid), lo_creat(integer),
      lo_from_bytea(oid, bytea) FROM PUBLIC`
    const others = () =>
      tx<{ name: string }[]>`
        SELECT datname AS name FROM pg_database
        WHERE datallowconn AND datname <> current_database()
          AND has_database_privilege(${RETRO_ROLE}, oid, 'CONNECT')`
    for (const { name } of await others()) {
      await tx`REVOKE CONNECT ON DATABASE ${tx(name)} FROM PUBLIC`
    }
    const left = (await others()).map(({ name }) => name)
    if (left.length > 0) {
      throw new Error(`the role ${RETRO_ROLE} may still connect to ${left.join(`, `)}`)
    }
  })
}
