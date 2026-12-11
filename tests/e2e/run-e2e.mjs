/**
 * 端到端冒烟：真实 Chrome for Testing 加载扩展 → 打开 PDF → 双击取词 → 论文问答 → 全文翻译。
 * 模型走本地 mock server，不需要 API Key。
 */

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { startMockServer } from "./mock-server.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const pdfPath = path.join(root, "tests", "fixtures", "sample-paper.pdf");
const tmpDir = path.join(root, "tests", ".tmp");
const chromePath = process.env.CHROME_PATH || path.join(root, "tests", ".cache", "cft", "chrome-win64", "chrome.exe");

const screenshots = [];
let browser = null;
let mock = null;

function log(...args) {
  console.log("[e2e]", ...args);
}

function chromeExists() {
  return existsSync(chromePath);
}

async function waitText(page, selector, needle, timeout = 30000) {
  await page.waitForFunction(
    (sel, text) => {
      const node = document.querySelector(sel);
      return node && node.textContent.includes(text);
    },
    { timeout, polling: 200 },
    selector,
    needle
  );
}

async function main() {
  if (!chromeExists()) {
    console.error(`找不到 Chrome for Testing：${chromePath}`);
    console.error("先运行 src/command/02_e2e.sh 里的下载步骤，或设置 CHROME_PATH。");
    process.exit(2);
  }
  await mkdir(tmpDir, { recursive: true });
  if (!existsSync(pdfPath)) {
    const { execFileSync } = await import("node:child_process");
    execFileSync(process.execPath, [path.join(root, "tests", "fixtures", "make-paper.mjs")], { stdio: "inherit" });
  }

  mock = await startMockServer();
  log("mock model:", mock.baseUrl);

  browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true,
    userDataDir: path.join(tmpDir, "profile"),
    defaultViewport: { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${root}`,
      `--load-extension=${root}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking"
    ]
  });

  const worker = await browser.waitForTarget(
    (target) => target.type() === "service_worker" && target.url().startsWith("chrome-extension://"),
    { timeout: 20000 }
  );
  const extensionId = new URL(worker.url()).host;
  log("extension id:", extensionId);

  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/favicon/i.test(message.text())) {
      console.log("[page error]", message.text());
    }
  });

  await page.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ baseUrl }) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({
      settings: {
        presetId: "custom",
        kind: "openai",
        baseUrl,
        apiKey: "test-key",
        model: "mock-model",
        temperature: 0,
        targetLang: "简体中文",
        embedEnabled: false
      }
    });
  }, { baseUrl: mock.baseUrl });
  await page.reload({ waitUntil: "domcontentloaded" });

  // 1. 打开 PDF + 文字层
  const input = await page.$("#fileInput");
  await input.uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelectorAll(".page").length >= 2, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const title = await page.$eval("#docTitle", (node) => node.textContent.trim());
  if (!/Attention Is All You Need/i.test(title)) throw new Error(`标题不对：${title}`);
  log("PDF 打开成功:", title);

  // 2. 双击取词 → 语境解释
  const wordBox = await page.evaluate(() => {
    const spans = [...document.querySelectorAll(".textLayer span")];
    const span = spans.find((node) => node.textContent.trim() === "attention");
    if (!span) return null;
    span.scrollIntoView({ block: "center" });
    const rect = span.getBoundingClientRect();
    return { x: rect.x + rect.width * 0.4, y: rect.y + rect.height * 0.5, text: span.textContent };
  });
  if (!wordBox) throw new Error("文字层里找不到 attention");
  await page.mouse.click(wordBox.x, wordBox.y, { clickCount: 2, delay: 60 });
  await waitText(page, "#ctxTitle", "attention");
  await waitText(page, "#understandAnswer", "注意力机制");
  const wordRequest = mock.requests.find((request) =>
    (request.body.messages || []).some((message) => /语境词典/.test(message.content || ""))
  );
  if (!wordRequest) throw new Error("没有发出语境词典请求");
  const wordPrompt = wordRequest.body.messages.map((message) => message.content).join("\n");
  for (const needle of ["所在句子", "所在段落", "第 1 页"]) {
    if (!wordPrompt.includes(needle)) throw new Error(`取词上下文缺少「${needle}」`);
  }
  log("双击取词 + 语境 Prompt 通过");

  // 2.1 保存生词 → 生词 tab 可见
  await page.evaluate(() => {
    [...document.querySelectorAll("#ctxActions .chip")].find((n) => n.textContent === "保存生词")?.click();
  });
  await page.click('.tab[data-tab="vocab"]');
  await page.waitForFunction(() => document.querySelectorAll(".vocab-card").length === 1, { timeout: 10000 });
  const vocabWord = await page.$eval(".vocab-word", (node) => node.textContent);
  if (vocabWord !== "attention") throw new Error(`生词不对：${vocabWord}`);
  await page.click('.tab[data-tab="understand"]');
  log("生词本保存与列表通过");

  // 2.5 页码输入跳转（含越界夹取）
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "2");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "2", { timeout: 10000 });
  const scrolled = await page.$eval("#pdfPane", (node) => node.scrollTop);
  if (scrolled < 100) throw new Error("输入页码后没有滚动到第 2 页");
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "99");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "2", { timeout: 5000 });
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "1");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "1", { timeout: 10000 });
  log("页码输入跳转通过（含 99 → 最后一页夹取）");

  // 2.6 目录抽屉 + PDF 链接注解
  await page.waitForFunction(() => document.querySelectorAll(".pdf-link").length >= 1, { timeout: 30000 });
  await page.click("#tocBtn");
  await page.waitForFunction(() => !document.querySelector("#tocDrawer").hidden, { timeout: 5000 });
  await page.click('#tocList .toc-item[data-page="2"]');
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "2", { timeout: 10000 });
  await page.click("#tocClose");
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "1");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "1", { timeout: 10000 });
  await page.click('.pdf-link[data-page="2"]');
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "2", { timeout: 10000 });
  const externalLinks = await page.$$eval('.pdf-link[href^="https://"]', (nodes) => nodes.length);
  if (!externalLinks) throw new Error("外部链接注解没有渲染");
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "1");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#pageInput").value === "1", { timeout: 10000 });
  log(`目录与链接注解通过（外部链接 ${externalLinks} 个）`);
  await page.screenshot({ path: path.join(tmpDir, "e2e-word.png") });
  screenshots.push("e2e-word.png");

  // 3. 论文问答 + 引用
  await page.click('.tab[data-tab="qa"]');
  await page.type("#qaInput", "What does the attention mechanism do?");
  await page.click('#qaForm button[type="submit"]');
  await waitText(page, ".qa-a .answer", "注意力机制", 30000);
  const citations = await page.$$eval("#qaCitations .citation", (nodes) => nodes.map((node) => node.textContent));
  if (!citations.length) throw new Error("问答没有给出页码引用");
  const qaRequest = mock.requests.find((request) =>
    (request.body.messages || []).some((message) => /检索到的原文片段/.test(message.content || ""))
  );
  if (!qaRequest) throw new Error("问答请求里没有检索片段");
  log("问答 + 引用通过:", citations.join(" | "));

  // 3.1 问答历史持久化：带 ?doc= 重开后对话仍在
  const docId = await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("ai-paper-reader");
    req.onsuccess = () => {
      const db = req.result;
      const getAll = db.transaction("docs", "readonly").objectStore("docs").getAll();
      getAll.onsuccess = () => resolve(getAll.result[0]?.id || "");
      getAll.onerror = () => reject(getAll.error);
    };
    req.onerror = () => reject(req.error);
  }));
  if (!docId) throw new Error("论文没有存入本地库");
  await page.goto(`chrome-extension://${extensionId}/src/reader/reader.html?doc=${docId}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll(".qa-turn").length >= 1, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const restored = await page.$eval(".qa-q", (node) => node.textContent);
  if (!/attention mechanism/i.test(restored)) throw new Error(`历史恢复不对：${restored}`);
  await page.click('.tab[data-tab="qa"]');
  log("问答历史重开恢复通过");
  await page.screenshot({ path: path.join(tmpDir, "e2e-qa.png") });
  screenshots.push("e2e-qa.png");

  // 4. 全文翻译 + 导出可用
  await page.click('.tab[data-tab="full"]');
  await page.click('.task[data-task="translate"]');
  await page.waitForFunction(() => {
    const row = document.querySelector("#exportRow");
    return row && !row.hidden;
  }, { timeout: 60000 });
  const translated = await page.$$eval(".trans-dst", (nodes) => nodes.map((node) => node.textContent.trim()));
  if (!translated.length || !translated.some((text) => /译文/.test(text))) {
    throw new Error("全文翻译没有产出译文");
  }
  const translateRequest = mock.requests.find((request) =>
    (request.body.messages || []).some((message) => /学术论文翻译器/.test(message.content || ""))
  );
  if (!translateRequest) throw new Error("没有发出翻译请求");
  log(`全文翻译通过: ${translated.length} 段`);
  await page.screenshot({ path: path.join(tmpDir, "e2e-translate.png") });
  screenshots.push("e2e-translate.png");

  // 5. 在线 PDF：reader.html?url=... 直接抓取并打开
  const online = await browser.newPage();
  online.on("pageerror", (error) => pageErrors.push(`online: ${error.message}`));
  await online.goto(`chrome-extension://${extensionId}/src/reader/reader.html?url=${encodeURIComponent(`${mock.baseUrl.replace(/\/v1$/, "")}/paper.pdf`)}`, { waitUntil: "domcontentloaded" });
  await online.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const onlineTitle = await online.$eval("#docTitle", (node) => node.textContent.trim());
  if (!/Attention Is All You Need/i.test(onlineTitle)) throw new Error(`在线 PDF 标题不对：${onlineTitle}`);
  log("在线 PDF 直链打开通过");

  // 6. 设置「自动接管」后，普通 PDF 链接直接进阅读器
  await online.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, autoOpenPdf: true } });
  });
  const auto = await browser.newPage();
  auto.on("pageerror", (error) => pageErrors.push(`auto: ${error.message}`));
  await auto.goto(`${mock.baseUrl.replace(/\/v1$/, "")}/paper.pdf`, { waitUntil: "domcontentloaded" }).catch(() => {});
  await auto.waitForFunction(() => location.href.startsWith("chrome-extension://"), { timeout: 20000 });
  await auto.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  log("自动接管 PDF 链接通过");

  if (pageErrors.length) throw new Error(`页面脚本错误: ${pageErrors.join("; ")}`);

  console.log("\nE2E PASS");
  console.log("screenshots:", screenshots.join(", "));
  console.log(`mock requests: ${mock.requests.length}`);
}

main()
  .catch((error) => {
    console.error("\nE2E FAIL:", error.stack || error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close().catch(() => {});
    await mock?.close().catch(() => {});
  });
