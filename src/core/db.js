/** IndexedDB：论文原文、译文缓存、向量、生词本。 */

const DB_NAME = "ai-paper-reader";
const DB_VERSION = 4;

export const STORES = {
  docs: "docs",
  translations: "translations",
  vectors: "vectors",
  vocab: "vocab",
  chats: "chats",
  fs: "fs",
  overviews: "overviews",
  annots: "annots"
};

let dbPromise = null;

export function openDb(factory = globalThis.indexedDB) {
  if (!factory) return Promise.reject(new Error("IndexedDB 不可用"));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.docs)) {
        const store = db.createObjectStore(STORES.docs, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
      if (!db.objectStoreNames.contains(STORES.translations)) {
        db.createObjectStore(STORES.translations, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORES.vectors)) {
        db.createObjectStore(STORES.vectors, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORES.vocab)) {
        const store = db.createObjectStore(STORES.vocab, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
      if (!db.objectStoreNames.contains(STORES.chats)) {
        db.createObjectStore(STORES.chats, { keyPath: "docId" });
      }
      if (!db.objectStoreNames.contains(STORES.fs)) {
        db.createObjectStore(STORES.fs, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.overviews)) {
        db.createObjectStore(STORES.overviews, { keyPath: "docId" });
      }
      if (!db.objectStoreNames.contains(STORES.annots)) {
        db.createObjectStore(STORES.annots, { keyPath: "docId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function tx(db, store, mode, run) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const objectStore = transaction.objectStore(store);
    let request;
    try {
      request = run(objectStore);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("事务中止"));
  });
}

export async function putDoc(doc) {
  const db = await openDb();
  return tx(db, STORES.docs, "readwrite", (store) => store.put(doc));
}

export async function getDoc(id) {
  const db = await openDb();
  return tx(db, STORES.docs, "readonly", (store) => store.get(id));
}

export async function listDocs() {
  const db = await openDb();
  const docs = await tx(db, STORES.docs, "readonly", (store) => store.getAll());
  return (docs || []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteDoc(id) {
  const db = await openDb();
  return tx(db, STORES.docs, "readwrite", (store) => store.delete(id));
}

/** 删除论文并级联清理其译文/OCR/向量/问答，避免孤儿缓存无限累积。 */
export async function deleteDocCascade(id) {
  const db = await openDb();
  const [trans, vectors] = await Promise.all([
    tx(db, STORES.translations, "readonly", (store) => store.getAll()),
    tx(db, STORES.vectors, "readonly", (store) => store.getAll())
  ]);
  const transKeys = (trans || []).filter((row) => String(row.key).startsWith(`t:${id}:`) || String(row.key).startsWith(`ocr:${id}:`)).map((row) => row.key);
  const vectorKeys = (vectors || []).filter((row) => String(row.key).startsWith(`${id}:`)).map((row) => row.key);
  for (const key of transKeys) await tx(db, STORES.translations, "readwrite", (store) => store.delete(key));
  for (const key of vectorKeys) await tx(db, STORES.vectors, "readwrite", (store) => store.delete(key));
  await deleteChat(id);
  await deleteDoc(id);
  return { translations: transKeys.length, vectors: vectorKeys.length };
}

export async function getTranslation(key) {
  const db = await openDb();
  const row = await tx(db, STORES.translations, "readonly", (store) => store.get(key));
  return row?.text || "";
}

export async function putTranslation(key, text) {
  const db = await openDb();
  return tx(db, STORES.translations, "readwrite", (store) => store.put({ key, text, createdAt: Date.now() }));
}

/** 某篇论文的全部段落译文（含缓存命中）。 */
export async function listTranslationsByDoc(docId) {
  const db = await openDb();
  const rows = await tx(db, STORES.translations, "readonly", (store) => store.getAll());
  return (rows || []).filter((row) => String(row.key).startsWith(`t:${docId}:`));
}

/** 某篇论文的 OCR 转写，键格式 ocr:docId:page:hash。 */
export async function listOcrByDoc(docId) {
  const db = await openDb();
  const rows = await tx(db, STORES.translations, "readonly", (store) => store.getAll());
  return (rows || [])
    .filter((row) => String(row.key).startsWith(`ocr:${docId}:`))
    .map((row) => ({ page: Number(String(row.key).split(":")[2]) || 0, text: row.text }))
    .sort((a, b) => a.page - b.page);
}

export async function getVector(key) {
  const db = await openDb();
  const row = await tx(db, STORES.vectors, "readonly", (store) => store.get(key));
  return row?.vector || null;
}

export async function putVector(key, vector, model) {
  const db = await openDb();
  return tx(db, STORES.vectors, "readwrite", (store) => store.put({ key, vector, model, createdAt: Date.now() }));
}

export async function addVocab(item) {
  const db = await openDb();
  const row = { id: item.id || crypto.randomUUID(), createdAt: Date.now(), ...item };
  await tx(db, STORES.vocab, "readwrite", (store) => store.put(row));
  return row;
}

export async function listVocab() {
  const db = await openDb();
  const rows = await tx(db, STORES.vocab, "readonly", (store) => store.getAll());
  return (rows || []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function removeVocab(id) {
  const db = await openDb();
  return tx(db, STORES.vocab, "readwrite", (store) => store.delete(id));
}

/** 每篇论文的问答历史：{ docId, turns: [{question, answer, chunks}], updatedAt } */
export async function getChat(docId) {
  const db = await openDb();
  const row = await tx(db, STORES.chats, "readonly", (store) => store.get(docId));
  return row?.turns || [];
}

export async function putChat(docId, turns) {
  const db = await openDb();
  return tx(db, STORES.chats, "readwrite", (store) => store.put({ docId, turns, updatedAt: Date.now() }));
}

export async function deleteChat(docId) {
  const db = await openDb();
  return tx(db, STORES.chats, "readwrite", (store) => store.delete(docId));
}

/** 知识库目录句柄（File System Access）持久化。 */
export async function getFsHandle() {
  const db = await openDb();
  const row = await tx(db, STORES.fs, "readonly", (store) => store.get("root"));
  return row?.handle || null;
}

export async function putFsHandle(handle) {
  const db = await openDb();
  return tx(db, STORES.fs, "readwrite", (store) => store.put({ id: "root", handle, savedAt: Date.now() }));
}

export async function clearFsHandle() {
  const db = await openDb();
  return tx(db, STORES.fs, "readwrite", (store) => store.delete("root"));
}

export async function getAnnotations(docId) {
  const db = await openDb();
  const row = await tx(db, STORES.annots, "readonly", (store) => store.get(docId));
  return row?.items || [];
}

export async function putAnnotations(docId, items) {
  const db = await openDb();
  return tx(db, STORES.annots, "readwrite", (store) => store.put({ docId, items, updatedAt: Date.now() }));
}

export async function getOverviews(docId) {
  const db = await openDb();
  const row = await tx(db, STORES.overviews, "readonly", (store) => store.get(docId));
  return row?.tasks || {};
}

export async function putOverview(docId, task, text) {
  const db = await openDb();
  const row = await tx(db, STORES.overviews, "readonly", (store) => store.get(docId));
  const tasks = { ...(row?.tasks || {}), [task]: text };
  return tx(db, STORES.overviews, "readwrite", (store) => store.put({ docId, tasks, updatedAt: Date.now() }));
}

export function resetDbForTests() {
  dbPromise = null;
}
