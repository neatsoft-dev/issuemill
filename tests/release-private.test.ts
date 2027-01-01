import { expect } from "@std/expect"
import { parse } from "@std/yaml"

/**
 * The release never pushes an image that holds source to a public or missing Docker Hub
 * repository: `check-private` in .woodpecker/release.yml asks Docker Hub first, and every publish
 * step but the base's waits for it. The step's own script runs here, with a fake `curl`.
 */

interface Step {
  image: string
  commands: string[]
  depends_on?: string[]
  environment?: Record<string, unknown>
}

const { steps } = parse(await Deno.readTextFile(`.woodpecker/release.yml`)) as {
  steps: Record<string, Step>
}

const names = [`api`, `api-node`, `api-bun`, `spa`, `mpa`, `mpa-node`, `mpa-bun`]
const repositories = names.map((name) => `antonshubin/ringmaster-next-${name}`)
const token = `fake-hub-token`
const jwt = `fake-hub-jwt`
const isPrivate = `200 {"name":"x","is_private":true,"star_count":0}`
const signedIn = `200 {"access_token":"${jwt}"}`

/**
 * Answers `<status> <body>` from SIGN_IN, from ODD for the repository named ODD_NAME, and from
 * REPOSITORY for the others. A leading `cut` sends the answer and then fails, as a dropped
 * connection does. As the real one, it reads secrets from stdin, honours `-f` and `-w`, and
 * answers 401 to a wrong login. It logs its arguments to stderr.
 */
const fakeCurl = `curl() {
  sent=$(cat)
  echo "curl $*" >&2
  format= previous=
  for url; do
    test "$previous" != -w || format=$url
    previous=$url
  done
  case "$url" in
    https://hub.docker.com/v2/auth/token)
      login='{"identifier":"user","secret":"${token}"}' answer=$SIGN_IN ;;
    https://hub.docker.com/v2/repositories/*-"$ODD_NAME"/)
      login='Authorization: Bearer ${jwt}' answer=$ODD ;;
    *) login='Authorization: Bearer ${jwt}' answer=$REPOSITORY ;;
  esac
  test "$sent" = "$login" || answer='401 {}'
  code=0
  case "$answer" in "cut "*) code=18 answer=\${answer#cut } ;; esac
  status=\${answer%% *}
  if test "$status" -ge 400; then
    case " $*" in *" -f"*) code=22 answer="$status " ;; esac
  fi
  printf '%s' "\${answer#* }"
  printf '%s' "$format" | sed "s/%{http_code}/$status/"
  return $code
}`

async function check(answers: { signIn?: string; oddName?: string; odd?: string }) {
  expect(Object.keys(steps)).toContain(`check-private`)
  const step = steps[`check-private`]
  const { success, stdout, stderr } = await new Deno.Command(`sh`, {
    args: [`-ec`, `${fakeCurl}\n${step.commands.join(`\n`).replaceAll(`$$`, `$`)}`],
    clearEnv: true,
    env: {
      IMAGE_PREFIX: String(step.environment?.IMAGE_PREFIX),
      DOCKERHUB_USERNAME: `user`,
      DOCKERHUB_TOKEN: token,
      SIGN_IN: answers.signIn ?? signedIn,
      REPOSITORY: isPrivate,
      ODD_NAME: answers.oddName ?? ``,
      ODD: answers.odd ?? ``,
    },
  }).output()
  const output = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr)
  // The output holds curl's arguments too, so this covers both.
  expect(output).not.toContain(token)
  expect(output).not.toContain(jwt)
  const queried = [...output.matchAll(/^curl .*\/v2\/repositories\/(\S+)\/$/gm)].map((m) => m[1])
  const refused = output.split(`\n`).filter((line) => line.startsWith(`Refusing to publish`))
  return { success, queried, refused }
}

Deno.test(`the release goes on when all seven repositories with source are private`, async () => {
  expect(await check({})).toEqual({ success: true, queried: repositories, refused: [] })
})

for (
  const [answer, odd] of [
    [`a public repository`, `200 {"name":"x","is_private":false,"star_count":0}`],
    [`a missing repository`, `404 {"message":"object not found","errinfo":{}}`],
    [`an answer without the visibility`, `200 {"name":"x"}`],
    [`an empty answer`, `200 `],
    [
      `a public repository whose description claims it is private`,
      `200 {"description":"\\"is_private\\":true","is_private":false}`,
    ],
    [`a refused login`, `401 ${isPrivate.slice(4)}`],
    [`a rate limit`, `429 ${isPrivate.slice(4)}`],
    [`a server error`, `500 ${isPrivate.slice(4)}`],
    [`a redirect`, `301 ${isPrivate.slice(4)}`],
    [`a connection that drops`, `cut ${isPrivate}`],
  ]
) {
  Deno.test(`the release stops on ${answer}, names it and checks the others`, async () => {
    const { success, queried, refused } = await check({ oddName: `api-bun`, odd })
    expect({ success, queried }).toEqual({ success: false, queried: repositories })
    expect(refused).toHaveLength(1)
    expect(refused[0]).toContain(`antonshubin/ringmaster-next-api-bun `)
    expect(refused[0]).toMatch(/create it as private/i)
  })
}

for (
  const [answer, signIn] of [
    [`is refused`, `401 {"access_token":"${jwt}"}`],
    [`drops the connection`, `cut ${signedIn}`],
    [`returns no access token`, `200 {}`],
  ]
) {
  Deno.test(`the release stops before any repository when the sign-in ${answer}`, async () => {
    const { success, queried, refused } = await check({ signIn })
    expect({ success, queried }).toEqual({ success: false, queried: [] })
    expect(refused).toHaveLength(1)
  })
}

Deno.test(`every published image but the base waits for the check, which covers it`, async () => {
  const publishing = Object.entries(steps).filter(([name]) => name.startsWith(`publish-`))
  const unchecked = publishing
    .filter(([, step]) => !step.depends_on?.includes(`check-private`))
    .map(([name]) => name)
  // Only the base holds no source. Give any other step here `depends_on: check-private`.
  expect(unchecked).toEqual([`publish-base`])
  const { queried } = await check({})
  // A new image goes in the list of names in `check-private` too.
  expect(queried.toSorted()).toEqual(
    publishing
      .filter(([name]) => name !== `publish-base`)
      .map(([, { environment }]) => `${environment?.IMAGE_PREFIX}-${environment?.NAME}`)
      .toSorted(),
  )
})

Deno.test(`only the check and the publish steps hold the Docker Hub login`, () => {
  const holders = Object.entries(steps)
    .filter(([, step]) => JSON.stringify(step).includes(`from_secret`))
    .map(([name]) => name)
  expect(holders.toSorted()).toEqual(
    [`check-private`, `publish-base`, ...names.map((name) => `publish-${name}`)].toSorted(),
  )
})
