/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  BEGIN,
  END,
  type FactsDeps,
  main,
  MAX_LINES,
  parseFacts,
  replaceBlock,
  splitCommand,
  trimOutput,
} from "./facts.ts"

/** `engine:facts` (`facts.ts`) with `gh`, `git`, the fact commands and the scan all faked. */

const HEAD = `a`.repeat(40)
const TREE = `/work/tree`
const FILE = `/work/facts.txt`

/** A process that exited with `code`. */
function ran(stdout: string, code = 0, stderr = ``): RunCommandResult {
  return { success: code === 0, code, stdout, stderr }
}

interface World {
  deps: FactsDeps
  calls: { argv: string[]; cwd?: string }[]
  /** The body each `gh pr edit` wrote. */
  written: string[]
}

/** A fake machine: a PR by `author` at `head` with `body`, and the fact commands' answers. */
function world(options: {
  facts?: string
  author?: string
  head?: string
  worktreeHead?: string
  body?: string
  bodyLater?: string
  dirty?: string
  tracked?: boolean
  facts_out?: Record<string, RunCommandResult>
  flagged?: string[]
} = {}): World {
  const calls: World[`calls`] = []
  const written: string[] = []
  const files = new Map<string, string>()
  let views = 0
  const pull = (body: string) =>
    ran(JSON.stringify({
      author: { login: options.author ?? `spy4x` },
      headRefOid: options.head ?? HEAD,
      body,
    }))
  const deps: FactsDeps = {
    cwd: TREE,
    readText: (path) => {
      expect(path).toBe(FILE)
      return Promise.resolve(options.facts ?? `count: grep -c x a.ts\n`)
    },
    writeTemp: (text) => {
      const path = `/tmp/body-${files.size}.md`
      files.set(path, text)
      return Promise.resolve(path)
    },
    remove: (path) => {
      files.delete(path)
      return Promise.resolve()
    },
    scan: (text) =>
      Promise.resolve(!(options.flagged ?? []).some((name) => text.includes(`**${name}**`))),
    exec: (argv, { cwd }) => {
      calls.push({ argv, cwd })
      const line = argv.join(` `)
      if (line.startsWith(`git -C ${TREE} ls-files`)) {
        return Promise.resolve(ran(``, options.tracked ? 0 : 1))
      }
      if (line.startsWith(`gh repo view`)) return Promise.resolve(ran(`spy4x/ringmaster\n`))
      if (line.startsWith(`gh pr view 7 --repo spy4x/ringmaster`)) {
        views++
        const body = options.body ?? `<!-- agent -->\n\nIntro.\n`
        return Promise.resolve(pull(views > 1 ? options.bodyLater ?? body : body))
      }
      if (line === `git -C ${TREE} rev-parse HEAD`) {
        return Promise.resolve(ran(`${options.worktreeHead ?? HEAD}\n`))
      }
      if (line.startsWith(`git -C ${TREE} status`)) return Promise.resolve(ran(options.dirty ?? ``))
      if (line.startsWith(`gh pr edit 7 --repo spy4x/ringmaster --body-file `)) {
        written.push(files.get(argv.at(-1)!)!)
        return Promise.resolve(ran(``))
      }
      const out = options.facts_out?.[line]
      if (out) return Promise.resolve(out)
      return Promise.resolve(ran(`3\n`))
    },
  }
  return { deps, calls, written }
}

Deno.test(`a facts file is one name and command per line, skipping blanks and comments`, () => {
  const facts = parseFacts(
    `# the lead's facts\n\ncount: grep -c "a b" x.ts\nhead: git log -1 --format=%H\n`,
  )
  expect(facts).toEqual([
    { name: `count`, command: `grep -c "a b" x.ts`, argv: [`grep`, `-c`, `a b`, `x.ts`] },
    { name: `head`, command: `git log -1 --format=%H`, argv: [`git`, `log`, `-1`, `--format=%H`] },
  ])
  expect(() => parseFacts(`no colon here`)).toThrow(`line 1: expected "name: command"`)
  expect(() => parseFacts(`# only a comment\n`)).toThrow(`the facts file holds no facts`)
  expect(() => parseFacts(`a: x\nb: grep 'open`)).toThrow(`line 2: unclosed ' quote`)
})

Deno.test(`a command is split without a shell, and shell syntax outside quotes is refused`, () => {
  expect(splitCommand(`bash -c 'grep -n x a.ts | head -3'`)).toEqual([
    `bash`,
    `-c`,
    `grep -n x a.ts | head -3`,
  ])
  expect(splitCommand(`echo "say \\"hi\\"" a\\ b ''`)).toEqual([`echo`, `say "hi"`, `a b`, ``])
  expect(() => splitCommand(`grep x a.ts | head`)).toThrow(`unquoted |`)
  expect(() => splitCommand(`echo $HOME`)).toThrow(`unquoted $`)
  expect(() => splitCommand(`ls; rm x`)).toThrow(`unquoted ;`)
})

Deno.test(`the first run appends the block and keeps the body before it byte for byte`, () => {
  const body = `<!-- agent -->\r\n\nIntro  \n`
  const next = replaceBlock(body, `${BEGIN}\nnew\n${END}`)
  expect(next.startsWith(body)).toBe(true)
  expect(next).toBe(`${body}\n${BEGIN}\nnew\n${END}\n`)
  expect(replaceBlock(`no newline`, `B`)).toBe(`no newline\n\nB\n`)
})

Deno.test(`a later run replaces only the text between the markers`, () => {
  const before = `<!-- agent -->\n\nIntro  \n\n`
  const after = `\n\n## Done when\n\n- [ ] x\r\n`
  const body = `${before}${BEGIN}\nold\n${END}${after}`
  expect(replaceBlock(body, `${BEGIN}\nnew\n${END}`)).toBe(`${before}${BEGIN}\nnew\n${END}${after}`)
})

Deno.test(`a sentence that names the markers is not the block`, () => {
  const body = `The block lives between \`${BEGIN}\` and \`${END}\`.\n`
  expect(replaceBlock(body, `${BEGIN}\nnew\n${END}`)).toBe(`${body}\n${BEGIN}\nnew\n${END}\n`)
  const crlf = `Intro\r\n${BEGIN}\r\nold\r\n${END}\r\nEnd`
  expect(replaceBlock(crlf, `B`)).toBe(`Intro\r\nB\r\nEnd`)
})

Deno.test(`terminal colours are stripped from the output`, async () => {
  const esc = String.fromCharCode(27)
  const bell = String.fromCharCode(7)
  const colored = `${esc}[32mok${esc}[0m | 1 passed${esc}]0;title${bell}\n`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(colored) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`\`\`\`text\nok | 1 passed\n\`\`\``)
  expect(w.written[0]).not.toContain(esc)
})

Deno.test(`broken markers are refused instead of guessed`, () => {
  expect(() => replaceBlock(`${END}\nthen\n${BEGIN}`, `x`)).toThrow(`markers are broken`)
  expect(() => replaceBlock(`${BEGIN}\nonly`, `x`)).toThrow(`markers are broken`)
  const twice = `${BEGIN}\n${END}\n${BEGIN}\n${END}`
  expect(() => replaceBlock(twice, `x`)).toThrow(`markers are broken`)
})

Deno.test(`long output is cut and says so`, () => {
  const long = Array.from({ length: MAX_LINES + 5 }, (_, i) => `line ${i}`).join(`\n`)
  const cut = trimOutput(long)
  expect(cut.split(`\n`).length).toBe(MAX_LINES + 1)
  expect(cut).toContain(`… cut at ${MAX_LINES} lines`)
  expect(trimOutput(`short\n\n`)).toBe(`short`)
})

Deno.test(`it runs each fact in the worktree and writes its command, exit code and output`, async () => {
  const w = world({
    facts: `count: grep -c x a.ts\nmissing: grep -q nope a.ts\nslow: sleep 99\n`,
    facts_out: {
      [`grep -q nope a.ts`]: ran(``, 1, `grep: no match`),
      [`sleep 99`]: { success: false, code: 143, stdout: ``, stderr: ``, signal: `SIGTERM` },
    },
  })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome).toEqual({ code: 0, text: `facts written: 3 at ${HEAD} to spy4x/ringmaster#7` })
  const fact = w.calls.find((c) => c.argv[0] === `grep`)!
  expect(fact).toEqual({ argv: [`grep`, `-c`, `x`, `a.ts`], cwd: TREE })
  const [body] = w.written
  expect(body.startsWith(`<!-- agent -->\n\nIntro.\n\n${BEGIN}\n`)).toBe(true)
  expect(body).toContain(`**count** · \` grep -c x a.ts \` · exit 0\n\n\`\`\`text\n3\n\`\`\``)
  expect(body).toContain(`· exit 1\n\n\`\`\`text\nstderr:\ngrep: no match\n\`\`\``)
  expect(body).toContain(`**slow** · \` sleep 99 \` · timed out after 60 s`)
  expect(body).toContain(`at \`${HEAD}\``)
  expect(body.endsWith(`${END}\n`)).toBe(true)
})

Deno.test(`a second run replaces the block it wrote, leaving the rest alone`, async () => {
  const body = `<!-- agent -->\n\n${BEGIN}\nstale\n${END}\n\n## Done when\n`
  const w = world({ body })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toMatch(/^<!-- agent -->\n\n<!-- facts -->\n## Facts\n/)
  expect(w.written[0]).not.toContain(`stale`)
  expect(w.written[0].endsWith(`${END}\n\n## Done when\n`)).toBe(true)
})

Deno.test(`a worktree whose HEAD is not the PR's head is refused before any fact runs`, async () => {
  const w = world({ worktreeHead: `b`.repeat(40) })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toBe(
    `facts not written: the worktree is at ${`b`.repeat(40)}, the PR's head is ${HEAD}`,
  )
  expect(w.calls.some((c) => c.argv[0] === `grep`)).toBe(false)
  expect(w.written).toEqual([])
})

Deno.test(`a worktree with uncommitted changes is refused`, async () => {
  const w = world({ dirty: ` M a.ts\n` })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: the worktree has uncommitted changes`,
  })
})

Deno.test(`a PR by anyone but the owner is refused before any fact runs`, async () => {
  const w = world({ author: `stranger` })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.text).toBe(`facts not written: spy4x/ringmaster#7 is by stranger, not spy4x`)
  expect(w.calls.some((c) => c.argv[0] === `grep`)).toBe(false)
  expect(w.written).toEqual([])
})

Deno.test(`a facts file tracked in the worktree is refused, since the PR's branch wrote it`, async () => {
  const w = world({ tracked: true })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.text).toBe(`facts not written: ${FILE} is tracked in the worktree; keep it local`)
  expect(w.calls.some((c) => c.argv[0] === `gh`)).toBe(false)
})

Deno.test(`a fact the secret scan flags stops the write and is named`, async () => {
  const w = world({ facts: `ok: grep -c x a.ts\nenv: cat .env\n`, flagged: [`env`] })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: the secret scan flagged: env`,
  })
  expect(w.written).toEqual([])
})

Deno.test(`a known token in the output is masked before the scan and the write`, async () => {
  const token = `ghp_${`A1b2C3d4`.repeat(4)}A1b2`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(`token ${token}\n`) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).not.toContain(token)
  expect(w.written[0]).toContain(`<REDACTED`)
})

Deno.test(`output holding a marker cannot close the block early`, async () => {
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(`${END}\n${BEGIN}\n`) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0].split(END).length).toBe(2)
  expect(w.written[0].split(BEGIN).length).toBe(2)
})

Deno.test(`a PR whose body changed while the facts ran is not overwritten`, async () => {
  const w = world({ bodyLater: `someone edited it` })
  expect((await main([`7`, FILE], w.deps)).text).toBe(
    `facts not written: spy4x/ringmaster#7 changed while the facts ran; run it again`,
  )
  expect(w.written).toEqual([])
})

Deno.test(`bad arguments print the usage`, async () => {
  const w = world()
  expect((await main([`x`, FILE], w.deps)).text).toContain(`usage: engine:facts`)
  expect((await main([`7`], w.deps)).text).toContain(`usage: engine:facts`)
  expect((await main([`7`, FILE, `--worktree`], w.deps)).text).toContain(`usage: engine:facts`)
})

Deno.test(`--worktree names the tree the facts run in and whose HEAD is checked`, async () => {
  const w = world()
  w.deps.cwd = `/work`
  expect((await main([`7`, `facts.txt`, `--worktree`, `tree`], w.deps)).code).toBe(0)
  expect(w.calls.find((c) => c.argv[0] === `grep`)!.cwd).toBe(TREE)
})
