/** 所有 Prompt 集中在这里：三档理解（词 / 段 / 论文）各一套。 */

import { chunksToContext } from "./chunker.js";
import { TOOLS_HINT } from "./tools.js";
import { truncate } from "./text.js";

export const ANSWER_LANG = "中文";

const READER_ROLE = "你是严谨的学术论文阅读助手，服务对象是中文读者。只依据给出的论文内容回答；不确定时明确说不确定，不要编造。";

function paperHeader(paper = {}) {
  const lines = [];
  if (paper.title) lines.push(`论文标题：${paper.title}`);
  if (paper.outline?.length) lines.push(`章节结构：${paper.outline.join(" / ")}`);
  if (paper.abstract) lines.push(`摘要：${truncate(paper.abstract, 1600)}`);
  return lines.join("\n");
}

export function wordMessages({ word, sentence, paragraph, section, page, paper, prevParagraph, nextParagraph }) {
  const system = `${READER_ROLE}
你现在做"语境词典"：解释用户在论文里选中的单词或短语在此处的确切含义，而不是普通词典释义。
输出 Markdown，固定包含：
1. **文中义**：一句话给出在此处的准确中文含义；
2. **词性与读音**：词性 + IPA（不确定就省略读音）；
3. **为什么是这个意思**：结合本句、本节说明，指出是术语、缩写还是一词多义；
4. **搭配/易混**：最多两条；
5. **例句**：用论文语境造一句中文解释性例句（不要伪造原文引用）。
不要输出与任务无关的开场白。`;

  const context = [
    paperHeader(paper),
    `位置：第 ${page || "?"} 页${section ? ` · ${section}` : ""}`,
    prevParagraph ? `上一段：${truncate(prevParagraph, 500)}` : "",
    paragraph ? `所在段落：${truncate(paragraph, 1200)}` : "",
    nextParagraph ? `下一段：${truncate(nextParagraph, 500)}` : "",
    sentence ? `所在句子：${sentence}` : ""
  ].filter(Boolean).join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: `${context}\n\n选中的词：**${word}**` }
  ];
}

const RICH_HINT = `
呈现形式（图文并茂）：
- 用 Markdown 组织：小标题、列表、表格对比；
- 公式用 $…$ / $$…$$；
- 需要示意图/流程/结构时，输出 \`\`\`svg 代码块（简洁矢量图，含中文标注，viewBox 齐全，不要脚本）；不要用 ASCII/box-drawing 字符画；
- 需要复杂排版/卡片/对比表时可用 \`\`\`html 代码块（仅静态标签，无脚本）；
- 不要输出整页 HTML 文档，只输出片段。`;

const SELECTION_TASKS = {
  interpret: "解读框选区域：先判断内容是图、公式、表格还是文字，再按对应方式讲——图：一句话说明想证明什么，按子图/坐标轴/图例/曲线逐块解释（含义、单位、趋势、关键数值）；公式：逐符号解释含义/量纲/取值，说明每项作用与为什么这样设计；表格：行列含义与关键数值对比；文字：通俗解释。混合内容分别讲。最后说明它支撑论文哪个论点、有何局限。框选常被裁切：内容不完整时必须调用 read_paper 读该页及邻页全文补全，不要猜测被裁掉的部分。",
  figure: "讲解这张图：先一句话说明图想证明什么；再按子图/坐标轴/图例/曲线逐块解释（含义、单位、趋势、关键数值）；最后说明它支撑了论文的哪个论点、有何局限。若图中有公式或表格一并解释。",
  translate: "把这段原文翻译成准确、通顺的中文。公式、变量名、引用编号保持原样，不要解释。",
  explain: "用中文解释这段在说什么。先给一句话结论，再拆解关键概念、假设和逻辑关系。术语保留英文原词。",
  simplify: "把这段改写成中文大白话，面向刚进入这个领域的研究生。允许打比方，但不要牺牲准确性。",
  formula: "解释这段里的公式或符号：每个符号的含义、量纲/取值、这一项在方法里起什么作用、为什么这样设计。",
  critique: "以审稿人视角分析这段：它想证明什么、证据是否充分、可能的替代解释或局限是什么。"
};

export function selectionMessages({ action = "explain", text, paper, page, section, paragraph }) {
  const task = SELECTION_TASKS[action] || SELECTION_TASKS.explain;
  const system = `${READER_ROLE}
${task}
输出 Markdown，简洁分段，不要复述整段原文。${RICH_HINT}`;
  const context = [paperHeader(paper), `位置：第 ${page || "?"} 页${section ? ` · ${section}` : ""}`]
    .filter(Boolean).join("\n");
  const around = paragraph && paragraph !== text ? `\n\n所在段落（供理解上下文）：${truncate(paragraph, 1600)}` : "";
  return [
    { role: "system", content: system },
    { role: "user", content: `${context}\n\n选中的内容：\n"""\n${truncate(text, 4000)}\n"""${around}` }
  ];
}

export function qaMessages({ question, paper, chunks = [], history = [] }) {
  const system = `${READER_ROLE}
回答规则：
- 优先使用"检索到的原文片段"，必要时引用摘要和章节结构；
- 每个关键结论后标注来源页码，格式如 [p.7]；
- 如果片段不足以回答，直接说明缺什么证据，并指出应看哪一节；
- 用中文回答，术语首次出现时保留英文。${RICH_HINT}${TOOLS_HINT}`;
  const excerpts = chunks.length
    ? `检索到的原文片段：\n${chunksToContext(chunks)}`
    : "（本次没有检索到原文片段，只能依据摘要和章节结构回答，请明确说明这一点。）";
  const messages = [{ role: "system", content: system }];
  for (const turn of history.slice(-6)) {
    if (!turn?.question || !turn?.answer) continue;
    messages.push({ role: "user", content: turn.question });
    messages.push({ role: "assistant", content: turn.answer });
  }
  messages.push({
    role: "user",
    content: `${paperHeader(paper)}\n\n${excerpts}\n\n问题：${question}`
  });
  return messages;
}

export const OVERVIEW_TASKS = {
  summary: { label: "全文摘要", query: "abstract introduction contribution summary conclusion", ask: "用 300-500 字中文总结这篇论文：问题、方法、主要结果、意义。分小节输出。" },
  method: { label: "方法拆解", query: "method approach architecture training objective", ask: "拆解这篇论文的方法：整体框架、关键模块、训练目标、实现细节。用有序列表，标注页码。" },
  novelty: { label: "创新点", query: "novel contribution we propose unlike prior work", ask: "提炼这篇论文相对已有工作的创新点，逐条说明'新在哪、为什么有效'，并区分作者声称与证据支持。" },
  limitations: { label: "局限与疑点", query: "limitation failure case assumption future work", ask: "分析这篇论文的局限、未验证的假设和潜在失败模式。给出可追问的审稿问题。" }
};

export function overviewMessages({ task = "summary", paper, chunks = [] }) {
  const spec = OVERVIEW_TASKS[task] || OVERVIEW_TASKS.summary;
  const system = `${READER_ROLE}
${spec.ask}
输出 Markdown；引用页码格式 [p.N]；不要泛泛而谈，尽量给出论文中的具体证据。${RICH_HINT}`;
  return [
    { role: "system", content: system },
    {
      role: "user",
      content: `${paperHeader(paper)}\n\n相关原文片段：\n${chunks.length ? chunksToContext(chunks) : truncate(paper.fullText || "", 6000)}`
    }
  ];
}

export function translateMessages({ paragraphs, targetLang = "简体中文", paperTitle = "", section = "" }) {
  const system = `你是学术论文翻译器，把英文论文翻译成${targetLang}。
要求：
- 忠实、术语准确；首次出现的术语用"中文（English）"；
- 保留公式、变量名、引用编号、Markdown 结构；
- 不添加解释，不省略句子；
- 严格按输入的编号输出，格式为 "[[n]] 译文"，不要输出编号以外的内容。`;
  const body = paragraphs.map((text, index) => `[[${index + 1}]] ${text}`).join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `论文：${paperTitle}\n章节：${section}\n\n${body}` }
  ];
}

export function queryKeywordsMessages({ question }) {
  return [
    {
      role: "system",
      content: "把用户的中文问题改写成用于检索英文论文的英文关键词。只输出一行关键词，用空格分隔，不要解释、不要标点。"
    },
    { role: "user", content: question }
  ];
}

/** 解析 "[[1]] ..." 批量译文；缺号返回 null，交由调用方降级为逐段翻译。 */
export function parseNumberedTranslations(text, count) {
  const output = new Array(count).fill("");
  const pattern = /\[\[(\d+)\]\]\s*([\s\S]*?)(?=\n?\[\[\d+\]\]|$)/g;
  let match;
  while ((match = pattern.exec(String(text || "")))) {
    const index = Number(match[1]) - 1;
    if (index >= 0 && index < count) output[index] = match[2].trim();
  }
  return output.every(Boolean) ? output : null;
}

/** 扫描页 OCR：整页图片 → 按段转写文本。 */
export function ocrMessages({ image }) {
  return [
    {
      role: "system",
      content: "你是论文页面 OCR 转写器。把图片中的正文按阅读顺序完整转写为纯文本。要求：按自然段分段，段与段之间空一行；行内与行间公式转成 LaTeX 并用 $ 包裹；双栏先左后右；跳过页眉、页脚、页码；图表只转写标题与图注；不要添加解释，不要遗漏句子。"
    },
    {
      role: "user",
      content: [
        { type: "text", text: "转写这一页：" },
        { type: "image", mime: image.mime || "image/png", base64: image.base64 }
      ]
    }
  ];
}

/** 框选区域（公式/图表）→ 多模态解释。 */
export function visionMessages({ action = "interpret", image, paper, page, section, chunks = [] }) {
  const task = action === "recreate"
    ? "把这张图复原为中文版。输出要求（严格遵守）：只输出一个完整、闭合的 \`\`\`svg 代码块，代码块之外禁止任何文字（无标题/无解释/无注释/无总结）。SVG 重绘原图：保持子图布局/坐标轴/刻度/图例/曲线趋势/柱状数值/编号，仅把英文文字替换为准确中文术语（保留必要英文缩写）；元素≤200 个但必须包含原图全部子图与数据系列（曲线/柱状/数值/图例/箭头），布局比例接近原图，不得省略下方结果图；原图不清处在 SVG 内用中文小字标「原图不清」。"
    : (SELECTION_TASKS[action] || SELECTION_TASKS.interpret);
  const system = `${READER_ROLE}
用户从论文 PDF 里框选了一块区域（图、公式或排版复杂的段落），截图附在消息里。
${task}
先说明你从图里看到了什么，再展开。看不清的部分明确说看不清，不要猜。${RICH_HINT}`;
  const context = [
    paperHeader(paper),
    `位置：第 ${page || "?"} 页${section ? ` · ${section}` : ""}`,
    chunks.length ? `框选附近原文：\n${chunksToContext(chunks)}` : ""
  ].filter(Boolean).join("\n\n");
  return [
    { role: "system", content: system + TOOLS_HINT },
    {
      role: "user",
      content: [
        { type: "text", text: context },
        { type: "image", mime: image.mime || "image/png", base64: image.base64 }
      ]
    }
  ];
}

/** OCR 转写文本 → 段落（空行分段）。 */
export function ocrTextToParagraphs(text) {
  return String(text || "")
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 1);
}

/** 抹字回填：只返回文字框+译文 JSON，供 canvas 在原图像素上抹除+回填。 */
export function inpaintMessages({ image }) {
  return [
    {
      role: "system",
      content: "你是论文图片文字定位与翻译器。只输出一个 JSON 数组（可用 ```json 围栏），每项仅 {\"box\":[x1,y1,x2,y2],\"zh\":\"中文译文\"}（不要 en 字段以省长度）。box 用 0-1000 归一化坐标（相对整张图）。覆盖图中所有英文文本：子图标题/面板标题/坐标轴名/刻度标签/图例/注释/框内文字/按钮文字，小字也要列；纯数字/单位/公式/模型缩写不列。译文准确简洁、符合学术术语。不要输出任何其它文字。"
    },
    {
      role: "user",
      content: [
        { type: "text", text: "定位并翻译这张图中的英文文字：" },
        { type: "image", mime: image.mime || "image/png", base64: image.base64 }
      ]
    }
  ];
}

/** 批量翻译 OCR 文本行：按序返回 zh JSON 数组。 */
export function batchTranslateMessages(lines) {
  return [
    { role: "system", content: "你是学术论文图注翻译器。输入为 JSON 数组 [{\"i\":序号,\"en\":原文}]。只输出 JSON 数组 [{\"i\":序号,\"zh\":译文}]，逐条译为准确简洁的中文学术术语（含引号内指令句）；纯数字/单位/模型缩写原样保留。序号必须与输入一一对应。不要输出其它文字。" },
    { role: "user", content: JSON.stringify(lines.map((en, i) => ({ i, en }))) }
  ];
}
