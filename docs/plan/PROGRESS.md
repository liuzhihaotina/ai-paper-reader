# PROGRESS · AI 论文阅读助手

> 单一活文档：做到哪更新到哪。状态：✅ 完成并验证 / 🔧 进行中 / ⏳ 待做 / 🧱 阻塞 / ❌ 不做。
> 验证口径：「单测」= node --test；「E2E」= Chrome for Testing + 本地假模型；「真机」= 真实 Chrome + DeepSeek/Ark 真实 API。

## 目标与判据

在 Chrome 里在线读 PDF 论文，三档 AI 理解（词/段/篇）可用、可追问、可回溯。
判据：真实论文（arXiv 1706.03762 / Kairos3.2）上取词、问答、翻译、目录跳转全部走通，且交互不卡手。

## 进展状态表

| 项 | 状态 | 验证 | 备注 |
| --- | --- | --- | --- |
| MV3 扩展骨架 + PDF.js 阅读器（懒渲染/文字层） | ✅ | E2E+真机 | 零构建 |
| 在线 PDF：图标接管 / ?url= / 自动接管开关 | ✅ | E2E+真机 | 自动接管默认关 |
| 双击取词 → 语境解释（句/段/章节/摘要） | ✅ | E2E+真机 | DeepSeek 0.8s 首答 |
| 选区浮条五动作 + 可退出（✕/Esc/点空白） | ✅ | E2E+真机 | 修复过 [hidden] 被 display 覆盖 |
| 页码输入回车跳转（越界夹取） | ✅ | E2E | 即时滚动 |
| 目录抽屉（PDF 书签）+ 内部/外部链接注解 | ✅ | E2E+真机 | Kairos3.2 69 页目录层级正确 |
| 全文翻译（分批/缓存/中断/导出双语 MD） | ✅ | E2E | 段落级缓存 |
| 论文问答 RAG：BM25 + 中文查询改写 | ✅ | E2E | |
| Ark 多模态 embedding（OpenViking 同款）+ 缓存 | ✅ | 真机 | 2048 维，单条并发 3 |
| 问答带页码引用、点击跳页 | ✅ | E2E+真机 | |
| 生词本：保存/列表/删除/清空/CSV 导出 | ✅ | E2E+真机 | CSV 带 BOM；流式中保存兜底取已渲染文本 |
| 停止生成（理解/问答/全文三处） | ✅ | 真机 | 停止后文本不再增长；部分回答保留入历史 |
| 问答历史按论文持久化（IndexedDB v2） | ✅ | E2E+真机 | ?doc= 重开恢复；清空对话同时删库 |
| 无文字层（扫描版）检测横幅 | ✅ | 单测环境 | OCR 未做，明确提示 |
| Enter 发送（IME 安全）/ ←→ 翻页 / Ctrl+滚轮缩放 | ✅ | 真机 | Shift+Enter 换行 |
| 扫描版 OCR（视觉模型转写） | ✅ | E2E+真机 | qwen3-vl-plus 真机 9.7s/页；结果缓存、注入检索、OCR 块可双击取词 |
| 公式/图表框选 → 多模态 | ✅ | E2E+真机 | 顶栏「框选」拖矩形；Kairos p.24 真机识别正确 |
| 翻译按章节/页码范围 | ✅ | E2E+真机 | Kairos Introduction p.4–6 共 19 段 24.8s；段落缓存复用 |
| 视觉接口独立 Base URL/Key/协议 | ✅ | E2E+真机 | 留空回落聊天配置；跨厂商真机验证 |
| 识图能力自动探测 + 主动回落 | ✅ | E2E+真机 | 16x16 红图探测；结论写回设置不再重复探测；真机三路径：DeepSeek 能识图直用 / coder-flash 拒答回落 / qwen-long 400 回落 |
| 输出截断检测+继续+上限可调 | ✅ | E2E+真机 | 默认 8192；finish_reason=length 检测→提示+继续(续写不重头)；真机 42 KaTeX 完整收尾 |
| 截断自动续写+合并重渲染 | ✅ | E2E+真机 | 默认自动续写≤3轮；续写用原始文本合并整体重渲染(跨表格截断不坏)；真机 1024 上限强制截断→自动续出 51 KaTeX 完整答案 |
| 上限放开自动探顶 | ✅ | E2E+真机 | maxTokens=0 从 32000 折半探模型上限并记住(modelCaps)；真机 DeepSeek 探到 8192 完整输出 |
| 解读/问答工具循环(read_paper/fetch_url) | ✅ | E2E+真机 | 模型自主读全文/抓链接；真机 read_paper 补全截断公式；SW 心跳保活防 MV3 空闲杀 |
| 中文复原(抹字回填/SVG) | ❌ 回退 | | 用户放弃：密集图抹字/对齐达不到可用质量；删除 inpaint/recreate/OCR 服务全链路 |
| 批注引擎立项（官方 PDFViewer 方案） | ✅ | 调研+spike | 见 `docs/plan/ANNOTATION-PROJECT.md`：复用官方 AnnotationEditorLayer，不继续自研打补丁 |
| 悬停气泡内容修正 | ✅ | E2E | 只展示完整批注文字（不截断、不夹带原文/标签）；无批注文字的标注悬停不显示气泡 |
| 批注不挡选词/翻译 + 悬停完整气泡 | ✅ | 真机+E2E | `.anno-mark` 改 `pointer-events:none`；页面级命中检测实现悬停完整气泡（长备注不截断，可滚动）与点击跳卡片 |
| 问答 422(model 是对象) | ✅ | 单测+真机 | toolLoop 的 model 既当论文模型又当聊天模型覆盖，把论文对象发成 `model`；拆成 paperModel / model，SW 只接受字符串覆盖 |
| 批注重开后立即可见 | ✅ | 真机+E2E | 页面渲染完成回调触发覆盖层重绘；磁盘模式批注双写 IndexedDB 镜像，句柄未授权也能先渲染 |
| 标注模式滚轮翻页 | ✅ | 真机+E2E | 浮层转发 wheel 到阅读区；Ctrl+滚轮仍缩放 |
| 选区工具条新增「追问」 | ✅ | E2E | 与 解释/大白话 同栏；点击后把选区设为上下文并聚焦追问输入框（不立即请求模型） |
| 文段追问显示引用文段 | ✅ | E2E | 问答回合上方新增引用块（页码/章节 + 引用原文），历史持久化与重开后恢复 |
| 已有批注改格式/颜色 | ✅ | E2E | 批注卡片新增「格式」(高亮/划线/框注) 与颜色选择；点击页面批注跳卡片后即可改；划线→其它格式自动补高 12pt |
| 批注颜色 + 连续标注 | ✅ | 真机+E2E | 5 色板（黄/绿/蓝/粉/紫）记忆选择；标注后工具保持激活可连续标；新增「选择」按钮回默认模式 |
| 拖标注时文字被选中（漂移） | ✅ | 真机+E2E | `body.annotating` 禁 `user-select` + 清空选区 + `touch-action:none` |
| 标注改为浮层拖框（不动原文） | ✅ | E2E+真机 | 高亮/划线/框注统一在浮层拖框；划过即标注，不依赖文字选中；高亮取拖框区域、划线取底边细线；区域内文字仅作为 AI 解释上下文 |
| 划线位置修复 | ✅ | E2E | 划线改为贴文字底部（原按 rect 顶部绘制，画到了文字上方）；E2E 断言线在文字下半部 |
| 批注交互（工具优先）+ 侧栏工具条 | ✅ | 单测+E2E+真机 | 按 Acrobat/WPS 习惯：先点工具再选文字；按钮从顶栏移入「批注」页；去掉手绘 |
| 批注：高亮/划线/框注 + 导出 | ✅ | 单测+E2E+真机 | 坐标存 PDF 点(缩放无关)；侧车 annotations.json；侧栏列表跳转/备注/AI解释；pdf-lib 导出新 PDF（中文备注不写入 PDF 字体） |
| 火山内容理解增强解析(选项A) | ✅ | E2E+真机 | files→responses→zip→markdown; 顺序/章节/公式以火山为准+页码回填; 按docId缓存; 真机69页25.4s章节页码正确 |
| 涂抹命中率(长span/竖排) | ✅ | 单测+真机 | 阈值改 min(45%宽, ~3字宽); 旋转/竖排文字退回几何相交兜底; 真机三处涂抹命中 7/2/2 处 | 光标=同色同透明度同宽圆点(24px, 与笔刷一致); 画布提到模块级+enterPaint 重建修复"松手才见笔迹" | 画笔光标 18px 笔形; 只译涂抹文字+段落仅参考(不扩句防增译); 无汉字自动强制中文重试 | 画笔 SVG 光标替代十字; 只涂缩写/单词时扩到整句再翻译; pure 翻译强制中文（缩写写「中文（English）」不得原样返回英文）| canvas 画圆头笔刷轨迹消除断笔; 命中改"笔刷圆∩字符水平带覆盖≥45%宽"; 细横拖能选中; 真机3处命中译文正确 |
| 涂抹翻译(拖抹正文→侧边栏纯译文) | ✅ | E2E+真机 | 拖抹有黄色实时笔迹; overlay user-select:none 防提示文字被选中; 支持 .ocr-block 文本; 纯图片区提示改用框选 | paint.js 笔画×文字层span求交(>25%覆盖); 黄色涂抹痕+清除; 真机正文段落译文正确 |
| 本地OCR精确框+整框抹净+带id批量翻译 | ❌ 随复原回退 | | RapidOCR ONNX 服务(8766, PNA头)给像素框; 整框填背景抹净; 带id批量翻译防错位; 补抹轮OCR优先; 真机引号句原位中文 |
| 抹字回填整图识别修复+删SVG入口 | ✅ | E2E+真机 | 根因整图JSON超上限截断→解析空; 紧凑JSON(去en)+16000上限+截断逐条容错+零结果重试; 删SVG重绘chip/兜底; 真机整图全面板中文回填 |
| 复原中文图=像素抹字回填(路线A) | ✅ | E2E+真机 | 视觉模型返回 box+zh JSON→canvas 采样背景抹字+原位回填中文, 原图像素全保留; SVG重绘降为备选chip; 真机 Figure 1 标签原位替换 |
| 复原中文图只图无文+截断重画 | ✅ | E2E+真机 | recreate 只输出闭合 SVG(≤200元素含全部子图/数据系列); 截断不续写改整体重画≤2次; 未闭合围栏自动闭合渲染; 真机仅图标签105字符无散文 |
| 复原中文图 + 独立重新解读按钮 | ✅ | E2E | 翻译图中文字改为 recreate: SVG 重绘原图仅英译中不讲解; 重新解读独立按钮(ctx 头部)语义明确 |
| 解读缓存(同框选不重生成) | ✅ | E2E | 键=docId+图哈希+action+model; 命中显示缓存提示; 「重新生成」chip/按钮显式刷新; 去掉解释chip与结合图发问chip(留输入框) |
| 解读/解释语义区分 + 结合图发问 | ✅ | E2E | 解读=结构化深读, 解释=大白话≤3要点; 追问带框选图+全文工具进问答页(缩略图); chips 带 tooltip |
| 框选讲图 + 图文并茂渲染 | ✅ | E2E+真机 | 解读动作默认(自动判图/公式/表格)；SVG 消毒内联、HTML 沙箱 iframe、表格/KaTeX；真机 Figure 5 与式(1) 均正常 |
| 回答公式 KaTeX 渲染 | ✅ | E2E+真机 | 先抽数学占位再 markdown 再回填，下标不被当斜体；代码围栏豁免；真机 35 个 KaTeX 节点 |
| 知识库目录镜像（D 盘每篇子文件夹） | ✅ | E2E+真机 | File System Access；meta/paragraphs/translations/ocr/qa/vocab/overview + 根 index.json；真机 Kairos qa=1 trans=19 落盘 |
| 磁盘为主存储（IDB 只留句柄） | ✅ | E2E 双模式 | store.js 门面 idb/disk 双后端；disk 每篇 meta/paragraphs/cache/qa/vocab/overviews.json + paper.pdf；开启时自动迁移 IDB；E2E 断言 IDB 0 篇 |
| 未选目录时 IDB 自动淘汰 | ✅ | 单测+E2E | 保留最近 idbKeep(默认30) 篇，超出删最旧含其缓存 |
| 历史/?url= 缓存优先（多级匹配） | ✅ | 单测+E2E | source→arXiv ID→文件名；老缓存无 source 也命中；命中后回填 source |
| 配置自动保存/新标签继承 | ✅ | E2E | 改动 400ms 防抖写 chrome.storage.local；新标签断言继承模型名 |
| 同文唯一文件夹（内容哈希 docId） | ✅ | E2E 双模式+离线真机 | 随机 docId 改 SHA-256 前32位；disk flush 复用已有目录；合并重复按钮+离线脚本；真机 D 盘 15 目录→2 篇 |
| 翻译流式上屏 | ⏳ | | 当前批量非流式 |
| 术语表 / 全文翻译一致性 | ⏳ | | |
| Zotero / 生词本 Anki 导出 | ⏳ | | CSV 已可手动转 |
| 桌面应用 / 非 Chrome 形态 | ❌ | | 用户明确排除 |

## 2026-12-16 批注不拦截文字操作 + 悬停完整批注

> 追加（同日）：用户确认要的是**原来的"悬停只展示批注"**——只是原来原生 title 把批注文字截断了。最终改为：气泡只输出批注文字本身（完整不截断），不显示类别/页码/原文/「备注」标签；没有批注文字的标注（如只画了绿色高亮）悬停不显示气泡。
>
> 真机（正常 Chrome + arXiv 论文）：批注页 5 色可选、连续标注、悬停完整原文、在已有高亮上拖选弹出 翻译/解释/大白话/拆公式/审稿视角 工具栏均通过。


- 之前 `.anno-mark` 是 `pointer-events:auto`，盖住文字层导致批注区域无法双击取词、无法选中翻译/解读
- 改为标记层全部 `pointer-events:none`；改由 `pages` 上的 mousemove/click 用 PDF 坐标做命中检测：
  - 悬停显示自定义气泡 `#annoTip`，展示类别/页码 + **完整备注 + 完整原文**（不截断，超长可滚动，自动避让视口）
  - 无选区时点击标注区域 → 跳到「批注」页对应卡片
  - 标注模式下自动隐藏气泡，不干扰拖框
- 真机：高亮内双击 `steerability` 正常出词义卡（理解页）；悬停显示 191 字完整备注
- E2E：批注区域可拖选文字、悬停气泡含完整长备注

## 2026-12-16 问答 HTTP 422（model: invalid type map）

现象：翻译一段后接着在「问答」追问，报 `HTTP 422 ... model: invalid type: map, expected a string at line 1 column 9`。

根因：`toolLoop({ model: state.model })` 里 `model` 身兼两职——`execTool(read_paper)` 需要的是**论文模型对象**，而 `client.chatRaw({ model })` 又把它当聊天模型覆盖传下去；开启「检索原文」走工具循环时，请求体 `model` 变成 `{title, paragraphs...}` 对象，DeepSeek 反序列化失败。

修复：
- `tools.js` 拆参：`paperModel` 只给 `execTool`，`model` 只给 `chatRaw`（新增单测 `tests/tools.test.js` 断言聊天 model 不被论文对象覆盖）
- `reader.js` 两处调用改传 `paperModel: state.model`
- `service-worker.js` 防御：`message.model` 非字符串一律忽略，回退 `settings.model`
- 真机 DeepSeek + 「检索原文」勾选追问「什么是自回归」正常返回

## 2026-12-13 批注可见性 / 滚轮

- 重开后看不到旧批注：`restoreAnnotations` 早于页面 canvas 渲染，`renderAnnotations` 跳过无 canvas 的页且不再重试 → 新增 `onPageRendered` 回调 + 60ms 去抖重绘
- 磁盘模式首屏不可见：FS 句柄权限不跨会话，未授权时读不到 `annotations.json` → 批注双写（IndexedDB 镜像 + 磁盘），`getAnnotations` 优先读镜像
- 标注模式滚轮失效：浮层吃掉 wheel → 转发到 `#pdfPane.scrollBy`；Ctrl+滚轮仍走缩放

## 2026-12-13 批注颜色 / 连续标注

- 颜色：5 色板，选中项高亮，写入 `localStorage.apr:annoColor`；新建标注带 `color`，渲染与导出共用
- 连续标注：`pointerup` 不再清空 `annoMode`，工具保持激活；提示改「可连续标注」
- 新增「选择」按钮（`data-anno="none"`）回到默认模式；Esc / 再点同一工具也可退出
- 修回归：浮层保持激活后 `elementFromPoint` 命中浮层，页面判定退化到"左上角包含"→ 标到第 1 页；改为四边界点命中 + 页面全包含兜底

## 2026-12-13 批注引擎立项 + 选择漂移修复

### 立项

新建 `docs/plan/ANNOTATION-PROJECT.md`：自研批注已到维护上限（漂移/吸附/能力），立项评估复用 or 二开。

调研结论（GitHub API 实测）：**复用官方 `PDFViewer` + `AnnotationEditorLayer`（Apache-2.0，已 vendor 4.10.38）**；Laomai-codefee/pdfjs-annotation-extension（Apache-2.0，★330）作为二开参考；Submitty/pdf-annotate.js（MIT，★297）版本不匹配；AGPL 项目排除。

可行性 spike：官方 UIManager 依赖 eventBus/viewer/pdfDocument/annotationStorage 整套环境，`new AnnotationEditorUIManager({container,signal})` 直接报 `_on` 未定义 → 不能抠出来塞进自研渲染器，必须整套用官方 viewer。

里程碑 M1（vendor 官方 viewer 只读渲染）→ M2（批注）→ M3（迁移/导出）→ M4（默认切换），带 `annoEngine` feature flag 可回滚。

### 漂移修复

拖框标注时底层文字被选中。修：`pointerdown` 加 `body.annotating` 并清空选区，CSS `user-select:none !important`，`pointerup` 移除并再次清空；overlay `touch-action:none`。真机断言拖拽后 `getSelection()` 为空。

## 2026-12-13 批注交互重做 + 可复用项目调研

### 交互（按 Adobe Acrobat / WPS 习惯）

- 工具优先：先在「批注」页点「高亮」/「划线」，再在页面上选中文字即标注；工具保持激活直到 Esc 或再点一次
- 按钮全部移入侧栏「批注」页，顶栏不再堆叠；顶部只留打开/目录/框选/涂抹/页码/缩放
- 去掉「手绘」（用户认为生硬不实用）
- 框注仍为「点工具 → 拖框 → 侧栏写备注」

### 标注方式改为浮层拖框（2026-12-13 晚）

用户反馈"选中文字容易误选，应该浮在 PDF 上面、动的是页面表层"：
- 高亮 / 划线 / 框注 统一改为**在浮层上拖框**，完全不动文字层，不依赖文本选区
- 高亮 = 拖框区域；划线 = 拖框底边一条细线；框注 = 矩形 + 备注
- 拖动区域内若含文字，收集为 `text` 供「AI 解释」，仅作上下文、不影响标注几何
- 修复：此前只有框注模式会调用 `enterAnnoMode`，高亮/划线的浮层尺寸为 0 → 统一调用

### 可复用/借鉴项目调研（2026-12-13）

| 项目 | 许可 | 说明 | 结论 |
| --- | --- | --- | --- |
| pdfjs-dist `web/pdf_viewer.mjs`（官方 PDFViewer，含 `AnnotationEditorUIManager`） | Apache-2.0 | 官方完整查看器，原生高亮/自由文本/墨迹/图章、撤销、resize | **最成熟**；但要替换现有渲染层，属大重构，可作后续升级路径 |
| taoky/pdf-annotate.js（Submitty 分支） | MIT | 专门的 PDF.js 批注层，高亮/文本/区域等 | 可借鉴坐标与命中实现；维护度一般（★19） |
| inkbar/inkbar | MIT | TS 全功能 PDF 查看+编辑（批注/表单/涂黑） | 新项目 ★0，代码可读但成熟度未知 |
| @pdf-annotator/pdf-annotator | 见 npm（0.1.14） | 框架无关、基于 PDF.js 的批注库 | 版本极早，依赖风险高 |
| react-pdf-highlighter | MIT ★1415 | 侧车高亮 + 侧栏列表 | 架构最贴（我们已采用同样思路） |

结论：现有轻量实现（自建覆盖层 + PDF 点坐标 + 侧车存储）已满足高亮/划线/框注/导出，暂不迁移；若后续要"原生编辑体验 + 写回 PDF"，优先评估官方 PDFViewer 迁移。

## 2026-12-13 火山解析修复

| 问题 | 根因 | 修法 |
| --- | --- | --- |
| 上传 400 `unsupported file type` | 把论文标题当上传文件名（含 `:`、无 `.pdf` 后缀），火山按扩展名判类型 | `safeUploadName` 清洗 + 强制 `.pdf` |
| 只有第一页内容 | 产物是「每页一个 md」，只取了第一个 | 按序号合并所有 md，去重重复一级标题 |
| 章节全落 p.1–69 | 多页 md 拼接后无页码；按前缀匹配误配 | 页码用「标题→PDF 标题匹配」为主、段落按字符量比例映射为辅；页眉式重复标题不再切章 |
| 章节范围虚高/错误 | 用段落页码 min/max 求范围 | 范围 = 本节起始页 → 下一节起始页-1 |
| 解析 65–200s 无法中止 | 无取消入口 | 顶栏「停止解析」按钮 + AbortController；换论文自动中止 |

验证：84 单测；真机 Kairos 69 页，章节正确（Introduction 4–6、2.1 7–8、2.2 9–11…）。

### 火山解析缓存（2026-12-13）

- 键：`volc:${docId}:${hash(baseUrl)}`，值：合并后的 markdown；docId 是 PDF 内容哈希，同文件恒定。
- 存储：IndexedDB `translations` store / 磁盘模式 `cache.json`，随知识库目录持久化。
- 行为：命中直接复用（toast「复用火山解析缓存」），不调 API；换 baseUrl 自动失效；设置页可「清除本篇缓存并重新解析」。
- 真机：首次 58.5s（69 页），二次打开 **0.0s**。
- E2E：同篇二次打开断言 `/responses` 请求数不增（修正了此前 volcBaseUrl 误用 `/v1` 导致测试假通过的问题）。

## 2026-12-12 批注 A′（原生体验 + 侧车存储）

调研结论：pdf.js 4.10 已导出 `AnnotationEditorLayer/AnnotationEditorType`（Apache-2.0），但其 `AnnotationEditorUIManager` 需要 PDFViewer/eventBus/altTextManager 等一整套依赖，接入自定义渲染器成本高；改为自建批注层 + PDF 点坐标存储（等价体验、零重写渲染管线）。

- 数据：`core/annotations.js` 统一 `{id,kind,page,rects|points,color,text,note,createdAt}`，坐标用 PDF 用户坐标（点，原点左下），缩放/滚动无关；`mergeAdjacentRects` 合并同行框。
- 交互：选中文字 → 高亮/划线；框注拖框（不阻塞：直接聚焦侧栏备注框）；手绘；Esc 取消。
- 渲染：每页 `.anno-layer` 覆盖层，`pdfToCss` 换算，缩放后重绘。
- 存储：IndexedDB v4 新增 `annots` store；磁盘模式写 `annotations.json`；沿用 store 门面与知识库镜像。
- 导出：`core/pdf-export.js` 用 pdf-lib 绘制高亮/下划线/框/手绘，生成**新 PDF**（原文件不动）；pdf-lib 内置字体仅 WinAnsi，中文备注不写入 PDF（仍保留在侧车）。
- 验证：81 单测 + E2E 双模式（高亮/框注/持久化断言）+ 真机导出 34MB 带批注 PDF 成功。

## 2026-12-12 整理与缺陷修复（体检批）

| 缺陷 | 性质 | 修法 |
| --- | --- | --- |
| `state.docSource` 跨论文泄漏 | 状态污染：先看在线论文再开本地文件，会继承旧 source，缓存匹配误命中 | 打开时重置为 `source \|\| ""` |
| 删除/淘汰论文不清理译文/向量/OCR | 存储泄漏：IDB 里译文与向量永久累积 | 新增 `deleteDocCascade`（按前缀清 t:/ocr:/向量/问答），`pruneIdb` 改走级联 |
| 知识库 markdown 镜像静默缺失 | 功能失效：`syncPaperNow` 需要 model，`scheduleSync` 常拿不到 → 直接 return，只写结构化文件 | `collectPaper` 回落读取已存 `paragraphs.json`；跳过时打日志 |
| 换论文时在途生成串台 | 竞态：旧流继续写入已清空的容器 | `state.controllers` 登记所有 AbortController，`resetPanels` 调 `abortAllStreams` 并重置 qaBusy/translating |
| `?url=` 缓存命中但无 bytes 时不回退下载 | 假成功 | 命中前校验 `doc.bytes`，缺失则继续下载 |
| `syncAllPapers` 重解析缺 cMap/字体参数 | 部分 PDF 解析失败 | 补 cMapUrl/standardFontDataUrl/isEvalSupported |
| 视觉/火山缓存键未含 provider | 换 baseUrl 后命中旧结果 | 缓存键加入 baseUrl（视觉 stamp、火山 baseUrl hash） |
| `updateFsIndex` 每篇都全量 listVocab | O(n²) 磁盘/IDB 读 | vocab 只取一次再分组 |
| 死代码 | 维护噪音 | 删 `recreateRetries`、`.recreate-img`、`ANSWER_LANG`、无引用导出 |

验证：76 单测 + E2E 双模式（含新增「级联删除」单测与「换论文中止在途生成」E2E）全过。

## 下一步

1. 术语表 / 全文翻译一致性约束。
2. 段落重建启发式改进（双栏复杂版面仍可能断段不准）。
3. Zotero / 生词本 Anki 导出。

## 变更日志（只追加）

- 2026-12-11 立项；零构建 MV3 + PDF.js 阅读器 + 三档理解 + BM25/Ark RAG + 全文翻译；31 单测 + E2E 通过；arXiv 1706.03762 真机 15 页验证（74ace4d）。
- 2026-12-11 在线 PDF 自动接管（webNavigation，默认关）+ 文档/截图（7addc82）；真实 DeepSeek 取词 0.8s、Ark 向量 3 段缓存验证（e43f63e）。
- 2026-12-11 浮条加 ✕；点空白改 pointerdown（b2d0671）；修复 [hidden] 被 display:flex 覆盖导致浮条关不掉（9597584）。
- 2026-12-11 页码改输入框回车跳转，越界夹取（15a8674）。
- 2026-12-11 目录抽屉 + PDF 链接注解层（内部跳页/外部新标签）；Kairos3.2 真机验证（18a2c83）。
- 2026-12-12 涂抹命中率（用户"有些文字涂抹无法选中"）：根因是覆盖率阈值写死 45% 字宽，而真实 PDF 常把整行合成一个长 span，涂 100px/600px 只有 17% → 判定失败（测试 fixture 是逐词 span 所以没暴露）。修：阈值改 `min(0.45*w, max(12, h*2.4))`（约 3 个字宽即算选中）；旋转/竖排文字水平带失效时退回"笔刷圆 bbox ∩ span"几何相交 25% 兜底。真机 Kairos p5 三处涂抹命中 7/2/2 处、无「没有文字」提示。75 单测+E2E 全过。
- 2026-12-12 涂抹光标/实时笔迹（用户"图标改成同色同透明度同宽圆点；涂的过程看不到"）：cursor 换 24px 半透明黄圆点（与笔刷直径/颜色/透明度一致，热点居中）；根因定位——enterPaint 里 `overlay.querySelector(".paint-canvas")?.remove()` 把画布删了而 ctx2d 已缓存，drawing 全画在脱离 DOM 的 canvas 上，所以松手前不可见。修：画布与 ctx 提为模块级 paintLayer，enterPaint 调 ensurePaintCanvas 重建/尺寸化，pointerdown 复用同一 ctx。真机拖抹中画布已有 ~1262 笔迹像素，截图可见实时黄痕；75 单测+E2E 全过。
- 2026-12-12 涂抹译文准确性（用户"这个翻译对吗/replan 是编的"）：① 取消整句扩写（会把段落里的 replan 带进译文→增译），改为只译涂抹文字、段落作"禁止翻译"的参考上下文；② prompt 硬约束不增译、标签按标签直译、译文必须含汉字（MoT-in-MoT →「嵌套式变换器（MoT-in-MoT）」）；③ 确定性兜底：译文无汉字自动加指令重试一次；④ 画笔光标从 28px 缩到 18px。真机 MoT-in-MoT 得中文；75 单测+E2E 全过。
- 2026-12-12 涂抹光标与译文（用户"光标别是十字/涂抹没翻译只显示原文"）：cursor 改内置画笔 SVG（data URI）+ 落笔点偏移；只涂到 ≤3 个词（如 MoT-in-MoT）时用 sentenceAround 扩到整句再送翻，避免无上下文；pure 翻译 prompt 加硬约束——禁止原样返回英文、缩写格式「中文（English）」。真机 /tmp 验证译文为中文；75 单测+E2E 全过。
- 2026-12-12 涂抹改笔刷（用户"不太好涂、要圆点适应粗细、会断"）：矩形笔画改 canvas 圆头笔刷(半径12, lineCap/lineJoin round)连续画线，消除断笔与锯齿；命中判定 collectPaintedText(points,{radius}) 用"笔刷圆∩字符水平带"，逐点投影求覆盖宽度≥45% 才算选中（细横拖也能命中整行）；保留 rects 旧接口兼容单测。真机拖抹 3 处命中、译文正确、无文字选中。75 单测+E2E 全过。
- 2026-12-12 涂抹体验修复（用户"涂抹无法选中/蓝色部分不该被选中"）：paint-overlay 及子元素 user-select:none（原先拖抹会把提示文字选中变蓝）；pointerdown preventDefault；拖抹过程实时渲染黄色 .paint-stroke 笔迹（原先无任何反馈显得"选不中"）；收集范围加 .ocr-block 文本；纯图片区无文字时提示"改用框选"。真机：拖抹中 5 条笔迹、选区为空、译文正常。73 单测+E2E 全过。
- 2026-12-12 选项A火山增强+涂抹纯译文（用户"A，此外涂抹翻译别一大堆文字就做翻译"）：core/zip.js(store/deflate 解包+zipStore)、core/volc-parse.js(files→responses→轮询→zip→md)、core/md-model.js(parseMarkdown+mergeMarkdownModel 页码回填)；设置 parseEngine auto/volc/local + volcApiKey/volcBaseUrl；openBytes 增强并缓存 volc:docId；失败回退本地。涂抹侧边栏 chips=0/追问隐藏/句预览隐藏，pure 翻译 prompt 只输出译文（禁标题/页码/前言）。真机 69 页火山解析 25.4s、章节页码正确（Abstract p1-3/Introduction p4-6）、涂抹纯译文。73 单测+E2E 双模式全过。密钥已存隐私库 volc-understanding（对话明文出现过建议轮换）。
- 2026-12-12 回退中文复原改涂抹翻译（用户"算了回退…改成涂抹翻译,涂抹单词包括正文,侧边栏显示翻译"）：删除 figure-inpaint.js/inpaintMessages/batchTranslateMessages/figure_ocr_service.py/04_figure_ocr.sh/figureOcrUrl 设置与全部复原 chip；新增 core/paint.js collectPaintedText(笔画矩形×textLayer span 求交>25%覆盖, 按页/行/列排序拼行)、顶栏涂抹/清除涂抹按钮、paint-overlay 拖抹、paint-hl 黄色痕、侧边栏 kind=涂抹 默认 translate。阈值坑：笔画 min 6px 对高 span 覆盖率恰卡 0.3 致"没有文字"→min 12px+阈值 0.25。真机 DeepSeek 涂抹正文段落译文正确。69 单测+E2E 全过。
- 2026-12-12 抹字质量攻坚（用户"没抹干净/位置不对齐"）：VLM grounding 密集图不可靠→接本地 RapidOCR(ONNX CPU) 服务 scripts/figure_ocr_service.py:8766 给精确像素框（需 Access-Control-Allow-Private-Network 头否则扩展页预检被拦）；抹字改整框填背景色（像素阈值会留浅字尾）；坏框过滤+重叠去重+同行合并+本地紧包围盒精炼；批量翻译改带 id 防顺序错位（zh[i] 兜底回 en 曾致引号句不翻）；补抹轮 OCR 优先（中文行 zh==en 自动跳过）。真机：左面板全中文对齐、引号指令句原位中文；残留少量艺术字/连字（OCR 漏检合并）属检测上限。68 单测+E2E 双模式全过。启动: bash src/command/04_figure_ocr.sh。
- 2026-12-12 整图识别修复+只留抹字回填（用户"SVG不满意只保留像素抹字/怎么连英文都识别不到"）：根因整图文字多→JSON 超 max_tokens 截断→JSON.parse 失败当空→"未检测到"。修：inpaint prompt 紧凑 JSON(仅 box+zh, 覆盖小字/刻度/图例)、上限 max(设置,16000)、parseRegions 截断时逐条 {} 容错提取、零结果自动换强制措辞重试一次；删除 SVG重绘 chip 与所有改用SVG兜底按钮（recreate 代码保留但无入口）。真机整图 Figure 1 全面板中文回填（指令树/智能体框架/任务/子任务/原子动作/轴/图注），残留少量英文碎片属模型框切分局限。67 单测+E2E 双模式全过（4.12 拒答改独立标签隔离共享 mock 开关）。
- 2026-12-12 路线A抹字回填（用户"按A实现"；联网调研 manga-image-translator/BallonsTranslator/ai-pdf-translator 的 Google-Lens 式抹字回填保真最高，ChartMimic/Plot2Code 基准证实 SVG 重绘保真受模型上限）：core/figure-inpaint.js parseRegions(容忍围栏/散文/坏JSON)+toPixelBox(0-1/0-1000/像素自适应)+renderInpaint(框外一圈中位色抹字+框内最暗色作字色+字号自适应回填)；inpaintMessages 只返回 box/en/zh JSON；复原中文图默认 inpaint，SVG重绘降备选 chip+失败兜底按钮；结果只展示图+下载/改SVG；缓存存 dataURL。真机 qwen3-vl-plus Figure 1 原位替换中文标签、原图像素保留。67 单测+E2E 双模式全过。
- 2026-12-12 复原只图无文+截断重画（用户截图"继续生成效果不佳/只要图不要文本"）：recreate prompt 只许一个闭合 ```svg、块外零文字、≤200 元素含全部子图/数据系列；recreate 走非流式大上限(≥16000)、svgOnly 渲染丢弃散文；截断时不续写半张图而整体重画精简版≤2 次；extractSvgOnly 只认闭合(未闭合=不完整触发重画)，renderRich 对未闭合围栏自动闭合防显示源码。E2E 4.22 断言只图无文+无截断提示+16000 上限请求；真机 qwen3-vl-plus 复原仅图标签 105 字符、无散文无截断。64 单测+双模式全过。
- 2026-12-12 复原中文图+重新解读按钮+推送（用户）：翻译图中文字改 recreate（SVG 重绘原图布局/轴/图例/数值, 仅英译中, 不讲解, 不清处标「原图不清」）；「重新生成」chip 改独立「重新解读」按钮置于上下文卡头部, 语义明确管当前框选；推送 git@github.com:liuzhihaotina/ai-paper-reader.git (master)。E2E 4.21 独立标签断言只 SVG 无讲解+按钮可见。63 单测双模式全过。
- 2026-12-12 解读缓存+chip 精简（用户"已解读过再点不重生成/去掉解释/去掉结合图发问按钮"）：visionCacheKey=docId+hash(图base64)+action+model，存 translations store；命中直接渲染+缓存提示，「重新生成」才调模型；移除解释 chip 与结合图发问 chip（追问输入框保留）。顺带修：maxTokens=0 被 ||8192 吞→改 ??+显式 0 判定；rememberCap 改 await；E2E 4.8/4.9 改独立标签隔离存储竞态、4.18 轮询带图 4096 防翻译请求误判。63 单测+双模式全过。
- 2026-12-12 解读/解释区分+结合图发问（用户问区别+要带图发问）：vision explain 改大白话浅释(一句话结论+≤3要点, 不逐块展开)，解读保持结构化深读；chips 加 tooltip 与「结合图发问」；vision 上下文显示追问框，提交带框选图+检索片段+工具进问答页(qa-thumb 缩略图, 历史持久化不含图base64)。E2E 断言图+问题同发+缩略图存在。63 单测+双模式全过。
- 2026-12-12 自动续写+合并重渲染（用户"继续还是覆盖/跨表格坏/为何不自动化"）：根因续写结果替换容器且 HTML 前缀+新渲染无法跨 markdown 结构。改 baseText 原始文本合并后 renderRich 整体重渲染（流式期间也合并渲染）；maybeAutoContinue 默认开≤3 轮自动续写(autoContinue 设置可关)，超限才显示手动按钮；lastText 在续写前更新防旧值。E2E 断言自动3轮+手动继续后前文保留+跨截断表格 td≥2；真机 maxTokens=1024 强制截断→自动续出 51 KaTeX+1 表完整收尾无提示。62 单测+双模式全过。
- 2026-12-12 上限放开（用户"完全放开如何"）：max_tokens 受模型自身最大输出制约(DeepSeek 8192 等)，写死大值会 400。maxTokens=0=放开：从 modelCaps 记住值或 32000 起，遇 max_tokens/maximum/exceed 400 折半重试，成功后 rememberCap 存 chrome.storage.local.modelCaps 复用。继续生成指令收紧为"从最后字符续写不重复不重开头"（非重头生成，但输入上下文重发计输入 token）。E2E mock maxCap=4096 断言折半探顶+记住；真机 DeepSeek caps={deepseek-chat:8192} 完整无截断。62 单测。
- 2026-12-12 输出截断（用户"基线|best 像要生成表格但没生成"）：默认 max_tokens 4096 致富讲解 finish_reason=length 截断。修：默认 8192、设置可调 256-32000；SW 三家 finish_reason/stop_reason/MAX_TOKENS 检测→done.truncated；页面 appendTruncation 提示+「继续生成」按钮（带 assistant 已输出+继续指令重跑）；toolLoop 透传 truncated。E2E mock setTruncate 断言提示+继续后 SVG 出现；真机 DeepSeek 42 KaTeX+1 SVG+1 表完整收尾无截断。62 单测。另：SVG/HTML 按内容识别(a0acd92)修无语言代码块显示源码。
- 2026-12-12 DeepSeek 完整适配（用户"我就要用deepseek"）：真凶=openai 分支序列化丢 tool_calls/tool_call_id→DeepSeek 422 missing tool_call_id(文案含 deserialize 触发旧翻协议→/v1/messages 550/404 连锁)。修：保留工具字段；彻底移除翻协议重试(错配已由 effectiveKind 按主机纠正)；400 带 tools 去 tools 降级+toolsDropped 两段式(先看图转写再带工具查全文)；interpret prompt 强制"裁切必 read_paper 补全"。真机 DeepSeek 解读自主 read_paper 读 p7/p8 补全式(1)，30 KaTeX+1 SVG。mock 加 tool_call_id 校验防回归。61 单测+E2E 双模式全过。
- 2026-12-12 解读/问答工具循环（用户"AI应能自己读全文+fetch链接"）：core/tools.js PAPER_TOOLS(read_paper 按页/章节/关键词读原文; fetch_url 抓 http(s) 转纯文本截断, PDF 说明不可解析)；toolLoop 最多4轮执行回喂；provider 三家 tools/tool_result 形状映射+extractToolCalls；SW 非流式返回 toolCalls 且拒答回落同样生效；解读自带框选邻页原文 chunks；AiClient 20s 心跳防 MV3 SW 空闲30s 被杀(真机曾因此断连)。真机 qwen3-vl-plus 自主 read_paper 读 p8 补全截断公式, 28 KaTeX+1 SVG+3 表。E2E 断言 read_paper 与 fetch_url 回喂。bump 0.5.0, 59 单测。
- 2026-12-12 讲图/拆公式合并为「解读」（用户：本质都是框图让AI解读）：SELECTION_TASKS.interpret 自动判图/公式/表格/文字再分别讲；chips 解读/解释/翻译/审稿；修"拆公式返回空"：流结束仍为空时 flipKind 换形状重试一次（多为协议形状不匹配致增量解析不出）。真机式(1) 解读输出 25 KaTeX+2 表格不再空。59 单测+E2E 全过。
- 2026-12-12 框选讲图+富讲解（用户新需求）：vision 默认动作改 figure（讲图 prompt：子图/坐标轴/图例/趋势/支撑论点）；RICH_HINT 注入 vision/selection/qa/overview 系统提示，鼓励 ```svg/```html/表格/$公式$；core/sanitize.js SVG 白名单(去 script/on*/javascript:/外部 href/foreignObject, ≤3000 节点)+htmlSandboxDoc；renderRich 先抽 svg/html 围栏与裸 svg 再抽数学再 markdown 再回填；iframe sandbox="" 无脚本。E2E 断言 SVG 消毒/iframe sandbox/表格/KaTeX；真机 Kairos Figure 5 讲图输出 1 SVG+4 表格+13 KaTeX。bump 0.4.0，59 单测。
- 2026-12-12 历史条目免下载（用户"点历史显示正在下载"）：原 findBySource 仅精确匹配 meta.source，老缓存无该字段→落空去下载。改多级匹配 source→arxivIdOf→basenameOf(fileName)，命中后 setSource 回填；单测覆盖老缓存无 source 命中；E2E 断言同 URL 二次打开不增下载。bump 0.3.2，57 单测。
- 2026-12-12 配置自动保存（用户"每次打开新页面继承上一次"）：原仅「保存设置」写盘→改 input/change 400ms 防抖自动写 chrome.storage.local；fsPrimary/chatCanSee/预设切换即时落盘；E2E 断言新标签继承模型名。另：历史/标签标题显示论文名(f66162d)。
- 2026-12-12 同文唯一文件夹（用户"D盘好多副本"）：根因每次打开随机 docId→新目录。改 contentId=SHA-256(bytes) 前32位；DiskStore.flush 复用已有目录（标题变也不另建）；mergeDuplicates 按内容哈希分组合并 qa/译文/生词/overview 后删副本（无 pdf 的旧镜像按标题→哈希映射归组）；设置加「合并重复文件夹」；离线脚本 scripts/dedupe-paper-cache.mjs（dry-run/--apply）真机把 D 盘 15 目录合并为 2 篇并重建 index.json。E2E 双模式断言同篇二次打开不新建目录/IDB 记录。55 单测。
- 2026-12-12 磁盘为主存储（用户"IndexedDB 越看越多还得清理？能直接挂载 D 吗"）：store.js 门面切换 idb/disk 双后端；disk 模式全部数据以 D 盘结构化 json+pdf 为准，IndexedDB 仅句柄；开启 fsPrimary 自动 migrateIdbToDisk 并清 IDB；镜像 markdown 改 prune:false 不删结构化文件；未选目录时 pruneIdb 保留最近 30 篇自动淘汰。E2E 双模式全过（disk 模式断言 paper.pdf/paragraphs.json/cache.json/qa.json 在磁盘且 IDB 0 篇）。真机授权在用户日常 Chrome 完成，自动化独立 profile 授权不互通，故 disk 真机以 E2E 为准。54 单测。
- 2026-12-12 知识库目录（用户要求缓存存 D:\_tina\tmp\paper_cache、每篇子文件夹形成知识库）：File System Access API 选一次目录、句柄存 IndexedDB(v3 加 fs/overviews store)；每篇子文件夹写 meta.json/paragraphs.md/translations.md/ocr.md/qa.md/vocab.md/overview.md（可选 paper.pdf），根 index.json 汇总计数；自动同步(防抖600ms)+全量同步(重解析未打开论文)；句柄权限不跨会话→本会话首次手势自动弹授权。真机 headed 选目录后同会话问答+章节翻译→qa.md/translations.md 落盘(qa=1 trans=19)。54 单测 + E2E 20 项全过。
- 2026-12-12 公式渲染（用户"公式渲染不行"截图）：vendor KaTeX 0.18.7(MIT)；core/math.js createRichRenderer 先抽 $$/$/\[\]/\(\) 占位→markdown→回填 KaTeX（代码围栏内 $ 豁免，KaTeX 抛错降级 code）；理解/问答/全文答案与历史恢复统一走 renderRich。真机框选 Kairos 式(1) 渲染 35 个 KaTeX 节点。49 单测 + E2E 19 项全过。
- 2026-12-12 422 二层根因与自愈（用户第二张截图）：聊天协议选 anthropic 但 Base URL 是兼容接口时，文本块能过、图片块 422。新增 effectiveKind 按主机纠正线上协议；形状类报错（unknown variant/deserialize）自动换协议形状重试（URL 随之切换）；聊天 200 但拒答"看不到图"时清屏（restart 消息）回落视觉并纠正结论。真机：anthropic+百炼兼容+qwen-flash 拒答 → 回落 qwen3-vl-plus 公式解释成功、结论纠正。43 单测 + E2E 19 项全过。
- 2026-12-12 修 422 错配（用户截图）：视觉接口协议原先跟随聊天协议，聊天 anthropic + 视觉 OpenAI 兼容接口时发出 anthropic 形状图片块→422 unknown variant image。改为视觉协议按 Base URL 推断（inferKind，显式 visionKind 优先）+ normalizeContent 双向兜底（openai 收 anthropic 形状、anthropic 收 image_url 形状）。真机错配配置复现→修复后框选成功；42 单测 + E2E 17 项全过。
- 2026-12-12 语义纠正：视觉模型定位改为"备用"（聊天优先），修正设置页/README 旧文案"填了则优先用它"；补手动勾选错误时的 400/视觉报错回落（runChat 重试一次并纠正结论）。视觉选型对照实测（Kairos p4 密文本 / p24 公式页扫描 OCR 召回率）：deepseek-chat 98.2%/86.4%、3.5s/2.3s；qwen3-vl-plus 97.5%/86.4%、11.9s/6.9s → 推荐不另配视觉模型（DeepSeek 已识图且更快），qwen3-vl-plus 仅作备用。
- 2026-12-11 视觉配置批：视觉接口可独立配 Base URL/Key/协议（留空回落聊天）；识图能力自动探测——视觉请求先让聊天模型试（16x16 纯红图 + 一问），拒答或 400 判不会识图→自动改用视觉模型并把结论写回设置（chatCanSee/chatVisionFailed），下次不再探测；设置页可手动勾选跳过探测或一键重新探测。真机：DeepSeek-chat 实测已支持识图（答 Red）→直用；qwen3-coder-flash 拒答、qwen-long 400 →均回落 qwen3-vl-plus OCR 9.1/9.2s 成功。40 单测 + E2E 15 项全过。
- 2026-12-11 三功能批：扫描版 OCR（视觉模型整页转写→缓存→注入文档模型与检索→OCR 文本块可取词）、翻译范围（章节/自定义页码，段落缓存复用）、框选公式/图表→多模态（OpenAI/Anthropic/Gemini 三家图片消息格式）。真机：qwen3-vl-plus 拆公式识别正确、OCR 9.7s/页、OCR 块取词成功、Introduction 范围 19 段 24.8s。顺带修两个真实论文暴露的启发式缺陷：段落中位行距被大空隙抬高导致该断不断（改用正常行距子集）；编号章节正则误中公式行 "32D latent 256D OmniUAS"（数字后必须跟点或空白）+ 字号标题分支加标题式大小写校验。38 单测 + E2E 13 项全过。
- 2026-12-11 缺陷修缮批：生词本 UI（列表/删除/CSV）、三处停止生成、扫描版横幅、问答历史持久化（DB v2）、Enter 发送/←→ 翻页/Ctrl+滚轮缩放；修复流式中保存生词释义为空。33 单测 + E2E 10 项 + DeepSeek 真机 6 项全过。
