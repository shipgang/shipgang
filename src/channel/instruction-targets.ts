import { lstat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { autoCLIs, type AutoCLI, type InstructionTarget } from "../../plugin/shared/auto-connect.ts";
import { hiddenCharacters } from "../../plugin/shared/characters.ts";
import { isErrno } from "../platform/errno.ts";

const OTHER_WRITE = 0o022;
const claudeFile = ".claude/CLAUDE.md";
const codexFile = ".codex/AGENTS.md";

type Profile = {
  name: string;
  activation: string;
  file: string;
  selectors: string[];
  fallbacks?: string[];
};

// Each CLI's default user-level instruction file. A set selector may move that file, so it blocks the target; a
// fallback the CLI reads when the file is absent would be displaced by creating it, so it blocks creation.
const profiles: Record<AutoCLI, Profile> = {
  agy: {
    name: "Antigravity (agy)", file: ".gemini/config/AGENTS.md",
    activation: "Check on the next turn. The Antigravity app may also load this file. Joining is not guaranteed.",
    selectors: ["GEMINI_HOME", "ANTIGRAVITY_GEMINI_DIR", "ANTIGRAVITY_CONFIG_REL_DIR", "ANTIGRAVITY_APP_DATA_DIR"],
  },
  codex: {
    name: "Codex", file: codexFile,
    activation: "Start a new session. Muse may also read this file. Joining is not guaranteed.",
    selectors: ["CODEX_HOME"],
  },
  grok: {
    name: "Grok Build", file: ".grok/AGENTS.md",
    activation: "Start a new session. Check discovery with grok inspect; joining is not guaranteed.",
    selectors: ["GROK_HOME", "GROK_CONFIG", "GROK_CONFIG_PATH"],
  },
  muse: {
    name: "Muse Code", file: ".config/muse/AGENTS.md",
    activation: "Start a new session. Check /rules; loading does not guarantee joining.",
    selectors: ["XDG_CONFIG_HOME"],
    fallbacks: [".config/muse/CLAUDE.md", claudeFile, codexFile],
  },
  opencode: {
    name: "OpenCode", file: ".config/opencode/AGENTS.md",
    activation: "Restart the local server and session. Remote loading and joining are not verified.",
    selectors: ["XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_TEST_HOME"],
    fallbacks: [claudeFile],
  },
  claude: {
    name: "Claude Code", file: ".claude/rules/shipgang/live-chat.md",
    activation: "Start a new session. Helper only, not native cross-session messaging. Joining is not guaranteed.",
    selectors: ["CLAUDE_CONFIG_DIR"],
  },
};

async function check(path: string, directory: boolean) {
  const info = await lstat(path);
  if (info.uid !== process.geteuid?.() || (info.mode & OTHER_WRITE)
    || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) throw new Error("Unsafe instruction path");
}

// A dangling link or inaccessible fallback is not evidence of absence.
async function present(home: string, file: string) {
  const target = join(home, file);
  let path = home;
  try {
    for (const part of file.split("/")) {
      path = join(path, part);
      await check(path, path !== target);
    }
    return true;
  } catch (error) {
    if (isErrno(error, "ENOENT")) return false;
    throw error;
  }
}

export async function instructionTargets(home: string, env: NodeJS.ProcessEnv): Promise<InstructionTarget[]> {
  const safe = isAbsolute(home) && home !== "/" && resolve(home) === home && !hiddenCharacters(home)
    && !/\p{Cc}/u.test(home) && (env.HOME === undefined || env.HOME === home)
    && await check(home, true).then(() => true, () => false);
  const defaults: Record<string, string> = {
    XDG_CONFIG_HOME: join(home, ".config"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"), GROK_HOME: join(home, ".grok"),
  };
  const custom = (key: string) => !!env[key] && env[key] !== defaults[key];
  return Promise.all(autoCLIs.map(async (cli): Promise<InstructionTarget> => {
    const { name, activation, file, selectors, fallbacks } = profiles[cli];
    const row = { cli, name, activation };
    if (!safe) return { ...row, reason: "Requires a safe, absolute home directory matching HOME." };
    const selector = selectors.find(custom);
    if (selector) return { ...row, reason: selector + " is set. Only the default profile is supported." };
    try {
      if (cli === "codex" && await present(home, ".codex/AGENTS.override.md")) {
        return { ...row, reason: "AGENTS.override.md may take precedence. Neither file will be edited." };
      }
      if (!await present(home, file) && fallbacks) {
        if (cli === "muse" && (custom("CODEX_HOME") || custom("CLAUDE_CONFIG_DIR"))) {
          return { ...row, reason: "Custom Codex or Claude profile; cannot exclude a Muse fallback." };
        }
        for (const fallback of fallbacks) {
          if (await present(home, fallback)) return { ...row, reason: "Creating AGENTS.md could hide ~/" + fallback + "." };
        }
      }
      return { ...row, path: join(home, file) };
    } catch {
      return { ...row, reason: "Unsafe or inaccessible instruction path or fallback. Check ownership, permissions and links." };
    }
  }));
}
