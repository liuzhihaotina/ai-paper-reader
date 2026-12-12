import test from "node:test";
import assert from "node:assert/strict";
import { buildPaperFiles, indexEntry, paperDirName, paragraphsMd, qaMd, slugify } from "../src/core/fs-cache.js";

test("目录命名：非法字符替换 + docId 后缀", () => {
  assert.equal(slugify('A/B: C*?"<>| D'), "A-B-C-D");
  assert.equal(paperDirName({ title: "Attention Is All You Need", id: "abcd1234efgh" }), "Attention-Is-All-You-Need-abcd1234");
  assert.equal(paperDirName({ title: "", id: "x" }), "paper-x");
});

test("paragraphsMd 分页与章节", () => {
  const md = paragraphsMd({ title: "T", paragraphs: [
    { page: 1, heading: true, text: "Abstract" },
    { page: 1, heading: false, section: "Abstract", text: "body one" },
    { page: 2, heading: false, section: "Method", text: "body two" }
  ] });
  assert.match(md, /# T/);
  assert.match(md, /## 第 1 页/);
  assert.match(md, /### Abstract/);
  assert.match(md, /## 第 2 页/);
  assert.match(md, /章节：Method/);
});

test("qaMd 带引用页码", () => {
  const md = qaMd([{ question: "q?", answer: "a.", chunks: [{ page: 3, section: "Method" }] }]);
  assert.match(md, /## Q: q\?/);
  assert.match(md, /引用: p\.3 Method/);
});

test("buildPaperFiles 按内容有无取舍 + 可选 PDF", () => {
  const doc = { id: "d1", title: "T", bytes: new ArrayBuffer(4) };
  const base = buildPaperFiles({ doc, model: { paragraphs: [] }, translations: [], ocr: [], chats: [], vocab: [], overviews: {} });
  assert.deepEqual(base.map((f) => f.name), ["meta.json", "paragraphs.md"]);
  const full = buildPaperFiles({
    doc, model: { paragraphs: [] },
    translations: [{ page: 1, source: "s", translation: "t" }],
    ocr: [{ page: 2, text: "ocr" }],
    chats: [{ question: "q", answer: "a", chunks: [] }],
    vocab: [{ word: "w", meaning: "m" }],
    overviews: { summary: "s" },
    includePdf: true
  });
  assert.deepEqual(full.map((f) => f.name), ["meta.json", "paragraphs.md", "translations.md", "ocr.md", "qa.md", "vocab.md", "overview.md", "paper.pdf"]);
  assert.equal(full.at(-1).binary, true);
});

test("indexEntry 带计数", () => {
  const entry = indexEntry({ id: "d1", title: "T", pageCount: 3, createdAt: 1 }, { qa: 2 });
  assert.equal(entry.dir, "T-d1");
  assert.equal(entry.qa, 2);
});

test("contentId：同内容同 ID，不同内容不同 ID", async () => {
  const { contentId } = await import("../src/core/hash.js");
  const a = new Uint8Array([1, 2, 3]).buffer;
  const b = new Uint8Array([1, 2, 3]).buffer;
  const c = new Uint8Array([1, 2, 4]).buffer;
  assert.equal(await contentId(a), await contentId(b));
  assert.notEqual(await contentId(a), await contentId(c));
  assert.match(await contentId(a), /^[0-9a-f]{32}$/);
});

test("findBySource 多级匹配：source / arXiv ID / 文件名（老缓存无 source）", async () => {
  const { FsSync } = await import("../src/reader/fs-sync.js");
  const store = await import("../src/reader/store.js");
  const metas = new Map([
    ["Old-Paper-aaaaaaaa", { id: "aaaaaaaa-1111", title: "Old", fileName: "2612.00978.pdf" }],
    ["Other-Paper-bbbbbbbb", { id: "bbbbbbbb-2222", title: "Other", fileName: "other.pdf", source: "https://x/other.pdf" }]
  ]);
  const backend = {
    supported: true, ready: true, name: "pc",
    listDirs: async () => [...metas.keys()],
    readFile: async (dir, name) => {
      if (name === "meta.json") return JSON.stringify(metas.get(dir));
      throw new Error("ENOENT");
    }
  };
  store.attachDisk(new FsSync(backend));
  store.setMode("disk");
  assert.equal(await store.findBySource("https://arxiv.org/abs/2612.00978v3"), "aaaaaaaa-1111");
  assert.equal(await store.findBySource("https://arxiv.org/pdf/2612.00978"), "aaaaaaaa-1111");
  assert.equal(await store.findBySource("https://x/other.pdf"), "bbbbbbbb-2222");
  assert.equal(await store.findBySource("https://arxiv.org/abs/9999.99999"), null);
  store.setMode("idb");
});

test("parseRegions 容忍围栏/散文/坏 JSON", async () => {
  const { parseRegions, toPixelBox } = await import("../src/core/figure-inpaint.js");
  const regions = parseRegions('前言\n```json\n[{"box":[10,20,30,40],"en":"Task","zh":"任务"}]\n```\n后记');
  assert.equal(regions.length, 1);
  assert.equal(regions[0].zh, "任务");
  assert.deepEqual(parseRegions("not json"), []);
  assert.deepEqual(parseRegions('[{"box":[1,2],"zh":"x"}]'), []);
  const px = toPixelBox([0, 0, 500, 1000], 800, 600);
  assert.deepEqual(px, { x: 0, y: 0, w: 400, h: 600 });
  const px2 = toPixelBox([1000, 2000, 3000, 4000], 800, 600);
  assert.deepEqual(px2, { x: 1000, y: 2000, w: 2000, h: 2000 });
});

test("mergeRegions 同行相邻框合并", async () => {
  const { mergeRegions } = await import("../src/core/figure-inpaint.js");
  const merged = mergeRegions([
    { px: { x: 10, y: 10, w: 50, h: 10 }, zh: "指令" },
    { px: { x: 62, y: 10, w: 28, h: 10 }, zh: "树" },
    { px: { x: 10, y: 100, w: 50, h: 10 }, zh: "其它" }
  ], 1000, 1000);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].zh, "指令 树");
  assert.deepEqual(merged[0].px, { x: 10, y: 10, w: 80, h: 10 });
});
