---
name: agent-node
description: 把用户的 Android 手机当作常驻远程执行节点：看手机是否在线、在手机上跑 shell / JS / 性能基准 / HTTP 抓取、与手机互传文件。适用于 CPU 密集、批处理、独立文件输入输出的任务（手机是骁龙 7+ Gen 3，比 3 代 i5 电脑强）；需要用户扫码配对一次，之后电脑端 broker 自动常驻。
---

# Agent 节点（手机远程执行节点）

手机上的「Agent 节点」App 用长轮询**反连**电脑端 broker（不用知道手机 IP，换 Wi-Fi 自动重连）。
电脑端一个零依赖 Node 脚本同时是 broker 和 CLI：`scripts/agent-node.mjs`。

**手机离线时命令约 3 秒返回退出码 3 —— 直接退回本地执行，不要反复重试。**

## 第 0 步：确认在线

```bash
node .skills/agent-node/scripts/agent-node.mjs status --json
```

- 返回 JSON 里 `online: true` 才继续；`online: false` 就本地干活，最后可以提一句「手机节点离线」。
- 命令会自动拉起后台 broker（首次可能慢 1 秒）；Windows 首次会弹防火墙，允许 Node.js。
- 如果脚本不在 `.skills/agent-node/scripts/`，在 agent 配置目录里找 `agent-node.mjs` 再用。

## 命令表

| 目的 | 命令 |
|---|---|
| 状态（人读 / JSON） | `... status` / `... status --json` |
| 在手机上跑 shell | `... exec "<cmd>" [--timeout 120] [--cwd 子目录] [--json] [--follow]` |
| 设备信息 | `... tool sysinfo --json` |
| 性能基准 | `... tool bench --arg seconds=5 --json` |
| 手机侧跑 JS | `... tool js --arg code='print(input.length)' --arg stdin=abc --json` |
| 手机侧 HTTP 抓取 | `... tool fetch --arg url=https://... [--arg save=page.html] --json` |
| 传文件到手机 | `... push <本地文件> [手机内文件名]` |
| 取回手机文件 | `... pull <手机内路径> [本地路径]` |
| 最近任务 / 日志 / 取消 | `... jobs` / `... log <jobId>` / `... cancel <jobId>` |
| 让用户重新扫码配对 | `... pair` |

`exec` 默认把手机 stdout 原样打到 stdout、stderr 打到 stderr，退出码 = 手机侧退出码（0 成功 / 1 失败 / 3 离线）。
要结构化结果加 `--json`：`{ok, status, jobId, exitCode, stdout, stderr, error, durationMs, artifacts}`。

## 什么时候用手机

**适合**
- 纯计算、批处理、文件读写都在手机侧的任务：哈希、gzip/tar、文本/JSON 处理、awk/sed 流水线、基准测试
- 长任务（`--timeout` 最长 1800s）：手机跑着，电脑继续干别的
- 手机侧网络抓取（`fetch`，可 `save` 到手机工作区）
- 并行：电脑自己跑一个任务的同时，把独立任务丢给手机

**不适合（留本地）**
- 需要访问本仓库 / 本机路径、git、IDE、交互式命令
- 依赖本机已装工具链（python/node 包）的脚本 —— 手机只有 toybox shell + Rhino JS
- 需要浏览器 / 截图 / 图形界面
- 一两个字的延迟敏感小命令（一次往返约 100–300ms，用 `status` 里的 `latencyMs` 判断）

## 手机环境（写命令前先看）

- 工作区在 App 私有目录 `workspace/`，`sh` 默认 cwd 就是它；`push` / `pull` 都相对这个目录
- `sh` 走 `/system/bin/sh`（toybox：awk sed grep sha256sum base64 tar gzip unzip wc dd find xargs 等）
- 没有 python / node。要写逻辑用 `tool js`（Rhino，ES5 语法；`print()` 输出；`input` 是 stdin 字符串；超时会强制中断）
- 手机有电池和温控：长任务建议提醒用户插电；用户开了「仅充电时执行」时没插电会返回 `not_charging`
- 任务串行执行（单节点），其余排队

## 文件怎么来回

- 电脑 → 手机：`push ./data.json data.json`，再 `exec "awk -F, '...' data.json > out.txt"`
- 手机 → 电脑：先 `exec "sha256sum out.txt"` 看摘要；拿回文件用 `pull out.txt ./out.txt`
- 输出很大（几百 KB 以上）别指望 stdout 带回来：在手机上写文件再 `pull`

## 失败处理

| 现象 | 处理 |
|---|---|
| 退出码 3 / JSON `phone_offline` | 手机没开 App 或不在同一 Wi-Fi；**改本地执行**，不要重试 |
| 退出码 1 + `error: timeout` | 加大 `--timeout` 或拆小任务，最多重试一次 |
| 退出码 1 + `shell_disabled` | 用户在 App 里关了 shell；改用 js/sysinfo/fetch 或本地 |
| 退出码 1 + `not_charging` | 用户开了「仅充电时执行」；提醒插电，或本地执行 |
| 一直 offline | 让用户在手机 App 点「重新扫码配对」，电脑跑 `... pair` |

## 首次配对（只在用户说手机没连上时做）

1. 电脑运行 `node .skills/agent-node/scripts/agent-node.mjs pair`，把终端二维码给用户扫
2. 用户在手机「Agent 节点」App 点「扫码配对」（同一 Wi-Fi）
3. `status` 看到 `online: true` 即完成；之后每次开 Agent 直接 `status` 就能用
