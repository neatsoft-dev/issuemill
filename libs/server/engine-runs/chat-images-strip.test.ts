import { expect } from "@std/expect"
import { ImageRefusal, type processImage } from "@spy4x/server/images"
import { CHAT_IMAGE_MAX_PIXELS, CHAT_IMAGE_WIDTH } from "@domain/engine"
import { stripChatImage } from "./chat-images.ts"

/**
 * `stripChatImage` with a fake `processImage` (what it asks vips, what it keeps and how it answers
 * a refusal or a failure) and with real `vips`, required in CI and optional locally. `vips` needs
 * its AVIF encoder too, which Debian and Ubuntu ship as a package of its own.
 */

const exists = (path: string) => Deno.stat(path).then(() => true, () => false)

/** A `processImage` that writes `variants` into the folder it is given and records its call. */
function fakeProcess(variants: Record<string, number[]>) {
  const calls: { input: string; dir: string; options: Parameters<typeof processImage>[2] }[] = []
  const process: typeof processImage = async (input, dir, options) => {
    calls.push({ input, dir, options })
    const output = []
    for (const [name, bytes] of Object.entries(variants)) {
      const path = `${dir}/${name}`
      await Deno.writeFile(path, new Uint8Array(bytes))
      output.push({
        path,
        type: name.endsWith(`.avif`) ? `image/avif` as const : `image/webp` as const,
        width: 7,
        height: 5,
      })
    }
    return { success: true, output }
  }
  return { process, calls }
}

Deno.test(`stripChatImage asks vips for one 1568 px width within the pixel cap and keeps only the WebP`, async () => {
  const { process, calls } = fakeProcess({ "1568.avif": [1], "1568.webp": [9, 8, 7] })

  const image = await stripChatImage(new Uint8Array([5, 5]), process)

  expect(image).toEqual({
    contentType: `image/webp`,
    width: 7,
    height: 5,
    bytes: new Uint8Array([9, 8, 7]),
  })
  expect(calls).toHaveLength(1)
  expect(calls[0].options?.widths).toEqual([CHAT_IMAGE_WIDTH])
  expect(calls[0].options?.maxPixels).toBe(CHAT_IMAGE_MAX_PIXELS)
  expect(calls[0].options?.signal?.aborted).toBe(false)
  expect(await exists(calls[0].dir)).toBe(false)
})

Deno.test(`stripChatImage answers a file vips cannot read or a format it refuses as unreadable`, async () => {
  for (const error of [ImageRefusal.Unreadable, ImageRefusal.Format]) {
    const process: typeof processImage = () => Promise.resolve({ success: false, error })
    expect(await stripChatImage(new Uint8Array([1]), process)).toBe(`CHAT_IMAGE_UNREADABLE`)
  }
})

Deno.test(`stripChatImage answers an image over the pixel cap as too many pixels`, async () => {
  const process: typeof processImage = () =>
    Promise.resolve({ success: false, error: ImageRefusal.TooLarge })
  expect(await stripChatImage(new Uint8Array([1]), process)).toBe(`CHAT_IMAGE_PIXELS`)
})

Deno.test(`stripChatImage removes its folder when vips fails, and the error holds no bytes`, async () => {
  let dir = ``
  const process: typeof processImage = (_input, outputDir) => {
    dir = outputDir
    return Promise.reject(new Error(`vips was killed`))
  }

  const failure = await stripChatImage(new Uint8Array([1, 2, 3]), process).catch((e: Error) => e)

  expect(failure).toBeInstanceOf(Error)
  expect((failure as Error).message).toBe(`vips was killed`)
  expect(await exists(dir)).toBe(false)
})

/** Whether `vips` is installed and can write an AVIF. */
async function vipsWritesAvif(): Promise<boolean> {
  const dir = await Deno.makeTempDir()
  try {
    return (await new Deno.Command(`vips`, { args: [`black`, `${dir}/probe.avif`, `16`, `16`] })
      .output()).success
  } catch {
    return false
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** A JPEG `width` by `height` made by vips, with an EXIF block that holds a marker text. */
async function jpegWithExif(width: number, height: number, marker: string): Promise<Uint8Array> {
  const dir = await Deno.makeTempDir()
  try {
    const path = `${dir}/source.jpg`
    const made = await new Deno.Command(`vips`, { args: [`black`, path, `${width}`, `${height}`] })
      .output()
    if (!made.success) throw new Error(`vips could not make the test image`)
    const jpeg = await Deno.readFile(path)
    // A TIFF header and an empty IFD, then the marker, in an APP1 "Exif" segment after SOI.
    const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]
    const body = [
      ...new TextEncoder().encode(`Exif\0\0`),
      ...tiff,
      ...new TextEncoder().encode(marker),
    ]
    const length = body.length + 2
    return new Uint8Array([
      ...jpeg.subarray(0, 2),
      0xff,
      0xe1,
      length >> 8,
      length & 0xff,
      ...body,
      ...jpeg.subarray(2),
    ])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const latin1 = (bytes: Uint8Array) => new TextDecoder(`latin1`).decode(bytes)
const ci = Deno.env.get(`CI`)
const skipVips = ci !== `true` && ci !== `woodpecker` && !await vipsWritesAvif()
// `deno task test` prints a line that starts so, also when every test passes.
if (skipVips) {
  console.log(
    `Skipped: the real vips tests of chat images, because vips is missing or cannot write AVIF. ` +
      `On Debian or Ubuntu: sudo apt-get install libvips-tools libheif-plugin-aomenc`,
  )
}

Deno.test({
  name: `stripChatImage with real vips stores a WebP of at most 1568 px that carries no EXIF`,
  ignore: skipVips,
  async fn() {
    const source = await jpegWithExif(2000, 1000, `SECRETGPS`)
    expect(latin1(source)).toContain(`SECRETGPS`)

    const image = await stripChatImage(source)

    if (typeof image === `string`) throw new Error(`refused: ${image}`)
    const text = latin1(image.bytes)
    expect(text.startsWith(`RIFF`)).toBe(true)
    expect(text.slice(8, 12)).toBe(`WEBP`)
    for (const chunk of [`EXIF`, `XMP `, `ICCP`, `Exif`, `SECRETGPS`]) {
      expect(text).not.toContain(chunk)
    }
    expect([image.contentType, image.width, image.height]).toEqual([`image/webp`, 1568, 784])
  },
})

Deno.test({
  name:
    `stripChatImage with real vips never enlarges a small image and refuses bytes that are no image`,
  ignore: skipVips,
  async fn() {
    const small = await stripChatImage(await jpegWithExif(100, 50, `x`))
    if (typeof small === `string`) throw new Error(`refused: ${small}`)
    expect([small.width, small.height]).toEqual([100, 50])

    expect(await stripChatImage(new TextEncoder().encode(`not an image at all`))).toBe(
      `CHAT_IMAGE_UNREADABLE`,
    )
  },
})
