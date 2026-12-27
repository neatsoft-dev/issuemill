import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { docsOnlyFault, isInstruction, namedDocuments, pathFault } from "./docs-only.ts"

const ts = (before: string, after: string) => docsOnlyFault({ path: `a/b.ts`, before, after })
const tsx = (before: string, after: string) => docsOnlyFault({ path: `a/b.tsx`, before, after })
const md = (before: string, after: string) => docsOnlyFault({ path: `docs/a.md`, before, after })

describe(`docsOnlyFault`, () => {
  it(`takes a changed sentence in Markdown`, () => {
    expect(md(`# A\n\nOld words.\n`, `# A\n\nNew words.\n`)).toBeNull()
  })

  it(`refuses a change to a Markdown file's front matter`, () => {
    expect(md(`---\ndraft: true\n---\nA\n`, `---\ndraft: false\n---\nA\n`)).toContain(
      `front matter`,
    )
    expect(md(`---\ndraft: true\n---\nA\n`, `---\ndraft: true\n---\nB\n`)).toBeNull()
    expect(md(`A\n`, `---\ndraft: false\n---\nA\n`)).toContain(`front matter`)
  })

  it(`refuses a changed, added or removed code block, which may be a command or a template`, () => {
    const page = (code: string) => `Old words.\n\n${code}\n\nMore.\n`
    for (
      const [before, after] of [
        ["```sh\nrun a\n```", "```sh\nrun b\n```"],
        ["```sh\nrun a\n```", "```ts\nrun a\n```"],
        ["~~~\nrun a\n```\n~~~", "~~~\nrun a\n~~~"],
        ["- Step:\n\n  ```\n  run a\n  ```", "- Step:\n\n  ```\n  run b\n  ```"],
        ["> ```\n> run a\n> ```", "> ```\n> run b\n> ```"],
        ["````\n```\nrun a\n````", "````\n```\nrun b\n````"],
        ["```\nrun a", "```\nrun b"],
        [`    run a`, `    run b`],
        [`\trun a\n\n\trun c`, `\trun a\n\n\trun d`],
        [`words`, "```\nrun a\n```"],
        ["```\nrun a\n```", `words`],
      ]
    ) {
      expect([after, md(page(before), page(after))]).toEqual([
        after,
        expect.stringContaining(`code block`),
      ])
    }
    const code = page("```sh\nrun a\n```\n\n    run c\n\n- a\n    - old")
    expect(md(code, code.replace(`Old`, `New`).replace(`- old`, `- new`))).toBeNull()
  })

  it(`refuses a changed HTML comment or tag, which a tool or a browser may obey`, () => {
    for (
      const [before, after] of [
        [`<!-- agent -->\nA`, `<!-- other -->\nA`],
        [`A`, `A <!-- do this\nnow -->`],
        [`A <!-- b -->`, `A`],
        [`A`, `A <img src="x">`],
        [`<a href="/b">A</a>`, `<a href="/c">A</a>`],
        ["Use `<script>`.", `Use <script>.`],
        [`A`, "\\`<script>\\`"],
      ]
    ) {
      expect([after, md(before, after)]).toEqual([after, expect.stringContaining(`HTML`)])
    }
    expect(md("<b>A</b> `f<T>()` is old", "<b>A</b> `f<T>()` is new")).toBeNull()
    expect(md(`<https://a.example/b>`, `<https://a.example/c>`)).toBeNull()
  })

  it(`refuses every change to a page with a script or raw text`, () => {
    for (
      const page of [
        `See <script>old()</script>.`,
        `See <script data-x="</script>">old()</script>.`,
        `<script>\na()\n</script>\n\n<details>\n\nold\n\n</details>\n`,
        `See <STYLE>old</style>.`,
        `<div><script>a()\n\nold()</script></div>`,
        `Words <svg><a>old</a></svg>`,
      ]
    ) {
      expect([page, md(page, page.replace(`old`, `new`))]).toEqual([
        page,
        expect.stringContaining(`HTML`),
      ])
    }
    const plain = `<details>\n\nold\n\n</details>\n`
    expect(md(plain, plain.replace(`old`, `new`))).toBeNull()
  })

  it(`refuses a changed or added link that is neither a page nor a place in the repository`, () => {
    for (
      const link of [
        `[A](javascript:b())`,
        `![A](data:text/html,b)`,
        `[A](java&#115;cript:b())`,
        `[A][b]\n\n[b]: JavaScript:c()`,
        `<vbscript:b>`,
        `| a |\n| - |\n| [A](javascript:b()) |`,
      ]
    ) {
      expect([link, md(`A`, link)]).toEqual([link, expect.stringContaining(`HTML`)])
    }
    const image = `![A](javascript:b())`
    expect(md(image, image.slice(1))).toContain(`HTML`)
    expect(md(`[A](mailto:a@b.example) old`, `[A](mailto:a@b.example) new`)).toBeNull()
    expect(md(`A`, `[A](b.md#c) [B](/d?e=f:g) [C](#h:i)`)).toBeNull()
  })

  it(`refuses prose changes around HTML anchors with unusual addresses`, () => {
    for (
      const tag of [
        `<a href="custom:page">`,
        `<A title="href='ok'" HREF = '  Custom:page'>`,
        `<a href=custom:page title="ok">`,
        `<a href="custom&#58;page">`,
      ]
    ) {
      const page = `See ${tag}old</a>`
      expect(md(page, page.replace(`old`, `new`))).toContain(`HTML`)
    }
  })

  it(`allows prose changes around ordinary HTML anchors`, () => {
    for (
      const href of [
        `a.md`,
        `#part`,
        `http://a.example`,
        ` https://a.example`,
        `mailto:a@b.example`,
      ]
    ) {
      const page = `See <a data-href="odd:x" title="a href='odd:x'" href="${href}">old</a>`
      expect(md(page, page.replace(`old`, `new`))).toBeNull()
    }
  })

  it(`takes changed, added and removed comments in code`, () => {
    expect(ts(`// old\nconst a = 1\n`, `/** new\n * lines */\nconst a = 1 // more\n`)).toBeNull()
    expect(ts(`/* gone */ const a = 1\n`, `const a = 1\n`)).toBeNull()
    expect(tsx(`const a = <p>{/* old */}hi</p>\n`, `const a = <p>{/* new */}hi</p>\n`)).toBeNull()
  })

  it(`refuses a change to the code itself, however small`, () => {
    for (
      const [before, after] of [
        [`const a = 1`, `const a = 2`],
        [`const a = 1`, `const a = 0x1`],
        [`const a = "//x"`, `const a = "//y"`],
        ["const a = `// x ${b}`", "const a = `// y ${b}`"],
        ["const a = `x ${/* b */ c}`", "const a = `x ${/* b */ d}`"],
        [`const a = /\\/x/`, `const a = /\\/y/`],
        [`const a = (b, c)`, `const a = b, c = 1`],
        [`let a: string`, `let a: number`],
        [`f(1) // x`, `// f(1) x`],
        [`"use strict"\nf()`, `"use client"\nf()`],
        [`#!/bin/a\nf()`, `#!/bin/b\nf()`],
        [`const a = 1n`, `const a = 2n`],
      ]
    ) {
      expect([before, after, ts(before, after)]).toEqual([before, after, expect.any(String)])
    }
  })

  it(`refuses a changed text between JSX tags, which looks like a comment and is not`, () => {
    expect(tsx(`const a = <p>// old</p>`, `const a = <p>// new</p>`)).toContain(`code`)
  })

  it(`refuses a comment that swallows or frees a line break the code depends on`, () => {
    expect(ts(`function f() { return a }`, `function f() { return /*\n*/ a }`)).toContain(`code`)
  })

  it(`refuses a comment that a tool obeys being changed, added, removed or moved`, () => {
    const kept = `// deno-lint-ignore no-explicit-any\nlet a: any\nlet b: any\n`
    expect(ts(kept, `let a: any\nlet b: any\n`)).toContain(`tool`)
    expect(ts(kept, `// deno-lint-ignore-file\nlet a: any\nlet b: any\n`)).toContain(`tool`)
    expect(ts(kept, `let a: any\n// deno-lint-ignore no-explicit-any\nlet b: any\n`)).toContain(
      `tool`,
    )
    for (
      const directive of [
        `// @ts-ignore`,
        `/** @jsxImportSource evil */`,
        `/// <reference types="x" />`,
        `/* #__PURE__ */`,
        `/* @vite-ignore */`,
        `// @deno-types="./x.d.ts"`,
        `//# sourceMappingURL=x`,
        `/* v8 ignore next */`,
        `/**\n * Words.\n * @jsx h\n */`,
      ]
    ) {
      expect([directive, ts(`f()\n`, `${directive}\nf()\n`)]).toEqual([
        directive,
        expect.stringContaining(`tool`),
      ])
    }
    expect(ts(`// a\n${kept}`, `// b\n// c\n${kept}`)).toBeNull()
  })

  it(`refuses a file it cannot parse`, () => {
    expect(ts(`const a = `, `const a = `)).toContain(`parse`)
  })

  it(`reads the syntax these repositories use`, () => {
    const code = `import a from "./a.json" with { type: "json" }\n` +
      `export type { B } from "./b.ts"\nconst c = <T,>(d: T) => d satisfies T\n` +
      `await using e = c(a)\nabstract class F { accessor g = 1; #h?: string }\n`
    expect(ts(code, `// words\n${code}`)).toBeNull()
  })

  it(`refuses an added or deleted file`, () => {
    expect(docsOnlyFault({ path: `docs/a.md`, before: null, after: `A` })).toContain(`adds`)
    expect(docsOnlyFault({ path: `docs/a.md`, before: `A`, after: null })).toContain(`deletes`)
  })

  it(`refuses a link to a site the file did not name, and takes one to GitHub`, () => {
    expect(md(`A`, `[A](https://evil.example/x)`)).toContain(`evil.example`)
    expect(ts(`f()`, `// see http://EVIL.example\nf()`)).toContain(`evil.example`)
    expect(md(`https://a.example/1`, `https://a.example/2 https://github.com/a/b`)).toBeNull()
  })

  it(`sees another site however its address is written`, () => {
    const links = [
      `www.evil.example/x`,
      `[A](https://github.com@evil.example/x)`,
      `[A](https:\\/\\/evil.example)`,
      `[A](https://\u0435vil.example)`,
      `<https://evil.example:8080>`,
    ]
    for (const link of links) {
      expect([link, md(`A`, link)]).toEqual([link, expect.stringContaining(`vil.example,`)])
    }
    expect(md(`See https://a.example.`, `See (https://a.example), then.`)).toBeNull()
  })

  it(`refuses characters that hide or reorder text`, () => {
    expect(md(`A`, `A\u202E`)).toContain(`hidden`)
    expect(ts(`f()`, `// a\u200Bb\nf()`)).toContain(`hidden`)
  })
})

describe(`pathFault`, () => {
  it(`takes documentation and code files`, () => {
    for (
      const path of [
        `README.md`,
        `CONTRIBUTING.md`,
        `libs/a/README.md`,
        `docs/a/b.md`,
        `apps/b/docs/c.md`,
        `libs/a.ts`,
        `apps/b.tsx`,
        `x.mjs`,
        `x.js`,
      ]
    ) {
      expect([path, pathFault(path)]).toEqual([path, null])
    }
  })

  it(`refuses every other kind of file`, () => {
    for (
      const path of [
        `deno.json`,
        `a.yml`,
        `Dockerfile`,
        `a.sh`,
        `a.sql`,
        `a.md.sh`,
        `a.d.ts.map`,
        `.env`,
      ]
    ) expect([path, pathFault(path)]).toEqual([path, expect.any(String)])
  })

  it(`refuses a document whose name an instruction would have to escape`, () => {
    for (const path of [`docs/release steps.md`, `docs/a+b.md`, `docs/é.md`]) {
      expect([path, pathFault(path)]).toEqual([path, expect.stringContaining(`name`)])
    }
  })

  it(`refuses Markdown outside the documentation, which a program may read`, () => {
    for (
      const path of [
        `libs/server/engine-runs/chat-general.md`,
        `libs/server/engine-runs/chat-follow-up.md`,
        `libs/server/mail/welcome.md`,
        `docs/chat-prompt.md`,
        `docs/prompts/a.md`,
      ]
    ) expect([path, pathFault(path)]).toEqual([path, expect.any(String)])
  })

  it(`refuses text that instructs an agent, is a legal text or is the owner's own voice`, () => {
    for (
      const path of [
        `AGENTS.md`,
        `docs/AGENTS.local.md`,
        `CLAUDE.md`,
        `.claude/commands/a.md`,
        `harness/rules.md`,
        `skills/a/SKILL.md`,
        `libs/server/engine-queue/lead-brief.md`,
        `libs/server/engine-review/direction-brief.md`,
        `.github/pull_request_template.md`,
        `LICENSE.md`,
        `CLA.md`,
        `CHANGELOG.md`,
        `content/blog/a.md`,
        `libs/server/blog/seed-posts/a.md`,
        `.git/a.md`,
        `node_modules/a/README.md`,
      ]
    ) expect([path, pathFault(path)]).toEqual([path, expect.any(String)])
  })

  it(`refuses a path that leaves the repository or hides characters`, () => {
    for (const path of [`../a.md`, `/etc/a.md`, `a/../b.md`, `a\nb.md`, `a\\b.md`]) {
      expect([path, pathFault(path)]).toEqual([path, expect.any(String)])
    }
  })
})

describe(`isInstruction`, () => {
  it(`tells what instructs an agent from a page, a post and a legal text`, () => {
    for (const path of [`AGENTS.md`, `a/CLAUDE.md`, `skills/a/b.md`, `a/lead-brief.md`]) {
      expect([path, isInstruction(path)]).toEqual([path, true])
    }
    for (const path of [`docs/a.md`, `README.md`, `content/blog/a.md`, `LICENSE.md`]) {
      expect([path, isInstruction(path)]).toEqual([path, false])
    }
  })
})

describe(`namedDocuments`, () => {
  it(`finds a document by its path from the root, from the naming file and from docs`, () => {
    expect([...namedDocuments(`skills/a/SKILL.md`, `../../docs/b.md`)]).toContain(`docs/b.md`)
    expect([...namedDocuments(`AGENTS.md`, `./docs/b.md`)]).toContain(`docs/b.md`)
    expect([...namedDocuments(`skills/a/SKILL.md`, `/docs/b.md`)]).toContain(`docs/b.md`)
    expect([...namedDocuments(`skills/a/SKILL.md`, `b.md`)]).toContain(`docs/b.md`)
    expect([...namedDocuments(`skills/a/SKILL.md`, `b.md`)]).toContain(`skills/a/b.md`)
    expect([...namedDocuments(`AGENTS.md`, `docs/a%2Db\\_c.md`)]).toContain(`docs/a-b_c.md`)
  })
})
