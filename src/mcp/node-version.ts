import { nodeProblem } from "../../plugin/shared/helper-exit.ts";

// The server entry imports this first, so it runs before every other module in the bundle: older Node loads the
// bundle and fails later, at the first newer API. Exit rather than throw, since an uncaught error prints bundle source.
const problem = nodeProblem(process.versions.node);
if (problem) {
  console.error("[shipgang] " + problem);
  process.exit(1);
}
