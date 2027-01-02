CREATE VIEW v_session_rollup AS
 WITH RECURSIVE own AS MATERIALIZED (
         SELECT v_sessions.id,
            v_sessions.cost_usd,
            v_sessions.wall_sec
           FROM v_sessions
        ), up(id, ancestor) AS (
         SELECT engine_sessions.id,
            engine_sessions.id
           FROM engine_sessions
        UNION
         SELECT up.id,
            k.parent_id
           FROM (up
             JOIN v_session_kind k ON ((k.id = up.ancestor)))
          WHERE (k.parent_id IS NOT NULL)
        ), tree AS (
         SELECT up.ancestor AS id,
            sum(o_1.cost_usd) AS tree_cost_usd,
            sum(o_1.wall_sec) AS tree_wall_sec,
            (count(*) - 1) AS descendants
           FROM (up
             JOIN own o_1 ON ((o_1.id = up.id)))
          GROUP BY up.ancestor
        )
 SELECT o.id,
    o.cost_usd,
    o.wall_sec,
    t.tree_cost_usd,
    t.tree_wall_sec,
    t.descendants
   FROM (own o
     JOIN tree t ON ((t.id = o.id)));
