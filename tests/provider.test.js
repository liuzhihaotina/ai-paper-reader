import test from "node:test";
import assert from "node:assert/strict";
import {
  buildChatRequest,
  normalizeContent,
  chatUrl,
  consumeSse,
  extractDelta,
  extractEmbedding,
  modalEmbeddingUrl,
  embeddingUrl
} from "../src/core/provider.js";

test("OpenAI 兼容 URL 拼接不重复", () => {
  assert.equal(chatUrl({ kind: "openai", baseUrl: "https://api.deepseek.com/v1" }), "https://api.deepseek.com/v1/chat/completions");
  assert.equal(chatUrl({ kind: "openai", baseUrl: "https://x/v1/chat/completions" }), "https://x/v1/chat/completions");
  assert.equal(embeddingUrl("https://ark.cn-beijing.volces.com/api/v3"), "https://ark.cn-beijing.volces.com/api/v3/embeddings");
  assert.equal(modalEmbeddingUrl("https://ark.cn-beijing.volces.com/api/v3"), "https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal");
});

test("Anthropic 与 Gemini 请求形状", () => {
  const claude = buildChatRequest({
    kind: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "k",
    model: "claude", messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }],
    maxTokens: 100
  });
  assert.equal(claude.url, "https://api.anthropic.com/v1/messages");
  assert.equal(claude.headers["x-api-key"], "k");
  assert.equal(claude.body.system, "sys");
  assert.equal(claude.body.max_tokens, 100);

  const gemini = buildChatRequest({
    kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com", apiKey: "g",
    model: "gemini-2.5-flash", messages: [{ role: "user", content: "hi" }], stream: true
  });
  assert.match(gemini.url, /streamGenerateContent\?alt=sse$/);
  assert.equal(gemini.body.contents[0].role, "user");
});

test("SSE 跨块拼接与多行 data", () => {
  let events = [];
  let rest = consumeSse('data: {"a":1}\n\ndata: {"b"', (data) => events.push(data));
  assert.deepEqual(events, ['{"a":1}']);
  rest = consumeSse(`${rest}:2}\n\n`, (data) => events.push(data));
  assert.deepEqual(events, ['{"a":1}', '{"b":2}']);
  assert.equal(rest, "");
});

test("各家流式增量解析", () => {
  assert.equal(extractDelta("openai", { choices: [{ delta: { content: "hi" } }] }), "hi");
  assert.equal(extractDelta("anthropic", { type: "content_block_delta", delta: { text: "hi" } }), "hi");
  assert.equal(extractDelta("gemini", { candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }), "ab");
  assert.equal(extractDelta("openai", { choices: [{ message: { content: "full" } }] }), "full");
});

test("两种 embedding 响应形状", () => {
  assert.deepEqual(extractEmbedding({ data: [{ embedding: [1, 2] }] }), [1, 2]);
  assert.deepEqual(extractEmbedding({ data: { embedding: [3, 4] } }), [3, 4]);
  assert.equal(extractEmbedding({ data: [] }), null);
});

test("图片消息三家格式转换", () => {
  const content = [{ type: "text", text: "看图" }, { type: "image", mime: "image/png", base64: "QUJD" }];
  const openai = normalizeContent("openai", content);
  assert.equal(openai[1].type, "image_url");
  assert.equal(openai[1].image_url.url, "data:image/png;base64,QUJD");
  const claude = normalizeContent("anthropic", content);
  assert.equal(claude[1].source.media_type, "image/png");
  assert.equal(claude[1].source.data, "QUJD");
  const gemini = normalizeContent("gemini", content);
  assert.equal(gemini[1].inline_data.data, "QUJD");
  assert.equal(normalizeContent("openai", "纯文本"), "纯文本");
});

test("带图片的聊天请求体", () => {
  const messages = [{ role: "user", content: [{ type: "text", text: "拆公式" }, { type: "image", mime: "image/jpeg", base64: "eA==" }] }];
  const req = buildChatRequest({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "vl", messages });
  assert.equal(req.body.messages[0].content[1].image_url.url, "data:image/jpeg;base64,eA==");
  const gem = buildChatRequest({ kind: "gemini", baseUrl: "https://g", apiKey: "k", model: "m", messages });
  assert.equal(gem.body.contents[0].parts[1].inline_data.mime_type, "image/jpeg");
});

test("识图探测：拒答与视觉报错判定", async () => {
  const { looksLikeRefusal, looksLikeVisionError, probeMessages } = await import("../src/core/vision-probe.js");
  assert.equal(looksLikeRefusal("Red"), false);
  assert.equal(looksLikeRefusal("红色"), false);
  assert.equal(looksLikeRefusal("I cannot view images."), true);
  assert.equal(looksLikeRefusal("抱歉，我无法查看图片"), true);
  assert.equal(looksLikeRefusal(""), true);
  assert.equal(looksLikeVisionError("model does not support image input"), true);
  assert.equal(looksLikeVisionError("rate limit exceeded"), false);
  const messages = probeMessages();
  assert.equal(messages[0].content[1].type, "image");
});

test("跨形状图片块兜底转换", () => {
  const anthropicShape = [{ type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }];
  const openai = normalizeContent("openai", anthropicShape);
  assert.equal(openai[0].type, "image_url");
  assert.equal(openai[0].image_url.url, "data:image/png;base64,QUJD");
  const openaiShape = [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,eA==" } }];
  const claude = normalizeContent("anthropic", openaiShape);
  assert.equal(claude[0].source.media_type, "image/jpeg");
  assert.equal(claude[0].source.data, "eA==");
});

test("inferKind 按主机推断协议", async () => {
  const { inferKind } = await import("../src/core/provider.js");
  assert.equal(inferKind("https://api.anthropic.com"), "anthropic");
  assert.equal(inferKind("https://generativelanguage.googleapis.com/v1beta"), "gemini");
  assert.equal(inferKind("https://api.deepseek.com/v1"), "openai");
  assert.equal(inferKind("http://127.0.0.1:11434/v1"), "openai");
});

test("effectiveKind 纠正主机错配 + 形状报错判定", async () => {
  const { effectiveKind, looksLikeShapeError, flipKind } = await import("../src/core/provider.js");
  assert.equal(effectiveKind("anthropic", "https://api.anthropic.com"), "anthropic");
  assert.equal(effectiveKind("anthropic", "https://apidock.ai/v1"), "openai");
  assert.equal(effectiveKind("anthropic", "http://127.0.0.1:8080/v1"), "openai");
  assert.equal(effectiveKind("gemini", "https://api.deepseek.com/v1"), "openai");
  assert.equal(effectiveKind("openai", "https://api.anthropic.com"), "openai");
  assert.equal(looksLikeShapeError("unknown variant `image`, expected one of `text`, `image_url`, `file`"), true);
  assert.equal(looksLikeShapeError("rate limit"), false);
  assert.equal(looksLikeShapeError("Invalid content: tools not supported with image"), false);
  assert.equal(flipKind("openai"), "anthropic");
  assert.equal(flipKind("anthropic"), "openai");
});

test("buildChatRequest 发送前兜底归一（幂等）", () => {
  const raw = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }] }];
  const req = buildChatRequest({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "m", messages: raw });
  assert.equal(req.body.messages[0].content[0].type, "image_url");
  const again = buildChatRequest({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "m", messages: req.body.messages });
  assert.equal(again.body.messages[0].content[0].image_url.url, "data:image/png;base64,QUJD");
});

test("百炼 maas 主机自动补 compatible-mode 路径", () => {
  assert.equal(
    chatUrl({ kind: "openai", baseUrl: "https://ws-x.cn-beijing.maas.aliyuncs.com", model: "m" }),
    "https://ws-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions"
  );
  assert.equal(
    chatUrl({ kind: "openai", baseUrl: "https://ws-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", model: "m" }),
    "https://ws-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions"
  );
});

test("openai 工具循环字段保留", () => {
  const messages = [
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read_paper", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", name: "read_paper", content: "text" }
  ];
  const req = buildChatRequest({ kind: "openai", baseUrl: "https://x/v1", apiKey: "k", model: "m", messages });
  assert.equal(req.body.messages[0].tool_calls[0].id, "c1");
  assert.equal(req.body.messages[1].tool_call_id, "c1");
});

test("sanitizeSvg 容忍未闭合截断", async () => {
  const { sanitizeSvg } = await import("../src/core/sanitize.js");
  const out = sanitizeSvg("<svg viewBox='0 0 10 10'><rect x='1' y='1' width='2' height='2'/><text x='1' y='5'>中文");
  assert.match(out, /<svg/);
  assert.match(out, /<\/svg>/);
  assert.match(out, /中文/);
});
