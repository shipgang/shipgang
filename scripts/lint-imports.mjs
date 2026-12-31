import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { relative, resolve, sep } from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { ResolverFactory } from "oxc-resolver";

// dependency-cruiser 18.9 skips TypeScript 7.0; Oxlint's no-cycle misses type and dynamic edges.
const layers = {
  types: ["types"],
  shared: ["shared", "types"],
  config: ["types"],
  domain: ["domain", "config", "types"],
  platform: ["platform"],
  channel: ["channel", "messaging", "domain", "platform", "shared", "contacts"],
  messaging: ["messaging", "types", "shared", "platform"],
  team: ["team", "platform", "messaging", "types"],
  // The manifest's engines range is the one source for the oldest supported Claude Code.
  mcp: ["mcp", "platform", "team", "domain", "config", "types", "shared", ".claude-plugin"],
  entry: ["mcp", "domain", "messaging", "config", "types"],
  hooks: ["hooks", "types", "shared", "contacts"],
  tests: ["tests", "hooks", "types"],
  // Messages between machines, in the same plugin: the hooks call it, and it never reaches back into them.
  contacts: ["contacts", "types", "shared"],
  // The example connector the contacts tests load: a plugin of its own, which depends on this one.
  connector: ["connector", "contacts", "types"],
};

function layer(path) {
  const file = path.replace(/^plugin\//, "");
  const [root, part] = file.split("/");
  if (file.startsWith("skills/relay-message/scripts/hooks/")) return "hooks";
  if (file.startsWith("test/contacts-example/connector/")) return "connector";
  if (root !== "src") return root;
  if (["index.ts", "watch.ts", "message.ts", "intent.ts", "worker.ts"].includes(part)) return "entry";
  if (part === "config.ts") return "config";
  if (part === "channel" || part === "platform" || part === "messaging" || part === "mcp" || part === "team") return part;
  return "domain";
}

const resolver = new ResolverFactory({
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
const exclude = ["**/node_modules", ".git", ...ignorePatterns];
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
