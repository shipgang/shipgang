import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { relative, resolve, sep } from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";

// dependency-cruiser 18.9 skips TypeScript 7.0; Oxlint's no-cycle misses type and dynamic edges.
const layers = {
  types: ["types"],
  shared: ["shared", "types"],
  config: ["types", "sdk"],
  domain: ["domain", "config", "types", "sdk"],
  platform: ["platform", "sdk"],
  channel: ["channel", "messaging", "domain", "platform", "shared", "contacts", "sdk"],
  messaging: ["messaging", "types", "shared", "platform", "sdk"],
  team: ["team", "platform", "messaging", "types", "sdk"],
  mcp: ["mcp", "live", "platform", "team", "domain", "config", "types", "shared", ".claude-plugin", "sdk"],
  live: ["live", "platform", "sdk"],
  board: ["board", "live", "platform", "shared", "sdk"],
  orca: ["orca", "board", "live", "platform", "shared"],
  entry: ["mcp", "domain", "messaging", "config", "types", "sdk"],
  hooks: ["hooks", "types", "shared", "contacts"],
  tests: ["tests", "hooks", "types"],
  contacts: ["contacts", "types", "shared"],
  connector: ["connector", "contacts", "types"],
  relay: ["relay", "sdk"],
  web: ["web", "board", "live", "platform", "messaging", "channel", "sdk", "shared"],
  hub: ["hub", "web", "board", "channel", "platform", "messaging", "sdk", "shared"],
  sdk: ["sdk"],
};

function layer(path) {
  const file = path.replace(/^plugin\//, "");
  const [root, part] = file.split("/");
  if (root === "src" && (part === "web" || part === "hub")) return part;
  if (file.startsWith("skills/relay-message/scripts/hooks/")) return "hooks";
  if (file.startsWith("test/contacts-example/connector/")) return "connector";
  if (root !== "src") return root;
  if (["index.ts", "watch.ts", "message.ts", "intent.ts", "worker.ts"].includes(part)) return "entry";
  if (part === "config.ts") return "config";
  if (part === "channel" || part === "platform" || part === "messaging" || part === "mcp" || part === "team" || part === "relay" || part === "live" || part === "board") return part;
  return "domain";
}

// The examples import the SDK by its package name; a fresh checkout has no sdk/dist, so read its source.
const resolver = new ResolverFactory({
  alias: { "@shipgang/sdk": [resolve("sdk/src/index.ts")] },
  conditionNames: ["node", "import", "default"],
  extensions: [".ts", ".tsx", ".d.ts", ".js", ".mjs"],
});
const graph = new Map();
function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function check(file) {
  const from = layer(file);
  const edges = new Set();
  graph.set(file, edges);
  const text = readFileSync(file, "utf8");
  const parsed = parseSync(file, text);
  for (const error of parsed.errors) fail(file + ": " + error.message);

  function dependency(node, typeOnly = false) {
    if (!node) return;
    const name = node.type === "TemplateLiteral" && !node.expressions.length ? node.quasis[0].value.cooked : node.value;
    if (typeof name !== "string") return;
    const line = text.slice(0, node.start).split("\n").length;
    const report = (rule) => fail(`${file}:${line}: ${rule}: ${name}`);
    if (from === "types" && !typeOnly) report("contract-runtime");
    if (from === "shared" && !name.startsWith(".")) report("portable-only");
    if (isBuiltin(name)) return;
    // These virtual modules are supplied by the terminal host, not npm.
    if ((from === "hooks" || from === "tests" || from === "contacts" || from === "connector") && name === "claude-code") return;
    if (from === "tests" && name === "claude-code/testing") return;
    if (name.startsWith("@agentclientprotocol/") && ["messaging", "team", "config", "hooks", "tests"].includes(from)) {
      report("no-acp");
    }
    if (name.startsWith("@modelcontextprotocol/") && ["domain", "team", "messaging", "config", "hooks", "tests"].includes(from)) {
      report("no-transport");
    }

    const result = resolver.resolveFileSync(resolve(file), name);
    if (!result.path) return report("unresolved");
    const target = relative(process.cwd(), result.path).split(sep).join("/");
    if (target.split("/").includes("node_modules")) return;
    const to = layer(target);
    if (to === "types" && from !== "types" && !typeOnly) report("contract-runtime");
    if (Object.hasOwn(layers, from) && !layers[from].includes(to)) report(`layer ${from} -> ${to}`);
    edges.add(target);
  }

  new Visitor({
    ImportDeclaration: n => dependency(n.source, n.importKind === "type"),
    ExportNamedDeclaration: n => dependency(n.source, n.exportKind === "type"),
    ExportAllDeclaration: n => dependency(n.source, n.exportKind === "type"),
    ImportExpression: n => dependency(n.source),
    TSImportType: n => dependency(n.source, true),
    TSExternalModuleReference: n => dependency(n.expression),
    CallExpression(n) {
      if (n.callee.name === "require") dependency(n.arguments[0]);
    },
  }).visit(parsed.program);
}

const { ignorePatterns } = JSON.parse(readFileSync(".oxlintrc.json", "utf8"));
// internal is another repository, which only some checkouts have.
const exclude = ["**/node_modules", ".git", "internal", ...ignorePatterns];
for (const file of globSync("**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}", { exclude })) {
  check(file.split(sep).join("/"));
}

const done = new Set();
function visit(file, path) {
  if (done.has(file)) return;
  if (path.includes(file)) return fail("cycle: " + [...path.slice(path.indexOf(file)), file].join(" -> "));
  for (const target of graph.get(file) ?? []) visit(target, [...path, file]);
  done.add(file);
}
for (const file of graph.keys()) visit(file, []);
