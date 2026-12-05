# Open Translator (MVP v0.1)

贴近原生汉化组工作流的轻量级漫画/本子翻译工作台。专为低配电脑（4GB 内存、核显、触控屏）设计，**零外部 npm 依赖、零前端构建步骤**，后端优先对接 DeepSeek OCR 与对话 API，并预留了本地/手机算力节点 Provider 扩展接口。

## 核心工作流

1. **图源导入**：支持批量导入 PNG / JPEG / WebP 漫画页，按非破坏性目录保存在 `projects/` 下。
2. **云端 OCR 与坐标落框**：调用 `POST https://api.deepseek.com/v1/tools/ocr`，自动解析 `<｜ref｜>` 与 `0–1000` 归一化 `<｜box｜>` 坐标，并按日漫阅读习惯（右上 → 左下）自动排号。
3. **画布精修与触控涂白**：支持鼠标与 10 点触控屏拖拽/缩放框体、补画漏检框、边缘采样一键自动涂白，以及非破坏性修图笔刷/橡皮擦。
4. **汉化组翻校双栏**：内置角色术语表（Glossary），支持整页带上下文 AI 初翻，逐条管理翻校状态（待翻 / 初翻 / 已校 / 存疑）与校对备注。
5. **实时嵌字与导出**：Canvas 分层渲染（原图层 / 涂白修补层 / 嵌字排版层），支持竖排/横排切换、描边与自适应字号，一键按原图分辨率导出成品 PNG。

## 快速启动

环境要求：Node.js 18.18+（推荐 Node 24）。无需执行 `npm install`。

```bash
# 1. 可选：复制环境变量文件并填入你的 DEEPSEEK_API_KEY
cp .env.example .env

# 2. 启动本地工作台（也可不配 .env，直接在网页「设置」里填 Key）
npm start
```

启动后浏览器访问 `http://127.0.0.1:3210`。

## 先用 CLI 实测 DeepSeek OCR 出框效果

想先对比 `text_recognition` 与 `rich_layout_recognition` 两档在真实漫画图上的识别与切框差异：

```bash
DEEPSEEK_API_KEY=sk-你的Key npm run verify-ocr -- ./path/to/manga-page.jpg
```

## 运行自动化测试

```bash
npm test
```

## 推送到你的 GitHub 仓库

```bash
git init
git add .
git commit -m "feat: initial Open Translator MVP (DeepSeek OCR + fansub canvas)"
git branch -M main
git remote add origin https://github.com/你的用户名/open-translator.git
git push -u origin main
```
