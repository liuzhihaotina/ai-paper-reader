/** 页面 ↔ service worker 的流式通道。 */

export class AiClient {
  constructor() {
    this.port = null;
    this.pending = new Map();
  }

  connect() {
    if (this.port) return this.port;
    this.port = chrome.runtime.connect({ name: "apr-ai" });
    // MV3 SW 空闲 30s 会被杀：工具循环轮次间隙靠心跳保活
    this.keepalive = setInterval(() => {
      try { this.port?.postMessage({ type: "ping" }); } catch { /* 已断开 */ }
    }, 20000);
    this.port.onMessage.addListener((message) => this.dispatch(message));
    this.port.onDisconnect.addListener(() => {
      clearInterval(this.keepalive);
      this.port = null;
      for (const entry of this.pending.values()) {
        entry.reject(new Error("与后台的连接已断开，请刷新页面。"));
      }
      this.pending.clear();
    });
    return this.port;
  }

  dispatch(message) {
    const entry = this.pending.get(message?.id);
    if (!entry) return;
    if (message.type === "restart") {
      entry.text = "";
      entry.onRestart?.();
      return;
    }
    if (message.type === "delta") {
      entry.text += message.text || "";
      entry.onDelta?.(message.text || "");
      return;
    }
    if (message.type === "done") {
      this.pending.delete(message.id);
      entry.onMeta?.({ truncated: Boolean(message.truncated) });
      entry.resolve(entry.raw
        ? { text: message.text ?? entry.text, toolCalls: message.toolCalls || [], toolsDropped: Boolean(message.toolsDropped), truncated: Boolean(message.truncated) }
        : (message.text ?? entry.text));
      return;
    }
    if (message.type === "vectors") {
      this.pending.delete(message.id);
      entry.resolve(message.vectors || []);
      return;
    }
    if (message.type === "visionLearned") {
      this.onVisionLearned?.(message);
      return;
    }
    if (message.type === "error") {
      this.pending.delete(message.id);
      entry.reject(new Error(message.message || "模型请求失败"));
    }
  }

  chat({ messages, stream = true, onDelta, onRestart, onMeta, signal, temperature, maxTokens, model, target, tools, raw = false }) {
    const id = crypto.randomUUID();
    const port = this.connect();
    return new Promise((resolve, reject) => {
      const entry = { text: "", onDelta, onRestart, onMeta, resolve, reject, raw };
      this.pending.set(id, entry);
      if (signal) {
        if (signal.aborted) {
          this.pending.delete(id);
          reject(abortError());
          return;
        }
        signal.addEventListener("abort", () => {
          port.postMessage({ type: "abort", id });
          this.pending.delete(id);
          reject(abortError());
        }, { once: true });
      }
      port.postMessage({ type: "chat", id, messages, stream, temperature, maxTokens, model, target, tools });
    });
  }

  async ask(messages, { temperature, maxTokens, model, target } = {}) {
    return this.chat({ messages, stream: false, temperature, maxTokens, model, target });
  }

  /** 带工具循环用的原始返回：{text, toolCalls}。 */
  async chatRaw(options) {
    return this.chat({ ...options, stream: false, raw: true });
  }

  async embed(texts) {
    const id = crypto.randomUUID();
    const port = this.connect();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, text: "" });
      port.postMessage({ type: "embed", id, texts });
    });
  }
}

function abortError() {
  const error = new Error("已停止");
  error.name = "AbortError";
  return error;
}
