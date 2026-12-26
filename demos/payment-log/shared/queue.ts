// At-least-once message queue on Redis Streams, used by examples 1, 1b and 2.
// A message that is not acknowledged within VISIBILITY_MS goes to another worker.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Redis } from "ioredis";

export type PaymentEvent = { type: "process" | "cancel"; id: string; amount: number };
type Entries = [messageId: string, fields: string[]][];

const STREAM = "payments";
const GROUP = "workers";
const VISIBILITY_MS = 4000;

export async function consume(handle: (event: PaymentEvent) => Promise<void>) {
  const redis = new Redis("redis://redis");
  const me = randomUUID();
  await redis.xgroup("CREATE", STREAM, GROUP, "0", "MKSTREAM").catch((e: Error) => {
    if (!e.message.includes("BUSYGROUP")) throw e;
  });

  while (true) {
    const [, abandoned] = (await redis.xautoclaim(
      STREAM, GROUP, me, VISIBILITY_MS, "0", "COUNT", 1,
    )) as [string, Entries];
    let entry = abandoned[0];
    if (!entry) {
      const fresh = (await redis.xreadgroup(
        "GROUP", GROUP, me, "COUNT", 1, "BLOCK", 500, "STREAMS", STREAM, ">",
      )) as [string, Entries][] | null;
      entry = fresh?.[0][1][0]!;
    }
    if (!entry) continue;

    const [messageId, fields] = entry;
    const event: PaymentEvent = JSON.parse(fields[1]);
    try {
      await handle(event);
      await redis.xack(STREAM, GROUP, messageId);
    } catch (e) {
      // Not acknowledged, so the queue delivers it again later.
      console.log(`[${event.id}] ${event.type} failed, will be redelivered: ${(e as Error).message}`);
      await sleep(100);
    }
  }
}

export const publish = (redis: Redis, event: PaymentEvent) =>
  redis.xadd(STREAM, "*", "event", JSON.stringify(event));

/** True when every message has been delivered and acknowledged. */
export async function isDrained(redis: Redis) {
  const [group] = (await redis.xinfo("GROUPS", STREAM)) as unknown[][];
  const info = Object.fromEntries(group.flatMap((v, i) => (i % 2 ? [] : [[v, group[i + 1]]])));
  return info.pending === 0 && info.lag === 0;
}
