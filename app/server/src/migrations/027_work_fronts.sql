-- 027: before digging (Draft 11: FR-001, F-01, F-05, F-06).
--  - work_fronts: a group of work stretches in one ward that is opened together; front_stretches: which stretches it holds
--    (a stretch is in at most one live front; a removed line stays for the history);
--  - designated_sites: where surplus soil and debris may be taken;
--  - front_records: the baseline survey and the pre-start card of a front, and the utility clearance of a ward and package,
--    each in versions (a new version replaces the accepted one only when it is accepted itself);
--  - front_events: every step taken;
--  - the role Contractor Safety Officer in every ULB. Only adds tables and rows.

CREATE TABLE IF NOT EXISTS work_fronts (
  id            serial PRIMARY KEY,
  ulb_id        integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  name          text NOT NULL,
  package_id    integer NOT NULL DEFAULT 0,             -- 0 = no package
  ward          integer NOT NULL,
  planned_start date NOT NULL,
  status        text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'paused', 'cancelled')),
  ask           jsonb,                                  -- a pause or cancellation waiting for the PIU: {to, reason, by, at}
  note          text NOT NULL DEFAULT '',
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_fronts_ulb ON work_fronts (ulb_id, ward);

CREATE TABLE IF NOT EXISTS front_stretches (
  id           bigserial PRIMARY KEY,
  ulb_id       integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  front_id     integer NOT NULL REFERENCES work_fronts(id),
  stretch_code text NOT NULL REFERENCES stretches(code),
  added_at     timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS front_stretches_live ON front_stretches (stretch_code) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS front_stretches_front ON front_stretches (front_id);

CREATE TABLE IF NOT EXISTS designated_sites (
  id           serial PRIMARY KEY,
  ulb_id       integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  name         text NOT NULL,
  location     text NOT NULL DEFAULT '',
  approval_ref text NOT NULL DEFAULT '',
  active       boolean NOT NULL DEFAULT true,
  updated_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS front_records (
  id            bigserial PRIMARY KEY,
  ulb_id        integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  kind          text NOT NULL CHECK (kind IN ('baseline', 'card', 'clearance')),
  front_id      integer REFERENCES work_fronts(id),     -- baseline and card
  ward          integer NOT NULL,                       -- clearance: the ward and package it is for
  package_id    integer NOT NULL DEFAULT 0,
  version       integer NOT NULL DEFAULT 1,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'accepted', 'returned', 'superseded')),
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  stretches     jsonb NOT NULL DEFAULT '[]'::jsonb,     -- the front's stretches and planned start when it was submitted
  planned_start date,
  gps           jsonb,
  authors       jsonb NOT NULL DEFAULT '[]'::jsonb,     -- everyone who filled in or submitted it: none of them may decide it
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  submitted_by  uuid REFERENCES users(id),
  submitted_at  timestamptz,
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  reason        text NOT NULL DEFAULT '',
  superseded_at timestamptz,
  CHECK ((kind = 'clearance') = (front_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS front_records_version ON front_records (front_id, kind, version) WHERE front_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS front_records_clearance ON front_records (ulb_id, ward, package_id, version) WHERE front_id IS NULL;

CREATE TABLE IF NOT EXISTS front_events (
  id        bigserial PRIMARY KEY,
  ulb_id    integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  front_id  integer REFERENCES work_fronts(id),
  record_id bigint REFERENCES front_records(id),
  kind      text NOT NULL,
  note      text NOT NULL DEFAULT '',
  by_user   uuid NOT NULL REFERENCES users(id),
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS front_events_front ON front_events (front_id, at DESC);

-- Contractor Safety Officer: a role in every ULB, based on the Contractor but limited to reporting issues and uploading files.
-- Every action gets a row, because an action without one follows the base role. No login is made.
INSERT INTO roles (ulb_id, key, label, base_role, builtin, active, sort)
  SELECT id, 'r_contractor_safety_officer', 'Contractor Safety Officer', 'contractor', false, true, 100 FROM ulbs ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (ulb_id, role_key, action, allowed)
  SELECT u.id, 'r_contractor_safety_officer', a, a IN ('issue.report', 'files.upload') FROM ulbs u CROSS JOIN unnest(ARRAY[
    'stretch.create', 'status.update', 'restoration.approve', 'override', 'front.record', 'front.submit',
    'front.decide', 'compliance.record', 'compliance.verify', 'compliance.verify_own', 'compliance.list', 'project.submit',
    'project.verify', 'project.settings', 'project.plan', 'project.progress', 'daily.submit', 'daily.verify',
    'materials.receive', 'materials.verify', 'materials.settings', 'reform.report', 'reform.check', 'reform.approve',
    'reform.review', 'reform.masters', 'stage.set', 'action.manage', 'issue.report', 'issue.resolve',
    'issue.assign', 'issue.delete', 'grievance.view', 'grievance.mobile', 'grievance.act', 'grievance.assign',
    'utility.mark', 'utility.import', 'files.upload', 'admin.users', 'admin.roles', 'admin.settings',
    'admin.audit'
  ]) AS a
  WHERE NOT EXISTS (SELECT 1 FROM role_permissions p WHERE p.ulb_id = u.id AND p.role_key = 'r_contractor_safety_officer');
