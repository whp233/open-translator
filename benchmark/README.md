# 漫画翻译 benchmark（翻校测试稿 7 页）

一套可重复运行的「漫画翻译」端到端 benchmark：拿真实翻校测试稿跑完 **检测 → OCR → 修图 → 初翻 → 排版**，再用量表与成品图判断质量，而不是靠主观观感。

## 组成

| 路径 | 说明 |
|---|---|
| `pages/` | 7 页测试稿快照（素材版权属原始翻校组，**未纳入 git**，见 `manifest.json` 的 sha256） |
| `manifest.json` | 页面清单、校验和、运行前置条件 |
| `reports/` | 每次运行的记录（`run.json` / `run.md` / 页面截图）与渲染产物（`render/*.png`） |
| `../../scripts/bench-manga.mjs` | 无人值守跑分脚本（驱动真实界面流程，逐页记录耗时与阶段状态） |
| `../../scripts/bench-render.mjs` | 成品渲染脚本（原图 + 修图层 + 真实排版 + 组字体），统计排版溢出 |
| `../../scripts/quality-report.mjs` | 质量门：译文覆盖率 / 标点一致率 / 假名残留 / 换行残留 / 噪声框 |

## 跑法

```bash
# 1) 视觉节点（需要已下载模型）
OT_MODELS_DIR=/workspace/models/models-pkg/models OT_LOW_MEM=0 python3 worker/server.py

# 2) 本机网关（注入云端 Key）
PORT=3210 DEEPSEEK_API_KEY=... node src/server.js

# 3) 跑 benchmark（默认新建工程、逐页「处理本页」直到完成）
node scripts/bench-manga.mjs --project-name 翻校benchmark-$(date +%F) \
  --out benchmark/reports/$(date +%F)-full

# 4) 渲染成品 + 质量门
node scripts/bench-render.mjs --project projects/<工程目录> --out benchmark/reports/<同上>/render
node scripts/quality-report.mjs projects/<工程目录>/project.json
```

常用参数：`--pages-dir`（换素材目录）、`--run-limit`（只跑前 N 页）、`--timeout-ms`（单页上限）、`--base`（网关地址）、`--project-name`。

## 指标口径

| 指标 | 口径 | 门槛 |
|---|---|---|
| 译文覆盖率 | 有原文且已译的框 / 需要翻译的框 | ≥95% |
| 标点一致率 | 译文标点与原文一一对应（半/全角折叠、… 归一） | ≥95% |
| 假名残留 | 译文中残留假名字符的框数 | 0 |
| 换行残留 | 译文里残留换行的框数 | 0 |
| 噪声框 | OCR 读出无意义碎片的框数 | 0 |
| 排版溢出 | Chromium 真实渲染 autoFit 后仍溢出的框数 | ≤3% |
| 修图统计 | 每页 solidFilled / 模型修补数 / 裁形框数 / 残字补修 / 兜底 / 推理耗时 | — |
| 端到端耗时 | 每页从「处理本页」到「本页已完成」的秒数 | — |

## 历史结果

| 轮次 | 日期 | 覆盖 | 标点一致率 | 假名残留 | 噪声框 | 溢出 | 备注 |
|---|---|---:|---:|---:|---:|---:|---|
| 第一轮 | 2026-12-24 | 72 框 | 77.8% | 2 | 4 | 未计量 | 检测召回修复后首次端到端跑通 |
| 第二轮 | 2026-12-24 | 63 框 | 100% | 0 | 0 | 0/63 | 质量门 + 标点闭环 + OCR 后处理 |
| 第三轮 | 2026-12-25 | 见 `reports/2026-12-25-full/run.md` | | | | | 修图 v2 + 全自动修复（质量优先，LaMa 512 首选）+ 智能框选撤回 |

> 历史轮次的数据见 `docs/TESTPAGE_BENCHMARK_2026-12-24.md`。
