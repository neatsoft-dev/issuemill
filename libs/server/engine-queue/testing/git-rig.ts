import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { join } from "@std/path"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"

/**
 * A main checkout of the repository `name` with a bare `origin`, on real git in `home`, a temporary
 * folder the caller removes. `run` starts each command, so a test picks how its grants reach git.
 */
export async function gitRig(
  run: (argv: string[]) => Promise<RunCommandResult>,
  home: string,
  name = `preact-components`,
) {
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, name)
  const bare = join(home, `${name}.git`)
  await Deno.mkdir(main, { recursive: true })
  const git = async (...args: string[]) => {
    const out = await run([
      ...[`git`, `-C`, main, `-c`, `user.name=Test`, `-c`, `user.email=test@example.com`],
      ...[`-c`, `commit.gpgsign=false`, `-c`, `tag.gpgsign=false`, ...args],
    ])
    if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
    return out.stdout.trim()
  }
  const commit = async (message: string, file: string) => {
    await Deno.mkdir(join(main, file, `..`), { recursive: true })
    await Deno.writeTextFile(join(main, file), `${message}\n`, { append: true })
    await git(`--literal-pathspecs`, `add`, `--`, file)
    await git(`commit`, `-q`, `-m`, message)
    return await git(`rev-parse`, `HEAD`)
  }
  /** Switches to `branch`, first making it at `from` when given. */
  const on = (branch: string, from?: string) =>
    git(`checkout`, `-q`, ...from ? [`-b`, branch, from] : [branch])
  /** Merges `from` into `into` with a merge commit of its own, as a train does; answers its id. */
  const merge = async (into: string, from: string) => {
    await on(into)
    await git(`merge`, `-q`, `--no-ff`, `--no-edit`, from)
    return await git(`rev-parse`, `HEAD`)
  }
  await run([`git`, `init`, `-q`, `--bare`, `-b`, `main`, bare])
  await git(`init`, `-q`, `-b`, `main`)
  await git(`remote`, `add`, `origin`, bare)
  await commit(`chore: first`, `src/a`)
  const push = () => git(`push`, `-q`, `--tags`, `origin`, `main`)
  return { git, commit, on, merge, push }
}
