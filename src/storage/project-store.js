import { mkdir, readdir, readFile, writeFile, stat } from 'node:fs/promises';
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
  }

  async ensureRoot() {
    await mkdir(this.rootDir, { recursive: true });
  }

  projectDir(projectId) {
    const clean = safeId(projectId);
    if (!clean) throw new Error('无效的工程 ID');
    return join(this.rootDir, clean);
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
    await mkdir(join(dir, 'raw'), { recursive: true });
    await mkdir(join(dir, 'paint'), { recursive: true });

    const project = {
      id,
      name: String(name || '未命名漫画工程').trim(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      glossary: [],
      stylePrompt: '',
      pages: [],
    };
    await this.saveProject(project);
    return project;
  }

  async getProject(projectId) {
    const metaPath = join(this.projectDir(projectId), 'project.json');
    const raw = await readFile(metaPath, 'utf8');
    return JSON.parse(raw);
  }

  async saveProject(project) {
    const dir = this.projectDir(project.id);
    await mkdir(dir, { recursive: true });
    project.updatedAt = new Date().toISOString();
    await writeFile(join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');
    return project;
  }

  async addPageFromDataUrl(projectId, { filename, dataUrl, width, height }) {
    const project = await this.getProject(projectId);
    const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      throw new Error('图片格式无效，需为 Base64 Data URL');
    }
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    const pageId = `p_${Date.now().toString(36)}_${randomUUID().slice(0, 4)}`;
    const ext = extFromMime(mime);
    const storedName = `${pageId}${ext}`;
    const rawDir = join(this.projectDir(projectId), 'raw');
    await mkdir(rawDir, { recursive: true });
    await writeFile(join(rawDir, storedName), buffer);

    const page = {
      id: pageId,
      originalFilename: basename(filename || storedName),
      rawFile: storedName,
      paintFile: null,
      width: Number(width) || 0,
      height: Number(height) || 0,
      ocrRawText: '',
      boxes: [],
    };
    project.pages.push(page);
    await this.saveProject(project);
    return page;
  }

  async savePaintLayer(projectId, pageId, dataUrl) {
    const project = await this.getProject(projectId);
    const page = project.pages.find((p) => p.id === pageId);
    if (!page) throw new Error(`找不到页面: ${pageId}`);

    const match = String(dataUrl || '').match(/^data:image\/png;base64,(.+)$/);
    if (!match) throw new Error('涂白层必须为 PNG Base64 Data URL');

    const buffer = Buffer.from(match[1], 'base64');
    const paintDir = join(this.projectDir(projectId), 'paint');
    await mkdir(paintDir, { recursive: true });
    const paintName = `${safeId(pageId)}_paint.png`;
    await writeFile(join(paintDir, paintName), buffer);

    page.paintFile = paintName;
    await this.saveProject(project);
    return { paintFile: paintName };
  }

  async readProjectFile(projectId, folder, filename) {
    if (!['raw', 'paint'].includes(folder)) {
      throw new Error('不允许访问该目录');
    }
    const safeName = basename(filename);
    const fullPath = join(this.projectDir(projectId), folder, safeName);
    await stat(fullPath);
    return readFile(fullPath);
  }
}
