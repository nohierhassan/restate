// Example 1b: example 1 plus an idempotency key on every outside call. Each call is now safe to repeat.
import { Pool } from "pg";
import { fraud, ledger, notifier } from "../shared/clients.ts";
import { consume, type PaymentEvent } from "../shared/queue.ts";

const db = new Pool({ connectionString: "postgres://postgres:demo@postgres/postgres" });

const getStatus = async (id: string) =>
  (await db.query("SELECT status FROM payments WHERE id = $1", [id])).rows[0].status;
const setStatus = (id: string, status: string) =>
  db.query("UPDATE payments SET status = $2 WHERE id = $1", [id, status]);

async function processPayment({ id, amount }: PaymentEvent) {
  if ((await getStatus(id)) !== "NEW") return; // already handled

  const verdict = await fraud.check(id);
  if (verdict === "ok") await ledger.withdraw(id, amount, `${id}/withdraw`);
  const status = verdict === "ok" ? "APPROVED" : "BLOCKED";
  await setStatus(id, status);
  await notifier.send(id, status, `${id}/notify`);
}

async function cancelPayment({ id, amount }: PaymentEvent) {
  const status = await getStatus(id);
  if (status === "BLOCKED" || status === "CANCELLED") return;

  if (status === "APPROVED") await ledger.refund(id, amount, `${id}/refund`);
  await setStatus(id, "CANCELLED");
  await notifier.send(id, "CANCELLED", `${id}/notify-cancel`);
}

await consume((event) => (event.type === "process" ? processPayment(event) : cancelPayment(event)));
