import { installMarkdown, installNotice } from "./release.ts";
import { absolute } from "./site.ts";
import { frameText, type View } from "./captures/frames.ts";

/** Address of the Markdown copy of a docs entry, e.g. docs/install -> /docs/install.md */
// The page address without its trailing slash plus .md, so /docs/ is /docs.md like every other page.
export const markdownPath = (id: string) => `/${id}.md`;

type Attributes = Record<string, string>;

// A terminal frame reads as its description: the words a screen reader gets instead of the picture.
function terminalMarkdown({ frame, view, caption, description }: Attributes) {
  if (!frame) throw new Error("<Terminal /> needs a frame");
  const text = frameText(frame, view as View | undefined);
  return `> **Terminal: ${text.title}.** ${description ?? text.description}` + (caption ? `\n>\n> ${caption}` : "");
}

// A board picture reads as its alternative text, as a screen reader gets it.
function pictureMarkdown({ alt, caption }: Attributes) {
  if (!alt) throw new Error("<BoardPicture /> needs alt");
  return `> **Picture:** ${alt}` + (caption ? `\n>\n> ${caption}` : "");
}

/** MDX components that have a Markdown form; any other component would leak into the copy. */
const components: Record<string, (attributes: Attributes) => string> = {
  Install: ({ notice }) => {
    if (notice === undefined) return installMarkdown();
    if (notice === "soon") return installNotice();
    throw new Error(`<Install notice="${notice}" /> is not a notice`);
  },
  Terminal: terminalMarkdown,
  BoardPicture: pictureMarkdown,
};
// Self-closing tags with plain string attributes only; an expression attribute is left in place and fails below.
const TAG = /<([A-Z]\w*)((?:\s+[a-z][\w-]*=(?:"[^"]*"|'[^']*'))*)\s*\/>/g;
const ATTRIBUTE = /([a-z][\w-]*)=(?:"([^"]*)"|'([^']*)')/g;

const FENCES = /^(```|~~~)[\s\S]*?^\1/gm;
// Starlight's :::note, :::tip, :::caution and :::danger blocks, with an optional [title].
const ASIDE = /^:::(note|tip|caution|danger)(?:\[([^\]\n]*)\])?[ \t]*\n([\s\S]*?)\n:::[ \t]*$/gm;

function aside(_block: string, kind: string, title: string | undefined, body: string) {
  const label = kind[0].toUpperCase() + kind.slice(1) + (title ? `: ${title}` : "");
  return [`**${label}**`, "", ...body.trim().split("\n")].map(line => (line ? "> " + line : ">")).join("\n");
}

interface DocsEntry { id: string; body?: string; data: { title: string; description: string } }

export function toMarkdown(entry: DocsEntry): string {
  const prose = (text: string) => text
    .replace(/^(import|export) .*$\n?/gm, "")
    .replace(ASIDE, aside)
    .replace(TAG, (_tag, name: string, attributes: string) => {
      const render = components[name];
      if (!render) throw new Error(`${entry.id}: <${name} /> has no Markdown form`);
      return render(Object.fromEntries([...attributes.matchAll(ATTRIBUTE)].map(m => [m[1], m[2] ?? m[3]])));
    })
    // Readers hand pages to agents, so links point at the live site.
    .replace(/\]\(\//g, `](${absolute("/")}`);
  const source = entry.body ?? "";
  let out = "";
  let last = 0;
  for (const match of source.matchAll(FENCES)) {
    out += prose(source.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  out += prose(source.slice(last));
  const leftover = /<[A-Z]\w*[\s/>]/.exec(out.replace(FENCES, ""));
  if (leftover) throw new Error(`${entry.id}: component markup left in Markdown: ${leftover[0]}`);
  const directive = /^:::.*$/m.exec(out.replace(FENCES, ""));
  if (directive) throw new Error(`${entry.id}: Starlight directive left in Markdown: ${directive[0]}`);
  return `# ${entry.data.title}\n\n> ${entry.data.description}\n\nSource: ${absolute(`/${entry.id}/`)}\n\n${out.trim()}\n`;
}
