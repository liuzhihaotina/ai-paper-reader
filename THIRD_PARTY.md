# 第三方组件

本项目只 vendor 运行时需要的文件；测试依赖不随扩展分发。

## 运行时（vendor/）

| 组件 | 版本 | 许可 | 用途 | 文件 |
| --- | --- | --- | --- | --- |
| pdfjs-dist | 4.10.38 | Apache-2.0 | PDF 渲染、文字层 | `vendor/pdfjs/pdf.min.mjs`、`pdf.worker.min.mjs`、`pdf_viewer.css`、`cmaps/`、`standard_fonts/`、`LICENSE` |
| markdown-it | 14.1.0 | MIT | 模型输出渲染（`html:false`） | `vendor/markdown-it/markdown-it.min.js` |
| KaTeX | 0.18.7 | MIT | 回答中 LaTeX 公式渲染 | `vendor/katex/katex.min.js`、`katex.min.css`、`fonts/`（woff2） |
| pdf-lib | 1.17.1 | MIT | 导出带批注 PDF（绘制高亮/划线/框注） | `vendor/pdf-lib/pdf-lib.min.js`、`LICENSE.md` |

## 开发依赖（node_modules，不打包）

| 组件 | 许可 | 用途 |
| --- | --- | --- |
| puppeteer-core | Apache-2.0 | E2E 驱动 Chrome for Testing |
| pdf-lib | MIT | 生成 E2E 测试 PDF |
| fake-indexeddb | Apache-2.0 | 单元测试 IndexedDB |
| Chrome for Testing | Google Chrome 许可 | E2E 专用浏览器（本地缓存，不提交） |

## 产品参考（未复制代码）

- [open-immerse](https://github.com/wisdom-km/open-immerse)（MIT）：PDF.js 阅读器与"左原文右译文"的产品形态。
- [FluentRead](https://github.com/FluentRead/FluentRead)（GPL-3.0）：多引擎翻译与 AI 划词的产品思路。
- [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate)（AGPL-3.0）：版面保持与公式处理思路。
- [PaperBridge](https://github.com/haoyunLi/PaperBridge)：论文 AI 阅读器的交互参考。
