# Open Translator · 本地部署指引（Windows 优先 / macOS、Linux 附后）

> 配套版本：2026-12-26（`main` 分支）。这份指引面向「刚拿到压缩包、想在自己电脑上跑起来」的你，按顺序做即可。

## 0. 压缩包里有什么

| 内容 | 说明 |
|---|---|
| `open-translator/` | 完整工作台（浏览器前端 + Node 服务 + 视觉节点脚本 + 测试与文档） |
| `部署指引.md` | 本文件 |
| `SHA256SUMS.txt` | 校验码（可选，确认包没损坏） |
| `open-translator-models-2026-12-19.zip`（单独一个包，可选） | 离线模型：气泡检测 CTD 90MB + 修图 LaMa 198MB。不下载也能用——页面里点「准备模型」会自动下 |

## 1. 三步跑起来（Windows）

### 1.1 装 Node.js（只装一次）

- 打开 <https://nodejs.org>，下载 **LTS 版**（22 或 24 都可以），安装时保持默认勾选 **Add to PATH**。
- 装完开一个新的「命令提示符」，输入 `node -v`，能打印版本号（例如 `v22.19.0`）就说明成功。

> 本项目**零运行时依赖**：不需要 `npm install`，不联网也能跑（除模型下载与云端 OCR/翻译）。

### 1.2 解压

把压缩包解压到一个固定目录，建议路径没有中文和空格，例如 `D:\open-translator`。
最终应该有 `D:\open-translator\open-translator\启动工作台.bat`。

### 1.3 启动

- 双击 `open-translator\启动工作台.bat`；
- 弹出一个黑色命令行窗口（这是服务，别关），浏览器会自动打开 <http://127.0.0.1:3210>；
- 想手动启动也可以在该目录执行：`node src\server.js`。

## 2. 填 API Key（只存在你自己的电脑上）

页面右上角点「配置 API Key」，粘贴你的 DeepSeek Key（形如 `sk-...`），保存。
也可以在 `open-translator\.env` 里写一行：

```
DEEPSEEK_API_KEY=sk-你的key
```

Key 只保存在本机浏览器 / 本机 `.env`，不会上传到仓库，也不会发给手机。

## 3. 跑一遍完整流程

1. 左下角「导入」选一张漫画页（也可以把图片直接拖进页面）；
2. 顶部流程条四步依次是 **切框 → 识字 → 修图 → 初翻**；
   - **切框**：需要视觉节点（手机或本机）；没有节点时会提示。
   - **识字**：云端 OCR，按气泡逐块识别（准确优先）。
   - **修图**：纯白气泡在**浏览器本地直接填白**（不消耗模型、几乎不花时间）；网点/纹理框才交给节点修补。
   - **初翻**：整页带上下文翻译，可填作品背景与术语表。
3. 右侧「排版」里可以调字体、字号、描边、行距；译文框里**按回车可手动断列/断行**。
4. 顶部「导出」出 PNG / ZIP。
5. 顶栏「遥看」按钮打开启动遥看控制台（`/remote-ops.html`）：看 PC / 视觉节点 / 模型是否就绪，
   跟踪当前页走到的阶段与实时日志。**它只观察不调度**——真正的处理仍在主工作台触发。

## 4. 视觉节点（手机算力）怎么接

纯白气泡和排版不需要节点；**切框与非白框修图**才需要。三种接法，按省事程度排：

### A. 手机扫码配对（最省事，安卓 App 可用）

1. 电脑上：设置 →「连接手机（扫码配对）」→ 弹出二维码；
2. 手机上：装 **OT 计算节点** App（见下），点「扫码连接电脑」扫这个码；
3. App 会自动把模型拉到手机（第一次约 300MB，之后不再传），配好后电脑会自动填好手机地址与令牌，**你一个字都不用输**。

> 现状（2026-12-26）：电脑侧与安卓 App 都已出包。安卓 App（`OT 计算节点`，v0.6.0）由
> CI 从归档分支 `feat/phone-app-v1` 编译，Debug APK 可从 CI 的 `ot-node-debug-apk` 产物获取；
> 界面为 FilmRol 极简风格，扫码页是自建的竖屏取景页（圆角镂空暗幕 + 四角暖橙角标 + 渐变扫描光带）。
> 设计细节见 `docs/PHONE_NODE_DESIGN.md`，出包与接入记录见 `docs/PATCH_REVIEW_V5_2026-12-26.md`、
> `docs/PATCH_REVIEW_V6_2026-12-26.md`。
>
> ⚠️ CI 每次出的 Debug 包签名不同（调试密钥是现场生成的），**覆盖安装前先卸载旧版**：
> `adb uninstall com.whp233.opentranslator.node` 再 `adb install app-debug.apk`。

### B. 手机 Termux 手动跑（今天就能用，无需等 App）

1. 手机装 **Termux**（F-Droid / GitHub 版）；
2. Termux 里执行：

   ```bash
   pkg install -y python python-numpy python-pillow opencv-python
   pip install onnxruntime
   git clone https://github.com/whp233/open-translator.git
   cd open-translator/worker
   python download_models.py     # 只需一次，拉 CTD 与 LaMa
   python server.py              # 启动节点，会打印局域网地址与 6 位配对码
   ```

3. 电脑上：设置 → 视觉算力节点 →「主节点地址」填手机打印出来的 `http://<手机IP>:8765`，「手机配对码」填终端里的 6 位码 → 点「测试连接并测速」；
4. 看到「连接成功 / CTD 已就绪 / LaMa 就绪」就成了。

### C. USB 直连（最稳、不吃 Wi-Fi）

1. 手机开 USB 调试并插线，电脑执行：`adb forward tcp:8765 tcp:8765`；
2. 电脑设置里地址填 `http://127.0.0.1:8765`，配对码可留空 →「测试连接并测速」。

**注意**：手机与电脑要在**同一个 Wi-Fi**；Windows 首次会弹防火墙窗口，选「专用网络」并允许；路由器若开了 AP 隔离需要关掉；手机 IP 变了要重新填一次。

## 5. 模型准备（一次即可）

模型是给「切框 / 非白框修图」用的，两个文件共约 288MB：

- **离线包**：解压 `open-translator-models-2026-12-19.zip`，把里面的两个 `.onnx` 放进 `open-translator\worker\models\`；
- **在线**：双击 `open-translator\准备模型.bat`（走 hf-mirror 镜像，进度可见）；
- 或者在页面「连接手机」弹窗里点「准备模型（电脑端下载缺失项）」。

模型不在也不影响纯白气泡填白、OCR、翻译和排版。

## 6. 数据在哪 / 怎么备份

| 内容 | 位置 |
|---|---|
| 工程（原图、图层、译文） | `open-translator\projects\<工程ID>\` |
| 模型 | `open-translator\worker\models\` |
| API Key | 浏览器 localStorage 或 `open-translator\.env` |
| 节点配对记录 | `open-translator\data\phone-node.json` |

备份 = 复制 `projects` 目录（和 `.env`）。换电脑时把这些一起拷过去即可。

## 7. 更新到新版本

- 最省事：重新下载新压缩包，解压后**覆盖除 `projects\` 以外**的目录；
- 或在 GitHub 克隆：<https://github.com/whp233/open-translator>（`git clone` 后 `git pull`）。

## 8. 常见问题

| 现象 | 处理 |
|---|---|
| 双击 bat 闪退 / 提示找不到 `node` | 没装 Node.js，或安装时没勾 Add to PATH → 重装 Node 并重开命令行 |
| 提示端口 3210 被占用 | 改端口：`set PORT=3220 && node src\server.js`，浏览器访问 `http://127.0.0.1:3220` |
| 顶部显示「节点离线」 | 没接视觉节点；白泡填白、OCR、翻译、排版仍可用。想切框/修图就按 §4 接手机或本机节点 |
| 手机连不上电脑 | 同 Wi-Fi、防火墙放行、关 AP 隔离、手机 IP 变了重填 |
| 模型下载失败 | 换网络重试；或手动下载 `comictextdetector.pt.onnx` 与 `lama_large_512px.onnx` 放进 `worker\models\` |
| 页面很卡 | 页面右下角可缩小画布；建议单页图片长边 2000px 以内 |
| 导出图片有字溢出 | 右侧「排版」里点「自动适字号」，或手动调小字号 |

## 9. macOS / Linux

```bash
cd open-translator
node src/server.js        # 需要 Node 18.18+
open http://127.0.0.1:3210
```

其余步骤一致；手机节点把地址换成电脑/手机的局域网 IP 即可。

## 10. 想了解原理

- 手机算力接入方案与进度：`docs/PHONE_NODE_DESIGN.md`
- 架构决策（为什么手机只做张量端点）：`docs/DECISIONS_2026-12-16.md`
- 断行排版引擎：`docs/TYPESETTING.md`
- OCR 机制与计费口径：`docs/OCR_PIPELINE.md`
- 质量指标（M0 五项）：`docs/M0_METRICS.md`
