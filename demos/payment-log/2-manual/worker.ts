// Example 2: the same payment flow, made correct by hand.
// The business logic is still in here, wrapped in leases, fencing, journaling and extra states.
import { Pool } from "pg";
import { fraud, ledger, notifier } from "../shared/clients.ts";
import { consume, type PaymentEvent } from "../shared/queue.ts";
import { findStep, runStep } from "./journal.ts";
import { setStatus, withLease } from "./lease.ts";

const db = new Pool({ connectionString: "postgres://postgres:demo@postgres/postgres" });

// PROCESSING and CANCELLING exist only so that a retry, or the other handler, can tell
// "in progress, possibly crashed" from "finished". The final status must be written last.
const processPayment = ({ id, amount }: PaymentEvent) =>
  withLease(db, id, async (lease) => {
    if (lease.status !== "NEW" && lease.status !== "PROCESSING") return;
    await setStatus(db, lease, "PROCESSING");

    const verdict = await runStep(db, lease, "fraud-check", () => fraud.check(id));
    if (verdict === "ok") {
      await runStep(db, lease, "withdraw", (key) => ledger.withdraw(id, amount, key));
    }
    const status = verdict === "ok" ? "APPROVED" : "BLOCKED";
    await runStep(db, lease, "notify", (key) => notifier.send(id, status, key));
    await setStatus(db, lease, status);
  });

const cancelPayment = ({ id, amount }: PaymentEvent) =>
  withLease(db, id, async (lease) => {
    if (lease.status === "BLOCKED" || lease.status === "CANCELLED") return;
    // The lease was free but processing never finished: its worker died. Whether money has moved
    // is unknown, so wait until a redelivery has completed it.
    if (lease.status === "PROCESSING") throw new Error("payment is half processed");
    await setStatus(db, lease, "CANCELLING");

    if (await findStep(db, id, "withdraw")) {
      await runStep(db, lease, "refund", (key) => ledger.refund(id, amount, key));
    }
    await runStep(db, lease, "notify-cancel", (key) => notifier.send(id, "CANCELLED", key));
    await setStatus(db, lease, "CANCELLED");
  });

await consume((event) => (event.type === "process" ? processPayment(event) : cancelPayment(event)));
