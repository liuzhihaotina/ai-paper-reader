/** PDF.js 阅读器：连续滚动、懒渲染、可选文字层、选区/双击上下文。 */

import { getDocument, GlobalWorkerOptions, TextLayer } from "../../vendor/pdfjs/pdf.min.mjs";
import { buildDocModel } from "../core/paragraphs.js";
import { sentenceAround } from "../core/text.js";

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("vendor/pdfjs/pdf.worker.min.mjs");

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.2;
const WORD_LIMIT = 4;

export class PdfViewer {
  constructor({ pane, pagesEl, onModel, onWord, onSelection, onProgress, onPageChange, onPageRendered }) {
    this.pane = pane;
    this.pagesEl = pagesEl;
    this.onModel = onModel || (() => {});
    this.onWord = onWord || (() => {});
    this.onSelection = onSelection || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onPageChange = onPageChange || (() => {});
    this.onPageRendered = onPageRendered || (() => {});

    this.pdf = null;
    this.model = null;
    this.scale = 1.2;
    this.pageSizes = [];
    this.textContents = new Map();
    this.rendered = new Set();
    this.visible = new Set();
    this.renderQueue = Promise.resolve();
    this.destroyed = false;
    this.currentPage = 1;

    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const page = Number(entry.target.dataset.page);
        if (entry.isIntersecting) {
          this.visible.add(page);
          this.queueRender(page);
        } else {
          this.visible.delete(page);
        }
      }
    }, { root: pane, rootMargin: "800px 0px" });

    this.onScroll = () => this.updateCurrentPage();
    pane.addEventListener("scroll", this.onScroll, { passive: true });
    this.bindSelection();
  }

  async open(bytes, { fileName = "" } = {}) {
    this.reset();
    this.destroyed = false;
    const task = getDocument({
      data: bytes.slice(0),
      cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
      isEvalSupported: false
    });
    this.pdf = await task.promise;
    if (this.destroyed) return null;

    const info = await this.pdf.getMetadata().catch(() => null);
    const metaTitle = String(info?.info?.Title || "").trim();
    this.fileName = fileName;
    this.metaTitle = metaTitle && !/^untitled$/i.test(metaTitle) ? metaTitle : "";

    const inputs = [];
    this.pageSizes = [];
    this.textContents.clear();
    for (let pageNo = 1; pageNo <= this.pdf.numPages; pageNo += 1) {
      const page = await this.pdf.getPage(pageNo);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      this.textContents.set(pageNo, textContent);
      this.pageSizes.push({ width: viewport.width, height: viewport.height });
      inputs.push({
        page: pageNo,
        items: textContent.items,
        pageWidth: viewport.width,
        pageHeight: viewport.height
      });
      this.onProgress(pageNo, this.pdf.numPages);
      if (this.destroyed) return null;
    }

    this.model = buildDocModel(inputs, { fileName });
    this.model.title = this.metaTitle || this.model.title || fileName.replace(/\.pdf$/i, "");
    this.scale = this.fitScale();
    this.createShells();
    this.onModel(this.model, { scale: this.scale, pageCount: this.pdf.numPages });
    return this.model;
  }

  fitScale() {
    const width = this.pageSizes[0]?.width || 612;
    const available = this.pane.clientWidth - 44;
    return clamp(available / width, MIN_SCALE, MAX_SCALE);
  }

  createShells() {
    this.observer.disconnect();
    this.pagesEl.innerHTML = "";
    this.rendered.clear();
    this.visible.clear();
    if (!this.pdf) return;

    for (let pageNo = 1; pageNo <= this.pdf.numPages; pageNo += 1) {
      const size = this.pageSizes[pageNo - 1] || { width: 612, height: 792 };
      const shell = document.createElement("div");
      shell.className = "page";
      shell.dataset.page = String(pageNo);
      shell.style.width = `${Math.round(size.width * this.scale)}px`;
      shell.style.height = `${Math.round(size.height * this.scale)}px`;
      shell.innerHTML = `<div class="page-placeholder">第 ${pageNo} 页</div><span class="page-no">${pageNo}</span>`;
      this.pagesEl.append(shell);
      this.observer.observe(shell);
    }
  }

  queueRender(pageNo) {
    if (this.rendered.has(pageNo) || this.destroyed) return;
    this.rendered.add(pageNo);
    this.renderQueue = this.renderQueue
      .then(() => this.renderPage(pageNo))
      .catch((error) => {
        console.error("render page failed", pageNo, error);
        this.rendered.delete(pageNo);
      });
  }

  async renderPage(pageNo) {
    if (!this.pdf || this.destroyed) return;
    const shell = this.pagesEl.querySelector(`.page[data-page="${pageNo}"]`);
    if (!shell) return;
    const page = await this.pdf.getPage(pageNo);
    const viewport = page.getViewport({ scale: this.scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const context = canvas.getContext("2d", { alpha: false });
    await page.render({
      canvasContext: context,
      viewport,
      transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0]
    }).promise;

    const textLayer = document.createElement("div");
    textLayer.className = "textLayer";
    textLayer.style.setProperty("--scale-factor", String(this.scale));
    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;

    const textContent = this.textContents.get(pageNo) || await page.getTextContent();
    const layer = new TextLayer({ textContentSource: textContent, container: textLayer, viewport });
    await layer.render();

    shell.innerHTML = "";
    // 供批注编辑器 spike/集成使用
    textLayer._aprTextLayer = layer;
    textLayer._aprViewport = viewport;
    shell.append(canvas, textLayer);
    const linkLayer = await this.buildLinkLayer(page, viewport);
    if (linkLayer) shell.append(linkLayer);
    const label = document.createElement("span");
    label.className = "page-no";
    label.textContent = String(pageNo);
    shell.append(label);
    // 页面渲染完成后通知上层（批注/涂抹等覆盖层依赖 canvas 就绪）
    this.onPageRendered(pageNo);
  }

  /** PDF 链接注解：目录条目、参考文献、DOI 等。内部跳转不离开阅读器。 */
  async buildLinkLayer(page, viewport) {
    let annotations = [];
    try {
      annotations = await page.getAnnotations({ intent: "display" });
    } catch {
      return null;
    }
    const links = (annotations || []).filter((ann) =>
      ann?.subtype === "Link" && Array.isArray(ann.rect) && ann.rect.length === 4
    );
    if (!links.length) return null;

    const layer = document.createElement("div");
    layer.className = "linkLayer";
    for (const ann of links) {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(ann.rect);
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.abs(x2 - x1);
      const height = Math.abs(y2 - y1);
      if (width < 1 || height < 1) continue;

      const url = String(ann.url || ann.unsafeUrl || "").replace(/^\/(https?:\/\/)/i, "$1");
      const element = document.createElement("a");
      element.className = "pdf-link";
      if (/^https?:/i.test(url)) {
        element.href = url;
        element.target = "_blank";
        element.rel = "noopener noreferrer";
        element.title = url;
        element.addEventListener("click", (event) => {
          event.preventDefault();
          chrome.tabs.create({ url });
        });
      } else if (ann.dest) {
        const targetPage = await this.resolveDestPage(ann.dest);
        if (!targetPage) continue;
        element.href = "#";
        element.dataset.page = String(targetPage);
        element.title = `跳转到第 ${targetPage} 页`;
        element.addEventListener("click", (event) => {
          event.preventDefault();
          this.goToPage(targetPage);
        });
      } else {
        continue;
      }
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
      layer.append(element);
    }
    return layer.childElementCount ? layer : null;
  }

  async resolveDestPage(dest) {
    try {
      let explicit = dest;
      if (typeof dest === "string") explicit = await this.pdf.getDestination(dest);
      if (!Array.isArray(explicit) || !explicit.length) return null;
      const ref = explicit[0];
      const index = typeof ref === "number" ? ref : await this.pdf.getPageIndex(ref);
      const page = Number(index) + 1;
      return page >= 1 && page <= this.pdf.numPages ? page : null;
    } catch {
      return null;
    }
  }

  /** 书签/大纲 → 扁平列表（带层级与页码）。 */
  async getOutline() {
    if (!this.pdf) return [];
    let outline = [];
    try {
      outline = await this.pdf.getOutline();
    } catch {
      return [];
    }
    return this.flattenOutline(outline || [], 0);
  }

  async flattenOutline(items, depth) {
    const out = [];
    for (const item of items) {
      const page = item?.dest ? await this.resolveDestPage(item.dest) : null;
      out.push({ title: item?.title || "", page, depth });
      if (item?.items?.length) out.push(...await this.flattenOutline(item.items, depth + 1));
    }
    return out;
  }

  /** 离屏渲染整页为 JPEG（OCR 用）。maxWidth 控制发送体积。 */
  async pageImage(pageNo, { maxWidth = 1600, quality = 0.85 } = {}) {
    const page = await this.pdf.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, maxWidth / base.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d", { alpha: false }), viewport }).promise;
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    return { mime: "image/jpeg", base64: dataUrl.split(",")[1] };
  }

  /** 把视口坐标的框选矩形裁成图片：找重叠最大的已渲染页，从其 canvas 截取。 */
  cropRegion(rect) {
    let best = null;
    let bestArea = 0;
    for (const shell of this.pagesEl.querySelectorAll(".page")) {
      const box = shell.getBoundingClientRect();
      const left = Math.max(rect.left, box.left);
      const top = Math.max(rect.top, box.top);
      const right = Math.min(rect.right, box.right);
      const bottom = Math.min(rect.bottom, box.bottom);
      const area = Math.max(0, right - left) * Math.max(0, bottom - top);
      if (area > bestArea) {
        bestArea = area;
        best = { shell, box, left, top, right, bottom };
      }
    }
    if (!best || bestArea < 100) return null;
    const canvas = best.shell.querySelector("canvas");
    if (!canvas) return null;
    const ratio = canvas.width / best.box.width;
    const sx = Math.max(0, (best.left - best.box.left) * ratio);
    const sy = Math.max(0, (best.top - best.box.top) * ratio);
    const sw = Math.min(canvas.width - sx, (best.right - best.left) * ratio);
    const sh = Math.min(canvas.height - sy, (best.bottom - best.top) * ratio);
    if (sw < 4 || sh < 4) return null;
    // 降采样 + JPEG：避免数 MB 的 PNG 被网关断连（Failed to fetch）
    const MAX_W = 1600;
    const ratioOut = Math.min(1, MAX_W / sw);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.floor(sw * ratioOut));
    out.height = Math.max(1, Math.floor(sh * ratioOut));
    out.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    const dataUrl = out.toDataURL("image/jpeg", 0.85);
    return {
      page: Number(best.shell.dataset.page),
      image: { mime: "image/jpeg", base64: dataUrl.split(",")[1] },
      dataUrl
    };
  }

  bindSelection() {
    this.pagesEl.addEventListener("dblclick", (event) => {
      const pageEl = event.target.closest?.(".page, .ocr-block");
      if (!pageEl) return;
      window.setTimeout(() => {
        const selection = window.getSelection();
        let text = selection?.toString() || "";
        if (!text.trim()) {
          // 文字层没生效时，用光标所在 span 兜底
          text = event.target?.textContent || "";
        }
        const word = cleanWord(text);
        if (!word || word.split(/\s+/).length > WORD_LIMIT) return;
        const page = Number(pageEl.dataset.page);
        this.emitWord(word, page, selectionRect(selection));
      }, 0);
    });

    let timer = null;
    this.pagesEl.addEventListener("mouseup", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const selection = window.getSelection();
        const text = selection?.toString().trim() || "";
        if (!selection || selection.isCollapsed || text.length < 2) return;
        // 双击取词已经由 dblclick 处理，单个 token 不再弹选区工具条。
        if (!/\s/.test(text) && text.length <= 40) return;
        const anchor = selection.anchorNode?.parentElement?.closest?.(".page, .ocr-block");
        if (!anchor) return;
        const page = Number(anchor.dataset.page);
        this.onSelection({
          text,
          page,
          ...this.locatePage(page, text),
          rect: selectionRect(selection)
        });
      }, 250);
    });
  }

  emitWord(word, page, rect) {
    const located = this.locatePage(page, word);
    this.onWord({ word, page, rect, ...located });
  }

  locatePage(page, needle) {
    const paragraphs = this.model?.paragraphs?.filter((p) => p.page === page && !p.heading) || [];
    const lower = String(needle || "").toLowerCase();
    let paragraph = paragraphs.find((p) => p.text.toLowerCase().includes(lower));
    if (!paragraph) {
      const words = lower.split(/\s+/).filter((w) => w.length > 3);
      paragraph = paragraphs.find((p) => words.some((w) => p.text.toLowerCase().includes(w))) || paragraphs[0];
    }
    const text = paragraph?.text || "";
    return {
      paragraph: text,
      section: paragraph?.section || "",
      sentence: sentenceAround(text, needle)
    };
  }

  updateCurrentPage() {
    let best = 1;
    let bestDistance = Infinity;
    for (const shell of this.pagesEl.querySelectorAll(".page")) {
      const rect = shell.getBoundingClientRect();
      const distance = Math.abs(rect.top - 70);
      if (rect.bottom > 80 && distance < bestDistance) {
        bestDistance = distance;
        best = Number(shell.dataset.page);
      }
    }
    if (best !== this.currentPage) {
      this.currentPage = best;
      this.onPageChange(best, this.pdf?.numPages || 0);
    }
  }

  goToPage(pageNo) {
    const shell = this.pagesEl.querySelector(`.page[data-page="${pageNo}"]`);
    if (!shell) return;
    const top = shell.offsetTop - 12;
    // 页码跳转用即时滚动：几十页的平滑动画反而难对齐。
    this.pane.scrollTo({ top });
  }

  setScale(next) {
    const scale = clamp(next, MIN_SCALE, MAX_SCALE);
    if (Math.abs(scale - this.scale) < 0.001) return this.scale;
    this.scale = scale;
    const previouslyRendered = new Set(this.rendered);
    for (const shell of this.pagesEl.querySelectorAll(".page")) {
      const pageNo = Number(shell.dataset.page);
      const size = this.pageSizes[pageNo - 1];
      if (!size) continue;
      shell.style.width = `${Math.round(size.width * scale)}px`;
      shell.style.height = `${Math.round(size.height * scale)}px`;
      if (this.rendered.has(pageNo)) {
        this.rendered.delete(pageNo);
        shell.innerHTML = `<div class="page-placeholder">第 ${pageNo} 页</div>`;
      }
    }
    // IntersectionObserver 不会因尺寸变化重新通知，已渲染过的页在这里主动补渲染。
    for (const pageNo of previouslyRendered) this.queueRender(pageNo);
    return this.scale;
  }

  reflow() {
    if (!this.pdf) return;
    const next = this.fitScale();
    this.setScale(next);
  }

  reset() {
    this.pdf?.destroy?.();
    this.pdf = null;
    this.model = null;
    this.textContents.clear();
    this.rendered.clear();
    this.visible.clear();
    this.pageSizes = [];
    this.observer.disconnect();
    this.pagesEl.innerHTML = "";
  }

  destroy() {
    this.destroyed = true;
    this.reset();
    this.pane.removeEventListener("scroll", this.onScroll);
  }
}

export function cleanWord(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^[\s"'“”‘’()[\]{}.,;:!?]+|[\s"'“”‘’()[\]{}.,;:!?]+$/g, "")
    .trim();
}

function selectionRect(selection) {
  try {
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    if (rect && (rect.width || rect.height)) {
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    }
  } catch { /* ignore */ }
  return { left: 200, top: 200, right: 240, bottom: 220 };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
