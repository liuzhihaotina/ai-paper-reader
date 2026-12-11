import test from "node:test";
import assert from "node:assert/strict";
import { hashString, sentenceAround, splitSentences, stem, tokenize } from "../src/core/text.js";

test("splitSentences 不把缩写和人名首字母当句末", () => {
  const sentences = splitSentences("As shown in Fig. 3, attention is scaled. Smith et al. proposed it. A. Vaswani also agrees. Next sentence here.");
  assert.equal(sentences.length, 4);
  assert.match(sentences[0], /Fig\. 3/);
  assert.match(sentences[1], /et al\. proposed/);
  assert.match(sentences[2], /A\. Vaswani/);
  assert.match(sentences[3], /Next sentence here/);
});

test("splitSentences 处理中文标点", () => {
  const sentences = splitSentences("这是第一句。这是第二句！这是第三句？");
  assert.deepEqual(sentences, ["这是第一句。", "这是第二句！", "这是第三句？"]);
});

test("sentenceAround 命中包含词的句子", () => {
  const text = "We use attention here. The model is small. Training is fast.";
  assert.equal(sentenceAround(text, "attention"), "We use attention here.");
  assert.equal(sentenceAround(text, "missing"), "We use attention here.");
});

test("tokenize 英文词 + 中文二元组", () => {
  assert.deepEqual(tokenize("Multi-Head Attention, 注意力机制"), [
    "multi", "head", "attention", "注意", "意力", "力机", "机制"
  ]);
});

test("stem 只做保守归一", () => {
  assert.equal(stem("models"), "model");
  assert.equal(stem("studies"), "study");
  assert.equal(stem("attention"), "attention");
  assert.equal(stem("training"), "train");
});

test("hashString 稳定且不同输入不同", () => {
  assert.equal(hashString("abc"), hashString("abc"));
  assert.notEqual(hashString("abc"), hashString("abd"));
  assert.match(hashString("abc"), /^[0-9a-f]{8}$/);
});
