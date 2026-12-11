/**
 * Service worker：唯一持有密钥、唯一发模型的网络请求。
 * 页面通过长连接 port 发消息，SW 把 SSE 增量原样回传，便于侧栏流式渲染。
 */

import { buildChatRequest, buildHeaders, consumeSse, embeddingUrl, extractDelta, extractError, extractEmbedding, modalEmbeddingUrl } from "../core/provider.js";
import { isPaperUrl } from "../core/url.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../core/settings.js";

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

async function runChat(message, controller, port) {
  const { id } = message;
  try {
    const settings = await readSettings();
    if (!settings.baseUrl || !settings.model) {
      post(port, { type: "error", id, message: "还没有配置模型接口，请在侧栏「设置」里填写 Base URL 与模型名。" });
      return;
    }
    const request = buildChatRequest({
      kind: settings.kind,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: message.model || settings.model,
      messages: message.messages || [],
      stream: message.stream !== false,
      temperature: message.temperature ?? settings.temperature,
      maxTokens: message.maxTokens || settings.maxTokens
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
      post(port, { type: "error", id, message: `HTTP ${response.status}：${detail || "请求失败"}` });
      return;
    }

    const streaming = message.stream !== false;
    if (!streaming) {
      const json = await response.json();
      const text = extractDelta(settings.kind, json);
      post(port, { type: "done", id, text: text || "" });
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
          const delta = extractDelta(settings.kind, json);
          if (delta) {
            full += delta;
            post(port, { type: "delta", id, text: delta });
          }
        } catch {
          // 注释行/心跳：忽略
        }
      });
    }
    post(port, { type: "done", id, text: full });
  } catch (error) {
    if (error?.name === "AbortError") {
      post(port, { type: "done", id, text: "", aborted: true });
      return;
    }
    post(port, { type: "error", id, message: error?.message || String(error) });
  }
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
