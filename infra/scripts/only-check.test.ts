import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { focusedLines } from "./only-check.ts"

// Built from parts, so this file never holds a focused test the check would report.
const ONLY = `.only`
const ONLY_OPTION = [`only`, `true`].join(`: `)

Deno.test(`finds each focused test with its line`, () => {
  const source = [
    `import { describe, it } from "@std/testing/bdd"`,
    `describe${ONLY}("store", () => {`,
    `  it${ONLY}("saves", () => {})`,
    `  test${ONLY} ("playwright", () => {})`,
    `})`,
    `Deno.test${ONLY}("deno", () => {})`,
    `test.describe${ONLY}("group", () => {})`,
    `Deno.test({ name: "x", ${ONLY_OPTION}, fn() {} })`,
  ].join(`\n`)
  expect(focusedLines(source)).toEqual([2, 3, 4, 6, 7, 8])
})

/** Runs the check as `deno task only:check` does, in a temp git repo tracking `files`. */
async function runCheck(files: Record<string, string>) {
  const dir = await Deno.makeTempDir()
  try {
    const git = (...args: string[]) => new Deno.Command(`git`, { args, cwd: dir }).output()
    await git(`init`, `-q`)
    for (const [path, text] of Object.entries(files)) {
      await Deno.writeTextFile(`${dir}/${path}`, text)
    }
    await git(`add`, `.`)
    const { code, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [`run`, `--no-config`, `--allow-read`, `--allow-run=git`, SCRIPT],
      cwd: dir,
    }).output()
    return { code, stderr: new TextDecoder().decode(stderr) }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const SCRIPT = fromFileUrl(new URL(`./only-check.ts`, import.meta.url))

Deno.test(`the check fails and names the file and line of a tracked focused test`, async () => {
  const { code, stderr } = await runCheck({
    "store.test.ts": [`import { it } from "@std/testing/bdd"`, `it${ONLY}("saves", () => {})`]
      .join(`\n`),
  })
  expect(stderr).toContain(`  store.test.ts:2`)
  expect(code).toBe(1)
})

Deno.test(`the check passes on a repo with no focused test`, async () => {
  const { code, stderr } = await runCheck({ "store.test.ts": `it("saves", () => {})` })
  expect(stderr).toBe(``)
  expect(code).toBe(0)
})

Deno.test(`ignores only in prose, names and other options`, () => {
  const source = [
    `// Mark it${ONLY} for the run, then remove it.`,
    `const onlyActive = items.filter((item) => item.active)`,
    `expect(line).toMatchObject({ only: \`new\` })`,
    `Deno.test({ name: "x", only: false, fn() {} })`,
    `const commitOnly = (x) => x`,
  ].join(`\n`)
  expect(focusedLines(source)).toEqual([])
})

// Lives here because this file's test group may run `deno`.
Deno.test(`a lone file with no lib reference type-checks with Deno and ES2024 APIs`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    const file = `${dir}/lone.ts`
    await Deno.writeTextFile(
      file,
      `export const all = await Array.fromAsync([Deno.env.get(\`HOME\`)])\n`,
    )
    const config = fromFileUrl(new URL(`../../deno.jsonc`, import.meta.url))
    const { code, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [`check`, `--config`, config, file],
    }).output()
    expect(new TextDecoder().decode(stderr)).not.toContain(`error`)
    expect(code).toBe(0)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})
