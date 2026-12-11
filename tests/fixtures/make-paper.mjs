/** 生成 E2E 用的两页英文论文 PDF（真实文字层，不是图片）。 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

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

const bytes = await pdf.save();
await mkdir(outDir, { recursive: true });
await writeFile(outFile, bytes);
console.log(`fixture: ${outFile} (${bytes.length} bytes)`);
