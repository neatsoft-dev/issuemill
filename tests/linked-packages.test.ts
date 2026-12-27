/**
 * Linked library packages in the shell scripts: `infra/scripts/linked.sh` retries a failed
 * download, and the stand-in checkout of the account shim's tests has the packages too. The real
 * scripts run in a temp folder with a fake `deno` and `sleep`, so nothing is downloaded.
 */
import { expect } from "@std/expect"

const ROOT = new URL(`../`, import.meta.url).pathname

/** Runs `script` in bash with a fresh folder as `$DIR`, and returns its exit code and output. */
async function bash(script: string) {
  const dir = await Deno.makeTempDir({ prefix: `linked-packages-` })
  try {
    const { code, stdout } = await new Deno.Command(`bash`, {
      args: [`-c`, script],
      env: { DIR: dir, ROOT },
      stderr: `null`,
    }).output()
    return { code, output: new TextDecoder().decode(stdout).trim() }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Runs one action of `linked.sh` whose first `failures` attempts fail. */
function linked(action: string, failures: number) {
  return bash(`
    mkdir "$DIR/bin"
    printf '#!/bin/sh\\necho try >> "$DIR/log"\\n[ "$(grep -c try "$DIR/log")" -gt ${failures} ]\\n' > "$DIR/bin/deno"
    printf '#!/bin/sh\\necho "wait $1" >> "$DIR/log"\\n' > "$DIR/bin/sleep"
    chmod +x "$DIR/bin/deno" "$DIR/bin/sleep"
    PATH="$DIR/bin:$PATH" sh "$ROOT/infra/scripts/linked.sh" ${action}
    code=$?
    paste -sd, "$DIR/log"
    exit $code`)
}

for (const action of [`install`, `fetch`]) {
  Deno.test(`linked.sh ${action} succeeds when its third attempt does`, async () => {
    expect(await linked(action, 2)).toEqual({ code: 0, output: `try,wait 10,try,wait 30,try` })
  })

  Deno.test(`linked.sh ${action} fails after three attempts`, async () => {
    expect(await linked(action, 3)).toEqual({ code: 1, output: `try,wait 10,try,wait 30,try` })
  })
}

Deno.test(`linked.sh gate runs once`, async () => {
  expect(await linked(`gate`, 1)).toEqual({ code: 1, output: `try` })
})

Deno.test(`the stand-in checkout links the linked packages`, async () => {
  const { code, output } = await bash(
    `sh "$ROOT/tests/engine-systemd/checkout.sh" "$DIR" && readlink "$DIR/infra/vendor"`,
  )
  expect({ code, output }).toEqual({ code: 0, output: `${ROOT}infra/vendor` })
})
