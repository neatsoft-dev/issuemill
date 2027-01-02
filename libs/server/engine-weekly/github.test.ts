import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { Exec } from "@server/engine-queue/+lib.ts"
import { readCandidateIdeas } from "./github.ts"

describe(`readCandidateIdeas`, () => {
  it(`parses valid gh issue list JSON into candidate ideas`, async () => {
    const calls: string[][] = []
    const exec: Exec = (argv) => {
      calls.push(argv)
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([
          {
            number: 42,
            title: `Add dark mode`,
            body: `Support dark theme.`,
            author: { login: `acme` },
            labels: [{ name: `enhancement` }, { name: `p4-low` }],
            milestone: null,
            createdAt: `2026-12-10T00:00:00Z`,
            url: `https://github.com/acme/shop/issues/42`,
          },
        ]),
        stderr: ``,
      })
    }

    const candidates = await readCandidateIdeas(
      exec,
      [{ project: `shop`, repo: `acme/shop` }],
      `acme`,
    )
    expect(calls[0]).toEqual([
      `gh`,
      `issue`,
      `list`,
      `-R`,
      `acme/shop`,
      `--state`,
      `open`,
      `--author`,
      `acme`,
      `--label`,
      `enhancement`,
      `--limit`,
      `200`,
      `--json`,
      `number,title,body,author,labels,milestone,createdAt,url`,
    ])
    expect(candidates).toEqual([
      {
        issue: `acme/shop#42`,
        project: `shop`,
        number: 42,
        title: `Add dark mode`,
        body: `Support dark theme.`,
        author: `acme`,
        labels: [`enhancement`, `p4-low`],
        milestone: null,
        createdAt: `2026-12-10T00:00:00Z`,
        url: `https://github.com/acme/shop/issues/42`,
      },
    ])
  })

  it(`returns an empty array when gh returns []`, async () => {
    const exec: Exec = () => Promise.resolve({ success: true, code: 0, stdout: `[]`, stderr: `` })
    const candidates = await readCandidateIdeas(
      exec,
      [{ project: `shop`, repo: `acme/shop` }],
      `acme`,
    )
    expect(candidates).toEqual([])
  })

  it(`throws a descriptive error when gh exits non-zero`, async () => {
    const exec: Exec = () =>
      Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `auth required` })
    await expect(
      readCandidateIdeas(exec, [{ project: `shop`, repo: `acme/shop` }], `acme`),
    ).rejects.toThrow(`gh issue list failed for acme/shop: auth required`)
  })

  it(`throws on malformed JSON`, async () => {
    const exec: Exec = () =>
      Promise.resolve({ success: true, code: 0, stdout: `{not json`, stderr: `` })
    await expect(
      readCandidateIdeas(exec, [{ project: `shop`, repo: `acme/shop` }], `acme`),
    ).rejects.toThrow(`invalid JSON for acme/shop`)
  })

  it(`throws on schema mismatch`, async () => {
    const exec: Exec = () =>
      Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([{ number: `oops` }]),
        stderr: ``,
      })
    await expect(
      readCandidateIdeas(exec, [{ project: `shop`, repo: `acme/shop` }], `acme`),
    ).rejects.toThrow(`unexpected schema for acme/shop`)
  })

  it(`resolves omitted milestone.state via open milestones API`, async () => {
    const calls: string[][] = []
    const exec: Exec = (argv) => {
      calls.push(argv)
      if (argv[1] === `api`) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify([{ title: `v2` }]),
          stderr: ``,
        })
      }
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([
          {
            number: 1,
            title: `In open milestone`,
            body: `Body one.`,
            author: { login: `acme` },
            labels: [{ name: `enhancement` }],
            milestone: { title: `v2` },
            createdAt: `2026-12-10T00:00:00Z`,
            url: `https://github.com/acme/shop/issues/1`,
          },
          {
            number: 2,
            title: `In closed milestone`,
            body: `Body two.`,
            author: { login: `acme` },
            labels: [{ name: `enhancement` }],
            milestone: { title: `v1` },
            createdAt: `2026-12-11T00:00:00Z`,
            url: `https://github.com/acme/shop/issues/2`,
          },
        ]),
        stderr: ``,
      })
    }

    const candidates = await readCandidateIdeas(
      exec,
      [{ project: `shop`, repo: `acme/shop` }],
      `acme`,
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual([`gh`, `api`, `repos/acme/shop/milestones?state=open&per_page=100`])
    expect(candidates[0].milestone).toEqual({ title: `v2`, state: `OPEN` })
    expect(candidates[1].milestone).toEqual({ title: `v1`, state: `CLOSED` })
  })

  it(`skips the milestones API when no issue has a milestone lacking state`, async () => {
    const calls: string[][] = []
    const exec: Exec = (argv) => {
      calls.push(argv)
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([
          {
            number: 3,
            title: `Already has state`,
            body: ``,
            author: { login: `acme` },
            labels: [{ name: `enhancement` }],
            milestone: { title: `v2`, state: `OPEN` },
            createdAt: `2026-12-12T00:00:00Z`,
            url: `https://github.com/acme/shop/issues/3`,
          },
        ]),
        stderr: ``,
      })
    }

    const candidates = await readCandidateIdeas(
      exec,
      [{ project: `shop`, repo: `acme/shop` }],
      `acme`,
    )
    expect(calls).toHaveLength(1)
    expect(candidates[0].milestone).toEqual({ title: `v2`, state: `OPEN` })
  })

  it(`throws a clear error when gh api milestones exits non-zero`, async () => {
    const exec: Exec = (argv) => {
      if (argv[1] === `api`) {
        return Promise.resolve({
          success: false,
          code: 1,
          stdout: ``,
          stderr: `rate limited`,
        })
      }
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: JSON.stringify([
          {
            number: 4,
            title: `Needs milestone lookup`,
            body: ``,
            author: { login: `acme` },
            labels: [{ name: `enhancement` }],
            milestone: { title: `v2` },
            createdAt: `2026-12-12T00:00:00Z`,
            url: `https://github.com/acme/shop/issues/4`,
          },
        ]),
        stderr: ``,
      })
    }

    await expect(
      readCandidateIdeas(exec, [{ project: `shop`, repo: `acme/shop` }], `acme`),
    ).rejects.toThrow(`gh api milestones failed for acme/shop: rate limited`)
  })
})
