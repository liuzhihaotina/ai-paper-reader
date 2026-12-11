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
