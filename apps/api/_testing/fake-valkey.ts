/** Parses the RESP array a Redis client sends and returns its words. */
function commandWords(text: string): string[] {
  const lines = text.split("\r\n")
  const words: string[] = []
  for (let i = 1; i < lines.length; i += 2) if (lines[i + 1] !== undefined) words.push(lines[i + 1])
  return words
}

/**
 * A small in-process Valkey that answers `AUTH`, `PING`, `GET`, `SET`, `DEL` and `SCAN`. Stopping it
 * closes the listener and every open connection, which is what a store sees when Valkey goes down.
 */
export class FakeValkey {
  #listener: Deno.Listener | null = null
  #connections = new Set<Deno.Conn>()
  readonly port: number
  /** How many connections have been accepted. */
  accepted = 0
  /** This many of the next connections are read and never answered, like a hung server. */
  unanswered = 0

  /** `values` is what Valkey holds; a restart keeps it, like a restart from a snapshot. */
  private constructor(
    listener: Deno.Listener,
    readonly values: Map<string, string>,
    readonly password: string,
  ) {
    this.port = (listener.addr as Deno.NetAddr).port
    this.#serve(listener)
  }

  static start(password: string, port = 0, values = new Map<string, string>()): FakeValkey {
    return new FakeValkey(Deno.listen({ hostname: "127.0.0.1", port }), values, password)
  }

  restart(): FakeValkey {
    return FakeValkey.start(this.password, this.port, this.values)
  }

  #serve(listener: Deno.Listener): void {
    this.#listener = listener
    ;(async () => {
      try {
        for await (const conn of listener) {
          this.#connections.add(conn)
          this.accepted++
          const mute = this.unanswered > 0
          if (mute) this.unanswered--
          this.#handle(conn, mute).catch(() => {}).finally(() => this.#connections.delete(conn))
        }
      } catch { /* listener closed */ }
    })()
  }

  async #handle(conn: Deno.Conn, mute: boolean): Promise<void> {
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    const buffer = new Uint8Array(65536)
    // Like `requirepass`: nothing but AUTH is answered until the connection has sent the password.
    let authenticated = false
    for (;;) {
      const read = await conn.read(buffer)
      if (read === null) return
      if (mute) continue
      const [name, key, value, ...rest] = commandWords(decoder.decode(buffer.subarray(0, read)))
      let reply = "+OK\r\n"
      if (name.toUpperCase() === "AUTH") {
        authenticated = key === this.password
        reply = authenticated ? "+OK\r\n" : "-WRONGPASS invalid username-password pair\r\n"
      } else if (!authenticated) reply = "-NOAUTH Authentication required.\r\n"
      else if (name.toUpperCase() === "PING") reply = "+PONG\r\n"
      else if (name.toUpperCase() === "GET") {
        const found = this.values.get(key)
        reply = found === undefined ? "$-1\r\n" : `$${encoder.encode(found).length}\r\n${found}\r\n`
      } else if (name.toUpperCase() === "SET") this.values.set(key, value)
      else if (name.toUpperCase() === "DEL") {
        const deleted = [key, value, ...rest].filter((k) =>
          k !== undefined && this.values.delete(k)
        )
        reply = `:${deleted.length}\r\n`
      } else if (name.toUpperCase() === "SCAN") {
        // Always one page: `SCAN 0 MATCH <prefix>:* COUNT n` -> cursor "0" and every matching key.
        const prefix = rest[0].slice(0, -1)
        const keys = [...this.values.keys()].filter((k) => k.startsWith(prefix))
        reply = `*2\r\n$1\r\n0\r\n*${keys.length}\r\n` +
          keys.map((k) => `$${encoder.encode(k).length}\r\n${k}\r\n`).join("")
      }
      await conn.write(encoder.encode(reply))
    }
  }

  stop(): void {
    this.#listener?.close()
    for (const conn of this.#connections) {
      try {
        conn.close()
      } catch { /* already closed */ }
    }
  }
}
