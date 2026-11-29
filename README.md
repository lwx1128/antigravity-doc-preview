# Antigravity 文档预览器 (`doc-preview`)

一款适用于 **Google Antigravity** 的本地办公文档预览插件（基于 **MCP Apps** 规范），支持在 Antigravity **右侧辅助工具栏（`+` 菜单）**和**左侧全局边栏**直接高保真预览本地 **Word (`.docx`/`.doc`/`.rtf`)**、**PDF (`.pdf`)** 与 **PowerPoint (`.pptx`/`.ppt`)** 文档。

---

## 核心特性

- **WPS 风格连续上下滚动**：按真实纸张宽高比纵向排布所有页面，支持鼠标滚轮顺滑浏览全篇、智能懒加载与提前预渲染，顶部页码随滚动实时同步。
- **高保真原版式渲染**：Word / PPT 静默调用本机 Microsoft Office（或 WPS Office）导出缓存 PDF，再通过 `PyMuPDF` 高速分页渲染，中文字体、复杂表格、页眉页脚、嵌入截图均不走样；同一文档二次打开毫秒级直达。
- **免额外点击直达文档**：打开右侧「文档预览」面板时自动加载最近查看的文档；智能体生成或修改办公文档后也会自动推送刷新预览面板。
- **阅读器常用工具齐全**：
  - 支持 `Ctrl + 鼠标滚轮` 缩放与一键适应宽度
  - 支持目录大纲快速跳转（PDF/带书签文档）
  - 一键展开并复制当前页提取的纯文本
  - **附带此页给 AI**：将当前正在查看的页码与文本直接附加到下一条对话上下文
  - **外部打开**：一键唤起本机 Word / WPS / PDF 阅读器进行手动编辑
  - 内置本地目录浏览器、路径直达与文件拖放预览
- **全本地离线、零隐私风险**：所有文档转换与渲染均在本地完成，不上传任何云端服务器。
- **零 `node_modules` 克隆即用**：已将 MCP 服务端与单文件前端 UI 预打包进 `app/dist/`，克隆后无需执行 `npm install` 即可直接启用。

---

## 环境要求

| 依赖项 | 说明 |
| :--- | :--- |
| **操作系统** | Windows 10 / 11（Office 静默转 PDF 使用 Windows PowerShell + COM 接口） |
| **Node.js** | `>= 20`（运行打包后的 MCP 服务端 `app/dist/server.mjs`） |
| **Python 3 + PyMuPDF** | 执行 `pip install pymupdf` 即可（负责高速 PDF 信息解析与分页渲染） |
| **Office / WPS（可选）** | 预览 `.docx`/`.doc`/`.pptx`/`.ppt` 时需要本机已安装 Microsoft Office 或 WPS Office；仅预览 `.pdf` 则无需安装 |

---

## 快速安装（克隆即用）

### 1. 安装 Python 渲染依赖
```powershell
pip install pymupdf
```

### 2. 克隆到 Google Antigravity 插件目录
```powershell
git clone https://github.com/lwx1128/antigravity-doc-preview.git "$env:USERPROFILE\.gemini\config\plugins\doc-preview"
```

克隆完成后，Google Antigravity 会自动发现并启用 `doc-preview` 插件（无需手动修改 `config.json`）。如未立即出现，可在 Antigravity 设置的 **MCP Servers / 自定义扩展** 中刷新一次即可。

---

## 使用方式

1. **右侧分屏预览**：点击右侧辅助面板顶部 **`+`** 号 → 选择 **「文档预览」**；
2. **全屏预览**：点击左侧全局边栏 **插件 → 「文档预览」**；
3. **对话自动联动**：直接让智能体“预览某个 `.docx` / `.pdf` / `.pptx` 文件”，或在智能体生成 Word / PDF / PPT 后直接查看右侧「文档预览」标签页。

> **说明**：点击聊天框中的普通 `file://` 文件链接由 Antigravity 客户端原生文件查看器处理（不支持 `.docx`/`.pptx`），请在右侧「文档预览」标签页中浏览文档。

---

## 目录结构

```text
doc-preview/
├── plugin.json                 # Antigravity 插件清单
├── mcp_config.json             # MCP Server 启动配置
├── assets/
│   └── logo.svg                # 插件矢量图标
├── skills/
│   └── doc-preview/SKILL.md    # 智能体调用文档预览器的技能指引
├── rules/
│   └── AGENTS.md               # 生成办公文档后自动联动右侧预览的规则
├── scripts/
│   ├── office_to_pdf.ps1       # Word / PowerPoint / WPS 静默转 PDF 脚本
│   └── pdf_worker.py           # PyMuPDF 元信息提取与高清单页渲染脚本
└── app/
    ├── package.json            # 前端与 MCP Server 构建配置
    ├── src/
    │   ├── server.ts           # Node.js MCP Server 源码
    │   └── ui/                 # 单文件前端预览界面源码（HTML / CSS / TS）
    └── dist/
        ├── server.mjs          # 预打包零依赖 MCP 服务端
        └── ui/index.html       # 预打包单文件前端 UI
```

---

## 二次开发与重新打包

如果你修改了 `app/src/` 下的服务端或前端代码，执行以下命令重新构建即可：

```powershell
cd app
npm install
npm run build
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
