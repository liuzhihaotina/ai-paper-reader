/** 全文翻译：按章节小批量请求，逐段落 IndexedDB，可中断、可复用。 */

import { parseNumberedTranslations, translateMessages } from "../core/context.js";
import { getTranslation, putTranslation } from "../core/db.js";
import { hashString } from "../core/text.js";

const BATCH = 4;

export async function translateBlocks({ blocks, docId, settings, client, onProgress, onPartial, isCancelled }) {
  const results = new Array(blocks.length).fill(null);
  const pending = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const key = cacheKey({ docId, model: settings.model, lang: settings.targetLang, text: block.text });
    const cached = await getTranslation(key);
    if (cached) {
      results[index] = { ...block, translation: cached, cached: true };
    } else {
      pending.push(index);
    }
  }
  onProgress?.(countDone(results), blocks.length, "已复用本地译文");

  let cursor = 0;
  while (cursor < pending.length) {
    if (isCancelled?.()) break;
    const group = [];
    const section = blocks[pending[cursor]].section;
    while (cursor < pending.length && group.length < BATCH &&
           (blocks[pending[cursor]].section || "") === (section || "")) {
      group.push(pending[cursor]);
      cursor += 1;
    }

    const texts = group.map((index) => blocks[index].text);
    let translated = null;
    try {
      const answer = await client.ask(
        translateMessages({ paragraphs: texts, targetLang: settings.targetLang, paperTitle: docId ? "" : "", section }),
        { maxTokens: 4096, temperature: 0.2 }
      );
      translated = parseNumberedTranslations(answer, texts.length);
      if (!translated) translated = await translateOneByOne({ texts, client, settings, section });
    } catch (error) {
      if (error?.name === "AbortError") break;
      // 批次失败降级为逐段，避免整篇中断
      try {
        translated = await translateOneByOne({ texts, client, settings, section });
      } catch (inner) {
        if (inner?.name === "AbortError") break;
        throw inner;
      }
    }

    for (let i = 0; i < group.length; i += 1) {
      const index = group[i];
      const translation = String(translated?.[i] || "").trim();
      if (!translation) continue;
      results[index] = { ...blocks[index], translation, cached: false };
      await putTranslation(
        cacheKey({ docId, model: settings.model, lang: settings.targetLang, text: blocks[index].text }),
        translation
      );
      onProgress?.(countDone(results), blocks.length, "翻译中");
      onPartial?.(results.filter(Boolean));
    }
  }

  return {
    blocks: results.filter(Boolean),
    done: countDone(results),
    total: blocks.length,
    cancelled: Boolean(isCancelled?.())
  };
}

async function translateOneByOne({ texts, client, settings, section }) {
  const out = [];
  for (const text of texts) {
    const answer = await client.ask(
      translateMessages({ paragraphs: [text], targetLang: settings.targetLang, paperTitle: "", section }),
      { maxTokens: 4096, temperature: 0.2 }
    );
    const parsed = parseNumberedTranslations(answer, 1);
    const clean = (parsed?.[0] || answer || "").replace(/^\[\[1\]\]\s*/, "").trim();
    out.push(clean);
  }
  return out;
}

export function cacheKey({ docId, model, lang, text }) {
  return `t:${docId}:${lang}:${hashString(`${model}|${text}`)}`;
}

function countDone(results) {
  return results.filter(Boolean).length;
}
