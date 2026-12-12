/**
 * 富文本渲染：先抽数学片段占位 → markdown → 回填 KaTeX。
 * 直接对 markdown 结果做替换会把 J_H 的下标当成斜体，故必须在 markdown 之前抽。
 * 代码围栏内的 $ 不视为数学。
 */

const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
const FENCE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;

export function createRichRenderer({ markdown, katex }) {
  return function renderRich(text) {
    const source = String(text ?? "");
    const math = [];
    const stash = (tex, display) => {
      math.push({ tex: tex.trim(), display });
      return `@@MATH${math.length - 1}@@`;
    };

    // 代码块原样保留，其余段抽数学
    let protectedSource = "";
    let last = 0;
    for (const match of source.matchAll(FENCE_RE)) {
      protectedSource += source.slice(last, match.index).replace(MATH_RE, (m, a, b, c, d) => stash(a ?? b ?? c ?? d, Boolean(a || b)));
      protectedSource += match[0];
      last = match.index + match[0].length;
    }
    protectedSource += source.slice(last).replace(MATH_RE, (m, a, b, c, d) => stash(a ?? b ?? c ?? d, Boolean(a || b)));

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
    return html;
  };
}
