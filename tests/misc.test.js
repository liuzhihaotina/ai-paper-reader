import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { resetDbForTests, addVocab, deleteChat, getChat, getDoc, getTranslation, getVector, listDocs, listVocab, putChat, putDoc, putTranslation, putVector, removeVocab } from "../src/core/db.js";
import { DEFAULT_SETTINGS, isChatReady, isEmbedReady, isVisionReady, normalizeSettings, withPreset } from "../src/core/settings.js";
import { bilingualMarkdown, translationFilename, vocabCsv } from "../src/core/export.js";
import { isPaperUrl, normalizePdfUrl } from "../src/core/url.js";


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
  assert.equal(isVisionReady({ baseUrl: "https://api.x/v1", model: "m", apiKey: "k", visionModel: "" }), false);
});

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
