import test from "node:test";
import assert from "node:assert/strict";
import { unzip, zipStore, crc32 } from "../src/core/zip.js";
import { parseMarkdown, mergeMarkdownModel } from "../src/core/md-model.js";

test("zip store  roundtrip", async () => {
  const zip = zipStore({ "a/b.md": "# T\n\nbody 中文" });
  const files = await unzip(zip);
  assert.equal(new TextDecoder().decode(files["a/b.md"]), "# T\n\nbody 中文");
});

test("crc32 已知值", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("parseMarkdown 标题/段落/摘要", () => {
  const md = "# T\n\n## Abstract\n\nabs text\n\n## 1 Intro\n\npara one\n\npara two";
  const parsed = parseMarkdown(md);
  assert.equal(parsed.title, "T");
  assert.equal(parsed.abstract, "abs text");
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.paragraphs.filter((p) => !p.heading).length, 3);
});

test("mergeMarkdownModel 页码回填", () => {
  const pdfModel = {
    title: "T",
    paragraphs: [
      { heading: false, page: 1, text: "abs text" },
      { heading: false, page: 2, text: "para one" },
      { heading: false, page: 2, text: "para two" }
    ],
    pages: [{ page: 1 }, { page: 2 }]
  };
  const merged = mergeMarkdownModel(pdfModel, "# T\n\n## Abstract\n\nabs text\n\n## 1 Intro\n\npara one\n\npara two");
  const body = merged.paragraphs.filter((p) => !p.heading);
  assert.deepEqual(body.map((p) => p.page), [1, 2, 2]);
  assert.equal(merged.parseSource, "volc");
});

test("safeUploadName 去掉非法字符并补 .pdf", async () => {
  const { safeUploadName } = await import("../src/core/volc-parse.js");
  assert.equal(safeUploadName("Kairos3.2: Steerability-Centric Scaling"), "Kairos3.2_ Steerability-Centric Scaling.pdf");
  assert.equal(safeUploadName("a/b\\c.pdf"), "a_b_c.pdf");
  assert.equal(safeUploadName(""), "paper.pdf");
  assert.match(safeUploadName("x".repeat(200)), /^x{80}\.pdf$/);
});

test("多页 md 合并（每页一个 md）", async () => {
  const { unzip, zipStore } = await import("../src/core/zip.js");
  const zip = zipStore({ "p/p_1.md": "# T\n\npage one", "p/p_2.md": "# T\n\npage two", "p/p_3.md": "# T\n\npage three" });
  const files = await unzip(zip);
  const names = Object.keys(files).filter((n) => /\.md$/i.test(n)).sort((a, b) => Number(a.match(/(\d+)(?=\.md$)/)[1]) - Number(b.match(/(\d+)(?=\.md$)/)[1]));
  assert.deepEqual(names, ["p/p_1.md", "p/p_2.md", "p/p_3.md"]);
});

test("标题匹配回填章节页码", async () => {
  const { mergeMarkdownModel } = await import("../src/core/md-model.js");
  const pdfModel = {
    paragraphs: [{ page: 4, text: "intro body" }, { page: 9, text: "method body" }],
    sections: [{ title: "1 Introduction", page: 4 }, { title: "2 Method", page: 9 }]
  };
  const merged = mergeMarkdownModel(pdfModel, "# T\n\n## 1 Introduction\n\nintro body\n\n## 2 Method\n\nmethod body");
  assert.equal(merged.sections[0].page, 4);
  assert.equal(merged.sections[1].page, 9);
  const body = merged.paragraphs.filter((p) => !p.heading);
  assert.deepEqual(body.map((p) => p.page), [4, 9]);
});
