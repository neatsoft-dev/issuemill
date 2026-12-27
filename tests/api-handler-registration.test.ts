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

/** Registrations that do not get `create<Name>Handler`, and what each gets instead. */
const HANDLERS: Record<string, string> = {
  UserProfileGetQuery: `userProfileGetHandler`,
  GroupTransferCommand: `wireGroupTransferHandler`,
  GroupInvitationCreateCommand: `createInvitationCreateHandler`,
  GroupInvitationRevokeCommand: `createInvitationRevokeHandler`,
  GroupInvitationAcceptCommand: `createInvitationAcceptHandler`,
  GroupInvitationDeclineCommand: `createInvitationDeclineHandler`,
  GroupInvitationsQuery: `createInvitationListHandler`,
}

/**
 * The shared dependencies constant in `apps/api/cqrs/` that a feature's factories are called with,
 * by the class names of that feature. The first match counts.
 */
const DEPENDENCIES: [RegExp, string][] = [
  [/^Engine/, `engineDependencies`],
  [/^Billing/, `billingDependencies`],
  [/^PersonalBilling/, `personalBillingDependencies`],
  [/^Feedback/, `feedbackDependencies`],
  [/^Picture/, `pictureDependencies`],
  [/^Import/, `importDependencies`],
  [/^Tag/, `tagDependencies`],
  [/^Attachment/, `attachmentDependencies`],
  [/^Group(Export|Import|ImportCheck)(Command|Query)$/, `groupFileDependencies`],
  [/^(GroupInvitation|InvitationPreview|MyInvitations)/, `invitationDependencies`],
  [/^Note\w*Widget/, `noteWidgetDependencies`],
  [/^Note/, `noteDependencies`],
]

/** The text between the `(` at `open` and its `)`, without a trailing comma. */
function argumentsAt(source: string, open: number): string {
  let depth = 0
  let end = open
  do {
    if (source[end] === `(`) depth++
    else if (source[end] === `)`) depth--
    end++
  } while (depth > 0 && end < source.length)
  return source.slice(open + 1, end - 1).trim().replace(/,$/, ``)
}

/**
 * Each registration in `+init.ts`: the class, the name of the handler or factory it gets, and what
 * that factory is called with (empty for a ready-made handler).
 */
async function registrations(): Promise<{ name: string; handler: string; args: string }[]> {
  const init = await Deno.readTextFile(new URL(`apps/api/cqrs/+init.ts`, root))
  const found = [...init.matchAll(/^\s*(?:command|query)Bus\.register\(\s*(\w+),\s*(\w+)/gm)]
  // A registration written in a shape the pattern misses would go unchecked.
  expect(found.length).toBe(init.match(/^\s*(?:command|query)Bus\.register\(/gm)?.length)
  expect(found.length).toBeGreaterThanOrEqual(90)
  return found.map((match) => {
    const [text, name, handler] = match
    const open = match.index + text.length
    return { name, handler, args: init[open] === `(` ? argumentsAt(init, open) : `` }
  })
}

Deno.test("every command and query the API dispatches has a registered handler", async () => {
  const dispatched = new Set<string>()
  for (const path of await sourceFiles(root, `apps/api`)) {
    if (/\.test\.tsx?$|\/_testing\//.test(path)) continue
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
    const expected = HANDLERS[name] ?? `create${stem}Handler`
    return handler === expected ? [] : [
      `apps/api/cqrs/+init.ts registers ${name} with ${handler}: use ${expected}, ` +
      `or add the handler's name to HANDLERS in this test.`,
    ]
  })
  expect(faults).toEqual([])
})

Deno.test("every registration gets its own feature's shared dependencies", async () => {
  const faults = (await registrations()).flatMap(({ name, handler, args }) => {
    // The one exemption: search builds its dependencies inline, to add its rate limit.
    if (name === `NoteSearchQuery`) return []
    const expected = DEPENDENCIES.find(([names]) => names.test(name))?.[1]
    const call = args ? `${handler}(${args})` : handler
    const got = `apps/api/cqrs/+init.ts registers ${name} with ${call}`
    if (expected) return args === expected ? [] : [`${got}: pass it ${expected} and nothing else.`]
    return /\w+Dependencies\b/.test(args)
      ? [`${got}: add its feature and constant to DEPENDENCIES in this test.`]
      : []
  })
  expect(faults).toEqual([])
})
