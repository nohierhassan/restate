// Example 3: the same payment flow on Restate. One Virtual Object per payment ID.
// Restate keeps the queue, the lock, the step journal and the state in one log.
import * as restate from "@restatedev/restate-sdk";
import { fraud, ledger, notifier } from "../shared/clients.ts";

const payment = restate.object({
  name: "Payment",
  handlers: {
    process: async (ctx: restate.ObjectContext, { amount }: { amount: number }) => {
      const id = ctx.key;
      if (await ctx.get("status")) return; // already handled

      const verdict = await ctx.run("fraud check", () => fraud.check(id));
      if (verdict === "ok") await ctx.run("withdraw", () => ledger.withdraw(id, amount, `${id}/withdraw`));
      const status = verdict === "ok" ? "APPROVED" : "BLOCKED";
      ctx.set("status", status);
      await ctx.run("notify", () => notifier.send(id, status, `${id}/notify`));
    },

    cancel: async (ctx: restate.ObjectContext, { amount }: { amount: number }) => {
      const id = ctx.key;
      const status = await ctx.get<string>("status");
      if (status === "BLOCKED" || status === "CANCELLED") return;

      if (status === "APPROVED") await ctx.run("refund", () => ledger.refund(id, amount, `${id}/refund`));
      ctx.set("status", "CANCELLED");
      await ctx.run("notify", () => notifier.send(id, "CANCELLED", `${id}/notify-cancel`));
    },

    status: restate.handlers.object.shared(async (ctx: restate.ObjectSharedContext) => ctx.get<string>("status")),
  },
  // Give up on a silent worker after 4 s, like the queue in the other examples. The defaults are in minutes.
  options: { inactivityTimeout: 3000, abortTimeout: 1000 },
});

restate.serve({ services: [payment], port: 9080 });
