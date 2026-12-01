/// <reference lib="deno.ns" />
/**
 * The engine's dependency interfaces keep their members in alphabetical order, so two pull requests
 * that each add a member add it at different lines and do not conflict. Each interface is read
 * from its source: a member is a line indented by two spaces that starts with a name followed by
 * `(`, `:` or `?`; its JSDoc and the lines of a long signature are indented further.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"

const ROOT = fromFileUrl(new URL("../", import.meta.url))

/** Each interface whose members stay sorted, and the file that declares it. */
const INTERFACES = [
  { name: `EngineDeps`, file: `libs/server/engine-runs/lifecycle.ts` },
  { name: `EngineHandlerDependencies`, file: `apps/api/features/engine/handlers.ts` },
]

/** The member names of interface `name` in `source`, in source order; throws when it is absent. */
function interfaceMembers(source: string, name: string): string[] {
  const lines = source.split(`\n`)
  const start = lines.indexOf(`export interface ${name} {`)
  if (start === -1) throw new Error(`no "export interface ${name} {" line`)
  const members: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line === `}`) return members
    const member = /^ {2}(\w+)\??[(:]/.exec(line)
    if (member) members.push(member[1])
  }
  throw new Error(`interface ${name} has no closing "}" line`)
}

Deno.test(`interfaceMembers reads members past JSDoc and multi-line signatures`, () => {
  const source = [
    `export interface Sample {`,
    `  /** A comment. */`,
    `  a: string`,
    `  /**`,
    `   * notMember: a comment line`,
    `   */`,
    `  b(`,
    `    nested: string,`,
    `  ): void`,
    `  c?: () => Date`,
    `}`,
  ].join(`\n`)
  expect(interfaceMembers(source, `Sample`)).toEqual([`a`, `b`, `c`])
})

for (const { name, file } of INTERFACES) {
  Deno.test(`${name}'s members are in alphabetical order`, async () => {
    const members = interfaceMembers(await Deno.readTextFile(`${ROOT}${file}`), name)
    // An interface the parser read nothing from would pass silently.
    expect(members.length).toBeGreaterThan(10)
    expect(members).toEqual(members.toSorted())
  })
}
