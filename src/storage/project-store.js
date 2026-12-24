import { mkdir, readdir, readFile, rename, rm, writeFile, stat } from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { randomUUID } from 'node:crypto';

function safeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function extFromMime(mime) {
  if (/png/i.test(mime)) return '.png';
  if (/webp/i.test(mime)) return '.webp';
  if (/gif/i.test(mime)) return '.gif';
  return '.jpg';
}

export class ProjectStore {
  constructor(rootDir) {
    this.rootDir = resolve(rootDir);
    this._locks = new Map();
  }

  async _withLock(key, fn) {
    const prev = this._locks.get(key) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this._locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this._locks.get(key) === tail) {
        this._locks.delete(key);
      }
    }
  }

  async ensureRoot() {
    await mkdir(this.rootDir, { recursive: true });
  }

  projectDir(projectId) {
    const clean = safeId(projectId);
    if (!clean) throw new Error('无效的工程 ID');
    return join(this.rootDir, clean);
  }

  async _readProjectUnlocked(projectId) {
    const metaPath = join(this.projectDir(projectId), 'project.json');
    const raw = await readFile(metaPath, 'utf8');
    return JSON.parse(raw);
  }

  async _writeProjectUnlocked(project) {
    const dir = this.projectDir(project.id);
    await mkdir(dir, { recursive: true });
    project.updatedAt = new Date().toISOString();
    const metaPath = join(dir, 'project.json');
    const tmpPath = join(dir, `project.${randomUUID().slice(0, 8)}.tmp`);
    await writeFile(tmpPath, JSON.stringify(project, null, 2), 'utf8');
    await rename(tmpPath, metaPath);
    return project;
  }

  async listProjects() {
    await this.ensureRoot();
    const entries = await readdir(this.rootDir, { withFileTypes: true });
    const list = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = join(this.rootDir, entry.name, 'project.json');
      try {
        const raw = await readFile(metaPath, 'utf8');
        const data = JSON.parse(raw);
        list.push({
          id: data.id,
          name: data.name,
          pageCount: Array.isArray(data.pages) ? data.pages.length : 0,
          updatedAt: data.updatedAt,
        });
      } catch {
        // 忽略无效目录
      }
    }
    return list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  async createProject(name = '未命名漫画工程') {
    await this.ensureRoot();
    const id = `proj_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const dir = this.projectDir(id);
    for (const sub of ['raw', 'auto', 'paint', 'mask']) {
      await mkdir(join(dir, sub), { recursive: true });
    }

    const project = {
      id,
      name: String(name || '未命名漫画工程').trim() || '未命名漫画工程',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      workContext: '',
      glossary: [],
      stylePrompt: '',
      sfxMode: 'translate',
      pages: [],
    };
    return this._withLock(id, () => this._writeProjectUnlocked(project));
  }

  async getProject(projectId) {
    return this._withLock(safeId(projectId), () => this._readProjectUnlocked(projectId));
  }

  async saveProject(project) {
    const id = safeId(project?.id);
    if (!id) throw new Error('无效的工程 ID');
    return this._withLock(id, () => this._writeProjectUnlocked({ ...project, id }));
  }

  async updateProject(projectId, mutator) {
    const id = safeId(projectId);
    if (!id) throw new Error('无效的工程 ID');
    return this._withLock(id, async () => {
      const project = await this._readProjectUnlocked(id);
      const updated = (await mutator(project)) || project;
      return this._writeProjectUnlocked(updated);
    });
  }

  async renameProject(projectId, name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('工程名称不能为空');
    return this.updateProject(projectId, (project) => {
      project.name = trimmed;
    });
  }

  async deleteProject(projectId) {
    const id = safeId(projectId);
    if (!id) throw new Error('无效的工程 ID');
    return this._withLock(id, async () => {
      const dir = this.projectDir(id);
      await stat(join(dir, 'project.json'));
      await rm(dir, { recursive: true, force: true });
      return { deleted: true, id };
    });
  }

  async addPageFromDataUrl(projectId, { filename, dataUrl, width, height }) {
    const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      throw new Error('图片格式无效，需为 Base64 Data URL');
    }
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    const pageId = `p_${Date.now().toString(36)}_${randomUUID().slice(0, 4)}`;
    const ext = extFromMime(mime);
    const storedName = `${pageId}${ext}`;

    return this._withLock(safeId(projectId), async () => {
      const project = await this._readProjectUnlocked(projectId);
      const rawDir = join(this.projectDir(projectId), 'raw');
      await mkdir(rawDir, { recursive: true });
      await writeFile(join(rawDir, storedName), buffer);

      const page = {
        id: pageId,
        originalFilename: basename(filename || storedName),
        rawFile: storedName,
        autoInpaintFile: null,
        paintFile: null,
        maskFile: null,
        regionsFile: null,
        width: Number(width) || 0,
        height: Number(height) || 0,
        ocrRawText: '',
        ocrCache: null,
        noText: false,
        boxes: [],
      };
      project.pages.push(page);
      await this._writeProjectUnlocked(project);
      return page;
    });
  }

  async deletePage(projectId, pageId) {
    return this._withLock(safeId(projectId), async () => {
      const project = await this._readProjectUnlocked(projectId);
      const idx = project.pages.findIndex((p) => p.id === pageId);
      if (idx < 0) throw new Error(`找不到页面: ${pageId}`);
      const [page] = project.pages.splice(idx, 1);

      const dir = this.projectDir(projectId);
      const trashDir = join(dir, '.trash', `del_${safeId(pageId)}_${Date.now()}`);
      await mkdir(trashDir, { recursive: true });
      for (const [file, folder] of [
        [page.rawFile, 'raw'],
        [page.autoInpaintFile, 'auto'],
        [page.paintFile, 'paint'],
        [page.maskFile, 'mask'],
        [page.regionsFile, 'regions'],
      ]) {
        if (!file) continue;
        try {
          await rename(join(dir, folder, file), join(trashDir, file));
        } catch {
          // 缺失则跳过
        }
      }
      await this._writeProjectUnlocked(project);
      return { deletedPageId: pageId, project };
    });
  }

  async reorderPages(projectId, pageIds) {
    return this.updateProject(projectId, (project) => {
      const byId = new Map(project.pages.map((p) => [p.id, p]));
      const next = [];
      for (const pid of pageIds || []) {
        const found = byId.get(pid);
        if (found) {
          next.push(found);
          byId.delete(pid);
        }
      }
      for (const rest of byId.values()) next.push(rest);
      project.pages = next;
    });
  }

  async saveLayerPng(projectId, pageId, layerType, dataUrl) {
    const mapping = {
      paint: { folder: 'paint', field: 'paintFile', suffix: 'paint' },
      auto: { folder: 'auto', field: 'autoInpaintFile', suffix: 'auto' },
      mask: { folder: 'mask', field: 'maskFile', suffix: 'mask' },
      regions: { folder: 'regions', field: 'regionsFile', suffix: 'regions' },
    };
    const cfg = mapping[layerType];
    if (!cfg) throw new Error(`不支持的图层类型: ${layerType}`);

    const match = String(dataUrl || '').match(/^data:image\/png;base64,(.+)$/);
    if (!match) throw new Error(`${layerType} 图层必须为 PNG Base64 Data URL`);
    const buffer = Buffer.from(match[1], 'base64');

    return this._withLock(safeId(projectId), async () => {
      const project = await this._readProjectUnlocked(projectId);
      const page = project.pages.find((p) => p.id === pageId);
      if (!page) throw new Error(`找不到页面: ${pageId}`);

      const targetDir = join(this.projectDir(projectId), cfg.folder);
      await mkdir(targetDir, { recursive: true });
      const fileName = `${safeId(pageId)}_${cfg.suffix}.png`;
      await writeFile(join(targetDir, fileName), buffer);

      page[cfg.field] = fileName;
      await this._writeProjectUnlocked(project);
      return { [cfg.field]: fileName };
    });
  }

  async savePaintLayer(projectId, pageId, dataUrl) {
    return this.saveLayerPng(projectId, pageId, 'paint', dataUrl);
  }

  /**
   * 重置页面：清空切框/译文/修补层，恢复到刚上传状态。
   * 原图 raw 保留；被清除的图层 PNG 先归档到 .trash/<pageId>_<ts>/ 再移除，可手工找回。
   */
  async resetPage(projectId, pageId) {
    return this._withLock(safeId(projectId), async () => {
      const project = await this._readProjectUnlocked(projectId);
      const page = project.pages.find((p) => p.id === pageId);
      if (!page) throw new Error(`找不到页面: ${pageId}`);

      const dir = this.projectDir(projectId);
      const trashDir = join(dir, '.trash', `${safeId(pageId)}_${Date.now()}`);
      await mkdir(trashDir, { recursive: true });

      const layers = [
        { file: page.autoInpaintFile, folder: 'auto' },
        { file: page.paintFile, folder: 'paint' },
        { file: page.maskFile, folder: 'mask' },
        { file: page.regionsFile, folder: 'regions' },
      ];
      const archived = [];
      for (const { file, folder } of layers) {
        if (!file) continue;
        try {
          await rename(join(dir, folder, file), join(trashDir, file));
          archived.push(file);
        } catch {
          // 图层文件缺失则跳过
        }
      }

      // 撤回整页前先存一份「页面存档」：含气泡、原文、译文、OCR 缓存与图层文件名。
      // 存档用于「一键恢复」，也用于撤回后重跑时复用 OCR / 翻译结果，避免重复计费。
      const snapshot = {
        id: `ar_${Date.now().toString(36)}_${randomUUID().slice(0, 4)}`,
        at: new Date().toISOString(),
        boxes: page.boxes || [],
        ocrRawText: page.ocrRawText || '',
        // ocrCache 保留在存档里：按裁图哈希命中，撤回后重跑 OCR 可 0 次云端调用
        ocrCache: page.ocrCache || null,
        translationCache: page.translationCache || null,
        layers: {
          auto: page.autoInpaintFile || null,
          paint: page.paintFile || null,
          mask: page.maskFile || null,
          regions: page.regionsFile || null,
        },
      };
      const archive = [snapshot, ...(page.archive || [])].slice(0, 5);
      page.archive = archive;

      page.boxes = [];
      page.ocrRawText = '';
      // 注意：ocrCache 不清空 —— 撤回后重新切框会生成新的框 ID，
      // 但裁图内容一致，按哈希仍可命中缓存。
      page.noText = false;
      page.autoInpaintFile = null;
      page.paintFile = null;
      page.maskFile = null;
      page.regionsFile = null;
      await this._writeProjectUnlocked(project);
      return { page, archived, snapshot: snapshot.id };
    });
  }

  /**
   * 找回被归档到 .trash 的图层文件（撤回整页时图层会被移走）。
   */
  async _restoreLayerFile(projectId, pageId, layerType, fileName) {
    if (!fileName) return null;
    const dir = this.projectDir(projectId);
    const folder = layerType === 'auto' || layerType === 'paint' || layerType === 'mask' ? layerType : 'regions';
    const target = join(dir, folder, fileName);
    try {
      await stat(target);
      return fileName;
    } catch {
      // 文件不在原位，去 .trash 里找
    }
    const trashRoot = join(dir, '.trash');
    let entries = [];
    try {
      entries = await readdir(trashRoot);
    } catch {
      return null;
    }
    for (const name of entries.sort().reverse()) {
      const candidate = join(trashRoot, name, fileName);
      try {
        await stat(candidate);
        await mkdir(join(dir, folder), { recursive: true });
        await rename(candidate, target);
        return fileName;
      } catch {
        // 继续找下一个归档目录
      }
    }
    return null;
  }

  /**
   * 恢复页面存档：把撤回前的气泡、原文、译文、OCR 缓存与图层文件原样放回。
   * 0 次模型调用；用于「撤回整页后想立刻回到之前状态」或「撤回后重跑时复用历史结果」。
   */
  async restorePage(projectId, pageId, archiveId = null) {
    return this._withLock(safeId(projectId), async () => {
      const project = await this._readProjectUnlocked(projectId);
      const page = project.pages.find((p) => p.id === pageId);
      if (!page) throw new Error(`找不到页面: ${pageId}`);
      const list = Array.isArray(page.archive) ? page.archive : [];
      const snap = archiveId ? list.find((a) => a.id === archiveId) : list[0];
      if (!snap) throw new Error('本页没有可恢复的存档');

      const auto = await this._restoreLayerFile(projectId, pageId, 'auto', snap.layers?.auto);
      const paint = await this._restoreLayerFile(projectId, pageId, 'paint', snap.layers?.paint);
      const mask = await this._restoreLayerFile(projectId, pageId, 'mask', snap.layers?.mask);
      const regions = await this._restoreLayerFile(projectId, pageId, 'regions', snap.layers?.regions);

      page.boxes = Array.isArray(snap.boxes) ? snap.boxes : [];
      page.boxes.forEach((b, i) => { b.order = i + 1; });
      page.ocrRawText = snap.ocrRawText || '';
      page.ocrCache = snap.ocrCache || null;
      page.translationCache = snap.translationCache || null;
      page.noText = false;
      page.autoInpaintFile = auto || null;
      page.paintFile = paint || null;
      page.maskFile = mask || null;
      page.regionsFile = regions || null;
      await this._writeProjectUnlocked(project);
      return { page, restoredFrom: snap.id, layers: { auto, paint, mask, regions } };
    });
  }

  async readProjectFile(projectId, folder, filename) {
    if (!['raw', 'auto', 'paint', 'mask'].includes(folder)) {
      throw new Error('不允许访问该目录');
    }
    const safeName = basename(filename);
    const fullPath = join(this.projectDir(projectId), folder, safeName);
    await stat(fullPath);
    return readFile(fullPath);
  }
}
