-- Reforms: indicator reports for each period, passed along PIU (reports) → PMU (super check) → Commissioner (approves) → PDMC (reviews).
-- Only adds two tables; nothing existing is changed.

CREATE TABLE IF NOT EXISTS reform_reports (
  id            bigserial PRIMARY KEY,
  ulb_id        integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  indicator     text NOT NULL,
  period        text NOT NULL DEFAULT '',
  result        text NOT NULL CHECK (result IN ('pass', 'fail', 'na')),
  achieved      numeric,
  out_of        numeric,
  note          text NOT NULL DEFAULT '',
  files         jsonb NOT NULL DEFAULT '[]'::jsonb,
  status        text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'checked', 'approved', 'reviewed', 'returned')),
  observation   boolean NOT NULL DEFAULT false,
  submitted_by  uuid REFERENCES users(id),
  submitted_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reform_reports_ind ON reform_reports (ulb_id, indicator, period, id DESC);

-- every step taken on a report: submitted, checked, approved, reviewed, or returned (with the reason)
CREATE TABLE IF NOT EXISTS reform_steps (
  id         bigserial PRIMARY KEY,
  report_id  bigint NOT NULL REFERENCES reform_reports(id),
  step       text NOT NULL CHECK (step IN ('submitted', 'checked', 'approved', 'reviewed', 'returned')),
  note       text NOT NULL DEFAULT '',
  by_user    uuid REFERENCES users(id),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reform_steps_report ON reform_steps (report_id, at);
