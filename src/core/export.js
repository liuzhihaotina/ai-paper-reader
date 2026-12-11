/** 导出：双语 Markdown / 仅译文。 */

export function bilingualMarkdown({ title = "论文", blocks = [], mode = "bilingual" }) {
  const lines = [`# ${title}`, ""];
  let lastPage = null;
  for (const block of blocks) {
    if (!block?.source && !block?.translation) continue;
    if (block.page !== lastPage) {
      lines.push(`## 第 ${block.page} 页`, "");
      lastPage = block.page;
    }
    if (mode === "bilingual") {
      lines.push(`> ${String(block.source || "").replace(/\n+/g, "\n> ")}`, "");
      lines.push(String(block.translation || "").trim(), "");
    } else {
      lines.push(String(block.translation || "").trim(), "");
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function translationFilename(title, mode = "bilingual") {
  const safe = String(title || "paper").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
  return `${safe}${mode === "bilingual" ? ".bilingual.md" : ".zh.md"}`;
}

/** 生词本 → CSV（带 BOM，Excel 直接打开不乱码）。 */
export function vocabCsv(items) {
  const esc = (value) => `"${String(value ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
  const header = ["word", "meaning", "context", "paper", "page", "savedAt"];
  const rows = (items || []).map((item) => [
    item.word, item.meaning, item.context, item.title, item.page,
    item.createdAt ? new Date(item.createdAt).toISOString().slice(0, 10) : ""
  ].map(esc).join(","));
  return "\ufeff" + [header.join(","), ...rows].join("\r\n") + "\r\n";
}
