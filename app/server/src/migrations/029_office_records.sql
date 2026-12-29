-- 029: the office records kept before works start (Draft 11 forms D-07, D-10, D-13, D-15, D-19):
-- consultations and recommendations, consents and monitoring results, PIU staff / training / manual, design check, O&M checklist.
-- One table: the fields of each kind are listed in shared/src/office.ts. An approved record is never changed: a change is a new version,
-- and the old one is kept as "superseded". Records are never deleted (status "removed", with a reason). Additive only.

CREATE TABLE IF NOT EXISTS office_records (
  id           bigserial PRIMARY KEY,
  ulb_id       integer NOT NULL REFERENCES ulbs(id),
  kind         text NOT NULL,
  key          text NOT NULL DEFAULT '',        -- what there is one of: the quarter, the package, the part handed over
  version      integer NOT NULL DEFAULT 1,
  rev          integer NOT NULL DEFAULT 1,      -- goes up with every save, so two people cannot overwrite each other
  status       text NOT NULL CHECK (status IN ('saved', 'draft', 'submitted', 'returned', 'approved', 'superseded', 'closed', 'removed')),
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_id  bigint REFERENCES office_records(id),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  submitted_by uuid REFERENCES users(id),
  submitted_at timestamptz,
  decided_by   uuid REFERENCES users(id),
  decided_at   timestamptz,
  reason       text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS office_records_kind ON office_records (ulb_id, kind, status);
-- at most one version in preparation and one in force
CREATE UNIQUE INDEX IF NOT EXISTS office_records_open ON office_records (ulb_id, kind, key) WHERE status IN ('draft', 'submitted', 'returned');
CREATE UNIQUE INDEX IF NOT EXISTS office_records_in_force ON office_records (ulb_id, kind, key) WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS office_events (
  id         bigserial PRIMARY KEY,
  ulb_id     integer NOT NULL REFERENCES ulbs(id),
  record_id  bigint NOT NULL REFERENCES office_records(id),
  at         timestamptz NOT NULL DEFAULT now(),
  by_user    uuid REFERENCES users(id),
  action     text NOT NULL,
  note       text NOT NULL DEFAULT '',
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb   -- for a change: the values before it
);
CREATE INDEX IF NOT EXISTS office_events_record ON office_events (record_id, id);

-- The Contractor Safety Officer (027) has a row for every action, so that it never falls back to the Contractor's rights.
INSERT INTO role_permissions (ulb_id, role_key, action, allowed)
  SELECT r.ulb_id, r.key, a, false FROM roles r CROSS JOIN unnest(ARRAY['office.record', 'office.approve']) AS a
  WHERE r.key = 'r_contractor_safety_officer' ON CONFLICT DO NOTHING;
