# 手机主机版计划（PHONE_HOST）· 2026-12-13

> 拍板（用户 2026-12-13）：**手机当后端 · 电脑浏览器当前端**（DSH Box 形态）；
> **工程数据与 DeepSeek 云端调用全搬手机**；PC 只剩浏览器。
> 未合并代码处置：本计划定夺（见 §5）。设备：骁龙 7s Gen 3（SM7635，Adreno 710），
> 本机此前文档已按此型号更正（`f6c56f6`）。

## 0. 一句话结论

现有链路已经是「手机真跑推理、PC 当数据源」；手机主机版要补的是**角色反转那一截**：
把 Node 服务端（工程存储 + 云调用 + 调度）与前端静态文件搬到手机上，
PC 浏览器打开 `http://<手机IP>:3210` 就是完整工作台，关掉 PC 也能继续干活。

## 1. 现状基线（只读盘点实据）

- 单机版：PC Node `127.0.0.1:3210`（`src/server.js:1046-1049`，`HOST` 环境变量已支持绑 `0.0.0.0`）
  + PC Python worker `8765` + DeepSeek 云端 OCR/翻校。
- 手机节点（`mobile-node/`，Kotlin + NanoHTTPD）：`/health` `/detect` `/inpaint` `/crops` `/unload`
  已真实现（`NodeHttpServer.kt:46-84`），ONNX Runtime CPU/XNNPACK，模型可局域网预下载。
- 调度层已齐（R-11/R-19，`src/worker/scheduler.js`）：串行队列、故障转移、自适应选路、指标落盘。
- 扫码配对（R-17）：PC 出二维码 → 手机 claim → 注册表 `data/pairing-nodes.json`；
  局域网网关 `:3211+` 仅 `/pair/claim` 与 `/models/*`，工程数据面不经过（`src/server.js:295-305`）。
- 缺口实据：工程文件（`projects/`）与 Node 服务仍在 PC；DeepSeek 调用只在 PC Node；
  手机端 `/crops` 曾因未与 PC 逐像素对齐而降精度（R-21，crops 已钉回 PC）——
  但在手机主机形态下 crops 与 detect/inpaint 同机，像素口径只需对齐一次。

## 2. 目标架构

```text
PC 浏览器（瘦前端，无本地服务）
   |  http://<手机IP>:3210 （同源：页面与 API 同主机，无 CORS）
   v
手机 App 前台服务（mobile-node 扩展）
   ├─ OT Host：静态 web/ + 工程 API（projects/pages/images CRUD）
   ├─ 云调用：DeepSeek OCR/翻译（key 存 Android Keystore，不进前端 JS）
   └─ 本地推理：NodeEngine 直调 detect/inpaint/crops（免一次 HTTP 往返）
   模型：CTD 94MB + LaMa 198MB（已有局域网预下载/热更机制，复用）
```

PC 侧保留现状不动：PC worker 与 PC Node 3210 继续可独立使用（双形态共存），
切换主机只是浏览器换一个地址。

## 3. 部署形态选型（关键决策）

| 方案 | 做法 | 优点 | 代价/风险 | 决定 |
|---|---|---|---|---|
| A. Termux 跑现成 Node 服务 | 手机装 Termux，`node src/server.js` 绑 `0.0.0.0:3210`，`WORKER_URL` 指向手机本地推理口 | 零改服务端代码，最快验证「PC 浏览器 → 手机全流程」 | 依赖 Termux 常驻；与「按几下按键」目标冲突；双 App 形态不适合交付 | **只作 P1 验证手段**，不进交付 |
| B. Kotlin 原生主机 ★ | 在现有 `mobile-node` 前台服务里新增 OT Host（NanoHTTPD）：托管 `web/`、工程 API、DeepSeek 调用，推理直调 `NodeEngine` | 与现有手机节点同栈同进程；无二进制执行限制（Android 10+ 禁 filesDir 执行）；CI 可构建；离线/局域网都稳 | 与 PC Node 服务端形成**双后端**，需契约测试防漂移；首版工作量最大 | **推荐主线** |
| C. APK 内嵌 Node（libnode） | 捆绑原生 Node 二进制在 App 内拉起 `src/server.js` | 服务端代码真正一份 | NDK/libnode 集成重、APK 体积暴涨、维护成本高 | 不选 |

选 B 的理由：推理端已经是 Kotlin 原生且真机路线在走（0.3.0）；服务端的 API 契约
（projects/pages/ocr-bubbles/worker-detect…）以现有 `test/` 与前端调用点为冻结规格，
Kotlin Host 逐条实现并用同一批契约用例回归，PC Node 版保留作对照与回退。

## 4. 分阶段任务

### P0 · 基线收口与隔离（先做，保护他人在途工作）
- 主工作区（`dev/open-translator`，`fix/review-findings-20261213` @ `de624d2`）此刻有
  **40 个已修改 + 5 个未跟踪文件未提交**（含 `mobile-node/*.kt`、`src/server.js`、`web/*`）——
  这是两个在途窗口的工作，**任何人不得在该工作区继续叠加改动**，先备份：
  `git diff > backup-20261213.patch` 并切备份分支指向其上（细节见 §5）。
- 手机主机工作在**新 worktree** `dev/open-translator-phone`、新分支 `feat/phone-host` 上进行，
  基线 = `de624d2`（= `origin/review/luna-ui-fixes` 当前 HEAD，PR #3 的头）。
- 验收：`npm test` 在基线全绿（计数以实跑为准）；备份 patch 可被 `git apply --check` 应用。

### P1 · 形态验证（方案 A 快速证明 + B 骨架）
- A：Termux 内 `HOST=0.0.0.0 node src/server.js` + 手机推理口，PC 浏览器走完整一页流程，
  记录卡点清单（写进本文档「P1 记录」节）。这一步不进任何交付分支，只验证假设。
- B 骨架：`mobile-node` 新增 `HostServer.kt`（新文件，零改现有类）
  ——托管 `web/` 静态文件 + `GET /health` 扩展主机字段 + 工程列表只读接口。
- 验收：PC 浏览器打开手机 `:3210` 能看到与 PC 版一致的界面（静态资源、API 前缀均为同源相对路径）。

### P2 · 手机主机 MVP（核心）
- 工程存储：`projects/` 落 App 私有 `filesDir`（免存储权限）；
  移植 `src/storage/project-store.js` 语义到 Kotlin（或经契约测试驱动实现）：
  建工程、导入原图（PC 浏览器上传口）、页面图层读写、`page.json` 存取。
- 云调用移植：`src/translate/deepseek-chat.js` 等价实现（OCR 逐泡、翻译、竖排标点提示词第 8 条），
  key 从 Keystore 读；保留 `OT_*` 环境开关中的并发/超时语义。
- 推理直调：Host 内部 detect/inpaint/crops 直连 `NodeEngine`（保留 HTTP 节点模式兼容 PC 主机形态）；
  R-21 的「crops 钉 PC」约束在手机主机模式下自动失效（同机同实现）。
- 前端零改优先：审计 `web/` 中写死的 `127.0.0.1`/`localhost` 假设（已知服务端 `WORKER_URL` 默认值），
  只做必要的相对路径/同源修正。
- 验收：一台真实漫画页在手机主机模式下走完「切框 → 逐泡 OCR → 翻译 → 修图 → 嵌字导出」，
  PC 全程无本地服务运行。

### P3 · 配对与鉴权升级（数据面）
- 现状局域网网关只开 `/pair/claim`、`/models/*`，且明说「工程数据不经过」；
  主机模式必须给数据面开鉴权：复用配对 token 派生 Host 访问令牌（`X-Host-Token`），
  未鉴权仅放行 `/health` 最小字段（沿用手机节点 `/health` 的防预言机做法）。
- 连接入口：App 通知栏/主界面显示当前 `http://<IP>:3210` 与二维码（复用 zxing），
  PC 扫码或输址即达；IP 变化以每次启动刷新为准（mDNS 命名留作后续增强，不进 MVP）。
- DeepSeek key 入口：App 设置页录入 → Keystore 加密保存；日志/导出永不落 key 明文。
- 验收：未配对设备开主机地址得 401；配对后 PC 浏览器自动带令牌完成全流程。

### P4 · 骁龙 7s Gen 3 性能路线（以真机实测为准，不预设数字）
1. 先测基线：现有 CPU/XNNPACK 在真机上 detect/inpaint/crops 的 p50（口径复用
   `projects/<id>/metrics.jsonl` 与节点卡 p50 显示）；判据参照 PC worker 同图耗时
   （CTD 约 5.7s/页为已知参照，手机以端到端「含传输」口径对比——主机模式传输≈0）。
2. XNNPACK 调优：推理线程数与 `NodeEngine` 空闲释放策略在真机上扫参（2/4/8 线程 × 低功耗模式）。
3. QNN EP spike：ONNX Runtime QNN 执行_provider 指向 Hexagon NPU 做 detect-only 试验，
   算子覆盖不足则整图回退 CPU；**只有真机 p50 明显优于 CPU 才保留**，否则不进主线
   （NPU 支持此前在 R-11 记为未启用，本计划只允许 spike 结论进账，不预支承诺）。
4. 热与续航：连续大页 LaMa 的降频观察；必要时主机模式在设置里给「修图节点」留回退 PC 的开关
   （复用现有按任务分流设置）。

### P5 · 数据迁移与备份
- 工程导出/导入 zip（原图+图层+`page.json`+metrics），PC ↔ 手机一键互迁，
  既有 PC 工程不 stranded；手机端保留「导出到电脑」入口（局域网下载）。
- 验收：PC 上已做一半的工程迁到手机后可无痛续作，反向亦可。

## 5. 未合并代码处置（本计划定夺，覆盖三选项中的默认）

现状分层：
- **已进 PR #3**：`review/luna-ui-fixes` 已推 `origin`（HEAD `de624d2`，含手机 0.3.0 真推理、
  调度层、扫码配对、字体两线、UI 字号），PR #3 未合并，等用户审。
- **仅本地未提交**：主工作区站在 `fix/review-findings-20261213`（与 PR 头同为 `de624d2`）
  之上堆有 40 改 + 5 新增文件（另有 3 个既有 worktree/分支：
  `feat/restore-archive`@`open-translator-ui`、`fix/restore-and-ocr-overwrite`、
  `C:/Temp/ot-stable` detached，及 `stash@{0}` 旧备份）。

定夺：**「新开独立分支并行」+「开工前先备份收口」组合**——
1. 先把那 40+5 文件在主工作区做双备份（patch 文件存仓库外 + 备份分支），工作区随后按其归属窗口决定提交/清理，
   在此之前**冻结该工作区**，任何新工作不得落在上面；
2. 手机主机线从 `de624d2` 起新分支 `feat/phone-host`（**叠在 PR #3 之上**），
   PR #3 照常等用户审合并，合并后 `feat/phone-host` 改基到 `main` 再继续（届时可能有小冲突，届时处理）；
3. 两个在途 Agent 窗口须先交底各自文件清单（文件级零交集再允许并行续作同一仓库）；
   `feat/phone-host` 的新增以新文件为主（`HostServer.kt` 等），尽量不改它们正在动的文件。
- 理由：基线 `de624d2` 已包含手机线全部已交付能力，在其上叠加不回退任何进度；
  同时绕开「先合并 PR #3 才开工」的串行等待，也避开主工作区未提交现场。

> 注：本计划由主窗口于 2026-12-13 只读盘点后定夺；当时该会话的子代理/跨窗口消息通道
> 被本机分类网关 `HTTP 400` 阻断，两个在途窗口尚未能直接交底，P0 第一步即补此交底。

## 6. 风险登记

| 风险 | 影响 | 缓解 |
|---|---|---|
| 双后端（PC Node 与 Kotlin Host）契约漂移 | 两边行为不一致、修一漏一 | 冻结 API 规格 + 契约用例双跑；PC 版保留为回退直到手机版验收过 |
| 与在途 40 文件的同文件冲突（`mobile-node/*.kt`、`src/server.js`、`web/*`） | 合并时冲突、覆盖他人未保存工作 | P0 备份冻结 + 新 worktree + 新增文件优先；合并时先出冲突清单再动手 |
| Android 后台回收/厂商省电杀服务 | 主机无故下线 | 前台服务常驻（既有形态）+ 通知栏入口；文档给出电池优化豁免步骤 |
| DeepSeek key 泄漏面扩大（进手机） | 费用/滥用 | Keystore 加密、只经 Host 转发到云端、前端 JS 永不含 key |
| 局域网数据面暴露 | 未授权访问工程图片 | P3 鉴权先于 P2 对外可用（MVP 仅自用验收可临时免鉴权，交付前必开） |
| 骁龙 7s Gen 3 持续推理热降频 | LaMa 长时间跑显著变慢 | P4 以真机 p50 为准；保留「修图回退 PC」开关 |
| 本机无 Android SDK、4GB 内存 | 手机代码无法本地编译验证 | 全部走既有 `android-node.yml` CI（固定签名）构建 APK；本地只跑 `npm test` 与契约用例 |

## 7. 验收总清单（手机主机版成立的判据）

1. PC 无任何本地服务运行时，浏览器打开手机地址完成整本一页全流程并导出。
2. 断开 PC 后仅凭手机可新开工程并完成同流程（真·后端在手机）。
3. 切框/修图耗时在节点卡与 `metrics.jsonl` 可见，且与 PC worker 同图对照有记录。
4. 未配对访问被拒；配对二维码仍可一键连入。
5. PC 版（`:3210` 本地）不退化：`npm test` 全绿、既有工程可打开。
6. 既有 PC 工程可迁到手机续作（P5 zip 互通）。

## 8. 下一步（等用户点头后启动）

1. P0：备份主工作区 40+5 文件 → 建 `feat/phone-host` + worktree → 基线 `npm test`。
2. 向两个在途窗口交底并冻结主工作区（通道恢复后直发；恢复前请用户在两窗口各转告一句）。
3. P1：Termux 验证链路（PC 浏览器开手机 `:3210`）+ `HostServer.kt` 骨架。
4. 之后按 P2 → P3 → P4/P5 推进；每阶段更新本计划「记录」节与 `REQUIREMENTS.md`（新增 R-24 起条目，待主工作区解冻后落账）。

## 9. 进度记录（2026-12-13 执行中）

- 用户拍板：**APK 形式**（主线 B 本就是 APK 原生形态）；本地同签可行但须同 keystore——
  用户确认**手头没有原始 keystore**，故本地同签路线关闭，本分支 APK 一律走 CI 固定签名构建，
  手机现装 CI 同签包可直接覆盖升级；`mobile-node/build-local-signed.ps1` 保留作将来补齐私钥时的入口。
- P0 已完成：主工作区双备份（`dev/backups/open-translator-20261213/`，patch 271935B + SHA256 OK +
  `git apply --check` OK + 备份分支 `backup/frozen-20261213`）；隔离 worktree
  `dev/open-translator-phone`（`feat/phone-host` @ `de624d2`）已建；主工作区已冻结。
- P1 骨架 + P2 工程面/云面 已落隔离分支（未提交）：
  `HostServer.kt`（3210 托管 + 工程全集 + `/api/ocr*`/`/api/translate*`/`/api/models` +
  `/api/worker/*` 本地直调）、`PhoneProjectStore.kt`（同 PC 盘结构）、
  `PhoneDeepSeekClient.kt`（DeepSeek OCR/chat 等价实现）、`NodeService` 双端口共用引擎、
  主界面主机开关、前端 3210 同源默认（同主机 :8765）、assets 由根 `web/` 打包、版本 0.4.0-phone-host。
- 验证：`npm test` 50/50（含新增 `test/phone-host-contract.test.js` 7 例契约锁）；Kotlin 未本地编译
  （无 SDK），待 CI 首构建验证；真机未测。
