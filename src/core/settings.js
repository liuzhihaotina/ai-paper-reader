/** 设置：模型、嵌入、目标语言。密钥只存 chrome.storage.local。 */

import { PROVIDER_PRESETS, effectiveKind, inferKind, presetById } from "./provider.js";

export const DEFAULT_SETTINGS = Object.freeze({
  presetId: "openai",
  kind: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  temperature: 0.2,
  maxTokens: 8192,
  targetLang: "简体中文",
  autoOpenPdf: false,
  embedEnabled: false,
  embedMode: "ark-multimodal",
  embedBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  embedApiKey: "",
  embedModel: "doubao-embedding-vision-251215",
  visionModel: "",
  visionBaseUrl: "",
  visionApiKey: "",
  visionKind: "",
  chatCanSee: false,
  chatVisionFailed: false,
  fsAuto: true,
  fsIncludePdf: false,
  parseEngine: "auto",
  volcApiKey: "",
  volcBaseUrl: "https://api.vikingdb.cn-beijing.volces.com/understanding-api/api/v3",
  autoContinue: true,
  fsPrimary: false,
  idbKeep: 30,
  ragTopK: 6
});

export function withPreset(settings, presetId) {
  const preset = presetById(presetId);
  return {
    ...settings,
    presetId: preset.id,
    kind: preset.kind,
    baseUrl: preset.baseUrl,
    model: preset.model
  };
}

export function normalizeSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  merged.temperature = clamp(Number(merged.temperature), 0, 1.5, DEFAULT_SETTINGS.temperature);
  merged.ragTopK = clamp(Number(merged.ragTopK), 2, 12, DEFAULT_SETTINGS.ragTopK);
  merged.maxTokens = clamp(Number(merged.maxTokens), 0, 32000, DEFAULT_SETTINGS.maxTokens); // 0 = 放开自动探顶
  merged.baseUrl = String(merged.baseUrl || "").trim();
  merged.model = String(merged.model || "").trim();
  merged.kind = ["openai", "anthropic", "gemini"].includes(merged.kind) ? merged.kind : "openai";
  merged.embedMode = merged.embedMode === "openai" ? "openai" : "ark-multimodal";
  merged.visionModel = String(merged.visionModel || "").trim();
  merged.visionBaseUrl = String(merged.visionBaseUrl || "").trim();
  merged.visionKind = ["openai", "anthropic", "gemini"].includes(merged.visionKind) ? merged.visionKind : "";
  merged.chatCanSee = merged.chatCanSee === true;
  merged.chatVisionFailed = merged.chatVisionFailed === true;
  merged.fsAuto = merged.fsAuto !== false;
  merged.fsIncludePdf = merged.fsIncludePdf === true;
  merged.autoContinue = merged.autoContinue !== false;
  merged.parseEngine = ["auto", "local", "volc"].includes(merged.parseEngine) ? merged.parseEngine : "auto";
  merged.volcBaseUrl = String(merged.volcBaseUrl || "").trim();
  merged.fsPrimary = merged.fsPrimary === true;
  merged.idbKeep = Math.min(200, Math.max(5, Number(merged.idbKeep) || 30));
  merged.autoOpenPdf = merged.autoOpenPdf === true;
  return merged;
}

export function isChatReady(settings) {
  const value = normalizeSettings(settings);
  return Boolean(value.baseUrl && value.model && (value.apiKey || isLocalBase(value.baseUrl)));
}

/** 单独配置的视觉接口；未填模型名或不可用时为 null。 */
export function visionCustom(settings) {
  const value = normalizeSettings(settings);
  if (!value.visionModel) return null;
  const baseUrl = value.visionBaseUrl || value.baseUrl;
  const apiKey = value.visionApiKey || value.apiKey;
  if (!baseUrl || (!apiKey && !isLocalBase(baseUrl))) return null;
  // 协议优先用户显式选择；否则按视觉 Base URL 推断，避免"聊天 anthropic + 视觉兼容接口"错配
  // 显式 visionKind 尊重用户；否则按视觉 URL 推断，再否则按聊天主机纠正
  const kind = value.visionKind
    || (value.visionBaseUrl ? inferKind(value.visionBaseUrl) : effectiveKind(value.kind, baseUrl));
  return { kind, baseUrl, apiKey, model: value.visionModel, source: "vision" };
}

/**
 * 视觉请求的路由目标（与 service worker 的自动探测结论一致）：
 * - 已确认聊天能识图 → 聊天；
 * - 已确认聊天不能识图 → 单独视觉接口；
 * - 未知 → 先按聊天算（SW 会先探测，失败再回落视觉）。
 */
export function visionTarget(settings) {
  const value = normalizeSettings(settings);
  const custom = visionCustom(value);
  const chat = isChatReady(value)
    ? { kind: effectiveKind(value.kind, value.baseUrl), baseUrl: value.baseUrl, apiKey: value.apiKey, model: value.model, source: "chat" }
    : null;
  if (value.chatCanSee && chat) return chat;
  if (value.chatVisionFailed) return custom;
  return chat || custom;
}

export function volcReady(settings) {
  const value = normalizeSettings(settings);
  return Boolean(value.volcApiKey && value.volcBaseUrl);
}

export function parseEngineActive(settings) {
  const value = normalizeSettings(settings);
  if (value.parseEngine === "local") return false;
  if (value.parseEngine === "volc") return volcReady(value);
  return volcReady(value); // auto
}

export function isVisionReady(settings) {
  return Boolean(visionTarget(settings));
}

export function isEmbedReady(settings) {
  const value = normalizeSettings(settings);
  if (!value.embedEnabled) return false;
  const baseUrl = value.embedBaseUrl || value.baseUrl;
  return Boolean(baseUrl && value.embedModel && (value.embedApiKey || value.apiKey || isLocalBase(baseUrl)));
}

function isLocalBase(baseUrl) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(`${String(baseUrl || "").replace(/\/?$/, "/")}`);
}

export const PRESET_OPTIONS = PROVIDER_PRESETS.map(({ id, label }) => ({ id, label }));

function clamp(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
