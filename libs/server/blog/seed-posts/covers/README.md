# Covers of the blog's posts

Every post of the website's blog has one cover: an editorial illustration made by an image model
in one house style, so the blog list and link previews read as one set. Each post has three files
here and a link-preview card:

- `<slug>.webp`: 1600×900 (16:9), for the post page;
- `<slug>-960.webp`: 960×540, for a phone's full-width cover;
- `<slug>-640.webp`: 640×360, for the post list;
- `../og/<slug>.jpg`: 1200×630, the link preview.

Translations share their original's cover: a post with a `translationOf` slug uses the files of
the slug it translates and has no cover of its own, but has a card of its own in `og/`.

## The house style

`HOUSE_STYLE` in `blog-cover.ts` is the source; the script sends it before every scene.

- Flat vector shapes in a gentle isometric view, soft paper grain, soft shadows and generous empty
  space, with a light visual joke that lands the post's point.
- The agents, when a scene has them, are small friendly faceless robots of simple shapes.
- One accent, the brand's deep teal (`#1F5F66`, near `oklch(0.45 0.07 200)` in
  `libs/ui/brand.css`), with its aqua tints, warm greys and charcoal, on a muted blue-grey
  background, so the picture sits well on the site's light and dark themes alike.
- Never text, letters or numbers, logos or brand marks, code, screenshots, interface mockups,
  real people, faces or photorealism.

## Making a cover for a new post

Read the post, pick one scene that shows its point as a metaphor, and run, from the repository
root, with your OpenAI key in `OPENAI_API_KEY`:

```sh
deno task blog:cover <slug> "A small robot asleep in a hammock strung between two server racks, while a second robot keeps working at a desk below."
```

The script asks `COVER_MODEL` (`gpt-image-2`) for a landscape 1536×1024 picture at high
quality, crops it to 16:9 from the middle with ImageMagick (`magick` must be installed), and
writes the three files here at WebP quality 80 and the card into `../og/` with all metadata stripped. A picture takes a minute
or two.

Look at the result before you commit it, beside the other covers
(`magick montage *-640.webp -tile 3x -geometry 400x225+8+8 sheet.png`). Run it again with a
clearer scene when the picture shows text, a colour outside the palette, or a style the set does
not share. Then set the post's `cover` (`covers/<slug>.webp`) and `coverAlt`, one sentence that
says what the picture shows; each translation sets `coverAlt` in its own language.
