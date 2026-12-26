// Runs every scenario against one example, prints what happens live, then checks the outcome.
import { setTimeout as sleep } from "node:timers/promises";
import { scenarios, type Scenario } from "./scenarios.ts";
import { queueTarget, restateTarget } from "./targets.ts";

const OPENING_BALANCE = 100;
const AMOUNT = 30;
const TIMEOUT_MS = 60_000;

const paint = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const [red, green, yellow, bold, dim] = [31, 32, 33, 1, 2].map(paint);

const name = process.argv[2];
if (!["naive", "keys", "manual", "restate"].includes(name)) throw new Error("usage: naive | keys | manual | restate");
const target = await (name === "restate" ? restateTarget() : queueTarget());

type Event = { at: number; text: string };
const service = async (host: string, path: string, body?: object) => {
  const init = body && { method: "POST", body: JSON.stringify(body) };
  const res = await fetch(`http://${host}:3000${path}`, init);
  if (!res.ok) throw new Error(`${host}${path} answered ${res.status}`);
  return (await res.json()) as { events: Event[]; balance: number };
};
const history = async (id: string) =>
  (await Promise.all(["fraud", "ledger", "notifier", "chaos"].map((host) => service(host, `/${id}`))))
    .flatMap((s) => s.events)
    .sort((a, b) => a.at - b.at);

/** The promises we make to the customer. Returns the broken ones. */
function violations(scenario: Scenario, status: string, balance: number, events: Event[]) {
  const broken: string[] = [];
  const expected = status === "APPROVED" ? OPENING_BALANCE - AMOUNT : OPENING_BALANCE;
  if (balance !== expected) broken.push(`status is ${status}, so the balance should be ${expected}, but it is ${balance}`);
  if (scenario.cancelAfterMs && status !== "CANCELLED") broken.push(`customer cancelled, but the payment ended as ${status}`);
  const told = events.filter((e) => e.text.includes(`told the customer "${status}"`)).length;
  if (told !== 1) broken.push(`customer was told "${status}" ${told} times instead of once`);
  return broken;
}

async function run(scenario: Scenario, id: string) {
  await Promise.all([
    service("fraud", "/script", { id, script: scenario.fraud }),
    service("notifier", "/script", { id, script: scenario.notifier }),
    service("chaos", "/script", { id, script: scenario.chaos }),
  ]);
  await target.create(id);

  const start = Date.now();
  // A frozen worker acts again after it wakes up, so the scenario is not over before that.
  const earliestEnd = start + 2500 + Math.max(0, ...(scenario.chaos ?? []).map((f) => f.ms ?? 0));
  await target.send("process", id, AMOUNT);
  if (scenario.cancelAfterMs) {
    await sleep(scenario.cancelAfterMs);
    console.log(dim(`  ${((Date.now() - start) / 1000).toFixed(1).padStart(5)}s  customer: sends CANCEL`));
    await target.send("cancel", id, AMOUNT);
  }

  const printed = new Set<string>();
  const show = async () => {
    const events = await history(id);
    for (const { at, text } of events) {
      const line = `  ${((at - start) / 1000).toFixed(1).padStart(5)}s  ${text}`;
      if (printed.has(line)) continue;
      printed.add(line);
      console.log(text.startsWith("chaos") || text.includes("DOWN") ? yellow(line) : dim(line));
    }
    return events;
  };
  while (Date.now() < earliestEnd || !(await target.isIdle())) {
    if (Date.now() - start > TIMEOUT_MS) throw new Error(`${id} did not finish in time`);
    await show();
    await sleep(250);
  }
  await sleep(500);
  const events = await show();
  const { balance } = await service("ledger", `/${id}`);
  const status = await target.status(id);
  console.log(`  result: status ${status}, balance ${balance}`);
  return violations(scenario, status, balance, events);
}

console.log(bold(`\n=== ${name} ===`) + dim(`  account starts at ${OPENING_BALANCE}, each payment is ${AMOUNT}`));
const batch = Date.now().toString(36);
const summary: string[] = [];
let failures = 0;
for (const [i, scenario] of scenarios.entries()) {
  console.log(bold(`\n${i + 1}. ${scenario.title}`));
  const broken = await run(scenario, `${name}-${batch}-${i + 1}`);
  for (const b of broken) console.log(red(`  BROKEN: ${b}`));
  if (!broken.length) console.log(green("  OK"));
  if (broken.length) failures++;
  summary.push(`  ${broken.length ? red("BROKEN") : green("OK    ")}  ${scenario.title}`);
}
console.log(bold(`\n${name}: ${scenarios.length - failures} of ${scenarios.length} correct`));
console.log(summary.join("\n") + "\n");

// The naive examples are supposed to break. The other two are not.
process.exit(["manual", "restate"].includes(name) && failures ? 1 : 0);
