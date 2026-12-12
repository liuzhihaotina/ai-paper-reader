/** 聊天模型识图能力探测：一张 16x16 纯红图 + 一句话问题。 */

export const PROBE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BAEiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=";

export function probeMessages() {
  return [{
    role: "user",
    content: [
      { type: "text", text: "What color is this image? Answer with one word." },
      { type: "image", mime: "image/png", base64: PROBE_PNG_BASE64 }
    ]
  }];
}

/** 模型"看到了但说看不到"的拒答模式。 */
export function looksLikeRefusal(text) {
  const value = String(text || "").trim();
  if (!value) return true;
  return /(cannot|can't|can not|unable|not able|no image|not provided|don't see|do not see|无法|不能|看不到|没有看到|未提供|不支持|没有图像|无法查看)/i.test(value);
}

/** 报错信息是否属于"不吃图"一类（而非网络/额度问题）。 */
export function looksLikeVisionError(message) {
  return /(image|vision|multimodal|modalit|picture|图片|图像|视觉|多模态)/i.test(String(message || ""));
}
