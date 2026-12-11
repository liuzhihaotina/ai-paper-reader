/** 轻量 BM25 检索：无需 embedding 服务，中文查询靠查询改写补齐。 */

import { stem, tokenize } from "./text.js";

const K1 = 1.5;
const B = 0.75;

export function buildIndex(chunks) {
  const docs = [];
  const df = new Map();
  let totalLength = 0;

  for (const chunk of chunks || []) {
    // 章节标题重复两次，让"方法/实验"这类词能命中正确章节。
    const weighted = `${chunk.section || ""} ${chunk.section || ""} ${chunk.text || ""}`;
    const tokens = tokenize(weighted).map(stem);
    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);
    for (const token of tf.keys()) df.set(token, (df.get(token) || 0) + 1);
    totalLength += tokens.length;
    docs.push({ chunk, tf, length: tokens.length });
  }

  const avgLength = docs.length ? totalLength / docs.length : 0;
  return { docs, df, avgLength, size: docs.length };
}

function idf(index, token) {
  const n = index.size;
  const freq = index.df.get(token) || 0;
  return Math.log(1 + (n - freq + 0.5) / (freq + 0.5));
}

export function searchIndex(index, query, { limit = 6, minScore = 0.01 } = {}) {
  if (!index || !index.docs?.length) return [];
  const terms = [...new Set(tokenize(query).map(stem))].filter(Boolean);
  if (!terms.length) return [];

  const scored = [];
  for (const doc of index.docs) {
    let score = 0;
    for (const term of terms) {
      const tf = doc.tf.get(term) || 0;
      if (!tf) continue;
      const norm = tf + K1 * (1 - B + B * doc.length / (index.avgLength || 1));
      score += idf(index, term) * (tf * (K1 + 1)) / norm;
    }
    if (score > minScore) scored.push({ ...doc.chunk, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function search(chunks, query, options) {
  return searchIndex(buildIndex(chunks), query, options);
}

/** 中文问题 → 英文关键词：BM25 只懂原文语言，先用模型改写查询。 */
export function hasLatinQuery(query) {
  return /[a-z]{3,}/i.test(String(query || ""));
}
