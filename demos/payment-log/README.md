# Payment demo: why Restate

The same payment flow, built four times, put through the same failures. It follows the example in
[Every System is a Log](https://restate.dev/blog/every-system-is-a-log-avoiding-coordination-in-distributed-applications).

**The flow:** check for fraud, withdraw 30 from an account of 100, save the status, tell the customer.
The customer can cancel at any time.

To step through each failure without running anything, open `walkthrough.html` in a browser.

## Run it

You need Docker with Compose, and bash. Node.js is not needed.

```bash
./demo.sh naive      # 1. simple code, breaks in 5 of 6 scenarios
./demo.sh keys       # 1b. the same code plus idempotency keys, still breaks in 3 of 6
./demo.sh manual     # 2. fixed by hand
./demo.sh restate    # 3. fixed by Restate
./demo.sh all        # all of them, then the line counts
./demo.sh down       # clean up
```

Each run takes under a minute, plus image downloads the first time. After example 3, open
<http://localhost:9070> to see each payment's journal. If the ports are taken, set `RESTATE_INGRESS_PORT`
and `RESTATE_UI_PORT`.

## Results

| Scenario | 1. Naive | 1b. Naive + keys | 2. Manual | 3. Restate |
|---|---|---|---|---|
| Nothing fails | OK | OK | OK | OK |
| Worker crashes after taking the money | **Charged twice** | OK | OK | OK |
| Worker freezes for 8 s | **Charged and told twice** | OK | OK | OK |
| Notification service is down | **Customer never told** | **Customer never told** | OK | OK |
| Crash, then the fraud model changes its mind | **Blocked, but charged** | **Blocked, but charged** | OK | OK |
| Customer cancels mid-payment | **Told "cancelled", then charged** | **Told "cancelled", then charged** | OK | OK |
| **Lines of code** | 24 | 24 | **106** | 27 |
| **Also needs** | Redis queue, Postgres | Redis queue, Postgres | Redis queue, Postgres, 2 extra columns, 1 extra table | Restate |

Lines exclude blanks and comments (`./demo.sh loc`). Examples 1, 1b and 2 also share a 44-line queue consumer.

**An idempotency key makes one call safe to repeat.** That is enough for the crash and the freeze. The other three
failures are not about a repeated call: they need the retry to continue where it stopped, to see the same fraud
answer, and to be the only one working on the payment.

## What each problem costs

| Problem | By hand (example 2) | With Restate (example 3) |
|---|---|---|
| Retry repeats finished steps | Step table, `journal.ts` | `ctx.run` |
| Two workers on one payment | Expiring lock with heartbeat, `lease.ts` | One Virtual Object per payment ID |
| A frozen worker wakes up and writes | Fencing token checked on every write | Built in |
| Cancel meets a half-done payment | Extra `PROCESSING` and `CANCELLING` states | Cancel waits its turn |
| Delivery and retries | Redis Streams consumer | Built in |

## Where things run

```mermaid
flowchart LR
    R["runner"] -->|"examples 1, 1b, 2"| Q["Redis queue"] --> W12["2 workers"]
    W12 --> DB[("Postgres")]
    R -->|"example 3"| RS["Restate"] --> W3["2 workers"]
    W12 --> M["fraud, ledger, notifier"]
    W3 --> M
```

- **`1-naive/`, `1b-naive-with-keys/`, `2-manual/`, `3-restate/`**: the examples.
- **`shared/`**: clients for the outside services, and the queue for examples 1, 1b and 2.
- **`mocks/`**: fraud, ledger, notifier, and `chaos`, which decides when a worker crashes or freezes.
- **`runner/`**: sends the payments, prints what happens, checks the result.

Crashes are real: the worker process exits and Docker restarts it. All examples get the same failures,
injected in `shared/clients.ts` and the mocks, so the example code contains no demo tricks.

## Read the results fairly

- **Restate does not remove idempotency keys.** If a worker dies after the ledger call but before the result
  is recorded, the call is repeated. Examples 1b, 2 and 3 all send a key, and the ledger ignores the repeat.
- **Example 2 is not finished.** It has no dead-letter queue, no clean-up of old steps and no view of what is stuck.
- **Timeouts are short** so that you do not wait. Restate's own defaults are in minutes.
- **Restate runs as a single node here.** This demo does not test losing the Restate server itself.
