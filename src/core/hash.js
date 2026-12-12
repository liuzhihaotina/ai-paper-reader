/** 内容指纹：同一份 PDF 无论打开几次都得到同一个 docId。 */
export async function contentId(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
