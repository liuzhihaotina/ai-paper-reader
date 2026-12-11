/** 段落 → 检索块：按章节合并短段，保留页码与章节标题。 */

import { hashString, normalizeSpace } from "./text.js";

export function buildChunks(paragraphs, { maxChars = 1100, minChars = 220 } = {}) {
  const chunks = [];
  let buffer = null;

  const flush = () => {
    if (!buffer) return;
    const text = normalizeSpace(buffer.parts.join("\n\n"));
    if (text) {
      chunks.push({
        id: `c${chunks.length}`,
        hash: hashString(`${buffer.section}|${text}`),
        page: buffer.page,
        pageEnd: buffer.pageEnd,
        section: buffer.section,
        text
      });
    }
    buffer = null;
  };

  for (const paragraph of paragraphs) {
    if (paragraph.heading) {
      flush();
      continue;
    }
    const text = normalizeSpace(paragraph.text);
    if (!text) continue;
    if (text.length < 12) continue;
    if (!buffer) {
      buffer = { section: paragraph.section || "", page: paragraph.page, pageEnd: paragraph.page, parts: [text] };
      continue;
    }
    const sameSection = (buffer.section || "") === (paragraph.section || "");
    const projected = buffer.parts.join("\n\n").length + text.length + 2;
    if (!sameSection || projected > maxChars) {
      flush();
      buffer = { section: paragraph.section || "", page: paragraph.page, pageEnd: paragraph.page, parts: [text] };
    } else {
      buffer.parts.push(text);
      buffer.pageEnd = paragraph.page;
    }
  }
  flush();

  // 尾巴太短就并进前一块，避免一个孤零零的句子占一次检索名额。
  if (chunks.length > 1 && chunks.at(-1).text.length < minChars && chunks.at(-1).section === chunks.at(-2).section) {
    const tail = chunks.pop();
    const prev = chunks.at(-1);
    prev.text = `${prev.text}\n\n${tail.text}`;
    prev.pageEnd = tail.pageEnd;
  }
  return chunks;
}

/** 给模型看的检索上下文：带页码与章节，方便要求引用。 */
export function chunksToContext(chunks) {
  return chunks.map((chunk) => {
    const pages = chunk.page === chunk.pageEnd ? `第 ${chunk.page} 页` : `第 ${chunk.page}-${chunk.pageEnd} 页`;
    const section = chunk.section ? ` · ${chunk.section}` : "";
    return `[${pages}${section}]\n${chunk.text}`;
  }).join("\n\n---\n\n");
}
