-- spy4x/issuemill#1969: nothing writes the "owner was asked about this red head" act (12) any
-- more. Without its row the head reads as two ended lead runs. Its open questions close.
DELETE FROM ci_red_heads WHERE act = 12;

UPDATE asks SET closed_at = now()
WHERE kind = 'action' AND closed_at IS NULL
  AND question LIKE '% is still red at % after two lead runs: push a fix or merge it by hand';
