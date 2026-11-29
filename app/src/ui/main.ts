import './style.css';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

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

interface QuickDir {
  label: string;
  path: string;
}

interface PageResult {
  page: number;
  pageCount: number;
  width: number;
  height: number;
  dataUri: string;
  text: string;
}

// ==================== DOM 引用 ====================
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const btnHome = $<HTMLButtonElement>('btn-home');
const extBadge = $<HTMLSpanElement>('ext-badge');
const docTitleEl = $<HTMLSpanElement>('doc-title');
const viewerControls = $<HTMLDivElement>('viewer-controls');
const viewerActions = $<HTMLDivElement>('viewer-actions');
const pageInput = $<HTMLInputElement>('page-input');
const pageTotalEl = $<HTMLSpanElement>('page-total');
const btnZoomOut = $<HTMLButtonElement>('btn-zoom-out');
const btnZoomReset = $<HTMLButtonElement>('btn-zoom-reset');
const btnZoomIn = $<HTMLButtonElement>('btn-zoom-in');
const btnToc = $<HTMLButtonElement>('btn-toc');
const btnText = $<HTMLButtonElement>('btn-text');
const btnAttach = $<HTMLButtonElement>('btn-attach');
const btnExternal = $<HTMLButtonElement>('btn-external');

const toastEl = $<HTMLDivElement>('toast');
const homeView = $<HTMLElement>('home-view');
const viewerView = $<HTMLElement>('viewer-view');
const pathInput = $<HTMLInputElement>('path-input');
const btnOpenPath = $<HTMLButtonElement>('btn-open-path');
const dropZone = $<HTMLDivElement>('drop-zone');
const filePicker = $<HTMLInputElement>('file-picker');
const recentSection = $<HTMLDivElement>('recent-section');
const recentList = $<HTMLDivElement>('recent-list');
const quickDirsEl = $<HTMLDivElement>('quick-dirs');
const btnDirUp = $<HTMLButtonElement>('btn-dir-up');
const currentDirLabel = $<HTMLSpanElement>('current-dir-label');
const browserList = $<HTMLDivElement>('browser-list');

const tocDrawer = $<HTMLElement>('toc-drawer');
const tocList = $<HTMLDivElement>('toc-list');
const btnCloseToc = $<HTMLButtonElement>('btn-close-toc');
const textDrawer = $<HTMLElement>('text-drawer');
const textPageNo = $<HTMLSpanElement>('text-page-no');
const pageTextContent = $<HTMLPreElement>('page-text-content');
const btnCopyText = $<HTMLButtonElement>('btn-copy-text');
const btnCloseText = $<HTMLButtonElement>('btn-close-text');

const canvasWrap = $<HTMLDivElement>('canvas-wrap');
const pagesContainer = $<HTMLDivElement>('pages-container');

// ==================== 状态 ====================
let currentDoc: DocumentMeta | null = null;
let currentPage = 1;
let zoomMode: 'fit' | 'percent' = 'fit';
let zoomPercent = 100;
let currentDir = '';
let parentDir: string | null = null;
let canUpdateContext = false;
let toastTimer: number | null = null;
let pageObserver: IntersectionObserver | null = null;
let scrollRaf = 0;

// 内存页缓存与严格并发限流队列（Antigravity 单应用上限 4 路并发，这里保守限制为 2 路）
const pageCache = new Map<string, PageResult>();
const pendingQueue: Array<{ docId: string; page: number }> = [];
const queuedKeys = new Set<string>();
let activeRequests = 0;
const MAX_CONCURRENT_REQUESTS = 2;

const app = new App({ name: 'doc-preview', version: '1.1.0' }, {});

function showToast(msg: string, isError = false, duration = 3500) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.remove('hidden');
  if (toastTimer) window.clearTimeout(toastTimer);
  if (duration > 0) {
    toastTimer = window.setTimeout(() => toastEl.classList.add('hidden'), duration);
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showHomeView() {
  homeView.classList.remove('hidden');
  viewerView.classList.add('hidden');
  viewerControls.classList.add('hidden');
  viewerActions.classList.add('hidden');
  extBadge.classList.add('hidden');
  docTitleEl.textContent = '文档预览器';
  docTitleEl.title = '';
}

function showViewerView() {
  homeView.classList.add('hidden');
  viewerView.classList.remove('hidden');
  viewerControls.classList.remove('hidden');
  viewerActions.classList.remove('hidden');
}

function getPageTargetWidth(): number {
  const availW = Math.max(260, canvasWrap.clientWidth - 36);
  if (zoomMode === 'fit') {
    btnZoomReset.textContent = '适应';
    return availW;
  }
  btnZoomReset.textContent = `${zoomPercent}%`;
  return Math.round((availW * zoomPercent) / 100);
}

function applyAllPagesSize() {
  if (!currentDoc) return;
  const targetW = getPageTargetWidth();
  const sheets = pagesContainer.querySelectorAll<HTMLDivElement>('.page-sheet');
  sheets.forEach((sheet) => {
    const ratio = parseFloat(sheet.dataset.ratio || '1.414');
    sheet.style.width = `${targetW}px`;
    sheet.style.height = `${Math.round(targetW * ratio)}px`;
  });
}

function updateCurrentPageIndicator(pageNum: number) {
  if (!currentDoc) return;
  const clamped = Math.max(1, Math.min(pageNum, currentDoc.pageCount));
  currentPage = clamped;
  if (document.activeElement !== pageInput) {
    pageInput.value = String(clamped);
  }
  textPageNo.textContent = String(clamped);
  const cached = pageCache.get(`${currentDoc.docId}:${clamped}`);
  if (cached) {
    pageTextContent.textContent =
      cached.text || '（本页无可提取纯文本，可能为扫描件或纯图片页）';
  }
}

function detectVisiblePage() {
  if (!currentDoc || viewerView.classList.contains('hidden')) return;
  const sheets = pagesContainer.querySelectorAll<HTMLDivElement>('.page-sheet');
  if (!sheets.length) return;

  const wrapRect = canvasWrap.getBoundingClientRect();
  const centerY = wrapRect.top + wrapRect.height * 0.38;
  let bestPage = currentPage;
  let bestDist = Infinity;

  sheets.forEach((sheet) => {
    const r = sheet.getBoundingClientRect();
    const sheetMid = (r.top + r.bottom) / 2;
    const dist = Math.abs(sheetMid - centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestPage = parseInt(sheet.dataset.page || '1', 10);
    }
  });

  if (bestPage !== currentPage) {
    updateCurrentPageIndicator(bestPage);
  }
}

function applyRenderedPageToDom(docId: string, data: PageResult) {
  if (!currentDoc || currentDoc.docId !== docId) return;
  const sheet = pagesContainer.querySelector<HTMLDivElement>(
    `.page-sheet[data-page="${data.page}"]`,
  );
  if (!sheet) return;
  const img = sheet.querySelector<HTMLImageElement>('img');
  if (img && img.src !== data.dataUri) {
    img.src = data.dataUri;
  }
  sheet.classList.add('loaded');
  if (data.page === currentPage) {
    pageTextContent.textContent =
      data.text || '（本页无可提取纯文本，可能为扫描件或纯图片页）';
  }
}

function enqueuePageLoad(docId: string, page: number, highPriority = false) {
  const key = `${docId}:${page}`;
  const cached = pageCache.get(key);
  if (cached) {
    applyRenderedPageToDom(docId, cached);
    return;
  }
  if (queuedKeys.has(key)) return;
  queuedKeys.add(key);
  if (highPriority) {
    pendingQueue.unshift({ docId, page });
  } else {
    pendingQueue.push({ docId, page });
  }
  pumpPageQueue();
}

function pumpPageQueue() {
  while (activeRequests < MAX_CONCURRENT_REQUESTS && pendingQueue.length > 0) {
    const task = pendingQueue.shift()!;
    const key = `${task.docId}:${task.page}`;
    // 跳过已切换走的旧文档任务
    if (!currentDoc || currentDoc.docId !== task.docId) {
      queuedKeys.delete(key);
      continue;
    }

    activeRequests++;
    app
      .callServerTool({
        name: 'app_get_page',
        arguments: { docId: task.docId, page: task.page, dpi: 150 },
      })
      .then((res) => {
        if (res.isError) {
          throw new Error(
            res.content?.find((c) => c.type === 'text')?.text || '渲染失败',
          );
        }
        const data = res.structuredContent as unknown as PageResult;
        if (pageCache.size > 60) {
          const firstKey = pageCache.keys().next().value;
          if (firstKey) pageCache.delete(firstKey);
        }
        pageCache.set(key, data);
        applyRenderedPageToDom(task.docId, data);
      })
      .catch((err) => {
        const sheet = pagesContainer.querySelector<HTMLDivElement>(
          `.page-sheet[data-page="${task.page}"]`,
        );
        const holder = sheet?.querySelector<HTMLDivElement>('.page-placeholder');
        if (holder) {
          holder.innerHTML = `<span style="color:#dc2626">第 ${task.page} 页加载失败</span>`;
        }
        showToast(
          `第 ${task.page} 页渲染失败：${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      })
      .finally(() => {
        activeRequests--;
        queuedKeys.delete(key);
        pumpPageQueue();
      });
  }
}

function scrollToPage(pageNum: number, smooth = true) {
  if (!currentDoc) return;
  const clamped = Math.max(1, Math.min(pageNum, currentDoc.pageCount));
  const sheet = pagesContainer.querySelector<HTMLDivElement>(
    `.page-sheet[data-page="${clamped}"]`,
  );
  if (!sheet) return;
  updateCurrentPageIndicator(clamped);
  enqueuePageLoad(currentDoc.docId, clamped, true);
  sheet.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
}

function buildContinuousPages(doc: DocumentMeta) {
  if (pageObserver) {
    pageObserver.disconnect();
    pageObserver = null;
  }
  pendingQueue.length = 0;
  queuedKeys.clear();
  pagesContainer.innerHTML = '';

  const targetW = getPageTargetWidth();
  const frag = document.createDocumentFragment();

  for (let p = 1; p <= doc.pageCount; p++) {
    const dim = doc.pages?.[p - 1];
    const ratio = dim && dim.width > 0 ? dim.height / dim.width : 1.414;

    const sheet = document.createElement('div');
    sheet.className = 'page-sheet';
    sheet.dataset.page = String(p);
    sheet.dataset.ratio = ratio.toFixed(4);
    sheet.style.width = `${targetW}px`;
    sheet.style.height = `${Math.round(targetW * ratio)}px`;

    const placeholder = document.createElement('div');
    placeholder.className = 'page-placeholder';
    placeholder.innerHTML = `<div class="spinner"></div><span>第 ${p} / ${doc.pageCount} 页</span>`;

    const img = document.createElement('img');
    img.alt = `${doc.fileName} - 第 ${p} 页`;
    img.decoding = 'async';

    const badge = document.createElement('span');
    badge.className = 'page-badge';
    badge.textContent = `${p} / ${doc.pageCount}`;

    sheet.append(placeholder, img, badge);
    frag.appendChild(sheet);

    const cached = pageCache.get(`${doc.docId}:${p}`);
    if (cached) {
      img.src = cached.dataUri;
      sheet.classList.add('loaded');
    }
  }

  pagesContainer.appendChild(frag);

  // 视口前后预留 700px 提前懒加载，滚动如 WPS 般丝滑无等待
  pageObserver = new IntersectionObserver(
    (entries) => {
      if (!currentDoc || currentDoc.docId !== doc.docId) return;
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const el = entry.target as HTMLDivElement;
          const p = parseInt(el.dataset.page || '1', 10);
          enqueuePageLoad(doc.docId, p, false);
        }
      }
    },
    {
      root: canvasWrap,
      rootMargin: '700px 0px',
      threshold: 0.01,
    },
  );

  pagesContainer.querySelectorAll('.page-sheet').forEach((el) => {
    pageObserver!.observe(el);
  });

  // 优先立刻加载初始页与紧邻下一页
  const startPage = Math.max(1, Math.min(doc.initialPage || 1, doc.pageCount));
  enqueuePageLoad(doc.docId, startPage, true);
  if (startPage + 1 <= doc.pageCount) {
    enqueuePageLoad(doc.docId, startPage + 1, false);
  }

  requestAnimationFrame(() => {
    applyAllPagesSize();
    if (startPage > 1) {
      scrollToPage(startPage, false);
    } else {
      canvasWrap.scrollTop = 0;
      updateCurrentPageIndicator(1);
    }
  });
}

function loadDocumentMeta(doc: DocumentMeta) {
  currentDoc = doc;
  currentPage = doc.initialPage || 1;
  zoomMode = 'fit';
  zoomPercent = 100;

  const extClean = doc.ext.replace('.', '').toLowerCase();
  extBadge.textContent = extClean.toUpperCase();
  extBadge.className = `ext-badge ${extClean}`;
  docTitleEl.textContent = doc.fileName;
  docTitleEl.title = doc.filePath;
  pageTotalEl.textContent = String(doc.pageCount);
  pageInput.max = String(doc.pageCount);
  pageInput.value = String(currentPage);

  // 目录大纲
  if (doc.toc && doc.toc.length > 0) {
    btnToc.classList.remove('hidden');
    tocList.innerHTML = '';
    for (const item of doc.toc) {
      const row = document.createElement('div');
      row.className = 'toc-item';
      row.style.paddingLeft = `${8 + (Math.max(1, item.level) - 1) * 12}px`;
      const tSpan = document.createElement('span');
      tSpan.textContent = item.title;
      const pSpan = document.createElement('span');
      pSpan.style.opacity = '0.6';
      pSpan.textContent = String(item.page);
      row.append(tSpan, pSpan);
      row.onclick = () => scrollToPage(item.page, true);
      tocList.appendChild(row);
    }
  } else {
    btnToc.classList.add('hidden');
    tocDrawer.classList.add('hidden');
  }

  btnAttach.classList.toggle('hidden', !canUpdateContext);
  showViewerView();
  buildContinuousPages(doc);
}

function renderRecent(recent: RecentRecord[]) {
  if (!recent || recent.length === 0) {
    recentSection.classList.add('hidden');
    return;
  }
  recentSection.classList.remove('hidden');
  recentList.innerHTML = '';
  for (const item of recent) {
    const row = document.createElement('div');
    row.className = 'file-row';
    const extClean = item.ext.replace('.', '').toLowerCase();
    row.innerHTML = `
      <div class="file-row-main">
        <span class="ext-badge ${extClean}">${extClean.toUpperCase()}</span>
        <span class="file-row-name" title="${item.filePath}"></span>
      </div>
      <span class="file-row-meta">${item.pageCount} 页 · ${formatSize(item.fileSize)}</span>
    `;
    (row.querySelector('.file-row-name') as HTMLElement).textContent = item.fileName;
    row.onclick = () => openByPath(item.filePath);
    recentList.appendChild(row);
  }
}

function renderQuickDirs(dirs: QuickDir[]) {
  quickDirsEl.innerHTML = '';
  for (const d of dirs || []) {
    const btn = document.createElement('button');
    btn.className = 'chip-btn';
    btn.textContent = d.label;
    btn.onclick = () => loadDirectory(d.path);
    quickDirsEl.appendChild(btn);
  }
}

async function loadDirectory(dirPath?: string) {
  browserList.innerHTML = '<div class="empty-hint">正在读取目录...</div>';
  try {
    const res = await app.callServerTool({
      name: 'app_browse_dir',
      arguments: dirPath ? { dirPath } : {},
    });
    if (res.isError) {
      throw new Error(res.content?.find((c) => c.type === 'text')?.text || '读取目录失败');
    }
    const data = res.structuredContent as unknown as {
      currentDir: string;
      parentDir: string | null;
      folders: Array<{ name: string; path: string }>;
      files: Array<{ name: string; path: string; ext: string; size: number }>;
    };
    currentDir = data.currentDir;
    parentDir = data.parentDir;
    currentDirLabel.textContent = currentDir;
    currentDirLabel.title = currentDir;
    btnDirUp.disabled = !parentDir;

    browserList.innerHTML = '';
    if (data.folders.length === 0 && data.files.length === 0) {
      browserList.innerHTML =
        '<div class="empty-hint">当前目录暂无可预览的 Word / PDF / PPT 文件或子文件夹</div>';
      return;
    }

    for (const folder of data.folders) {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.innerHTML = `
        <div class="file-row-main">
          <span>📂</span>
          <span class="file-row-name"></span>
        </div>
        <span class="file-row-meta">文件夹</span>
      `;
      (row.querySelector('.file-row-name') as HTMLElement).textContent = folder.name;
      row.onclick = () => loadDirectory(folder.path);
      browserList.appendChild(row);
    }

    for (const file of data.files) {
      const row = document.createElement('div');
      row.className = 'file-row';
      const extClean = file.ext.replace('.', '').toLowerCase();
      row.innerHTML = `
        <div class="file-row-main">
          <span class="ext-badge ${extClean}">${extClean.toUpperCase()}</span>
          <span class="file-row-name"></span>
        </div>
        <span class="file-row-meta">${formatSize(file.size)}</span>
      `;
      (row.querySelector('.file-row-name') as HTMLElement).textContent = file.name;
      row.onclick = () => openByPath(file.path);
      browserList.appendChild(row);
    }
  } catch (err) {
    browserList.innerHTML = `<div class="empty-hint">读取失败：${
      err instanceof Error ? err.message : String(err)
    }</div>`;
  }
}

async function openByPath(filePath: string) {
  if (!filePath.trim()) return;
  showToast('正在解析/转换文档，首次打开 Office 文档需 1~3 秒...', false, 0);
  try {
    const res = await app.callServerTool({
      name: 'app_open_document',
      arguments: { filePath: filePath.trim() },
    });
    if (res.isError) {
      throw new Error(res.content?.find((c) => c.type === 'text')?.text || '打开失败');
    }
    toastEl.classList.add('hidden');
    const data = res.structuredContent as unknown as {
      document: DocumentMeta;
      recent: RecentRecord[];
    };
    renderRecent(data.recent);
    loadDocumentMeta(data.document);
  } catch (err) {
    showToast(`打开失败：${err instanceof Error ? err.message : String(err)}`, true, 5000);
  }
}

async function handleUploadedFile(file: File) {
  const maxBytes = 30 * 1024 * 1024;
  if (file.size > maxBytes) {
    showToast('拖入文件超过 30 MB，请改用上方路径输入或目录浏览器直接打开。', true);
    return;
  }
  showToast(`正在加载「${file.name}」...`, false, 0);
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const uploadId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const chunkSize = 300 * 1024;
    let offset = 0;
    let lastRes: any = null;
    while (offset < buf.length || buf.length === 0) {
      const slice = buf.subarray(offset, offset + chunkSize);
      let binary = '';
      for (let i = 0; i < slice.length; i++) binary += String.fromCharCode(slice[i]);
      const base64Chunk = btoa(binary);
      const done = offset + chunkSize >= buf.length;
      lastRes = await app.callServerTool({
        name: 'app_upload_file',
        arguments: {
          fileName: file.name,
          base64Chunk,
          uploadId,
          append: offset > 0,
          done,
        },
      });
      if (lastRes.isError) {
        throw new Error(
          lastRes.content?.find((c: any) => c.type === 'text')?.text || '加载失败',
        );
      }
      if (done) break;
      offset += chunkSize;
    }

    toastEl.classList.add('hidden');
    const data = lastRes.structuredContent as {
      document: DocumentMeta;
      recent: RecentRecord[];
    };
    renderRecent(data.recent);
    loadDocumentMeta(data.document);
  } catch (err) {
    showToast(`拖入预览失败：${err instanceof Error ? err.message : String(err)}`, true, 5000);
  }
}

// ==================== 事件绑定 ====================
btnHome.onclick = () => {
  if (!homeView.classList.contains('hidden') && currentDoc) {
    // 若已在首页且当前有打开中的文档，再点一次快速返回阅读视图
    showViewerView();
    return;
  }
  showHomeView();
  if (!currentDir) loadDirectory();
};

btnOpenPath.onclick = () => openByPath(pathInput.value);
pathInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') openByPath(pathInput.value);
});

dropZone.onclick = () => filePicker.click();
filePicker.onchange = () => {
  const f = filePicker.files?.[0];
  if (f) handleUploadedFile(f);
  filePicker.value = '';
};
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  const f = e.dataTransfer?.files?.[0];
  if (f) handleUploadedFile(f);
});

btnDirUp.onclick = () => {
  if (parentDir) loadDirectory(parentDir);
};

// 滚动时实时同步顶部页码与纯文本抽屉
canvasWrap.addEventListener(
  'scroll',
  () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      detectVisiblePage();
    });
  },
  { passive: true },
);

// 支持 Ctrl + 滚轮缩放（WPS / 浏览器阅读器习惯）
canvasWrap.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey || !currentDoc) return;
    e.preventDefault();
    zoomMode = 'percent';
    zoomPercent = e.deltaY < 0
      ? Math.min(240, zoomPercent + 15)
      : Math.max(50, zoomPercent - 15);
    applyAllPagesSize();
  },
  { passive: false },
);

pageInput.addEventListener('change', () => {
  const v = parseInt(pageInput.value, 10);
  if (!Number.isNaN(v)) scrollToPage(v, true);
});

btnZoomIn.onclick = () => {
  zoomMode = 'percent';
  zoomPercent = Math.min(240, zoomPercent + 20);
  applyAllPagesSize();
};
btnZoomOut.onclick = () => {
  zoomMode = 'percent';
  zoomPercent = Math.max(50, zoomPercent - 20);
  applyAllPagesSize();
};
btnZoomReset.onclick = () => {
  zoomMode = 'fit';
  zoomPercent = 100;
  applyAllPagesSize();
};

btnToc.onclick = () => tocDrawer.classList.toggle('hidden');
btnCloseToc.onclick = () => tocDrawer.classList.add('hidden');

btnText.onclick = () => textDrawer.classList.toggle('hidden');
btnCloseText.onclick = () => textDrawer.classList.add('hidden');
btnCopyText.onclick = async () => {
  try {
    await navigator.clipboard.writeText(pageTextContent.textContent || '');
    showToast('已复制当前页文字到剪贴板');
  } catch {
    showToast('当前沙箱限制直接写入剪贴板，请手动选中复制', true);
  }
};

btnExternal.onclick = async () => {
  if (!currentDoc) return;
  try {
    await app.callServerTool({
      name: 'app_open_external',
      arguments: { filePath: currentDoc.filePath },
    });
    showToast('已调用系统默认程序打开该文档');
  } catch (err) {
    showToast(`外部打开失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
};

btnAttach.onclick = async () => {
  if (!currentDoc || !canUpdateContext) return;
  const cached = pageCache.get(`${currentDoc.docId}:${currentPage}`);
  const snippet = (cached?.text || '').slice(0, 6000);
  try {
    await app.updateModelContext({
      content: [
        {
          type: 'text',
          text: `用户当前正在预览文档「${currentDoc.fileName}」（路径：${currentDoc.filePath}）的第 ${currentPage}/${currentDoc.pageCount} 页。\n\n该页文本内容：\n${snippet}`,
        },
      ],
    });
    showToast(`已将第 ${currentPage} 页上下文附带到你的下一条对话中`);
  } catch (err) {
    showToast(`附带上下文失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
};

window.addEventListener('resize', () => {
  if (zoomMode === 'fit') applyAllPagesSize();
});

// ==================== MCP App 生命周期注册（必须在 connect 前） ====================
app.ontoolinput = ({ arguments: args }) => {
  const fp = (args as Record<string, unknown>)?.filePath;
  if (typeof fp === 'string' && fp.trim()) {
    showToast(`正在加载文档：${fp}...`, false, 0);
  }
};

app.ontoolresult = (result) => {
  toastEl.classList.add('hidden');
  const data = result.structuredContent as
    | {
        mode?: 'home' | 'document';
        document?: DocumentMeta;
        recent?: RecentRecord[];
        quickDirs?: QuickDir[];
        error?: string;
      }
    | undefined;

  if (!data) return;
  if (data.recent) renderRecent(data.recent);
  if (data.quickDirs) renderQuickDirs(data.quickDirs);
  if (data.error) showToast(data.error, true, 6000);

  if (data.mode === 'document' && data.document) {
    loadDocumentMeta(data.document);
  } else {
    showHomeView();
    loadDirectory();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  canUpdateContext = Boolean(caps?.updateModelContext);
  btnAttach.classList.toggle('hidden', !canUpdateContext || !currentDoc);
}

bootstrap().catch((err) => {
  showToast(`初始化连接失败：${err instanceof Error ? err.message : String(err)}`, true, 0);
});
