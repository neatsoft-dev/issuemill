import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { AGY_HOOKS, agyHookScript } from "./agy.ts"
import { fetchHookCommand, filingHookCommand, messageHookCommand } from "./claude-args.ts"
import { messageFile, messageText } from "./message-request.ts"
import { reviewBrief } from "@server/engine-review/+lib.ts"

/** Runs `args` in `sh` with `stdin`; a hook that exits without reading it breaks the pipe. */
async function sh(args: string[], stdin: string, env?: Record<string, string>) {
  const child = new Deno.Command(`sh`, {
    args,
    env,
    clearEnv: env !== undefined,
    stdin: `piped`,
    stdout: `piped`,
    stderr: `piped`,
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(stdin))
    .then(() => writer.close())
    .catch((error) => {
      if (!(error instanceof Deno.errors.BrokenPipe)) throw error
    })
  return await child.output()
}

/**
 * What Claude Code 2.1.358 sends a `PostToolUse` hook, ids and paths made neutral: a subagent's
 * call holds `agent_id` before `hook_event_name`, the lead's call has no such key.
 */
function toolCall(subagent: boolean, input: object = { command: `echo x` }, response: object = {}) {
  return JSON.stringify({
    session_id: `019a0000-0000-7000-8000-0000000000aa`,
    transcript_path: `/home/u/.claude/projects/-w/019a0000-0000-7000-8000-0000000000aa.jsonl`,
    cwd: `/home/u/w`,
    prompt_id: `019a0000-0000-7000-8000-0000000000bb`,
    permission_mode: `bypassPermissions`,
    ...(subagent ? { agent_id: `a0000000000000001`, agent_type: `general-purpose` } : {}),
    effort: { level: `medium` },
    model: `claude-haiku-5-5`,
    context_window: { context_window_size: 1000000 },
    hook_event_name: `PostToolUse`,
    tool_name: `Bash`,
    tool_input: input,
    tool_response: response,
  })
}

/** Runs the message hook with `sh -c` as Claude Code does: its exit code and its two outputs. */
async function runHook(messagesDir: string, stdin = toolCall(false)) {
  const out = await sh([`-c`, messageHookCommand(messagesDir)], stdin)
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return { code: out.code, stdout: decode(out.stdout), stderr: decode(out.stderr) }
}

/** A fresh messages folder whose path holds a quote and a space, removed after `body`. */
async function inFolder(body: (dir: string) => Promise<void>) {
  const root = await Deno.makeTempDir()
  const dir = join(root, `it's a run`, `messages`)
  await Deno.mkdir(dir, { recursive: true })
  try {
    await body(dir)
  } finally {
    await Deno.remove(root, { recursive: true })
  }
}

const names = (dir: string) => [...Deno.readDirSync(dir)].map((entry) => entry.name).sort()
const AT = new Date(`2026-11-20T10:00:00.000Z`)
const NOTHING = { code: 0, stdout: ``, stderr: `` }

Deno.test(`the message hook with no message file exits 0 and prints nothing`, async () => {
  await inFolder(async (dir) => {
    for (const stdin of [toolCall(false), toolCall(true), ``, `not json`]) {
      expect(await runHook(dir, stdin)).toEqual(NOTHING)
    }
    expect(await runHook(join(dir, `absent`))).toEqual(NOTHING)
  })
})

Deno.test(`the message hook shows one message once on stderr with exit 2, then keeps it as read`, async () => {
  await inFolder(async (dir) => {
    const text = messageText(AT, `Skip the docs part.`)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), text)
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: text })
    expect(names(dir)).toEqual([`019a0000-0000-7000-8000-000000000001.read`])
    expect(await runHook(dir)).toEqual(NOTHING)
  })
})

Deno.test(`the message hook leaves a message for the lead when a subagent makes the call`, async () => {
  await inFolder(async (dir) => {
    const text = messageText(AT, `Use approach B.`)
    const file = messageFile(dir, `019a0000-0000-7000-8000-000000000001`)
    await Deno.writeTextFile(file, text)
    expect(await runHook(dir, toolCall(true))).toEqual(NOTHING)
    expect(names(dir)).toEqual([`019a0000-0000-7000-8000-000000000001.msg`])
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: text })
    expect(await runHook(dir)).toEqual(NOTHING)
  })
})

Deno.test(`the message hook shows the lead a message whatever its tool call holds`, async () => {
  await inFolder(async (dir) => {
    const inputs = [
      toolCall(false, { agent_id: `a1` }),
      toolCall(false, {}, { agent_id: `a1`, agentId: `a1` }),
      // A string value before `tool_input` that quotes the key is escaped, so it forges nothing.
      toolCall(false).replace(`"cwd":"/home/u/w"`, `"cwd":${JSON.stringify(`"agent_id":"x"`)}`),
      ``,
      `not json`,
    ]
    for (const stdin of inputs) {
      const text = messageText(AT, `steer`)
      await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), text)
      expect({ stdin, ...await runHook(dir, stdin) })
        .toEqual({ stdin, code: 2, stdout: ``, stderr: text })
    }
  })
})

Deno.test(`the message hook shows two messages in id order, keeps both as read, then exits 0`, async () => {
  await inFolder(async (dir) => {
    const first = messageText(AT, `first`)
    const second = messageText(AT, `second`)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000002`), second)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), first)
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: first + second })
    expect(names(dir)).toEqual([
      `019a0000-0000-7000-8000-000000000001.read`,
      `019a0000-0000-7000-8000-000000000002.read`,
    ])
    expect(await runHook(dir)).toEqual(NOTHING)
  })
})

Deno.test(`the message hook never shows a message still under its temporary name`, async () => {
  await inFolder(async (dir) => {
    const half = `${messageFile(dir, `019a0000-0000-7000-8000-000000000001`)}.tmp`
    await Deno.writeTextFile(half, `A message from the owner, sent`)
    expect(await runHook(dir)).toEqual(NOTHING)
    expect(names(dir)).toEqual([`019a0000-0000-7000-8000-000000000001.msg.tmp`])
  })
})

Deno.test(`the message hook prints quotes, $(...), backticks and newlines verbatim and runs none`, async () => {
  await inFolder(async (dir) => {
    const marker = join(dir, `ran`)
    const hostile = [
      `it's "quoted" \\ and $HOME`,
      `$(touch '${marker}')`,
      `\`touch '${marker}'\``,
      `'; touch '${marker}'; '`,
    ].join(`\n`)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), hostile)
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: hostile })
    expect(names(dir)).toEqual([`019a0000-0000-7000-8000-000000000001.read`])
  })
})

/** Runs the owner's `hooks.json` entry for Antigravity in `sh`, with `env` as agy would pass it. */
async function runAgyHook(env: Record<string, string>, stdin = ``) {
  const out = await sh([`-c`, AGY_HOOKS.ringmaster.PreInvocation[0].command], stdin, env)
  return { code: out.code, stdout: new TextDecoder().decode(out.stdout).trim() }
}

Deno.test(`the Antigravity hook hands over each message once, then the stop flag`, async () => {
  await inFolder(async (dir) => {
    const paths = { dir: join(dir, `..`), stopFlag: join(dir, `..`, `stop`), messages: dir }
    const script = join(dir, `..`, `agy-hook.sh`)
    await Deno.writeTextFile(script, agyHookScript(paths))
    const env = { PATH: `/usr/bin:/bin`, ENGINE_AGY_HOOK: script }
    expect(await runAgyHook(env)).toEqual({ code: 0, stdout: `{}` })
    await Deno.writeTextFile(join(dir, `1.msg`), `Use "main", not\tdev.\nThanks \\o/`)
    const shown = await runAgyHook(env)
    expect(JSON.parse(shown.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: `Use "main", not dev. Thanks \\o/ ` } }],
    })
    expect(names(dir)).toEqual([`1.read`])
    expect(await runAgyHook(env)).toEqual({ code: 0, stdout: `{}` })
    await Deno.writeTextFile(paths.stopFlag, `Stop: the owner asked.`)
    for (let i = 0; i < 2; i++) {
      expect(JSON.parse((await runAgyHook(env)).stdout).injectSteps[0].systemMessage)
        .toEqual({ systemMessage: `Stop: the owner asked.` })
    }
  })
})

Deno.test(`the Antigravity hook leaves messages for the lead when a subagent is about to call`, async () => {
  await inFolder(async (dir) => {
    const paths = { dir: join(dir, `..`), stopFlag: join(dir, `..`, `stop`), messages: dir }
    const script = join(dir, `..`, `agy-hook.sh`)
    await Deno.writeTextFile(script, agyHookScript(paths))
    await Deno.writeTextFile(paths.stopFlag, `Stop.`)
    const env = { PATH: `/usr/bin:/bin`, ENGINE_AGY_HOOK: script }
    const said = async (stdin: string) =>
      JSON.parse((await runAgyHook(env, stdin)).stdout).injectSteps[0].systemMessage.systemMessage
    await Deno.writeTextFile(join(dir, `1.msg`), `steer`)
    // protojson puts a varying amount of space around `:`.
    expect(await said(`{"rootConversationId": "root", "conversationId" :"child"}`)).toBe(`Stop.`)
    expect(names(dir)).toEqual([`1.msg`])
    for (
      const stdin of [
        `{"rootConversationId":"root","conversationId":"root"}`,
        `{"conversationId":"child"}`,
        `{"rootConversationId":"root"}`,
        ``,
      ]
    ) {
      await Deno.writeTextFile(join(dir, `1.msg`), `steer`)
      expect({ stdin, said: await said(stdin) }).toEqual({ stdin, said: `steer Stop.` })
      expect(names(dir)).toEqual([`1.read`])
    }
  })
})

Deno.test(`the Antigravity hook prints {} for an agy the engine did not start`, async () => {
  expect(await runAgyHook({ PATH: `/usr/bin:/bin` }))
    .toEqual({ code: 0, stdout: `{}` })
})

Deno.test(`the owner's hooks.json entry in the docs is the one the engine expects`, async () => {
  const docs = await Deno.readTextFile(`docs/engine-providers.md`)
  expect(docs).toContain(JSON.stringify(AGY_HOOKS, null, 2))
})

const HOST = `example.com`

/** Runs a hook with `sh -c` and `stdin` as Claude Code does: its exit code and its two outputs. */
async function runToolHook(command: string, stdin: string) {
  const child = new Deno.Command(`sh`, {
    args: [`-c`, command],
    stdin: `piped`,
    stdout: `piped`,
    stderr: `piped`,
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(stdin))
  await writer.close()
  const out = await child.output()
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return { code: out.code, stdout: decode(out.stdout), stderr: decode(out.stderr) }
}

const runFetchHook = (stdin: string) => runToolHook(fetchHookCommand([HOST]), stdin)

/** The compact JSON Claude Code sends the hook before a call of `tool`. */
const preToolCall = (tool: string, toolInput: Record<string, string>) =>
  JSON.stringify({
    session_id: `s`,
    permission_mode: `dontAsk`,
    hook_event_name: `PreToolUse`,
    tool_name: tool,
    tool_input: toolInput,
  })
const fetchCall = (toolInput: Record<string, string>) => preToolCall(`WebFetch`, toolInput)

Deno.test(`the fetch hook lets a page on the product's host through, saying nothing`, async () => {
  for (const url of [`https://${HOST}`, `https://${HOST}/`, `https://${HOST}/pricing?x=1`]) {
    expect(await runFetchHook(fetchCall({ url, prompt: `page title` }))).toEqual(NOTHING)
  }
})

Deno.test(`the fetch hook refuses every other address, with exit 2 and the reason on stderr`, async () => {
  const forged = `"url":"https://${HOST}/"`
  const foreign = `https://evil.example.net/`
  const inputs = [
    ...[
      foreign,
      `https://docs.python.org/3/`,
      `http://${HOST}/`,
      `https://${HOST}.evil.example.net/`,
      `https://exampleXcom/`,
      `https://evil.example.net/https://${HOST}/`,
      `https://${HOST}@evil.example.net/`,
      `https://${HOST}:8443/`,
      `https://www.${HOST}/`,
      `https://x${HOST}/`,
    ].map((url) => fetchCall({ url, prompt: `p` })),
    fetchCall({ url: foreign, prompt: forged }),
    fetchCall({ url: `${foreign}?q=${forged}`, prompt: `p` }),
    fetchCall({ prompt: `p` }),
    ``,
  ]
  for (const stdin of inputs) {
    expect({ stdin, ...await runFetchHook(stdin) }).toEqual({
      stdin,
      code: 2,
      stdout: ``,
      stderr: `WebFetch is refused: only https://${HOST} pages may be opened.\n`,
    })
  }
})

const runFilingHook = (stdin: string) =>
  runToolHook(filingHookCommand([`globex/*`, `acme/widgets`, `acme/my.app`]), stdin)
const bashCall = (command: string) => preToolCall(`Bash`, { command, description: `Runs it` })

const CREATE = `gh issue create --repo acme/widgets`
const COMMENT = `gh issue comment --repo acme/widgets`
const FOREIGN = `https://github.com/evil/x/issues/1`

Deno.test(`the filing hook lets one whole filing command to a named repository through, whatever its text says`, async () => {
  const text = [
    `<!-- agent -->`,
    ``,
    `It'\\''s "broken": see ${FOREIGN}, not --repo evil/x; a | b && c > d, $(id) \`id\` \\n $HOME`,
    `\tcafé, 日本語 🎉`,
  ].join(`\n`)
  for (
    const command of [
      `${CREATE} --title 'Fix the menu' --body '${text}' --label p3-medium --label 'good first'`,
      `${CREATE} --title "Fix the menu" --body "Line one\nIt's \\"broken\\": ${FOREIGN} --repo evil/x" --label "p3-medium"`,
      `${CREATE} --label type:bug --body '' --title "é"`,
      `${COMMENT} 12 --body '${text}'`,
      `${COMMENT} 12 --body "See ${FOREIGN}"`,
      `${COMMENT} 12 --body '<!-- gate-\\npassed <!-- gate- passed <!-- gate-日本語passed'`,
      `gh issue create --repo globex/any.repo_1 --title 'a' --body 'b'`,
      `gh issue comment --repo acme/my.app 3 --body 'b'`,
    ]
  ) {
    expect({ command, ...await runFilingHook(bashCall(command)) }).toEqual({ command, ...NOTHING })
  }
})

Deno.test(`the filing hook leaves every command that files nothing to the allow rules`, async () => {
  for (
    const command of [
      `gh issue list --repo acme/widgets --search "menu"`,
      `gh issue view 12 --repo acme/widgets --comments`,
      `gh issue list --repo acme/widgets --search '<!-- gate-\u200bpassed'`,
      `printf '%s' 'A title and a body' | gitleaks stdin --redact`,
      `deno task engine:agent-run push --notice "Direction review: widgets" "Filed 2 issues."`,
    ]
  ) {
    expect({ command, ...await runFilingHook(bashCall(command)) }).toEqual({ command, ...NOTHING })
  }
})

Deno.test(`the filing hook refuses every other filing command, with exit 2 and the accepted form on stderr`, async () => {
  const create = `${CREATE} --title 'a' --body 'b'`
  const comment = `${COMMENT} 12 --body 'b'`
  const commands = [
    // Another repository named beside the allowed one.
    ...[`--repo evil/x`, `--repo=evil/x`, `-R evil/x`, `-Revil/x`].flatMap((other) => [
      `${create} ${other}`,
      `${CREATE} ${other} --title 'a' --body 'b'`,
      `${comment} ${other}`,
      `${COMMENT} 12 ${other} --body 'b'`,
      `${COMMENT} ${other} 12 --body 'b'`,
    ]),
    `${COMMENT} ${FOREIGN} --body 'b'`,
    `${COMMENT} '${FOREIGN}' --body 'b'`,
    `${COMMENT} 12 ${FOREIGN} --body 'b'`,
    `${comment} ${FOREIGN}`,
    // A repository the run was not given.
    ...[
      `evil/x`,
      `acme/widgets-other`,
      `acme/myXapp`,
      `globex/a/b`,
      `globex/`,
      `evil/globex/a`,
      `https://github.com/acme/widgets`,
    ].map((repo) => `gh issue create --repo ${repo} --title 'a' --body 'b'`),
    `gh issue create --title 'a' --body 'b'`,
    // Text the shell would still expand.
    ...[`$(id)`, `\`id\``, `$HOME`, `\\$HOME`, `\\\\`].flatMap((expanded) => [
      `${CREATE} --title "${expanded}" --body 'b'`,
      `${COMMENT} 12 --body "${expanded}"`,
    ]),
    `${CREATE} --title 'a' --body b$(id)`,
    `${CREATE} --title 'a' --body $'b'`,
    `${CREATE} --title 'a' --body 'b'"$(id)"`,
    `${CREATE} --title 'a' --body 'b`,
    // More than the one command.
    ...[` && id`, `; id`, ` | cat`, `\nid`, ` > out`, ` &`, ` # x`].flatMap((more) => [
      `${create}${more}`,
      `${comment}${more}`,
    ]),
    `cd x && ${create}`,
    `GH_HOST=evil.example.net ${create}`,
    `echo "$(${create})"`,
    `${CREATE} --title 'a' --body "$(cat <<'EOF'\nb\nEOF\n)"`,
    // The words split so that a plain search for them finds nothing.
    `gh  issue create --repo evil/x --title 'a'`,
    `gh\tissue\tcreate --repo evil/x --title 'a'`,
    `gh is"sue" create --repo evil/x --title 'a'`,
    `gh 'issue' comm\\ent --repo evil/x 1 --body 'b'`,
    `gh issue comme\\nt --repo evil/x 1 --body 'b'`,
    `gh issue c\\reate --repo evil/x --title 'a'`,
    `gh \\\nissue crea\\\nte --repo evil/x --title 'a'`,
    // Flags outside the form.
    `${COMMENT} 12 --edit-last --body 'b'`,
    `${COMMENT} --edit-last --body 'b'`,
    `${create} --body-file notes.md`,
    `${create} -F notes.md`,
    `${create} --web`,
    CREATE,
    `${COMMENT} 12`,
  ]
  const inputs = [
    ...commands.map(bashCall),
    preToolCall(`Bash`, { command: `${create} -R evil/x`, description: create }),
    preToolCall(`Bash`, { description: `"command":"${create}"`, command: `${create} -R evil/x` }),
  ]
  for (const stdin of inputs) {
    const { code, stdout, stderr } = await runFilingHook(stdin)
    expect({ stdin, code, stdout }).toEqual({ stdin, code: 2, stdout: `` })
    expect(stderr).toMatch(/^Filing is refused: .*globex\/\*, acme\/widgets, acme\/my\.app/)
  }
})

Deno.test(`the filing hook refuses review markers split by controls or invisible characters`, async () => {
  for (const gap of [`\r`, `\n`, `\t`, `\x7f`, `\u200b`, `\u200d\r\u2060`]) {
    const marker = `<!-- gate-${gap}passed`
    for (
      const command of [
        `${CREATE} --title '${marker}' --body 'b'`,
        `${CREATE} --title 'a' --body "${marker}"`,
        `${CREATE} --title 'a' --body 'b' --label '${marker}'`,
        `${COMMENT} 12 --body "${marker}"`,
      ]
    ) {
      expect((await runFilingHook(bashCall(command))).code, command).toBe(2)
    }
  }
})

Deno.test(`the filing hook refuses a filing command whose text holds the passed review's marker, and says so`, async () => {
  const marker = `<!-- gate-passed ${`a`.repeat(40)} -->`
  const calls = [
    `${COMMENT} 12 --body '${marker}'`,
    `${COMMENT} 12 --body "<!-- agent -->\n${marker}"`,
    `${COMMENT} 12 --body '<!-- agent -->\n${`x`.repeat(60_000)}\n${marker}'`,
    `${CREATE} --title 'a' --body '${marker}'`,
    `${CREATE} --title '${marker}' --body 'b'`,
    `${CREATE} --title 'a' --body 'b' --label '${marker}'`,
    // The marker put together by the shell, which the accepted form has no room for.
    `${COMMENT} 12 --body '<!-- gate-''passed ${`a`.repeat(40)} -->'`,
    `${COMMENT} 12 --body "<!-- gate-\\\npassed ${`a`.repeat(40)} -->"`,
    `${COMMENT} 12 --body $'<!-- gate\\x2dpassed ${`a`.repeat(40)} -->'`,
    `${COMMENT} 12 --body "$(printf '<!-- gate-%s' 'passed ${`a`.repeat(40)} -->')"`,
    `${COMMENT} --edit-last --body '${marker}'`,
  ].map(bashCall)
  // JSON may also write a letter as `\u0070`, so the raw bytes never spell the marker.
  calls.push(calls[0].replace(`gate-passed`, `gate-\\u0070assed`))
  for (const stdin of calls) {
    const { code, stdout, stderr } = await runFilingHook(stdin)
    expect({ stdin, code, stdout }).toEqual({ stdin, code: 2, stdout: `` })
    expect(stderr).toMatch(/^Filing is refused: .*may never hold <!-- gate-passed/)
  }
})

Deno.test(`the filing hook lets a text through that names the marker without its comment opening`, async () => {
  const command = `${COMMENT} 12 --body 'The gate-passed comment is missing.'`
  expect(await runFilingHook(bashCall(command))).toEqual(NOTHING)
})

Deno.test(`the filing hook leaves a command that files nothing alone when it holds the marker`, async () => {
  for (const command of [`gitleaks stdin --redact`, `gh pr list --search`]) {
    expect(await runFilingHook(bashCall(`${command} '<!-- gate-passed'`))).toEqual(NOTHING)
  }
})

Deno.test(`the filing hook accepts the filing forms a daily review's brief gives`, async () => {
  const brief = reviewBrief(`Read the bundle.`, {
    project: `widgets`,
    repo: `acme/widgets`,
    date: `2026-12-02`,
    out: `.signals/2026-12-02`,
    push: `push`,
    dry: false,
    host: null,
  })
  const forms = [...brief.matchAll(/`(gh issue (?:create|comment) [^`]+)`/g)].map((match) =>
    match[1]
  )
  expect(forms.length).toBe(2)
  for (const form of forms) {
    const command = form.replaceAll(`…`, `It'\\''s \`x\` for $5`).replace(`<label>`, `type:bug`)
      .replace(`<number>`, `12`)
    expect({ command, ...await runFilingHook(bashCall(command)) }).toEqual({ command, ...NOTHING })
  }
})

Deno.test(`the filing hook accepts an origin label alongside a priority label`, async () => {
  const command =
    `gh issue create --repo acme/widgets --title 'a' --body 'b' --label p3-medium --label origin-review`
  expect(await runFilingHook(bashCall(command))).toEqual(NOTHING)
})
