/// <reference lib="deno.ns" />
/** Stop detached descendants of one test group. Reading /proc and signalling need full grants. */
const mark = Deno.args[0]
if (!/^SEED_TEST_GROUP_[0-9a-f]{32}$/.test(mark)) throw new Error(`Invalid test group marker`)

// A marked worker may start another between scans. Give each one a single TERM, then force
// survivors to exit after five seconds. The caller bounds this helper with GNU timeout.
const asked = new Set<number>()
const forceAt = performance.now() + 5000
while (true) {
  let found = false
  for (const { name } of Deno.readDirSync(`/proc`)) {
    const pid = Number(name)
    if (!(pid > 1)) continue
    try {
      if (!Deno.readTextFileSync(`/proc/${pid}/environ`).split(`\0`).includes(`${mark}=1`)) continue
    } catch {
      continue // Already gone or owned by another user.
    }
    found = true
    const force = performance.now() >= forceAt
    if (!force && asked.has(pid)) continue
    asked.add(pid)
    try {
      Deno.kill(pid, force ? `SIGKILL` : `SIGTERM`)
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error
    }
  }
  if (!found) break
  await new Promise((resolve) => setTimeout(resolve, 100))
}
