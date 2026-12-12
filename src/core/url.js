/** 链接归一：arXiv abs 页 → PDF 直链。 */

export function normalizePdfUrl(raw) {
  const url = new URL(String(raw ?? "").trim());
  if (!/^https?:$/.test(url.protocol)) throw new Error("只支持 http(s) 链接");
  if (/(^|\.)arxiv\.org$/.test(url.hostname)) {
    const abs = url.pathname.match(/^\/abs\/(.+)$/);
    if (abs) return `https://arxiv.org/pdf/${abs[1].replace(/\/+$/, "")}`;
  }
  return url.href;
}

/** 当前标签是不是一篇在线论文（PDF 直链 / arXiv abs 或 pdf）。 */
export function isPaperUrl(raw) {
  try {
    const url = new URL(String(raw ?? ""));
    if (!/^https?:$/.test(url.protocol)) return false;
    if (/\.pdf$/i.test(url.pathname)) return true;
    if (/^\/(pdf|abs)\//.test(url.pathname)) return /(^|\.)arxiv\.org$/.test(url.hostname);
    return false;
  } catch {
    return false;
  }
}

/** 从 URL 提取 arXiv ID（abs/pdf/html、带版本号都归一）。 */
export function arxivIdOf(raw) {
  const match = String(raw || "").match(/arxiv\.org\/(?:abs|pdf|html)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/\d{7}(?:v\d+)?)/i);
  return match ? match[1].replace(/v\d+$/i, "") : "";
}

export function basenameOf(raw) {
  try {
    return decodeURIComponent(new URL(String(raw)).pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    return "";
  }
}
