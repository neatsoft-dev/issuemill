# The blog's posts

The posts of the website's blog, one Markdown file per post and language. The worker loads them
into the blog's database at every start (`loadBlogPostFiles` in `libs/server/blog/seed-posts.ts`),
so a deploy brings each post's latest version, and `deno task db:seed` loads them in development.
The Lighthouse run reads none of them: it measures a fixture post in the same format
(`apps/mpa/lighthouse/posts/`). The folder keeps Seed's name so Seed's later patches still apply;
Seed's own posts were removed from it, and `.seed/skip` keeps new ones out.

**The product's name.** Write `{product}` wherever a post names the product: in the title, the
description, the points, the intro, the alt text and the body. Reading the file replaces it with
`PRODUCT_NAME` (`libs/ui/brand.ts`), so a rename changes every post with that one value. Slugs
never hold the name, so a rename moves no address.

One Markdown file per post and language, named `<slug>.md`. The file is the source: a load
updates the post to match its file, and an edit made in the admin app to one of these posts is
overwritten at the next start. A post whose file is deleted stays in the database.

```markdown
---
slug: welcome-to-the-seed-blog # the address, /blog/<slug>; the file is named <slug>.md
language: en # en, ru, es, de, pt-BR, ar, fr, ja or zh-CN
translationOf: null # optional: the slug of the post this one translates, in another language
title: Welcome to the Seed blog # up to 200 characters
seoTitle: null # optional: the title search results show, up to 70 characters
description: What this blog is for. # up to 300 characters; search results show about 155
tldr: # the "In short" points: 2 to 4, of up to 200 characters each
  - Seed is a free, MIT-licensed starter for a SaaS.
  - Subscribe to get each new post by email.
topic: Seed # optional, up to 50 characters
intro: "I'm starting a blog for Seed." # 2 or 3 sentences that open the email and the Dev.to copy
relatedFeature: null # optional: a feature page's slug, such as realtime for /features/realtime
cover: covers/welcome-to-the-seed-blog.webp # the original's cover; a translation leaves it out
coverAlt: "A violet seedling in a pot." # what the cover shows, in the post's own language
author: Anton Shubin # the name shown on the post
authorUrl: https://antonshubin.com/about # optional: the https:// page the author's name links to
publishAt: 2026-11-01T09:00:00Z # in the past: published with this date; in the future: scheduled
newsletter: false # optional, default false: true emails the post to subscribers, once
devto: false # optional, default false: true copies an original to Dev.to, once
---

The body, in Markdown.
```

`newsletter: true` emails the post when it goes live, once ever, through the `blog.publish` job. A
post with `newsletter: false` is marked as already mailed, so turning it on later sends nothing.

`devto: true` copies the post to Dev.to once it is live, when the server has `DEVTO_API_KEY`
([docs/blog.md](../../../../docs/blog.md#the-devto-cross-post)); a translation is never copied.

Every original has a cover in `covers/` (how to make one: [covers/README.md](covers/README.md)),
and every post a link-preview card in `og/`, `<slug>.jpg` at 1200×630. `deno task blog:cover`
draws an original's card with its cover; a translation's card is its original's cover, cropped:

```sh
magick covers/<original>.webp -resize 1200x630^ -gravity center -extent 1200x630 -strip -quality 82 og/<slug>.jpg
```

Once a post is live, `deno task blog:social <slug>` prints its LinkedIn, Telegram and X texts.

A body can hold an interactive figure, a tag such as `<CostCalculator members={4} />` on a line
of its own ([docs/blog.md](../../../../docs/blog.md#interactive-figures)).

`deno task test` checks every file here (`seed-posts.test.ts`): a broken file fails the check.
