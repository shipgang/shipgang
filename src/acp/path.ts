import { delimiter, isAbsolute, resolve } from "node:path";

// npm scripts prepend project executables; an empty PATH entry also searches cwd.
export function launchPath(path?: string) {
  return path?.split(delimiter).filter(p => isAbsolute(p) && !resolve(p).endsWith("/node_modules/.bin"))
    .join(delimiter) || "/usr/bin:/bin";
}
