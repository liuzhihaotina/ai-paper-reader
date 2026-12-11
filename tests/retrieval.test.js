import test from "node:test";
import assert from "node:assert/strict";
import { buildChunks } from "../src/core/chunker.js";
import { buildIndex, searchIndex } from "../src/core/bm25.js";

function paragraph(text, page, section = "Introduction", heading = false) {
  return { text, page, section, heading };
}

test("buildChunks 按章节合并并在换节时切开", () => {
  const paragraphs = [
    paragraph("Introduction", 1, "Introduction", true),
    paragraph("A".repeat(400), 1),
    paragraph("B".repeat(400), 1),
    paragraph("C".repeat(400), 2),
    paragraph("Method", 3, "Method", true),
    paragraph("D".repeat(400), 3, "Method")
  ];
  const chunks = buildChunks(paragraphs, { maxChars: 900, minChars: 100 });
  assert.equal(chunks.length, 3);
  assert.ok(chunks[0].text.includes("A"));
  assert.equal(chunks[0].section, "Introduction");
  assert.equal(chunks[0].page, 1);
  assert.equal(chunks[0].pageEnd, 1);
  assert.equal(chunks[2].section, "Method");
});

test("BM25 排序：术语命中优先", () => {
  const chunks = [
    { id: "a", page: 1, section: "Method", text: "We propose scaled dot-product attention for sequence modeling." },
    { id: "b", page: 2, section: "Experiments", text: "The robot arm grasps objects with a camera." },
    { id: "c", page: 3, section: "Results", text: "Attention improves translation quality on WMT." }
  ];
  const index = buildIndex(chunks);
  const hits = searchIndex(index, "dot product attention", { limit: 2 });
  assert.equal(hits[0].id, "a");
  assert.equal(hits.length, 2);
});

test("BM25 中文查询能命中中文段落", () => {
  const chunks = [
    { id: "a", page: 1, section: "", text: "注意力机制通过查询和键的点积计算权重。" },
    { id: "b", page: 2, section: "", text: "机械臂抓取使用深度相机。" }
  ];
  const hits = searchIndex(buildIndex(chunks), "注意力权重", { limit: 1 });
  assert.equal(hits[0].id, "a");
});

test("空查询返回空结果", () => {
  assert.deepEqual(searchIndex(buildIndex([]), "attention"), []);
  assert.deepEqual(searchIndex(buildIndex([{ id: "a", text: "x", page: 1 }]), "  "), []);
});
