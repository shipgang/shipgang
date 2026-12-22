import { randomUUID } from "node:crypto";
import { REPORT_LIMIT, saveReport } from "./report.ts";

try {
  let answer = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    answer += chunk;
    if (answer.length > REPORT_LIMIT) throw new Error("Oversized report");
  }
  const instance = randomUUID();
  saveReport(instance, answer);
  console.log(instance);
} catch {
  console.error("Report unavailable");
  process.exitCode = 1;
}
