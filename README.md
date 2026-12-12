# AI 论文阅读助手 · AI Paper Reader

Chrome 扩展：在浏览器里读 PDF 论文，**双击取词看语境义、选中段落解释、全文翻译、围绕整篇论文检索问答**。模型接口自己配，密钥只留在本机。

> 进展与已知问题先看活文档：[docs/plan/PROGRESS.md](docs/plan/PROGRESS.md)。

![双击取词](docs/assets/screenshot-word.png)

![目录抽屉](docs/assets/screenshot-toc.png)

![全文翻译](docs/assets/screenshot-translate.png)

## 它解决的三个粒度

| 粒度 | 交互 | 拿到的上下文 |
| --- | --- | --- |
| 词 | 双击正文单词 | 所在句 + 段落 + 前后段 + 章节 + 摘要 + 标题 |
| 段 | 选中文字 → 浮条 | 选中文本 + 所在段落 + 页码 + 章节 |
| 篇 | 「问答 / 全文」页 | BM25 或向量检索出的原文片段（带页码）+ 章节结构 + 摘要 |

翻译只是其中一个功能，不是产品中心。目标是把"读论文时卡住的那一下"变成可追问的对话。

## 功能

- **在线阅读**：在 arXiv / 任意 PDF 标签页点扩展图标，直接把这篇论文接进阅读器；也支持拖入文件、选择本地 PDF、粘贴链接。
- **自动接管（可选）**：设置里开启后，浏览器打开 `.pdf` / arXiv PDF 链接会直接进入阅读器，不必再点图标；默认关闭，避免影响正常下载。
- **语境词典**：双击取词，模型结合本句、本段、章节与摘要解释「在这句话里」的含义，而不是词典释义；可存入生词本。
- **选区工具条**：翻译 / 解释 / 大白话 / 拆公式 / 审稿视角，五个动作共用同一段上下文。
- **全文理解**：全文摘要、方法拆解、创新点、局限与疑点，每条结论要求标注页码。
- **全文翻译**：按章节分批、逐段缓存；可中断；导出双语 Markdown。**范围可选**：全文 / 某一章节 / 自定义页码，长论文只翻需要的部分。
- **扫描版 OCR**：无文字层的页用视觉模型整页转写（设置里填视觉模型，如 `qwen3-vl-plus`）；结果缓存，转写文本进入检索与翻译，页下出现可双击取词的识别文本块。
- **框选公式/图表**：顶栏「框选」拖一个矩形，截图发给视觉模型拆公式/解释/翻译图中文字。
- **页码跳转**：顶部页码可直接输入，回车跳到该页；越界自动夹到首页/末页。
- **目录与链接**：PDF 书签自动变成「目录」抽屉（按层级、带页码）；论文里的内部跳转链接（目录条目、图表引用）在阅读器内跳页，外部 DOI/项目链接在新标签打开。
- **论文问答**：检索原文片段后回答，附页码引用，点击引用跳回 PDF。
- **多模型**：OpenAI 兼容（DeepSeek / 百炼 / OpenRouter / Ollama…）、Anthropic、Gemini。
- **生词本**：取词后一键保存；「生词」页查看/删除/导出 CSV（Excel 直接打开）。
- **问答历史**：按论文保存，重开同一篇自动恢复对话；「清空对话」同时清掉存档。
- **可控生成**：理解/问答/全文三处都有「停止」；停止的部分回答保留。
- **快捷键**：Enter 发送提问（Shift+Enter 换行，输入法组词不误发）；←/→ 翻页；Ctrl+滚轮缩放。
- **隐私边界**：PDF 原文、译文、问答历史留在本地 IndexedDB；只有选区、检索片段和你的问题会发给模型。

## 安装（无需构建）

1. Chrome / Edge 114+ 打开 `chrome://extensions`，开启「开发者模式」。
2. 「加载已解压的扩展程序」，选择本目录（含 `manifest.json` 的那一层）。
3. 打开一篇论文：
   - 在 arXiv abs/pdf 页面或任意 `.pdf` 标签页点扩展图标；
   - 或在「设置」里开启「自动接管浏览器里的 PDF 链接」，之后打开 PDF 链接会直接进入阅读器；
   - 或点扩展图标后在空状态里拖入 / 选择 PDF / 粘贴链接。
4. 右侧「设置」填模型，点「测试连接」。

> Chrome 自带的 PDF 阅读器是受保护页面，扩展无法向其中注入脚本，所以本扩展使用自己的 PDF.js 阅读器；这是能实现双击取词与选区解释的前提。开启自动接管需要 `webNavigation` 权限。

## 配置模型

| 预设 | Base URL | 示例模型 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| OpenRouter | `https://openrouter.ai/api/v1` | 任意 |
| Ollama 本地 | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| Anthropic | `https://api.anthropic.com` | `claude-sonnet-4-…` |
| Gemini | `https://generativelanguage.googleapis.com` | `gemini-2.5-flash` |

本地地址（127.0.0.1 / localhost）可以不填 Key；其他地址必须填。

**视觉模型**（OCR 与框选公式用）：在设置里填模型名（如百炼 `qwen3-vl-plus`），复用聊天的 Base URL 与密钥；留空则这两个功能提示先配置。

### Embedding 检索（可选，与 OpenViking 同款）

不配置时用 BM25 关键词检索：中文问题会先用模型改写成英文关键词，再检索英文原文。

配置向量检索后，问题与段落都用 embedding 比较语义相似度，中文提问不再依赖关键词命中：

1. 勾选「启用向量检索」；
2. 点「填入 OpenViking 同款配置」→ 自动填 `https://ark.cn-beijing.volces.com/api/v3`、`doubao-embedding-vision-251215`、接口格式「火山 Ark 多模态」；
3. 只需粘贴你自己的 Ark API Key（扩展不内置任何密钥）。

Ark 的多模态 embedding 一次只接受一条文本、端点是 `/embeddings/multimodal`，所以索引按条请求、并发 3，结果按「文档 + 段落哈希 + 模型名」缓存；同一篇论文第二次提问直接命中缓存。也支持标准 OpenAI 兼容的批量 `/embeddings`。

## 使用

- **双击**正文单词 → 右侧「理解」出现语境卡片，自动流式生成解释。
- **选中**一段 → 浮条选动作；结果里可继续追问（会带着这段上下文切到「问答」）。
- 「问答」里提问，勾选「检索原文」时先检索再回答；下方引用 chip 可点击跳页。
- 「全文」→ 全文翻译会显示进度，完成后可导出双语 / 纯译文 Markdown。

## 目录结构

```
manifest.json              MV3 清单（零构建，直接加载）
src/
  core/                    纯函数：分句、段落重建、切块、BM25、Prompt、Provider、缓存
  background/              service worker：唯一持有密钥、唯一发网络请求、SSE 转发
  reader/                  阅读器页：PDF.js 渲染、选区、侧栏、RAG、翻译
vendor/                    pdfjs-dist 4.10.38（Apache-2.0）、markdown-it 14（MIT）
tests/                     31 个单元测试 + 真实 Chrome 的 E2E
src/command/               编号脚本（安装 / 测试 / E2E / 打包），日志写 log/
docs/plan/PROGRESS.md      活文档：状态表 + 变更日志（先读）
docs/                      设计与决策记录
```

## 开发与测试

```bash
bash src/command/00_install.sh   # 开发依赖（只测试需要，扩展本身零构建）
bash src/command/01_test.sh      # 单元测试
bash src/command/02_e2e.sh       # 真实 Chrome + 本地假模型，端到端
bash src/command/03_package.sh   # 打 zip
```

E2E 覆盖：加载扩展 → 打开 PDF → 双击取词（校验 Prompt 里带句子/段落/页码）→ 页码输入跳转 → 目录抽屉与内部/外部链接注解 → 论文问答（校验检索片段与引用）→ 全文翻译（校验译文与导出）→ 在线 PDF 直链打开 → 开启自动接管后普通 PDF 链接跳到阅读器。首次运行会下载 Chrome for Testing（本机品牌 Chrome 已移除 `--load-extension`）。日志在 `log/`。

实测：arXiv 1706.03762 直接打开 15 页，标题、章节、正文段落重建正常；fixture E2E 全部通过（`docs/assets/` 为跑通截图）。

## 已知限制

- **扫描版 PDF**：配置视觉模型后可 OCR；未配置时横幅提示。OCR 按页计费，整本扫描书请先试几页。
- **公式与图表**：只处理文字层；公式可能被拆成符号串，复杂公式建议选中后「拆公式」或后续加视觉输入。
- **版面重建是启发式**：双栏、脚注、跨栏图表可能断段不准；影响上下文质量，不影响阅读。
- **Chrome 内置 PDF 阅读器**无法注入，必须在扩展自己的阅读器里读。
- **目录依赖 PDF 书签**：没有 `/Outlines` 的论文不会显示「目录」按钮；链接注解只在已渲染的页面上生效。
- **首次向量索引较慢**：Ark 单条接口，约几十秒；之后走缓存。
- **全文翻译按段落计费**：长论文会消耗较多 token；可先翻摘要/方法章节（当前按全文，后续加章节选择）。
- 没有后端与跨设备同步；生词本存在本机。

## 路线图

1. 扫描版 OCR（PaddleOCR / 视觉模型），图表与公式截图理解。
2. 翻译按章节选择、流式逐段上屏。
3. 引用高亮与"从回答跳回原文"的精确定位。
4. 术语表与全文一致性约束。
5. Zotero / arXiv 库、生词本导出 Anki。

## 许可

本项目 MIT。第三方组件与许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。参考了 open-immerse、FluentRead、PDFMathTranslate、PaperBridge 的产品思路，未复制其代码；取舍见 [docs/DESIGN.md](docs/DESIGN.md)。
