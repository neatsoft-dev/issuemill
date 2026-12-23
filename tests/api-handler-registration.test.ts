/**
 * Every command and query the API dispatches has its own handler on the bus. Importing
 * `apps/api/cqrs/+init.ts` needs a real database, so this reads its source. The compiler cannot
 * catch either mistake: a bus finds a missing handler only when the command runs, and two commands
 * with the same data accept each other's handler.
 */

import { expect } from "@std/expect"
import { sourceFiles } from "./source-files.ts"

const root = new URL(`../`, import.meta.url)

/** Classes dispatched under an import alias, by that alias. */
const ALIASES: Record<string, string> = {
  ListQuery: `NotificationListQuery`,
}

/** Handlers not named after their class; every other one is `create<Name>Handler`. */
const HANDLERS: Record<string, string> = {
  GroupTransferCommand: `wireGroupTransferHandler`,
  GroupInvitationCreateCommand: `createInvitationCreateHandler`,
  GroupInvitationRevokeCommand: `createInvitationRevokeHandler`,
  GroupInvitationAcceptCommand: `createInvitationAcceptHandler`,
  GroupInvitationDeclineCommand: `createInvitationDeclineHandler`,
  GroupInvitationsQuery: `createInvitationListHandler`,
}

/** Each registration in `+init.ts`: the class and the name of the handler or factory it gets. */
async function registrations(): Promise<{ name: string; handler: string }[]> {
  const init = await Deno.readTextFile(new URL(`apps/api/cqrs/+init.ts`, root))
  const found = [...init.matchAll(/^\s*(?:command|query)Bus\.register\(\s*(\w+),\s*(\w+)/gm)]
  // A registration written in a shape the pattern misses would go unchecked.
  expect(found.length).toBe(init.match(/^\s*(?:command|query)Bus\.register\(/gm)?.length)
  expect(found.length).toBeGreaterThanOrEqual(90)
  return found.map(([, name, handler]) => ({ name, handler }))
}

Deno.test("every command and query the API dispatches has a registered handler", async () => {
  const dispatched = new Set<string>()
  for (const path of await sourceFiles(root, `apps/api`)) {
    if (/\.test\.tsx?$/.test(path)) continue
    const source = await Deno.readTextFile(path)
    for (const [, name] of source.matchAll(/\bnew (\w+(?:Command|Query))\(/g)) {
      dispatched.add(ALIASES[name] ?? name)
    }
  }
  expect(dispatched.size).toBeGreaterThanOrEqual(90)

  const registered = new Set((await registrations()).map(({ name }) => name))
  const faults = [...dispatched].filter((name) => !registered.has(name)).map((name) =>
    `The API dispatches ${name}, which has no handler: register it in apps/api/cqrs/+init.ts.`
  )
  expect(faults).toEqual([])
})

Deno.test("every registration gives a command or query its own handler", async () => {
  const faults = (await registrations()).flatMap(({ name, handler }) => {
    const stem = name.replace(/(Command|Query)$/, ``)
    // A handler that is imported ready-made (the engine's) has no `create` in its name.
    const expected = HANDLERS[name]
      ? [HANDLERS[name]]
      : [`create${stem}Handler`, `${stem[0].toLowerCase()}${stem.slice(1)}Handler`]
    return expected.includes(handler) ? [] : [
      `apps/api/cqrs/+init.ts registers ${name} with ${handler}: use ${expected.join(` or `)}, ` +
      `or add the handler's name to HANDLERS in this test.`,
    ]
  })
  expect(faults).toEqual([])
})
