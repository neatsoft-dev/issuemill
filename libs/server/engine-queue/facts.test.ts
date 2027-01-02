import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { sha256Hex } from "@spy4x/platform/tokens"
import {
  BEGIN,
  checkClaims,
  CONTEXT_LINES,
  END,
  factOutputFileName,
  type FactsDeps,
  main,
  MAX_CHARS,
  MAX_LINES,
  parseFacts,
  PASS_MAX_CHARS,
  PASS_MAX_LINES,
  replaceBlock,
  runFact,
  splitCommand,
  tailOutput,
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
  calls: { argv: string[]; cwd?: string; clean?: true }[]
  /** The body each REST PR update wrote. */
  written: string[]
}

/** A fake machine: a PR by `author` at `head` with `body`, and the fact commands' answers. */
function world(options: {
  repo?: string
  pr?: string
  tree?: string
  facts?: string
  author?: string
  head?: string
  worktreeHead?: string
  body?: string | null
  bodyLater?: string | null
  /** The head the second REST PR read reports, as after a push while the facts ran. */
  headLater?: string
  dirty?: string
  diff?: RunCommandResult
  tracked?: boolean
  /** A fact's answer, or a function given its abort signal that answers later. */
  facts_out?: Record<
    string,
    RunCommandResult | ((signal: AbortSignal) => Promise<RunCommandResult>)
  >
  flagged?: string[]
  /** Optional `package.json` text in the worktree for Bun version checks. */
  packageJson?: string | null
} = {}): World {
  const calls: World[`calls`] = []
  const written: string[] = []
  const files = new Map<string, string>()
  const { repo = `acme/ringmaster`, pr = `7`, tree = TREE } = options
  let saved: string | null = null
  let views = 0
  const pull = (body: string | null) =>
    ran(JSON.stringify({
      user: { login: options.author ?? `acme` },
      head: { sha: views > 1 && options.headLater ? options.headLater : options.head ?? HEAD },
      body,
    }))
  const deps: FactsDeps = {
    retry: () => ({
      take: () => {
        const text = saved
        saved = null
        return Promise.resolve(text)
      },
      write: (text: string) => {
        saved = text
        return Promise.resolve()
      },
    }),
    cwd: TREE,
    readText: (path) => {
      expect(path).toBe(FILE)
      return Promise.resolve(options.facts ?? `count: grep -c x a.ts\n`)
    },
    readOptionalText: (path) =>
      Promise.resolve(path === `${tree}/package.json` ? (options.packageJson ?? null) : null),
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
    factTimeoutMs: 20,
    exec: (argv, { cwd, signal, clean }) => {
      calls.push({ argv, cwd, clean })
      const line = argv.join(` `)
      if (line.startsWith(`git -C ${tree} ls-files`)) {
        return Promise.resolve(ran(``, options.tracked ? 0 : 1))
      }
      if (
        line.startsWith(`gh repo view`) ||
        line.startsWith(`gh pr view`) ||
        line.startsWith(`gh pr edit`) ||
        line.startsWith(`gh api graphql`)
      ) {
        return Promise.resolve(
          ran(``, 1, `gh: API rate limit already exceeded for user ID 1 (graphql)`),
        )
      }
      if (line === `gh api repos/{owner}/{repo} --jq .full_name`) {
        return Promise.resolve(ran(`${repo}\n`))
      }
      if (line === `gh api repos/${repo}/pulls/${pr}`) {
        views++
        const body = options.body === undefined ? `<!-- agent -->\n\nIntro.\n` : options.body
        const current = views > 1 && options.bodyLater !== undefined ? options.bodyLater : body
        return Promise.resolve(pull(current))
      }
      if (line === `git -C ${tree} rev-parse HEAD`) {
        return Promise.resolve(ran(`${options.worktreeHead ?? HEAD}\n`))
      }
      if (line.startsWith(`git -C ${tree} status`)) return Promise.resolve(ran(options.dirty ?? ``))
      if (line.startsWith(`git -C ${tree} diff --no-renames --name-only -z `)) {
        return Promise.resolve(options.diff ?? ran(`docs/guide.md\0`))
      }
      if (line.startsWith(`gh api repos/${repo}/pulls/${pr} --method PATCH --input `)) {
        const payload = JSON.parse(files.get(argv.at(-1)!)!)
        expect(Object.keys(payload)).toEqual([`body`])
        written.push(payload.body)
        return Promise.resolve(ran(``))
      }
      const out = options.facts_out?.[line]
      if (typeof out === `function`) return out(signal)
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
    {
      name: `count`,
      command: `grep -c "a b" x.ts`,
      argv: [`grep`, `-c`, `a b`, `x.ts`],
      expectsNothing: false,
    },
    {
      name: `head`,
      command: `git log -1 --format=%H`,
      argv: [`git`, `log`, `-1`, `--format=%H`],
      expectsNothing: false,
    },
  ])
  expect(() => parseFacts(`no colon here`)).toThrow(`line 1: expected "name: command"`)
  expect(() => parseFacts(`# only a comment\n`)).toThrow(`the facts file holds no facts`)
  expect(() => parseFacts(`a: x\nb: grep 'open`)).toThrow(`line 2: unclosed ' quote`)
})

Deno.test(`every malformed facts line is reported in order before any command runs`, async () => {
  const w = world({
    facts: `ok: git status\n# skip\n\nbad\nwrong: !\nquote: grep 'x\nglob: ls *\npipe: a | b`,
  })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: line 4: expected "name: command"
line 5: no command after "!"
line 6: unclosed ' quote
line 7: unquoted *: no shell expands it; write bash -c '…' for a glob
line 8: unquoted |: no shell runs it; write bash -c '…' for a pipe`,
  })
  expect(w.calls).toEqual([])
})

Deno.test(`missing names and commands keep their diagnostics when no line is valid`, async () => {
  const w = world({ facts: `: git status\nmissing:  ` })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: line 1: expected "name: command"\nline 2: expected "name: command"`,
  })
  expect(w.calls).toEqual([])
})

Deno.test(`an unreadable facts file is refused before any command runs`, async () => {
  const w = world()
  w.deps.readText = () => Promise.reject(new Error(`permission denied`))
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: permission denied`,
  })
  expect(w.calls).toEqual([])
})

Deno.test(`duplicate fact names keep their commands in file order`, () => {
  expect(parseFacts(`a:  first\na:\t! second`).map((fact) => fact.command)).toEqual([
    `first`,
    `! second`,
  ])
})

Deno.test(`a name may hold a colon: the command starts after the first colon and space`, () => {
  expect(parseFacts(`no hooks:install task: grep -c hooks:install deno.jsonc`)).toEqual([{
    name: `no hooks:install task`,
    command: `grep -c hooks:install deno.jsonc`,
    argv: [`grep`, `-c`, `hooks:install`, `deno.jsonc`],
    expectsNothing: false,
  }])
  expect(parseFacts(`tab:\tgrep -c a x.ts`)[0].command).toBe(`grep -c a x.ts`)
  expect(() => parseFacts(`a: x\nhooks:install`)).toThrow(`line 2: expected "name: command"`)
  expect(() => parseFacts(`a: x\nname:grep -c a x.ts`)).toThrow(`line 2: expected "name: command"`)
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

Deno.test(`double quotes drop a backslash before a backtick or $, and keep it elsewhere`, () => {
  expect(splitCommand(`grep "say \\\`END\\\` \\$x" f`)).toEqual([`grep`, `say \`END\` $x`, `f`])
  expect(splitCommand(`grep "a\\nb\\.c\\|d" f`)).toEqual([`grep`, `a\\nb\\.c\\|d`, `f`])
  expect(splitCommand(`grep 'say \\\`END\\\` \\$x' f`)).toEqual([
    `grep`,
    `say \\\`END\\\` \\$x`,
    `f`,
  ])
  expect(splitCommand(`echo "$x \`y\`"`)).toEqual([`echo`, `$x \`y\``])
})

Deno.test(`a command starting with ! and whitespace is marked as expecting nothing`, () => {
  expect(parseFacts(`gone: ! git grep -n oldName\ntab: !\tls x`)).toEqual([
    {
      name: `gone`,
      command: `! git grep -n oldName`,
      argv: [`git`, `grep`, `-n`, `oldName`],
      expectsNothing: true,
    },
    { name: `tab`, command: `!\tls x`, argv: [`ls`, `x`], expectsNothing: true },
  ])
  expect(parseFacts(`a: !x y`)[0]).toMatchObject({ argv: [`!x`, `y`], expectsNothing: false })
  expect(() => parseFacts(`a: x\nb: !  `)).toThrow(`line 2: no command after "!"`)
})

Deno.test(`a glob outside quotes is refused with the bash -c hint, a quoted one passes`, () => {
  expect(() => splitCommand(`ls a/*.ts`)).toThrow(`unquoted *: no shell expands it; write bash -c`)
  expect(() => splitCommand(`ls a/?.ts`)).toThrow(`unquoted ?`)
  expect(() => splitCommand(`ls a/[ab].ts`)).toThrow(`unquoted [`)
  expect(splitCommand(`grep -c 'a.*b' x.ts`)).toEqual([`grep`, `-c`, `a.*b`, `x.ts`])
  expect(splitCommand(`grep -c "[ab]?" x.ts`)).toEqual([`grep`, `-c`, `[ab]?`, `x.ts`])
  expect(splitCommand(`echo \\*`)).toEqual([`echo`, `*`])
  expect(splitCommand(`bash -c 'ls a/*.ts'`)).toEqual([`bash`, `-c`, `ls a/*.ts`])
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
  const warning = `${esc}[33mwarning${esc}[0m\n`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(colored, 0, warning) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`\`\`\`text\nok | 1 passed\nstderr:\nwarning\n\`\`\``)
  expect(w.written[0]).not.toContain(esc)
})

Deno.test(`broken markers are refused instead of guessed`, () => {
  expect(() => replaceBlock(`${END}\nthen\n${BEGIN}`, `x`)).toThrow(`markers are broken`)
  expect(() => replaceBlock(`${BEGIN}\nonly`, `x`)).toThrow(`markers are broken`)
  const twice = `${BEGIN}\n${END}\n${BEGIN}\n${END}`
  expect(() => replaceBlock(twice, `x`)).toThrow(`markers are broken`)
})

Deno.test(`#641 a line beyond the scrub limit leaves every whole summary line`, () => {
  const summary = `checking\nok | 120 passed`
  const notice = `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters`
  expect(tailOutput(`${"x".repeat(5000)}\n${summary}`)).toBe(`${notice}\n${summary}`)
})

for (
  const [name, secret] of [
    [`Bearer`, [`Bearer`, `dummy`]],
    [`private key`, privateKeyLines([`dummy`])],
  ] as const
) {
  Deno.test(`#641 masking a multiline ${name} never brings back discarded context`, () => {
    const context = [`password:`, `discarded`, `before`, `earlier`]
    const rest = Array(MAX_LINES - secret.length).fill(`ok`)
    const result = tailOutput([...context, ...secret, ...rest].join(`\n`))
    expect(result.split(`\n`).slice(1)).toEqual([
      name === `Bearer` ? `Bearer <REDACTED>` : `<REDACTED>`,
      ...rest,
    ])
  })
}

Deno.test(`#641 a collapsed key cannot bring back a password outside the kept lines`, () => {
  const before = [`password:`, `discarded`, `a`, `b`, `c`]
  const key = privateKeyLines([`one`, `two`, `three`])
  const rest = Array(MAX_LINES - key.length).fill(`ok`)
  expect(tailOutput([...before, ...key, ...rest].join(`\n`))).not.toContain(`discarded`)
})

Deno.test(`#641 a split password across a long blank gap stays masked before the summary`, () => {
  const result = tailOutput(`password:\n${"\n".repeat(5000)}dummy\nsummary`)
  expect(result).not.toContain(`dummy`)
  expect(result.endsWith(`summary`)).toBe(true)
})

Deno.test(`#641 an oversized final line beyond the scrub limit is withheld`, () => {
  expect(tailOutput(`discarded\n${"x".repeat(5000)}`)).toBe(
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\n<REDACTED>`,
  )
})

Deno.test(`#641 expanding a mask still reports a dropped line`, () => {
  const result = tailOutput(`first line\n${"x".repeat(MAX_CHARS - 22)} password=x`)
  expect(result.startsWith(`… cut to the last`)).toBe(true)
})

Deno.test(`long output keeps its last lines and says it was cut`, () => {
  expect(tailOutput(``)).toBe(``)
  expect(tailOutput(`\n${"a".repeat(MAX_CHARS)}`)).toContain(`… cut to the last`)
  const long = Array.from({ length: MAX_LINES + 5 }, (_, i) => `line ${i}`).join(`\n`)
  const cut = tailOutput(long)
  expect(cut.split(`\n`)).toEqual([
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters`,
    ...Array.from({ length: MAX_LINES }, (_, i) => `line ${i + 5}`),
  ])
  expect(tailOutput(`short\n\n`)).toBe(`short`)
})

Deno.test(`a fact printing 10,000 characters keeps its last line in the written block`, async () => {
  const noisy = `${`x`.repeat(99)}\n`.repeat(100) + `ok | 120 passed | 0 failed\n`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(noisy) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`ok | 120 passed | 0 failed\n\`\`\``)
  expect(w.written[0]).toContain(`… cut to the last`)
})

Deno.test(`a regex holding a $ sequence is written byte for byte`, async () => {
  const line = `\`/\\\\/\${name.replace(/[.*+?^\${}()|[\\]\\\\/]/g, \`\\\\$&\`)}$/\``
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(`${line}\n`) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`\`\`\`text\n${line}\n\`\`\``)
})

for (
  const [name, line] of [
    [`glob regex`, `85:const GLOB = /[*?[]/`],
    [`password field regex`, String.raw`/\b(?:email|url|current-password|new-password)\b/`],
    [`JSON URL without a trailing slash`, `6:    "url": "https://app.example.com",`],
  ]
) {
  Deno.test(`#1355 writes the ${name} byte for byte`, async () => {
    const w = world({ facts_out: { [`grep -c x a.ts`]: ran(`${line}\n`) } })
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    expect(w.written[0]).toContain(`\`\`\`text\n${line}\n\`\`\``)
  })
}

Deno.test(`#1355 masks the query in a reset URL in the written block`, async () => {
  const w = world({
    facts_out: { [`grep -c x a.ts`]: ran(`https://example.com/reset?token=abc\n`) },
  })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`\`\`\`text\nhttps://example.com/reset?<REDACTED>\n\`\`\``)
  expect(w.written[0]).not.toContain(`abc`)
})

async function published(stdout: string, stderr: string) {
  const w = world({ facts: `check: ! a`, facts_out: { a: ran(stdout, 1, stderr) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  return w.written[0].split(`\`\`\`text\n`)[1].split(`\n\`\`\``)[0]
}

const warnings = Array.from({ length: 40 }, (_, i) => `warning ${i + 1}`).join(`\n`)
const summary = `42 passed | 0 failed`
const notice = `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters`

Deno.test(`40 stderr warnings leave the stdout test count visible`, async () => {
  const quoted = warnings.replaceAll(`warning`, `"warning"`)
  expect(await published(`"tests" ${summary}`, quoted)).toBe(
    `${notice}\n"tests" ${summary}\nstderr:\n${quoted.slice(quoted.indexOf(`"warning" 3`))}`,
  )
})

Deno.test(`short streams retain the separator and trimmed output`, async () => {
  expect(await published(`ok\n`, `warn\n`)).toBe(`ok\nstderr:\nwarn`)
})

for (
  const [name, stdout, stderr] of [
    [`long stdout`, warnings, summary],
    [`two line floods`, warnings, warnings.replaceAll(`warning`, `diagnostic`)],
    [`two oversized lines`, `x`.repeat(3200), `y`.repeat(3200)],
  ]
) {
  Deno.test(`one limit keeps both ends with ${name}`, async () => {
    const output = await published(stdout, stderr)
    expect(output.split(notice)).toHaveLength(2)
    const body = output.slice(notice.length + 1)
    expect(body.length).toBeLessThanOrEqual(MAX_CHARS)
    expect(body.split(`\n`).length).toBeLessThanOrEqual(MAX_LINES)
    const [out, err] = body.split(`\nstderr:\n`)
    expect(out.endsWith(stdout.slice(-10))).toBe(true)
    expect(err?.endsWith(stderr.slice(-10))).toBe(true)
  })
}

Deno.test(`stderr alone keeps its heading and masks a value across the line cut`, async () => {
  const output = await published(``, `password:\nhiddenValue\n${warnings.slice(10)}`)
  expect(output.startsWith(`${notice}\nstderr:\n`)).toBe(true)
  expect(output).not.toContain(`hiddenValue`)
  expect(output.endsWith(`warning 40`)).toBe(true)
})

Deno.test(`a password label on stdout masks its value on stderr`, async () => {
  const output = await published(`password:`, `hiddenValue\ndone`)
  expect(output).not.toContain(`hiddenValue`)
  expect(output).toContain(`done`)
})

for (
  const [cut, filler] of [
    [`line`, `middle\n`.repeat(MAX_LINES + 5)],
    [`character`, (`x`.repeat(500) + `\n`).repeat(12)],
  ]
) {
  for (const stream of [`stdout`, `stderr`]) {
    Deno.test(`#2793 a ${cut} cut on ${stream} hides quoted lines before the summary`, async () => {
      for (
        const start of [
          `password: "`,
          `"token": '`,
          `KEY="`,
          `--token '`,
          `curl -u"`,
          `sshpass -p '`,
          `aws configure set aws_session_token "`,
        ]
      ) {
        const quote = start.at(-1)
        const text = `${start}first\n${filler}hidden\\${quote}stillHidden${quote}\n${summary}`
        const output = stream === `stdout` ? await published(text, ``) : await published(``, text)
        expect(output.startsWith(notice + (stream === `stderr` ? `\nstderr:\n` : `\n`))).toBe(true)
        expect(/middle|hidden|stillHidden/.test(output)).toBe(false)
        expect(output.endsWith(summary)).toBe(true)
      }
    })
  }
}

Deno.test(`#2793 ordinary quoted arguments keep their spelling beside a short secret`, () => {
  const command = `docker run -p "8080:80" app`
  expect(tailOutput(`${command}\npassword: "first\nsecond"\n${summary}`)).toBe(
    `${command}\npassword: <REDACTED>\n${summary}`,
  )
})

Deno.test(`#2793 repeated and unfinished quoted values hide the rest of either stream`, () => {
  const repeated = `password: "first\nlast"\n`.repeat(50_000)
  const output = tailOutput(`${repeated}${summary}\n--token 'first\nlast`, `continuation`)
  expect(/first|last'|\nlast|continuation/.test(output)).toBe(false)
  expect(output).toContain(summary)
})

Deno.test(`a quoted password spanning both streams stays masked across a line cut`, async () => {
  for (const prefix of [``, `noise\n`.repeat(MAX_LINES), `x`.repeat(5000) + `\n`]) {
    const stdout = `${prefix}summary\npassword: "aa\nb1\nb2\nb3\nb4\nb5`
    const output = await published(stdout, `hiddenA"\ndone`)
    expect(output).not.toMatch(/aa|b[1-5]|hiddenA/)
    expect(output).toContain(`summary`)
    expect(output).toContain(`done`)
  }
  const flooded = await published(
    `password: "aa\nb1\nb2\nb3\nb4\nb5`,
    `hiddenA"\n${`x`.repeat(5000)}\ndone`,
  )
  expect(flooded).not.toMatch(/aa|b[1-5]|hiddenA/)
  expect(flooded).toContain(`done`)
})

Deno.test(`a private key spanning streams and the cut stays masked`, async () => {
  const [begin, ...rest] = privateKeyLines(Array(60).fill(`hiddenValue`))
  const output = await published(`ok\n${begin}`, [...rest, `done`].join(`\n`))
  expect(output).not.toContain(`hiddenValue`)
  expect(output).toContain(`ok`)
  expect(output).toContain(`done`)
})

function privateKeyLines(body: string[]) {
  return [`-----BEGIN PRIVATE KEY-----`, ...body, `-----END PRIVATE KEY-----`]
}

Deno.test(`a private key cut through its middle is still masked`, () => {
  const body = Array.from({ length: MAX_LINES * 2 }, () => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC`)
  const key = privateKeyLines(body)
  const cut = tailOutput([...key, `done`].join(`\n`))
  expect(cut).not.toContain(`MIIEvQ`)
  expect(cut).toContain(`<REDACTED`)
  expect(cut.endsWith(`done`)).toBe(true)
})

Deno.test(`a secret whose name is cut away from its value on the next line is still masked`, () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`)
  const split = (...pair: string[]) =>
    tailOutput([...filler(5), ...pair, ...filler(MAX_LINES - 1)].join(`\n`))
  expect(split(`password:`, `hunter2supersecret`)).not.toContain(`hunter2`)
  const longFlag = split(`sshpass ${"x".repeat(5000)} -p`, `dummy`)
  expect(longFlag).not.toContain(`dummy`)
  expect(longFlag.endsWith(`line 38`)).toBe(true)
  expect(split(`Authorization Bearer`, `abcdefghij0123456789`)).not.toContain(`abcdefghij`)
  const aws = split(
    `aws`,
    `configure`,
    `set`,
    `aws_secret_access_key`,
    `wJalrXUtnFEMIK7MDENGbPxRfiCY`,
  )
  expect(aws).not.toContain(`wJalrXUtn`)
  // Blank lines between the name and the value move the cut no nearer to the name.
  const gap = Array(CONTEXT_LINES + 1).fill(``)
  const blanks = tailOutput([`password:`, ...gap, `hunter2supersecret`, ...filler(39)].join(`\n`))
  expect(blanks).not.toContain(`hunter2`)
})

Deno.test(`one line longer than the limit is masked before it is cut`, () => {
  const token = `ghp_${`A1b2C3d4`.repeat(4)}A1b2`
  // Cut first, the line would end in the token's first 19 characters, too short for its pattern.
  const cut = tailOutput(`${`y`.repeat(MAX_CHARS - 20)} ${token}`)
  expect(cut).not.toContain(token.slice(0, 8))
  expect(cut).toContain(`<REDACTED`)
})

for (
  const [command, seconds, slot] of [
    [`git grep guards`, 180, false],
    [`deno task check:other`, 180, false],
    [`deno task guards`, 3000, true],
    [`deno task test:integration file.ts`, 3000, false],
    [`bash infra/scripts/heavy.sh grep x`, 180, true],
    [`./infra/scripts/heavy.sh grep x`, 180, true],
    [`infra/scripts/heavy.sh deno task guards`, 3000, true],
    [`bash ./infra/scripts/heavy.sh grep x`, 180, true],
    [`bash infra/scripts/heavy.sh deno task test:integration file.ts`, 3000, true],
    ...[`check`, `e2e`, `e2e:local`, `screens`, `lighthouse`].map((task) =>
      [`deno task ${task} file.ts`, 3000, true] as const
    ),
  ] as const
) {
  Deno.test(`fact budget for ${command} gives ${seconds}s${slot ? " after admission" : ""}`, async () => {
    const w = world({ facts: `proof: ${command}` })
    delete w.deps.factTimeoutMs
    const deadlines = new Map<AbortSignal, number>()
    using _ = stub(AbortSignal, `timeout`, (ms: number) => {
      const { signal } = new AbortController()
      deadlines.set(signal, ms)
      return signal
    })
    const exec = w.deps.exec
    const budgets: unknown[] = []
    w.deps.exec = (argv, options) => {
      if (options.clean) {
        budgets.push([argv, deadlines.get(options.signal), options.slot, options.slow])
      }
      return exec(argv, options)
    }
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    const words = command.split(` `)
    const end = words.findIndex((word) => word.endsWith(`heavy.sh`)) + 1
    expect(budgets).toEqual([[
      words.slice(end),
      (seconds + (slot ? 1805 : 0)) * 1000,
      slot ? { seconds, prefix: end ? words.slice(0, end) : undefined } : undefined,
      slot || seconds !== 180,
    ]])
    expect(w.written[0]).toContain(command)
  })
}

for (const code of [125, 126, 127]) {
  Deno.test(`slot launch failure ${code} cannot prove !`, async () => {
    const w = world({
      facts: `missing: ! bash infra/scripts/heavy.sh tool\ndirect: ! deno task guards`,
      facts_out: { tool: ran(``, code), [`deno task guards`]: ran(``, code) },
    })
    const result = await main([`7`, FILE], w.deps)
    expect(result.text).toContain(`missing: exit ${code}`)
    expect(result.text).toContain(`direct: exit ${code}`)
  })
}

for (const task of [`check`, `guards`, `test:integration`]) {
  for (const code of task === `check` ? [75, 124, 137] : [124, 137]) {
    Deno.test(`${task} exit ${code} cannot prove ! and retry reuses only completed facts`, async () => {
      const command = `deno task ${task}`
      const facts = `fast: a\nslow: ! ${command}`
      const w = world({ facts, facts_out: { [command]: ran(``, code) } })
      const result = await main([`7`, FILE], w.deps)
      expect(result.text).toContain(`slow: timed out`)
      if (code !== 75) expect(result.text).not.toContain(`timed out after`)
      expect(w.written).toEqual([])
      const next = world({ facts, facts_out: { [command]: ran(``, 1) } })
      next.deps.retry = w.deps.retry
      expect((await main([`7`, FILE], next.deps)).code).toBe(0)
      expect(next.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[
        `deno`,
        `task`,
        task,
      ]])
    })
  }
}

Deno.test(`a slow command killed by a signal cannot prove ! through its shell status`, async () => {
  const w = world({
    facts: `slow: ! deno task guards`,
    facts_out: { [`deno task guards`]: ran(``, 143) },
  })
  expect((await main([`7`, FILE], w.deps)).text).toContain(`slow: exit 143`)
})

/** A fact that answers `result` only once the timeout aborts it. */
function afterAbort(result: RunCommandResult) {
  return (signal: AbortSignal) =>
    new Promise<RunCommandResult>((done) => signal.addEventListener(`abort`, () => done(result)))
}

const retryFacts = `fast: a\nslow: b\nmissing: ! c`

const unit = `deno task test libs/server/engine-queue/facts.test.ts`
const checks = `unit: ${unit}\ndb: deno task test:integration\ntypes: deno task ts:check`
const nextHead = `b`.repeat(40)
const docsRepo = `acme/issuemill`

Deno.test(`another repository reruns its type check after a README edit`, async () => {
  const repo = `acme/other`
  const facts = `types: deno task ts:check`
  const first = world({ repo, facts })
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  const next = push(first, {
    repo,
    facts,
    diff: ran(`README.md\0`),
    facts_out: { "deno task ts:check": ran(`invalid README`, 1) },
  })
  expect((await main([`7`, FILE], next.deps)).text).toContain(`types: exit 1`)
  expect(next.written).toHaveLength(0)
})

/** A clean push with the same operator's local storage. */
function push(first: World, options: Parameters<typeof world>[0] = {}) {
  const next = world({
    repo: docsRepo,
    head: nextHead,
    worktreeHead: nextHead,
    facts: checks,
    ...options,
  })
  next.deps.retry = first.deps.retry
  return next
}

Deno.test(`a saved log cannot validate new code after a docs-only push`, async () => {
  const facts = `unit: ${unit}`
  const body = (head: string) => `## Checks\n- passed (at ${head.slice(0, 7)}) (fact: unit)`
  const first = world({ repo: docsRepo, facts, body: body(HEAD) })
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  const docs = push(first, { facts, body: body(nextHead) })
  expect((await main([`7`, FILE], docs.deps)).code).toBe(0)
  expect(docs.written[0]).toContain(`tested at ${HEAD} (reused)`)

  const head = `c`.repeat(40)
  const code = { head, worktreeHead: head, body: body(head), diff: ran(`docs/a.md\0code.ts\0`) }
  const timeout = push(docs, { ...code, facts, facts_out: { [unit]: afterAbort(ran(`late`)) } })
  expect((await main([`7`, FILE], timeout.deps)).text).toContain(`unit: timed out`)
  const replay = push(timeout, { ...code, facts: `unit: tail -40 saved.log` })
  expect((await main([`7`, FILE], replay.deps)).text).toContain(`unit must run a check directly`)
  expect(replay.written).toEqual([])
  const failed = push(docs, { ...code, facts, facts_out: { [unit]: ran(`failed`, 1) } })
  expect((await main([`7`, FILE], failed.deps)).text).toContain(`unit: exit 1`)
  expect(failed.written).toEqual([])
  const fresh = push(docs, { ...code, facts, facts_out: { [unit]: ran(`fresh pass`) } })
  expect((await main([`7`, FILE], fresh.deps)).code).toBe(0)
  expect(fresh.written[0]).toContain(`fresh pass`)
})

for (
  const command of [
    `cat saved.log`,
    `deno task test:print-log`,
    `deno test --help`,
    `deno fmt a.ts`,
    `go build`,
    `cargo build`,
    `npm install`,
    `bash -c 'cat saved.log'`,
    `bash infra/scripts/heavy.sh tail saved.log`,
    `! deno task test`,
  ]
) {
  Deno.test(`Checks reject a duplicate name backed by ${command} in either order`, async () => {
    const lines = [`unit: ${unit}`, `unit: ${command}`]
    for (const facts of [lines.join(`\n`), lines.reverse().join(`\n`)]) {
      const w = world({ facts, body: `## Checks\n- passed (at ${SHORT}) (fact: unit)` })
      expect((await main([`7`, FILE], w.deps)).text).toContain(`unit must run a check directly`)
      expect(w.calls.some((c) => c.clean)).toBe(false)
    }
  })
}

/** A run of `command` as the one fact a Checks bullet cites, answering `out`. */
async function cite(command: string, out: RunCommandResult = ran(`passed\n`)) {
  // The runner strips the slot wrapper before it executes.
  const line = splitCommand(command.replace(/^(! |bash infra\/scripts\/heavy\.sh )/, ``)).join(` `)
  const w = world({
    facts: `unit: ${command}`,
    body: `## Checks\n- passed (at ${SHORT}) (fact: unit)`,
    facts_out: { [line]: out },
  })
  return { ...await main([`7`, FILE], w.deps), w }
}

/** What a refused Checks citation says, with every program that is accepted. */
const REFUSED = `unit must run a check directly: deno, go, cargo, npm test, bun run, bun test, ` +
  `pytest, ruff check, ruff format --check, tsc --noEmit, vitest run, oxlint, dprint check`

for (
  const command of [
    `pytest`,
    `.venv/bin/pytest -v tests`,
    `/abs/.venv/bin/pytest -k one`,
    `ruff check .`,
    `.venv/bin/ruff check .`,
    `/abs/.venv/bin/ruff check`,
    `ruff format --check .`,
    `ruff format . --check --diff`,
    `ruff format --check --diff .`,
    `ruff check -v .`,
    `tsc -b --noEmit`,
    `tsc --noEmit`,
    `node_modules/.bin/tsc --noEmit`,
    `/abs/node_modules/.bin/tsc --noEmit -p x`,
    `tsc -p x --noemit`,
    `vitest run`,
    `node_modules/.bin/vitest run a.test.ts`,
    `/abs/node_modules/.bin/vitest run`,
  ]
) {
  Deno.test(`Checks accept ${command}`, async () => {
    const { code, w } = await cite(command)
    expect(code).toBe(0)
    expect(w.written[0]).toContain(`passed`)
  })
}

for (
  const command of [
    `ruff format .`,
    `ruff`,
    `ruff clean`,
    `tsc`,
    `tsc --noEmit false`,
    `tsc --noEmit --noEmit null`,
    `vitest`,
    `vitest list`,
    ...[`--version`, `-V`, `--collect-only`, `--collectonly`, `--co`, `--fixtures`, `--funcargs`]
      .map((arg) => `pytest ${arg}`),
    ...[`--fixtures-per-test`, `--markers`, `--setup-plan`, `--setupplan`, `--cache-show`]
      .map((arg) => `.venv/bin/pytest ${arg}`),
    ...[`--setup-only`, `--setuponly`].map((arg) => `pytest ${arg}`),
    ...[`--version`, `-V`, `--show-files`, `--show-settings`, `--exit-zero`, `-e`]
      .map((arg) => `ruff check ${arg} .`),
    ...[`--fix-only`, `--add-noqa`].map((arg) => `ruff check ${arg} .`),
    `tsc --noEmit --noCheck`,
    ...[`--version`, `-v`, `--init`, `--showConfig`, `--listFilesOnly`, `--all`, `--SHOWCONFIG`]
      .map((arg) => `tsc --noEmit ${arg}`),
    ...[`-version`, `-showConfig`, `'-?'`, `-help`, `-H`].map((arg) => `tsc --noEmit ${arg}`),
    ...[`--version`, `-v`, `--passWithNoTests`, `--passWithNoTests=true`, `--pass-with-no-tests`]
      .map((arg) => `vitest run ${arg}`),
    `grep passed pytest.log`,
    `ruff check --diff .`,
    `ruff check --add-ignore .`,
    `ruff check -ve .`,
    `ruff check -qe .`,
    `ruff check -vh .`,
    `ruff format -qV --check .`,
    `bash infra/scripts/heavy.sh ruff check -ve .`,
    `vitest run --changed`,
    `vitest run --changed=HEAD`,
    `vitest run --changed HEAD`,
    `tsc -b --noEmit --clean`,
    `tsc -b --noEmit --dry`,
    `tsc -b --noEmit -d`,
    `/usr/bin/deno test`,
    `cat vitest`,
    `/x/pytest/run`,
    `! pytest`,
  ]
) {
  Deno.test(`Checks refuse ${command} and name what is accepted`, async () => {
    const { text, w } = await cite(command)
    expect(text).toBe(
      `facts not written: the body's claims need fixing:\n` +
        `- Checks: "- passed (at ${SHORT}) (fact: unit)": ${REFUSED}`,
    )
    expect(w.calls.some((c) => c.clean)).toBe(false)
  })
}

for (
  const command of [
    `tsc --noEmit`,
    `node_modules/.bin/tsc --noEmit`,
    `bash infra/scripts/heavy.sh node_modules/.bin/tsc --noEmit`,
    `tsc -b --noEmit`,
  ]
) {
  Deno.test(`a silent passing ${command} is proof`, async () => {
    const { code, w } = await cite(command, ran(``))
    expect(code).toBe(0)
    expect(w.written[0]).toContain(`(no output)`)
  })
}

for (const command of [`pytest`, `ruff check .`, `vitest run`, `tsc`]) {
  Deno.test(`a silent passing ${command} proves nothing`, async () => {
    const w = world({ facts: `unit: ${command}`, facts_out: { [command]: ran(``) } })
    expect((await main([`7`, FILE], w.deps)).text).toContain(`unit: exit 0, no output`)
    expect(w.written).toEqual([])
  })
}

Deno.test(`a silent tsc that fails or times out is not proof`, async () => {
  const failed = await cite(`tsc --noEmit`, ran(``, 1))
  expect(failed.text).toContain(`unit: exit 1`)
  expect(failed.w.written).toEqual([])
  const slow = world({
    facts: `unit: tsc --noEmit`,
    facts_out: { [`tsc --noEmit`]: afterAbort(ran(``)) },
  })
  expect((await main([`7`, FILE], slow.deps)).text).toContain(`unit: timed out`)
  expect(slow.written).toEqual([])
})

for (
  const [command, out] of [
    [`deno check libs/server/engine-queue/facts.ts`, ran(``)],
    [`bash infra/scripts/heavy.sh deno check libs/server/engine-queue/facts.ts`, ran(``)],
    [`deno check libs/server/engine-queue/facts.ts`, ran(`   \n\x1b[32m\x1b[0m  `)],
  ] as const
) {
  Deno.test(`a silent passing ${command} (${JSON.stringify(out.stdout)}) is proof`, async () => {
    const { code, w } = await cite(command, out)
    expect(code).toBe(0)
    expect(w.written[0]).toContain(`exit 0, no output`)
  })
}

Deno.test(`deno check with output writes its literal output`, async () => {
  const { code, w } = await cite(
    `deno check libs/server/engine-queue/facts.ts`,
    ran(`Check file:///work/tree/libs/server/engine-queue/facts.ts`),
  )
  expect(code).toBe(0)
  expect(w.written[0]).toContain(`Check file:///work/tree/libs/server/engine-queue/facts.ts`)
  expect(w.written[0]).not.toContain(`exit 0, no output`)
})

Deno.test(`a silent deno check that fails or times out is not proof`, async () => {
  const failed = await cite(`deno check libs/server/engine-queue/facts.ts`, ran(``, 1))
  expect(failed.text).toContain(`unit: exit 1`)
  expect(failed.w.written).toEqual([])
  const slow = world({
    facts: `unit: deno check libs/server/engine-queue/facts.ts`,
    facts_out: { [`deno check libs/server/engine-queue/facts.ts`]: afterAbort(ran(``)) },
  })
  expect((await main([`7`, FILE], slow.deps)).text).toContain(`unit: timed out`)
  expect(slow.written).toEqual([])
})

Deno.test(`a silent passing deno check --help proves nothing`, async () => {
  const w = world({
    facts: `unit: deno check --help`,
    facts_out: { [`deno check --help`]: ran(``) },
  })
  expect((await main([`7`, FILE], w.deps)).text).toContain(`unit: exit 0, no output`)
  expect(w.written).toEqual([])
})

Deno.test(`logs start, slot wait, end and reused facts`, async () => {
  const logs: string[] = []
  const first = world({
    repo: docsRepo,
    facts: `unit: ${unit}\nguards: deno task guards`,
    facts_out: {
      [unit]: ran(`ok`),
      [`deno task guards`]: ran(`guards ok`),
    },
  })
  first.deps.log = (line) => logs.push(line)
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  expect(logs).toEqual([
    `fact unit: start`,
    `fact unit: exit 0`,
    `fact guards: start`,
    `fact guards: waiting for slot`,
    `fact guards: exit 0`,
  ])

  const nextLogs: string[] = []
  const next = push(first, {
    facts: `unit: ${unit}\nguards: deno task guards`,
    facts_out: { [`deno task guards`]: ran(`guards ok`) },
  })
  next.deps.log = (line) => nextLogs.push(line)
  expect((await main([`7`, FILE], next.deps)).code).toBe(0)
  expect(nextLogs).toEqual([
    `fact unit: reused (tested at ${HEAD.slice(0, 7)})`,
    `fact guards: start`,
    `fact guards: waiting for slot`,
    `fact guards: exit 0`,
  ])
})

Deno.test(`stopping halfway keeps passed facts and next run reports reuse`, async () => {
  const controller = new AbortController()
  const logs: string[] = []
  const first = world({
    facts: `fast: a\nslow: b`,
    facts_out: {
      a: ran(`original`),
      b: async (signal) => {
        controller.abort()
        await new Promise((r) => setTimeout(r, 10))
        expect(signal.aborted).toBe(true)
        return ran(`late`)
      },
    },
  })
  first.deps.log = (line) => logs.push(line)
  first.deps.signal = controller.signal
  const stopped = await main([`7`, FILE], first.deps)
  expect(stopped.code).toBe(143)
  expect(stopped.text).toBe(`facts not written: stopped; saved proofs: fast`)
  expect(first.written).toEqual([])
  expect(logs).toEqual([
    `fact fast: start`,
    `fact fast: exit 0`,
    `fact slow: start`,
    `fact slow: stopped`,
    `stopped; saved proofs: fast`,
  ])

  const nextLogs: string[] = []
  const next = world({
    facts: `fast: a\nslow: b`,
    facts_out: { b: ran(`finished`) },
  })
  next.deps.retry = first.deps.retry
  next.deps.log = (line) => nextLogs.push(line)
  expect((await main([`7`, FILE], next.deps)).code).toBe(0)
  expect(next.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`b`]])
  expect(nextLogs).toEqual([
    `fact fast: reused`,
    `fact slow: start`,
    `fact slow: exit 0`,
  ])
  expect(next.written[0]).toMatch(/\*\*fast\*\*.*original.*\*\*slow\*\*.*finished/s)
})

Deno.test(`stopping before any fact passes leaves no retry`, async () => {
  const controller = new AbortController()
  const logs: string[] = []
  const first = world({
    facts: `slow: b`,
    facts_out: {
      b: async (signal) => {
        controller.abort()
        await new Promise((r) => setTimeout(r, 10))
        expect(signal.aborted).toBe(true)
        return ran(`late`)
      },
    },
  })
  first.deps.log = (line) => logs.push(line)
  first.deps.signal = controller.signal
  const stopped = await main([`7`, FILE], first.deps)
  expect(stopped.code).toBe(143)
  expect(stopped.text).toBe(`facts not written: stopped; no saved proofs`)
  expect(await first.deps.retry(7).take()).toBeNull()
  expect(logs).toEqual([
    `fact slow: start`,
    `fact slow: stopped`,
    `stopped; no saved proofs`,
  ])
})

Deno.test(`docs-only pushes show the actual tested head through a timeout and another push`, async () => {
  const first = world({ repo: docsRepo, facts: checks })
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  const second = push(first, {
    facts: checks + `\nslow: b`,
    facts_out: { b: afterAbort(ran(`late`)) },
  })
  expect((await main([`7`, FILE], second.deps)).text).toContain(`slow: timed out`)
  expect(second.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`b`]])
  const head = `c`.repeat(40)
  const third = push(second, {
    head,
    worktreeHead: head,
    body: `## Checks\n- passed (at ccccccc) (fact: unit)`,
  })
  expect((await main([`7`, FILE], third.deps)).code).toBe(0)
  expect(third.calls.filter((c) => c.clean)).toHaveLength(0)
  expect(third.written[0].split(`tested at ${HEAD}`)).toHaveLength(4)
  expect(third.written[0]).not.toContain(`Each command ran`)
})

for (
  const diff of [ran(`docs/a.md\0code.ts\0`), ran(`docs/a.md\0`, 1), ran(``), ran(`post.md\0`)]
) {
  Deno.test(`mixed or unproven diff ${JSON.stringify(diff.stdout)} reruns every check`, async () => {
    const first = world({ repo: docsRepo, facts: checks })
    expect((await main([`7`, FILE], first.deps)).code).toBe(0)
    const next = push(first, { diff })
    expect((await main([`7`, FILE], next.deps)).code).toBe(0)
    expect(next.calls.filter((c) => c.clean)).toHaveLength(3)
  })
}

Deno.test(`docs-only reuse matches name, arguments and occurrence and skips doc readers`, async () => {
  const other =
    `\nall: deno task test\nguards: deno task guards\ndoc: deno task test tests/licence.test.ts`
  const first = world({ repo: docsRepo, facts: checks + other })
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  const next = push(first, {
    facts:
      `unit: ${unit}\nunit: ${unit}\ndb: deno task test:integration tests/integration/db.integration.test.ts\nnew: deno task ts:check` +
      other,
  })
  expect((await main([`7`, FILE], next.deps)).code).toBe(0)
  expect(next.calls.filter((c) => c.clean)).toHaveLength(6)
})

Deno.test(`docs-only reuse rescans saved output and never reuses a flagged result`, async () => {
  const first = world({ repo: docsRepo, facts: checks })
  expect((await main([`7`, FILE], first.deps)).code).toBe(0)
  const next = push(first, { flagged: [`unit`] })
  expect((await main([`7`, FILE], next.deps)).text).toContain(`secret scan flagged: unit`)
  expect(next.calls.filter((c) => c.clean)).toHaveLength(0)
  expect(await next.deps.retry(7).take()).toBeNull()
})

/** Start a second invocation with only the first one's persistent storage. */
async function retry(options: Parameters<typeof world>[0] = {}) {
  const first = world({
    facts: retryFacts,
    facts_out: { a: ran(`original`), b: afterAbort(ran(`late`)), c: ran(``, 1) },
  })
  expect((await main([`7`, FILE], first.deps)).text).toContain(`slow: timed out`)
  expect(first.written).toEqual([])
  const next = world({ facts: retryFacts, facts_out: { c: ran(``, 1) }, ...options })
  next.deps.retry = first.deps.retry
  return next
}

Deno.test(`after a timeout only the unfinished fact runs again before one ordered write`, async () => {
  const w = await retry()
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`b`]])
  expect(w.written).toHaveLength(1)
  expect(w.written[0]).toMatch(/\*\*fast\*\*.*original.*\*\*slow\*\*.*\*\*missing\*\*.*exit 1/s)
  expect(await w.deps.retry(7).take()).toBeNull()
})

for (const changed of [false, true]) {
  Deno.test(`#2793 rerun old proofs at ${changed ? "a docs push" : "the same head"}`, async () => {
    const first = world({
      repo: docsRepo,
      facts: checks + `\nslow: b`,
      facts_out: { b: afterAbort(ran(`late`)) },
    })
    expect((await main([`7`, FILE], first.deps)).text).toContain(`slow: timed out`)
    const store = first.deps.retry(7)
    const payload = (await store.take())!.slice(64)
    const oldScope = JSON.stringify([5, docsRepo, 7, TREE, `acme`])
    await store.write(await sha256Hex(oldScope + payload) + payload)
    const next = push(first, changed ? {} : { head: HEAD, worktreeHead: HEAD })
    expect((await main([`7`, FILE], next.deps)).code).toBe(0)
    expect(next.calls.filter((c) => c.clean)).toHaveLength(3)
  })
}

Deno.test(`retry reruns proofs saved with the combined output tail`, async () => {
  const w = await retry()
  const store = w.deps.retry(7)
  const payload = (await store.take())!.slice(64)
  const oldScope = JSON.stringify([4, `acme/ringmaster`, 7, TREE, `acme`])
  await store.write(await sha256Hex(oldScope + payload) + payload)
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`a`], [`b`], [`c`]])
})

Deno.test(`retry reruns a renamed fact, a changed command and a removed !`, async () => {
  for (const line of [`other: a`, `fast: d`, `missing: c`]) {
    const w = await retry({ facts: line, facts_out: {} })
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    expect(w.calls.filter((c) => c.clean)).toHaveLength(1)
  }
})

Deno.test(`retry runs fresh at a new clean head or with edited proof`, async () => {
  const head = `d`.repeat(40)
  for (const edit of [false, true]) {
    const w = await retry(edit ? {} : { head, worktreeHead: head })
    const saved = await w.deps.retry(7).take()
    expect(saved).toContain(`original`)
    expect(saved).not.toContain(`late`)
    await w.deps.retry(7).write(edit ? saved!.replace(`original`, `edited`) : saved!)
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    expect(w.calls.filter((c) => c.clean)).toHaveLength(3)
  }
})

Deno.test(`retry does not cross repositories, PRs, worktrees or body edits`, async () => {
  for (
    const options of [{ repo: `acme/other` }, { pr: `23` }, { tree: `/other` }, { body: `edited` }]
  ) {
    const w = await retry(options)
    const args = [options.pr ?? `7`, FILE, `--worktree`, options.tree ?? TREE]
    expect((await main(args, w.deps)).code).toBe(0)
    expect(w.calls.filter((c) => c.clean)).toHaveLength(3)
  }
})

Deno.test(`retry uses each duplicate once in the new file order`, async () => {
  const w = await retry({ facts: `missing: ! c\nfast: a\nfast: a` })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`a`]])
  expect(w.written[0]).toMatch(/\*\*missing\*\*.*\*\*fast\*\*.*original.*\*\*fast\*\*.*3/s)
})

Deno.test(`unavailable retry storage preserves a timeout refusal and a fresh run`, async () => {
  const w = world({ facts: `pass: a\nslow: b`, facts_out: { b: afterAbort(ran(`late`)) } })
  const unavailable = () => Promise.reject(new Error(`unavailable`))
  w.deps.retry = () => ({ take: unavailable, write: unavailable })
  expect((await main([`7`, FILE], w.deps)).text).toContain(`slow: timed out`)
  expect(w.written).toEqual([])
  const next = world()
  next.deps.retry = w.deps.retry
  expect((await main([`7`, FILE], next.deps)).code).toBe(0)
  expect(next.written).toHaveLength(1)
})

Deno.test(`a failure without a timeout leaves no retry`, async () => {
  const w = world({ facts: `pass: a\nfail: b`, facts_out: { b: ran(``, 1) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(1)
  expect(await w.deps.retry(7).take()).toBeNull()
})

Deno.test(`retry scans saved sections again and discards flagged proof`, async () => {
  const w = await retry({ flagged: [`fast`], facts_out: { b: afterAbort(ran(`late`)) } })
  expect((await main([`7`, FILE], w.deps)).text).toContain(`secret scan flagged: fast`)
  expect(w.written).toEqual([])
  expect(w.calls.filter((c) => c.clean).map((c) => c.argv)).toEqual([[`b`]])
  const saved = await w.deps.retry(7).take()
  expect(saved).toContain(`missing`)
  expect(saved).not.toContain(`original`)
  expect(saved).not.toContain(`late`)
})

for (const change of [`dirty`, `moved`, `author`]) {
  Deno.test(`a late ${change} change stops publication`, async () => {
    const options: Parameters<typeof world>[0] = { facts: `check: a` }
    options.facts_out = {
      a: () => {
        if (change === `dirty`) options.dirty = ` M a.ts`
        if (change === `moved`) options.worktreeHead = `b`.repeat(40)
        if (change === `author`) options.author = `other`
        return Promise.resolve(ran(`ok`))
      },
    }
    const w = world(options)
    expect((await main([`7`, FILE], w.deps)).code).toBe(1)
    expect(w.written).toEqual([])
  })
}

Deno.test(`it runs each fact in the worktree and writes its command, exit code and output`, async () => {
  const w = world({
    facts: `count: grep -c x a.ts\nmissing: ! grep -q nope a.ts\n`,
    facts_out: { [`grep -q nope a.ts`]: ran(``, 1, `grep: no match`) },
  })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome).toEqual({ code: 0, text: `facts written: 2 at ${HEAD} to acme/ringmaster#7` })
  const fact = w.calls.find((c) => c.argv[0] === `grep`)!
  expect(fact).toEqual({ argv: [`grep`, `-c`, `x`, `a.ts`], cwd: TREE, clean: true })
  // The git and gh steps keep the engine's environment.
  const steps = w.calls.filter((c) => c.argv[0] === `git` || c.argv[0] === `gh`)
  expect(steps.length).toBeGreaterThan(0)
  expect(steps.some((c) => c.clean)).toBe(false)
  const [body] = w.written
  expect(body.startsWith(`<!-- agent -->\n\nIntro.\n\n${BEGIN}\n`)).toBe(true)
  expect(body).toContain(`**count** · \` grep -c x a.ts \` · exit 0\n\n\`\`\`text\n3\n\`\`\``)
  expect(body).toContain(
    `**missing** · \` ! grep -q nope a.ts \` · exit 1\n\n\`\`\`text\nstderr:\ngrep: no match\n\`\`\``,
  )
  expect(body).toContain(`at \`${HEAD}\``)
  expect(body.endsWith(`${END}\n`)).toBe(true)
})

Deno.test(`facts that prove nothing are all named with their status, and nothing is written`, async () => {
  const esc = String.fromCharCode(27)
  const killed = { success: false, code: 137, stdout: ``, stderr: ``, signal: `SIGKILL` } as const
  const unstarted = { success: false, code: -1, stdout: ``, stderr: `no such file` }
  const w = world({
    facts: [
      `silent: a`,
      `blank: b`,
      `failed: c`,
      `loud failure: d`,
      `found: ! e`,
      `warned: ! f`,
      `slow: g`,
      `slow marked: ! h`,
      `trapped: ! i`,
      `killed: j`,
      `killed marked: ! k`,
      `unstarted: l`,
      `unstarted marked: ! m`,
    ].join(`\n`),
    facts_out: {
      a: ran(``),
      b: ran(` \n\t\n`, 0, `${esc}[0m\n`),
      c: ran(``, 1),
      d: ran(`LEAK-d\n`, 2, `LEAK-d2`),
      e: ran(`LEAK-e\n`),
      f: ran(``, 0, `LEAK-f`),
      g: afterAbort({ ...killed, code: 143, signal: `SIGTERM` }),
      h: afterAbort({ ...killed, code: 143, signal: `SIGTERM` }),
      // Traps SIGTERM and exits by itself, so only the timeout says it never finished.
      i: afterAbort(ran(``, 1)),
      j: killed,
      k: killed,
      l: { ...unstarted, error: `no such file` },
      m: { ...unstarted, error: `no such file` },
    },
  })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: [
      `facts not written: these facts prove nothing (start the command with "! " when a failure ` +
      `or no output is expected):`,
      `- silent: exit 0, no output`,
      `- blank: exit 0, no output`,
      `- failed: exit 1`,
      `- loud failure: exit 2`,
      `- found: exit 0 with output, though marked "!"`,
      `- warned: exit 0 with output, though marked "!"`,
      `- slow: timed out after 0.02 s`,
      `- slow marked: timed out after 0.02 s`,
      `- trapped: timed out after 0.02 s`,
      `- killed: killed by SIGKILL`,
      `- killed marked: killed by SIGKILL`,
      `- unstarted: did not start: no such file`,
      `- unstarted marked: did not start: no such file`,
    ].join(`\n`),
  })
  expect(w.calls.some((c) => c.argv[1] === `api` && c.argv.includes(`PATCH`))).toBe(false)
  expect(w.written).toEqual([])
})

Deno.test(`output, and an expected failure or silence marked with !, are written`, async () => {
  const w = world({
    facts: `out: a\nerr: b\nfailed: ! c\nloud failure: ! d\nsilent: ! e\nblank: ! f\n`,
    facts_out: {
      a: ran(`yes\n`),
      b: ran(``, 0, `warning`),
      c: ran(``, 1),
      d: ran(`no\n`, 2),
      e: ran(``),
      f: ran(` \n`),
    },
  })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`**silent** · \` ! e \` · exit 0\n\n\`\`\`text\n(no output)`)
  expect(w.written[0]).toContain(`**loud failure** · \` ! d \` · exit 2`)
})

Deno.test(`a flagged fact that also failed gives the secret-scan refusal, not its output`, async () => {
  const w = world({
    facts: `env: cat .env\n`,
    flagged: [`env`],
    facts_out: { [`cat .env`]: ran(`LEAK\n`, 1) },
  })
  expect(await main([`7`, FILE], w.deps)).toEqual({
    code: 1,
    text: `facts not written: the secret scan flagged: env`,
  })
  expect(w.written).toEqual([])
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
  expect(outcome.text).toBe(`facts not written: acme/ringmaster#7 is by stranger, not acme`)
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
    `facts not written: acme/ringmaster#7 changed while the facts ran; run it again`,
  )
  expect(w.written).toEqual([])
})

Deno.test(`a PR whose head moved while the facts ran is not overwritten`, async () => {
  const w = world({ headLater: `c`.repeat(40) })
  expect((await main([`7`, FILE], w.deps)).text).toBe(
    `facts not written: acme/ringmaster#7 changed while the facts ran; run it again`,
  )
  expect(w.written).toEqual([])
})

Deno.test(`a secret in a fact's command is masked in the written block`, async () => {
  const w = world({ facts: `api: curl -H 'Authorization: Bearer s3cr3tvalue42' x\n` })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`**api**`)
  expect(w.written[0]).not.toContain(`s3cr3tvalue42`)
})

Deno.test(`a body with Windows line endings keeps them around the replaced block`, () => {
  const body = `a\r\n${BEGIN}\r\nold\r\n${END}\r\nb\r\n`
  expect(replaceBlock(body, `X`)).toBe(`a\r\nX\r\nb\r\n`)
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

const CLAIM_FACTS = parseFacts(`known: deno task test\nother: deno task guards`)
const SHORT = HEAD.slice(0, 7)

/** The problems `checkClaims` finds in `body`, for the facts `known` and `other` at {@link HEAD}. */
function problems(body: string): string[] {
  return checkClaims(body, CLAIM_FACTS, HEAD)
}

Deno.test(`a body with no What changed or Checks heading has no claim problems`, () => {
  expect(problems(`## Why it matters\n\n- anything at all\n`)).toEqual([])
})

Deno.test(`a What changed bullet naming a known fact is fine`, () => {
  expect(problems(`## What changed\n\n- Adds the check (fact: known)\n`)).toEqual([])
})

Deno.test(`a bullet saying (fact: none) is fine`, () => {
  expect(problems(`## What changed\n\n- Renames a heading (fact: none)\n`)).toEqual([])
})

Deno.test(`(fact: none) under Checks is one problem per bullet, even beside a real marker`, () => {
  const said = `says (fact: none): name a fact that runs the check directly`
  const body = `## Checks\n- e2e (fact: none) (at ${SHORT})\n` +
    `- tests (fact: known) (fact: none) (fact: none) (at ${SHORT})\n`
  const expected = [
    `Checks: "- e2e (fact: none) (at ${SHORT})" ${said}`,
    `Checks: "- tests (fact: known) (fact: none) (fact: none) (at ${SHORT})" ${said}`,
  ]
  expect(problems(body)).toEqual(expected)
  // A facts file with a fact named `none` changes nothing.
  expect(checkClaims(body, parseFacts(`known: deno test\nnone: deno test`), HEAD)).toEqual(expected)
})

Deno.test(`a bullet with no marker is a problem naming its section and first line`, () => {
  expect(problems(`## What changed\n\n- Adds the check\n`)).toEqual([
    `What changed: "- Adds the check" names no fact`,
  ])
})

Deno.test(`a bullet naming an unknown fact is a problem naming it`, () => {
  const [problem, ...rest] = problems(`## What changed\n- Adds it (fact: unknown)\n`)
  expect(rest).toEqual([])
  expect(problem).toContain(`unknown`)
})

Deno.test(`a bullet with two markers, one unknown, is a problem naming the unknown one`, () => {
  const [problem, ...rest] = problems(`## What changed\n- Adds it (fact: known) (fact: nope)\n`)
  expect(rest).toEqual([])
  expect(problem).toContain(`names nope,`)
})

Deno.test(`a marker on a continuation line backs the bullet`, () => {
  expect(problems(`## What changed\n- Adds the check\n  and more (fact: known)\n`)).toEqual([])
})

Deno.test(`a nested bullet without a marker is a problem even under a backed parent`, () => {
  const found = problems(`## What changed\n- Parent (fact: known)\n  - Child\n`)
  expect(found).toEqual([`What changed: "- Child" names no fact`])
})

Deno.test(`a bullet inside a fenced code block of the section is ignored`, () => {
  expect(problems(`## What changed\n\n\`\`\`\n- not a claim\n\`\`\`\n~~~\n- nor this\n~~~\n`))
    .toEqual([])
})

Deno.test(`a marker in a second indented paragraph of a loose item backs the bullet`, () => {
  expect(problems(`## What changed\n\n- Adds it\n\n  More (fact: known)\n`)).toEqual([])
})

Deno.test(`a Checks item with marker and label after an indented fenced block passes`, () => {
  const body = `## Checks\n\n- Ran the tests\n\n  \`\`\`sh\n  deno task test\n  \`\`\`\n\n` +
    `  (fact: known) (at ${SHORT})\n`
  expect(problems(body)).toEqual([])
})

Deno.test(`a marker in inline code is ignored`, () => {
  expect(problems(`## What changed\n- Adds \`(fact: nope)\` (fact: known)\n`)).toEqual([])
  expect(problems(`## What changed\n- Adds \`(fact: known)\`\n`)).toEqual([
    `What changed: "- Adds \`(fact: known)\`" names no fact`,
  ])
})

Deno.test(`a blank line followed by an unindented line ends the bullet`, () => {
  expect(problems(`## What changed\n- Adds it\n\nMore (fact: known)\n`)).toEqual([
    `What changed: "- Adds it" names no fact`,
  ])
})

Deno.test(`an unindented fence after a bullet still ends it`, () => {
  const body = `## What changed\n- Adds it\n\`\`\`\ncode\n\`\`\`\n(fact: known)\n`
  expect(problems(body)).toEqual([`What changed: "- Adds it" names no fact`])
})

Deno.test(`a four-backtick fence holding a three-backtick line hides its bullet`, () => {
  const body = `## What changed\n\`\`\`\`\n\`\`\`\n- inside\n\`\`\`\n\`\`\`\`\n`
  expect(problems(body)).toEqual([])
})

Deno.test(`a tilde fence is not closed by backticks`, () => {
  expect(problems(`## What changed\n~~~\n\`\`\`\n- inside\n~~~\n`)).toEqual([])
})

Deno.test(`a fact marker inside an item's fenced block does not back the bullet`, () => {
  const body = `## What changed\n- Adds it\n  \`\`\`\n  (fact: known)\n  \`\`\`\n`
  expect(problems(body)).toEqual([`What changed: "- Adds it" names no fact`])
})

Deno.test(`an unclosed backtick run leaves the marker visible`, () => {
  expect(problems(`## What changed\n- a \` b (fact: known)\n`)).toEqual([])
})

Deno.test(`a bullet of 2,000 unmatched backtick runs of different lengths is checked`, () => {
  const ticks = Array.from({ length: 2_000 }, (_, i) => `\``.repeat(i + 1)).join(` `)
  expect(problems(`## What changed\n- ${ticks} (fact: known)\n`)).toEqual([])
})

Deno.test(`a Checks heading inside the Facts block opens no section`, () => {
  const body = `${BEGIN}\n## Checks\n\n- raw output\n${END}\n`
  expect(problems(body)).toEqual([])
})

Deno.test(`a bullet under another heading after the section is ignored`, () => {
  const body = `## What changed\n- Ok (fact: known)\n\n## Why it matters\n- no marker here\n`
  expect(problems(body)).toEqual([])
})

Deno.test(`a Checks bullet with a fact and the head's short sha is fine`, () => {
  expect(problems(`## Checks\n- tests pass (fact: known) (at ${SHORT})\n`)).toEqual([])
})

Deno.test(`a Checks label may be a longer prefix or the full sha, in uppercase`, () => {
  const label = (at: string) => `## Checks\n- tests pass (fact: known) (at ${at})\n`
  expect(problems(label(HEAD.slice(0, 12)))).toEqual([])
  expect(problems(label(HEAD))).toEqual([])
  expect(problems(label(`AAAAAAA`))).toEqual([])
})

Deno.test(`a Checks bullet with no (at ...) label is a problem`, () => {
  expect(problems(`## Checks\n- tests pass (fact: known)\n`)).toEqual([
    `Checks: "- tests pass (fact: known)" has no (at <short head>) label`,
  ])
})

Deno.test(`a Checks bullet labelled with another commit names both commits`, () => {
  const [problem, ...rest] = problems(`## Checks\n- tests pass (fact: known) (at abc1234)\n`)
  expect(rest).toEqual([])
  expect(problem).toContain(`ran at abc1234`)
  expect(problem).toContain(`the head is ${SHORT}`)
})

Deno.test(`a lowercase heading of another level still opens the Checks section`, () => {
  expect(problems(`### checks\n- tests pass (fact: known)\n`)).toHaveLength(1)
})

Deno.test(`a body with Windows line endings gives the same problems`, () => {
  const body =
    `## What changed\n\n- Bad\n-\n- Good (fact: known)\n\n## Checks\n- Run (fact: known)\n`
  expect(problems(body.replaceAll(`\n`, `\r\n`))).toEqual(problems(body))
  expect(problems(body)).toHaveLength(2)
})

Deno.test(`a fact marker with no closing parenthesis and 5,000 spaces is a problem`, () => {
  expect(problems(`## What changed\n- Bad (fact:${` `.repeat(5_000)}\n`)).toHaveLength(1)
})

Deno.test(`a fact marker stops at the next opening parenthesis`, () => {
  // A name that may span a `(` lets the regex backtrack over every later marker in the bullet.
  expect(problems(`## What changed\n- Good (fact: a (fact: known)\n`)).toEqual([])
})

Deno.test(`a body with bad claims is refused, listing each problem, before any fact runs`, async () => {
  const body = `## What changed\n- One\n- Two (fact: nope)\n`
  const w = world({ body })
  const out = await main([`7`, FILE], w.deps)
  expect(out.code).toBe(1)
  expect(out.text).toContain(
    `the body's claims need fixing:\n- What changed: "- One" names no fact`,
  )
  expect(out.text).toContain(`\n- What changed: "- Two (fact: nope)"`)
  expect(w.calls.some((c) => c.argv[0] === `grep`)).toBe(false)
  expect(w.calls.some((c) => c.argv[1] === `api` && c.argv.includes(`PATCH`))).toBe(false)
  expect(w.written).toEqual([])
})

for (
  const command of [
    `deno task ts:check`,
    `deno lint a.ts`,
    `deno fmt --check a.ts`,
    `bash infra/scripts/heavy.sh deno test a.test.ts`,
    `go test`,
    `go vet`,
    `cargo test`,
    `cargo check`,
    `cargo clippy`,
    `npm test`,
  ]
) {
  Deno.test(`a saved log can support What changed alongside direct Checks: ${command}`, async () => {
    const w = world({
      facts: `log: cat saved.log\nunit: ${command}`,
      body: `## What changed\n- One (fact: log)\n\n## Checks\n- Ok (fact: unit) (at ${SHORT})\n`,
    })
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    expect(w.written).toHaveLength(1)
  })
}

Deno.test(`writes evidence over REST when GraphQL quota is unavailable`, async () => {
  const w = world()
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome).toEqual({ code: 0, text: `facts written: 1 at ${HEAD} to acme/ringmaster#7` })
  const ghCalls = w.calls.filter((c) => c.argv[0] === `gh`)
  expect(ghCalls.length).toBe(4)
  expect(ghCalls.every((c) => c.argv[1] === `api` && c.argv[2] !== `graphql`)).toBe(true)
  expect(w.written).toHaveLength(1)
  expect(w.written[0]).toContain(BEGIN)
  expect(w.written[0]).toContain(END)
})

Deno.test(`treats a null REST PR body as empty when writing evidence`, async () => {
  const w = world({ body: null })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(0)
  expect(w.written).toHaveLength(1)
  expect(w.written[0]).toContain(BEGIN)
  expect(w.written[0]).toContain(END)
  expect(w.written[0]).not.toContain(`null`)
})

Deno.test(`a PR whose body changes from null to text while facts run is not overwritten`, async () => {
  const w = world({ body: null, bodyLater: `someone edited it` })
  expect((await main([`7`, FILE], w.deps)).text).toBe(
    `facts not written: acme/ringmaster#7 changed while the facts ran; run it again`,
  )
  expect(w.written).toEqual([])
  expect(await w.deps.retry(7).take()).toBeNull()
})

Deno.test(`refuses a malformed repo name from REST without reading the PR or writing`, async () => {
  const w = world()
  const exec = w.deps.exec
  w.deps.exec = (argv, options) => {
    if (argv.join(` `) === `gh api repos/{owner}/{repo} --jq .full_name`) {
      w.calls.push({ argv, cwd: options.cwd, clean: options.clean })
      return Promise.resolve(ran(`not-a-repo\n`))
    }
    return exec(argv, options)
  }
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`expected owner/repo, got not-a-repo`)
  expect(w.calls.some((c) => c.argv.some((a) => a.includes(`/pulls/`)))).toBe(false)
  expect(w.written).toEqual([])
})

Deno.test(`refuses a malformed PR payload from REST without writing`, async () => {
  const w = world()
  const exec = w.deps.exec
  w.deps.exec = (argv, options) => {
    if (argv.join(` `) === `gh api repos/acme/ringmaster/pulls/7`) {
      w.calls.push({ argv, cwd: options.cwd, clean: options.clean })
      return Promise.resolve(ran(JSON.stringify({ author: { login: `acme` } })))
    }
    return exec(argv, options)
  }
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`gh api repos/acme/ringmaster/pulls/7:`)
  expect(w.written).toEqual([])
})

Deno.test(`a failed REST PATCH refuses and removes the temp payload file`, async () => {
  const w = world()
  const removed: string[] = []
  const remove = w.deps.remove
  w.deps.remove = (path) => {
    removed.push(path)
    return remove(path)
  }
  const exec = w.deps.exec
  w.deps.exec = (argv, options) => {
    if (argv[0] === `gh` && argv[1] === `api` && argv.includes(`PATCH`)) {
      w.calls.push({ argv, cwd: options.cwd, clean: options.clean })
      return Promise.resolve(ran(``, 1, `HTTP 500`))
    }
    return exec(argv, options)
  }
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`gh api repos/acme/ringmaster/pulls/7 failed: HTTP 500`)
  expect(removed).toHaveLength(1)
  expect(w.written).toEqual([])
})

for (
  const [command, seconds, slot] of [
    [`bun run test a.test.ts`, 180, false],
    [`bun run test:integration file.ts`, 3000, false],
    [`bun run guards`, 3000, true],
    [`bash infra/scripts/heavy.sh bun run guards`, 3000, true],
    [`bash infra/scripts/heavy.sh bun run test:integration file.ts`, 3000, true],
    ...[`check`, `e2e`, `e2e:local`, `screens`, `lighthouse`].map((task) =>
      [`bun run ${task} file.ts`, 3000, true] as const
    ),
  ] as const
) {
  Deno.test(`bun fact budget for ${command} gives ${seconds}s${slot ? " after admission" : ""}`, async () => {
    const w = world({ facts: `proof: ${command}` })
    delete w.deps.factTimeoutMs
    const deadlines = new Map<AbortSignal, number>()
    using _ = stub(AbortSignal, `timeout`, (ms: number) => {
      const { signal } = new AbortController()
      deadlines.set(signal, ms)
      return signal
    })
    const exec = w.deps.exec
    const budgets: unknown[] = []
    w.deps.exec = (argv, options) => {
      if (options.clean) {
        budgets.push([argv, deadlines.get(options.signal), options.slot, options.slow])
      }
      return exec(argv, options)
    }
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    const words = command.split(` `)
    const end = words.findIndex((word) => word.endsWith(`heavy.sh`)) + 1
    expect(budgets).toEqual([[
      words.slice(end),
      (seconds + (slot ? 1805 : 0)) * 1000,
      slot ? { seconds, prefix: end ? words.slice(0, end) : undefined } : undefined,
      slot || seconds !== 180,
    ]])
    expect(w.written[0]).toContain(command)
  })
}

for (
  const command of [
    `bun run check`,
    `bun run guards`,
    `bun run test`,
    `bun run test:integration`,
    `bun run e2e`,
    `bun run e2e:local`,
    `bun run screens`,
    `bun run lighthouse`,
    `bash infra/scripts/heavy.sh bun run check`,
    `bun test`,
    `bun test a.test.ts`,
    `bun test -t foo a.test.ts`,
    `bun test --parallel=4`,
    `bun test --bail=1 --isolate --no-isolate`,
    `bash infra/scripts/heavy.sh bun test a.test.ts`,
    `oxlint`,
    `oxlint --type-aware .`,
    `oxlint -D correctness -f json .`,
    `oxlint -f=json .`,
    `oxlint --format=json .`,
    `node_modules/.bin/oxlint .`,
    `/abs/node_modules/.bin/oxlint -f json .`,
    `bash infra/scripts/heavy.sh oxlint .`,
    `dprint check`,
    `node_modules/.bin/dprint check`,
    `/abs/node_modules/.bin/dprint check src/a.ts`,
    `bash infra/scripts/heavy.sh dprint check`,
  ]
) {
  Deno.test(`Checks accept Bun toolchain ${command}`, async () => {
    const { code, w } = await cite(command)
    expect(code).toBe(0)
    expect(w.written[0]).toContain(`passed`)
  })
}

for (
  const command of [
    `bun run`,
    `bun run nope`,
    `bun run --if-present check`,
    `bun run --silent check`,
    `bun run --bun check`,
    `bun --cwd x run check`,
    `/usr/bin/bun run check`,
    `bun check`,
    `bun lint`,
    `bun fmt`,
    ...[`--pass-with-no-tests`, `--pass-with-no-tests=true`, `--changed`, `--changed=HEAD`, `-u`]
      .map((arg) => `bun test ${arg}`),
    ...[`--update-snapshots`, `--version`, `-v`, `-V`, `-tu`, `-bu`, `-ru`, `-vh`, `--help`, `-h`]
      .map((arg) => `bun test ${arg}`),
    ...[`--only`, `--shard=1/2`, `--shard=2/2`, `--shard=99/100`]
      .map((arg) => `bun test ${arg}`),
    `bash infra/scripts/heavy.sh bun test --only`,
    `! bun test`,
    ...[`--silent`, `--no-error-on-unmatched-pattern`, `--fix`, `--fix-suggestions`]
      .map((arg) => `oxlint ${arg} .`),
    ...[`--fix-dangerously`, `--fix-dry-run`, `--init`, `--rules`, `--print-config`, `--lsp`]
      .map((arg) => `oxlint ${arg}`),
    ...[
      `--version`,
      `-V`,
      `-qV`,
      `-qh`,
      `-f files`,
      `-f FILES`,
      `--format files`,
      `-f=files`,
      `--format=files`,
      `--format=FILES`,
      `-ffiles`,
    ]
      .map((arg) => `oxlint ${arg} .`),
    `oxlint --help`,
    `oxlint -h`,
    `! oxlint`,
    `dprint`,
    `dprint fmt`,
    ...[`--allow-no-files`, `--staged`, `--dirty`, `--version`, `-v`, `-V`, `-qV`, `-LV`, `--help`]
      .map((arg) => `dprint check ${arg}`),
    `! dprint check`,
  ]
) {
  Deno.test(`Checks refuse Bun toolchain ${command} and name what is accepted`, async () => {
    const { text, w } = await cite(command)
    expect(text).toBe(
      `facts not written: the body's claims need fixing:\n` +
        `- Checks: "- passed (at ${SHORT}) (fact: unit)": ${REFUSED}`,
    )
    expect(w.calls.some((c) => c.clean)).toBe(false)
  })
}

for (
  const command of [
    `oxlint`,
    `oxlint --type-aware .`,
    `node_modules/.bin/oxlint .`,
    `dprint check`,
    `node_modules/.bin/dprint check`,
    `bash infra/scripts/heavy.sh dprint check`,
  ]
) {
  Deno.test(`a silent passing ${command} is proof`, async () => {
    const { code, w } = await cite(command, ran(``))
    expect(code).toBe(0)
    expect(w.written[0]).toContain(`(no output)`)
  })
}

for (
  const [command, exitCode] of [
    [`oxlint`, 1],
    [`dprint check`, 14],
  ] as const
) {
  Deno.test(`a silent failing or timed out ${command} is not proof`, async () => {
    const failed = await cite(command, ran(``, exitCode))
    expect(failed.text).toContain(`unit: exit ${exitCode}`)
    expect(failed.w.written).toEqual([])
    const slow = world({
      facts: `unit: ${command}`,
      facts_out: { [command]: afterAbort(ran(``)) },
    })
    expect((await main([`7`, FILE], slow.deps)).text).toContain(`unit: timed out`)
    expect(slow.written).toEqual([])
  })
}

for (
  const [label, packageJson, bunOut, expectedCode, expectedText] of [
    [
      `matching bun version`,
      JSON.stringify({ packageManager: `bun@1.5.0` }),
      ran(`1.5.0\n`),
      0,
      `facts written:`,
    ],
    [
      `matching bun version with corepack hash`,
      JSON.stringify({ packageManager: `bun@1.5.0+sha256.abcdef` }),
      ran(`1.5.0\n`),
      0,
      `facts written:`,
    ],
    [
      `mismatched bun version`,
      JSON.stringify({ packageManager: `bun@1.5.0` }),
      ran(`1.4.4\n`),
      1,
      `package.json requires bun@1.5.0, host has bun 1.4.4`,
    ],
    [
      `bun --version fails`,
      JSON.stringify({ packageManager: `bun@1.5.0` }),
      ran(``, 127, `bun: not found`),
      1,
      `package.json requires bun@1.5.0, but bun --version failed: bun: not found`,
    ],
  ] as const
) {
  Deno.test(`packageManager check: ${label}`, async () => {
    const w = world({
      facts: `unit: bun test a.test.ts`,
      packageJson,
      facts_out: {
        [`bun --version`]: bunOut,
        [`bun test a.test.ts`]: ran(`1 pass\n`),
      },
    })
    const outcome = await main([`7`, FILE], w.deps)
    expect(outcome.code).toBe(expectedCode)
    expect(outcome.text).toContain(expectedText)
    if (expectedCode === 1) {
      expect(w.calls.some((c) => c.argv.join(` `) === `bun test a.test.ts`)).toBe(false)
      expect(w.written).toEqual([])
    }
  })
}

for (
  const [label, packageJson] of [
    [`absent package.json`, null],
    [`no packageManager field`, JSON.stringify({ name: `app` })],
    [`npm packageManager`, JSON.stringify({ packageManager: `npm@10.0.0` })],
    [`invalid JSON`, `{not json`],
  ] as const
) {
  Deno.test(`packageManager check skips bun --version for ${label}`, async () => {
    const w = world({
      facts: `unit: grep -c x a.ts`,
      packageJson,
    })
    const outcome = await main([`7`, FILE], w.deps)
    expect(outcome.code).toBe(0)
    expect(w.calls.some((c) => c.argv.join(` `) === `bun --version`)).toBe(false)
  })
}

Deno.test(`end-to-end Bun worktree runs bun run check, bun test, oxlint, and dprint check`, async () => {
  const facts = [
    `check: bun run check`,
    `unit: bun test a.test.ts`,
    `lint: oxlint`,
    `fmt: dprint check`,
  ].join(`\n`)
  const body = `<!-- agent -->\n\n## Checks\n\n` +
    `- check (at ${SHORT}) (fact: check)\n` +
    `- unit (at ${SHORT}) (fact: unit)\n` +
    `- lint (at ${SHORT}) (fact: lint)\n` +
    `- fmt (at ${SHORT}) (fact: fmt)\n`
  const w = world({
    facts,
    body,
    packageJson: JSON.stringify({ packageManager: `bun@1.5.0` }),
    facts_out: {
      [`bun --version`]: ran(`1.5.0\n`),
      [`bun run check`]: ran(`all checks passed\n`),
      [`bun test a.test.ts`]: ran(`1 pass\n`),
      [`oxlint`]: ran(``),
      [`dprint check`]: ran(``),
    },
  })
  const outcome = await main([`7`, FILE], w.deps)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(`facts written: 4`)
  expect(w.written[0]).toContain(`**check**`)
  expect(w.written[0]).toContain(`**unit**`)
  expect(w.written[0]).toContain(`**lint**`)
  expect(w.written[0]).toContain(`**fmt**`)
})

Deno.test(`passed check with 50 lines keeps last 3 lines and reports total line count`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`) + `\n`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(output) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(
    `\`\`\`text\n… cut to the last ${PASS_MAX_LINES} lines or ${PASS_MAX_CHARS} characters (50 lines total)\nline 48\nline 49\nline 50\n\`\`\``,
  )
})

Deno.test(`passed check with 1 line over 300 chars cuts to 300 chars and reports 1 line total`, async () => {
  const line = `x`.repeat(350) + `END`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(`${line}\n`) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  const expected = line.slice(-PASS_MAX_CHARS)
  expect(w.written[0]).toContain(
    `\`\`\`text\n… cut to the last ${PASS_MAX_LINES} lines or ${PASS_MAX_CHARS} characters (1 line total)\n${expected}\n\`\`\``,
  )
})

Deno.test(`passed check within 3 lines and 300 chars shows all lines with no truncation notice`, async () => {
  const output = `alpha\nbeta\ngamma\n`
  const w = world({ facts_out: { [`grep -c x a.ts`]: ran(output) } })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(`\`\`\`text\nalpha\nbeta\ngamma\n\`\`\``)
  expect(w.written[0]).not.toContain(`… cut to the last`)
})

Deno.test(`passed check with stdout and stderr over 3 lines stays within 3 lines and 300 chars`, async () => {
  const w = world({
    facts_out: { [`grep -c x a.ts`]: ran(`out 1\nout 2\n`, 0, `err 1\nerr 2\n`) },
  })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  const notice =
    `… cut to the last ${PASS_MAX_LINES} lines or ${PASS_MAX_CHARS} characters (4 lines total)`
  expect(w.written[0]).toContain(notice)
  const block = w.written[0].split(`\`\`\`text\n`)[1].split(`\n\`\`\``)[0]
  const body = block.slice(notice.length + 1)
  expect(body.length).toBeLessThanOrEqual(PASS_MAX_CHARS)
  expect(body.split(`\n`).length).toBeLessThanOrEqual(PASS_MAX_LINES)
})

Deno.test(`expected-failure command exiting non-zero with 50 lines keeps 40 lines`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `fail ${i + 1}`).join(`\n`) + `\n`
  const w = world({
    facts: `neg: ! grep -c x a.ts`,
    facts_out: { [`grep -c x a.ts`]: ran(output, 1) },
  })
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).toContain(
    `\`\`\`text\n… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\nfail 11\n`,
  )
  expect(w.written[0]).toContain(`fail 50\n\`\`\``)
})

Deno.test(`timed-out and failed checks in runFact keep 40 lines and 3000 chars`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`) + `\n`
  const [fact] = parseFacts(`check: grep -c x a.ts`)
  const failed = world({ facts_out: { [`grep -c x a.ts`]: ran(output, 1) } })
  const failRes = await runFact(fact, TREE, failed.deps)
  expect(failRes.output).toContain(
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\n`,
  )
  expect(failRes.output).toContain(`line 11\n`)
  expect(failRes.output).toContain(`line 50`)
  expect(failRes.fullOutput).toContain(`line 1\n`)

  const timedOut = world({ facts_out: { [`grep -c x a.ts`]: afterAbort(ran(output)) } })
  timedOut.deps.factTimeoutMs = 10
  const timeoutRes = await runFact(fact, TREE, timedOut.deps)
  expect(timeoutRes.timedOut).toBe(true)
  expect(timeoutRes.output).toContain(
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\n`,
  )
  expect(timeoutRes.output).toContain(`line 11\n`)
})

Deno.test(`secrets split across the 3-line or 300-char cut stay masked`, () => {
  const multiline = tailOutput(
    `password:\nsupersecret123\nok 1\nok 2`,
    ``,
    { maxLines: PASS_MAX_LINES, maxChars: PASS_MAX_CHARS, showLineCount: true },
  )
  expect(multiline).not.toContain(`supersecret123`)
  expect(multiline).toContain(`<REDACTED>`)

  const key = privateKeyLines([`MIIEvQIBADANBgkqhkiG9w0BAQEFAASC`, `secondkeyline`])
  const pem = tailOutput(
    [...key, `done`].join(`\n`),
    ``,
    { maxLines: PASS_MAX_LINES, maxChars: PASS_MAX_CHARS, showLineCount: true },
  )
  expect(pem).not.toContain(`secondkeyline`)
  expect(pem).not.toContain(`MIIEvQIBADANBgkqhkiG9w0BAQEFAASC`)

  const boundary = tailOutput(
    `${`a`.repeat(40)} password=${`s`.repeat(290)}`,
    ``,
    { maxLines: PASS_MAX_LINES, maxChars: PASS_MAX_CHARS, showLineCount: true },
  )
  expect(boundary).not.toContain(`s`.repeat(50))
  expect(boundary).toContain(`<REDACTED>`)
})

Deno.test(`main saves full output via saveOutput, logs path, and never writes path to PR body`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`) + `\n`
  const saved: { fileName: string; text: string }[] = []
  const logs: string[] = []
  const w = world({
    facts: `unit: ${unit}`,
    body: `## Checks\n- passed (at ${SHORT}) (fact: unit)`,
    facts_out: { [unit]: ran(output) },
  })
  w.deps.saveOutput = (fileName, text) => {
    saved.push({ fileName, text })
    return Promise.resolve(`/private/notes/facts-output/${fileName}`)
  }
  w.deps.log = (line) => logs.push(line)
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(saved).toHaveLength(1)
  expect(saved[0].fileName).toBe(`unit.log`)
  expect(saved[0].text.split(`\n`)).toHaveLength(50)
  expect(logs).toContain(`fact unit: full output at /private/notes/facts-output/unit.log`)
  expect(w.written[0]).not.toContain(`/private/notes/facts-output`)
  expect(w.written[0]).toContain(`(50 lines total)`)
})

Deno.test(`factOutputFileName sanitizes unsafe characters and deduplicates names`, () => {
  expect(factOutputFileName(`hooks:install`, 0)).toBe(`hooks-install.log`)
  expect(factOutputFileName(`hooks:install`, 1)).toBe(`hooks-install-2.log`)
  expect(factOutputFileName(`../a/b`, 0)).toBe(`a-b.log`)
  expect(factOutputFileName(`  my check  `, 0)).toBe(`my-check.log`)
  expect(factOutputFileName(`...`, 0)).toBe(`fact.log`)
  expect(factOutputFileName(`a`.repeat(80), 0)).toBe(`${`a`.repeat(60)}.log`)
  expect(factOutputFileName(`../a/b`, 0)).not.toContain(`..`)
  expect(factOutputFileName(`../a/b`, 0)).not.toContain(`/`)
})

Deno.test(`main gives duplicate fact names distinct output filenames even with different commands`, async () => {
  const saved: string[] = []
  const w = world({
    facts: `dup: echo one\ndup: echo two`,
    facts_out: { [`echo one`]: ran(`one`), [`echo two`]: ran(`two`) },
  })
  w.deps.saveOutput = (fileName) => {
    saved.push(fileName)
    return Promise.resolve(`/tmp/notes/facts-output/${fileName}`)
  }
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(saved).toEqual([`dup.log`, `dup-2.log`])
})

Deno.test(`main avoids filename collisions between duplicate names and suffixed names`, async () => {
  const saved: string[] = []
  const w = world({
    facts: `a: echo one\na: echo two\na-2: echo three`,
    facts_out: {
      [`echo one`]: ran(`one`),
      [`echo two`]: ran(`two`),
      [`echo three`]: ran(`three`),
    },
  })
  w.deps.saveOutput = (fileName) => {
    saved.push(fileName)
    return Promise.resolve(`/tmp/notes/facts-output/${fileName}`)
  }
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(saved).toHaveLength(3)
  expect(new Set(saved).size).toBe(3)
  expect(saved).toEqual([`a.log`, `a-2.log`, `a-2-2.log`])
})

Deno.test(`killed and did-not-start facts in runFact keep 40-line long form`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`) + `\n`
  const [fact] = parseFacts(`check: grep -c x a.ts`)

  const killed = world({
    facts_out: {
      [`grep -c x a.ts`]: {
        success: false,
        code: 137,
        signal: `SIGKILL`,
        stdout: output,
        stderr: ``,
      },
    },
  })
  const killedRes = await runFact(fact, TREE, killed.deps)
  expect(killedRes.status).toBe(`killed by SIGKILL`)
  expect(killedRes.output).toContain(
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\n`,
  )
  expect(killedRes.output).toContain(`line 11\n`)
  expect(killedRes.output).toContain(`line 50`)

  const notStarted = world({
    facts_out: {
      [`grep -c x a.ts`]: {
        success: false,
        code: 127,
        error: `ENOENT`,
        stdout: output,
        stderr: ``,
      },
    },
  })
  const notStartedRes = await runFact(fact, TREE, notStarted.deps)
  expect(notStartedRes.status).toBe(`did not start: ENOENT`)
  expect(notStartedRes.output).toContain(
    `… cut to the last ${MAX_LINES} lines or ${MAX_CHARS} characters\n`,
  )
  expect(notStartedRes.output).toContain(`line 11\n`)
  expect(notStartedRes.output).toContain(`line 50`)
})

Deno.test(`main succeeds without a saved-path log line when saveOutput returns null or rejects`, async () => {
  for (const mode of [`null`, `reject`] as const) {
    const logs: string[] = []
    const w = world({
      facts: `unit: ${unit}`,
      body: `## Checks\n- passed (at ${SHORT}) (fact: unit)`,
      facts_out: { [unit]: ran(`ok | 1 passed\n`) },
    })
    w.deps.saveOutput = () =>
      mode === `null` ? Promise.resolve(null) : Promise.reject(new Error(`disk full`))
    w.deps.log = (line) => logs.push(line)
    expect((await main([`7`, FILE], w.deps)).code).toBe(0)
    expect(w.written).toHaveLength(1)
    expect(logs.some((line) => line.includes(`full output at`))).toBe(false)
  }
})

Deno.test(`stderr-only passed output is shortened and saved, while silent deno check skips saveOutput`, async () => {
  const stderr = Array.from({ length: 10 }, (_, i) => `warn ${i + 1}`).join(`\n`) + `\n`
  const saved: { fileName: string; text: string }[] = []
  const w = world({
    facts: `warn: grep -c x a.ts\ntypes: deno check a.ts`,
    body: `## Checks\n- passed (at ${SHORT}) (fact: types)`,
    facts_out: {
      [`grep -c x a.ts`]: ran(``, 0, stderr),
      [`deno check a.ts`]: ran(``),
    },
  })
  w.deps.saveOutput = (fileName, text) => {
    saved.push({ fileName, text })
    return Promise.resolve(`/private/notes/facts-output/${fileName}`)
  }
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(saved).toHaveLength(1)
  expect(saved[0].fileName).toBe(`warn.log`)
  expect(saved[0].text).toContain(`stderr:\nwarn 1`)
  expect(w.written[0]).toContain(
    `… cut to the last ${PASS_MAX_LINES} lines or ${PASS_MAX_CHARS} characters (10 lines total)`,
  )
  expect(w.written[0]).toContain(`exit 0, no output`)
})

Deno.test(`retry cache version bump rejects v6 proof and reuses v7 short-form proof`, async () => {
  const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`) + `\n`
  const facts = `unit: ${unit}`
  const body = `## Checks\n- passed (at ${SHORT}) (fact: unit)`
  const w = world({ facts, body, facts_out: { [unit]: ran(output) } })
  const oldScope = JSON.stringify([6, `acme/ringmaster`, 7, TREE, `acme`])
  const id = await sha256Hex(JSON.stringify([`unit`, unit]))
  const oldPayload = JSON.stringify({
    head: HEAD,
    retryBody: await sha256Hex(body),
    proofs: [{ key: `${id}:0`, section: `OLD_V6_LONG_SECTION`, tested: HEAD }],
  })
  const v6Entry = await sha256Hex(oldScope + oldPayload) + oldPayload
  let stored: string | null = v6Entry
  w.deps.retry = () => ({
    take: () => {
      const value = stored
      stored = null
      return Promise.resolve(value)
    },
    write: (text) => {
      stored = text
      return Promise.resolve()
    },
  })
  // First run must ignore v6 proof and run fresh in short form.
  expect((await main([`7`, FILE], w.deps)).code).toBe(0)
  expect(w.written[0]).not.toContain(`OLD_V6_LONG_SECTION`)
  expect(w.written[0]).toContain(`(50 lines total)`)

  // Second run with the same v7 retry entry reuses the short-form proof.
  const second = world({ facts, body, facts_out: { [unit]: ran(`should not run`) } })
  const v7Scope = JSON.stringify([7, `acme/ringmaster`, 7, TREE, `acme`])
  const newPayload = JSON.stringify({
    head: HEAD,
    retryBody: await sha256Hex(body),
    proofs: [{ key: `${id}:0`, section: `NEW_V7_SHORT_SECTION`, tested: HEAD }],
  })
  let v7Stored: string | null = await sha256Hex(v7Scope + newPayload) + newPayload
  second.deps.retry = () => ({
    take: () => {
      const value = v7Stored
      v7Stored = null
      return Promise.resolve(value)
    },
    write: (text) => {
      v7Stored = text
      return Promise.resolve()
    },
  })
  expect((await main([`7`, FILE], second.deps)).code).toBe(0)
  expect(second.written[0]).toContain(`NEW_V7_SHORT_SECTION`)
  expect(second.written[0]).not.toContain(`should not run`)
})
