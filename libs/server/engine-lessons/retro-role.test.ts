import { expect } from "@std/expect"
import { RETRO_TABLES } from "./retro-role.ts"

Deno.test(`the retro's role reads exactly the tables and views its brief names`, async () => {
  const read = (path: string) => Deno.readTextFile(new URL(path, import.meta.url))
  const schema = await read(`../db/schema.sql`)
  const created = new Set(schema.match(/(?<=^CREATE (TABLE|VIEW) )\w+/gm))
  const named = new Set((await read(`./retro-brief.md`)).match(/(?<=`)\w+(?=`)/g))
  expect([...RETRO_TABLES].sort()).toEqual([...created.intersection(named)].sort())
})
