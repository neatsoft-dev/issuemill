-- Close open injection asks: injection reports go to the daily retro instead of "Needs you".
UPDATE asks SET closed_at = now() WHERE kind = 'injection' AND closed_at IS NULL;
UPDATE engine_asks SET closed_at = now() WHERE kind = 'injection' AND closed_at IS NULL;
