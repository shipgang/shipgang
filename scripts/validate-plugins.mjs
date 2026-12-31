import { spawnSync } from "node:child_process";

// The native validator can exit zero even when it reports TypeScript errors.
for (const dir of [".", "plugin", "plugin/skills/relay-message/scripts", "test/contacts-example/connector"]) {
  const { error, stdout, stderr, status } = spawnSync("claude", ["plugin", "validate", dir], { encoding: "utf8" });
  if (error) throw error;
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (status !== 0 || /error TS\d+:/.test(stdout + stderr)) process.exitCode = 1;
}
