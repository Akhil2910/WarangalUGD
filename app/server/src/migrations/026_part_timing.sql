-- 026: when each part of a combined indicator is asked, which parts must pass, and how often a work indicator is reported.
--  - indicator_parts.phase: '' always; before_works, works, before_commissioning, commissioned, year_after (12 months after commissioning);
--    every: '' each period, once (until it is met), yearly (until met in the financial year); months: only in these months (empty = all);
--    must: if it is not met, the app suggests Not complied;
--  - draft_indicators.cycle: '' by stage, as the master says; monthly = every month on each stretch where work is open; project = one report a month for the whole project;
--  - work_reports.period: the month of a monthly report ('' = by stage).
-- The project's dates (works start, commissioning) are settings of each ULB. Used only from the change-over day. Only adds columns.

ALTER TABLE indicator_parts ADD COLUMN IF NOT EXISTS phase text NOT NULL DEFAULT '';
ALTER TABLE indicator_parts ADD COLUMN IF NOT EXISTS every text NOT NULL DEFAULT '';
ALTER TABLE indicator_parts ADD COLUMN IF NOT EXISTS months jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE indicator_parts ADD COLUMN IF NOT EXISTS must boolean NOT NULL DEFAULT false;
ALTER TABLE draft_indicators ADD COLUMN IF NOT EXISTS cycle text NOT NULL DEFAULT '';
ALTER TABLE work_reports ADD COLUMN IF NOT EXISTS period text NOT NULL DEFAULT '';

-- from "How the parts combine" and "When there is nothing to check" in Draft 11; changed in Masters
UPDATE indicator_parts p SET phase = v.phase, every = v.every, months = v.months::jsonb FROM (VALUES
  ('P-03', 4, 'commissioned', '', '[]'),
  ('P-04', 1, 'before_works', 'once', '[]'), ('P-04', 2, 'works', 'yearly', '[]'), ('P-04', 3, 'works', '', '[]'), ('P-04', 4, 'works', '', '[]'), ('P-04', 5, 'works', '', '[]'),
  ('P-05', 6, 'commissioned', '', '[]'),
  ('P-08', 1, 'before_commissioning', 'once', '[]'), ('P-08', 2, 'commissioned', '', '[]'), ('P-08', 3, 'commissioned', '', '[]'), ('P-08', 4, 'commissioned', '', '[]'), ('P-08', 5, 'commissioned', '', '[]'),
  ('P-09', 1, 'commissioned', 'once', '[]'), ('P-09', 2, 'commissioned', '', '[]'), ('P-09', 3, 'commissioned', '', '[]'), ('P-09', 4, 'commissioned', '', '[]'), ('P-09', 5, 'commissioned', '', '[]'),
  ('P-10', 1, 'commissioned', '', '[]'), ('P-10', 2, 'commissioned', '', '[]'), ('P-10', 3, 'commissioned', '', '[]'), ('P-10', 4, 'commissioned', '', '[]'), ('P-10', 5, 'commissioned', '', '[]'), ('P-10', 6, 'year_after', 'once', '[]'),
  ('P-11', 1, 'commissioned', '', '[]'), ('P-11', 2, 'commissioned', '', '[]'),
  ('W-11', 1, 'works', '', '[6]'), ('W-11', 2, 'works', '', '[6,7,8,9]')
) AS v(indicator, no, phase, every, months) WHERE p.indicator = v.indicator AND p.no = v.no;
UPDATE indicator_parts SET phase = 'works' WHERE indicator IN ('W-04', 'W-05');
-- the safety parts that count must pass
UPDATE indicator_parts SET must = true WHERE indicator IN ('W-02', 'W-03', 'W-05') AND effect = 'status';
-- asked every month now: the length of open trench is checked while a trench is open
UPDATE indicator_parts SET stages = '[1,2,3]'::jsonb WHERE indicator = 'W-02' AND no = 3 AND stages = '[1]'::jsonb;
UPDATE draft_indicators SET cycle = 'monthly' WHERE code IN ('W-02', 'W-03');
UPDATE draft_indicators SET cycle = 'project' WHERE code IN ('W-04', 'W-05', 'W-11');
