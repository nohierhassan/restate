// A per-payment lock that expires, plus a fencing token.
// Expiry is needed because the holder may be dead. The token is needed because it may only be slow:
// it can wake up after the lock has moved on, and must not be able to write any more.
import type { Pool } from "pg";

const LEASE = "3 seconds";
const HEARTBEAT_MS = 1000;

export type Lease = { id: string; epoch: string; status: string };

export class LeaseLostError extends Error {
  constructor({ id, epoch }: Lease) {
    super(`fenced off: epoch ${epoch} of ${id} is no longer current`);
  }
}

export async function withLease(db: Pool, id: string, work: (lease: Lease) => Promise<void>) {
  const { rows } = await db.query<Lease>(
    `UPDATE payments SET epoch = epoch + 1, lease_until = now() + $2::interval
     WHERE id = $1 AND lease_until < now()
     RETURNING id, epoch, status`,
    [id, LEASE],
  );
  if (!rows[0]) throw new Error("another worker holds the lease");
  const lease = rows[0];

  const heartbeat = setInterval(() => {
    db.query(
      "UPDATE payments SET lease_until = now() + $3::interval WHERE id = $1 AND epoch = $2",
      [id, lease.epoch, LEASE],
    ).catch((e) => console.log(`[${id}] heartbeat failed: ${e.message}`));
  }, HEARTBEAT_MS);

  try {
    await work(lease);
  } finally {
    clearInterval(heartbeat);
    // Matches nothing if somebody else has taken over.
    await db.query(
      "UPDATE payments SET lease_until = '-infinity' WHERE id = $1 AND epoch = $2",
      [id, lease.epoch],
    );
  }
}

export async function setStatus(db: Pool, lease: Lease, status: string) {
  const { rowCount } = await db.query(
    "UPDATE payments SET status = $3 WHERE id = $1 AND epoch = $2",
    [lease.id, lease.epoch, status],
  );
  if (!rowCount) throw new LeaseLostError(lease);
}
