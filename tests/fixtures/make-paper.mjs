/** 生成 E2E 用的两页英文论文 PDF（真实文字层，不是图片）。 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

const outDir = path.resolve(import.meta.dirname, "../fixtures");
const outFile = path.join(outDir, "sample-paper.pdf");

const pdf = await PDFDocument.create();
pdf.setTitle("Attention Is All You Need");
pdf.setAuthor("Paper Reader E2E");
pdf.setSubject("Fixture");

const font = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

function drawParagraph(page, text, { x = 72, y, size = 10, maxWidth = 460, font: f = font, leading = 14 }) {
  // 每个单词单独 drawText：pdf.js 会为每个文本项生成独立 span，E2E 才能精确双击到单词。
  const space = f.widthOfTextAtSize(" ", size);
  let cursorX = x;
  let cursorY = y;
  for (const word of text.split(/\s+/)) {
    const width = f.widthOfTextAtSize(word, size);
    if (cursorX > x && cursorX + width > x + maxWidth) {
      cursorX = x;
      cursorY -= leading;
    }
    page.drawText(word, { x: cursorX, y: cursorY, size, font: f });
    cursorX += width + space;
  }
  return cursorY - leading;
}

const page1 = pdf.addPage([612, 792]);
page1.drawText("Attention Is All You Need", { x: 72, y: 700, size: 20, font: bold });
let y = 650;
page1.drawText("Abstract", { x: 72, y, size: 12, font: bold });
y -= 20;
y = drawParagraph(page1, "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms. " +
  "The attention mechanism maps queries and keys to weighted values and removes recurrence from sequence modeling.", { y });
y -= 10;
page1.drawText("1 Introduction", { x: 72, y, size: 12, font: bold });
y -= 20;
drawParagraph(page1, "Recurrent neural networks process sequences one step at a time. " +
  "The attention mechanism lets the model look at every position in parallel, which improves translation quality and training speed.", { y });

const page2 = pdf.addPage([612, 792]);
let y2 = 720;
page2.drawText("2 Method", { x: 72, y: y2, size: 12, font: bold });
y2 -= 22;
y2 = drawParagraph(page2, "Scaled dot-product attention computes the dot product of queries and keys, divides by the square root of the dimension, " +
  "and applies softmax to obtain weights over the values. Multi-head attention runs several attention layers in parallel.", { y: y2 });
y2 -= 10;
drawParagraph(page2, "The model has no recurrence and no convolution, so it can be trained with much more parallelism than recurrent models.", { y: y2 });

// 第 1 页底部放一个内部跳转链接，模拟论文目录里的可点条目
page1.drawText("Jump to Method", { x: 72, y: 470, size: 10, font });
page1.node.addAnnot(pdf.context.register(pdf.context.obj({
  Type: PDFName.of("Annot"),
  Subtype: PDFName.of("Link"),
  Rect: [72, 464, 230, 484],
  Border: [0, 0, 0],
  Dest: [page2.ref, PDFName.of("XYZ"), 72, 760, 0]
})));

// 第 2 页一个外部链接
page2.drawText("https://example.com", { x: 72, y: 120, size: 10, font });
page2.node.addAnnot(pdf.context.register(pdf.context.obj({
  Type: PDFName.of("Annot"),
  Subtype: PDFName.of("Link"),
  Rect: [72, 114, 220, 132],
  Border: [0, 0, 0],
  A: pdf.context.obj({
    Type: PDFName.of("Action"),
    S: PDFName.of("URI"),
    URI: PDFString.of("https://example.com")
  })
})));

// 书签/大纲：阅读器「目录」抽屉的数据源
const outlinesRef = pdf.context.nextRef();
const outlineItemRef = pdf.context.nextRef();
pdf.context.assign(outlinesRef, pdf.context.obj({ Type: "Outlines", First: outlineItemRef, Last: outlineItemRef, Count: 1 }));
pdf.context.assign(outlineItemRef, pdf.context.obj({
  Title: PDFString.of("2 Method"),
  Parent: outlinesRef,
  Dest: [page2.ref, PDFName.of("XYZ"), 72, 760, 0]
}));
pdf.catalog.set(PDFName.of("Outlines"), outlinesRef);

const bytes = await pdf.save();
await mkdir(outDir, { recursive: true });
await writeFile(outFile, bytes);
console.log(`fixture: ${outFile} (${bytes.length} bytes)`);
