/**
 * 模型提供方适配层：只负责"把统一消息变成各家 HTTP 请求"，以及解析流式增量。
 * 网络请求在 background service worker 里发，页面拿不到密钥。
 */

export const PROVIDER_PRESETS = [
  { id: "openai", label: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "deepseek", label: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "bailian", label: "阿里云百炼", kind: "openai", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "openrouter", label: "OpenRouter", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { id: "ollama", label: "Ollama（本地）", kind: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
  { id: "anthropic", label: "Anthropic Claude", kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-20250514" },
  { id: "gemini", label: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash" }
];

export function presetById(id) {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) || PROVIDER_PRESETS[0];
}

/** 已知厂商主机 → 协议；其余（自建/代理）默认 OpenAI 兼容。 */
export function inferKind(baseUrl) {
  const base = String(baseUrl || "");
  if (/anthropic\.com/i.test(base)) return "anthropic";
  if (/generativelanguage\.googleapis\.com/i.test(base)) return "gemini";
  return "openai";
}

/**
 * 线上协议：用户选的协议若与主机明显不符（如 anthropic 配到兼容接口/代理），
 * 按主机纠正。anthropic 文本块在兼容接口上能通过、只有图片块 422，正是这种错配。
 */
export function effectiveKind(kind, baseUrl) {
  const base = String(baseUrl || "");
  if (kind === "anthropic" && !/anthropic\.com/i.test(base)) return "openai";
  if (kind === "gemini" && !/generativelanguage\.googleapis\.com/i.test(base)) return "openai";
  return kind || "openai";
}

/** 形状类报错：换一种协议形状重试有望成功。 */
export function looksLikeShapeError(message) {
  // 只认明确的"变体/反序列化"错配；generic invalid content 不算（避免误翻协议）
  return /(unknown variant|expected one of|deserialize)/i.test(String(message || ""));
}

/** openai ↔ anthropic 互换（gemini 归 openai）。 */
export function flipKind(kind) {
  return kind === "anthropic" ? "openai" : "anthropic";
}

function trimBase(baseUrl) {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export function chatUrl({ kind, baseUrl, model, stream = false }) {
  let base = trimBase(baseUrl);
  // 百炼 workspace 主机必须走 /compatible-mode/v1，漏写时自动补
  if (/maas\.aliyuncs\.com/i.test(base) && !/\/compatible-mode/.test(base)) base += "/compatible-mode/v1";
  if (kind === "anthropic") {
    if (/\/v1\/messages$/.test(base)) return base;
    if (/\/v1$/.test(base)) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (kind === "gemini") {
    const name = String(model || "").replace(/^models\//, "");
    const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    return `${base}/v1beta/models/${encodeURIComponent(name)}:${action}`;
  }
  if (/\/chat\/completions$/.test(base)) return base;
  return `${base}/chat/completions`;
}

export function embeddingUrl(baseUrl) {
  const base = trimBase(baseUrl);
  if (/\/embeddings$/.test(base)) return base;
  return `${base}/embeddings`;
}

/** 火山 Ark 多模态 embedding：模型只接受单条 input，且路径不同。 */
export function modalEmbeddingUrl(baseUrl) {
  const base = trimBase(baseUrl);
  if (/\/embeddings\/multimodal$/.test(base)) return base;
  return `${base}/embeddings/multimodal`;
}

export function buildHeaders({ kind, apiKey }) {
  const headers = { "Content-Type": "application/json" };
  const key = String(apiKey || "").trim();
  if (kind === "anthropic") {
    if (key) headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
    return headers;
  }
  if (kind === "gemini") {
    if (key) headers["x-goog-api-key"] = key;
    return headers;
  }
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

/** 统一消息内容 → 各家格式。图片统一为 {type:"image", mime, base64}。 */
export function normalizeContent(kind, content) {
  if (typeof content === "string") return content;
  const parts = Array.isArray(content) ? content : [{ type: "text", text: String(content ?? "") }];
  if (kind === "anthropic") {
    return parts.map((part) => {
      if (part.type === "image" || part.type === "image_url" || part.source?.data) {
        const url = part.image_url?.url || "";
        const match = url.match(/^data:([^;]+);base64,(.*)$/);
        return {
          type: "image",
          source: {
            type: "base64",
            media_type: part.mime || part.source?.media_type || match?.[1] || "image/png",
            data: part.base64 || part.source?.data || match?.[2] || ""
          }
        };
      }
      return { type: "text", text: part.text || "" };
    });
  }
  if (kind === "gemini") {
    return parts.map((part) => part.type === "image"
      ? { inline_data: { mime_type: part.mime || "image/png", data: part.base64 } }
      : { text: part.text || "" });
  }
  return parts.map((part) => {
    if (part.type === "image" || part.type === "image_url" || part.source?.data) {
      const mime = part.mime || part.source?.media_type || "image/png";
      const data = part.base64 || part.source?.data || "";
      const url = part.image_url?.url || `data:${mime};base64,${data}`;
      return { type: "image_url", image_url: { url } };
    }
    return { type: "text", text: part.text || "" };
  });
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
  }
  return "";
}

export function buildChatBody({ kind, model, messages, stream = false, temperature = 0.2, maxTokens, tools }) {
  const list = Array.isArray(messages) ? messages : [];
  if (kind === "anthropic") {
    const system = list.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n\n");
    const body = {
      model,
      max_tokens: maxTokens || 4096,
      temperature,
      messages: list.filter((m) => m.role !== "system").map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: normalizeContent("anthropic", m.content)
      }))
    };
    if (system) body.system = system;
    if (stream) body.stream = true;
    if (tools?.length) {
      body.tools = tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
      body.messages = anthropicToolMessages(list);
    }
    return body;
  }
  if (kind === "gemini") {
    const system = list.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n\n");
    const body = {
      contents: list.filter((m) => m.role !== "system").map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: Array.isArray(m.content) ? normalizeContent("gemini", m.content) : [{ text: textOf(m.content) }]
      })),
      generationConfig: { temperature }
    };
    if (maxTokens) body.generationConfig.maxOutputTokens = maxTokens;
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools?.length) {
      body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters })) }];
      body.contents = geminiToolContents(list);
    }
    return body;
  }
  const body = {
    model,
    messages: list.map((m) => {
      const out = { role: m.role, content: normalizeContent("openai", m.content) };
      // 工具循环字段必须保留，否则 DeepSeek 等会 422 missing tool_call_id
      if (m.tool_calls) out.tool_calls = m.tool_calls;
      if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
      if (m.name) out.name = m.name;
      return out;
    }),
    temperature,
    stream
  };
  if (maxTokens) body.max_tokens = maxTokens;
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  return body;
}

/** anthropic：tool_calls → tool_use 块；role:tool → user 的 tool_result 块。 */
function anthropicToolMessages(list) {
  const out = [];
  for (const m of list.filter((x) => x.role !== "system")) {
    if (m.role === "tool") {
      out.push({ role: "user", content: [{ type: "tool_result", tool_use_id: m.tool_call_id, content: String(m.content || "") }] });
    } else if (m.role === "assistant" && m.tool_calls?.length) {
      const blocks = [];
      if (m.content) blocks.push({ type: "text", text: String(m.content) });
      for (const call of m.tool_calls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: safeArgs(call.function.arguments) });
      }
      out.push({ role: "assistant", content: blocks });
    } else {
      out.push({ role: m.role === "assistant" ? "assistant" : "user", content: normalizeContent("anthropic", m.content) });
    }
  }
  return out;
}

/** gemini：tool_calls → functionCall parts；role:tool → functionResponse parts。 */
function geminiToolContents(list) {
  const out = [];
  for (const m of list.filter((x) => x.role !== "system")) {
    if (m.role === "tool") {
      out.push({ role: "user", parts: [{ functionResponse: { name: m.name || "tool", response: { result: String(m.content || "") } } }] });
    } else if (m.role === "assistant" && m.tool_calls?.length) {
      const parts = [];
      if (m.content) parts.push({ text: String(m.content) });
      for (const call of m.tool_calls) parts.push({ functionCall: { name: call.function.name, args: safeArgs(call.function.arguments) } });
      out.push({ role: "model", parts });
    } else {
      out.push({ role: m.role === "assistant" ? "model" : "user", parts: Array.isArray(m.content) ? normalizeContent("gemini", m.content) : [{ text: textOf(m.content) }] });
    }
  }
  return out;
}

function safeArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}

/** 非流式响应里的工具调用，归一为 OpenAI 形状。 */
export function extractToolCalls(kind, json) {
  if (!json) return [];
  if (kind === "anthropic") {
    return (json.content || []).filter((b) => b.type === "tool_use")
      .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
  }
  if (kind === "gemini") {
    return (json.candidates?.[0]?.content?.parts || []).filter((p) => p.functionCall)
      .map((p, i) => ({ id: `call_${i}`, type: "function", function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) } }));
  }
  return json.choices?.[0]?.message?.tool_calls || [];
}

export function buildChatRequest(options) {
  const kind = options.kind || "openai";
  const body = buildChatBody({ ...options, kind });
  // 发送前兜底：任何路径漏转换的图片块，在这里按目标协议再归一一次（幂等）
  if (kind === "openai" && Array.isArray(body.messages)) {
    body.messages = body.messages.map((m) => ({ ...m, content: normalizeContent("openai", m.content) }));
  } else if (kind === "anthropic" && Array.isArray(body.messages)) {
    body.messages = body.messages.map((m) => ({ ...m, content: normalizeContent("anthropic", m.content) }));
  }
  return {
    url: chatUrl(options),
    method: "POST",
    headers: buildHeaders({ kind, apiKey: options.apiKey }),
    body
  };
}

/** SSE：返回本次没处理完的尾巴，下次 feed 继续。 */
export function consumeSse(buffer, onEvent) {
  let rest = String(buffer ?? "");
  while (true) {
    const match = rest.match(/\r?\n\r?\n/);
    if (!match) break;
    const rawEvent = rest.slice(0, match.index);
    rest = rest.slice(match.index + match[0].length);
    const data = rawEvent
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data) onEvent(data);
  }
  return rest;
}

export function extractDelta(kind, json) {
  if (!json || typeof json !== "object") return "";
  if (kind === "anthropic") {
    if (json.type === "content_block_delta") return json.delta?.text || "";
    if (json.type === "message" || json.content) {
      return (json.content || []).map((block) => block?.text || "").join("") || json.delta?.text || "";
    }
    return "";
  }
  if (kind === "gemini") {
    const parts = json.candidates?.[0]?.content?.parts || [];
    return parts.map((part) => part?.text || "").join("");
  }
  const choice = json.choices?.[0];
  const content = choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
  return textOf(content);
}

export function extractError(json, fallback = "") {
  if (!json) return fallback;
  if (typeof json === "string") return json;
  return json.error?.message || json.message || json.error || fallback;
}

export function extractEmbedding(json) {
  const vector = json?.data?.[0]?.embedding ?? json?.data?.embedding;
  return Array.isArray(vector) ? vector : null;
}
