import test from "node:test";
import assert from "node:assert/strict";
import { createRichRenderer } from "../src/core/math.js";

const fakeMarkdown = { render: (t) => `<p>${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>` };
const fakeKatex = { renderToString: (tex, opt) => `<span class="katex" data-display="${opt.displayMode}">${tex}</span>` };
const render = createRichRenderer({
  markdown: fakeMarkdown,
  katex: fakeKatex,
  sanitizeSvg: (t) => `<svg class="apr-svg" data-sanitized="1">${t.replace(/<\/?svg>/g, "")}</svg>`,
  htmlSandboxDoc: (t) => `<html><body>${t}</body></html>`
});

test("块级与行内公式抽占位后回填，下标不被 markdown 破坏", () => {
  const html = render("前 $$J_H(x)$$ 中 $d_k$ 后");
  assert.match(html, /data-display="true">J_H\(x\)/);
  assert.match(html, /data-display="false">d_k/);
  assert.ok(!html.includes("@@MATH"));
});

test("\\[ \\] 与 \\( \\) 定界符", () => {
  const html = render("\\[a_b\\] 和 \\(c_d\\)");
  assert.match(html, /data-display="true">a_b/);
  assert.match(html, /data-display="false">c_d/);
});

test("代码围栏内的 $ 不视为公式", () => {
  const html = render("```\nprice $5 and $6\n```\n outside $x$");
  assert.match(html, /price \$5 and \$6/);
  assert.match(html, /data-display="false">x/);
});

test("KaTeX 抛错时降级为 code", () => {
  const bad = createRichRenderer({ markdown: fakeMarkdown, katex: { renderToString: () => { throw new Error("bad tex"); } } });
  assert.match(bad("$x$"), /<code>x<\/code>/);
});

test("无数学公式时原样走 markdown", () => {
  assert.equal(render("普通 **文本**"), fakeMarkdown.render("普通 **文本**"));
});

test("svg/html 围栏与裸 svg 抽占位回填", () => {
  const html = render('前\n```svg\n<svg><rect/></svg>\n```\n中\n```html\n<b>x</b>\n```\n后 <svg><circle/></svg>');
  assert.match(html, /data-sanitized="1"/);
  assert.match(html, /<iframe class="apr-html" sandbox=""/);
  assert.ok(!html.includes("@@RICH"));
  assert.ok(!html.includes("```"));
});

test("普通代码围栏不被当富块", () => {
  const html = render("```js\nconst a = 1;\n```");
  assert.match(html, /const a = 1;/);
  assert.ok(!html.includes("iframe"));
});

test("无语言/xml 代码块里的 SVG 也渲染", () => {
  const a = render("```\n<svg viewBox='0 0 10 10'><rect/></svg>\n```");
  assert.match(a, /data-sanitized="1"/);
  const b = render("```xml\n<svg><circle/></svg>\n```");
  assert.match(b, /data-sanitized="1"/);
  const c = render("```\n<div><table><tr><td>x</td></tr></table></div>\n```");
  assert.match(c, /iframe class="apr-html"/);
  const d = render("```python\nprint(1)\n```");
  assert.match(d, /print\(1\)/);
  assert.ok(!d.includes("iframe"));
});

test("字符画识别为 ascii 块", async () => {
  const { isAsciiArt } = await import("../src/core/math.js");
  const art = "┌───┬───┐\n│ a │ b │\n└───┴───┘";
  assert.equal(isAsciiArt(art), true);
  assert.equal(isAsciiArt("print(1)\nprint(2)\nprint(3)"), false);
  const html = render("```\n" + art + "\n```");
  assert.match(html, /pre class="ascii-art"/);
});

test("未闭合 svg 围栏自动闭合渲染(不显示源码)", () => {
  const html = render("```svg\n<svg viewBox='0 0 10 10'><rect/></svg>");
  assert.match(html, /data-sanitized="1"/);
  assert.ok(!html.includes("```"));
});

test("未闭合裸 SVG 也渲染而非源码", () => {
  const html = render("前文\n<svg viewBox='0 0 10 10'><rect x='1' y='1' width='2' height='2'/>");
  assert.match(html, /data-sanitized="1"/);
  assert.ok(!html.includes("&lt;svg"));
});
