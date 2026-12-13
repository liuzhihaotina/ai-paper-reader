import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAnnotation, clientToPdf, pdfToCss, mergeAdjacentRects, summarize, annotationsForPage } from "../src/core/annotations.js";

test("normalizeAnnotation 默认值/裁剪非法输入", () => {
  const a = normalizeAnnotation({ kind: "weird", page: 0, rects: [{ x: 1, y: 2, w: 0, h: 5 }, { x: 1, y: 2, w: 10, h: 5 }] });
  assert.equal(a.kind, "highlight");
  assert.equal(a.page, 1);
  assert.equal(a.rects.length, 1);
  assert.equal(a.note, "");
  assert.match(a.id, /^[0-9a-f-]{36}$/);
});

test("clientToPdf / pdfToCss 互逆（同一缩放）", () => {
  const pageBox = { left: 100, top: 50 };
  const pdf = clientToPdf({ left: 140, top: 90, width: 60, height: 20, bottom: 110 }, pageBox, 2, 800);
  assert.deepEqual(pdf, { x: 20, y: 800 - (110 - 50) / 2, w: 30, h: 10 });
  const css = pdfToCss(pdf, 2, 800);
  assert.deepEqual(css, { left: 40, top: 40, width: 60, height: 20 });
});

test("mergeAdjacentRects 合并同一行", () => {
  const merged = mergeAdjacentRects([
    { x: 10, y: 700, w: 40, h: 10 },
    { x: 52, y: 701, w: 30, h: 10 },
    { x: 10, y: 680, w: 20, h: 10 }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].w, 72);
});

test("summarize 优先备注，其次文本", () => {
  assert.equal(summarize({ kind: "box", page: 2, note: "注意这点" }), "注意这点");
  assert.match(summarize({ kind: "highlight", page: 3, text: "hello world" }), /hello world/);
  assert.match(summarize({ kind: "ink", page: 1 }), /手绘/);
});

test("annotationsForPage 过滤", () => {
  assert.equal(annotationsForPage([{ page: 1 }, { page: 2 }], 2).length, 1);
});
