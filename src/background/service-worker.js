/**
 * Service worker：唯一持有密钥、唯一发模型的网络请求。
 * 页面通过长连接 port 发消息，SW 把 SSE 增量原样回传，便于侧栏流式渲染。
 */

import { buildChatRequest, buildHeaders, consumeSse, effectiveKind, embeddingUrl, extractDelta, extractError, extractEmbedding, extractToolCalls, modalEmbeddingUrl } from "../core/provider.js";
import { isPaperUrl } from "../core/url.js";
import { DEFAULT_SETTINGS, normalizeSettings, visionCustom } from "../core/settings.js";
import { looksLikeRefusal, looksLikeVisionError, probeMessages } from "../core/vision-probe.js";

const inflight = new Map();
const MAX_BODY_BYTES = 32 * 1024 * 1024;

chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setTitle({ title: "AI 论文阅读助手" });
});

chrome.action.onClicked.addListener((tab) => {
  // 在 PDF / arXiv 页面点图标：直接把这篇在线论文接进阅读器。
  const source = isPaperUrl(tab?.url) ? tab.url : "";
  const target = chrome.runtime.getURL("src/reader/reader.html") + (source ? `?url=${encodeURIComponent(source)}` : "");
  chrome.tabs.create({ url: target });
});

// 可选：浏览器里直接打开 PDF 链接时，自动接到本阅读器（默认关，设置里开启）。
chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  if (details.frameId !== 0 || !isPaperUrl(details.url)) return;
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings?.autoOpenPdf) return;
  const target = chrome.runtime.getURL("src/reader/reader.html") + `?url=${encodeURIComponent(details.url)}`;
  chrome.tabs.update(details.tabId, { url: target });
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "apr-ai") return;
  const controllers = new Set();

  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "ping") return;
    if (message.type === "abort") {
      inflight.get(message.id)?.abort();
      inflight.delete(message.id);
      return;
    }
    if (message.type === "chat") {
      const controller = new AbortController();
      inflight.set(message.id, controller);
      controllers.add(controller);
      runChat(message, controller, port).finally(() => {
        inflight.delete(message.id);
        controllers.delete(controller);
      });
      return;
    }
    if (message.type === "embed") {
      const controller = new AbortController();
      inflight.set(message.id, controller);
      controllers.add(controller);
      runEmbed(message, controller, port).finally(() => {
        inflight.delete(message.id);
        controllers.delete(controller);
      });
    }
  });

  port.onDisconnect.addListener(() => {
    for (const controller of controllers) controller.abort();
    controllers.clear();
  });
});

async function readSettings() {
  const stored = await chrome.storage.local.get("settings");
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...(stored.settings || {}) });
}

function post(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // 页面已关闭
  }
}

async function runChat(message, controller, port, retried = false) {
  const { id } = message;
  try {
    const settings = await readSettings();
    let endpoint = {
      kind: effectiveKind(settings.kind, settings.baseUrl),
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      // 只接受字符串覆盖：调用方误把对象（如论文模型）传进来时回退到设置里的模型名
      model: (typeof message.model === "string" && message.model.trim()) || settings.model
    };
    if (message.target === "vision") {
      const resolved = await resolveVision(settings, port);
      if (!resolved) {
        post(port, { type: "error", id, message: "聊天模型不支持识图，且没有可用的视觉模型：请在设置里填写视觉模型（可单独配接口）。" });
        return;
      }
      endpoint = resolved;
    }
    if (!endpoint.baseUrl || !endpoint.model) {
      post(port, { type: "error", id, message: "还没有配置模型接口，请在侧栏「设置」里填写 Base URL 与模型名。" });
      return;
    }
    let tools = message.tools || undefined;
    let toolsDropped = false;
    const caps = (await chrome.storage.local.get("modelCaps")).modelCaps || {};
    const requested = message.maxTokens ?? settings.maxTokens;
    let maxTokens = requested === 0 ? (caps[endpoint.model] || 32000) : (requested || 8192); // 0 = 放开：从探顶值开始
    for (let attempt = 0; ; attempt += 1) {
    const request = buildChatRequest({
      kind: endpoint.kind,
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      model: endpoint.model,
      messages: message.messages || [],
      tools,
      stream: message.stream !== false,
      temperature: message.temperature ?? settings.temperature,
      maxTokens
    });

    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let detail = text.slice(0, 800);
      try {
        detail = extractError(JSON.parse(text), detail);
      } catch { /* 保留原始文本 */ }
      // 手动认定聊天能识图但实际不吃图：400/视觉类报错时回落视觉模型，并纠正结论
      const backup = visionCustom(settings);
      if (message.target === "vision" && endpoint.source === "chat" && attempt === 0 && backup &&
          (response.status === 400 || looksLikeVisionError(text))) {
        await learnVision(port, { chatCanSee: false, chatVisionFailed: true });
        endpoint = backup;
        continue;
      }
      // 超模型输出上限：折半重试并记住该模型上限
      if (response.status === 400 && /max_tokens|maximum|exceed|too large/i.test(text) && maxTokens > 512) {
        maxTokens = Math.floor(maxTokens / 2);
        continue;
      }
      // 模型不支持 tools+图片：去掉 tools 降级重试，并告知页面可做两段式补偿
      if (attempt < 2 && tools?.length && response.status === 400) {
        tools = undefined;
        toolsDropped = true;
        continue;
      }
      const where = (() => { try { const u = new URL(request.url); return `${u.host}${u.pathname}`; } catch { return request.url; } })();
      post(port, { type: "error", id, message: `HTTP ${response.status}：${detail || "请求失败"}（${where}）` });
      return;
    }

    const streaming = message.stream !== false;
    if (!streaming) {
      const json = await response.json();
      const text = extractDelta(endpoint.kind, json);
      rememberCap(endpoint.model, maxTokens);
      const toolCalls = extractToolCalls(endpoint.kind, json);
      const truncated = isTruncated(endpoint.kind, json);
      // 非流式（工具循环）同样处理拒答回落
      const backupNonStream = visionCustom(settings);
      if (!toolCalls.length && message.target === "vision" && endpoint.source === "chat" &&
          attempt < 2 && backupNonStream && looksLikeRefusal(text)) {
        await learnVision(port, { chatCanSee: false, chatVisionFailed: true });
        endpoint = backupNonStream;
        continue;
      }
      post(port, { type: "done", id, text: text || "", toolCalls, toolsDropped, truncated });
      return;
    }

    if (!response.body) {
      post(port, { type: "error", id, message: "响应没有可读的流。" });
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";
    let truncated = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_BODY_BYTES) {
        controller.abort();
        throw new Error("响应超过 32MB，已中止");
      }
      buffer = consumeSse(buffer, (data) => {
        if (data.trim() === "[DONE]") return;
        try {
          const json = JSON.parse(data);
          if (isTruncated(endpoint.kind, json)) truncated = true;
          const delta = extractDelta(endpoint.kind, json);
          if (delta) {
            full += delta;
            post(port, { type: "delta", id, text: delta });
          }
        } catch {
          // 注释行/心跳：忽略
        }
      });
    }
    // 流结束仍为空（多为协议形状不匹配导致增量解析不出）：换形状重试一次
    if (!full && message.target === "vision" && attempt < 2) {
      endpoint = { ...endpoint, kind: flipKind(endpoint.kind) };
      post(port, { type: "restart", id });
      continue;
    }
    // 聊天模型 200 但拒答"看不到图"：清屏回落视觉模型重来
    const refusalBackup = visionCustom(settings);
    if (message.target === "vision" && endpoint.source === "chat" && attempt < 2 &&
        refusalBackup && looksLikeRefusal(full)) {
      await learnVision(port, { chatCanSee: false, chatVisionFailed: true });
      endpoint = refusalBackup;
      post(port, { type: "restart", id });
      continue;
    }
    await rememberCap(endpoint.model, maxTokens);
    post(port, { type: "done", id, text: full, truncated });
    return;
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      post(port, { type: "done", id, text: "", aborted: true });
      return;
    }
    // 网络层瞬时失败（Failed to fetch）自动重试一次
    if (!retried && /failed to fetch|network|load failed/i.test(String(error?.message || ""))) {
      retried = true;
      await new Promise((r) => setTimeout(r, 1200));
      return runChat(message, controller, port, true);
    }
    const where = (() => { try { const u = new URL(request.url); return `${u.host}${u.pathname}`; } catch { return ""; } })();
    post(port, { type: "error", id, message: `${error?.message || String(error)}${where ? `（${where}）` : ""}——多为系统代理拦截/节点故障；可临时关代理或在代理规则直连 aliyuncs.com` });
  }
}

/**
 * 视觉路由：聊天模型先试；探测发现不会识图就回落单独视觉模型，并把结论写回设置。
 * 结论缓存后不再重复探测。
 */
async function rememberCap(model, maxTokens) {
  if (!model || !maxTokens) return;
  const stored = await chrome.storage.local.get("modelCaps");
  const caps = stored.modelCaps || {};
  if (caps[model] === maxTokens) return;
  caps[model] = maxTokens;
  await chrome.storage.local.set({ modelCaps: caps });
}

function isTruncated(kind, json) {
  if (!json) return false;
  if (kind === "anthropic") return json.stop_reason === "max_tokens";
  if (kind === "gemini") return json.candidates?.[0]?.finishReason === "MAX_TOKENS";
  return json.choices?.[0]?.finish_reason === "length";
}

async function resolveVision(settings, port) {
  const chat = settings.baseUrl && settings.model && (settings.apiKey || isLocalBase(settings.baseUrl))
    ? { kind: effectiveKind(settings.kind, settings.baseUrl), baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model, source: "chat" }
    : null;
  const custom = visionCustom(settings);

  if (settings.chatCanSee && chat) return chat;
  if (settings.chatVisionFailed) return custom;
  if (!chat) return custom;

  const probe = await probeChatVision(chat);
  if (probe === "ok") {
    await learnVision(port, { chatCanSee: true, chatVisionFailed: false });
    return chat;
  }
  if (probe === "no-vision") {
    await learnVision(port, { chatCanSee: false, chatVisionFailed: true });
    return custom;
  }
  // 网络等临时故障：不下结论，有视觉就用视觉，否则让真实请求去报错
  return custom || chat;
}

async function probeChatVision(endpoint) {
  try {
    const request = buildChatRequest({
      kind: endpoint.kind,
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      model: endpoint.model,
      messages: probeMessages(),
      stream: false,
      temperature: 0,
      maxTokens: 24
    });
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body)
    });
    if (!response.ok) {
      const raw = await response.text().catch(() => "");
      return looksLikeVisionError(raw) || response.status === 400 ? "no-vision" : "unknown";
    }
    const text = extractDelta(endpoint.kind, await response.json());
    return looksLikeRefusal(text) ? "no-vision" : "ok";
  } catch {
    return "unknown";
  }
}

async function learnVision(port, patch) {
  const stored = await chrome.storage.local.get("settings");
  const settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}), ...patch };
  await chrome.storage.local.set({ settings });
  post(port, { type: "visionLearned", ...patch });
}

function isLocalBase(baseUrl) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(`${String(baseUrl || "").replace(/\/?$/, "/")}`);
}

async function runEmbed(message, controller, port) {
  const { id } = message;
  try {
    const settings = await readSettings();
    const baseUrl = settings.embedBaseUrl || settings.baseUrl;
    const apiKey = settings.embedApiKey || settings.apiKey;
    if (!settings.embedModel || !baseUrl) {
      post(port, { type: "error", id, message: "还没有配置 embedding 模型。" });
      return;
    }
    const texts = message.texts || [];
    const headers = buildHeaders({ kind: "openai", apiKey });

    if (settings.embedMode === "ark-multimodal") {
      // 火山 Ark 的多模态 embedding 一次只接受一条文本，端点也不同，这里并发 3 条。
      const vectors = await mapLimit(texts, 3, async (text) => {
        const response = await fetch(modalEmbeddingUrl(baseUrl), {
          method: "POST",
          headers,
          body: JSON.stringify({ model: settings.embedModel, input: [{ type: "text", text }] }),
          signal: controller.signal
        });
        if (!response.ok) {
          const raw = await response.text().catch(() => "");
          throw new Error(`Embedding HTTP ${response.status}：${raw.slice(0, 300)}`);
        }
        const vector = extractEmbedding(await response.json());
        if (!vector) throw new Error("Embedding 响应里没有向量");
        return vector;
      });
      post(port, { type: "vectors", id, vectors });
      return;
    }

    const response = await fetch(embeddingUrl(baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ model: settings.embedModel, input: texts }),
      signal: controller.signal
    });
    if (!response.ok) {
      const raw = await response.text().catch(() => "");
      post(port, { type: "error", id, message: `Embedding HTTP ${response.status}：${raw.slice(0, 300)}` });
      return;
    }
    const json = await response.json();
    const vectors = (json?.data || []).map((item) => item?.embedding).filter(Array.isArray);
    post(port, { type: "vectors", id, vectors });
  } catch (error) {
    if (error?.name === "AbortError") return;
    post(port, { type: "error", id, message: error?.message || String(error) });
  }
}

async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
