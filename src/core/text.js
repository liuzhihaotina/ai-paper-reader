/** 纯文本工具：分句、分词、哈希。浏览器与 Node 通用，无 DOM 依赖。 */

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const ABBREVIATIONS = [
  "et al", "e.g", "i.e", "vs", "Fig", "Figs", "Eq", "Eqs", "Sec", "Ref", "Refs",
  "Dr", "Prof", "Mr", "Ms", "Mrs", "No", "Vol", "pp", "approx", "cf", "resp"
];

export function normalizeSpace(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasCjk(value) {
  return CJK_RE.test(String(value ?? ""));
}

/** FNV-1a 32 位，够做缓存键，不需要加密强度。 */
export function hashString(value) {
  let hash = 0x811c9dc5;
  const text = String(value ?? "");
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 分句：英文按 .!? 后接空白与大写/数字切；中文按 。！？；切。
 * 常见缩写（et al. / Fig. / Eq.）不切，避免把引用拆成半句。
 */
export function splitSentences(text) {
  const source = normalizeSpace(text);
  if (!source) return [];
  let guarded = source;
  ABBREVIATIONS.forEach((abbr, index) => {
    const pattern = new RegExp(`\\b${abbr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`, "gi");
    guarded = guarded.replace(pattern, `${abbr}\u0001${index}\u0001`);
  });
  // 人名首字母 "A. Smith"：去掉句点，避免把缩写当成句末；恢复时补回。
  guarded = guarded.replace(/\b([A-Z])\.(?=\s+[A-Z])/g, "$1\u0002");

  const parts = [];
  let start = 0;
  for (let i = 0; i < guarded.length; i += 1) {
    const ch = guarded[i];
    if (ch === "。" || ch === "！" || ch === "？" || ch === "；") {
      parts.push(guarded.slice(start, i + 1));
      start = i + 1;
      continue;
    }
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    const rest = guarded.slice(i + 1);
    const trimmed = rest.trimStart();
    // 英文句末必须跟空白或结尾，避免把 3.2 / e.g. 这类切开
    if (rest && rest === trimmed) continue;
    if (trimmed && !/^["'“”‘’(\[]?[A-Z0-9]/.test(trimmed)) continue;
    parts.push(guarded.slice(start, i + 1));
    start = i + 1;
  }
  parts.push(guarded.slice(start));
  return parts
    .map((part) => part
      .replace(/\u0001([^\u0001]*)\u0001/g, (raw, inner) => {
        const index = Number(inner);
        return Number.isInteger(index) && ABBREVIATIONS[index] ? `${ABBREVIATIONS[index]}.` : raw;
      })
      .replace(/\u0002/g, ".")
      .trim())
    .filter(Boolean);
}

/** 找到包含 word 的那一句；没有就返回最接近的一句。 */
export function sentenceAround(text, word) {
  const sentences = splitSentences(text);
  if (!sentences.length) return "";
  const needle = String(word || "").toLowerCase();
  const hit = sentences.find((sentence) => sentence.toLowerCase().includes(needle));
  return hit || sentences[0];
}

/** BM25 用的分词：英文小写词 + 数字；中文按二元组（单字成词时保留单字）。 */
export function tokenize(value) {
  const text = String(value ?? "").toLowerCase();
  const tokens = [];
  const latin = /[a-z][a-z0-9_']*|\d+(?:\.\d+)?/g;
  let match;
  while ((match = latin.exec(text))) {
    const word = match[0].replace(/^['-]+|['-]+$/g, "");
    if (word.length >= 2 || /^\d/.test(word)) tokens.push(word.replace(/'s$/, ""));
  }
  const cjkRuns = text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

export function truncate(value, max = 1200) {
  const text = String(value ?? "");
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

/** 词形归一，够 BM25 用：复数、-ing、-ed、-tion 保守处理。 */
export function stem(word) {
  let w = String(word || "").toLowerCase();
  if (w.length <= 4) return w;
  if (w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) return w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 6) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 5) return w.slice(0, -2);
  return w;
}

export function tokenSet(value) {
  return tokenize(value).map(stem);
}
