/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"
import { messageHookCommand } from "./claude-args.ts"
import { messageFile, messageText } from "./message-request.ts"

/** Runs the message hook with `sh -c` as Claude Code does: its exit code and its two outputs. */
async function runHook(messagesDir: string) {
  const out = await new Deno.Command(`sh`, {
    args: [`-c`, messageHookCommand(messagesDir)],
    stdout: `piped`,
    stderr: `piped`,
  }).output()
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
    expect(await runHook(dir)).toEqual(NOTHING)
    expect(await runHook(join(dir, `absent`))).toEqual(NOTHING)
  })
})

Deno.test(`the message hook shows one message once on stderr with exit 2, then removes it`, async () => {
  await inFolder(async (dir) => {
    const text = messageText(AT, `Skip the docs part.`)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), text)
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: text })
    expect(names(dir)).toEqual([])
    expect(await runHook(dir)).toEqual(NOTHING)
  })
})

Deno.test(`the message hook shows two messages in id order, removes both, then exits 0`, async () => {
  await inFolder(async (dir) => {
    const first = messageText(AT, `first`)
    const second = messageText(AT, `second`)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000002`), second)
    await Deno.writeTextFile(messageFile(dir, `019a0000-0000-7000-8000-000000000001`), first)
    expect(await runHook(dir)).toEqual({ code: 2, stdout: ``, stderr: first + second })
    expect(names(dir)).toEqual([])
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
    expect(names(dir)).toEqual([])
  })
})
