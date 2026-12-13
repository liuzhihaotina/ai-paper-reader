/** 火山 markdown → 文档模型：顺序/章节/公式以 markdown 为准，页码从 pdf.js 几何回填。 */

const norm = (text) => String(text || "").toLowerCase().replace(/[\s\p{P}]+/gu, "");

export function parseMarkdown(md) {
  const paragraphs = [];
  const sections = [];
  let buffer = [];
  let section = "";
  let abstract = "";
  let inAbstract = false;
  let title = "";
  const seenHeadings = new Set();
  const flush = () => {
    const text = buffer.join(" ").replace(/\s+/g, " ").trim();
    buffer = [];
    if (!text) return;
    paragraphs.push({ heading: false, section, text, page: null });
    if (inAbstract) abstract += (abstract ? " " : "") + text;
  };
  for (const rawLine of String(md || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].replace(/[#*`]/g, "").trim();
      const key = norm(text);
      // 页眉式重复标题（如每页都出现 "1 Introduction"）不再切换章节
      if (level >= 2 && seenHeadings.has(key)) {
        flush();
        continue;
      }
      if (level >= 2 && key) seenHeadings.add(key);
      flush();
      if (level === 1 && !title) title = text;
      section = text;
      inAbstract = /^abstract$/i.test(text);
      if (level >= 2) sections.push({ title: text, page: null });
      paragraphs.push({ heading: true, section: text, text, page: null });
      continue;
    }
    if (!line) {
      flush();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return { title, paragraphs, sections, abstract };
}

/** 用 pdf.js 段落/标题几何给 markdown 段落回填页码。 */
export function mergeMarkdownModel(pdfModel, md) {
  const parsed = parseMarkdown(md);
  const pdfParas = (pdfModel.paragraphs || [])
    .filter((p) => !p.heading)
    .map((p) => ({ page: p.page, norm: norm(p.text) }));
  const pdfHeads = (pdfModel.sections || [])
    .map((section) => ({ page: section.page, norm: norm(section.title) }))
    .filter((section) => section.norm);

  // 每页词袋：用于按词汇重合度定位段落页码（比前缀匹配稳）
  const pageWords = new Map();
  for (const page of pdfModel.pages || []) {
    const words = new Set();
    for (const paragraph of page.paragraphs || []) {
      for (const word of String(paragraph.text || "").toLowerCase().match(/[a-z]{4,}/g) || []) words.add(word);
    }
    if (words.size) pageWords.set(page.page, words);
  }
  // 文档频率：过滤掉页眉页脚式高频词，避免"abstract/attention"这类词把段落误判到首页
  const df = new Map();
  for (const set of pageWords.values()) for (const word of set) df.set(word, (df.get(word) || 0) + 1);
  const pageCount = pageWords.size || 1;
  const locateByWords = (text) => {
    const all = [...new Set(String(text || "").toLowerCase().match(/[a-z]{4,}/g) || [])];
    const words = all.filter((word) => (df.get(word) || 0) <= pageCount * 0.4).slice(0, 60);
    if (words.length < 5 || !pageWords.size) return null;
    let bestPage = null;
    let bestScore = 0;
    let bestHits = 0;
    for (const [page, set] of pageWords) {
      let hit = 0;
      for (const word of words) if (set.has(word)) hit += 1;
      const score = hit / words.length;
      if (score > bestScore) {
        bestScore = score;
        bestHits = hit;
        bestPage = page;
      }
    }
    return bestScore >= 0.45 && bestHits >= 5 ? bestPage : null;
  };

  // 标题 → 页码（标题通常能对上，作为段落页码的锚点）
  const stripNumber = (value) => norm(value).replace(/^\d+(\.\d+)*/, "");
  for (const section of parsed.sections) {
    const key = stripNumber(section.title).slice(0, 40);
    let page = null;
    if (key) {
      const hit = pdfHeads.find((head) => {
        const target = stripNumber(head.norm);
        return target.includes(key) || key.includes(target.slice(0, 40));
      });
      page = hit?.page || null;
    }
    // PDF 标题匹配优先（可靠）；匹配不到才用段落比例页码兜底
    const own = parsed.paragraphs.find((para) => !para.heading && para.section === section.title && para.page != null);
    section.page = page || own?.page || null;
  }
  const sectionPage = new Map(parsed.sections.map((section) => [section.title, section.page]));

  // 主方案：按字符量把 markdown 段落比例映射到页（单调、抗误配）
  const pdfPages = (pdfModel.pages || []).filter((page) => (page.paragraphs || []).length);
  const proportional = new Map();
  if (pdfPages.length) {
    const weights = pdfPages.map((page) => ({
      page: page.page,
      weight: Math.max(1, (page.paragraphs || []).reduce((sum, p) => sum + String(p.text || "").length, 0))
    }));
    const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0);
    const body = parsed.paragraphs.filter((para) => !para.heading && para.text);
    const totalChars = body.reduce((sum, para) => sum + para.text.length, 0);
    let consumed = 0;
    let cursor = 0;
    for (const para of body) {
      const mid = (consumed + para.text.length / 2) / Math.max(1, totalChars);
      consumed += para.text.length;
      let acc = 0;
      while (cursor < weights.length - 1 && acc + weights[cursor].weight / totalWeight < mid) {
        acc += weights[cursor].weight / totalWeight;
        cursor += 1;
      }
      proportional.set(para, weights[cursor].page);
    }
  }

  let lastPage = null;
  const unresolved = [];
  for (const para of parsed.paragraphs) {
    if (para.heading) {
      para.page = sectionPage.get(para.section) || null;
      continue;
    }
    const n = norm(para.text);
    const probe = n.slice(0, 80);
    const hit = probe
      ? pdfParas.find((p) => p.norm && (p.norm.includes(probe) || probe.includes(p.norm.slice(0, 80))))
      : null;
    const byWords = hit ? null : locateByWords(para.text);
    const fromProportion = proportional.get(para);
    if (fromProportion != null) {
      para.page = Math.max(fromProportion, lastPage || 0);
      lastPage = para.page;
    } else if (hit || byWords) {
      para.page = Math.max(hit ? hit.page : byWords, lastPage || 0);
      lastPage = para.page;
    } else {
      const fromSection = sectionPage.get(para.section);
      para.page = fromSection || lastPage || null;
      if (para.page == null) unresolved.push(para);
    }
  }
  // 仍未定页（多发生在开头的标题区）：用之后第一个已知页兜底
  if (unresolved.length) {
    const knownPages = parsed.paragraphs.map((p) => p.page).filter((p) => p != null);
    const firstKnown = knownPages.length ? Math.min(...knownPages) : 1;
    for (const para of unresolved) para.page = firstKnown;
  }
  return {
    ...pdfModel,
    title: parsed.title || pdfModel.title,
    abstract: parsed.abstract || pdfModel.abstract,
    paragraphs: parsed.paragraphs,
    sections: parsed.sections.filter((s) => s.page || s.title),
    parseSource: "volc"
  };
}
