import { nodeProblem } from "../../plugin/shared/helper-exit.ts";

// Import first to fail before newer APIs run. An uncaught throw can print bundled source.
const problem = nodeProblem(process.versions.node);
if (problem) {
  console.error("[shipgang] " + problem);
  process.exit(1);
}
