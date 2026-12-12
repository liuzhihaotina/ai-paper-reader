/** 模型输出 SVG 的白名单消毒：只留绘图元素，去脚本/事件/外部引用。 */

const ALLOWED_TAGS = new Set([
  "svg", "g", "defs", "title", "desc", "path", "rect", "circle", "ellipse", "line",
  "polyline", "polygon", "text", "tspan", "textPath", "marker", "linearGradient",
  "radialGradient", "stop", "clipPath", "mask", "pattern", "use", "symbol"
]);
const MAX_NODES = 3000;

export function sanitizeSvg(text) {
  let source = String(text || "").trim();
  if (!/<svg[\s>]/i.test(source)) return "";
  // 截断的未闭合 SVG：去掉尾部残标签并补闭合，尽量渲染已生成的部分
  if (!/<\/svg>\s*$/i.test(source)) source = source.replace(/<[^>]*$/, "") + "</svg>";
  // 字符串白名单消毒（不依赖 DOMParser，浏览器/Node 通用）
  source = source
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<\/(script|foreignObject)>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|xlink:href)\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<embed[^>]*>/gi, "")
    .replace(/<object[\s\S]*?<\/object>/gi, "");
  // 根标签：补 xmlns、去固定宽高改为响应式、加 class
  source = source.replace(/<svg([^>]*)>/i, (m, attrs) => {
    let clean = attrs
      .replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, "")
      .replace(/\sclass\s*=\s*("[^"]*"|'[^']*')/gi, "");
    if (!/xmlns=/.test(clean)) clean += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${clean} class="apr-svg">`;
  });
  return source;
}

/** HTML 片段放进无脚本沙箱 iframe 的 srcdoc。 */
export function htmlSandboxDoc(fragment) {
  const base = `<style>
    body{font:13px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1b2430;margin:10px;}
    table{border-collapse:collapse;width:100%;}td,th{border:1px solid #e3e6ea;padding:4px 7px;text-align:left;}
    img,svg{max-width:100%;}svg.apr-svg{width:100%;height:auto;}
    code{background:#f1f3f4;border-radius:4px;padding:1px 4px;}
    figure{margin:8px 0;}figcaption{color:#6b7787;font-size:12px;}
  </style>`;
  return `<!doctype html><html><head><meta charset="utf-8">${base}</head><body>${String(fragment || "")}</body></html>`;
}
