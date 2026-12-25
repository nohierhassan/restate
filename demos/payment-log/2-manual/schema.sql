-- What example 2 needs on top of the plain payments table.
ALTER TABLE payments
  ADD COLUMN epoch       bigint      NOT NULL DEFAULT 0,             -- fencing token
  ADD COLUMN lease_until timestamptz NOT NULL DEFAULT '-infinity';   -- per-payment lock

-- The step journal: which steps of a payment are done, and what they returned.
CREATE TABLE payment_steps (
  payment_id text NOT NULL REFERENCES payments (id),
  step       text NOT NULL,
  result     jsonb,
  PRIMARY KEY (payment_id, step)
);
