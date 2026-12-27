/**
 * Holds every Dockerfile of the repository to its rules.
 *
 * Every Deno image starts from the base image: an `ARG BASE_IMAGE` and a `FROM ${BASE_IMAGE}`. The
 * Node and Bun images and the few that start from another public image are listed by name, so a
 * new Dockerfile either uses the base image or joins a list on purpose.
 *
 * Every `FROM` names the registry its image comes from (`docker.io/denoland/deno:…`). A short name
 * such as `denoland/deno` is looked up in whatever registries the builder is set up to search, so
 * the same file can pull a different image on another machine. A `FROM ${BASE_IMAGE}` is judged by
 * the default of its build argument; a caller that passes another value answers for that value.
 * The base image is built on the machine itself. Its default name starts with `localhost/`: Podman
 * reads that as a locally built image, and Docker as a registry on this machine, so a build run by
 * hand with the default fails there instead of asking Docker Hub for a stranger's image. Compose,
 * the release pipeline and the e2e scripts all pass `BASE_IMAGE`.
 *
 * Every `deno install` and `deno cache` runs with `--frozen`, so an image build fails when
 * `deno.lock` does not match `deno.jsonc` instead of resolving versions CI never tested. The base
 * image and the Node and Bun images try the install three times, so a download dropped during the
 * install does not fail the build, and every attempt keeps `--frozen`.
 *
 * `deno bundle` downloads esbuild on first use, and `deno.lock` does not list it, so the install
 * cannot fetch it. Every image whose build bundles fetches it first, in a step of three attempts.
 *
 * Every `apk add` tries three times, waiting 10 and then 30 seconds, so one transient DNS or
 * Alpine mirror drop does not fail the build.
 *
 * These tests read the Dockerfiles and pin those lines; they do not run them.
 */

import { namesRegistry } from "./image-registry.ts"
import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"

const ROOT = fromFileUrl(new URL("../", import.meta.url))

/** A file name that is a Dockerfile: `Dockerfile`, `dockerfile.prod`, `Dockerfile.base`, `api.Dockerfile`. */
export function isDockerfile(name: string): boolean {
  return /^dockerfile(\..+)?$/i.test(name) || /\.dockerfile$/i.test(name)
}

/**
 * A directory the search does not enter. `.volumes` holds the data of the development stack, which
 * belongs to the containers' users and often cannot be read.
 */
export function isSkippedDirectory(name: string): boolean {
  return name === ".git" || name === "node_modules" || name === ".volumes"
}

/** Every Dockerfile under `directory`, as its path from the root. */
async function dockerfiles(directory = ""): Promise<string[]> {
  const found: string[] = []
  for await (const entry of Deno.readDir(`${ROOT}${directory}`)) {
    const path = `${directory}${entry.name}`
    if (entry.isDirectory) {
      if (isSkippedDirectory(entry.name)) continue
      found.push(...await dockerfiles(`${path}/`))
    } else if (entry.isFile && isDockerfile(entry.name)) found.push(path)
  }
  return found.sort()
}

/** The instructions of a Dockerfile: comments dropped, lines ending in `\` joined to the next. */
export function instructions(dockerfile: string): string[] {
  return dockerfile.replace(/\\\r?\n/g, " ").split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
}

/** Puts the defaults of the `ARG` lines read so far into `${NAME}` and `$NAME`; an unknown name stays. */
function expand(text: string, defaults: Map<string, string>): string {
  return text.replace(
    /\$\{(\w+)\}|\$(\w+)/g,
    (whole, braced, bare) => defaults.get(braced ?? bare) ?? whole,
  )
}

/**
 * The image of every `FROM` that does not name a registry, as the Dockerfile wrote it. A registry
 * is a first path part that is a host: it holds a dot or a port, or is `localhost`. `scratch` and
 * an earlier stage of the same file are no images. A build argument counts with its default, and
 * one without a default names nothing.
 */
export function imagesWithoutRegistry(dockerfile: string): string[] {
  const defaults = new Map<string, string>()
  const stages = new Set<string>()
  const short: string[] = []
  for (const line of instructions(dockerfile)) {
    const arg = /^ARG\s+(\w+)(?:=(.*))?$/i.exec(line)
    if (arg) {
      if (arg[2] !== undefined) defaults.set(arg[1], expand(arg[2].replace(/^"|"$/g, ""), defaults))
      continue
    }
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line)
    if (!from) continue
    const image = expand(from[1], defaults)
    if (!namesRegistry(image) && image !== "scratch" && !stages.has(image.toLowerCase())) {
      short.push(from[1])
    }
    if (from[2]) stages.add(from[2].toLowerCase())
  }
  return short
}

/** Every `deno install`, `deno i` and `deno cache` command that does not run with `--frozen`. */
export function unfrozenInstalls(dockerfile: string): string[] {
  return instructions(dockerfile)
    .filter((line) => /^RUN\s/i.test(line))
    .flatMap((line) => line.replace(/^RUN\s+/i, "").split(/&&|\|\||;|\|/))
    .map((command) => command.trim().replace(/\s+/g, " "))
    .filter((command) => /\bdeno\s+(install|i|cache)\b/.test(command))
    .filter((command) => !/\s--frozen(=true)?(\s|$)/.test(command))
}

/** Every `deno install`, `deno i` and `deno cache` command, frozen or not. */
function installs(dockerfile: string): string[] {
  return instructions(dockerfile).filter((line) =>
    /^RUN\s.*\bdeno\s+(install|i|cache)\b/i.test(line)
  )
}

/**
 * Every `RUN` instruction that calls `apk add` without retrying it twice (three attempts, waiting
 * 10 and then 30 seconds, with the same `apk add` command on each attempt).
 */
export function unretriedApkAdds(dockerfile: string): string[] {
  const bad: string[] = []
  for (const raw of instructions(dockerfile)) {
    if (!/^RUN\s/i.test(raw) || !/\bapk\s+add\b/.test(raw)) continue
    const line = raw.replace(/^RUN\s+/i, ``).replace(/\s+/g, ` `)
    const match =
      /^(.+?)\s*\|\|\s*\{\s*sleep 10;\s*(.+?);\s*\}\s*\|\|\s*\{\s*sleep 30;\s*(.+?);\s*\}$/
        .exec(line)
    if (
      !match || !/^apk\s+add\b/.test(match[1]) || match[1] !== match[2] || match[1] !== match[3]
    ) {
      bad.push(line)
    }
  }
  return bad
}

const read = (path: string) => Deno.readTextFile(`${ROOT}${path}`)

Deno.test("every Dockerfile of the repository is found, in any letter case", async () => {
  // A wrong root or a walk that skips too much must not pass by checking fewer files.
  expect(await dockerfiles()).toEqual(expect.arrayContaining([
    "Dockerfile.base",
    "apps/api/dockerfile",
    "apps/api/dockerfile.bun",
    "apps/api/dockerfile.node",
    "apps/mpa/dockerfile.bun",
    "apps/mpa/dockerfile.node",
    "apps/mpa/dockerfile.prod",
    "apps/spa/dockerfile.dev",
    "apps/spa/dockerfile.prod",
  ]))
  expect(
    ["Dockerfile", "dockerfile", "DOCKERFILE.base", "dockerfile.prod", "api.Dockerfile"].filter(
      (name) => !isDockerfile(name),
    ),
  ).toEqual([])
  expect(["dockerfiles.test.ts", "dockerfile-base.test.ts", ".dockerignore"].filter(isDockerfile))
    .toEqual([])
})

Deno.test("every FROM in every Dockerfile names its registry", async () => {
  const short: string[] = []
  for (const path of await dockerfiles()) {
    short.push(...imagesWithoutRegistry(await read(path)).map((image) => `${path}: FROM ${image}`))
  }
  expect(short).toEqual([])
})

Deno.test("every deno install and cache is frozen, and each install attempt has a deadline", async () => {
  const unfrozen: string[] = []
  for (const path of await dockerfiles()) {
    unfrozen.push(...unfrozenInstalls(await read(path)).map((command) => `${path}: ${command}`))
  }
  expect(unfrozen).toEqual([])
  // The base image installs the dependencies: with that line gone, nothing above would be checked.
  expect(installs(await read("Dockerfile.base"))).toEqual([RETRIED_INSTALL])
  for (const path of [...NODE_BUN_DOCKERFILES, ...WEBSITE_NODE_BUN_DOCKERFILES]) {
    expect({ path, installs: installs(await read(path)) }).toEqual({
      path,
      installs: [RETRIED_INSTALL],
    })
  }
})

Deno.test("the Node and Bun images fetch esbuild between the retried install and their build", async () => {
  for (const path of NODE_BUN_DOCKERFILES) {
    const lines = instructions(await read(path))
    const install = lines.indexOf(RETRIED_INSTALL)
    expect({ path, next: lines.slice(install + 1, install + 3) }).toEqual({
      path,
      next: [RETRIED_ESBUILD_FETCH, "RUN deno task server:build"],
    })
  }
  for (const path of WEBSITE_NODE_BUN_DOCKERFILES) {
    const lines = instructions(await read(path))
    const install = lines.indexOf(RETRIED_INSTALL)
    expect({ path, next: lines[install + 1] }).toEqual({ path, next: RETRIED_ESBUILD_FETCH })
    expect(lines[install + 2]).toMatch(/^RUN\s.*\bdeno task mpa:build\b/)
    // The final image copies apps/mpa/dist, so the healthcheck must be bundled there (#175).
    const bundled = lines[install + 2].replace(/\s+/g, ` `).endsWith(` && ${HEALTHCHECK_BUNDLE}`)
    expect({ path, bundled }).toEqual({ path, bundled: true })
  }
})

Deno.test("the website's production image fetches esbuild right before its build", async () => {
  const lines = instructions(await read("apps/mpa/dockerfile.prod"))
  const build = lines.findIndex((line) => /^RUN\s.*\bdeno task mpa:build\b/.test(line))
  expect(build).toBeGreaterThan(0)
  expect(lines[build - 1]).toBe(RETRIED_ESBUILD_FETCH)
})

Deno.test(`every apk add in every Dockerfile tries three times`, async () => {
  const unretried: string[] = []
  const seen = new Set<string>()
  for (const path of await dockerfiles()) {
    const text = await read(path)
    if (instructions(text).some((line) => /^RUN\s.*\bapk\s+add\b/i.test(line))) seen.add(path)
    unretried.push(...unretriedApkAdds(text).map((command) => `${path}: ${command}`))
  }
  if (unretried.length > 0) {
    throw new Error(
      `Every apk add in a Dockerfile must retry twice (\`<cmd> || { sleep 10; <cmd>; } || { sleep 30; <cmd>; }\`) so a transient DNS or mirror error does not fail the build. Update these lines:\n${
        unretried.join(`\n`)
      }`,
    )
  }
  // The base and API images install Alpine packages: with those lines gone, nothing above is checked.
  for (const path of [`Dockerfile.base`, ...NODE_BUN_DOCKERFILES]) {
    if (!seen.has(path)) {
      throw new Error(
        `Expected ${path} to run apk add (for vips); update the list in tests/dockerfiles.test.ts if it no longer installs Alpine packages.`,
      )
    }
  }
})

Deno.test(`an apk add is unretried without two identical fallback attempts`, () => {
  expect(unretriedApkAdds(`
    RUN apk add --no-cache vips-tools
    RUN apk add --no-cache curl || { sleep 10; apk add --no-cache curl; }
    RUN apk add --no-cache a b || { sleep 10; apk add --no-cache a; } || { sleep 30; apk add --no-cache a b; }
    RUN echo hi && apk add --no-cache curl || { sleep 10; apk add --no-cache curl; } || { sleep 30; apk add --no-cache curl; }
    RUN apk add --no-cache vips-tools vips-heif \\
      || { sleep 10; apk add --no-cache vips-tools vips-heif; } \\
      || { sleep 30; apk add --no-cache vips-tools vips-heif; }
    RUN apk add --no-cache curl || { sleep 10; apk add --no-cache curl; } || { sleep 30; apk add --no-cache curl; }
    # RUN apk add --no-cache ignored
  `)).toEqual([
    `apk add --no-cache vips-tools`,
    `apk add --no-cache curl || { sleep 10; apk add --no-cache curl; }`,
    `apk add --no-cache a b || { sleep 10; apk add --no-cache a; } || { sleep 30; apk add --no-cache a b; }`,
    `echo hi && apk add --no-cache curl || { sleep 10; apk add --no-cache curl; } || { sleep 30; apk add --no-cache curl; }`,
  ])
})

/** The images of the API on Node and Bun (#748). */
const NODE_BUN_DOCKERFILES = ["apps/api/dockerfile.node", "apps/api/dockerfile.bun"]

/** The images of the website on Node and Bun (#623). */
const WEBSITE_NODE_BUN_DOCKERFILES = ["apps/mpa/dockerfile.node", "apps/mpa/dockerfile.bun"]

/**
 * Three attempts, 10 and 30 seconds apart, each with a five-minute deadline: a stalled download
 * never exits, so without one the retries never run and the build hangs until killed (#1140).
 */
const threeAttempts = (command: string) => {
  const attempt = `timeout 300 ${command}`
  return `${attempt} || { sleep 10; ${attempt}; } || { sleep 30; ${attempt}; }`
}

/** The install of those four images and the base image: a dropped download gets two more attempts. */
const RETRIED_INSTALL = `RUN ${threeAttempts(`deno install --frozen`)}`

/** Bundles one small file to download esbuild before the build: three attempts, as the install. */
const RETRIED_ESBUILD_FETCH = `RUN ${
  threeAttempts(`deno bundle --platform deno -o /tmp/esbuild-fetch.js apps/healthcheck.ts`)
}`

/** Bundles the website's healthcheck into the build output its Node and Bun images copy. */
const HEALTHCHECK_BUNDLE =
  `deno bundle --platform deno -o apps/mpa/dist/healthcheck.js apps/healthcheck.ts`

/** The image of every `FROM` that is not pinned by a digest; an earlier stage is no image. */
export function imagesWithoutDigest(dockerfile: string): string[] {
  const stages = new Set<string>()
  const loose: string[] = []
  for (const line of instructions(dockerfile)) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line)
    if (!from) continue
    if (!stages.has(from[1].toLowerCase()) && !/@sha256:[0-9a-f]{64}$/.test(from[1])) {
      loose.push(from[1])
    }
    if (from[2]) stages.add(from[2].toLowerCase())
  }
  return loose
}

Deno.test("the Node and Bun images pin every image they start from by digest", async () => {
  for (const path of [...NODE_BUN_DOCKERFILES, ...WEBSITE_NODE_BUN_DOCKERFILES]) {
    const dockerfile = await read(path)
    expect({ path, loose: imagesWithoutDigest(dockerfile) }).toEqual({ path, loose: [] })
    expect(instructions(dockerfile).filter((line) => /^FROM\s/i.test(line)).length).toBe(2)
  }
})

Deno.test("the CI image of the browser steps pins the Playwright image it starts from by digest", async () => {
  const path = `infra/ci/playwright.dockerfile`
  expect({ path, loose: imagesWithoutDigest(await read(path)) }).toEqual({ path, loose: [] })
})

Deno.test("the Node image runs the API on Node, and the Bun image on Bun", async () => {
  for (const runtime of ["node", "bun"]) {
    const final = instructions(await read(`apps/api/dockerfile.${runtime}`)).filter((line) =>
      /^CMD\s/i.test(line)
    )
    expect(final).toEqual([`CMD ["${runtime}", "dist/server/api.js"]`])
  }
})

// A shell left waiting on `deno task` does not pass SIGTERM on, so `docker stop` would kill the API
// after its grace period instead of letting it drain. `exec` holds on any shell.
Deno.test("the Deno API image hands SIGTERM to the API: its shell execs every deno task", async () => {
  const [cmd] = instructions(await read(`apps/api/dockerfile`)).filter((line) =>
    /^CMD\s/i.test(line)
  )
  const [shell, flag, script] = JSON.parse(cmd.replace(/^CMD\s+/i, ``)) as string[]
  expect([shell, flag]).toEqual([`sh`, `-c`])
  const runs = [...script.matchAll(/(\S+)\s+deno\s+task\s/g)].map((match) => match[1])
  expect(runs).toEqual([`exec`, `exec`])
})

Deno.test("the website's Node image runs it on Node, and its Bun image on Bun", async () => {
  for (const runtime of ["node", "bun"]) {
    const final = instructions(await read(`apps/mpa/dockerfile.${runtime}`)).filter((line) =>
      /^CMD\s/i.test(line)
    )
    expect(final).toEqual([`CMD ["${runtime}", "apps/mpa/dist/start.js"]`])
  }
})

Deno.test("an image is loose without a digest, by tag alone or with a short digest", () => {
  expect(imagesWithoutDigest(`
    FROM docker.io/denoland/deno:alpine-2.9.7@sha256:${"a".repeat(64)} AS build
    FROM docker.io/library/node:26.13.0-alpine
    FROM docker.io/oven/bun:1.4.4-alpine@sha256:abc
    FROM build
  `)).toEqual([
    "docker.io/library/node:26.13.0-alpine",
    "docker.io/oven/bun:1.4.4-alpine@sha256:abc",
  ])
})

Deno.test("a FROM is short when its image, or its build argument's default, has no registry", () => {
  expect(imagesWithoutRegistry(`
    ARG DENO_VERSION=2.9.7
    ARG BASE_IMAGE=app/deno-base:\${DENO_VERSION}
    ARG ELSEWHERE
    FROM denoland/deno:alpine-\${DENO_VERSION}
    FROM \${BASE_IMAGE} AS build
    FROM --platform=linux/amd64 nginx
    FROM $ELSEWHERE
    from library/alpine:3
  `)).toEqual([
    "denoland/deno:alpine-${DENO_VERSION}",
    "${BASE_IMAGE}",
    "nginx",
    "$ELSEWHERE",
    "library/alpine:3",
  ])
})

Deno.test("a FROM is not short for a registry host, localhost, scratch or an earlier stage", () => {
  expect(imagesWithoutRegistry(`
    ARG DENO_VERSION=2.9.7
    ARG BASE_IMAGE="localhost/app/deno-base:\${DENO_VERSION}"
    FROM docker.io/denoland/deno:alpine-\${DENO_VERSION} AS Deps
    FROM \${BASE_IMAGE} AS build
    FROM --platform=linux/amd64 registry.example.com:5000/team/app:1
    FROM localhost:5000/app
    FROM deps
    FROM build AS final
    FROM scratch
  `)).toEqual([])
})

Deno.test("an install is unfrozen without --frozen, with --frozen=false, or beside a frozen one", () => {
  expect(unfrozenInstalls(`
    RUN deno install
    RUN deno install --frozen=false
    RUN deno install --frozen && deno cache apps/healthcheck.ts
    RUN apk add curl; deno i \\
      --allow-scripts
    # RUN deno install
    RUN deno install --frozen
    RUN deno cache --frozen=true apps/healthcheck.ts
    RUN deno task mpa:build
    RUN deno install --frozen || { sleep 10; deno install; }
    RUN timeout 300 deno install
    RUN timeout 300 deno install --frozen || { sleep 10; timeout 300 deno install --frozen; }
  `)).toEqual([
    "deno install",
    "deno install --frozen=false",
    "deno cache apps/healthcheck.ts",
    "deno i --allow-scripts",
    "deno install",
    "timeout 300 deno install",
  ])
})

Deno.test("the SPA image makes what nginx serves readable, whatever the checkout's modes", async () => {
  // Under umask 077 every file of the checkout is mode 600, and `COPY` keeps that mode (#394).
  const lines = instructions(await read("apps/spa/dockerfile.prod"))
  // After the build and the source map split, so the split copy gets its modes too.
  expect(lines.find((line) => line.startsWith(`RUN deno task spa:build`)))
    .toMatch(/&& chmod -R a\+rX apps\/spa$/)
  const fromBuild = lines.filter((line) => /^COPY\s+(--\S+\s+)*--from=build\b/.test(line))
  expect(fromBuild.length).toBeGreaterThan(0)
  for (const line of fromBuild) expect(line).toMatch(/\s\/app\/apps\/spa\//)
})

Deno.test("the search for Dockerfiles stays out of git's folder, installed packages and the stack's data", () => {
  expect([".git", "node_modules", ".volumes"].map(isSkippedDirectory)).toEqual([true, true, true])
  expect(["apps", ".woodpecker", "volumes", "infra"].map(isSkippedDirectory)).toEqual([
    false,
    false,
    false,
    false,
  ])
})
