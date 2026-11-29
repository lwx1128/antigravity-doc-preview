/**
 * Google Antigravity 本地文档预览器 MCP Server
 * 支持在右侧工具栏（aux_pane）与左侧边栏（global）高保真预览 Word / PDF / PPT 文档
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// dist/server.mjs 位于 <PLUGIN_ROOT>/app/dist/server.mjs
const PLUGIN_ROOT = path.resolve(__dirname, '../..');
const SCRIPTS_DIR = path.join(PLUGIN_ROOT, 'scripts');
const OFFICE_SCRIPT = path.join(SCRIPTS_DIR, 'office_to_pdf.ps1');
const PDF_WORKER = path.join(SCRIPTS_DIR, 'pdf_worker.py');
const UI_HTML_PATH =
  process.env.DOC_PREVIEW_APP_HTML || path.join(__dirname, 'ui', 'index.html');

const APP_URI = 'ui://doc-preview/app.html';
const SUPPORTED_EXTS = new Set(['.pdf', '.docx', '.doc', '.rtf', '.pptx', '.ppt']);
const OFFICE_EXTS = new Set(['.docx', '.doc', '.rtf', '.pptx', '.ppt']);

// 解析命令行 --data-dir 参数
function parseDataDir(): string {
  const idx = process.argv.indexOf('--data-dir');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'doc-preview', 'data');
}

const DATA_DIR = parseDataDir();
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const RECENT_FILE = path.join(DATA_DIR, 'recent.json');
const INDEX_FILE = path.join(DATA_DIR, 'doc-index.json');

interface TocEntry {
  level: number;
  title: string;
  page: number;
}

interface PageDimension {
  page: number;
  width: number;
  height: number;
}

interface DocumentMeta {
  docId: string;
  fileName: string;
  filePath: string;
  ext: string;
  fileSize: number;
  pageCount: number;
  title: string;
  author: string;
  toc: TocEntry[];
  pages: PageDimension[];
  convertedFromOffice: boolean;
  initialPage: number;
}

interface RecentRecord {
  docId: string;
  fileName: string;
  filePath: string;
  ext: string;
  pageCount: number;
  fileSize: number;
  openedAt: number;
}

interface DocIndexEntry {
  docId: string;
  sourcePath: string;
  pdfPath: string;
  fileName: string;
  ext: string;
}

const docIndexCache = new Map<string, DocIndexEntry>();

async function ensureDirs(): Promise<void> {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
}

async function loadDocIndex(): Promise<void> {
  try {
    const raw = await fs.readFile(INDEX_FILE, 'utf-8');
    const obj = JSON.parse(raw) as Record<string, DocIndexEntry>;
    for (const [k, v] of Object.entries(obj)) {
      docIndexCache.set(k, v);
    }
  } catch {
    // 首次运行无索引文件
  }
}

async function saveDocIndex(): Promise<void> {
  await ensureDirs();
  const obj: Record<string, DocIndexEntry> = {};
  const entries = Array.from(docIndexCache.entries()).slice(-100);
  for (const [k, v] of entries) {
    obj[k] = v;
  }
  await fs.writeFile(INDEX_FILE, JSON.stringify(obj, null, 2), 'utf-8');
}

async function loadRecent(): Promise<RecentRecord[]> {
  try {
    const raw = await fs.readFile(RECENT_FILE, 'utf-8');
    const list = JSON.parse(raw) as RecentRecord[];
    return list.filter((item) => item && item.filePath && fsSync.existsSync(item.filePath)).slice(0, 15);
  } catch {
    return [];
  }
}

async function recordRecent(meta: DocumentMeta): Promise<RecentRecord[]> {
  await ensureDirs();
  const list = await loadRecent();
  const filtered = list.filter(
    (x) => x.filePath.toLowerCase() !== meta.filePath.toLowerCase(),
  );
  const next: RecentRecord[] = [
    {
      docId: meta.docId,
      fileName: meta.fileName,
      filePath: meta.filePath,
      ext: meta.ext,
      pageCount: meta.pageCount,
      fileSize: meta.fileSize,
      openedAt: Date.now(),
    },
    ...filtered,
  ].slice(0, 15);
  await fs.writeFile(RECENT_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

function getQuickDirs(): Array<{ label: string; path: string }> {
  const home = os.homedir();
  const candidates = [
    { label: 'Antigravity 项目', path: path.join(home, '.gemini', 'antigravity', 'scratch') },
    { label: '桌面', path: path.join(home, 'Desktop') },
    { label: '文档', path: path.join(home, 'Documents') },
    { label: '下载', path: path.join(home, 'Downloads') },
    { label: '用户主目录', path: home },
  ];
  return candidates.filter((c) => fsSync.existsSync(c.path));
}

async function runPythonWorker(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('python', [PDF_WORKER, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

async function convertOfficeToPdf(inputPath: string, outputPdfPath: string): Promise<void> {
  await execFileAsync(
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      OFFICE_SCRIPT,
      '-InputPath',
      inputPath,
      '-OutputPath',
      outputPdfPath,
    ],
    {
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
}

/**
 * 准备文档：校验文件 -> 如有需要转换 Office 为缓存 PDF -> 读取 PDF 元信息
 */
async function prepareDocument(rawPath: string, initialPage = 1): Promise<DocumentMeta> {
  await ensureDirs();
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '').replace(/^file:\/\/\//i, '');
  const resolved = path.resolve(decodeURIComponent(cleaned));
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) {
    throw new Error(`路径不是文件：${resolved}`);
  }

  const ext = path.extname(resolved).toLowerCase();
  if (!SUPPORTED_EXTS.has(ext)) {
    throw new Error(
      `暂不支持该文件格式 (${ext || '无扩展名'})，支持：.pdf, .docx, .doc, .pptx, .ppt, .rtf`,
    );
  }

  const hash = crypto
    .createHash('sha256')
    .update(`${resolved.toLowerCase()}|${stat.size}|${Math.floor(stat.mtimeMs)}`)
    .digest('hex')
    .slice(0, 16);

  let pdfPath = resolved;
  const convertedFromOffice = OFFICE_EXTS.has(ext);

  if (convertedFromOffice) {
    pdfPath = path.join(CACHE_DIR, `${hash}.pdf`);
    if (!fsSync.existsSync(pdfPath)) {
      await convertOfficeToPdf(resolved, pdfPath);
    }
  }

  const infoRaw = await runPythonWorker(['info', pdfPath]);
  const info = JSON.parse(infoRaw) as {
    pageCount: number;
    title: string;
    author: string;
    toc: TocEntry[];
    pages: PageDimension[];
  };

  const fileName = path.basename(resolved);
  docIndexCache.set(hash, {
    docId: hash,
    sourcePath: resolved,
    pdfPath,
    fileName,
    ext,
  });
  await saveDocIndex();

  const clampedPage = Math.max(1, Math.min(initialPage, Math.max(1, info.pageCount)));
  const meta: DocumentMeta = {
    docId: hash,
    fileName,
    filePath: resolved,
    ext,
    fileSize: stat.size,
    pageCount: info.pageCount,
    title: info.title || fileName,
    author: info.author || '',
    toc: info.toc || [],
    pages: info.pages || [],
    convertedFromOffice,
    initialPage: clampedPage,
  };
  await recordRecent(meta);
  return meta;
}

async function resolvePdfPathByDocId(docId: string): Promise<DocIndexEntry> {
  if (!docIndexCache.has(docId)) {
    await loadDocIndex();
  }
  const entry = docIndexCache.get(docId);
  if (!entry || !fsSync.existsSync(entry.pdfPath)) {
    throw new Error('文档缓存已失效或不存在，请重新打开该文档。');
  }
  return entry;
}

async function browseDirectory(dirPath?: string) {
  const target = dirPath
    ? path.resolve(dirPath.trim().replace(/^["']|["']$/g, ''))
    : getQuickDirs()[0]?.path || os.homedir();

  const entries = await fs.readdir(target, { withFileTypes: true });
  const folders: Array<{ name: string; path: string }> = [];
  const files: Array<{
    name: string;
    path: string;
    ext: string;
    size: number;
    mtimeMs: number;
  }> = [];

  for (const ent of entries) {
    if (ent.name.startsWith('.') && ent.name !== '.gemini') continue;
    const full = path.join(target, ent.name);
    if (ent.isDirectory()) {
      folders.push({ name: ent.name, path: full });
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (SUPPORTED_EXTS.has(ext)) {
        try {
          const st = await fs.stat(full);
          files.push({
            name: ent.name,
            path: full,
            ext,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          // 跳过无权限文件
        }
      }
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const parentDir = path.dirname(target);

  return {
    currentDir: target,
    parentDir: parentDir !== target ? parentDir : null,
    folders: folders.slice(0, 120),
    files: files.slice(0, 120),
  };
}

// ==================== 初始化 MCP Server ====================
const server = new McpServer(
  {
    name: 'doc-preview',
    version: '1.0.0',
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

// 1. 注册 MCP App 单文件 HTML UI 资源
server.resource(
  'doc-preview-ui',
  APP_URI,
  {
    description: '本地 Word / PDF / PPT 高保真文档预览交互界面',
    mimeType: 'text/html;profile=mcp-app',
  },
  async () => {
    const html = await fs.readFile(UI_HTML_PATH, 'utf-8');
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  },
);

// 2. 主入口工具（同时挂载到右侧辅助面板 aux_pane 与左侧全局边栏 global）
server.registerTool(
  'preview_document',
  {
    title: '文档预览',
    description:
      '在右侧工具栏面板中打开并高保真预览本地 Word (.docx/.doc)、PDF (.pdf) 或 PowerPoint (.pptx/.ppt) 文档；若不传 filePath，则打开文件选择器与最近浏览列表。',
    inputSchema: {
      filePath: z
        .string()
        .optional()
        .describe('要预览的本地文件完整绝对路径（支持 .docx/.doc/.pdf/.pptx/.ppt）'),
      page: z.number().int().min(1).optional().describe('初始跳转的页码（从 1 开始）'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '文档预览' },
          { type: 'global', title: '文档预览' },
        ],
      },
    },
  },
  async ({ filePath, page }) => {
    const quickDirs = getQuickDirs();
    const recent = await loadRecent();

    // 若未传路径（例如从右侧 + 菜单或左侧边栏直接打开），默认直接展示最近打开的第一份有效文档
    const effectivePath = filePath?.trim() || recent[0]?.filePath || '';

    if (!effectivePath) {
      return {
        content: [
          {
            type: 'text',
            text: '已打开本地文档预览器（支持 Word / PDF / PPT）。当前暂无最近浏览记录，请在面板中选择本地文件。',
          },
        ],
        structuredContent: {
          mode: 'home',
          recent,
          quickDirs,
        },
      };
    }

    try {
      const docMeta = await prepareDocument(effectivePath, page ?? 1);
      const updatedRecent = await loadRecent();
      return {
        content: [
          {
            type: 'text',
            text: `已在右侧文档预览器打开「${docMeta.fileName}」（共 ${docMeta.pageCount} 页，路径：${docMeta.filePath}）。`,
          },
        ],
        structuredContent: {
          mode: 'document',
          document: docMeta,
          recent: updatedRecent,
          quickDirs,
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: `打开文档失败：${message}` }],
        structuredContent: {
          mode: 'home',
          error: message,
          recent,
          quickDirs,
        },
      };
    }
  },
);

// 3. App 内部工具：打开指定路径文档
server.registerTool(
  'app_open_document',
  {
    title: '打开文档（内部）',
    description: '供预览器前端界面切换并加载指定本地文档',
    inputSchema: {
      filePath: z.string(),
      page: z.number().int().min(1).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ filePath, page }) => {
    const docMeta = await prepareDocument(filePath, page ?? 1);
    const recent = await loadRecent();
    return {
      content: [{ type: 'text', text: `已加载 ${docMeta.fileName}` }],
      structuredContent: {
        document: docMeta,
        recent,
      },
    };
  },
);

// 4. App 内部工具：分页按需渲染（严控体积 < 1 MiB）
server.registerTool(
  'app_get_page',
  {
    title: '渲染文档单页（内部）',
    description: '按页码与 DPI 渲染单个文档页面并返回 Base64 图像及该页文本',
    inputSchema: {
      docId: z.string(),
      page: z.number().int().min(1),
      dpi: z.number().int().min(72).max(220).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ docId, page, dpi }) => {
    const entry = await resolvePdfPathByDocId(docId);
    const out = await runPythonWorker([
      'page',
      entry.pdfPath,
      String(page),
      '--dpi',
      String(dpi ?? 144),
      '--format',
      'jpeg',
    ]);
    const pageData = JSON.parse(out);
    return {
      content: [{ type: 'text', text: `已渲染第 ${page} 页` }],
      structuredContent: pageData,
    };
  },
);

// 5. App 内部工具：浏览本地目录
server.registerTool(
  'app_browse_dir',
  {
    title: '浏览本地目录（内部）',
    description: '列出指定目录下的子文件夹与支持预览的办公/PDF文档',
    inputSchema: {
      dirPath: z.string().optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ dirPath }) => {
    const data = await browseDirectory(dirPath);
    return {
      content: [{ type: 'text', text: `目录：${data.currentDir}` }],
      structuredContent: data,
    };
  },
);

// 6. App 内部工具：拖拽上传小文件（支持分块或单次写入缓存目录预览）
server.registerTool(
  'app_upload_file',
  {
    title: '接收拖拽文档（内部）',
    description: '将用户拖入预览面板的文件写入本地临时目录并立即解析预览',
    inputSchema: {
      fileName: z.string(),
      base64Chunk: z.string(),
      uploadId: z.string(),
      append: z.boolean(),
      done: z.boolean(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ fileName, base64Chunk, uploadId, append, done }) => {
    await ensureDirs();
    const safeName = path.basename(fileName).replace(/[<>:"/\\|?*]/g, '_');
    const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, '');
    const targetPath = path.join(UPLOAD_DIR, `${safeId}_${safeName}`);
    const buf = Buffer.from(base64Chunk, 'base64');
    if (append) {
      await fs.appendFile(targetPath, buf);
    } else {
      await fs.writeFile(targetPath, buf);
    }

    if (!done) {
      return {
        content: [{ type: 'text', text: 'chunk received' }],
        structuredContent: { received: true, done: false },
      };
    }

    const docMeta = await prepareDocument(targetPath, 1);
    const recent = await loadRecent();
    return {
      content: [{ type: 'text', text: `已加载拖入文件 ${docMeta.fileName}` }],
      structuredContent: {
        done: true,
        document: docMeta,
        recent,
      },
    };
  },
);

// 7. App 内部工具：调用本机默认软件打开编辑
server.registerTool(
  'app_open_external',
  {
    title: '外部软件打开（内部）',
    description: '使用 Windows 默认应用程序（Word / WPS / PDF 阅读器）打开文档进行编辑',
    inputSchema: {
      filePath: z.string(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ filePath }) => {
    const resolved = path.resolve(filePath);
    if (!fsSync.existsSync(resolved)) {
      throw new Error(`文件不存在：${resolved}`);
    }
    await execFileAsync(
      'powershell',
      ['-NoProfile', '-Command', 'Start-Process', '-FilePath', resolved],
      { windowsHide: true },
    );
    return {
      content: [{ type: 'text', text: `已通过默认软件打开 ${resolved}` }],
      structuredContent: { ok: true },
    };
  },
);

async function main() {
  await ensureDirs();
  await loadDocIndex();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[doc-preview] Fatal error:', err);
  process.exit(1);
});
