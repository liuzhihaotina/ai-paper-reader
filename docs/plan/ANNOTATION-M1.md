# M1 执行清单：迁移官方 PDFViewer（只读渲染优先）

分支：`feat/anno-official-viewer`（从 `384b8d7` 拉出）

## 目标

用官方 `PDFViewer`（`vendor/pdfjs/web/pdf_viewer.mjs`）替换自研 `pdf-viewer.js` 的页面容器与渲染循环，先做到**只读等价**，再在 M2 接官方批注编辑器。

## 步骤

1. vendor 官方 web 目录（`pdf_viewer.mjs`、`pdf_viewer.css`、`pdf_viewer.js` 按需），更新 `scripts/vendor-pdfjs.mjs`
2. 新建 `src/reader/viewer-official.js`：初始化 `PDFViewer`（container、eventBus、linkService、l10n）
3. reader.js 通过 `settings.annoEngine` 选择 viewer 实现，legacy 保持原样
4. 对齐现有能力：懒渲染、页码跳转、缩放、目录 outline、文本层选区、链接层
5. 暴露 `textlayerrendered` 事件给涂抹翻译/框选（替代现在的 `shell.querySelector` 逻辑）
6. 回归：85 项 E2E 断言 + 真机 Kairos

## 风险点

- 官方 viewer 自带滚动/缩放管理，和现有 `#pages` 布局、paint overlay 定位耦合需重写
- 目录抽屉、页码输入、Ctrl+wheel 需改为调 viewer API
- 文本层 selection 样式与现有 `.textLayer span` 依赖（paint、解释）需要事件化

## 验收

- 首屏渲染速度不明显变慢（±20%）
- 缩放 100→200%，文本与批注偏差 <1px
- 涂抹翻译、框选解读、目录、页码、在线 PDF 接管全部通过
