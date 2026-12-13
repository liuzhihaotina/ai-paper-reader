/**
 * 批注数据模型与坐标换算。
 * 内部一律用 PDF 用户坐标（点，原点左下），与缩放/滚动无关。
 */

export const ANNOTATION_KINDS = ["highlight", "underline", "box", "ink"];
export const ANNOTATION_COLORS = ["#facc15", "#34d399", "#60a5fa", "#f472b6", "#a78bfa"];

export function normalizeAnnotation(input = {}) {
  const kind = ANNOTATION_KINDS.includes(input.kind) ? input.kind : "highlight";
  const rects = (Array.isArray(input.rects) ? input.rects : [])
    .map((r) => ({ x: Number(r.x) || 0, y: Number(r.y) || 0, w: Number(r.w) || 0, h: Number(r.h) || 0 }))
    .filter((r) => r.w > 0 && r.h > 0);
  const points = (Array.isArray(input.points) ? input.points : [])
    .map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }));
  return {
    id: String(input.id || crypto.randomUUID()),
    kind,
    page: Math.max(1, Number(input.page) || 1),
    rects,
    points,
    color: input.color || "#facc15",
    text: String(input.text || "").slice(0, 4000),
    note: String(input.note || "").slice(0, 4000),
    createdAt: Number(input.createdAt) || Date.now()
  };
}

/** 视口坐标 → PDF 用户坐标（页面左上为基准，y 向上翻）。 */
export function clientToPdf(rect, pageBox, scale, pageHeight) {
  return {
    x: (rect.left - pageBox.left) / scale,
    y: pageHeight - (rect.bottom - pageBox.top) / scale,
    w: rect.width / scale,
    h: rect.height / scale
  };
}

/** PDF 坐标 → 页面容器内 CSS 坐标。 */
export function pdfToCss(rect, scale, pageHeight) {
  return {
    left: rect.x * scale,
    top: (pageHeight - (rect.y + rect.h)) * scale,
    width: rect.w * scale,
    height: rect.h * scale
  };
}

export function mergeAdjacentRects(rects, lineTolerance = 3) {
  const sorted = [...rects].sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const out = [];
  for (const rect of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - rect.y) <= lineTolerance) {
      const right = Math.max(last.x + last.w, rect.x + rect.w);
      last.x = Math.min(last.x, rect.x);
      last.w = right - last.x;
      last.h = Math.max(last.h, rect.h);
      continue;
    }
    out.push({ ...rect });
  }
  return out;
}

export function annotationsForPage(list, page) {
  return (list || []).filter((item) => item.page === page);
}

export function summarize(annotation) {
  if (annotation.note) return annotation.note.slice(0, 60);
  if (annotation.text) return annotation.text.replace(/\s+/g, " ").slice(0, 60);
  const kindLabel = { highlight: "高亮", underline: "划线", box: "框注", ink: "手绘" }[annotation.kind] || "批注";
  return `${kindLabel}（第 ${annotation.page} 页）`;
}
