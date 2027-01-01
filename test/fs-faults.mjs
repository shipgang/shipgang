// Loaded with --import into the plugin's file helper: the disk fails as FS_FAULT says, as a full disk or a read-only mount would.
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const fault = (code) => Object.assign(new Error(code + ": the disk said no"), { code });
const open = fs.open;
if (process.env.FS_FAULT === "rename") fs.rename = async () => { throw fault("ENOSPC"); };
fs.open = async (path, ...rest) => {
  const handle = await open(path, ...rest);
  if (process.env.FS_FAULT === "partial") {
    handle.writeFile = async text => { await handle.write(String(text).slice(0, 20)); throw fault("ENOSPC"); };
  }
  if (process.env.FS_FAULT === "chmod-join" && String(path).endsWith("/join")) handle.chmod = async () => { throw fault("EROFS"); };
  return handle;
};
syncBuiltinESMExports();
