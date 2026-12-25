// Clients for the outside world. All three examples use these same functions.
// Failures are injected here, so the example code itself stays free of demo tricks.
import { hostname } from "node:os";

export type Verdict = "ok" | "fraud";

async function post<T>(service: string, path: string, body: object, key?: string): Promise<T> {
  const res = await fetch(`http://${service}:3000${path}`, {
    method: "POST",
    headers: { "x-worker": hostname().slice(0, 4), ...(key && { "idempotency-key": key }) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${service} answered ${res.status}`);
  return (await res.json()) as T;
}

export const fraud = {
  check: async (id: string) =>
    (await post<{ verdict: Verdict }>("fraud", "/check", { id })).verdict,
};

export const ledger = {
  withdraw: async (id: string, amount: number, key?: string) => {
    await maybeFail(id, "before withdraw");
    await post("ledger", "/withdraw", { id, amount }, key);
    await maybeFail(id, "after withdraw");
  },
  refund: async (id: string, amount: number, key?: string) => {
    await post("ledger", "/refund", { id, amount }, key);
  },
};

export const notifier = {
  send: async (id: string, message: string, key?: string) => {
    await post("notifier", "/send", { id, message }, key);
  },
};

async function maybeFail(id: string, point: string) {
  const fault = await post<{ kind?: "crash" | "freeze"; ms?: number }>("chaos", "/take", { id, point });
  if (fault.kind === "crash") {
    console.log(`[${id}] CRASH ${point}`);
    process.exit(1);
  }
  if (fault.kind === "freeze") {
    console.log(`[${id}] FREEZE ${point} for ${fault.ms} ms`);
    // Blocks the whole process, timers and heartbeats included, like a long GC pause or a paused VM.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, fault.ms);
    console.log(`[${id}] woke up and carries on, unaware that time has passed`);
  }
}
