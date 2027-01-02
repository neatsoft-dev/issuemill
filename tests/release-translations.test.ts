import { expect } from "@std/expect"
import { parse } from "@std/yaml"

interface Step {
  image: string
  commands: string[]
  depends_on?: string[]
  environment?: Record<string, unknown>
}

const releaseFile = await Deno.readTextFile(`.woodpecker/release.yml`)
const { steps } = parse(releaseFile) as { steps: Record<string, Step> }
const scriptSource = await Deno.readTextFile(`infra/scripts/release-translations.sh`)

function transitivelyDependsOn(name: string, target: string, seen = new Set<string>()): boolean {
  if (seen.has(name)) return false
  seen.add(name)
  const deps = steps[name]?.depends_on ?? []
  if (deps.includes(target)) return true
  return deps.some((dep) => transitivelyDependsOn(dep, target, seen))
}

async function runTranslationsStep(options: {
  tag: string
  tagKind?: `lightweight` | `annotated` | `missing`
  tagMessage?: string
  mismatchSha?: boolean
  pendingOutput?: string
  strictFails?: boolean
  pendingFails?: boolean
}) {
  const dir = await Deno.makeTempDir()
  const binDir = `${dir}/bin`
  try {
    await Deno.mkdir(binDir)
    await Deno.mkdir(`${dir}/infra/scripts`, { recursive: true })
    await Deno.writeTextFile(`${dir}/infra/scripts/release-translations.sh`, scriptSource, {
      mode: 0o755,
    })

    const fakeDeno = `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "cache" ]]; then
  exit 0
fi
if [[ "\${1:-}" == "task" && "\${2:-}" == "i18n:pending" ]]; then
  if [[ "\${3:-}" == "--strict" ]]; then
    if [[ -n "\${PENDING_OUTPUT:-}" ]]; then
      printf '%s\n' "$PENDING_OUTPUT"
    fi
    exit "\${STRICT_EXIT:-0}"
  fi
  if [[ -n "\${PENDING_OUTPUT:-}" ]]; then
    printf '%s\n' "$PENDING_OUTPUT"
  fi
  exit "\${PENDING_EXIT:-0}"
fi
echo "unexpected deno invocation: $*" >&2
exit 99
`
    await Deno.writeTextFile(`${binDir}/deno`, fakeDeno, { mode: 0o755 })

    const git = async (args: string[]) => {
      const out = await new Deno.Command(`git`, {
        args,
        cwd: dir,
        env: {
          GIT_AUTHOR_NAME: `CI`,
          GIT_AUTHOR_EMAIL: `ci@example.com`,
          GIT_COMMITTER_NAME: `CI`,
          GIT_COMMITTER_EMAIL: `ci@example.com`,
        },
      }).output()
      if (!out.success) {
        throw new Error(`git ${args.join(` `)} failed: ${new TextDecoder().decode(out.stderr)}`)
      }
      return new TextDecoder().decode(out.stdout).trim()
    }

    await git([`init`, `-q`])
    await git([`commit`, `--allow-empty`, `-qm`, `first`])
    const firstSha = await git([`rev-parse`, `HEAD`])
    await git([`commit`, `--allow-empty`, `-qm`, `second`])
    const headSha = await git([`rev-parse`, `HEAD`])

    const tagKind = options.tagKind ?? `lightweight`
    if (tagKind === `lightweight`) {
      await git([`tag`, options.tag, options.mismatchSha ? firstSha : headSha])
    } else if (tagKind === `annotated`) {
      await git([
        `tag`,
        `-a`,
        options.tag,
        options.mismatchSha ? firstSha : headSha,
        `-m`,
        options.tagMessage ?? `Release ${options.tag}`,
      ])
    }

    const command = steps.translations.commands.join(`\n`).replaceAll(`$$`, `$`)
    const result = await new Deno.Command(`bash`, {
      args: [`-euo`, `pipefail`, `-c`, command],
      cwd: dir,
      clearEnv: true,
      env: {
        PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}`,
        CI_COMMIT_TAG: options.tag,
        CI_COMMIT_SHA: headSha,
        PENDING_OUTPUT: options.pendingOutput ?? ``,
        STRICT_EXIT: options.strictFails ? `1` : `0`,
        PENDING_EXIT: options.pendingFails ? `1` : `0`,
      },
    }).output()
    return {
      success: result.success,
      stdout: new TextDecoder().decode(result.stdout),
      stderr: new TextDecoder().decode(result.stderr),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`release.yml wires translations after guard, without secrets, before every publish step`, () => {
  expect(Object.keys(steps)).toContain(`translations`)
  expect(steps.translations.depends_on).toEqual([`guard`])
  expect(steps.translations.image).toMatch(/@sha256:[a-f0-9]{64}$/)
  expect(JSON.stringify(steps.translations)).not.toContain(`from_secret`)

  const publishSteps = Object.keys(steps).filter((name) => name.startsWith(`publish-`))
  expect(publishSteps.length).toBeGreaterThan(0)
  for (const name of publishSteps) {
    expect(transitivelyDependsOn(name, `translations`), `${name} must wait for translations`).toBe(
      true,
    )
  }
})

Deno.test(`release translations gate fails on lightweight tag with pending translations`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    pendingOutput: `de (1):\n  - app: missing Nav.home`,
    strictFails: true,
  })
  expect(result.success).toBe(false)
  expect(result.stderr).toContain(`deno task i18n:pending`)
})

Deno.test(`release translations gate passes on lightweight tag when complete`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    pendingOutput: `No pending translations.`,
    strictFails: false,
  })
  expect(result.success).toBe(true)
  expect(result.stdout).toContain(`No pending translations.`)
})

Deno.test(`release translations gate fails on annotated tag without skip-translations when pending`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `Release v1.2.3`,
    strictFails: true,
  })
  expect(result.success).toBe(false)
  expect(result.stderr).toContain(`deno task i18n:pending`)
})

Deno.test(`release translations gate passes on annotated 1-line skip-translations and logs reason`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `skip-translations: fix #123`,
    pendingOutput: `de (1):\n  - app: missing Nav.home`,
    strictFails: true,
  })
  expect(result.success).toBe(true)
  expect(result.stdout).toContain(`Skipping pending translation gate for v1.2.3: fix #123`)
  expect(result.stdout).toContain(`de (1):`)
})

Deno.test(`release translations gate passes on annotated multi-line skip-translations`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `Urgent hotfix\n\nskip-translations: fix #123`,
    pendingOutput: `fr (1):\n  - app: stale Nav.home`,
    strictFails: true,
  })
  expect(result.success).toBe(true)
  expect(result.stdout).toContain(`Skipping pending translation gate for v1.2.3: fix #123`)
})

Deno.test(`release translations gate fails on empty or whitespace skip-translations reason`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `skip-translations:   `,
    strictFails: false,
  })
  expect(result.success).toBe(false)
})

Deno.test(`release translations gate fails on malformed skip-translations without space`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `skip-translations:fix`,
    strictFails: false,
  })
  expect(result.success).toBe(false)
})

Deno.test(`release translations gate fails on duplicate skip-translations lines`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `skip-translations: first\nskip-translations: second`,
    strictFails: false,
  })
  expect(result.success).toBe(false)
})

Deno.test(`release translations gate fails when tag points to a different commit`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    mismatchSha: true,
    strictFails: false,
  })
  expect(result.success).toBe(false)
  expect(result.stderr).toContain(`not`)
})

Deno.test(`release translations gate fails when local tag ref is missing`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `missing`,
    strictFails: false,
  })
  expect(result.success).toBe(false)
  expect(result.stderr).toContain(`missing`)
})

Deno.test(`release translations gate fails if i18n:pending errors on a skip tag`, async () => {
  const result = await runTranslationsStep({
    tag: `v1.2.3`,
    tagKind: `annotated`,
    tagMessage: `skip-translations: fix #123`,
    pendingFails: true,
  })
  expect(result.success).toBe(false)
})
