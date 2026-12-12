import test from "node:test";
import assert from "node:assert/strict";
import { createRichRenderer } from "../src/core/math.js";

const fakeMarkdown = { render: (t) => `<p>${t.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>` };
const fakeKatex = { renderToString: (tex, opt) => `<span class="katex" data-display="${opt.displayMode}">${tex}</span>` };
const render = createRichRenderer({ markdown: fakeMarkdown, katex: fakeKatex });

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
