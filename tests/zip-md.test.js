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
