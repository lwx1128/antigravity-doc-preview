---
name: doc-preview
description: 在 Google Antigravity 右侧辅助面板中直接预览本地 Word (.docx/.doc)、PDF (.pdf) 与 PowerPoint (.pptx/.ppt) 文档。当用户要求预览办公文档，或你刚生成了 .docx/.pdf/.pptx 文件并希望用户直观核对排版时激活。
---

# 文档预览器使用指南

当用户需要查看本地的 `.docx`、`.doc`、`.pdf`、`.pptx` 或 `.ppt` 文件时，直接调用 `doc-preview_doc-preview` MCP 服务器提供的 `preview_document` 工具，传入文件的完整绝对路径（`filePath`）。

- 工具会在右侧工具栏面板（`aux_pane`）自动打开并高保真逐页渲染文档，支持翻页、缩放、目录跳转、纯文本提取、本地默认软件打开以及“附带当前页到对话上下文”。
- 若用户未指定具体路径，可不传参数调用 `preview_document({})`，在右侧面板打开文件浏览器与最近文档列表让用户自由挑选。
