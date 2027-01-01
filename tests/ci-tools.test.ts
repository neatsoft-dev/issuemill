import { expect } from "@std/expect"
import { parse } from "@std/yaml"
import { encodeHex } from "@std/encoding/hex"

const file = `infra/ci/tools.dockerfile`
const source = await Deno.readTextFile(`.woodpecker/ci-tools.yml`)
const { when, clone, steps } = parse(source) as {
  when: unknown
  clone: unknown
  steps: Record<string, { commands: string[]; depends_on?: string[]; image: string }>
}

Deno.test(`only tools tags select publication and the clone supplies main and the tag`, async () => {
  expect(when).toEqual([{ event: `tag`, ref: `refs/tags/ci-tools-*` }])
  const release = parse(await Deno.readTextFile(`.woodpecker/release.yml`)) as { clone: unknown }
  expect(clone).toEqual(release.clone)
})

Deno.test(`the guard accepts only the exact Dockerfile hash on main`, async () => {
  const hash = encodeHex(await crypto.subtle.digest(`SHA-256`, await Deno.readFile(file)))
  for (
    const [tag, onMain, allowed] of [
      [`ci-tools-${hash}`, true, true],
      [`ci-tools-${hash}`, false, false],
      [`ci-tools-${"0".repeat(64)}`, true, false],
    ] as const
  ) {
    const output = await new Deno.Command(`sh`, {
      args: [
        `-ec`,
        `git() { test "$*" = "merge-base --is-ancestor tagged refs/remotes/origin/main" && ${onMain}; }
${steps.guard.commands.join("\n").replaceAll("$$", "$")}`,
      ],
      clearEnv: true,
      env: { CI_COMMIT_TAG: tag, CI_COMMIT_SHA: `tagged` },
    }).output()
    expect({ tag, onMain, allowed: output.success }).toEqual({ tag, onMain, allowed })
  }
})

Deno.test(`only crane gets credentials and pushes the hash after a successful isolated build`, () => {
  expect(Object.keys(steps)).toEqual([`guard`, `build`, `publish`])
  for (const step of Object.values(steps)) expect(step.image).toMatch(/@sha256:[a-f0-9]{64}$/)
  expect(source).not.toMatch(/privileged:|volumes:|failure:|status:/)
  expect(source.split(`  publish:`)[0]).not.toContain(`from_secret`)
  expect(steps.build.depends_on).toEqual([`guard`])
  expect(steps.build.commands.join(` `)).toContain(`--context "$$PWD/infra/ci"`)
  expect(steps.build.commands.join(` `)).toContain(`--no-push --tar-path "$$PWD/tools.tar"`)
  expect(steps.publish.depends_on).toEqual([`build`])
  expect(steps.publish.image).toContain(`gcr.io/go-containerregistry/crane:`)
  expect(steps.publish).toMatchObject({
    environment: {
      DOCKERHUB_USERNAME: { from_secret: `DOCKERHUB_USERNAME` },
      DOCKERHUB_TOKEN: { from_secret: `DOCKERHUB_TOKEN` },
    },
  })
})

Deno.test(`crane logs in before pushing only the hash tag and stops on login failure`, async () => {
  for (const login of [true, false]) {
    const result = await new Deno.Command(`sh`, {
      args: [
        `-ec`,
        `crane() { echo "$*"; test "$1" != auth || ${login}; }
${steps.publish.commands.join("\n").replaceAll("$$", "$")}`,
      ],
      clearEnv: true,
      env: { CI_COMMIT_TAG: `ci-tools-abc`, DOCKERHUB_USERNAME: `user`, DOCKERHUB_TOKEN: `` },
    }).output()
    expect(result.success).toBe(login)
    expect(new TextDecoder().decode(result.stdout).trim().split("\n")).toEqual([
      `auth login index.docker.io -u user --password-stdin`,
      ...login ? [`push tools.tar antonshubin/template-ci-tools:abc`] : [],
    ])
  }
})

Deno.test(`the tools image copies only from pinned stages and smoke tests the installed tools`, async () => {
  const dockerfile = await Deno.readTextFile(file)
  expect(dockerfile.match(/^FROM .+@sha256:[a-f0-9]{64}\b/gm)).toHaveLength(3)
  expect(dockerfile).not.toMatch(/^(ADD|COPY (?!--from=))/im)
  expect(dockerfile).toContain(`ENTRYPOINT []`)
  for (
    const command of [
      `deno --version`,
      `node --version`,
      `npm --version`,
      `npx --version`,
      `git --version`,
      `restic version`,
      `pg_dump --version`,
      `psql --version`,
      `pg_restore --version`,
      `pg_isready --version`,
      `unzip -v`,
      `curl --version`,
      `rsync --version`,
      `ssh -V`,
      `vips --version`,
      `vips black /tmp/smoke.avif`,
      `ffmpeg -version`,
      `ffprobe -version`,
      `test -f /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf`,
    ]
  ) expect(dockerfile).toContain(command)
})

Deno.test(`only video and workflow PRs run the video task after check and propagate failures`, async () => {
  const workflow = `.woodpecker/ci.yml`
  const ci = parse(await Deno.readTextFile(workflow)) as { steps: typeof steps }
  expect(ci.steps.video, `Run video:test on relevant PRs in ${workflow} after check`).toEqual({
    image: ci.steps.check.image,
    depends_on: [`check`],
    when: [{
      event: [`pull_request`, `pull_request_metadata`],
      path: [`media/demo/recipe/encode.ts`, `infra/scripts/video-cut*.ts`, workflow],
    }],
    commands: [`deno task video:test`],
  })
})

Deno.test(`only a single empty claim skips WIP install and check`, async () => {
  const wip = parse(await Deno.readTextFile(`.woodpecker/wip.yml`)) as { steps: typeof steps }
  const commands = wip.steps.check.commands.join("\n").replaceAll("$$", "$")
  const result = await new Deno.Command(`sh`, {
    args: [
      `-ec`,
      `dir=$(mktemp -d)
trap 'find "$dir" -delete' EXIT
cd "$dir"
git init -q
git config user.email ci@example.com
git config user.name CI
commit() { git commit -qm test --allow-empty; }
timeout() { shift; "$@"; }
deno() { echo "$*"; }
check() (
  CI_COMMIT_SHA=$(git rev-parse HEAD)
  CI_COMMIT_TARGET_BRANCH=$1
  ${commands}
)
touch tracked
git add tracked
commit
git update-ref refs/remotes/origin/main HEAD
commit
echo claim
check main
echo comparison-error
(git() { if [ "$1" = diff ]; then return 128; fi; command git "$@"; }; check main)
echo unknown
check missing
echo deleted
git checkout -q --detach refs/remotes/origin/main
git rm -q tracked
commit
check main
echo subsequent
commit
check main
echo reverted
git checkout refs/remotes/origin/main -- tracked
commit
check main`,
    ],
    clearEnv: true,
  }).output()
  expect(result.success, new TextDecoder().decode(result.stderr)).toBe(true)
  const run = [`install --frozen`, `task check`]
  expect(new TextDecoder().decode(result.stdout).trim().split("\n")).toEqual([
    `claim`,
    `Skipping install and check for an empty claim`,
    `comparison-error`,
    ...run,
    `unknown`,
    ...run,
    `deleted`,
    ...run,
    `subsequent`,
    ...run,
    `reverted`,
    ...run,
  ])
})

Deno.test(`only a successful PR check on the same head and target can replace check on edit`, async () => {
  const ci = parse(await Deno.readTextFile(`.woodpecker/ci.yml`)) as { steps: typeof steps }
  const command = ci.steps.check.commands.at(-1)!.replaceAll("$$", "$")
  const match = {
    CI_PIPELINE_EVENT: `pull_request_metadata`,
    CI_COMMIT_SHA: `head`,
    CI_COMMIT_REF: `pr`,
    CI_COMMIT_REFSPEC: `target`,
    CI_PREV_PIPELINE_EVENT: `pull_request`,
    CI_PREV_PIPELINE_STATUS: `success`,
    CI_PREV_COMMIT_SHA: `head`,
    CI_PREV_COMMIT_REF: `pr`,
    CI_PREV_COMMIT_REFSPEC: `target`,
    CI_PREV_COMMIT_MESSAGE: `Ready`,
  }
  const check = async (changes: Partial<typeof match>, reuse: boolean, diff = `echo file`) => {
    const result = await new Deno.Command(`sh`, {
      args: [
        `-ec`,
        `PATH=/nonexistent
git() { test "$*" = "diff-tree --name-only HEAD^ HEAD --" && ${diff}; }
deno() { echo "deno $*"; }
${command}`,
      ],
      clearEnv: true,
      env: { ...match, ...changes },
    }).output()
    const output = new TextDecoder().decode(result.stdout).trim()
    expect({ changes, success: result.success, output }).toEqual({
      changes,
      success: true,
      output: reuse ? `check passed on this PR head` : `deno task check`,
    })
  }
  await check({}, true)
  await check({ CI_PREV_COMMIT_MESSAGE: `[WIP] Draft` }, true)
  await check({ CI_PREV_COMMIT_MESSAGE: `[WIP] Draft` }, false, `true`)
  await check({ CI_PREV_COMMIT_MESSAGE: `[WIP] Draft` }, false, `return 128`)
  await check({ CI_PIPELINE_EVENT: `pull_request` }, false)
  await check({
    CI_PREV_PIPELINE_EVENT: ``,
    CI_PREV_PIPELINE_STATUS: ``,
    CI_PREV_COMMIT_SHA: ``,
    CI_PREV_COMMIT_REF: ``,
    CI_PREV_COMMIT_REFSPEC: ``,
    CI_PREV_COMMIT_MESSAGE: ``,
  }, false)
  for (const status of [`failure`, `pending`, `running`, `canceled`]) {
    await check({ CI_PREV_PIPELINE_STATUS: status }, false)
  }
  await check({ CI_PREV_PIPELINE_EVENT: `pull_request_metadata` }, false)
  await check({ CI_PREV_PIPELINE_EVENT: `push` }, false)
  await check({ CI_PREV_COMMIT_SHA: `other` }, false)
  await check({ CI_PREV_COMMIT_REF: `other` }, false)
  await check({ CI_PREV_COMMIT_REFSPEC: `other` }, false)
})

Deno.test(`every .woodpecker file runs no apt-get, pins its images and explains its frozen installs`, async () => {
  const problems: string[] = []
  for await (const entry of Deno.readDir(`.woodpecker`)) {
    const lines = (await Deno.readTextFile(`.woodpecker/${entry.name}`)).split(`\n`)
    lines.forEach((line, i) => {
      const where = `.woodpecker/${entry.name}:${i + 1}`
      if (line.includes(`apt-get`)) {
        problems.push(`${where} runs apt-get: use the tools image (infra/ci/tools.dockerfile)`)
      }
      const image = line.match(/^\s*(?:- )?image: (?:&\w+ )?(\S+)/)?.[1]
      if (
        image && !image.startsWith(`*`) &&
        !image.startsWith(`docker.io/woodpeckerci/plugin-git:`) &&
        !/^[^@]+:[^@:/]+@sha256:[0-9a-f]{64}$/.test(image)
      ) {
        problems.push(`${where} image ${image} needs a version tag and an @sha256 digest`)
      }
      if (
        line.includes(`deno install --frozen`) &&
        !lines.slice(Math.max(0, i - 3), i).some((l) => l.includes(`no shared Deno cache`))
      ) {
        problems.push(`${where} needs a "no shared Deno cache" comment in the 3 lines before it`)
      }
    })
  }
  expect(problems).toEqual([])
})
