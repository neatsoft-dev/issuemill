import { expect } from "@std/expect"
import { GENERATED_MAX, isGenerated, parseGenerated } from "./generated.ts"

const run = [[`deno`, `task`, `llms`]]

Deno.test(`a generated list of files, folders and deno commands is read`, () => {
  const list = { files: [`llms/`, `icons/provenance.lock`], run }
  expect(parseGenerated(JSON.stringify(list), `acme/shop`)).toEqual(list)
})

Deno.test(`a generated list with bun run commands is read`, () => {
  const list = {
    files: [`llms/`],
    run: [[`bun`, `run`, `llms`], [`bun`, `run`, `gen`, `--check`]],
  }
  expect(parseGenerated(JSON.stringify(list), `acme/shop`)).toEqual(list)
})

for (
  const [what, list] of [
    [`no files key`, { run }],
    [`an empty files list`, { files: [], run }],
    [`an empty path`, { files: [``], run }],
    [`an absolute path`, { files: [`/etc/passwd`], run }],
    [`the root alone`, { files: [`/`], run }],
    [`a parent segment`, { files: [`llms/../a.ts`], run }],
    [`a dot segment`, { files: [`./llms/`], run }],
    [`an empty segment`, { files: [`llms//a`], run }],
    [`a backslash`, { files: [`llms\\a`], run }],
    [`no run key`, { files: [`a`] }],
    [`no command`, { files: [`a`], run: [] }],
    [`an empty command`, { files: [`a`], run: [[]] }],
    [`an empty argument`, { files: [`a`], run: [[`deno`, ``]] }],
    [`a command that is not deno`, { files: [`a`], run: [[`sh`, `-c`, `true`]] }],
    [`deno by a path`, { files: [`a`], run: [[`/usr/bin/deno`, `task`, `x`]] }],
    [`bun alone`, { files: [`a`], run: [[`bun`]] }],
    [`bun run without a script`, { files: [`a`], run: [[`bun`, `run`]] }],
    [`bun install`, { files: [`a`], run: [[`bun`, `install`]] }],
    [`bun eval`, { files: [`a`], run: [[`bun`, `-e`, `1`]] }],
    [`bun by a path`, { files: [`a`], run: [[`/usr/bin/bun`, `run`, `llms`]] }],
    [`an unknown key`, { files: [`a`], run, extra: 1 }],
  ] as const
) {
  Deno.test(`a generated list with ${what} is refused, saying why`, () => {
    expect(parseGenerated(JSON.stringify(list), `acme/shop`)).toContain(
      `the generated files list in acme/shop is invalid: `,
    )
  })
}

Deno.test(`a generated list that is no JSON or too long is refused, saying why`, () => {
  expect(parseGenerated(`{`, `acme/shop`)).toBe(
    `the generated files list in acme/shop is not JSON`,
  )
  expect(parseGenerated(` `.repeat(GENERATED_MAX + 1), `acme/shop`)).toBe(
    `the generated files list in acme/shop is longer than ${GENERATED_MAX} characters`,
  )
})

Deno.test(`a path is generated when it is listed or lies under a listed folder`, () => {
  const list = { files: [`llms/`, `icons/provenance.lock`], run }
  for (const path of [`llms/a.txt`, `llms/deep/b.txt`, `icons/provenance.lock`]) {
    expect([path, isGenerated(list, path)]).toEqual([path, true])
  }
  for (const path of [`llms`, `llms.txt`, `x/llms/a`, `icons/provenance.lock.bak`, `icons/a`]) {
    expect([path, isGenerated(list, path)]).toEqual([path, false])
  }
})
