/**
 * PDF 文字层 → 行 → 段落 → 文档模型。
 * 纯函数，只吃 pdf.js textContent 的原始 item，方便单测。
 *
 * 目标不是重排整页版面，而是给"语境词典 / RAG / 逐段翻译"提供可用的段落与章节。
 */

import { normalizeSpace } from "./text.js";

const LIGATURES = {
  "\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl",
  "\ufb05": "st", "\ufb06": "st", "\ufb00": "ff"
};
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

const SECTION_WORDS = new Set([
  "abstract", "introduction", "related work", "background", "preliminaries", "method",
  "methods", "methodology", "approach", "experiments", "experiment", "evaluation",
  "results", "result", "discussion", "conclusions", "conclusion", "references",
  "appendix", "acknowledgments", "acknowledgements", "limitations"
]);

export function cleanItemText(value) {
  return String(value ?? "")
    .replace(/[\ufb00-\ufb06]/g, (ch) => LIGATURES[ch] || ch)
    .replace(/\u00ad/g, "")
    .replace(/\u0000/g, "");
}

function isCjkBoundary(left, right) {
  return CJK_RE.test(left.slice(-1)) || CJK_RE.test(right.slice(0, 1));
}

/** pdf.js item → 视觉行。 */
export function linesFromItems({ page = 1, items = [], pageHeight = 0, pageWidth = 0 } = {}) {
  const raw = [];
  for (const item of items || []) {
    const text = cleanItemText(item?.str);
    if (!text) continue;
    const transform = Array.isArray(item.transform) ? item.transform : null;
    if (!transform) continue;
    const x = Number(transform[4]) || 0;
    const baseline = Number(transform[5]) || 0;
    const y = pageHeight ? pageHeight - baseline : -baseline;
    const h = Math.abs(Number(item.height) || Number(transform[3]) || 10);
    const w = Math.abs(Number(item.width) || 0);
    raw.push({ text, x, xEnd: x + w, y, h, w, fontName: item.fontName || "" });
  }
  if (!raw.length) return [];

  raw.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const lineHeight = median(raw.map((item) => item.h)) || 10;
  const tol = Math.max(1.5, lineHeight * 0.45);

  const lines = [];
  let bucket = [raw[0]];
  let bucketY = raw[0].y;
  const flush = () => {
    bucket.sort((a, b) => a.x - b.x);
    // 同一基线上左右两栏是两行，不是一行：按大间隙再切一次。
    const segments = [];
    let segment = [bucket[0]];
    for (let i = 1; i < bucket.length; i += 1) {
      const prev = bucket[i - 1];
      const gap = bucket[i].x - prev.xEnd;
      if (gap > Math.max(18, bucket[i].h * 2.2)) {
        segments.push(segment);
        segment = [bucket[i]];
      } else {
        segment.push(bucket[i]);
      }
    }
    segments.push(segment);

    for (const group of segments) {
      const parts = [];
      const rawParts = [];
      for (const item of group) {
        const prev = rawParts.at(-1);
        let text = item.text;
        if (prev) {
          const gap = item.x - prev.xEnd;
          const needSpace = gap > Math.max(0.8, item.h * 0.16) &&
            !/\s$/.test(prev.text) && !/^\s/.test(text) && !isCjkBoundary(prev.text, text);
          if (needSpace && !/^-/.test(text)) parts.push(" ");
        }
        parts.push(text);
        rawParts.push(item);
      }
      const joined = normalizeSpace(parts.join(""));
      if (!joined) continue;
      const h = Math.max(...group.map((item) => item.h));
      lines.push({
        page,
        text: joined,
        x0: Math.min(...group.map((item) => item.x)),
        x1: Math.max(...group.map((item) => item.xEnd)),
        y: bucketY,
        h,
        fontName: group[0].fontName || ""
      });
    }
  };
  for (let i = 1; i < raw.length; i += 1) {
    const item = raw[i];
    if (Math.abs(item.y - bucketY) <= tol) {
      bucket.push(item);
    } else {
      flush();
      bucket = [item];
      bucketY = item.y;
    }
  }
  flush();

  lines.sort((a, b) => (a.y - b.y) || (a.x0 - b.x0));
  return lines;
}

/** 双栏检测 + 阅读顺序：整行跨栏/通栏切断栏带，栏带内先左后右。 */
export function orderLines(lines, pageWidth) {
  const mid = pageWidth / 2;
  if (!mid) return lines.map((line) => ({ ...line, column: 0 }));
  const isFull = (line) =>
    (line.x0 < mid - 24 && line.x1 > mid + 24) || (line.x1 - line.x0) > pageWidth * 0.62;
  const columnLines = lines.filter((line) => !isFull(line));
  const left = columnLines.filter((line) => line.x1 <= mid + 16).length;
  const right = columnLines.filter((line) => line.x0 >= mid - 16).length;
  const twoColumn = left >= 6 && right >= 6;
  if (!twoColumn) return lines.map((line) => ({ ...line, column: 0 }));

  const ordered = [];
  let band = [];
  const flushBand = () => {
    if (!band.length) return;
    const leftBand = band.filter((line) => line.x1 <= mid + 16).map((line) => ({ ...line, column: 1 }));
    const rightBand = band.filter((line) => line.x1 > mid + 16).map((line) => ({ ...line, column: 2 }));
    ordered.push(...leftBand, ...rightBand);
    band = [];
  };
  for (const line of lines) {
    if (isFull(line)) {
      flushBand();
      ordered.push({ ...line, column: 0 });
    } else {
      band.push(line);
    }
  }
  flushBand();
  return ordered;
}

export function isHeadingLine(line, bodyHeight) {
  const text = normalizeSpace(line.text);
  if (!text || text.length > 110) return false;
  const lower = text.toLowerCase().replace(/[:：]$/, "");
  if (SECTION_WORDS.has(lower)) return true;
  // 编号章节：数字后必须跟点或空白，否则 "32D latent 256D OmniUAS" 这类公式行会误中
  if (/^(?:\d+(?:\.\d+)*\.\s*|\d+(?:\.\d+)*\s+|[IVX]{1,4}\.\s*)[A-Z][A-Za-z0-9 ,:&/()-]{1,90}$/.test(text)) return true;
  if (/^(abstract|introduction|related work|method|experiments?|results?|discussion|conclusions?|references|appendix)\b/i.test(text) &&
      line.h >= bodyHeight * 1.05) return true;
  // 字号明显更大且不是公式/编号的短行；还要求"标题式大小写"，
  // 否则公式行（如 "D latent 256D OmniUAS"）会被误认成章节。
  if (line.h >= bodyHeight * 1.18 && text.length <= 80 &&
      !/[=<>∑∫√±×÷]/.test(text) && !/^\d+(\.\d+)?$/.test(text) &&
      looksLikeTitleCase(text)) return true;
  return false;
}

const TITLE_CONNECTORS = new Set(["for", "of", "and", "the", "in", "with", "to", "a", "an", "on", "via", "from", "at", "by", "or", "as", "vs"]);

function looksLikeTitleCase(text) {
  const words = text.replace(/[()[\],:;]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  return words.every((word) => /^[A-Z0-9]/.test(word) || TITLE_CONNECTORS.has(word.toLowerCase()));
}

function joinLineText(prev, next) {
  if (!prev) return next;
  const left = prev.replace(/\s+$/, "");
  const right = next.replace(/^\s+/, "");
  if (!left) return right;
  if (!right) return left;
  // 行末连字符：保留（dot-product 这类术语比自动断词更常见）；不额外加空格。
  if (/-$/.test(left) && /^[a-z]/.test(right)) return `${left}${right}`;
  if (isCjkBoundary(left, right)) return `${left}${right}`;
  return `${left} ${right}`;
}

/** 行序列 → 段落；跨栏、跨通栏标题、大间距处强制断段。 */
export function paragraphsFromLines(lines, { page = 1, pageWidth = 0 } = {}) {
  if (!lines.length) return [];
  const bodyHeight = median(lines.map((line) => line.h)) || 10;
  const gaps = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].column !== lines[i - 1].column) continue;
    const gap = lines[i].y - lines[i - 1].y;
    if (gap > 0) gaps.push(gap);
  }
  // 只用"正常行距"估中位数：图表/页底的大空隙会把中位数抬高，导致该断的段不断
  const typicalGaps = gaps.filter((gap) => gap <= bodyHeight * 2.2);
  const medianGap = median(typicalGaps.length ? typicalGaps : gaps) || bodyHeight * 1.2;

  const paragraphs = [];
  let current = null;
  const close = () => {
    if (!current) return;
    const text = normalizeSpace(current.text);
    if (text) paragraphs.push({ ...current, text });
    current = null;
  };

  for (const line of lines) {
    const heading = isHeadingLine(line, bodyHeight);
    const prev = current?.lastLine;
    const columnChanged = prev && prev.column !== line.column;
    const gap = prev ? line.y - prev.y : 0;
    const bigGap = prev && gap > Math.max(bodyHeight * 1.9, medianGap * 1.35);
    const shortPrev = prev && (prev.x1 - prev.x0) < pageWidth * 0.55 * 0.62;
    const sentenceEnd = prev && /[.!?。！？：:]$/.test(prev.text);
    const breakBefore = !prev || columnChanged || bigGap || heading ||
      (sentenceEnd && shortPrev && (line.x0 - prev.x0) > bodyHeight * 1.2);

    if (heading) {
      close();
      current = {
        page,
        heading: true,
        section: line.text.replace(/^\d+(?:\.\d+)*\.?\s*/, "").trim(),
        text: line.text,
        y: line.y,
        h: line.h,
        fontSize: line.h,
        x0: line.x0,
        column: line.column,
        lastLine: line
      };
      close();
      continue;
    }

    if (breakBefore || !current) {
      close();
      current = {
        page,
        heading: false,
        section: "",
        text: line.text,
        y: line.y,
        h: line.h,
        fontSize: line.h,
        x0: line.x0,
        column: line.column,
        lastLine: line
      };
      continue;
    }

    current.text = joinLineText(current.text, line.text);
    current.lastLine = line;
    current.h = Math.max(current.h, line.h);
  }
  close();
  return paragraphs;
}

/** 单页 → { headers, paragraphs } */
export function buildPageLayout(input) {
  const lines = linesFromItems(input);
  const ordered = orderLines(lines, input.pageWidth || 0);
  const paragraphs = paragraphsFromLines(ordered, { page: input.page || 1, pageWidth: input.pageWidth || 0 });
  return { page: input.page || 1, lines: ordered, paragraphs };
}

export function detectTitle(pages) {
  const first = pages[0];
  if (!first?.lines?.length) return "";
  const height = first.height || 800;
  const topLimit = Math.min(...first.lines.map((line) => line.y)) + height * 0.42;
  const candidates = first.lines.filter((line) => line.y <= topLimit);
  if (!candidates.length) return "";
  const maxH = Math.max(...candidates.map((line) => line.h));
  const titleLines = candidates.filter((line) => line.h >= maxH * 0.92);
  const text = titleLines.map((line) => line.text).join(" ");
  return normalizeSpace(text).slice(0, 300);
}

/** 全部页面 → 文档模型（RAG / 词典 / 翻译共用）。 */
export function buildDocModel(pageInputs, { fileName = "", pageSizes = [] } = {}) {
  const pages = pageInputs.map((input, index) => {
    const layout = buildPageLayout(input);
    return {
      page: input.page || index + 1,
      width: input.pageWidth || 0,
      height: input.pageHeight || 0,
      lines: layout.lines,
      paragraphs: layout.paragraphs
    };
  });

  let section = "";
  const paragraphs = [];
  for (const page of pages) {
    for (const paragraph of page.paragraphs) {
      if (paragraph.heading) {
        section = paragraph.section || paragraph.text;
        paragraphs.push({ ...paragraph, id: `p${paragraphs.length}`, section });
        continue;
      }
      paragraphs.push({ ...paragraph, id: `p${paragraphs.length}`, section });
    }
  }

  const sections = [];
  for (const paragraph of paragraphs) {
    if (!paragraph.heading) continue;
    sections.push({ title: paragraph.section || paragraph.text, page: paragraph.page });
  }

  const title = detectTitle(pages) || fileName.replace(/\.pdf$/i, "");
  const abstract = extractAbstract(paragraphs) || paragraphs
    .filter((p) => !p.heading)
    .slice(0, 3)
    .map((p) => p.text)
    .join(" ")
    .slice(0, 1500);

  return { title, abstract, pages, paragraphs, sections, pageSizes };
}

/** OCR 注入后重建全文段落索引：重排 id、传播章节、重提摘要。标题不动。 */
export function refreshDocParagraphs(model) {
  let section = "";
  const paragraphs = [];
  for (const page of model.pages || []) {
    for (const paragraph of page.paragraphs || []) {
      if (paragraph.heading) {
        section = paragraph.section || paragraph.text;
        paragraphs.push({ ...paragraph, id: `p${paragraphs.length}`, section });
        continue;
      }
      paragraphs.push({ ...paragraph, id: `p${paragraphs.length}`, section: paragraph.section || section });
    }
  }
  model.paragraphs = paragraphs;
  model.sections = paragraphs.filter((p) => p.heading).map((p) => ({ title: p.section || p.text, page: p.page }));
  model.abstract = extractAbstract(paragraphs) || model.abstract;
  return model;
}

export function extractAbstract(paragraphs) {
  const start = paragraphs.findIndex((p) => p.heading && /^abstract$/i.test(p.section || p.text));
  if (start < 0) return "";
  const parts = [];
  for (let i = start + 1; i < paragraphs.length; i += 1) {
    if (paragraphs[i].heading) break;
    parts.push(paragraphs[i].text);
    if (parts.join(" ").length > 1800) break;
  }
  return parts.join(" ").slice(0, 1800);
}

/** 去掉页眉页脚、纯页码、参考文献之后的段落（供 RAG 用）。 */
export function researchParagraphs(paragraphs) {
  const out = [];
  let inReferences = false;
  for (const paragraph of paragraphs) {
    const text = normalizeSpace(paragraph.text);
    if (!text) continue;
    if (paragraph.heading && /^(references|bibliography|acknowledg(e)?ments?|appendix)\b/i.test(text)) {
      inReferences = /^(references|bibliography)\b/i.test(text);
      continue;
    }
    if (inReferences) continue;
    if (/^\d{1,8}$/.test(text)) continue;
    if (text.length < 3) continue;
    out.push({ ...paragraph, text });
  }
  return out;
}

function median(values) {
  const list = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!list.length) return 0;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}
