import test from "node:test";
import assert from "node:assert/strict";
import {
  OVERVIEW_TASKS,
  ocrMessages,
  ocrTextToParagraphs,
  visionMessages,
  overviewMessages,
  parseNumberedTranslations,
  qaMessages,
  selectionMessages,
  translateMessages,
  wordMessages
} from "../src/core/context.js";

const paper = {
  title: "Attention Is All You Need",
  abstract: "We propose the Transformer.",
  outline: ["Introduction", "Method", "Experiments"]
};

test("wordMessages 把句、段、章节一起带上", () => {
  const messages = wordMessages({
    word: "attention",
    sentence: "Attention maps queries to keys.",
    paragraph: "Attention maps queries to keys and values.",
    section: "Method",
    page: 4,
    paper
  });
  const user = messages.at(-1).content;
  assert.match(user, /Attention Is All You Need/);
  assert.match(user, /第 4 页/);
  assert.match(user, /所在句子/);
  assert.match(user, /attention/);
});

test("selectionMessages 按动作切换任务", () => {
  const explain = selectionMessages({ action: "explain", text: "scaled dot-product", page: 2, paper });
  const formula = selectionMessages({ action: "formula", text: "softmax(QK)", page: 2, paper });
  assert.match(explain[0].content, /解释这段/);
  assert.match(formula[0].content, /公式/);
  assert.ok(formula.at(-1).content.includes("softmax(QK)"));
});

test("qaMessages 带页码片段并要求引用", () => {
  const messages = qaMessages({
    question: "创新点是什么？",
    paper,
    chunks: [{ id: "c0", page: 3, pageEnd: 3, section: "Method", text: "We replace recurrence with attention." }],
    history: [{ question: "q0", answer: "a0" }]
  });
  assert.equal(messages[0].role, "system");
  assert.ok(messages.some((message) => message.role === "assistant"));
  const user = messages.at(-1).content;
  assert.match(user, /第 3 页/);
  assert.match(messages[0].content, /\[p\.\d\]/);
});

test("overviewMessages 无片段时退回全文", () => {
  const messages = overviewMessages({ task: "summary", paper: { ...paper, fullText: "Full body" }, chunks: [] });
  assert.match(messages.at(-1).content, /Full body/);
  assert.ok(OVERVIEW_TASKS.summary);
});

test("translateMessages 使用编号协议", () => {
  const messages = translateMessages({ paragraphs: ["one", "two"], paperTitle: "T", section: "S" });
  const user = messages.at(-1).content;
  assert.match(user, /\[\[1\]\] one/);
  assert.match(user, /\[\[2\]\] two/);
});

test("parseNumberedTranslations 缺号返回 null", () => {
  assert.deepEqual(parseNumberedTranslations("[[1]] 甲\n[[2]] 乙", 2), ["甲", "乙"]);
  assert.equal(parseNumberedTranslations("[[1]] 甲", 2), null);
  assert.deepEqual(parseNumberedTranslations("[[1]] 第一行\n第二行\n[[2]] 乙", 2), ["第一行\n第二行", "乙"]);
});

test("OCR 与框选消息带图片", () => {
  const image = { mime: "image/jpeg", base64: "eA==" };
  const ocr = ocrMessages({ image });
  assert.match(ocr[0].content, /OCR 转写器/);
  assert.equal(ocr[1].content[1].type, "image");
  const vision = visionMessages({ action: "formula", image, paper, page: 5, section: "Method" });
  assert.match(vision[0].content, /公式/);
  assert.match(vision[1].content[0].text, /第 5 页/);
  assert.equal(vision[1].content[1].base64, "eA==");
});

test("OCR 文本按空行分段", () => {
  assert.deepEqual(ocrTextToParagraphs("First paragraph.\n\nSecond  paragraph.\n \n"), ["First paragraph.", "Second paragraph."]);
  assert.deepEqual(ocrTextToParagraphs(""), []);
});
