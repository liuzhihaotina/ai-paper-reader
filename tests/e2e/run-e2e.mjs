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
let visionMock = null;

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
  visionMock = await startMockServer({ vision: true });
  log("mock model:", mock.baseUrl, "| vision:", visionMock.baseUrl);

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
  if (process.env.APR_DISK) await page.evaluateOnNewDocument(() => { window.__APR_DISK__ = true; });
  await page.evaluateOnNewDocument(() => {
    // 沙箱 iframe 里 sessionStorage 不可读：跳过注入
    try { sessionStorage.getItem("apr-probe"); } catch { return; }
    // 内存后端 + sessionStorage 持久化，模拟真实磁盘跨页面/跨会话
    const load = () => {
      const raw = sessionStorage.getItem("aprfs");
      const dirs = new Map();
      if (raw) {
        for (const [dir, files] of Object.entries(JSON.parse(raw))) {
          const m = new Map();
          for (const [name, val] of Object.entries(files)) {
            m.set(name, val && val.b64 ? Uint8Array.from(atob(val.b64), (c) => c.charCodeAt(0)).buffer : val);
          }
          dirs.set(dir, m);
        }
      }
      return dirs;
    };
    const save = (dirs) => {
      const out = {};
      for (const [dir, m] of dirs) {
        out[dir] = {};
        for (const [name, val] of m) out[dir][name] = typeof val === "string" ? val : { b64: btoa(String.fromCharCode(...new Uint8Array(val))) };
      }
      sessionStorage.setItem("aprfs", JSON.stringify(out));
    };
    const dirs = load();
    let index = JSON.parse(sessionStorage.getItem("aprfs-index") || "null");
    window.__APR_FS_BACKEND__ = {
      supported: true,
      ready: true,
      name: "paper_cache",
      pick: async () => "paper_cache",
      restore: async () => "paper_cache",
      writePaper: async (dir, files, { prune = true } = {}) => {
        const m = dirs.get(dir) || new Map();
        if (prune) for (const key of [...m.keys()]) if (!files.some((f) => f.name === key)) m.delete(key);
        for (const f of files) m.set(f.name, f.content);
        dirs.set(dir, m);
        save(dirs);
      },
      readPaper: async (dir) => Object.fromEntries(dirs.get(dir) || []),
      readFile: async (dir, name) => {
        const m = dirs.get(dir);
        if (!m || !m.has(name)) throw new Error("ENOENT " + name);
        return m.get(name);
      },
      listDirs: async () => [...dirs.keys()],
      removeDir: async (dir) => { dirs.delete(dir); save(dirs); },
      writeIndex: async (entries) => { index = entries; sessionStorage.setItem("aprfs-index", JSON.stringify(entries)); },
      dump: () => ({ store: Object.fromEntries([...dirs].map(([k, m]) => [k, [...m].map(([name, content]) => ({ name, content: typeof content === "string" ? content : "[binary]" }))])), index })
    };
  });;
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/favicon/i.test(message.text())) {
      console.log("[page error]", message.text());
    }
  });

  await page.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await page.evaluate(async ({ baseUrl, visionUrl }) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({
      settings: {
        presetId: "custom",
        kind: "openai",
        baseUrl,
        apiKey: "test-key",
        model: "mock-model",
        visionModel: "mock-vision",
        visionBaseUrl: visionUrl,
        visionApiKey: "vision-key",
        chatCanSee: false,
        chatVisionFailed: false,
        temperature: 0,
        targetLang: "简体中文",
        embedEnabled: false,
        fsPrimary: Boolean(window.__APR_DISK__)
      }
    });
  }, { baseUrl: mock.baseUrl, visionUrl: visionMock.baseUrl });
  await page.reload({ waitUntil: "domcontentloaded" });

  // 1. 打开 PDF + 文字层
  const input = await page.$("#fileInput");
  await input.uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelectorAll(".page").length >= 2, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const title = await page.$eval("#docTitle", (node) => node.textContent.trim());
  if (!/Attention Is All You Need/i.test(title)) throw new Error(`标题不对：${title}`);
  log("PDF 打开成功:", title);
  const pageTitle = await page.title();
  if (!pageTitle.startsWith("Attention Is All You Need")) throw new Error(`页面标题未设为论文名：${pageTitle}`);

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

  // 2.05 基于文段追问：问答里要显示被引用的文段
  await page.click("#followupInput");
  await page.type("#followupInput", "这个术语为什么重要？");
  await page.click("#followupForm button[type=submit]");
  await page.waitForFunction(() => document.querySelectorAll(".qa-turn").length >= 1 && document.querySelector(".qa-quote-text"), { timeout: 30000 });
  const quoteInfo = await page.evaluate(() => ({
    text: document.querySelector(".qa-quote-text")?.textContent || "",
    q: document.querySelector(".qa-q")?.textContent || "",
    head: document.querySelector(".qa-quote-head")?.textContent || ""
  }));
  if (!/attention/i.test(quoteInfo.text) || !/这个术语为什么重要/.test(quoteInfo.q) || !/第 1 页/.test(quoteInfo.head)) {
    throw new Error(`文段追问未显示引用：${JSON.stringify(quoteInfo)}`);
  }
  // 等这一轮回答完成再继续
  await page.waitForFunction(() => {
    const a = document.querySelector(".qa-turn:last-child .answer");
    return a && !a.classList.contains("streaming") && a.textContent.trim().length > 0;
  }, { timeout: 60000 });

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

  // 2.06 选区工具条「追问」：与 解释/大白话 同一栏，点击后聚焦追问框
  await page.click("#pageInput", { clickCount: 3 });
  await page.type("#pageInput", "1");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll('.page[data-page="1"] .textLayer span').length > 10, { timeout: 20000 });
  await page.evaluate(() => {
    const spans = [...document.querySelectorAll('.page[data-page="1"] .textLayer span')];
    const a = spans.find((n) => /attention/.test(n.textContent));
    const b = spans[Math.min(spans.indexOf(a) + 3, spans.length - 1)];
    const r = document.createRange();
    r.setStart(a.firstChild, 0);
    r.setEnd(b.firstChild, (b.textContent || "").length);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    a.closest(".textLayer").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.waitForFunction(() => !document.querySelector("#selToolbar").hidden, { timeout: 10000 });
  const toolbarFollowup = await page.$eval('#selToolbar button[data-action="followup"]', (n) => n.textContent.trim());
  if (toolbarFollowup !== "追问") throw new Error("选区工具条缺少追问按钮");
  await page.click('#selToolbar button[data-action="followup"]');
  await page.waitForFunction(() => {
    const active = document.querySelector(".tab.active")?.dataset.tab;
    return active === "understand" && !document.querySelector("#followupForm").hidden && document.activeElement?.id === "followupInput";
  }, { timeout: 5000 });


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
  if (process.env.APR_DISK) {
    await page.waitForFunction(() => window.__APR_FS_BACKEND__.dump().index?.length, { timeout: 15000 });
    await page.waitForFunction(() => {
      const d = window.__APR_FS_BACKEND__.dump();
      return Object.values(d.store).some((files) => files.some((f) => f.name === "qa.json" && f.content.includes('"question"')));
    }, { timeout: 15000 });
  }
  const docId = process.env.APR_DISK
    ? (await page.evaluate(() => window.__APR_FS_BACKEND__.dump())).index[0]?.id
    : await page.evaluate(() => new Promise((resolve, reject) => {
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
  const restoredAll = await page.$$eval(".qa-q", (nodes) => nodes.map((node) => node.textContent));
  if (!restoredAll.some((text) => /attention mechanism/i.test(text))) throw new Error(`历史恢复不对：${restoredAll.join(" | ")}`);
  const restoredQuote = await page.$eval(".qa-quote-text", (node) => node.textContent).catch(() => "");
  if (!/attention/i.test(restoredQuote)) throw new Error("重开后引用文段丢失");
  await page.click('.tab[data-tab="qa"]');
  log("问答历史重开恢复通过");
  await page.screenshot({ path: path.join(tmpDir, "e2e-qa.png") });
  screenshots.push("e2e-qa.png");

  // 4. 翻译范围：先只翻 Method 章节，再全文
  await page.click('.tab[data-tab="full"]');
  const methodValue = await page.evaluate(() => {
    const option = [...document.querySelectorAll("#scopeSelect option")].find((o) => /Method/.test(o.textContent));
    return option?.value || "";
  });
  if (!methodValue) throw new Error("翻译范围里没有 Method 章节");
  await page.select("#scopeSelect", methodValue);
  await page.click('.task[data-task="translate"]');
  await page.waitForFunction(() => /完成 2 \/ 2/.test(document.querySelector("#transStatus").textContent), { timeout: 60000 });
  const scopeCount = await page.$$eval(".trans-dst", (nodes) => nodes.length);
  if (scopeCount !== 2) throw new Error(`章节翻译段数不对：${scopeCount}`);
  const scopeRequest = [...mock.requests].reverse().find((request) =>
    (request.body.messages || []).some((message) => typeof message.content === "string" && /学术论文翻译器/.test(message.content))
  );
  const scopeBody = scopeRequest.body.messages.map((m) => m.content).join("\n");
  if (/Recurrent neural networks/.test(scopeBody)) throw new Error("章节翻译混入了 Introduction 段落");
  log("翻译范围（仅 Method）通过: 2 段");

  await page.select("#scopeSelect", "all");
  await page.click('.task[data-task="translate"]');
  await page.waitForFunction(() => /完成 4 \/ 4/.test(document.querySelector("#transStatus").textContent), { timeout: 60000 });
  const translated = await page.$$eval(".trans-dst", (nodes) => nodes.map((node) => node.textContent.trim()));
  if (!translated.length || !translated.some((text) => /译文/.test(text))) {
    throw new Error("全文翻译没有产出译文");
  }
  log(`全文翻译通过: ${translated.length} 段`);

  // 4.5 框选公式区域 → 视觉模型
  await page.click("#cropBtn");
  await page.waitForFunction(() => !document.querySelector("#cropOverlay").hidden, { timeout: 5000 });
  const paneBox = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox.x + 120, paneBox.y + 260);
  await page.mouse.down();
  await page.mouse.move(paneBox.x + 420, paneBox.y + 330, { steps: 6 });
  await page.mouse.up();
  await waitText(page, "#understandAnswer", "scaled dot-product", 30000);
  const thumbVisible = await page.$eval("#ctxThumb", (node) => !node.hidden && node.src.startsWith("data:image/"));
  if (!thumbVisible) throw new Error("框选截图没有显示在上下文卡片");
  const visionRequest = visionMock.requests.find((request) =>
    (request.body.messages || []).some((message) => Array.isArray(message.content) &&
      message.content.some((part) => part.type === "image_url"))
  );
  if (!visionRequest) throw new Error("框选请求没有发到独立视觉接口");
  const probeRequest = mock.requests.find((request) =>
    (request.body.messages || []).some((message) => Array.isArray(message.content) &&
      message.content.some((part) => typeof part.text === "string" && /What color/.test(part.text)))
  );
  if (!probeRequest) throw new Error("没有先探测聊天模型识图能力");
  const learned = await page.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  if (learned.chatVisionFailed !== true) throw new Error("探测结论没有写回设置");
  await page.waitForFunction(() => document.querySelector("#stopUnderstand").hidden, { timeout: 30000 });
  const katexCount = await page.$$eval("#understandAnswer .katex", (nodes) => nodes.length);
  if (katexCount < 1) throw new Error(`公式没有渲染成 KaTeX（${katexCount}）`);
  const svgInfo = await page.evaluate(() => {
    const svg = document.querySelector("#understandAnswer svg.apr-svg");
    if (!svg) return null;
    return { hasScript: !!svg.querySelector("script"), hasOnload: svg.hasAttribute("onload"), rect: !!svg.querySelector("rect") };
  });
  if (!svgInfo || svgInfo.hasScript || svgInfo.hasOnload || !svgInfo.rect) throw new Error(`SVG 渲染/消毒不对：${JSON.stringify(svgInfo)}`);
  const sandbox = await page.$eval("#understandAnswer iframe.apr-html", (n) => n.getAttribute("sandbox")).catch(() => null);
  if (sandbox === null) throw new Error("HTML 片段没有进沙箱 iframe");
  if (sandbox !== "") throw new Error(`iframe sandbox 应为空串：${sandbox}`);
  const tableCells = await page.$$eval("#understandAnswer table td", (n) => n.length);
  if (tableCells < 2) throw new Error("markdown 表格没渲染");
  const asciiFit = await page.$eval("#understandAnswer pre.ascii-art", (n) => n.scrollWidth <= n.clientWidth + 1).catch(() => null);
  if (asciiFit !== true) throw new Error(`字符画没有适配宽度：${asciiFit}`);
  const toolRound = mock.requests.find((r) => (r.body.messages || []).some((m) => m.role === "tool" && /\[p\.1/.test(String(m.content))));
  if (!toolRound) throw new Error("模型没有走 read_paper 工具循环");
  log("框选公式 → 自动探测失败回落视觉接口通过 + KaTeX 渲染 + read_paper 工具循环");

  // 4.6 扫描版 OCR：把第 1 页canvas转成纯图片 PDF，走 OCR 流程
  const pageImage = await page.evaluate(() => document.querySelector('.page[data-page="1"] canvas').toDataURL("image/png"));
  const { PDFDocument } = await import("pdf-lib");
  const scanned = await PDFDocument.create();
  const png = await scanned.embedPng(Buffer.from(pageImage.split(",")[1], "base64"));
  const scanPage = scanned.addPage([png.width, png.height]);
  scanPage.drawImage(png, { x: 0, y: 0, width: png.width, height: png.height });
  const scannedPath = path.join(tmpDir, "scanned.pdf");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(scannedPath, await scanned.save());
  await (await page.$("#fileInput")).uploadFile(scannedPath);
  await page.waitForFunction(() => !document.querySelector("#noTextBanner").hidden, { timeout: 60000 });
  await page.click("#ocrPageBtn");
  await page.waitForFunction(() => document.querySelector(".ocr-block")?.textContent.includes("Transformer"), { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector("#noTextBanner").hidden, { timeout: 10000 });
  const ocrRequest = visionMock.requests.find((request) =>
    (request.body.messages || []).some((message) => typeof message.content === "string" && /OCR 转写器/.test(message.content))
  );
  if (!ocrRequest) throw new Error("OCR 请求没有发到独立视觉接口");
  // OCR 文本进入检索：问答能引用到 OCR 段落
  await page.click('.tab[data-tab="qa"]');
  await page.type("#qaInput", "What does attention do?");
  await page.keyboard.press("Enter");
  await waitText(page, ".qa-a .answer", "注意力机制", 30000);
  const ocrQaRequest = [...mock.requests].reverse().find((request) =>
    (request.body.messages || []).some((message) => typeof message.content === "string" && /检索到的原文片段/.test(message.content))
  );
  const ocrQaBody = ocrQaRequest.body.messages.map((m) => m.content).join("\n");
  if (!/Scaled dot-product attention computes weights/.test(ocrQaBody)) throw new Error("OCR 文本没有进入检索上下文");
  log("扫描版 OCR + 检索问答通过（独立视觉接口）");

  // 4.65 知识库镜像：目录/文件/索引
  await new Promise((r) => setTimeout(r, 1200));
  const fsDump = await page.evaluate(() => window.__APR_FS_BACKEND__.dump());
  const dirs = Object.keys(fsDump.store);
  if (!dirs.length) throw new Error("知识库没有写入任何论文目录");

  const anyHas = (need) => dirs.some((dir) => fsDump.store[dir].some((f) => f.name === need));
  for (const need of ["meta.json", "paragraphs.md", "qa.md"]) {
    if (!anyHas(need)) throw new Error(`知识库缺少 ${need}：${dirs.map((d) => d + "=" + fsDump.store[d].map((f) => f.name).join("/")).join(" | ")}`);
  }
  if (!fsDump.index?.length) throw new Error("index.json 没有条目");
  const fileSummary = dirs.map((d) => fsDump.store[d].map((f) => f.name).join(",")).join(" | ");
  log(`知识库镜像通过：${dirs.length} 目录 / ${fileSummary.slice(0, 120)}`);
  if (process.env.APR_DISK) {
    const diskFiles = fsDump.store[dirs[0]].map((f) => f.name);
    for (const need of ["paper.pdf", "paragraphs.json", "cache.json", "qa.json"]) {
      if (!diskFiles.includes(need)) throw new Error(`磁盘主存储缺少 ${need}：${diskFiles.join(",")}`);
    }
    const idbDocs = await page.evaluate(() => new Promise((res, rej) => {
      const q = indexedDB.open("ai-paper-reader");
      q.onsuccess = () => { const g = q.result.transaction("docs", "readonly").objectStore("docs").getAll(); g.onsuccess = () => res(g.result.length); g.onerror = () => rej(g.error); };
      q.onerror = () => rej(q.error);
    }));
    if (idbDocs !== 0) throw new Error(`磁盘模式下 IndexedDB 仍存了 ${idbDocs} 篇`);
    log("磁盘主存储通过：结构化文件在磁盘、IndexedDB 无论文");
  }

  // 4.7 聊天模型本身识图：清空视觉模型 + 勾选 chatCanSee → 框选走聊天接口
  await page.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, visionModel: "", chatCanSee: true, chatVisionFailed: false } });
  });
  mock.setVision(true);
  await page.click('.tab[data-tab="understand"]');
  await page.click("#cropBtn");
  const paneBox2 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox2.x + 100, paneBox2.y + 200);
  await page.mouse.down();
  await page.mouse.move(paneBox2.x + 380, paneBox2.y + 300, { steps: 6 });
  await page.mouse.up();
  await waitText(page, "#understandAnswer", "scaled dot-product", 30000);
  const chatVisionRequest = mock.requests.find((request) =>
    (request.body.messages || []).some((message) => Array.isArray(message.content) &&
      message.content.some((part) => part.type === "image_url"))
  );
  if (!chatVisionRequest) throw new Error("chatCanSee 模式下框选没有走聊天接口");
  log("聊天模型识图模式通过（无需另填视觉模型）");

  // 4.8 自动探测成功：全新标签+清空存储，隔离历史状态
  mock.setVision(true);
  const probePage = await browser.newPage();
  await probePage.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await probePage.evaluate(async (baseUrl) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: { presetId: "custom", kind: "openai", baseUrl, apiKey: "k", model: "mock-model", chatCanSee: false, chatVisionFailed: false, visionModel: "", embedEnabled: false } });
  }, mock.baseUrl);
  await probePage.reload({ waitUntil: "domcontentloaded" });
  await (await probePage.$("#fileInput")).uploadFile(pdfPath);
  await probePage.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  await probePage.click("#cropBtn");
  const probePane = await (await probePage.$("#pdfPane")).boundingBox();
  await probePage.mouse.move(probePane.x + 110, probePane.y + 210);
  await probePage.mouse.down();
  await probePage.mouse.move(probePane.x + 360, probePane.y + 290, { steps: 6 });
  await probePage.mouse.up();
  await waitText(probePage, "#understandAnswer", "scaled dot-product", 30000);
  const learnedOk = await probePage.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  if (learnedOk.chatCanSee !== true) throw new Error("探测成功结论没有写回设置");
  await probePage.close();
  log("自动探测成功 → 直接用聊天模型通过");

  // 4.9 手动勾选错误：独立标签隔离存储竞态
  mock.setVision(false);
  const misPage = await browser.newPage();
  await misPage.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await misPage.evaluate(async ({ baseUrl, visionUrl }) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: { presetId: "custom", kind: "openai", baseUrl, apiKey: "k", model: "mock-model", chatCanSee: true, chatVisionFailed: false, visionModel: "mock-vision", visionBaseUrl: visionUrl, visionApiKey: "vk", embedEnabled: false } });
  }, { baseUrl: mock.baseUrl, visionUrl: visionMock.baseUrl });
  await misPage.reload({ waitUntil: "domcontentloaded" });
  await (await misPage.$("#fileInput")).uploadFile(pdfPath);
  await misPage.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  await misPage.click("#cropBtn");
  const misPane = await (await misPage.$("#pdfPane")).boundingBox();
  await misPage.mouse.move(misPane.x + 120, misPane.y + 220);
  await misPage.mouse.down();
  await misPage.mouse.move(misPane.x + 340, misPane.y + 280, { steps: 6 });
  await misPage.mouse.up();
  await waitText(misPage, "#understandAnswer", "scaled dot-product", 30000);
  const corrected = await misPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  if (corrected.chatVisionFailed !== true || corrected.chatCanSee !== false) throw new Error("手动勾选错误后结论没有纠正");
  await misPage.close();
  mock.setVision(true);
  log("手动勾选错误 → 400 回落视觉并纠正结论通过");

  // 4.10 协议错配回归：聊天 anthropic + 视觉兼容接口 → 视觉请求必须是 image_url 形状
  await page.evaluate(async ({ visionUrl }) => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, kind: "anthropic", chatCanSee: false, chatVisionFailed: true, visionModel: "mock-vision", visionBaseUrl: visionUrl, visionApiKey: "vk", visionKind: "" } });
  }, { visionUrl: visionMock.baseUrl });
  await page.click("#cropBtn");
  const paneBox5 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox5.x + 100, paneBox5.y + 200);
  await page.mouse.down();
  await page.mouse.move(paneBox5.x + 320, paneBox5.y + 270, { steps: 6 });
  await page.mouse.up();
  await waitText(page, "#understandAnswer", "scaled dot-product", 30000);
  const wire = [...visionMock.requests].reverse().find((request) =>
    (request.body.messages || []).some((message) => Array.isArray(message.content))
  );
  const imagePart = wire.body.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).find((part) => part.type === "image_url" || part.type === "image");
  if (imagePart?.type !== "image_url") throw new Error("视觉请求仍是 anthropic 形状（会 422）");
  log("协议错配回归通过（image_url 形状）");

  // 4.11 协议错配由 effectiveKind 纠正：kind=anthropic + 兼容主机 → 仍走 openai 形状
  mock.setVision(true);
  await page.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, kind: "anthropic", chatCanSee: true, chatVisionFailed: false, visionModel: "" } });
  });
  await page.click("#cropBtn");
  const paneBox6 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox6.x + 130, paneBox6.y + 230);
  await page.mouse.down();
  await page.mouse.move(paneBox6.x + 300, paneBox6.y + 260, { steps: 6 });
  await page.mouse.up();
  await waitText(page, "#understandAnswer", "scaled dot-product", 30000);
  const anthropicLeak = mock.requests.some((r) => r.url.includes("/v1/messages"));
  if (anthropicLeak) throw new Error("anthropic 路径泄漏到兼容主机");
  log("effectiveKind 纠正协议错配通过（无 /v1/messages 泄漏）");

  // 4.12 聊天 200 拒答：独立标签隔离
  const rfPage = await browser.newPage();
  await rfPage.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await rfPage.evaluate(async ({ baseUrl, visionUrl }) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: { presetId: "custom", kind: "openai", baseUrl, apiKey: "k", model: "mock-model", chatCanSee: true, chatVisionFailed: false, visionModel: "mock-vision", visionBaseUrl: visionUrl, visionApiKey: "vk", embedEnabled: false } });
  }, { baseUrl: mock.baseUrl, visionUrl: visionMock.baseUrl });
  await rfPage.reload({ waitUntil: "domcontentloaded" });
  await (await rfPage.$("#fileInput")).uploadFile(pdfPath);
  await rfPage.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  mock.setRefuseVision(true);
  visionMock.setRefuseVision(false);
  await rfPage.click("#cropBtn");
  const rfPane = await (await rfPage.$("#pdfPane")).boundingBox();
  await rfPage.mouse.move(rfPane.x + 100, rfPane.y + 200);
  await rfPage.mouse.down();
  await rfPage.mouse.move(rfPane.x + 300, rfPane.y + 260, { steps: 6 });
  await rfPage.mouse.up();
  await waitText(rfPage, "#understandAnswer", "scaled dot-product", 30000);
  const correctedRf = await rfPage.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  if (correctedRf.chatVisionFailed !== true) throw new Error("拒答后结论没有纠正");
  await rfPage.close();
  mock.setRefuseVision(false);
  log("聊天拒答 → 清屏回落视觉通过");
  await page.screenshot({ path: path.join(tmpDir, "e2e-translate.png") });
  screenshots.push("e2e-translate.png");

  // 4.13 同一篇二次打开不新建目录/记录（内容哈希定 docId）
  const dirsBefore = (await page.evaluate(() => window.__APR_FS_BACKEND__.dump())).store;
  const beforeCount = Object.keys(dirsBefore).length;
  await (await page.$("#fileInput")).uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 1200));
  const afterDump = await page.evaluate(() => window.__APR_FS_BACKEND__.dump());
  if (Object.keys(afterDump.store).length !== beforeCount) throw new Error("同一篇二次打开新建了目录");
  if (!process.env.APR_DISK) {
    const idbCount = await page.evaluate(() => new Promise((res, rej) => {
      const q = indexedDB.open("ai-paper-reader");
      q.onsuccess = () => { const g = q.result.transaction("docs", "readonly").objectStore("docs").count(); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); };
      q.onerror = () => rej(q.error);
    }));
    if (idbCount !== 2) throw new Error(`同一篇二次打开新建了 IDB 记录：${idbCount}`);
  }
  log("同一篇二次打开复用目录/记录通过");

  // 4.14 配置自动保存 + 新标签继承
  await page.click('.tab[data-tab="settings"]');
  await page.evaluate(() => { const input = document.querySelector("#modelInput"); input.value = "inherit-test-model"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 900));
  const tab2 = await browser.newPage();
  await tab2.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await tab2.click('.tab[data-tab="settings"]');
  const inherited = await tab2.$eval("#modelInput", (n) => n.value);
  if (inherited !== "inherit-test-model") throw new Error(`新标签未继承配置：${inherited}`);
  await tab2.close();
  await page.evaluate(() => { const input = document.querySelector("#modelInput"); input.value = "mock-model"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await new Promise((r) => setTimeout(r, 900));
  log("配置自动保存 + 新标签继承通过");

  // 4.15 fetch_url 工具：模型抓链接并回喂
  await page.click('.tab[data-tab="qa"]');
  await page.type("#qaInput", "FETCH related info please");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll(".qa-a .answer")];
    const text = nodes.length ? nodes[nodes.length - 1].textContent.trim() : "";
    return text.length > 10 && !/AI 正在|AI 调用|继续推理/.test(text);
  }, { timeout: 60000 });
  const fetchRound = mock.requests.find((r) => (r.body.messages || []).some((m) => m.role === "tool" && /RELATED-INFO-XYZ/.test(String(m.content))));
  if (!fetchRound) throw new Error("fetch_url 工具没有执行/回喂");
  log("fetch_url 工具循环通过");

  // 4.16 模型不支持 tools+图片：400 后去 tools 降级重试
  await page.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, chatCanSee: true, chatVisionFailed: false, visionModel: "" } });
  });
  mock.setRejectTools(true);
  await page.click("#cropBtn");
  const paneBox8 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox8.x + 140, paneBox8.y + 240);
  await page.mouse.down();
  await page.mouse.move(paneBox8.x + 300, paneBox8.y + 270, { steps: 6 });
  await page.mouse.up();
  await waitText(page, "#understandAnswer", "scaled dot-product", 30000);
  const dropped = mock.requests.filter((r) => r.body.tools?.length && (r.body.messages || []).some((m) => Array.isArray(m.content))).length;
  const plain = mock.requests.filter((r) => !r.body.tools && (r.body.messages || []).some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"))).length;
  if (!dropped || !plain) throw new Error("tools 降级重试没有发生");
  mock.setRejectTools(false);
  log("tools+图片 400 → 去 tools 降级重试通过");

  // 4.17 截断检测 + 一键继续
  await page.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, kind: "openai", chatCanSee: true, chatVisionFailed: false, visionModel: "" } });
  });
  mock.setTruncate(true);
  await page.click("#cropBtn");
  const paneBox9 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox9.x + 150, paneBox9.y + 250);
  await page.mouse.down();
  await page.mouse.move(paneBox9.x + 310, paneBox9.y + 280, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector("#understandAnswer .trunc-note [data-cont]", { timeout: 60000 });
  const autoRounds = mock.requests.filter((r) => (r.body.messages || []).some((m) => m.role === "user" && /接着输出剩余内容/.test(String(m.content)))).length;
  if (autoRounds < 3) throw new Error(`自动续写轮数不足：${autoRounds}`);
  mock.setTruncate(false);
  await page.click("#understandAnswer .trunc-note [data-cont]");
  await page.waitForFunction(() => document.querySelector("#understandAnswer svg.apr-svg"), { timeout: 30000 });
  const noteGone = await page.$("#understandAnswer .trunc-note");
  if (noteGone) throw new Error("继续后截断提示未移除");
  const kept = await page.$eval("#understandAnswer", (n) => n.textContent.includes("图在证明什么"));
  if (!kept) throw new Error("继续生成清掉了前文");
  const tableOk = await page.$$eval("#understandAnswer table td", (n) => n.length);
  if (tableOk < 2) throw new Error("跨截断的表格没有正确渲染");
  log("截断检测 + 继续生成通过");

  // 4.18 放开上限自动探顶：0 → 32000 起折半到模型上限并记住
  await page.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, maxTokens: 0, kind: "openai", chatCanSee: true, chatVisionFailed: false, visionModel: "" } });
  });
  mock.setMaxCap(4096);
  await page.click("#cropBtn");
  const paneBox10 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox10.x + 160, paneBox10.y + 260);
  await page.mouse.down();
  await page.mouse.move(paneBox10.x + 320, paneBox10.y + 290, { steps: 6 });
  await page.mouse.up();
  const t0 = Date.now();
  const isCapped = (r) => r.body.max_tokens === 4096 && (r.body.messages || []).some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"));
  while (Date.now() - t0 < 30000 && !mock.requests.some(isCapped)) await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) => setTimeout(r, 800));
  const capped = mock.requests.some(isCapped);
  if (!capped) throw new Error("没有折半探到模型上限 4096");
  const caps = await page.evaluate(async () => (await chrome.storage.local.get("modelCaps")).modelCaps);
  if (caps?.["mock-model"] !== 4096) throw new Error(`上限未记住：${JSON.stringify(caps)}`);
  mock.setMaxCap(0);
  log("放开上限自动探顶 + 记住模型上限通过");

  // 4.19 结合图发问：追问带框选图进问答
  await page.click('.tab[data-tab="understand"]');
  await page.click("#followupInput", { clickCount: 3 });
  await page.type("#followupInput", "这张图里哪个子图支撑 scaling 结论？");
  await page.click("#followupForm button[type=submit]");
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll(".qa-a .answer")];
    const t = nodes.length ? nodes[nodes.length - 1].textContent.trim() : "";
    return t.length > 10 && !/AI 正在|AI 调用|继续推理/.test(t);
  }, { timeout: 60000 });
  const imgQ = mock.requests.find((r) => (r.body.messages || []).some((m) =>
    Array.isArray(m.content) && m.content.some((p) => p.type === "image_url") &&
    m.content.some((p) => typeof p.text === "string" && /哪个子图支撑/.test(p.text))));
  if (!imgQ) throw new Error("结合图发问没有把图和问题一起发送");
  const thumb = await page.$(".qa-turn .qa-thumb");
  if (!thumb) throw new Error("问答里没有框选图缩略图");
  log("结合图发问通过");

  // 4.20 解读缓存：同框选再点不重新生成；重新生成按钮才调用
  const reqBefore = mock.requests.length;
  await page.click("#cropBtn");
  const paneBox11 = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(paneBox11.x + 160, paneBox11.y + 260);
  await page.mouse.down();
  await page.mouse.move(paneBox11.x + 320, paneBox11.y + 290, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector("#understandAnswer .cache-note", { timeout: 30000 });
  if (mock.requests.length !== reqBefore) throw new Error("缓存命中仍调用了模型");
  await page.click("#understandAnswer .cache-note [data-regen]");
  await page.waitForFunction(() => !document.querySelector("#understandAnswer .cache-note"), { timeout: 30000 });
  if (mock.requests.length <= reqBefore) throw new Error("重新生成没有调用模型");
  log("解读缓存 + 显式重新生成通过");

  // 4.21 涂抹翻译：拖抹正文 → 高亮 + 侧边栏翻译
  await page.click('.tab[data-tab="understand"]');
  await page.click("#paintBtn");
  const target = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.page[data-page="1"] .textLayer span')].find((n) => /propose/.test(n.textContent));
    const r = span.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.mouse.move(target.x - 5, target.y + target.h / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.w + 60, target.y + target.h / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForSelector(".paint-hl", { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#understandAnswer").textContent.trim().length > 5, { timeout: 30000 });
  const kindLabel = await page.$eval("#ctxKind", (n) => n.textContent);
  if (kindLabel !== "涂抹") throw new Error(`上下文类型不对：${kindLabel}`);
  const paintUi = await page.evaluate(() => ({
    chips: document.querySelectorAll("#ctxActions .chip").length,
    followupHidden: document.querySelector("#followupForm").hidden,
    sentenceHidden: document.querySelector("#ctxSentence").hidden
  }));
  if (paintUi.chips !== 0 || !paintUi.followupHidden || !paintUi.sentenceHidden) throw new Error(`涂抹侧边栏不够简洁：${JSON.stringify(paintUi)}`);
  await page.click("#clearPaint");
  const hlLeft = await page.$$eval(".paint-hl", (n) => n.length);
  if (hlLeft !== 0) throw new Error("清除涂抹无效");
  log("涂抹翻译 + 清除通过");

  // 4.23 火山内容理解增强解析
  const volcPage = await browser.newPage();
  await volcPage.goto(`chrome-extension://${extensionId}/src/reader/reader.html`, { waitUntil: "domcontentloaded" });
  await volcPage.evaluate(async ({ baseUrl, rootUrl }) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: { presetId: "custom", kind: "openai", baseUrl, apiKey: "k", model: "mock-model", chatCanSee: true, embedEnabled: false, parseEngine: "volc", volcApiKey: "vk", volcBaseUrl: rootUrl } });
  }, { baseUrl: mock.baseUrl, rootUrl: mock.rootUrl });
  await volcPage.reload({ waitUntil: "domcontentloaded" });
  await (await volcPage.$("#fileInput")).uploadFile(pdfPath);
  await volcPage.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  await volcPage.waitForFunction(() => document.querySelectorAll("#scopeSelect option").length >= 4, { timeout: 30000 });
  const volcOpts = await volcPage.$$eval("#scopeSelect option", (ns) => ns.map((n) => n.textContent));
  if (!volcOpts.some((t) => /Abstract/.test(t)) || !volcOpts.some((t) => /Method/.test(t))) throw new Error(`火山章节未生效：${volcOpts.join("|")}`);
  await volcPage.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, parseEngine: "local", volcApiKey: "" } });
  });
  const volcCalls = mock.requests.filter((r) => r.url === "/responses").length;
  if (!volcCalls) throw new Error("火山解析没有发出请求");
  // 再次打开同一篇：应命中缓存，不再请求 /responses
  await (await volcPage.$("#fileInput")).uploadFile(pdfPath);
  await volcPage.waitForFunction(() => document.querySelectorAll("#scopeSelect option").length >= 4, { timeout: 60000 });
  const volcCalls2 = mock.requests.filter((r) => r.url === "/responses").length;
  if (volcCalls2 !== volcCalls) throw new Error(`重开又解析了一次：${volcCalls}→${volcCalls2}`);
  await volcPage.close();
  log("火山解析缓存复用（重开不重复解析）通过");

  // 4.24 换论文中止在途生成，旧答案不串到新论文
  await page.click('.tab[data-tab="qa"]');
  await page.type("#qaInput", "FETCH slow answer please");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#stopQa") && !document.querySelector("#stopQa").hidden, { timeout: 15000 });
  await (await page.$("#fileInput")).uploadFile(pdfPath);
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 800));
  const stale = await page.$eval("#qaMessages", (n) => n.textContent);
  if (/RELATED-INFO|AI 正在|AI 调用/.test(stale)) throw new Error("旧生成串到了新论文");
  log("换论文中止在途生成通过");

  // 4.25 批注：拖框高亮 + 划线 + 框注 + 持久化（不动原文）
  await page.click('.tab[data-tab="anno"]');
  await page.click('.anno-btn[data-anno="highlight"]');
  const annoPane = await (await page.$("#pdfPane")).boundingBox();
  await page.mouse.move(annoPane.x + 90, annoPane.y + 250);
  await page.mouse.down();
  await page.mouse.move(annoPane.x + 420, annoPane.y + 275, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark.highlight").length >= 1, { timeout: 15000 });
  // 工具保持激活，可连续标注；换个颜色再标一次
  if (!(await page.$eval('.anno-btn[data-anno="highlight"]', (n) => n.classList.contains("active")))) {
    throw new Error("标注一次后工具退出激活");
  }
  await page.click('.anno-color[data-color="#34d399"]');
  await page.mouse.move(annoPane.x + 90, annoPane.y + 285);
  await page.mouse.down();
  await page.mouse.move(annoPane.x + 420, annoPane.y + 300, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark.highlight").length >= 2, { timeout: 15000 });
  const colorsOk = await page.$$eval(".anno-mark.highlight", (marks) =>
    marks.some((m) => getComputedStyle(m).backgroundColor === "rgb(52, 211, 153)"));
  if (!colorsOk) throw new Error("换色没有生效");
  await page.click('.anno-btn[data-anno="underline"]');
  await page.mouse.move(annoPane.x + 90, annoPane.y + 300);
  await page.mouse.down();
  await page.mouse.move(annoPane.x + 420, annoPane.y + 312, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark.underline").length >= 1, { timeout: 15000 });
  const underlineBelow = await page.evaluate(() => {
    const mark = document.querySelector(".anno-mark.underline");
    const r = mark.getBoundingClientRect();
    return r.height <= 4 && r.width > 48;
  });
  if (!underlineBelow) throw new Error("划线不是细线");
  // 标注模式下滚轮仍能翻页
  await page.mouse.move(annoPane.x + 500, annoPane.y + 500);
  const scrollBefore = await page.$eval("#pdfPane", (n) => n.scrollTop);
  await page.mouse.wheel({ deltaY: 320 });
  await page.waitForFunction((before) => document.querySelector("#pdfPane").scrollTop > before + 80, { timeout: 5000 }, scrollBefore);
  await page.$eval("#pdfPane", (n) => n.scrollTo(0, 0));
  await page.click('.anno-btn[data-anno="box"]');
  await page.mouse.move(annoPane.x + 90, annoPane.y + 340);
  await page.mouse.down();
  await page.mouse.move(annoPane.x + 260, annoPane.y + 400, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark.box").length >= 1, { timeout: 15000 });
  // 框注备注写长文本，验证悬停气泡完整展示
  const longNote = "这是一条很长的批注备注，用来验证鼠标悬停在标注区域时能够完整展示所有批注文字，而不是像原生 title 那样只显示一部分。".repeat(3);
  await page.evaluate((note) => {
    const card = [...document.querySelectorAll(".anno-card")].find((c) => c.querySelector(".anno-kind")?.textContent === "框注");
    const input = card.querySelector("input");
    input.value = note;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, longNote);
  // 回到默认模式后：标注区域仍可选中文字/双击
  await page.click('.anno-btn[data-anno="none"]');
  await page.mouse.move(annoPane.x + 100, annoPane.y + 262);
  await page.mouse.down();
  await page.mouse.move(annoPane.x + 320, annoPane.y + 266, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.getSelection().toString().trim().length > 2, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  // 悬停没有备注的高亮 → 不展示气泡（不显示被画的原文）
  await page.mouse.move(annoPane.x + 200, annoPane.y + 262);
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  const noNoteTip = await page.evaluate(() => { const t = document.getElementById("annoTip"); return !!t && !t.hidden; });
  if (noNoteTip) throw new Error("无批注文字的标注不应展示悬停气泡");
  // 悬停框注 → 气泡包含完整长备注（不截断）
  await page.mouse.move(annoPane.x + 150, annoPane.y + 370);
  await page.waitForFunction((note) => {
    const t = document.querySelector("#annoTip");
    return t && !t.hidden && t.textContent.includes(note);
  }, { timeout: 5000 }, longNote);
  // 气泡只展示批注内容本身（完整长备注，不夹带原文/标签）
  const tipContent = await page.evaluate(() => {
    const t = document.querySelector("#annoTip");
    return { text: t.textContent, children: t.children.length };
  });
  if (tipContent.text.trim() !== longNote || tipContent.children !== 0) {
    throw new Error("悬停气泡应只展示完整批注文字：" + JSON.stringify(tipContent).slice(0, 160));
  }
  // 已有批注可重选格式与颜色
  await page.evaluate(() => {
    const card = [...document.querySelectorAll(".anno-card")].find((c) => c.querySelector("input")?.value === "" && c.querySelector(".anno-kind")?.textContent === "高亮");
    card.querySelector('.anno-mini[data-akind="underline"]').click();
  });
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark.underline").length >= 2, { timeout: 5000 });
  await page.evaluate(() => {
    const card = [...document.querySelectorAll(".anno-card")].find((c) => c.querySelector("input")?.value === "" && c.querySelector(".anno-kind")?.textContent === "划线");
    card.querySelector('.anno-color-sm[data-acolor="#60a5fa"]').click();
  });
  await page.waitForFunction(() => [...document.querySelectorAll(".anno-mark.underline")].some((m) => getComputedStyle(m).backgroundColor === "rgb(96, 165, 250)"), { timeout: 5000 });
  const annoCount = await page.$eval("#annoCount", (n) => n.textContent);
  if (!/4 条/.test(annoCount)) throw new Error(`批注数不对：${annoCount}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  // 重开后直接可见（不用先添一条）
  await page.evaluate(() => document.querySelector("#pdfPane").scrollTo(0, 0));
  // 重开后直接可见（不用先添一条）
  await page.waitForFunction(() => document.querySelectorAll(".anno-mark").length >= 1, { timeout: 20000 });
  const annoPersisted = process.env.APR_DISK
    ? (await page.evaluate(() => window.__APR_FS_BACKEND__.dump())).store &&
      Object.values((await page.evaluate(() => window.__APR_FS_BACKEND__.dump())).store)
        .some((files) => files.some((f) => f.name === "annotations.json" && f.content.includes("highlight")))
    : await page.evaluate(() => new Promise((res, rej) => {
        const q = indexedDB.open("ai-paper-reader");
        q.onsuccess = () => { const g = q.result.transaction("annots", "readonly").objectStore("annots").getAll(); g.onsuccess = () => res(g.result.length > 0); g.onerror = () => rej(g.error); };
        q.onerror = () => rej(q.error);
      }));
  if (!annoPersisted) throw new Error("批注没有持久化");
  log("批注拖框高亮/划线/框注/持久化通过");

  // 5. 在线 PDF：reader.html?url=... 直接抓取并打开
  const online = await browser.newPage();
  online.on("pageerror", (error) => pageErrors.push(`online: ${error.message}`));
  await online.goto(`chrome-extension://${extensionId}/src/reader/reader.html?url=${encodeURIComponent(`${mock.baseUrl.replace(/\/v1$/, "")}/paper.pdf`)}`, { waitUntil: "domcontentloaded" });
  await online.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const onlineTitle = await online.$eval("#docTitle", (node) => node.textContent.trim());
  if (!/Attention Is All You Need/i.test(onlineTitle)) throw new Error(`在线 PDF 标题不对：${onlineTitle}`);
  log("在线 PDF 直链打开通过");
  const pdfDownloads = mock.requests.filter((r) => r.url === "/paper.pdf").length;
  await online.goto(`chrome-extension://${extensionId}/src/reader/reader.html?url=${encodeURIComponent(`${mock.baseUrl.replace(/\/v1$/, "")}/paper.pdf`)}`, { waitUntil: "domcontentloaded" });
  await online.waitForFunction(() => document.querySelectorAll(".textLayer span").length > 20, { timeout: 60000 });
  const pdfDownloads2 = mock.requests.filter((r) => r.url === "/paper.pdf").length;
  if (pdfDownloads2 !== pdfDownloads) throw new Error(`二次打开同 URL 又下载了：${pdfDownloads}→${pdfDownloads2}`);
  log("同 URL 二次打开命中缓存免下载通过");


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
    await visionMock?.close().catch(() => {});
  });
