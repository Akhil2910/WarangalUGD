-- 024: timed activities (Draft 11: OPT Calendar, Workflows, Escalation and Alerts, 24 December 2026).
--  - activity_master: what is timed, when its clock starts, the time allowed, and which roles do it, check it and are told
--    when it is late. The roles start EMPTY: GWMC assigns them in Masters -> Activities; until then nobody is reminded.
--      kind 'stage'     the clock starts when a work stretch reaches start_stage and stops when it reaches end_stage
--           'calendar'  month / quarter / half: due_day days after the period ends; year: on due_day of due_month
--           'later'     listed, no clock: the form that would start it is not built yet (see waits)
--           'elsewhere' already timed on another page of the app (see waits)
--  - activity_items: each time an activity was done, with its due date as it stood then, so a later change of the rule
--    does not rewrite the past. What is still open is worked out live from the stage changes and the calendar.
--  - stage_moves.on_date: the day the stage was reached on site, when it is recorded later.
-- Only adds tables and a column.

CREATE TABLE IF NOT EXISTS activity_master (
  id           bigserial PRIMARY KEY,
  ulb_id       integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  code         text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('stage', 'calendar', 'later', 'elsewhere')),
  start_stage  integer,
  end_stage    integer,
  days         integer CHECK (days >= 0),
  trunk_days   integer CHECK (trunk_days >= 0),
  every        text CHECK (every IN ('month', 'quarter', 'half', 'year')),
  due_day      integer,
  due_month    integer,
  limit_text   text NOT NULL DEFAULT '',
  standard     text NOT NULL DEFAULT '',
  starts_text  text NOT NULL DEFAULT '',
  draft_who    text NOT NULL DEFAULT '',
  draft_check  text NOT NULL DEFAULT '',
  waits        text NOT NULL DEFAULT '',
  done_roles   jsonb NOT NULL DEFAULT '[]'::jsonb,
  check_roles  jsonb NOT NULL DEFAULT '[]'::jsonb,
  late1_roles  jsonb NOT NULL DEFAULT '[]'::jsonb,
  late1_days   integer NOT NULL DEFAULT 7 CHECK (late1_days >= 0),
  late2_roles  jsonb NOT NULL DEFAULT '[]'::jsonb,
  late2_days   integer NOT NULL DEFAULT 15 CHECK (late2_days >= 0),
  remind_days  integer NOT NULL DEFAULT 3 CHECK (remind_days >= 0),
  from_date    date,                          -- calendar: counted from the day its role was first assigned
  active       boolean NOT NULL DEFAULT true,
  sort         integer NOT NULL DEFAULT 0,
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ulb_id, code),
  CHECK (kind <> 'stage' OR (start_stage IS NOT NULL AND end_stage > start_stage AND days IS NOT NULL)),
  CHECK (kind <> 'calendar' OR (every IS NOT NULL AND due_day IS NOT NULL AND (every <> 'year' OR due_month IS NOT NULL)))
);

CREATE TABLE IF NOT EXISTS activity_items (
  id            bigserial PRIMARY KEY,
  ulb_id        integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  activity_id   bigint NOT NULL REFERENCES activity_master(id),
  stretch_code  text NOT NULL DEFAULT '',
  period        text NOT NULL DEFAULT '',      -- calendar: 2026-12, 2026-Q4, 2026-H2, 2027; stage: the day the clock started
  due_on        date NOT NULL,
  done_on       date NOT NULL,
  done_by       uuid REFERENCES users(id),
  note          text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'checked', 'returned')),
  needs_check   boolean NOT NULL DEFAULT false,
  history       jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ulb_id, activity_id, stretch_code, period)
);

ALTER TABLE stage_moves ADD COLUMN IF NOT EXISTS on_date date;

INSERT INTO activity_master (ulb_id, code, name, kind, start_stage, end_stage, days, trunk_days, every, due_day, due_month, limit_text, standard, starts_text, draft_who, draft_check, waits, remind_days, sort) VALUES
  (1, 'T-01', 'Back-fill the trench', 'stage', 1, 4, 7, 14, NULL, NULL, NULL, '', 'SS-01', '', 'Contractor; Field Inspector or Site Engineer records it', '', '', 2, 10),
  (1, 'T-02', 'Resurface the road', 'stage', 4, 6, 21, NULL, NULL, NULL, NULL, '', 'SS-02', 'Draft 11 counts from the inspection chambers if they are built later; that date is not recorded yet.', 'Contractor; Field Inspector or Site Engineer records it', '', '', 3, 20),
  (1, 'C-01', 'Field records for the month complete', 'calendar', NULL, NULL, NULL, NULL, 'month', 3, NULL, '', '', '', 'Field Inspectors, Site Engineers, contractor', '', '', 2, 30),
  (1, 'C-02', 'Monthly C&D balance for each front (F-19)', 'calendar', NULL, NULL, NULL, NULL, 'month', 3, NULL, '', 'SS-41', '', 'Site Engineer', 'PIU Environment Safeguard Expert', '', 2, 40),
  (1, 'C-03', 'Contractor''s worker welfare return (D-04)', 'calendar', NULL, NULL, NULL, NULL, 'month', 5, NULL, '', '', '', 'Contractor', 'PIU Project Manager', '', 3, 50),
  (1, 'C-04', 'Contractor''s monthly report (F-22)', 'calendar', NULL, NULL, NULL, NULL, 'month', 5, NULL, '', '', '', 'Contractor', 'PIU M&E Expert', '', 3, 60),
  (1, 'C-05', 'Office (desk) returns filed', 'calendar', NULL, NULL, NULL, NULL, 'month', 7, NULL, '', '', '', 'PIU specialists, Accounts Officer, contractor', '', '', 3, 70),
  (1, 'C-06', 'Month''s results reviewed (S-01)', 'calendar', NULL, NULL, NULL, NULL, 'month', 8, NULL, '', '', '', 'PIU Technical SME, Environment Safeguard Expert, Project Manager or the Commissioner', '', '', 2, 80),
  (1, 'C-07', 'Monthly compliance review meeting (S-02)', 'calendar', NULL, NULL, NULL, NULL, 'month', 9, NULL, '', '', '', 'PIU, chaired by the Commissioner', '', '', 3, 90),
  (1, 'C-08', 'Monthly summary signed (S-02)', 'calendar', NULL, NULL, NULL, NULL, 'month', 10, NULL, '', '', '', 'GWMC Commissioner', '', '', 1, 100),
  (1, 'C-09', 'TUFIDC verifies the month''s results (S-01)', 'calendar', NULL, NULL, NULL, NULL, 'month', 15, NULL, '', '', '', 'TUFIDC: the verifier named for each indicator', '', '', 2, 110),
  (1, 'C-10', 'Half-yearly KfW pack signed and sent (S-06)', 'calendar', NULL, NULL, NULL, NULL, 'half', 21, NULL, '', '', '', 'PIU M&E Expert; GWMC Commissioner', '', '', 14, 120),
  (1, 'C-11', 'Annual ESHS report signed and sent (S-07)', 'calendar', NULL, NULL, NULL, NULL, 'year', 30, 4, '', '', '', 'PIU M&E Expert with the Environment Safeguard and GESI Experts; GWMC Commissioner', '', '', 14, 130),
  (1, 'C-12', 'Monsoon readiness', 'calendar', NULL, NULL, NULL, NULL, 'year', 31, 5, '', 'SS-27', '', '', '', '', 14, 140),
  (1, 'L-01', 'Baseline survey of the front', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Before the first cut', 'SS-04', 'A front is due to start', 'Field Inspector', 'Site Engineer', 'Step 5: baseline survey (F-01)', 3, 150),
  (1, 'L-02', 'Residents told before a road cut or shut-off', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'At least 48 h before; 72 h before a power outage', 'SS-11', 'A cut or shut-off is planned', '', '', 'Step 5: front-opening card (F-05)', 3, 160),
  (1, 'L-03', 'Utility owners told before digging', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'At least 48 h before', 'SS-12', 'A cut is planned', '', '', 'Step 5: front-opening card (F-05)', 3, 170),
  (1, 'L-04', 'Decide on a front-opening card', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 working days', '', 'The card is submitted', 'PIU Technical SME', '', 'Step 5: front-opening card (F-05)', 3, 180),
  (1, 'L-05', 'Weekly work-zone check', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Every Monday', '', 'Each open front', 'Contractor Safety Officer, Site Engineer', '', 'Step 5: weekly check', 3, 190),
  (1, 'L-06', 'Surplus soil and C&D waste removed', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '48 h', 'SS-23', 'The soil is dug', 'Contractor', '', 'Step 5: works forms', 3, 200),
  (1, 'L-07', 'Accident reported', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '24 h', 'SS-19', 'The accident', 'Contractor', 'Site Engineer', 'Step 5: incident report (F-09)', 3, 210),
  (1, 'L-08', 'Accident investigated', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 days', 'SS-19', 'The accident', 'Contractor', 'PIU Environment Safeguard Expert', 'Step 5: incident report (F-09)', 3, 220),
  (1, 'L-09', 'Decide on a road restoration', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 days', '', 'Curing is done', 'PIU Technical SME', '', 'Step 5: restoration claim (F-03)', 3, 230),
  (1, 'L-10', 'Temporary yards and camps restored', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '30 days', 'SS-25', 'The site is released', 'Contractor', '', 'Step 5: temporary sites (F-16)', 3, 240),
  (1, 'L-11', 'Sewage spill cleaned up', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'To be set by GWMC', 'SS-60', 'The spill', 'Contractor', '', 'The time limit, and Step 5: incident report', 3, 250),
  (1, 'L-12', 'Building damage repaired or settled', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'To be set by GWMC', 'SS-63', 'The claim', 'Contractor', '', 'The time limit, and Step 5', 3, 260),
  (1, 'L-13', 'House connection inspected (F-20)', 'later', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Once per property', '', 'The stretch is commissioned', 'Site Engineer', 'PIU Technical SME', 'Step 8: after commissioning', 3, 270),
  (1, 'X-01', 'Damage and hazards put right', 'elsewhere', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h to 7 days, by kind', 'SS-05', 'An issue is raised', 'Contractor', 'Site Engineer', 'Issues', 3, 280),
  (1, 'X-02', 'Citizen complaints resolved', 'elsewhere', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 days; urgent 24 h', 'SS-28', 'The complaint is received', 'PIU M&E Expert', '', 'Grievances', 3, 290),
  (1, 'X-03', 'Corrective actions closed', 'elsewhere', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'The due date set on each one', '', 'A finding is approved', 'Named by whoever raises it', '', 'Corrective actions', 3, 300)
ON CONFLICT DO NOTHING;
