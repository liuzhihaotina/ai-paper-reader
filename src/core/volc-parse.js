/** 火山引擎内容理解 API：上传 → 解析 → 轮询 → 取 markdown。 */

import { unzip } from "./zip.js";

const DEFAULT_BASE = "https://api.vikingdb.cn-beijing.volces.com/understanding-api/api/v3";

export async function volcParse(bytes, { baseUrl, apiKey, fileName = "paper.pdf", signal, onStatus, timeoutMs = 240000 } = {}) {
  const base = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${apiKey}` };
  onStatus?.("上传 PDF 到内容理解…");
  const form = new FormData();
  form.append("purpose", "user_data");
  form.append("file", new Blob([bytes], { type: "application/pdf" }), fileName);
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
  const mdName = Object.keys(files).find((n) => n.endsWith(".md"));
  if (!mdName) throw new Error("产物中没有 markdown");
  return new TextDecoder().decode(files[mdName]);
}
