/// <reference lib="deno.ns" />
/**
 * Runs `tests/runtimes/smoke.sh` against fake tools to check the checkout copy and process logs, and
 * that a failed database drop fails the run without hiding an earlier failure.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"

const SCRIPT = fromFileUrl(new URL(`./runtimes/smoke.sh`, import.meta.url))
/** More than a `tail` of the log would keep. */
const LINES = 60

// Each fake reads its case from the environment. `$FAKE` is the folder of the run, and
// `$FAKE/current` names the process the script is waiting for.
const FAKES = {
  git: `set -e
mkdir -p tests/runtimes
cp "$SCRIPT" tests/runtimes/smoke.sh
if [ "$COPY_CASE" = churn ]; then
  mkdir -p node_modules/.deno/old node_modules/.bin
  touch node_modules/.deno/old/cli node_modules/stale
  ln -s ../.deno/old/cli node_modules/.bin/nanoid
  ln -s ../.deno/old/cli node_modules/.bin/jsesc
fi
if [ "$COPY_CASE" != missing ]; then
  mkdir -p node_modules/.deno/pkg/node_modules/.deno
  echo original >node_modules/.deno/pkg/node_modules/.deno/.deno.lock.poll
  ln -s .deno/pkg node_modules/pkg
  touch node_modules/.deno/.deno.lock.poll
  # Force an archive checkpoint while recursive tar is still inside .deno.
  truncate -s 32K node_modules/.deno/pkg/data
fi
printf 'tests/runtimes/smoke.sh\\0infra/configs\\0'`,
  tar: `[ -z "$IN_TAR" ] || exit 99
export IN_TAR=1
if [[ " $* " == *" -cf "* && "$*" != *--ignore-failed-read* ]]; then
  echo copying >&2
  case "$COPY_CASE" in
    churn)
      if [ -e node_modules/stale ]; then
        # Finish enumeration before removing entries. Only the partial copy gets stale.
        cat >"$FAKE/list"
        find node_modules/{.bin/nanoid,.bin/jsesc,.deno/.deno.lock.poll,.deno/old} -delete || exit 98
        "$REAL_TAR" "$@" <"$FAKE/list"
        status=$?
        unlink node_modules/stale
        exit "$status"
      fi ;;
    vanished) set -- "$@" --checkpoint=1 --checkpoint-action='exec=
      if [ "$TAR_CHECKPOINT" = 1 ]; then
        unlink node_modules/.deno/.deno.lock.poll && echo vanished >&2
      fi' ;;
    error) set -- "$@" node_modules/missing ;;
  esac
fi
exec "$REAL_TAR" "$@"`,
  deno: `case "$*" in
  "install --frozen")
    echo installing
    [ "$COPY_CASE" != broken ] || exit 1
    if [ "$COPY_CASE" = retry ] && [ ! -e "$FAKE/retried" ]; then
      touch "$FAKE/retried"
      exit 1
    fi
    [ ! -e node_modules/stale ] || echo "partial copy"
    [ -d node_modules ] || exit 0
    [ ! -e node_modules/.deno/.deno.lock.poll ] || echo "copied poll"
    [ ! -L node_modules/pkg ] || echo "link preserved"
    file=node_modules/pkg/node_modules/.deno/.deno.lock.poll
    cat "$file"
    echo changed >"$file" || exit 1
    echo "source: $(cat "$FAKE/$file")" ;;
  *"stack-database.ts create"*) [ "$FAIL_CREATE" = true ] && exit 23; echo template_runtimes_fake ;;
  *"stack-database.ts drop"*)
    echo "$DB_NAME \${!#}" >>"$FAKE/drops"
    echo "private drop output"
    echo "private drop error" >&2
    exit "$DROP_CODE" ;;
  "task vapid-key:create") echo '{}' >infra/configs/vapid.json ;;
  *"check.ts api"*) echo "check api"; [ "$FAIL_CHECK" != api ] && echo worker >"$FAKE/current" ;;
  *"check.ts website"*)
    echo "check website"
    if [ -n "$SIGNAL" ]; then kill -s "$SIGNAL" "$PPID"; fi
    [ "$FAIL_CHECK" != website ] || exit 1
    if [ "$FAIL_CHECK" = bun-website ] && [ -e "$FAKE/pid-bun-website" ]; then exit 1; fi
    # The next runtime must write its own logs before curl answers.
    for name in api worker website; do unlink "$FAKE/printed-$name"; done ;;
esac`,
  node: `case "$1" in
  */api.js) name=api ;;
  */worker.js) name=worker ;;
  *) name=website ;;
esac
runtime=\${0##*/}
echo $$ >"$FAKE/pid-$runtime-$name"
prefix=
if [ "$runtime" = bun ]; then prefix="bun "; fi
for i in $(seq 1 ${LINES}); do echo "$prefix$name line $i"; done
: >"$FAKE/printed-$name"
if [ $name = worker ] && [ "$SILENT" != worker ] && [ "$EXITS" != worker ]; then
  echo "Worker started"
fi
[ "$EXITS" = $name ] || exec tail --pid="$PPID" -f /dev/null`,
  openssl: `echo fake`,
  // Answers only once the log is written, so a failed check finds all of it.
  curl: `case "\${!#}" in
  *:8000/*) name=api ;;
  *) name=website ;;
esac
echo $name >"$FAKE/current"
[ "$EXITS" != $name ] && [ "$SILENT" != $name ] || exit 1
for _ in $(seq 1 1000); do [ -e "$FAKE/printed-$name" ] && exit 0; "$REAL_SLEEP" 0.01; done
exit 1`,
  // Returns once the awaited process has written its log, and has ended if the case says so, so
  // the script's polling never outruns a fake on a busy machine.
  sleep: `name=$(cat "$FAKE/current" 2>/dev/null || echo api)
case "$1" in 10|0.2) exit 0 ;; esac
for _ in $(seq 1 1000); do
  if [ -e "$FAKE/printed-$name" ]; then
    [ "$EXITS" = $name ] && kill -0 "$(cat "$FAKE"/pid-*-"$name")" 2>/dev/null || exit 0
  fi
  "$REAL_SLEEP" 0.01
done`,
}

interface Case {
  copy?: `present` | `vanished` | `missing` | `error` | `churn` | `broken` | `retry`
  /** The process that ends after writing its log. */
  exits?: string
  /** The process that stays alive and never gets ready. */
  silent?: string
  /** The `check.ts` call that fails. */
  failCheck?: string
  dropCode?: number
  failCreate?: boolean
  signal?: string
}

/** Runs the script with fake runtimes and returns its exit code and output lines. */
async function smoke(
  { exits = ``, silent = ``, failCheck = ``, copy, dropCode = 0, failCreate = false, signal = `` }:
    Case,
) {
  const dir = await Deno.makeTempDir({
    dir: fromFileUrl(new URL(`.`, import.meta.url)),
    // `-cf` in the path: the fake tar must not take an extraction into it for an archive.
    prefix: `.scratch-cf-`,
  })
  try {
    for (const path of [`bin`, `tmp`, `infra/configs`]) {
      await Deno.mkdir(`${dir}/${path}`, { recursive: true })
    }
    for (const [name, body] of Object.entries(FAKES)) {
      await Deno.writeTextFile(`${dir}/bin/${name}`, `#!/usr/bin/env bash\n${body}\n`)
      await Deno.chmod(`${dir}/bin/${name}`, 0o755)
    }
    await Deno.copyFile(`${dir}/bin/node`, `${dir}/bin/bun`)
    await Deno.writeTextFile(`${dir}/drops`, ``)
    const result = await new Deno.Command(`bash`, {
      args: [
        `-c`,
        `REAL_TAR=$(command -v tar) REAL_SLEEP=$(command -v sleep) PATH="$1:$PATH" exec timeout 60 bash "$2" 2>&1`,
        `_`,
        `${dir}/bin`,
        SCRIPT,
      ],
      cwd: dir,
      env: {
        LC_ALL: `C`, // Keep unavailable host locales from adding Bash warnings.
        RUNTIMES_SMOKE_COPY: copy ? `` : `1`,
        COPY_CASE: copy ?? ``,
        SCRIPT,
        RUNTIMES: copy === `churn` || copy === `retry` ? `node bun` : `node`,
        API_PORT: `8000`,
        MPA_PORT: `8001`,
        DB_NAME: `postgres`,
        TMPDIR: `${dir}/tmp`,
        FAKE: dir,
        EXITS: exits,
        SILENT: silent,
        FAIL_CHECK: failCheck,
        DROP_CODE: String(dropCode),
        FAIL_CREATE: String(failCreate),
        SIGNAL: signal,
      },
    }).output()
    const processes = await new Deno.Command(`bash`, {
      args: [
        `-c`,
        `shopt -s nullglob
        for f in "$1"/pid-*; do
          echo "\${f##*/pid-}"
          if kill -0 "$(cat "$f")" 2>/dev/null; then echo "$f" >&2; fi
        done`,
        `_`,
        dir,
      ],
    }).output()
    expect(
      new TextDecoder().decode(processes.stderr),
      `tests/runtimes/smoke.sh left these processes running: stop them in "cleanup".`,
    ).toBe(``)
    expect(await Array.fromAsync(Deno.readDir(`${dir}/tmp`))).toEqual([])
    await expect(Deno.lstat(`${dir}/vapid.json`)).rejects.toThrow(Deno.errors.NotFound)
    // A copy whose install or archive fails ends before the database is created.
    expect(await Deno.readTextFile(`${dir}/drops`)).toBe(
      failCreate || copy === `broken` || copy === `error`
        ? ``
        : `postgres template_runtimes_fake\n`,
    )
    expect(new TextDecoder().decode(result.stdout)).not.toContain(`private drop`)
    return {
      code: result.code,
      lines: new TextDecoder().decode(result.stdout).split(`\n`),
      started: new TextDecoder().decode(processes.stdout).trim().split(`\n`),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

for (const copy of [`present`, `vanished`] as const) {
  Deno.test(`runtime copy isolates dependencies with Deno's poll file ${copy}`, async () => {
    const { code, lines } = await smoke({ copy })
    if (copy === `vanished`) expect(lines).toContain(`vanished`)
    expect(code, lines.join(`\n`)).toBe(0)
    expect(lines).not.toContain(`copied poll`)
    expect(lines).toContain(`link preserved`)
    expect(lines).toContain(`original`)
    expect(lines).toContain(`source: original`)
    expect(lines).toContain(`check website`)
  })
}

Deno.test(`runtime copy installs when node_modules is missing`, async () => {
  const { code, lines } = await smoke({ copy: `missing` })
  expect(code, lines.join(`\n`)).toBe(0)
  expect(lines).toContain(`installing`)
  expect(lines).toContain(`check website`)
})

Deno.test(`runtime copy retries from scratch when links, lock and package vanish`, async () => {
  const { code, lines } = await smoke({ copy: `churn` })
  expect(code, lines.join(`\n`)).toBe(0)
  expect(lines).not.toContain(`partial copy`)
  expect(lines).toContain(`source: original`)
  expect(lines.filter((line) => /^(copying|installing|== |check )/.test(line))).toEqual([
    `copying`,
    `copying`,
    `installing`,
    `== node`,
    `check api`,
    `check website`,
    `== bun`,
    `check api`,
    `check website`,
  ])
})

Deno.test(`runtime copy reports Bun's website failure after an install retry`, async () => {
  const { code, lines, started } = await smoke({ copy: `retry`, failCheck: `bun-website` })
  expect(lines.filter((line) => /^(installing|== |check )/.test(line))).toEqual([
    `installing`,
    `installing`,
    `== node`,
    `check api`,
    `check website`,
    `== bun`,
    `check api`,
    `check website`,
  ])
  expect(code).toBe(1)
  expect(lines.filter((line) => line.startsWith(`bun website line `))).toEqual(
    Array.from({ length: LINES }, (_, i) => `bun website line ${i + 1}`),
  )
  expect(started.sort()).toEqual([
    `bun-api`,
    `bun-website`,
    `bun-worker`,
    `node-api`,
    `node-website`,
    `node-worker`,
  ])
})

Deno.test(`runtime copy stops before runtime checks when install fails`, async () => {
  const { code, lines } = await smoke({ copy: `broken` })
  expect(code, lines.join(`\n`)).toBe(1)
  expect(lines.filter((line) => line === `installing`)).toHaveLength(3)
  expect(lines).not.toContain(`== node`)
})

Deno.test(`runtime copy stops before install on a dependency read error`, async () => {
  const { code, lines } = await smoke({ copy: `error` })
  expect(code, lines.join(`\n`)).not.toBe(0)
  expect(lines.join(`\n`)).toContain(`node_modules/missing`)
  expect(lines.filter((line) => line === `copying`), lines.join(`\n`)).toHaveLength(2)
  expect(lines).not.toContain(`installing`)
})

const FAILURES: (Case & { title: string; log: string; reason?: string })[] = [
  {
    title: `a worker that never starts`,
    silent: `worker`,
    log: `worker`,
    reason: `worker did not start within 60 s`,
  },
  { title: `a worker that stops`, exits: `worker`, log: `worker`, reason: `worker stopped` },
  { title: `an API that stops`, exits: `api`, log: `api`, reason: `api stopped` },
  {
    title: `an API that never answers`,
    silent: `api`,
    log: `api`,
    reason: `api did not answer at http://127.0.0.1:8000/api/health within 60 s`,
  },
  { title: `a website that stops`, exits: `website`, log: `website`, reason: `website stopped` },
  { title: `a failed API check`, failCheck: `api`, log: `api` },
  { title: `a failed website check`, failCheck: `website`, log: `website` },
]

for (const { title, log, reason, ...fault } of FAILURES) {
  Deno.test(`tests/runtimes/smoke.sh prints the whole log for ${title}`, async () => {
    const { code, lines } = await smoke(fault)
    const output = lines.join(`\n`)
    expect(code, `tests/runtimes/smoke.sh must fail for ${title}:\n${output}`).toBe(1)
    if (reason) {
      expect(lines, `tests/runtimes/smoke.sh must print "${reason}" for ${title}.`).toContain(
        reason,
      )
    }
    for (const line of [`${log} line 1`, `${log} line ${LINES}`]) {
      expect(
        lines,
        `tests/runtimes/smoke.sh must print all of ${log}.log with "cat" for ${title}: "${line}" is missing.`,
      ).toContain(line)
    }
  })
}

Deno.test(`tests/runtimes/smoke.sh prints no log when every check passes`, async () => {
  const { code, lines } = await smoke({})
  const output = lines.join(`\n`)
  expect(code, `tests/runtimes/smoke.sh must pass when every fake succeeds:\n${output}`).toBe(0)
  expect(lines).toContain(`website: home page, stylesheet and video`)
  expect(lines).not.toContain(
    `Failed to drop the runtime smoke database. Check for a leftover database.`,
  )
  expect(
    lines.filter((line) => /^(api|worker|website) line \d+$|^Worker started$/.test(line)),
    `tests/runtimes/smoke.sh must print a process log only when that process fails.`,
  ).toEqual([])
})

const DROP_ERROR = `Failed to drop the runtime smoke database. Check for a leftover database.`

for (const dropCode of [42, 124]) {
  Deno.test(`a passing smoke run fails when database cleanup exits ${dropCode}`, async () => {
    const { code, lines } = await smoke({ dropCode })
    expect(code).not.toBe(0)
    expect(lines).toContain(DROP_ERROR)
  })
}

Deno.test(`a failed website check keeps its status and log when the drop fails`, async () => {
  const { code, lines } = await smoke({ failCheck: `website`, dropCode: 42 })
  expect(code).toBe(1)
  expect(lines).toContain(`website line 1`)
  expect(lines).toContain(`website line ${LINES}`)
  expect(lines).toContain(DROP_ERROR)
})

for (const [signal, status] of [[`INT`, 130], [`TERM`, 143]] as const) {
  Deno.test(`a failed drop preserves the ${signal} exit status`, async () => {
    const { code, lines } = await smoke({ signal, dropCode: 42 })
    expect(code).toBe(status)
    expect(lines).toContain(DROP_ERROR)
  })
}

Deno.test(`a failed database creation skips the drop`, async () => {
  const { code, lines } = await smoke({ failCreate: true })
  expect(code).toBe(23)
  expect(lines).not.toContain(DROP_ERROR)
})
