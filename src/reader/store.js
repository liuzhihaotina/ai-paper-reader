/**
 * 存储门面：默认 IndexedDB；选了知识库目录且开启「磁盘为主」后，
 * 全部数据以 D 盘文件为准（每篇一个子文件夹），IndexedDB 只留目录句柄。
 */

import * as idb from "../core/db.js";
import { paperDirName } from "../core/fs-cache.js";

const TEXT_FILES = ["meta.json", "paragraphs.json", "cache.json", "qa.json", "vocab.json", "overviews.json"];

class DiskStore {
  constructor(fs) {
    this.fs = fs;
    this.docs = new Map();
    this.timers = new Map();
  }

  get ready() {
    return this.fs.ready;
  }

  dirOf(docId) {
    return this.dirs?.get(docId) || null;
  }

  async findDir(docId) {
    if (this.dirs?.has(docId)) return this.dirs.get(docId);
    const names = await this.fs.backend.listDirs();
    this.dirs = this.dirs || new Map();
    for (const name of names) {
      const id8 = name.split("-").pop();
      if (docId.startsWith(id8) || name.endsWith(docId.slice(0, 8))) this.dirs.set(docId, name);
    }
    return this.dirs.get(docId) || null;
  }

  async load(docId) {
    if (this.docs.has(docId)) return this.docs.get(docId);
    const dir = await this.findDir(docId);
    const state = {
      meta: null, bytes: null, paragraphs: null,
      cache: { translations: {}, ocr: {}, vectors: {} },
      qa: [], vocab: [], overviews: {},
      dirty: new Set()
    };
    if (dir) {
      const files = await this.fs.backend.readPaper(dir);
      if (files["meta.json"]) state.meta = JSON.parse(files["meta.json"]);
      if (files["paper.pdf"]) state.bytes = files["paper.pdf"];
      if (files["paragraphs.json"]) state.paragraphs = JSON.parse(files["paragraphs.json"]);
      if (files["cache.json"]) state.cache = { translations: {}, ocr: {}, vectors: {}, ...JSON.parse(files["cache.json"]) };
      if (files["qa.json"]) state.qa = JSON.parse(files["qa.json"]).turns || [];
      if (files["vocab.json"]) state.vocab = JSON.parse(files["vocab.json"]);
      if (files["overviews.json"]) state.overviews = JSON.parse(files["overviews.json"]);
    }
    this.docs.set(docId, state);
    return state;
  }

  touch(docId, ...files) {
    const state = this.docs.get(docId);
    if (!state) return;
    files.forEach((f) => state.dirty.add(f));
    clearTimeout(this.timers.get(docId));
    this.timers.set(docId, setTimeout(() => this.flush(docId).catch((e) => console.warn("磁盘写入失败", e)), 300));
  }

  async flush(docId) {
    const state = this.docs.get(docId);
    if (!state || !state.meta || !state.dirty.size) return;
    const dir = paperDirName(state.meta);
    this.dirs = this.dirs || new Map();
    this.dirs.set(docId, dir);
    const files = [
      { name: "meta.json", content: JSON.stringify(state.meta, null, 2) },
      { name: "cache.json", content: JSON.stringify(state.cache) },
      { name: "qa.json", content: JSON.stringify({ turns: state.qa }) },
      { name: "vocab.json", content: JSON.stringify(state.vocab) },
      { name: "overviews.json", content: JSON.stringify(state.overviews) }
    ];
    if (state.paragraphs) files.push({ name: "paragraphs.json", content: JSON.stringify(state.paragraphs) });
    if (state.bytes) files.push({ name: "paper.pdf", content: state.bytes, binary: true });
    await this.fs.backend.writePaper(dir, files);
    state.dirty.clear();
  }

  async flushAll() {
    for (const docId of [...this.docs.keys()]) await this.flush(docId);
  }

  async putDoc(doc) {
    const state = await this.load(doc.id);
    state.meta = { id: doc.id, title: doc.title, fileName: doc.fileName, pageCount: doc.pageCount, createdAt: doc.createdAt, source: doc.source || "" };
    if (doc.bytes) state.bytes = doc.bytes;
    this.docs.set(doc.id, state);
    this.touch(doc.id, "meta.json", "paper.pdf");
    await this.flush(doc.id);
  }

  async getDoc(docId) {
    const state = await this.load(docId);
    if (!state.meta) return null;
    return { ...state.meta, bytes: state.bytes };
  }

  async listDocs() {
    const names = await this.fs.backend.listDirs();
    const docs = [];
    for (const name of names) {
      const meta = await this.fs.backend.readFile(name, "meta.json").catch(() => null);
      if (meta) docs.push(JSON.parse(meta));
    }
    return docs.sort((a, b) => b.createdAt - a.createdAt);
  }

  async deleteDoc(docId) {
    await this.flush(docId);
    const dir = await this.findDir(docId);
    if (dir) await this.fs.backend.removeDir(dir);
    this.docs.delete(docId);
    this.dirs?.delete(docId);
  }

  async putModel(docId, model) {
    const state = await this.load(docId);
    state.paragraphs = { title: model.title, abstract: model.abstract, sections: model.sections, paragraphs: model.paragraphs };
    this.touch(docId, "paragraphs.json");
  }

  async getModel(docId) {
    const state = await this.load(docId);
    return state.paragraphs;
  }

  docIdFromKey(key) {
    return String(key).split(":")[1] || "";
  }

  async getTranslation(key) {
    const state = await this.load(this.docIdFromKey(key));
    if (String(key).startsWith("ocr:")) return state.cache.ocr[Number(String(key).split(":")[2])] || "";
    return state.cache.translations[key] || "";
  }

  async putTranslation(key, text) {
    const docId = this.docIdFromKey(key);
    const state = await this.load(docId);
    if (String(key).startsWith("ocr:")) state.cache.ocr[Number(String(key).split(":")[2])] = text;
    else state.cache.translations[key] = text;
    this.touch(docId, "cache.json");
  }

  async listTranslationsByDoc(docId) {
    const state = await this.load(docId);
    return Object.entries(state.cache.translations)
      .filter(([key]) => key.startsWith(`t:${docId}:`))
      .map(([key, text]) => ({ key, text }));
  }

  async listOcrByDoc(docId) {
    const state = await this.load(docId);
    return Object.entries(state.cache.ocr)
      .map(([page, text]) => ({ page: Number(page), text }))
      .sort((a, b) => a.page - b.page);
  }

  async putOcr(docId, page, text) {
    const state = await this.load(docId);
    state.cache.ocr[page] = text;
    this.touch(docId, "cache.json");
  }

  async getVector(key) {
    const state = await this.load(this.docIdFromKey(key));
    return state.cache.vectors[key] || null;
  }

  async putVector(key, vector) {
    const docId = this.docIdFromKey(key);
    const state = await this.load(docId);
    state.cache.vectors[key] = vector;
    this.touch(docId, "cache.json");
  }

  async getChat(docId) {
    return (await this.load(docId)).qa;
  }

  async putChat(docId, turns) {
    const state = await this.load(docId);
    state.qa = turns;
    this.touch(docId, "qa.json");
  }

  async deleteChat(docId) {
    const state = await this.load(docId);
    state.qa = [];
    this.touch(docId, "qa.json");
  }

  async addVocab(item) {
    const docId = item.docId || this.currentDocId || "";
    const state = await this.load(docId);
    const row = { id: item.id || crypto.randomUUID(), createdAt: Date.now(), ...item };
    state.vocab.unshift(row);
    this.touch(docId, "vocab.json");
    await this.flush(docId);
    return row;
  }

  async listVocab() {
    const names = await this.fs.backend.listDirs();
    const all = [];
    for (const name of names) {
      const raw = await this.fs.backend.readFile(name, "vocab.json").catch(() => null);
      if (raw) all.push(...JSON.parse(raw));
    }
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async removeVocab(id) {
    for (const [docId, state] of this.docs) {
      const index = state.vocab.findIndex((item) => item.id === id);
      if (index >= 0) {
        state.vocab.splice(index, 1);
        this.touch(docId, "vocab.json");
        await this.flush(docId);
        return;
      }
    }
    const names = await this.fs.backend.listDirs();
    for (const name of names) {
      const raw = await this.fs.backend.readFile(name, "vocab.json").catch(() => null);
      if (!raw) continue;
      const items = JSON.parse(raw);
      const index = items.findIndex((item) => item.id === id);
      if (index >= 0) {
        items.splice(index, 1);
        await this.fs.backend.writePaper(name, [{ name: "vocab.json", content: JSON.stringify(items) }], { prune: false });
        return;
      }
    }
  }

  async getOverviews(docId) {
    return (await this.load(docId)).overviews;
  }

  async putOverview(docId, task, text) {
    const state = await this.load(docId);
    state.overviews[task] = text;
    this.touch(docId, "overviews.json");
  }
}

let disk = null;
let mode = "idb";

export function attachDisk(fs) {
  disk = new DiskStore(fs);
}

export function setMode(next) {
  mode = next === "disk" && disk?.ready ? "disk" : "idb";
  return mode;
}

export function currentMode() {
  return mode;
}

export function setCurrentDoc(docId) {
  if (disk) disk.currentDocId = docId;
}

const pick = () => (mode === "disk" && disk?.ready ? disk : idb);

export const putDoc = (doc) => pick().putDoc(doc);
export const getDoc = (id) => pick().getDoc(id);
export const listDocs = () => pick().listDocs();
export const deleteDoc = (id) => pick().deleteDoc(id);
export const getTranslation = (key) => pick().getTranslation(key);
export const putTranslation = (key, text) => pick().putTranslation(key, text);
export const listTranslationsByDoc = (id) => pick().listTranslationsByDoc(id);
export const listOcrByDoc = (id) => pick().listOcrByDoc(id);
export const getVector = (key) => pick().getVector(key);
export const putVector = (key, vector, model) => pick().putVector(key, vector, model);
export const getChat = (id) => pick().getChat(id);
export const putChat = (id, turns) => pick().putChat(id, turns);
export const deleteChat = (id) => pick().deleteChat(id);
export const addVocab = (item) => pick().addVocab(item);
export const listVocab = () => pick().listVocab();
export const removeVocab = (id) => pick().removeVocab(id);
export const getOverviews = (id) => pick().getOverviews(id);
export const putOverview = (id, task, text) => pick().putOverview(id, task, text);
export const putModel = (id, model) => (mode === "disk" && disk?.ready ? disk.putModel(id, model) : Promise.resolve());
export const getModel = (id) => (mode === "disk" && disk?.ready ? disk.getModel(id) : Promise.resolve(null));
export const flushStore = () => (mode === "disk" && disk?.ready ? disk.flushAll() : Promise.resolve());

/** 把浏览器 IndexedDB 里的现有缓存迁到磁盘，然后清掉 IDB 数据。 */
export async function migrateIdbToDisk({ clearIdb = true } = {}) {
  if (!disk?.ready) return 0;
  const docs = await idb.listDocs();
  for (const doc of docs) {
    const translations = await idb.listTranslationsByDoc(doc.id);
    const ocr = await idb.listOcrByDoc(doc.id);
    const state = await disk.load(doc.id);
    state.meta = { id: doc.id, title: doc.title, fileName: doc.fileName, pageCount: doc.pageCount, createdAt: doc.createdAt, source: doc.source || "" };
    state.bytes = doc.bytes;
    for (const row of translations) state.cache.translations[row.key] = row.text;
    for (const row of ocr) state.cache.ocr[row.page] = row.text;
    state.qa = await idb.getChat(doc.id);
    state.overviews = await idb.getOverviews(doc.id);
    const vocab = (await idb.listVocab()).filter((item) => item.title === doc.title);
    state.vocab = vocab;
    disk.docs.set(doc.id, state);
    state.dirty.add("meta.json");
    await disk.flush(doc.id);
    if (clearIdb) {
      await idb.deleteDoc(doc.id);
      await idb.deleteChat(doc.id);
    }
  }
  return docs.length;
}

/** 未选磁盘目录时，IndexedDB 只保留最近 keep 篇，超出自动淘汰（含其译文/问答/向量）。 */
export async function pruneIdb(keep = 30) {
  const docs = await idb.listDocs();
  const old = docs.slice(keep);
  for (const doc of old) {
    await idb.deleteDoc(doc.id);
    await idb.deleteChat(doc.id);
  }
  return old.length;
}

export { TEXT_FILES };
