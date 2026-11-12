/**
 * Text cut to a push's size. Pure, so the report step (`fitPush`) and every sender can use it.
 *
 * @module
 */

const encoder = new TextEncoder()
const size = (text: string) => encoder.encode(text).length

/** `text` cut to at most `maxBytes` of UTF-8, never inside a character. */
export function cutBytes(text: string, maxBytes: number): string {
  const bytes = encoder.encode(text)
  if (bytes.length <= maxBytes) return text
  let end = Math.max(0, maxBytes)
  // A byte 10xxxxxx continues a character; cut before the character it belongs to.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return new TextDecoder().decode(bytes.subarray(0, end))
}

/**
 * `text` cut to `maxBytes` of UTF-8 for a push: whole `- ` items (each with its lines indented two
 * spaces) go from the end, and a last line says how many went and that `command` shows them all.
 * Header lines stay; when they alone are too long, the end is cut off. Linear in the text's size.
 */
export function fitPush(text: string, maxBytes: number, command: string): string {
  if (size(text) <= maxBytes) return text
  const blocks: string[][] = []
  for (const line of text.split(`\n`)) {
    const last = blocks.at(-1)
    if (line.startsWith(`  `) && last?.[0].startsWith(`- `)) last.push(line)
    else blocks.push([line])
  }
  const sizes = blocks.map((block) => size(block.join(`\n`)))
  const kept = blocks.map(() => true)
  let keptCount = blocks.length
  let keptBytes = sizes.reduce((sum, n) => sum + n, 0)
  let left = 0
  const tail = () => `\n\n${left} items left out. All of them: ${command}`
  const total = () => keptBytes + Math.max(0, keptCount - 1) + size(tail())
  let next = blocks.length - 1
  while (total() > maxBytes) {
    while (next >= 0 && !blocks[next][0].startsWith(`- `)) next--
    if (next < 0) break
    kept[next] = false
    keptBytes -= sizes[next]
    keptCount--
    left++
    next--
  }
  const body = blocks.filter((_, i) => kept[i]).map((block) => block.join(`\n`)).join(`\n`)
  return cutBytes(`${body}${tail()}`, maxBytes)
}
