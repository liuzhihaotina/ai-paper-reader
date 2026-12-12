import test from "node:test";
import assert from "node:assert/strict";
import { collectPaintedText } from "../src/core/paint.js";

const spans = [
  { page: 1, text: "Hello", rect: { x: 10, y: 10, w: 40, h: 12 } },
  { page: 1, text: "world", rect: { x: 55, y: 10, w: 40, h: 12 } },
  { page: 1, text: "second", rect: { x: 10, y: 30, w: 50, h: 12 } },
  { page: 2, text: "other", rect: { x: 10, y: 10, w: 40, h: 12 } }
];

test("涂抹收集：覆盖>25% 才计入，按页/行排序", () => {
  const { text, hits } = collectPaintedText(spans, [], { rects: [{ x: 8, y: 8, w: 90, h: 16 }] });
  assert.equal(hits.length, 3);
  assert.equal(text, "Hello world\nother");
});

test("涂抹多行换行拼接", () => {
  const { text } = collectPaintedText(spans, [], { rects: [{ x: 0, y: 0, w: 200, h: 60 }] });
  assert.equal(text, "Hello world\nsecond\nother");
});

test("未抹到返回空", () => {
  const { text, hits } = collectPaintedText(spans, [], { rects: [{ x: 500, y: 500, w: 10, h: 10 }] });
  assert.equal(text, "");
  assert.equal(hits.length, 0);
});

test("笔刷圆点沿轨迹命中整行（细横拖也能选中）", () => {
  const row = spans.filter((s) => s.page === 1);
  const points = [];
  for (let x = 5; x <= 100; x += 4) points.push({ x, y: 16 });
  const { text, hits } = collectPaintedText(row, points, { radius: 10 });
  assert.equal(hits.length, 2);
  assert.equal(text, "Hello world");
});

test("笔刷未扫到不计入", () => {
  const { hits } = collectPaintedText(spans, [{ x: 300, y: 300 }], { radius: 10 });
  assert.equal(hits.length, 0);
});
