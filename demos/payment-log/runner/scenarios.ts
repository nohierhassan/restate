export type Scenario = {
  title: string;
  fraud?: string[]; // verdicts, in order
  notifier?: string[]; // "fail" for each call that should fail
  chaos?: { point: string; kind: "crash" | "freeze"; ms?: number }[];
  cancelAfterMs?: number;
};

const crash = { point: "after withdraw", kind: "crash" } as const;

export const scenarios: Scenario[] = [
  { title: "Good day, nothing fails" },
  { title: "Worker crashes right after taking the money", chaos: [crash] },
  { title: "Notification service is down for two calls", notifier: ["fail", "fail"] },
  { title: "Worker crashes, and the fraud model changes its mind", chaos: [crash], fraud: ["ok", "fraud"] },
  { title: "Customer cancels while the payment is running", cancelAfterMs: 300 },
  {
    title: "Worker freezes for 8 s, longer than anyone waits for it",
    chaos: [{ point: "before withdraw", kind: "freeze", ms: 8000 }],
  },
];
