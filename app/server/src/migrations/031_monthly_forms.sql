-- 031: monthly office forms during works (Draft 11 forms D-01, D-02, D-04, D-05, F-21, F-22).
-- The new kinds of office record use the table of 029; their fields are listed in shared/src/office.ts. Additive only:
-- complaints already recorded keep their status and due date, and no confirmation is asked for those already resolved.

-- a harassment grievance of a worker: opened only by the PIU Officer and the PDMC login, every opening logged
ALTER TABLE office_records ADD COLUMN IF NOT EXISTS restricted boolean NOT NULL DEFAULT false;

ALTER TABLE grievances ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'qr';           -- qr | phone | walk_in | portal | letter | app
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS urgent boolean NOT NULL DEFAULT false;        -- due the next day
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS restricted boolean NOT NULL DEFAULT false;    -- harassment: as above
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS confirmed text NOT NULL DEFAULT 'not_asked';  -- not_asked | waiting | yes | unreached
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS confirm_tries integer NOT NULL DEFAULT 0;
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE grievances ADD COLUMN IF NOT EXISTS recorded_by uuid REFERENCES users(id);        -- null: sent by the citizen
ALTER TABLE files ADD COLUMN IF NOT EXISTS restricted_grievance bigint REFERENCES grievances(id);
