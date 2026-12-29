-- 025: the indicators in use and Draft 11 as one list.
--  - a report keeps the answers to the indicator's parts (with the wording and pass mark of that day) and the result the app suggested;
--  - indicator_parts.stages: the work stages at which a part is asked (empty = every stage the indicator is checked at).
-- The change-over day is a setting of each ULB (ulbs.settings.combined_from); until it is set, nothing changes.
-- Only adds columns; no report, indicator or part is rewritten.

ALTER TABLE reform_reports ADD COLUMN IF NOT EXISTS parts jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reform_reports ADD COLUMN IF NOT EXISTS suggested text;
ALTER TABLE work_reports ADD COLUMN IF NOT EXISTS parts jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE work_reports ADD COLUMN IF NOT EXISTS suggested text;
ALTER TABLE indicator_parts ADD COLUMN IF NOT EXISTS stages jsonb NOT NULL DEFAULT '[]'::jsonb;

-- a proposal, from what each stage check says; changed in Masters
UPDATE indicator_parts p SET stages = v.stages::jsonb FROM (VALUES
  ('W-01', 1, '[0]'), ('W-01', 2, '[0]'), ('W-01', 3, '[0]'), ('W-01', 4, '[0]'), ('W-01', 5, '[1]'), ('W-01', 6, '[1]'),
  ('W-02', 3, '[1]'),
  ('W-03', 1, '[2,3]'), ('W-03', 2, '[2,3]'), ('W-03', 3, '[2,3]'), ('W-03', 4, '[2,3]'), ('W-03', 5, '[2,3]'), ('W-03', 7, '[2,3]'),
  ('W-06', 1, '[4]'), ('W-06', 2, '[4,5]'), ('W-06', 3, '[4]'), ('W-06', 4, '[6]'), ('W-06', 5, '[6]'), ('W-06', 6, '[6]'),
  ('W-08', 1, '[1,2,6]'), ('W-08', 2, '[1,2,6]'), ('W-08', 3, '[8]'), ('W-08', 4, '[8]'), ('W-08', 5, '[1,2]'), ('W-08', 6, '[1,2]'),
  ('W-09', 1, '[3]'), ('W-09', 2, '[6]'), ('W-09', 3, '[7]'),
  ('W-11', 1, '[8]'), ('W-11', 2, '[0]')
) AS v(indicator, no, stages) WHERE p.indicator = v.indicator AND p.no = v.no AND p.stages = '[]'::jsonb;
