# M0 度量体系（2026-12-18 建立）

> 目的：用**可重复运行的数据**判断改造是否有效，替代“看起来更好”的主观评价。
> 一条命令：`npm run verify:m0` → 终端对照表 + `gallery-test/reports/m0-report.md`。
> 指标口径来自 [DECISIONS_2026-12-16.md](DECISIONS_2026-12-16.md) 第 6、7 节。

## 1. 五指标定义

| 指标 | 阈值 | 定义 | 分母 |
|---|---|---|---|
| 回填率 | ≥95% | 运行产物中存在非空原文（OCR 回填）的框 | 手标总框数 |
| 译文覆盖率 | ≥95% | 可译框（排除 sfx / sfxMode=keep）中存在非空译文的框 | 可译框数 |
| 残字率（仅 flat） | ≤2% | 输出清理图中仍为墨迹的原文字像素 / 原文字像素 | flat 类框文字区域墨迹像素 |
| 嵌字溢出率 | ≤3% | 按运行产物字号/排向/文本实际排版后超出气泡框的框 | 已翻译且可译的框 |
| 缺字率 | **0%**（硬门槛） | 译文中 U+FFFD、私用区字符或 `missingGlyphs` 记录的数量 | 已翻译字符数 |

补充参考项（不计入门槛）：**OCR 字符准确率** = 各框原文与手标原文的归一化相似度均值（Levenshtein）。

口径细节：

- **残字率相对阈值**：以原图该框内近白区域（luma ≥225）中位亮度为纸白 `bg`，`luma < bg × 0.62` 视为墨迹。只在手标给出的 `textRect`（原文字实际墨迹外接框）内统计，避免把气泡黑边算进去。只有 `type: "flat"` 的框进入统计；纹理/拟声框的修补质量由模型路线负责，不在此指标内。
- **溢出率**：复刻 `web/js/typeset.js` 的排版公式（竖排按列高折列，横排按字宽折行），CJK 按 1em、ASCII 按 0.56em 估算字宽；字号取运行产物里的 `fontSize`。真实浏览器里的绘制结果可用 `scripts/m0-browser-run.mjs` 的 rendered 图对照。
- **缺字率**：当前 Node 侧只能识别替换符/私用区字符与产物显式记录的 `missingGlyphs`；浏览器端逐字涂黑对比（真字体缺字检测）列入后续改进，不假装已经做了。

## 2. 样张与手标

```text
gallery-test/
  pages/                    3 张 1000×1500 合成漫画页（原创绘制，无版权素材）
    01_after_school.png     5 flat + 1 texture + 1 sfx
    02_night_action.png     4 flat + 1 texture + 1 sfx
    03_close_up.png         4 flat + 1 texture + 1 sfx
  annotations/*.json        手标：框坐标、类型(flat/texture/sfx)、排向、预设、原文、参考译文、textRect
  tools/generate_gallery.py 重新生成样张与手标（确定性）
  tools/make_baseline.py    生成 baseline-v0 校准夹具
  runs/
    baseline-v0/            改前夹具（模拟旧路径问题）
    after-v1/               改后实测（浏览器白泡直填 + 自动适字号）
  reports/m0-report.md      最新对照报告
```

共 19 框：13 flat、3 texture、3 sfx（keep），可译 16 框。样张覆盖：对话白泡、思考云泡、喊叫尖泡、横排旁白框、网点纹理泡、拟声字。

### 运行产物目录协议（给真实链路复用）

```text
gallery-test/runs/<run-name>/
  manifest.json     { name, kind, note, ocr, translate, inpaint, typeset }  —— 如实标注来源
  project.json      { pages: [{ filename, width, height, boxes: [...] }] }
  cleaned/<filename>.png    清理后、未嵌字的底图（残字率必需；缺省则残字率按 100% 处理）
  rendered/<filename>.png   嵌字成品图（可选，用于人工复核/预览）
```

`box` 需要字段：`order, x, y, w, h, originalText, translatedText, preset, writingMode, fontSize, sfxMode`（其余字段可忽略）。
评估任意一次真实产物：

```bash
node scripts/verify-report.mjs --run gallery-test/runs/<run-name> --out gallery-test/reports/<run-name>.md
node scripts/verify-report.mjs --baseline gallery-test/runs/<old> --after gallery-test/runs/<new>
```

## 3. 当前基线结果（`npm run verify:m0`）

| 指标 | 阈值 | 改前 baseline-v0 | 改后 after-v1 | 判定变化 |
|---|---|---|---|---|
| 回填率 | ≥95% | 84.21% | 84.21% | ❌ → ❌（夹具未改 OCR，待真实链路） |
| 译文覆盖率 | ≥95% | 87.50% | 87.50% | ❌ → ❌（夹具未改翻译，待真实链路） |
| 残字率（flat） | ≤2% | 20.48% | **0.00%** | ❌ → ✅ |
| 嵌字溢出率 | ≤3% | 14.29% | **0.00%** | ❌ → ✅ |
| 缺字率 | 0% | 1.27% | 1.27% | ❌ → ❌（U+FFFD 仍被硬门槛拦下） |
| OCR 字符准确率（参考） | — | 82.89% | 82.89% | 未变（夹具漏 3 框 + 1 处漏字被计入） |

**这组数字说明什么**：

1. 度量器能稳定抓到旧路径的四类问题：漏回填（3 框）、缺译文（2 框）、白泡残字（约 20%）、固定字号溢出（2 框）、乱码缺字（1 字符）。
2. 本轮真实改动（`web/js/white-bubble.js` 纯白直填 + `typeset.js` 自动适字号）把残字率与溢出率降到 0，且 13 个 flat 框分类全部命中、纹理/拟声框未被误填。这是**真实运行结果**，不是手填数字。
3. 回填率、覆盖率、缺字率没变，是因为沙箱里没有云端 Key，OCR/翻译文本沿用了 baseline 夹具。它们要等真实 DeepSeek 链路跑一遍才能判断；这正是后续 M1 前的第一件事。
4. 缺字率是硬门槛：即使 98.73% 译文正确，只要出现 1 个 U+FFFD 就判定不通过，符合决策记录第 7 节。

**诚实边界**：

- `baseline-v0` 是确定性校准夹具，不是“某一版代码的真实跑分”。它的作用类似仪表自检。
- `after-v1` 的 inpaint/typeset 是真实浏览器代码在无头 Chromium 中执行的结果；OCR/Translation 是夹具文本。
- 白泡分类阈值（近白占比 ≥0.72、纸白中位 ≥225、深色占比 ≤0.30）只在这 3 张合成样张上校准过；第 8 节“真实样张校准”仍未完成。

## 4. 复现与更新

```bash
npm run verify:m0             # 只出表（读取已提交的 runs，秒级）
npm run verify:m0:refresh     # 重新生成样张→基线夹具→浏览器实测→出表（需 python3 + PIL + 全局 playwright/chromium）
npm test                      # 含 M0 口径单测、PNG 解码、溢出/缺字逻辑
```

> 修改 `web/js/white-bubble.js` 或 `web/js/typeset.js` 后，务必跑一次 `npm run verify:m0:refresh`，看残字率/溢出率是否回退。

## 5. 下一步（按决策记录）

1. 用真实 DeepSeek Key 跑 3 张样张，产物按上述目录协议落到 `runs/<date>-real/`，补上回填率/覆盖率/缺字的真实基线。
2. M1 修图路由：纹理框接入 MI-GAN 后，在样张上新增 texture 类残字统计（当前故意不计）。
3. 在浏览器端补“逐字缺字对比”检测，替换当前仅识别 U+FFFD/PUA 的启发式。
