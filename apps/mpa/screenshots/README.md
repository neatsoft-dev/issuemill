# The website's Open Graph cards

Every public page of the website shares a card of its own when its link is posted to a social
network or a chat: a 1200×630 PNG in `apps/mpa/static/og/<key>.png`, served at `/og/<key>.png`.

- The words of each card are in `OG_IMAGES` (`apps/mpa/og-images.ts`), taken from its page's own
  headline. The image's alt text is made from the same words.
- A page names its card with `og` in its head (`SitePageHead` in `apps/mpa/site.tsx`). A page that
  names none, such as the error page, shares the home page's card. A blog post with a card or
  cover of its own shares that instead of the blog's.
- `og.html` is the card's template: the brand's teal, Geist from `static/fonts`, the favicon's mark.

After changing the words or the template, draw the cards again and commit the PNGs:

```sh
deno task --cwd apps/mpa og
```

It opens `og.html` in the pinned Playwright's Chromium, with no server and nothing loaded from
outside, and shrinks each file with ImageMagick (`magick`). It fails when a card is over 150 KB.
A new key needs its PNG, or `apps/mpa/og-images.test.ts` fails.
