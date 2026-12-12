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
      flush();
      const level = heading[1].length;
      const text = heading[2].replace(/[#*`]/g, "").trim();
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

/** 用 pdf.js 段落几何给 markdown 段落回填页码。 */
export function mergeMarkdownModel(pdfModel, md) {
  const parsed = parseMarkdown(md);
  const pdfParas = (pdfModel.paragraphs || []).filter((p) => !p.heading).map((p) => ({ page: p.page, norm: norm(p.text) }));
  let lastPage = null;
  for (const para of parsed.paragraphs) {
    if (para.heading) continue;
    const n = norm(para.text);
    const probe = n.slice(0, 60);
    const hit = pdfParas.find((p) => p.norm && (p.norm.includes(probe) || n.includes(p.norm.slice(0, 60))));
    if (hit) {
      para.page = hit.page;
      lastPage = hit.page;
    } else {
      para.page = lastPage;
    }
  }
  for (const section of parsed.sections) {
    const headingPara = parsed.paragraphs.find((p) => p.heading && p.section === section.title);
    const next = parsed.paragraphs.find((p) => !p.heading && p.section === section.title && p.page);
    section.page = headingPara?.page || next?.page || null;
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
