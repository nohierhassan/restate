// How the runner talks to each example: through the queue, or through Restate.
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { isDrained, publish } from "../shared/queue.ts";

export interface Target {
  create(id: string): Promise<void>;
  send(type: "process" | "cancel", id: string, amount: number): Promise<void>;
  status(id: string): Promise<string>;
  /** True when nothing is running or waiting to be retried. */
  isIdle(): Promise<boolean>;
}

async function eventually<T>(what: string, action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (e) {
      if (attempt === 300) throw new Error(`gave up waiting for ${what}`, { cause: e });
      if (attempt % 10 === 0) console.log(`still waiting for ${what} (${attempt} s)`);
      await sleep(1000);
    }
  }
}

export async function queueTarget(): Promise<Target> {
  const db = new Pool({ connectionString: "postgres://postgres:demo@postgres/postgres" });
  const redis = new Redis("redis://redis");
  await eventually("Postgres", () => db.query("SELECT 1"));
  // demo.sh starts from an empty database. Example 1 ignores what 2-manual/schema.sql adds.
  for (const file of ["shared/payments.sql", "2-manual/schema.sql"]) {
    await db.query(await readFile(file, "utf8"));
  }
  await eventually("the workers", () => isDrained(redis));
  return {
    create: async (id) => void (await db.query("INSERT INTO payments (id, status) VALUES ($1, 'NEW')", [id])),
    send: async (type, id, amount) => void (await publish(redis, { type, id, amount })),
    status: async (id) => (await db.query("SELECT status FROM payments WHERE id = $1", [id])).rows[0].status,
    isIdle: () => isDrained(redis),
  };
}

export async function restateTarget(): Promise<Target> {
  const post = async (url: string, body?: object) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}: ${await res.text()}`);
    return res.json();
  };
  const ingress = "http://restate:8080/restate";
  const admin = "http://restate:9070";

  await eventually("Restate and its workers", () =>
    post(`${admin}/deployments`, { uri: "http://restate-worker:9080", force: true }),
  );
  return {
    create: async () => {}, // state appears on first use
    send: async (type, id, amount) => void (await post(`${ingress}/send/Payment/${id}/${type}`, { amount })),
    status: async (id) => (await post(`${ingress}/call/Payment/${id}/status`)) as string,
    isIdle: async () => {
      const query = "SELECT id FROM sys_invocation WHERE target_service_name = 'Payment' AND status <> 'completed'";
      const { rows } = (await post(`${admin}/query`, { query })) as { rows: unknown[] };
      return rows.length === 0;
    },
  };
}
