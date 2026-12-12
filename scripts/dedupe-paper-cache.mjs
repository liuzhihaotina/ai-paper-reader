#!/usr/bin/env node
/**
 * 离线合并知识库重复文件夹（不需要浏览器授权）。
 * 用法: node scripts/dedupe-paper-cache.mjs [目录] [--apply]
 * 默认 dry-run 只打印分组；加 --apply 才真正合并删除。
 */
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import path from "node:path";

const target = path.resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "D:/_tina/tmp/paper_cache");
const apply = process.argv.includes("--apply");

const readJson = async (dir, file) => {
  const raw = await readFile(path.join(target, dir, file), "utf8").catch(() => null);
  return raw ? JSON.parse(raw) : null;
};

const names = (await readdir(target, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
const titleToHash = new Map();
const entries = [];
for (const name of names) {
  const pdf = await readFile(path.join(target, name, "paper.pdf")).catch(() => null);
  const meta = await readJson(name, "meta.json");
  const hash = pdf ? createHash("sha256").update(pdf).digest("hex").slice(0, 32) : null;
  if (hash && meta?.title) titleToHash.set(meta.title, hash);
  entries.push({ name, pdf, meta, hash });
}
const groups = new Map();
for (const e of entries) {
  const key = e.hash || titleToHash.get(e.meta?.title) || `title:${e.meta?.title || e.name}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(e.name);
}


let removed = 0;
for (const [key, dirs] of groups) {
  if (dirs.length < 2) continue;
  const scored = [];
  for (const dir of dirs) {
    const qa = (await readJson(dir, "qa.json"))?.turns?.length || 0;
    const cache = await readJson(dir, "cache.json");
    const trans = Object.keys(cache?.translations || {}).length;
    const hasPdf = await readFile(path.join(target, dir, "paper.pdf")).catch(() => null);
    scored.push({ dir, score: (hasPdf ? 1000 : 0) + qa * 100 + trans, meta: await readJson(dir, "meta.json") });
  }
  scored.sort((a, b) => b.score - a.score);
  const keeper = scored[0];
  console.log(`\n同一篇 (${key.slice(0, 8)}…) ${dirs.length} 个副本 → 保留 ${keeper.dir}`);
  for (const other of scored.slice(1)) console.log(`   合并并删除: ${other.dir}`);
  if (!apply) continue;

  const kcache = (await readJson(keeper.dir, "cache.json")) || { translations: {}, ocr: {}, vectors: {} };
  const kqa = (await readJson(keeper.dir, "qa.json")) || { turns: [] };
  const kvocab = (await readJson(keeper.dir, "vocab.json")) || [];
  const kover = (await readJson(keeper.dir, "overviews.json")) || {};
  let kpara = await readJson(keeper.dir, "paragraphs.json");
  for (const other of scored.slice(1)) {
    const ocache = (await readJson(other.dir, "cache.json")) || {};
    Object.assign(kcache.translations, ocache.translations || {});
    Object.assign(kcache.ocr, ocache.ocr || {});
    Object.assign(kcache.vectors, ocache.vectors || {});
    const oqa = (await readJson(other.dir, "qa.json"))?.turns || [];
    for (const turn of oqa) if (!kqa.turns.some((t) => t.question === turn.question)) kqa.turns.push(turn);
    const ovocab = (await readJson(other.dir, "vocab.json")) || [];
    for (const item of ovocab) if (!kvocab.some((v) => v.id === item.id)) kvocab.push(item);
    Object.assign(kover, (await readJson(other.dir, "overviews.json")) || {});
    if (!kpara) kpara = await readJson(other.dir, "paragraphs.json");
    await rm(path.join(target, other.dir), { recursive: true, force: true });
    removed += 1;
  }
  await writeFile(path.join(target, keeper.dir, "cache.json"), JSON.stringify(kcache));
  await writeFile(path.join(target, keeper.dir, "qa.json"), JSON.stringify(kqa));
  await writeFile(path.join(target, keeper.dir, "vocab.json"), JSON.stringify(kvocab));
  await writeFile(path.join(target, keeper.dir, "overviews.json"), JSON.stringify(kover));
  if (kpara) await writeFile(path.join(target, keeper.dir, "paragraphs.json"), JSON.stringify(kpara));
}

if (apply) {
  const left = (await readdir(target, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const papers = [];
  for (const dir of left) {
    const meta = await readJson(dir, "meta.json");
    if (!meta) continue;
    const cache = (await readJson(dir, "cache.json")) || {};
    papers.push({
      dir, id: meta.id, title: meta.title, pageCount: meta.pageCount, createdAt: meta.createdAt, syncedAt: Date.now(),
      translations: Object.keys(cache.translations || {}).length,
      ocr: Object.keys(cache.ocr || {}).length,
      qa: ((await readJson(dir, "qa.json"))?.turns || []).length,
      vocab: ((await readJson(dir, "vocab.json")) || []).length
    });
  }
  await writeFile(path.join(target, "index.json"), JSON.stringify({ updatedAt: Date.now(), papers }, null, 2));
  console.log(`\n已删除 ${removed} 个重复副本，剩 ${papers.length} 篇；index.json 已重建`);
} else {
  console.log(`\ndry-run：${groups.size} 篇中有 ${[...groups.values()].filter((g) => g.length > 1).length} 篇存在重复；加 --apply 执行合并`);
}
