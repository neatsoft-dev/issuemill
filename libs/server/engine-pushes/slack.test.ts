import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import { deliver, type DeliverDeps, type Delivery } from "./deliver.ts"
import { HELD_BACK, PushKind } from "./push.ts"
import { ACCOUNTS, envOf, fakeNtfy } from "./testing/fake-ntfy.ts"

const PUSH = { kind: PushKind.Ask, title: `Review`, body: `Ship?` }
const LIVE = { ENGINE_NTFY_TOPIC: `real-topic`, ENGINE_PUSHES_LIVE: `true` }
const TAKEN = {
  url: `https://ntfy.example.com/real-topic`,
  title: `Review`,
  body: `Ship?`,
  priority: `3`,
}
const SENT = { sent: true, title: `Review`, live: true, heldBack: false }
const FIRST = { token: `first`, channel: `C1`, message: `Review\nShip?` }
const askId = `01990000-0000-7000-8000-000000000001`

/** Route both clients to local fakes and keep the outgoing Slack requests for inspection. */
function setup(reply?: (request: Request) => Promise<Response>) {
  const ntfy = fakeNtfy()
  const requests: Request[] = []
  const failures: string[] = []
  const destinations: { token: string; channel: string }[] = [FIRST]
  const deps: DeliverDeps = {
    env: envOf(LIVE),
    readAccounts: () => Promise.resolve(ACCOUNTS),
    scan: () => Promise.resolve(true),
    sleep: () => Promise.resolve(),
    fetch: (input, init) => {
      const request = new Request(input, init)
      if (request.url !== `https://slack.com/api/chat.postMessage`) return ntfy.fetch(input, init)
      requests.push(request)
      if (reply) return reply(request)
      return Promise.resolve(Response.json({ ok: true, channel: `C1`, ts: `1.0` }))
    },
    slack: {
      destinations: (message) => Promise.resolve(destinations.map((row) => ({ ...row, message }))),
      recordFailure: (reason) => {
        failures.push(reason)
        return Promise.resolve()
      },
    },
  }
  return { deps, ntfy, requests, failures, destinations }
}

Deno.test(`only a linked channel gets the exact decision buttons, never ntfy`, async () => {
  const { deps, ntfy, requests } = setup()
  const labels = [`Ship & <go>`, `Wait`]
  deps.slack!.destinations = () =>
    Promise.resolve([{ ...FIRST, labels }, { ...FIRST, channel: `C2` }])
  const decision = { ...deps, askId }
  expect(await deliver(decision, PUSH)).toEqual(SENT)
  expect(ntfy.taken).toEqual([TAKEN])
  const posts = await Promise.all(requests.map((r) => r.json()))
  expect(posts.find((p) => p.channel === `C2`).blocks).toBeUndefined()
  expect(posts.find((p) => p.channel === `C1`).blocks).toEqual([
    { type: `section`, text: { type: `plain_text`, text: `Review\nShip?`, emoji: false } },
    {
      type: `actions`,
      elements: labels.map((value, i) => ({
        type: `button`,
        action_id: `answer:${askId}:${i}`,
        value,
        text: { type: `plain_text`, text: value, emoji: false },
      })),
    },
  ])
})

for (
  const labels of [
    [`Deploy to region A`, `Deploy to region B`],
    Array.from({ length: 10 }, (_, i) => `a`.repeat(199) + i),
  ]
) {
  Deno.test(`${labels.length} similar choices remain readable beside matching numbered buttons`, async () => {
    const { deps, requests } = setup()
    deps.slack!.destinations = () => Promise.resolve([{ ...FIRST, labels }])
    const decision = { ...deps, askId }
    await deliver(decision, PUSH)
    const { blocks } = await requests[0].json()
    expect(blocks?.[1].text.text).toBe(labels.map((v, i) => `${i + 1}. ${v}`).join(`\n`))
    expect(blocks[2].elements).toMatchObject(labels.map((value, i) => ({
      action_id: `answer:${askId}:${i}`,
      value,
      text: { text: `Answer ${i + 1}` },
    })))
  })
}

Deno.test(`different installer choices share one scan but only reach their own channels`, async () => {
  const { deps, requests } = setup()
  const scanned: string[] = []
  deps.scan = (text) => {
    scanned.push(text)
    return Promise.resolve(true)
  }
  deps.slack!.destinations = () =>
    Promise.resolve([
      { ...FIRST, labels: [`Ship`], original: [`Original`] },
      { ...FIRST, channel: `C2`, labels: [`Wait`] },
      { ...FIRST, channel: `C3`, labels: [`Ship`] },
    ])
  await deliver({ ...deps, askId }, PUSH)
  expect(scanned).toEqual([`Review\nShip?`, `Original\nShip\nWait`])
  expect(requests).toHaveLength(3)
  for (const request of requests) {
    const { channel, blocks } = await request.json()
    expect(blocks.at(-1).elements).toMatchObject([{ value: channel === `C2` ? `Wait` : `Ship` }])
  }
})

Deno.test(`a rejected or broken label scan keeps both plain sends and exposes no choice`, async () => {
  const { deps, requests, ntfy } = setup()
  deps.slack!.destinations = () =>
    Promise.resolve([{ ...FIRST, message: `Scoped & safe`, labels: [`private`, `Wait`] }])
  for (
    const fail of [() => Promise.resolve(false), () => {
      throw new Error(`offline`)
    }]
  ) {
    const scanned: string[] = []
    deps.scan = (text) => {
      scanned.push(text)
      return text.includes(`private`) ? fail() : Promise.resolve(true)
    }
    const decision = { ...deps, askId }
    expect(await deliver(decision, PUSH)).toEqual(SENT)
    expect(scanned).toEqual([`Review\nShip?`, `private\nWait`])
    const post = await requests.shift()!.json()
    expect(post.text).toBe(`Scoped &amp; safe`)
    expect(post.blocks).toBeUndefined()
    expect(ntfy.taken.shift()).toEqual(TAKEN)
  }
})

Deno.test(`held questions, ordinary pushes and empty choices never include blocks`, async () => {
  const { deps, requests } = setup()
  for (
    const [kind, clean, labels] of [
      [PushKind.Ask, true, []],
      [PushKind.Ask, false, [`private`]],
      [PushKind.Notice, true, [`private`]],
    ] as const
  ) {
    deps.slack!.destinations = (message) =>
      Promise.resolve([{ ...FIRST, message, labels: [...labels] }])
    const decision = {
      ...deps,
      askId,
      scan: (text: string) => Promise.resolve(clean || text === `private`),
    }
    await deliver(decision, { ...PUSH, kind })
    const post = await requests.shift()!.json()
    expect(post.blocks).toBeUndefined()
    expect(post.text).not.toContain(`private`)
  }
})

Deno.test(`each live push kind reaches ntfy and Slack as scanned plain text`, async () => {
  const { deps, requests, ntfy, failures } = setup()
  const body = `<!here> & <@U1> https://example.org`
  for (
    const kind of [PushKind.Ask, PushKind.Urgent, PushKind.Good, PushKind.Digest, PushKind.Notice]
  ) {
    expect(await deliver(deps, { ...PUSH, kind, body })).toEqual(SENT)
    expect(ntfy.taken.shift()).toEqual({
      ...TAKEN,
      body,
      priority: kind === PushKind.Urgent ? `5` : `3`,
    })
    expect(requests).toHaveLength(1)
    const request = requests.shift()!
    expect(request.headers.get(`authorization`)).toBe(`Bearer first`)
    expect(await request.json()).toEqual({
      channel: `C1`,
      text: `Review\n&lt;!here&gt; &amp; &lt;@U1&gt; https://example.org`,
      mrkdwn: false,
      parse: `none`,
      unfurl_links: false,
      unfurl_media: false,
    })
  }
  expect(failures).toEqual([])
})

Deno.test(`ntfy cuts the body at 4096 bytes and Slack cuts at 8000 before escaping`, async () => {
  const { deps, requests, ntfy } = setup()
  // Each é takes two bytes. The next one straddles each limit, counting Review\n only for Slack.
  const first = `é`.repeat(2047)
  const rest = `é`.repeat(1948)
  const body = `&${first}${rest}<é`
  expect(await deliver(deps, { ...PUSH, body })).toEqual(SENT)
  expect(ntfy.taken).toEqual([{ ...TAKEN, body: `&${first}` }])
  expect(requests).toHaveLength(1)
  expect((await requests[0].json()).text).toBe(`Review\n&amp;${first}${rest}&lt;`)
})

Deno.test(`a missing, empty or disconnected Slack destination leaves only ntfy`, async () => {
  const { deps, requests, ntfy, destinations } = setup()
  const { slack: _slack, ...alone } = deps
  expect(await deliver(alone, PUSH)).toEqual(SENT)
  destinations.pop()
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(requests).toHaveLength(0)
  destinations.push(FIRST)
  await deliver(deps, PUSH)
  expect(requests).toHaveLength(1)
  destinations.pop()
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(requests).toHaveLength(1)
  expect(ntfy.taken).toEqual([TAKEN, TAKEN, TAKEN, TAKEN])
})

Deno.test(`invalid targets, nonlive topics and test pushes never read Slack credentials`, async () => {
  const { deps, ntfy } = setup()
  let reads = 0
  deps.slack!.destinations = () => {
    reads++
    return Promise.resolve([FIRST])
  }
  await deliver(deps, { ...PUSH, kind: PushKind.Test })
  deps.env = envOf({ ENGINE_NTFY_TOPIC: `engine-test` })
  await deliver(deps, PUSH)
  deps.env = envOf({})
  expect((await deliver(deps, PUSH)).sent).toBe(false)
  expect(ntfy.taken).toHaveLength(2)
  expect(reads).toBe(0)
})

Deno.test(`a finding or scan error holds back the same text on both transports`, async () => {
  const { deps, ntfy, requests } = setup()
  for (
    const scan of [() => Promise.resolve(false), () => Promise.reject(new Error(`offline`)), () => {
      throw new Error(`broken`)
    }]
  ) {
    deps.scan = scan
    await deliver(deps, PUSH)
    expect(ntfy.taken.shift()).toMatchObject(HELD_BACK)
    expect(requests).toHaveLength(1)
    expect((await requests.shift()!.json()).text).toBe(
      `${HELD_BACK.title}\n${HELD_BACK.body}`.replaceAll(`<`, `&lt;`).replaceAll(`>`, `&gt;`),
    )
  }
})

Deno.test(`Slack still receives pushes when ntfy refuses or loses the connection`, async () => {
  const { deps, ntfy, requests } = setup()
  ntfy.status = 403
  expect(await deliver(deps, PUSH)).toEqual({
    sent: false,
    reason: `the push failed: http_error 403`,
  })
  ntfy.fetch = () => Promise.reject(new Error(`offline`))
  expect(await deliver(deps, PUSH)).toEqual({
    sent: false,
    reason: `the push failed: network_error`,
  })
  expect(requests).toHaveLength(2)
})

async function postedChannels(requests: Request[]) {
  const channels = await Promise.all(requests.map(async (r) => (await r.json()).channel))
  return channels.sort()
}

Deno.test(`Slack refills four slots one at a time and delivery waits for all nine posts`, async () => {
  using time = new FakeTime()
  const finish: (() => void)[] = []
  const { deps, destinations, requests, failures } = setup(() => {
    const post = Promise.withResolvers<Response>()
    finish.push(() => post.resolve(Response.json({ ok: true, channel: `C1`, ts: `1.0` })))
    return post.promise
  })
  for (let i = 2; i <= 9; i++) destinations.push({ token: `token${i}`, channel: `C${i}` })

  const results: Delivery[] = []
  void deliver(deps, PUSH).then((result) => results.push(result))
  await time.runMicrotasks()
  expect(requests).toHaveLength(4)
  for (let i = 0; i < destinations.length; i++) {
    expect(results).toEqual([])
    finish[i]()
    await time.runMicrotasks()
    expect(requests).toHaveLength(Math.min(5 + i, destinations.length))
  }
  expect(results).toEqual([SENT])
  expect(failures).toEqual([])
  expect(await postedChannels(requests)).toEqual(destinations.map(({ channel }) => channel))
})

Deno.test(`a Slack 503 records one failure without retrying either post or changing ntfy`, async () => {
  const { deps, destinations, requests, failures, ntfy } = setup((request) =>
    Promise.resolve(
      request.headers.get(`authorization`) === `Bearer first`
        ? Response.json({ ok: true, channel: `C1`, ts: `1.0` }, { status: 503 })
        : Response.json({ ok: true, channel: `C2`, ts: `1.0` }),
    )
  )
  destinations.push({ token: `second`, channel: `C2` })
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(ntfy.taken).toEqual([TAKEN])
  expect(failures).toEqual([`Slack push failed`])
  expect(await postedChannels(requests)).toEqual([`C1`, `C2`])
})

Deno.test(`Slack errors stay private and do not stop other workspaces or ntfy`, async () => {
  const { deps, destinations, requests, failures, ntfy } = setup()
  destinations.push({ token: `second`, channel: `C2` }, { token: `third`, channel: `C3` })
  const send = deps.fetch
  deps.fetch = (input, init) => {
    const auth = new Request(input, init).headers.get(`authorization`)
    if (auth === `Bearer first`) {
      return Promise.resolve(Response.json({ ok: false, error: `private` }))
    }
    if (auth === `Bearer second`) return Promise.reject(new Error(`private`))
    return send(input, init)
  }
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(failures).toEqual([`Slack push failed`, `Slack push failed`])
  expect(requests).toHaveLength(1)
  expect((await requests[0].json()).channel).toBe(`C3`)
  deps.slack!.destinations = () => Promise.reject(new Error(`private`))
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(failures[2]).toBe(`Slack lookup failed`)
  deps.slack!.recordFailure = () => Promise.reject(new Error(`private`))
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(ntfy.taken).toEqual([TAKEN, TAKEN, TAKEN])
})

Deno.test(`a stalled Slack lookup cannot stall delivery or post after timeout`, async () => {
  using time = new FakeTime()
  const { deps, failures, requests } = setup()
  const lookup = Promise.withResolvers<typeof FIRST[]>()
  deps.slack!.destinations = () => lookup.promise
  const delivery = deliver(deps, PUSH)
  await time.tickAsync(20_000)
  lookup.resolve([FIRST])
  expect(await delivery).toEqual(SENT)
  expect(failures).toEqual([`Slack lookup failed`])
  expect(requests).toHaveLength(0)
})

Deno.test(`delivery waits one second for a stalled Slack failure recorder`, async () => {
  using time = new FakeTime()
  const { deps, failures } = setup()
  const send = deps.fetch
  deps.fetch = (input, init) =>
    new Request(input, init).headers.get(`authorization`) === `Bearer first`
      ? Promise.reject(new Error(`private`))
      : send(input, init)
  deps.slack!.recordFailure = (reason) => {
    failures.push(reason)
    return Promise.withResolvers<void>().promise
  }
  const results: Delivery[] = []
  void deliver(deps, PUSH).then((result) => results.push(result))
  await time.tickAsync(999)
  await time.runMicrotasks()
  expect(failures).toEqual([`Slack push failed`])
  expect(results).toEqual([])
  await time.tickAsync(1)
  await time.runMicrotasks()
  expect(results).toEqual([SENT])
})

Deno.test(`a rate limit records one failure without retrying or waiting for Slack`, async () => {
  const { deps, failures } = setup()
  const send = deps.fetch
  let attempts = 0
  deps.fetch = (input, init) => {
    if (new Request(input, init).headers.get(`authorization`) !== `Bearer first`) {
      return send(input, init)
    }
    attempts++
    return Promise.resolve(new Response(null, { status: 429, headers: { "Retry-After": `0` } }))
  }
  expect(await deliver(deps, PUSH)).toEqual(SENT)
  expect(attempts).toBe(1)
  expect(failures).toEqual([`Slack push failed`])
})
