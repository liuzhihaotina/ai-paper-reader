/** 涂抹翻译：把涂抹笔画矩形与文字层 span 求交，收集被抹到的文字。 */

function intersectArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

/**
 * spans: [{page, text, rect:{x,y,w,h}}]（client 坐标）
 * strokes: [{x,y,w,h}]（client 坐标）
 * 返回 {text, hits:[{page,text,rect}]}，按页/行/列排序。
 */
export function collectPaintedText(spans, strokes) {
  const hits = [];
  for (const span of spans || []) {
    const area = span.rect.w * span.rect.h;
    if (area <= 0) continue;
    const covered = (strokes || []).some((stroke) => intersectArea(span.rect, stroke) > 0.25 * area);
    if (covered) hits.push(span);
  }
  hits.sort((a, b) => (a.page - b.page) || (a.rect.y - b.rect.y) || (a.rect.x - b.rect.x));
  const lines = [];
  for (const hit of hits) {
    const last = lines[lines.length - 1];
    if (last && last.page === hit.page && Math.abs(last.y - hit.rect.y) < 4) {
      last.parts.push(hit.text);
    } else {
      lines.push({ page: hit.page, y: hit.rect.y, parts: [hit.text] });
    }
  }
  const text = lines.map((line) => line.parts.join(" ")).join("\n").replace(/[ \t]+\n/g, "\n").trim();
  return { text, hits };
}
