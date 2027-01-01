import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Runs on every Node the SDK promises. CI has no network here and an empty npm cache, so the install takes only what this checkout holds.
const root = join(import.meta.dirname, "..");
const tsc = join(root, "node_modules/typescript/bin/tsc");
// Not os.tmpdir(): on macOS its path is too long for a socket under a home in it.
const work = mkdtempSync("/tmp/sg-sdk-");
const app = join(work, "app");
const run = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const nodes = [process.execPath, ...process.env.SHIPGANG_NODE_OLDEST ? [process.env.SHIPGANG_NODE_OLDEST] : []];
const runtimes = [...nodes, ...process.env.SHIPGANG_BUN ? [process.env.SHIPGANG_BUN] : []];
const versions = runtimes.map(binary => run(binary, ["--version"], root).trim());
for (const node of nodes) run(node, ["--test", "sdk/test/*.test.ts"], root);

// The README's two examples as a reader runs them: the answer in one process, the question from another, in a home of their own.
async function examples(binary) {
  const home = mkdtempSync("/tmp/sg-");
  const env = { ...process.env, HOME: home };
  const first = execFileSync(binary, ["examples/first.ts"], { cwd: app, env, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "inherit"] }).trim();
  const answer = spawn(binary, ["examples/answer.ts"], { cwd: app, env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      answer.stdout.on("data", chunk => String(chunk).includes("is open") && resolve());
      answer.once("exit", code => reject(new Error("answer.ts stopped with " + code)));
    });
    return [first, execFileSync(binary, ["examples/ask.ts"], { cwd: app, env, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "inherit"] }).trim()];
  } finally {
    answer.kill();
    rmSync(home, { recursive: true, force: true });
  }
}

// Two machines through a real relay, both sides on the runtime, so a runtime that cannot reach the relay fails here.
const FAR_ANSWER = 'import { connect } from "@shipgang/sdk";\nconst gang = await connect({ name: process.env.FAR });\n'
  + 'await gang.receive(q => "far: " + q.text, { machines: true });\nconsole.log("is open");\n';
const FAR_ASK = 'import { connect } from "@shipgang/sdk";\nconst gang = await connect({ name: "far-ask" });\n'
  + 'const far = (await gang.list()).find(c => c.name.startsWith(process.env.FAR + "@"));\n'
  + 'console.log(far ? JSON.stringify(await gang.ask(far.name, "hi")) : "not listed");\nawait gang.close();\n';

async function startRelay() {
  const home = mkdtempSync(join(work, "relay-"));
  const env = { ...process.env, HOME: home };
  const bin = join(app, "node_modules/.bin/shipgang-relay");
  assert.ok(readFileSync(bin).equals(readFileSync(join(root, "plugin/dist/relay.mjs"))), "the installed relay differs from the plugin bundle");
  assert.match(execFileSync("npx", ["--offline", "shipgang-relay", "--help"], { cwd: app, env, encoding: "utf8", timeout: 30_000 }), /Usage:/);
  // Keep the child itself, not an npx wrapper that could leave it behind.
  const relay = spawn(bin, ["--listen", "127.0.0.1", "--port", "0"], { cwd: app, env, stdio: ["ignore", "pipe", "inherit"] });
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("shipgang-relay did not start")), 30_000);
      let output = "";
      relay.stdout.on("data", chunk => {
        output += chunk;
        if (output.includes("/shipgang join")) resolve();
      });
      relay.once("error", reject);
      relay.once("exit", code => reject(new Error("the relay stopped with " + code)));
    });
    return { relay, joinFile: join(home, ".shipgang-machines/join") };
  } catch (error) {
    relay.kill();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Each runtime asks its own answerer: the relay lists a killed one for a while after.
async function machines(binary, joinFile) {
  const env = { ...process.env, FAR: "far-" + runtimes.indexOf(binary) };
  const homes = [mkdtempSync("/tmp/sg-"), mkdtempSync("/tmp/sg-")];
  for (const home of homes) {
    mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700 });
    cpSync(joinFile, join(home, ".shipgang-machines", "join"));
  }
  const answer = spawn(binary, ["far-answer.mts"], { cwd: app, env: { ...env, HOME: homes[0] }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      answer.stdout.on("data", chunk => String(chunk).includes("is open") && resolve());
      answer.once("exit", code => reject(new Error("far-answer.mts stopped with " + code)));
    });
    return execFileSync(binary, ["far-ask.mts"], { cwd: app, env: { ...env, HOME: homes[1] }, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "inherit"] }).trim();
  } finally {
    answer.kill();
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  }
}

let relayProcess;
try {
  const [{ filename, files }] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", work], join(root, "sdk")));
  // A dist file without a source is left from an older build, and would ship to every app that installs the SDK.
  const sources = new Set(readdirSync(join(root, "sdk/src")).map(file => file.replace(/\.ts$/, "")));
  const leftovers = files.map(f => f.path).filter(path => path.startsWith("dist/") && !["dist/relay.mjs", "dist/relay.mjs.LICENSE.txt"].includes(path) && !sources.has(path.slice(5).replace(/\.(d\.ts|js)$/, "")));
  assert.deepEqual(leftovers, [], "the package holds dist files that no file in sdk/src makes");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ private: true, type: "module" }));
  // Packed from the lockfile's install, and only what sdk/package.json declares, so a missing declaration still fails the import.
  const declared = Object.entries(JSON.parse(readFileSync(join(root, "sdk/package.json"), "utf8")).dependencies ?? {});
  const dependencies = declared.map(([dependency, version]) => {
    const [packed] = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work, join(root, "node_modules", dependency)], work));
    assert.equal(packed.version, version, dependency + " in node_modules is not the version the SDK declares");
    return join(work, packed.filename);
  });
  run("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", join(work, filename), ...dependencies], app);

  const { name, exports } = JSON.parse(readFileSync(join(app, "node_modules/@shipgang/sdk/package.json"), "utf8"));
  const entries = Object.keys(exports).map(path => name + path.slice(1));
  writeFileSync(join(app, "consumer.ts"), [
    ...entries.map((entry, i) => `import * as entry${i} from ${JSON.stringify(entry)};`),
    'import { ShipGangError } from "@shipgang/sdk";',
    "const fault: ShipGangError = new ShipGangError(\"unavailable\", \"No session answers.\");",
    "if (!(fault instanceof Error) || fault.reason !== \"unavailable\") throw new Error(\"ShipGangError lost its reason\");",
    `for (const entry of [${entries.map((_, i) => "entry" + i).join(", ")}]) if (!Object.keys(entry).length) throw new Error("empty export");`,
    'console.log("consumer ok");',
  ].join("\n") + "\n");
  writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ compilerOptions: {
    target: "es2024", module: "nodenext", strict: true, noEmit: true, skipLibCheck: false, types: [],
    exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true,
  }, include: ["consumer.ts", "examples"] }));
  cpSync(join(root, "sdk/examples"), join(app, "examples"), { recursive: true });
  writeFileSync(join(app, "far-answer.mts"), FAR_ANSWER);
  writeFileSync(join(app, "far-ask.mts"), FAR_ASK);
  const { relay, joinFile } = await startRelay();
  relayProcess = relay;
  run(process.execPath, [tsc, "-p", app], app);
  for (const binary of runtimes) {
    assert.equal(run(binary, ["consumer.ts"], app).trim(), "consumer ok");
    assert.deepEqual(await examples(binary), Array(2).fill("Answer: You asked: What is 6 times 7?"));
    assert.equal(await machines(binary, joinFile), JSON.stringify({ state: "answered", text: "far: hi", shown: "yes" }));
  }
  console.log("SDK: tests passed on Node " + versions.slice(0, nodes.length).join(", ") + "; package packed, installed offline, typed and run, here and through the packed shipgang-relay, on "
    + versions.join(", ") + " (" + entries.join(", ") + ").");
} finally {
  relayProcess?.kill();
  rmSync(work, { recursive: true, force: true });
}
