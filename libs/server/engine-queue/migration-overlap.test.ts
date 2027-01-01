import { expect } from "@std/expect"
import { overlappingMigrations } from "./migration-overlap.ts"

const MINE = `migrations/t_2027_01_01_000001_mine.sql`
const THEIRS = `migrations/t_2027_01_01_000002_theirs.sql`

/** Whether the head's migration `mine` and main's `theirs` overlap. */
async function overlap(mine: string, theirs: string): Promise<boolean> {
  const answer = await overlappingMigrations(
    { commit: `head`, paths: [MINE] },
    { commit: `tip`, paths: [THEIRS] },
    (commit) => Promise.resolve(commit === `head` ? mine : theirs),
  )
  return answer.length > 0
}

/** Each row, asked in both directions. */
function table(rows: [name: string, mine: string, theirs: string][], expected: boolean) {
  for (const [name, mine, theirs] of rows) {
    Deno.test(`${expected ? `overlap` : `apart`}: ${name}`, async () => {
      expect([await overlap(mine, theirs), await overlap(theirs, mine)]).toEqual([
        expected,
        expected,
      ])
    })
  }
}

table([
  [
    `two new tables with a foreign key to an untouched third`,
    `create table a (g uuid references groups on delete cascade);`,
    `create table b (g uuid references groups (id) on update cascade);`,
  ],
  [
    `a trigger on one table and a change to another`,
    `create trigger t before update of a on x for each row execute function f();`,
    `alter table y add b int;`,
  ],
  [
    `ON CONFLICT DO UPDATE`,
    `insert into x (a) values (1) on conflict (a) do update set a = 2;`,
    `alter table y add b int;`,
  ],
  [
    `a table named only in comments`,
    `-- groups\n/* groups */ alter table a add b int;`,
    `alter table groups add c int;`,
  ],
  [
    `two dashes inside a string`,
    `insert into x values ('--'); alter table a add b int;`,
    `alter table c add d int;`,
  ],
  [`an empty file`, ``, `alter table groups add c int;`],
  [`GRANT on one table`, `grant select, update on table x to r;`, `alter table y add b int;`],
  [`an E string in data`, `insert into x values (E'a\\nb');`, `alter table y add b int;`],
  [
    `differently named constraints`,
    `create table a (id int, constraint a_uq unique (id));`,
    `create table b (id int, constraint b_uq unique (id));`,
  ],
  [`a plain quoted name`, `create table "a" (id int);`, `alter table b add c int;`],
  [`CREATE SEQUENCE`, `create sequence s;`, `alter table zzz add b int;`],
  [`CREATE TYPE`, `create type mood as enum ('a');`, `alter table zzz add b int;`],
  [`CREATE DOMAIN`, `create domain email as text;`, `alter table zzz add b int;`],
  [
    `CREATE PROCEDURE`,
    `create procedure p() language sql as $$ select 1 $$;`,
    `alter table zzz add b int;`,
  ],
  [`REVOKE`, `revoke select on table x from r;`, `alter table zzz add b int;`],
], false)

const APART = `alter table zzz add b int;`

table([
  [
    `ALTER against a new table that references it`,
    `alter table groups add c int;`,
    `create table a (g uuid references groups);`,
  ],
  [
    `two ALTERs of one CHECK list`,
    `alter table x drop constraint c, add constraint c check (k in ('a'));`,
    `alter table x drop constraint c, add constraint c check (k in ('b'));`,
  ],
  [
    `two replacements of one view`,
    `create or replace view v as select 1;`,
    `create or replace view v as select 2;`,
  ],
  [
    `a view reading an altered table`,
    `create or replace view v as select * from x;`,
    `alter table x add c int;`,
  ],
  [
    `a function body naming a changed table`,
    `create function f() returns int language sql as $$ select count(*) from x $$;`,
    `alter table x add c int;`,
  ],
  [
    `a name ending at a nested dollar quote`,
    `create function f() returns text language sql as $$ select $q$x$q$ $$;`,
    `alter table x add c int;`,
  ],
  [
    `a trigger's table`,
    `create trigger t before update of a on x for each row execute function f();`,
    `alter table x add c int;`,
  ],
  [
    `a trigger's name`,
    `create trigger t before update on x for each row execute function f();`,
    `drop trigger t on y;`,
  ],
  [`INSERT`, `insert into x values (1);`, `alter table x add c int;`],
  [`UPDATE`, `update only x set a = 1;`, `alter table x add c int;`],
  [`DELETE`, `delete from x;`, `alter table x add c int;`],
  [`RENAME TO`, `alter table a rename to b;`, `create table c (b_id int references b);`],
  [`schema, quotes and case`, `alter table public.runs add c int;`, `update "runs" set c = 1;`],
  [`upper case`, `ALTER TABLE RUNS ADD c int;`, `update runs set c = 1;`],
  [`DROP of a list, first`, `drop table if exists a, b restrict;`, `alter table a add c int;`],
  [`DROP of a list, second`, `drop table a, b;`, `alter table b add c int;`],
  [
    `DROP of a function with arguments`,
    `drop function f(int, text), g();`,
    `comment on function g() is 'x';`,
  ],
  [`a column comment`, `comment on column x.a is 'a';`, `alter table x add c int;`],
  [`an index's table`, `create index i on x (a);`, `alter table x add c int;`],
  [
    `one constraint name in two new tables`,
    `create table a (id int, constraint uq_slug unique (id));`,
    `create table b (id int, constraint uq_slug unique (id));`,
  ],
  [
    `one constraint name added to two tables`,
    `alter table a add constraint uq unique (x);`,
    `alter table b add constraint uq unique (x);`,
  ],
  [
    `two constraints renamed to one name`,
    `alter table a rename constraint c to uq;`,
    `alter table b rename constraint d to uq;`,
  ],
  [
    `two partitions of one table`,
    `create table ev_a partition of events default;`,
    `create table ev_b partition of events default;`,
  ],
  [
    `ATTACH PARTITION`,
    `alter table events attach partition ev_a default;`,
    `alter table other add c int;`,
  ],
  [
    `DETACH PARTITION`,
    `alter table events detach partition ev_a;`,
    `alter table other add c int;`,
  ],
  [
    `every table of a tablespace`,
    `alter table all in tablespace pg_default set tablespace fast;`,
    `alter table users add c int;`,
  ],
  [
    `a Unicode identifier naming a referenced table`,
    `create table U&"a" (id int);`,
    `create table b (a_id int references a);`,
  ],
  [
    `a Unicode identifier in a function body`,
    `create function f() returns int language sql as $$ select 1 from U&"\\0078" $$;`,
    `alter table x add b int;`,
  ],
  [
    `a function body given as a Unicode string`,
    `create function f() returns int language sql as U&'select 1 from \\0078';`,
    `alter table x add b int;`,
  ],
  [
    `a function body with E string escapes`,
    `create function f() returns int language sql as E'select count(*) from \\x78';`,
    `alter table x add b int;`,
  ],
  [
    `a procedure body with E string escapes`,
    `create or replace procedure p() language sql as E'select count(*) from \\x78';`,
    `alter table x add b int;`,
  ],
  [
    `a trigger on a column named "on"`,
    `create trigger t after update of "on" on orders for each row execute function f();`,
    `create view v as select * from orders;`,
  ],
  [`a table named "only"`, `update "only" set a = 1;`, `alter table "only" add c int;`],
  [`a created sequence`, `create sequence s;`, `create view v as select * from s;`],
  [`a created type`, `create type mood as enum ('a');`, `create table t (c mood);`],
  [`a created domain`, `create domain email as text;`, `create table t (c email);`],
  [
    `a created procedure`,
    `create procedure p() language sql as $$ select 1 $$;`,
    `create function g() returns void language sql as $$ call p() $$;`,
  ],
  [`a revoked table`, `revoke select on table x from r;`, `create view v as select * from x;`],
], true)

table(
  ([
    [`an unknown statement`, `truncate x;`],
    [`DROP INDEX`, `drop index i;`],
    [`DO`, `do $$ begin null; end $$;`],
    [
      `EXECUTE in a body`,
      `create function f() returns void language plpgsql as $$ begin execute q; end $$;`,
    ],
    [`EXECUTE in a string`, `insert into x values ('execute');`],
    [`CASCADE on a DROP`, `drop table x cascade;`],
    [`CASCADE on a DROP of a list`, `drop table x, y cascade;`],
    [`CASCADE in an ALTER`, `alter table x drop column a cascade;`],
    [
      `CASCADE in a body`,
      `create function f() returns void language sql as $$ drop table y cascade $$;`,
    ],
    [`an unterminated string`, `insert into x values ('a);`],
    [`an unterminated E string`, `insert into x values (e'a\\');`],
    [`an unterminated comment`, `alter table x add c int; /* a`],
    [
      `an unterminated dollar quote`,
      `create function f() returns int language sql as $a$ select 1;`,
    ],
    [`a nested comment`, `/* a /* b */ c */ alter table x add c int;`],
    [`a nested comment opened by /*/`, `/*/* */ alter table x add c int;`],
    [`a quoted identifier with a space`, `create table "a b" (c int);`],
    [`a quoted identifier with a quote`, `create table "a""b" (c int);`],
    [`a Unicode identifier`, `create table U&"d\\0061ta" (c int);`],
    [`a three-part name`, `alter table db.public.x add c int;`],
    [`GRANT on a whole schema`, `grant select on all tables in schema public to r;`],
    [`an unnamed index`, `create index on x (a);`],
    [`a file over 200,000 characters`, `alter table x add c int;`.padEnd(200_001)],
  ] as const).map(([name, sql]) => [name, sql, APART]),
  true,
)

/** The gained paths answered, and how many files were read for it. */
async function asked(added: string[], gained: string[]) {
  let reads = 0
  const answer = await overlappingMigrations(
    { commit: `head`, paths: added },
    { commit: `tip`, paths: gained },
    (commit) => (reads++, Promise.resolve(`alter table ${commit} add c int;`)),
  )
  return { answer, reads }
}
const many = (count: number, from: number) =>
  Array.from(
    { length: count },
    (_, i) => `migrations/2027_01_01_${String(from + i).padStart(6, `0`)}_a.sql`,
  )

Deno.test(`all gained overlap, unread, on a counter name, a shared path or over 50 files`, async () => {
  for (
    const [added, gained] of [
      [[`migrations/2027_01_01_0001_a.sql`], [THEIRS]],
      [[MINE, `migrations/2_a.sql`], [THEIRS]],
      [[MINE], [`migrations/2_a.sql`]],
      [[MINE], [THEIRS, MINE]],
      [many(25, 0), many(26, 100)],
    ]
  ) {
    expect(await asked(added, gained)).toEqual({ answer: gained, reads: 0 })
  }
  expect((await asked(many(25, 0), many(25, 100))).answer).toEqual([])
})

Deno.test(`a counter-named gained file overlaps beside a timed one that does not`, async () => {
  const answer = await asked([MINE], [`migrations/2_a.sql`, THEIRS])
  expect(answer).toEqual({ answer: [`migrations/2_a.sql`], reads: 2 })
})

Deno.test(`a head that adds none overlaps nothing`, async () => {
  expect(await asked([], [THEIRS])).toEqual({ answer: [], reads: 0 })
})

Deno.test(`200,000 characters of worst input are answered in under a second`, async () => {
  const fill = (start: string, repeat: string) => (start + repeat.repeat(200_000)).slice(0, 200_000)
  for (
    const sql of [
      fill(``, `'`),
      fill(`'`, `''`),
      fill(``, `$`),
      fill(``, `/*`),
      fill(``, `/**/`),
      fill(``, `;`),
      fill(`create table t (`, `a int, `),
      fill(`alter table a `, `rename `),
      fill(`alter table a `, `rename to b `),
      fill(`create trigger t `, `on `),
      fill(`grant `, `on `),
      fill(`drop function f`, `(`),
      fill(`drop table `, `a, `),
      fill(`insert into x values (e'`, `\\`),
      fill(`create table t (`, `constraint a `),
      fill(`alter table a `, `attach `),
      fill(`create function f `, `e'\\\\' `),
      fill(``, `u&`),
    ]
  ) {
    const started = performance.now()
    await overlap(sql, APART)
    expect([sql.slice(0, 30), performance.now() - started < 1000]).toEqual([sql.slice(0, 30), true])
  }
})
