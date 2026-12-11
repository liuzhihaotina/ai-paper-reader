/** 论文级检索：BM25 兜底，配了 embedding 就走向量（带本地缓存）。 */

import { buildIndex, hasLatinQuery, searchIndex } from "../core/bm25.js";
import { buildChunks } from "../core/chunker.js";
import { queryKeywordsMessages } from "../core/context.js";
import { researchParagraphs } from "../core/paragraphs.js";
import { isEmbedReady } from "../core/settings.js";
import { hashString } from "../core/text.js";
import { getVector, putVector } from "../core/db.js";

export function buildRetriever(model) {
  const chunks = buildChunks(researchParagraphs(model.paragraphs || []));
  return { chunks, index: buildIndex(chunks) };
}

export async function retrieve({ question, retriever, docId, settings, client, onStatus }) {
  const { chunks, index } = retriever || {};
  if (!chunks?.length) return [];

  if (isEmbedReady(settings)) {
    try {
      return await vectorSearch({ question, chunks, docId, settings, client, onStatus });
    } catch (error) {
      onStatus?.(`向量检索不可用（${error.message}），改用关键词检索。`);
    }
  }

  let query = question;
  if (!hasLatinQuery(question)) {
    onStatus?.("正在把问题改写成检索关键词…");
    try {
      const keywords = await client.ask(queryKeywordsMessages({ question }), { maxTokens: 80, temperature: 0 });
      query = `${question} ${keywords}`;
    } catch {
      // 改写失败就直接用中文查询，BM25 至少能命中中文段落
    }
  }
  onStatus?.("");
  return searchIndex(index, query, { limit: settings.ragTopK || 6 });
}

async function vectorSearch({ question, chunks, docId, settings, client, onStatus }) {
  const model = settings.embedModel;
  const vectors = [];
  const missing = [];

  onStatus?.("检查本地向量缓存…");
  for (const chunk of chunks) {
    const key = vectorKey(docId, model, chunk.hash);
    const cached = await getVector(key);
    if (cached) vectors.push({ chunk, vector: cached });
    else missing.push(chunk);
  }

  if (missing.length) {
    const BATCH = 8;
    for (let i = 0; i < missing.length; i += BATCH) {
      onStatus?.(`建立向量索引 ${Math.min(i, missing.length)} / ${missing.length}（首次较慢，之后走缓存）…`);
      const slice = missing.slice(i, i + BATCH);
      const embeddings = await client.embed(slice.map((chunk) => chunk.text));
      if (embeddings.length !== slice.length) throw new Error("embedding 返回数量不匹配");
      for (let j = 0; j < slice.length; j += 1) {
        await putVector(vectorKey(docId, model, slice[j].hash), embeddings[j], model);
        vectors.push({ chunk: slice[j], vector: embeddings[j] });
      }
    }
  }

  onStatus?.("检索相关段落…");
  const [queryVector] = await client.embed([question]);
  if (!queryVector) throw new Error("查询向量为空");
  const topK = settings.ragTopK || 6;
  onStatus?.("");
  return vectors
    .map((item) => ({ ...item.chunk, score: cosine(item.vector, queryVector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function vectorKey(docId, model, hash) {
  return `${docId}:${model}:${hashString(hash + model)}`;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}
