import type { Fleet } from "./fleet.ts";
import { managerSchema, registerManager } from "./manager.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_MESSAGE } from "../../plugin/shared/limits.ts";
import type { AgentRow, PanelProtocol } from "../../plugin/types/index.d.ts";
import { handlerFor } from "../adapters.ts";
import { errText } from "../session.ts";
import { lines, redact } from "../transcript.ts";
import { consumeIntent } from "./intent.ts";
import { text } from "./results.ts";

const PANEL_PROTOCOL: PanelProtocol = "intent-v1";
const rowSchema = z.object({
  id: z.string(), agent: z.string(), cwd: z.string(), sandbox: z.string(), transcript: z.string(), transcriptIncomplete: z.string().optional(),
  status: z.enum(["running", "needs_input", "lost", "failed", "done", "closed"]),
  label: z.string().optional(), seconds: z.number().optional(), stop: z.string().optional(),
  current: z.string(), recent: z.array(z.string()),
  requestKind: z.enum(["question", "permission"]).optional(), specialist: z.literal(true).optional(),
  report: z.string().optional(), reportFailed: z.literal(true).optional(),
  accessWarning: z.string().optional(), turnError: z.string().optional(),
  instance: z.string().optional(), revision: z.string().optional(),
  origin: z.enum(["claude", "user"]).optional(), response: z.string().optional(),
  commands: z.array(z.string()).optional(), canSend: z.boolean().optional(),
  telemetry: z.object({
    model: z.string().optional(), effort: z.string().optional(), mode: z.string().optional(),
    created: z.number().optional(), started: z.number().optional(), ended: z.number().optional(),
  }).optional(),
  alias: z.string().optional(), owner: z.enum(["user", "claude"]).optional(), uncollected: z.boolean().optional(),
  handoff: z.boolean().optional(), delegatedFrom: z.string().optional(), configNotice: z.string().optional(),
  settings: z.array(z.object({ id: z.string(), name: z.string(), current: z.string(), writable: z.boolean(),
    options: z.array(z.object({ value: z.string(), name: z.string() })),
  })).optional(),
  chat: z.array(z.object({ origin: z.string(), prompt: z.string(), response: z.string() })).optional(),
  files: z.array(z.string()).optional(),
  pending: z.object({
    id: z.string(), kind: z.enum(["permission", "question"]), text: z.string(),
    choices: z.array(z.enum(["allow", "reject"])).optional(),
    questions: z.array(z.object({ question: z.string(), multiSelect: z.literal(true).optional(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional() })).optional(),
  }).optional(),
} satisfies Record<keyof AgentRow, z.ZodType>) satisfies z.ZodType<AgentRow>;

export function registerPanel(server: McpServer, fleet: Fleet, enablePanel: boolean) {
  const names = Object.keys(fleet.agents);
  const manager = enablePanel ? registerManager(server, fleet) : undefined;
  server.registerTool("agent_list", {
    description: "Configured agents and this server's live sessions (use after a context reset to recover session ids).",
    inputSchema: { manager: z.enum(["list", "chat", "activity", "settings", "files", "history"]).optional(),
      detail: z.string().optional().describe("Exact session ID for a non-draining preview in the terminal pane") },
    annotations: { readOnlyHint: true },
    outputSchema: { manager: managerSchema.optional(), sessions: z.array(rowSchema), panelProtocol: z.literal(PANEL_PROTOCOL).optional() },
  }, async ({ detail, manager: tab }) => {
    const live = [...fleet.sessions.values()].map(s => {
      const selected = detail === s.id;
      const row = s.overview(selected);
      const meta = fleet.state(s);
      if (s.report?.path) row.report = redact(s.report.path);
      if (s.report?.failed) row.reportFailed = true;
      if (selected) Object.assign(row, fleet.binding(s));
      if (meta.reservation) row.canSend = false;
      if (!manager || !tab) return row;
      if (s.pending) row.requestKind = handlerFor(s.pending.method).direct;
      if (s.spec.specialist) row.specialist = true;
      row.instance = meta.instance;
      row.alias = meta.alias;
      row.owner = meta.owner;
      if (tab === "list" || tab === "history" || selected) row.telemetry = {
        ...s.summary(), ...(s.agent === "grok" && s.spec.sessionMeta && { mode: s.spec.sessionMeta.yoloMode === true ? "always-approve" : s.spec.sessionMeta.autoMode === true ? "auto" : undefined }), created: meta.created, started: s.turn?.started, ended: s.turn?.ended,
      };
      row.handoff = !!meta.reservation;
      row.uncollected = !!s.turn?.undrained;
      if (selected) {
        row.configNotice = s.configNotice;
        row.delegatedFrom = meta.delivered?.from;
        if (tab === "settings") row.settings = s.settings();
        // Details shows files beside the settings.
        if (tab === "files" || tab === "settings") row.files = [...s.transcript.preview.files];
        if (tab === "chat") row.chat = s.transcript.preview.chat.map(turn => ({ ...turn, response: lines(turn.response) }));
      }
      return row;
    });
    const rows = live.map(s => [s.id, s.agent, s.status, ...(s.accessWarning ? [s.accessWarning] : []), s.cwd, "sandbox " + s.sandbox, s.transcript].join(" · "));
    return {
      ...text("agents: " + (names.join(", ") || "none") + "\nsessions:\n" + (rows.join("\n") || "(none)")),
      structuredContent: {
        sessions: live,
        ...(tab && manager && { manager: { ...manager(), history: tab === "history" ? [...fleet.history] : [] } }),
        ...(enablePanel && { panelProtocol: PANEL_PROTOCOL }),
      },
    };
  });

  if (!enablePanel) return;
  server.registerTool("agent_panel", {
    description: "Internal terminal pane submissions. Agents use agent_send and agent_reply instead.",
    inputSchema: {
      session: z.string().min(1), revision: z.string().min(1), request: z.string().min(1).optional(),
      message: z.string().min(1).max(MAX_MESSAGE), intent: z.string().uuid(),
    },
  }, async ({ intent, ...action }) => {
    try {
      if (!consumeIntent(action, intent)) throw new Error("No matching pane action. Submit again from /shipgang.");
      const { session, revision, request, message } = action;
      const target = fleet.exact(session, revision);
      fleet.available(target);
      if (!message.trim()) throw new Error("Enter a message.");
      if (request !== undefined) target.replyDirect(request, message);
      else await target.sendDirect(message);
      return text(request ? "Answer submitted" : "Message submitted");
    } catch (error) {
      return { ...text(redact(errText(error))), isError: true };
    }
  });
}
