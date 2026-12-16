/** 模型可用的工具：读论文原文 / 抓链接。执行在页面侧（有 DOM 与全文模型）。 */

import { searchIndex, buildIndex } from "./bm25.js";
import { normalizeSpace, truncate } from "./text.js";

export const PAPER_TOOLS = [
  {
    type: "function",
    function: {
      name: "read_paper",
      description: "读取当前论文原文。可按页码范围、章节名或关键词检索；不传参数返回摘要与章节结构。需要更多上下文时主动调用。",
      parameters: {
        type: "object",
        properties: {
          pages: { type: "string", description: "页码范围，如 '4-6' 或 '7'" },
          section: { type: "string", description: "章节名，如 'Method'" },
          query: { type: "string", description: "关键词检索原文段落" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "抓取一个 http(s) 链接并返回纯文本（HTML 去标签、截断）。用于查论文引用的项目页/代码库/补充材料等公开信息。PDF 链接无法解析时会说明。",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "完整 http(s) URL" } },
        required: ["url"]
      }
    }
  }
];

export const TOOLS_HINT = `
你拥有工具：read_paper（读当前论文任意页/章节/关键词原文）、fetch_url（抓公开链接文本）。
需要全文上下文、核对细节、或查论文给出的链接时，主动调用工具，不要凭印象编造。`;

function parsePages(raw) {
  const match = String(raw || "").match(/(\d+)\s*(?:[-–~到]\s*(\d+))?/);
  if (!match) return null;
  const from = Number(match[1]);
  const to = Number(match[2] || match[1]);
  return { from, to: Math.max(from, to) };
}

export async function execTool(call, { model, retriever } = {}) {
  const name = call?.function?.name;
  let args = {};
  try { args = JSON.parse(call?.function?.arguments || "{}"); } catch { args = {}; }
  try {
    if (name === "read_paper") return readPaper(args, model, retriever);
    if (name === "fetch_url") return await fetchUrl(args.url);
    return `未知工具 ${name}`;
  } catch (error) {
    return `工具执行失败：${error.message}`;
  }
}

function readPaper(args, model, retriever) {
  if (!model) return "当前没有打开的论文。";
  const paragraphs = model.paragraphs || [];
  if (args.query && retriever?.index) {
    const hits = searchIndex(retriever.index, String(args.query), { limit: 8 });
    if (hits.length) return hits.map((h) => `[p.${h.page}${h.section ? ` ${h.section}` : ""}] ${h.text}`).join("\n\n");
  }
  const range = parsePages(args.pages);
  let picked = paragraphs;
  if (range) picked = picked.filter((p) => p.page >= range.from && p.page <= range.to);
  else if (args.section) picked = picked.filter((p) => (p.section || "").toLowerCase().includes(String(args.section).toLowerCase()));
  if (!picked.length) return `没有匹配的原文（pages=${args.pages || ""} section=${args.section || ""}）。可用章节：${(model.sections || []).map((s) => s.title).join(" / ")}`;
  const body = picked.map((p) => `[p.${p.page}${p.section ? ` ${p.section}` : ""}] ${p.text}`).join("\n\n");
  return truncate(body, 14000);
}

async function fetchUrl(raw) {
  const url = String(raw || "").trim();
  if (!/^https?:\/\//i.test(url)) return "只支持 http(s) 链接。";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: "follow" });
    if (!response.ok) return `HTTP ${response.status}`;
    const type = response.headers.get("content-type") || "";
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > 4 * 1024 * 1024) return "页面超过 4MB，未抓取。";
    if (/pdf/i.test(type) || /\.pdf(\?|$)/i.test(url)) return "该链接是 PDF，无法直接转文本；请改用 read_paper 或让用户框选对应页面。";
    const text = new TextDecoder().decode(buffer);
    if (/html/i.test(type) || /<html[\s>]/i.test(text)) {
      const doc = new DOMParser().parseFromString(text, "text/html");
      doc.querySelectorAll("script,style,noscript,svg").forEach((n) => n.remove());
      const clean = normalizeSpace(doc.body?.textContent || "");
      return truncate(clean, 8000) || "（页面无可读文本）";
    }
    return truncate(normalizeSpace(text), 8000);
  } finally {
    clearTimeout(timer);
  }
}

/** 工具循环：模型要工具就执行并回喂，直到给出最终答案或达上限。 */
export async function toolLoop({ client, messages, tools, model, paperModel, retriever, target, signal, maxTokens, maxRounds = 4, onStatus }) {
  const history = [...messages];
  for (let round = 0; round < maxRounds; round += 1) {
    onStatus?.(round === 0 ? "AI 正在查资料…" : "AI 继续推理…");
    const result = await client.chatRaw({ messages: history, tools, model, target, signal, maxTokens });
    if (!result.toolCalls?.length) return { text: result.text || "", history, toolsDropped: Boolean(result.toolsDropped), truncated: Boolean(result.truncated) };
    history.push({ role: "assistant", content: result.text || "", tool_calls: result.toolCalls });
    for (const call of result.toolCalls) {
      onStatus?.(`AI 调用 ${call.function?.name}…`);
      const output = await execTool(call, { model: paperModel, retriever });
      history.push({ role: "tool", tool_call_id: call.id, name: call.function?.name, content: String(output) });
    }
  }
  onStatus?.("");
  const final = await client.chatRaw({ messages: history, model, target, signal, maxTokens });
  return { text: final.text || "", history, toolsDropped: false };
}
