# 手机当 Agent 的常驻远程执行节点 · 可行性研究与设计

> 日期：2026-12-26 · 作者：Mavis（与用户共创）· 状态：PC 侧 + CLI + Skill 已实现并测试，安卓 App 已出包，真机待验。

## 0. 结论

**可行，而且已经做成闭环。** 电脑跑一个零依赖 Node 的 broker + CLI（`agent-node/pc`），手机装「Agent 节点」App（`agent-node/android`），
手机**主动反连**电脑、长轮询拿任务、执行、回传；Agent 通过 Skill / `AGENTS.md` 自动发现这个能力（`.skills/agent-node/SKILL.md`）。

但要把期待放对位置：**不是把 Agent 的每一次工具调用都搬上手机，而是给 Agent 多一台「可远程调度的算力机」。**

- 值得搬的：自包含的 CPU 密集 / 批处理 / 独立文件输入输出 / 抓取 / 长任务（哈希、压缩、转码、文本与 JSON 处理、基准、批量图片预处理……）。
- 不该搬的：读写本仓库、git、编辑代码、IDE、交互式命令、依赖本机 python/node 工具链、需要浏览器的活 —— 这些绑在电脑的文件系统上，搬过去要么得同步仓库，要么根本跑不了，**留在本地更快**。
- 真实收益来自三处：① 手机单核约电脑 3 倍、多核约 2.5 倍（下面是实测口径表的估算）；② **并行** —— 手机跑长任务时电脑继续干别的，Agent 不用等；③ 把重活从一台 2012 年的机器上卸下来。

## 1. 瓶颈到底在哪

Agent 一轮耗时 ≈ 模型思考 + 工具调用 + 工具执行 + 结果回传。用户的观察是「瓶颈不完全在模型，在工具调用的执行环节」。拆开看：

| 工具调用类型 | 执行位置现状 | 搬手机有收益吗 |
|---|---|---|
| 读/写/搜索本机文件、改代码、git | 电脑 | ❌ 状态在本地，搬了还得同步 |
| 调 API / 云端模型 | 电脑（网络 IO） | ❌ 网络延迟主导，手机没有优势 |
| 纯计算 / 批处理（哈希、压缩、转码、解析、算法） | 电脑 CPU（3 代 i5，2C4T） | ✅ 手机明显更快 |
| 长脚本 / 基准 / 训练小模型 | 电脑 | ✅ 解放电脑，且可并行 |
| 网络抓取 | 电脑 | ◐ 仅在电脑网络受限时有意义 |
| 本地推理（OCR / ASR / 小模型） | 电脑 | ✅ 手机 Adreno 732 有 AI 算力（本版未接，OT 已有 ONNX 经验） |

**结论：** 把「可远程化的工具调用」整体切到一个节点上，用统一接口暴露给 Agent，就够了；不需要、也不应该搬文件系统类工具。

## 2. 设备账（量级，以本仓库 `tool bench` 实测为准）

| | 电脑（3 代 i5-3470） | 手机（骁龙 7+ Gen 3） | 倍数 |
|---|---|---|---|
| Geekbench 6 单核 | ~630 | ~1870 | ≈ 3.0× |
| Geekbench 6 多核 | ~2026 | ~5070 | ≈ 2.5× |
| 核心 | 4 核 4 线程 @3.2–3.6GHz（2012，22nm） | 1×2.8 + 4×2.6 + 3×1.9GHz（2024，4nm） | — |
| 内存 | 视配置 | 8–16GB LPDDR5X | — |

数据来源：[Geekbench i5-3470 结果](https://browser.geekbench.com/v6/cpu/13193933)、[PhoneRanked 骁龙 7+ Gen 3](https://phoneranked.com/chipsets/snapdragon-7-plus-gen-3/)；不同机型散热差异大。
手机侧用 `node agent-node/pc/agent-node.mjs tool bench --arg seconds=5 --json` 跑同一套 SHA-256 + 长整型循环基准，与电脑对照。

**手机不是无敌的：** 持续满载会热降频（十几分钟后可能掉到 60–70%），电池也会加速老化。所以建议：长任务插电、观察 `tempC`、别让手机 24 小时满载跑。

## 3. 架构选型

### 3.1 关键决定：让手机「反连」电脑

| 候选方案 | 结论 | 原因 |
|---|---|---|
| A. 手机当主机（跑前端/工程/服务） | ❌ | 电脑才是文件与工程真相源；手机被系统杀会全丢；OT 之前的 `feat/phone-host` 分支已论证否决 |
| B. 电脑主动连手机（Termux + sshd / HTTP） | ◐ 作为进阶/兜底 | 能力最全（完整 Linux + python/node），但手机 IP 会变、sshd 会被系统杀、要手动填地址、Android 12+ 还有 phantom process 限制；不如 App 易用 |
| **C. 手机反连长轮询电脑 broker** | ✅ **采用** | 不依赖手机 IP、电脑不用知道手机地址、手机重连即恢复、无入站防火墙问题；协议极简，Kotlin 用 `HttpURLConnection` 就能写 |
| D. 手机跑 MCP server | ◐ 下一步可选 | 工具发现最「原生」（tools/list 自动进 Agent 工具表），但离线时工具直接报错、schema 常占 token、还要处理远程 MCP 的会话/鉴权；v1 用 CLI+Skill 更轻 |
| E. 云端中继 | ❌ 不需要 | 跨网才需要；同 Wi-Fi 下引入服务器纯属加延迟，还多一个要不要上公网的问题 |
| F. WebSocket | ❌ v1 不用 | 双向更实时，但要引 OkHttp/手写帧；长轮询空转仅 1 次/25s HTTP，可忽略，任务到达延迟就是 1 个 RTT（局域网 ~5–20ms） |

**选 C**，一个端口（8770）同时做控制面与文件面：手机只发起外连，broker 不用知道手机 IP，换 Wi-Fi/切 AP 只是重连。

### 3.2 拓扑

```text
PC（Windows）                                              手机（Android）
┌──────────────────────────────────────┐         ┌───────────────────────────────┐
│ Agent（MCode / Claude Code / …）      │         │ 「Agent 节点」App              │
│   │ bash: node agent-node.mjs exec …  │         │  前台服务(specialUse) + WakeLock│
│   ▼                                   │         │  长轮询 GET /v1/poll?wait=25   │
│ broker 0.0.0.0:8770  (零依赖 Node) ◄──┼──HTTP───┼── 主动发起（每 25s 续一次）    │
│  · 任务队列 / 结果 / 看门狗            │         │  执行 sh / sysinfo / bench /   │
│  · blobs（下行）· artifacts（上行）    │         │  js / fetch / put / get        │
│  · ~/.agent-node/{config,jobs,artifacts}│        │  工作区：files/workspace        │
└──────────────────────────────────────┘         └───────────────────────────────┘
```

## 4. 协议 v1（已实现）

所有 `/v1/*` 除 `/health` 外都要 `X-Node-Token`（32 字节 hex，配对二维码里携带）。JSON over HTTP，局域网明文（仅可信 Wi-Fi）。

| 方向 | 接口 | 作用 |
|---|---|---|
| PC → 手机 | `GET /v1/poll?nodeId=&wait=25`（长轮询） | 有任务立即返回 `{job:{id,tool,args,timeoutSec}}`，否则 25s 后 `{job:null}` 让客户端续连（顺便当心跳） |
| 手机 → PC | `POST /v1/hello` | 节点上线/重连：设备、Android 版本、核数、内存、电量、温度、能力表 |
| 手机 → PC | `POST /v1/event` | 任务开始 / stdout / stderr 分片（流式）；响应带 `cancel` 让手机取消 |
| 手机 → PC | `POST /v1/result` | 最终结果 `{ok,exitCode,stdout,stderr,error,durationMs,artifacts}` |
| 手机 → PC | `PUT /v1/artifact?jobId=&name=` | 回传文件（`pull` 用），先传文件再报结果 |
| 手机 → PC | `GET /v1/blob?id=` | 取电脑 `push` 上来的文件 |
| 手机 → PC | `GET /v1/job-cancel?jobId=` | 静默任务（如 bench）也能被取消 |
| CLI → broker | `POST /v1/jobs` · `GET /v1/jobs/<id>?wait=20` · `GET /v1/jobs` · `POST /v1/jobs/cancel` · `GET /v1/jobs/<id>/log` | 入队 / 长等待结果 / 列表 / 取消 / 日志 |

任务生命周期：`queued → running → done | failed | canceled`。
看门狗：running 任务静默超过 `timeoutSec + 30s` 标记 `node_timeout`；broker 重启时未完成任务标记 `broker_restarted`（不会假成功）。

**工具清单**

| 工具 | 参数 | 说明 |
|---|---|---|
| `sh` | `cmd, cwd?, timeoutSec` | `/system/bin/sh -c`（toybox），工作区为 cwd，PATH 固定；流式 stdout/stderr；超时/取消 fork 杀掉 |
| `sysinfo` | — | 机型、Android、核数、内存、电量/充电/温度、存储、uptime、CPU 频率、loadavg、IP |
| `bench` | `seconds` | SHA-256 吞吐（MB/s）+ 长整型循环（Mops/s），电脑可跑同一套对照 |
| `js` | `code, stdin?` | Rhino 跑 JS（ES5），`print()` 输出、`input` 是 stdin；指令数看门狗 + 超时强制中断 |
| `fetch` | `url, save?, maxBytes?` | 手机侧 HTTP GET；可落盘到工作区，或返回 ≤512KB 文本 |
| `put` / `get` | `blobId,dest` / `path` | `push` / `pull` 的底层，路径限制在工作区内（拒绝 `..` 逃逸） |

## 5. 调用效率

- **唤醒延迟**：手机挂在 25s 长轮询上，broker 一 `enqueue` 立刻写回响应 —— 任务到达延迟 ≈ 1 个局域网 RTT（+ 手机定时器唤醒），不是「等 25s」。
- **一次 `exec` 的额外开销**：CLI 起 Node 进程（~60–90ms）+ HTTP + 手机 fork sh（~10–30ms）+ 回传，实测在本机假节点上 `echo` 端到端 ~50–150ms；真机再加 Wi-Fi 抖动。**所以一两个字的短命令不值得下发**，批量/长任务才划算。
- **串行 vs 并行**：单节点同一时刻只跑一个任务，多余任务排队（`jobs` 可见）。真正的并行是「手机跑一个 + 电脑自己跑一个」。
- **大结果**：stdout/stderr 各截到 400k 字符；更大的输出在手机上落盘，再 `pull` 回来（原始字节通道 + SHA-256 校验）。
- **不做的优化**（等实测门槛再上）：WebSocket、裸字节 stdio 协议、分片断点续传、压缩传输。

## 6. 任务路由（写进 Skill，Agent 自己判断）

| 任务 | 去哪 | 理由 |
|---|---|---|
| 哈希 / 压缩 / 解压 / 大规模文本与 JSON 处理 | 手机（`exec` / `tool js`） | 纯计算，手机强 2–3 倍 |
| 批量文件预处理（同构输入 → 同构输出） | 手机（push → exec → pull） | 自包含，易校验 |
| 基准测试 / 压测 / 长脚本 | 手机（长 timeout） | 不占电脑，可并行 |
| 网页抓取 | 手机（`tool fetch`） | 手机网络独立；可 `save` 后 `pull` |
| 本地 ML 推理（OCR/ASR） | 手机（下一步：接 ONNX） | 手机 GPU/NPU 算力（OT App 已验证路子） |
| 读写仓库文件、git、编辑代码、跑项目测试 | **电脑** | 状态绑在本机文件系统 |
| 依赖本机 python/node 依赖的脚本 | **电脑**（或手机 Termux 进阶模式） | 手机只有 toybox shell + Rhino JS |
| 交互式 / 需浏览器 / 需 GUI | **电脑** | 没有显示与浏览器自动化 |

## 7. 结果回传

- 统一信封：`{ok,status,jobId,tool,exitCode,stdout,stderr,error,durationMs,artifacts}`；`--json` 输出。
- 退出码约定：`0` 成功 · `1` 任务失败 · `3` **手机离线**（Agent 看到 3 就应本地执行，不重试）· `2` CLI 用法错误。
- 文件：`pull` 走 `artifact` 通道，落地前校验 SHA-256；`--json` 会给出 `sha256` 便于校验。
- 日志：`jobs` / `log <id>` / `~/.agent-node/jobs/<id>.log` 留档。

## 8. 稳定性

**手机侧**
- 前台服务类型用 `specialUse`（带 `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`）：Android 15+ 的 `dataSync` 每天只有 6 小时额度，不适合 24×7 常驻（见 Android 15 行为变更）。
- `START_STICKY` 被杀后拉起；`BootReceiver` 开机/应用更新后拉服务（Android 15 的限制名单不含 specialUse）。
- `PARTIAL_WAKE_LOCK` + `WIFI_MODE_FULL_HIGH_PERF` 锁：锁屏不断网。
- 重连退避 0.6s → 15s；配对时把**所有局域网 IP + `主机名.local`** 存成候选地址列表，换 IP 后依次尝试。
- 引导：忽略电池优化（App 内一键）、应用电池设置、厂商「自启动/不限制」提示（设置页有文案）。
- 手机侧不跑 Termux，也就没有 phantom process killer 的问题（只有少量短命子进程）。

**电脑侧**
- 任何命令都会自动拉起 broker（`start` 也支持）；`install-autostart` 用 Windows 计划任务实现登录自启。
- 看门狗 + 离线判定（`pollActive` 或 12s 内没续 = 离线）；broker 日志 `~/.agent-node/broker.log`；broker 重启后旧任务标记失败，不会挂在 running。
- 手机离线时 CLI 最多等 3s（`--wait-phone`）就返回退出码 3。

**已知需要真机确认的**：厂商后台策略（MIUI/ColorOS/HarmonyOS/OriginOS 最激进）、Wi-Fi 休眠、路由器 AP 隔离、Windows 防火墙首次弹窗、Android 16 上的行为差异。

## 9. Agent 自动发现

**三层，缺一不可：**

1. **Skill（MCode）** —— `.skills/agent-node/SKILL.md`。description 里就写「什么时候用」；正文有在线检查、命令表、路由规则、失败处理表。MCode 每次会话自动把技能目录给我，看到 description 就知道有这个能力，不用用户介绍。
2. **AGENTS.md / CLAUDE.md 片段** —— `docs/AGENTS_SNIPPET.md`。给 Claude Code / Codex 等读项目说明的 Agent：5 行说清「先 `status --json`，online 才用，离线就本地」。
3. **CLI 自身会说话** —— `help`、`status --json`（带 `hint`）、退出码 3、JSON `error` 字段。Agent 就算只看命令输出也能自己找到下一步。

**自动降级**是这套设计里最重要的一条：`online:false` 或退出码 3 时，Agent 的规则是「直接本地执行，不重试」——不会因为手机不在线把任务卡死。

## 10. 安全

- 只在局域网；不监听公网。broker 绑 `0.0.0.0` 但所有 `/v1/*` 都要 token；`/health` 不泄露任务内容。
- 配对二维码 = 凭证（含 token）。等同于「把 token 给了能扫到屏幕的人」，所以不要截图外发；换 Wi-Fi 重扫一次即可轮换（token 不变，想轮换删 `~/.agent-node/config.json`）。
- 手机侧：`allowShell` 开关（默认开，可关成只有 sysinfo/bench/js/fetch）；工作区路径沙箱；`fetch` 可访问任意 URL（v1 不做域名白名单，这是已知风险面）。
- 跨网络不要做端口映射：用 Tailscale/WireGuard 组网，再把 IP 加进配对二维码即可。

## 11. 和「OT 手机版」的关系

- **不是一个 App**：`OT 计算节点`（com.whp233.opentranslator.node）只做 CTD/LaMa 两个无状态张量端点，受 OT 的 ADR-16 保护；`Agent 节点`（com.whp233.agentnode）是通用执行节点。互不干扰，可同时装。
- **借了它的易用性**：扫码配对、specialUse 前台保活、FilmRo\ 界面语言（暖纸底、超大黑体词标、等宽小标注、药丸按钮、悬浮胶囊导航）、自建竖屏取景页。
- 将来愿意的话可以合并成一个 App 的两个页签，但那要改 OT 的 ADR，不着急。

## 12. 局限与未验证（诚实清单）

- **真机完全没测过**：沙盒没有 Android SDK / 手机；Kotlin 代码只经过 GitHub Actions 编译出包。UI 实际观感、扫码、锁屏保活、厂商杀后台、长任务热降频都需要你装上后用。
- `sh` 只有 toybox，没有 python/node；`js` 是 Rhino（ES5，较慢但够处理 JSON/文本）。
- 不支持多节点、负载均衡、断点续传、TLS、跨网（需自己叠 Tailscale）。
- 手机 GPU/NPU 尚未接入（`bench` 是 CPU 基准）；本地 LLM/Whisper 这类需要另做。
- `fetch` 无域名白名单；`allowShell` 关闭后能力大幅缩水。
- 首次配对需要手动扫一次码；电脑 IP 变化后依赖 `主机名.local` 或重扫。

## 13. 下一步（按优先级）

1. **真机验收**：装 APK → 扫码 → `status` ONLINE → `exec` / `push` / `pull` / `tool bench` → 锁屏 10 分钟后 `exec` 仍通 → 记录 bench 对比与温度。
2. 用 `bench` 数据决定路由阈值（比如「预期 > 2s 的任务才下发」）。
3. 可选：Termux 桥（App 检测到 Termux 时多一个 `py` 工具，走 `RUN_COMMAND` intent）→ 手机能跑 python。
4. 可选：broker 同时暴露 MCP（streamable HTTP）→ Agent 原生 `tools/list` 发现，不用 Skill。
5. 可选：把 OT 的 ONNX 推理接进来（手机 > 3 代 i5 的典型场景）。

## 14. 索引

| 路径 | 内容 |
|---|---|
| `agent-node/pc/agent-node.mjs` | broker + CLI（~800 行，零依赖） |
| `agent-node/pc/test/` | 假手机节点 + 6 项 E2E 测试（`npm test`） |
| `agent-node/android/` | 「Agent 节点」App（Kotlin + Compose） |
| `agent-node/docs/AGENTS_SNIPPET.md` | AGENTS.md / CLAUDE.md 片段 |
| `.skills/agent-node/SKILL.md` | MCode Skill（自动发现） |
| `~/.agent-node/` | 电脑侧数据：config、jobs、artifacts、blobs、broker.log |
