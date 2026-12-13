/** 批注导出：用 pdf-lib 把侧车批注绘制进新 PDF（原文件不动）。 */

const hex = (color) => {
  const m = String(color || "").match(/^#?([0-9a-f]{6})$/i);
  const value = m ? m[1] : "facc15";
  return [(parseInt(value.slice(0, 2), 16) / 255), (parseInt(value.slice(2, 4), 16) / 255), (parseInt(value.slice(4, 6), 16) / 255)];
};

/** pdfBytes + annotations → 新 PDF Uint8Array。 */
export async function exportAnnotatedPdf(pdfBytes, annotations, { PDFLib } = {}) {
  const lib = PDFLib || globalThis.PDFLib;
  if (!lib?.PDFDocument) throw new Error("pdf-lib 未加载");
  const doc = await lib.PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const toColor = (value) => {
    const [r, g, b] = hex(value);
    return lib.rgb(r, g, b);
  };
  const pages = doc.getPages();
  for (const annotation of annotations || []) {
    const page = pages[(annotation.page || 1) - 1];
    if (!page) continue;
    const color = toColor(annotation.color);
    for (const rect of annotation.rects || []) {
      if (annotation.kind === "highlight") {
        page.drawRectangle({ x: rect.x, y: rect.y, width: rect.w, height: rect.h, color, opacity: 0.32 });
      } else if (annotation.kind === "underline") {
        page.drawLine({
          start: { x: rect.x, y: rect.y + 0.6 },
          end: { x: rect.x + rect.w, y: rect.y + 0.6 },
          thickness: Math.max(1, rect.h * 0.08),
          color
        });
      } else if (annotation.kind === "box") {
        page.drawRectangle({ x: rect.x, y: rect.y, width: rect.w, height: rect.h, borderColor: color, borderWidth: 1.2 });
      }
    }
    if (annotation.kind === "ink" && annotation.points?.length > 1) {
      for (let i = 1; i < annotation.points.length; i += 1) {
        page.drawLine({
          start: annotation.points[i - 1],
          end: annotation.points[i],
          thickness: 1.4,
          color
        });
      }
    }
    // pdf-lib 内置字体只支持 WinAnsi：中文备注不写入 PDF（仍在侧车/知识库中）
    if (annotation.note && /^[\x20-\x7E\n]*$/.test(annotation.note)) {
      const anchor = annotation.rects?.[0] || { x: 40, y: 60, w: 0, h: 0 };
      page.drawText(annotation.note.slice(0, 300), {
        x: anchor.x,
        y: Math.max(4, anchor.y - 12),
        size: 7,
        color: lib.rgb(0.15, 0.15, 0.2),
        maxWidth: Math.max(120, anchor.w || 200),
        lineHeight: 8
      });
    }
  }
  return doc.save();
}
