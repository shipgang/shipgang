// ShipGang's background process with only the relay in it, on loopback: node hosting-hub.mjs <machines folder> <relay.mjs> <port> <built>, run in its own folder.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { hosting } from "../src/hub/hosting.ts";
import { serve } from "../src/platform/hub.ts";

const [folder, script, port, built] = process.argv.slice(2);
await serve({ version: "1", built: Number(built) }, (hold, leave, asked) => hosting(folder, script, hold, leave, asked, (args, env) => {
  appendFileSync(join(folder, "starts"), ".");
  return spawn(process.execPath, [...args, "--listen", "127.0.0.1", "--port", port, "--state", join(folder, "relay.json")], { stdio: ["ignore", "pipe", "pipe"], env });
}), 2000);
process.exit(0);
