/**
 * The merge pass's GitHub reads over `fetch`, in this process: a `gh` process per read takes twice
 * as long. {@link githubHttp} wraps the {@link Exec} port, so `ghCli` keeps its checks, timeouts
 * and shared quota pause whichever client answers.
 *
 * @module
 */
import { type } from "arktype"
import { PayloadTooLargeError, readBoundedText } from "@spy4x/net/bounded-body"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  CLOSURE_JQ,
  DELIVERY_PULL_JQ,
  type Exec,
  GATE_PR_FIELDS,
  labeledJq,
  MERGE_PR_FIELDS,
  PULL_BODY_JQ,
  RAW_FILE,
  REPO_IDENTITY_JQ,
  REPO_NAME_JQ,
  TRAIN_PR_FIELDS,
  woodpeckerHooksJq,
} from "./github.ts"
import type { RestAllowance } from "./github-rest.ts"

const API = `https://api.github.com`
const JSON_ACCEPT = `application/vnd.github+json`
const REDIRECTS: readonly number[] = [301, 302, 307, 308]
const MAX_REDIRECTS = 3

/** The most bytes read of one answer; GitHub cuts a recursive file list at 7 MB. */
export const BODY_MAX_BYTES = 32 * 1024 * 1024
/** The most answers kept for their ETag. */
export const CACHE_MAX_ENTRIES = 500
/** The most memory the kept answers take, at two bytes a character. */
export const CACHE_MAX_BYTES = 64 * 1024 * 1024
/** The most pages of 100 read of one list; a longer one fails instead of being cut. */
export const MAX_PAGES = 50
/** The most characters of GitHub's own message an error quotes. */
const MESSAGE_MAX = 1000

/** A read GitHub or this client refused: `message` is what `gh` would print on stderr. */
class Refused extends Error {
  constructor(message: string, readonly stdout = ``) {
    super(message)
  }
}

const Fields = type({ "[string]": `unknown` })
const Named = type({ name: `string` })
const Pathed = type({ path: `string` })
const Closure = type({
  state: `string`,
  "state_reason?": `string | null`,
  labels: Named.array(),
})
const Hooks = type({ id: `number`, config: { "url?": `string | null` } }).array()
const PullDelivery = type({
  request: { payload: { pull_request: { number: `number`, head: { sha: `string` } } } },
})
const Tree = type({ truncated: `boolean`, tree: Pathed.array() })

const Rows = type(`unknown[]`)

type Filter = (json: unknown) => unknown[]
/** What each `--jq` filter of the merge pass prints: one value per line. Any other goes to `gh`. */
const FILTERS = new Map<string, Filter>([
  ...[
    `.default_branch`,
    `.mergeable`,
    `.state`,
    `.files`,
    `.status`,
    `.ahead_by`,
    `.allow_merge_commit`,
    REPO_NAME_JQ,
  ].map((filter): [string, Filter] => [
    filter,
    (json) => [Fields.assert(json)[filter.slice(1)]],
  ]),
  [PULL_BODY_JQ, (json) => [Fields.assert(json).body ?? ``]],
  [REPO_IDENTITY_JQ, (json) => {
    const { id, full_name } = Fields.assert(json)
    return [`${id} ${full_name}`]
  }],
  [CLOSURE_JQ, (json) => {
    const { state, state_reason: reason = null, labels } = Closure.assert(json)
    return [{ state, reason, labels: labels.map(({ name }) => name) }]
  }],
  [`.base_commit.sha, .merge_base_commit.sha`, (json) => {
    const { base_commit, merge_base_commit } = Fields.assert(json)
    return [Fields.assert(base_commit).sha, Fields.assert(merge_base_commit).sha]
  }],
  [`.truncated, (.tree[].path | select(endswith(".sql")))`, (json) => {
    const { truncated, tree } = Tree.assert(json)
    return [truncated, ...tree.map(({ path }) => path).filter((path) => path.endsWith(`.sql`))]
  }],
  [DELIVERY_PULL_JQ, (json) => {
    const { number, head } = PullDelivery.assert(json).request.payload.pull_request
    return [`${number} ${head.sha}`]
  }],
  [`.[].path`, (json) => Pathed.array().assert(json).map(({ path }) => path)],
])

const Timeline = type({
  "event?": `string`,
  "label?": { name: `string` },
  "created_at?": `string`,
}).array()

/**
 * The filter `jq` names: one of {@link FILTERS}, `labeledJq` of any label, or
 * `woodpeckerHooksJq` of any origin.
 */
function filterOf(jq: string): Filter | undefined {
  const quoted = /\.label\.name == ("(?:[^"\\]|\\.)*")\)/.exec(jq)?.[1]
  const label: unknown = quoted && JSON.parse(quoted)
  if (typeof label === `string` && jq === labeledJq(label)) {
    return (json) => [
      Timeline.assert(json).filter((e) => e.event === `labeled` && e.label?.name === label)
        .map((e) => e.created_at),
    ]
  }
  const origin = /startswith\("([^"\\]+)\/"\)/.exec(jq)?.[1]
  if (!origin || jq !== woodpeckerHooksJq(origin)) return FILTERS.get(jq)
  return (json) =>
    Hooks.assert(json).filter(({ config }) => config.url?.startsWith(`${origin}/`))
      .map(({ id }) => id)
}

/** `values` as `gh --jq` prints them: a string bare, a missing one as an empty line. */
const printed = (values: unknown[]): string =>
  values.map((value) =>
    `${typeof value === `string` ? value : value == null ? `` : JSON.stringify(value)}\n`
  ).join(``)

const PageInfo = type({ hasNextPage: `boolean`, endCursor: `string | null` })
const Page = type({ nodes: `object[]`, pageInfo: PageInfo })
type Page = typeof Page.infer & {
  /** The commit whose checks these are. */
  of?: string
}
const HeadChecks = type({
  nodes: type({
    commit: { oid: `string`, statusCheckRollup: type({ contexts: Page }).or(`null`) },
  }).array(),
})

const Author = type({ login: `string`, "id?": `string` }).or(`null`)
const AUTHOR = `author { login ... on User { id } }`
/** An author as `gh` prints a pull request's: only a person's account has an id in {@link AUTHOR}. */
const authored = (author: typeof Author.infer) => ({
  login: author?.id ? author.login : `app/${author?.login ?? ``}`,
})
const Commented = type({ author: Author, body: `string`, createdAt: `string` })
const Check = type({ __typename: `'StatusContext'`, context: `string`, state: `string` })
  .and({ targetUrl: `string | null` })
  .or({
    __typename: `'CheckRun'`,
    name: `string`,
    status: `string`,
    conclusion: `string | null`,
    detailsUrl: `string | null`,
    checkSuite: type({ workflowRun: type({ workflow: Named }).or(`null`) }).or(`null`),
  })

/** A list `gh pr view` prints whole: its GraphQL, its page in the answer, and one printed item. */
interface List {
  select: string
  /** The page; `null` for the checks of a pull request with no commit, which `gh` prints as such. */
  page(raw: unknown): Page | null
  print?(node: unknown): unknown
}

const PAGE_INFO = `pageInfo { hasNextPage endCursor }`
const LISTS: Record<string, List> = {
  comments: {
    select: `comments(first: 100, after: $after) {
      nodes { ${AUTHOR} body createdAt } ${PAGE_INFO}
    }`,
    page: Page.assert,
    print(node) {
      const { author, body, createdAt } = Commented.assert(node)
      // `gh` 2.104.0 prints a bot's bare login here, which could equal the owner's.
      return { author: authored(author), body, createdAt }
    },
  },
  closingIssuesReferences: {
    select: `closingIssuesReferences(first: 100, after: $after) {
      nodes { number repository { name owner { login } } } ${PAGE_INFO}
    }`,
    page: Page.assert,
  },
  // `gh` prints the first 100 files alone.
  files: {
    select: `files(first: 100, after: $after) { nodes { path } ${PAGE_INFO} }`,
    page: Page.assert,
  },
  statusCheckRollup: {
    select: `statusCheckRollup: commits(last: 1) { nodes { commit { oid statusCheckRollup {
      contexts(first: 100, after: $after) {
        nodes {
          __typename
          ... on StatusContext { context state targetUrl }
          ... on CheckRun {
            name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } }
          }
        }
        ${PAGE_INFO}
      }
    } } } }`,
    page(raw) {
      const head = HeadChecks.assert(raw).nodes[0]?.commit
      if (!head) return null
      const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
      return { ...head.statusCheckRollup?.contexts ?? none, of: head.oid }
    },
    print(node) {
      const check = Check.assert(node)
      if (check.__typename === `StatusContext`) {
        return { ...check, targetUrl: check.targetUrl ?? `` }
      }
      const { checkSuite, conclusion, detailsUrl, ...run } = check
      return {
        ...run,
        conclusion: conclusion ?? ``,
        detailsUrl: detailsUrl ?? ``,
        workflowName: checkSuite?.workflowRun?.workflow.name ?? ``,
      }
    },
  },
}

/** The GraphQL of the fields that are no plain value and no {@link LISTS} entry. */
const SELECTIONS: Record<string, string> = {
  author: AUTHOR,
  labels: `labels(first: 100) { nodes { name } }`,
  milestone: `milestone { title }`,
  mergeCommit: `mergeCommit { oid }`,
}
const selection = (fields: readonly string[]): string =>
  fields.map((field) => LISTS[field]?.select ?? SELECTIONS[field] ?? field).join(` `)

/** The value of a field that is no {@link LISTS} entry, as `gh --json` prints it. */
function plain(field: string, raw: unknown): unknown {
  if (field === `labels`) return type({ nodes: `object[]` }).assert(raw).nodes
  return field === `author` ? authored(Author.assert(raw)) : raw
}

/** The `--json` fields of each command the merge pass reads through GraphQL. */
const VIEWS: Record<string, readonly string[]> = {
  "pr view": [MERGE_PR_FIELDS, GATE_PR_FIELDS, `files`],
  "issue view": [
    `number,title,labels,author,milestone,createdAt,updatedAt,state,body,comments,url`,
  ],
  "pr list": [TRAIN_PR_FIELDS, `number,title,body,author,mergedAt,mergeCommit`],
}

const Item = type({ data: { repository: { item: Fields } } })
const Pulls = type({ data: { repository: { pullRequests: Page } } })

const Complaint = type({ "message?": `string`, "errors?": `unknown` })
const Messages = type({ message: `string` }).array()

/** What went wrong in GitHub's answer `text`, as `gh` words it; `null` for nothing. */
function complaint(status: number, text: string): string | null {
  const failed = status < 200 || status > 299
  let body
  try {
    body = Complaint(JSON.parse(text))
  } catch {
    // Not JSON: a proxy's page, of which nothing is quoted.
  }
  if (body && !(body instanceof type.errors)) {
    if (body.message) return `${body.message} (HTTP ${status})`
    const messages = Messages(body.errors ?? [])
    if (messages instanceof type.errors) return `errors of an unexpected shape (HTTP ${status})`
    if (messages.length) return messages.map(({ message }) => message).join(`\n`)
  }
  return failed ? `HTTP ${status}` : null
}

/** Asks GitHub one GraphQL query and answers the text; throws {@link Refused} on any error in it. */
type Ask = (query: string, variables: Record<string, unknown>) => Promise<string>
interface Client {
  ask: Ask
  rest(path: string, accept?: string): Promise<string>
  /** The text of every page of the list at `path`, each read as {@link Client.rest} reads. */
  pages(path: string): Promise<string[]>
}
/** One recognised command: answers what `gh` prints on stdout. */
type Read = (client: Client) => Promise<string>

/** The query and variables of `gh api graphql <args>`; `null` for anything but a query. */
function graphqlRead(args: readonly string[]): Read | null {
  let query = ``
  const variables: Record<string, unknown> = {}
  for (let i = 0; i < args.length; i += 2) {
    const [, name, value] = /^(\w+)=(.*)$/s.exec(args[i + 1] ?? ``) ?? []
    const int = args[i] === `-F`
    if (!name || (!int && args[i] !== `-f`) || (int && !/^\d{1,15}$/.test(value))) return null
    if (name === `query` && !int) query = value
    else variables[name] = int ? Number(value) : value
  }
  if (!/^\s*query\b/.test(query)) return null
  return ({ ask }) => ask(query, variables)
}

/** `gh pr view` and `gh issue view`, with every page of each list. */
function viewRead(kind: string, repo: string, n: string, fields: readonly string[]): Read {
  const [owner, name] = repo.split(`/`)
  const item = async (ask: Ask, wanted: readonly string[], after: string | null) => {
    const body = selection(wanted)
    const target = kind === `pr`
      ? `pullRequest(number: $number) { ${body} }`
      : `issueOrPullRequest(number: $number) {
          ... on Issue { ${body} } ... on PullRequest { ${body} }
        }`
    const query = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $name) { item: ${target} }
    }`
    const text = await ask(query, { owner, name, number: Number(n), after })
    return Item.assert(JSON.parse(text)).data.repository.item
  }
  return async ({ ask }) => {
    const first = await item(ask, fields, null)
    const view: Record<string, unknown> = {}
    for (const field of fields) {
      const list = LISTS[field]
      if (!list) {
        view[field] = plain(field, first[field])
        continue
      }
      let page = list.page(first[field])
      const of = page?.of
      const nodes = page && [...page.nodes]
      for (let read = 1; page?.pageInfo.hasNextPage; read++) {
        const after = page.pageInfo.endCursor
        if (!after || read >= MAX_PAGES) throw new Refused(`the ${field} of ${repo}#${n} never end`)
        page = list.page((await item(ask, [field], after))[field])
        // A push between two pages would mix the checks of two commits.
        if (!page || page.of !== of) throw new Refused(`${repo}#${n} changed during the read`)
        nodes!.push(...page.nodes)
      }
      view[field] = nodes?.map(list.print ?? ((node) => node)) ?? null
    }
    return JSON.stringify(view)
  }
}

/** `gh pr list`: the newest `limit` pull requests in `state`. */
function listRead(repo: string, state: string, limit: number, fields: readonly string[]): Read {
  const [owner, name] = repo.split(`/`)
  const query = `query($owner: String!, $name: String!, $first: Int!, $after: String) {
    repository(owner: $owner, name: $name) {
      pullRequests(
        states: ${state.toUpperCase()}, first: $first, after: $after
        orderBy: { field: CREATED_AT, direction: DESC }
      ) { nodes { ${selection(fields)} } ${PAGE_INFO} }
    }
  }`
  return async ({ ask }) => {
    const pulls = new Map<unknown, unknown>()
    let after: string | null = null
    while (pulls.size < limit) {
      const first = Math.min(100, limit - pulls.size)
      const text = await ask(query, { owner, name, first, after })
      const { nodes, pageInfo } = Pulls.assert(JSON.parse(text)).data.repository.pullRequests
      const known = pulls.size
      for (const node of nodes) {
        const pull = Fields.assert(node)
        pulls.set(
          pull.number,
          Object.fromEntries(fields.map((field) => [field, plain(field, pull[field])])),
        )
      }
      if (!pageInfo.hasNextPage) break
      if (!pageInfo.endCursor || pulls.size === known) {
        throw new Refused(`the pull requests of ${repo} never end`)
      }
      after = pageInfo.endCursor
    }
    return JSON.stringify([...pulls.values()])
  }
}

/** The read `argv` asks for; `null` for a write and for any flag, field or filter not known here. */
function readOf(argv: readonly string[]): Read | null {
  const [program, command, action, ...rest] = argv
  if (program !== `gh`) return null
  if (command === `api`) {
    if (action === `graphql`) return graphqlRead(rest)
    if (action.startsWith(`-`)) return null
    if (rest[0] === `--paginate`) {
      if (rest.length === 1) {
        // One array of all pages, as `gh` merges them.
        return async ({ pages }) =>
          JSON.stringify((await pages(action)).flatMap((text) => Rows.assert(JSON.parse(text))))
      }
      const filter = rest.length === 3 && rest[1] === `--jq` && filterOf(rest[2])
      if (!filter) return null
      return async ({ pages }) =>
        (await pages(action)).map((text) => printed(filter(JSON.parse(text)))).join(``)
    }
    if (!rest.length) return ({ rest }) => rest(action)
    if (rest.length !== 2) return null
    if (rest[0] === `-H` && rest[1] === RAW_FILE) {
      return ({ rest }) => rest(action, RAW_FILE.replace(`Accept: `, ``))
    }
    const filter = rest[0] === `--jq` && filterOf(rest[1])
    if (!filter) return null
    return async ({ rest }) => printed(filter(JSON.parse(await rest(action))))
  }
  const json = argv.at(-1) ?? ``
  if (!VIEWS[`${command} ${action}`]?.includes(json)) return null
  const fields = json.split(`,`)
  const line = argv.slice(3, -1).join(` `)
  if (action === `view`) {
    const [, n, repo] = /^(\d+) -R ([\w.-]+\/[\w.-]+) --json$/.exec(line) ?? []
    return n ? viewRead(command, repo, n, fields) : null
  }
  const [, repo, state, limit] =
    /^-R ([\w.-]+\/[\w.-]+) --state (open|merged) --limit (\d+) --json$/.exec(line) ?? []
  return repo ? listRead(repo, state, Number(limit), fields) : null
}

/**
 * `execute` with the merge pass's reads answered over HTTP, as `gh` would answer them except that a
 * comment by no person is marked `app/`; every other command, all writes among them, goes to
 * `execute` as it is. `token`, never empty, goes only into the `authorization` header of requests
 * to `api.github.com` and is cut from every result.
 *
 * A REST answer is kept with its ETag, so an unchanged one costs no quota. `allowance` is told the
 * headers of each REST answer, `graphql` those of each GraphQL one.
 */
export function githubHttp(
  execute: Exec,
  { token, fetch, allowance, graphql }: {
    token: string
    fetch: typeof globalThis.fetch
    allowance?: RestAllowance
    graphql?: RestAllowance
  },
): Exec {
  if (!token) throw new Error(`githubHttp needs a GitHub token`)
  /** A kept answer; `next` is the following page of a list. */
  interface Kept {
    etag: string
    text: string
    next?: string
  }
  const cache = new Map<string, Kept>()
  let cached = 0
  const drop = (key: string) => {
    cached -= 2 * (cache.get(key)?.text.length ?? 0)
    cache.delete(key)
  }
  /** Puts an answer last, so the one unused for longest is dropped first. */
  const keep = (key: string, answer: Kept) => {
    drop(key)
    cache.set(key, answer)
    cached += 2 * answer.text.length
    for (const oldest of cache.keys()) {
      if (cache.size <= CACHE_MAX_ENTRIES && cached <= CACHE_MAX_BYTES) break
      drop(oldest)
    }
  }

  const send = async (url: URL, headers: Record<string, string>, init: RequestInit) => {
    if (url.origin !== API) throw new Refused(`refused to send a request outside ${API}`)
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...headers, authorization: `Bearer ${token}`, "user-agent": `issuemill` },
        redirect: `manual`,
      })
      // The caller's signal bounds the time, a stalled body's too.
      const text = await readBoundedText(response, { maxBytes: BODY_MAX_BYTES, timeoutMs: 0 })
      return { status: response.status, headers: response.headers, text }
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        throw new Refused(`the answer is over ${BODY_MAX_BYTES} bytes`)
      }
      // `fetch`'s own message can quote the request.
      throw new Refused(`error connecting to api.github.com`)
    }
  }

  /** One REST answer, from the cache when GitHub says it did not change. */
  const get = async (path: string, accept: string, signal: AbortSignal): Promise<Kept> => {
    let url = new URL(path, `${API}/`)
    for (let redirects = 0;; redirects++) {
      const key = `${accept} ${url.href}`
      const known = cache.get(key)
      const condition: Record<string, string> = known ? { "if-none-match": known.etag } : {}
      const { status, headers, text } = await send(url, { accept, ...condition }, { signal })
      allowance?.saw(headers)
      const next = /<([^<>]*)>;\s*rel="next"/.exec(headers.get(`link`) ?? ``)?.[1]
      // GitHub's 304 carries no `Link`, so the kept next page is used.
      if (status === 304 && known) {
        keep(key, known)
        return known
      }
      const location = headers.get(`location`)
      // A renamed repository answers one.
      if (REDIRECTS.includes(status) && location && redirects < MAX_REDIRECTS) {
        url = new URL(location, url)
        continue
      }
      if (status < 200 || status > 299) throw new Refused(complaint(status, text)!, text)
      const etag = headers.get(`etag`)
      // A full last page can gain a next one, which neither its ETag nor a 304 shows.
      const size = Number(url.searchParams.get(`per_page`))
      const full = !next && size > 0 && JSON.parse(text).length >= size
      if (etag && !full) keep(key, { etag, text, next })
      else drop(key)
      return { etag: etag ?? ``, text, next }
    }
  }

  const client = (signal: AbortSignal): Client => ({
    async ask(query, variables) {
      const { status, headers, text } = await send(
        new URL(`${API}/graphql`),
        { accept: JSON_ACCEPT, "content-type": `application/json` },
        { method: `POST`, body: JSON.stringify({ query, variables }), signal },
      )
      graphql?.saw(headers)
      const wrong = complaint(status, text)
      if (wrong !== null) throw new Refused(wrong, text)
      return text
    },
    async rest(path, accept = JSON_ACCEPT) {
      return (await get(path, accept, signal)).text
    },
    async pages(path) {
      const texts: string[] = []
      for (let next: string | undefined = path; next;) {
        if (texts.length >= MAX_PAGES) throw new Refused(`${path} never ends`)
        const page: Kept = await get(next, JSON_ACCEPT, signal)
        texts.push(page.text)
        next = page.next
      }
      return texts
    },
  })

  return async (argv, options): Promise<RunCommandResult> => {
    const read = readOf(argv)
    if (!read) return execute(argv, options)
    const scrubbed = (text: string) => text.replaceAll(token, `<REDACTED:TOKEN>`)
    try {
      const stdout = scrubbed(await read(client(options.signal)))
      return { success: true, code: 0, stdout, stderr: `` }
    } catch (error) {
      // As `runCommand` answers for a `gh` it killed.
      if (options.signal.aborted) {
        return { success: false, code: 143, stdout: ``, stderr: ``, signal: `SIGTERM` }
      }
      const { message, stdout } = error instanceof Refused
        ? error
        : new Refused(`GitHub answered an unexpected shape`)
      const api = argv[1] === `api`
      // `ghCli` tells a used-up GraphQL quota of `gh pr` and `gh issue` by this prefix.
      const stderr = `${api ? `gh` : `GraphQL`}: ${scrubbed(message).slice(0, MESSAGE_MAX)}\n`
      return { success: false, code: 1, stdout: api ? scrubbed(stdout) : ``, stderr }
    }
  }
}
