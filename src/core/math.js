/**
 * 富文本渲染：先抽数学片段占位 → markdown → 回填 KaTeX。
 * 直接对 markdown 结果做替换会把 J_H 的下标当成斜体，故必须在 markdown 之前抽。
 * 代码围栏内的 $ 不视为数学。
 */

const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
const FENCE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const RICH_FENCE_RE = /```(svg|html)[^\n]*\n([\s\S]*?)```/gi;
const RAW_SVG_RE = /<svg[\s\S]*?<\/svg>/gi;
const BOX_CHARS = /[─│┌┐└┘├┤┬┴┼━┃┏┓┗┛┣┫┳┻╋═║╔╗╚╝╠╣╦╩╬+\-|]{3,}/;

/** 字符画：多行且含大量框线字符。 */
export function isAsciiArt(text) {
  const lines = String(text || "").split("\n").filter((l) => l.trim());
  if (lines.length < 3) return false;
  const boxy = lines.filter((l) => BOX_CHARS.test(l)).length;
  return boxy / lines.length > 0.5;
}

/**
 * 富讲解渲染：SVG 示意图 / HTML 排版 / 数学公式 / Markdown。
 * SVG 白名单消毒后内联；HTML 进无脚本沙箱 iframe；公式 KaTeX。
 * 顺序：先抽富块与数学占位 → markdown → 回填，避免下标/标签被 markdown 破坏。
 */
export function createRichRenderer({ markdown, katex, sanitizeSvg, htmlSandboxDoc }) {
  return function renderRich(text) {
    const source = String(text ?? "");
    const math = [];
    const rich = [];
    const stashMath = (tex, display) => {
      math.push({ tex: tex.trim(), display });
      return `@@MATH${math.length - 1}@@`;
    };
    const stashRich = (kind, content) => {
      rich.push({ kind, content });
      return `\n\n@@RICH${rich.length - 1}@@\n\n`;
    };

    // 1) 抽富块：显式 ```svg/```html，以及"无语言/其它语言但内容是 SVG/HTML"的代码块
    let staged = source.replace(/```[^\n]*\n([\s\S]*?)```/g, (m, body) => {
      const t = String(body || "").trim();
      if (/^<svg[\s>]/i.test(t)) return stashRich("svg", t);
      if (isAsciiArt(t)) return stashRich("ascii", t);
      if (/^<(html|div|table|figure|section|p|img|span|ul|ol|h[1-6])[\s>]/i.test(t)) return stashRich("html", t);
      return m;
    });
    staged = staged.replace(RICH_FENCE_RE, (m, kind, body) => stashRich(kind.toLowerCase(), body));
    staged = staged.replace(RAW_SVG_RE, (m) => stashRich("svg", m));
    // 截断导致未闭合的 svg 围栏：把剩余部分当 SVG 自动闭合，避免显示源码
    staged = staged.replace(/```svg[^\n]*\n([\s\S]*)$/i, (m, body) => stashRich("svg", body));
    // 裸未闭合 SVG（无围栏）同样兜底
    staged = staged.replace(/<svg[\s\S]*$/i, (m) => (/<\/svg>/i.test(m) ? m : stashRich("svg", m)));

    // 2) 其余代码块原样保留，段内抽数学
    let protectedSource = "";
    let last = 0;
    for (const match of staged.matchAll(FENCE_RE)) {
      protectedSource += staged.slice(last, match.index).replace(MATH_RE, (m, a, b, c, d) => stashMath(a ?? b ?? c ?? d, Boolean(a || b)));
      protectedSource += match[0];
      last = match.index + match[0].length;
    }
    protectedSource += staged.slice(last).replace(MATH_RE, (m, a, b, c, d) => stashMath(a ?? b ?? c ?? d, Boolean(a || b)));

    let html = markdown.render(protectedSource);
    html = html.replace(/@@MATH(\d+)@@/g, (m, index) => {
      const item = math[Number(index)];
      if (!item) return m;
      try {
        return katex.renderToString(item.tex, { throwOnError: false, displayMode: item.display, output: "html" });
      } catch {
        return `<code>${item.tex}</code>`;
      }
    });
    html = html.replace(/(<p>)?@@RICH(\d+)@@(<\/p>)?/g, (m, open, index, close) => {
      const item = rich[Number(index)];
      if (!item) return m;
      if (item.kind === "ascii") {
        return `<pre class="ascii-art">${item.content.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`;
      }
      if (item.kind === "svg") {
        const safe = sanitizeSvg ? sanitizeSvg(item.content) : "";
        return safe || `<pre>${item.content.replace(/</g, "&lt;")}</pre>`;
      }
      const doc = htmlSandboxDoc ? htmlSandboxDoc(item.content) : item.content;
      return `<iframe class="apr-html" sandbox="" srcdoc="${doc.replace(/"/g, "&quot;")}" title="AI 生成的排版片段"></iframe>`;
    });
    return html;
  };
}
