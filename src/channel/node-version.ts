import { nodeProblem } from "../../plugin/shared/helper-exit.ts";

// Import first: older Node can load the bundle but fails later on newer APIs.
const problem = nodeProblem(process.versions.node, "run the command again");
if (problem) {
  process.stdout.write(JSON.stringify({ error: problem }) + "\n");
  process.exit(1);
}
