-- Stages of the works as in the Pass Rules (Draft 9): before digging, dug, trench open, pipe laid, back-filled,
-- motorable, road laid, finished. The stage is worked out from the status already recorded on each stretch (the
-- same rule as deriveStage in shared/src/status.ts); this sorts the existing stretches into the new stages once.
-- No column is added or removed; only the derived stage value is recalculated.

UPDATE stretches SET stage = CASE
  WHEN status->>'restoration' = 'done' AND approval = 'approved' THEN 'completed'
  WHEN status->>'restoration' IN ('middle', 'done') THEN 'road_laid'
  WHEN status->>'cutting' = 'backfilled' OR status->>'restoration' = 'pending'
    THEN CASE WHEN coalesce(status->>'rolled', 'false') = 'true' THEN 'motorable' ELSE 'backfilled' END
  WHEN status->>'pipeline' = 'laid' THEN 'pipe_laid'
  WHEN status->>'cutting' = 'trench_open' OR status->>'pipeline' = 'partly'
    OR coalesce(status->>'manholes_built', '0') <> '0' OR coalesce(status->>'ics_built', '0') <> '0' THEN 'trench_open'
  WHEN status->>'cutting' = 'road_cut' THEN 'dug'
  ELSE 'not_started'
END;
