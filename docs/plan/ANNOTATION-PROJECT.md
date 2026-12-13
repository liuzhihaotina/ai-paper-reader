# 批注子系统立项书（Annotation Engine）

- 立项日期：2026-12-13
- 状态：已立项，M0（调研+可行性 spike）完成；M1 在本分支 `feat/anno-official-viewer` 进行
- 关联版本：0.6.0（自研浮层批注）

## 1. 背景与问题

现有批注是自研的轻量实现：PDF 页面上一张 `anno-overlay` 浮层，拖框得到 PDF 坐标，存侧车 `annotations.json` / IndexedDB。

实测问题：

1. **拖框时底层文字仍会被选中**（"文字漂移"）：已通过 `body.annotating` 禁用 `user-select` + 清空选区修复，但这类修补说明几何层与文字层各自为政。
2. **标注与文字不对齐**：拖框靠肉眼，高亮块可能压到行间；对比 Acrobat 的"选区吸附到文本行"体验差距明显。
3. **能力上限低**：没有文本级高亮（跨行自动分段）、没有注释编辑/撤销、没有富文本备注、没有写回 PDF。
4. 每次修都是补丁式（划线画到顶部、浮层尺寸为 0、缩放手柄……），维护成本在上升。

结论：需要一次正式立项，决定**复用成熟开源实现**还是**二开**，停止在自研层上继续打补丁。

## 2. 目标 / 非目标

目标：

- 文本级高亮/划线：按 PDF 文本行自动吸附、跨行自动分段，缩放/旋转后不漂移
- 框注、备注、列表跳转、AI 解释（保留现有侧栏体验）
- 批注数据仍存侧车（`annotations.json` / IndexedDB `annots`），可导出
- 与现有渲染、涂抹翻译、框选解读、目录、页码不冲突

非目标（本期）：

- 写回原 PDF（导出新 PDF 保持现状）
- 多人协同 / 云同步
- 表单填写、签名、图章

## 3. 候选方案调研（2026-12-13 实测 GitHub API）

| 项目 | 许可 | ★ | 最近提交 | 能力 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **pdfjs-dist 官方 `PDFViewer` + `AnnotationEditorLayer`**（已 vendor 4.10.38） | Apache-2.0 | — | 随 pdf.js 持续维护 | 高亮/自由文本/墨迹/图章、撤销、缩放句柄、文本选区吸附 | **首选：复用** |
| Laomai-codefee/pdfjs-annotation-extension | Apache-2.0 | 330 | 2026-09 | 基于官方 viewer 的批注扩展：编辑已有批注、评论、回复、提交 | **二开参考实现**（同许可，可借鉴适配层） |
| Submitty/pdf-annotate.js（含 taoky fork） | MIT | 297 | 2026-02 | 面向老版 pdf.js 的批注层（SVG/div） | 版本不匹配 4.x TextLayer，二开成本高 |
| RavishaHesh/PDFJsAnnotations | MIT | 382 | 2022-05 | pdf.js 包装，停更 | 不采用 |
| highkite/pdfAnnotate | MIT | 638 | 2023-03 | 往 PDF 里写注释对象（非阅读器层） | 与"侧车 + 覆盖层"路线不符 |
| react-pdf-highlighter | MIT | 1415 | 2024-11 | React 侧车高亮 + 侧栏 | 架构同我们，但 React 组件无法直接用 |
| yermolim/ts-pdf、leed_pdf_viewer | AGPL-3.0 | 101/451 | 2024/2026 | 全功能查看器 | **许可排除**（AGPL 传染） |

## 4. 可行性 spike（M0，已完成）

在现有页面里直接用 `vendor/pdfjs/pdf.min.mjs` 的 `AnnotationEditorUIManager` + `AnnotationEditorLayer` 挂到自研渲染器上：

```
new AnnotationEditorUIManager({ container, signal })   // 实测签名不符
TypeError: Cannot read properties of undefined (reading '_on')
```

- 官方 UIManager 的真实依赖是 `eventBus / viewer / pdfDocument / annotationStorage / altTextManager / mlManager` 等一整套 viewer 环境（`_on` 即 EventBus），且 **legacy 构建的构造签名与源码 build 不一致**。
- 结论：**不能低成本把官方批注编辑器"抠"出来塞进自研渲染器**。要么整套用官方 `PDFViewer`，要么继续自研。
- 由此确定路线：**复用官方 `PDFViewer`，把批注交给官方编辑器**；侧车存储挂在 `annotationStorage` 的序列化钩子上。

## 5. 方案决定

**复用（官方 PDFViewer + AnnotationEditorLayer）> 二开（Laomai 扩展）> 继续自研。**

理由：

1. 许可干净：Apache-2.0，且就在已 vendor 的 pdfjs-dist 里，不新增依赖
2. 文本级批注天然解决漂移：编辑器直接消费 `TextLayer`，按行吸附
3. 官方持续维护，撤销/缩放/键盘/无障碍都现成
4. Laomai 扩展同为 Apache-2.0、仍在维护，作为**适配层参考**（批注数据结构、提交/回读流程），必要时二开

## 6. 技术方案

```
reader.html
  └─ #pdfViewer (官方 PDFViewer)          ← M1 替换自研 pages 容器
       ├─ PDFPageView → canvas + TextLayer + AnnotationLayer
       └─ AnnotationEditorLayer (官方)     ← M2 批注 UI
侧车适配层 src/anno/
  ├─ storage-adapter.js  官方 serialized ↔ 现有 annotations.json 结构
  ├─ migrate.js          旧 annots（highlight/underline/box）→ 官方格式
  └─ export.js           复用 pdf-export.js（pdf-lib）
```

- Feature flag：`settings.annoEngine = "legacy" | "official"`，默认 legacy，M4 验收后切 official，可一键回滚
- 侧栏「批注」页 UI 不变，工具条按钮改为切换官方 `AnnotationEditorType`
- 涂抹翻译/框选解读依赖 `textLayer` 几何：通过 `eventBus.on("textlayerrendered")` 拿到 `TextLayer` 实例，接口保持不变

## 7. 里程碑与验收

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| M0 ✅ | 调研 + spike + 立项 | 本文档；spike 结论可复现 |
| M1 | vendor 官方 `pdf_viewer.mjs` + css；用官方 viewer 渲染首篇论文 | 滚动/缩放/页码/目录/文本选区与现版一致；84 单测 + E2E 双模式通过 |
| M2 | 接官方批注编辑器（高亮/划线/自由文本），侧栏联动 | 拖选文字→高亮吸附到行；缩放 100%→200% 偏差 <1px；Esc 退出 |
| M3 | 旧批注迁移 + 导出 + 备注同步 | 旧 `annotations.json` 可读；导出 PDF 含高亮/划线/框注 |
| M4 | 默认切 official，legacy 保留一版 | E2E 双模式 + 真机 Kairos 全流程；可回滚 |

硬性验收（回归防漂移）：

- 拖拽标注结束后 `getSelection()` 必须为空
- 缩放/翻页后批注矩形与文本行基线偏差 < 1px（截图 + 像素采样）
- 导出 PDF 可被 Acrobat 打开，批注位置正确

## 8. 风险与回滚

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 官方 viewer 替换渲染层，影响涂抹/框选/懒加载 | 高 | M1 独立分支 + feature flag，逐项对比现版行为 |
| legacy 构建 API 与源码不一致 | 中 | 只使用公开导出；锁定 pdfjs-dist 版本，升级前跑 spike |
| 侧车数据格式变更导致旧批注丢失 | 高 | M3 迁移脚本 + 迁移前自动备份 `annotations.backup.json` |
| 包体增大（pdf_viewer.mjs ≈ 800KB） | 低 | 仅本地文件，无网络请求；必要时按需加载 |

回滚：`annoEngine=legacy` 即回到当前自研浮层；数据格式向后兼容。

## 9. 分支约定

- `master`：现状（自研浮层批注），保持可发布
- `feat/anno-official-viewer`：M1/M2 迁移官方 `PDFViewer` + `AnnotationEditorLayer`
- 分支合并条件：84 单测 + E2E 双模式 + 真机 Kairos 全流程（阅读/涂抹/框选/批注/导出）通过
- 若迁移失败：`annoEngine=legacy` 回滚，分支归档

## 10. 当前动作

- 已修：拖框时文字被选中（`body.annotating` + `user-select:none` + 清空选区）
- 已提交调研与本立项书
- 下一步：M1 spike 分支（vendor 官方 viewer，先只读渲染），评估工作量后给出排期
