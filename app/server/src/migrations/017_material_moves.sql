-- Material stock movements: transfers between package stores, write-offs of material damaged or lost in a store,
-- and adjustments of the books to a physical stock check. Each is approved before it changes stock.
-- Only adds; nothing existing is changed.

CREATE TABLE IF NOT EXISTS material_moves (
  id             bigserial PRIMARY KEY,
  ulb_id         integer NOT NULL DEFAULT 1 REFERENCES ulbs(id),
  kind           text NOT NULL CHECK (kind IN ('transfer', 'writeoff', 'adjust')),
  material_id    integer NOT NULL REFERENCES materials(id),
  pkg            integer REFERENCES project_packages(id),   -- the store (for a transfer: where it comes from); NULL = project store
  to_pkg         integer REFERENCES project_packages(id),   -- a transfer's destination
  qty            numeric NOT NULL,                           -- positive; an adjustment may be negative
  cert_qty       numeric NOT NULL DEFAULT 0,                 -- how much of it had a test certificate (set when approved)
  moved_on       date NOT NULL,
  reason         text NOT NULL DEFAULT '',
  photos         jsonb NOT NULL DEFAULT '[]'::jsonb,
  count_id       bigint REFERENCES material_counts(id),
  status         text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'accepted', 'rejected')),
  submitted_by   uuid REFERENCES users(id),
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS material_moves_ulb ON material_moves (ulb_id, status);
