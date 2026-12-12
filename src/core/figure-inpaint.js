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

/** 在原图上抹字+回填中文，返回 dataURL。 */
export async function renderInpaint(imageDataUrl, regions) {
  const img = await loadImage(imageDataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  for (const region of regions) {
    const { x, y, w, h } = toPixelBox(region.box, canvas.width, canvas.height);
    if (w < 2 || h < 2) continue;
    const color = sampleTextColor(ctx, x, y, w, h);
    const bg = sampleBackground(ctx, x, y, w, h);
    ctx.fillStyle = bg;
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = color;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    let size = Math.max(8, h * 0.82);
    ctx.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    while (size > 6 && ctx.measureText(region.zh).width > w * 1.05) {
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
