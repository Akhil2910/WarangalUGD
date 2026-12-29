-- 030: weekly work-zone check and night check (Draft 11 F-12), issues with time limits (F-04), incidents (F-09). Additive only.
-- Issues raised before this keep flow 1: their due dates, states and rules do not change.

ALTER TABLE issues ADD COLUMN IF NOT EXISTS flow smallint NOT NULL DEFAULT 1;       -- 2 = time limit by kind, fixed then confirmed
ALTER TABLE issues ADD COLUMN IF NOT EXISTS due_at timestamptz;                     -- the limit to the minute (flow 2); null = no limit set
ALTER TABLE issues ADD COLUMN IF NOT EXISTS due_hours integer;                      -- the hours it was given when raised; 0 = at once
ALTER TABLE issues ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT '';        -- 'check' | 'card' when the app raised it
ALTER TABLE issues ADD COLUMN IF NOT EXISTS origin_ref text NOT NULL DEFAULT '';    -- what it is about, so that it is raised once while open
ALTER TABLE issues ADD COLUMN IF NOT EXISTS front_id integer REFERENCES work_fronts(id);
ALTER TABLE issues ADD COLUMN IF NOT EXISTS spot_note text NOT NULL DEFAULT '';
ALTER TABLE issues ADD COLUMN IF NOT EXISTS baseline_id bigint REFERENCES front_records(id);
ALTER TABLE issues ADD COLUMN IF NOT EXISTS finding text NOT NULL DEFAULT '';
ALTER TABLE issues ADD COLUMN IF NOT EXISTS fixed_at timestamptz;                   -- when the contractor marked it fixed; counts once confirmed
ALTER TABLE issues ADD COLUMN IF NOT EXISTS fixed_by uuid REFERENCES users(id);
ALTER TABLE issues ADD COLUMN IF NOT EXISTS fix_note text NOT NULL DEFAULT '';
ALTER TABLE issues ADD COLUMN IF NOT EXISTS fix_photos jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS void_reason text NOT NULL DEFAULT '';
ALTER TABLE issues ADD COLUMN IF NOT EXISTS extensions jsonb NOT NULL DEFAULT '[]'::jsonb; -- [{from, to, reason, by, at}]
CREATE UNIQUE INDEX IF NOT EXISTS issues_origin_open ON issues (ulb_id, origin, origin_ref) WHERE origin <> '' AND status <> 'resolved';

CREATE TABLE IF NOT EXISTS front_checks (
  id           bigserial PRIMARY KEY,
  ulb_id       integer NOT NULL REFERENCES ulbs(id),
  front_id     integer NOT NULL REFERENCES work_fronts(id),
  night        boolean NOT NULL DEFAULT false,
  week         date NOT NULL,                            -- the Monday of its week, India
  checked_at   timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL CHECK (status IN ('submitted', 'returned', 'confirmed')),
  data         jsonb NOT NULL,                           -- shared/src/safety.ts, CheckData
  stretches    jsonb NOT NULL DEFAULT '[]'::jsonb,       -- the work stretches open at the time
  deep         boolean NOT NULL DEFAULT false,           -- a deep trench was open according to the app
  gps          jsonb,
  distance_m   integer,                                  -- from the nearest stretch of the front; null = no location
  rev          integer NOT NULL DEFAULT 1,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  submitted_by uuid NOT NULL REFERENCES users(id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by   uuid REFERENCES users(id),
  decided_at   timestamptz,
  reason       text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS front_checks_week ON front_checks (front_id, week) WHERE NOT night;
CREATE INDEX IF NOT EXISTS front_checks_at ON front_checks (ulb_id, checked_at);

CREATE TABLE IF NOT EXISTS front_check_events (
  id        bigserial PRIMARY KEY,
  ulb_id    integer NOT NULL REFERENCES ulbs(id),
  check_id  bigint NOT NULL REFERENCES front_checks(id),
  at        timestamptz NOT NULL DEFAULT now(),
  by_user   uuid REFERENCES users(id),
  kind      text NOT NULL,                               -- submitted | returned | confirmed
  note      text NOT NULL DEFAULT '',
  data      jsonb                                        -- for a second submission: the answers before it
);
CREATE INDEX IF NOT EXISTS front_check_events_check ON front_check_events (check_id, id);

CREATE TABLE IF NOT EXISTS incidents (
  id                  bigserial PRIMARY KEY,
  ulb_id              integer NOT NULL REFERENCES ulbs(id),
  code                text NOT NULL UNIQUE,              -- INC-0001; restricted cases RC-0001
  restricted          boolean NOT NULL DEFAULT false,
  type                text NOT NULL,
  person_type         text NOT NULL CHECK (person_type IN ('worker', 'public', 'none')),
  severity            text NOT NULL CHECK (severity IN ('none', 'minor', 'serious', 'disability', 'death')),
  serious             boolean NOT NULL,
  sewer_death         boolean NOT NULL DEFAULT false,
  occurred_at         timestamptz NOT NULL,
  stretch_code        text REFERENCES stretches(code),
  place               text NOT NULL DEFAULT '',
  ward                integer,
  admin_zone          text NOT NULL DEFAULT '',
  description         text NOT NULL,
  immediate_action    text NOT NULL,
  photos              jsonb NOT NULL DEFAULT '[]'::jsonb,
  spill_cleaned_at    timestamptz,
  status              text NOT NULL CHECK (status IN ('reported', 'returned', 'confirmed', 'investigated', 'signed', 'closed')),
  reported_at         timestamptz NOT NULL DEFAULT now(),
  reported_by         uuid NOT NULL REFERENCES users(id),
  confirmed_at        timestamptz,
  confirmed_by        uuid REFERENCES users(id),
  reason              text NOT NULL DEFAULT '',          -- why it was sent back
  police_at           timestamptz,
  labour_dept_at      timestamptz,
  kfw_notified_at     timestamptz,
  root_cause          text NOT NULL DEFAULT '',
  case_actions        text NOT NULL DEFAULT '',          -- restricted cases: what was decided, kept inside the case
  investigation_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  completed_at        timestamptz,
  completed_by        uuid REFERENCES users(id),
  piu_signed_at       timestamptz,
  piu_signed_by       uuid REFERENCES users(id),
  tufidc_signed_at    timestamptz,
  tufidc_signed_by    uuid REFERENCES users(id),
  compensation_amount numeric,
  compensation_paid_on date,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS incidents_status ON incidents (ulb_id, status, occurred_at);

CREATE TABLE IF NOT EXISTS incident_events (
  id          bigserial PRIMARY KEY,
  ulb_id      integer NOT NULL REFERENCES ulbs(id),
  incident_id bigint NOT NULL REFERENCES incidents(id),
  at          timestamptz NOT NULL DEFAULT now(),
  by_user     uuid REFERENCES users(id),
  kind        text NOT NULL,                             -- reported, returned, confirmed, …; "opened" for every opening of a restricted case
  note        text NOT NULL DEFAULT '',
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS incident_events_incident ON incident_events (incident_id, id);

CREATE TABLE IF NOT EXISTS incident_actions (
  incident_id bigint NOT NULL REFERENCES incidents(id),
  action_id   bigint NOT NULL REFERENCES corrective_actions(id),
  PRIMARY KEY (incident_id, action_id)
);
-- a corrective action can now also come from an incident (the list of allowed sources gets longer; no row changes)
ALTER TABLE corrective_actions DROP CONSTRAINT IF EXISTS corrective_actions_source_check;
ALTER TABLE corrective_actions ADD CONSTRAINT corrective_actions_source_check CHECK (source IN ('project', 'work', 'incident'));

-- a photo or document of a restricted case: it opens only for those who may open the case
ALTER TABLE files ADD COLUMN IF NOT EXISTS restricted_incident bigint REFERENCES incidents(id);

-- The Contractor Safety Officer (027) has a row for every action, so that it never falls back to the Contractor's rights.
INSERT INTO role_permissions (ulb_id, role_key, action, allowed)
  SELECT r.ulb_id, r.key, a, a IN ('issue.fix', 'check.record', 'incident.report')
  FROM roles r CROSS JOIN unnest(ARRAY['issue.fix', 'issue.extend', 'issue.void', 'check.record', 'check.confirm', 'check.night', 'incident.report', 'incident.confirm', 'incident.investigate', 'incident.signoff']) AS a
  WHERE r.key = 'r_contractor_safety_officer' ON CONFLICT DO NOTHING;
