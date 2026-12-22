import { issueIntent, PanelFault } from "./mcp/intent.ts";

const LIMIT = 256_000;
try {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > LIMIT) throw new Error("Oversized action");
  }
  const action = JSON.parse(input);
  if (!(typeof action.payload === "string" && action.payload) && (!action.session || !action.revision || !action.message)) throw new Error("Incomplete action");
  console.log(issueIntent(action));
} catch (error) {
  console.error("Pane submission unavailable");
  process.exitCode = error instanceof PanelFault ? error.exitCode : 1;
}
