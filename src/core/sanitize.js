/** 模型输出 SVG 的白名单消毒：只留绘图元素，去脚本/事件/外部引用。 */

const ALLOWED_TAGS = new Set([
  "svg", "g", "defs", "title", "desc", "path", "rect", "circle", "ellipse", "line",
  "polyline", "polygon", "text", "tspan", "textPath", "marker", "linearGradient",
  "radialGradient", "stop", "clipPath", "mask", "pattern", "use", "symbol"
]);
const MAX_NODES = 3000;

export function sanitizeSvg(text) {
  const source = String(text || "").trim();
  if (!/<svg[\s>]/i.test(source)) return "";
  let doc;
  try {
    doc = new DOMParser().parseFromString(source, "image/svg+xml");
  } catch {
    return "";
  }
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) return "";

  let count = 0;
  const walk = (node) => {
    for (const child of [...node.children]) {
      const tag = child.nodeName.toLowerCase();
      count += 1;
      if (count > MAX_NODES || !ALLOWED_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        const value = String(attr.value || "");
        if (name.startsWith("on") || /javascript:/i.test(value) || /expression\(/i.test(value)) {
          child.removeAttribute(attr.name);
          continue;
        }
        if ((name === "href" || name === "xlink:href") && !value.startsWith("#")) {
          child.removeAttribute(attr.name);
        }
      }
      walk(child);
    }
  };
  for (const attr of [...root.attributes]) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on") || /javascript:/i.test(attr.value)) root.removeAttribute(attr.name);
  }
  walk(root);
  root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  if (!root.getAttribute("viewBox") && root.getAttribute("width") && root.getAttribute("height")) {
    root.setAttribute("viewBox", `0 0 ${parseFloat(root.getAttribute("width"))} ${parseFloat(root.getAttribute("height"))}`);
  }
  root.removeAttribute("width");
  root.removeAttribute("height");
  root.setAttribute("class", "apr-svg");
  return new XMLSerializer().serializeToString(root);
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
