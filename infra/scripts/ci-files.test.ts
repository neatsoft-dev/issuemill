import { expect } from "@std/expect"
import { onlyClientSources } from "./ci-files.ts"

const PR = `pull_request`
const CLIENT = `apps/spa/src/app.tsx`
const present = () => true
const list = (...paths: string[]) => JSON.stringify(paths)
const sources = list(
  CLIENT,
  `apps/spa/src/views/runs/run-list.ts`,
  `apps/spa/src/styles.css`,
  `apps/admin/src/app.tsx`,
  `apps/admin/src/views/users.ts`,
  `apps/admin/src/theme/dark.css`,
)

interface Row {
  name: string
  event: string | undefined
  value: string | undefined
  isFile?: (path: string) => boolean
  expected: boolean
}

const rows: Row[] = [
  ...[PR, `pull_request_metadata`].map((event) => ({
    name: `${event} with spa and admin sources`,
    event,
    value: sources,
    expected: true,
  })),
  ...[`cron`, `tag`, `push`, undefined].map((event) => ({
    name: `event ${event}`,
    event,
    value: sources,
    expected: false,
  })),
  ...[
    `apps/api/+main.ts`,
    `apps/spa/deno.json`,
    `libs/ui/x.tsx`,
    `.woodpecker/ci.yml`,
  ].map((path) => ({
    name: `a client source mixed with ${path}`,
    event: PR,
    value: list(CLIENT, path),
    expected: false,
  })),
  ...[`apps/spa/src/../x.ts`, `apps/mpa/src/x.ts`, `apps/spa/src/x.json`, `x/apps/spa/src/a.ts`]
    .map((path) => ({ name: path, event: PR, value: list(path), expected: false })),
  ...[undefined, `?`, `[]`, `[false]`].map((value) => ({
    name: `file list ${value}`,
    event: PR,
    value,
    expected: false,
  })),
  {
    name: `one path that is not a file`,
    event: PR,
    value: list(CLIENT, `apps/spa/src/folder.ts`),
    isFile: (path) => path === CLIENT,
    expected: false,
  },
  {
    name: `a path the file check throws on, as for a deleted file`,
    event: PR,
    value: list(CLIENT),
    isFile: () => {
      throw new Error(`not found`)
    },
    expected: false,
  },
]

for (const { name, event, value, isFile = present, expected } of rows) {
  Deno.test(`onlyClientSources is ${expected} for ${name}`, () => {
    expect(onlyClientSources(event, value, isFile)).toBe(expected)
  })
}
