// Stand-in for the model API on 127.0.0.1, so captures need no account and spend nothing.
// It plays one scripted conversation: start four sessions, brief them, summarise.
import { createServer } from "node:http";
import * as story from "./story.mjs";

const port = Number(process.argv[2] ?? 8790);
const inStory = process.argv[3] === "story";
const cwd = process.env.CAPTURE_CWD ?? "/work/checkout";
const PREFIX = "mcp__plugin_shipgang_shipgang__";
const crew = [
  { agent: "opencode", label: "Fix expiry month check", text: "In src/card-form.ts the expiry validator accepts 13 as a month. Fix the bound and keep the test green." },
  { agent: "grok", label: "Reword declined-card message", text: "Rewrite the declined-card message in src/messages.ts. Ask me which tone to use before editing." },
  { agent: "codex", label: "Retry payment client", text: "Add retries with backoff to src/payment-client.ts for 503 responses, then run its tests." },
  { agent: "agy", label: "Changelog for 1.4.1", text: "Add a 1.4.1 entry to CHANGELOG.md for the expiry month fix." },
];
const REPLY = [
  "Four sessions are working in /work/checkout:",
  "- OpenCode wants permission to run the card form tests.",
  "- Grok is asking which tone to use.",
  "- Codex is running the payment client tests.",
  "- agy added the 1.4.1 changelog entry.",
  "",
  "Answer the two waiting agents in /shipgang.",
].join("\n");

let ids = 0;
const id = prefix => `${prefix}_demo${String(++ids).padStart(6, "0")}`;

async function blocksFor(body) {
  const tools = (body.tools ?? []).map(t => t.name);
  const main = tools.includes("ToolSearch") || tools.includes(PREFIX + "agent_new");
  if (!main) return [{ type: "text", text: inStory ? story.TOPIC : "Checkout fixes" }];
  const blocks = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []);
  const names = new Map(blocks.filter(b => b.type === "tool_use").map(b => [b.id, b.name]));
  const resultText = r => (Array.isArray(r.content) ? r.content.map(c => c.text ?? "").join("") : String(r.content ?? ""));
  const results = name => blocks.filter(b => b.type === "tool_result" && names.get(b.tool_use_id) === name).map(resultText);
  const started = results(PREFIX + "agent_new").map(t => /^session: (\S+)/m.exec(t)?.[1]).filter(Boolean);
  const call = (name, input) => ({ type: "tool_use", id: id("toolu"), name: PREFIX + name, input });
  if (inStory) {
    if (![...names.values()].includes("ToolSearch") && !tools.includes(PREFIX + "agent_new")) {
      return [{ type: "text", text: story.INTRO }, { type: "tool_use", id: id("toolu"), name: "ToolSearch", input: { query: `select:${PREFIX}agent_new,${PREFIX}agent_send,${PREFIX}agent_wait`, max_results: 5 } }];
    }
    // One agent at a time: open its session, hand it its job, then the next.
    const sent = results(PREFIX + "agent_send").length;
    if (sent < started.length) {
      const c = story.crew[sent];
      await story.gate("send-" + c.agent);
      return [call("agent_send", { session: started[sent], text: c.brief, label: c.label, wait_ms: 500 })];
    }
    if (started.length < story.crew.length) {
      const c = story.crew[started.length];
      await story.gate("new-" + c.agent);
      return [call("agent_new", { agent: c.agent, cwd: story.PROJECT })];
    }
    const ended = new Set([...results(PREFIX + "agent_send"), ...results(PREFIX + "agent_wait")]
      .filter(t => t.startsWith("status: done")).map(t => / session: (\S+)/.exec(t)?.[1]));
    const left = started.filter(s => !ended.has(s));
    if (left.length) return left.map(session => call("agent_wait", { session, wait_ms: 600000 }));
    await story.gate("summary");
    return [{ type: "text", text: story.SUMMARY }];
  }
  if (![...names.values()].includes("ToolSearch") && !tools.includes(PREFIX + "agent_new")) {
    return [
      { type: "text", text: "I'll start one session per fix in /work/checkout." },
      { type: "tool_use", id: id("toolu"), name: "ToolSearch", input: { query: `select:${PREFIX}agent_new,${PREFIX}agent_send`, max_results: 5 } },
    ];
  }
  if (!started.length) return crew.map(c => ({ type: "tool_use", id: id("toolu"), name: PREFIX + "agent_new", input: { agent: c.agent, cwd } }));
  if (!results(PREFIX + "agent_send").length) {
    return [
      { type: "text", text: "Sessions are up. Briefing each agent with its fix." },
      ...crew.map((c, i) => ({ type: "tool_use", id: id("toolu"), name: PREFIX + "agent_send", input: { session: started[i], text: c.text, label: c.label, wait_ms: 6000 } })),
    ];
  }
  return [{ type: "text", text: REPLY }];
}

function sse(res, body, blocks) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  send("message_start", { message: { id: id("msg"), type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1 } } });
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
    } else {
      send("content_block_start", { index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    send("content_block_stop", { index });
  });
  send("message_delta", { delta: { stop_reason: blocks.some(b => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 80 } });
  send("message_stop", {});
  res.end();
}

createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const path = req.url.split("?")[0];
  if (req.method === "POST" && path.endsWith("/v1/messages/count_tokens")) return res.end(JSON.stringify({ input_tokens: 1200 }));
  if (req.method === "POST" && path.endsWith("/v1/messages")) {
    const body = JSON.parse(raw);
    if (process.env.CAPTURE_LOG) (await import("node:fs")).appendFileSync(process.env.CAPTURE_LOG, JSON.stringify({ model: body.model, tools: (body.tools ?? []).map(t => t.name), last: JSON.stringify(body.messages.at(-1)).slice(0, 400), system: JSON.stringify(body.system ?? "").slice(0, 200) }) + "\n");
    const blocks = await blocksFor(body);
    if (body.stream) return sse(res, body, blocks);
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id: id("msg"), type: "message", role: "assistant", model: body.model, content: blocks, stop_reason: blocks.some(b => b.type === "tool_use") ? "tool_use" : "end_turn", usage: { input_tokens: 1200, output_tokens: 80 } }));
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end("{}");
}).listen(port, "127.0.0.1");
