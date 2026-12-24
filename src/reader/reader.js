/** 应用装配：PDF 阅读器 + 侧栏三档理解 + 设置。 */

import { AiClient } from "./ai-client.js";
import { PdfViewer } from "./pdf-viewer.js";
import { buildRetriever, retrieve } from "./rag.js";
import { translateBlocks } from "./translate.js";
import { OVERVIEW_TASKS, ocrMessages, ocrTextToParagraphs, overviewMessages, qaMessages, selectionMessages, visionMessages, wordMessages } from "../core/context.js";
import { buildIndex, searchIndex } from "../core/bm25.js";
import { bilingualMarkdown, translationFilename, vocabCsv } from "../core/export.js";
import { buildDocModel, refreshDocParagraphs, researchParagraphs } from "../core/paragraphs.js";
import { DEFAULT_SETTINGS, PRESET_OPTIONS, isChatReady, isVisionReady, normalizeSettings, parseEngineActive, visionTarget, volcReady, withPreset } from "../core/settings.js";
import { presetById } from "../core/provider.js";
import { hashString } from "../core/text.js";
import { normalizePdfUrl } from "../core/url.js";
import { createRichRenderer } from "../core/math.js";
import { collectPaintedText } from "../core/paint.js";
import { normalizeAnnotation, clientToPdf, pdfToCss, mergeAdjacentRects, summarize, ANNOTATION_COLORS } from "../core/annotations.js";
import { exportAnnotatedPdf } from "../core/pdf-export.js";
import { volcParse } from "../core/volc-parse.js";
import { mergeMarkdownModel } from "../core/md-model.js";
import { sanitizeSvg, htmlSandboxDoc } from "../core/sanitize.js";
import { PAPER_TOOLS, toolLoop } from "../core/tools.js";
import { effectiveKind } from "../core/provider.js";
import { contentId } from "../core/hash.js";
import { FsSync, indexEntry } from "./fs-sync.js";
import { cacheKey } from "./translate.js";
import { getDocument } from "../../vendor/pdfjs/pdf.min.mjs";
import { getFsHandle } from "../core/db.js";
import { addVocab, attachDisk, deleteChat, deleteDoc, flushStore, getAnnotations, getChat, getDoc, getOverviews, getTranslation, listDocs, listOcrByDoc, listTranslationsByDoc, listVocab, findBySource, migrateIdbToDisk, mergeDuplicates, pruneIdb, putAnnotations, putChat, setSource, putDoc, putModel, putOverview, putTranslation, removeVocab, setCurrentDoc, setMode, currentMode } from "./store.js";

const $ = (id) => document.getElementById(id);
const md = window.markdownit({ html: false, linkify: true, breaks: true });
const renderRich = createRichRenderer({ markdown: md, katex: window.katex, sanitizeSvg, htmlSandboxDoc });

const state = {
  settings: normalizeSettings(DEFAULT_SETTINGS),
  client: new AiClient(),
  viewer: null,
  model: null,
  docId: "",
  docTitle: "",
  retriever: null,
  ctx: null,
  lastUnderstand: "",
  qaHistory: [],
  qaBusy: false,
  translating: false,
  cancelTrans: false,
  transBlocks: [],
  outline: [],
  qaAnswerEl: null,
  fs: null,
  fsTimer: null,
  lastMsgs: new WeakMap(),
  lastOpts: new WeakMap(),
  lastText: new WeakMap(),
  autoRounds: new WeakMap(),
  paintMode: false,
  paintHl: [],
  scannedPages: [],
  ocrBusy: false,
  ocrCancel: false,
  cropMode: false,
  scopeOptions: [],
  streams: new WeakMap(),
  controllers: new Set(),
  annotations: [],
  annoMode: "",
  annoColor: ANNOTATION_COLORS.includes(localStorage.getItem("apr:annoColor")) ? localStorage.getItem("apr:annoColor") : ANNOTATION_COLORS[0],
  volcAbort: null,
};

/* ---------------- 基础 UI ---------------- */

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

let toastTimer = null;
function toast(message, ms = 2200) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, ms);
}

function activateTab(name) {
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === name));
  if (name === "settings") fillSettings();
  if (name === "vocab") refreshVocab();
}

function setStatus(node, text, isError = false) {
  node.textContent = text;
  node.classList.toggle("err", isError);
}

function paperMeta() {
  return {
    title: state.model?.title || state.docTitle,
    abstract: state.model?.abstract || "",
    outline: (state.model?.sections || []).map((section) => section.title).slice(0, 14)
  };
}

/* ---------------- 流式渲染 ---------------- */

async function streamInto(container, messages, { onFinish, model, target, baseText = "", auto = false } = {}) {
  state.lastMsgs.set(container, messages);
  state.lastOpts.set(container, { onFinish, model, target, tools: null });
  let truncated = false;
  const previous = state.streams.get(container);
  previous?.abort();
  const controller = new AbortController();
  state.streams.set(container, controller);
  state.controllers.add(controller);

  container.classList.add("streaming");
  container.innerHTML = baseText ? renderRich(baseText) : "";
  if (!auto) state.autoRounds.set(container, 0);
  toggleStopButtons();
  let buffer = "";
  let scheduled = false;
  const paint = () => {
    scheduled = false;
    container.innerHTML = renderRich(baseText + buffer);
    fitAsciiArt(container);
  };

  try {
    const text = await state.client.chat({
      messages,
      model,
      target,
      signal: controller.signal,
      onDelta: (delta) => {
        buffer += delta;
        if (!scheduled) {
          scheduled = true;
          requestAnimationFrame(paint);
        }
      },
      onRestart: () => {
        buffer = "";
        container.textContent = "";
      },
      onMeta: (meta) => { truncated = Boolean(meta.truncated); }
    });
    buffer = text || buffer;
    paint();
    if (truncated) await maybeAutoContinue(container, truncated);
    if (!buffer.trim()) {
      container.innerHTML = `<p class="muted">模型没有返回内容。请检查模型名与 Base URL。</p>`;
      return "";
    }
    state.lastText.set(container, buffer);
    onFinish?.(buffer);
    return buffer;
  } catch (error) {
    if (error?.name === "AbortError") return buffer;
    container.innerHTML = `<p class="answer-error">${escapeHtml(error.message || "请求失败")}</p>`;
    return "";
  } finally {
    container.classList.remove("streaming");
    state.controllers.delete(controller);
    if (state.streams.get(container) === controller) state.streams.delete(container);
    toggleStopButtons();
  }
}

function appendTruncation(container, text) {
  state.lastText.set(container, text);
  container.insertAdjacentHTML("beforeend",
    `<div class="trunc-note">输出达到上限被截断。<button class="link-btn" data-cont="1">继续生成</button>（设置里可调高「最大输出」）</div>`);
}

async function continueGeneration(container, auto = false) {
  const messages = state.lastMsgs.get(container);
  const opts = state.lastOpts.get(container) || {};
  const oldText = state.lastText.get(container) || "";
  if (!messages) return;
  container.querySelector(".trunc-note")?.remove();
  const next = [...messages,
    { role: "assistant", content: oldText },
    { role: "user", content: "上一条回复被长度上限截断。从它最后一个字符处直接接着输出剩余内容：不要重复任何已输出文字，不要重新开头或复述，不要解释，直接续写。" }];
  const merged = {
    ...opts,
    baseText: oldText,   // 原始文本合并后整体重渲染，跨表格/代码块截断也能正确渲染
    auto,
    onFinish: (text) => {
      state.lastText.set(container, oldText + text);
      opts.onFinish?.(oldText + text);
    }
  };
  if (opts.tools) await runRich(container, next, merged);
  else await streamInto(container, next, merged);
}

/** 截断后自动续写（默认开，最多 3 轮）；超限或关闭时才显示手动按钮。 */
async function maybeAutoContinue(container, truncated) {
  if (!truncated) return;
  const rounds = state.autoRounds.get(container) || 0;
  if (state.settings.autoContinue !== false && rounds < 3) {
    state.autoRounds.set(container, rounds + 1);
    container.insertAdjacentHTML("beforeend", `<p class="muted auto-note">输出达上限，自动续写（${rounds + 1}/3）…</p>`);
    await continueGeneration(container, true);
    return;
  }
  appendTruncation(container, state.lastText.get(container) || "");
}

/** 字符画按容器宽度自动缩字号，避免横向滚动。 */
function fitAsciiArt(container) {
  for (const pre of container.querySelectorAll("pre.ascii-art")) {
    pre.style.fontSize = "12px";
    if (pre.scrollWidth > pre.clientWidth + 1) {
      const scale = pre.clientWidth / pre.scrollWidth;
      pre.style.fontSize = `${Math.max(6, Math.floor(12 * scale))}px`;
    }
  }
}

function onStatusSafe(container, status) {
  container.innerHTML = `<p class="muted">${escapeHtml(status)}</p>`;
}

/** 带工具循环的富回答：模型可 read_paper / fetch_url；无工具时退回流式。 */
async function runRich(container, messages, { target, tools, onFinish, baseText = "", auto = false, maxTokens } = {}) {
  state.lastMsgs.set(container, messages);
  state.lastOpts.set(container, { target, tools, onFinish });
  if (!tools) return streamInto(container, messages, { target, onFinish, baseText, auto });
  state.streams.get(container)?.abort();
  const controller = new AbortController();
  state.streams.set(container, controller);
  state.controllers.add(controller);
  container.classList.add("streaming");
  if (!auto) state.autoRounds.set(container, 0);
  toggleStopButtons();
  try {
    let result = await toolLoop({
      client: state.client, messages, tools,
      paperModel: state.model, retriever: state.retriever, target, maxTokens,
      signal: controller.signal,
      onStatus: (status) => { container.innerHTML = (baseText ? renderRich(baseText) : "") + (status ? `<p class="muted">${escapeHtml(status)}</p>` : ""); }
    });
    // 工具被降级（模型不吃 tools+图片）：先无工具看图转写，再带工具以文本查全文
    if (result.toolsDropped && target === "vision" && state.ctx?.image) {
      onStatusSafe(container, "AI 先读图，再查全文…");
      const desc = await state.client.ask(visionMessages({
        action: "interpret", image: state.ctx.image, paper: paperMeta(),
        page: state.ctx.page, section: state.ctx.section, chunks: []
      }), { target: "vision", maxTokens: 2000 });
      const textOnly = messages.map((m) => ({
        ...m,
        content: Array.isArray(m.content)
          ? m.content.map((part) => part.type === "image" ? { type: "text", text: `[框选区域转写]\n${desc}` } : part)
          : m.content
      }));
      result = await toolLoop({
        client: state.client, messages: textOnly, tools,
        paperModel: state.model, retriever: state.retriever, target, maxTokens,
        signal: controller.signal,
        onStatus: (status) => { container.innerHTML = (baseText ? renderRich(baseText) : "") + (status ? `<p class="muted">${escapeHtml(status)}</p>` : ""); }
      });
    }
    const text = result.text;
    container.innerHTML = renderRich(baseText + text) || `<p class="muted">模型没有返回内容。</p>`;
    fitAsciiArt(container);
    state.lastText.set(container, baseText + text);
    if (result.truncated) await maybeAutoContinue(container, true);
    onFinish?.(text);
    return text;
  } catch (error) {
    if (error?.name === "AbortError") return "";
    container.innerHTML = `<p class="answer-error">${escapeHtml(error.message)}</p>`;
    return "";
  } finally {
    container.classList.remove("streaming");
    if (state.streams.get(container) === controller) state.streams.delete(container);
    toggleStopButtons();
  }
}

function toolsFor(target) {
  const kind = target === "vision"
    ? (visionTarget(state.settings)?.kind || "openai")
    : effectiveKind(state.settings.kind, state.settings.baseUrl);
  return kind === "openai" ? PAPER_TOOLS : null;
}

/** 中断所有在途生成（换论文/重置时用，避免旧答案串到新论文）。 */
function abortAllStreams() {
  for (const controller of state.controllers) {
    try { controller.abort(); } catch { /* ignore */ }
  }
  state.controllers.clear();
  state.streams = new WeakMap();
  state.qaAnswerEl = null;
  toggleStopButtons();
}

/** 哪个容器正在流式生成，就亮哪个「停止」。 */
function toggleStopButtons() {
  const busy = (el) => Boolean(el && state.streams.get(el));
  $("stopUnderstand").hidden = !busy($("understandAnswer"));
  $("stopFull").hidden = !busy($("fullOutput"));
  $("stopQa").hidden = !busy(state.qaAnswerEl);
  $("qaSubmit").hidden = busy(state.qaAnswerEl);
}

function bindRegen() {
  $("regenVision").addEventListener("click", () => askVision(state.ctx?.action || "interpret", true));
}

function bindContinue() {
  document.addEventListener("click", (event) => {
    const regen = event.target.closest("[data-regen]");
    if (regen) {
      askVision(state.ctx?.action || "interpret", true);
      return;
    }
    const button = event.target.closest("[data-cont]");
    if (!button) return;
    const container = button.closest(".answer");
    if (container) continueGeneration(container);
  });
}

function bindStop() {
  $("stopUnderstand").addEventListener("click", () => state.streams.get($("understandAnswer"))?.abort());
  $("stopFull").addEventListener("click", () => state.streams.get($("fullOutput"))?.abort());
  $("stopQa").addEventListener("click", () => state.streams.get(state.qaAnswerEl)?.abort());
}

/* ---------------- 设置 ---------------- */

async function loadSettings() {
  const stored = await chrome.storage.local.get("settings");
  state.settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...(stored.settings || {}) });
  fillSettings();
}

function fillSettings() {
  const settings = state.settings;
  $("versionLine").textContent = `扩展版本 ${chrome.runtime.getManifest().version}（若与仓库最新不符，请在 chrome://extensions 点刷新）`;
  const preset = $("presetSelect");
  if (!preset.options.length) {
    for (const option of PRESET_OPTIONS) {
      const node = document.createElement("option");
      node.value = option.id;
      node.textContent = option.label;
      preset.append(node);
    }
  }
  preset.value = settings.presetId || "openai";
  $("kindSelect").value = settings.kind;
  $("baseUrlInput").value = settings.baseUrl;
  $("apiKeyInput").value = settings.apiKey;
  $("modelInput").value = settings.model;
  $("visionModelInput").value = settings.visionModel;
  $("chatCanSee").checked = settings.chatCanSee === true;
  $("visionLearnStatus").textContent = settings.chatCanSee
    ? "已确认：聊天模型支持识图，OCR / 框选直接用聊天模型。"
    : settings.chatVisionFailed
      ? "已探测：聊天模型不支持识图，OCR / 框选自动使用视觉模型。"
      : "默认自动：视觉请求先让聊天模型试，发现不会识图自动改用视觉模型，并记住结论。";
  $("visionKindSelect").value = settings.visionKind || "";
  $("visionBaseUrlInput").value = settings.visionBaseUrl;
  $("visionApiKeyInput").value = settings.visionApiKey;
  $("fsAuto").checked = settings.fsAuto !== false;
  $("fsIncludePdf").checked = settings.fsIncludePdf === true;
  $("fsPrimary").checked = settings.fsPrimary === true;
  $("idbKeepInput").value = String(settings.idbKeep || 30);
  $("temperatureInput").value = String(settings.temperature);
  $("maxTokensInput").value = String(settings.maxTokens);
  $("autoContinue").checked = settings.autoContinue !== false;
  $("parseEngine").value = settings.parseEngine || "auto";
  $("volcApiKey").value = settings.volcApiKey || "";
  $("volcBaseUrl").value = settings.volcBaseUrl || "";
  $("volcCacheState").textContent = state.volcCached
    ? "当前论文已缓存火山解析结果，重开将直接复用。"
    : "当前论文尚未缓存火山解析结果。";
  $("autoOpenPdf").checked = settings.autoOpenPdf === true;
  $("targetLangSelect").value = settings.targetLang;
  $("embedEnabled").checked = settings.embedEnabled;
  $("embedModeSelect").value = settings.embedMode;
  $("embedBaseUrlInput").value = settings.embedBaseUrl;
  $("embedApiKeyInput").value = settings.embedApiKey;
  $("embedModelInput").value = settings.embedModel;
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveSettings({ silent: true }).catch(() => {}), 400);
}

async function saveSettings({ silent = false } = {}) {
  const settings = normalizeSettings({
    ...state.settings,
    presetId: $("presetSelect").value,
    kind: $("kindSelect").value,
    baseUrl: $("baseUrlInput").value,
    apiKey: $("apiKeyInput").value,
    model: $("modelInput").value,
    visionModel: $("visionModelInput").value,
    chatCanSee: $("chatCanSee").checked,
    chatVisionFailed: $("chatCanSee").checked ? false : state.settings.chatVisionFailed,
    visionKind: $("visionKindSelect").value,
    visionBaseUrl: $("visionBaseUrlInput").value,
    visionApiKey: $("visionApiKeyInput").value,
    fsAuto: $("fsAuto").checked,
    fsIncludePdf: $("fsIncludePdf").checked,
    fsPrimary: $("fsPrimary").checked,
    idbKeep: Number($("idbKeepInput").value),
    temperature: Number($("temperatureInput").value),
    maxTokens: Number($("maxTokensInput").value),
    autoContinue: $("autoContinue").checked,
    parseEngine: $("parseEngine").value,
    volcApiKey: $("volcApiKey").value,
    volcBaseUrl: $("volcBaseUrl").value,
    autoOpenPdf: $("autoOpenPdf").checked,
    targetLang: $("targetLangSelect").value,
    embedEnabled: $("embedEnabled").checked,
    embedMode: $("embedModeSelect").value,
    embedBaseUrl: $("embedBaseUrlInput").value,
    embedApiKey: $("embedApiKeyInput").value,
    embedModel: $("embedModelInput").value
  });
  state.settings = settings;
  await chrome.storage.local.set({ settings });
  if (!silent) setStatus($("settingsStatus"), "已保存");
  else setStatus($("settingsStatus"), "已自动保存（新标签页继承）");
  return settings;
}

function requireModel() {
  if (isChatReady(state.settings)) return true;
  activateTab("settings");
  setStatus($("settingsStatus"), "先在设置里填写 Base URL、API Key 和模型名。", true);
  toast("还没有配置模型");
  return false;
}

async function bindSettings() {
  $("presetSelect").addEventListener("change", (event) => {
    const preset = presetById(event.target.value);
    $("kindSelect").value = preset.kind;
    $("baseUrlInput").value = preset.baseUrl;
    if (!$("modelInput").value || !$("modelInput").value.includes(":")) $("modelInput").value = preset.model;
    scheduleSave();
  });

  $("settingsForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await saveSettings();
    toast("设置已保存");
  });
  // 改动即自动保存：新标签页/重开浏览器都继承最新配置
  $("settingsForm").addEventListener("input", scheduleSave);
  $("settingsForm").addEventListener("change", scheduleSave);

  $("chatCanSee").addEventListener("change", (event) => {
    state.settings.chatCanSee = event.target.checked;
    if (event.target.checked) state.settings.chatVisionFailed = false;
    scheduleSave();
  });
  $("visionReprobe").addEventListener("click", async () => {
    state.settings.chatCanSee = false;
    state.settings.chatVisionFailed = false;
    $("chatCanSee").checked = false;
    await saveSettings();
    fillSettings();
    toast("已清除探测结论，下次视觉请求会重新探测");
  });

  $("embedPreset").addEventListener("click", () => {
    $("embedEnabled").checked = true;
    $("embedModeSelect").value = "ark-multimodal";
    $("embedBaseUrlInput").value = "https://ark.cn-beijing.volces.com/api/v3";
    $("embedModelInput").value = "doubao-embedding-vision-251215";
    toast("已填入 Ark 配置，还需要粘贴 API Key");
  });

  $("testConnection").addEventListener("click", async () => {
    const status = $("settingsStatus");
    setStatus(status, "测试中…");
    await saveSettings();
    if (!isChatReady(state.settings)) return setStatus(status, "配置不完整", true);
    const started = performance.now();
    try {
      const answer = await state.client.ask([{ role: "user", content: "只回复 ok，两个字母。" }], { maxTokens: 8, temperature: 0 });
      setStatus(status, `连接正常（${Math.round(performance.now() - started)} ms）：${String(answer).trim().slice(0, 40)}`);
    } catch (error) {
      setStatus(status, `连接失败：${error.message}`, true);
    }
  });
}

/* ---------------- 打开论文 ---------------- */

function showDocument(on) {
  $("emptyState").hidden = on;
  $("pages").hidden = !on;
  $("pageNav").hidden = !on;
  $("zoomBox").hidden = !on;
}

async function openFile(file) {
  if (!file) return;
  if (file.size > 80 * 1024 * 1024) {
    toast("PDF 超过 80MB，暂不支持");
    return;
  }
  const bytes = await file.arrayBuffer();
  await openBytes(bytes, { fileName: file.name });
}

async function openBytes(bytes, { docId = "", fileName = "", persist = true, source = "" } = {}) {
  state.docId = docId || await contentId(bytes);
  state.docSource = source || "";
  state.docTitle = fileName || "未命名论文";
  $("docTitle").textContent = "解析中…";
  showDocument(true);
  $("pages").innerHTML = "";
  try {
    let model = await state.viewer.open(bytes, { fileName });
    if (!model) return;
    resetPanels();
    state.model = model;
    state.docTitle = model.title || fileName;
    $("docTitle").textContent = state.docTitle;
    $("docTitle").title = state.docTitle;
    // 历史/最近关闭标签/标签页标题显示论文名，而不是扩展名
    document.title = `${state.docTitle} · AI 论文阅读助手`;
    if (parseEngineActive(state.settings)) {
      model = await enhanceWithVolc(bytes, model);
    }
    state.model = model;
    state.retriever = buildRetriever(model);
    setCurrentDoc(state.docId);
    putModel(state.docId, model).catch(() => {});
    setPageIndicator(1, model.pages.length);
    loadOutline(state.docId);
    restoreChat(state.docId);
    state.scannedPages = model.pages
      .filter((page) => (page.paragraphs || []).reduce((sum, p) => sum + (p.text?.length || 0), 0) < 20)
      .map((page) => page.page);
    $("cropBtn").hidden = false;
    $("paintBtn").hidden = false;
    $("annoTools").hidden = false;
    restoreAnnotations(state.docId);
    populateScope();
    updateOcrBanner();
    await restoreOcrCache();
    if (persist) {
      try {
        await putDoc({
          id: state.docId,
          title: state.docTitle,
          fileName,
          pageCount: model.pages.length,
          createdAt: Date.now(),
          source: state.docSource || "",
          bytes
        });
        await refreshRecent();
        if (currentMode() === "idb") pruneIdb(state.settings.idbKeep || 30).catch(() => {});
        scheduleSync();
      } catch (error) {
        console.warn("保存论文失败", error);
        toast("原文未能存入本地库（空间不足？），本次仍可阅读");
      }
    }
    if (!isChatReady(state.settings)) {
      toast("已打开论文。要使用 AI 功能，先在「设置」里配置模型。", 3600);
    }
  } catch (error) {
    console.error(error);
    showDocument(false);
    $("docTitle").textContent = "未打开论文";
    document.title = "AI 论文阅读助手";
    toast(`打开失败：${error.message}`);
  }
}

function resetPanels() {
  abortAllStreams();
  try { state.volcAbort?.abort(); } catch { /* ignore */ }
  state.qaBusy = false;
  state.translating = false;
  state.cancelTrans = false;
  $("cancelTrans").hidden = true;
  $("ctxCard").hidden = true;
  $("ctxEmpty").hidden = false;
  $("understandAnswer").textContent = "";
  $("followupForm").hidden = true;
  state.ctx = null;
  state.lastUnderstand = "";
  state.qaHistory = [];
  $("qaMessages").innerHTML = `<div class="empty-hint small"><p>围绕整篇论文提问。开启「检索原文」时，会先找出相关段落，再带页码引用回答。</p></div>`;
  $("qaCitations").hidden = true;
  $("qaCitations").innerHTML = "";
  $("fullOutput").textContent = "";
  $("transList").innerHTML = "";
  $("exportRow").hidden = true;
  $("transProgress").hidden = true;
  $("tocDrawer").hidden = true;
  $("tocBtn").hidden = true;
  $("noTextBanner").hidden = true;
  $("cropBtn").hidden = true;
  $("paintBtn").hidden = true;
  $("annoTools").hidden = true;
  $("annoOverlay").hidden = true;
  state.annoMode = "";
  state.annotations = [];
  clearPaint();
  $("ctxThumb").hidden = true;
  exitCrop();
  state.scannedPages = [];
  state.ocrBusy = false;
  state.ocrCancel = false;
  state.scopeOptions = [];
  $("scopeSelect").innerHTML = `<option value="all">全文</option>`;
  $("scopePages").hidden = true;
  document.querySelectorAll(".ocr-block").forEach((node) => node.remove());
  $("tocList").innerHTML = "";
  state.outline = [];
  state.transBlocks = [];
}

async function refreshRecent() {
  const docs = await listDocs().catch(() => []);
  const box = $("recentBox");
  const list = $("recentList");
  list.innerHTML = "";
  if (!docs.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  for (const doc of docs.slice(0, 6)) {
    const row = document.createElement("div");
    row.className = "recent-item";
    row.innerHTML = `<span class="r-title">${escapeHtml(doc.title || doc.fileName || "未命名")}</span>
      <span class="muted small">${doc.pageCount || "?"} 页</span>
      <button class="r-del" title="删除">✕</button>`;
    row.addEventListener("click", (event) => {
      if (event.target.closest(".r-del")) return;
      loadRecent(doc.id);
    });
    row.querySelector(".r-del").addEventListener("click", async (event) => {
      event.stopPropagation();
      await deleteDoc(doc.id);
      refreshRecent();
    });
    list.append(row);
  }
}

async function loadRecent(id) {
  const doc = await getDoc(id);
  if (!doc?.bytes) {
    toast("这份论文的原文缓存已丢失，请重新打开文件");
    return;
  }
  await openBytes(doc.bytes, { docId: id, fileName: doc.fileName || `${doc.title}.pdf`, persist: false });
}

async function openUrl(raw) {
  let url;
  try {
    url = normalizePdfUrl(raw);
  } catch {
    toast("链接格式不对");
    return;
  }
  const cachedId = await findBySource(url).catch(() => null);
  if (cachedId) {
    const cachedDoc = await getDoc(cachedId).catch(() => null);
    if (cachedDoc?.bytes) {
      toast("命中 D 盘/本地缓存，免下载打开");
      setSource(cachedId, url).catch(() => {});
      await loadRecent(cachedId);
      return;
    }
  }
  toast("正在下载 PDF…", 4000);
  $("docTitle").textContent = "下载中…";
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const head = new TextDecoder().decode(new Uint8Array(bytes.slice(0, 5)));
    if (!head.startsWith("%PDF")) throw new Error("返回内容不是 PDF（可能需要登录或该站禁止抓取）");
    const fileName = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "paper.pdf");
    await openBytes(bytes, { fileName: fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`, source: url });
  } catch (error) {
    $("docTitle").textContent = "未打开论文";
    toast(`下载失败：${error.message}`, 4200);
  }
}


/* ---------------- 理解：词 / 选区 ---------------- */

function showContextCard({ kind, title, page, section, sentence }) {
  $("regenVision").hidden = kind !== "vision";
  $("ctxThumb").hidden = true;
  $("ctxCard").hidden = false;
  $("ctxEmpty").hidden = true;
  $("ctxKind").textContent = kind === "word" ? "词" : kind === "vision" ? "截图" : kind === "paint" ? "涂抹" : "选区";
  $("ctxLoc").textContent = `第 ${page} 页${section ? ` · ${section}` : ""}`;
  $("ctxTitle").textContent = title;
  $("ctxSentence").textContent = sentence || "";
  $("ctxSentence").hidden = !sentence;
}

function setChips(items) {
  const box = $("ctxActions");
  box.innerHTML = "";
  for (const item of items) {
    const button = document.createElement("button");
    button.className = "chip";
    button.type = "button";
    button.textContent = item.label;
    if (item.title) button.title = item.title;
    button.dataset.action = item.action || "";
    button.addEventListener("click", item.onClick);
    box.append(button);
  }
}

function runWord(payload) {
  state.ctx = { kind: "word", ...payload };
  activateTab("understand");
  showContextCard({ kind: "word", title: payload.word, page: payload.page, section: payload.section, sentence: payload.sentence });
  setChips([
    { label: "换种解释", onClick: () => askWord("请换一个角度解释，先给反直觉的一点，再给定义。") },
    { label: "更多例句", onClick: () => askWord("再给两个论文语境下的英文例句，并翻译成中文。") },
    { label: "保存生词", onClick: saveWord },
    { label: "追问", onClick: () => focusFollowup() }
  ]);
  $("followupForm").hidden = false;
  if (!isChatReady(state.settings)) return showModelHint($("understandAnswer"));
  askWord("");
}

function askWord(extra) {
  const ctx = state.ctx;
  if (!ctx || !isChatReady(state.settings)) return showModelHint($("understandAnswer"));
  if (!ctx) return;
  const messages = wordMessages({
    word: ctx.word,
    sentence: ctx.sentence,
    paragraph: ctx.paragraph,
    section: ctx.section,
    page: ctx.page,
    paper: paperMeta(),
    prevParagraph: neighborParagraph(ctx.paragraph, -1),
    nextParagraph: neighborParagraph(ctx.paragraph, 1)
  });
  if (extra) {
    messages[messages.length - 1].content += `\n\n额外要求：${extra}`;
  }
  streamInto($("understandAnswer"), messages, { onFinish: (text) => { state.lastUnderstand = text; } });
}

function runSelection(action, payload) {
  state.ctx = { kind: payload.kind || "selection", action, ...payload };
  hideToolbar();
  activateTab("understand");
  const isPaint = payload.kind === "paint";
  const title = isPaint ? "涂抹翻译" : (payload.text.length > 60 ? `${payload.text.slice(0, 60)}…` : payload.text);
  showContextCard({ kind: payload.kind || "selection", title, page: payload.page, section: payload.section, sentence: isPaint ? "" : payload.paragraph?.slice(0, 220) });
  if (isPaint) {
    setChips([]);
    $("followupForm").hidden = true;
  } else {
    setChips([
      { label: "翻译", onClick: () => askSelection("translate") },
      { label: "解释", onClick: () => askSelection("explain") },
      { label: "大白话", onClick: () => askSelection("simplify") },
      { label: "拆公式", onClick: () => askSelection("formula") },
      { label: "审稿视角", onClick: () => askSelection("critique") },
      { label: "追问", onClick: () => focusFollowup() }
    ]);
    $("followupForm").hidden = false;
  }
  if (action === "followup") {
    // 选区工具条「追问」：不立即请求，先把文段设为上下文并聚焦追问输入
    focusFollowup();
    return;
  }
  if (!isChatReady(state.settings)) return showModelHint($("understandAnswer"));
  askSelection(action);
}

function askSelection(action) {
  const ctx = state.ctx;
  if (!ctx || !isChatReady(state.settings)) return showModelHint($("understandAnswer"));
  if (!ctx) return;
  state.ctx.action = action;
  document.querySelectorAll("#ctxActions .chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.action === action));
  const messages = selectionMessages({
    action,
    text: ctx.text,
    paper: paperMeta(),
    page: ctx.page,
    section: ctx.section,
    paragraph: ctx.paragraph,
    pure: ctx.kind === "paint" && action === "translate"
  });
  const target = $("understandAnswer");
  streamInto(target, messages, { onFinish: async (text) => {
    state.lastUnderstand = text;
    // 纯英文视为失败：强制中文重试一次（缩写/模型名易触发）
    if (ctx.kind === "paint" && text && !/[\u3400-\u9fff]/.test(text)) {
      const retry = [...messages, { role: "user", content: "上面输出没有汉字。必须输出中文译文，允许保留缩写但必须附中文说明。" }];
      await streamInto(target, retry, { onFinish: (t2) => { state.lastUnderstand = t2 || text; } });
    }
  } });
}

function showModelHint(container) {
  container.innerHTML = `<p class="muted">已经取到内容。要生成解释，先在「<a href="#" id="hintSettings">设置</a>」里配置模型；OCR/框选会自动探测聊天模型识图能力，不会识图时用视觉模型。</p>`;
  container.querySelector("#hintSettings")?.addEventListener("click", (event) => {
    event.preventDefault();
    activateTab("settings");
  });
}

function neighborParagraph(text, offset) {
  const paragraphs = state.model?.paragraphs || [];
  const index = paragraphs.findIndex((paragraph) => paragraph.text === text);
  if (index < 0) return "";
  return paragraphs[index + offset]?.text || "";
}

async function saveWord() {
  const ctx = state.ctx;
  if (!ctx || ctx.kind !== "word") return;
  await addVocab({
    word: ctx.word,
    // 流式还没结束时 lastUnderstand 为空，退回取当前已渲染文本
    meaning: (state.lastUnderstand || $("understandAnswer").textContent || "").slice(0, 400),
    context: ctx.sentence || ctx.paragraph?.slice(0, 500) || "",
    page: ctx.page,
    title: state.docTitle
  });
  toast("已加入生词本");
  if (document.querySelector('.tab[data-tab="vocab"]').classList.contains("active")) refreshVocab();
  scheduleSync();
}

function focusFollowup() {
  const input = $("followupInput");
  input.focus();
}

function bindFollowup() {
  $("followupForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const question = $("followupInput").value.trim();
    if (!question || !state.ctx) return;
    $("followupInput").value = "";
    const ctx = state.ctx;
    if (ctx.kind === "vision" && ctx.image) {
      activateTab("qa");
      askQuestionWithImage(question, ctx);
      return;
    }
    const excerpt = (ctx.kind === "word" ? ctx.sentence : ctx.text) || "";
    const prefix = `关于第 ${ctx.page} 页${ctx.section ? `「${ctx.section}」` : ""}的内容：\n"""\n${excerpt.slice(0, 900)}\n"""`;
    activateTab("qa");
    askQuestion(question, `${prefix}\n\n${question}`, { quote: { text: excerpt.slice(0, 900), page: ctx.page, section: ctx.section || "" } });
  });
}

/* ---------------- 问答 ---------------- */

function quoteHtml(quote) {
  if (!quote?.text) return "";
  const meta = `引用 · 第 ${quote.page || "?"} 页${quote.section ? ` · ${escapeHtml(quote.section)}` : ""}`;
  return `<div class="qa-quote"><div class="qa-quote-head">${meta}</div><div class="qa-quote-text">${escapeHtml(quote.text)}</div></div>`;
}

function renderQaTurn(question, quote = null) {
  const turn = document.createElement("div");
  turn.className = "qa-turn";
  turn.innerHTML = `${quoteHtml(quote)}<div class="qa-q">${escapeHtml(question)}</div><div class="qa-a"><div class="answer streaming"></div></div>`;
  $("qaMessages").append(turn);
  $("qaMessages").scrollTop = $("qaMessages").scrollHeight;
  return turn.querySelector(".answer");
}

async function askQuestion(question, modelQuestion = question, { quote = null } = {}) {
  if (!requireModel()) return;
  if (state.qaBusy) {
    toast("上一个问题还在回答中");
    return;
  }
  state.qaBusy = true;
  $("qaMessages").querySelector(".empty-hint")?.remove();
  const answerEl = renderQaTurn(question, quote);
  state.qaAnswerEl = answerEl;
  const citations = $("qaCitations");
  citations.hidden = true;
  citations.innerHTML = "";

  let chunks = [];
  try {
    if ($("ragToggle").checked && state.retriever) {
      citations.hidden = false;
      citations.textContent = "检索原文…";
      chunks = await retrieve({
        question: modelQuestion,
        retriever: state.retriever,
        docId: state.docId,
        settings: state.settings,
        client: state.client,
        onStatus: (text) => { citations.textContent = text || ""; }
      });
      renderCitations(chunks);
    }
    const answer = await runRich(answerEl, qaMessages({
      question: modelQuestion,
      paper: paperMeta(),
      chunks,
      history: state.qaHistory
    }), { tools: toolsFor() });
    if (answer) {
      state.qaHistory.push({ question, answer, chunks, quote });
      persistChat();
    }
    $("qaMessages").scrollTop = $("qaMessages").scrollHeight;
  } catch (error) {
    answerEl.innerHTML = `<p class="answer-error">${escapeHtml(error.message)}</p>`;
  } finally {
    state.qaBusy = false;
    state.qaAnswerEl = null;
    toggleStopButtons();
  }
}

function persistChat() {
  if (!state.docId) return;
  // 引用只留页码/章节/短文本，别把整段原文重复塞进历史
  const turns = state.qaHistory.slice(-30).map((turn) => ({
    question: turn.question,
    answer: turn.answer,
    quote: turn.quote ? { text: turn.quote.text, page: turn.quote.page, section: turn.quote.section || "" } : null,
    chunks: (turn.chunks || []).map((chunk) => ({ page: chunk.page, pageEnd: chunk.pageEnd, section: chunk.section, text: chunk.text }))
  }));
  putChat(state.docId, turns).catch((error) => console.warn("保存问答历史失败", error));
  scheduleSync();
}

async function restoreChat(docId) {
  const turns = await getChat(docId).catch(() => []);
  if (docId !== state.docId || !turns.length) return;
  state.qaHistory = turns;
  const box = $("qaMessages");
  box.innerHTML = "";
  for (const turn of turns) {
    const node = document.createElement("div");
    node.className = "qa-turn";
    node.innerHTML = `${quoteHtml(turn.quote)}<div class="qa-q">${escapeHtml(turn.question)}${turn.image ? `<img class="qa-thumb" src="${turn.image}" alt="框选图">` : ""}</div><div class="qa-a"><div class="answer">${renderRich(turn.answer || "")}</div></div>`;
    box.append(node);
  }
  box.scrollTop = box.scrollHeight;
}

async function askQuestionWithImage(question, ctx) {
  if (!requireModel()) return;
  if (state.qaBusy) return toast("上一个问题还在回答中");
  state.qaBusy = true;
  $("qaMessages").querySelector(".empty-hint")?.remove();
  const turn = document.createElement("div");
  turn.className = "qa-turn";
  turn.innerHTML = `<div class="qa-q">${escapeHtml(question)}<img class="qa-thumb" src="${ctx.dataUrl || ""}" alt="框选图"></div><div class="qa-a"><div class="answer streaming"></div></div>`;
  $("qaMessages").append(turn);
  const answerEl = turn.querySelector(".answer");
  state.qaAnswerEl = answerEl;
  const chunks = state.retriever ? await retrieve({
    question, retriever: state.retriever, docId: state.docId, settings: state.settings, client: state.client, onStatus: () => {}
  }).catch(() => []) : [];
  const messages = qaMessages({ question, paper: paperMeta(), chunks, history: state.qaHistory });
  const last = messages[messages.length - 1];
  last.content = [
    { type: "text", text: typeof last.content === "string" ? last.content : "" },
    { type: "image", mime: ctx.image.mime, base64: ctx.image.base64 }
  ];
  try {
    const answer = await runRich(answerEl, messages, { tools: toolsFor("vision"), target: "vision" });
    if (answer) {
      state.qaHistory.push({ question, answer, chunks, image: ctx.dataUrl || "" });
      persistChat();
    }
  } catch (error) {
    answerEl.innerHTML = `<p class="answer-error">${escapeHtml(error.message)}</p>`;
  } finally {
    state.qaBusy = false;
    state.qaAnswerEl = null;
    toggleStopButtons();
  }
}

function renderCitations(chunks) {
  const box = $("qaCitations");
  box.innerHTML = "";
  if (!chunks.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const label = document.createElement("span");
  label.className = "muted small";
  label.textContent = "引用：";
  box.append(label);
  for (const chunk of chunks) {
    const chip = document.createElement("button");
    chip.className = "citation";
    chip.type = "button";
    chip.textContent = `p.${chunk.page}${chunk.section ? ` · ${chunk.section.slice(0, 18)}` : ""}`;
    chip.title = chunk.text.slice(0, 220);
    chip.addEventListener("click", () => state.viewer.goToPage(chunk.page));
    box.append(chip);
  }
}

function bindQa() {
  $("qaForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const question = $("qaInput").value.trim();
    if (!question) return;
    $("qaInput").value = "";
    askQuestion(question);
  });
  $("qaInput").addEventListener("keydown", (event) => {
    // Enter 发送；Shift+Enter 换行；输入法组词中的 Enter 不触发
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $("qaForm").requestSubmit();
    }
  });
  $("qaClear").addEventListener("click", () => {
    state.qaHistory = [];
    if (state.docId) deleteChat(state.docId).catch(() => {});
    $("qaMessages").innerHTML = `<div class="empty-hint small"><p>已清空。继续提问吧。</p></div>`;
    $("qaCitations").hidden = true;
  });
}

/* ---------------- 全文 ---------------- */

function bindFull() {
  document.querySelectorAll(".task").forEach((button) => {
    button.addEventListener("click", () => {
      const task = button.dataset.task;
      if (task === "translate") return runTranslate();
      runOverview(task, button);
    });
  });

  $("cancelTrans").addEventListener("click", () => {
    if (!state.translating) return;
    state.cancelTrans = true;
    $("transStatus").textContent = "正在停止…";
  });

  $("exportBilingual").addEventListener("click", () => exportMarkdown("bilingual"));
  $("exportZh").addEventListener("click", () => exportMarkdown("zh"));
}

async function runOverview(task, button) {
  if (!requireModel() || !state.model) {
    if (!state.model) toast("先打开一篇论文");
    return;
  }
  const spec = OVERVIEW_TASKS[task];
  if (!spec) return;
  activateTab("full");
  document.querySelectorAll(".task").forEach((node) => node.classList.toggle("running", node === button));
  $("fullOutput").textContent = "";
  $("transList").innerHTML = "";
  $("exportRow").hidden = true;
  const chunks = searchIndex(buildIndex(state.retriever?.chunks || []), spec.query, { limit: 8 });
  await streamInto($("fullOutput"), overviewMessages({ task, paper: paperMeta(), chunks }), {
    onFinish: (text) => {
      putOverview(state.docId, task, text).then(scheduleSync).catch(() => {});
    }
  });
  document.querySelectorAll(".task").forEach((node) => node.classList.remove("running"));
}

async function runTranslate() {
  if (!requireModel() || !state.model) {
    if (!state.model) toast("先打开一篇论文");
    return;
  }
  if (state.translating) {
    toast("全文翻译正在进行");
    return;
  }
  activateTab("full");
  state.translating = true;
  state.cancelTrans = false;
  $("exportRow").hidden = true;
  $("fullOutput").textContent = "";
  $("transList").innerHTML = "";
  $("transProgress").hidden = false;
  $("cancelTrans").hidden = false;
  $("transBar").style.width = "0%";
  $("transStatus").textContent = "准备段落…";

  const scope = scopeRange();
  const blocks = researchParagraphs(state.model.paragraphs)
    .filter((paragraph) => !paragraph.heading && paragraph.text.length > 20)
    .filter((paragraph) => paragraph.page >= scope.from && paragraph.page <= scope.to)
    .map((paragraph) => ({ page: paragraph.page, section: paragraph.section || "", text: paragraph.text }));

  if (!blocks.length) {
    toast(`「${scope.label}」范围内没有可翻译的正文段落`);
    state.translating = false;
    $("transProgress").hidden = true;
    return;
  }
  $("transStatus").textContent = `范围：${scope.label}`;

  try {
    const result = await translateBlocks({
      blocks,
      docId: state.docId,
      settings: state.settings,
      client: state.client,
      isCancelled: () => state.cancelTrans,
      onProgress: (done, total, label) => {
        $("transBar").style.width = `${Math.round((done / total) * 100)}%`;
        $("transStatus").textContent = `${label} ${done} / ${total}`;
      },
      onPartial: (partial) => {
        state.transBlocks = partial;
        renderTranslation(partial);
        scheduleSync();
      }
    });
    state.transBlocks = result.blocks;
    renderTranslation(result.blocks);
    $("transBar").style.width = `${Math.round((result.done / result.total) * 100)}%`;
    $("transStatus").textContent = result.cancelled
      ? `已停止：完成 ${result.done} / ${result.total} 段`
      : `完成 ${result.done} / ${result.total} 段`;
    $("exportRow").hidden = result.done === 0;
    $("cancelTrans").hidden = true;
    scheduleSync();
  } catch (error) {
    $("transStatus").textContent = `翻译失败：${error.message}`;
  } finally {
    state.translating = false;
  }
}

function renderTranslation(blocks) {
  const list = $("transList");
  list.innerHTML = "";
  let lastPage = null;
  for (const block of blocks) {
    if (block.page !== lastPage) {
      const page = document.createElement("div");
      page.className = "trans-page";
      page.textContent = `第 ${block.page} 页`;
      list.append(page);
      lastPage = block.page;
    }
    const item = document.createElement("div");
    item.className = "trans-block";
    item.innerHTML = `<div class="trans-src">${escapeHtml(block.text.slice(0, 400))}</div><div class="trans-dst">${escapeHtml(block.translation)}</div>`;
    list.append(item);
  }
}

function exportMarkdown(mode) {
  if (!state.transBlocks.length) return toast("还没有译文");
  const text = bilingualMarkdown({ title: state.docTitle, blocks: state.transBlocks, mode });
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = translationFilename(state.docTitle, mode);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------------- 选区工具条 ---------------- */

let toolbarPayload = null;

function showToolbar(payload) {
  toolbarPayload = payload;
  const bar = $("selToolbar");
  bar.hidden = false;
  const width = bar.offsetWidth || 260;
  const left = Math.min(Math.max(8, payload.rect.left), window.innerWidth - width - 8);
  let top = payload.rect.bottom + 8;
  if (top + 40 > window.innerHeight) top = Math.max(8, payload.rect.top - 42);
  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
}

function hideToolbar() {
  $("selToolbar").hidden = true;
}

function bindToolbar() {
  $("selToolbar").addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) {
      hideToolbar();
      return;
    }
    const button = event.target.closest("button[data-action]");
    if (!button) {
      // 点浮条空白处也收起，避免挡住正文
      hideToolbar();
      return;
    }
    if (!toolbarPayload) return;
    runSelection(button.dataset.action, toolbarPayload);
  });
  // pointerdown 比 mousedown 更早、也覆盖触控板轻点；点正文空白处立即收起。
  document.addEventListener("pointerdown", (event) => {
    if ($("selToolbar").hidden || $("selToolbar").contains(event.target)) return;
    hideToolbar();
  }, true);
  window.addEventListener("scroll", hideToolbar, { passive: true, capture: true });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideToolbar();
  });
}

/* ---------------- 布局 / 拆分 ---------------- */

async function loadOutline(docToken) {
  const outline = await state.viewer.getOutline();
  if (docToken !== state.docId) return;
  state.outline = outline;
  const button = $("tocBtn");
  const list = $("tocList");
  list.innerHTML = "";
  if (!outline.length) {
    button.hidden = true;
    $("tocDrawer").hidden = true;
    return;
  }
  button.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const item of outline) {
    if (!item.title) continue;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "toc-item";
    row.style.paddingLeft = `${8 + Math.min(item.depth || 0, 4) * 14}px`;
    const title = document.createElement("span");
    title.className = "toc-title";
    title.textContent = item.title;
    const page = document.createElement("span");
    page.className = "toc-page";
    page.textContent = item.page ? `p.${item.page}` : "";
    row.append(title, page);
    if (item.page) {
      row.dataset.page = String(item.page);
      row.addEventListener("click", () => {
        state.viewer.goToPage(item.page);
        highlightToc(item.page);
      });
    } else {
      row.disabled = true;
    }
    fragment.append(row);
  }
  list.append(fragment);
}

function highlightToc(page) {
  for (const item of $("tocList").querySelectorAll(".toc-item")) {
    item.classList.toggle("active", item.dataset.page === String(page));
  }
}

function bindToc() {
  $("tocBtn").addEventListener("click", () => {
    const drawer = $("tocDrawer");
    drawer.hidden = !drawer.hidden;
  });
  $("tocClose").addEventListener("click", () => { $("tocDrawer").hidden = true; });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") $("tocDrawer").hidden = true;
  });
}

async function refreshVocab() {
  const items = await listVocab().catch(() => []);
  $("vocabCount").textContent = `${items.length} 条`;
  const list = $("vocabList");
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = `<div class="empty-hint small"><p>双击取词后点「保存生词」，词条会出现在这里。</p></div>`;
    return;
  }
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "vocab-card";
    const meaning = String(item.meaning || "").slice(0, 200);
    card.innerHTML = `<div class="vocab-head"><span class="vocab-word">${escapeHtml(item.word)}</span>
        <button class="vocab-del" title="删除">✕</button></div>
      ${meaning ? `<div class="vocab-meaning">${escapeHtml(meaning)}</div>` : ""}
      <div class="vocab-meta">${escapeHtml(item.title || "")}${item.page ? ` · p.${item.page}` : ""}</div>
      ${item.context ? `<div class="vocab-ctx">${escapeHtml(String(item.context).slice(0, 160))}</div>` : ""}`;
    card.querySelector(".vocab-del").addEventListener("click", async () => {
      await removeVocab(item.id);
      refreshVocab();
    });
    list.append(card);
  }
}

function bindVocab() {
  $("vocabExport").addEventListener("click", async () => {
    const items = await listVocab().catch(() => []);
    if (!items.length) return toast("生词本是空的");
    const blob = new Blob([vocabCsv(items)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "paper-vocab.csv";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  $("vocabClear").addEventListener("click", async () => {
    const items = await listVocab().catch(() => []);
    if (!items.length) return;
    for (const item of items) await removeVocab(item.id);
    refreshVocab();
    toast("生词本已清空");
  });
}

function bindKeys() {
  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (event.key === "ArrowLeft") state.viewer?.goToPage(Math.max(1, (state.viewer.currentPage || 1) - 1));
    else if (event.key === "ArrowRight") state.viewer?.goToPage(Math.min(pageCount(), (state.viewer.currentPage || 1) + 1));
  });
  // Ctrl+滚轮缩放（普通滚轮仍是翻页滚动）
  $("pdfPane").addEventListener("wheel", (event) => {
    if (!event.ctrlKey || !state.viewer?.pdf) return;
    event.preventDefault();
    const scale = state.viewer.setScale(state.viewer.scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08));
    $("zoomLabel").textContent = `${Math.round(scale * 100)}%`;
  }, { passive: false });
}

/* ---------------- OCR（扫描页） ---------------- */

function ocrKey(page) {
  const target = visionTarget(state.settings);
  return `ocr:${state.docId}:${page}:${hashString(`${target?.model || ""}|${target?.baseUrl || ""}`)}`;
}

function updateOcrBanner() {
  const remaining = state.scannedPages.length;
  $("noTextBanner").hidden = remaining === 0;
  if (!remaining) return;
  $("noTextMsg").textContent = `检测到 ${remaining} 页没有文字层（可能是扫描版）。OCR 后可取词、翻译、问答。`;
  $("ocrAllBtn").textContent = `OCR 全部扫描页（${remaining}）`;
}

async function restoreOcrCache() {
  for (const page of [...state.scannedPages]) {
    const cached = await getTranslation(ocrKey(page)).catch(() => "");
    if (cached) injectOcr(page, cached);
  }
  updateOcrBanner();
}

function injectOcr(pageNo, text) {
  const paragraphs = ocrTextToParagraphs(text).map((part) => ({
    page: pageNo, heading: false, section: "", text: part, y: 0, h: 10, x0: 0, column: 0
  }));
  if (!paragraphs.length) return;
  const page = state.model.pages[pageNo - 1];
  if (!page) return;
  page.paragraphs = paragraphs;
  page.ocr = true;
  refreshDocParagraphs(state.model);
  state.retriever = buildRetriever(state.model);
  state.scannedPages = state.scannedPages.filter((p) => p !== pageNo);

  const shell = document.querySelector(`.page[data-page="${pageNo}"]`);
  if (shell) {
    document.querySelector(`.ocr-block[data-page="${pageNo}"]`)?.remove();
    const block = document.createElement("div");
    block.className = "ocr-block";
    block.dataset.page = String(pageNo);
    block.innerHTML = `<div class="ocr-tag">OCR 识别文本 · 第 ${pageNo} 页 · 可双击取词</div>` +
      paragraphs.map((p) => `<p>${escapeHtml(p.text)}</p>`).join("");
    shell.insertAdjacentElement("afterend", block);
  }
  populateScope();
  scheduleSync();
}

async function runOcr(pages) {
  if (!pages.length) return;
  if (!isVisionReady(state.settings)) {
    activateTab("settings");
    setStatus($("settingsStatus"), "OCR 需要视觉能力：配置聊天模型（会自动探测识图），或填视觉模型（可单独配接口）。", true);
    toast("先配置视觉模型");
    return;
  }
  if (state.ocrBusy) return toast("OCR 正在进行");
  state.ocrBusy = true;
  state.ocrCancel = false;
  $("ocrCancel").hidden = false;
  let done = 0;
  try {
    for (let i = 0; i < pages.length; i += 1) {
      if (state.ocrCancel) break;
      const page = pages[i];
      $("ocrStatus").textContent = `OCR 第 ${page} 页（${i + 1}/${pages.length}）…`;
      let text = await getTranslation(ocrKey(page)).catch(() => "");
      if (!text) {
        const image = await state.viewer.pageImage(page);
        text = await state.client.ask(ocrMessages({ image }), {
          target: "vision", maxTokens: 8192, temperature: 0
        });
        if (!String(text || "").trim()) throw new Error(`第 ${page} 页 OCR 返回为空`);
        await putTranslation(ocrKey(page), text);
      }
      injectOcr(page, text);
      done += 1;
      updateOcrBanner();
    }
    $("ocrStatus").textContent = state.ocrCancel ? `已停止：完成 ${done} 页` : "";
    if (done) toast(`OCR 完成 ${done} 页，取词/翻译/问答已可用`);
  } catch (error) {
    $("ocrStatus").textContent = `OCR 失败：${error.message}`;
  } finally {
    state.ocrBusy = false;
    $("ocrCancel").hidden = true;
    updateOcrBanner();
  }
}

function bindOcr() {
  $("ocrPageBtn").addEventListener("click", () => {
    const page = state.viewer?.currentPage || 1;
    if (!state.scannedPages.includes(page)) return toast("本页有文字层，无需 OCR");
    runOcr([page]);
  });
  $("ocrAllBtn").addEventListener("click", () => runOcr([...state.scannedPages]));
  $("ocrCancel").addEventListener("click", () => {
    state.ocrCancel = true;
    $("ocrStatus").textContent = "正在停止（当前页完成后停下）…";
  });
}

/* ---------------- 翻译范围 ---------------- */

function populateScope() {
  const select = $("scopeSelect");
  const previous = select.value;
  const total = state.model?.pages?.length || 0;
  const sections = state.model?.sections || [];
  // 文档顺序里 Abstract 之前的首页"章节"多半是标题/作者行，不进翻译范围
  const abstractIndex = sections.findIndex((section) => /^abstract$/i.test(section.title || ""));
  const usable = sections.filter((section, index) => section.title && section.title !== state.model?.title &&
    !(abstractIndex >= 0 && index < abstractIndex && section.page === 1));
  // 范围 = 本节起始页 到 下一节起始页-1（标题页码来自 PDF 匹配，最稳）
  state.scopeOptions = usable.map((section, index) => {
    const start = section.page || 1;
    const nextStart = usable[index + 1]?.page;
    const end = nextStart && nextStart > start ? nextStart - 1 : Math.max(start, start + 0);
    return { title: section.title, start, end };
  });
  select.innerHTML = `<option value="all">全文（${total} 页）</option>`;
  state.scopeOptions.forEach((option, index) => {
    const node = document.createElement("option");
    node.value = `s:${index}`;
    node.textContent = `${option.title}（p.${option.start}${option.end > option.start ? `–${option.end}` : ""}）`;
    select.append(node);
  });
  const range = document.createElement("option");
  range.value = "range";
  range.textContent = "自定义页码范围…";
  select.append(range);
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  $("scopeFrom").max = String(total);
  $("scopeTo").max = String(total);
  $("scopeTo").value = String(total || 1);
}

function scopeRange() {
  const total = state.model?.pages?.length || 0;
  const value = $("scopeSelect").value;
  if (value === "range") {
    const from = Math.min(Math.max(1, parseInt($("scopeFrom").value, 10) || 1), total);
    const to = Math.min(Math.max(from, parseInt($("scopeTo").value, 10) || total), total);
    return { from, to, label: `第 ${from}–${to} 页` };
  }
  if (value.startsWith("s:")) {
    const option = state.scopeOptions[Number(value.slice(2))];
    if (option) return { from: option.start, to: option.end, label: option.title };
  }
  return { from: 1, to: total, label: "全文" };
}

function bindScope() {
  $("scopeSelect").addEventListener("change", () => {
    $("scopePages").hidden = $("scopeSelect").value !== "range";
  });
}

/* ---------------- 框选公式/图表 ---------------- */

function enterCrop() {
  if (!state.viewer?.pdf) return toast("先打开一篇论文");
  const box = $("pdfPane").getBoundingClientRect();
  const overlay = $("cropOverlay");
  overlay.style.left = `${box.left}px`;
  overlay.style.top = `${box.top}px`;
  overlay.style.width = `${box.width}px`;
  overlay.style.height = `${box.height}px`;
  overlay.hidden = false;
  $("cropRect").hidden = true;
  state.cropMode = true;
}

function exitCrop() {
  $("cropOverlay").hidden = true;
  $("cropRect").hidden = true;
  state.cropMode = false;
}

/** 火山内容理解增强：markdown 顺序/章节/公式 + 页码回填；缓存按 docId。 */
async function enhanceWithVolc(bytes, model) {
  const cacheKey = `volc:${state.docId}:${hashString(state.settings.volcBaseUrl || "")}`;
  let md = await getTranslation(cacheKey).catch(() => "");
  state.volcCached = Boolean(md);
  if (md) toast("复用火山解析缓存（无需重新解析）", 1800);
  if (!md) {
    try {
      const controller = new AbortController();
      state.volcAbort = controller;
      // 解析可能几十秒到几分钟：给取消按钮，Esc/换论文可中止
      toast("火山解析中（可点「停止解析」）", 4000);
      $("cancelVolc").hidden = false;
      const t0 = performance.now();
      md = await volcParse(bytes, {
        signal: controller.signal,
        baseUrl: state.settings.volcBaseUrl,
        apiKey: state.settings.volcApiKey,
        fileName: state.docTitle || "paper",
        onStatus: (status) => { $("docTitle").textContent = status; }
      });
      await putTranslation(cacheKey, md);
      console.info("火山解析完成", Math.round(performance.now() - t0), "ms");
    } catch (error) {
      $("docTitle").textContent = state.docTitle;
      if (error?.name === "AbortError") { toast("已停止火山解析，使用本地解析", 3000); return model; }
      toast(`火山解析失败，回退本地解析：${error.message}`, 4000);
      return model;
    } finally {
      $("cancelVolc").hidden = true;
      state.volcAbort = null;
    }
  }
  const merged = mergeMarkdownModel(model, md);
  state.volcCacheKey = cacheKey;
  $("docTitle").textContent = merged.title || state.docTitle;
  $("docTitle").title = merged.title || state.docTitle;
  toast("已用火山内容理解增强解析（顺序/章节/公式）", 2500);
  return merged;
}

/* ---------------- 批注（高亮/划线/框注/手绘） ---------------- */

const ANNO_KIND_LABEL = { highlight: "高亮", underline: "划线", box: "框注", ink: "手绘" };

function pageMeta(pageNo) {
  const page = state.model?.pages?.[pageNo - 1];
  return { height: page?.height || 792, width: page?.width || 612 };
}

function annoLayer(shell) {
  let layer = shell.querySelector(".anno-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "anno-layer";
    shell.append(layer);
  }
  return layer;
}

function renderAnnotations() {
  for (const shell of document.querySelectorAll(".page")) {
    shell.querySelector(".anno-layer")?.remove();
  }
  const scale = state.viewer?.scale || 1;
  for (const anno of state.annotations) {
    const shell = document.querySelector(`.page[data-page="${anno.page}"]`);
    if (!shell || shell.querySelector("canvas") === null) continue;
    const layer = annoLayer(shell);
    const { height } = pageMeta(anno.page);
    if (anno.kind === "ink" && anno.points?.length > 1) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "anno-mark ink");
      svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;overflow:visible";
      const path = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", anno.color);
      path.setAttribute("stroke-width", "2.2");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("points", anno.points.map((p) => `${p.x * scale},${(height - p.y) * scale}`).join(" "));
      svg.append(path);
      svg.dataset.id = anno.id;
      layer.append(svg);
      continue;
    }
    for (const rect of anno.rects) {
      const css = pdfToCss(rect, scale, height);
      const mark = document.createElement("div");
      mark.className = `anno-mark ${anno.kind}`;
      mark.dataset.id = anno.id;
      mark.style.left = `${css.left}px`;
      // 划线要贴在文字底部（rect 顶 + 高度 - 线宽），不是顶部
      mark.style.top = anno.kind === "underline" ? `${css.top + Math.max(0, css.height - 2)}px` : `${css.top}px`;
      mark.style.width = `${css.width}px`;
      mark.style.height = `${anno.kind === "underline" ? 2 : Math.max(2, css.height)}px`;
      if (anno.kind === "highlight") mark.style.background = anno.color;
      if (anno.kind === "underline") mark.style.background = anno.color;
      if (anno.kind === "box") mark.style.borderColor = anno.color;
      layer.append(mark);
    }
  }
}

const ANNO_KIND_TEXT = { highlight: "高亮", underline: "划线", box: "框注", ink: "手绘" };

function annoAtPoint(clientX, clientY) {
  if (state.annoMode || !state.annotations?.length) return null;
  const pages = [...document.querySelectorAll(".page")];
  const shell = pages.find((node) => {
    const b = node.getBoundingClientRect();
    return clientX >= b.left && clientX < b.right && clientY >= b.top && clientY < b.bottom;
  });
  if (!shell) return null;
  const page = Number(shell.dataset.page);
  const box = shell.getBoundingClientRect();
  const scale = state.viewer?.scale || 1;
  const { height } = pageMeta(page);
  const px = (clientX - box.left) / scale;
  const py = height - (clientY - box.top) / scale;
  // 小标注（划线/细框）放宽命中范围，方便悬停
  const pad = 4 / scale;
  for (const anno of state.annotations) {
    if (anno.page !== page) continue;
    for (const r of anno.rects || []) {
      if (px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad) {
        return { anno, shell };
      }
    }
  }
  return null;
}

function annoTipEl() {
  let tip = document.getElementById("annoTip");
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "annoTip";
    tip.className = "anno-tip";
    tip.hidden = true;
    document.body.append(tip);
  }
  return tip;
}

function showAnnoTip(anno, x, y) {
  // 悬停只展示批注文字本身（完整不截断）；没有批注文字的标注不展示气泡（不退回去显示被画的原文）
  const content = anno.note || "";
  if (!content) return hideAnnoTip();
  const tip = annoTipEl();
  tip.textContent = content;
  tip.hidden = false;
  // 视口边界修正：先量尺寸再定位
  const rect = tip.getBoundingClientRect();
  const left = Math.max(8, Math.min(x + 14, window.innerWidth - rect.width - 8));
  const top = y + 16 + rect.height > window.innerHeight ? Math.max(8, y - rect.height - 12) : y + 16;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideAnnoTip() {
  const tip = document.getElementById("annoTip");
  if (tip) tip.hidden = true;
}

function bindAnnoHover() {
  const pages = $("pages");
  pages.addEventListener("mousemove", (event) => {
    if (state.annoMode) return hideAnnoTip();
    const hit = annoAtPoint(event.clientX, event.clientY);
    if (!hit) return hideAnnoTip();
    showAnnoTip(hit.anno, event.clientX, event.clientY);
  });
  pages.addEventListener("mouseleave", hideAnnoTip);
  $("pdfPane").addEventListener("scroll", hideAnnoTip, { passive: true });
  pages.addEventListener("click", (event) => {
    if (state.annoMode) return;
    if (window.getSelection()?.toString().trim()) return;
    const hit = annoAtPoint(event.clientX, event.clientY);
    if (!hit) return;
    activateTab("anno");
    highlightAnnoCard(hit.anno.id);
  });
}

let annoRenderTimer = 0;
function scheduleAnnoRender() {
  if (annoRenderTimer) return;
  annoRenderTimer = window.setTimeout(() => {
    annoRenderTimer = 0;
    renderAnnotations();
  }, 60);
}

async function persistAnnotations() {
  if (!state.docId) return;
  await putAnnotations(state.docId, state.annotations).catch((error) => console.warn("保存批注失败", error));
  scheduleSync();
}

async function restoreAnnotations(docId) {
  const items = await getAnnotations(docId).catch(() => []);
  if (docId !== state.docId) return;
  state.annotations = (items || []).map(normalizeAnnotation);
  renderAnnotations();
  refreshAnnoList();
}

function selectedTextRects() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const anchor = selection.anchorNode?.parentElement?.closest?.(".page");
  if (!anchor) return null;
  const page = Number(anchor.dataset.page);
  const shell = document.querySelector(`.page[data-page="${page}"]`);
  const box = shell.getBoundingClientRect();
  const scale = state.viewer?.scale || 1;
  const { height } = pageMeta(page);
  const rects = [...range.getClientRects()]
    .filter((rect) => rect.width > 1 && rect.height > 1)
    .map((rect) => clientToPdf(rect, box, scale, height))
    .map((rect) => ({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }));
  if (!rects.length) return null;
  return { page, rects: mergeAdjacentRects(rects), text: selection.toString().trim() };
}

function syncAnnoButtons() {
  for (const button of document.querySelectorAll(".anno-btn[data-anno]")) {
    const isNone = !button.dataset.anno || button.dataset.anno === "none";
    button.classList.toggle("active", isNone ? !state.annoMode : button.dataset.anno === state.annoMode);
  }
  $("annoOverlay").hidden = !state.annoMode;
  setAnnoHint();
}

function enterAnnoMode(mode) {
  if (!state.viewer?.pdf) return toast("先打开一篇论文");
  const box = $("pdfPane").getBoundingClientRect();
  const overlay = $("annoOverlay");
  overlay.style.left = `${box.left}px`;
  overlay.style.top = `${box.top}px`;
  overlay.style.width = `${box.width}px`;
  overlay.style.height = `${box.height}px`;
  $("annoHint").textContent = mode === "box" ? "拖框写备注 · Esc 退出" : "拖框标注 · Esc 退出";
}

function bindAnnoOverlay() {
  const overlay = $("annoOverlay");
  let start = null;
  let draft = null;
  const local = (event) => {
    const box = overlay.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  overlay.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    // 拖框时禁止底层文字被选中（否则会拖出选区、文字高亮"漂移"）
    document.body.classList.add("annotating");
    window.getSelection()?.removeAllRanges();
    start = { clientX: event.clientX, clientY: event.clientY };
    draft = document.createElement("div");
    draft.className = "anno-draft";
    overlay.append(draft);
    try { overlay.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  });
  overlay.addEventListener("wheel", (event) => {
    // 标注模式下也要能滚轮翻页；Ctrl+滚轮仍是缩放
    event.preventDefault();
    if (event.ctrlKey && state.viewer?.pdf) {
      const scale = state.viewer.setScale(state.viewer.scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08));
      if (scale) $("zoomLabel").textContent = `${Math.round(scale * 100)}%`;
      return;
    }
    $("pdfPane").scrollBy({ top: event.deltaY, left: event.deltaX, behavior: "auto" });
  }, { passive: false });
  overlay.addEventListener("pointermove", (event) => {
    if (!start || !draft) return;
    const a = local({ clientX: start.clientX, clientY: start.clientY });
    const b = local(event);
    draft.style.left = `${Math.min(a.x, b.x)}px`;
    draft.style.top = `${Math.min(a.y, b.y)}px`;
    draft.style.width = `${Math.abs(b.x - a.x)}px`;
    draft.style.height = `${Math.abs(b.y - a.y)}px`;
  });
  overlay.addEventListener("pointerup", async (event) => {
    if (!start) return;
    const rect = {
      left: Math.min(start.clientX, event.clientX),
      top: Math.min(start.clientY, event.clientY),
      right: Math.max(start.clientX, event.clientX),
      bottom: Math.max(start.clientY, event.clientY),
      width: Math.abs(event.clientX - start.clientX),
      height: Math.abs(event.clientY - start.clientY)
    };
    const mode = state.annoMode;
    start = null;
    draft?.remove();
    draft = null;
    document.body.classList.remove("annotating");
    window.getSelection()?.removeAllRanges();
    // 工具保持激活: 标注一次后可继续标, 按 Esc 或点「选择」退出
    syncAnnoButtons();
    if (rect.width < 6 || rect.height < 6) return;
    // 浮层盖在页面上时 elementFromPoint 会命中浮层，先按四个边界找页面
    const pages = [...document.querySelectorAll(".page")];
    const inBox = (node, x, y) => {
      const b = node.getBoundingClientRect();
      return x >= b.left && x < b.right && y >= b.top && y < b.bottom;
    };
    const shell = pages.find((node) => inBox(node, rect.left + 2, rect.top + 2))
      || pages.find((node) => {
        const b = node.getBoundingClientRect();
        return rect.left >= b.left && rect.top >= b.top && rect.right <= b.right && rect.bottom <= b.bottom;
      });
    if (!shell) return;
    const page = Number(shell.dataset.page);
    const box = shell.getBoundingClientRect();
    const scale = state.viewer?.scale || 1;
    const { height } = pageMeta(page);
    // 收集拖框区域内的文字：给 AI 解释用，也让悬停气泡展示"被画的文字"
    const spans = [];
    const seen = new Set();
    for (const span of document.querySelectorAll(`.page[data-page="${page}"] .textLayer span`)) {
      const clientRect = span.getBoundingClientRect();
      if (clientRect.right < rect.left || clientRect.left > rect.right) continue;
      if (clientRect.bottom < rect.top || clientRect.top > rect.bottom) continue;
      const text = span.textContent?.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      spans.push(text);
    }
    const areaText = spans.join(" ").replace(/\s+/g, " ").trim().slice(0, 2000);
    if (mode === "highlight" || mode === "underline") {
      const pdfRect = clientToPdf(rect, box, scale, height);
      if (pdfRect.w < 4 || pdfRect.h < 4) return;
      const localRect = {
        x: (rect.left - box.left) / scale,
        y: height - (rect.bottom - box.top) / scale,
        w: pdfRect.w,
        h: pdfRect.h
      };
      const targetRect = mode === "underline"
        ? { x: localRect.x, y: localRect.y, w: localRect.w, h: Math.max(1.5, localRect.h * 0.14) }
        : { x: localRect.x, y: localRect.y, w: localRect.w, h: Math.max(4, localRect.h) };
      const anno = normalizeAnnotation({
        kind: mode, page, rects: [targetRect], color: state.annoColor, text: areaText
      });
      state.annotations.push(anno);
      renderAnnotations();
      refreshAnnoList();
      await persistAnnotations();
      activateTab("anno");
      highlightAnnoCard(anno.id);
      return;
    }
    if (mode === "box") {
      const pdfRect = clientToPdf(rect, box, scale, height);
      if (pdfRect.w < 4 || pdfRect.h < 4) return;
      const anno = normalizeAnnotation({ kind: "box", page, rects: [pdfRect], color: state.annoColor, text: areaText, note: "" });
      state.annotations.push(anno);
      renderAnnotations();
      refreshAnnoList();
      await persistAnnotations();
      activateTab("anno");
      highlightAnnoCard(anno.id);
      // 不阻塞页面：直接聚焦备注输入框
      document.querySelector(`.anno-card[data-id="${anno.id}"] input`)?.focus();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.annoMode) {
      state.annoMode = "";
      syncAnnoButtons();
    }
  });
}

function refreshAnnoList() {
  $("annoCount").textContent = `${state.annotations.length} 条`;
  const list = $("annoList");
  list.innerHTML = "";
  if (!state.annotations.length) {
    list.innerHTML = `<div class="empty-hint small"><p>先点上方「高亮」或「划线」，再在页面上选中文字；「框注」拖框写备注。</p></div>`;
    return;
  }
  for (const anno of [...state.annotations].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)) {
    const card = document.createElement("div");
    card.className = "anno-card";
    card.dataset.id = anno.id;
    const kinds = [["highlight", "高亮"], ["underline", "划线"], ["box", "框注"]];
    card.innerHTML = `<div class="anno-head"><span class="anno-kind">${ANNO_KIND_LABEL[anno.kind] || "批注"}</span><span>第 ${anno.page} 页</span></div>
      ${anno.text ? `<div class="anno-text">${escapeHtml(anno.text.slice(0, 160))}</div>` : ""}
      <div class="anno-edit">
        <span class="anno-edit-label">格式</span>
        ${kinds.map(([k, label]) => `<button class="anno-mini${anno.kind === k ? " active" : ""}" data-akind="${k}">${label}</button>`).join("")}
        <span class="anno-edit-label">颜色</span>
        ${ANNOTATION_COLORS.map((c) => `<button class="anno-color anno-color-sm${anno.color === c ? " active" : ""}" data-acolor="${c}" style="--c:${c}" title="颜色 ${c}"></button>`).join("")}
      </div>
      <div class="anno-note"><input placeholder="备注…" value="${escapeHtml(anno.note || "")}"></div>
      <div class="anno-actions">
        <button class="link-btn" data-act="goto">跳转</button>
        <button class="link-btn" data-act="explain">AI 解释</button>
        <button class="link-btn" data-act="delete">删除</button>
      </div>`;
    card.querySelector("input").addEventListener("change", async (event) => {
      anno.note = event.target.value.trim();
      await persistAnnotations();
    });
    // 已批注的可重选格式与颜色
    for (const btn of card.querySelectorAll(".anno-mini[data-akind]")) {
      btn.addEventListener("click", async () => {
        const kind = btn.dataset.akind;
        if (anno.kind === kind) return;
        // 划线→其它格式时，细线矩形太薄，按一行文字高度补高（贴原底边向上）
        if (anno.kind === "underline" && kind !== "underline") {
          anno.rects = anno.rects.map((r) => ({ ...r, h: Math.max(r.h, 12) }));
        }
        anno.kind = kind;
        renderAnnotations();
        refreshAnnoList();
        highlightAnnoCard(anno.id);
        await persistAnnotations();
      });
    }
    for (const btn of card.querySelectorAll(".anno-mini-color, .anno-color-sm")) {
      btn.addEventListener("click", async () => {
        const color = btn.dataset.acolor;
        if (!color || anno.color === color) return;
        anno.color = color;
        renderAnnotations();
        refreshAnnoList();
        highlightAnnoCard(anno.id);
        await persistAnnotations();
      });
    }
    card.querySelector('[data-act="goto"]').addEventListener("click", () => {
      state.viewer.goToPage(anno.page);
      highlightAnnoCard(anno.id);
    });
    card.querySelector('[data-act="explain"]').addEventListener("click", () => {
      const text = anno.text || anno.note || summarize(anno);
      runSelection("explain", {
        kind: "selection", text, page: anno.page, section: "",
        paragraph: state.viewer.locatePage(anno.page, text.slice(0, 40)).paragraph || text
      });
    });
    card.querySelector('[data-act="delete"]').addEventListener("click", async () => {
      state.annotations = state.annotations.filter((item) => item.id !== anno.id);
      renderAnnotations();
      refreshAnnoList();
      await persistAnnotations();
    });
    list.append(card);
  }
}

function highlightAnnoCard(id) {
  for (const card of document.querySelectorAll(".anno-card")) {
    card.classList.toggle("active", card.dataset.id === id);
  }
  document.querySelector(`.anno-card[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
}

async function exportAnnotated() {
  if (!state.annotations.length) return toast("还没有批注");
  const bytes = await getDoc(state.docId).then((doc) => doc?.bytes).catch(() => null);
  if (!bytes) return toast("找不到原文，无法导出");
  try {
    const out = await exportAnnotatedPdf(bytes, state.annotations);
    const blob = new Blob([out], { type: "application/pdf" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${(state.docTitle || "paper").replace(/[\/:*?"<>|]/g, "_")}.annotated.pdf`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 3000);
    toast(`已导出带 ${state.annotations.length} 处批注的 PDF`);
  } catch (error) {
    toast(`导出失败：${error.message}`);
  }
}

function setAnnoHint() {
  const hints = {
    highlight: "高亮：拖框即可，可连续标注 · Esc 退出",
    underline: "划线：沿文字底边拖一道，可连续标注 · Esc 退出",
    box: "框注：拖框后写备注，可连续标注 · Esc 退出"
  };
  const hint = hints[state.annoMode] || "";
  const line = $("annoHintLine");
  line.hidden = !state.annoMode;
  line.textContent = hint;
}

function renderAnnoColors() {
  const box = $("annoColors");
  if (!box) return;
  box.innerHTML = "";
  for (const color of ANNOTATION_COLORS) {
    const swatch = document.createElement("button");
    swatch.className = `anno-color${color === state.annoColor ? " active" : ""}`;
    swatch.dataset.color = color;
    swatch.style.setProperty("--c", color);
    swatch.title = `颜色 ${color}`;
    swatch.addEventListener("click", () => {
      state.annoColor = color;
      localStorage.setItem("apr:annoColor", color);
      renderAnnoColors();
    });
    box.append(swatch);
  }
}

function bindAnno() {
  renderAnnoColors();
  for (const button of document.querySelectorAll(".anno-btn[data-anno]")) {
    button.addEventListener("click", () => {
      const kind = button.dataset.anno;
      if (!kind || kind === "none") {
        state.annoMode = "";
        syncAnnoButtons();
        setAnnoHint();
        return;
      }
      if (state.annoMode === kind) {
        state.annoMode = "";
        syncAnnoButtons();
        setAnnoHint();
        return;
      }
      state.annoMode = kind;
      syncAnnoButtons();
      setAnnoHint();
      enterAnnoMode(kind);
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.annoMode) {
      state.annoMode = "";
      syncAnnoButtons();
      setAnnoHint();
    }
  });
  $("annoExport").addEventListener("click", exportAnnotated);
  $("cancelVolc").addEventListener("click", () => state.volcAbort?.abort());
  let clearArmed = 0;
  $("annoClear").addEventListener("click", async () => {
    if (!state.annotations.length) return;
    // 两步确认，避免阻塞式 confirm
    if (Date.now() - clearArmed > 3000) {
      clearArmed = Date.now();
      $("annoClear").textContent = "确认清空？";
      setTimeout(() => { $("annoClear").textContent = "清空"; }, 3000);
      return;
    }
    clearArmed = 0;
    $("annoClear").textContent = "清空";
    state.annotations = [];
    renderAnnotations();
    refreshAnnoList();
    await persistAnnotations();
  });
  bindAnnoOverlay();
}

/* ---------------- 涂抹翻译 ---------------- */

const PAINT_BRUSH = 12;
const paintLayer = { canvas: null, ctx: null };

function ensurePaintCanvas() {
  const overlay = $("paintOverlay");
  let canvas = overlay.querySelector("canvas.paint-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "paint-canvas";
    overlay.append(canvas);
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(overlay.clientWidth * dpr);
  canvas.height = Math.floor(overlay.clientHeight * dpr);
  canvas.style.width = `${overlay.clientWidth}px`;
  canvas.style.height = `${overlay.clientHeight}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.strokeStyle = "rgba(250, 204, 21, .55)";
  ctx.fillStyle = "rgba(250, 204, 21, .55)";
  ctx.lineWidth = PAINT_BRUSH * 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  paintLayer.canvas = canvas;
  paintLayer.ctx = ctx;
  return ctx;
}

function enterPaint() {
  if (!state.viewer?.pdf) return toast("先打开一篇论文");
  const box = $("pdfPane").getBoundingClientRect();
  const overlay = $("paintOverlay");
  overlay.style.left = `${box.left}px`;
  overlay.style.top = `${box.top}px`;
  overlay.style.width = `${box.width}px`;
  overlay.style.height = `${box.height}px`;
  overlay.hidden = false;
  state.paintMode = true;
  $("paintBtn").classList.add("active");
  ensurePaintCanvas();
}

function exitPaint() {
  $("paintOverlay").hidden = true;
  state.paintMode = false;
  $("paintBtn").classList.remove("active");
}

function clearPaint() {
  for (const div of document.querySelectorAll(".paint-hl")) div.remove();
  state.paintHl = [];
  $("clearPaint").hidden = true;
}

function renderPaintHighlights(hits) {
  for (const hit of hits) {
    const shell = document.querySelector(`.page[data-page="${hit.page}"]`);
    if (!shell) continue;
    const box = shell.getBoundingClientRect();
    const div = document.createElement("div");
    div.className = "paint-hl";
    div.style.left = `${hit.rect.x - box.left}px`;
    div.style.top = `${hit.rect.y - box.top}px`;
    div.style.width = `${hit.rect.w}px`;
    div.style.height = `${hit.rect.h}px`;
    shell.append(div);
  }
  state.paintHl = hits;
  $("clearPaint").hidden = !hits.length;
}

function bindPaint() {
  $("paintBtn").addEventListener("click", () => {
    if (state.paintMode) exitPaint();
    else enterPaint();
  });
  $("clearPaint").addEventListener("click", clearPaint);
  const overlay = $("paintOverlay");
  let points = [];
  let drawing = false;

  const clearCanvas = () => {
    const ctx = paintLayer.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.clientWidth, overlay.clientHeight);
  };

  const localPoint = (event) => {
    const box = overlay.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  overlay.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    // 拖框时禁止底层文字被选中（否则会拖出选区、文字高亮"漂移"）
    document.body.classList.add("annotating");
    window.getSelection()?.removeAllRanges();
    const ctx = paintLayer.ctx || ensurePaintCanvas();
    clearCanvas();
    points = [localPoint(event)];
    drawing = true;
    try { overlay.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, PAINT_BRUSH, 0, Math.PI * 2);
    ctx.fill();
  });

  overlay.addEventListener("wheel", (event) => {
    // 标注模式下也要能滚轮翻页；Ctrl+滚轮仍是缩放
    event.preventDefault();
    if (event.ctrlKey && state.viewer?.pdf) {
      const scale = state.viewer.setScale(state.viewer.scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08));
      if (scale) $("zoomLabel").textContent = `${Math.round(scale * 100)}%`;
      return;
    }
    $("pdfPane").scrollBy({ top: event.deltaY, left: event.deltaX, behavior: "auto" });
  }, { passive: false });
  overlay.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    const ctx = paintLayer.ctx;
    const prev = points[points.length - 1];
    const next = localPoint(event);
    if (Math.hypot(next.x - prev.x, next.y - prev.y) < 2) return;
    points.push(next);
    if (ctx) {
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(next.x, next.y);
      ctx.stroke();
    }
  });

  overlay.addEventListener("pointerup", (event) => {
    if (!drawing) return;
    drawing = false;
    const collected = points.map((point) => ({ x: point.x + overlay.getBoundingClientRect().left, y: point.y + overlay.getBoundingClientRect().top }));
    clearCanvas();
    exitPaint();
    if (!points.length) return;
    const spans = [];
    for (const span of document.querySelectorAll(".page .textLayer span, .ocr-block p")) {
      const host = span.closest(".page, .ocr-block");
      const rect = span.getBoundingClientRect();
      const text = span.textContent || "";
      if (!text.trim() || rect.width < 1) continue;
      const page = host?.dataset.page ? Number(host.dataset.page) : Number(span.closest(".page")?.dataset.page || 1);
      spans.push({ page, text, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } });
    }
    const { text, hits } = collectPaintedText(spans, collected, { radius: PAINT_BRUSH });
    if (!text) return toast("涂抹区域没有文字（纯图片/公式请改用「框选」）", 3000);
    renderPaintHighlights(hits);
    const page = hits[0]?.page || 1;
    const located = state.viewer.locatePage(page, text.slice(0, 40));
    // 只译涂抹到的文字；所在段落作为参考上下文传入，避免增译
    runSelection("translate", {
      kind: "paint",
      text,
      page,
      section: located.section || "",
      paragraph: located.paragraph || text,
      rect: { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY }
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.paintMode) exitPaint();
  });
}

function bindCrop() {
  $("cropBtn").addEventListener("click", () => {
    if (state.cropMode) exitCrop();
    else enterCrop();
  });
  const overlay = $("cropOverlay");
  let start = null;
  const toLocal = (event) => {
    const box = overlay.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  overlay.addEventListener("mousedown", (event) => {
    start = { client: { x: event.clientX, y: event.clientY }, local: toLocal(event) };
    $("cropRect").hidden = false;
  });
  overlay.addEventListener("mousemove", (event) => {
    if (!start) return;
    const point = toLocal(event);
    const rect = $("cropRect");
    rect.style.left = `${Math.min(start.local.x, point.x)}px`;
    rect.style.top = `${Math.min(start.local.y, point.y)}px`;
    rect.style.width = `${Math.abs(point.x - start.local.x)}px`;
    rect.style.height = `${Math.abs(point.y - start.local.y)}px`;
  });
  overlay.addEventListener("mouseup", (event) => {
    if (!start) return;
    const rect = {
      left: Math.min(start.client.x, event.clientX),
      top: Math.min(start.client.y, event.clientY),
      right: Math.max(start.client.x, event.clientX),
      bottom: Math.max(start.client.y, event.clientY)
    };
    start = null;
    exitCrop();
    if (rect.right - rect.left < 8 || rect.bottom - rect.top < 8) return;
    const captured = state.viewer.cropRegion(rect);
    if (!captured) return toast("框选区域没有已渲染的内容，请先滚动到该页再试");
    runVision(captured);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.cropMode) exitCrop();
  });
}

function runVision({ page, image, dataUrl }) {
  state.ctx = {
    kind: "vision",
    action: "interpret",
    page,
    image,
    dataUrl,
    section: state.viewer.locatePage(page, "").section || "",
    paragraph: ""
  };
  activateTab("understand");
  showContextCard({ kind: "vision", title: "框选区域", page, section: state.ctx.section, sentence: "" });
  $("ctxThumb").src = dataUrl;
  $("ctxThumb").hidden = false;
  setChips([
    { label: "解读", action: "interpret", title: "结构化全面解读：判类型→逐块讲→支撑论点/局限", onClick: () => askVision("interpret") },
    { label: "审稿视角", action: "critique", onClick: () => askVision("critique") }
  ]);
  $("regenVision").hidden = false;
  $("followupForm").hidden = false;
  $("followupInput").placeholder = "结合这张图追问…";
  if (!isVisionReady(state.settings)) return showModelHint($("understandAnswer"));
  askVision("interpret");
}

function visionCacheKey(ctx, action) {
  const target = visionTarget(state.settings);
  const stamp = `${target?.model || state.settings.model}|${target?.baseUrl || ""}`;
  return `v:${state.docId}:${hashString(ctx.image.base64)}:${action}:${hashString(stamp)}`;
}

async function askVision(action, force = false) {
  const ctx = state.ctx;
  if (!ctx || ctx.kind !== "vision") return;
  if (!isVisionReady(state.settings)) return showModelHint($("understandAnswer"));
  ctx.action = action;
  document.querySelectorAll("#ctxActions .chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.action === action));
  const key = visionCacheKey(ctx, action);
  if (!force) {
    const cached = await getTranslation(key).catch(() => "");
    if (cached) {
      const container = $("understandAnswer");
      container.innerHTML = renderRich(cached);
      fitAsciiArt(container);
      container.insertAdjacentHTML("beforeend", `<p class="muted cache-note">命中缓存解读，未重新调用模型。<button class="link-btn" data-regen="1">重新解读</button></p>`);
      state.lastText.set(container, cached);
      state.lastMsgs.set(container, []);
      state.lastOpts.set(container, { target: "vision", tools: toolsFor("vision") });
      state.lastUnderstand = cached;
      return;
    }
  }
  const nearby = (state.model?.paragraphs || [])
    .filter((p) => !p.heading && p.page >= ctx.page && p.page <= ctx.page + 1)
    .slice(0, 6)
    .map((p) => ({ page: p.page, pageEnd: p.page, section: p.section || "", text: p.text }));
  const messages = visionMessages({
    action, image: ctx.image, paper: paperMeta(), page: ctx.page, section: ctx.section, chunks: nearby
  });
  runRich($("understandAnswer"), messages, {
    target: "vision",
    tools: toolsFor("vision"),
    onFinish: (text) => {
      state.lastUnderstand = text;
      if (text) putTranslation(key, text).catch(() => {});
    }
  });
}

/* ---------------- 知识库目录镜像 ---------------- */

async function refreshFsUi() {
  const saved = await getFsHandle().catch(() => null);
  $("fsStatus").textContent = state.fs.ready
    ? `目录：${state.fs.name} · 主存储：${currentMode() === "disk" ? "磁盘（IndexedDB 仅句柄）" : "浏览器 IndexedDB（磁盘为镜像）"}${state.fs.lastError ? ` · 上次写入失败：${state.fs.lastError}` : ""}`
    : saved ? "已选目录但未授权，点「授权目录」" : "未选择目录（缓存仅在浏览器 IndexedDB）";
  $("fsMigrate").hidden = !state.fs.ready;
  $("fsMergeDup").hidden = !(state.fs.ready || currentMode() === "idb");
  $("fsRegrant").hidden = state.fs.ready || !saved;
  $("fsSyncAll").hidden = !state.fs.ready;
  $("fsForget").hidden = !saved;
}

async function collectPaper(docId, modelArg) {
  const doc = await getDoc(docId);
  if (!doc) return null;
  // 非当前论文时没有 model：回落到磁盘/缓存里已保存的段落模型
  const model = modelArg || await getModel(docId).catch(() => null);
  const rows = await listTranslationsByDoc(docId);
  const byKey = new Map(rows.map((row) => [row.key, row.text]));
  const paragraphs = (model?.paragraphs || []).filter((p) => !p.heading);
  const translations = paragraphs
    .map((p) => ({
      page: p.page,
      section: p.section || "",
      source: p.text,
      translation: byKey.get(cacheKey({ docId, model: state.settings.model, lang: state.settings.targetLang, text: p.text })) || ""
    }))
    .filter((block) => block.translation);
  for (const block of state.transBlocks || []) {
    if (!translations.some((t) => t.source === block.text)) translations.push(block);
  }
  return {
    doc,
    model,
    translations,
    ocr: await listOcrByDoc(docId),
    chats: await getChat(docId),
    vocab: (await listVocab()).filter((item) => item.title === doc.title),
    overviews: await getOverviews(docId),
    includePdf: state.settings.fsIncludePdf === true
  };
}

async function updateFsIndex() {
  if (!state.fs.ready) return;
  const docs = await listDocs();
  const vocab = await listVocab().catch(() => []);
  const entries = [];
  for (const doc of docs) {
    entries.push(indexEntry(doc, {
      translations: (await listTranslationsByDoc(doc.id)).length,
      ocr: (await listOcrByDoc(doc.id)).length,
      qa: (await getChat(doc.id)).length,
      vocab: vocab.filter((item) => item.title === doc.title).length
    }));
  }
  await state.fs.syncIndex(entries);
}

async function syncPaperNow(docId, model) {
  if (!state.fs.ready) return;
  const payload = await collectPaper(docId, model || (docId === state.docId ? state.model : null));
  if (!payload?.model) { console.warn("知识库: 缺少段落模型，跳过镜像", docId); return; }
  await state.fs.syncPaper(payload);
  await updateFsIndex();
  refreshFsUi();
}

function scheduleSync() {
  if (!state.fs?.ready || state.settings.fsAuto === false || !state.docId) return;
  clearTimeout(state.fsTimer);
  state.fsTimer = setTimeout(() => {
    syncPaperNow(state.docId).catch((error) => console.warn("同步失败", error));
  }, 600);
}

async function syncAllPapers() {
  if (!state.fs.ready) return toast("先选择知识库目录");
  const docs = await listDocs();
  if (!docs.length) return toast("还没有缓存的论文");
  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i];
    toast(`同步 ${i + 1}/${docs.length}：${doc.title}`, 2000);
    let model = doc.id === state.docId ? state.model : null;
    if (!model && doc.bytes) {
      const pdf = await getDocument({
        data: doc.bytes.slice(0),
        cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
        cMapPacked: true,
        standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
        isEvalSupported: false
      }).promise;
      const inputs = [];
      for (let n = 1; n <= pdf.numPages; n += 1) {
        const page = await pdf.getPage(n);
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent();
        inputs.push({ page: n, items: textContent.items, pageWidth: viewport.width, pageHeight: viewport.height });
      }
      model = buildDocModel(inputs, { fileName: doc.fileName || doc.title });
      model.title = doc.title;
      await pdf.destroy();
    }
    await syncPaperNow(doc.id, model);
  }
  toast(`知识库同步完成：${docs.length} 篇 → ${state.fs.name}`);
}

async function applyStorageMode({ migrate = false } = {}) {
  const wantDisk = state.settings.fsPrimary === true && state.fs.ready;
  const mode = setMode(wantDisk ? "disk" : "idb");
  if (mode === "disk" && migrate) {
    const count = await migrateIdbToDisk();
    if (count) toast(`已把 ${count} 篇浏览器缓存迁到磁盘`);
  }
  await refreshFsUi();
  return mode;
}

function bindFs() {
  $("fsPick").addEventListener("click", async () => {
    try {
      await state.fs.pick();
      // 首次选目录即按用户意图切磁盘为主，并迁移浏览器旧缓存
      state.settings.fsPrimary = true;
      $("fsPrimary").checked = true;
      await saveSettings();
      await applyStorageMode({ migrate: true });
  if (currentMode() === "disk") {
    mergeDuplicates().then((n) => { if (n) toast(`启动时合并了 ${n} 个重复副本`); }).catch(() => {});
  }
      toast(`已选择目录：${state.fs.name}（磁盘为主存储）`);
      scheduleSync();
    } catch (error) {
      if (error?.name !== "AbortError") toast(`选择目录失败：${error.message}`);
    }
  });
  $("fsRegrant").addEventListener("click", async () => {
    const name = await state.fs.regrant();
    await refreshFsUi();
    if (name) { toast("已授权"); scheduleSync(); }
  });
  $("fsForget").addEventListener("click", async () => {
    await state.fs.forget();
    await refreshFsUi();
    toast("已取消知识库目录（浏览器缓存保留）");
  });
  $("fsSyncAll").addEventListener("click", () => syncAllPapers().catch((error) => toast(`同步失败：${error.message}`)));
  $("fsPrimary").addEventListener("change", (event) => {
    state.settings.fsPrimary = event.target.checked;
    saveSettings({ silent: true })
      .then(() => applyStorageMode({ migrate: true }))
      .catch((error) => toast(`切换失败：${error.message}`));
  });
  $("volcReparse").addEventListener("click", async () => {
    if (!state.volcCacheKey) return toast("当前没有可清除的火山缓存");
    await putTranslation(state.volcCacheKey, "").catch(() => {});
    state.volcCached = false;
    toast("已清除缓存；请重新打开该论文以重新解析", 3500);
    fillSettings();
  });
  $("fsMigrate").addEventListener("click", () => migrateIdbToDisk().then((n) => toast(n ? `已迁移 ${n} 篇` : "浏览器里没有待迁移缓存")).catch((error) => toast(`迁移失败：${error.message}`)));
  $("fsMergeDup").addEventListener("click", () => mergeDuplicates().then((n) => toast(n ? `已合并 ${n} 个重复副本` : "没有重复副本")).catch((error) => toast(`合并失败：${error.message}`)));
}

function bindSplitter() {
  const splitter = $("splitter");
  const saved = Number(localStorage.getItem("apr-side-width"));
  if (saved > 320) document.documentElement.style.setProperty("--side-width", `${saved}px`);

  splitter.addEventListener("mousedown", (event) => {
    event.preventDefault();
    splitter.classList.add("drag");
    const move = (moveEvent) => {
      const width = Math.min(Math.max(320, window.innerWidth - moveEvent.clientX), window.innerWidth * 0.7);
      document.documentElement.style.setProperty("--side-width", `${Math.round(width)}px`);
    };
    const up = () => {
      splitter.classList.remove("drag");
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      localStorage.setItem("apr-side-width", String(parseInt(getComputedStyle(document.documentElement).getPropertyValue("--side-width"), 10) || 430));
      state.viewer?.reflow();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
}

function setPageIndicator(page, total) {
  const input = $("pageInput");
  if (total) $("pageTotal").textContent = String(total);
  if (document.activeElement !== input) input.value = String(page);
}

function pageCount() {
  return state.model?.pages?.length || state.viewer?.pdf?.numPages || 0;
}

function jumpToPageInput() {
  const input = $("pageInput");
  const total = pageCount();
  const wanted = parseInt(input.value, 10);
  if (!total) return;
  if (!Number.isFinite(wanted) || wanted < 1) {
    toast(`请输入 1 到 ${total} 的页码`);
    input.value = String(state.viewer?.currentPage || 1);
    input.select();
    return;
  }
  const target = Math.min(wanted, total);
  if (target !== wanted) toast(`已跳到最后一页（共 ${total} 页）`);
  state.viewer.goToPage(target);
  if (state.viewer) state.viewer.currentPage = target;
  setPageIndicator(target, total);
  input.blur();
}

function bindPageInput() {
  const input = $("pageInput");
  input.addEventListener("focus", () => input.select());
  input.addEventListener("input", () => {
    input.value = input.value.replace(/[^\d]/g, "").slice(0, 5);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      jumpToPageInput();
    } else if (event.key === "Escape") {
      event.preventDefault();
      input.value = String(state.viewer?.currentPage || 1);
      input.blur();
    }
  });
  input.addEventListener("blur", () => {
    input.value = String(state.viewer?.currentPage || 1);
  });
}

function bindZoom() {
  $("zoomIn").addEventListener("click", () => {
    const scale = state.viewer?.setScale((state.viewer?.scale || 1) * 1.1);
    if (scale) { $("zoomLabel").textContent = `${Math.round(scale * 100)}%`; renderAnnotations(); }
  });
  $("zoomOut").addEventListener("click", () => {
    const scale = state.viewer?.setScale((state.viewer?.scale || 1) / 1.1);
    if (scale) { $("zoomLabel").textContent = `${Math.round(scale * 100)}%`; renderAnnotations(); }
  });
  $("zoomLabel").addEventListener("click", () => {
    state.viewer?.reflow();
    if (state.viewer) { $("zoomLabel").textContent = `${Math.round(state.viewer.scale * 100)}%`; renderAnnotations(); }
  });
  $("prevPage").addEventListener("click", () => state.viewer?.goToPage(Math.max(1, state.viewer.currentPage - 1)));
  $("nextPage").addEventListener("click", () => state.viewer?.goToPage((state.viewer.currentPage || 1) + 1));
}

/* ---------------- 启动 ---------------- */

async function init() {
  await loadSettings();
  state.fs = new FsSync();
  attachDisk(state.fs);
  await state.fs.restore().catch(() => {});
  await applyStorageMode({ migrate: true });
  if (currentMode() === "disk") {
    mergeDuplicates().then((n) => { if (n) toast(`启动时合并了 ${n} 个重复副本`); }).catch(() => {});
  }
  // 句柄权限不跨会话保留：本会话第一次用户手势时自动弹授权，避免手动找按钮
  const autoRegrant = async () => {
    document.removeEventListener("pointerdown", autoRegrant, true);
    if (state.fs.ready) return;
    const saved = await getFsHandle().catch(() => null);
    if (!saved) return;
    const name = await state.fs.regrant().catch(() => "");
    await refreshFsUi();
    if (name) scheduleSync();
  };
  document.addEventListener("pointerdown", autoRegrant, true);
  bindSettings();
  bindToolbar();
  bindSplitter();
  bindZoom();
  bindPageInput();
  bindToc();
  bindStop();
  bindAnno();
  bindAnnoHover();
  bindRegen();
  bindPaint();
  bindContinue();
  bindVocab();
  bindKeys();
  bindOcr();
  bindScope();
  bindCrop();
  bindFs();
  bindQa();
  bindFull();
  bindFollowup();

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => activateTab(tab.dataset.tab));
  });

  state.client.onVisionLearned = (message) => {
    state.settings.chatCanSee = Boolean(message.chatCanSee);
    state.settings.chatVisionFailed = Boolean(message.chatVisionFailed);
    if (document.querySelector('.tab[data-tab="settings"]').classList.contains("active")) fillSettings();
    toast(message.chatCanSee ? "探测完成：聊天模型支持识图" : "探测完成：聊天模型不会识图，已改用视觉模型", 3000);
  };

  state.viewer = new PdfViewer({
    pane: $("pdfPane"),
    pagesEl: $("pages"),
    onProgress: (page, total) => {
      $("docTitle").textContent = `解析文字层 ${page} / ${total}…`;
    },
    onModel: (model, { scale }) => {
      $("pageNav").hidden = false;
      $("zoomBox").hidden = false;
      setPageIndicator(1, model.pages.length);
      $("zoomLabel").textContent = `${Math.round(scale * 100)}%`;
    },
    onPageRendered: () => scheduleAnnoRender(),
    onPageChange: (page, total) => {
      setPageIndicator(page, total);
      highlightToc(page);
    },
    onWord: (payload) => {
      hideToolbar();
      runWord(payload);
    },
    onSelection: (payload) => {
      if (state.annoMode === "highlight" || state.annoMode === "underline") return;
      if (!payload.text || payload.text.length > 6000) return;
      showToolbar(payload);
    }
  });

  $("fileInput").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    openFile(file);
  });

  $("urlOpen").addEventListener("click", () => {
    const value = $("urlInput").value.trim();
    if (!value) return toast("先粘贴 PDF 链接");
    openUrl(value);
  });
  $("urlInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("urlOpen").click();
    }
  });

  const dropZone = $("dropZone");
  for (const type of ["dragenter", "dragover"]) {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.add("drag");
    });
    $("pdfPane").addEventListener(type, (event) => event.preventDefault());
  }
  for (const type of ["dragleave", "drop"]) {
    dropZone.addEventListener(type, (event) => {
      event.preventDefault();
      dropZone.classList.remove("drag");
    });
  }
  dropZone.addEventListener("drop", (event) => {
    const file = [...(event.dataTransfer?.files || [])].find((item) => /pdf$/i.test(item.name) || item.type === "application/pdf");
    if (file) openFile(file);
    else toast("请拖入 PDF 文件");
  });

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => state.viewer?.reflow(), 200);
  });

  await refreshRecent();

  const params = new URLSearchParams(location.search);
  const docId = params.get("doc");
  const onlineUrl = params.get("url");
  if (docId) loadRecent(docId);
  else if (onlineUrl) openUrl(onlineUrl);
}

init();
