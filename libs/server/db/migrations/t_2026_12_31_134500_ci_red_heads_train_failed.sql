-- Allow RedAct.TrainFailed (15) and RedAct.TrainCancelled (16) in ci_red_heads.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 16);
