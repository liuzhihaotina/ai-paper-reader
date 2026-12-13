/** 火山引擎内容理解 API：上传 → 解析 → 轮询 → 取 markdown。 */

import { unzip } from "./zip.js";

const DEFAULT_BASE = "https://api.vikingdb.cn-beijing.volces.com/understanding-api/api/v3";

/** 上传文件名：火山按扩展名判类型，必须带 .pdf 且去掉非法字符。 */
export function safeUploadName(name) {
  const base = String(name || "paper")
    .replace(/\.pdf$/i, "")
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "paper";
  return `${base}.pdf`;
}

export async function volcParse(bytes, { baseUrl, apiKey, fileName = "paper.pdf", signal, onStatus, timeoutMs = 240000 } = {}) {
  const base = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${apiKey}` };
  onStatus?.("上传 PDF 到内容理解…");
  const form = new FormData();
  form.append("purpose", "user_data");
  form.append("file", new Blob([bytes], { type: "application/pdf" }), safeUploadName(fileName));
  const upload = await fetch(`${base}/files`, { method: "POST", headers, body: form, signal });
  if (!upload.ok) throw new Error(`上传失败 HTTP ${upload.status}：${(await upload.text()).slice(0, 200)}`);
  const fileId = (await upload.json()).id;

  onStatus?.("提交解析任务…");
  const resp = await fetch(`${base}/responses`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      input: [{ role: "user", content: [{ type: "file", file: { file_id: fileId } }] }],
      tools: [{ type: "understanding" }],
      store: true
    }),
    signal
  });
  if (!resp.ok) throw new Error(`解析提交失败 HTTP ${resp.status}：${(await resp.text()).slice(0, 200)}`);
  const responseId = (await resp.json()).id;

  const deadline = Date.now() + timeoutMs;
  let zipUrl = "";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    const poll = await fetch(`${base}/responses/${responseId}`, { headers, signal });
    if (!poll.ok) throw new Error(`轮询失败 HTTP ${poll.status}`);
    const body = await poll.json();
    if (body.status === "failed") throw new Error(`解析失败：${JSON.stringify(body).slice(0, 200)}`);
    if (body.status === "completed") {
      for (const out of body.output || []) {
        for (const content of out.content || []) {
          if (content.type === "zip_url") zipUrl = content.zip_url?.url || "";
        }
      }
      break;
    }
    onStatus?.("解析中…");
  }
  if (!zipUrl) throw new Error("解析超时或未返回产物");

  onStatus?.("下载解析产物…");
  const zipResp = await fetch(zipUrl, { signal });
  if (!zipResp.ok) throw new Error(`产物下载失败 HTTP ${zipResp.status}`);
  const files = await unzip(new Uint8Array(await zipResp.arrayBuffer()));
  // 产物可能是「每页/每节一个 md」，必须按序号合并，否则只有第一页
  const names = Object.keys(files).filter((n) => /\.(md|markdown)$/i.test(n));
  if (!names.length) throw new Error("产物中没有 markdown");
  const seq = (name) => {
    const match = name.match(/(\d+)(?=\.[a-z]+$)/i);
    return match ? Number(match[1]) : 0;
  };
  names.sort((a, b) => (seq(a) - seq(b)) || a.localeCompare(b));
  const decoder = new TextDecoder();
  const parts = [];
  let title = "";
  for (const name of names) {
    let text = decoder.decode(files[name]).trim();
    if (!text) continue;
    const lines = text.split("\n");
    // 去掉重复的一级标题（多页拼接时会重复出现）
    const head = lines[0]?.match(/^#\s+(.*)$/);
    if (head) {
      const value = head[1].trim();
      if (!title) title = value;
      else if (value === title) lines.shift();
      text = lines.join("\n").trim();
    }
    parts.push(text);
  }
  return parts.join("\n\n");
}
