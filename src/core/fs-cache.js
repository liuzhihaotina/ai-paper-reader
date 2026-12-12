/** 知识库镜像：纯函数，负责目录命名与文件内容生成。 */

export function slugify(value) {
  return String(value || "paper")
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "paper";
}

export function paperDirName(doc) {
  return `${slugify(doc.title || doc.fileName)}-${String(doc.id || "").slice(0, 8)}`;
}

export function paragraphsMd(model) {
  const lines = [`# ${model.title || "未命名论文"}`, ""];
  let lastPage = null;
  for (const paragraph of model.paragraphs || []) {
    if (paragraph.page !== lastPage) {
      lines.push(`## 第 ${paragraph.page} 页`, "");
      lastPage = paragraph.page;
    }
    if (paragraph.heading) {
      lines.push(`### ${paragraph.text}`, "");
      continue;
    }
    if (paragraph.section) lines.push(`> 章节：${paragraph.section}`, "");
    lines.push(paragraph.text, "");
  }
  return lines.join("\n");
}

export function translationsMd(blocks) {
  const lines = ["# 双语对照", ""];
  let lastPage = null;
  for (const block of blocks || []) {
    if (block.page !== lastPage) {
      lines.push(`## 第 ${block.page} 页`, "");
      lastPage = block.page;
    }
    lines.push(`> ${String(block.source || block.text || "").replace(/\n+/g, "\n> ")}`, "", String(block.translation || ""), "");
  }
  return lines.join("\n");
}

export function ocrMd(pages) {
  const lines = ["# OCR 转写", ""];
  for (const item of pages || []) {
    lines.push(`## 第 ${item.page} 页`, "", item.text, "");
  }
  return lines.join("\n");
}

export function qaMd(turns) {
  const lines = ["# 问答记录", ""];
  for (const turn of turns || []) {
    lines.push(`## Q: ${turn.question}`, "", turn.answer || "", "");
    const cites = (turn.chunks || []).map((c) => `p.${c.page}${c.section ? ` ${c.section}` : ""}`).join(", ");
    if (cites) lines.push(`引用: ${cites}`, "");
  }
  return lines.join("\n");
}

export function vocabMd(items) {
  const lines = ["# 生词", ""];
  for (const item of items || []) {
    lines.push(`## ${item.word}`, "", item.meaning || "", "");
    if (item.context) lines.push(`> ${item.context}`, "");
  }
  return lines.join("\n");
}

export function overviewMd(overviews) {
  const lines = ["# 全文理解", ""];
  for (const [task, text] of Object.entries(overviews || {})) {
    lines.push(`## ${task}`, "", text || "", "");
  }
  return lines.join("\n");
}

/** 一篇论文要镜像的文件清单。 */
export function buildPaperFiles({ doc, model, translations, ocr, chats, vocab, overviews, includePdf }) {
  const files = [
    { name: "meta.json", content: JSON.stringify({
      id: doc.id, title: doc.title, fileName: doc.fileName, pageCount: doc.pageCount,
      source: doc.source || "", createdAt: doc.createdAt, syncedAt: Date.now()
    }, null, 2) },
    { name: "paragraphs.md", content: paragraphsMd(model || { paragraphs: [] }) }
  ];
  if (translations?.length) files.push({ name: "translations.md", content: translationsMd(translations) });
  if (ocr?.length) files.push({ name: "ocr.md", content: ocrMd(ocr) });
  if (chats?.length) files.push({ name: "qa.md", content: qaMd(chats) });
  if (vocab?.length) files.push({ name: "vocab.md", content: vocabMd(vocab) });
  if (overviews && Object.keys(overviews).length) files.push({ name: "overview.md", content: overviewMd(overviews) });
  if (includePdf && doc.bytes) files.push({ name: "paper.pdf", content: doc.bytes, binary: true });
  return files;
}

export function indexEntry(doc, counts) {
  return {
    dir: paperDirName(doc),
    id: doc.id,
    title: doc.title,
    pageCount: doc.pageCount,
    createdAt: doc.createdAt,
    syncedAt: Date.now(),
    ...counts
  };
}
