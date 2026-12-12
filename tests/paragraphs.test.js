import test from "node:test";
import assert from "node:assert/strict";
import { buildDocModel, buildPageLayout, extractAbstract, isHeadingLine, linesFromItems, orderLines, refreshDocParagraphs } from "../src/core/paragraphs.js";

function item(text, x, top, { h = 10, width = text.length * h * 0.5 } = {}) {
  return { str: text, width, height: h, fontName: "Body", transform: [h, 0, 0, h, x, 800 - top] };
}

test("linesFromItems 按基线归并同一行", () => {
  const lines = linesFromItems({
    page: 1,
    pageHeight: 800,
    pageWidth: 600,
    items: [item("Hello", 50, 100, { width: 40 }), item("world", 100, 100, { width: 40 })]
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, "Hello world");
});

test("orderLines 双栏按先左后右", () => {
  const items = [];
  for (let i = 0; i < 8; i += 1) {
    items.push(item(`left line ${i}`, 50, 100 + i * 14, { width: 190 }));
    items.push(item(`right line ${i}`, 330, 100 + i * 14, { width: 190 }));
  }
  const lines = orderLines(linesFromItems({ page: 1, pageHeight: 800, pageWidth: 600, items }), 600);
  const leftIndex = lines.findIndex((line) => line.text.startsWith("left line 7"));
  const rightIndex = lines.findIndex((line) => line.text.startsWith("right line 0"));
  assert.ok(leftIndex >= 0 && rightIndex > leftIndex, "左栏应整体排在右栏前");
  assert.equal(lines[leftIndex].column, 1);
  assert.equal(lines[rightIndex].column, 2);
});

test("isHeadingLine 识别编号章节与 Abstract", () => {
  assert.ok(isHeadingLine({ text: "3.2 Multi-Head Attention", h: 11 }, 10));
  assert.ok(isHeadingLine({ text: "Abstract", h: 11 }, 10));
  assert.ok(!isHeadingLine({ text: "This is a normal sentence in the body.", h: 10 }, 10));
  assert.ok(!isHeadingLine({ text: "32D latent 256D OmniUAS", h: 12 }, 7));
  assert.ok(!isHeadingLine({ text: "50K h 200K h", h: 12 }, 7));
  assert.ok(isHeadingLine({ text: "3.2 Multi-Head Attention", h: 11 }, 10));
});

test("段落合并与断词修复", () => {
  const items = [
    item("We use the scaled dot-", 50, 100, { width: 200 }),
    item("product attention in this work.", 50, 114, { width: 210 }),
    item("A second paragraph starts after a large gap.", 50, 160, { width: 250 })
  ];
  const layout = buildPageLayout({ page: 1, pageWidth: 600, pageHeight: 800, items });
  assert.equal(layout.paragraphs.length, 2);
  assert.match(layout.paragraphs[0].text, /scaled dot-product attention/);
});

test("buildDocModel 提取标题、章节、摘要", () => {
  const items = [
    item("Attention Is All You Need", 120, 40, { h: 22, width: 350 }),
    item("Abstract", 50, 100, { h: 12, width: 70 }),
    item("We propose a new simple network architecture.", 50, 120, { width: 400 }),
    item("1 Introduction", 50, 170, { h: 13, width: 120 }),
    item("Recurrent models are slow and hard to parallelize.", 50, 190, { width: 420 })
  ];
  const model = buildDocModel([{ page: 1, pageWidth: 600, pageHeight: 800, items }], { fileName: "attention.pdf" });
  assert.equal(model.title, "Attention Is All You Need");
  assert.match(model.abstract, /new simple network/);
  assert.ok(model.sections.some((section) => /Introduction/.test(section.title)));
  assert.ok(model.paragraphs.some((paragraph) => paragraph.section === "Introduction"));
});

test("extractAbstract 在下一标题处停止", () => {
  const paragraphs = [
    { heading: true, section: "Abstract", text: "Abstract" },
    { heading: false, text: "Short abstract." },
    { heading: true, section: "Introduction", text: "1 Introduction" },
    { heading: false, text: "Body." }
  ];
  assert.equal(extractAbstract(paragraphs), "Short abstract.");
});

test("refreshDocParagraphs：OCR 注入后重建索引与章节传播", () => {
  const model = buildDocModel([{ page: 1, pageWidth: 600, pageHeight: 800, items: [
    item("1 Introduction", 50, 100, { h: 13, width: 120 }),
    item("Some intro text here.", 50, 120, { width: 200 })
  ] }], { fileName: "t.pdf" });
  model.pages.push({ page: 2, width: 600, height: 800, lines: [], paragraphs: [
    { page: 2, heading: false, section: "", text: "OCR paragraph one.", y: 0, h: 10, x0: 0, column: 0 },
    { page: 2, heading: false, section: "", text: "OCR paragraph two.", y: 0, h: 10, x0: 0, column: 0 }
  ] });
  refreshDocParagraphs(model);
  assert.equal(model.paragraphs.length, 4);
  const ocr = model.paragraphs.filter((p) => p.page === 2);
  assert.equal(ocr[0].section, "Introduction");
  assert.equal(ocr[0].id, "p2");
});
