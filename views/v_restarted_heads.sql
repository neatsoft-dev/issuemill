CREATE VIEW v_restarted_heads WITH (security_barrier=true) AS
 SELECT pr,
    head,
    at AS restarted_at,
    ended_at,
    green
   FROM ci_red_heads h
  WHERE ((act = 1) AND (NOT (EXISTS ( SELECT 1
           FROM ci_red_heads refused
          WHERE ((refused.pr = h.pr) AND (refused.head = h.head) AND (refused.act = 3))))));

COMMENT ON VIEW v_restarted_heads IS 'How each restarted head ended, for the retro (docs/engine-lessons.md), without refused restarts. The retro role reads this view, not ci_red_heads.';
