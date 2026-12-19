-- spy4x/issuemill#1498: a red head remembers the item its act was claimed for, so an action of a
-- red-CI lead run that has no queue row closes once every PR of that item left the open list
-- (docs/engine-waiting.md). Null on rows written before this and on tallies.
ALTER TABLE ci_red_heads ADD COLUMN item TEXT;
