import { nodeProblem } from "../../plugin/shared/helper-exit.ts";

// The live helper imports this first. Other CLIs run it directly, and on older Node it would fail later with a
// connection error that points at the wrong cause.
const problem = nodeProblem(process.versions.node, "run the command again");
if (problem) {
  process.stdout.write(JSON.stringify({ error: problem }) + "\n");
  process.exit(1);
}
