import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { resetDbForTests, addVocab, deleteChat, getChat, getDoc, getTranslation, getVector, listDocs, listVocab, putChat, putDoc, putTranslation, putVector, removeVocab } from "../src/core/db.js";
import { DEFAULT_SETTINGS, isChatReady, isEmbedReady, isVisionReady, normalizeSettings, visionCustom, visionTarget, withPreset } from "../src/core/settings.js";
import { bilingualMarkdown, translationFilename, vocabCsv } from "../src/core/export.js";
import { arxivIdOf, basenameOf, isPaperUrl, normalizePdfUrl } from "../src/core/url.js";


test("设置：预设、夹取、就绪判断", () => {
  const settings = withPreset(normalizeSettings({}), "deepseek");
  assert.equal(settings.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(settings.kind, "openai");
  assert.equal(normalizeSettings({ temperature: 9 }).temperature, 1.5);
  assert.equal(isChatReady({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen" }), true);
  assert.equal(isChatReady({ baseUrl: "https://api.x/v1", model: "m" }), false);
  assert.equal(isChatReady({ baseUrl: "https://api.x/v1", model: "m", apiKey: "k" }), true);
  assert.equal(isEmbedReady({ ...DEFAULT_SETTINGS, embedEnabled: true, embedModel: "e", embedApiKey: "k" }), true);
  assert.equal(isVisionReady({ baseUrl: "https://api.x/v1", model: "m", apiKey: "k", visionModel: "vl" }), true);
  assert.equal(isVisionReady({ baseUrl: "https://api.x/v1", model: "m", apiKey: "k", visionModel: "" }), true);
  assert.equal(isVisionReady({ baseUrl: "", model: "" }), false);
});

test("visionTarget：自动探测语义 / 已确认能 / 已确认不能 / 自定义接口", () => {
  const chat = { baseUrl: "https://chat/v1", model: "text-model", apiKey: "ck", kind: "openai" };
  // 未知 → 先按聊天（SW 会探测）
  assert.equal(visionTarget(chat).source, "chat");
  // 已确认能识图
  assert.equal(visionTarget({ ...chat, chatCanSee: true }).model, "text-model");
  // 已确认不能 → 自定义视觉
  const failed = visionTarget({ ...chat, chatVisionFailed: true, visionModel: "vl", visionBaseUrl: "https://vis/v1", visionApiKey: "vk", visionKind: "gemini" });
  assert.equal(failed.source, "vision");
  assert.equal(failed.baseUrl, "https://vis/v1");
  assert.equal(failed.kind, "gemini");
  // 已确认不能且无视觉 → null
  assert.equal(visionTarget({ ...chat, chatVisionFailed: true }), null);
  // 自定义接口留空回落聊天凭据
  const custom = visionCustom({ ...chat, visionModel: "vl" });
  assert.equal(custom.baseUrl, "https://chat/v1");
  assert.equal(custom.apiKey, "ck");
  assert.equal(visionCustom(chat), null);
  // 聊天不可用时直接用自定义
  assert.equal(visionTarget({ baseUrl: "", model: "", visionModel: "vl", visionBaseUrl: "https://vis/v1", visionApiKey: "vk" }).source, "vision");
  // 聊天 anthropic + 视觉独立兼容接口 → 视觉协议按 URL 推断为 openai，不错配
  const mixed = visionTarget({ baseUrl: "https://api.anthropic.com", model: "claude", apiKey: "k", kind: "anthropic", chatVisionFailed: true, visionModel: "vl", visionBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", visionApiKey: "vk" });
  assert.equal(mixed.kind, "openai");
  // 显式 visionKind 优先
  assert.equal(visionTarget({ baseUrl: "https://api.anthropic.com", model: "c", apiKey: "k", kind: "anthropic", chatVisionFailed: true, visionModel: "vl", visionBaseUrl: "https://x/v1", visionApiKey: "vk", visionKind: "gemini" }).kind, "gemini");
  // 本地接口可无 key
  assert.ok(visionTarget({ baseUrl: "http://127.0.0.1:11434/v1", model: "llava" }));
});;

test("导出：双语 Markdown 分页", () => {
  const text = bilingualMarkdown({
    title: "T",
    blocks: [
      { page: 1, source: "Hello", translation: "你好" },
      { page: 2, source: "World", translation: "世界" }
    ]
  });
  assert.match(text, /^# T/);
  assert.match(text, /## 第 1 页/);
  assert.match(text, /> Hello/);
  assert.match(text, /你好/);
  assert.equal(translationFilename("a/b", "bilingual"), "a_b.bilingual.md");
});

test("链接归一：arXiv abs → pdf", () => {
  assert.equal(normalizePdfUrl("https://arxiv.org/abs/1706.03762v7"), "https://arxiv.org/pdf/1706.03762v7");
  assert.equal(normalizePdfUrl("https://arxiv.org/pdf/1706.03762"), "https://arxiv.org/pdf/1706.03762");
  assert.throws(() => normalizePdfUrl("file:///etc/passwd"));
  assert.equal(isPaperUrl("https://arxiv.org/abs/1706.03762"), true);
  assert.equal(isPaperUrl("https://example.com/paper.pdf?x=1"), true);
  assert.equal(isPaperUrl("https://example.com/article"), false);
  assert.equal(isPaperUrl("chrome://extensions"), false);
});

test("IndexedDB：文档、译文、向量、生词本", async () => {
  resetDbForTests();
  await putDoc({ id: "d1", title: "Paper", createdAt: 1, bytes: new ArrayBuffer(4) });
  assert.equal((await getDoc("d1")).title, "Paper");
  assert.equal((await listDocs()).length, 1);

  await putTranslation("k1", "译文");
  assert.equal(await getTranslation("k1"), "译文");

  await putVector("v1", [0.1, 0.2], "model");
  assert.deepEqual(await getVector("v1"), [0.1, 0.2]);

  const vocab = await addVocab({ word: "attention", meaning: "注意力" });
  assert.equal((await listVocab())[0].word, "attention");
  await removeVocab(vocab.id);
  assert.equal((await listVocab()).length, 0);
});

test("问答历史按论文存取与删除", async () => {
  resetDbForTests();
  assert.deepEqual(await getChat("docX"), []);
  await putChat("docX", [{ question: "q", answer: "a", chunks: [] }]);
  assert.equal((await getChat("docX"))[0].answer, "a");
  await putChat("docY", [{ question: "q2", answer: "a2", chunks: [] }]);
  assert.equal((await getChat("docY"))[0].question, "q2");
  await deleteChat("docX");
  assert.deepEqual(await getChat("docX"), []);
  assert.equal((await getChat("docY")).length, 1);
});

test("生词 CSV：BOM、引号转义、换行压平", () => {
  const csv = vocabCsv([
    { word: "attention", meaning: '权重"机制"', context: "line1\nline2", title: "T", page: 3, createdAt: Date.UTC(2026, 11, 11) }
  ]);
  assert.ok(csv.startsWith("\ufeff"));
  assert.match(csv, /"权重""机制"""/);
  assert.match(csv, /"line1 line2"/);
  assert.match(csv, /2026-12-11/);
  assert.match(vocabCsv([]), /^\ufeffword,meaning/);
});

test("arxivIdOf / basenameOf 归一", () => {
  assert.equal(arxivIdOf("https://arxiv.org/abs/2612.00978v7"), "2612.00978");
  assert.equal(arxivIdOf("https://arxiv.org/pdf/2612.00978"), "2612.00978");
  assert.equal(arxivIdOf("https://arxiv.org/html/2612.00978v1"), "2612.00978");
  assert.equal(arxivIdOf("https://example.com/paper.pdf"), "");
  assert.equal(basenameOf("https://arxiv.org/pdf/2612.00978v7"), "2612.00978v7");
  assert.equal(basenameOf("not a url"), "");
});

test("deleteDocCascade 清理译文/OCR/向量/问答", async () => {
  resetDbForTests();
  const { putDoc, deleteDocCascade, putTranslation, putVector, putChat, getDoc, getTranslation, getVector, getChat } = await import("../src/core/db.js");
  await putDoc({ id: "d9", title: "T", createdAt: 1, bytes: new ArrayBuffer(2) });
  await putTranslation("t:d9:zh:aaa", "译文");
  await putTranslation("ocr:d9:3:bbb", "OCR");
  await putTranslation("t:other:zh:ccc", "别人的");
  await putVector("d9:model:hash", [0.1]);
  await putChat("d9", [{ question: "q", answer: "a", chunks: [] }]);
  await deleteDocCascade("d9");
  assert.equal(await getDoc("d9"), undefined);
  assert.equal(await getTranslation("t:d9:zh:aaa"), "");
  assert.equal(await getTranslation("ocr:d9:3:bbb"), "");
  assert.equal(await getVector("d9:model:hash"), null);
  assert.deepEqual(await getChat("d9"), []);
  assert.equal(await getTranslation("t:other:zh:ccc"), "别人的");
});
