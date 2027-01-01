const CODE_FILE = /\.(?:[cm]?[jt]s|tsx)$/u;
const DIRECTIVE = /^(?:(?:oxlint|eslint)-|eslint\b|@ts-|prettier-ignore|biome-ignore|(?:c8|v8|istanbul|node:coverage)\s+|#(?:end)?region\b|(?:webpack|vite)Ignore\b|[#@]\s*(?:sourceMappingURL|sourceURL)=|[#@]__(?:PURE|NO_SIDE_EFFECTS)__)|^\/\s*<reference\b/u;
const LINT_DISABLE = /^((?:oxlint|eslint)-disable(?:-next-line|-line)?)(?:\s+|$)/u;
const OTHER_SUPPRESSION = /^(?:@ts-(?:expect-error|ignore|nocheck)|@tslint:(?:disable|disable-line|disable-next-line)|tslint:disable(?:-line|-next-line)?|prettier-ignore(?:-start|-end)?|(?:c8|v8|istanbul|node:coverage)\s+ignore\s+(?:next(?:\s+\d+)?|start|stop|end|file|if|else)|(?:webpack|vite)Ignore\s*:\s*true)(?=\s|:|$)/u;
const RULE_NAMES = /^[\w@./:-]+(?:\s*,\s*[\w@./:-]+)*$/u;
const DIVIDER = /^(?!_{3,}[\p{ID_Start}$])(?:[-=*#~_/+]{3,}.*|.*\s[-=*#~_]{3,})$/u;
const TEST_STEP = /^(?:arrange|act|assert|given|when|then)\s*[:.]?$/iu;
const TASK_MARKER = /\b(?:TODO|FIXME|XXX|HACK)\b/u;
const INLINE_TODO_ISSUE = /\btodo\s*\(\s*#\d+\s*\)/giu;
const LINK = /https?:\/\/[^\s)]+|\b[\w.-]+\/[\w.-]+#\d+\b/u;
const BARE_ISSUE = /(?<![\w/&#-])#\d{3,}(?![\w-])/u;
const CODE_SPAN = /\x60[^\x60]*\x60/gu;
const MAX_LINES = 3;
const LICENSE = /^(?:!|@license\b|(?:SPDX-License-Identifier|copyright)\b)/iu;
const JSDOC_TYPE = /^@(?:param|returns?|type|typedef)\s+\{/u;
const EMPTY_JSDOC_TAG = /^@(?:param(?:\s+(?:\[[^\]]+\]|[\w$.]+))?|returns?|throws?)(?:\s+[-–:])?$/u;
const COMMENTED_CODE =
  /^(?:(?:const|let|var)\s+[\w$ {}[\],]+\s*=\s*\S.*|return\s+(?:[\w$.[\]]+|"[^"]*"|'[^']*');?|(?:import\s.+\sfrom\s+["'].+["']|(?:await\s+|return\s+)?[\w$.]+\(.*\)|[\w$.[\]]+\s*=\s*.+);|(?:if|for|while|switch)\s*\(.*\)\s*\{|\}(?:\s*else\s*\{)?)$/u;
const DECLARATION =
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:static\s+)?(?:readonly\s+)?(?:(?:const|let|var|function\*?|class|interface|type|enum)\s+)?([A-Za-z_$][\w$]*)\s*[?!]?\s*[:=(<{]/u;
const FILLER = new Set("a an the of for to in on at by with from and or is are be this that it its as get set return create new current value given whether".split(" "));

function words(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/gu) ?? [])
    .filter(word => !FILLER.has(word))
    .map(word => word.length > 3 ? word.replace(/([^s])s$/u, "$1") : word)
    .filter(word => !FILLER.has(word));
}

function restatesName(nextLine, lines) {
  if (lines.some(line => line.startsWith("@"))) return false;
  const name = DECLARATION.exec(nextLine)?.[1];
  if (!name) return false;
  const content = words(lines.join(" "));
  if (!content.length || content.length > 6) return false;
  const nameWords = new Set(words(name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")));
  return content.every(word => nameWords.has(word));
}

function missingSuppressionReason(line) {
  const lint = LINT_DISABLE.exec(line);
  if (lint) {
    const rest = line.slice(lint[1].length).trim();
    const separator = /(?:^|\s)--+(?:\s|$)/u.exec(rest);
    if (separator) return !rest.slice(separator.index + separator[0].length).trim();
    return !rest || RULE_NAMES.test(rest);
  }
  if (/^biome-ignore(?:-all|-start|-end)?\b/u.test(line)) {
    const colon = line.indexOf(":");
    return colon === -1 || !line.slice(colon + 1).trim();
  }
  const other = OTHER_SUPPRESSION.exec(line);
  return other && !line.slice(other[0].length).replace(/^\s*(?:--+|:)\s*/u, "").trim();
}

function problem(parts, nextLine) {
  const lines = parts.filter(Boolean);
  if (!lines.length) return;
  if (lines.some(missingSuppressionReason)) return "Add the reason for this suppression on the same line (use -- after lint rule names).";
  if (LICENSE.test(lines[0]) || DIRECTIVE.test(lines[0]) || LINT_DISABLE.test(lines[0]) || OTHER_SUPPRESSION.test(lines[0])) return;
  const text = lines.join("\n");
  if (lines.some(line => DIVIDER.test(line))) return "Delete the divider; let the code structure show the grouping.";
  if (lines.some(line => TEST_STEP.test(line))) return "Delete the test step label; let the test read in order.";
  const hasTask = TASK_MARKER.test(text) || lines.some(line => /^todo\b/u.test(line));
  const withoutInlineIssue = text.replace(INLINE_TODO_ISSUE, "");
  if (hasTask && withoutInlineIssue === text && !LINK.test(text)) return "Link the issue that tracks this task, or delete the marker.";
  if (BARE_ISSUE.test(withoutInlineIssue.replace(CODE_SPAN, ""))) return "Replace the bare issue number with a link or keep only the reason.";
  if (lines.some(line => JSDOC_TYPE.test(line))) return "Declare the type in code instead of repeating it in JSDoc.";
  if (lines.some(line => EMPTY_JSDOC_TAG.test(line))) return "Describe the contract or delete the empty JSDoc tag.";
  if (lines.every(line => COMMENTED_CODE.test(line))) return "Delete the commented-out code; use version control to recover it.";
  if (restatesName(nextLine, lines)) return "Delete the comment that repeats the name below it; keep only a reason.";
  if (parts.length > MAX_LINES) return "Cut the comment to three lines; keep the constraint and drop the background.";
}

const rule = {
  meta: { type: "suggestion", docs: { description: "Reject comments that add no durable context." } },
  create(context) {
    if (!CODE_FILE.test(context.filename)) return {};
    const { sourceCode } = context;
    return {
      Program() {
        let first, last, lines = [];
        function report() {
          if (!first) return;
          const message = problem(lines, sourceCode.lines[last.loc.end.line] ?? "");
          if (message) context.report({ loc: { start: first.loc.start, end: last.loc.end }, message });
        }
        for (const comment of sourceCode.getAllComments()) {
          const body = comment.type === "Block" ? comment.value.replace(/^\*?[^\S\n]*\n|\n[^\S\n]*$/gu, "") : comment.value;
          const parts = body.split("\n").map(line => line.replace(/^\s*\*?\s?/u, "").trim());
          const ownGroup = parts.some(line => DIRECTIVE.test(line) || LINT_DISABLE.test(line) || OTHER_SUPPRESSION.test(line));
          if (ownGroup || last?.type !== "Line" || comment.type !== "Line" ||
              last.loc.end.line + 1 !== comment.loc.start.line || last.loc.start.column !== comment.loc.start.column) {
            report();
            first = comment;
            lines = [];
          }
          lines.push(...parts);
          last = comment;
          if (ownGroup) {
            report();
            first = last = undefined;
          }
        }
        report();
      },
    };
  },
};

export default { meta: { name: "comments" }, rules: { "no-low-value-comments": rule } };
