import test from "node:test";
import assert from "node:assert/strict";
import {
  buildChatRequest,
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
