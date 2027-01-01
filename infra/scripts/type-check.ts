import { isSkipped } from "./skipped-paths.ts"
import { runsTypeCheck } from "./test.ts"

if (Deno.args[0] !== `--from-tests` && runsTypeCheck()) {
  console.log(`ts:check: the test task runs the type check, to keep the check within CI's memory`)
  Deno.exit(0)
}

const sourceRoots = [
  "apps",
  "bench",
  "docs/screenshots",
  "e2e",
  "i18n",
  "infra/scripts",
  "libs",
  "media/demo/recipe",
  "media/how-it-works/recipe",
  "media/needs-you/recipe",
  "media/limits/recipe",
  "media/security/recipe",
  "media/digest/recipe",
  "media/queue/recipe",
  "tests",
]
const sourceFiles: string[] = []

async function collectSourceFiles(path: string): Promise<void> {
  for await (const entry of Deno.readDir(path)) {
    const entryPath = `${path}/${entry.name}`
    if (entry.isDirectory) {
      // Git-ignored output no check owns, such as a nested app's packages and Gradle's build.
      if (isSkipped(entryPath)) continue
      await collectSourceFiles(entryPath)
    } else if (entry.isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
      sourceFiles.push(entryPath)
    }
  }
}

for (const sourceRoot of sourceRoots) {
  await collectSourceFiles(sourceRoot)
}

for await (const entry of Deno.readDir(".")) {
  if (entry.isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))) {
    sourceFiles.push(entry.name)
  }
}

sourceFiles.sort()

const command = new Deno.Command("deno", {
  // --quiet drops the "Check <file>" line of every file; errors still print.
  args: ["check", "--quiet", ...sourceFiles],
  stdin: "null",
  stdout: "inherit",
  stderr: "inherit",
})
const status = await command.spawn().status

if (!status.success) {
  const empty: string[] = []
  collectEmptyDeclarations(`node_modules`, empty)
  if (empty.length) {
    console.error(
      `Empty dependency declarations found:\n${empty.join(`\n`)}\n` +
        `Run deno install --frozen in a clean checkout with a separate DENO_DIR. ` +
        `Replace local files by rename to protect shared hard links. ` +
        `See docs/development.md#empty-declarations`,
    )
  }
  Deno.exit(status.code)
}

/** Inspect physical packages only. Symlinks can point outside the checkout or form cycles. */
function collectEmptyDeclarations(path: string, empty: string[]): void {
  try {
    const info = Deno.lstatSync(path)
    if (info.isFile && info.size === 0 && path.endsWith(`.d.ts`)) empty.push(path)
    if (!info.isDirectory) return
    if (path === `node_modules`) return collectEmptyDeclarations(`${path}/.deno`, empty)
    for (const entry of Deno.readDirSync(path)) {
      if (entry.isDirectory || (entry.isFile && entry.name.endsWith(`.d.ts`))) {
        collectEmptyDeclarations(`${path}/${entry.name}`, empty)
      }
    }
  } catch {
    // A missing or unreadable package must not mask the original error.
  }
}
