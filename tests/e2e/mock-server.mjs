/** 本地假模型服务：OpenAI 兼容 SSE，按 system prompt 返回不同内容，便于端到端断言。 */

import http from "node:http";
import { zipStore } from "../../src/core/zip.js";
import { readFileSync } from "node:fs";
import path from "node:path";

const fixture = path.resolve(import.meta.dirname, "../fixtures/sample-paper.pdf");

export function startMockServer({ vision = false, shape = "openai" } = {}) {
  const requests = [];
  let canSee = vision;
  let acceptShape = shape;
  let refuseVision = false;
  let rejectTools = false;
  let truncate = false;
  let truncateOnce = false;
  let onceUsed = false;
  let maxCap = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors());
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
      requests.push({ url: req.url, body });
      if (req.url === "/files" && req.method === "POST") {
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "file-mock-1" }));
        return;
      }
      if (req.url === "/responses" && req.method === "POST") {
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "resp-mock-1", status: "queued" }));
        return;
      }
      if (req.url === "/responses/resp-mock-1") {
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "resp-mock-1", status: "completed", output: [{ content: [{ type: "zip_url", zip_url: { url: `http://127.0.0.1:${req.socket.localPort}/parsed.zip` } }] }] }));
        return;
      }
      if (req.url === "/parsed.zip") {
        const md = [
          "# Attention Is All You Need",
          "",
          "## Abstract",
          "",
          "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms. The attention mechanism maps queries and keys to weighted values and removes recurrence from sequence modeling.",
          "",
          "## 1 Introduction",
          "",
          "Recurrent neural networks process sequences one step at a time. The attention mechanism lets the model look at every position in parallel, which improves translation quality and training speed.",
          "",
          "## 2 Method",
          "",
          "Scaled dot-product attention computes the dot product of queries and keys, divides by the square root of the dimension, and applies softmax to obtain weights over the values. Multi-head attention runs several attention layers in parallel.",
          "",
          "The model has no recurrence and no convolution, so it can be trained with much more parallelism than recurrent models.",
          ""
        ].join("\n");
        const zip = zipStore({ "paper/paper_1.md": md });
        res.writeHead(200, { ...cors(), "Content-Type": "application/zip" });
        res.end(Buffer.from(zip));
        return;
      }
      if (req.url === "/ocr") {
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ regions: [
          { box: [10, 10, 150, 30], text: "Instruction tree" },
          { box: [10, 40, 150, 60], text: "Agent framework" }
        ] }));
        return;
      }
      if (req.url === "/info") {
        res.writeHead(200, { ...cors(), "Content-Type": "text/plain" });
        res.end("RELATED-INFO-XYZ: the project page says batch size 64.");
        return;
      }
      if (req.url === "/paper.pdf") {
        res.writeHead(200, { ...cors(), "Content-Type": "application/pdf" });
        res.end(readFileSync(fixture));
        return;
      }
      const hasImage = (body.messages || []).some((message) => Array.isArray(message.content) &&
        message.content.some((part) => part.type === "image" || part.type === "image_url"));
      const imageParts = (body.messages || []).flatMap((m) => Array.isArray(m.content) ? m.content : []);
      const wrongShape = imageParts.some((part) =>
        acceptShape === "openai" ? (part.type === "image" && part.source) : part.type === "image_url");
      if (hasImage && canSee && wrongShape) {
        res.writeHead(422, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Failed to deserialize the JSON body: unknown variant, expected one of `text`, `image_url`, `file`" } }));
        return;
      }
      if (hasImage && rejectTools && body.tools?.length) {
        res.writeHead(400, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid content: tools not supported with image" } }));
        return;
      }
      if (hasImage && !canSee) {
        res.writeHead(400, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "The model does not support image input" } }));
        return;
      }
      if (!req.url.includes("/chat/completions") && !req.url.includes("/v1/messages")) {
        res.writeHead(404, cors());
        res.end("not found");
        return;
      }
      if (maxCap && (body.max_tokens || 0) > maxCap) {
        res.writeHead(400, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `max_tokens exceeds maximum ${maxCap}` } }));
        return;
      }
      const badTool = (body.messages || []).some((m) => m.role === "tool" && !m.tool_call_id);
      if (badTool) {
        res.writeHead(422, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Failed to deserialize: missing field `tool_call_id`" } }));
        return;
      }
      const hasToolResult = (body.messages || []).some((m) => m.role === "tool" ||
        (Array.isArray(m.content) && m.content.some((p) => p.type === "tool_result" || p.functionResponse)));
      if (body.tools?.length && !hasToolResult) {
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === "user");
        const wantFetch = /FETCH/.test(typeof lastUser?.content === "string" ? lastUser.content : "");
        const call = wantFetch
          ? { id: "c1", type: "function", function: { name: "fetch_url", arguments: JSON.stringify({ url: "http://127.0.0.1:" + req.socket.localPort + "/info" }) } }
          : { id: "c1", type: "function", function: { name: "read_paper", arguments: JSON.stringify({ pages: "1" }) } };
        res.end(JSON.stringify(req.url.includes("/v1/messages")
          ? { content: [{ type: "tool_use", id: "c1", name: call.function.name, input: JSON.parse(call.function.arguments) }] }
          : { choices: [{ message: { role: "assistant", content: "", tool_calls: [call] } }] }));
        return;
      }
      const content = answerFor(body, { refuseVision });
      const isAnthropic = req.url.includes("/v1/messages");
      if (!body.stream) {
        const truncNow = truncate || (truncateOnce && !onceUsed);
        if (truncateOnce) onceUsed = true;
        res.writeHead(200, { ...cors(), "Content-Type": "application/json" });
        res.end(JSON.stringify(isAnthropic
          ? { content: [{ type: "text", text: truncNow ? content.slice(0, 40) : content }], stop_reason: truncNow ? "max_tokens" : "end_turn" }
          : { choices: [{ message: { role: "assistant", content: truncNow ? content.slice(0, 40) : content }, finish_reason: truncNow ? "length" : "stop" }] }));
        return;
      }
      res.writeHead(200, {
        ...cors(),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache"
      });
      let pieces = content.match(/[\s\S]{1,12}/g) || [content];
      if (truncate) pieces = pieces.slice(0, 3);
      let i = 0;
      const timer = setInterval(() => {
        if (i >= pieces.length) {
          clearInterval(timer);
          if (truncate) res.write(`data: ${JSON.stringify(isAnthropic ? { type: "message_delta", delta: { stop_reason: "max_tokens" } } : { choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.write(`data: ${JSON.stringify(isAnthropic
          ? { type: "content_block_delta", delta: { type: "text_delta", text: pieces[i] } }
          : { choices: [{ delta: { content: pieces[i] } }] })}\n\n`);
        i += 1;
      }, 3);
      res.on("close", () => clearInterval(timer));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        rootUrl: `http://127.0.0.1:${port}`,
        requests,
        setVision: (value) => { canSee = Boolean(value); },
        setShape: (value) => { acceptShape = value; },
        setRefuseVision: (value) => { refuseVision = Boolean(value); },
        setRejectTools: (value) => { rejectTools = Boolean(value); },
        setTruncate: (value) => { truncate = Boolean(value); },
        setTruncateOnce: (value) => { truncateOnce = Boolean(value); onceUsed = false; },
        setMaxCap: (value) => { maxCap = Number(value) || 0; },
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function answerFor(body, { refuseVision = false } = {}) {
  const messages = body.messages || [];
  const system = body.system || messages.find((message) => message.role === "system")?.content || "";
  const userMessage = [...messages].reverse().find((message) => message.role === "user");
  const user = typeof userMessage?.content === "string" ? userMessage.content : "";
  const hasImage = messages.some((message) => Array.isArray(message.content) &&
    message.content.some((part) => part.type === "image" || part.type === "image_url"));
  if (hasImage && refuseVision) return "I cannot see or analyze images. Please provide text.";
  if (system.includes("OCR 转写器")) {
    return "We propose the Transformer based solely on attention mechanisms.\n\nScaled dot-product attention computes weights over values.";
  }
  const lastUserMsg = [...(body.messages || [])].reverse().find((m) => m.role === "user");
  const lastUserText = typeof lastUserMsg?.content === "string" ? lastUserMsg.content : (Array.isArray(lastUserMsg?.content) ? lastUserMsg.content.map((p) => p.text || "").join("") : "");
  if (system.includes("图注翻译器")) {
    return JSON.stringify([{ i: 0, zh: "指令树" }, { i: 1, zh: "智能体框架" }]);
  }
  if (system.includes("文字定位与翻译器") && /仍为英文/.test(lastUserText)) return "[]";
  if (system.includes("文字定位与翻译器")) {
    return JSON.stringify([
      { box: [30, 60, 200, 110], en: "Instruction tree", zh: "指令树" },
      { box: [420, 60, 640, 110], en: "Agent framework", zh: "智能体框架" }
    ]);
  }
  if (system.includes("复原为中文版")) {
    return "```svg\n<svg viewBox=\"0 0 240 120\"><rect x=\"10\" y=\"10\" width=\"100\" height=\"40\" fill=\"#eaf2fb\" stroke=\"#1f4c74\"/><text x=\"20\" y=\"35\">指令树</text><rect x=\"130\" y=\"10\" width=\"100\" height=\"40\" fill=\"#eaf2fb\" stroke=\"#1f4c74\"/><text x=\"140\" y=\"35\">智能体框架</text></svg>\n```";
  }
  if (system.includes("框选")) {
    return [
      "## 图在证明什么",
      "该图对比 scaled dot-product 注意力的权重分布，支撑缩放稳定训练的论点。",
      "",
      "| 配置 | BLEU | 抖动 |",
      "| --- | --- | --- |",
      "| 无缩放 | 27.1 | 高 |",
      "| 有缩放 | 28.4 | 低 |",
      "",
      "$$\\mathrm{Attn}(Q,K,V)=\\mathrm{softmax}\\left(\\frac{QK^{\\top}}{\\sqrt{d_k}}\\right)V$$",
      "",
      "```svg",
      "<svg viewBox=\"0 0 200 80\" onload=\"alert(1)\"><script>alert(2)</script><rect x=\"10\" y=\"10\" width=\"80\" height=\"30\" fill=\"#0f766e\"/><text x=\"100\" y=\"30\">缩放后</text></svg>",
      "```",
      "",
      "```html",
      "<figure><table><tr><th>项</th><th>值</th></tr><tr><td>d_k</td><td>64</td></tr></table><figcaption>表 1</figcaption></figure>",
      "```",
      "",
      "```",
      "┌──────────────┬──────────────┐",
      "│ (a) 指令树   │ (b) Agent    │",
      "└──────────────┴──────────────┘",
      "```"
    ].join("\n");
  }
  if (system.includes("学术论文翻译器")) {
    const count = (user.match(/\[\[(\d+)\]\]/g) || []).length || 1;
    return Array.from({ length: count }, (_, index) => `[[${index + 1}]] 这是第 ${index + 1} 段的中文译文，保留 attention 等术语。`).join("\n");
  }
  if (system.includes("英文关键词")) return "attention mechanism transformer";
  if (system.includes("语境词典")) {
    return "**文中义**：注意力机制。\n\n**词性与读音**：名词 /əˈtenʃən/。\n\n**为什么是这个意思**：本句在讲 Transformer 的核心计算，attention 指用 query/key 计算权重。";
  }
  if (system.includes("论文阅读助手")) {
    return "这篇论文的核心是注意力机制：它去掉循环结构，用 query 与 key 的点积计算权重 [p.1]。";
  }
  if (user.includes("只回复 ok")) return "ok";
  return "这是来自假模型的回答。";
}

function cors() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };
}
