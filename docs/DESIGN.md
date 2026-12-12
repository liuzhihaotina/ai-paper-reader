# 设计与取舍（2026-12-11）

## 1. 需求边界

要的不是"PDF 翻译插件"，而是**在线阅读论文时的 AI 助手**，三个粒度：

1. **词**：双击单词，结合本句/本段/章节解释，而不是词典释义。
2. **段**：选中文字，翻译、解释、改写、拆公式、审稿。
3. **篇**：全文翻译、摘要/方法/创新/局限，以及带页码引用的多轮问答。

外加一个明确约束：**在线看 PDF**。用户在 arXiv 或网页 PDF 标签页时，扩展应能直接接管，不必先下载再上传。

## 2. 为什么没有直接 fork 现成项目

先验证了四个候选（仓库均存在，2026-12-11 用 `git ls-remote` 确认）：

| 项目 | 许可 | 实测结构 | 结论 |
| --- | --- | --- | --- |
| [open-immerse](https://github.com/wisdom-km/open-immerse) | MIT | 零构建 MV3；`pdf/viewer.js` 单文件 16.6k 行；含公式流水线、arXiv 源码、笔记、文献库 | 最接近，但二次开发要改一个 1.6 万行的阅读器；本项目的核心交互（双击取词）需要新增文字层命中路径 |
| [FluentRead](https://github.com/FluentRead/FluentRead) | GPL-3.0 | WXT + pnpm workspace，约 300MB 工作区，网页翻译强、PDF 为嵌框 | GPL 传染性 + 方向是"网页/文档翻译"，不是论文问答 |
| [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate) | AGPL-3.0 | Python 后端 + CLI/GUI/Docker，版面保持强 | 是翻译后端，不是阅读器；AGPL；不适合作为浏览器扩展底座 |
| [PaperBridge](https://github.com/haoyunLi/PaperBridge) | 未声明 | 原生 macOS 应用（Swift + Ollama） | 交互可参考，Windows 上不可用 |

**决定：从零实现一个薄的阅读器**（约 3k 行，含测试），只借用产品思路，不复制代码。原因：

- 交互保真：双击取词需要在 PDF.js 文字层上精确命中，自己控制 DOM 最稳。
- 可维护：核心逻辑（段落、切块、BM25、Prompt、Provider、缓存）全部纯函数，31 个单测覆盖。
- 许可干净：不引入 GPL/AGPL 代码；仅 vendor pdfjs-dist（Apache-2.0）与 markdown-it（MIT）。
- 零构建：`chrome://extensions` 直接加载目录，改完刷新即生效，适合长期迭代。

代价：没有 open-immerse 的公式裁图、arXiv 源码 KaTeX、笔记系统。这些列在路线图，不影响三档理解的主链路。

## 3. 架构

```
┌────────────────────────── reader.html（扩展页） ──────────────────────────┐
│  PdfViewer (PDF.js)            Sidebar                                  │
│  ├─ 懒渲染 canvas              ├─ 理解：词/选区 + 流式 Markdown          │
│  ├─ TextLayer（可选文字）       ├─ 问答：RAG + 页码引用                   │
│  ├─ 段落重建 → DocModel        ├─ 全文：摘要/方法/创新/局限/逐段翻译      │
│  └─ 双击/选区事件              └─ 设置：Provider / Embedding             │
└───────────────▲───────────────────────────────────┬──────────────────────┘
                │ IndexedDB                          │ port 流式消息
      docs / translations / vectors / vocab          ▼
┌──────────────────────── background/service-worker.js ─────────────────────┐
│ 唯一持有 API Key；唯一发 fetch；SSE 解析后按 delta 回传                     │
└───────────────────────────────┬───────────────────────────────────────────┘
                                ▼
             OpenAI 兼容 / Anthropic / Gemini / Ark Embedding
```

要点：

- **密钥不出 service worker**：页面只发"消息数组 + 参数"，SW 读 `chrome.storage.local` 组装请求。页面被 XSS 也拿不到 Key（扩展页本身 CSP 为 `script-src 'self'`）。
- **零构建**：ES modules + vendor 文件；无 Vite/WXT，减少升级与锁文件负担。
- **本地优先**：PDF 二进制、译文、向量、生词本都在 IndexedDB；`unlimitedStorage` 避免配额打断。

### 3.1 在线 PDF 的两种进入方式

- **手动**：`chrome.action.onClicked` 读取当前标签 URL，命中 `.pdf` / arXiv `abs|pdf` 就带 `?url=` 打开阅读器。
- **自动（可选）**：`chrome.webNavigation.onBeforeNavigate` 在主框架导航前拦截，由 `settings.autoOpenPdf` 控制；默认关，避免劫持用户下载。拦截目标只认 http(s) 与论文形态 URL，阅读器自身是 `chrome-extension://`，不会循环。

Chrome 内置 PDF 查看器是受保护页面，content script 无法注入；因此"接管"必须是换页面，而不是在原生查看器上叠 UI。

## 4. 文档模型：从文字层到可用上下文

`src/core/paragraphs.js` 是纯函数，输入 pdf.js `getTextContent()` 的 items：

1. **行聚类**：按基线 y 聚合，容差 `max(1.5, 行高×0.45)`；同一基线上按 x 间隙再切一次，避免把左右栏粘成一行。
2. **阅读顺序**：检测双栏（左右各有 ≥6 行且不跨中线），栏带内先左后右；通栏标题/图表切断栏带。
3. **段落**：行距 > `max(行高×1.9, 中位行距×1.35)`、跨栏、标题、短行句末等条件断段；行末连字符保留（`dot-product` 比自动断词常见）。
4. **章节**：编号标题正则 + 常见章节名 + 字号明显大于正文；标题作为 section 传播到后续段落。
5. **标题/摘要**：首页最大字号行组为标题；`Abstract` 标题后到下一个标题之间为摘要；兜底取首页前三段。

实测 arXiv 1706.03762：15 页、标题正确、章节与正文段落可用。复杂版面（跨栏图、脚注）仍是启发式，可能断段不准——但送给模型的永远是"句子 + 段落 + 章节 + 页码"，单段误差不会毁掉回答。

## 4.5 目录与链接

- **书签/大纲**：`pdf.getOutline()` → 递归平铺成 `{title, page, depth}`，顶部「目录」按钮打开抽屉；点击跳到目标页并高亮当前条目。没有 `/Outlines` 的 PDF 不显示按钮。
- **链接注解**：每页 `getAnnotations({intent:"display"})` 过滤 `subtype === "Link"`，用 `viewport.convertToViewportRectangle` 换算成 CSS 盒子，叠在文字层之上：
  - `dest` → `pdf.getDestination/getPageIndex` 解析页码，阅读器内跳转；
  - `url/unsafeUrl` → 只允许 http(s)，`chrome.tabs.create` 打开；
  - 链接层 `pointer-events: none`，只有 `.pdf-link` 自己接收点击，避免挡住正文的双击取词。
- 只在已渲染页面构建链接层，随懒加载逐页出现。pdf-lib 生成的测试 PDF 同时包含内部跳转、外部链接与书签，E2E 会逐项点击验证。

## 5. 三档 Prompt

`src/core/context.js` 集中管理，便于做 A/B：

- **词**：系统提示固定输出「文中义 / 词性读音 / 为什么是这个意思 / 搭配 / 例句」；用户消息附标题、章节结构、摘要、前后段、所在段落、所在句。
- **段**：动作映射到任务（translate/explain/simplify/formula/critique），要求"不要复述原文"。
- **篇**：检索片段以 `[第 N 页 · 章节]` 形式注入；系统提示要求 `[p.N]` 引用、证据不足要说明缺什么。
- **翻译**：`[[n]]` 编号协议批量翻译，解析失败自动降级逐段；每段独立缓存。

## 6. 检索：两套后端，一个接口

`src/reader/rag.js`：

- **默认 BM25**：`src/core/bm25.js`，k1=1.5/b=0.75；英文词 + 中文二元组；章节标题重复两次加权。中文问题先让模型输出英文关键词（一次廉价调用），解决"中文问、英文原文"的错配。
- **可选向量**：任意 OpenAI 兼容 `/embeddings`，或 **OpenViking 同款 Ark 多模态 embedding**（`doubao-embedding-vision-251215`，2048 维）。Ark 端点 `/api/v3/embeddings/multimodal` 一次只接受一条 `{type:"text"}`，因此按条请求、并发 3、逐段缓存；同一论文第二次提问不再付费。
- 向量索引首次建立时按 8 条一批向页面汇报进度；失败自动回退 BM25，不阻塞问答。

## 7. 缓存与成本

| 数据 | 键 | 位置 |
| --- | --- | --- |
| 论文原文 | docId | IndexedDB `docs` |
| 段落译文 | `t:docId:lang:hash(model+text)` | `translations` |
| 段落向量 | `docId:model:hash(hash+model)` | `vectors` |
| 生词 | 自增 UUID | `vocab` |

同一段落在换模型后会重新翻译（符合预期）；换问题不会重复翻译。全文翻译可中断，已完成的段落保留。

## 8. 测试策略

- **单元**（31 个）：分句/缩写、分词、行聚类、双栏顺序、段落合并、标题/摘要、切块、BM25、三家 Provider 的请求与 SSE、Prompt 上下文、翻译编号解析、设置夹取、IndexedDB、导出、URL 归一。
- **E2E**：Chrome for Testing + 本地假模型（OpenAI 兼容 SSE）。真实链路：加载扩展 → 上传 PDF → 双击取词（断言 Prompt 含句子/段落/页码）→ 问答（断言检索片段与引用）→ 全文翻译（断言译文与导出按钮）→ `?url=` 在线 PDF。截图在 `tests/.tmp/`，跑通版本存 `docs/assets/`。
- 为什么用 Chrome for Testing：品牌 Chrome 137+ 移除了 `--load-extension`，headless 无法加载未打包扩展。
- 额外做过一次真实链路验证（不入库、不写死密钥）：DeepSeek `deepseek-chat` 流式取词 0.8s 返回；中文提问走 Ark `doubao-embedding-vision-251215` 向量检索，3 个段落入缓存，回答带 `p.1 / p.2` 引用。

## 8.5 修缮批（2026-12-11 晚）

- **生词本闭环**：原来只写不读。新增「生词」tab（列表/删除/清空/CSV 导出，BOM+引号转义）；流式未结束时保存，释义兜底取已渲染文本（真机发现的缺陷）。
- **停止生成**：`streamInto` 的 AbortController 本来就存在，缺的是 UI。按容器映射三个停止按钮（理解/问答/全文），`toggleStopButtons` 统一开关；问答停止时提交按钮换回。停止的部分回答保留并入历史——它仍是有效的对话上下文。
- **问答历史持久化**：IndexedDB 升 v2 加 `chats` store（keyPath=docId，最多 30 轮）；`?doc=` 重开自动恢复；「清空对话」同步删库。旧库升级只建新 store，不动已有数据。
- **扫描版检测**：全文段落字符数 ≤40 视为无文字层，sticky 横幅明示"取词/翻译暂不可用"，不再静默失败。
- **键盘**：Enter 发送（`event.isComposing` 防 IME 误发）、←/→ 翻页（输入框聚焦时不抢）、Ctrl+滚轮缩放（passive:false 才能 preventDefault）。

## 8.6 三功能批（2026-12-11 深夜）

- **图片消息统一格式**：`{type:"image", mime, base64}`，`normalizeContent` 转成 OpenAI `image_url` / Anthropic `source.base64` / Gemini `inline_data`。视觉模型复用聊天接口与密钥，只换模型名（`settings.visionModel`），避免第二套凭据。
- **扫描版 OCR**：逐页检测文字层字符数 <20 → 扫描页清单 + 横幅。`pageImage()` 离屏渲染 ≤1600px JPEG → `ocrMessages` 整页转写 → 空行分段 → 注入 `model.pages[i].paragraphs` → `refreshDocParagraphs` 重建索引/章节/摘要 → 重建检索器。转写按 `ocr:docId:page:hash(visionModel)` 缓存，重开自动恢复。页下插入 `.ocr-block`（可选中文本），双击/选区事件与文字层共用同一套处理。
- **翻译范围**：章节选项来自 `model.sections`（文档顺序），页范围 = 本节首页到下一节首页-1；另支持自定义页码。过滤只影响送翻的段落，缓存键不变，故翻过的章节再翻全文不重复付费。首页 Abstract 之前的标题/作者行不进选项。
- **框选**：顶栏开关进入裁剪模式，fixed 覆盖层拖矩形 → `cropRegion` 找重叠最大的已渲染页 canvas 按比例截取 → `visionMessages` 带图流式解释；上下文卡片显示缩略图。Esc 取消。
- **真实论文暴露的两个启发式缺陷（已修）**：
  1. 段落断段的中位行距被图表/页底大空隙抬高 → 改用 ≤2.2×行高的"正常行距"子集求中位数；
  2. 编号章节正则 `^\d+...[A-Z]` 误中公式行 "32D latent 256D OmniUAS" → 数字后必须跟点或空白；字号标题分支追加标题式大小写校验（连接词 for/of/with 等豁免）。

## 8.7 视觉路由：独立接口 + 自动探测回落（2026-12-11 深夜）

- **优先级（用户确认的语义）**：聊天模型始终优先；视觉模型只是"聊天不会识图"时的备用。`visionBaseUrl/visionApiKey/visionKind` 留空回落聊天配置；聊天与视觉可以是不同厂商。手动勾选"聊天支持识图"但实际 400/视觉类报错时，也会回落视觉并纠正结论（runChat 重试一次）。
- **自动探测**：`resolveVision()` 在 SW 里决策——`chatCanSee` 已确认→聊天；`chatVisionFailed` 已确认→视觉；未知→用 `probeMessages()`（16×16 纯红 PNG + "What color…"，maxTokens 24）非流式试聊天：
  - HTTP 400 或报错含 image/vision/多模态 → 不会识图；
  - 200 但回答命中拒答模式（cannot/无法/看不到…）→ 不会识图；
  - 正常回答 → 能识图。
  结论经 `learnVision()` 写回 `chrome.storage.local` 并推 `visionLearned` 给页面更新 UI；网络等临时故障不下结论。
- **协议错配防护（2026-12-12 用户 422 截图）**：视觉协议不再无条件跟随聊天协议——`visionBaseUrl` 存在时按主机推断（anthropic.com / generativelanguage → 对应协议，其余 openai），显式 `visionKind` 优先；`normalizeContent` 另做双向兜底转换，任何内部/跨厂商图片形状都不会以错误变体上线。
- **三层自愈（2026-12-12 第二张 422 截图后）**：① `effectiveKind` 按主机纠正线上协议（anthropic 配到兼容接口/代理→openai；显式 visionKind 仍尊重）；② 形状类报错（`looksLikeShapeError`）自动 `flipKind` 重试，URL 随协议切换（/chat/completions ↔ /v1/messages）；③ 聊天 200 但拒答（`looksLikeRefusal`）→ 推 `restart` 让页面清屏 → 回落视觉模型重来并纠正结论。三条路径都有 E2E 与真机验证。
- **缓存键**：OCR 缓存键含路由目标的 model+baseUrl，探测结论翻转后最多重 OCR 一次，不会串用别家的转写。
- **真机三路径**：DeepSeek-chat 现已支持识图（探测答 Red）→直用聊天；qwen3-coder-flash 回 "I cannot see…" →回落；qwen-long 对图片 content 直接 400 →回落。回落 OCR 均 9s 级成功。
- 设置页保留手动勾选（跳过探测）与「重新探测」按钮，自动结论透明可见。

## 8.8 公式渲染（2026-12-12）

模型回答含 LaTeX 时原先显示源码。`core/math.js` 的 `createRichRenderer`：**先**把 `$$…$$ / $…$ / \[…\] / \(…\)` 抽成 `@@MATHn@@` 占位（代码围栏整段豁免），**再** markdown 渲染，**最后**回填 `katex.renderToString`。顺序关键：若先 markdown，`J_H` 的下划线会被当成斜体标记破坏 TeX。KaTeX 抛错降级 `<code>`。vendor KaTeX 0.18.7（MIT，woff2 字体）。

## 8.9 知识库目录镜像（2026-12-12）

扩展不能写任意磁盘路径，用 **File System Access API**：`showDirectoryPicker` 选一次目录，句柄存 IndexedDB `fs` store；`FsSync` 串行化写入，每篇 `slug(title)-docId8/` 子文件夹 + 根 `index.json`。文件清单由纯函数 `core/fs-cache.js` 生成（便于单测）。自动同步在 putDoc/翻译/OCR/问答/生词/全文理解后防抖触发；「全量同步」对未打开的论文用 pdf.js 重解析 bytes 再镜像。**权限不跨浏览器会话保留**：本会话首次用户手势自动 `requestPermission` 弹授权泡，无需手动找按钮。后端可注入（`window.__APR_FS_BACKEND__`）供 E2E 断言文件清单。浏览器 IndexedDB 仍是主存储，目录是镜像/知识库出口。

## 8.10 磁盘为主存储（2026-12-12）

`store.js` 门面：默认 idb 后端；`fsPrimary && fs.ready` 切 disk 后端（`DiskStore`）。disk 每篇目录存 `meta.json / paragraphs.json / cache.json(translations+ocr+vectors) / qa.json / vocab.json / overviews.json / paper.pdf`，内存态 + 300ms 防抖落盘（生词立即落盘保证读己写）。`migrateIdbToDisk` 开启时搬旧缓存并清 IDB。镜像 markdown 写入 `prune:false`，不删结构化文件。未选目录时 `pruneIdb(keep=30)` 淘汰最旧。reader/translate/rag 统一改走门面，业务代码不感知后端。E2E 用 sessionStorage 持久化的假后端模拟跨页/跨会话，双模式断言。

## 8.11 讲图与富讲解渲染（2026-12-12，0.4.0）

- 框选默认动作 `figure`：prompt 要求按子图/坐标轴/图例/趋势逐块讲，并说明支撑哪个论点；chips 保留拆公式/解释/翻译/审稿。
- `RICH_HINT` 注入 vision/selection/qa/overview 系统提示：鼓励 ```svg 示意图、```html 静态排版、表格、$公式$。
- 渲染管线 `createRichRenderer`：先抽 svg/html 围栏与裸 `<svg>` → 再抽数学占位（代码围栏豁免）→ markdown → 回填。SVG 经 `sanitizeSvg` 白名单（绘图标签≤3000 节点，去 script/foreignObject/on*/javascript:/外部 href），HTML 进 `sandbox=""` iframe（无脚本、无同源），二者都不给 XSS 面。
- 真机：Kairos Figure 5 讲图输出 1 个自绘 SVG + 4 表格 + 13 KaTeX；E2E 断言消毒与 sandbox。

## 9. 风险与后续

- 扫描版 PDF 无文字层：需要 OCR；当前会提示"无文字层"。
- 公式/图表：文字层质量差，下一步接视觉模型或 PDF 裁图。
- 双栏/脚注段落：启发式误差；可用版面模型（如 DocLayout）替换。
- 首次向量索引耗时：可改为后台预建或仅索引摘要/方法章节。
- 多文档库、Zotero、引用高亮：产品化方向，但会显著增加存储与 UI 复杂度，暂缓。
