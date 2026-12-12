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
/** 笔刷圆是否扫过字符：圆与字形水平带的交叠够宽即算命中（容忍细横拖）。 */
function brushed(span, points, radius) {
  const { x, y, w, h } = span.rect;
  if (w <= 0 || h <= 0) return false;
  let coveredWidth = 0;
  const hitXs = [];
  for (const point of points || []) {
    const ny = Math.max(y, Math.min(y + h, point.y));
    const dy = point.y - ny;
    if (Math.abs(dy) > radius) continue;
    const halfWidth = Math.sqrt(Math.max(0, radius * radius - dy * dy));
    const left = point.x - halfWidth;
    const right = point.x + halfWidth;
    if (right < x || left > x + w) continue;
    hitXs.push([Math.max(x, left), Math.min(x + w, right)]);
  }
  if (!hitXs.length) return false;
  hitXs.sort((a, b) => a[0] - b[0]);
  let cursor = x;
  for (const [left, right] of hitXs) {
    if (right > cursor) {
      coveredWidth += right - Math.max(left, cursor);
      cursor = right;
    }
  }
  // 阈值取「45% 字宽」与「约 3 个字宽」的较小值：长 span（整行一个 span）也能被涂中
  const threshold = Math.min(0.45 * w, Math.max(12, h * 2.4));
  return coveredWidth >= threshold;
}

export function collectPaintedText(spans, points, { radius = 10, rects = [] } = {}) {
  const hitStrokeRects = (rects || []).length
    ? rects
    : (points || []).map((point) => ({ x: point.x - radius, y: point.y - radius, w: radius * 2, h: radius * 2 }));
  const hits = [];
  for (const span of spans || []) {
    const area = span.rect.w * span.rect.h;
    if (area <= 0) continue;
    let covered = (points || []).length ? brushed(span, points, radius) : false;
    if (!covered) {
      // 旋转/竖排文字：水平带判定失效，退回几何相交比例
      const inter = hitStrokeRects.reduce((sum, stroke) => sum + intersectArea(span.rect, stroke), 0);
      covered = inter > 0.25 * area;
    }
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
