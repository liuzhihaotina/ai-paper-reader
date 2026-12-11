#!/usr/bin/env node
// 把 pdfjs-dist 的运行时文件拷进 vendor/（扩展不依赖 CDN，CSP 也要求本地文件）
import { cp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "node_modules", "pdfjs-dist");
const dst = path.join(root, "vendor", "pdfjs");
const version = JSON.parse(await readFile(path.join(src, "package.json"), "utf8")).version;

if (!existsSync(src)) {
  console.error("缺少 node_modules/pdfjs-dist，先运行 00_install.sh");
  process.exit(1);
}

await rm(dst, { recursive: true, force: true });
await mkdir(dst, { recursive: true });

const files = [
  ["legacy/build/pdf.min.mjs", "pdf.min.mjs"],
  ["legacy/build/pdf.worker.min.mjs", "pdf.worker.min.mjs"],
  ["web/pdf_viewer.css", "pdf_viewer.css"],
  ["LICENSE", "LICENSE"]
];
for (const [from, to] of files) {
  await cp(path.join(src, from), path.join(dst, to));
}
await cp(path.join(src, "standard_fonts"), path.join(dst, "standard_fonts"), { recursive: true });
await cp(path.join(src, "cmaps"), path.join(dst, "cmaps"), { recursive: true });
await writeFile(path.join(dst, "VERSION"), `pdfjs-dist ${version}\nlegacy/build/pdf.min.mjs\nweb/pdf_viewer.css\n`);
console.log(`vendored pdfjs-dist ${version} -> vendor/pdfjs`);
