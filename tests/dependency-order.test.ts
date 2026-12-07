/// <reference lib="deno.ns" />
/**
 * The engine's dependency lists keep their members in alphabetical order, so two pull requests
 * that each add a member add it at different lines and do not conflict. Each list is read from its
 * source, from its opening line to the first line that is only `}`: a member is a line indented by
 * two spaces that starts with a name, optionally after `readonly` and followed by type parameters
 * (`<T>`), then `(`, `:` or `?`; a shorthand property (`name,`); or a quoted key, read as its text.
 * Its JSDoc and the lines of a long signature are indented further, or start with `/`, `*`, `)`,
 * `]` or `}`. Any other two-space line, such as a spread (`...rest,`), fails the check, so a
 * member is never skipped silently.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"

const ROOT = fromFileUrl(new URL("../", import.meta.url))

/** Each list whose members stay sorted: its opening line and the file that declares it. */
const LISTS = [
  {
    opening: `export interface EngineDeps {`,
    file: `libs/server/engine-runs/lifecycle.ts`,
  },
  {
    opening: `export interface EngineHandlerDependencies {`,
    file: `apps/api/features/engine/handlers.ts`,
  },
  {
    opening: `export interface EngineOperationDependencies {`,
    file: `apps/api/features/engine/operations.ts`,
  },
  {
    opening: `export const engineDependencies: EngineHandlerDependencies = {`,
    file: `apps/api/cqrs/engine-dependencies.ts`,
  },
]

const MEMBER = /^ {2}(?:readonly )?(\w+)\??(?:<.*?>)?[(:]/
const SHORTHAND = /^ {2}(\w+),?$/
const QUOTED = /^ {2}(["'])(.+?)\1\??:/
/** A two-space line that is no member: a comment or the close of a long signature or value. */
const NOT_MEMBER = /^ {2}[/*)\]}]/

/**
 * The member names of the list opened by line `opening` in `source`, in source order. Throws on a
 * two-space-indented line it cannot read, such as a spread, so no member is skipped silently.
 */
function listMembers(source: string, opening: string): string[] {
  const lines = source.split(`\n`)
  const start = lines.indexOf(opening)
  if (start === -1) throw new Error(`no "${opening}" line`)
  const members: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line === `}`) return members
    if (!/^ {2}\S/.test(line) || NOT_MEMBER.test(line)) continue
    const member = MEMBER.exec(line) ?? SHORTHAND.exec(line)
    const quoted = QUOTED.exec(line)
    if (member) members.push(member[1])
    else if (quoted) members.push(quoted[2])
    else throw new Error(`"${opening}" has a line that is no member it can read: ${line}`)
  }
  throw new Error(`"${opening}" has no closing "}" line`)
}

Deno.test(`listMembers reads members past JSDoc and multi-line signatures`, () => {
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
  expect(listMembers(source, `export interface Sample {`)).toEqual([`a`, `b`, `c`])
})

Deno.test(`listMembers reads generic methods and readonly members`, () => {
  const source = [
    `export interface Sample {`,
    `  a<T>(value: T): T`,
    `  b<K extends Array<string>>(keys: K): void`,
    `  readonly c: string`,
    `  readonly d?: number`,
    `}`,
  ].join(`\n`)
  expect(listMembers(source, `export interface Sample {`)).toEqual([`a`, `b`, `c`, `d`])
})

Deno.test(`listMembers reads an object literal's properties`, () => {
  const source = [
    `export const sample: Sample = {`,
    `  a: (x) => x,`,
    `  b: (x, y) =>`,
    `    join(x, y),`,
    `  c: async (x) => await x,`,
    `}`,
  ].join(`\n`)
  expect(listMembers(source, `export const sample: Sample = {`)).toEqual([`a`, `b`, `c`])
})

Deno.test(`listMembers reads shorthand properties`, () => {
  const source = [`export const sample: Sample = {`, `  b,`, `  a: x,`, `  c`, `}`].join(`\n`)
  expect(listMembers(source, `export const sample: Sample = {`)).toEqual([`b`, `a`, `c`])
})

Deno.test(`listMembers reads a quoted key's text`, () => {
  const source = [
    `export const sample: Sample = {`,
    `  "b-c": x,`,
    `  'a': y,`,
    `}`,
  ].join(`\n`)
  expect(listMembers(source, `export const sample: Sample = {`)).toEqual([`b-c`, `a`])
})

Deno.test(`listMembers throws on a spread, which cannot be sorted`, () => {
  const source = [`export const sample: Sample = {`, `  a: x,`, `  ...rest,`, `}`].join(`\n`)
  expect(() => listMembers(source, `export const sample: Sample = {`)).toThrow(`  ...rest,`)
})

for (const { opening, file } of LISTS) {
  Deno.test(`${opening} keeps its members in alphabetical order`, async () => {
    const members = listMembers(await Deno.readTextFile(`${ROOT}${file}`), opening)
    // A list the parser read nothing from would pass silently.
    expect(members.length).toBeGreaterThan(10)
    expect(members).toEqual(members.toSorted())
  })
}
