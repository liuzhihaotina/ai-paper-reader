/** 图内文字"抹字回填"：解析模型返回的文字框 JSON，并在原图像素上抹除+回填中文。 */

/** 容忍 ```json 围栏 / 前后散文，提取第一个 JSON 数组。 */
export function parseRegions(text) {
  const source = String(text || "");
  const fenced = source.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : source;
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  const normalize = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => item && Array.isArray(item.box) && item.box.length === 4 && item.box.every((n) => Number.isFinite(Number(n))))
    .map((item) => ({
      box: item.box.map(Number),
      zh: String(item.zh || item.text || "").trim(),
      en: String(item.en || "").trim()
    }))
    .filter((item) => item.zh);
  try {
    return normalize(JSON.parse(candidate.slice(start, end + 1)));
  } catch {
    // 截断的 JSON 数组：逐条提取完整对象，能救多少救多少
    const items = [];
    for (const match of candidate.matchAll(/\{[^{}]*\}/g)) {
      try { items.push(JSON.parse(match[0])); } catch { /* 跳过残条 */ }
    }
    return normalize(items);
  }
}

/** 坐标归一化：模型可能给 0-1000 或 0-1 或像素；统一转像素。 */
export function toPixelBox(box, width, height) {
  const max = Math.max(...box.map(Math.abs));
  const scale = max <= 1 ? { x: width, y: height } : max <= 1000 ? { x: width / 1000, y: height / 1000 } : { x: 1, y: 1 };
  const [x1, y1, x2, y2] = box;
  return {
    x: Math.min(x1, x2) * scale.x,
    y: Math.min(y1, y2) * scale.y,
    w: Math.abs(x2 - x1) * scale.x,
    h: Math.abs(y2 - y1) * scale.y
  };
}

/** 窗口内文字像素紧包围盒：纠正模型框的偏移/缩放误差。 */
function refineBox(ctx, box) {
  const padX = Math.max(2, box.w * 0.1);
  const padY = Math.max(1, box.h * 0.12);
  const ex = Math.max(0, Math.round(box.x - padX));
  const ey = Math.max(0, Math.round(box.y - padY));
  const ew = Math.min(ctx.canvas.width - ex, Math.round(box.w + padX * 2));
  const eh = Math.min(ctx.canvas.height - ey, Math.round(box.h + padY * 2));
  if (ew < 4 || eh < 4) return null;
  const bg = parseRgb(sampleBackground(ctx, box.x, box.y, box.w, box.h));
  const d = ctx.getImageData(ex, ey, ew, eh).data;
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, count = 0;
  for (let py = 0; py < eh; py += 1) {
    for (let px = 0; px < ew; px += 1) {
      const i = (py * ew + px) * 4;
      const dist = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]);
      if (dist > 90) {
        count += 1;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (count < 8 || maxX < 0) return null;
  const tight = { x: ex + minX, y: ey + minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  // 紧盒与模型框面积比过悬殊 = grounding 不可信，弃用精炼回退模型框
  const ratio = (tight.w * tight.h) / (box.w * box.h);
  if (ratio < 0.2 || ratio > 4) return null;
  return tight;
}

function parseRgb(rgb) {
  const m = String(rgb).match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [255, 255, 255];
}

function sampleBackground(ctx, x, y, w, h) {
  // 取框外一圈像素的中位色作为背景
  const pts = [];
  const pad = 2;
  for (let i = 0; i < 8; i += 1) {
    const px = Math.round(x + (w * i) / 7);
    pts.push([px, Math.round(y - pad)], [px, Math.round(y + h + pad)]);
  }
  for (let i = 0; i < 5; i += 1) {
    const py = Math.round(y + (h * i) / 4);
    pts.push([Math.round(x - pad), py], [Math.round(x + w + pad), py]);
  }
  const rs = [];
  const gs = [];
  const bs = [];
  for (const [px, py] of pts) {
    if (px < 0 || py < 0 || px >= ctx.canvas.width || py >= ctx.canvas.height) continue;
    const d = ctx.getImageData(px, py, 1, 1).data;
    rs.push(d[0]); gs.push(d[1]); bs.push(d[2]);
  }
  const med = (arr) => (arr.length ? arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)] : 255);
  return `rgb(${med(rs)},${med(gs)},${med(bs)})`;
}

function sampleTextColor(ctx, x, y, w, h) {
  // 框内最暗像素近似原文字色
  const data = ctx.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
  let best = [34, 34, 34];
  let bestLum = Infinity;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum < bestLum) {
      bestLum = lum;
      best = [data[i], data[i + 1], data[i + 2]];
    }
  }
  return `rgb(${best[0]},${best[1]},${best[2]})`;
}

/** 同行相邻/重叠框合并，避免 "Instruction" + "tree" 分裂留尾巴。 */
/** 过滤坏框 + 重叠去重：模型 grounding 不可靠时宁可少抹不乱抹。 */
export function cleanRegions(regions, width, height) {
  const boxes = regions
    .map((r) => ({ ...r, px: r.px || toPixelBox(r.box, width, height) }))
    .filter((r) => r.px.w >= 4 && r.px.h >= 4 && r.px.w <= width * 0.9 && r.px.h <= height * 0.25);
  const kept = [];
  for (const r of boxes) {
    const dup = kept.some((k) => {
      const ix = Math.max(0, Math.min(k.px.x + k.px.w, r.px.x + r.px.w) - Math.max(k.px.x, r.px.x));
      const iy = Math.max(0, Math.min(k.px.y + k.px.h, r.px.y + r.px.h) - Math.max(k.px.y, r.px.y));
      const inter = ix * iy;
      const minArea = Math.min(k.px.w * k.px.h, r.px.w * r.px.h);
      return inter > 0.35 * minArea;
    });
    if (!dup) kept.push(r);
  }
  return kept;
}

export function mergeRegions(regions, width = 1000, height = 1000) {
  const list = regions
    .map((r) => ({ ...r, px: r.px || toPixelBox(r.box, width, height) }))
    .sort((a, b) => (a.px.y - b.px.y) || (a.px.x - b.px.x));
  const out = [];
  for (const region of list) {
    const { x, y, w, h } = region.px;
    const last = out[out.length - 1];
    if (last) {
      const overlap = Math.min(y + h, last.px.y + last.px.h) - Math.max(y, last.px.y);
      const gap = x - (last.px.x + last.px.w);
      if (overlap > 0.6 * Math.min(h, last.px.h) && gap <= 0.8 * Math.min(h, last.px.h) && gap >= -0.5 * Math.min(h, last.px.h)) {
        const nx = Math.min(last.px.x, x);
        const ny = Math.min(last.px.y, y);
        last.px = { x: nx, y: ny, w: Math.max(last.px.x + last.px.w, x + w) - nx, h: Math.max(last.px.y + last.px.h, y + h) - ny };
        last.zh = `${last.zh} ${region.zh}`.trim();
        continue;
      }
    }
    out.push({ ...region, px: { ...region.px } });
  }
  return out;
}

/** 在原图上抹字+回填中文，返回 dataURL。 */
export async function renderInpaint(imageDataUrl, regions) {
  const img = await loadImage(imageDataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  for (const region of mergeRegions(cleanRegions(regions, canvas.width, canvas.height), canvas.width, canvas.height)) {
    const raw = region.px;
    if (raw.w < 2 || raw.h < 2) continue;
    // 本地精炼：模型框只作大致定位，实际几何取窗口内文字像素的紧包围盒
    const tight = refineBox(ctx, raw) || raw;
    const { x, y, w, h } = tight;
    const color = sampleTextColor(ctx, x, y, w, h);
    const bg = sampleBackground(ctx, x, y, w, h);
    const bgRgb = parseRgb(bg);
    const padX = Math.max(2, w * 0.06);
    const padY = Math.max(1, h * 0.12);
    const ex = Math.max(0, Math.round(x - padX));
    const ey = Math.max(0, Math.round(y - padY));
    const ew = Math.min(canvas.width - ex, Math.round(w + padX * 2));
    const eh = Math.min(canvas.height - ey, Math.round(h + padY * 2));
    // OCR 框精确，整框填背景色保证抹净（框内一般无需要保留的图形）
    ctx.fillStyle = bg;
    ctx.fillRect(ex, ey, ew, eh);
    ctx.fillStyle = color;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    let size = Math.max(8, h * 0.95);
    ctx.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    while (size > 6 && ctx.measureText(region.zh).width > w * 1.1) {
      size -= 1;
      ctx.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    }
    ctx.fillText(region.zh, x, y + (h - size) / 2);
  }
  return canvas.toDataURL("image/png");
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}
