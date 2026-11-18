-- Material tracking: material received at each package's site store (verified by the AEE), material used (from the
-- daily log), the monthly stock check, and the reconciliation against what verified work should have used.
-- Only adds; nothing existing is changed (one new column on daily_logs, empty by default).

-- the material list of a ULB, with the norm (how much verified work should use) and the wastage allowance
CREATE TABLE IF NOT EXISTS materials (
  id           serial PRIMARY KEY,
  ulb_id       integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  key          text NOT NULL,
  name         text NOT NULL,
  unit         text NOT NULL,
  grp          text NOT NULL DEFAULT 'civil',
  dia_mm       integer,
  basis        text NOT NULL DEFAULT 'none' CHECK (basis IN ('pipe_m', 'manholes', 'ics', 'road_m', 'none')),
  rate         numeric,
  wastage_pct  numeric,
  needs_cert   boolean NOT NULL DEFAULT true,
  active       boolean NOT NULL DEFAULT true,
  sort         integer NOT NULL DEFAULT 0,
  UNIQUE (ulb_id, key)
);

-- when checking starts (daily logs before this date are not counted against stock)
CREATE TABLE IF NOT EXISTS material_settings (
  ulb_id      integer PRIMARY KEY REFERENCES ulbs(id),
  start_date  date,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- deliveries to a package's store (package_id NULL = the project store, when there are no packages)
CREATE TABLE IF NOT EXISTS material_receipts (
  id             bigserial PRIMARY KEY,
  ulb_id         integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  package_id     integer REFERENCES project_packages(id),
  material_id    integer NOT NULL REFERENCES materials(id),
  qty            numeric NOT NULL CHECK (qty > 0),
  rejected_qty   numeric NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  received_on    date NOT NULL,
  supplier       text NOT NULL DEFAULT '',
  invoice_no     text NOT NULL DEFAULT '',
  photos         jsonb NOT NULL DEFAULT '[]'::jsonb,
  cert_files     jsonb NOT NULL DEFAULT '[]'::jsonb,
  cert_ref       text NOT NULL DEFAULT '',
  remark         text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'accepted', 'returned')),
  submitted_by   uuid REFERENCES users(id),
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS material_receipts_ulb ON material_receipts (ulb_id, status);

CREATE TABLE IF NOT EXISTS material_receipt_events (
  id          bigserial PRIMARY KEY,
  receipt_id  bigint NOT NULL REFERENCES material_receipts(id),
  at          timestamptz NOT NULL DEFAULT now(),
  by_user     uuid REFERENCES users(id),
  action      text NOT NULL,
  note        text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS material_receipt_events_r ON material_receipt_events (receipt_id);

-- physical stock checks at a store
CREATE TABLE IF NOT EXISTS material_counts (
  id          bigserial PRIMARY KEY,
  ulb_id      integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  package_id  integer REFERENCES project_packages(id),
  counted_on  date NOT NULL,
  counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  book        jsonb NOT NULL DEFAULT '{}'::jsonb,
  note        text NOT NULL DEFAULT '',
  counted_by  uuid REFERENCES users(id),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS material_counts_ulb ON material_counts (ulb_id, counted_on);

-- material used, per daily log entry ({material id: quantity})
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS materials jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS material_note text NOT NULL DEFAULT '';
