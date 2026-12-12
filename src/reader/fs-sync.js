/**
 * 知识库目录镜像（File System Access API）。
 * 用户选一次目录，句柄存 IndexedDB；之后每篇论文一个子文件夹，自动写入可读文件。
 * 后端可注入，便于测试（window.__APR_FS_BACKEND__）。
 */

import { clearFsHandle, getFsHandle, putFsHandle } from "../core/db.js";
import { buildPaperFiles, indexEntry, paperDirName } from "../core/fs-cache.js";

class FileSystemBackend {
  constructor() {
    this.root = null;
    this.name = "";
  }

  get supported() {
    return typeof window.showDirectoryPicker === "function";
  }

  async pick() {
    const handle = await window.showDirectoryPicker({ id: "apr-paper-cache", mode: "readwrite" });
    this.root = handle;
    this.name = handle.name;
    await putFsHandle(handle);
    return handle.name;
  }

  async restore() {
    const handle = await getFsHandle();
    if (!handle) return "";
    this.root = handle;
    this.name = handle.name;
    const state = await handle.queryPermission({ mode: "readwrite" });
    if (state === "granted") return handle.name;
    this.root = null;
    return "";
  }

  /** 需要用户手势时调用。 */
  async regrant() {
    const handle = await getFsHandle();
    if (!handle) return "";
    const state = await handle.requestPermission({ mode: "readwrite" });
    if (state !== "granted") return "";
    this.root = handle;
    this.name = handle.name;
    return handle.name;
  }

  async forget() {
    this.root = null;
    this.name = "";
    await clearFsHandle();
  }

  get ready() {
    return Boolean(this.root);
  }

  async writePaper(dirName, files) {
    const dir = await this.root.getDirectoryHandle(dirName, { create: true });
    const keep = new Set(files.map((f) => f.name));
    for await (const [name] of dir.entries()) {
      if (!keep.has(name)) await dir.removeEntry(name).catch(() => {});
    }
    for (const file of files) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.binary ? file.content : new Blob([file.content], { type: "text/plain;charset=utf-8" }));
      await writable.close();
    }
  }

  async writeIndex(entries) {
    const handle = await this.root.getFileHandle("index.json", { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Blob([JSON.stringify({ updatedAt: Date.now(), papers: entries }, null, 2)], { type: "application/json" }));
    await writable.close();
  }
}

export class FsSync {
  constructor(backend) {
    this.backend = backend || window.__APR_FS_BACKEND__ || new FileSystemBackend();
    this.queue = Promise.resolve();
    this.lastError = "";
  }

  get supported() {
    return this.backend.supported !== false;
  }

  get ready() {
    return this.backend.ready;
  }

  get name() {
    return this.backend.name || "";
  }

  pick() {
    return this.backend.pick();
  }

  restore() {
    return this.backend.restore();
  }

  regrant() {
    return this.backend.regrant?.() || Promise.resolve("");
  }

  forget() {
    return this.backend.forget?.() || Promise.resolve();
  }

  /** 串行化写入，避免并发 createWritable 冲突。 */
  enqueue(task) {
    this.queue = this.queue.then(task).catch((error) => {
      this.lastError = error?.message || String(error);
      console.warn("知识库同步失败", error);
    });
    return this.queue;
  }

  syncPaper({ doc, model, translations, ocr, chats, vocab, overviews, includePdf }) {
    if (!this.ready) return Promise.resolve();
    const files = buildPaperFiles({ doc, model, translations, ocr, chats, vocab, overviews, includePdf });
    const dirName = paperDirName(doc);
    return this.enqueue(async () => {
      await this.backend.writePaper(dirName, files);
      this.lastError = "";
    });
  }

  syncIndex(entries) {
    if (!this.ready) return Promise.resolve();
    return this.enqueue(() => this.backend.writeIndex(entries));
  }
}

export { indexEntry, paperDirName };
