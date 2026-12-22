/**
 * The rounds of apps/mpa/lighthouse/run.sh, run for real in a temp folder with fakes first on PATH:
 * `deno` (the servers and Lighthouse CI; remeasure.ts runs for real), `nginx` and `curl`. Each case
 * says what the fake Lighthouse CI writes and exits with in every round.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { fromFileUrl } from "@std/path"

const HERE = fromFileUrl(new URL(`../apps/mpa/lighthouse/`, import.meta.url))
const HOME_PAGE = `http://127.0.0.1:3/`

// `eval` picks the three ports. `quick.ts` writes the run's configuration. Lighthouse CI notes the
// configuration it was asked for and copies round <n>'s files from $ROUNDS into the reports folder.
const FAKE_DENO = `#!/bin/bash
[ -z "$FAKE_DENO_DEPTH" ] || exit 98
export FAKE_DENO_DEPTH=1
case "$*" in
  eval*) echo "1 2 3" ;;
  *blog-api.ts*|serve*) exec sleep 60 ;;
  *quick.ts*)
    for arg; do case $arg in */lighthouserc.json) config=$arg ;; esac; done
    echo '{"ci":{"collect":{"url":["${HOME_PAGE}","${HOME_PAGE}ar"]}}}' > "$config" ;;
  *remeasure.ts*)
    args=()
    for arg; do
      case $arg in */remeasure.ts) arg=${HERE}remeasure.ts ;; esac
      args+=("$arg")
    done
    exec "$REAL_DENO" "\${args[@]}" ;;
  *autorun*)
    for last; do :; done
    echo "$(tr -d ' \\n' < "\${last#--config=}")" >> "$ROUNDS/asked"
    round=$(grep -c . "$ROUNDS/asked")
    cp -r "$ROUNDS/$round/." .lighthouseci/
    exit "$(cat "$ROUNDS/$round/status")" ;;
  *) exit 99 ;;
esac
`

const result = (auditProperty: string, passed = false) => ({
  url: HOME_PAGE,
  auditId: `categories`,
  auditProperty,
  level: `error`,
  passed,
})

interface Round {
  status: number
  results?: unknown[]
}

/** Runs run.sh with these rounds, and returns its exit status, output and the pages asked for. */
async function run(...rounds: Round[]) {
  const root = await Deno.makeTempDir()
  try {
    const bin = `${root}/bin`
    const work = `${root}/apps/mpa`
    for (const folder of [bin, `${work}/dist`, `${work}/lighthouse`, `${root}/rounds`]) {
      await Deno.mkdir(folder, { recursive: true })
    }
    await Deno.writeTextFile(`${work}/dist/server.js`, ``)
    await Deno.writeTextFile(`${work}/lighthouse/nginx.conf`, ``)
    const fakes = {
      deno: FAKE_DENO,
      nginx: `#!/bin/sh\nexec sleep 60\n`,
      curl: `#!/bin/sh\nexit 0\n`,
    }
    for (const [name, script] of Object.entries(fakes)) {
      await Deno.writeTextFile(`${bin}/${name}`, script, { mode: 0o755 })
    }
    for (const [index, { status, results }] of rounds.entries()) {
      const folder = `${root}/rounds/${index + 1}`
      await Deno.mkdir(folder)
      await Deno.writeTextFile(`${folder}/status`, `${status}`)
      const lhr = JSON.stringify({ requestedUrl: HOME_PAGE })
      await Deno.writeTextFile(`${folder}/lhr-1.json`, lhr)
      if (results) {
        await Deno.writeTextFile(`${folder}/assertion-results.json`, JSON.stringify(results))
      }
    }
    const output = await new Deno.Command(`bash`, {
      args: [`${HERE}run.sh`],
      cwd: root,
      env: {
        PATH: `${bin}:${Deno.env.get(`PATH`)}`,
        REAL_DENO: Deno.execPath(),
        ROUNDS: `${root}/rounds`,
        CHROME_PATH: `/bin/true`,
        XDG_RUNTIME_DIR: root,
        LIGHTHOUSE_PAGES: `all`,
      },
    }).output()
    const text = new TextDecoder()
    const asked = (await Deno.readTextFile(`${root}/rounds/asked`)).trim().split(`\n`)
    return {
      code: output.code,
      log: text.decode(output.stdout) + text.decode(output.stderr),
      asked: asked.map((line) => JSON.parse(line).ci.collect.url as string[]),
    }
  } finally {
    await Deno.remove(root, { recursive: true })
  }
}

const slow = { status: 1, results: [result(`performance`)] }

describe(`run.sh's rounds`, () => {
  it(`measures a slow page at most three times, then fails`, async () => {
    const { code, log, asked } = await run(slow, slow, slow, slow)
    expect(code).toBe(1)
    expect(asked).toEqual([[HOME_PAGE, `${HOME_PAGE}ar`], [HOME_PAGE], [HOME_PAGE]])
    expect(log.match(/measuring again/g)).toHaveLength(2)
    expect(log.match(/^round \d: host load \S+, \S+ threads$/gm)).toHaveLength(3)
    expect(log.match(/^\/ score - /gm)).toHaveLength(3)
  })

  it(`passes when a slow page passes the next round`, async () => {
    const passed = { status: 0, results: [result(`performance`, true)] }
    const { code, log, asked } = await run(slow, passed)
    expect(code).toBe(0)
    expect(asked).toHaveLength(2)
    expect(log.match(/^\/ score - /gm)).toHaveLength(2)
  })

  it(`fails at once on another score`, async () => {
    const { code, asked } = await run({ status: 1, results: [result(`accessibility`)] }, slow)
    expect(code).toBe(1)
    expect(asked).toHaveLength(1)
  })

  it(`fails on a crash after the results, with its exit status`, async () => {
    const { code, asked } = await run({ ...slow, status: 137 }, slow)
    expect(code).toBe(137)
    expect(asked).toHaveLength(1)
  })

  it(`fails on a crash, without reading the earlier round's results`, async () => {
    const { code, asked } = await run(slow, { status: 1 }, slow)
    expect(code).toBe(1)
    expect(asked).toHaveLength(2)
  })
})
