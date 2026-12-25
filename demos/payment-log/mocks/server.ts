// The outside world: one small HTTP server that plays fraud, ledger, notifier or chaos.
// Every call is recorded, so the runner can show what really happened to a payment.
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

type Body = { id: string; amount?: number; message?: string; point?: string; script?: unknown[] };
type Reply = { status?: number; body?: unknown };

const OPENING_BALANCE = 100;
const events = new Map<string, { at: number; text: string }[]>();
const scripts = new Map<string, unknown[]>(); // per payment: what to do on the next calls
const balances = new Map<string, number>();
const seenKeys = new Set<string>();

const record = (id: string, worker: string, text: string) => {
  const list = events.get(id) ?? [];
  list.push({ at: Date.now(), text: `${text}  (worker ${worker})` });
  events.set(id, list);
};

const balance = (id: string) => balances.get(id) ?? OPENING_BALANCE;

function moveMoney(verb: string, sign: number) {
  return ({ id, amount = 0 }: Body, worker: string, key?: string): Reply => {
    if (key && seenKeys.has(key)) {
      record(id, worker, `ledger: ${verb} ${amount} again, same idempotency key, ignored`);
      return {};
    }
    if (key) seenKeys.add(key);
    balances.set(id, balance(id) + sign * amount);
    record(id, worker, `ledger: ${verb} ${amount}, balance is now ${balance(id)}`);
    return {};
  };
}

type Route = (body: Body, worker: string, key?: string) => Reply | Promise<Reply>;
const services: Record<string, Record<string, Route>> = {
  fraud: {
    "/check": async ({ id }, worker) => {
      await sleep(1000); // models are slow, which leaves room for a race
      const verdict = scripts.get(id)?.shift() ?? "ok";
      record(id, worker, `fraud: verdict is "${verdict}"`);
      return { body: { verdict } };
    },
  },
  ledger: {
    "/withdraw": moveMoney("withdraw", -1),
    "/refund": moveMoney("refund", +1),
  },
  notifier: {
    "/send": ({ id, message }, worker, key) => {
      if (scripts.get(id)?.shift() === "fail") {
        record(id, worker, "notifier: DOWN, returned 503");
        return { status: 503 };
      }
      if (key && seenKeys.has(key)) return {};
      if (key) seenKeys.add(key);
      record(id, worker, `notifier: told the customer "${message}"`);
      return {};
    },
  },
  chaos: {
    // Workers ask "should something go wrong here?". Each fault fires once.
    "/take": ({ id, point }, worker) => {
      const faults = (scripts.get(id) ?? []) as { point: string; kind: string }[];
      const index = faults.findIndex((f) => f.point === point);
      if (index < 0) return { body: {} };
      const [fault] = faults.splice(index, 1);
      record(id, worker, `chaos: worker ${fault.kind === "crash" ? "CRASHED" : "FROZE"} ${point}`);
      return { body: fault };
    },
  },
};

const routes = services[process.env.SERVICE!];

createServer(async (req, res) => {
  const reply = ({ status = 200, body = {} }: Reply) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

  if (req.method === "GET") {
    const id = req.url!.slice(1);
    return reply({ body: { events: events.get(id) ?? [], balance: balance(id) } });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body: Body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url === "/script") {
    scripts.set(body.id, body.script ?? []);
    return reply({});
  }
  const route = routes[req.url!];
  if (!route) return reply({ status: 404 });
  reply(await route(body, String(req.headers["x-worker"]), req.headers["idempotency-key"] as string));
}).listen(3000);
