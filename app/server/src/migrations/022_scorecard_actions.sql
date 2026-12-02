-- 022: reform scorecard and corrective actions. Only adds tables and columns; nothing existing is changed.
--  - reform_weights: each reform's weight in the portfolio compliance index (seeded from the Telangana UCF reform list:
--    R01 8, R02 8, R03 10, R04 8, R05 14, R06 8, R07 7, R08 8, R09 8, R10 8, R11 8, R12 5 = 100%).
--  - indicator_master.weight: the indicator's share within its reform (%); empty = equal shares.
--  - indicator_master.critical: a Not complied result on a critical indicator turns the reform Red.
--  - corrective_actions: one for every Not complied or Partially complied report once the Commissioner approves it;
--    it has an owner, a due date and a severity, is marked done with evidence, and is closed after a check.

CREATE TABLE IF NOT EXISTS reform_weights (
  ulb_id      integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  code        text NOT NULL,
  weight      numeric NOT NULL CHECK (weight >= 0 AND weight <= 100),
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ulb_id, code)
);
INSERT INTO reform_weights (ulb_id, code, weight)
SELECT u.id, w.code, w.weight FROM ulbs u CROSS JOIN (VALUES
  ('R01', 8), ('R02', 8), ('R03', 10), ('R04', 8), ('R05', 14), ('R06', 8),
  ('R07', 7), ('R08', 8), ('R09', 8), ('R10', 8), ('R11', 8), ('R12', 5)) AS w(code, weight)
ON CONFLICT DO NOTHING;

ALTER TABLE indicator_master ADD COLUMN IF NOT EXISTS weight numeric CHECK (weight IS NULL OR (weight >= 0 AND weight <= 100));
ALTER TABLE indicator_master ADD COLUMN IF NOT EXISTS critical boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS corrective_actions (
  id             bigserial PRIMARY KEY,
  ulb_id         integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  source         text NOT NULL CHECK (source IN ('project', 'work')),
  report_id      bigint NOT NULL,
  reform         text NOT NULL,
  indicator      text NOT NULL,            -- indicator code
  indicator_id   bigint,                   -- work indicators: the indicator row (code at a stage)
  stretch_code   text,                     -- work indicators: the stretch
  period         text NOT NULL DEFAULT '', -- project indicators: the period reported
  result         text NOT NULL CHECK (result IN ('partial', 'fail')),
  finding        text NOT NULL DEFAULT '',
  severity       text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  owner_id       uuid REFERENCES users(id),
  due_date       date NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'closed')),
  closure_note   text NOT NULL DEFAULT '',
  closure_files  jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users(id),
  done_at        timestamptz,
  done_by        uuid REFERENCES users(id),
  closed_at      timestamptz,
  closed_by      uuid REFERENCES users(id),
  UNIQUE (source, report_id)
);
CREATE INDEX IF NOT EXISTS corrective_actions_status ON corrective_actions (ulb_id, status, due_date);

-- every step on an action: opened, assigned, changed, done, closed, reopened
CREATE TABLE IF NOT EXISTS action_events (
  id         bigserial PRIMARY KEY,
  action_id  bigint NOT NULL REFERENCES corrective_actions(id),
  kind       text NOT NULL,
  note       text NOT NULL DEFAULT '',
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  by_user    uuid REFERENCES users(id),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS action_events_action ON action_events (action_id, at);
