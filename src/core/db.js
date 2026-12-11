/** IndexedDB：论文原文、译文缓存、向量、生词本。 */

const DB_NAME = "ai-paper-reader";
const DB_VERSION = 2;

export const STORES = {
  docs: "docs",
  translations: "translations",
  vectors: "vectors",
  vocab: "vocab",
  chats: "chats"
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

export async function getTranslation(key) {
  const db = await openDb();
  const row = await tx(db, STORES.translations, "readonly", (store) => store.get(key));
  return row?.text || "";
}

export async function putTranslation(key, text) {
  const db = await openDb();
  return tx(db, STORES.translations, "readwrite", (store) => store.put({ key, text, createdAt: Date.now() }));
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

export function resetDbForTests() {
  dbPromise = null;
}
