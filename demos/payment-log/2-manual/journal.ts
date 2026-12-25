// Remembers finished steps, so that a retry skips them and sees the same results.
import type { Pool } from "pg";
import { LeaseLostError, type Lease } from "./lease.ts";

export async function findStep(db: Pool, id: string, step: string) {
  const { rows } = await db.query(
    "SELECT result FROM payment_steps WHERE payment_id = $1 AND step = $2",
    [id, step],
  );
  return rows[0] as { result: unknown } | undefined;
}

/** Runs `action` unless it already ran. It gets a stable idempotency key for the crash-before-insert gap. */
export async function runStep<T>(
  db: Pool,
  lease: Lease,
  step: string,
  action: (key: string) => Promise<T>,
): Promise<T> {
  const done = await findStep(db, lease.id, step);
  if (done) return done.result as T;

  const result = await action(`${lease.id}/${step}`);

  // FOR SHARE makes the epoch check and the insert one atomic decision against a takeover.
  const { rowCount } = await db.query(
    `INSERT INTO payment_steps (payment_id, step, result)
     SELECT id, $3, $4 FROM payments WHERE id = $1 AND epoch = $2 FOR SHARE`,
    [lease.id, lease.epoch, step, JSON.stringify(result ?? null)],
  );
  if (!rowCount) throw new LeaseLostError(lease);
  return result;
}
