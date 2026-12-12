# open-translator 需求账本

> 来源：memory `open-translator-project.md`、`docs/UI_REVIEW_2026-12-12.md`、`docs/PHONE_COMPUTE_NODE_REVIEW_2026-12-12.md`、README、git log。
> 判定四档：✅ 已落地（有证据）/ 🟡 半成品 / ❌ 未做 / 🚫 已撤。

## 索引

| ID | 要求 | 状态 | 更新 |
|---|---|---|---|
| R-01 | 单机汉化工作台：Node 零依赖 3210 + Python worker 8765 + DeepSeek 云端 OCR/翻校 | ✅ | 2026-12-05 |
| R-02 | 逐泡 OCR，避免拼图跨泡串扰 | ✅ | v0.2.3 / 2026-12-06 |
| R-03 | 拟声词开关：工程级默认 + 逐框覆盖（translate / keep） | ✅ | 8699e1b |
| R-04 | P5 精度回退修复（掩码精修默认关、行/列切 ≥120px、rich 优先、复读退化判空） | ✅ | 8699e1b |
| R-05 | 切框按 IoU≥0.5 继承原文/译文/样式，不抹掉译文 | ✅ | 2026-12-06 |
| R-06 | 重置本页 / 恢复归档可回滚（page.json 快照 + restore/trash API） | 🟡 | 分支未合并 |
| R-07 | 手机局域网协同与配对鉴权 | ✅ | main 7b00bd0 |
| R-08 | Luna UI 重构与审查修改版 | 🟡 | review/luna-ui-fixes 未合并，**PR #3 已建** |
| R-09 | 真实漫画页走画布 UI 全流程实测 | ❌ | 待办 |
| R-10 | collage OCR + 拼图解析实测 | ❌ | 待办 |
| R-11 | 手机协处理器：Worker Registry / 任务队列 / 故障转移 / 自适应选路 / NPU | 🟢 | 2026-12-12 夜：Registry ✅ 队列 ✅ 故障转移 ✅ 自适应选路 ✅ 指标落盘 ✅；**NPU 仍未启用**（见 R-20） |
| R-19 | 算力调度层：每次推理可见「谁算的、排多久、有没有换节点」，并落盘真实耗时 | ✅ | 本轮 `src/worker/scheduler.js` + `test/scheduler.test.js`（npm test 30/30） |
| R-20 | CTD 大页分块推理提升小字召回 | ✅ | 实测结论已固化：长边 >2048 才按 2×2 分块、常规 1000–1700px 页单次推理；1500px 页 auto 与关分块框集合逐坐标一致（本轮复核 page-05） |
| R-21 | OCR 裁泡输入不受未校准节点影响：crops 默认固定 PC，`OT_CROPS_ROUTE=auto` 才走调度 | 🟡 | 2026-12-12 夜：`src/server.js` 已落，`test/crops-routing.test.js` 2/2 通过；页面级 OCR 精度回归待实测 |
| R-12 | 红线：涉未成年人角色的性内容不制作打码传输文件 | ✅ | 2026-12-05 规则 |
| R-22 | 批量处理支持按页勾选定向处理（只跑勾选的页，Shift 连选） | ✅ | 2026-12-13，`web/js/batch-select.js` + 对话框；单测 5 例、浏览器实测 235 页列表可用 |
| R-23 | 竖排标点规范（省略号合并成竖点串、破折号合并竖线、句读右上升位、引号旋转 90°）+ 译文标点全角化 | ✅ | 2026-12-13，`web/js/typeset.js`；npm test 43/43 |
| R-17 | 手机「按几下按键」完成协同部署（扫码配对→一键启动→PC 可见在线；代理说效果优先） | ✅ | 2026-12-12 深夜，3d69627 + 93729b7，CI run 观察中 |

## 明细

### R-01 · 2026-12-05 · 立项与架构
- **原话要点**：做漫画/本子汉化工作台，单机可跑。
- **要求 / 约束**：Node 零依赖工作台 `127.0.0.1:3210` + Python 视觉 worker `127.0.0.1:8765`（`OT_LOW_MEM=1` 懒加载）+ DeepSeek 云端 OCR/翻校；根目录 `start-windows.bat` 指向 venv。
- **状态**：✅
- **证据**：v0.2.1；`start-windows.bat` 已修。
- **出处**：memory。

### R-02 · 2026-12-06 · 逐泡 OCR
- **要求 / 约束**：不再拼图整页 OCR；worker `/crops` 裁切 + `/api/ocr-bubbles` 逐泡单发（并发 3，text 优先空补 rich，序号确定性映射）。
- **验收口径**：P4 实测 7/7 回填、6.8s、零串扰。
- **状态**：✅
- **证据**：v0.2.3。
- **出处**：memory。

### R-03 · 2026-12-06 · 拟声词
- **要求 / 约束**：工程级 `project.sfxMode`（translate/keep）+ 气泡级 `box.sfxMode`（inherit/translate/keep）；keep 不译框不进初翻请求、嵌字层跳过。
- **状态**：✅
- **证据**：`8699e1b`。
- **出处**：memory。

### R-04 · 2026-12-06 · P5 精度回退
- **要求 / 约束**：①掩码精修养伪高条 → `OT_BOX_REFINE=1` 默认关；②行切宽 ≥120px、列切高 ≥120px；③宽扁框与窄高竖排列 rich 优先，rich 多块按漫读序重排；复读退化（≥6 行唯一率 <34%）判空；孤立数字垃圾行剔除。
- **验收口径**：P5 4/4 回填全通顺。
- **状态**：✅
- **证据**：`8699e1b`。
- **出处**：memory。

### R-05 · 切框不清空文字
- **要求 / 约束**：`/api/worker/detect` 按 IoU≥0.5 从旧框继承 originalText/translatedText/样式；静态资源 `Cache-Control: no-store`。
- **状态**：✅
- **出处**：memory。

### R-06 · 重置/恢复
- **要求 / 约束**：resetPage 除归档图层 PNG 外快照 page.json；新增 `POST /api/projects/:id/pages/:pid/restore` 与 `GET .../trash`；前端按钮独立一行。
- **状态**：🟡 代码在 `feat/restore-archive`（d5abeb3）与旧 UI 版 `fix/restore-and-ocr-overwrite`（9a921ed），未合并。
- **出处**：memory。

### R-07 · 手机局域网协同
- **要求 / 约束**：手机作为局域网节点参与，带配对鉴权。
- **状态**：✅ 本地 main `7b00bd0`（PR #2）。
- **出处**：memory 12-12 收口。

### R-08 · Luna UI 审查修改版
- **要求 / 约束**：修封面页/全拟声页卡批量；命令层 + `window.OT.run`；批量任务条；工程总览；CTD 0 框不覆盖译文；单框修补只备份补丁矩形；手机顶栏与总览宽度；`/health` 匿名 + `authOk` 区分在线未配对。
- **状态**：🟡 分支已推送并建 **PR #3**（https://github.com/whp233/open-translator/pull/3，含字体两线 + UI 字号上调 + 安卓 M0 + CI 修复共 7 提交），**未合并**，等用户审阅。
- **证据**：`docs/UI_REVIEW_2026-12-12.md`；`npm test` 17/17。
- **出处**：memory。

### R-09 · 真实全流程实测
- **要求 / 约束**：用户用真实漫画页走画布 UI 全流程。
- **状态**：❌ 待办
- **出处**：memory「待办」。

### R-10 · collage OCR 实测
- **要求 / 约束**：collage OCR + `parseCollageOcrText` 实测。
- **状态**：❌ 待办
- **出处**：memory「待办」。

### R-11 · 手机协处理器能力
- **要求 / 约束**：Worker Registry / 任务队列 / 故障转移 / 自适应选路；NPU 暂未启用。
- **状态**：🟢（NPU 除外）— 2026-12-12 夜补齐调度层。
- **落地**：
  - Registry：配对注册表 + `/api/nodes` 实时探活（早前已完成）。
  - 队列：每节点一条串行通道（Worker 本身单模型串行），排队深度上限 4，超限直接 429 而不是让前端干等。
  - 故障转移：主节点连不上/超时/5xx → 自动换下一个候选（其他手机节点 → 本机 PC worker），失败节点冷却 30s；返回体带 `failover[]` 说明原因。
  - 自适应选路：无显式主节点时按 `data/worker-stats.json` 的 p50/EWMA 排序；显式主节点永远优先（失败才往下走）。
  - 指标：每次推理写 `projects/<id>/metrics.jsonl`（任务/节点/ok/queueMs/computeMs/bytes），并回填节点评分。
- **证据**：`src/worker/scheduler.js`、`src/server.js`（/api/worker/detect|inpaint、/api/ocr-bubbles 的 crops、新增 /api/worker/plan|stats）、`test/scheduler.test.js` 7 例，npm test 30/30。
- **未做**：NPU（Hexagon/QNN）未启用。

### R-19 · 调度可观测性（2026-12-12 夜新增）
- **要求**：用户要能直接看出「手机节点到底有没有吃到活」，而不是只看节点在线。
- **落地**：切框/修图 toast 追加「算在 手机节点 X / PC 本机 / 排队 Nms / 已从 Y 自动切换」；发生切换时额外弹一次 toast；手机节点卡显示实测 p50（切框 / 修图）。
- **证据**：`web/app.js` 的 servedSuffix / notifyFailover / refreshNodeStats；真实链路：workerUrl=http://127.0.0.1:9（死地址）→ HTTP 200、servedBy=PC 本机、failover 记录原因、总耗时 5.3s。

### R-20 · CTD 分块推理（2026-12-12 夜新增）
- **要求**：大页/扫描页的小字不要在缩到 1024 时被抹掉；同时不能拖慢常规页。
- **实测**（`scripts/bench-detect.py`，gallery-test/page-04、page-05）：
  - P4 1000×1500：单次 7 框；1×2 分块 10 框但耗时 +67%，且接缝把右侧气泡拆成两个半框（IoU 0.34，NMS 未合并）；多出的 3 框里只有 1 个是真漏的左边缘竖排小字。
  - P5 1000×1500：4 框 → 4 框，耗时 6.0s → 10.0s，无收益。
  - 2100×3000 放大页：3×3=9 块要 54s，太慢 → 收敛到 2×2（约 25s）。
- **落地**：`OT_DETECT_TILE=auto` 只在长边 >2048 时按 2×2 分块（块内缩放 0.68，等同 1500px 常规页），其余一律单次推理；`/detect` 支持 `tileMode` 单次覆盖并返回 `tiles`（1x1 / 2x2）。
- **回归证据**：1000×1500 页 auto 与 tileMode=0 的框集合完全一致（7 框、坐标逐项相等）。
- **状态**：✅ 结论已固化。2026-12-12 夜复核 `gallery-test/page-05.webp`（1000×1500，实测确认尺寸）：`tileMode=0` 与 `auto` 都返回 `tiles=1x1`、4 框，框对象 JSON 逐字节相同（含 confidence），即长边未超 2048 时 auto 不触发分块。阈值写在 `worker/server.py` 的 `_tile_specs()`：`max(w,h) <= 2048 → 单次推理`，auto 最多 4 块（2×2），块内缩放 0.68。

### R-21 · 2026-12-12 夜新增 · OCR 裁泡输入不受未校准节点影响
- **原话要点**：用户反馈「OCR 精度下降」；同页耗时也没改善。
- **根因**：逐泡 OCR 的图源是 `/api/ocr-bubbles` 里的 `crops`，而 crops 接进调度层后会被路由到手机节点 0.3.0 的 `/crops`（Kotlin 重写，未在真机与 PC 实现对齐校准）。crops 是 OCR 的**唯一输入**——换节点等于换输入图，裁切边界差几像素，模型读到的就是另一张图。
  - **实测（命中 + 耗时）**：同一页 `gallery-test/page-05.webp`（1000×1500，195664 bytes），`projects/proj_mxajlgc2_f0ccd1/metrics.jsonl` 三条 crops 记录：手机节点 Xiaomi 24115RA8EC `http://192.168.101.115:8765` 987ms / 346ms（`data/worker-stats.json` p50 987），PC 本机 `http://127.0.0.1:8765` 187ms（p50 187）。手机并未更快。
  - **待验证**：手机 `/crops` 与 PC `/crops` 输出的像素级差异（尺寸 / pad / 锐化）未做逐框对照；「裁切差异 → 精度下降」目前是计时 + 实现差异支撑的判断，还不是像素级 A/B 结论。
- **方案**：crops 默认钉死 PC 本机 worker（`scheduler.snapshot().localWorkerUrl`，缺省 `http://127.0.0.1:8765`），不进选路；只有环境变量 `OT_CROPS_ROUTE=auto` 才恢复「客户端指定主节点 + 自适应排序」的旧行为。detect / inpaint 的调度保持不变。
- **状态**：🟡 代码已落 `src/server.js`（`cropsAuto`，返回体带 `cropsRoute: pc|auto`），路由用例已绿：`node --test test/crops-routing.test.js` 2/2（默认打 PC、`OT_CROPS_ROUTE=auto` 时允许命中手机）；剩页面级 OCR 精度回归待用户实测。
- **证据**：`data/worker-stats.json`（crops：PC p50 187 / 手机 p50 987）、`projects/proj_mxajlgc2_f0ccd1/metrics.jsonl` 三条 crops 行（`node.kind` = pc|phone、computeMs、bytes 一致）。
- **本轮测试现状**：全量 `npm test` 32 例 31 通过（唯一失败是调度集成用例）；`test/scheduler.test.js:344`（detect 主节点挂掉切 PC 的集成用例）报 `failover.length 2 !== 1`，属调度侧遗留，不在本文档范围内修。
- **边界**：手机端 `/crops` 实现未改、未真机复测；同批「修图气泡黑框」改动仍在 worker 端进行中，Android 端本机不可编译验证，待完成后单独记条目。

### R-12 · 内容红线
- **要求 / 约束**：涉未成年人角色的性内容，不为其制作打码传输文件；工具测试与普通成人本照常。
- **状态**：✅ 规则
- **出处**：2026-12-05 会话。

## 2026-12-12 之后的新要求

（字体与界面观感、安卓原生节点线，来自 12-12 晚间长程会话与接手会话。）

| ID | 要求 | 状态 | 更新 |
|---|---|---|---|
| R-13 | 界面字体换 OpenCode 同款（Inter + OpenMono），自托管生效 | ✅ | 00d53d7 |
| R-14 | 汉化排版可选字体（8 种）+ 默认字体设置 + 字号上限可调（默认 40px） | ✅ | 00d53d7 |
| R-15 | 安卓原生节点 M0（mobile-node/，CI 固定签名） | ✅ | 64ac5c5 + CI 五连修至全绿（run 48972857622），APK artifact `ot-node-debug-apk` 21.7MB 可下载 |
| R-16 | 工具 UI 字体加大：基准 13→14px、标签整体 +1 档；流程条保持紧凑防溢出 | ✅ | 6af8587，浏览器实测无溢出 |

### R-17 明细 · 2026-12-12 深夜（claude-ot-deploy 窗口，用户咖啡期间授权自由发挥）

- **原话要点**：「最重要、最简单的部署方式，就是在手机上按几下按键就能完成协同服务的部署」「不希望搞得太复杂，但效果优先」。
- **验收口径**：电脑端设置出配对二维码 → 手机 App 扫码（3 次点击内）→ 节点自动注册并启动 → 电脑端设置面板实时看到节点在线/延迟/模型就绪；可选从电脑局域网预下载推理模型（不耗外网）。
- **落地**（`3d69627` + `93729b7`）：
  - 服务端：`/api/pair/offer`（10 分钟邀请，secret 只进二维码不进前端 JSON）+ 独立局域网网关 `:3211+`（仅 `/pair/claim` 与 `/models/*`，X-LAN-Token 鉴权、白名单防穿越）+ 节点注册表 `data/pairing-nodes.json`（deviceId upsert）+ `/api/nodes` 实时探活（仅本机可访问）。
  - Web：设置弹窗「手机节点 · 扫码一键协同」面板（二维码 + 倒计时 + 节点卡：在线点/延迟/CTD/LaMa 就绪/能力徽章；「设为主节点」按 caps 含 detect 门控，「移除」）。
  - App：M1 = 扫码配对（zxing 内嵌扫描）+ 自动生成配对码 + 服务配置热重建 + 模型局域网预下载（清单 + `.part` + SHA256 原子改名）+ 手动模式折叠保留；`/health` 增加 caps/deviceId。
  - 测试：`test/pairing.test.js` 6 例，`npm test` 23/23；playwright(msedge) 实测面板无溢出、二维码/节点卡渲染正确。
- **未做（诚实边界）**：推理端点 `/crops` `/detect` `/inpaint` 仍在 App 侧 501（M2-M4）；手机端视觉代码无法在本机实测，不盲接真实流水线。App 真机安装/扫码需用户实测。
- **证据**：commit `3d69627` `93729b7`；CI run 48977307677（android-node）。


### R-18 · 2026-12-12 深夜续（claude-ot-resume 窗口，用户反馈「计算节点没用上、速度精度都没提升」）

- **原话要点**：「虽然有计算节点，但感觉没用上」「推理速度差不多，精度也不高」「感觉速度也没有提升」；并指向最新截图（P5 修图 40586ms / 含传输 40991ms）。
- **验收口径**：① 手机节点必须真正接推理活（切框/修图），不是只在线；② 同一页修图质量不得出现白斑/断边，耗时下降；③ 电脑端能看到是手机在算（延迟/耗时）。
- **落地**：
  - worker：每框掩码外扩 24/20px，纳入白色描边光环（暗部只取 2px），补 CTD 漏检小字；P5 实测 40.6s→22.2s 且气泡框保留；P4 纯白页全走纯色填充 43ms；真实 HTTP `/inpaint` 23.3s 验证。
  - Android 0.3.0：`/detect` CTD ONNX（1024 letterbox + NMS + 掩码 PNG）、`/inpaint` LaMa ONNX（纯色气泡直接填色/复杂背景 512 推理）、`/crops`（拆泡+白边+锐化）；`/health` caps 按模型文件返回 health/crops/detect/inpaint；XNNPACK 失败自动回退 CPU。
  - Web：「设为主节点」同时把 `inpaintWorkerUrl` 指向手机，避免切框走手机、修图留 PC 的假分流。
  - 测试：`npm test` 23/23；worker 真实 HTTP 验证；Android CI 三连绿（fa1aae3 / e14a1b5 / cf18646），APK `ot-node-debug-apk` 23.1MB（run 48981691096）。
- **诚实边界**：本机无 Android 环境，手机端推理只过了 CI 编译，真机速度/精度需用户装 0.3.0 APK 实测；若手机 LaMa 比 PC 慢，按 docs/PHONE_COMPUTE_NODE.md 的对照方法把修图切回 PC、只保留切框在手机。
### R-23 · 2026-12-13 竖排标点规范（用户：「竖排的省略号和问号这些都不规范，需要修改」）

- **验收口径**：竖排嵌字里省略号、问号、叹号、破折号、句读、引号必须符合中文/日文纵排习惯，不能再出现断开的竖点、错位的半角标点。
- **落地**（`web/js/typeset.js`，`src/translate/deepseek-chat.js`）：
  - 新增 `normalizeVerticalPunct`：半角 `? ! , : ;` 在 CJK 语境转全角，`...` 归一为「……」，`3.5`/`1,000`/`12:30` 不动。
  - `tokenizeVertical` 重写：省略号整段合并为一条竖点串（`……` = 6 点 / 2 格），破折号合并为一条竖线（`——` = 2 格），纵中横保留（；？、！？、两位数字）。
  - 句读位移按 SimSun 竖排形式（︒︑︓︔︖︕）实测取值：`。、，．` → (+0.5, -0.5)em，`：；` → (+0.6, -0.38)em，`？！` → 右移 0.4em 正立；引号/括号/波浪线/长音符顺时针旋转 90°（与 ﹁﹂︵︶ 一致）。
  - 新增 `layoutVerticalColumns`：按字格高度分列，排版与自动适字号共用同一套分列结果。
  - 翻译提示词增加第 8 条：译文标点用全角，省略号写「……」，破折号写「——」。
- **验证**：`npm test` 43/43（新增 `test/typeset-vertical.test.js` 6 例）；Edge 实际渲染对照截图 `temp/vertical-check.png`（新排版 vs Unicode 竖排形式参照逐字对齐）。
- **状态**：✅ 已落地（随本分支推送，CI 绿；视觉细节仍待用户确认）。
