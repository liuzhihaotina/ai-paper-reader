/**
 * 存储门面：默认 IndexedDB；选了知识库目录且开启「磁盘为主」后，
 * 全部数据以 D 盘文件为准（每篇一个子文件夹），IndexedDB 只留目录句柄。
 */

import * as idb from "../core/db.js";
import { paperDirName } from "../core/fs-cache.js";
import { contentId } from "../core/hash.js";
import { arxivIdOf, basenameOf } from "../core/url.js";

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
      qa: [], vocab: [], overviews: {}, annots: [],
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
      if (files["annotations.json"]) state.annots = JSON.parse(files["annotations.json"]);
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
    // 复用已有目录：标题变化也不另建文件夹
    const dir = this.dirs?.get(docId) || await this.findDir(docId) || paperDirName(state.meta);
    this.dirs = this.dirs || new Map();
    this.dirs.set(docId, dir);
    const files = [
      { name: "meta.json", content: JSON.stringify(state.meta, null, 2) },
      { name: "cache.json", content: JSON.stringify(state.cache) },
      { name: "qa.json", content: JSON.stringify({ turns: state.qa }) },
      { name: "vocab.json", content: JSON.stringify(state.vocab) },
      { name: "overviews.json", content: JSON.stringify(state.overviews) },
      { name: "annotations.json", content: JSON.stringify(state.annots || []) }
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
    const hash = doc.bytes ? await contentId(doc.bytes) : "";
    // 同内容已有目录（哪怕旧随机 id）→ 并入它，不另建文件夹
    if (hash) {
      const names = await this.fs.backend.listDirs();
      for (const name of names) {
        const metaRaw = await this.fs.backend.readFile(name, "meta.json").catch(() => null);
        if (!metaRaw) continue;
        const meta = JSON.parse(metaRaw);
        if (meta.hash === hash && meta.id !== doc.id) {
          const old = await this.load(meta.id);
          Object.assign(state.cache.translations, old.cache.translations);
          Object.assign(state.cache.ocr, old.cache.ocr);
          Object.assign(state.cache.vectors, old.cache.vectors);
          for (const turn of old.qa) if (!state.qa.some((t) => t.question === turn.question)) state.qa.push(turn);
          for (const item of old.vocab) if (!state.vocab.some((v) => v.id === item.id)) state.vocab.push(item);
          Object.assign(state.overviews, old.overviews);
          if (!state.paragraphs && old.paragraphs) state.paragraphs = old.paragraphs;
          this.dirs = this.dirs || new Map();
          this.dirs.set(doc.id, name);
          await this.fs.backend.removeDir(name);
          this.docs.delete(meta.id);
          break;
        }
      }
    }
    state.meta = { id: doc.id, title: doc.title, fileName: doc.fileName, pageCount: doc.pageCount, createdAt: doc.createdAt, source: doc.source || "", hash };
    if (doc.bytes) state.bytes = doc.bytes;
    this.docs.set(doc.id, state);
    this.touch(doc.id, "meta.json", "paper.pdf");
    await this.flush(doc.id);
  }

  /** 按来源 URL 找已缓存论文（免二次下载）：source → arXiv ID → 文件名 多级匹配。 */
  async findBySource(url) {
    if (!url) return null;
    const wantArxiv = arxivIdOf(url);
    const wantBase = basenameOf(url);
    const names = await this.fs.backend.listDirs();
    let fallback = null;
    for (const name of names) {
      const raw = await this.fs.backend.readFile(name, "meta.json").catch(() => null);
      if (!raw) continue;
      const meta = JSON.parse(raw);
      if (meta.source === url) return meta.id;
      if (!fallback) {
        if (wantArxiv && (arxivIdOf(meta.source || "") === wantArxiv || String(meta.fileName || "").startsWith(wantArxiv))) fallback = meta.id;
        else if (wantBase && meta.fileName === wantBase) fallback = meta.id;
      }
    }
    return fallback;
  }

  /** 回填来源 URL，老缓存也能被 ?url= 命中。 */
  async setSource(docId, url) {
    if (!url) return;
    const state = await this.load(docId);
    if (!state.meta || state.meta.source === url) return;
    state.meta.source = url;
    this.touch(docId, "meta.json");
    await this.flush(docId);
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
    await this.flush(docId);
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

  async getAnnotations(docId) {
    // 磁盘句柄权限不跨会话：先用 IndexedDB 镜像秒出批注，避免"打开后看不到"
    const cached = await idb.getAnnotations(docId).catch(() => []);
    if (cached?.length) return cached;
    return (await this.load(docId)).annots || [];
  }

  async putAnnotations(docId, items) {
    // 批注体量小，双写：IndexedDB 镜像保证首屏可见，磁盘文件仍是知识库主数据
    idb.putAnnotations(docId, items).catch(() => {});
    const state = await this.load(docId);
    state.annots = items;
    this.touch(docId, "annotations.json");
    await this.flush(docId);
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
export const getAnnotations = (id) => pick().getAnnotations(id);
export const putAnnotations = (id, items) => pick().putAnnotations(id, items);
export const putOverview = (id, task, text) => pick().putOverview(id, task, text);
export const findBySource = (url) => (mode === "disk" && disk?.ready ? disk.findBySource(url) : idbFindBySource(url));
export const setSource = (docId, url) => (mode === "disk" && disk?.ready ? disk.setSource(docId, url) : Promise.resolve());

async function idbFindBySource(url) {
  if (!url) return null;
  const docs = await idb.listDocs();
  const wantArxiv = arxivIdOf(url);
  const wantBase = basenameOf(url);
  return docs.find((doc) => doc.source === url)?.id
    || docs.find((doc) => wantArxiv && (arxivIdOf(doc.source || "") === wantArxiv || String(doc.fileName || "").startsWith(wantArxiv)))?.id
    || docs.find((doc) => wantBase && doc.fileName === wantBase)?.id
    || null;
}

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
  for (const doc of old) await idb.deleteDocCascade(doc.id);
  return old.length;
}

/** 合并同一份 PDF 的重复目录/记录（按内容哈希分组）。 */
export async function mergeDuplicates() {
  const { contentId } = await import("../core/hash.js");
  let merged = 0;
  if (mode === "disk" && disk?.ready) {
    const names = await disk.fs.backend.listDirs();
    const groups = new Map();
    for (const name of names) {
      const bytes = await disk.fs.backend.readFile(name, "paper.pdf").catch(() => null);
      if (!bytes) continue;
      const key = await contentId(bytes);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(name);
    }
    for (const dirs of groups.values()) {
      if (dirs.length < 2) continue;
      const states = [];
      for (const name of dirs) {
        const files = await disk.fs.backend.readPaper(name);
        states.push({ name, files });
      }
      const score = (s) => {
        const qa = s.files["qa.json"] ? JSON.parse(s.files["qa.json"]).turns?.length || 0 : 0;
        const cache = s.files["cache.json"] ? Object.keys(JSON.parse(s.files["cache.json"]).translations || {}).length : 0;
        return qa * 100 + cache;
      };
      states.sort((a, b) => score(b) - score(a));
      const keeper = states[0];
      const meta = JSON.parse(keeper.files["meta.json"]);
      const state = await disk.load(meta.id);
      for (const other of states.slice(1)) {
        const ometa = JSON.parse(other.files["meta.json"]);
        const ostate = await disk.load(ometa.id);
        Object.assign(state.cache.translations, ostate.cache.translations);
        Object.assign(state.cache.ocr, ostate.cache.ocr);
        Object.assign(state.cache.vectors, ostate.cache.vectors);
        for (const turn of ostate.qa) if (!state.qa.some((t) => t.question === turn.question)) state.qa.push(turn);
        for (const item of ostate.vocab) if (!state.vocab.some((v) => v.id === item.id)) state.vocab.push(item);
        Object.assign(state.overviews, ostate.overviews);
        if (!state.paragraphs && ostate.paragraphs) state.paragraphs = ostate.paragraphs;
        await disk.flush(ometa.id);
        await disk.fs.backend.removeDir(other.name);
        disk.docs.delete(ometa.id);
        disk.dirs?.delete(ometa.id);
        merged += 1;
      }
      state.dirty.add("meta.json");
      await disk.flush(meta.id);
    }
  } else {
    const docs = await idb.listDocs();
    const groups = new Map();
    for (const doc of docs) {
      if (!doc.bytes) continue;
      const key = await contentId(doc.bytes);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(doc);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => b.createdAt - a.createdAt);
      const keeper = list[0];
      for (const other of list.slice(1)) {
        const turns = await idb.getChat(other.id);
        const keepTurns = await idb.getChat(keeper.id);
        for (const turn of turns) if (!keepTurns.some((t) => t.question === turn.question)) keepTurns.push(turn);
        await idb.putChat(keeper.id, keepTurns);
        const vocab = (await idb.listVocab()).filter((v) => v.title === other.title);
        for (const item of vocab) await idb.addVocab({ ...item, title: keeper.title });
        await idb.deleteDoc(other.id);
        await idb.deleteChat(other.id);
        merged += 1;
      }
    }
  }
  return merged;
}

export { TEXT_FILES };
