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
  return /(unknown variant|deserialize|invalid.*content|content.*invalid|expected one of)/i.test(String(message || ""));
}

/** openai ↔ anthropic 互换（gemini 归 openai）。 */
export function flipKind(kind) {
  return kind === "anthropic" ? "openai" : "anthropic";
}

function trimBase(baseUrl) {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export function chatUrl({ kind, baseUrl, model, stream = false }) {
  const base = trimBase(baseUrl);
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

export function buildChatBody({ kind, model, messages, stream = false, temperature = 0.2, maxTokens }) {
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
    return body;
  }
  const body = {
    model,
    messages: list.map((m) => ({ role: m.role, content: normalizeContent("openai", m.content) })),
    temperature,
    stream
  };
  if (maxTokens) body.max_tokens = maxTokens;
  return body;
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
